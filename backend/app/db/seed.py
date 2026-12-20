from __future__ import annotations

import json
import random
from datetime import datetime, timedelta, timezone

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.core.ledger import TREASURY_ACCOUNT_ID, post_transfer
from app.core.webhooks import sign_payload
from app.db.models import Account, BorrowerLoan, WebhookDelivery, WebhookEndpoint
from app.risk.credit_pd import get_credit_engine
from app.risk.fraud_graph import analyze_fraud_graph


SEED_ACCOUNTS = [
    # System GL Accounts
    ("ACC-TREASURY", "Global Treasury Reserve", "EQUITY", "SYSTEM", 0, True, "DEV-CLEAN-SYS", "10.0.0.0/24", "US", "LOW"),
    ("ACC-ESCROW", "Settlement Escrow Vault", "LIABILITY", "SYSTEM", 0, False, "DEV-CLEAN-SYS", "10.0.0.0/24", "US", "LOW"),
    ("ACC-FEE-REV", "Platform Fee Revenue GL", "REVENUE", "SYSTEM", 0, False, "DEV-CLEAN-SYS", "10.0.0.0/24", "US", "LOW"),
    ("ACC-SETTLEMENT", "Clearing Rail Suspense", "ASSET", "SYSTEM", 0, True, "DEV-CLEAN-SYS", "10.0.0.0/24", "US", "LOW"),
    # Clean Customer Wallets & Merchants (US / ID / SG)
    ("ACC-WALLET-01", "Nusantara Logistics Wallet", "LIABILITY", "WALLET", 250_000_00, False, "DEV-CLEAN-101", "103.21.40.0/24", "ID", "LOW"),
    ("ACC-WALLET-02", "Meridian Imports Ltd", "LIABILITY", "WALLET", 180_000_00, False, "DEV-CLEAN-102", "198.51.100.0/24", "US", "LOW"),
    ("ACC-WALLET-03", "Bintang Retail Group", "LIABILITY", "WALLET", 145_000_00, False, "DEV-CLEAN-103", "114.79.12.0/24", "ID", "LOW"),
    ("ACC-WALLET-04", "Harborview Digital Pte", "LIABILITY", "WALLET", 210_000_00, False, "DEV-CLEAN-104", "175.41.128.0/24", "SG", "LOW"),
    ("ACC-MERCH-KINETIC", "Kinetic SaaS Merchant", "LIABILITY", "MERCHANT", 95_000_00, False, "DEV-CLEAN-201", "203.0.113.0/24", "US", "LOW"),
    ("ACC-MERCH-WARUNG", "WarungPay Settlement ID", "LIABILITY", "MERCHANT", 110_000_00, False, "DEV-CLEAN-202", "103.111.4.0/24", "ID", "LOW"),
    ("ACC-MERCH-APEX", "Apex Cloud Singapore", "LIABILITY", "MERCHANT", 85_000_00, False, "DEV-CLEAN-203", "18.140.0.0/24", "SG", "LOW"),
    # Fraud Topology 1: 4-Node Circular Laundering Ring
    ("ACC-MULE-A", "Shell Wallet Alpha", "LIABILITY", "WALLET", 48_000_00, False, "DEV-RING-01", "185.220.101.0/24", "SG", "HIGH"),
    ("ACC-MULE-B", "Shell Wallet Bravo", "LIABILITY", "WALLET", 42_000_00, False, "DEV-RING-02", "185.220.101.0/24", "ID", "HIGH"),
    ("ACC-MULE-C", "Shell Wallet Charlie", "LIABILITY", "WALLET", 40_000_00, False, "DEV-RING-03", "185.220.102.0/24", "US", "HIGH"),
    ("ACC-MULE-D", "Shell Wallet Delta", "LIABILITY", "WALLET", 38_000_00, False, "DEV-RING-04", "185.220.102.0/24", "SG", "HIGH"),
    # Fraud Topology 2: Smurfing / Structuring Wallet
    ("ACC-SMURF-01", "High-Velocity Payout 01", "LIABILITY", "WALLET", 25_000_00, False, "DEV-SMURF-77", "45.83.220.0/24", "ID", "HIGH"),
    # Fraud Topology 3: Shared-Device Mule Fan-In Cluster
    ("ACC-DEV-M1", "Linked Device Account 1", "LIABILITY", "WALLET", 18_000_00, False, "DEV-SHARED-99X", "192.42.116.0/24", "ID", "HIGH"),
    ("ACC-DEV-M2", "Linked Device Account 2", "LIABILITY", "WALLET", 18_000_00, False, "DEV-SHARED-99X", "192.42.116.0/24", "ID", "HIGH"),
    ("ACC-DEV-M3", "Linked Device Account 3", "LIABILITY", "WALLET", 18_000_00, False, "DEV-SHARED-99X", "192.42.116.0/24", "ID", "HIGH"),
    ("ACC-MULE-HUB", "Aggregation Cashout Hub", "LIABILITY", "WALLET", 12_000_00, False, "DEV-SHARED-99X", "192.42.116.0/24", "SG", "HIGH"),
]


async def seed_database_if_empty(session: AsyncSession) -> None:
    existing_count = int((await session.execute(select(func.count(Account.id)))).scalar() or 0)
    if existing_count > 0:
        return

    rng = random.Random(2026)
    base_time = datetime.now(timezone.utc) - timedelta(days=14)

    # 1. Insert accounts with 0 initial balance; fund strictly through balanced double-entry postings!
    for acc_id, name, acc_type, cat, _seed_bal, allow_neg, dev, subnet, country, tier in SEED_ACCOUNTS:
        session.add(
            Account(
                id=acc_id,
                name=name,
                account_type=acc_type,
                category=cat,
                currency="USD",
                balance_cents=0,
                allow_negative=allow_neg,
                device_fingerprint=dev,
                ip_subnet=subnet,
                country=country,
                risk_tier=tier,
                created_at=base_time,
            )
        )
    await session.commit()

    # 2. Balanced double-entry initial funding entries from ACC-TREASURY
    for idx, (acc_id, _name, _t, _c, seed_bal, _neg, _d, _s, _co, _tier) in enumerate(SEED_ACCOUNTS):
        if seed_bal > 0:
            await post_transfer(
                session=session,
                source_account_id=TREASURY_ACCOUNT_ID,
                destination_account_id=acc_id,
                amount_cents=seed_bal,
                fee_cents=0,
                idempotency_key=f"SEED-FUND-{acc_id}",
                description=f"Initial treasury capitalization for {acc_id}",
                entry_type="FUNDING",
                created_at=base_time + timedelta(minutes=idx * 2),
            )

    # 3. Realistic baseline commercial payments & settlements (~36 balanced transfers)
    clean_pairs = [
        ("ACC-WALLET-01", "ACC-MERCH-WARUNG", "Merchant settlement batch"),
        ("ACC-WALLET-02", "ACC-MERCH-KINETIC", "SaaS annual platform invoice"),
        ("ACC-WALLET-03", "ACC-MERCH-WARUNG", "Regional POS clearing"),
        ("ACC-WALLET-04", "ACC-MERCH-APEX", "Cloud compute settlement"),
        ("ACC-WALLET-01", "ACC-WALLET-03", "Cross-region freight clearing"),
        ("ACC-WALLET-02", "ACC-WALLET-04", "Supplier escrow payout"),
        ("ACC-WALLET-03", "ACC-MERCH-APEX", "API gateway billing"),
        ("ACC-WALLET-04", "ACC-MERCH-KINETIC", "Enterprise license renewal"),
        ("ACC-WALLET-01", "ACC-ESCROW", "Trade finance escrow lock"),
    ]
    for i in range(32):
        src, dst, label = clean_pairs[i % len(clean_pairs)]
        amt = rng.randrange(120_000, 1_450_000, 5_000)  # $1,200 - $14,500
        fee = max(150, int(round(amt * 0.008)))  # 0.8% platform fee
        await post_transfer(
            session=session,
            source_account_id=src,
            destination_account_id=dst,
            amount_cents=amt,
            fee_cents=fee,
            idempotency_key=f"SEED-CLEAN-{i:03d}",
            description=f"{label} #{i + 101}",
            entry_type="SETTLEMENT" if dst.startswith("ACC-MERCH") else "TRANSFER",
            created_at=base_time + timedelta(hours=6 + i * 7),
        )

    # 4. Fraud Topology 1: 4-node Circular Laundering Ring
    ring_legs = [
        ("ACC-MULE-A", "ACC-MULE-B", 14_500_00),
        ("ACC-MULE-B", "ACC-MULE-C", 14_350_00),
        ("ACC-MULE-C", "ACC-MULE-D", 14_200_00),
        ("ACC-MULE-D", "ACC-MULE-A", 14_050_00),
    ]
    ring_start = datetime.now(timezone.utc) - timedelta(hours=26)
    for i, (src, dst, amt) in enumerate(ring_legs):
        await post_transfer(
            session=session,
            source_account_id=src,
            destination_account_id=dst,
            amount_cents=amt,
            fee_cents=120_00,
            idempotency_key=f"SEED-RING-{i:02d}",
            description=f"Rapid pass-through wire leg {i + 1}/4",
            entry_type="TRANSFER",
            created_at=ring_start + timedelta(minutes=i * 11),
            fraud_score=89.0,
            fraud_flag=True,
        )

    # 5. Fraud Topology 2: Smurfing / Structuring Burst (5 transfers just under $1,000)
    smurf_amounts = [985_00, 960_00, 945_00, 990_00, 975_00]
    smurf_start = datetime.now(timezone.utc) - timedelta(hours=10)
    for i, amt in enumerate(smurf_amounts):
        await post_transfer(
            session=session,
            source_account_id="ACC-SMURF-01",
            destination_account_id="ACC-MERCH-KINETIC",
            amount_cents=amt,
            fee_cents=10_00,
            idempotency_key=f"SEED-SMURF-{i:02d}",
            description=f"Split invoice disbursement ({i + 1}/5)",
            entry_type="TRANSFER",
            created_at=smurf_start + timedelta(minutes=i * 6),
            fraud_score=81.0,
            fraud_flag=True,
        )

    # 6. Fraud Topology 3: Shared-Device Mule Fan-In Hub
    mule_start = datetime.now(timezone.utc) - timedelta(hours=5)
    for i, src in enumerate(["ACC-DEV-M1", "ACC-DEV-M2", "ACC-DEV-M3"]):
        await post_transfer(
            session=session,
            source_account_id=src,
            destination_account_id="ACC-MULE-HUB",
            amount_cents=7_200_00 + i * 450_00,
            fee_cents=55_00,
            idempotency_key=f"SEED-MULE-HUB-{i:02d}",
            description="Consolidated wallet sweep",
            entry_type="TRANSFER",
            created_at=mule_start + timedelta(minutes=i * 8),
            fraud_score=78.0,
            fraud_flag=True,
        )

    # 7. Run initial NetworkX Fraud Graph analysis and persist alerts
    await analyze_fraud_graph(session, persist_alerts=True)

    # 8. Seed Webhook Endpoints & initial delivery log (including 1 DLQ row for immediate Replay demo)
    settings = get_settings()
    now = datetime.now(timezone.utc)
    ep_ok = WebhookEndpoint(
        id="EP-MERCHANT-OK",
        name="Merchant Settlement Webhook",
        url="internal://merchant-webhook",
        secret=settings.webhook_signing_secret,
        is_active=True,
        simulated_mode="OK",
        created_at=base_time,
    )
    ep_dlq = WebhookEndpoint(
        id="EP-RISK-SIEM",
        name="Risk Ops SIEM / Alert Sink",
        url="internal://risk-sink",
        secret=f"{settings.webhook_signing_secret}_risk",
        is_active=True,
        simulated_mode="FAIL_503",
        created_at=base_time,
    )
    session.add_all([ep_ok, ep_dlq])
    await session.commit()

    ok_payload = json.dumps(
        {
            "id": "EVT-SEED-001",
            "type": "transfer.posted",
            "created_at": (now - timedelta(minutes=42)).isoformat(),
            "data": {"reference": "TXN-SETTLE-101", "source": "ACC-WALLET-02", "destination": "ACC-MERCH-KINETIC", "amount_cents": 845_000},
        },
        separators=(",", ":"),
        sort_keys=True,
    )
    ok_sig, _ = sign_payload(ok_payload, ep_ok.secret)

    dlq_payload = json.dumps(
        {
            "id": "EVT-SEED-002",
            "type": "fraud.alert_raised",
            "created_at": (now - timedelta(minutes=18)).isoformat(),
            "data": {
                "alert_id": "ALT-RING-01",
                "pattern_type": "CIRCULAR_RING",
                "severity": "CRITICAL",
                "exposure_cents": 5710000,
                "accounts": ["ACC-MULE-A", "ACC-MULE-B", "ACC-MULE-C", "ACC-MULE-D"],
            },
        },
        separators=(",", ":"),
        sort_keys=True,
    )
    dlq_sig, _ = sign_payload(dlq_payload, ep_dlq.secret)

    session.add_all(
        [
            WebhookDelivery(
                id="WH-SEED-OK01",
                endpoint_id=ep_ok.id,
                event_type="transfer.posted",
                payload_json=ok_payload,
                signature_header=ok_sig,
                status="DELIVERED",
                attempts=1,
                max_attempts=3,
                last_http_status=200,
                last_error=None,
                created_at=now - timedelta(minutes=42),
                updated_at=now - timedelta(minutes=42),
            ),
            WebhookDelivery(
                id="WH-SEED-DLQ1",
                endpoint_id=ep_dlq.id,
                event_type="fraud.alert_raised",
                payload_json=dlq_payload,
                signature_header=dlq_sig,
                status="DLQ",
                attempts=3,
                max_attempts=3,
                last_http_status=503,
                last_error="Simulated downstream outage (503 Service Unavailable)",
                created_at=now - timedelta(minutes=18),
                updated_at=now - timedelta(minutes=15),
            ),
        ]
    )

    # 9. Seed representative BorrowerLoan sample (top 250 scored borrowers from the 5,000 portfolio)
    engine = get_credit_engine()
    sample_df = engine.portfolio_df.head(250)
    loan_rows = [
        BorrowerLoan(
            id=str(r["id"]),
            borrower_code=str(r["borrower_code"]),
            segment=str(r["segment"]),
            country=str(r["country"]),
            cohort=str(r["cohort"]),
            annual_income_usd=float(r["annual_income_usd"]),
            loan_amount_usd=float(r["loan_amount_usd"]),
            dti_ratio=float(r["dti_ratio"]),
            credit_utilization=float(r["credit_utilization"]),
            credit_history_months=int(r["credit_history_months"]),
            delinquencies_24m=int(r["delinquencies_24m"]),
            chargeback_rate_bps=float(r["chargeback_rate_bps"]),
            pd_score=float(r["pd_score"]),
            lgd_rate=float(r["lgd_rate"]),
            ead_usd=float(r["ead_usd"]),
            expected_loss_usd=float(r["expected_loss_usd"]),
            risk_grade=str(r["risk_grade"]),
            defaulted=bool(r["defaulted"]),
            created_at=now,
        )
        for _, r in sample_df.iterrows()
    ]
    session.add_all(loan_rows)
    await session.commit()
