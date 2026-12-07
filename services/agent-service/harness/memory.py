"""Agent memory: sessions, message history, rolling summaries, pending human approvals, audit trail.

Stored in SQLite (embedded) — the agent's state is private to the agent-service, like every
other service's DB. Swap for Postgres/DynamoDB when running multiple replicas.
"""
from __future__ import annotations

import json
import sqlite3
import threading
import time
import uuid
from dataclasses import dataclass
from typing import Any

SCHEMA = """
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, role TEXT NOT NULL,
  summary TEXT DEFAULT '', created_at REAL, updated_at REAL);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, role TEXT NOT NULL,
  content TEXT NOT NULL, compacted INTEGER DEFAULT 0, created_at REAL);
CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id, id);
CREATE TABLE IF NOT EXISTS pending_actions (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL, user_id TEXT NOT NULL, tool TEXT NOT NULL,
  args TEXT NOT NULL, summary TEXT NOT NULL, status TEXT NOT NULL, result TEXT, created_at REAL);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, user_id TEXT, role TEXT, tool TEXT,
  args_redacted TEXT, outcome TEXT, duration_ms INTEGER, created_at REAL);
"""


@dataclass
class Session:
    id: str
    user_id: str
    role: str
    summary: str


@dataclass
class PendingAction:
    id: str
    session_id: str
    user_id: str
    tool: str
    args: dict[str, Any]
    summary: str
    status: str


class SessionStore:
    def __init__(self, path: str = ":memory:"):
        self._db = sqlite3.connect(path, check_same_thread=False)
        self._db.row_factory = sqlite3.Row
        self._lock = threading.Lock()
        with self._lock:
            self._db.executescript(SCHEMA)

    def _exec(self, sql: str, params: tuple = ()) -> sqlite3.Cursor:
        with self._lock:
            cur = self._db.execute(sql, params)
            self._db.commit()
            return cur

    # ── sessions ──
    def get_or_create(self, session_id: str | None, user_id: str, role: str) -> Session:
        if session_id:
            row = self._exec("SELECT * FROM sessions WHERE id = ?", (session_id,)).fetchone()
            if row:
                if row["user_id"] != user_id:
                    raise PermissionError("Session belongs to another user")
                return Session(row["id"], row["user_id"], row["role"], row["summary"] or "")
        sid = session_id or str(uuid.uuid4())
        now = time.time()
        self._exec("INSERT INTO sessions VALUES (?,?,?,?,?,?)", (sid, user_id, role, "", now, now))
        return Session(sid, user_id, role, "")

    def get(self, session_id: str) -> Session | None:
        row = self._exec("SELECT * FROM sessions WHERE id = ?", (session_id,)).fetchone()
        return Session(row["id"], row["user_id"], row["role"], row["summary"] or "") if row else None

    def set_summary(self, session_id: str, summary: str) -> None:
        self._exec("UPDATE sessions SET summary = ?, updated_at = ? WHERE id = ?", (summary, time.time(), session_id))

    # ── messages ──
    def append(self, session_id: str, role: str, content: str) -> None:
        self._exec("INSERT INTO messages (session_id, role, content, created_at) VALUES (?,?,?,?)", (session_id, role, content, time.time()))

    def recent(self, session_id: str, turns: int) -> list[dict[str, str]]:
        rows = self._exec(
            "SELECT role, content FROM messages WHERE session_id = ? AND compacted = 0 ORDER BY id DESC LIMIT ?",
            (session_id, turns * 2),
        ).fetchall()
        msgs = [{"role": r["role"], "content": r["content"]} for r in reversed(rows)]
        while msgs and msgs[0]["role"] != "user":  # API requires the first message to be from the user
            msgs.pop(0)
        return msgs

    def uncompacted(self, session_id: str) -> list[sqlite3.Row]:
        return self._exec("SELECT id, role, content FROM messages WHERE session_id = ? AND compacted = 0 ORDER BY id", (session_id,)).fetchall()

    def mark_compacted(self, ids: list[int]) -> None:
        if ids:
            self._exec(f"UPDATE messages SET compacted = 1 WHERE id IN ({','.join('?' * len(ids))})", tuple(ids))

    def transcript(self, session_id: str) -> list[dict[str, Any]]:
        rows = self._exec("SELECT role, content, created_at FROM messages WHERE session_id = ? ORDER BY id", (session_id,)).fetchall()
        return [dict(r) for r in rows]

    # ── human-in-the-loop ──
    def create_pending(self, session_id: str, user_id: str, tool: str, args: dict, summary: str) -> PendingAction:
        pid = str(uuid.uuid4())
        self._exec(
            "INSERT INTO pending_actions VALUES (?,?,?,?,?,?,?,?,?)",
            (pid, session_id, user_id, tool, json.dumps(args), summary, "PENDING", None, time.time()),
        )
        return PendingAction(pid, session_id, user_id, tool, args, summary, "PENDING")

    def get_pending(self, action_id: str) -> PendingAction | None:
        r = self._exec("SELECT * FROM pending_actions WHERE id = ?", (action_id,)).fetchone()
        if not r:
            return None
        return PendingAction(r["id"], r["session_id"], r["user_id"], r["tool"], json.loads(r["args"]), r["summary"], r["status"])

    def resolve_pending(self, action_id: str, status: str, result: Any = None) -> bool:
        cur = self._exec(
            "UPDATE pending_actions SET status = ?, result = ? WHERE id = ? AND status = 'PENDING'",
            (status, json.dumps(result) if result is not None else None, action_id),
        )
        return cur.rowcount == 1  # atomic: an action can be confirmed exactly once

    def finish_pending(self, action_id: str, status: str, result: Any) -> None:
        self._exec("UPDATE pending_actions SET status = ?, result = ? WHERE id = ?", (status, json.dumps(result, default=str), action_id))

    # ── audit ──
    def audit(self, session_id: str, user_id: str, role: str, tool: str, args_redacted: str, outcome: str, duration_ms: int) -> None:
        self._exec(
            "INSERT INTO audit (session_id, user_id, role, tool, args_redacted, outcome, duration_ms, created_at) VALUES (?,?,?,?,?,?,?,?)",
            (session_id, user_id, role, tool, args_redacted, outcome, duration_ms, time.time()),
        )

    def list_audit(self, limit: int = 100, outcome: str | None = None, user_id: str | None = None) -> list[dict]:
        where, params = [], []
        if outcome:
            where.append("outcome LIKE ?")
            params.append(f"{outcome}%")
        if user_id:
            where.append("user_id = ?")
            params.append(user_id)
        sql = "SELECT * FROM audit" + (f" WHERE {' AND '.join(where)}" if where else "") + " ORDER BY id DESC LIMIT ?"
        rows = self._exec(sql, (*params, max(1, min(limit, 500)))).fetchall()
        return [dict(r) for r in rows]
