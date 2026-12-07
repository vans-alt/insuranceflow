"""Turns the caller's JWT into a Principal. The agent ALWAYS acts with the caller's own token,
so it can never do more than the human in front of it could do through the UI."""
from __future__ import annotations

import time
from dataclasses import dataclass

import jwt
from fastapi import Header, HTTPException

from .config import settings


@dataclass(frozen=True)
class Principal:
    id: str
    role: str  # CLIENT | ADMIN
    email: str
    name: str
    token: str


def principal_from_token(token: str) -> Principal:
    try:
        c = jwt.decode(token, settings.jwt_secret, algorithms=["HS256"], issuer=settings.jwt_issuer)
    except jwt.PyJWTError as exc:
        raise HTTPException(status_code=401, detail=f"Invalid token: {exc}") from exc
    if c.get("role") not in ("CLIENT", "ADMIN"):
        raise HTTPException(status_code=403, detail="Unknown role")
    return Principal(id=c["sub"], role=c["role"], email=c.get("email", ""), name=c.get("name", ""), token=token)


async def current_principal(authorization: str = Header(default="")) -> Principal:
    scheme, _, token = authorization.partition(" ")
    if scheme != "Bearer" or not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    return principal_from_token(token)


def system_principal(service: str = "agent-service") -> Principal:
    """Short-lived service identity (like `systemToken` in @insure/common) for event-driven background work
    with no end-user in the loop — used only by background work (document indexer, AI claim assessment, KYC verification) — never for tool calls in a chat turn."""
    now = int(time.time())
    token = jwt.encode({"sub": f"svc:{service}", "role": "ADMIN", "name": service, "iss": settings.jwt_issuer,
                        "iat": now, "exp": now + 120}, settings.jwt_secret, algorithm="HS256")
    return Principal(id=f"svc:{service}", role="ADMIN", email="", name=service, token=token)
