import json
import sys
import unittest
from datetime import date, timedelta
from decimal import Decimal
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from shopsales.db import ShopDB, ShopError  # noqa: E402

SETUPS = {"intro": "Book us", "types": [
    {"name": "Romantic Picnic for Two", "group": "Picnic", "price": "950", "from": False, "deposit": "300",
     "desc": "Rug, cushions", "hidden": False, "photo_url": "https://x/p.jpg", "photo_path": "p.jpg"},
    {"name": "Proposal Setup", "group": "Decor", "price": "2000", "from": True, "deposit": "700",
     "desc": "", "hidden": True, "photo_url": "", "photo_path": ""}]}


class Bookings(unittest.TestCase):
    def setUp(self):
        self.db = ShopDB(":memory:")
        self.owner = self.db.add_staff("Owner", "123456", "owner")
        self.ama = self.db.add_staff("Ama", "234567", "staff")
        self.db.set_setting("bookings", json.dumps(SETUPS))
        self.day = (date.today() + timedelta(days=5)).isoformat()

    def book(self, **kw):
        args = dict(setup="Romantic Picnic for Two", day=self.day, time="16:00", name="Esi Owusu",
                    phone="0241234567", location="Labadi beach")
        args.update(kw)
        return self.db.add_booking(self.ama, **args)

    def test_setups(self):
        self.assertEqual(len(self.db.setups()), 2)
        self.assertEqual([t["name"] for t in self.db.setups(include_hidden=False)], ["Romantic Picnic for Two"])
        self.db.save_setup(0, "Romantic Picnic for Two", "Picnic", "1000", False, "350", "Rug", False)
        t = self.db.setups()[0]
        self.assertEqual((t["price"], t["deposit"], t["photo_url"]), ("1000", "350", "https://x/p.jpg"))
        self.db.save_setup(None, "Bridal Shower Decor", "Decor", "1500.50", True, "500", "", False)
        self.assertEqual(self.db.setups()[-1]["price"], "1500.50")
        with self.assertRaises(ShopError):
            self.db.save_setup(None, "proposal setup", "Decor", "100", False, "", "", False)
        with self.assertRaises(ShopError):
            self.db.save_setup(None, "Cheap", "Decor", "100", False, "200", "", False)
        self.db.remove_setup(2)
        self.assertEqual(len(self.db.setups()), 2)
        self.assertEqual(json.loads(self.db.get_setting("bookings"))["intro"], "Book us")
        rec = [r for r in self.db.records() if r["kind"] == "setting" and r["uid"] == "bookings"][0]
        self.assertIsInstance(rec["data"]["value"], dict)

    def test_add_booking(self):
        b = self.book()
        self.assertTrue(b["reference"].startswith("BK") and len(b["reference"]) == 12)
        self.assertEqual((b["uid"], b["price"], b["deposit"], b["source"], b["status"]),
                         (b["reference"].lower(), "950", "300", "pc", "confirmed"))
        for bad in (dict(setup="Nope"), dict(day="2020-01-01"), dict(day="soon"), dict(time="4pm"),
                    dict(name=" "), dict(phone="")):
            with self.assertRaises(ShopError):
                self.book(**bad)
        self.assertEqual(self.book(time="9.30")["time"], "09:30")

    def test_deposit_and_balance_are_sales(self):
        b = self.book()
        self.db.pay_booking(b["uid"], self.ama, "deposit", "300", "MoMo")
        with self.assertRaises(ShopError):
            self.db.pay_booking(b["uid"], self.ama, "deposit", "300", "MoMo")
        got = self.db.get_booking(b["uid"])
        self.assertTrue(got["deposit_paid"])
        self.assertEqual(got["deposit_method"], "MoMo")
        sale_id = self.db.pay_booking(b["uid"], self.ama, "balance", "650", "Cash", "700")
        sale = self.db.get_sale(sale_id)
        self.assertEqual((sale["sale"]["total"], sale["sale"]["tax"], sale["sale"]["change_given"]),
                         ("650.00", "0.00", "50.00"))  # not taxed
        self.assertTrue(sale["items"][0]["name"].startswith("Balance: Romantic Picnic for Two ("))
        self.assertEqual(sale["items"][0]["product_uid"], "booking")
        self.assertEqual(self.db.booking_paid(self.db.get_booking(b["uid"])), Decimal("950.00"))
        rep = self.db.report(date.today(), date.today())
        self.assertEqual(rep["total"], Decimal("950.00"))
        self.assertEqual(rep["best_sellers"], [])

    def test_status_and_lists(self):
        b = self.book()
        later = self.book(day=(date.today() + timedelta(days=9)).isoformat())
        self.assertEqual([x["uid"] for x in self.db.list_bookings(True)], [b["uid"], later["uid"]])
        self.db.set_booking_status(b["uid"], "completed", self.owner)
        self.assertEqual([x["uid"] for x in self.db.list_bookings(True)], [later["uid"]])
        self.db.set_booking_status(later["uid"], "cancelled", self.owner)
        with self.assertRaises(ShopError):
            self.db.set_booking_status(later["uid"], "confirmed", self.owner)
        with self.assertRaises(ShopError):
            self.db.pay_booking(later["uid"], self.ama, "deposit", "300", "Cash")

    def test_website_booking_syncs_both_ways(self):
        web = {"kind": "booking", "uid": "bkabc1234567", "updated_at": "2026-12-08T01:00:00+00:00", "device": "website",
               "data": {"reference": "BKABC1234567", "created_at": "2026-12-08T01:00:00", "setup": "Proposal Setup",
                        "group": "Decor", "price": "2000", "from": True, "deposit": "700", "date": self.day,
                        "time": "18:00", "location": "East Legon", "landmark": "Near the mall",
                        "map": "https://maps.google.com/?q=5.6,-0.1", "guests": "2",
                        "customer": {"name": "Kojo", "phone": "0200000000", "note": "Red roses"},
                        "status": "new", "deposit_paid": False, "source": "website"}}
        self.assertEqual(self.db.merge([web]), 1)
        self.assertEqual(self.db.new_bookings(), 1)
        self.db.pay_booking("bkabc1234567", self.ama, "deposit", "700", "MoMo")
        out = [r for r in self.db.records() if r["kind"] == "booking"][0]
        self.assertEqual((out["data"]["status"], out["data"]["landmark"], out["data"]["source"]),
                         ("confirmed", "Near the mall", "website"))
        other = ShopDB(":memory:")
        other.merge(self.db.records())
        self.assertTrue(other.get_booking("bkabc1234567")["deposit_paid"])


if __name__ == "__main__":
    unittest.main()
