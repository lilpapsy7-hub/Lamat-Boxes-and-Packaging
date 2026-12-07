import unittest
from datetime import date

from shopsales.db import period_range


class PeriodRangeTest(unittest.TestCase):
    def test_periods(self):
        today = date(2026, 12, 10)  # a Thursday
        self.assertEqual(period_range("Today", today), (today, today))
        self.assertEqual(period_range("Yesterday", today), (date(2026, 12, 9), date(2026, 12, 9)))
        self.assertEqual(period_range("This week", today), (date(2026, 12, 7), today))
        self.assertEqual(period_range("This month", today), (date(2026, 12, 1), today))

    def test_monday_and_first_of_month(self):
        monday = date(2026, 6, 1)
        self.assertEqual(period_range("This week", monday), (monday, monday))
        self.assertEqual(period_range("This month", monday), (monday, monday))
        self.assertEqual(period_range("Yesterday", monday), (date(2026, 5, 31), date(2026, 5, 31)))


if __name__ == "__main__":
    unittest.main()
