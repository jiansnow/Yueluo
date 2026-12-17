"""使用系统 Vision 在本机识别图像，区域摘录和全文索引共用一次识别流程。"""
from __future__ import annotations

import sys
from pathlib import Path

_available: bool | None = None


def available() -> bool:
    global _available
    if _available is not None:
        return _available
    if sys.platform != "darwin":
        _available = False
        return False
    try:
        import Quartz  # noqa: F401
        import Vision  # noqa: F401
    except Exception:
        _available = False
        return False
    _available = True
    return True


def _scan(image_path: Path, langs, page_size=None):
    """返回识别文本；不可用或失败返回 None（由调用方兜底）。"""
    if not available():
        return None
    try:
        import Quartz
        import Vision
        from Foundation import NSURL

        url = NSURL.fileURLWithPath_(str(image_path))
        source = Quartz.CGImageSourceCreateWithURL(url, None)
        if source is None:
            return None
        image = Quartz.CGImageSourceCreateImageAtIndex(source, 0, None)
        if image is None:
            return None

        handler = Vision.VNImageRequestHandler.alloc().initWithCGImage_options_(image, None)
        request = Vision.VNRecognizeTextRequest.alloc().init()
        # 注意：macOS Vision 枚举中 Accurate = 0，Fast = 1（Fast 不支持中文！）
        request.setRecognitionLevel_(Vision.VNRequestTextRecognitionLevelAccurate)
        request.setUsesLanguageCorrection_(True)
        if hasattr(request, "setRecognitionLanguages_"):
            request.setRecognitionLanguages_(list(langs))

        ok, err = handler.performRequests_error_([request], None)
        if not ok:
            return None

        from services.paragraphs import paragraphs
        width, height = Quartz.CGImageGetWidth(image), Quartz.CGImageGetHeight(image)
        records = []
        geometry = []
        lines: list[str] = []
        for observation in request.results() or []:
            candidates = observation.topCandidates_(1)
            if candidates and len(candidates) > 0:
                text = str(candidates[0].string()).strip()
                if text:
                    lines.append(text)
                    box = observation.boundingBox()
                    geometry.append((float(box.origin.x)*width, float(box.size.height)*height))
                    if page_size:
                        w, h = page_size
                        x, y = box.origin.x * w, box.origin.y * h
                        records.append({"t": text, "b": [x, y, x + box.size.width*w, y + box.size.height*h]})
        if page_size:
            return records
        return paragraphs("\n".join(lines), geometry)
    except Exception:
        return None


LANGUAGES = ("zh-Hans", "zh-Hant", "en-US")


def recognize(image_path: Path, langs: tuple[str, ...] = LANGUAGES) -> str | None:
    return _scan(image_path, langs)


def page_lines(image_path: Path, width: float, height: float) -> list[dict] | None:
    """Vision 和 PDF 均使用左下角原点，归一化坐标转为 PDF 点。"""
    return _scan(image_path, LANGUAGES, (width, height))
