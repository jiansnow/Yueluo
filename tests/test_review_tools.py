import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "backend"), str(ROOT / "scripts")]
import config
from db import repository as repo
from make_sample_pdfs import _build_pdf
from services import anchor_service as anchors, case_service as cases, card_service as cards, ocr_service, pdf_service


class ReviewToolsTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        # addCleanup 后注册的先执行：temp.cleanup 先登记、close_cache 后登记，
        # 退出顺序是 …→ conn.close → close_cache → temp.cleanup（Windows 上先放句柄才能删目录）
        self.addCleanup(temp.cleanup)
        self.addCleanup(pdf_service.close_cache)
        self.addCleanup(setattr, config, "DATA_ROOT", config.DATA_ROOT)
        config.DATA_ROOT = Path(temp.name)
        case = cases.create_case("层级与摘录测试")
        self.path = Path(case["dir"])
        self.case_id = case["id"]
        sample = config.DATA_ROOT / "sample.pdf"
        sample.write_bytes(_build_pdf(4, with_text=True))
        self.md5 = cases.import_document(self.case_id, sample)["md5"]
        self.conn = repo.open_case_db(self.path)
        self.addCleanup(self.conn.close)
        self.root = cards.ensure_root(self.conn, self.case_id)["id"]
        self.rect = (50, 520, 234, 655)
        info = anchors.create_anchor(self.path, self.md5, self.case_id, 2, self.rect,
                                     quote="原文", parent_id=self.root)
        self.node = info["card"]["id"]
        self.aid = info["anchor"]["id"]

    def test_green_yellow_roundtrip(self):
        from routers import mindmap as api
        from services import smap_service as portable
        green, yellow = "#219A60", "#E6B415"
        for color in (green, yellow):
            api.update_card(self.case_id, self.node, api.UpdateCardBody(color=color))
            self.assertEqual(anchors.list_anchors(self.path, self.md5)[0]["color"], color)
        for op, color in (("undo", green), ("redo", yellow)):
            api.change_history(self.case_id, op)
            self.assertEqual(cards._row(self.conn, self.node)["color"], color)
            self.assertEqual(anchors.list_anchors(self.path, self.md5)[0]["color"], color)
        second = anchors.create_anchor(self.path, self.md5, self.case_id, 1, self.rect,
                                       quote="测试", color=green, parent_id=self.root)
        target = config.DATA_ROOT / "colors.smap"
        portable.export_package(self.case_id, target, include_documents=True)
        folder = Path(portable.import_package(target)["case_dir"])
        db = repo.open_case_db(folder)
        self.addCleanup(db.close)
        self.assertEqual(cards._row(db, self.node)["color"], yellow)
        self.assertEqual(cards._row(db, second["card"]["id"])["color"], green)
        self.assertEqual({a["color"] for a in anchors.list_anchors(folder, self.md5)}, {green, yellow})

    def test_free_position_history_and_portable_backup(self):
        from routers import mindmap as api
        from services import smap_service as portable
        cid = self.case_id
        node = self.node
        kid = cards.create_card(self.conn,cid,parent_id=node,content="来源",sort_index=-200)["id"]
        def place(x,y):
            api.move_card(cid,node,api.MoveCardBody(position=(x,y)))
        place(278,0)
        self.assertEqual(cards._row(self.conn,node)["float_origin"], self.root)
        self.assertEqual(cards.ensure_root(self.conn,cid)["id"], self.root)
        with self.assertRaises(cards.CardError):
            cards.move_card(self.conn,self.root,parent_id=node)
        with self.assertRaises(cards.CardError):
            cards.delete_card(self.conn,self.path,self.root)
        place(-510.5,120)
        self.assertEqual(cards._row(self.conn,node)["float_origin"], "")
        api.change_history(cid,"undo")
        self.assertEqual(cards._row(self.conn,node)["custom_dx"],278)
        api.change_history(cid,"redo")
        self.assertEqual(cards._row(self.conn,node)["custom_dx"],-510.5)
        self.assertNotIn(node, cards.set_level(self.conn,cid,1))
        with self.assertRaises(cards.CardError):
            cards.move_card(self.conn,node,parent_id=kid)
        path=config.DATA_ROOT/"floating.smap"
        portable.export_package(cid,path,include_documents=True)
        restored=portable.import_package(path)
        db=repo.open_case_db(Path(restored["case_dir"]))
        self.addCleanup(db.close)
        item=cards._row(db,node)
        self.assertEqual((item["float_origin"],item["custom_dx"],item["custom_dy"]),("",-510.5,120))
        self.assertEqual(cards._row(db,kid)["parent_id"],node)
        self.assertEqual(item["anchor_id"],self.aid)
        api.move_card(cid,node,api.MoveCardBody(parent_id=self.root))
        self.assertIsNone(cards._row(self.conn,node)["float_origin"])
        self.assertEqual(cards._row(self.conn,node)["custom_dx"],0)
        self.assertEqual(cards._row(self.conn,kid)["parent_id"],node)

    def test_depth_follows_parents(self):
        child = cards.create_card(self.conn, self.case_id, parent_id=self.node, heading_level=10)
        cards.create_card(self.conn, self.case_id, parent_id=child["id"], heading_level=0)
        for n in [1, 2, 3, 4]:
            changes = cards.set_level(self.conn, self.case_id, n)
            self.assertEqual(changes, {self.root: int(n>1), self.node: int(n>2), child["id"]: int(n>3)})
        with self.assertRaises(cards.CardError):
            cards.set_level(self.conn, self.case_id, 0)

    def resize(self, rect, previous):
        return anchors.enrich_anchor(self.path, self.aid, md5=self.md5, new_rect=rect, previous_rect=previous)

    @patch.object(ocr_service, "region_ocr", return_value={"text":" 新原文 ", "engine":"test"})
    def test_preview_and_resize(self, recognize):
        initial = anchors.list_anchors(self.path, self.md5)
        self.assertTrue(anchors.preview_anchor(self.path, self.aid, self.md5).startswith(bytes([255,216])))
        result = anchors.preview_anchor(self.path, self.aid, self.md5, ocr=True)
        self.assertTrue(recognize.call_args.kwargs["force_image"])
        self.assertEqual(result["text"], "新原文")
        self.assertEqual(anchors.list_anchors(self.path, self.md5), initial)
        with self.assertRaises(ValueError):
            anchors.preview_anchor(self.path, self.aid, "wrong")
        second = (80, 510, 310, 650)
        updated = self.resize(second, self.rect)
        self.assertEqual(updated["card"]["content"], "新原文")
        self.assertEqual(updated["anchor"]["rect_x1"], 80)
        old = repo.work_dir(self.path) / "assets" / updated["anchor"]["crop_image"]
        self.assertTrue(old.is_file())
        cards.update_card(self.conn, self.node, {"content":"手写笔记","color":"#C83E37"})
        recognize.return_value = {"text":"再次识别"}
        updated = self.resize((80, 530, 311, 653), second)
        self.assertFalse(old.exists())
        self.assertEqual(updated["card"]["content"], "手写笔记")
        self.assertEqual(updated["anchor"]["quote_text"], "再次识别")
        self.assertEqual(updated["anchor"]["color"], "#C83E37")
        saved = anchors.list_anchors(self.path, self.md5)
        with self.assertRaises(ValueError):
            self.resize(self.rect, second)
        with self.assertRaises(ValueError):
            self.resize((4,10,4,20), (80,530,311,653))
        with patch.object(anchors, "_preview", side_effect=OSError), self.assertRaises(ValueError):
            self.resize(self.rect,(80,530,311,653))
        self.assertEqual(anchors.list_anchors(self.path, self.md5), saved)

    @patch.object(ocr_service, "region_ocr", return_value={"text":"调整一"})
    def test_history_delete_resize_and_redo(self, recognize):
        from routers import mindmap as api
        from services import review_history as history
        c = self.case_id
        assets = repo.work_dir(self.path) / "assets"
        r1 = (80, 530, 205, 632)
        a = self.resize(r1, self.rect)
        path = assets / a["anchor"]["crop_image"]
        data = path.read_bytes()
        recognize.return_value = {"text":"调整二"}
        b = self.resize((70, 525, 201, 635), r1)
        other = assets / b["anchor"]["crop_image"]
        self.assertFalse(path.exists())
        history.travel(self.conn, self.path)
        self.assertEqual(path.read_bytes(), data)
        self.assertFalse(other.exists())
        self.assertEqual(cards._row(self.conn,self.node)["content"],"调整一")
        history.travel(self.conn,self.path,True)
        self.assertTrue(other.exists())
        kid = api.create_card(c, api.CreateCardBody(parent_id=self.node, content="笔记",tags=["样本"]))["card"]
        api.update_card(c,self.node,api.UpdateCardBody(content="校订",color="#C83E37"))
        api.delete_card(c,self.node)
        self.assertFalse(other.exists())
        self.assertIsNone(cards._row(self.conn,kid["id"]))
        for i in range(2):
            api.change_history(c,"undo")
            self.assertTrue(other.exists())
            self.assertEqual(cards._row(self.conn,kid["id"])["tags"],kid["tags"])
            self.assertEqual(cards._row(self.conn,self.node)["content"],"校订")
            self.assertEqual(anchors.list_anchors(self.path,self.md5)[0]["color"],"#C83E37")
            if i==0:
                api.change_history(c,"redo")
                self.assertFalse(other.exists())
        api.change_history(c,"undo")
        self.assertEqual(cards._row(self.conn,self.node)["content"],"调整二")
        api.create_card(c,api.CreateCardBody(parent_id=self.root))
        self.assertEqual(api.list_cards(c)["redoDepth"],0)

    def test_history_move_detach_and_rejoin(self):
        from routers import mindmap as api
        c=self.case_id
        children=[api.create_card(c,api.CreateCardBody(parent_id=self.node,content=str(i)))["card"]["id"] for i in range(6)]
        moving=api.create_card(c,api.CreateCardBody(parent_id=self.root))["card"]["id"]
        api.move_card(c,moving,api.MoveCardBody(parent_id=self.node))
        self.assertEqual([k["id"] for k in cards._children(self.conn,self.node)],children[:3]+[moving]+children[3:])
        api.move_card(c,self.node,api.MoveCardBody(parent_id=None))
        self.assertIsNone(cards._row(self.conn,self.node)["parent_id"])
        self.assertEqual(cards._row(self.conn,self.node)["anchor_id"],self.aid)
        self.assertEqual(cards._row(self.conn,moving)["parent_id"],self.node)
        api.move_card(c,self.node,api.MoveCardBody(parent_id=self.root))
        for _ in range(3):
            api.change_history(c,"undo")
        self.assertEqual(cards._row(self.conn,moving)["parent_id"],self.root)
        self.assertEqual(cards._row(self.conn,self.node)["parent_id"],self.root)

    def test_history_document_order_and_cases(self):
        from services import review_history as history
        extra=config.DATA_ROOT/"second.pdf"
        extra.write_bytes(_build_pdf(2,with_text=True))
        other=cases.import_document(self.case_id, extra)["md5"]
        order=[self.md5,other]
        cases.reorder_documents(self.case_id,order,order[::-1])
        self.assertTrue(history.travel(self.conn,self.path)["documents"])
        self.assertEqual([d["md5"] for d in cases.list_documents(self.case_id)],order)
        other_case=cases.create_case("独立项目")
        self.assertEqual(history.status(Path(other_case["dir"]))["undoDepth"],0)
        history.travel(self.conn,self.path,True)
        self.assertEqual([d["md5"] for d in cases.list_documents(self.case_id)],order[::-1])

    def test_async_clip_save(self):
        from services import review_history as history
        with patch.object(ocr_service,"region_ocr",return_value={"text":"文字"}):
            info=anchors.enrich_anchor(self.path,self.aid)
        file=repo.work_dir(self.path)/"assets"/info["anchor"]["crop_image"]
        data=file.read_bytes()
        history.travel(self.conn,self.path)
        self.assertFalse(file.exists())
        history.travel(self.conn,self.path, True)
        self.assertEqual(file.read_bytes(),data)
        self.assertEqual(cards._row(self.conn,self.node)["anchor_id"],self.aid)

    def test_paragraph_join(self):
        from services.paragraphs import paragraphs, bounded_paragraphs
        from unittest.mock import Mock
        self.assertEqual(paragraphs("卷内原文\r\n自然折行\n　　另起一段\n后半句"),"卷内原文自然折行\n另起一段后半句")
        self.assertEqual(paragraphs("甲\n乙\n丙\n丁",[(20,10),(21,10),(40,10),(19,10)]),"甲乙\n丙丁")
        pdf=Mock()
        pdf.count_rects.return_value=3
        pdf.get_rect.side_effect=[(10,80,90,92),(10,60,80,72),(34,40,90,52)]
        self.assertEqual(bounded_paragraphs(pdf,(0,0,100,100),"第一\n段\n新段"),"第一段\n新段")
        self.assertEqual(paragraphs("Some\nwords"),"Some words")
