import { FieldChanges, ObjectType } from './types.js';

interface CrmRecord {
  objectType: ObjectType;
  fields: FieldChanges;
}

interface CrmCall {
  recordId: string;
  fields: FieldChanges;
  operationId: string;
}

export class FakeSalesforce {
  available = true;
  readonly records = new Map<string, CrmRecord>();
  readonly calls: CrmCall[] = [];

  async upsert(recordId: string, objectType: ObjectType, fields: FieldChanges, operationId: string): Promise<void> {
    if (!this.available) {
      throw new Error('FAKE_SALESFORCE_UNAVAILABLE');
    }

    const existing = this.records.get(recordId);
    this.records.set(recordId, {
      objectType,
      fields: { ...existing?.fields, ...fields }
    });
    this.calls.push({ recordId, fields: { ...fields }, operationId });
  }
}
