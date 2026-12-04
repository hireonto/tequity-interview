# Tequity Round 1 — Two-way sync of customer and contact records

**Status:** Proposed design + runnable reference demo  
**Scope:** Tequity portal side only; Salesforce remains an external system.  
**Implementation:** TypeScript / Node.js 20+, fake Salesforce, durable local JSON snapshot for the demo.

## 1. Assumptions and questions

### Working assumptions

1. **Peak write rate:** Assume 20 portal-originated record edits/second at peak, with one Salesforce record API request per outbox operation. This is deliberately explicit and must be replaced with measured client traffic. A bulk API could change the request arithmetic, but the brief only guarantees create/update record operations.
2. **Webhook payload:** Treat `changedFields` as a patch containing only fields changed by that event. If Salesforce sends a full record, the adapter must calculate the changed-field diff against the last known Salesforce snapshot and emit only actual changes; unchanged fields must never be assigned the event's timestamp/version.
3. **Ordering:** Trust Salesforce `occurredAt` as the source commit time, and generate portal `occurredAt` using the PostgreSQL server clock at commit. Require UTC timestamps and ask Salesforce for a monotonic `sourceSequence` per record (or per record/field) to break same-timestamp ties and detect same-source reordering. Compare `(occurredAt, source-priority, sourceSequence)` lexicographically. This assumes clock skew between Salesforce and PostgreSQL is bounded and monitored. If this cannot be guaranteed, a shared ordering/version contract is needed; arrival time alone is not sufficient.
4. **Portal concurrent edits:** PostgreSQL row locks / optimistic version checks serialize updates to a record-field version. The portal server, not the browser, supplies the actor from the authenticated session and the timestamp.
5. **API semantics:** A Salesforce upsert/update call is idempotent for the external record ID. Every outbound operation carries an `operationId` in a correlation field or other supported metadata that can be returned in a webhook. Confirm whether Salesforce can echo this correlation value.
6. **Webhook delivery:** Salesforce retries failed webhook deliveries, but the brief does not guarantee replay of every event after an extended outage. We persist every event we receive and explicitly plan a reconciliation process for missed events.
7. **Deletes:** Out of scope, as stated in the brief.

### Questions before production sign-off

| Question | Current assumption | What changes if the answer differs? |
|---|---|---|
| What is the real peak and quiet-hour edit rate? | 20 portal edits/s peak | Recalculate queue capacity, API budget, recovery time and worker count. |
| Are webhook fields a patch or a full record? | Patch | Full records require diffing against a source snapshot; never treat all fields as newly edited. |
| Can Salesforce provide a reliable sequence / replay cursor / change feed? | `occurredAt` plus sequence; reconciliation API to be confirmed | Without a replay/change query, missed Salesforce-side changes during the outage cannot be recovered reliably. |
| Can Salesforce include our `operationId` in its webhook echo? | Yes, via correlation metadata | If not, use a durable outbound-write ledger plus a source marker / integration user and exact correlation strategy; value equality alone is unsafe. |
| What is the required same-field conflict policy? | Latest trusted commit timestamp wins; deterministic tie-break | A business-authority policy (e.g. Finance owns billing city) may supersede timestamp order. |
| Are multiple Salesforce requests needed per edit? | One record API call per outbox operation | Recompute the 100 RPS budget using actual call fan-out and retries. |
| Can portal users edit the same field concurrently? | Yes; database serialization determines commit order | UI may need optimistic concurrency feedback (409 / conflict view) instead of silent overwrite. |
| Are customer/contact IDs stable across both systems? | Salesforce IDs are mapped to stable portal IDs | Add an external-ID mapping table and explicit create/link workflow if not. |

## 2. Systems, callers, network boundary and interfaces

There are three parties: Salesforce CRM, Tequity portal + PostgreSQL, and the public internet between them. HTTPS is the only system-to-system path.

- **Inbound:** Salesforce calls `POST /integrations/salesforce/webhooks` over HTTPS. The endpoint authenticates and validates the request, then applies the field patch and records the deduplication receipt/audit in one database transaction before acknowledging it. Inbound application is synchronous; it is not merely queued for later application.
- **Outbound:** A portal user saves a record in the portal. The portal API writes the field changes, audit rows and outbox operation in one PostgreSQL transaction. An outbound worker calls Salesforce's official record create/update API over HTTPS.
- Neither end user calls the other application directly.

```mermaid
flowchart LR
  SU[Sales user] --> SF[Salesforce CRM]
  FU[Finance / CS user] --> PORTAL[Tequity portal API]
  SF -->|HTTPS webhook| WH[Webhook receiver + validator]
  WH -->|single transaction: dedupe + apply + audit| DB[(Postgres inbox + records + field versions + audit)]
  PORTAL -->|transaction| DB
  PORTAL --> OUTBOX[(Postgres outbox)]
  OUTBOX --> OW[Outbound worker + distributed rate limiter]
  OW -->|HTTPS record API| SF
```

**Service boundary choice:** One deployable TypeScript service initially, with a synchronous webhook request handler and a separate outbound worker process/command. The webhook handler validates and applies the event in one transaction; it is not deferred to an inbound queue. The outbound worker consumes durable PostgreSQL outbox rows. This keeps inbound correctness explicit while isolating outbound retries from request latency.

### Interfaces

- **Salesforce → Tequity:** `POST /integrations/salesforce/webhooks` with the supplied event shape plus `sourceSequence` and optional `originOperationId`. Responses: `200 {"status":"applied"}` or `200 {"status":"duplicate"}` after durable commit; `400` for invalid schema/fields; `401/403` for failed authentication; retryable `5xx` if the database cannot commit.
- **Portal → Tequity:** authenticated `PATCH /api/customers/:id` or `PATCH /api/contacts/:id` with `{ "changedFields": { ... } }`. The server derives `editedBy` and commit time from trusted server context. Response includes the current record version and operation ID.
- **Tequity → Salesforce:** outbound worker invokes Salesforce's documented record create/update API using the Salesforce record ID or configured external ID. Exact Salesforce API version, external-ID field and correlation field are integration configuration to confirm with the client; they are not specified in the brief.

## 3. Subproblems and build order

1. **Identity and field mapping:** Define object types, allowed fields, stable external IDs, and customer/contact relationship mapping.
2. **Field-level ordering/conflict policy:** Most correctness-sensitive area; define timestamp/sequence tuple and tie-break before coding.
3. **Synchronous inbound application:** Authenticate, validate, deduplicate and apply each webhook atomically before returning success.
4. **Transactional portal write + outbox:** Ensure no committed portal edit can be lost before Salesforce delivery.
5. **Outbound worker controls:** Rate limit, retries, backoff, dead-letter handling and restart recovery.
6. **Loop prevention and audit:** Correlate writes and preserve all attempted/applied/stale changes.
7. **Reconciliation and operations:** Detect webhook gaps, metrics, alerts, replay and repair tooling.

## 4. Data stored

Production PostgreSQL tables (illustrative columns):

- `customers(id, salesforce_id UNIQUE, name, status, owner, created_at, updated_at)`
- `contacts(id, salesforce_id UNIQUE, full_name, phone, email, city, owner, customer_id, created_at, updated_at)`
- `field_versions(object_type, record_id, field_name, value_json, occurred_at, source, source_sequence, actor, PRIMARY KEY(object_type, record_id, field_name))` — current accepted value and ordering metadata per field.
- `sync_inbox(event_id PRIMARY KEY, object_type, record_id, payload_json, received_at, status, attempts, last_error)` — durable webhook deduplication and processing state.
- `sync_outbox(operation_id PRIMARY KEY, object_type, record_id, changed_fields_json, created_at, status, attempts, next_attempt_at, last_error)` — durable outbound requests.
- `field_audit(id, object_type, record_id, field_name, old_value, new_value, actor, source, occurred_at, source_sequence, outcome, event_or_operation_id)` — append-only history.
- `integration_write_ledger(operation_id PRIMARY KEY, object_type, record_id, fields_json, sent_at, response_id)` — correlates our outbound write with its webhook echo.
- `record_id_map(object_type, portal_id, salesforce_id UNIQUE)` if the portal's primary IDs are not Salesforce IDs.

Indexes: inbox `(status, received_at)`, outbox `(status, next_attempt_at, created_at)`, audit `(object_type, record_id, field_name, occurred_at)`, and field versions primary key. Partition high-volume audit/inbox tables by time after measuring retention and query patterns. Keep audit append-only and restrict update/delete permissions.

The demo uses an atomically replaced JSON state file so it runs with Node.js alone. This is intentionally a single-process teaching adapter, not the production storage choice.

## 5. Inbound path: webhook to PostgreSQL

1. Verify Salesforce signature / mTLS or a rotating shared secret; enforce TLS, request size limits and schema validation.
2. Validate event ID, object type, record ID, actor, UTC `occurredAt`, optional sequence and allow-listed changed fields.
3. Begin one transaction. Insert the deduplication receipt into `sync_inbox` with unique `event_id`. If conflict, return duplicate acknowledgement without applying again. Do not acknowledge yet.
4. In that same transaction, lock the target record's field-version rows (or use an atomic conditional upsert). For each changed field, compare the incoming order tuple with the stored tuple.
5. If incoming tuple is newer, update that field only and append an `applied` audit entry. If older, preserve current value and append a `stale` audit entry. If equal, apply a deterministic tie-break or mark as duplicate/conflict according to the source sequence contract.
6. Mark the inbox receipt processed and commit the inbox receipt, field changes and audit rows atomically. This satisfies the brief's requirement to apply the webhook before anything is committed/stored as an accepted event. Do not create an outbound outbox row for a Salesforce-originated change.
7. Return 2xx only after the transaction commits. If the database is unavailable, return a retryable non-2xx response.

## 6. Outbound path: portal edit to Salesforce API

1. Authenticate portal user; derive `editedBy` from the server-side identity, never trust a caller-supplied actor string.
2. In one PostgreSQL transaction, lock the field-version rows, write changed fields and server-generated UTC commit timestamp/sequence, append audit entries, and insert one outbox operation with a UUID `operation_id`.
3. Worker claims eligible outbox rows with `FOR UPDATE SKIP LOCKED` and a lease/claim timeout so multiple workers do not send the same row concurrently.
4. A distributed token-bucket limiter caps all workers together at 80 requests/second (below the 100 RPS hard cap). Count every attempt, including retries. Honor Salesforce `Retry-After` / rate-limit responses and reduce concurrency dynamically.
5. Before sending, re-check each outbox field against the current field version. Send only fields whose current value and timestamp still match that exact portal operation; mark fully superseded operations without calling Salesforce. Serialize outbound work per record so older operations are not intentionally sent after newer ones.
6. Call the Salesforce create/update record API using the stable external ID and include the operation correlation ID if supported. On success, mark outbox sent and write the integration ledger. On transient failure, exponential backoff with jitter; on permanent validation failure, dead-letter and alert.
7. If Salesforce accepts a request but the worker crashes before marking it sent, retry may happen. Therefore the Salesforce operation must be idempotent by external ID and correlation ID. Do not assume exactly-once delivery over HTTP. There is still a race if a newer CRM edit arrives while an older outbound HTTP request is already in flight. Ask whether Salesforce supports conditional writes/version preconditions. If it does not, use reconciliation/read-after-write to detect and correct a stale late write; the brief does not specify an API that can make this race impossible.

## 7. Same-record and same-field conflict rule

**Different fields:** Merge independently. A phone edit and city edit touch different field-version rows, so both survive regardless of which record update arrives first.

**Same field:** Compare a deterministic order tuple:

`(occurredAt UTC, sourcePriority, sourceSequence)`

- `occurredAt` is Salesforce's event commit timestamp for Salesforce changes and PostgreSQL's server commit timestamp for portal changes.
- `sourcePriority` is a documented deterministic tie-break only when timestamps are identical; this design gives Salesforce priority over the portal for an exact timestamp tie.
- `sourceSequence` breaks ties within a source and detects reordering when timestamps have the same precision.
- The lexicographically newer tuple becomes current. For an exact timestamp tie, Salesforce wins; within the same source, the higher sequence wins. Every candidate, including stale candidates, is appended to audit history.

This policy is only as trustworthy as the source clocks and event sequence. The sample payload has `occurredAt` but no sequence; adding a sequence is a recommended contract extension. If Salesforce cannot provide one, rely on timestamp ordering with a monitored clock-skew bound and document that two same-timestamp edits cannot be perfectly ordered. If the business requires field ownership (e.g. Finance exclusively owns city), use that policy instead of global last-write-wins.

Portal saves use a database transaction and row lock / optimistic compare-and-swap. If two portal users save the same field concurrently, the database commit order generates the server sequence; the later committed save wins under this policy, while both edits remain in audit.

## 8. Duplicate webhook rule

`sync_inbox.event_id` is unique. Insert-first deduplication makes retries idempotent: a repeated `eventId` is acknowledged but never reapplied or audited twice. Retain event IDs at least as long as Salesforce can retry/replay; for this exercise retain indefinitely or archive IDs into a compact dedupe table. Different event IDs with identical content are not automatically duplicates because they may represent two legitimate edits.

## 9. Out-of-order webhook rule

The field's stored order tuple is checked independently for every changed field. If an older event arrives after a newer event, it is written to audit as `stale` and does not replace the current value. This avoids using webhook arrival order as edit order. The source sequence is required to resolve same-timestamp events from the same source reliably.

## 10. Sync-loop prevention

- A Salesforce-originated webhook only updates local state; it never creates an outbound operation.
- A portal-originated write gets a unique `operationId`; the outbound worker stores it in an integration write ledger and sends it as correlation metadata if Salesforce supports that field.
- When the matching webhook returns, the receiver recognizes the operation ID, records an `echo_suppressed` audit/receipt and does not create another outbound write.
- Do not suppress based only on equal field values: two different users may intentionally set the same value, and value equality is not proof of origin.
- If Salesforce cannot echo correlation metadata, use a dedicated integration user plus a durable pending-write ledger and compare record/field/value within a bounded window as a fallback only; this is weaker and must be called out as an unresolved integration risk.

## 11. Six-hour outage, durability and recovery arithmetic

**Assumptions:** 20 portal-originated edits/second during the outage; one Salesforce API request per edit; worker cap 80 requests/second; live portal edits continue at 20/second after recovery; no bulk API optimization.

Backlog created during six hours:

`20 edits/s × 6 × 60 × 60 = 432,000 pending API operations`

During recovery, 80 requests/s are available, while new work continues to arrive at 20 requests/s:

`net drain = 80 − 20 = 60 operations/s`

`recovery = 432,000 ÷ 60 = 7,200 seconds = 120 minutes`

If new portal writes stop during recovery, best-case drain is `432,000 ÷ 80 = 5,400 seconds = 90 minutes`. The 120-minute result is the conservative stated workload including continuing writes.

**What is on disk:** portal record changes, field versions, audit rows and outbox operations commit atomically in PostgreSQL. A worker restart does not lose pending operations. Retry count, next attempt time, last error and operation ID are persisted. Do not keep the only copy of work in process memory.

**Salesforce-side edits during outage:** the brief explicitly says webhooks may never arrive. An outbox cannot reconstruct changes we never received. Ask for a Salesforce change-data capture replay cursor, event replay, or a queryable modified-since endpoint. On recovery, reconcile all records changed since the last durable watermark, diff them field-by-field and feed them through the same conflict resolver. If Salesforce exposes none of these, this is a known data-loss gap that cannot be solved from the portal alone.

## 12. Three operational numbers and alert thresholds

1. **Oldest pending outbox age:** alert at 20 seconds (SLO is 30 seconds while Salesforce is healthy); page if above 30 seconds for 2 minutes.
2. **Outbound API rate / throttling:** hard guardrail 80 requests/s across all workers; alert on any Salesforce 429 / rate-limit response or if the limiter approaches 95% of its configured budget for 5 minutes.
3. **Inbound event lag / webhook processing lag:** alert if p95 receive-to-apply exceeds 10 seconds or oldest unprocessed inbox event exceeds 20 seconds. Also track duplicate and stale-event rates as diagnostic metrics.

## 13. Out of scope for this weekend

Deletes, Salesforce login screens, visual UI, second region, real Salesforce load test, production deployment, bulk API optimization, and complete production-grade PostgreSQL migration/operations. The reference demo uses a fake CRM and a local JSON snapshot only. It also skips outbox fields superseded by a newer accepted local value before sending; the in-flight network race still needs Salesforce conditional-write or reconciliation support. Production must replace the demo store with PostgreSQL transactions and a shared rate limiter.

---

## Demo coverage

Run `npm install && npm run demo` to see:

- duplicate webhook delivery (deduped by event ID),
- older event after newer event (stale event retained in audit),
- field-level merge (phone from Salesforce and city from portal),
- portal outbox item retained while fake Salesforce is unavailable,
- process/engine restart reading durable pending work and successfully draining it.

Run `npm test` for automated checks. Run `npm run typecheck` for TypeScript validation.
