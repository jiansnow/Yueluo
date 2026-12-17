"""SQLite 访问层：连接、事务、schema 初始化、通用小工具。"""
from __future__ import annotations

import sqlite3
import time
import uuid
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

from config import SCHEMA_PATH, DB_FILENAME, WORK_DIRNAME

SCHEMA_VERSION = "2"


def now_ms() -> int:
    return int(time.time() * 1000)


def new_id() -> str:
    return uuid.uuid4().hex


def connect(db_path: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(str(db_path), timeout=10.0, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode = WAL")
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 8000")
    return conn


@contextmanager
def transaction(conn: sqlite3.Connection) -> Iterator[sqlite3.Connection]:
    """写事务：BEGIN IMMEDIATE 拿写锁，异常回滚。

    可嵌套：已在事务里时并入外层（服务之间互相调用很常见，不能让第二次 BEGIN 报错）。
    """
    if conn.in_transaction:
        yield conn
        return
    conn.execute("BEGIN IMMEDIATE")
    try:
        yield conn
        conn.execute("COMMIT")
    except Exception:
        conn.execute("ROLLBACK")
        raise


def work_dir(case_dir: Path) -> Path:
    return case_dir / WORK_DIRNAME


def db_path(case_dir: Path) -> Path:
    return work_dir(case_dir) / DB_FILENAME


def init_db(db_file: Path) -> sqlite3.Connection:
    """建立（或补齐）主库，幂等。"""
    db_file.parent.mkdir(parents=True, exist_ok=True)
    conn = connect(db_file)
    conn.executescript(SCHEMA_PATH.read_text(encoding="utf-8"))
    with transaction(conn):
        if "float_origin" not in {col[1] for col in conn.execute("PRAGMA table_info(cards)")}:
            conn.execute("ALTER TABLE cards ADD COLUMN float_origin TEXT")
        conn.execute(
            "INSERT INTO meta(key, value) VALUES('schema_version', ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (SCHEMA_VERSION,),
        )
        conn.execute(
            "INSERT OR IGNORE INTO meta(key, value) VALUES('created_at', ?)", (str(now_ms()),)
        )
    return conn


def open_case_db(case_dir: Path) -> sqlite3.Connection:
    return init_db(db_path(case_dir))


def row_to_dict(row: sqlite3.Row | None) -> dict | None:
    return dict(row) if row is not None else None


# ---------------------------------------------------------------------------
# 锚点一致性：删除卡片后清理无引用锚点（M3 使用，M1 先落实现，避免后面补丁）
# ---------------------------------------------------------------------------
def cleanup_orphan_anchors(conn: sqlite3.Connection, anchor_ids: list[str]) -> list[str]:
    """删除既无卡片引用、也无外部 chunk 引用的锚点，返回被删的 id 列表。

    注意：只删 DB 记录；assets/ 下的截图由调用方按返回的 crop_image 一并删除。
    """
    deleted: list[str] = []
    for aid in set(filter(None, anchor_ids)):
        row = conn.execute(
            "SELECT a.id, a.crop_image, a.external_chunk_id, "
            "  (SELECT COUNT(*) FROM cards c WHERE c.anchor_id = a.id) AS refs "
            "FROM anchors a WHERE a.id = ?",
            (aid,),
        ).fetchone()
        if row is None:
            continue
        if row["refs"] == 0 and not row["external_chunk_id"]:
            conn.execute("DELETE FROM anchors WHERE id = ?", (aid,))
            deleted.append(aid)
    return deleted
