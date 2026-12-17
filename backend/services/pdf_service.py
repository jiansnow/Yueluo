"""PDF 处理服务。

M1：探针（页数 / 加密 / 文字层）。
M2：页几何、整页栅格化（降级兜底）、框选区域裁图、一键统一 A4（pypdf 矢量重排 + 仿射变换）。

坐标约定：全链路使用 **PDF 用户空间坐标（原点左下，单位 pt）**，矩形 (x1, y1, x2, y2)，x1<x2、y1<y2。
前端 pdfjs 的 viewport.convertToPdfPoint() 输出的正是这套坐标，无需上下翻转。

许可：只用 pypdf(BSD) + pypdfium2(Apache-2.0) + Pillow(HPND)，**不含任何 AGPLv3 原件（见 THIRD_PARTY_NOTICES）**。
"""
from __future__ import annotations

import atexit
import hashlib
import io
import threading
import time
from pathlib import Path

import pypdfium2 as pdfium
from pypdf import PdfReader, PdfWriter, Transformation
from pypdf.generic import RectangleObject

TEXT_SAMPLE_PAGES = 5
TEXT_MIN_CHARS = 30

A4_PORTRAIT = (595.276, 841.89)  # 210 × 297 mm


# ---------------------------------------------------------------------------
# 基础探针
# ---------------------------------------------------------------------------
def md5_of(path: Path, chunk: int = 1024 * 1024) -> str:
    h = hashlib.md5()
    with path.open("rb") as fh:
        while True:
            block = fh.read(chunk)
            if not block:
                break
            h.update(block)
    return h.hexdigest()


def _sample_indexes(page_count: int, limit: int = TEXT_SAMPLE_PAGES) -> list[int]:
    if page_count <= 0:
        return []
    if page_count <= limit:
        return list(range(page_count))
    step = (page_count - 1) / (limit - 1)
    return sorted({int(round(i * step)) for i in range(limit)})


def detect_text_layer(reader: PdfReader, page_count: int) -> bool:
    """抽样判断是否有可用文字层：任一抽样页有效字符 >= 30 即认定有文字层。"""
    for idx in _sample_indexes(page_count):
        try:
            text = reader.pages[idx].extract_text() or ""
        except Exception:
            continue
        if len("".join(text.split())) >= TEXT_MIN_CHARS:
            return True
    return False


def probe_pdf(path: Path, password: str | None = None) -> dict:
    """读取 PDF 元信息。

    返回：
      status: ok | needs_password | bad_password | error
      page_count / encrypted / has_text_layer / title / message
    """
    try:
        reader = PdfReader(str(path))
    except Exception as exc:  # 损坏或非 PDF
        return {"status": "error", "message": f"无法解析 PDF：{exc}"}
    try:
        return _probe_reader(reader, password)
    finally:
        close_reader(reader)


def _probe_reader(reader: PdfReader, password: str | None) -> dict:
    encrypted = bool(reader.is_encrypted)
    if encrypted:
        if not password:
            return {"status": "needs_password", "encrypted": True, "message": "该 PDF 已加密，需要打开密码"}
        try:
            ok = reader.decrypt(password)
        except Exception as exc:
            return {"status": "error", "message": f"解密失败：{exc}"}
        if not ok:
            return {"status": "bad_password", "encrypted": True, "message": "密码不正确"}

    try:
        page_count = len(reader.pages)
    except Exception as exc:
        return {"status": "error", "message": f"读取页数失败：{exc}"}

    try:
        has_text = detect_text_layer(reader, page_count)
    except Exception:
        has_text = False

    title = ""
    try:
        meta_title = (reader.metadata or {}).get("/Title")
        if isinstance(meta_title, str):
            title = meta_title.strip()
    except Exception:
        pass

    return {
        "status": "ok",
        "encrypted": encrypted,
        "page_count": page_count,
        "has_text_layer": 1 if has_text else 0,
        "title": title,
    }


# ---------------------------------------------------------------------------
# 栅格化（pypdfium2）——带少量文档句柄缓存：连续翻页不重复解析整份 PDF
# ---------------------------------------------------------------------------
_CACHE: dict[tuple[str, float, int], pdfium.PdfDocument] = {}
_CACHE_ORDER: list[tuple[str, float, int]] = []
_CACHE_LIMIT = 3
_LOCK = threading.RLock()


def open_document(path: Path, password: str | None = None):
    stat = path.stat()
    key = (str(path), stat.st_mtime, stat.st_size)

    with _LOCK:
        doc = _CACHE.get(key)
        if doc is None:
            doc = pdfium.PdfDocument(str(path), password=password or None)
            _CACHE[key] = doc
            _CACHE_ORDER.append(key)
            while len(_CACHE_ORDER) > _CACHE_LIMIT:
                old = _CACHE_ORDER.pop(0)
                stale = _CACHE.pop(old, None)
                if stale is not None:
                    try:
                        stale.close()
                    except Exception:
                        pass
        else:
            try:
                _CACHE_ORDER.remove(key)
            except ValueError:
                pass
            _CACHE_ORDER.append(key)
        return doc


def close_reader(reader: PdfReader) -> None:
    """释放 pypdf 持有的文件句柄。

    pypdf 的 `PdfReader(path)` 会自己打开文件并挂在 `reader.stream` 上；
    macOS 上文件被占用也能删，Windows 上则抛 WinError 32，
    所以这里显式关掉，不要等 GC（reader 与 pages 之间有循环引用，回收得更晚）。
    """
    stream = getattr(reader, "stream", None)
    if stream is not None:
        try:
            stream.close()
        except Exception:
            pass


def close_cache() -> None:
    with _LOCK:
        for doc in _CACHE.values():
            try:
                doc.close()
            except Exception:
                pass
        _CACHE.clear()
        _CACHE_ORDER.clear()


atexit.register(close_cache)


def page_geometries(path: Path, password: str | None = None) -> list[dict]:
    """每页显示尺寸（已套用 /Rotate）与原始 MediaBox 尺寸，供前端做虚拟滚动占位。"""
    with _LOCK:
        doc = open_document(path, password)
        out: list[dict] = []
        for i in range(len(doc)):
            page = doc[i]
            width, height = page.get_size()  # 已套 /Rotate 的显示尺寸
            rotation = int(page.get_rotation()) % 360
            mb = page.get_mediabox()
            raw_w, raw_h = float(mb[2] - mb[0]), float(mb[3] - mb[1])
            out.append(
                {
                    "page": i + 1,
                    "width": round(width, 2),
                    "height": round(height, 2),
                    "raw_width": round(raw_w, 2),
                    "raw_height": round(raw_h, 2),
                    "rotation": rotation,
                }
            )
        return out


def render_page_jpeg(
    path: Path,
    page_no: int,
    scale: float = 1.5,
    password: str | None = None,
    quality: int = 82,
) -> bytes:
    """整页栅格化（前端渲染 4 秒超时后的降级兜底）。page_no 为 1-based。"""
    with _LOCK:
        doc = open_document(path, password)
        if page_no < 1 or page_no > len(doc):
            raise ValueError(f"页码越界：{page_no}")
        bitmap = doc[page_no - 1].render(scale=max(0.2, min(float(scale), 6.0)))
        image = bitmap.to_pil().convert("RGB")
        _ = image.size
    buf = io.BytesIO()
    image.save(buf, format="JPEG", quality=quality, optimize=True)
    return buf.getvalue()


def content_rect_to_display(
    rect: tuple[float, float, float, float], mediabox_w: float, mediabox_h: float, rotation: int
) -> tuple[float, float, float, float]:
    """内容空间（未旋转）矩形 → 显示空间矩形。

    实测（mixed-6p.pdf 四种 /Rotate 逐页 OCR 验证）：
      rot=0    identity
      rot=90   (x,y) → (y, W - x)
      rot=180  (x,y) → (W - x, H - y)
      rot=270  (x,y) → (H - y, x)
    其中 W/H 是 MediaBox 宽高。pypdfium2 的 render(crop=…) 用的是**显示空间**四边内缩量。
    """
    x1, y1, x2, y2 = rect
    x1, x2 = sorted((x1, x2))
    y1, y2 = sorted((y1, y2))
    r = rotation % 360
    if r == 90:
        return (y1, mediabox_w - x2, y2, mediabox_w - x1)
    if r == 180:
        return (mediabox_w - x2, mediabox_h - y2, mediabox_w - x1, mediabox_h - y1)
    if r == 270:
        return (mediabox_h - y2, x1, mediabox_h - y1, x2)
    return (x1, y1, x2, y2)


def render_region_jpeg(
    path: Path,
    page_no: int,
    rect: tuple[float, float, float, float],
    scale: float = 2.5,
    pad: float = 5.0,
    password: str | None = None,
    quality: int = 88,
) -> tuple[bytes, tuple[int, int]]:
    """按 PDF 内容空间坐标裁一小块（摘录缩略图 / 局部 OCR 输入）。

    先做 /Rotate 的「内容→显示」换算，再把 (x1,y1,x2,y2) 换成 pypdfium2 的四边内缩量。
    """
    with _LOCK:
        doc = open_document(path, password)
        if page_no < 1 or page_no > len(doc):
            raise ValueError(f"页码越界：{page_no}")
        page = doc[page_no - 1]
        width, height = page.get_size()  # 显示尺寸
        mb = page.get_mediabox()
        mb_w, mb_h = float(mb[2] - mb[0]), float(mb[3] - mb[1])
        rotation = int(page.get_rotation()) % 360

        x1, y1, x2, y2 = content_rect_to_display(rect, mb_w, mb_h, rotation)
        x1 = max(0.0, x1 - pad)
        y1 = max(0.0, y1 - pad)
        x2 = min(width, x2 + pad)
        y2 = min(height, y2 + pad)
        if x2 - x1 < 1 or y2 - y1 < 1:
            raise ValueError("框选区域太小")
        crop = (x1, y1, width - x2, height - y2)
        bitmap = page.render(scale=scale, crop=crop)
        image = bitmap.to_pil().convert("RGB")
        size = image.size

    buf = io.BytesIO()
    image.save(buf, format="JPEG", quality=quality, optimize=True)
    return buf.getvalue(), size


# ---------------------------------------------------------------------------
# 一键统一 A4
# ---------------------------------------------------------------------------
def parse_page_spec(spec: str | None, page_count: int) -> list[int]:
    """解析 "all" / "1-20,35,40-52" / "7"，返回 1-based 页码（去重升序）。"""
    if not spec or spec.strip().lower() in {"all", "*", "全部"}:
        return list(range(1, page_count + 1))

    result: set[int] = set()
    for chunk in spec.replace("，", ",").split(","):
        chunk = chunk.strip()
        if not chunk:
            continue
        if "-" in chunk:
            start_s, _, end_s = chunk.partition("-")
            try:
                start, end = int(start_s), int(end_s)
            except ValueError:
                raise ValueError(f"页码范围写法不对：{chunk}")
            if start > end:
                start, end = end, start
            result.update(range(max(1, start), min(page_count, end) + 1))
        else:
            try:
                n = int(chunk)
            except ValueError:
                raise ValueError(f"页码写法不对：{chunk}")
            if 1 <= n <= page_count:
                result.add(n)
    if not result:
        raise ValueError("没有解析出有效页码")
    return sorted(result)


def normalize_a4(
    src_path: Path,
    dst_path: Path,
    pages: list[int],
    force_portrait: bool = False,
    password: str | None = None,
) -> dict:
    """把指定页无损重排成标准 A4：矢量重排，不转位图，保留文字层与书签。

    不改页面对象本身（只改内容矩阵与 MediaBox），因此书签/大纲仍指向同一批页对象：
      1. 取 MediaBox 尺寸 W×H 与 /Rotate；
      2. 「强制纵向」且当前显示为横向时，把 /Rotate 再加 90°（只旋转显示，不动内容坐标）；
      3. 按显示方向算目标 A4（竖/横），等比缩放 s = min(tw/ew, th/eh)；
      4. 内容矩阵 = 缩放 s + 居中平移 (tx, ty)，用 page.add_transformation 施加；
      5. MediaBox（以及原本与 MediaBox 重合的 CropBox）设为 A4；
      6. 返回每页 (s, tx, ty)，调用方据此对 anchors / OCR 行框做同一仿射变换。

    坐标不变式：锚点存内容空间坐标，(x,y) → (x*s+tx, y*s+ty) 恒成立；改 /Rotate 只影响显示。
    """
    reader = PdfReader(str(src_path))
    if reader.is_encrypted:
        if not password:
            raise ValueError("加密 PDF 需要密码")
        if not reader.decrypt(password):
            raise ValueError("PDF 密码不正确")

    try:
        writer = PdfWriter(clone_from=reader)
    finally:
        close_reader(reader)
    page_count = len(writer.pages)
    transforms: dict[int, dict] = {}

    for page_no in pages:
        if page_no < 1 or page_no > page_count:
            continue
        page = writer.pages[page_no - 1]

        box = page.mediabox
        left, bottom = float(box.left), float(box.bottom)
        width, height = float(box.width), float(box.height)
        if width <= 0 or height <= 0:
            continue
        rotation = int(page.get("/Rotate", 0) or 0) % 360

        eff_w, eff_h = (width, height) if rotation in (0, 180) else (height, width)

        if force_portrait and eff_w > eff_h:
            rotation = (rotation + 90) % 360
            eff_w, eff_h = eff_h, eff_w

        target_w, target_h = A4_PORTRAIT if eff_h >= eff_w else (A4_PORTRAIT[1], A4_PORTRAIT[0])
        scale = min(target_w / eff_w, target_h / eff_h)
        if scale <= 0:
            continue

        # MediaBox 是未旋转尺寸：/Rotate 90/270 时与显示尺寸对调
        if rotation in (0, 180):
            mb_w, mb_h = target_w, target_h
        else:
            mb_w, mb_h = target_h, target_w

        tx = (mb_w - width * scale) / 2 - left * scale
        ty = (mb_h - height * scale) / 2 - bottom * scale

        # 已经是标准 A4 且不需要转向的页直接跳过：避免「统一 A4」按两次就白换一次 MD5
        already_a4 = (
            abs(scale - 1.0) < 1e-6
            and abs(left) < 0.01
            and abs(bottom) < 0.01
            and abs(width - mb_w) < 0.01
            and abs(height - mb_h) < 0.01
            and rotation == int(page.get("/Rotate", 0) or 0) % 360
        )
        if already_a4:
            continue

        page.add_transformation(Transformation().scale(scale).translate(tx, ty))

        crop = page.cropbox
        crop_was_media = (
            abs(float(crop.left) - left) < 0.5
            and abs(float(crop.bottom) - bottom) < 0.5
            and abs(float(crop.width) - width) < 0.5
            and abs(float(crop.height) - height) < 0.5
        )
        page.mediabox = RectangleObject([0, 0, mb_w, mb_h])
        if crop_was_media:
            page.cropbox = RectangleObject([0, 0, mb_w, mb_h])
        page.rotation = rotation

        transforms[page_no] = {
            "scale": scale,
            "tx": tx,
            "ty": ty,
            "old_width": width,
            "old_height": height,
            "rotation": rotation,
            "new_width": mb_w,
            "new_height": mb_h,
        }

    dst_path.parent.mkdir(parents=True, exist_ok=True)
    with dst_path.open("wb") as fh:
        writer.write(fh)

    return {
        "page_count": page_count,
        "transformed": sorted(transforms.keys()),
        "transforms": transforms,
        "force_portrait": force_portrait,
    }


def transform_rect(rect: tuple[float, float, float, float], t: dict) -> tuple[float, float, float, float]:
    s, tx, ty = t["scale"], t["tx"], t["ty"]
    return (rect[0] * s + tx, rect[1] * s + ty, rect[2] * s + tx, rect[3] * s + ty)


def elapsed_ms(start: float) -> int:
    return int((time.perf_counter() - start) * 1000)
