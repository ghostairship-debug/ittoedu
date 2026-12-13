"""Check the new roster against the same exact minutes and scenarios as HX."""
import HX
from excel_audit import audit


def target(cell):
    row = int(cell[1:])
    return cell if row == 2 else f"{cell[0]}{row+2}"


def move(items):
    return {target(cell): value for cell, value in items.items()}


def solve(data):
    reference = HX.solve({cell: data[target(cell)] for cell in HX.inputs})
    for row in range(4, 9):
        ref = f"G{row}"
        reference[ref] = "是" if reference[ref] else "否"
    return move(reference)


if __name__ == "__main__":
    scenarios = [(name, move(fixture), move(change)) for name, fixture, change in HX.cases()]
    display = ("B2", "D2", "F2", "C7", "B8", "C8", "E7", "E8", "G7", "G8",
               "D11", "E11", "F11", "G11")
    audit("SX", "值守花名册", move(HX.inputs), scenarios, solve, display_cells=display)
