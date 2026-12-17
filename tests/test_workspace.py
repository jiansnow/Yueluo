"""Run with backend/.venv/bin/python -m unittest discover -s tests."""
import asyncio
import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "backend"), str(ROOT / "scripts")]
from make_sample_pdfs import _build_pdf
import config
from main import app
from services import case_service as cases, anchor_service as excerpts, card_service as cards
from db import repository as repo


class WorkspaceTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.addCleanup(setattr, config, "DATA_ROOT", config.DATA_ROOT)
        config.DATA_ROOT = Path(temp.name)
        self.ids = []
        for label in ("甲", "乙"):
            case = cases.create_case(label)
            key = case["id"]
            self.ids.append(key)
            path = Path(case["dir"])
            tmp = config.DATA_ROOT / "copy.pdf"
            tmp.write_bytes(_build_pdf(4, with_text=True))
            result = cases.import_document(key, tmp)
            self.digest = result["md5"]
            conn = repo.open_case_db(path)
            try:
                root = cards.ensure_root(conn, key)
                info = excerpts.create_anchor(path, self.digest, key, 2, (50, 600, 125, 651),
                                              quote=label, parent_id=root["id"])
                cards.update_card(conn, info["card"]["id"], {"color": "#2B6CB0"})
            finally:
                conn.close()

    async def fetch(self, key):
        messages = []
        async def send(msg):
            messages.append(msg)
        async def receive():
            return {"type":"http.request","body":b"","more_body":False}
        path = f"/api/documents/{self.digest}/anchors"
        await app({"type":"http", "method":"GET", "path":path, "scheme":"http",
                   "query_string":("workspace_id="+key).encode(),
                   "headers":[(b"authorization", ("Bearer "+config.TOKEN).encode())]}, receive, send)
        return messages[0]["status"], json.loads(messages[1]["body"])

    async def test_same_document_distinct_cases(self):
        for expected, (code, data) in zip(("甲","乙"), await asyncio.gather(*(self.fetch(k) for k in self.ids))):
            self.assertEqual(code, 200)
            self.assertEqual([a["quote_text"] for a in data["anchors"]], [expected])
            self.assertEqual(data["anchors"][0]["color"], "#2B6CB0")
        self.assertIsNone(cases.request_case.get())
        self.assertEqual((await self.fetch("missing"))[0], 404)

    async def test_reorder_persists_without_changing_files_or_anchors(self):
        from services import smap_service
        key, other = self.ids

        def add(n):
            src = config.DATA_ROOT / f"卷{n}.pdf"
            src.write_bytes(_build_pdf(n, with_text=True))
            return cases.import_document(key, src)["md5"]

        def order(case):
            return [d["md5"] for d in cases.list_documents(case)]

        previous = [self.digest, add(3), add(6)]
        expected = [previous[2], previous[0], previous[1]]
        old = {d["md5"]: (d["file_path"], Path(d["file_path"]).read_bytes()) for d in cases.list_documents(key)}
        case_dir = cases.resolve_case(key)[0]
        anchor = excerpts.list_anchors(case_dir, self.digest)
        response = []
        body = json.dumps({"previous": previous, "order": expected}).encode()
        async def send(msg):
            response.append(msg)
        async def receive():
            return {"type":"http.request","body":body,"more_body":False}
        await app({"type":"http","method":"PUT","path":f"/api/cases/{key}/document-order",
                   "scheme":"http","query_string":b"",
                   "headers":[(b"authorization",("Bearer "+config.TOKEN).encode()),
                              (b"content-type",b"application/json")]}, receive, send)
        self.assertEqual(response[0]["status"], 200)
        self.assertEqual(order(key), expected)
        self.assertEqual(order(other), [self.digest])
        self.assertEqual(anchor, excerpts.list_anchors(case_dir, self.digest))
        self.assertEqual(old, {d["md5"]: (d["file_path"], Path(d["file_path"]).read_bytes()) for d in cases.list_documents(key)})
        for invalid in [expected[:2], expected[:2]+[expected[0]], expected[:2]+["other"]]:
            with self.assertRaises(cases.CaseError):
                cases.reorder_documents(key, expected, invalid)
        with self.assertRaises(cases.CaseError):
            cases.reorder_documents(key, previous, previous[::-1])
        self.assertEqual(order(key), expected)
        expected.append(add(7))
        self.assertEqual(order(key), expected)
        target = config.DATA_ROOT / "order.smap"
        smap_service.export_package(key, target, include_documents=True)
        imported = smap_service.import_package(target)["case_id"]
        self.assertEqual(order(imported), expected)
