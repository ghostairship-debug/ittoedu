"""Count complete passenger groups and the final partial group with one teacher per bus."""
import sys

from excel_audit import audit

inputs = {"B3": 20, "D3": 1}
for row, (name, count) in enumerate([("一班", 32), ("二班", 18), ("三班", 0), ("四班", 37)], 7):
    inputs[f"A{row}"] = name
    inputs[f"B{row}"] = count


def solve(data):
    seats = data["B3"] - 1

    def trip(children):
        complete, extra = divmod(children, seats)
        buses = complete + int(extra > 0)
        return buses, seats - extra if extra else 0

    out = {"F3": seats}
    total = separate = free = 0
    for row in range(7, 11):
        children = data[f"B{row}"]
        buses, empty = trip(children)
        total += children
        separate += buses
        free += empty
        out.update({f"C{row}": seats, f"D{row}": buses, f"E{row}": buses, f"F{row}": empty})
    mixed, unused = trip(total)
    out.update(B11=total, D11=separate, E11=separate, F11=free,
               B15=total, C15=seats, D15=mixed, E15=mixed, F15=unused, B18=separate - mixed)
    return out


if __name__ == "__main__":
    scenarios = [
        ("一班 19 人坐满一辆", {}, {"B7": 19}),
        ("一班 20 人需再开一辆", {}, {"B7": 20}),
        ("二班人数改为 1", {}, {"B8": 1}),
        ("三班新报 1 人", {}, {"B9": 1}),
        ("三班新报 8 人，混坐恰好坐满", {}, {"B9": 8}),
        ("三班新报 9 人，混坐也要加车", {}, {"B9": 9}),
        ("四班全部取消", {}, {"B10": 0}),
        ("车型最小 2 座", {}, {"B3": 2}),
        ("88 座恰好混坐一辆", {}, {"B3": 88}),
        ("四班各 1 人", {"B7": 1, "B8": 1, "B9": 1}, {"B10": 1}),
        ("全年级无人参加", {"B7": 0, "B8": 0}, {"B10": 0}),
    ]
    audit("GX", "出发清单", inputs, scenarios, solve,
          display_cells=("D11", "D15", "E15", "F15", "B18", "C18"),
          first_draft="--first" in sys.argv)
