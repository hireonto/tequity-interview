export function emptyState() {
    return {
        inboxEventIds: [],
        records: {},
        audit: [],
        outbox: [],
        portalVersion: 0
    };
}
