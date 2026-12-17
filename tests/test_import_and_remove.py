import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'backend'), str(ROOT/'scripts')]
from db import repository as repo
import config
from services import case_service as cases
from make_sample_pdfs import _build_pdf
class CaseTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.addCleanup(setattr, config, 'DATA_ROOT', config.DATA_ROOT)
        config.DATA_ROOT = Path(folder.name)

    def test_hide_scan_reopen(self):
        case = cases.create_case('样例')
        cases.remove_case(case['id'],case['dir'],'record')
        self.assertEqual([],cases.scan_cases())
        self.assertTrue(repo.db_path(Path(case['dir'])).is_file())
        with self.assertRaises(cases.CaseError):
            cases.resolve_case(case['id'])
        second = cases.create_case('其他')
        self.assertEqual([second['id']],[c['id'] for c in cases.scan_cases()])
        self.assertEqual(case['id'],cases.open_case(case['dir'])['id'])
        self.assertEqual(2,len(cases.scan_cases()))

    def test_trash_rejects_changed_path_and_rolls_back(self):
        case = cases.create_case('安全')
        other = cases.create_case('其他')
        with patch.object(cases,'_move_to_trash',side_effect=cases.CaseError('不可用')) as move:
            with self.assertRaises(cases.CaseError):
                cases.remove_case(case['id'],other['dir'],'trash')
            move.assert_not_called()
            with self.assertRaises(cases.CaseError):
                cases.remove_case(case['id'],case['dir'],'trash')
            move.assert_called_once_with(Path(case['dir']))
        self.assertEqual(2,len(cases.scan_cases()))

    def test_protect_unrelated(self):
        case = cases.create_case('混合')
        folder = Path(case['dir'])
        other = folder/'unrelated.txt'
        other.write_text('保留')
        with patch.object(cases,'_move_to_trash',side_effect=lambda p:p.rename(config.DATA_ROOT/'trash-test')) as move:
            cases.remove_case(case['id'],case['dir'],'trash')
            move.assert_called_once_with(repo.work_dir(folder))
        self.assertEqual('保留',other.read_text())
