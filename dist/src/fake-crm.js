export class FakeSalesforce {
    available = true;
    records = new Map();
    calls = [];
    async upsert(recordId, objectType, fields, operationId) {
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
