"""FastAPI entrypoint for the Digital Wallet service."""

from __future__ import annotations

from contextlib import asynccontextmanager
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, Header, Query
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from backend import service
from backend.db import init_db
from backend.models import (
    CreateWalletRequest,
    PaymentRequest,
    TopUpRequest,
    TransactionResponse,
    WalletResponse,
)

STATIC_DIR = Path(__file__).resolve().parent.parent / "frontend"


def create_app(db_path: str | None = None, seed_demo: bool = True) -> FastAPI:
    @asynccontextmanager
    async def lifespan(_: FastAPI):
        init_db(db_path=db_path, seed_demo=seed_demo)
        yield

    application = FastAPI(
        title="RupeeVault — Digital Wallet API",
        description="Double-entry ledger, idempotent payments, and deadlock-free concurrency.",
        version="1.0.0",
        lifespan=lifespan,
    )

    if STATIC_DIR.exists():
        application.mount("/frontend", StaticFiles(directory=str(STATIC_DIR)), name="frontend")

    @application.get("/", include_in_schema=False)
    @application.get("/cards", include_in_schema=False)
    @application.get("/transfers", include_in_schema=False)
    @application.get("/ledger", include_in_schema=False)
    @application.get("/audit", include_in_schema=False)
    def serve_ui():
        return FileResponse(STATIC_DIR / "index.html")

    @application.get("/health")
    def health():
        return {"status": "ok"}

    @application.post("/api/v1/wallets", response_model=WalletResponse, status_code=201)
    def create_wallet(req: CreateWalletRequest):
        return service.create_wallet(req, db_path=db_path)

    @application.get("/api/v1/wallets", response_model=list[WalletResponse])
    def list_wallets(include_system: bool = Query(default=False)):
        return service.list_wallets(include_system=include_system, db_path=db_path)

    @application.get("/api/v1/wallets/{account_id}", response_model=WalletResponse)
    def get_wallet(account_id: str):
        return service.get_wallet(account_id, db_path=db_path)

    @application.post("/api/v1/wallets/{account_id}/topup", response_model=TransactionResponse)
    def top_up(
        account_id: str,
        req: TopUpRequest,
        idempotency_key: Optional[str] = Header(default=None, alias="Idempotency-Key"),
    ):
        return service.top_up_wallet(account_id, req, idempotency_key=idempotency_key or "", db_path=db_path)

    @application.post("/api/v1/payments", response_model=TransactionResponse)
    def make_payment(
        req: PaymentRequest,
        idempotency_key: Optional[str] = Header(default=None, alias="Idempotency-Key"),
    ):
        return service.transfer_funds(req, idempotency_key=idempotency_key or "", db_path=db_path)

    @application.get("/api/v1/wallets/{account_id}/history")
    def wallet_history(account_id: str, limit: int = Query(default=50, ge=1, le=200)):
        return service.get_wallet_history(account_id, limit=limit, db_path=db_path)

    @application.get("/api/v1/audit/reconcile")
    def reconcile():
        return service.reconcile_system(db_path=db_path)

    return application


app = create_app()
