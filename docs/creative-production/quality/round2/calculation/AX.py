"""Recalculate AX using independent per-group inventory accounting."""
from decimal import Decimal
from math import ceil

from excel_audit import audit

inputs = {"B2": 0.1, "B3": 250, "B4": 16}
for row, group in enumerate([
    ("亲子组", 47, 12, 10, 18),
    ("短程组", 80, 14, 12, 21),
    ("长程组", 31, 38, 10, 22),
    ("接力组", 20, 2, 10, 25),
], 7):
    inputs.update({f"{col}{row}": value for col, value in zip("ABCDE", group)})


def solve(data):
    out = {}
    for row in range(7, 11):
        people, stock, size, price = (data[f"{col}{row}"] for col in "BCDE")
        spares = ceil(people * Decimal(str(data["B2"])))
        need = people + spares
        lack = max(need - stock, 0)
        packs = (lack + size - 1) // size
        remain = stock + packs * size - need
        values = [spares, need, lack, packs, remain, packs * price]
        out.update({f"{col}{row}": value for col, value in zip("FGHIJK", values)})
    for col in "FGHIJK":
        out[f"{col}11"] = sum(out[f"{col}{row}"] for row in range(7, 11))
    out["B13"] = data["B4"] if out["I11"] and out["K11"] < data["B3"] else 0
    out["B14"] = out["K11"] + out["B13"]
    return out


scenarios = [
    ("报名人数多一人导致多买一包", {}, {"B7": 48}),
    ("库存有余转缺一张", {}, {"B9": 35}),
    ("库存恰好够用", {}, {"C9": 35}),
    ("库存多于需求", {}, {"C8": 95}),
    ("每包规格改至恰好整除", {}, {"D8": 37}),
    ("包价调至货款恰好满额", {}, {"E7": 13.25}),
    ("包价调至货款低于门槛", {}, {"E8": 18}),
    ("备用比例改为零", {}, {"B2": 0}),
    ("备用比例改为八分之一", {}, {"B2": 0.125}),
    ("门槛调高至超过原货款", {}, {"B3": 270}),
    ("未包邮订单改运费", {"B3": 270}, {"B4": 9.5}),
    ("最后一组库存补足后无采购", {"C7": 52, "C8": 88}, {"C10": 22}),
]

if __name__ == "__main__":
    audit("AX", "备货计算", inputs, scenarios, solve)
