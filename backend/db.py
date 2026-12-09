"""SQLite database connection, schema initialization, and concurrency primitives."""

from __future__ import annotations

import os
import sqlite3
import threading
from contextlib import contextmanager
from typing import Iterator

from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DB_PATH = os.environ.get("WALLET_DB_PATH", str(PROJECT_ROOT / "wallet.db"))

# Per-account lock registry to serialize overlapping transfers in sorted account_id order
# (prevents deadlocks when A->B and B->A execute concurrently).
_LOCKS_GUARD = threading.Lock()
_ACCOUNT_LOCKS: dict[str, threading.Lock] = {}


def get_account_lock(account_id: str) -> threading.Lock:
    with _LOCKS_GUARD:
        lock = _ACCOUNT_LOCKS.get(account_id)
        if lock is None:
            lock = threading.Lock()
            _ACCOUNT_LOCKS[account_id] = lock
        return lock


@contextmanager
def acquire_ordered_locks(*account_ids: str) -> Iterator[None]:
    """Acquire locks for multiple accounts in deterministic sorted order to prevent deadlocks."""
    unique_sorted = sorted(set(account_ids))
    locks = [get_account_lock(aid) for aid in unique_sorted]
    for lk in locks:
        lk.acquire()
    try:
        yield
    finally:
        for lk in reversed(locks):
            lk.release()


def get_connection(db_path: str | None = None) -> sqlite3.Connection:
    path = db_path or DEFAULT_DB_PATH
    conn = sqlite3.connect(path, timeout=30.0, isolation_level=None, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    conn.execute("PRAGMA busy_timeout=10000;")
    return conn


SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS accounts (
    account_id TEXT PRIMARY KEY,
    owner_name TEXT NOT NULL,
    account_type TEXT NOT NULL CHECK (account_type IN ('USER', 'SHOP', 'SYSTEM_BANK')),
    balance_paise INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    -- Non-system accounts (USER / SHOP) can NEVER go below zero
    CHECK (account_type = 'SYSTEM_BANK' OR balance_paise >= 0)
);

CREATE TABLE IF NOT EXISTS transactions (
    tx_id TEXT PRIMARY KEY,
    tx_type TEXT NOT NULL CHECK (tx_type IN ('TOP_UP', 'P2P_TRANSFER', 'SHOP_PAYMENT')),
    from_account_id TEXT NOT NULL REFERENCES accounts(account_id),
    to_account_id TEXT NOT NULL REFERENCES accounts(account_id),
    amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
    reference TEXT,
    idempotency_key TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ledger_entries (
    entry_id TEXT PRIMARY KEY,
    tx_id TEXT NOT NULL REFERENCES transactions(tx_id),
    account_id TEXT NOT NULL REFERENCES accounts(account_id),
    entry_type TEXT NOT NULL CHECK (entry_type IN ('DEBIT', 'CREDIT')),
    delta_paise INTEGER NOT NULL,
    balance_after_paise INTEGER NOT NULL,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ledger_account ON ledger_entries(account_id, created_at);
CREATE INDEX IF NOT EXISTS idx_tx_from ON transactions(from_account_id, created_at);
CREATE INDEX IF NOT EXISTS idx_tx_to ON transactions(to_account_id, created_at);

CREATE TABLE IF NOT EXISTS idempotency_keys (
    scope TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    status_code INTEGER NOT NULL,
    response_body TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (scope, idempotency_key)
);
"""


def init_db(db_path: str | None = None, seed_demo: bool = True, seed_sample_txns: bool = False) -> None:
    """Initialize database schema and ensure the system bank settlement account exists."""
    conn = get_connection(db_path)
    try:
        conn.executescript(SCHEMA_SQL)
        conn.execute("BEGIN IMMEDIATE;")
        conn.execute(
            """
            INSERT OR IGNORE INTO accounts (account_id, owner_name, account_type, balance_paise, created_at)
            VALUES ('BANK_SETTLEMENT', 'External Bank Settlement Pool', 'SYSTEM_BANK', 0, datetime('now'))
            """
        )
        if seed_demo:
            demo_accounts = [
                ("nirav", "Nirav Patel", "USER"),
                ("kunj", "Kunj Shah", "USER"),
                ("pranav", "Pranav Mehta", "USER"),
                ("chai_shop", "Shreeji Chai & Snacks", "SHOP"),
            ]
            for aid, name, atype in demo_accounts:
                conn.execute(
                    """
                    INSERT OR IGNORE INTO accounts (account_id, owner_name, account_type, balance_paise, created_at)
                    VALUES (?, ?, ?, 0, datetime('now'))
                    """,
                    (aid, name, atype),
                )
        conn.execute("COMMIT;")
    except Exception:
        if conn.in_transaction:
            conn.execute("ROLLBACK;")
        raise
    finally:
        conn.close()

    if seed_sample_txns:
        _seed_initial_transactions(db_path)


def _seed_initial_transactions(db_path: str | None = None) -> None:
    """Seed realistic balanced transactions once if the ledger is empty."""
    conn = get_connection(db_path)
    try:
        count = conn.execute("SELECT COUNT(*) AS cnt FROM transactions").fetchone()["cnt"]
    finally:
        conn.close()
    if count > 0:
        return

    from backend.models import PaymentRequest, TopUpRequest
    from backend.service import top_up_wallet, transfer_funds

    top_up_wallet("nirav", TopUpRequest(amount_rupees=2500.00, reference="HDFC UPI Top-Up"), "seed-topup-nirav", db_path=db_path)
    top_up_wallet("kunj", TopUpRequest(amount_rupees=1200.00, reference="ICICI IMPS Top-Up"), "seed-topup-kunj", db_path=db_path)
    top_up_wallet("pranav", TopUpRequest(amount_rupees=1800.00, reference="SBI NetBanking Top-Up"), "seed-topup-pranav", db_path=db_path)

    transfer_funds(PaymentRequest(from_account_id="nirav", to_account_id="chai_shop", amount_rupees=140.00, reference="Chai & Maskabun"), "seed-pay-1", db_path=db_path)
    transfer_funds(PaymentRequest(from_account_id="nirav", to_account_id="kunj", amount_rupees=450.00, reference="Dinner Split"), "seed-pay-2", db_path=db_path)
    transfer_funds(PaymentRequest(from_account_id="kunj", to_account_id="pranav", amount_rupees=300.00, reference="Movie Tickets"), "seed-pay-3", db_path=db_path)
    transfer_funds(PaymentRequest(from_account_id="pranav", to_account_id="chai_shop", amount_rupees=95.00, reference="Cold Coffee & Sandwich"), "seed-pay-4", db_path=db_path)
