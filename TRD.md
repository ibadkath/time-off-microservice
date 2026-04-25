# Technical Requirement Document — Time-Off Microservice

**Version:** 1.0  
**Date:** April 2026  
**Status:** Implemented

---

## 1. Overview

This document describes the design, requirements, challenges, and implementation decisions for the **Time-Off Microservice** — a NestJS service that manages employee time-off requests while keeping balances synchronized with an external Human Capital Management (HCM) system.

The core design principle is **defensive synchronization**: the service maintains a local copy of balances to provide instant validation and feedback, while treating the HCM as the absolute source of truth. Any conflict between local state and HCM state is always resolved in favour of the HCM.

---

## 2. Functional Requirements

### 2.1 Balance Management
- Store a time-off balance for each unique `(employeeId, locationId)` pair.
- Support upsert operations so balances can be seeded manually or overwritten by batch sync.
- Expose lookup endpoints for individual and aggregate balance queries.

### 2.2 Time-Off Request Lifecycle
Requests must move through the following states:

| Status | Meaning |
|--------|---------|
| `PENDING` | Request accepted locally; HCM call in progress |
| `SYNCED` | HCM confirmed the request; balance deduction is permanent |
| `REJECTED` | HCM rejected the request; local balance has been fully restored |
| `APPROVED` | Reserved for future manager-approval workflows |

### 2.3 Defensive Local Validation
Before calling the HCM, the service must check the local balance and immediately return a `400 Bad Request` if the requested days exceed the available balance. This prevents unnecessary HCM calls and gives users instant feedback even if the HCM is slow or unavailable.

### 2.4 Real-Time Synchronization
Every approved time-off request must be forwarded to the HCM's real-time API. If the HCM rejects the request for any reason (business rule violation, network error, etc.), the service must atomically revert the local balance deduction and mark the request as `REJECTED`.

### 2.5 Batch Reconciliation
The HCM periodically sends a full corpus of employee balances (for example, after processing work-anniversary bonuses). The service must accept this payload via a dedicated endpoint and overwrite local balances to match the HCM values exactly.

---

## 3. Non-Functional Requirements

| Concern | Requirement |
|---------|-------------|
| Data integrity | No balance must ever go negative due to concurrent requests (no double-spending) |
| Atomicity | Balance deduction and request creation must succeed or fail together |
| Rollback safety | A failed HCM sync must always result in a fully restored local balance |
| Testability | All HCM interactions must be replaceable with a configurable mock |
| Portability | Must run without an external database server |

---

## 4. Proposed Architecture

### 4.1 Technology Stack

| Layer | Choice | Rationale |
|-------|--------|-----------|
| Framework | NestJS | Decorator-driven architecture, built-in DI, first-class TypeORM and HTTP module support |
| Database | SQLite (via `sqlite3` npm package) | Embedded, zero-config, sufficient for single-instance workloads |
| ORM | TypeORM | Schema synchronization, entity lifecycle, raw query escape-hatch |
| HTTP client | `@nestjs/axios` (wraps axios) | Promise-based, integrable with NestJS DI |
| Validation | `class-validator` + `class-transformer` | Declarative DTO validation via NestJS global pipe |

### 4.2 Database Schema

#### `balances`
| Column | Type | Constraints |
|--------|------|-------------|
| `id` | INTEGER | Primary Key, auto-increment |
| `employeeId` | VARCHAR | NOT NULL |
| `locationId` | VARCHAR | NOT NULL |
| `amount` | DECIMAL(10,2) | NOT NULL |

**Unique index:** `(employeeId, locationId)`

#### `time_off_requests`
| Column | Type | Constraints |
|--------|------|-------------|
| `id` | INTEGER | Primary Key, auto-increment |
| `employeeId` | VARCHAR | NOT NULL |
| `locationId` | VARCHAR | NOT NULL |
| `status` | VARCHAR | NOT NULL, default `PENDING` |
| `days` | DECIMAL(10,2) | NOT NULL |
| `createdAt` | DATETIME | Auto-set on insert |

### 4.3 API Surface

| Method | Path | Description |
|--------|------|-------------|
| POST | `/balances` | Create or update a balance record |
| GET | `/balances` | List all balances |
| GET | `/balances/lookup` | Get balance for a specific employee + location |
| POST | `/time-off` | Submit a time-off request |
| GET | `/time-off` | List all requests |
| GET | `/time-off/:id` | Get a single request |
| POST | `/sync/batch` | Receive full HCM corpus and reconcile local balances |

### 4.4 Request Flow

```
Client → POST /time-off
           │
           ▼
    ┌──────────────────────────────────┐
    │  AsyncMutex (serializes writes)  │
    │                                  │
    │  BEGIN TRANSACTION               │
    │  SELECT balance WHERE emp+loc    │
    │  IF amount < days → ROLLBACK     │──▶ 400 Insufficient balance
    │  UPDATE balance SET amount - days│
    │  INSERT request (PENDING)        │
    │  COMMIT                          │
    └──────────────────────────────────┘
           │
           ▼
    Call HCM real-time API
           │
     ┌─────┴─────┐
     │           │
   Success     Failure
     │           │
     ▼           ▼
 status=SYNCED  ┌──────────────────────┐
 return 201     │  AsyncMutex          │
                │  BEGIN TRANSACTION   │
                │  UPDATE balance +days│
                │  UPDATE request      │
                │    status=REJECTED   │
                │  COMMIT              │
                └──────────────────────┘
                return 400
```

---

## 5. Challenges & Solutions

### Challenge 1 — Preventing Double-Spending Under Concurrency

**Problem:** Two simultaneous requests for the same employee with a balance of 5 days, each requesting 4 days. Without protection, both could read balance=5, both pass the check, and both deduct — resulting in a balance of -3.

**Root cause:** The read-check-deduct sequence is three separate operations with a gap between them during which another request can read the same stale balance.

**Solution implemented:** An `AsyncMutex` (promise-chaining queue) in `TimeOffService` serializes all `checkAndDeduct` transactions. Tasks are chained: each starts only after the previous one settles, regardless of success or failure.

```typescript
class AsyncMutex {
  private tail: Promise<void> = Promise.resolve();

  use<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.tail.then(() => fn());
    this.tail = result.then(() => {}, () => {});
    return result;
  }
}
```

The mutex only wraps the database transaction. The HCM call runs outside it, so requests for different employees can call the HCM concurrently without blocking each other.

**Why not `SELECT FOR UPDATE`?** SQLite does not support row-level locking. `SELECT FOR UPDATE` is silently ignored. Relying on it would have given a false sense of safety.

**Why not `BEGIN IMMEDIATE`?** See Challenge 2 below.

---

### Challenge 2 — SQLite's Single Shared Connection Breaks Concurrent Transactions

**Problem:** TypeORM's async `sqlite3` driver uses a single underlying database connection shared across all query runners. When two concurrent HTTP requests both call `BEGIN TRANSACTION` on the same connection, the second one throws:

```
SQLITE_ERROR: cannot start a transaction within a transaction
```

This caused all concurrency tests to return HTTP 500 instead of the expected 400/201 split.

**Attempted approach:** Using `BEGIN IMMEDIATE` via a raw `QueryRunner` to acquire an exclusive write lock upfront. This is the standard pattern for preventing TOCTOU races in SQLite. However, since all query runners share the same connection, the second `BEGIN IMMEDIATE` still collided with the first.

**Solution implemented:** The `AsyncMutex` described in Challenge 1 also solves this problem as a side-effect. By ensuring only one `dataSource.transaction()` call is active at a time, there is never a second `BEGIN` while the first transaction is open. The single-connection constraint becomes an asset rather than a liability — operations are correctly serialized.

---

### Challenge 3 — Native Module Compilation Failure

**Problem:** The initial implementation used `better-sqlite3`, a high-performance synchronous SQLite driver that requires native C++ compilation via `node-gyp`. On the target Windows environment, the required build tools (Visual Studio C++ toolchain) were absent, causing the install to fail:

```
npm error gyp ERR! not ok
```

**Solution implemented:** Switched to the `sqlite3` npm package, which ships prebuilt binaries for common Node.js versions and platforms. This required changing:
- The TypeORM `type` from `'better-sqlite3'` to `'sqlite'`
- The test helper database config accordingly

The trade-off is that `sqlite3` is asynchronous (whereas `better-sqlite3` is synchronous), which introduced the concurrent transaction issue described in Challenge 2. That issue was resolved by the `AsyncMutex`.

---

### Challenge 4 — Decimal Precision Loss in SQLite

**Problem:** TypeORM stores `DECIMAL` columns in SQLite as text (SQLite has no native decimal type). When read back via `entity.amount`, the value is a string, not a number. This caused comparison operators (`<`, `>=`) and arithmetic to silently produce incorrect results.

**Solution implemented:** A column value transformer is applied to all `DECIMAL` columns in both entities:

```typescript
const numericTransformer = {
  to:   (v: number) => v,
  from: (v: string | number) => parseFloat(String(v)),
};
```

TypeORM calls `from` when reading a value from the database, ensuring the application always receives a JavaScript `number`.

---

## 6. Alternatives Considered

### Alternative 1 — Stateless (No Local Database)

**Description:** Every balance query and time-off submission hits the HCM directly. No local state is maintained.

**Pros:**
- Zero data synchronization complexity
- HCM is always authoritative by definition

**Cons:**
- No instant feedback; response time is bounded by HCM latency
- If the HCM is down or slow, all requests fail or time out
- Violates the "defensive validation" requirement explicitly stated in the TRD

**Verdict: Rejected.** The requirement for instant local feedback cannot be met without a local data store.

---

### Alternative 2 — Queue-Based Eventual Consistency

**Description:** Time-off requests are accepted immediately and placed on a message queue (e.g. RabbitMQ, SQS). A consumer worker processes them asynchronously and syncs with the HCM.

**Pros:**
- Highly resilient to HCM downtime; requests are never dropped
- Decoupled; the microservice is not blocked by HCM latency
- Scales horizontally without distributed-lock complexity

**Cons:**
- Requests are accepted even when the local balance is insufficient (unless a synchronous pre-check is added, re-introducing the original problem)
- Users do not know if their request was ultimately accepted until the consumer processes it — poor UX for time-off workflows
- Adds significant operational complexity: message broker, dead-letter queues, retry policies, consumer monitoring

**Verdict: Rejected.** The requirement for immediate HCM validation means a queue alone is insufficient. A hybrid (sync pre-check + async sync) would work but was deemed out of scope for this phase.

---

### Alternative 3 — PostgreSQL Instead of SQLite

**Description:** Replace SQLite with a PostgreSQL database, enabling true `SELECT FOR UPDATE` row-level locking and native decimal support.

**Pros:**
- `SELECT FOR UPDATE` natively prevents TOCTOU races without an application-level mutex
- Proper `NUMERIC` type eliminates decimal precision concerns
- Scales to multiple microservice instances (no per-process mutex limitation)
- Better fit for production deployments at scale

**Cons:**
- Requires an external database server (breaks the "zero external dependencies" portability goal)
- Higher operational overhead for local development and testing
- Over-engineered for a single-instance microservice with modest write volumes

**Verdict: Deferred.** This is the recommended upgrade path if the service ever needs to run as multiple instances. The current `AsyncMutex` approach would be replaced with a `SELECT FOR UPDATE` inside a PostgreSQL transaction, and the mock HCM test infrastructure would remain unchanged.

---

### Alternative 4 — Prisma Instead of TypeORM

**Description:** Use Prisma as the ORM layer instead of TypeORM.

**Pros:**
- Type-safe query builder generated from the schema
- Excellent developer experience and documentation
- Ships prebuilt query engine binaries (avoids the native compilation issue encountered with `better-sqlite3`)

**Cons:**
- Prisma's transaction API does not support raw `BEGIN IMMEDIATE` without workarounds
- Schema changes require running `prisma migrate` rather than relying on `synchronize: true` (useful in development)
- Adds a separate build step for the Prisma client

**Verdict: Not chosen.** TypeORM was selected for its tighter NestJS integration and its raw query escape-hatch, which was essential for the `BEGIN IMMEDIATE` experimentation during development (even though the final solution uses the `AsyncMutex` instead).

---

## 7. Test Strategy

### 7.1 Philosophy

All tests are end-to-end. Every test file spins up a full NestJS application against a real in-memory SQLite database and makes real HTTP requests via `supertest`. No internal modules are mocked. This guarantees that the behaviour being tested is the actual runtime behaviour — not a simulated approximation of it.

Each test file starts its own instance of the mock HCM server on a random OS-assigned port and its own NestJS application pointing to it. Tests within a file run serially (`--runInBand`) to avoid SQLite connection contention.

### 7.2 Mock HCM Server Design

The mock HCM server (`test/mock-hcm/mock-hcm.server.ts`) is a real Express HTTP server, not a stub or spy. It listens on a real TCP port and responds to real HTTP requests. This is deliberate: it exercises the full `HcmService` HTTP client stack, including connection establishment, request serialisation, response parsing, and error handling.

#### Endpoints

| Method | Path | Description |
|--------|------|-------------|
| POST | `/time-off` | Accepts or rejects a time-off sync request |
| GET | `/balance/:employeeId/:locationId` | Inspect the current HCM-side balance (test assertion helper) |

#### Operating Modes

The server supports two independent operating modes that can be combined:

**Mode 1 — Static-failure mode (default)**

Any `employeeId` added to `failForEmployees` causes every request for that employee to return `422`. Used by resilience tests that need predictable HCM rejection without caring about balance arithmetic.

**Mode 2 — Balance-simulation mode (`useBalanceSimulation = true`)**

The server maintains its own internal balance ledger seeded via `seedHcmBalance()`. When a `POST /time-off` arrives, the server checks its own ledger and deducts if sufficient, or returns `422` if not. This accurately models the HCM as an independent system with its own source-of-truth balance state — which may diverge from the microservice's local copy.

This is the critical mode for proving the "HCM as source of truth" invariant: even when the local service believes there is sufficient balance, the HCM's decision is final.

#### Fault-Injection Flags

| Flag | Behaviour |
|------|-----------|
| `networkDelayMs` | Adds an artificial sleep before responding, simulating a slow HCM |
| `forceNetworkError` | Destroys the TCP socket mid-request, simulating a hard network failure |

All state is wiped by `reset()` between tests, preventing cross-test contamination.

### 7.3 Test Suites

| Suite | Tests | What is verified |
|-------|-------|-----------------|
| `time-off.e2e-spec.ts` | 6 | Happy path, insufficient balance, missing record, DTO validation, list/get endpoints |
| `resilience.e2e-spec.ts` | 5 | HCM 422, network socket kill, three sequential failures, recovery after rollback |
| `concurrency.e2e-spec.ts` | 4 | 2-way race (insufficient balance), 2-way race (sufficient balance), 10-way race, per-employee isolation |
| `batch-sync.e2e-spec.ts` | 6 | Basic overwrite, anniversary bonus, new-employee creation, 50-record bulk, DTO validation, interaction with pending requests |
| `hcm-simulation.e2e-spec.ts` | 7 | HCM-side balance simulation: happy path, payload integrity, local/HCM divergence, HCM-balance depletion, batch re-alignment, stale-local correction, local-guard fires before HCM |
| `edge-cases.e2e-spec.ts` | 14 | Exact boundary (balance → 0), zero balance, over-by-one, half-day (0.5) requests, decimal accumulation, decimal failure, large decimals, 3-location isolation, cross-location failure independence, cross-location rollback isolation, empty batch, batch-to-zero, batch decimal precision, batch multi-location |

**Total: 46 tests, 46 passing.**

### 7.4 Key Test Invariants

Every test suite enforces the following non-negotiable invariants after every scenario:

1. **Balance integrity** — the local balance is never left in a state that does not match the sum of all committed (SYNCED) deductions from the original seeded value.
2. **No HCM call on local failure** — when the local balance check fires, `hcm.receivedRequests` must remain empty. The HCM is never contacted unnecessarily.
3. **Full rollback on HCM failure** — after a REJECTED request, the local balance must equal its value before the request was submitted, to within floating-point tolerance.
4. **Status consistency** — every persisted `TimeOffRequest` row must be in a terminal state (SYNCED or REJECTED) by the time the HTTP response is returned. No request is left in PENDING.

---

## 8. Known Limitations & Future Work

| Limitation | Recommended Resolution |
|------------|----------------------|
| `AsyncMutex` is in-process only | Replace with a distributed lock (Redis `SET NX` or Postgres advisory lock) before horizontal scaling |
| No authentication or authorisation | Add a JWT guard or API key middleware at the NestJS global pipe level |
| Batch sync does not delete removed employees | Add a "full replace" mode: truncate then re-insert within a transaction |
| No retry logic for transient HCM failures | Add exponential backoff with a configurable retry count in `HcmService` |
| SQLite is not suitable for multi-instance deployments | Migrate to PostgreSQL; the application code and test suite require only driver and config changes |
