from __future__ import annotations

import os
import tempfile
from pathlib import Path
from typing import AsyncGenerator

import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from app.config import get_settings
from app.core.queue import event_queue
from app.core.rate_limiter import rate_limiter
from app.db.base import Base, dispose_engine, get_engine, get_session_factory, init_engine
from app.db.seed import seed_database_if_empty
from app.main import create_app


@pytest_asyncio.fixture
async def test_client() -> AsyncGenerator[AsyncClient, None]:
    # Support real PostgreSQL+Redis in GitHub Actions CI when LEDGERGUARD_TEST_DATABASE_URL
    # and LEDGERGUARD_REDIS_URL are set; otherwise isolate each test with SQLite WAL + in-memory.
    env_db = os.environ.get("LEDGERGUARD_TEST_DATABASE_URL")
    env_redis = os.environ.get("LEDGERGUARD_REDIS_URL")
    tmp_dir: tempfile.TemporaryDirectory[str] | None = None
    redis_client = None

    if env_db:
        db_url = env_db
    else:
        tmp_dir = tempfile.TemporaryDirectory()
        db_path = Path(tmp_dir.name) / "test_ledgerguard.db"
        db_url = f"sqlite+aiosqlite:///{db_path.as_posix()}"

    os.environ["LEDGERGUARD_DATABASE_URL"] = db_url
    os.environ["LEDGERGUARD_ENABLE_BACKGROUND_WORKER"] = "false"
    get_settings.cache_clear()

    # Reset in-memory rate limit buckets between tests
    rate_limiter._buckets.clear()

    # ASGITransport does not trigger FastAPI lifespan, so bind Redis explicitly when configured.
    if env_redis:
        from redis.asyncio import from_url as redis_from_url

        redis_client = redis_from_url(env_redis, decode_responses=True)
        await redis_client.ping()
        existing_keys = [k async for k in redis_client.scan_iter(match="ledgerguard:*")]
        if existing_keys:
            await redis_client.delete(*existing_keys)
        rate_limiter.set_redis(redis_client)
        event_queue.set_redis(redis_client)

    init_engine(db_url)
    engine = get_engine()
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
        await conn.run_sync(Base.metadata.create_all)

    factory = get_session_factory()
    async with factory() as session:
        await seed_database_if_empty(session)

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://testserver") as client:
        yield client

    if redis_client is not None:
        rate_limiter.set_redis(None)
        event_queue.set_redis(None)
        await redis_client.aclose()
    await dispose_engine()
    if tmp_dir is not None:
        tmp_dir.cleanup()
    get_settings.cache_clear()
