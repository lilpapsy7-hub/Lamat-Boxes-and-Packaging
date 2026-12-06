import sys
import tempfile
import unittest
from datetime import date
from decimal import Decimal
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from shopsales.db import CartLine, ShopDB  # noqa: E402
from shopsales.sync import folder_sync  # noqa: E402


class FolderSyncTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        base = Path(self.tmp.name)
        self.shared = base / "shared"
        self.shared.mkdir()
        self.a = ShopDB(base / "a.db")
        self.b = ShopDB(base / "b.db")

    def tearDown(self):
        self.a.close()
        self.b.close()
        self.tmp.cleanup()

    def sync_all(self):
        for _ in range(2):
            folder_sync(self.a, str(self.shared))
            folder_sync(self.b, str(self.shared))

    def sell(self, db, user, product, qty=1):
        return db.record_sale(user, [CartLine(product.id, product.name, product.price, qty)], "Card")

    def test_new_pc_joins_and_both_see_all_sales(self):
        owner = self.a.add_staff("Ama", "1234", "owner")
        bread = self.a.add_product("Bread", "12.50")
        self.a.set_tax_rate("0")
        self.sell(self.a, owner, bread, 2)
        self.sync_all()

        # PC B now has the owner, products and tax rate, and can sign in and sell
        kofi_b = self.b.sign_in("Ama", "1234")
        bread_b = self.b.list_products()[0]
        self.assertEqual(self.b.tax_rate, Decimal("0"))
        self.sell(self.b, kofi_b, bread_b, 1)
        self.sync_all()

        today = date.today()
        for db in (self.a, self.b):
            rep = db.report(today, today)
            self.assertEqual(rep["count"], 2)
            self.assertEqual(rep["total"], Decimal("37.50"))

    def test_newest_change_wins_and_undo_spreads(self):
        owner = self.a.add_staff("Ama", "1234", "owner")
        bread = self.a.add_product("Bread", "12.50")
        sale = self.sell(self.a, owner, bread)
        self.sync_all()
        pb = self.b.list_products()[0]
        self.b.update_product(pb.id, "Bread", "15", "", False)
        self.sync_all()
        self.assertEqual(self.a.list_products()[0].price, Decimal("15.00"))
        self.b.void_sale(self.b.list_sales(date.today(), date.today())[0]["id"],
                         self.b.sign_in("Ama", "1234"), "mistake")
        self.sync_all()
        self.assertEqual(self.a.get_sale(sale)["sale"]["voided"], 1)
        # old sale keeps its price
        self.assertEqual(self.a.get_sale(sale)["items"][0]["price"], "12.50")

    def test_same_product_added_on_both_pcs_keeps_both(self):
        self.a.add_product("Milk", "8")
        self.b.add_product("Milk", "9")
        self.sync_all()
        self.assertEqual(len(self.a.list_products()), 2)
        self.assertEqual(len(self.b.list_products()), 2)

    def test_settles_after_sync(self):
        self.a.add_staff("Ama", "1234", "owner")
        self.sync_all()
        lseq_a, lseq_b = self.a.last_lseq, self.b.last_lseq
        self.sync_all()
        self.assertEqual((self.a.last_lseq, self.b.last_lseq), (lseq_a, lseq_b))


class FakeServer:
    """Behaves like the online database's push_records / pull_records."""
    def __init__(self):
        self.rows, self.seq, self.code = {}, 0, None

    def __call__(self, name, body, timeout=20):
        from shopsales.db import ShopError
        if self.code is None:
            self.code = body["p_code"]
        elif body["p_code"] != self.code:
            raise ShopError("wrong code")
        if name == "push_records":
            for r in body["p_records"]:
                key = (r["kind"], r["uid"])
                old = self.rows.get(key)
                if old is None or (r["updated_at"], r["device"]) > (old["updated_at"], old["device"]):
                    self.seq += 1
                    self.rows[key] = dict(r, seq=self.seq)
            return 0
        rows = sorted((r for r in self.rows.values() if r["seq"] > body["p_after"]), key=lambda r: r["seq"])
        return [dict(r) for r in rows[:body["p_limit"]]]


class OnlineSyncTests(unittest.TestCase):
    def test_online_and_folder_together(self):
        from unittest import mock
        from shopsales import sync
        server = FakeServer()
        with tempfile.TemporaryDirectory() as d, mock.patch.object(sync, "_rpc", server):
            base = Path(d)
            (base / "shared").mkdir()
            a, b, c = ShopDB(base / "a.db"), ShopDB(base / "b.db"), ShopDB(base / "c.db")
            owner = a.add_staff("Ama", "1234", "owner")
            bread = a.add_product("Bread", "12.50")
            a.record_sale(owner, [CartLine(bread.id, "Bread", bread.price, 1)], "Cash")
            # A only uses the shop folder; B uses folder and online; C (another branch/home) only online
            for _ in range(2):
                folder_sync(a, str(base / "shared"))
                folder_sync(b, str(base / "shared"))
                sync.online_sync(b, "code-1234")
                sync.online_sync(c, "code-1234")
            self.assertEqual(c.report(date.today(), date.today())["count"], 1)
            u = c.sign_in("Ama", "1234")
            cb = c.list_products()[0]
            c.record_sale(u, [CartLine(cb.id, "Bread", cb.price, 2)], "MoMo")
            for _ in range(2):
                sync.online_sync(c, "code-1234")
                sync.online_sync(b, "code-1234")
                folder_sync(b, str(base / "shared"))
                folder_sync(a, str(base / "shared"))
            self.assertEqual(a.report(date.today(), date.today())["total"], Decimal("41.25"))  # 3 bread + 10% tax
            with self.assertRaises(Exception):
                sync.online_sync(c, "wrong-code")
            for db in (a, b, c):
                db.close()


class WebOrderTests(unittest.TestCase):
    """Website orders, in the exact shape the website writes them."""

    def setUp(self):
        self.db = ShopDB(":memory:")
        self.owner = self.db.add_staff("Ama", "1234", "owner")
        self.db.set_tax_rate("0")
        self.a2 = self.db.add_product("A2 Paper Bags", "10")
        self.a3 = self.db.add_product("A3 Paper Bags", "15")
        uid2 = self.db.conn.execute("SELECT uid FROM products WHERE id = ?", (self.a2.id,)).fetchone()[0]
        uid3 = self.db.conn.execute("SELECT uid FROM products WHERE id = ?", (self.a3.id,)).fetchone()[0]
        items = [{"name": "A2 Paper Bags", "price": "10.00", "quantity": 5, "line_total": "50.00", "product_uid": uid2},
                 {"name": "A3 Paper Bags", "price": "15.00", "quantity": 3, "line_total": "45.00", "product_uid": uid3}]
        base = {"tax": "0.00", "items": items, "total": "95.00", "status": "new", "subtotal": "95.00",
                "tax_rate": "0", "customer": {"name": "Papsy", "note": "", "phone": "0545583883"}}
        self.db.merge([
            {"kind": "web_order", "uid": "web31daca60bd0f", "updated_at": "2026-12-06T22:12:16.187000+00:00",
             "device": "website", "data": dict(base, paid=False, reference="WEB31DACA60BD0F",
                                               created_at="2026-12-06T22:12:16")},
            # paid online: the website also writes the sale itself, served by "Website"
            {"kind": "sale", "uid": "webaaaa", "updated_at": "2026-12-06T22:20:00.000000+00:00", "device": "website",
             "data": {"created_at": date.today().isoformat() + "T10:00:00", "staff_uid": "website",
                      "staff_name": "Website", "subtotal": "95.00", "tax_rate": "0", "tax": "0.00", "total": "95.00",
                      "payment": "MoMo", "cash_given": None, "change_given": None, "reference": "Web order WEBAAAA",
                      "voided": 0, "void_reason": "", "items": items}},
            {"kind": "web_order", "uid": "webaaaa", "updated_at": "2026-12-06T22:20:00.000000+00:00",
             "device": "website", "data": dict(base, paid=True, payment="MoMo", sale_uid="webaaaa",
                                               reference="WEBAAAA", created_at="2026-12-06T22:20:00")},
        ])

    def test_orders_arrive(self):
        self.assertEqual(self.db.new_web_orders(), 2)
        self.assertEqual(self.db.report(date.today(), date.today())["total"], Decimal("95.00"))

    def test_collect_and_pay_records_sale_and_closes_order(self):
        cart = self.db.cart_for_web_order("web31daca60bd0f")
        self.assertEqual([(l.name, l.quantity) for l in cart], [("A2 Paper Bags", 5), ("A3 Paper Bags", 3)])
        sale_id = self.db.record_sale(self.owner, cart, "Cash", "100", "Web order WEB31DACA60BD0F",
                                      web_order_uid="web31daca60bd0f")
        order = self.db.get_web_order("web31daca60bd0f")
        self.assertEqual(order["status"], "collected")
        self.assertEqual(order["sale_uid"], self.db.get_sale(sale_id)["sale"]["uid"])
        self.assertEqual(self.db.get_sale(sale_id)["sale"]["change_given"], "5.00")
        # both the sale and the order change go out to the other PCs, phones and the website
        kinds = {r["kind"] for r in self.db.records(0)}
        self.assertTrue({"sale", "web_order"} <= kinds)
        rec = [r for r in self.db.records(0) if r["uid"] == "web31daca60bd0f"][0]
        self.assertEqual(rec["data"]["customer"]["phone"], "0545583883")

    def test_hand_over_and_cancel_rules(self):
        with self.assertRaises(Exception):
            self.db.finish_web_order("webaaaa", "cancelled", self.owner)  # paid online
        self.db.finish_web_order("webaaaa", "collected", self.owner)
        self.assertEqual(self.db.get_web_order("webaaaa")["sale_uid"], "webaaaa")
        self.db.finish_web_order("web31daca60bd0f", "cancelled", self.owner)
        self.assertEqual(self.db.new_web_orders(), 0)
        with self.assertRaises(Exception):
            self.db.finish_web_order("web31daca60bd0f", "collected", self.owner)

    def test_phone_update_wins_when_newer(self):
        self.db.merge([{"kind": "web_order", "uid": "web31daca60bd0f", "updated_at": "2026-12-07T09:00:00.000000+00:00",
                        "device": "phone1", "data": dict(self.db.get_web_order("web31daca60bd0f"), status="cancelled",
                                                         handled_by="Kofi")}])
        self.assertEqual(self.db.get_web_order("web31daca60bd0f")["status"], "cancelled")


class MigrationTests(unittest.TestCase):
    def test_old_database_gets_ids(self):
        import sqlite3
        from shopsales.db import SCHEMA
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "old.db"
            c = sqlite3.connect(p)
            c.executescript(SCHEMA)
            c.execute("INSERT INTO staff(name, role, pin_salt, pin_hash) VALUES ('Ama','owner','00','x')")
            c.execute("INSERT INTO products(name, price) VALUES ('Bread','12.50')")
            c.execute("""INSERT INTO sales(created_at, staff_id, subtotal, tax_rate, tax, total, payment)
                         VALUES ('2026-12-01T10:00:00', 1, '12.50', '0', '0.00', '12.50', 'Cash')""")
            c.execute("""INSERT INTO sale_items(sale_id, product_id, name, price, quantity, line_total)
                         VALUES (1, 1, 'Bread', '12.50', 1, '12.50')""")
            c.commit()
            c.close()
            db = ShopDB(p)
            kinds = sorted(r["kind"] for r in db.records(0))
            self.assertEqual(kinds, ["product", "sale", "staff"])
            sale = [r for r in db.records(0) if r["kind"] == "sale"][0]
            self.assertTrue(sale["data"]["staff_uid"])
            self.assertTrue(sale["data"]["items"][0]["product_uid"])
            db.close()


if __name__ == "__main__":
    unittest.main()
