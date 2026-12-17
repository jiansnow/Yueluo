"""生成 Step 1 验收用的样例 PDF（不引入任何额外依赖）。

产出（默认写入 ~/yueluo-samples/）：
  text-40p.pdf        40 页带文字层
  scan-30p.pdf        30 页「扫描件」形态（只有灰色块，无文字层）
  encrypted-text.pdf  与 text-40p 同内容，AES-256 加密，口令 test123

用法：
  backend/.venv/bin/python scripts/make_sample_pdfs.py [输出目录]
"""
from __future__ import annotations

import sys
from pathlib import Path

from pypdf import PdfReader, PdfWriter


def _build_pdf(page_count: int, *, with_text: bool) -> bytes:
    """手写最小 PDF（不压缩、内容流明文），保证 xref 正确。"""
    objects: list[bytes] = []

    def add(body: bytes) -> int:
        objects.append(body)
        return len(objects)  # 1-based 对象号

    font_id = add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>")
    page_ids: list[int] = []
    content_ids: list[int] = []

    for i in range(page_count):
        if with_text:
            lines = [
                "Yueluo sample page %d of %d" % (i + 1, page_count),
                "",
                "Question: How can we compare two research papers?",
                "Answer: Group the evidence by topic and return",
                "to the source whenever a detail needs checking.",
                "",
                "This page exists to prove that the text layer can be read",
                "without running OCR, and that page counting is correct.",
            ]
            parts = ["BT", "/F1 12 Tf", "56 780 Td", "16 TL"]
            for line in lines:
                escaped = line.replace("\\", r"\\").replace("(", r"\(").replace(")", r"\)")
                parts.append(f"({escaped}) Tj T*")
            parts.append("ET")
            stream = ("\n".join(parts) + "\n").encode("latin-1")
        else:
            # 模拟扫描件：只有一块灰色区域，没有任何文字
            stream = (
                "0.72 0.72 0.72 rg\n"
                "40 120 515 640 re f\n"
                "1 1 1 rg\n"
                "60 700 300 40 re f\n"
            ).encode("latin-1")

        content_id = add(
            b"<< /Length " + str(len(stream)).encode() + b" >>\nstream\n" + stream + b"endstream"
        )
        content_ids.append(content_id)

    pages_id = len(objects) + 1  # 预留：Pages 对象在所有 Page 之后统一编号

    # 先登记 Pages 占位，再逐页登记 Page（顺序：Page 引用 Pages，Pages 引用 Page）
    objects.append(b"")  # 占位，稍后覆盖（索引 pages_id-1）
    for i in range(page_count):
        body = (
            b"<< /Type /Page /Parent %d 0 R /MediaBox [0 0 595.28 841.89] "
            b"/Resources << /Font << /F1 %d 0 R >> >> /Contents %d 0 R >>"
            % (pages_id, font_id, content_ids[i])
        )
        page_ids.append(add(body))

    kids = b" ".join(b"%d 0 R" % pid for pid in page_ids)
    objects[pages_id - 1] = (
        b"<< /Type /Pages /Kids [" + kids + b"] /Count " + str(page_count).encode() + b" >>"
    )

    catalog_id = add(b"<< /Type /Catalog /Pages %d 0 R >>" % pages_id)

    out = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = [0]
    for idx, body in enumerate(objects, start=1):
        offsets.append(len(out))
        out += b"%d 0 obj\n" % idx + body + b"\nendobj\n"

    xref_pos = len(out)
    out += b"xref\n0 %d\n" % (len(objects) + 1)
    out += b"0000000000 65535 f \n"
    for off in offsets[1:]:
        out += b"%010d 00000 n \n" % off
    out += (
        b"trailer\n<< /Size %d /Root %d 0 R >>\nstartxref\n%d\n%%%%EOF\n"
        % (len(objects) + 1, catalog_id, xref_pos)
    )
    return bytes(out)


def _build_mixed(path: Path) -> None:
    """混合尺寸 6 页（含一页 /Rotate 90），每页左上角一句唯一英文，用于 A4 归一化验收。"""
    sizes = [
        (595.28, 841.89),
        (500.0, 700.0),
        (841.89, 595.28),
        (700.0, 500.0),
        (595.28, 841.89),  # 这页会加 /Rotate 90
        (400.0, 400.0),
    ]
    texts = [
        "PAGE1 THE MONEY MOVED AT NOON",
        "PAGE2 WITNESS SAID TWO HUNDRED THOUSAND",
        "PAGE3 THE RECEIPT WAS NEVER KEPT",
        "PAGE4 TRANSFER DONE IN THE AFTERNOON",
        "PAGE5 ROTATED PAGE STATEMENT",
        "PAGE6 SMALL PAGE NOTE",
    ]
    objects: list[bytes] = []

    def add(body: bytes) -> int:
        objects.append(body)
        return len(objects)

    font_id = add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>")
    pages_id = len(objects) + 1
    objects.append(b"")
    page_ids: list[int] = []

    for idx, (w, h) in enumerate(sizes):
        text = texts[idx]
        stream = (
            b"BT /F1 16 Tf 50 " + str(int(h - 90)).encode() + b" Td (" + text.encode("latin-1") + b") Tj ET\n"
        )
        content_id = add(b"<< /Length " + str(len(stream)).encode() + b" >>\nstream\n" + stream + b"endstream")
        extra = b" /Rotate 90" if idx == 4 else b""
        body = (
            b"<< /Type /Page /Parent %d 0 R /MediaBox [0 0 %.2f %.2f]%s "
            b"/Resources << /Font << /F1 %d 0 R >> >> /Contents %d 0 R >>"
            % (pages_id, w, h, extra, font_id, content_id)
        )
        page_ids.append(add(body))

    kids = b" ".join(b"%d 0 R" % pid for pid in page_ids)
    objects[pages_id - 1] = b"<< /Type /Pages /Kids [" + kids + b"] /Count 6 >>"
    catalog_id = add(b"<< /Type /Catalog /Pages %d 0 R >>" % pages_id)

    out = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = [0]
    for i, body in enumerate(objects, start=1):
        offsets.append(len(out))
        out += b"%d 0 obj\n" % i + body + b"\nendobj\n"
    xref_pos = len(out)
    out += b"xref\n0 %d\n" % (len(objects) + 1)
    out += b"0000000000 65535 f \n"
    for off in offsets[1:]:
        out += b"%010d 00000 n \n" % off
    out += b"trailer\n<< /Size %d /Root %d 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (
        len(objects) + 1,
        catalog_id,
        xref_pos,
    )
    path.write_bytes(bytes(out))


def _build_scanned_text(src: Path, dst: Path, pages: int = 3, scale: float = 2.0) -> None:
    """把文字页栅格成图片再包成 PDF：模拟「扫描件」——有字、但没有任何文字层。"""
    import pypdfium2 as pdfium

    doc = pdfium.PdfDocument(str(src))
    images = []
    for i in range(min(pages, len(doc))):
        images.append(doc[i].render(scale=scale).to_pil().convert("RGB"))
    if not images:
        raise SystemExit("源 PDF 没有页")
    images[0].save(dst, "PDF", save_all=True, append_images=images[1:], resolution=144)


def main() -> None:
    outdir = Path(sys.argv[1]) if len(sys.argv) > 1 else Path.home() / "yueluo-samples"
    outdir.mkdir(parents=True, exist_ok=True)

    text_pdf = outdir / "text-40p.pdf"
    text_pdf.write_bytes(_build_pdf(40, with_text=True))

    scan_pdf = outdir / "scan-30p.pdf"
    scan_pdf.write_bytes(_build_pdf(30, with_text=False))

    enc_pdf = outdir / "encrypted-text.pdf"
    writer = PdfWriter(clone_from=str(text_pdf))
    writer.encrypt("test123", algorithm="AES-256")
    with enc_pdf.open("wb") as fh:
        writer.write(fh)

    mixed_pdf = outdir / "mixed-6p.pdf"
    _build_mixed(mixed_pdf)

    scanned_pdf = outdir / "scanned-text-3p.pdf"
    _build_scanned_text(text_pdf, scanned_pdf)

    for f in (text_pdf, scan_pdf, enc_pdf):
        reader = PdfReader(str(f))
        if reader.is_encrypted:
            reader.decrypt("test123")
        print(f"{f.name}\t{f.stat().st_size} bytes\tpages={len(reader.pages)}\tencrypted={reader.is_encrypted}")


if __name__ == "__main__":
    main()
