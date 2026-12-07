import sys
import unittest
from datetime import date, datetime, timedelta
from decimal import Decimal
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from shopsales.db import ShopDB, ShopError, cart_totals, customer_key, delivery_line, parse_discount  # noqa: E402
from shopsales import receipt  # noqa: E402


class Base(unittest.TestCase):
    def setUp(self):
        self.db = ShopDB(":memory:")
        self.owner = self.db.add_staff("Owner", "123456", "owner")
        self.ama = self.db.add_staff("Ama", "234567", "staff")
        self.box = self.db.add_product("Box", "100")
        self.bag = self.db.add_product("Bag", "20", sizes=[("Small", "20"), ("Large", "35")])

    def product(self, pid):
        return self.db.get_product(pid)


class Stock(Base):
    def test_not_counted_by_default(self):
        self.assertIsNone(self.product(self.box.id).stock)
        self.db.record_sale(self.ama, [self.product(self.box.id).line()], "Cash")
        self.assertIsNone(self.product(self.box.id).stock)
        self.assertEqual(self.db.low_stock(), [])

    def test_sales_take_stock_down_and_undo_puts_it_back(self):
        self.db.set_stock(self.box.id, 10)
        sale = self.db.record_sale(self.ama, [self.product(self.box.id).line(quantity=3)], "Cash",
                                   when=datetime.now() + timedelta(seconds=2))
        self.assertEqual(self.product(self.box.id).stock, 7)
        bag = self.product(self.bag.id)
        self.db.set_stock(self.bag.id, 6)
        self.db.record_sale(self.ama, [bag.line("Small", 2), bag.line("Large", 1)], "MoMo",
                            when=datetime.now() + timedelta(seconds=2))
        self.assertEqual(self.product(self.bag.id).stock, 3)  # sizes share one count
        self.assertEqual([p.name for p in self.db.low_stock()], ["Bag"])
        self.db.void_sale(sale, self.owner, "mistake")
        self.assertEqual(self.product(self.box.id).stock, 10)

    def test_sales_before_the_count_dont_count(self):
        self.db.record_sale(self.ama, [self.product(self.box.id).line(quantity=4)], "Cash",
                            when=datetime.now() - timedelta(hours=1))
        self.db.set_stock(self.box.id, 5)
        self.assertEqual(self.product(self.box.id).stock, 5)

    def test_add_stock_and_stop_counting(self):
        self.db.set_stock(self.box.id, 2)
        self.assertEqual(self.db.add_stock(self.box.id, "10"), 12)
        with self.assertRaises(ShopError):
            self.db.add_stock(self.box.id, "lots")
        self.db.set_stock(self.box.id, "")
        self.assertIsNone(self.product(self.box.id).stock)
        with self.assertRaises(ShopError):
            self.db.set_stock(self.box.id, "2.5")

    def test_low_stock_level(self):
        self.db.set_stock(self.box.id, 5)
        self.assertEqual(len(self.db.low_stock()), 1)
        self.db.set_low_stock_level("3")
        self.assertEqual(self.db.low_stock(), [])
        with self.assertRaises(ShopError):
            self.db.set_low_stock_level("few")

    def test_stock_syncs_and_counts_sales_from_other_pcs(self):
        other = ShopDB(":memory:")
        self.db.set_stock(self.box.id, 20)
        other.merge(self.db.records())
        pid = other.list_products()[0].id if other.list_products()[0].name == "Box" else other.list_products()[1].id
        self.assertEqual(other.get_product(pid).stock, 20)
        staff = [s for s in other.list_staff() if s.name == "Ama"][0]
        other.record_sale(staff, [other.get_product(pid).line(quantity=5)], "Cash",
                          when=datetime.now() + timedelta(seconds=2))
        self.db.merge(other.records())
        self.assertEqual(self.product(self.box.id).stock, 15)
        # an older app sends the product without stock: the count stays
        rec = [r for r in self.db.records() if r["kind"] == "product" and r["data"]["name"] == "Box"][0]
        rec["data"].pop("stock")
        rec["data"].pop("stock_at")
        rec["updated_at"] = "9999"
        other.merge([rec])
        self.assertEqual(other.get_product(pid).stock, 15)


class Discounts(Base):
    def test_parse(self):
        cart = [self.product(self.box.id).line(quantity=2), delivery_line("30")]
        self.assertEqual(parse_discount("10%", cart), Decimal("20.00"))  # not off delivery
        self.assertEqual(parse_discount("15", cart), Decimal("15.00"))
        self.assertEqual(parse_discount("", cart), Decimal("0.00"))
        for bad in ("300", "120%", "abc%", "x"):
            with self.assertRaises(ShopError):
                parse_discount(bad, cart)

    def test_discount_before_tax(self):
        cart = [self.product(self.box.id).line(quantity=2), delivery_line("30")]
        self.assertEqual(cart_totals(cart, Decimal("10"), "50"),
                         (Decimal("230.00"), Decimal("15.00"), Decimal("195.00")))
        sale = self.db.get_sale(self.db.record_sale(self.ama, cart, "Cash", "200", discount="50"))["sale"]
        self.assertEqual((sale["discount"], sale["total"], sale["change_given"]), ("50.00", "195.00", "5.00"))
        rep = self.db.report(date.today(), date.today())
        self.assertEqual(rep["discounts"], Decimal("50.00"))

    def test_price_change(self):
        line = self.product(self.box.id).line(quantity=2)
        line.change_price("80")
        self.assertEqual((line.price, line.list_price, line.line_total), (Decimal("80.00"), Decimal("100"), Decimal("160.00")))
        sale_id = self.db.record_sale(self.ama, [line], "Cash")
        item = self.db.get_sale(sale_id)["items"][0]
        self.assertEqual((item["price"], item["list_price"]), ("80.00", "100.00"))
        line.change_price("100")
        self.assertIsNone(line.list_price)

    def test_owner_can_stop_staff_discounts(self):
        self.db.set_setting("staff_discounts", "0")
        line = self.product(self.box.id).line()
        with self.assertRaises(ShopError):
            self.db.record_sale(self.ama, [line], "Cash", discount="10")
        line.change_price("90")
        with self.assertRaises(ShopError):
            self.db.record_sale(self.ama, [line], "Cash")
        self.db.record_sale(self.owner, [line], "Cash", discount="10")


class Credit(Base):
    def sell_on_credit(self, paid="", name="Kofi Mensah", phone="024 123 4567", qty=1):
        return self.db.record_sale(self.ama, [self.product(self.box.id).line(quantity=qty)], "Cash",
                                   customer=name, phone=phone, paid_now=paid)

    def test_credit_sale(self):
        sale = self.db.get_sale(self.sell_on_credit("30"))["sale"]
        self.assertEqual((sale["total"], sale["owed"], sale["cash_given"]), ("110.00", "80.00", "30.00"))
        people = self.db.debtors()
        self.assertEqual(len(people), 1)
        self.assertEqual((people[0]["customer"], people[0]["balance"]), ("Kofi Mensah", Decimal("80.00")))
        rep = self.db.report(date.today(), date.today())
        self.assertEqual((rep["total"], rep["on_credit"], rep["by_payment"]["Cash"]),
                         (Decimal("110.00"), Decimal("80.00"), Decimal("30.00")))

    def test_needs_a_name_and_something_owed(self):
        with self.assertRaises(ShopError):
            self.sell_on_credit(name=" ")
        with self.assertRaises(ShopError):
            self.sell_on_credit(paid="110")

    def test_same_phone_is_same_customer(self):
        self.sell_on_credit()
        self.sell_on_credit(name="Kofi", phone="+233241234567")
        self.assertEqual(customer_key("x", "0241234567"), customer_key("y", "+233 24 123 4567"))
        people = self.db.debtors()
        self.assertEqual(len(people), 1)
        self.assertEqual(people[0]["balance"], Decimal("220.00"))
        # no phone: matched by name
        self.sell_on_credit(name="esi  Owusu", phone="")
        self.sell_on_credit(name="Esi Owusu", phone="")
        self.assertEqual(len(self.db.debtors()), 2)

    def test_paying_back(self):
        self.sell_on_credit()
        key = self.db.debtors()[0]["key"]
        with self.assertRaises(ShopError):
            self.db.record_debt_payment(self.ama, key, "500", "Cash")
        done = self.db.record_debt_payment(self.ama, key, "60", "MoMo", "first part")
        self.assertEqual(done["balance"], Decimal("50.00"))
        self.db.record_debt_payment(self.ama, key, "50", "Cash")
        self.assertEqual(self.db.debtors(), [])
        self.assertEqual(self.db.debtors(include_paid=True)[0]["balance"], Decimal("0.00"))
        hist = self.db.customer_history(key)
        self.assertEqual([h["kind"] for h in hist].count("payment"), 2)
        rep = self.db.report(date.today(), date.today())
        self.assertEqual(rep["repaid"], Decimal("110.00"))
        self.assertEqual(rep["by_payment"]["MoMo"], Decimal("60.00"))
        # Ama's own report shows what she took in
        mine = self.db.report(date.today(), date.today(), self.ama.id)
        self.assertEqual(mine["repaid"], Decimal("110.00"))
        self.assertEqual(self.db.report(date.today(), date.today(), self.owner.id)["repaid"], Decimal("0.00"))

    def test_undone_credit_sale_is_not_owed(self):
        sale = self.sell_on_credit()
        self.db.void_sale(sale, self.owner, "returned")
        self.assertEqual(self.db.debtors(), [])

    def test_credit_and_payments_sync(self):
        self.sell_on_credit("10")
        key = self.db.debtors()[0]["key"]
        self.db.record_debt_payment(self.ama, key, "40", "Cash")
        other = ShopDB(":memory:")
        other.merge(self.db.records())
        self.assertEqual(other.debtors()[0]["balance"], Decimal("60.00"))
        kinds = {r["kind"] for r in self.db.records()}
        self.assertIn("debt_payment", kinds)
        # merging twice changes nothing
        self.assertEqual(other.merge(self.db.records()), 0)
        # a payment taken on the other PC comes back
        staff = [s for s in other.list_staff() if s.name == "Ama"][0]
        other.record_debt_payment(staff, key, "60", "Card")
        self.db.merge(other.records())
        self.assertEqual(self.db.debtors(), [])

    def test_old_sale_records_still_merge(self):
        sale_id = self.db.record_sale(self.ama, [self.product(self.box.id).line()], "Cash")
        rec = [r for r in self.db.records() if r["kind"] == "sale"][0]
        for k in ("discount", "customer", "customer_phone", "owed"):
            rec["data"].pop(k)
        other = ShopDB(":memory:")
        other.merge([r for r in self.db.records() if r["kind"] != "sale"] + [rec])
        s = other.list_sales(date.today(), date.today())[0]
        self.assertEqual((s["owed"], s["discount"]), ("0.00", "0.00"))
        self.assertTrue(sale_id)


class Receipts(Base):
    def test_sale_receipt(self):
        line = self.product(self.box.id).line(quantity=2)
        line.change_price("90")
        sale_id = self.db.record_sale(self.ama, [line, delivery_line("25", "Osu")], "Cash", discount="10%",
                                      customer="Kofi", phone="0241234567", paid_now="50")
        for width in (32, 42, 60):
            lines = receipt.sale_receipt(self.db.get_sale(sale_id), "Lamat Boxes and Decor", "Thank you!", width)
            self.assertTrue(all(len(x) <= width for x in "\n".join(lines).split("\n")), lines)
            text = "\n".join(lines)
            for want in ("LAMAT BOXES AND DECOR", "Discount", "(was GHS 100.00 each)", "STILL OWED", "Kofi", "Thank you!"):
                self.assertIn(want, text)

    def test_payment_receipt_and_file(self):
        self.db.record_sale(self.ama, [self.product(self.box.id).line()], "Cash", customer="Esi", paid_now="")
        done = self.db.record_debt_payment(self.ama, self.db.debtors()[0]["key"], "50", "Cash")
        lines = receipt.payment_receipt(done, "Shop", "", 32)
        self.assertIn("PAYMENT RECEIVED", lines)
        import tempfile
        with tempfile.TemporaryDirectory() as d:
            path = receipt.receipt_file(lines, d)
            self.assertIn("Still owed", path.read_text(encoding="utf-8"))

    def test_csv_has_new_columns(self):
        import tempfile, csv
        self.db.record_sale(self.ama, [self.product(self.box.id).line()], "Cash", discount="5",
                            customer="Esi", paid_now="")
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "x.csv"
            self.db.export_csv(date.today(), date.today(), p)
            rows = list(csv.reader(open(p, encoding="utf-8-sig")))
        self.assertIn("Customer", rows[0])
        self.assertIn("Esi", rows[1])


if __name__ == "__main__":
    unittest.main()
