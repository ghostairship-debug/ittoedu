"""Audit daily order flow, including unused capacity and late orders."""
from excel_audit import audit

inputs = {"B3": 8}
for row, day in enumerate([("周一", 12, 14), ("周二", 6, 17),
                           ("周三", 19, 10), ("周四", 8, 17)], 3):
    inputs.update({f"{col}{row}": value for col, value in zip("ACE", day)})


def solve(data):
    carry = data["B3"]
    orders = capacity = 0
    out = {}
    for row in range(3, 7):
        if row > 3:
            out[f"B{row}"] = carry
        new, limit = data[f"C{row}"], data[f"E{row}"]
        orders += new
        capacity += limit
        demand = new + carry
        balance = demand - limit
        carry = max(0, balance)
        out[f"D{row}"] = demand
        out[f"F{row}"] = demand - carry
        out[f"G{row}"] = max(0, -balance)
        out[f"H{row}"] = carry
    completed = data["B3"] + orders - carry
    out.update(B9=orders, E9=completed, B10=capacity - completed,
               E10="未清完" if carry else "已清完", G10=carry)
    return out


if __name__ == "__main__":
    scenarios = [
        ("开工前无欠单", {}, {"B3": 0}),
        ("期初多欠六个，穿过周二积压到周四", {}, {"B3": 14}),
        ("周一无新单", {}, {"C3": 0}),
        ("周二正好消化完新增订单", {}, {"C4": 11}),
        ("周三多一单，周二闲置产能不能抵", {}, {"C5": 20}),
        ("周四无订单", {}, {"C6": 0}),
        ("周一停工", {}, {"E3": 0}),
        ("周二富余产能增加，仍有周三晚到单", {"C5": 20}, {"E4": 100}),
        ("周三停工", {}, {"E5": 0}),
        ("周四产能少一个", {}, {"E6": 16}),
        ("所有订单和期初欠单均为零", {"C3": 0, "C4": 0, "C5": 0, "C6": 0}, {"B3": 0}),
        ("四天全停工", {"E3": 0, "E4": 0, "E5": 0}, {"E6": 0}),
    ]
    audit("EX", "四天排单", inputs, scenarios, solve, display_cells=("E10", "G10"))
