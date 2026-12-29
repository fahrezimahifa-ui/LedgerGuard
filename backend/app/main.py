from __future__ import annotations

import asyncio
import logging
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import AsyncGenerator

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import select, text

from app.api.routes import router as api_router
from app.api.routes_v2 import router_v2 as api_router_v2
from app.config import get_settings
from app.core.queue import event_queue
from app.core.rate_limiter import rate_limiter
from app.core.security import SecurityHeadersAndBodyLimitMiddleware
from app.core.webhooks import attempt_delivery, process_due_retries
from app.db.base import Base, dispose_engine, get_engine, get_session_factory, init_engine
from app.db.models import FraudRuleConfig
from app.db.seed import seed_database_if_empty

logger = logging.getLogger("ledgerguard")


async def _ensure_additive_columns(conn) -> None:
    """Safely add v2 columns to existing SQLite databases without resetting data."""
    dialect = conn.dialect.name
    if dialect != "sqlite":
        return
    acct_cols = {row[1] for row in (await conn.execute(text("PRAGMA table_info(accounts)"))).all()}
    if "is_frozen" not in acct_cols:
        await conn.execute(text("ALTER TABLE accounts ADD COLUMN is_frozen BOOLEAN NOT NULL DEFAULT 0"))
    if "frozen_reason" not in acct_cols:
        await conn.execute(text("ALTER TABLE accounts ADD COLUMN frozen_reason VARCHAR(256) NOT NULL DEFAULT ''"))

    alert_cols = {row[1] for row in (await conn.execute(text("PRAGMA table_info(fraud_alerts)"))).all()}
    if "notes" not in alert_cols:
        await conn.execute(text("ALTER TABLE fraud_alerts ADD COLUMN notes VARCHAR(512) NOT NULL DEFAULT ''"))
    if "updated_at" not in alert_cols:
        await conn.execute(text("ALTER TABLE fraud_alerts ADD COLUMN updated_at DATETIME"))
        await conn.execute(text("UPDATE fraud_alerts SET updated_at = detected_at WHERE updated_at IS NULL"))


async def _queue_worker(stop_event: asyncio.Event) -> None:
    factory = get_session_factory()
    while not stop_event.is_set():
        item = await event_queue.dequeue(timeout_sec=0.8)
        if item and item.get("kind") == "webhook" and item.get("delivery_id"):
            try:
                async with factory() as session:
                    await attempt_delivery(session, str(item["delivery_id"]), exhaust_retries=False)
            except Exception as exc:  # pragma: no cover
                logger.warning("Background webhook delivery error: %s", exc)
        else:
            # Drain any due delayed retries (exponential backoff)
            try:
                async with factory() as session:
                    await process_due_retries(session)
            except Exception as exc:  # pragma: no cover
                logger.debug("Retry poll error: %s", exc)


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncGenerator[None, None]:
    settings = get_settings()
    init_engine(settings.database_url)
    engine = get_engine()

    # Optional Redis wiring
    redis_client = None
    if settings.redis_url:
        try:
            from redis.asyncio import from_url as redis_from_url

            client = redis_from_url(settings.redis_url, decode_responses=True)
            await client.ping()
            redis_client = client
            rate_limiter.set_redis(redis_client)
            event_queue.set_redis(redis_client)
            logger.info("Connected to Redis at %s", settings.redis_url)
        except Exception as exc:
            logger.warning("Redis unavailable (%s); using in-memory fallback.", exc)

    # Create tables, apply additive migrations & idempotently seed
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        await _ensure_additive_columns(conn)

    factory = get_session_factory()
    async with factory() as session:
        await seed_database_if_empty(session)
        existing_rules = await session.get(FraudRuleConfig, "default")
        if existing_rules is None:
            session.add(FraudRuleConfig(id="default", updated_at=datetime.now(timezone.utc)))
            await session.commit()

    stop_event = asyncio.Event()
    worker_task: asyncio.Task[None] | None = None
    if settings.enable_background_worker:
        worker_task = asyncio.create_task(_queue_worker(stop_event))

    try:
        yield
    finally:
        stop_event.set()
        if worker_task is not None:
            worker_task.cancel()
            try:
                await worker_task
            except asyncio.CancelledError:
                pass
        if redis_client is not None:
            await redis_client.aclose()
        await dispose_engine()


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(
        title=settings.app_name,
        version=settings.app_version,
        lifespan=lifespan,
        docs_url=None if settings.disable_docs else "/docs",
        redoc_url=None if settings.disable_docs else "/redoc",
        openapi_url=None if settings.disable_docs else "/openapi.json",
    )
    app.add_middleware(GZipMiddleware, minimum_size=512)
    app.add_middleware(SecurityHeadersAndBodyLimitMiddleware)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origin_list,
        allow_origin_regex=settings.cors_origin_regex,
        allow_credentials=False,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Content-Type", "Accept", "Idempotency-Key", "X-Actor-Role"],
        expose_headers=["X-RateLimit-Limit", "X-RateLimit-Remaining", "X-RateLimit-Reset", "Retry-After"],
    )

    @app.exception_handler(Exception)
    async def _unhandled_exception_handler(_request: Request, exc: Exception) -> JSONResponse:
        logger.exception("Unhandled LedgerGuard API exception: %s", exc)
        return JSONResponse(status_code=500, content={"detail": "Internal server error."})

    app.include_router(api_router)
    app.include_router(api_router_v2)
    return app


app = create_app()
