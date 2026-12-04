import { randomUUID } from 'node:crypto';
const ALLOWED_FIELDS = {
    Customer: ['name', 'status', 'owner'],
    Contact: ['fullName', 'phone', 'email', 'city', 'owner', 'customerId']
};
const SALESFORCE_RATE_CAP = 100;
const MAX_RETRY_DELAY_MS = 60_000;
const BASE_RETRY_DELAY_MS = 500;
function recordKey(objectType, recordId) {
    return `${objectType}:${recordId}`;
}
function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}
function retryDelay(attempts) {
    const exponent = Math.min(attempts - 1, 7);
    return Math.min(MAX_RETRY_DELAY_MS, BASE_RETRY_DELAY_MS * 2 ** exponent);
}
function isNewer(incoming, existing) {
    const timeDiff = Date.parse(incoming.time) - Date.parse(existing.time);
    if (timeDiff !== 0)
        return timeDiff > 0;
    if (incoming.source !== existing.source) {
        return incoming.source.localeCompare(existing.source) > 0;
    }
    return incoming.sequence > existing.sequence;
}
export class SyncEngine {
    store;
    crm;
    maxRequestsPerSecond;
    constructor(store, crm, maxRequestsPerSecond = 80) {
        this.store = store;
        this.crm = crm;
        this.maxRequestsPerSecond = maxRequestsPerSecond;
        const validCap = Number.isFinite(maxRequestsPerSecond) &&
            maxRequestsPerSecond >= 1 &&
            maxRequestsPerSecond <= SALESFORCE_RATE_CAP;
        if (!validCap) {
            throw new Error(`maxRequestsPerSecond must be between 1 and ${SALESFORCE_RATE_CAP}`);
        }
    }
    async receiveSalesforceWebhook(event) {
        const state = await this.store.load();
        if (state.inboxEventIds.includes(event.eventId)) {
            return 'duplicate';
        }
        this.checkEvent(event);
        state.inboxEventIds.push(event.eventId);
        if (this.isOurOwnWrite(state, event)) {
            for (const [field, value] of Object.entries(event.changedFields)) {
                const current = this.getField(state, event.objectType, event.recordId, field);
                state.audit.push(this.auditFromWebhook(event, field, current?.value ?? null, value, 'echo_suppressed'));
            }
            await this.store.save(state);
            return 'echo_suppressed';
        }
        const sequence = event.sourceSequence ?? 0;
        for (const [field, value] of Object.entries(event.changedFields)) {
            const current = this.getField(state, event.objectType, event.recordId, field);
            const oldValue = current?.value ?? null;
            const incoming = { time: event.occurredAt, source: 'salesforce', sequence };
            const existing = {
                time: current?.updatedAt ?? new Date(0).toISOString(),
                source: current?.source ?? 'salesforce',
                sequence: current?.sourceSequence ?? 0
            };
            if (!isNewer(incoming, existing)) {
                state.audit.push(this.auditFromWebhook(event, field, oldValue, value, 'stale'));
                continue;
            }
            this.setField(state, event.objectType, event.recordId, field, {
                value,
                sourceSequence: sequence,
                updatedAt: event.occurredAt,
                actor: event.changedBy,
                source: 'salesforce'
            });
            state.audit.push(this.auditFromWebhook(event, field, oldValue, value, 'applied'));
        }
        await this.store.save(state);
        return 'accepted';
    }
    async editFromPortal(edit) {
        this.checkFields(edit.objectType, edit.changedFields);
        const state = await this.store.load();
        state.portalVersion += 1;
        const version = state.portalVersion;
        const now = new Date().toISOString();
        for (const [field, value] of Object.entries(edit.changedFields)) {
            const oldValue = this.getField(state, edit.objectType, edit.recordId, field)?.value ?? null;
            this.setField(state, edit.objectType, edit.recordId, field, {
                value,
                sourceSequence: version,
                updatedAt: now,
                actor: edit.editedBy,
                source: 'portal'
            });
            state.audit.push({
                id: randomUUID(),
                recordId: edit.recordId,
                objectType: edit.objectType,
                field,
                oldValue,
                newValue: value,
                actor: edit.editedBy,
                source: 'portal',
                occurredAt: now,
                sourceSequence: version,
                outcome: 'applied'
            });
        }
        const operationId = randomUUID();
        state.outbox.push({
            operationId,
            recordId: edit.recordId,
            objectType: edit.objectType,
            changedFields: { ...edit.changedFields },
            createdAt: now,
            status: 'pending',
            attempts: 0,
            nextAttemptAt: now
        });
        await this.store.save(state);
        return operationId;
    }
    async drainOutbox(maxItems = Infinity) {
        const gapMs = 1000 / this.maxRequestsPerSecond;
        let lastRequestAt = 0;
        let sent = 0;
        while (sent < maxItems) {
            const state = await this.store.load();
            const item = this.nextDueItem(state);
            if (!item)
                break;
            const fieldsToSend = this.fieldsStillOwnedBy(state, item);
            if (Object.keys(fieldsToSend).length === 0) {
                item.status = 'superseded';
                await this.store.save(state);
                continue;
            }
            if (lastRequestAt > 0) {
                const wait = gapMs - (Date.now() - lastRequestAt);
                if (wait > 0)
                    await sleep(wait);
            }
            lastRequestAt = Date.now();
            item.attempts += 1;
            try {
                await this.crm.upsert(item.recordId, item.objectType, fieldsToSend, item.operationId);
            }
            catch {
                item.nextAttemptAt = new Date(Date.now() + retryDelay(item.attempts)).toISOString();
                await this.store.save(state);
                break;
            }
            item.status = 'sent';
            sent += 1;
            await this.store.save(state);
        }
        return sent;
    }
    async snapshot() {
        return this.store.load();
    }
    checkEvent(event) {
        const hasRequired = event.eventId && event.recordId && event.changedBy;
        const hasValidTime = Number.isFinite(Date.parse(event.occurredAt));
        if (!hasRequired || !hasValidTime) {
            throw new Error('Invalid event: eventId, recordId, changedBy and valid occurredAt are required');
        }
        this.checkFields(event.objectType, event.changedFields);
    }
    checkFields(objectType, fields) {
        const allowed = ALLOWED_FIELDS[objectType];
        for (const field of Object.keys(fields)) {
            if (!allowed.includes(field)) {
                throw new Error(`Field ${field} is not allowed for ${objectType}`);
            }
        }
    }
    isOurOwnWrite(state, event) {
        if (!event.originOperationId)
            return false;
        return state.outbox.some(op => op.operationId === event.originOperationId);
    }
    nextDueItem(state) {
        const now = Date.now();
        return state.outbox.find(op => op.status === 'pending' && Date.parse(op.nextAttemptAt) <= now);
    }
    fieldsStillOwnedBy(state, item) {
        const result = {};
        for (const [field, value] of Object.entries(item.changedFields)) {
            const current = this.getField(state, item.objectType, item.recordId, field);
            const stillOurs = current?.source === 'portal' &&
                current.value === value &&
                current.updatedAt === item.createdAt;
            if (stillOurs)
                result[field] = value;
        }
        return result;
    }
    getField(state, objectType, recordId, field) {
        return state.records[recordKey(objectType, recordId)]?.[field];
    }
    setField(state, objectType, recordId, field, fieldState) {
        const key = recordKey(objectType, recordId);
        state.records[key] ??= {};
        state.records[key][field] = fieldState;
    }
    auditFromWebhook(event, field, oldValue, newValue, outcome) {
        return {
            id: randomUUID(),
            recordId: event.recordId,
            objectType: event.objectType,
            field,
            oldValue,
            newValue,
            actor: event.changedBy,
            source: 'salesforce',
            occurredAt: event.occurredAt,
            sourceSequence: event.sourceSequence ?? 0,
            outcome
        };
    }
}
