from __future__ import annotations

import ipaddress
import re
from typing import Any

from fastapi import Request
from fastapi.responses import JSONResponse
from starlette.middleware.base import BaseHTTPMiddleware

MAX_BODY_BYTES = 256 * 1024  # 256 KB
_NUMERIC_RE = re.compile(r"^[+-]?\d+(?:\.\d+)?$")


def extract_client_ip(request: Request) -> str:
    """Extract client IP, trusting forwarded headers only when explicitly behind a reverse proxy."""
    from app.config import get_settings

    if get_settings().trust_proxy_headers:
        for header_name in ("x-vercel-forwarded-for", "x-forwarded-for", "x-real-ip"):
            raw = request.headers.get(header_name)
            if not raw:
                continue
            first = raw.split(",")[0].strip()
            try:
                ipaddress.ip_address(first)
                return first
            except ValueError:
                continue
    return request.client.host if request.client and request.client.host else "local"


def csv_safe_cell(value: Any) -> Any:
    """Neutralize spreadsheet formula injection (DDE/CSV injection) on string cells."""
    if value is None or isinstance(value, (int, float, bool)):
        return value
    text = str(value)
    if not text:
        return text
    if text[0] in ("=", "@", "\t", "\r"):
        return "'" + text
    if text[0] in ("+", "-") and not _NUMERIC_RE.match(text):
        return "'" + text
    return text


class SecurityHeadersAndBodyLimitMiddleware(BaseHTTPMiddleware):
    """Attach defensive HTTP headers and cap request body size against DoS."""

    async def dispatch(self, request: Request, call_next):
        content_length = request.headers.get("content-length")
        if content_length is not None:
            try:
                if int(content_length) > MAX_BODY_BYTES:
                    return JSONResponse(
                        status_code=413,
                        content={"detail": "Request payload too large."},
                    )
            except ValueError:
                return JSONResponse(
                    status_code=400,
                    content={"detail": "Invalid Content-Length header."},
                )

        if request.method in {"POST", "PUT", "PATCH"}:
            body = await request.body()
            if len(body) > MAX_BODY_BYTES:
                return JSONResponse(
                    status_code=413,
                    content={"detail": "Request payload too large."},
                )

        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        response.headers.setdefault(
            "Permissions-Policy", "camera=(), microphone=(), geolocation=(), browsing-topics=()"
        )
        if request.url.path.startswith("/api/"):
            response.headers.setdefault("Cache-Control", "no-store")
        return response
