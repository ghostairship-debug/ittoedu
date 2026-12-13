"""Test Excel's own time parser for the matching 12:20 endpoint."""
from excel_audit import Q14, audit
from HX import inputs, clock, solve


def inspect(data):
    normalized = {cell: clock(value) if isinstance(value, str) and ":" in value else value
                  for cell, value in data.items()}
    expected = solve(normalized)
    return {cell: (normalized | expected)[cell] for cell in fields}


if __name__ == "__main__":
    fields = ("D2", "C5", "F2", "E5", "G5", "G9")
    scenarios = [
        ("输入忙时终点", {}, {"D2": "12:20"}),
        ("再用同样时间重新输入阿竹签退", {"D2": "12:20"}, {"C5": "12:20"}),
    ]
    audit("HX-entry", "值守花名册", inputs, scenarios, inspect, display_cells=fields,
          source=Q14 / "acp/HX/花市志愿者值守表.xlsx")
