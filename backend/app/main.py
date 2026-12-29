from __future__ import annotations

import asyncio
import logging
from contextlib import asynccontextmanager
from typing import AsyncGenerator

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.api.routes import router as api_router
from app.config import get_settings
from app.core.queue import event_queue
from app.core.rate_limiter import rate_limiter
from app.core.security import SecurityHeadersAndBodyLimitMiddleware
from app.core.webhooks import attempt_delivery
from app.db.base import Base, dispose_engine, get_engine, get_session_factory, init_engine
from app.db.seed import seed_database_if_empty

logger = logging.getLogger("ledgerguard")


async def _queue_worker(stop_event: asyncio.Event) -> None:
    factory = get_session_factory()
    while not stop_event.is_set():
        item = await event_queue.dequeue(timeout_sec=0.8)
        if not item:
            continue
        if item.get("kind") == "webhook" and item.get("delivery_id"):
            try:
                async with factory() as session:
                    await attempt_delivery(session, str(item["delivery_id"]), exhaust_retries=False)
            except Exception as exc:  # pragma: no cover
                logger.warning("Background webhook delivery error: %s", exc)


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

    # Create tables & idempotently seed
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    factory = get_session_factory()
    async with factory() as session:
        await seed_database_if_empty(session)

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
    app.add_middleware(SecurityHeadersAndBodyLimitMiddleware)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origin_list,
        allow_origin_regex=settings.cors_origin_regex,
        allow_credentials=False,
        allow_methods=["GET", "POST", "PATCH", "OPTIONS"],
        allow_headers=["Content-Type", "Accept", "Idempotency-Key"],
        expose_headers=["X-RateLimit-Limit", "X-RateLimit-Remaining", "X-RateLimit-Reset", "Retry-After"],
    )

    @app.exception_handler(Exception)
    async def _unhandled_exception_handler(_request: Request, exc: Exception) -> JSONResponse:
        logger.exception("Unhandled LedgerGuard API exception: %s", exc)
        return JSONResponse(status_code=500, content={"detail": "Internal server error."})

    app.include_router(api_router)
    return app


app = create_app()
