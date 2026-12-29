from __future__ import annotations

from functools import lru_cache
from pathlib import Path
import secrets
from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


ROOT_DIR = Path(__file__).resolve().parents[2]
DEFAULT_DATA_DIR = ROOT_DIR / "data"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="LEDGERGUARD_", env_file=".env", extra="ignore")

    app_name: str = "LedgerGuard Payment & Risk Core"
    app_version: str = "1.0.0"

    # Database: PostgreSQL+asyncpg in Docker/CI/Cloud, SQLite WAL fallback for local dev
    database_url: str = f"sqlite+aiosqlite:///{(DEFAULT_DATA_DIR / 'ledgerguard.db').as_posix()}"

    # Redis: optional; when unset uses thread-safe in-memory sliding window & asyncio.Queue
    redis_url: str | None = None

    # Webhook HMAC signing (ephemeral 192-bit secret unless configured via env)
    webhook_signing_secret: str = Field(
        default_factory=lambda: f"whsec_{secrets.token_hex(24)}"
    )

    # Production hardening toggles
    disable_docs: bool = False
    trust_proxy_headers: bool = False

    # Rate limits
    rate_limit_requests: int = 120
    rate_limit_window_sec: int = 60
    probe_rate_limit_requests: int = 10
    probe_rate_limit_window_sec: int = 15

    # CORS (narrowed strictly to local dev and owned Vercel deployment hostnames)
    cors_origins: str = "http://localhost:3001,http://127.0.0.1:3001,http://localhost:3000,http://127.0.0.1:3000"
    cors_origin_regex: str | None = (
        r"^https://ledgerguard(-three|-sagittarius2|-[a-z0-9]+-sagittarius2)\.vercel\.app$"
    )

    # Display FX rate (deterministic reference for USD/IDR toggle)
    fx_usd_idr: float = 15850.0

    # Background worker
    enable_background_worker: bool = True

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]

    @property
    def is_postgres(self) -> bool:
        return self.database_url.startswith("postgresql")

    @property
    def db_dialect_label(self) -> str:
        return "postgresql" if self.is_postgres else "sqlite-wal"

    @property
    def engine_mode(self) -> str:
        cache_mode = "redis" if self.redis_url else "memory"
        return f"{'postgresql' if self.is_postgres else 'sqlite'}+{cache_mode}"


@lru_cache
def get_settings() -> Settings:
    DEFAULT_DATA_DIR.mkdir(parents=True, exist_ok=True)
    return Settings()
