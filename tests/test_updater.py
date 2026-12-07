import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import os  # noqa: E402
from unittest import mock  # noqa: E402

from shopsales.updater import clean_environment, is_newer, update_script  # noqa: E402


class VersionTests(unittest.TestCase):
    def test_compare(self):
        self.assertTrue(is_newer("v0.0.2", "0.0.1"))
        self.assertTrue(is_newer("0.1.0", "0.0.9"))
        self.assertTrue(is_newer("v0.0.10", "0.0.9"))
        self.assertFalse(is_newer("v0.0.1", "0.0.1"))
        self.assertFalse(is_newer("v0.0.1", "0.0.2"))


class UpdateTests(unittest.TestCase):
    def test_new_version_does_not_inherit_the_old_unpack_folder(self):
        fake = {"PATH": "x", "_PYI_APPLICATION_HOME_DIR": "C:/t/_MEI1", "_MEIPASS2": "C:/t/_MEI1",
                "TCL_LIBRARY": "C:/t/_MEI1/tcl", "TK_LIBRARY": "C:/t/_MEI1/tk", "SHOPSALES_SELF_TEST": "m"}
        with mock.patch.dict(os.environ, fake, clear=True):
            env = clean_environment()
        self.assertEqual(env, {"PATH": "x", "SHOPSALES_SELF_TEST": "m", "PYINSTALLER_RESET_ENVIRONMENT": "1"})

    def test_script_gives_up_and_reopens_old_version(self):
        s = update_script(Path("C:/t/new.exe"), Path("C:/Shop/ShopSales.exe"))
        self.assertIn("goto giveup", s)
        self.assertIn("ShopSales-old.exe", s)
        self.assertTrue(s.count('start "" "C:') + s.count('start "" "C:\\') >= 2)


if __name__ == "__main__":
    unittest.main()
