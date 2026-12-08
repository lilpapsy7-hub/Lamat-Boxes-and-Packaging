import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from shopsales.db import ShopDB  # noqa: E402


class Fingerprint(unittest.TestCase):
    def test_switch_is_per_name_and_stays_on_this_pc(self):
        db = ShopDB(str(Path(tempfile.mkdtemp()) / "t.db"))
        owner = db.add_staff("Papsy", "123456", "owner")
        ama = db.add_staff("Ama", "234567", "staff")
        self.assertIsNone(db.fingerprint_staff("Ama"))
        db.set_fingerprint(ama.id, True)
        self.assertTrue(db.fingerprint_on(ama.id))
        self.assertFalse(db.fingerprint_on(owner.id))
        self.assertEqual(db.fingerprint_staff("Ama").name, "Ama")
        self.assertIsNone(db.fingerprint_staff("Papsy"))
        self.assertFalse(any("fingerprint" in str(r) for r in db.records()))  # never synced
        db.set_staff_active(ama.id, False)
        self.assertIsNone(db.fingerprint_staff("Ama"))
        db.set_staff_active(ama.id, True)
        db.set_fingerprint(ama.id, False)
        self.assertIsNone(db.fingerprint_staff("Ama"))


if __name__ == "__main__":
    unittest.main()
