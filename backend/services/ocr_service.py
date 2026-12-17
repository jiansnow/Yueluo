"""本地离线 OCR 桥接（M2 局部框选实时识别；M4 在其上做全文档索引队列）。

路由优先级：
  Tier 0 原生文字层  —— pypdfium2 textpage 按矩形直接取字（<5ms，最准）
  Tier 1 macOS Vision —— PyObjC 系统识别
  Tier 2 RapidOCR     —— 本地 ONNX 模型（仅当装了 rapidocr-onnxruntime）
  Tier 3 Windows      —— 留给 Windows 版（本机不实现）

硬约束：全链路离线，绝不联网。
"""
from __future__ import annotations

import tempfile
import time
from pathlib import Path

from services.paragraphs import paragraphs, bounded_paragraphs
from services import pdf_service, vision_inprocess

MIN_TEXT_LAYER_CHARS = 4

_rapid = None


def _text_layer_region(
    doc_path: Path, page_no: int, rect: tuple[float, float, float, float], password: str | None
) -> str:
    with pdf_service._LOCK:  # noqa: SLF001 - 与栅格化共用同一把文档锁
        doc = pdf_service.open_document(doc_path, password)
        if page_no < 1 or page_no > len(doc):
            return ""
        page = doc[page_no - 1]
        textpage = page.get_textpage()
        try:
            text = textpage.get_text_bounded(rect[0], rect[1], rect[2], rect[3])
            text = bounded_paragraphs(textpage, rect, text)
        finally:
            try:
                textpage.close()
            except Exception:
                pass
    return (text or "").strip()


def _vision_ocr(image_path: Path) -> tuple[str, str]:
    text = vision_inprocess.recognize(image_path)
    return (text, "apple-vision-inproc") if text is not None else ("", "none")


def _rapid_ocr(image_path: Path) -> str:
    global _rapid
    try:
        if _rapid is None:
            from rapidocr_onnxruntime import RapidOCR  # 可选依赖（pip 额外组 ocr）

            _rapid = RapidOCR()
        result, _ = _rapid(str(image_path))
        if not result:
            return ""
        geometry = [(min(p[0] for p in box), max(p[1] for p in box)-min(p[1] for p in box))
                    for box, *_ in result]
        return paragraphs("\n".join(item[1] for item in result), geometry)
    except Exception:
        return ""


def region_ocr(
    doc_path: Path,
    page_no: int,
    rect: tuple[float, float, float, float],
    password: str | None = None,
    crop_scale: float = 2.5,
    force_image: bool = False,
) -> dict:
    """识别一块矩形区域里的文字，返回 {text, tier, engine, elapsed_ms, image_size}。"""
    start = time.perf_counter()

    text = "" if force_image else _text_layer_region(doc_path, page_no, rect, password)
    if len("".join(text.split())) >= MIN_TEXT_LAYER_CHARS:
        return {
            "text": text,
            "tier": 0,
            "engine": "text-layer",
            "elapsed_ms": pdf_service.elapsed_ms(start),
            "image_size": None,
        }

    try:
        jpeg, size = pdf_service.render_region_jpeg(
            doc_path, page_no, rect, scale=crop_scale, password=password
        )
    except Exception as exc:
        return {
            "text": "",
            "tier": -1,
            "engine": "none",
            "elapsed_ms": pdf_service.elapsed_ms(start),
            "image_size": None,
            "error": str(exc),
        }

    with tempfile.TemporaryDirectory(prefix="sr-ocr-") as tmp:
        img = Path(tmp) / "region.jpg"
        img.write_bytes(jpeg)

        text, engine = _vision_ocr(img)
        tier = 1
        if not text:
            text = _rapid_ocr(img)
            engine, tier = "rapidocr", 2

    return {
        "text": text,
        "tier": tier,
        "engine": engine,
        "elapsed_ms": pdf_service.elapsed_ms(start),
        "image_size": list(size),
    }
