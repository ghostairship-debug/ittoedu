"""Test the live scoreboard by sorting the top two scores and counting higher teams."""
from excel_audit import audit

inputs = {}
for row, team in enumerate([
    ("青柠队", 10, 9, 6),
    ("山竹队", 9, 9, 0),
    ("桃子队", 8, 7, 10),
    ("栗子队", 9, 8, 8),
], 6):
    inputs.update({f"{col}{row}": value for col, value in zip("ABCD", team)})


def solve(data):
    points = {}
    for row in range(6, 10):
        scores = [data[f"{col}{row}"] for col in "BCD"]
        points[row] = sum(sorted(scores)[-2:])
    results = {"G10": 0}
    for row, score in points.items():
        rank = 1 + sum(other > score for other in points.values())
        results[f"E{row}"] = score
        results[f"F{row}"] = rank
        results[f"G{row}"] = "晋级" if rank <= 2 else "止步"
        results["G10"] += int(rank <= 2)
    return results


if __name__ == "__main__":
    edits = {"B6": 0, "C6": 8, "D6": 10, "B7": 10, "C7": 0, "D7": 9,
             "B8": 9, "C8": 10, "D8": 0, "B9": 8, "C9": 9, "D9": 10}
    scenarios = [(f"{cell} 改为 {value}", {}, {cell: value}) for cell, value in edits.items()]
    for value in (0, 10):
        fixture = {cell: value for cell in edits if cell != "D9"}
        scenarios.append((f"全部 {value} 分", fixture, {"D9": value}))
    display = tuple(f"{col}{row}" for row in range(6, 10) for col in "FG") + ("G10",)
    audit("DX", "现场榜单", inputs, scenarios, solve, display_cells=display)
