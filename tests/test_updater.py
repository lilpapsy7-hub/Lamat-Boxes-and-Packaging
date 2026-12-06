import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from shopsales.updater import is_newer  # noqa: E402


class VersionTests(unittest.TestCase):
    def test_compare(self):
        self.assertTrue(is_newer("v0.0.2", "0.0.1"))
        self.assertTrue(is_newer("0.1.0", "0.0.9"))
        self.assertTrue(is_newer("v0.0.10", "0.0.9"))
        self.assertFalse(is_newer("v0.0.1", "0.0.1"))
        self.assertFalse(is_newer("v0.0.1", "0.0.2"))


if __name__ == "__main__":
    unittest.main()
