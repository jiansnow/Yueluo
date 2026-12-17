"""导图卡片路由（M3）：树读取、增删改、拖拽改父与排序。"""
from __future__ import annotations

import sqlite3
from services import review_history as history
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field, FiniteFloat

from db import repository as repo
from services import card_service, case_service
from services.card_service import CardError
from services.case_service import CaseError

router = APIRouter(prefix="/api", tags=["mindmap"])


def _case_dir(case_id: str):
    try:
        case_dir, _case = case_service.resolve_case(case_id)
        return case_dir
    except CaseError as exc:
        raise HTTPException(status_code=exc.status_code, detail={"message": exc.message})


def _card_error(exc: CardError) -> HTTPException:
    return HTTPException(status_code=exc.status_code, detail={"message": exc.message})


class CreateCardBody(BaseModel):
    parent_id: str | None = None
    content: str = ""
    color: str = "#8A949E"
    heading_level: int = 0
    anchor_id: str | None = None
    id: str | None = None
    sort_index: float | None = None
    tags: list[str] = Field(default_factory=list)
    is_expanded: int = 1


class UpdateCardBody(BaseModel):
    content: str | None = None
    summary: str | None = None
    color: str | None = None
    is_expanded: int | None = None
    heading_level: int | None = None
    tags: list[str] | None = None


class MoveCardBody(BaseModel):
    position: tuple[FiniteFloat, FiniteFloat] | None = None
    parent_id: str | None = None
    before_id: str | None = None
    after_id: str | None = None
    sort_index: float | None = None


@router.get("/cases/{case_id}/cards")
def list_cards(case_id: str) -> dict:
    case_dir = _case_dir(case_id)
    conn = repo.open_case_db(case_dir)
    try:
        with repo.transaction(conn):
            root = card_service.ensure_root(conn, case_id)
        return {"cards": card_service.list_cards(conn), "root_id": root.get("id"), **history.status(case_dir)}
    finally:
        conn.close()


@router.post("/cases/{case_id}/cards")
def create_card(case_id: str, body: CreateCardBody) -> dict:
    case_dir = _case_dir(case_id)
    conn = repo.open_case_db(case_dir)
    try:
        with repo.transaction(conn):
            card_service.ensure_root(conn, case_id)
        with history.record(conn, case_dir, "新建卡片"):
            card = card_service.create_card(
                conn,
                case_id,
                parent_id=body.parent_id,
                content=body.content,
                color=body.color,
                heading_level=body.heading_level,
                anchor_id=body.anchor_id,
                card_id=body.id,
                sort_index=body.sort_index,
                tags=body.tags,
                is_expanded=body.is_expanded,
            )
            return {"card": card}
    except CardError as exc:
        raise _card_error(exc)
    finally:
        conn.close()


@router.patch("/cases/{case_id}/cards/{card_id}")
def update_card(case_id: str, card_id: str, body: UpdateCardBody) -> dict:
    case_dir = _case_dir(case_id)
    conn = repo.open_case_db(case_dir)
    try:
        with (history.record(conn, case_dir, "编辑卡片", card_id) if body.is_expanded is None else repo.transaction(conn)):
            return {"card": card_service.update_card(conn, card_id, body.model_dump(exclude_none=True))}
    except CardError as exc:
        raise _card_error(exc)
    finally:
        conn.close()


@router.post("/cases/{case_id}/cards/{card_id}/move")
def move_card(case_id: str, card_id: str, body: MoveCardBody) -> dict:
    case_dir = _case_dir(case_id)
    conn = repo.open_case_db(case_dir)
    try:
        with history.record(conn, case_dir, "自由放置" if body.position is not None else "移动卡片", card_id):
            card = card_service.move_card(
                conn,
                card_id,
                parent_id=body.parent_id,
                position=body.position,
                before_id=body.before_id,
                after_id=body.after_id,
                sort_index=body.sort_index,
            )
            return {"card": card}
    except CardError as exc:
        raise _card_error(exc)
    finally:
        conn.close()


@router.delete("/cases/{case_id}/cards/{card_id}")
def delete_card(case_id: str, card_id: str) -> dict:
    case_dir = _case_dir(case_id)
    conn = repo.open_case_db(case_dir)
    try:
        with history.record(conn, case_dir, "删除分支", card_id):
            return card_service.delete_card(conn, case_dir, card_id)
    except CardError as exc:
        raise _card_error(exc)
    finally:
        conn.close()


class LevelBody(BaseModel):
    level: int = Field(ge=1)


@router.put("/cases/{case_id}/map-level")
def map_level(case_id: str, body: LevelBody) -> dict:
    case_dir = _case_dir(case_id)
    conn = repo.open_case_db(case_dir)
    try:
        with history.record(conn, case_dir, "按级折叠"):
            return {"expanded": card_service.set_level(conn, case_id, body.level)}
    finally:
        conn.close()

@router.post("/cases/{case_id}/history/{direction}")
def change_history(case_id: str, direction: str) -> dict:
    if direction not in ("undo", "redo"):
        raise HTTPException(400, detail={"message": "未知操作"})
    folder = _case_dir(case_id)
    conn = repo.open_case_db(folder)
    try:
        return history.travel(conn, folder, redo=direction == "redo")
    except history.Conflict as exc:
        raise HTTPException(409, detail={"message": str(exc)}) from exc
    except (sqlite3.Error, OSError) as exc:
        raise HTTPException(409, detail={"message": "无法恢复记录或截图，已取消操作"}) from exc
    finally:
        conn.close()
