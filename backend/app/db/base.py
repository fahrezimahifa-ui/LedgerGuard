from __future__ import annotations

from collections.abc import AsyncGenerator
from pathlib import Path
from typing import Any

from sqlalchemy import event
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.orm import DeclarativeBase

from app.config import get_settings


class Base(DeclarativeBase):
    pass


_engine: AsyncEngine | None = None
_session_factory: async_sessionmaker[AsyncSession] | None = None


def _configure_sqlite_pragmas(sync_engine: Any) -> None:
    @event.listens_for(sync_engine, "connect")
    def _set_sqlite_pragma(dbapi_connection: Any, _connection_record: Any) -> None:
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA journal_mode=WAL")
        cursor.execute("PRAGMA synchronous=NORMAL")
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.execute("PRAGMA busy_timeout=15000")
        cursor.close()


def init_engine(database_url: str | None = None) -> tuple[AsyncEngine, async_sessionmaker[AsyncSession]]:
    global _engine, _session_factory
    settings = get_settings()
    url = database_url or settings.database_url

    if url.startswith("sqlite") and ":memory:" not in url:
        raw_path = url.split("///", 1)[-1]
        if raw_path:
            Path(raw_path).parent.mkdir(parents=True, exist_ok=True)
            if Path(raw_path).exists():
                try:
                    import sqlite3

                    with sqlite3.connect(raw_path, timeout=5.0) as raw_conn:
                        raw_conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
                except Exception:
                    pass

    kwargs: dict[str, Any] = {"future": True, "echo": False}
    if url.startswith("postgresql"):
        kwargs.update({"pool_size": 12, "max_overflow": 20, "pool_pre_ping": True})
    else:
        kwargs.update({"connect_args": {"timeout": 30}})

    _engine = create_async_engine(url, **kwargs)
    if url.startswith("sqlite"):
        _configure_sqlite_pragmas(_engine.sync_engine)
        if ":memory:" not in url:
            try:
                with _engine.sync_engine.connect() as sync_conn:
                    sync_conn.exec_driver_sql("PRAGMA wal_checkpoint(TRUNCATE)")
            except Exception:
                pass

    _session_factory = async_sessionmaker(
        bind=_engine,
        class_=AsyncSession,
        expire_on_commit=False,
        autoflush=False,
    )
    return _engine, _session_factory


def get_engine() -> AsyncEngine:
    global _engine
    if _engine is None:
        init_engine()
    assert _engine is not None
    return _engine


def get_session_factory() -> async_sessionmaker[AsyncSession]:
    global _session_factory
    if _session_factory is None:
        init_engine()
    assert _session_factory is not None
    return _session_factory


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    factory = get_session_factory()
    async with factory() as session:
        yield session


async def dispose_engine() -> None:
    global _engine, _session_factory
    if _engine is not None:
        if str(_engine.url).startswith("sqlite") and ":memory:" not in str(_engine.url):
            try:
                async with _engine.begin() as conn:
                    await conn.exec_driver_sql("PRAGMA wal_checkpoint(TRUNCATE)")
            except Exception:
                pass
        await _engine.dispose()
    _engine = None
    _session_factory = None
