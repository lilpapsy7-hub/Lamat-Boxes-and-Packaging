import sqlite3
import tempfile
import unittest
from datetime import date, timedelta
from pathlib import Path

import sys
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from shopsales.db import ShopDB  # noqa: E402


class DailyBackup(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.db = ShopDB(Path(self.dir.name) / "shop.db")

    def tearDown(self):
        self.db.close()
        self.dir.cleanup()

    def test_copy_has_the_products_and_is_made_once_a_day(self):
        self.db.add_product("Small box", "5")
        first = self.db.backup_daily(today=date(2026, 12, 9))
        self.assertTrue(first.exists())
        self.assertIsNone(self.db.backup_daily(today=date(2026, 12, 9)))  # already done today
        names = [r[0] for r in sqlite3.connect(first).execute("SELECT name FROM products")]
        self.assertEqual(names, ["Small box"])
        self.assertEqual(list(first.parent.glob("*.part")), [])

    def test_keeps_only_the_newest_copies(self):
        start = date(2026, 12, 1)
        for n in range(20):
            self.db.backup_daily(today=start + timedelta(days=n), keep=14)
        kept = sorted(p.name for p in self.db.backups_folder().glob("shop-*.db"))
        self.assertEqual(len(kept), 14)
        self.assertEqual(kept[0], "shop-2026-12-07.db")
        self.assertEqual(kept[-1], "shop-2026-12-20.db")

    def test_memory_database_is_skipped(self):
        self.assertIsNone(ShopDB(":memory:").backup_daily())


if __name__ == "__main__":
    unittest.main()
