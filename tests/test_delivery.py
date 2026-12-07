import sys
import unittest
from decimal import Decimal
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from shopsales.db import ShopDB, ShopError, cart_totals, delivery_line  # noqa: E402


class Delivery(unittest.TestCase):
    def setUp(self):
        self.db = ShopDB(":memory:")
        self.owner = self.db.add_staff("Owner", "123456", "owner")
        self.box = self.db.add_product("Box", "100")

    def test_fee_is_not_taxed(self):
        cart = [self.db.list_products()[0].line(), delivery_line("25", "Osu")]
        self.assertEqual(cart_totals(cart, Decimal("10")), (Decimal("125.00"), Decimal("10.00"), Decimal("135.00")))
        sale_id = self.db.record_sale(self.owner, cart, "Cash")
        sale = self.db.get_sale(sale_id)
        self.assertEqual(sale["sale"]["total"], "135.00")
        self.assertEqual(sale["items"][1]["name"], "Delivery (Osu)")
        self.assertEqual(sale["items"][1]["product_uid"], "delivery")
        # left out of best sellers
        from datetime import date
        names = [n for n, _q, _v in self.db.report(date.today(), date.today())["best_sellers"]]
        self.assertEqual(names, ["Box"])

    def test_bad_fee(self):
        for fee in ("", "0", "abc"):
            with self.assertRaises(ShopError):
                delivery_line(fee)

    def test_options_shared_in_phone_app_shape(self):
        self.db.set_delivery_options("areas", areas_text="Osu 20\nEast Legon: GHS 30.5\n\n")
        rec = [r for r in self.db.records(0) if r["kind"] == "setting" and r["uid"] == "delivery"][0]
        self.assertEqual(rec["data"]["value"], {"mode": "areas", "flat_fee": "0", "areas": [
            {"name": "Osu", "fee": "20.00"}, {"name": "East Legon", "fee": "30.50"}]})
        other = ShopDB(":memory:")
        other.merge([rec])
        self.assertEqual(other.delivery_options()["areas"][1]["name"], "East Legon")
        # a change made in the phone app arrives too
        phone = dict(rec, updated_at="2099-01-01T00:00:00.000000+00:00", device="phone",
                     data={"value": {"mode": "rider", "flat_fee": "0", "areas": []}})
        other.merge([phone])
        self.assertEqual(other.delivery_options()["mode"], "rider")
        with self.assertRaises(ShopError):
            self.db.set_delivery_options("areas", areas_text="Osu")
        self.assertEqual(ShopDB(":memory:").delivery_options()["mode"], "off")

    def test_website_delivery_order_total_matches(self):
        order = {"kind": "web_order", "uid": "web1", "updated_at": "2026-12-07T01:00:00.000000+00:00",
                 "device": "website", "data": {
                     "reference": "WEB1", "created_at": "2026-12-07T01:00:00", "status": "new", "paid": False,
                     "delivery": {"mode": "areas", "area": "Osu", "address": "House 5, near the mall", "fee": "20.00"},
                     "customer": {"name": "Ama", "phone": "0240000000"},
                     "items": [{"product_uid": self.db.product_uid(self.box.id), "name": "Box", "price": "100.00",
                                "quantity": 1, "line_total": "100.00"},
                               {"product_uid": "delivery", "name": "Delivery (Osu)", "price": "20.00",
                                "quantity": 1, "line_total": "20.00"}],
                     "subtotal": "120.00", "tax_rate": "10", "tax": "10.00", "total": "130.00"}}
        self.db.merge([order])
        cart = self.db.cart_for_web_order("web1")
        self.assertEqual(cart_totals(cart, self.db.tax_rate)[2], Decimal("130.00"))


if __name__ == "__main__":
    unittest.main()
