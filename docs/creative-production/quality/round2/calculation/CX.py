"""Check both crossover points and each rate boundary using half-yuan integers."""
import sys

from excel_audit import audit

inputs = {
    "B2": 155, "C12": 150, "B13": 130,
    "B23": "前 90 分钟 2 元/分钟；接下来的 90 分钟 1 元/分钟；之后 0.5 元/分钟",
    "B24": "每月 150 元，含 130 分钟；超出部分 1 元/分钟。无论是否使用均收基础费。",
}


def solve(data):
    minutes = data["B2"]
    if minutes <= 90:
        tiers = (minutes, 0, 0)
    elif minutes <= 180:
        tiers = (90, minutes - 90, 0)
    else:
        tiers = (90, 90, minutes - 180)
    charges = [time * rate for time, rate in zip(tiers, (4, 2, 1))]
    hourly = sum(charges)
    extra = minutes - 130 if minutes > 130 else 0
    card = 300 + 2 * extra
    result = "一样贵" if hourly == card else "散租更省" if hourly < card else "月卡更省"
    return {
        "B6": tiers[0], "B7": tiers[1], "B8": tiers[2],
        "C6": charges[0] / 2, "C7": charges[1] / 2, "C8": charges[2] / 2,
        "C9": hourly / 2, "B14": extra, "C14": extra, "C15": card / 2,
        "B18": hourly / 2, "B19": card / 2, "B20": abs(hourly - card) / 2, "D20": result,
    }


if __name__ == "__main__":
    minutes = [0, 1, 74, 75, 76, 89, 90, 91, 129, 130, 131, 179, 180, 181, 319, 320, 321]
    scenarios = [(f"{m} 分钟", {}, {"B2": m}) for m in minutes]
    audit("CX", "月卡对比", inputs, scenarios, solve,
          display_cells=("C8", "C9", "C15", "B18", "B19", "B20", "D20"),
          first_draft="--first" in sys.argv)
