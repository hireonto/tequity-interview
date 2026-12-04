import { randomUUID } from 'node:crypto';
import { FakeSalesforce } from './fake-crm.js';
import { JsonStore } from './store.js';
import {
  AuditEntry,
  FieldChanges,
  FieldState,
  FieldValue,
  ObjectType,
  OutboxEntry,
  PersistedState,
  Source,
  SyncEvent
} from './types.js';

export type WebhookResult = 'duplicate' | 'accepted' | 'echo_suppressed';

export interface PortalEdit {
  recordId: string;
  objectType: ObjectType;
  editedBy: string;
  changedFields: FieldChanges;
}

const ALLOWED_FIELDS: Record<ObjectType, string[]> = {
  Customer: ['name', 'status', 'owner'],
  Contact: ['fullName', 'phone', 'email', 'city', 'owner', 'customerId']
};

const SALESFORCE_RATE_CAP = 100;
const MAX_RETRY_DELAY_MS = 60_000;
const BASE_RETRY_DELAY_MS = 500;

function recordKey(objectType: ObjectType, recordId: string): string {
  return `${objectType}:${recordId}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function retryDelay(attempts: number): number {
  const exponent = Math.min(attempts - 1, 7);
  return Math.min(MAX_RETRY_DELAY_MS, BASE_RETRY_DELAY_MS * 2 ** exponent);
}

function isNewer(
  incoming: { time: string; source: Source; sequence: number },
  existing: { time: string; source: Source; sequence: number }
): boolean {
  const timeDiff = Date.parse(incoming.time) - Date.parse(existing.time);
  if (timeDiff !== 0) return timeDiff > 0;

  if (incoming.source !== existing.source) {
    return incoming.source.localeCompare(existing.source) > 0;
  }

  return incoming.sequence > existing.sequence;
}

export class SyncEngine {
  constructor(
    private readonly store: JsonStore,
    private readonly crm: FakeSalesforce,
    private readonly maxRequestsPerSecond = 80
  ) {
    const validCap =
      Number.isFinite(maxRequestsPerSecond) &&
      maxRequestsPerSecond >= 1 &&
      maxRequestsPerSecond <= SALESFORCE_RATE_CAP;

    if (!validCap) {
      throw new Error(`maxRequestsPerSecond must be between 1 and ${SALESFORCE_RATE_CAP}`);
    }
  }

  async receiveSalesforceWebhook(event: SyncEvent): Promise<WebhookResult> {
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

      const incoming = { time: event.occurredAt, source: 'salesforce' as const, sequence };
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

  async editFromPortal(edit: PortalEdit): Promise<string> {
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

  async drainOutbox(maxItems = Infinity): Promise<number> {
    const gapMs = 1000 / this.maxRequestsPerSecond;
    let lastRequestAt = 0;
    let sent = 0;

    while (sent < maxItems) {
      const state = await this.store.load();
      const item = this.nextDueItem(state);
      if (!item) break;

      const fieldsToSend = this.fieldsStillOwnedBy(state, item);
      if (Object.keys(fieldsToSend).length === 0) {
        item.status = 'superseded';
        await this.store.save(state);
        continue;
      }

      if (lastRequestAt > 0) {
        const wait = gapMs - (Date.now() - lastRequestAt);
        if (wait > 0) await sleep(wait);
      }
      lastRequestAt = Date.now();
      item.attempts += 1;

      try {
        await this.crm.upsert(item.recordId, item.objectType, fieldsToSend, item.operationId);
      } catch {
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

  async snapshot(): Promise<PersistedState> {
    return this.store.load();
  }

  private checkEvent(event: SyncEvent): void {
    const hasRequired = event.eventId && event.recordId && event.changedBy;
    const hasValidTime = Number.isFinite(Date.parse(event.occurredAt));

    if (!hasRequired || !hasValidTime) {
      throw new Error('Invalid event: eventId, recordId, changedBy and valid occurredAt are required');
    }

    this.checkFields(event.objectType, event.changedFields);
  }

  private checkFields(objectType: ObjectType, fields: FieldChanges): void {
    const allowed = ALLOWED_FIELDS[objectType];
    for (const field of Object.keys(fields)) {
      if (!allowed.includes(field)) {
        throw new Error(`Field ${field} is not allowed for ${objectType}`);
      }
    }
  }

  private isOurOwnWrite(state: PersistedState, event: SyncEvent): boolean {
    if (!event.originOperationId) return false;
    return state.outbox.some(op => op.operationId === event.originOperationId);
  }

  private nextDueItem(state: PersistedState): OutboxEntry | undefined {
    const now = Date.now();
    return state.outbox.find(op => op.status === 'pending' && Date.parse(op.nextAttemptAt) <= now);
  }

  private fieldsStillOwnedBy(state: PersistedState, item: OutboxEntry): FieldChanges {
    const result: FieldChanges = {};

    for (const [field, value] of Object.entries(item.changedFields)) {
      const current = this.getField(state, item.objectType, item.recordId, field);
      const stillOurs =
        current?.source === 'portal' &&
        current.value === value &&
        current.updatedAt === item.createdAt;

      if (stillOurs) result[field] = value;
    }

    return result;
  }

  private getField(
    state: PersistedState,
    objectType: ObjectType,
    recordId: string,
    field: string
  ): FieldState | undefined {
    return state.records[recordKey(objectType, recordId)]?.[field];
  }

  private setField(
    state: PersistedState,
    objectType: ObjectType,
    recordId: string,
    field: string,
    fieldState: FieldState
  ): void {
    const key = recordKey(objectType, recordId);
    state.records[key] ??= {};
    state.records[key][field] = fieldState;
  }

  private auditFromWebhook(
    event: SyncEvent,
    field: string,
    oldValue: FieldValue,
    newValue: FieldValue,
    outcome: AuditEntry['outcome']
  ): AuditEntry {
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
