"""Join visual wraps in excerpts using geometry already returned by PDFium or OCR."""
from statistics import median
import re


def paragraphs(text, geometry=()):
    lines = [line for line in (text or "").splitlines() if line.strip()]
    matched = bool(lines) and len(geometry) == len(lines)
    if matched:
        left = min(x for x, _ in geometry)
        threshold = max(1, median(h for _, h in geometry) * 0.95)
    pieces = []
    for i, raw in enumerate(lines):
        line = raw.strip()
        indent = raw.startswith(("  ", "\u3000", "\t"))
        if matched and geometry[i][0] - left >= threshold:
            indent = True
        if pieces:
            if indent:
                pieces.append("\n")
            elif re.search(r"[a-zA-Z0-9.,;:!?]$", pieces[-1]) and re.match("[a-zA-Z0-9]", line):
                pieces.append(" ")
        pieces.append(line)
    return "".join(pieces)


def bounded_paragraphs(textpage, rect, text):
    if not text or len(text.splitlines()) < 2:
        return (text or "").strip()
    x1, y1, x2, y2 = rect
    rows = []
    try:
        # PDFium may split a single line into several font runs.
        for i in range(textpage.count_rects()):
            l, b, r, t = textpage.get_rect(i)
            mid = (b + t) / 2
            if not y1 <= mid <= y2 or r <= x1 or l >= x2 or t <= b:
                continue
            if rows and abs(rows[-1][2] - mid) < 0.55 * (t-b):
                rows[-1] = (min(rows[-1][0], max(l,x1)), max(rows[-1][1],t-b), mid)
            else:
                rows.append((max(l,x1),t-b,mid))
    except (ValueError, IndexError, RuntimeError, AttributeError):
        rows = []
    return paragraphs(text, [(x,h) for x,h,_ in rows])
