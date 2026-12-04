# Tequity Round 1 — Two-way customer/contact sync

A small TypeScript reference implementation and design for synchronizing Salesforce customers/contacts with a Tequity portal.

## Requirements

- Node.js 20 or newer
- npm

## Run

```bash
npm install
npm run demo
```

The demo uses a fake Salesforce adapter and writes durable state to `.demo-data/state.json`. It resets that demo directory at the start of each run.

## Verify

```bash
npm test
npm run typecheck
```

## Project layout

- `DESIGN.md` — complete design document following the assignment's requested outline.
- `src/sync-engine.ts` — inbound webhook handling, field-level conflict checks, portal writes, transactional-outbox analogue and retry worker.
- `src/store.ts` — atomic JSON snapshot persistence for a single-process demo.
- `src/fake-crm.ts` — fake Salesforce record API.
- `src/demo.ts` — end-to-end demonstration, including outage and restart.
- `test/` — automated tests for duplicate delivery, event ordering, independent field changes, stale-outbox suppression, outage recovery and loop prevention.

## Important production boundary

The JSON snapshot is intentionally a local, single-process demo adapter. It is not suitable for 5 million production records or multiple replicas. Production storage must be PostgreSQL, with the inbox insert, field updates, audit writes and outbox insert committed in database transactions. Multiple workers should claim outbox rows with `FOR UPDATE SKIP LOCKED`, and all workers must share a distributed rate limiter.

The design assumes Salesforce `occurredAt` is a trustworthy source commit timestamp and recommends a monotonic `sourceSequence` as a tie-break. Confirm the clock-skew, sequence, webhook replay/reconciliation and correlation-ID capabilities with the client before production sign-off.

## Submission notes

- `AI-CHAT-HISTORY.md` is a working record only; assistant sections are condensed. Tequity asked for the complete, unedited history, so replace/augment it with the actual full visible transcript of every AI chat/tool used before submitting.
- Git commits in this generated starter repository are marked as AI-assisted scaffold commits. Review every decision, make your own changes, and add your own commits under your verified Git identity before sharing.
