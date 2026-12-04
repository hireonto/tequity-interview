export type ObjectType = 'Customer' | 'Contact';
export type Source = 'salesforce' | 'portal';
export type FieldValue = string | null;
export type FieldChanges = Record<string, FieldValue>;

export interface SyncEvent {
  eventId: string;
  recordId: string;
  objectType: ObjectType;
  occurredAt: string;
  changedBy: string;
  changedFields: FieldChanges;
  sourceSequence?: number;
  originOperationId?: string;
}

export interface FieldState {
  value: FieldValue;
  sourceSequence: number;
  updatedAt: string;
  actor: string;
  source: Source;
}

export interface AuditEntry {
  id: string;
  recordId: string;
  objectType: ObjectType;
  field: string;
  oldValue: FieldValue;
  newValue: FieldValue;
  actor: string;
  source: Source;
  occurredAt: string;
  sourceSequence: number;
  outcome: 'applied' | 'stale' | 'echo_suppressed';
}

export interface OutboxEntry {
  operationId: string;
  recordId: string;
  objectType: ObjectType;
  changedFields: FieldChanges;
  createdAt: string;
  status: 'pending' | 'sent' | 'superseded';
  attempts: number;
  nextAttemptAt: string;
}

export interface PersistedState {
  inboxEventIds: string[];
  records: Record<string, Record<string, FieldState>>;
  audit: AuditEntry[];
  outbox: OutboxEntry[];
  portalVersion: number;
}

export function emptyState(): PersistedState {
  return {
    inboxEventIds: [],
    records: {},
    audit: [],
    outbox: [],
    portalVersion: 0
  };
}
