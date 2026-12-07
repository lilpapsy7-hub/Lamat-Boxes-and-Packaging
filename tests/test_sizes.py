import sys
import unittest
from decimal import Decimal
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from shopsales.db import ShopDB, ShopError  # noqa: E402


class Sizes(unittest.TestCase):
    def setUp(self):
        self.db = ShopDB(":memory:")
        self.owner = self.db.add_staff("Owner", "123456", "owner")

    def test_price_per_size_and_from_price(self):
        p = self.db.add_product("Kraft bag", "", "Bags", [("Small", "2"), ("Medium", "3"), ("Large", "4.5")])
        got = self.db.list_products()[0]
        self.assertEqual(got.price, Decimal("2.00"))
        self.assertEqual([n for n, _ in got.sizes], ["Small", "Medium", "Large"])
        line = got.line("Large", 2)
        self.assertEqual((line.name, line.price, line.product_id), ("Kraft bag (Large)", Decimal("4.50"), p.id))
        sale_id = self.db.record_sale(self.owner, [line, got.line("Small")], "Cash", cash_given="20")
        items = self.db.get_sale(sale_id)["items"]
        self.assertEqual([(i["name"], i["quantity"]) for i in items], [("Kraft bag (Large)", 2), ("Kraft bag (Small)", 1)])

    def test_bad_sizes(self):
        with self.assertRaises(ShopError):
            self.db.add_product("Box", "", "", [("A4", "2"), ("a4", "3")])
        with self.assertRaises(ShopError):
            self.db.add_product("Box", "", "", [("", "2")])
        with self.assertRaises(ShopError):
            self.db.add_product("Box", "", "", [("A4", "two")])
        with self.assertRaises(ShopError):
            self.db.add_product("Box", "", "")  # no sizes: price needed

    def test_sizes_sync_and_old_app_keeps_them(self):
        other = ShopDB(":memory:")
        p = self.db.add_product("Box", "5", "", [("A3", "6"), ("A2", "8")])
        other.merge(self.db.records(0))
        self.assertEqual(other.list_products()[0].sizes, (("A3", Decimal("6.00")), ("A2", Decimal("8.00"))))
        self.db.update_product(p.id, "Box", "5", "", False)  # sizes=None keeps them
        recs = self.db.records(0)
        self.assertEqual(len(recs[-1]["data"]["sizes"]) if recs else 0, 2)
        for r in recs:
            r["data"].pop("sizes", None)  # an older version doesn't send sizes
        other.merge(recs)
        self.assertEqual(len(other.list_products()[0].sizes), 2)
        self.db.update_product(p.id, "Box", "5", "", False, sizes=[])
        other.merge(self.db.records(0))
        self.assertEqual(other.list_products()[0].sizes, ())


if __name__ == "__main__":
    unittest.main()
