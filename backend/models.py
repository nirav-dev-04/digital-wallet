"""Pydantic request/response models and monetary conversion helpers."""

from __future__ import annotations

from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from typing import Literal, Optional

from pydantic import BaseModel, Field, field_validator


def rupees_to_paise(amount_rupees: float | str | Decimal) -> int:
    """Convert rupee amount (e.g. 125.50) to exact integer paise (12550)."""
    try:
        dec = Decimal(str(amount_rupees))
    except (InvalidOperation, ValueError) as exc:
        raise ValueError("Invalid monetary amount") from exc
    if dec <= 0:
        raise ValueError("Amount must be greater than zero")
    paise = (dec * Decimal("100")).quantize(Decimal("1"), rounding=ROUND_HALF_UP)
    if paise != dec * Decimal("100"):
        raise ValueError("Amount supports at most 2 decimal places (paise)")
    return int(paise)


def paise_to_rupees_str(paise: int) -> str:
    sign = "-" if paise < 0 else ""
    abs_p = abs(paise)
    return f"{sign}{abs_p // 100}.{abs_p % 100:02d}"


class CreateWalletRequest(BaseModel):
    account_id: str = Field(..., min_length=2, max_length=40, pattern=r"^[a-zA-Z0-9_-]+$")
    owner_name: str = Field(..., min_length=1, max_length=80)
    account_type: Literal["USER", "SHOP"] = "USER"


class TopUpRequest(BaseModel):
    amount_rupees: float = Field(..., gt=0, description="Amount in INR (up to 2 decimal places)")
    reference: Optional[str] = Field(default="Bank Top-Up", max_length=120)

    @field_validator("amount_rupees")
    @classmethod
    def check_precision(cls, v: float) -> float:
        rupees_to_paise(v)
        return v


class PaymentRequest(BaseModel):
    from_account_id: str = Field(..., min_length=2, max_length=40)
    to_account_id: str = Field(..., min_length=2, max_length=40)
    amount_rupees: float = Field(..., gt=0, description="Amount in INR (up to 2 decimal places)")
    reference: Optional[str] = Field(default=None, max_length=120)

    @field_validator("amount_rupees")
    @classmethod
    def check_precision(cls, v: float) -> float:
        rupees_to_paise(v)
        return v


class WalletResponse(BaseModel):
    account_id: str
    owner_name: str
    account_type: str
    balance_paise: int
    balance_rupees: str
    created_at: str


class TransactionResponse(BaseModel):
    tx_id: str
    tx_type: str
    from_account_id: str
    to_account_id: str
    amount_paise: int
    amount_rupees: str
    reference: Optional[str]
    idempotency_key: str
    created_at: str
    from_balance_rupees: str
    to_balance_rupees: str
    idempotent_replay: bool = False
