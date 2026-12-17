"""`.smap` 开放交换包引擎（M4）：标准 ZIP 内核，可解压、可阅读、可选择性加密。

包内结构（未加密）
    manifest.json    项目与文档清单（人可读，永远是明文，便于压缩包管理器识别）
    mindmap.json     导图卡片 + 原文定位信息（含引用关系）
    assets/<id>.jpg  锚点缩略图
    documents/<md5>.pdf  文档原件（仅「含文档完整包」）
    README.txt       给人看的说明

加密（可选密码）
    manifest.json 保持明文，只多了 crypto 段；
    mindmap.json / assets/* / documents/* 各自变成 <name>.enc（AES-256-GCM，nonce 前置）；
    密钥由 PBKDF2-SHA256(密码, salt, 200k) 派生，crypto 段里存 salt 与一枚校验块。

为什么不用 ZIP 自带加密：标准库只能读、不能写 ZipCrypto，且 ZipCrypto 早已不安全（明文攻击）。
"""
from __future__ import annotations

import base64
import json
import os
import re
import tempfile
import time
import zipfile
from pathlib import Path
from typing import Any

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC

import config
from db import repository as repo
from services import case_service

FORMAT = "smap"
VERSION = 1
KDF_ITERATIONS = 200_000
CHECK_PLAINTEXT = b"smap-password-check-v1"


class SmapError(Exception):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


# ---------------------------------------------------------------- 加密原语


def _derive_key(password: str, salt: bytes, iterations: int) -> bytes:
    kdf = PBKDF2HMAC(algorithm=hashes.SHA256(), length=32, salt=salt, iterations=iterations)
    return kdf.derive(password.encode("utf-8"))


def _encrypt(key: bytes, data: bytes) -> bytes:
    nonce = os.urandom(12)
    return nonce + AESGCM(key).encrypt(nonce, data, None)


def _decrypt(key: bytes, blob: bytes) -> bytes:
    if len(blob) < 13:
        raise SmapError("加密数据损坏（长度不足）", 400)
    return AESGCM(key).decrypt(blob[:12], blob[12:], None)


def _new_crypto(password: str) -> tuple[bytes, dict[str, Any]]:
    salt = os.urandom(16)
    key = _derive_key(password, salt, KDF_ITERATIONS)
    meta = {
        "algo": "AES-256-GCM",
        "kdf": "PBKDF2-SHA256",
        "iterations": KDF_ITERATIONS,
        "salt": base64.b64encode(salt).decode("ascii"),
        "check": base64.b64encode(_encrypt(key, CHECK_PLAINTEXT)).decode("ascii"),
    }
    return key, meta


def unlock(password: str, crypto: dict[str, Any]) -> bytes:
    """校验密码并返回密钥；密码错抛 SmapError。"""
    try:
        salt = base64.b64decode(crypto.get("salt", ""))
        iterations = int(crypto.get("iterations", KDF_ITERATIONS))
        check = base64.b64decode(crypto.get("check", ""))
    except Exception as exc:  # noqa: BLE001
        raise SmapError("包内 crypto 段损坏", 400) from exc
    key = _derive_key(password, salt, iterations)
    try:
        if _decrypt(key, check) != CHECK_PLAINTEXT:
            raise SmapError("密码不正确", 403)
    except SmapError:
        raise
    except Exception as exc:  # noqa: BLE001
        raise SmapError("密码不正确", 403) from exc
    return key


# ---------------------------------------------------------------- 导出


def _read_rows(case_id: str) -> dict[str, Any]:
    case_dir, meta = case_service.resolve_case(case_id)
    conn = repo.open_case_db(case_dir)
    try:
        case_row = conn.execute("SELECT * FROM cases WHERE id = ?", (case_id,)).fetchone()
        docs = [dict(r) for r in conn.execute(
            "SELECT * FROM documents WHERE case_id = ? ORDER BY sort_order, display_name", (case_id,)
        ).fetchall()]
        anchors = [dict(r) for r in conn.execute(
            "SELECT a.* FROM anchors a JOIN documents d ON d.md5 = a.doc_md5"
            " WHERE d.case_id = ? ORDER BY a.doc_md5, a.page, a.rect_y1 DESC", (case_id,)
        ).fetchall()]
        cards = [dict(r) for r in conn.execute(
            "SELECT * FROM cards WHERE case_id = ? ORDER BY sort_index", (case_id,)
        ).fetchall()]
    finally:
        conn.close()
    return {"dir": case_dir, "case": dict(case_row) if case_row else meta, "documents": docs,
            "anchors": anchors, "cards": cards}


def _tree_order(cards: list[dict]) -> list[dict]:
    """按「根 → 子」排队，保证导入时父节点先于子节点插入。"""
    by_parent: dict[str | None, list[dict]] = {}
    for c in cards:
        by_parent.setdefault(c.get("parent_id"), []).append(c)
    out: list[dict] = []
    queue = list(by_parent.get(None, []))
    seen: set[str] = set()
    while queue:
        node = queue.pop(0)
        if node["id"] in seen:
            continue
        seen.add(node["id"])
        out.append(node)
        queue.extend(by_parent.get(node["id"], []))
    for c in cards:  # 环/孤儿兜底：保证一个都不丢
        if c["id"] not in seen:
            out.append(c)
    return out


def export_package(
    case_id: str,
    out_path: Path,
    include_documents: bool = False,
    password: str | None = None,
    job=None,
) -> dict[str, Any]:
    data = _read_rows(case_id)
    case_dir: Path = data["dir"]
    work = repo.work_dir(case_dir)
    docs: list[dict] = data["documents"]
    anchors: list[dict] = data["anchors"]
    cards: list[dict] = data["cards"]

    assets = [(a["id"], work / "assets" / a["crop_image"]) for a in anchors if a.get("crop_image")]
    assets = [(aid, p) for aid, p in assets if p.exists()]

    total = 4 + len(assets) + (len(docs) if include_documents else 0)
    if job:
        job.set_total(total)
        job.note("打包", f"{len(cards)} 张卡片 / {len(anchors)} 个锚点 / {len(docs)} 文档")

    export_docs = []
    for d in docs:
        file_path = Path(d.get("file_path") or "")
        available = bool(d.get("file_path") and file_path.exists())
        export_docs.append({
            "md5": d["md5"],
            "display_name": d["display_name"],
            "logical_vol": d.get("logical_vol"),
            "page_count": d.get("page_count", 0),
            "has_text_layer": d.get("has_text_layer", 0),
            "sort_order": d.get("sort_order", 0),
            "page_offset": d.get("page_offset", 0),
            "packed": bool(include_documents and available),
            "file": f"documents/{d['md5']}.pdf" if (include_documents and available) else None,
            "size": file_path.stat().st_size if available else 0,
        })

    manifest: dict[str, Any] = {
        "format": FORMAT,
        "version": VERSION,
        "app": "Yueluo",
        "app_version": config.APP_VERSION,
        "created_at": repo.now_ms(),
        "case": {
            "name": data["case"].get("name") or case_dir.name,
            "created_at": data["case"].get("created_at"),
            "external_case_id": data["case"].get("external_case_id"),
        },
        "options": {"include_documents": bool(include_documents), "encrypted": bool(password)},
        "documents": export_docs,
        "stats": {"cards": len(cards), "anchors": len(anchors), "assets": len(assets),
                  "documents": len(docs), "pages": sum(int(d.get("page_count") or 0) for d in docs)},
    }

    mindmap = {
        "format": FORMAT,
        "version": VERSION,
        "cards": [
            {
                "id": c["id"],
                "parent_id": c.get("parent_id"),
                "sort_index": c.get("sort_index", 0),
                "heading_level": c.get("heading_level", 0),
                "content": c.get("content", ""),
                "summary": c.get("summary", ""),
                "color": c.get("color", "#8A949E"),
                "tags": c.get("tags", "[]"),
                "anchor_id": c.get("anchor_id"),
                "is_expanded": c.get("is_expanded", 1),
                "float_origin": c.get("float_origin"),
                "custom_dx": c.get("custom_dx", 0),
                "custom_dy": c.get("custom_dy", 0),
                "created_at": c.get("created_at"),
                "updated_at": c.get("updated_at"),
            }
            for c in _tree_order(cards)
        ],
        "anchors": [
            {
                "id": a["id"],
                "doc_md5": a["doc_md5"],
                "page": a["page"],
                "rect": [a["rect_x1"], a["rect_y1"], a["rect_x2"], a["rect_y2"]],
                "subtype": a.get("subtype", "Square"),
                "color": a.get("color", "#C83E37"),
                "quote_text": a.get("quote_text", ""),
                "crop_image": a.get("crop_image"),
                "crop_entry": f"assets/{a['crop_image']}" if a.get("crop_image") else None,
                "created_at": a.get("created_at"),
                "updated_at": a.get("updated_at"),
            }
            for a in anchors
        ],
    }

    readme = (
        "阅络 · 结构化阅读 · .smap 开放包\n"
        "=====================\n"
        f"项目：{manifest['case']['name']}\n"
        f"导出时间：{time.strftime('%Y-%m-%d %H:%M:%S')}\n"
        f"卡片 {manifest['stats']['cards']} 张 / 锚点 {manifest['stats']['anchors']} 个 / "
        f"文档 {manifest['stats']['documents']} 份 / 共 {manifest['stats']['pages']} 页\n"
        f"含文档原件：{'是' if include_documents else '否（仅导图轻量包）'}\n"
        f"密码保护：{'是' if password else '否'}\n\n"
        "本包是标准 ZIP，可直接用任何解压工具打开：\n"
        "  manifest.json  项目与文档清单\n"
        "  mindmap.json   导图卡片与原文定位信息\n"
        "  assets/        锚点缩略图\n"
        "  documents/     文档 PDF（仅完整包）\n"
        "带密码的包中，除 manifest.json 外的文件均为 *.enc（AES-256-GCM），\n"
        "需在阅络 · 结构化阅读中导入并输入密码解密。\n"
    )

    out_path = Path(out_path).expanduser()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_zip = out_path.with_suffix(out_path.suffix + ".part")

    key: bytes | None = None
    if password:
        key, crypto = _new_crypto(password)
        manifest["crypto"] = crypto

    def _add(zf: zipfile.ZipFile, name: str, data_bytes: bytes, compress: int = zipfile.ZIP_DEFLATED) -> None:
        if key:
            zf.writestr(name + ".enc", _encrypt(key, data_bytes), compress)
        else:
            zf.writestr(name, data_bytes, compress)

    try:
        with zipfile.ZipFile(tmp_zip, "w", zipfile.ZIP_DEFLATED, compresslevel=6, allowZip64=True) as zf:
            zf.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
            if job:
                job.step(stage="打包清单")
            _add(zf, "mindmap.json", json.dumps(mindmap, ensure_ascii=False, indent=1).encode("utf-8"))
            if job:
                job.step(stage="打包导图")
            for aid, apath in assets:
                _add(zf, f"assets/{apath.name}", apath.read_bytes(), zipfile.ZIP_STORED)
                if job:
                    job.step(stage="打包缩略图")
            if include_documents:
                for d in export_docs:
                    if not d["packed"]:
                        if job:
                            job.step(stage="跳过缺失文档")
                        continue
                    src = work / "documents" / f"{d['md5']}.pdf"
                    if not src.exists():
                        if job:
                            job.step(stage="跳过缺失文档")
                        continue
                    _add(zf, d["file"], src.read_bytes(), zipfile.ZIP_STORED)
                    if job:
                        job.step(stage=f"打包 {d['display_name']}")
            zf.writestr("README.txt", readme)
            if job:
                job.step(stage="写入说明")
        if job:
            job.step(stage="收尾")
        os.replace(tmp_zip, out_path)
    finally:
        if tmp_zip.exists():
            tmp_zip.unlink(missing_ok=True)

    return {
        "status": "exported",
        "path": str(out_path),
        "size": out_path.stat().st_size,
        "encrypted": bool(password),
        "include_documents": bool(include_documents),
        "stats": manifest["stats"],
        "documents_packed": sum(1 for d in export_docs if d["packed"]),
    }


# ---------------------------------------------------------------- 检查 / 导入


def _safe_member(name: str) -> bool:
    p = Path(name)
    return not p.is_absolute() and ".." not in p.parts


def inspect_package(path: Path) -> dict[str, Any]:
    path = Path(path).expanduser()
    if not path.exists():
        raise SmapError("文件不存在", 404)
    if not zipfile.is_zipfile(path):
        raise SmapError("不是有效的 .smap 包（ZIP 结构损坏）", 400)
    with zipfile.ZipFile(path) as zf:
        if "manifest.json" not in zf.namelist():
            raise SmapError("包内缺少 manifest.json", 400)
        manifest = json.loads(zf.read("manifest.json").decode("utf-8"))
    if manifest.get("format") != FORMAT:
        raise SmapError("不是阅络 · 结构化阅读的 .smap 包", 400)
    return {
        "format": manifest.get("format"),
        "version": manifest.get("version"),
        "app": manifest.get("app"),
        "encrypted": bool(manifest.get("crypto")),
        "case": manifest.get("case", {}),
        "stats": manifest.get("stats", {}),
        "documents": manifest.get("documents", []),
        "options": manifest.get("options", {}),
        "size": path.stat().st_size,
    }


def _unique_case_dir(base: Path, name: str) -> Path:
    name = (name or "导入项目").strip() or "导入项目"
    candidate = base / name
    if not candidate.exists():
        return candidate
    for i in range(1, 100):
        suffix = "（导入）" if i == 1 else f"（导入{i}）"
        candidate = base / f"{name}{suffix}"
        if not candidate.exists():
            return candidate
    return base / f"{name}（导入{int(time.time())}）"


def import_package(
    smap_path: Path,
    password: str | None = None,
    job=None,
    target_root: Path | None = None,
) -> dict[str, Any]:
    info = inspect_package(Path(smap_path))
    with zipfile.ZipFile(Path(smap_path)) as zf:
        manifest = json.loads(zf.read("manifest.json").decode("utf-8"))
    manifest_crypto = manifest.get("crypto")

    key: bytes | None = None
    if manifest_crypto:
        if not password:
            raise SmapError("该包已加密，请先输入密码", 401)
        key = unlock(password, manifest_crypto)

    if job:
        job.set_total(5)
        job.note("解包", info["case"].get("name", ""))

    base = Path(target_root).expanduser() if target_root else config.DATA_ROOT
    base.mkdir(parents=True, exist_ok=True)

    warnings: list[str] = []
    doc_by_md5 = {d["md5"]: d for d in manifest.get("documents", [])}
    if any(not isinstance(k, str) or not re.fullmatch(r"[0-9a-fA-F]{32}", k) for k in doc_by_md5):
        raise SmapError("文档标识无效")
    packed_ok: list[str] = []

    with tempfile.TemporaryDirectory(prefix="smap-import-") as tmp:
        tmp_dir = Path(tmp)
        with zipfile.ZipFile(Path(smap_path)) as zf:
            for member in zf.namelist():
                if not _safe_member(member) or member.endswith("/"):
                    continue
                raw = zf.read(member)
                if member.endswith(".enc"):
                    if key is None:
                        raise SmapError("包内存在加密文件但未提供密码", 401)
                    try:
                        raw = _decrypt(key, raw)
                    except SmapError:
                        raise
                    except Exception as exc:  # noqa: BLE001
                        raise SmapError(f"解密失败：{member}", 400) from exc
                    member = member[:-4]
                if not member or not _safe_member(member):
                    raise SmapError("包内文件路径无效")
                dest = tmp_dir / member
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(raw)
        if job:
            job.step(stage="解密")

        mindmap_path = tmp_dir / "mindmap.json"
        if not mindmap_path.exists():
            raise SmapError("包内缺少 mindmap.json（导图数据）", 400)
        mindmap = json.loads(mindmap_path.read_text("utf-8"))

        case_name = (manifest.get("case") or {}).get("name") or "导入项目"
        if not isinstance(case_name, str) or not _safe_member(case_name) or Path(case_name).name != case_name:
            raise SmapError("项目名称无效")
        for anchor in mindmap.get("anchors", []):
            crop = anchor.get("crop_image")
            if crop and (not isinstance(crop, str) or not _safe_member(crop)
                         or Path(crop).name != crop or anchor.get("crop_entry") != f"assets/{crop}"):
                raise SmapError("摘录图片路径无效")
        case_dir = _unique_case_dir(base, case_name)
        created = case_service.create_case(case_dir.name, str(base))
        case_id = created["id"]
        if job:
            job.step(stage="建立项目")

        work = repo.work_dir(case_dir)
        conn = repo.open_case_db(case_dir)
        try:
            # 1) 文档：有原件走正式导入（保留 MD5 与页数探测），轻量包只写元数据行
            for md5, meta in doc_by_md5.items():
                pdf = tmp_dir / "documents" / f"{md5}.pdf"
                if pdf.exists():
                    res = case_service.import_document(case_id, pdf, display_name=meta.get("display_name"))
                    if res.get("status") != "imported":
                        warnings.append(
                            f"文档「{meta.get('display_name')}」导入失败：{res.get('message') or res.get('status')}"
                        )
                    else:
                        packed_ok.append(md5)
                    if job:
                        job.step(stage=f"导入文档 {meta.get('display_name')}")
                else:
                    ts0 = repo.now_ms()
                    with repo.transaction(conn):
                        conn.execute(
                            "INSERT OR IGNORE INTO documents(md5, case_id, logical_vol, display_name, file_path,"
                            " page_count, has_text_layer, ocr_status, passwd, sort_order, page_offset)"
                            " VALUES(?,?,?,?,'',?,?,'none',NULL,?,?)",
                            (
                                md5, case_id, meta.get("logical_vol"), meta.get("display_name") or md5,
                                int(meta.get("page_count") or 0), int(meta.get("has_text_layer") or 0),
                                int(meta.get("sort_order") or 0), int(meta.get("page_offset") or 0),
                            ),
                        )
                    warnings.append(
                        f"文档「{meta.get('display_name') or md5}」未随包导出，只还原了名称与页数（页面不可查看）"
                    )
                    if job:
                        job.step(stage="写入文档元数据")

            # 2) 锚点（保留 id，缩略图从 assets/ 拷进 work/assets）
            assets_dir = config.ensure_dir(work / "assets")
            ts = repo.now_ms()
            for a in mindmap.get("anchors", []):
                crop_name = a.get("crop_image")
                src_crop = tmp_dir / "assets" / (crop_name or "")
                if crop_name and src_crop.is_file():
                    (assets_dir / crop_name).write_bytes(src_crop.read_bytes())
                elif crop_name:
                    crop_name = None
                rect = a.get("rect") or [0, 0, 0, 0]
                with repo.transaction(conn):
                    conn.execute(
                        "INSERT OR REPLACE INTO anchors(id, doc_md5, page, rect_x1, rect_y1, rect_x2, rect_y2,"
                        " subtype, color, quote_text, crop_image, created_at, updated_at)"
                        " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
                        (
                            a["id"], a["doc_md5"], int(a.get("page") or 1),
                            float(rect[0]), float(rect[1]), float(rect[2]), float(rect[3]),
                            a.get("subtype") or "Square", a.get("color") or "#C83E37",
                            a.get("quote_text") or "", crop_name,
                            int(a.get("created_at") or ts), int(a.get("updated_at") or ts),
                        ),
                    )
            if job:
                job.step(stage="还原锚点")

            # 同级排序值彼此独立，按父子关系的先后恢复外键。
            for c in _tree_order(mindmap.get("cards", [])):
                with repo.transaction(conn):
                    conn.execute(
                        "INSERT OR REPLACE INTO cards(id, case_id, parent_id, sort_index, heading_level, content,"
                        " summary, color, tags, anchor_id, is_expanded, float_origin, custom_dx, custom_dy, created_at, updated_at)"
                        " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                        (
                            c["id"], case_id, c.get("parent_id"), float(c.get("sort_index") or 0),
                            int(c.get("heading_level") or 0), c.get("content") or "", c.get("summary") or "",
                            c.get("color") or "#8A949E", c.get("tags") or "[]", c.get("anchor_id"),
                            int(c.get("is_expanded", 1) if c.get("is_expanded") is not None else 1),
                            c.get("float_origin") if not c.get("parent_id") else None,
                            float(c.get("custom_dx") or 0), float(c.get("custom_dy") or 0),
                            int(c.get("created_at") or ts), int(c.get("updated_at") or ts),
                        ),
                    )
            with repo.transaction(conn):
                conn.execute("UPDATE cases SET updated_at = ? WHERE id = ?", (ts, case_id))
        finally:
            conn.close()

        if job:
            job.step(stage="收尾")

    return {
        "status": "imported",
        "case_id": case_id,
        "case_dir": str(case_dir),
        "case_name": case_dir.name,
        "documents": len(doc_by_md5),
        "documents_packed": len(packed_ok),
        "anchors": len(mindmap.get("anchors", [])),
        "cards": len(mindmap.get("cards", [])),
        "encrypted": bool(key),
        "warnings": warnings,
    }
