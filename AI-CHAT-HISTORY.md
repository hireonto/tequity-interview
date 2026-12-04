# AI chat history — Tequity Round 1 (working record)

**Important:** This file is a prepared working record with condensed assistant-response sections. It is NOT the unedited full transcript Tequity requested. It does not include hidden model reasoning or other ChatGPT conversations/external AI tools. Before submission, replace/augment it with the actual complete, unedited visible transcript of every AI chat used for this task. Do not submit this working record as if it were the required full history.

---

## User message 1

Hi Shivam,

Hope you are doing well.

Please find the problem statement for Round 1 attached. Kindly go through it as is.

Once done, please share the following within 24 hours of receiving this assignment, or before your interview call, whichever is earlier:

- Your design doc
- Full AI chat history
- Git repo

Please hit Reply All when submitting your deliverables so that all participants on this thread receive your submission.

The next round will be scheduled based on your performance.

Let us know if you have any questions or need any clarification.

## Assistant reply 1

This email is asking you to complete a **Round 1 technical assignment** as part of the interview process.

### What you need to submit

You have to share these three deliverables:

1. **Design Document** – Your complete solution architecture, technical approach, component breakdown, database design, APIs, workflows, and implementation decisions.
2. **Full AI Chat History** – Complete conversation history showing how you used AI during the assignment.
3. **Git Repository** – Your source code, implementation, README, and setup instructions.

### Important deadline

- Within 24 hours of receiving the assignment.
- If your interview call happens earlier, submit before the interview.
- Submit using **Reply All**, so everyone on the email thread receives your work.

### My recommendation

Let's approach this professionally. I can help you prepare all three deliverables:

- A production-quality technical solution.
- A detailed architecture/design document.
- A clean GitHub repository with proper documentation.
- An organized AI conversation history.

**Please upload the attached problem statement here.**

I'll first analyze the complete requirements, identify the expected solution, and then we'll build it step by step with a strong engineering approach.

## User message 2

[Uploaded attachment: Round1-Problem Statement.html]

## Assistant reply 2 (condensed working record; not verbatim)

I've reviewed the complete Round 1 assignment from Tequity. This is a **system design and engineering problem**, not simply a coding assignment.

The problem statement is titled **Two-way sync of customer and contact records**.

The most important thing: Tequity wants to evaluate how you think about distributed systems, data consistency, event processing, conflict resolution, reliability, and how you use AI during engineering.

Let's break down what they expect and how we should approach it.

# 1. What we need to build

**Two-way Salesforce ↔ Tequity Portal Sync**

- Salesforce → Webhook → Portal → PostgreSQL
- Portal → Sync Worker → Salesforce API

Core requirement: both systems should reflect changes within 30 seconds while preserving field-level history and preventing sync loops.

## 2. Requirements we must satisfy

- 5 million combined customer/contact records.
- 30-second worst-case sync while both systems are up.
- Salesforce API hard limit of 100 requests/second.
- Salesforce outage of 6 hours.
- Duplicate webhooks must be idempotent.
- Out-of-order events must not overwrite newer changes.
- Different-field concurrent edits must both survive.
- Same-field conflicts need one justified current value and retained history.
- Outbound updates must not loop back indefinitely.
- Pending Salesforce calls must survive process restarts.

## 3. The critical engineering decisions

1. Field-level conflict resolution rather than record-level last-write-wins.
2. Reliable event ordering and version metadata.
3. Idempotency for incoming events.
4. Transactional outbox for portal changes.
5. Durable queue for Salesforce downtime.
6. Rate limiting that counts retries.
7. Complete field-level audit history.

## Assistant reply 3 (condensed working record; not verbatim)

## 4. Recommended architecture

I recommend a modular architecture using Node.js, TypeScript, PostgreSQL, and a durable queue implemented with PostgreSQL-backed tables.

Proposed components:

1. Webhook Receiver — validate Salesforce events, authenticate requests, and acknowledge accepted events.
2. Inbound Event Processor — deduplicate events, check ordering, resolve field-level changes, and update PostgreSQL.
3. PostgreSQL — store current records, field versions, event inbox, audit history, and transactional outbox.
4. Outbound Sync Worker — claim pending outbox events, apply rate limits, call Salesforce APIs, retry failures, and record results.
5. Salesforce CRM — receives create/update operations through its official record API.

## 5. The hardest problem: conflict resolution

Example:

| Time | User | Field | Value |
|---|---|---|---|
| 10:00 | Salesforce sales user | Phone | 9876543210 |
| 10:01 | Portal finance user | City | Noida |
| 10:02 | Salesforce sales user | Phone | 9999999999 |

Final record: phone `9999999999`, city `Noida`.

Maintain independent version metadata for every field. Salesforce `occurredAt` alone may not be sufficiently reliable; request a source-side monotonic sequence or change version if available.

## 6. Illustrative outage calculation

Assume 20 portal-originated edits/second, an 80 requests/second operating cap, and a six-hour outage.

- Backlog: `20 × 6 × 60 × 60 = 432,000` operations.
- If 20 new edits/second continue after recovery, net drain is `80 − 20 = 60` operations/second.
- Recovery: `432,000 ÷ 60 = 7,200 seconds = 120 minutes`.

This is an explicit illustrative assumption, not a measured workload.

## 7. Deliverables checklist

- Design document following Tequity's prescribed outline.
- Assumptions and unanswered questions.
- Architecture diagram and API boundaries.
- Database schema and event-processing rules.
- Duplicate, out-of-order, loop-prevention and outage scenarios.
- Full unedited AI chat history.
- Git repository with meaningful individual commits.
- 10-minute architecture walkthrough.

## User message 3

isme code krna hain ki nahi ??

## Assistant reply 4 (condensed working record; not verbatim)

**Nahi, code karna mandatory nahi hai.** Tequity ke original problem statement ke according, program optional hai.

They explicitly say: “A program is optional. Code is not required, and we will not treat a missing program as a gap.”

Mandatory deliverables are the design document, full AI chat history, and Git repository with every commit. Working TypeScript code is optional.

The recommendation was to build a TypeScript + Node.js demo for duplicate webhook handling, out-of-order events, field-level conflict resolution, loop prevention, durable pending jobs during Salesforce outage, restart recovery, and rate limiting.

## User message 4

okay bnao

---

**Submission reminder:** Tequity explicitly asked for the full AI history unedited. Export/copy the actual conversation rather than relying on this summary. Add every other AI chat or tool transcript used for the assignment.
