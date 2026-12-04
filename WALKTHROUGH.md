# 10-minute Round 1 walkthrough

## 0:00–1:00 — Frame the problem

“We have two independent databases: Salesforce and the Tequity portal. Salesforce sends us webhooks; our portal calls Salesforce's record API. The hard parts are not HTTP calls—they are field-level ordering, duplicate delivery, loops, rate limits and recovery.”

## 1:00–2:00 — State assumptions first

- 20 portal-originated edits/second at peak; one Salesforce API request per edit.
- Webhooks are patches, not full snapshots.
- Salesforce `occurredAt` and portal database commit time are trusted UTC timestamps; ask for a source sequence to break ties.
- Ask Salesforce for replay/change-query support because events may be missed during the six-hour outage.
- Ask whether Salesforce can echo our operation correlation ID.

## 2:00–3:00 — Draw the two paths

Inbound: Salesforce → HTTPS webhook → authenticate/validate → one PostgreSQL transaction that deduplicates, applies changed fields, writes audit → 2xx.

Outbound: portal user → portal API → one transaction that updates field state, audit and outbox → worker → shared rate limiter → Salesforce record API.

Emphasize that the inbound webhook is applied synchronously before its transaction commits; the outbox is only for outbound work.

## 3:00–4:30 — Explain field-level conflicts

“Each field has its own current value and ordering metadata. A phone update does not overwrite city. Same-field updates compare a trusted UTC commit timestamp, a deterministic source tie-break, and a source sequence. Older events are retained as stale audit entries but do not replace the current value.”

Be explicit that timestamp comparison depends on bounded clock skew. If the business has field ownership rules, those may be better than global last-write-wins.

## 4:30–5:30 — Duplicate and out-of-order events

- Unique `eventId` in the inbox makes webhook retries idempotent.
- A per-field order tuple prevents a delayed old event from replacing a newer value.
- Different event IDs with identical content are not automatically duplicates.

## 5:30–6:30 — Prevent loops

“Salesforce-originated changes never create an outbound outbox row. Before sending, the worker skips any queued field value that has already been superseded locally. Portal-originated writes carry an operation ID. If Salesforce echoes that ID, we recognize the write and suppress it. We never rely only on value equality.”

## 6:30–8:00 — Outage arithmetic

- Six-hour backlog: `20 × 6 × 60 × 60 = 432,000` operations.
- 80 outbound requests/s minus 20 new operations/s = 60/s net drain.
- `432,000 ÷ 60 = 7,200 seconds = 120 minutes` to recover while new work continues.
- All pending work is in the PostgreSQL outbox; a process restart does not lose it.
- Salesforce-side changes whose webhooks never arrive require replay/change-query reconciliation. Without that API, there is an acknowledged gap.

## 8:00–9:00 — Scale and operations

- PostgreSQL indexed by record/field, inbox status and outbox next-attempt time.
- Claim work with `FOR UPDATE SKIP LOCKED` and leases.
- Shared distributed token bucket at 80 RPS, counting retries and honoring `Retry-After`.
- Watch oldest outbox age, API rate/throttles, and inbound processing lag.

## 9:00–10:00 — Demo and trade-offs

Run `npm run demo`, then `npm test`. Show duplicate delivery, stale event, independent field merge, Salesforce unavailable, engine restart and recovered outbox. The tests also prove that an older pending portal operation is skipped after a newer Salesforce field change. A network request already in flight still needs Salesforce conditional-write support or reconciliation to close the final race. Close by distinguishing the local JSON demo adapter from production PostgreSQL and naming the open questions.
