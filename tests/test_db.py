import sys
import tempfile
import unittest
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from shopsales.db import CartLine, ShopDB, ShopError, calculate_totals, money  # noqa: E402


class ShopDBTests(unittest.TestCase):
    def setUp(self):
        self.db = ShopDB(":memory:")
        self.owner = self.db.add_staff("Ama", "123456", "owner")
        self.staff = self.db.add_staff("Kofi", "567890")
        self.bread = self.db.add_product("Bread", "12.50", "Bakery")
        self.milk = self.db.add_product("Milk", "8", "Dairy")

    def cart(self):
        return [CartLine(self.bread.id, "Bread", self.bread.price, 2),
                CartLine(self.milk.id, "Milk", self.milk.price, 1)]

    def test_totals_match_original_app(self):
        sub, tax, total = calculate_totals([(Decimal("12.50"), 2), (Decimal("8"), 1)], Decimal("10"))
        self.assertEqual((sub, tax, total), (Decimal("33.00"), Decimal("3.30"), Decimal("36.30")))
        self.assertEqual(money(Decimal("1234.5")), "GHS 1,234.50")

    def test_sign_in(self):
        self.assertTrue(self.db.has_owner())
        self.assertEqual(self.db.sign_in("ama", "123456").role, "owner")
        with self.assertRaises(ShopError):
            self.db.sign_in("Ama", "0000")
        with self.assertRaises(ShopError):
            self.db.add_staff("Bad", "12")
        self.db.set_staff_active(self.staff.id, False)
        with self.assertRaises(ShopError):
            self.db.sign_in("Kofi", "567890")
        with self.assertRaises(ShopError):
            self.db.set_staff_active(self.owner.id, False)

    def test_cash_sale_and_change(self):
        sale_id = self.db.record_sale(self.staff, self.cart(), "Cash", cash_given="50")
        sale = self.db.get_sale(sale_id)["sale"]
        self.assertEqual(sale["total"], "36.30")
        self.assertEqual(sale["change_given"], "13.70")
        with self.assertRaises(ShopError):
            self.db.record_sale(self.staff, self.cart(), "Cash", cash_given="10")
        with self.assertRaises(ShopError):
            self.db.record_sale(self.staff, [], "Card")

    def test_price_change_keeps_old_sales(self):
        sale_id = self.db.record_sale(self.staff, self.cart(), "Card")
        self.db.update_product(self.bread.id, "Bread", "20", "Bakery", False)
        items = self.db.get_sale(sale_id)["items"]
        self.assertEqual(items[0]["price"], "12.50")

    def test_report_and_void(self):
        today = date.today()
        a = self.db.record_sale(self.staff, self.cart(), "MoMo", reference="ABC1")
        self.db.record_sale(self.owner, self.cart()[:1], "Cash")
        rep = self.db.report(today, today)
        self.assertEqual(rep["count"], 2)
        self.assertEqual(rep["by_payment"]["MoMo"], Decimal("36.30"))
        self.assertEqual(rep["by_payment"]["Cash"], Decimal("27.50"))
        self.assertEqual(rep["best_sellers"][0][:2], ("Bread", 4))
        with self.assertRaises(ShopError):
            self.db.void_sale(a, self.staff, "mistake")
        self.db.void_sale(a, self.owner, "mistake")
        rep = self.db.report(today, today)
        self.assertEqual(rep["total"], Decimal("27.50"))
        self.assertEqual(self.db.report(today, today, self.staff.id)["count"], 0)

    def test_date_range(self):
        self.db.record_sale(self.staff, self.cart(), "Card", when=datetime(2026, 1, 5, 23, 59))
        self.assertEqual(self.db.report(date(2026, 1, 5), date(2026, 1, 5))["count"], 1)
        self.assertEqual(self.db.report(date(2026, 1, 6), date(2026, 1, 6))["count"], 0)

    def test_export_csv(self):
        import tempfile
        self.db.record_sale(self.staff, self.cart(), "Card")
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "out.csv"
            n = self.db.export_csv(date.today(), date.today(), p)
            self.assertEqual(n, 2)
            self.assertIn("Bread", p.read_text(encoding="utf-8-sig"))

    def test_tax_rate_setting(self):
        self.db.set_tax_rate("12.5")
        self.assertEqual(self.db.tax_rate, Decimal("12.5"))
        with self.assertRaises(ShopError):
            self.db.set_tax_rate("abc")


if __name__ == "__main__":
    unittest.main()


class PinSecurityTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = ShopDB(Path(self.tmp.name) / "shop.db")
        self.owner = self.db.add_staff("Ama", "123456", "owner")

    def tearDown(self):
        self.db.close()
        self.tmp.cleanup()

    def test_new_pins_need_six_digits(self):
        with self.assertRaises(ShopError):
            self.db.add_staff("Kofi", "1234")
        with self.assertRaises(ShopError):
            self.db.reset_pin(self.owner.id, "9999")
        self.db.add_staff("Kofi", "123456")

    def test_old_short_pins_still_sign_in(self):
        import hashlib
        salt = "ab" * 16
        old = hashlib.pbkdf2_hmac("sha256", b"4321", bytes.fromhex(salt), 120_000).hex()
        self.db.conn.execute("UPDATE staff SET pin_salt = ?, pin_hash = ? WHERE id = ?", (salt, old, self.owner.id))
        self.assertEqual(self.db.sign_in("Ama", "4321").name, "Ama")

    def test_locked_after_five_wrong_pins(self):
        for _ in range(5):
            with self.assertRaises(ShopError):
                self.db.sign_in("Ama", "000000")
        with self.assertRaises(ShopError) as e:
            self.db.sign_in("Ama", "123456")  # right PIN, but locked for now
        self.assertIn("Too many", str(e.exception))

    def test_right_pin_clears_wrong_tries(self):
        for _ in range(4):
            with self.assertRaises(ShopError):
                self.db.sign_in("Ama", "000000")
        self.db.sign_in("Ama", "123456")
        for _ in range(4):
            with self.assertRaises(ShopError):
                self.db.sign_in("Ama", "000000")
        self.assertEqual(self.db.sign_in("Ama", "123456").name, "Ama")
