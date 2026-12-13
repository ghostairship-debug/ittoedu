"""Compute each vendor's invoice in whole cents with decimal round-half-up."""
from decimal import Decimal, ROUND_HALF_UP
from excel_audit import audit

inputs = {"B2": 0.1, "D2": 5, "F2": 30}
for row, vendor in enumerate([
    ("积木屋", 120, 120), ("小火车", 28, 25), ("布熊", 45, 19),
    ("陀螺", 150, 24), ("拼图", 450, 30),
], 6):
    inputs.update({f"{col}{row}": value for col, value in zip("ABC", vendor)})


def cents(amount):
    return int(Decimal(str(amount)) * 100)


def solve(data):
    rate = Decimal(str(data["B2"]))
    bottom, top = cents(data["D2"]), cents(data["F2"])
    totals = [0] * 5
    out = {}
    for row in range(6, 11):
        sold, returned = (cents(data[f"{col}{row}"]) for col in "BC")
        net = sold - returned
        rounded = int((rate * net).quantize(Decimal(1), rounding=ROUND_HALF_UP))
        fee = min(net, top, max(bottom, rounded))
        figures = [sold, returned, net, fee, net - fee]
        totals = [total + value for total, value in zip(totals, figures)]
        out.update({f"{col}{row}": value / 100 for col, value in zip("DEF", figures[2:])})
    out.update({f"{col}11": value / 100 for col, value in zip("BCDEF", totals)})
    return out


if __name__ == "__main__":
    scenarios = [
        ("退款后只剩一分", {}, {"B6": 120.01}),
        ("取消退款", {}, {"C6": 0}),
        ("净额刚好达到最低收费", {}, {"B7": 30}),
        ("净额比最低收费多一分", {}, {"C7": 22.99}),
        ("按比例刚好收五元", {}, {"B8": 69}),
        ("按比例不足半分舍去", {}, {"B8": 69.04}),
        ("按比例刚好半分进一", {}, {"B8": 69.05}),
        ("布熊全退", {}, {"C8": 45}),
        ("两摊分别按半分进一", {"B8": 69.05}, {"B9": 74.05}),
        ("修改退款后恰好半分", {}, {"C9": 99.95}),
        ("比例收费刚好封顶", {}, {"B10": 330}),
        ("比封顶少一分", {}, {"C10": 150.06}),
        ("大额退款后恰好半分", {}, {"C10": 399.85}),
        ("费率改为 12.5%", {}, {"B2": 0.125}),
        ("最低收费调到 1.2 元", {}, {"D2": 1.2}),
        ("最高收费调到 10.25 元", {}, {"F2": 10.25}),
        ("五摊全部退款", {"C7": 28, "C8": 45, "C9": 150}, {"C10": 450}),
    ]
    audit("FX", "寄卖结账", inputs, scenarios, solve,
          display_cells=("E6", "E7", "E8", "E9", "E10", "E11", "F11"))
