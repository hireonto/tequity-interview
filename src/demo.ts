import { rm } from 'node:fs/promises';
import { FakeSalesforce } from './fake-crm.js';
import { JsonStore } from './store.js';
import { SyncEngine } from './sync-engine.js';
import { PersistedState, SyncEvent } from './types.js';

const DEMO_RATE = 20;
const dataDir = new URL('../.demo-data/', import.meta.url).pathname;
const contactId = '003-CONTACT-1';

function step(title: string) {
  console.log(`\n${title}`);
}

function currentValues(state: PersistedState) {
  const fields = state.records[`Contact:${contactId}`] ?? {};
  return Object.fromEntries(Object.entries(fields).map(([name, f]) => [name, f.value]));
}

function pendingCount(state: PersistedState) {
  return state.outbox.filter(op => op.status === 'pending').length;
}

await rm(dataDir, { recursive: true, force: true });

const store = new JsonStore(`${dataDir}state.json`);
const crm = new FakeSalesforce();
let engine = new SyncEngine(store, crm, DEMO_RATE);

const baseEvent = {
  recordId: contactId,
  objectType: 'Contact' as const,
  occurredAt: new Date().toISOString(),
  changedBy: 'sales.user@client.example'
};

step('1) Accept newest Salesforce field update');
const newer: SyncEvent = {
  ...baseEvent,
  eventId: 'evt-newer',
  sourceSequence: 2,
  changedFields: { phone: '+919999999999' }
};
console.log('result:', await engine.receiveSalesforceWebhook(newer));
console.log('duplicate delivery:', await engine.receiveSalesforceWebhook(newer));

step('2) Older event arrives late; it must not overwrite phone');
const older: SyncEvent = {
  ...baseEvent,
  eventId: 'evt-older',
  sourceSequence: 1,
  changedFields: { phone: '+919888888888' }
};
console.log('result:', await engine.receiveSalesforceWebhook(older));

step('3) Portal changes city; the transaction also persists an outbound operation');
const operationId = await engine.editFromPortal({
  recordId: contactId,
  objectType: 'Contact',
  editedBy: 'finance.user@client.example',
  changedFields: { city: 'Noida' }
});
console.log('operationId:', operationId);

step('4) Salesforce goes down; worker attempts and keeps the pending operation on disk');
crm.available = false;
await engine.drainOutbox();
console.log('pending after failure:', pendingCount(await engine.snapshot()));

step('5) Simulate process restart; new engine reads the same durable state');
engine = new SyncEngine(store, crm, DEMO_RATE);
crm.available = true;

const recovered = await engine.snapshot();
for (const op of recovered.outbox) {
  if (op.status === 'pending') op.nextAttemptAt = new Date(0).toISOString();
}
await store.save(recovered);
console.log('sent after restart:', await engine.drainOutbox());

step('6) Final state');
const finalState = await engine.snapshot();
console.log('current contact:', currentValues(finalState));
console.log('audit entries:', finalState.audit.length);
console.log('outbox statuses:', finalState.outbox.map(op => op.status));
console.log('fake Salesforce record:', crm.records.get(contactId));

console.log('\nDemo completed. Inspect .demo-data/state.json for durable inbox, audit and outbox state.');
