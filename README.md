# RupeeVault — Digital Wallet Service

A concurrency-safe, idempotent **Digital Wallet** with an immutable **double-entry ledger**, multi-route fintech UI, virtual debit/credit cards, and automated end-of-day reconciliation—built for exact rupee traceability and zero double-spending under unreliable mobile networks.

![RupeeVault Overview Dashboard](docs/screenshots/overview.jpg)

---

## Deliverable 1 — Design Note (10M Users & 2,000 Payments/sec)

- **Sharded Ledger & Ordered Locking (ACID + Saga):** Partition wallets across PostgreSQL shards by `account_id`. Same-shard transfers run in a single ACID transaction locking rows in deterministic sorted `account_id` order (`SELECT ... FOR UPDATE`) to prevent deadlocks; cross-shard transfers use a reserve-and-commit Saga with a transactional outbox so no partial state or negative balance can ever leak.
- **Two-Tier Idempotency (Redis + Durable DB Constraint):** Absorb mobile network retries at the API edge using a Redis cluster keyed by `(scope, Idempotency-Key)` (24h TTL, returning cached responses in <2 ms), backed by a durable unique `(scope, idempotency_key)` constraint and SHA-256 payload hash inside the ledger transaction to guarantee exactly-once execution and `409 Conflict` on mismatched payloads.
- **Append-Only Double-Entry Ledger in Integer Paise:** Store all money as `BIGINT` paise (eliminating floating-point drift). Every movement writes a balanced `DEBIT` + `CREDIT` pair (`SUM(delta) == 0`), while time-partitioned ledger tables and read replicas serve transaction history without slowing down hot write paths.
- **Hot-Account Sharding for Popular Merchants:** A popular shop receiving hundreds of payments/sec would cause row-lock contention on a single balance row. Split high-throughput merchant wallets into `N` sub-accounts (`shop#0..15`) selected by `hash(tx_id) % N` during checkout, then sweep into the merchant's master balance asynchronously.
- **Async Bank Rail Integration via Transactional Outbox:** External bank inflows/outflows are decoupled from the core wallet DB using an outbox table + Kafka workers with exponential backoff, keeping synchronous wallet-to-wallet and shop payment latency under ~20 ms p99.
- **Continuous End-of-Day Reconciliation & Observability:** Scheduled/streaming reconciliation jobs verify `SUM(all ledger entries) == 0`, `account.balance == SUM(account ledger entries)`, and zero negative user/shop balances, with real-time alerts on reconciliation drift, p99 latency, and `Idempotency-Key` conflicts.

---

## Architecture & Atomic Payment Flow

```mermaid
flowchart LR
    Client["Web UI / API Client<br/>(Idempotency-Key + Payload)"] --> API["FastAPI + Middleware<br/>(X-Request-Id, Validation)"]
    API --> Lock["Ordered Account Locks<br/>(Sorted account_id: No Deadlocks)"]
    Lock --> Tx["SQLite WAL: BEGIN IMMEDIATE"]
    Tx --> Idem{"Idempotency-Key<br/>Exists?"}
    Idem -- "Yes (Same Hash)" --> Replay["Return Cached tx_id<br/>(idempotent_replay: true)"]
    Idem -- "Yes (Different Hash)" --> Conflict["409 Conflict"]
    Idem -- "No" --> Bal{"balance >= amount?"}
    Bal -- "No" --> Reject["400 Insufficient Balance"]
    Bal -- "Yes" --> Ledger["Write 1 Transaction +<br/>2 Ledger Entries (DEBIT & CREDIT)<br/>+ Update Balances + Save Key"]
    Ledger --> Audit["GET /api/v1/audit/reconcile<br/>(SUM(delta) == 0)"]
```

---

## Project Structure

```text
digital-wallet/
├── backend/
│   ├── __init__.py
│   ├── db.py          # SQLite WAL setup, schema constraints, ordered locks, demo seed
│   ├── models.py      # Pydantic schemas + exact Decimal -> integer paise conversion
│   ├── service.py     # Double-entry ledger, idempotency store, trace & reconciliation
│   └── main.py        # FastAPI routes, request timing middleware, error handlers, UI serving
├── frontend/
│   ├── index.html     # Multi-route fintech dashboard shell
│   └── app.js         # Client router, Virtual Debit/Credit Cards, CSV export, toast stack
├── tests/
│   └── test_wallet.py # 7 automated tests (unit, idempotency, overdraft, 30-thread race & deadlock)
├── docs/
│   └── screenshots/   # UI screenshots embedded in README
├── pytest.ini
├── requirements.txt
└── README.md
```

---

## Quick Start

```bash
# 1. Install dependencies
pip install -r requirements.txt

# 2. Run the automated test suite (7 tests incl. 30-thread race & 40-transfer deadlock tests)
pytest -v

# 3. Start the server
uvicorn backend.main:app --reload
```

Open **http://127.0.0.1:8000** for the interactive Wallet UI (or **http://127.0.0.1:8000/docs** for Swagger API docs).

### Pre-Seeded Demo Accounts
On first startup, the service seeds balanced double-entry demo data so every view works immediately:
- **Nirav Patel** (`@nirav`, `USER`) — `₹1,910.00`
- **Kunj Shah** (`@kunj`, `USER`) — `₹1,350.00`
- **Pranav Mehta** (`@pranav`, `USER`) — `₹2,005.00`
- **Shreeji Chai & Snacks** (`@chai_shop`, `SHOP`) — `₹235.00`

---

## Frontend Modules & Routes

- **`/` (Overview):** Hero balance with animated counter, Total Credits & Debits KPIs, Virtual Card preview, and Recent Activity feed.
- **`/cards` (Virtual Cards):** Interactive Platinum Debit & Virtual Credit cards with reveal/hide number & CVV, freeze/unfreeze toggle, copy card number, and direct **Pay with Virtual Card**.
- **`/transfers` (Transfers & Stress Lab):** Add Bank Funds, Send P2P/Shop Payment, **Simulate Retry (2× Same Key)**, **Test 409 Conflict**, and **20× Concurrent Storm** stress test.
- **`/ledger` (Ledger & Statements):** Searchable, filterable (`All` / `Credits` / `Debits`) double-entry ledger with click-to-copy `Idempotency-Key` chips and **Export CSV**.
- **`/audit` (System Audit):** Live 5-invariant end-of-day reconciliation dashboard.

---

## Deliverable 2 — Key Guarantees Implemented

| Guarantee | How It Works |
| :--- | :--- |
| **No Payment Happens Twice** | `Idempotency-Key` header + SHA-256 request hash checked & saved inside the same `BEGIN IMMEDIATE` transaction. Duplicate retries return `idempotent_replay: true` with the original `tx_id`. Reusing a key with different data returns `409 Conflict`. |
| **Balance Never Goes Below Zero** | Enforced both in the atomic service check (`400 Insufficient balance`) and at the SQLite schema level (`CHECK (account_type = 'SYSTEM_BANK' OR balance_paise >= 0)`). |
| **Concurrent Payments Stay Exact** | SQLite WAL mode + `BEGIN IMMEDIATE` + deterministic sorted per-account locking prevents both race conditions and bidirectional (`A->B` + `B->A`) deadlocks. |
| **Every Rupee Is Traceable** | Every `TOP_UP`, `P2P_TRANSFER`, and `SHOP_PAYMENT` creates a `transactions` row and two balanced `ledger_entries` (`DEBIT` + `CREDIT`). `GET /api/v1/audit/reconcile` proves `global_ledger_sum == 0` and `bank_inflow == sum(wallet_balances)`. |

---

## API Endpoints

- `POST /api/v1/wallets` — Create a `USER` or `SHOP` wallet
- `GET /api/v1/wallets` — List wallets & balances
- `GET /api/v1/wallets/{account_id}` — Get single wallet balance
- `POST /api/v1/wallets/{account_id}/topup` — Add money from bank (`Idempotency-Key` required)
- `POST /api/v1/payments` — Pay another user or shop (`Idempotency-Key` required)
- `GET /api/v1/wallets/{account_id}/history` — View double-entry ledger history
- `GET /api/v1/transactions/{tx_id}` — Trace a single transaction and its `DEBIT`/`CREDIT` pair
- `GET /api/v1/audit/reconcile` — Run end-of-day traceability & invariant check
