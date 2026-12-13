"""Evaluate the BX sheet using the same independent business results as AX."""
import sys

import AX
from excel_audit import audit

mapping = {"B2": "B10", "B3": "B11", "B4": "B12"}
for row in range(7, 11):
    mapping.update({f"{col}{row}": f"{col}{row-3}" for col in "ABCDE"})


def adapt(items):
    return {mapping[cell]: value for cell, value in items.items()}


def solve(data):
    reference = AX.solve({a: data[b] for a, b in mapping.items()})
    results = {"B15": reference["I11"], "B16": reference["K11"],
               "B17": reference["B13"], "B18": reference["B14"]}
    for row in range(7, 11):
        results.update({f"{b}{row-3}": reference[f"{a}{row}"]
                        for a, b in zip("GHIJK", "FGHIJ")})
    return results


if __name__ == "__main__":
    scenarios = [(name, adapt(fixture), adapt(change)) for name, fixture, change in AX.scenarios]
    task, folder = ("BX0", "first") if "--first" in sys.argv else ("BX", "acp")
    if "--rx" in sys.argv:
        task, folder = "RX", "acp"
    audit(task, "备货下单", adapt(AX.inputs), scenarios, solve, folder,
          display_cells=("B17", "B18"))
