"""Check streak length by scanning backwards and first achievement by 3-day windows."""
from itertools import takewhile
from excel_audit import audit

inputs = {"B2": 10}
for day, minutes in enumerate([12, 15, 7, 10, 20, 15, 0, 11], 1):
    inputs[f"A{day+4}"] = f"12月{day}日"
    inputs[f"B{day+4}"] = minutes


def solve(data):
    met = [data[f"B{r}"] >= data["B2"] for r in range(5, 13)]
    streaks = [sum(takewhile(bool, reversed(met[:end]))) for end in range(1, 9)]
    first = next((f"12月{end}日" for end in range(3, 9) if all(met[end-3:end])), "未攒够")
    out = {"C14": sum(met), "C15": max(streaks), "C16": streaks[-1], "C17": first}
    for row, (hit, length) in enumerate(zip(met, streaks), 5):
        out[f"C{row}"] = "达标" if hit else "未达标"
        out[f"D{row}"] = length
    return out


if __name__ == "__main__":
    scenarios = [
        ("第一天零分钟", {}, {"B5": 0}),
        ("第二天只差一分钟", {}, {"B6": 9}),
        ("第三天刚好达标，接起两段", {}, {"B7": 10}),
        ("第四天差一分钟", {}, {"B8": 9}),
        ("第五天中断", {}, {"B9": 0}),
        ("第六天中断", {}, {"B10": 0}),
        ("第七天达标接到末日", {}, {"B11": 10}),
        ("最后一天未练", {}, {"B12": 0}),
        ("目标最低一分钟", {}, {"B2": 1}),
        ("目标提高到十一分钟", {}, {"B2": 11}),
        ("八天均未达标", {}, {"B2": 21}),
        ("到最后一天才连满三天", {"B9": 0}, {"B11": 10}),
        ("八天连满", {"B7": 10}, {"B11": 10}),
        ("有两段连满三天，仅报首次", {"B7": 10, "B8": 0}, {"B11": 10}),
    ]
    audit("JX", "晨练日志", inputs, scenarios, solve, display_cells=("C14", "C15", "C16", "C17"))
