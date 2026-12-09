"""Core wallet service: atomic double-entry ledger, idempotency, and audit reconciliation."""

from __future__ import annotations

import hashlib
import json
import uuid
from datetime import datetime, timezone
from typing import Any

from fastapi import HTTPException

from backend.db import acquire_ordered_locks, get_connection
from backend.models import (
    CreateWalletRequest,
    PaymentRequest,
    TopUpRequest,
    paise_to_rupees_str,
    rupees_to_paise,
)

BANK_ACCOUNT_ID = "BANK_SETTLEMENT"


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _hash_payload(payload: dict[str, Any]) -> str:
    canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _row_to_wallet(row: Any) -> dict[str, Any]:
    return {
        "account_id": row["account_id"],
        "owner_name": row["owner_name"],
        "account_type": row["account_type"],
        "balance_paise": row["balance_paise"],
        "balance_rupees": paise_to_rupees_str(row["balance_paise"]),
        "created_at": row["created_at"],
    }


def create_wallet(req: CreateWalletRequest, db_path: str | None = None) -> dict[str, Any]:
    if req.account_id == BANK_ACCOUNT_ID:
        raise HTTPException(status_code=400, detail="Reserved system account ID")
    conn = get_connection(db_path)
    try:
        conn.execute("BEGIN IMMEDIATE;")
        existing = conn.execute(
            "SELECT account_id FROM accounts WHERE account_id = ?", (req.account_id,)
        ).fetchone()
        if existing:
            conn.execute("ROLLBACK;")
            raise HTTPException(status_code=409, detail=f"Wallet '{req.account_id}' already exists")
        now = _utc_now()
        conn.execute(
            """
            INSERT INTO accounts (account_id, owner_name, account_type, balance_paise, created_at)
            VALUES (?, ?, ?, 0, ?)
            """,
            (req.account_id, req.owner_name, req.account_type, now),
        )
        row = conn.execute(
            "SELECT * FROM accounts WHERE account_id = ?", (req.account_id,)
        ).fetchone()
        conn.execute("COMMIT;")
        return _row_to_wallet(row)
    except HTTPException:
        if conn.in_transaction:
            conn.execute("ROLLBACK;")
        raise
    except Exception:
        if conn.in_transaction:
            conn.execute("ROLLBACK;")
        raise
    finally:
        conn.close()


def list_wallets(include_system: bool = False, db_path: str | None = None) -> list[dict[str, Any]]:
    conn = get_connection(db_path)
    try:
        if include_system:
            rows = conn.execute("SELECT * FROM accounts ORDER BY created_at ASC, account_id ASC").fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM accounts WHERE account_type != 'SYSTEM_BANK' ORDER BY created_at ASC, account_id ASC"
            ).fetchall()
        return [_row_to_wallet(r) for r in rows]
    finally:
        conn.close()


def get_wallet(account_id: str, db_path: str | None = None) -> dict[str, Any]:
    conn = get_connection(db_path)
    try:
        row = conn.execute("SELECT * FROM accounts WHERE account_id = ?", (account_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail=f"Wallet '{account_id}' not found")
        return _row_to_wallet(row)
    finally:
        conn.close()


def _execute_atomic_transfer(
    *,
    scope: str,
    idempotency_key: str,
    request_hash: str,
    tx_type: str,
    from_account_id: str,
    to_account_id: str,
    amount_paise: int,
    reference: str | None,
    require_positive_source: bool,
    db_path: str | None = None,
) -> dict[str, Any]:
    if not idempotency_key or not idempotency_key.strip():
        raise HTTPException(
            status_code=400,
            detail="Idempotency-Key header is required to prevent duplicate payments",
        )

    with acquire_ordered_locks(from_account_id, to_account_id):
        conn = get_connection(db_path)
        try:
            conn.execute("BEGIN IMMEDIATE;")

            # 1. Check idempotency record inside the atomic transaction
            idem = conn.execute(
                "SELECT request_hash, status_code, response_body FROM idempotency_keys WHERE scope = ? AND idempotency_key = ?",
                (scope, idempotency_key),
            ).fetchone()
            if idem:
                if idem["request_hash"] != request_hash:
                    conn.execute("ROLLBACK;")
                    raise HTTPException(
                        status_code=409,
                        detail="Idempotency-Key already used with a different payment payload",
                    )
                cached = json.loads(idem["response_body"])
                cached["idempotent_replay"] = True
                conn.execute("COMMIT;")
                return cached

            # 2. Load both accounts
            from_acc = conn.execute(
                "SELECT * FROM accounts WHERE account_id = ?", (from_account_id,)
            ).fetchone()
            if not from_acc:
                conn.execute("ROLLBACK;")
                raise HTTPException(status_code=404, detail=f"Source wallet '{from_account_id}' not found")

            to_acc = conn.execute(
                "SELECT * FROM accounts WHERE account_id = ?", (to_account_id,)
            ).fetchone()
            if not to_acc:
                conn.execute("ROLLBACK;")
                raise HTTPException(status_code=404, detail=f"Destination wallet '{to_account_id}' not found")

            # 3. Enforce balance >= 0 invariant for user/shop accounts
            new_from_balance = from_acc["balance_paise"] - amount_paise
            if require_positive_source and new_from_balance < 0:
                conn.execute("ROLLBACK;")
                raise HTTPException(
                    status_code=400,
                    detail=(
                        f"Insufficient balance in '{from_account_id}': "
                        f"available Rs {paise_to_rupees_str(from_acc['balance_paise'])}, "
                        f"required Rs {paise_to_rupees_str(amount_paise)}"
                    ),
                )
            new_to_balance = to_acc["balance_paise"] + amount_paise

            # 4. Write immutable transaction + balanced double-entry ledger rows
            now = _utc_now()
            tx_id = f"tx_{uuid.uuid4().hex[:16]}"
            debit_id = f"le_{uuid.uuid4().hex[:16]}"
            credit_id = f"le_{uuid.uuid4().hex[:16]}"

            conn.execute(
                """
                INSERT INTO transactions
                    (tx_id, tx_type, from_account_id, to_account_id, amount_paise, reference, idempotency_key, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (tx_id, tx_type, from_account_id, to_account_id, amount_paise, reference, idempotency_key, now),
            )

            # DEBIT from source
            conn.execute(
                """
                INSERT INTO ledger_entries
                    (entry_id, tx_id, account_id, entry_type, delta_paise, balance_after_paise, created_at)
                VALUES (?, ?, ?, 'DEBIT', ?, ?, ?)
                """,
                (debit_id, tx_id, from_account_id, -amount_paise, new_from_balance, now),
            )
            # CREDIT to destination
            conn.execute(
                """
                INSERT INTO ledger_entries
                    (entry_id, tx_id, account_id, entry_type, delta_paise, balance_after_paise, created_at)
                VALUES (?, ?, ?, 'CREDIT', ?, ?, ?)
                """,
                (credit_id, tx_id, to_account_id, amount_paise, new_to_balance, now),
            )

            # 5. Update account balances atomically
            conn.execute(
                "UPDATE accounts SET balance_paise = ? WHERE account_id = ?",
                (new_from_balance, from_account_id),
            )
            conn.execute(
                "UPDATE accounts SET balance_paise = ? WHERE account_id = ?",
                (new_to_balance, to_account_id),
            )

            response_payload = {
                "tx_id": tx_id,
                "tx_type": tx_type,
                "from_account_id": from_account_id,
                "to_account_id": to_account_id,
                "amount_paise": amount_paise,
                "amount_rupees": paise_to_rupees_str(amount_paise),
                "reference": reference,
                "idempotency_key": idempotency_key,
                "created_at": now,
                "from_balance_rupees": paise_to_rupees_str(new_from_balance),
                "to_balance_rupees": paise_to_rupees_str(new_to_balance),
                "idempotent_replay": False,
            }

            conn.execute(
                """
                INSERT INTO idempotency_keys (scope, idempotency_key, request_hash, status_code, response_body, created_at)
                VALUES (?, ?, ?, 200, ?, ?)
                """,
                (scope, idempotency_key, request_hash, json.dumps(response_payload), now),
            )
            conn.execute("COMMIT;")
            return response_payload
        except HTTPException:
            if conn.in_transaction:
                conn.execute("ROLLBACK;")
            raise
        except Exception:
            if conn.in_transaction:
                conn.execute("ROLLBACK;")
            raise
        finally:
            conn.close()


def top_up_wallet(
    account_id: str,
    req: TopUpRequest,
    idempotency_key: str,
    db_path: str | None = None,
) -> dict[str, Any]:
    if account_id == BANK_ACCOUNT_ID:
        raise HTTPException(status_code=400, detail="Cannot top up system bank account")
    amount_paise = rupees_to_paise(req.amount_rupees)
    req_hash = _hash_payload(
        {"op": "TOP_UP", "account_id": account_id, "amount_paise": amount_paise, "reference": req.reference}
    )
    return _execute_atomic_transfer(
        scope=f"TOP_UP:{account_id}",
        idempotency_key=idempotency_key,
        request_hash=req_hash,
        tx_type="TOP_UP",
        from_account_id=BANK_ACCOUNT_ID,
        to_account_id=account_id,
        amount_paise=amount_paise,
        reference=req.reference or "Bank Top-Up",
        require_positive_source=False,
        db_path=db_path,
    )


def transfer_funds(
    req: PaymentRequest,
    idempotency_key: str,
    db_path: str | None = None,
) -> dict[str, Any]:
    if req.from_account_id == req.to_account_id:
        raise HTTPException(status_code=400, detail="Cannot transfer to the same wallet")
    if req.from_account_id == BANK_ACCOUNT_ID or req.to_account_id == BANK_ACCOUNT_ID:
        raise HTTPException(status_code=400, detail="Use /topup for bank inflows")

    amount_paise = rupees_to_paise(req.amount_rupees)

    # Determine whether destination is SHOP or USER
    conn = get_connection(db_path)
    try:
        dest = conn.execute(
            "SELECT account_type FROM accounts WHERE account_id = ?", (req.to_account_id,)
        ).fetchone()
        if not dest:
            raise HTTPException(status_code=404, detail=f"Destination wallet '{req.to_account_id}' not found")
        tx_type = "SHOP_PAYMENT" if dest["account_type"] == "SHOP" else "P2P_TRANSFER"
    finally:
        conn.close()

    req_hash = _hash_payload(
        {
            "op": "PAYMENT",
            "from": req.from_account_id,
            "to": req.to_account_id,
            "amount_paise": amount_paise,
            "reference": req.reference,
        }
    )
    return _execute_atomic_transfer(
        scope=f"PAYMENT:{req.from_account_id}",
        idempotency_key=idempotency_key,
        request_hash=req_hash,
        tx_type=tx_type,
        from_account_id=req.from_account_id,
        to_account_id=req.to_account_id,
        amount_paise=amount_paise,
        reference=req.reference,
        require_positive_source=True,
        db_path=db_path,
    )


def get_wallet_history(account_id: str, limit: int = 50, db_path: str | None = None) -> dict[str, Any]:
    conn = get_connection(db_path)
    try:
        wallet = conn.execute("SELECT * FROM accounts WHERE account_id = ?", (account_id,)).fetchone()
        if not wallet:
            raise HTTPException(status_code=404, detail=f"Wallet '{account_id}' not found")

        rows = conn.execute(
            """
            SELECT
                le.entry_id,
                le.tx_id,
                le.entry_type,
                le.delta_paise,
                le.balance_after_paise,
                le.created_at,
                t.tx_type,
                t.from_account_id,
                t.to_account_id,
                t.reference,
                t.idempotency_key
            FROM ledger_entries le
            JOIN transactions t ON t.tx_id = le.tx_id
            WHERE le.account_id = ?
            ORDER BY le.created_at DESC, le.rowid DESC
            LIMIT ?
            """,
            (account_id, limit),
        ).fetchall()

        entries = [
            {
                "entry_id": r["entry_id"],
                "tx_id": r["tx_id"],
                "tx_type": r["tx_type"],
                "entry_type": r["entry_type"],
                "counterparty": r["to_account_id"] if r["entry_type"] == "DEBIT" else r["from_account_id"],
                "delta_paise": r["delta_paise"],
                "amount_rupees": paise_to_rupees_str(abs(r["delta_paise"])),
                "balance_after_paise": r["balance_after_paise"],
                "balance_after_rupees": paise_to_rupees_str(r["balance_after_paise"]),
                "reference": r["reference"],
                "idempotency_key": r["idempotency_key"],
                "created_at": r["created_at"],
            }
            for r in rows
        ]
        return {"wallet": _row_to_wallet(wallet), "entries": entries}
    finally:
        conn.close()


def get_transaction_trace(tx_id: str, db_path: str | None = None) -> dict[str, Any]:
    """Return a transaction along with both its DEBIT and CREDIT double-entry ledger rows."""
    conn = get_connection(db_path)
    try:
        tx = conn.execute("SELECT * FROM transactions WHERE tx_id = ?", (tx_id,)).fetchone()
        if not tx:
            raise HTTPException(status_code=404, detail=f"Transaction '{tx_id}' not found")
        entries = conn.execute(
            """
            SELECT entry_id, account_id, entry_type, delta_paise, balance_after_paise, created_at
            FROM ledger_entries
            WHERE tx_id = ?
            ORDER BY entry_type ASC
            """,
            (tx_id,),
        ).fetchall()
        return {
            "tx_id": tx["tx_id"],
            "tx_type": tx["tx_type"],
            "from_account_id": tx["from_account_id"],
            "to_account_id": tx["to_account_id"],
            "amount_paise": tx["amount_paise"],
            "amount_rupees": paise_to_rupees_str(tx["amount_paise"]),
            "reference": tx["reference"],
            "idempotency_key": tx["idempotency_key"],
            "created_at": tx["created_at"],
            "ledger_entries": [dict(e) for e in entries],
        }
    finally:
        conn.close()


def reconcile_system(db_path: str | None = None) -> dict[str, Any]:
    """End-of-day traceability & double-entry invariant check."""
    conn = get_connection(db_path)
    try:
        global_sum_row = conn.execute(
            "SELECT COALESCE(SUM(delta_paise), 0) AS total_delta FROM ledger_entries"
        ).fetchone()
        global_delta = global_sum_row["total_delta"]

        bank_row = conn.execute(
            "SELECT balance_paise FROM accounts WHERE account_id = ?", (BANK_ACCOUNT_ID,)
        ).fetchone()
        bank_inflow_paise = -bank_row["balance_paise"] if bank_row else 0

        user_total_row = conn.execute(
            "SELECT COALESCE(SUM(balance_paise), 0) AS total_bal FROM accounts WHERE account_type != 'SYSTEM_BANK'"
        ).fetchone()
        total_wallet_balances_paise = user_total_row["total_bal"]

        negative_accounts = conn.execute(
            "SELECT account_id, balance_paise FROM accounts WHERE account_type != 'SYSTEM_BANK' AND balance_paise < 0"
        ).fetchall()

        mismatched_accounts = conn.execute(
            """
            SELECT a.account_id, a.balance_paise, COALESCE(SUM(le.delta_paise), 0) AS ledger_sum
            FROM accounts a
            LEFT JOIN ledger_entries le ON a.account_id = le.account_id
            GROUP BY a.account_id
            HAVING a.balance_paise != ledger_sum
            """
        ).fetchall()

        tx_count = conn.execute("SELECT COUNT(*) AS cnt FROM transactions").fetchone()["cnt"]
        entry_count = conn.execute("SELECT COUNT(*) AS cnt FROM ledger_entries").fetchone()["cnt"]

        passed = (
            global_delta == 0
            and bank_inflow_paise == total_wallet_balances_paise
            and len(negative_accounts) == 0
            and len(mismatched_accounts) == 0
            and entry_count == tx_count * 2
        )

        return {
            "status": "PASSED" if passed else "FAILED",
            "global_ledger_sum_paise": global_delta,
            "total_bank_inflow_rupees": paise_to_rupees_str(bank_inflow_paise),
            "total_wallet_balances_rupees": paise_to_rupees_str(total_wallet_balances_paise),
            "total_transactions": tx_count,
            "total_ledger_entries": entry_count,
            "negative_accounts": [dict(r) for r in negative_accounts],
            "mismatched_accounts": [dict(r) for r in mismatched_accounts],
        }
    finally:
        conn.close()
