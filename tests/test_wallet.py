"""Comprehensive tests for double-entry ledger, idempotency, traceability, and concurrency safety."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend.db import init_db
from backend.main import create_app


@pytest.fixture()
def client(tmp_path: Path) -> TestClient:
    db_file = str(tmp_path / "test_wallet.db")
    init_db(db_path=db_file, seed_demo=True)
    app = create_app(db_path=db_file, seed_demo=True)
    return TestClient(app)


def test_topup_p2p_shop_trace_and_reconciliation(client: TestClient) -> None:
    # 1. Nirav tops up Rs 500.50 from bank
    r = client.post(
        "/api/v1/wallets/nirav/topup",
        headers={"Idempotency-Key": "topup-1"},
        json={"amount_rupees": 500.50, "reference": "HDFC UPI"},
    )
    assert r.status_code == 200
    assert r.json()["to_balance_rupees"] == "500.50"

    # 2. Nirav pays Kunj Rs 150.25
    r = client.post(
        "/api/v1/payments",
        headers={"Idempotency-Key": "pay-1"},
        json={"from_account_id": "nirav", "to_account_id": "kunj", "amount_rupees": 150.25, "reference": "Lunch"},
    )
    assert r.status_code == 200
    tx_id = r.json()["tx_id"]
    assert r.json()["tx_type"] == "P2P_TRANSFER"
    assert r.json()["from_balance_rupees"] == "350.25"
    assert r.json()["to_balance_rupees"] == "150.25"

    # 3. Kunj pays Shreeji Chai & Snacks Rs 50.25
    r = client.post(
        "/api/v1/payments",
        headers={"Idempotency-Key": "pay-2"},
        json={"from_account_id": "kunj", "to_account_id": "chai_shop", "amount_rupees": 50.25, "reference": "Chai"},
    )
    assert r.status_code == 200
    assert r.json()["tx_type"] == "SHOP_PAYMENT"
    assert r.json()["from_balance_rupees"] == "100.00"
    assert r.json()["to_balance_rupees"] == "50.25"

    # 4. Transaction-level double-entry trace
    trace = client.get(f"/api/v1/transactions/{tx_id}").json()
    assert len(trace["ledger_entries"]) == 2
    assert sum(e["delta_paise"] for e in trace["ledger_entries"]) == 0

    # 5. End-of-Day Reconciliation
    audit = client.get("/api/v1/audit/reconcile").json()
    assert audit["status"] == "PASSED"
    assert audit["global_ledger_sum_paise"] == 0
    assert audit["total_bank_inflow_rupees"] == "500.50"
    assert audit["total_wallet_balances_rupees"] == "500.50"

    # 6. History check
    hist = client.get("/api/v1/wallets/nirav/history").json()
    assert len(hist["entries"]) == 2
    assert hist["wallet"]["balance_rupees"] == "350.25"


def test_dynamic_wallet_creation_and_payment(client: TestClient) -> None:
    res = client.post(
        "/api/v1/wallets",
        json={"account_id": "book_store", "owner_name": "Crossword Books", "account_type": "SHOP"},
    )
    assert res.status_code == 201
    assert res.json()["balance_rupees"] == "0.00"

    client.post(
        "/api/v1/wallets/pranav/topup",
        headers={"Idempotency-Key": "pranav-seed"},
        json={"amount_rupees": 300.0},
    )
    pay = client.post(
        "/api/v1/payments",
        headers={"Idempotency-Key": "pranav-book"},
        json={"from_account_id": "pranav", "to_account_id": "book_store", "amount_rupees": 199.0},
    )
    assert pay.status_code == 200
    assert pay.json()["tx_type"] == "SHOP_PAYMENT"
    assert pay.json()["to_balance_rupees"] == "199.00"


def test_idempotency_prevents_double_charge_and_detects_conflict(client: TestClient) -> None:
    client.post(
        "/api/v1/wallets/nirav/topup",
        headers={"Idempotency-Key": "init-nirav"},
        json={"amount_rupees": 200.0},
    )

    payload = {"from_account_id": "nirav", "to_account_id": "kunj", "amount_rupees": 75.0, "reference": "Cab"}
    r1 = client.post("/api/v1/payments", headers={"Idempotency-Key": "retry-key-1"}, json=payload)
    r2 = client.post("/api/v1/payments", headers={"Idempotency-Key": "retry-key-1"}, json=payload)

    assert r1.status_code == 200
    assert r2.status_code == 200
    assert r1.json()["tx_id"] == r2.json()["tx_id"]
    assert r1.json()["idempotent_replay"] is False
    assert r2.json()["idempotent_replay"] is True

    assert client.get("/api/v1/wallets/nirav").json()["balance_rupees"] == "125.00"
    assert client.get("/api/v1/wallets/kunj").json()["balance_rupees"] == "75.00"

    # Same key with different payload -> 409 Conflict
    r_conflict = client.post(
        "/api/v1/payments",
        headers={"Idempotency-Key": "retry-key-1"},
        json={"from_account_id": "nirav", "to_account_id": "kunj", "amount_rupees": 99.0},
    )
    assert r_conflict.status_code == 409

    # Missing Idempotency-Key -> 400
    r_missing = client.post("/api/v1/payments", json=payload)
    assert r_missing.status_code == 400


def test_balance_never_goes_below_zero(client: TestClient) -> None:
    client.post(
        "/api/v1/wallets/nirav/topup",
        headers={"Idempotency-Key": "seed-50"},
        json={"amount_rupees": 50.0},
    )
    r = client.post(
        "/api/v1/payments",
        headers={"Idempotency-Key": "overdraft-1"},
        json={"from_account_id": "nirav", "to_account_id": "kunj", "amount_rupees": 50.01},
    )
    assert r.status_code == 400
    assert "Insufficient balance" in r.json()["detail"]
    assert client.get("/api/v1/wallets/nirav").json()["balance_rupees"] == "50.00"


def test_concurrent_overdraft_race_protection(client: TestClient) -> None:
    """30 threads simultaneously attempt to spend Rs 20 from a Rs 100 wallet -> exactly 5 succeed."""
    client.post(
        "/api/v1/wallets/nirav/topup",
        headers={"Idempotency-Key": "race-seed"},
        json={"amount_rupees": 100.0},
    )

    def attempt_pay(i: int) -> int:
        resp = client.post(
            "/api/v1/payments",
            headers={"Idempotency-Key": f"race-key-{i}"},
            json={"from_account_id": "nirav", "to_account_id": "kunj", "amount_rupees": 20.0},
        )
        return resp.status_code

    with ThreadPoolExecutor(max_workers=30) as pool:
        statuses = list(pool.map(attempt_pay, range(30)))

    assert statuses.count(200) == 5
    assert statuses.count(400) == 25
    assert client.get("/api/v1/wallets/nirav").json()["balance_rupees"] == "0.00"
    assert client.get("/api/v1/wallets/kunj").json()["balance_rupees"] == "100.00"

    audit = client.get("/api/v1/audit/reconcile").json()
    assert audit["status"] == "PASSED"


def test_concurrent_bidirectional_transfers_no_deadlock(client: TestClient) -> None:
    """20 Nirav->Pranav and 20 Pranav->Nirav payments simultaneously must never deadlock."""
    client.post("/api/v1/wallets/nirav/topup", headers={"Idempotency-Key": "bi-n"}, json={"amount_rupees": 500.0})
    client.post("/api/v1/wallets/pranav/topup", headers={"Idempotency-Key": "bi-p"}, json={"amount_rupees": 500.0})

    def task(i: int) -> int:
        src, dst = ("nirav", "pranav") if i % 2 == 0 else ("pranav", "nirav")
        resp = client.post(
            "/api/v1/payments",
            headers={"Idempotency-Key": f"bi-key-{i}"},
            json={"from_account_id": src, "to_account_id": dst, "amount_rupees": 10.0},
        )
        return resp.status_code

    with ThreadPoolExecutor(max_workers=20) as pool:
        statuses = list(pool.map(task, range(40)))

    assert all(s == 200 for s in statuses)
    nirav_bal = client.get("/api/v1/wallets/nirav").json()["balance_paise"]
    pranav_bal = client.get("/api/v1/wallets/pranav").json()["balance_paise"]
    assert nirav_bal + pranav_bal == 100000

    audit = client.get("/api/v1/audit/reconcile").json()
    assert audit["status"] == "PASSED"


def test_concurrent_duplicate_idempotency_key(client: TestClient) -> None:
    """15 parallel requests with the exact same Idempotency-Key execute only once."""
    client.post("/api/v1/wallets/nirav/topup", headers={"Idempotency-Key": "idem-seed"}, json={"amount_rupees": 200.0})

    def send_same(_: int) -> tuple[int, str]:
        resp = client.post(
            "/api/v1/payments",
            headers={"Idempotency-Key": "same-storm-key"},
            json={"from_account_id": "nirav", "to_account_id": "chai_shop", "amount_rupees": 50.0},
        )
        return resp.status_code, resp.json()["tx_id"]

    with ThreadPoolExecutor(max_workers=15) as pool:
        results = list(pool.map(send_same, range(15)))

    assert all(code == 200 for code, _ in results)
    tx_ids = {tx_id for _, tx_id in results}
    assert len(tx_ids) == 1
    assert client.get("/api/v1/wallets/nirav").json()["balance_rupees"] == "150.00"
    assert client.get("/api/v1/wallets/chai_shop").json()["balance_rupees"] == "50.00"
