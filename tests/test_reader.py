import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

root = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(root / "backend"), str(root / "scripts")]
from make_sample_pdfs import _build_pdf
from services import bridge_service, ocr_index_service, pdf_service, vision_inprocess
from main import capabilities, health


class ReaderTests(unittest.TestCase):
    def test_process_check_never_signals_windows(self):
        from unittest.mock import Mock
        import os
        import config
        api = Mock(WAIT_TIMEOUT=258)
        api.OpenProcess.return_value = 777
        api.WaitForSingleObject.side_effect = [258, 0]
        with patch.dict(sys.modules, {"_winapi": api}), patch.object(config, "IS_WINDOWS", True), patch.object(os, "kill") as kill:
            self.assertTrue(bridge_service.pid_alive(123))
            self.assertFalse(bridge_service.pid_alive(123))
            api.CloseHandle.assert_called_with(777)
            self.assertEqual(api.CloseHandle.call_count, 2)
            kill.assert_not_called()
        self.assertTrue(bridge_service.pid_alive(os.getpid()))
        self.assertFalse(bridge_service.pid_alive(0))

    def test_recycle_failure_keeps_entry(self):
        from unittest.mock import Mock
        import config
        from services import case_service, windows_recycle
        with tempfile.TemporaryDirectory() as tmp, patch.object(config, "DATA_ROOT", Path(tmp)):
            case = case_service.create_case("回收站测试")
            folder = Path(case["dir"])
            com, shell = Mock(), Mock()
            op = com.CoCreateInstance.return_value
            op.GetAnyOperationsAborted.return_value = True
            with self.assertRaises(OSError):
                windows_recycle._move(shell, com, folder)
            self.assertTrue(op.SetOperationFlags.call_args.args[0] & windows_recycle.RECYCLE_ON_DELETE)
            with patch.object(config, "IS_WINDOWS", True), patch.object(windows_recycle, "recycle", side_effect=OSError):
                with self.assertRaises(case_service.CaseError):
                    case_service.remove_case(case["id"], str(folder), "trash")
            self.assertEqual(case_service.resolve_case(case["id"])[0], folder)
            self.assertTrue(folder.exists())
            pdf_service.close_cache()

    def test_identity(self):
        self.assertEqual(health()["version"], "1.0.0")
        self.assertEqual(capabilities()["features"]["deeplink_schemes"], ["yueluo"])
        with self.assertRaises(bridge_service.BridgeError):
            bridge_service.parse_deeplink("other://jump?page=7")

    def test_sparse_page_index(self):
        with tempfile.TemporaryDirectory() as folder:
            pdf = Path(folder) / "sample.pdf"
            pdf.write_bytes(_build_pdf(3, with_text=True))
            with patch.object(vision_inprocess, "available", return_value=True), patch.object(
                    vision_inprocess, "page_lines", return_value=[{"t": "摘录", "b": [1,2,3,4]}]):
                rows = ocr_index_service._ocr_chunk(pdf, [1,3])
                self.assertEqual([r["page"] for r in rows], [1,3])
                self.assertEqual(rows[1]["lines"][0]["t"], "摘录")
                self.assertGreater(rows[1]["h"], 0)
            pdf_service.close_cache()

    def test_round_trip(self):
        import config
        from services import case_service, smap_service, anchor_service, card_service
        from db import repository
        with tempfile.TemporaryDirectory() as folder, patch.object(config, "DATA_ROOT", Path(folder)):
            case = case_service.create_case("验证项目")
            pdf = Path(folder) / "paper.pdf"
            pdf.write_bytes(_build_pdf(1, with_text=True))
            key = case["id"]
            md5 = case_service.import_document(key, pdf)["md5"]
            path = Path(case["dir"])
            db = repository.open_case_db(path)
            parent = card_service.ensure_root(db, key)["id"]
            db.close()
            data = anchor_service.create_anchor(path, md5, key, 1, (35, 641, 510, 805),
                quote="摘录", parent_id=parent)
            aid = data["anchor"]["id"]
            anchor_service.enrich_anchor(path, aid, md5=md5)
            target = Path(folder) / "sample.smap"
            smap_service.export_package(key, target, include_documents=True, password="demo-pass")
            with self.assertRaises(smap_service.SmapError):
                smap_service.import_package(target, password="other-pass")
            second = smap_service.import_package(target, password="demo-pass")
            restored, _ = case_service.resolve_case(second["case_id"])
            self.assertNotEqual(path, restored)
            self.assertTrue(anchor_service.preview_anchor(restored, aid, md5).startswith(b"\xff\xd8"))
            doc = case_service.list_documents(second["case_id"])[0]
            self.assertEqual(ocr_index_service.index_document(restored, doc)["indexed"], 1)
            self.assertIn("Yueluo", str(ocr_index_service.search_case(second["case_id"], "Yueluo")))
            pdf_service.close_cache()
