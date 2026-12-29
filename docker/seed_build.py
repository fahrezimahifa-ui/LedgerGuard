import asyncio
import os
import sys

sys.path.insert(0, "/app/backend")

from app.db.base import (
    Base,
    dispose_engine,
    get_engine,
    get_session_factory,
    init_engine,
)
from app.db.seed import seed_database_if_empty


async def main() -> None:
    db_url = os.environ.get(
        "LEDGERGUARD_DATABASE_URL",
        "sqlite+aiosqlite:////app/seed/ledgerguard.db",
    )
    init_engine(db_url)
    eng = get_engine()
    async with eng.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    factory = get_session_factory()
    async with factory() as session:
        await seed_database_if_empty(session)
    await dispose_engine()
    print("SEEDED_OK")


if __name__ == "__main__":
    asyncio.run(main())
