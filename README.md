# RupeeVault — Digital Wallet Service

A concurrency-safe, idempotent **Digital Wallet** with an immutable **double-entry ledger**, built for exact rupee traceability and zero double-spending under unreliable mobile networks.

---

## Design Note: Scaling to 10M Users & 2,000 Payments/sec

- **Sharded Ledger & Ordered Locking (ACID + Saga):** Partition wallets across PostgreSQL shards by `account_id`. Same-shard transfers run in a single ACID transaction locking rows in deterministic sorted `account_id` order (`SELECT ... FOR UPDATE`) to prevent deadlocks; cross-shard transfers use a reserve-and-commit Saga with a transactional outbox so no partial state or negative balance can ever leak.
- **Two-Tier Idempotency (Redis + Durable DB Constraint):** Absorb mobile network retries at the API edge using a Redis cluster keyed by `(scope, Idempotency-Key)` (24h TTL, returning cached responses in <2 ms), backed by a durable unique `(scope, idempotency_key)` constraint and SHA-256 payload hash inside the ledger transaction to guarantee exactly-once execution and `409 Conflict` on mismatched payloads.
- **Append-Only Double-Entry Ledger in Integer Paise:** Store all money as `BIGINT` paise (eliminating floating-point drift). Every movement writes a balanced `DEBIT` + `CREDIT` pair (`SUM(delta) == 0`), while time-partitioned ledger tables and read replicas serve transaction history without slowing down hot write paths.
- **Hot-Account Sharding for Popular Merchants:** A popular shop receiving hundreds of payments/sec would cause row-lock contention on a single balance row. Split high-throughput merchant wallets into `N` sub-accounts (`shop#0..15`) selected by `hash(tx_id) % N` during checkout, then sweep into the merchant's master balance asynchronously.
- **Async Bank Rail Integration via Transactional Outbox:** External bank inflows/outflows are decoupled from the core wallet DB using an outbox table + Kafka workers with exponential backoff, keeping synchronous wallet-to-wallet and shop payment latency under ~20 ms p99.
- **Continuous End-of-Day Reconciliation & Observability:** Scheduled/streaming reconciliation jobs verify `SUM(all ledger entries) == 0`, `account.balance == SUM(account ledger entries)`, and zero negative user/shop balances, with real-time alerts on reconciliation drift, p99 latency, and `Idempotency-Key` conflicts.

---

## Project Structure

```text
digital-wallet/
├── backend/
│   ├── __init__.py
│   ├── db.py          # SQLite WAL setup, schema constraints, ordered account locks
│   ├── models.py      # Pydantic schemas + exact Decimal -> integer paise conversion
│   ├── service.py     # Double-entry ledger, idempotency store, reconciliation audit
│   └── main.py        # FastAPI routes + serves frontend UI & Swagger /docs
├── frontend/
│   ├── index.html     # Multi-route fintech UI (Overview, Cards, Transfers, Ledger, Audit)
│   └── app.js         # Client-side router, virtual cards, CSV export & toast stack
├── tests/
│   └── test_wallet.py # Unit, idempotency, overdraft & multi-threaded concurrency tests
├── requirements.txt
└── README.md
```

---

## Quick Start

```bash
# 1. Install dependencies
pip install -r requirements.txt

# 2. Run the automated test suite (includes 30-thread race & deadlock tests)
pytest -v

# 3. Start the server
uvicorn backend.main:app --reload
```

Open **http://127.0.0.1:8000** for the interactive Wallet UI (or **http://127.0.0.1:8000/docs** for Swagger API docs).

---

## Key Guarantees Implemented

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
- `GET /api/v1/transactions/{tx_id}` — Trace a single transaction and its DEBIT/CREDIT pair
- `GET /api/v1/audit/reconcile` — Run end-of-day traceability & invariant check
