import json
import tempfile
import unittest
from io import BytesIO
from pathlib import Path
from unittest import mock

import sys
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from PIL import Image  # noqa: E402

from shopsales import sync  # noqa: E402
from shopsales.db import ShopDB, ShopError  # noqa: E402


class PhotoRecords(unittest.TestCase):
    def test_photo_travels_with_the_product(self):
        a, b = ShopDB(":memory:"), ShopDB(":memory:")
        p = a.add_product("Small box", "5")
        a.set_product_image(p.id, "https://example/photo.jpg")
        b.merge(a.records(0))
        self.assertEqual(b.list_products()[0].image, "https://example/photo.jpg")
        # removing it spreads too
        a.set_product_image(p.id, "")
        b.merge(a.records(0))
        self.assertEqual(b.list_products()[0].image, "")

    def test_change_from_older_app_keeps_photo(self):
        a, b = ShopDB(":memory:"), ShopDB(":memory:")
        p = a.add_product("Bag", "2")
        a.set_product_image(p.id, "https://example/bag.jpg")
        b.merge(a.records(0))
        a.update_product(p.id, "Bag", "3", "", False)
        old = a.records(0)
        for r in old:
            r["data"].pop("image", None)  # what version 0.0.2 sends
        b.merge(old)
        got = b.list_products()[0]
        self.assertEqual((str(got.price), got.image), ("3.00", "https://example/bag.jpg"))


    def test_two_changes_in_the_same_clock_tick_both_spread(self):
        # Windows' clock can return the same time for quick changes
        from shopsales import db as dbmod
        a, b = ShopDB(":memory:"), ShopDB(":memory:")
        with mock.patch.object(dbmod, "now_utc", lambda: "2026-12-06T10:00:00.000000+00:00"):
            p = a.add_product("Box", "5")
            b.merge(a.records(0))
            a.update_product(p.id, "Box", "6", "", False)
        b.merge(a.records(0))
        self.assertEqual(str(b.list_products()[0].price), "6.00")


class PreparePhoto(unittest.TestCase):
    def test_shrinks_and_makes_jpeg(self):
        with tempfile.TemporaryDirectory() as d:
            src = Path(d) / "big.png"
            Image.new("RGBA", (2400, 1200), (210, 58, 118, 128)).save(src)
            data = sync.prepare_photo(str(src))
            im = Image.open(BytesIO(data))
            self.assertEqual((im.format, im.size), ("JPEG", (900, 450)))

    def test_not_a_picture(self):
        with tempfile.TemporaryDirectory() as d:
            src = Path(d) / "notes.txt"
            src.write_text("hello")
            with self.assertRaises(ShopError):
                sync.prepare_photo(str(src))

    def test_needs_online_key_and_owner(self):
        with self.assertRaises(ShopError):
            sync.upload_photo("", "tok", "abc12345", "x.jpg")
        with self.assertRaises(ShopError):
            sync.upload_photo("k" * 64, None, "abc12345", "x.jpg")

    def test_upload_sends_jpeg_and_returns_url(self):
        sent = {}

        class Resp:
            def __enter__(self):
                return self

            def __exit__(self, *a):
                return False

            def read(self):
                return b'{"url": "https://x/storage/v1/object/public/product-images/u/1.jpg"}'

        def fake_open(req, timeout=0):
            sent.update(json.loads(req.data))
            sent["url"] = req.full_url
            return Resp()

        with tempfile.TemporaryDirectory() as d, mock.patch("urllib.request.urlopen", fake_open):
            src = Path(d) / "p.jpg"
            Image.new("RGB", (300, 200), "blue").save(src)
            url = sync.upload_photo("devkey", "owner-session", "abc12345", str(src))
        self.assertTrue(url.endswith("1.jpg"))
        self.assertEqual((sent["device_key"], sent["session"], sent["product_uid"], sent["content_type"]),
                         ("devkey", "owner-session", "abc12345", "image/jpeg"))
        self.assertNotIn("code", sent)
        self.assertTrue(sent["url"].endswith("/functions/v1/product-image"))


if __name__ == "__main__":
    unittest.main()
