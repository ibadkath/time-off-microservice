# Time-Off Microservice

A NestJS microservice that manages employee time-off requests and keeps balances synchronized with an external Human Capital Management (HCM) system. The HCM is the authoritative source of truth; this service provides instant local validation, real-time HCM sync, and batch reconciliation.

---

## Prerequisites

| Tool | Minimum version |
|------|----------------|
| Node.js | 18.x or later |
| npm | 9.x or later |

No external database server is required — the service uses an embedded SQLite file.

---

## Installation

```bash
# Clone the repository (or unzip the project folder)
cd time-off-microservice

# Install dependencies
npm install
```

---

## Running the Application

```bash
# Development (watch mode — restarts on file changes)
npm run start:dev

# Production
npm run build
npm run start:prod
```

The server starts on **port 3000** by default. Override with the `PORT` environment variable.

### Environment variables

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `3000` | HTTP port the server listens on |
| `DATABASE_PATH` | `time-off.db` | Path to the SQLite database file |
| `HCM_BASE_URL` | `http://localhost:3001` | Base URL of the external HCM system |

Example:

```bash
HCM_BASE_URL=https://hcm.example.com npm run start:prod
```

---

## Running Tests

```bash
# Full e2e test suite (recommended)
npm run test:e2e

# Unit tests
npm test

# Unit tests with coverage report
npm run test:cov
```

The e2e suite spins up an in-memory SQLite database and a local mock HCM server for each test file — no external dependencies needed.

---

## API Reference

### Balances

#### `POST /balances`
Create or update a balance record for an employee at a location.

```json
// Request body
{
  "employeeId": "emp-123",
  "locationId": "loc-nyc",
  "amount": 15
}

// Response 201
{
  "id": 1,
  "employeeId": "emp-123",
  "locationId": "loc-nyc",
  "amount": 15
}
```

#### `GET /balances`
Returns all balance records.

#### `GET /balances/lookup?employeeId=emp-123&locationId=loc-nyc`
Returns the balance for a specific employee at a specific location.

---

### Time-Off Requests

#### `POST /time-off`
Submit a time-off request. The service validates the local balance, deducts it, syncs to the HCM, and returns the final status.

```json
// Request body
{
  "employeeId": "emp-123",
  "locationId": "loc-nyc",
  "days": 3
}

// Response 201 — HCM accepted
{
  "id": 7,
  "employeeId": "emp-123",
  "locationId": "loc-nyc",
  "days": 3,
  "status": "SYNCED",
  "createdAt": "2026-04-25T18:00:00.000Z"
}

// Response 400 — insufficient balance or HCM rejection
{
  "statusCode": 400,
  "message": "Insufficient balance. Available: 2, Requested: 3"
}
```

#### `GET /time-off`
Returns all time-off requests, newest first.

#### `GET /time-off/:id`
Returns a single time-off request by ID.

---

### Batch Sync

#### `POST /sync/batch`
Receives the full balance corpus from the HCM and reconciles local data. Each record is upserted so HCM values overwrite local values (e.g. after a work-anniversary bonus).

```json
// Request body
{
  "records": [
    { "employeeId": "emp-123", "locationId": "loc-nyc", "amount": 20 },
    { "employeeId": "emp-456", "locationId": "loc-la",  "amount": 10 }
  ]
}

// Response 201
{ "updated": 2 }
```

---

## Request Lifecycle

```
POST /time-off
     │
     ▼
 Check local balance ──── insufficient ──▶ 400 Bad Request
     │
     │ sufficient
     ▼
 Deduct balance + create request (status: PENDING)  ← atomic transaction
     │
     ▼
 Call HCM real-time API
     │
     ├── HCM success ──▶ status: SYNCED  ──▶ 201
     │
     └── HCM failure ──▶ restore balance + status: REJECTED  ──▶ 400
```

---

## Project Structure

```
time-off-microservice/
├── src/
│   ├── app.module.ts
│   ├── main.ts
│   ├── balances/          # Balance entity, service, controller
│   ├── time-off/          # Request entity, service, controller
│   ├── hcm/               # HTTP client for the HCM system
│   └── sync/              # Batch reconciliation endpoint
├── test/
│   ├── mock-hcm/          # Configurable mock HCM Express server
│   ├── helpers/           # Shared test app factory
│   ├── time-off.e2e-spec.ts
│   ├── resilience.e2e-spec.ts
│   ├── concurrency.e2e-spec.ts
│   └── batch-sync.e2e-spec.ts
├── tsconfig.json
└── package.json
```
