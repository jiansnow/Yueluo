"""全文档离线 OCR 索引 + 跨文档搜索（M4）。

两类文档走两条路，但对外是同一份索引与同一套搜索结果：
  * 有文字层  → pypdfium2 一页一次 `get_text_range()` 取全文（毫秒级），命中后再用
                `textpage.search()` 反查字符框，得到精确的「命中行」矩形；
  * 扫描件    → 使用 macOS Vision，一次输出整页
                每行的文字与 PDF 坐标包围盒，逐页写进索引。

索引落盘在 `<项目>/.smap_work/ocr/<md5>.jsonl`，一行一页：
    {"page": 12, "w": 595.0, "h": 842.0, "text": "……"}                    # 文字层
    {"page": 12, "w": 595.0, "h": 842.0, "lines": [{"t":"……","b":[...]}]} # 扫描件
配套 `<md5>.meta.json` 记录已完成页，天然支持断点续跑。

队列：一次任务最多 4 个并发（扫描件按 40 页切块），进度通过 WebSocket 推给状态栏。
"""
from __future__ import annotations

import json
import os
import tempfile
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import config
from db import repository as repo
from services import case_service, pdf_service

OCR_SUBDIR = "ocr"
INDEX_VERSION = 1
MAX_WORKERS = 4
CHUNK_PAGES = 40


_cache_lock = threading.Lock()
_text_cache: dict[str, tuple[float, list[dict]]] = {}


# ---------------------------------------------------------------- 路径与 meta


def _index_dir(case_dir: Path) -> Path:
    return config.ensure_dir(repo.work_dir(case_dir) / OCR_SUBDIR)


def _jsonl_path(case_dir: Path, md5: str) -> Path:
    return _index_dir(case_dir) / f"{md5}.jsonl"


def _meta_path(case_dir: Path, md5: str) -> Path:
    return _index_dir(case_dir) / f"{md5}.meta.json"


def _read_meta(case_dir: Path, md5: str) -> dict[str, Any]:
    p = _meta_path(case_dir, md5)
    if not p.exists():
        return {"md5": md5, "version": INDEX_VERSION, "mode": None, "page_count": 0,
                "done_pages": [], "engine": None, "updated_at": 0}
    try:
        return json.loads(p.read_text("utf-8"))
    except Exception:
        return {"md5": md5, "version": INDEX_VERSION, "mode": None, "page_count": 0,
                "done_pages": [], "engine": None, "updated_at": 0}


def _write_meta(case_dir: Path, md5: str, meta: dict[str, Any]) -> None:
    meta["updated_at"] = repo.now_ms()
    _meta_path(case_dir, md5).write_text(json.dumps(meta, ensure_ascii=False), "utf-8")


def _append_rows(case_dir: Path, md5: str, rows: list[dict]) -> None:
    if not rows:
        return
    with _jsonl_path(case_dir, md5).open("a", encoding="utf-8") as fh:
        for r in rows:
            fh.write(json.dumps(r, ensure_ascii=False) + "\n")


def _load_rows(case_dir: Path, md5: str) -> list[dict]:
    path = _jsonl_path(case_dir, md5)
    if not path.exists():
        return []
    try:
        mtime = path.stat().st_mtime
    except OSError:
        return []
    with _cache_lock:
        cached = _text_cache.get(md5)
        if cached and cached[0] == mtime:
            return cached[1]
    rows: list[dict] = []
    with path.open("r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                rows.append(json.loads(line))
            except Exception:
                continue
    with _cache_lock:
        _text_cache[md5] = (mtime, rows)
    return rows


# ---------------------------------------------------------------- 建索引


def _text_layer_pages(doc_path: Path, password: str | None, pages: list[int]) -> list[dict]:
    out: list[dict] = []
    with pdf_service._LOCK:  # noqa: SLF001 - 与栅格化共用文档锁
        doc = pdf_service.open_document(doc_path, password)
        total = len(doc)
        for page_no in pages:
            if page_no < 1 or page_no > total:
                continue
            page = doc[page_no - 1]
            w = float(page.get_width())
            h = float(page.get_height())
            textpage = page.get_textpage()
            try:
                text = textpage.get_text_range() or ""
            finally:
                try:
                    textpage.close()
                except Exception:
                    pass
            clean = "\n".join(ln.strip() for ln in text.splitlines() if ln.strip())
            out.append({"page": page_no, "w": w, "h": h, "text": clean})
    return out


_rapid_index_engine = None
_rapid_index_lock = threading.Lock()


def _rapid_available() -> bool:
    try:
        import rapidocr_onnxruntime  # noqa: F401
        return True
    except Exception:
        return False


def _rapid_page_lines(image_path: Path, page_w: float, page_h: float) -> list[dict] | None:
    global _rapid_index_engine
    try:
        from PIL import Image
        with _rapid_index_lock:
            if _rapid_index_engine is None:
                from rapidocr_onnxruntime import RapidOCR
                _rapid_index_engine = RapidOCR()
            engine = _rapid_index_engine
        with Image.open(image_path) as im:
            img_w, img_h = im.size
        if img_w <= 0 or img_h <= 0:
            return []
        result, _ = engine(str(image_path))
        if not result:
            return []
        sx = page_w / float(img_w)
        sy = page_h / float(img_h)
        lines: list[dict] = []
        for item in result:
            box, text = item[0], (item[1] or "").strip()
            if not text or not box:
                continue
            xs = [float(p[0]) for p in box]
            ys = [float(p[1]) for p in box]
            x1 = max(0.0, min(xs) * sx)
            x2 = min(page_w, max(xs) * sx)
            y1 = max(0.0, page_h - max(ys) * sy)
            y2 = min(page_h, page_h - min(ys) * sy)
            lines.append({"t": text, "b": [round(x1, 2), round(y1, 2), round(x2, 2), round(y2, 2)]})
        return lines
    except Exception:
        return None


def _ocr_chunk(doc_path: Path, pages: list[int], password: str | None = None) -> list[dict]:
    from services import vision_inprocess
    use_vision = vision_inprocess.available()
    use_rapid = (not use_vision) and _rapid_available()
    if not use_vision and not use_rapid:
        raise RuntimeError("扫描页索引需要 macOS Vision 或 RapidOCR（rapidocr-onnxruntime）")
    rows = []
    with tempfile.TemporaryDirectory(prefix="yueluo-index-") as tmp:
        image = Path(tmp) / "page.jpg"
        for number in pages:
            with pdf_service._LOCK:
                page = pdf_service.open_document(doc_path, password)[number - 1]
                try:
                    w, h = page.get_size()
                finally:
                    page.close()
            scale = min(200 / 72, 3500 / max(w, h, 1))
            image.write_bytes(pdf_service.render_page_jpeg(doc_path, number, scale, password, 92))
            lines = (
                vision_inprocess.page_lines(image, w, h)
                if use_vision
                else _rapid_page_lines(image, w, h)
            )
            if lines is None:
                raise RuntimeError(f"第 {number} 页文字识别失败")
            rows.append({"page": number, "w": w, "h": h, "lines": lines})
    return rows


def index_document(case_dir: Path, doc: dict, job=None) -> dict[str, Any]:
    """给单份文档建（或续建）索引；返回统计。"""
    md5 = doc["md5"]
    path = Path(doc.get("file_path") or "")
    if not doc.get("file_path") or not path.exists():
        return {"md5": md5, "skipped": "missing_file", "pages": 0}
    password = doc.get("passwd") or None
    page_count = int(doc.get("page_count") or 0)
    mode = "text" if int(doc.get("has_text_layer") or 0) else "ocr"

    meta = _read_meta(case_dir, md5)
    if meta.get("mode") != mode:
        # 模式变了（例如刚统一 A4 变成新 MD5）就整份重建
        _jsonl_path(case_dir, md5).unlink(missing_ok=True)
        meta = {"md5": md5, "version": INDEX_VERSION, "mode": mode, "page_count": page_count,
                "done_pages": [], "engine": None, "updated_at": 0}
        _write_meta(case_dir, md5, meta)

    done = set(int(p) for p in meta.get("done_pages", []))
    todo = [p for p in range(1, page_count + 1) if p not in done]
    if not todo:
        return {"md5": md5, "mode": mode, "pages": len(done), "indexed": 0}

    indexed = 0
    if mode == "text":
        for chunk_start in range(0, len(todo), 200):
            if job and job.cancelled():
                break
            batch = todo[chunk_start:chunk_start + 200]
            rows = _text_layer_pages(path, password, batch)
            _append_rows(case_dir, md5, rows)
            got = [r["page"] for r in rows]
            done.update(got)
            meta["done_pages"] = sorted(done)
            meta["engine"] = "text-layer"
            meta["page_count"] = page_count
            _write_meta(case_dir, md5, meta)
            indexed += len(got)
            if job:
                job.step(len(got), stage=f"索引 {doc.get('display_name')}")
    else:
        for chunk_start in range(0, len(todo), CHUNK_PAGES):
            if job and job.cancelled():
                break
            batch = todo[chunk_start:chunk_start + CHUNK_PAGES]
            if not batch:
                continue
            try:
                rows = _ocr_chunk(path, batch, password)
            except Exception as exc:  # noqa: BLE001
                if job:
                    job.note("OCR 失败", f"{doc.get('display_name')}: {exc}")
                return {"md5": md5, "error": str(exc), "pages": indexed}
            _append_rows(case_dir, md5, rows)
            got = [r["page"] for r in rows]
            done.update(got)
            meta["done_pages"] = sorted(done)
            meta["engine"] = "apple-vision"
            meta["page_count"] = page_count
            _write_meta(case_dir, md5, meta)
            indexed += len(got)
            if job:
                job.step(len(got), stage=f"OCR {doc.get('display_name')}")

    return {"md5": md5, "mode": mode, "pages": len(done), "indexed": indexed}


def pending_pages(case_dir: Path, doc: dict) -> int:
    if not doc.get("file_path") or not Path(doc["file_path"]).exists():
        return 0
    meta = _read_meta(case_dir, doc["md5"])
    page_count = int(doc.get("page_count") or 0)
    done = len(meta.get("done_pages") or [])
    if meta.get("mode") and meta.get("mode") != ("text" if int(doc.get("has_text_layer") or 0) else "ocr"):
        return page_count
    return max(0, page_count - done)


def _index_one_doc_direct(case_id: str, case_dir: Path, doc: dict, job=None) -> dict[str, Any]:
    try:
        return index_document(case_dir, doc, job)
    except Exception as exc:  # noqa: BLE001
        return {"md5": doc.get("md5"), "error": str(exc)}


def start_index_job(case_id: str, docs: list[str] | None = None, job_service=None) -> dict[str, Any]:
    """起一个全文档索引任务（4 并发 + 断点续跑）。"""
    from services import job_service as js  # 局部导入避免循环依赖

    case_dir, _ = case_service.resolve_case(case_id)
    all_docs = [d for d in case_service.list_documents(case_id) if d.get("file_path")]
    selected = [d for d in all_docs if (not docs or d["md5"] in docs)]

    total = sum(pending_pages(case_dir, d) for d in selected)

    def _work(job):
        if total == 0:
            job.note("无需处理", "索引已是最新")
            return {"documents": 0, "pages": 0}
        job.note("准备", f"{len(selected)} 份文档 / {total} 页待索引")
        results: list[dict] = []
        with ThreadPoolExecutor(max_workers=MAX_WORKERS) as pool:
            futures = []
            for doc in selected:
                todo = pending_pages(case_dir, doc)
                if todo <= 0:
                    continue
                futures.append(pool.submit(_index_one_doc_direct, case_id, case_dir, doc, job))
            for fut in futures:
                if job.cancelled():
                    break
                results.append(fut.result())
        pages = sum(int(r.get("indexed") or 0) for r in results)
        errors = [r for r in results if r.get("error")]
        return {"documents": len(results), "pages": pages, "errors": errors}

    return js.start("ocr_index", "整份文档 OCR 索引", _work, total=total).snapshot()


# ---------------------------------------------------------------- 搜索


def _hit_box_from_textpage(doc_path: Path, password: str | None, page_no: int, needle: str) -> list[float] | None:
    """命中位置反查字符框：首字符左下 → 末字符右上。"""
    try:
        with pdf_service._LOCK:  # noqa: SLF001
            doc = pdf_service.open_document(doc_path, password)
            if page_no < 1 or page_no > len(doc):
                return None
            page = doc[page_no - 1]
            textpage = page.get_textpage()
            try:
                # pypdfium2 的 search() 返回 PdfTextSearcher，要 get_next() 取 (index, match_len)
                searcher = textpage.search(needle, match_case=False, match_whole_word=False)
                first = searcher.get_next()
                if not first:
                    return None
                index, length = int(first[0]), int(first[1])
                last = min(index + max(1, length) - 1, textpage.count_chars() - 1)
                b1 = textpage.get_charbox(index)
                b2 = textpage.get_charbox(last)
                if not b1 or not b2:
                    return None
                return [min(b1[0], b2[0]), min(b1[1], b2[1]), max(b1[2], b2[2]), max(b1[3], b2[3])]
            finally:
                try:
                    textpage.close()
                except Exception:
                    pass
    except Exception:
        return None


def _snippet(text: str, pos: int, radius: int = 40) -> str:
    start = max(0, pos - radius)
    end = min(len(text), pos + radius)
    return ("…" if start else "") + text[start:end].replace("\n", " ") + ("…" if end < len(text) else "")


def search_case(case_id: str, query: str, limit: int = 300) -> dict[str, Any]:
    q = (query or "").strip()
    if len(q) < 1:
        return {"query": q, "hits": [], "total": 0, "scanned": 0, "indexed_pages": 0}
    case_dir, _ = case_service.resolve_case(case_id)
    docs = case_service.list_documents(case_id)
    doc_by_md5 = {d["md5"]: d for d in docs}
    needle = q.casefold()

    hits: list[dict] = []
    indexed_pages = 0
    stale: list[str] = []

    for md5, doc in doc_by_md5.items():
        rows = _load_rows(case_dir, md5)
        if not rows:
            continue
        meta = _read_meta(case_dir, md5)
        indexed_pages += len(rows)
        done_pages = set(int(p) for p in meta.get("done_pages") or [])
        if len(done_pages) < int(doc.get("page_count") or 0):
            stale.append(md5)
        for row in rows:
            page_no = int(row.get("page") or 0)
            if row.get("lines") is not None:
                for ln in row["lines"]:
                    text = ln.get("t") or ""
                    pos = text.casefold().find(needle)
                    if pos < 0:
                        continue
                    hits.append({
                        "md5": md5,
                        "doc": doc.get("display_name"),
                        "page": page_no,
                        "text": text,
                        "snippet": _snippet(text, pos),
                        "box": ln.get("b"),
                        "kind": "ocr",
                    })
            else:
                text = row.get("text") or ""
                pos = text.casefold().find(needle)
                while pos >= 0 and len(hits) < limit * 4:
                    line_start = text.rfind("\n", 0, pos) + 1
                    line_end = text.find("\n", pos)
                    line = text[line_start: line_end if line_end >= 0 else len(text)]
                    hits.append({
                        "md5": md5,
                        "doc": doc.get("display_name"),
                        "page": page_no,
                        "text": line.strip()[:200],
                        "snippet": _snippet(text, pos),
                        "box": None,
                        "kind": "text",
                        "_needle": q,
                    })
                    pos = text.casefold().find(needle, pos + len(needle))
            if len(hits) >= limit * 4:
                break
        if len(hits) >= limit * 4:
            break

    # 文字层命中：反查精确行框（只对真正命中的页付出代价）
    for hit in hits:
        if hit.get("box") is None and hit.get("kind") == "text":
            doc = doc_by_md5.get(hit["md5"])
            if doc and doc.get("file_path"):
                hit["box"] = _hit_box_from_textpage(
                    Path(doc["file_path"]), doc.get("passwd") or None, hit["page"], hit.pop("_needle", q)
                )

    hits = hits[:limit]
    return {
        "query": q,
        "total": len(hits),
        "hits": hits,
        "indexed_pages": indexed_pages,
        "partial_docs": stale,
        "documents": len(doc_by_md5),
    }


def status(case_id: str) -> dict[str, Any]:
    case_dir, _ = case_service.resolve_case(case_id)
    docs = case_service.list_documents(case_id)
    out = []
    for d in docs:
        meta = _read_meta(case_dir, d["md5"])
        done = len(meta.get("done_pages") or [])
        pages = int(d.get("page_count") or 0)
        out.append({
            "md5": d["md5"],
            "doc": d.get("display_name"),
            "page_count": pages,
            "indexed": done,
            "mode": meta.get("mode"),
            "engine": meta.get("engine"),
            "missing_file": not bool(d.get("file_path") and Path(d["file_path"]).exists()),
            "done": pages > 0 and done >= pages,
        })
    total_pages = sum(int(d["page_count"]) for d in out)
    indexed = sum(int(d["indexed"]) for d in out)
    return {"documents": out, "total_pages": total_pages, "indexed_pages": indexed,
            "complete": total_pages > 0 and indexed >= total_pages}
