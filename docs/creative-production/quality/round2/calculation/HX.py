"""Treat each worked minute as one slot; compare per-volunteer intersections."""
from excel_audit import audit


def clock(time):
    hour, minute = map(int, time.split(":"))
    return (60 * hour + minute) / 1440


inputs = {"B2": clock("10:30"), "D2": clock("11:45")}
for row, (name, start, end) in enumerate([
    ("小满", "09:45", "10:30"), ("阿竹", "10:15", "12:20"),
    ("秋禾", "10:40", "11:20"), ("冬青", "11:20", "12:00"),
    ("石榴", "11:45", "12:30"),
], 4):
    inputs.update({f"A{row}": name, f"B{row}": clock(start), f"C{row}": clock(end)})


def solve(data):
    def minutes(first, last):
        return set(range(round(data[first] * 1440), round(data[last] * 1440)))

    busy = minutes("B2", "D2")
    result = {"F2": len(busy)}
    for row in range(4, 9):
        shift = minutes(f"B{row}", f"C{row}")
        result[f"D{row}"] = len(shift)
        result[f"E{row}"] = len(shift & busy)
        result[f"F{row}"] = len(shift - busy)
        result[f"G{row}"] = busy <= shift
    for col in "DEFG":
        result[f"{col}9"] = sum(result[f"{col}{row}"] for row in range(4, 9))
    return result


def cases():
    return [
        ("小满签到提前一分钟", {}, {"B4": clock("09:44")}),
        ("小满多守忙时一分钟", {}, {"C4": clock("10:31")}),
        ("阿竹晚到一分钟", {}, {"B5": clock("10:31")}),
        ("阿竹恰好忙时结束签退", {}, {"C5": clock("11:45")}),
        ("秋禾提前至忙时开始", {}, {"B6": clock("10:30")}),
        ("秋禾延后至忙时结束", {}, {"C6": clock("11:45")}),
        ("冬青恰好从忙时开始守到结束后", {}, {"B7": clock("10:30")}),
        ("冬青签退提前至忙时结束前", {}, {"C7": clock("11:44")}),
        ("石榴提前一分钟进入忙时", {}, {"B8": clock("11:44")}),
        ("石榴延后签退但无忙时", {}, {"C8": clock("12:31")}),
        ("忙时仅一分钟", {}, {"D2": clock("10:31")}),
        ("忙时改为 10:30 至 12:20，结束与阿竹签退重合", {}, {"D2": clock("12:20")}),
        ("忙时改为 10:40 至 11:19，起点与秋禾签到重合",
         {"D2": clock("11:19")}, {"B2": clock("10:40")}),
        ("忙时改为 10:41 至 11:20，终点与秋禾签退重合",
         {"B2": clock("10:41")}, {"D2": clock("11:20")}),
        ("忙时恰好与秋禾整段值守相同",
         {"B2": clock("10:40")}, {"D2": clock("11:20")}),
        ("无人在岗", {"D2": clock("13:30")}, {"B2": clock("12:30")}),
    ]


if __name__ == "__main__":
    display = ("B2", "D2", "F2", "C5", "B6", "C6", "E5", "E6", "G5", "G6",
               "D9", "E9", "F9", "G9")
    audit("HX", "值守花名册", inputs, cases(), solve, display_cells=display)
