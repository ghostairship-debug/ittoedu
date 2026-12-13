"""Check whole kits and next-kit shortages using the inventory left after packing."""
from excel_audit import audit

inputs = {}
for row, material in enumerate([
    ("长竹条", "根", 15, 2), ("面纸", "张", 10, 1),
    ("尾带", "段", 22, 3), ("贴花", "枚", 33, 4),
], 6):
    inputs.update({f"{col}{row}": value for col, value in zip("ABCD", material)})


def solve(data):
    rows = range(6, 10)
    capacity = {r: data[f"C{r}"] // data[f"D{r}"] for r in rows}
    kits = min(capacity.values())
    out = {"B2": kits}
    for r in rows:
        per = data[f"D{r}"]
        used = kits * per
        remaining = data[f"C{r}"] - used
        shortage = max(0, per - remaining)
        label = "卡住下一套" if shortage else "够用"
        values = [capacity[r], used, remaining, shortage, label]
        out.update({f"{col}{r}": value for col, value in zip("EFGHI", values)})
    return out


if __name__ == "__main__":
    scenarios = [
        ("只补足长竹条", {}, {"C6": 16}),
        ("面纸为零", {}, {"C7": 0}),
        ("尾带差一段才够首套", {}, {"C8": 2}),
        ("贴花只够七套，三样同时卡住", {}, {"C9": 28}),
        ("长竹条每套用一根", {}, {"D6": 1}),
        ("面纸每套用两张", {}, {"D7": 2}),
        ("尾带用量超过现有数", {}, {"D8": 23}),
        ("贴花每套用五枚", {}, {"D9": 5}),
        ("同时补足原题缺口，配八套", {"C6": 16}, {"C8": 24}),
        ("四样材料全都恰好够七套", {"C6": 14, "C7": 7, "C8": 21}, {"C9": 28}),
        ("四样全为零", {"C6": 0, "C7": 0, "C8": 0}, {"C9": 0}),
    ]
    audit("IX", "配料单", inputs, scenarios, solve, display_cells=("B2", "I6", "I7", "I8", "I9"))
