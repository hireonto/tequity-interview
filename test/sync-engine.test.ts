import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeSalesforce } from '../src/fake-crm.js';
import { JsonStore } from '../src/store.js';
import { SyncEngine } from '../src/sync-engine.js';
import { SyncEvent } from '../src/types.js';

interface Setup {
  store: JsonStore;
  crm: FakeSalesforce;
  engine: SyncEngine;
}

async function withEngine(run: (setup: Setup) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'tequity-sync-'));
  const store = new JsonStore(join(dir, 'state.json'));
  const crm = new FakeSalesforce();
  try {
    await run({ store, crm, engine: new SyncEngine(store, crm, 100) });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function webhook(eventId: string, version: number, changedFields: Record<string, string>): SyncEvent {
  return {
    eventId,
    recordId: 'c-1',
    objectType: 'Contact',
    occurredAt: new Date(1_000 + version * 1_000).toISOString(),
    changedBy: 'sales@example.test',
    sourceSequence: version,
    changedFields
  };
}

function setCity(engine: SyncEngine, city: string) {
  return engine.editFromPortal({
    recordId: 'c-1',
    objectType: 'Contact',
    editedBy: 'finance@example.test',
    changedFields: { city }
  });
}

test('duplicate webhook is idempotent', () => withEngine(async ({ engine }) => {
  const evt = webhook('evt-1', 1, { phone: '111' });

  assert.equal(await engine.receiveSalesforceWebhook(evt), 'accepted');
  assert.equal(await engine.receiveSalesforceWebhook(evt), 'duplicate');
  assert.equal((await engine.snapshot()).audit.length, 1);
}));

test('out-of-order older field version is audited but does not overwrite', () => withEngine(async ({ engine }) => {
  await engine.receiveSalesforceWebhook(webhook('evt-2', 2, { phone: 'new' }));
  await engine.receiveSalesforceWebhook(webhook('evt-1', 1, { phone: 'old' }));

  const state = await engine.snapshot();
  assert.equal(state.records['Contact:c-1'].phone.value, 'new');
  assert.equal(state.audit.filter(a => a.outcome === 'stale').length, 1);
}));

test('different fields survive independently', () => withEngine(async ({ engine }) => {
  await engine.receiveSalesforceWebhook(webhook('evt-phone', 2, { phone: '123' }));
  await setCity(engine, 'Noida');

  const contact = (await engine.snapshot()).records['Contact:c-1'];
  assert.equal(contact.phone.value, '123');
  assert.equal(contact.city.value, 'Noida');
}));

test('portal outbound operation survives Salesforce outage and process restart', () => withEngine(async ({ store, crm, engine }) => {
  await setCity(engine, 'Noida');

  crm.available = false;
  await engine.drainOutbox();
  assert.equal((await engine.snapshot()).outbox[0].status, 'pending');

  crm.available = true;
  const restarted = new SyncEngine(store, crm, 100);
  const state = await restarted.snapshot();
  state.outbox[0].nextAttemptAt = new Date(0).toISOString();
  await store.save(state);

  assert.equal(await restarted.drainOutbox(), 1);
  assert.equal((await restarted.snapshot()).outbox[0].status, 'sent');
  assert.equal(crm.records.get('c-1')?.fields.city, 'Noida');
}));

test('inbound event is not echoed to outbound queue', () => withEngine(async ({ engine }) => {
  await engine.receiveSalesforceWebhook(webhook('evt-in', 1, { phone: '123' }));
  assert.equal((await engine.snapshot()).outbox.length, 0);
}));

test('webhook echo carrying outbound operation id is suppressed', () => withEngine(async ({ engine }) => {
  const operationId = await setCity(engine, 'Noida');
  const echo = { ...webhook('evt-echo', 2, { city: 'Noida' }), originOperationId: operationId };

  assert.equal(await engine.receiveSalesforceWebhook(echo), 'echo_suppressed');
  assert.equal((await engine.snapshot()).outbox.length, 1);
}));

test('a stale pending portal outbox cannot overwrite a newer Salesforce field value', () => withEngine(async ({ crm, engine }) => {
  const operationId = await setCity(engine, 'Noida');

  await engine.receiveSalesforceWebhook({
    eventId: 'evt-newer-city',
    recordId: 'c-1',
    objectType: 'Contact',
    occurredAt: new Date(Date.now() + 60_000).toISOString(),
    changedBy: 'sales@example.test',
    sourceSequence: 3,
    changedFields: { city: 'Gurugram' }
  });

  assert.equal(await engine.drainOutbox(), 0);

  const state = await engine.snapshot();
  assert.equal(state.records['Contact:c-1'].city.value, 'Gurugram');
  assert.equal(state.outbox.find(op => op.operationId === operationId)?.status, 'superseded');
  assert.equal(crm.calls.length, 0);
}));
