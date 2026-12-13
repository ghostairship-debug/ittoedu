"""Read an .xlsx in a private Excel process. Change memory only, discard on close."""
import json
import math
from pathlib import Path
import site

ROOT = Path(__file__).resolve().parents[5]
Q14 = ROOT / "output/q14"
site.addsitedir(str(ROOT / "output/q13/native/deps"))
import win32com.client


def compare(actual, expected):
    def equal(a, b):
        if isinstance(b, (float, int)) and isinstance(a, (float, int)):
            return math.isclose(a, b, abs_tol=1e-8, rel_tol=1e-12)
        return a == b

    return {
        cell: {"actual": actual[cell], "expected": target}
        for cell, target in expected.items() if not equal(actual[cell], target)
    }


def audit(task, sheet_name, inputs, scenarios, solve, folder="acp", display_cells=(), source=None,
          first_draft=False):
    if first_draft:
        source = Path(__file__).resolve().parents[1] / "metrics/runs" / f"{task}-first.xlsx"
        task += "0"
    if source is None:
        source, = (p for p in (Q14 / folder / task).glob("*.xlsx") if not p.name.startswith("~$"))
    destination = Q14 / "calc" / (task + ".json")
    destination.parent.mkdir(parents=True, exist_ok=True)
    report = {"task": task, "source": str(source.relative_to(ROOT)), "sheet": sheet_name,
              "cases": []}
    app = win32com.client.DispatchEx("Excel.Application")
    book = sheet = None
    try:
        app.Visible = False
        app.DisplayAlerts = False
        app.EnableEvents = False
        app.AutomationSecurity = 3
        book = app.Workbooks.Open(str(source), UpdateLinks=0, ReadOnly=True,
                                  AddToMru=False, IgnoreReadOnlyRecommended=True)
        sheet = book.Worksheets(sheet_name)
        report.update(excel=app.Version, read_only=book.ReadOnly, automatic=app.Calculation == -4105)
        app.CalculateFullRebuild()
        initial = {cell: sheet.Range(cell).Value2 for cell in inputs}
        report["inputs"] = initial
        report["input_errors"] = compare(initial, inputs)
        report["formulas"] = {cell: sheet.Range(cell).Formula for cell in solve(inputs)}
        report["non_formula_cells"] = [cell for cell in solve(inputs) if not sheet.Range(cell).HasFormula]
        changed = set()
        for name, fixture, change in [("原题", {}, {}), *scenarios]:
            # Some conditions need a prepared state, e.g. a non-free order to test a fee.
            for cell in changed:
                sheet.Range(cell).Value2 = initial[cell]
            for cell, value in fixture.items():
                sheet.Range(cell).Value2 = value
            if fixture:
                app.CalculateFull()
            for cell, value in change.items():
                sheet.Range(cell).Value2 = value
            changed = set(fixture) | set(change)
            if changed:
                app.CalculateFull()
            expected = solve(inputs | fixture | change)
            actual = {cell: sheet.Range(cell).Value2 for cell in expected}
            display = {cell: sheet.Range(cell).Text for cell in display_cells}
            errors = compare(actual, expected)
            report["cases"].append({"name": name, "fixture": fixture, "change": change,
                                    "expected": expected, "actual": actual, "errors": errors,
                                    "display": display})
            print(name, errors or "OK")
    finally:
        sheet = None
        try:
            if book is not None:
                book.Close(SaveChanges=False)
        finally:
            book = None
            app.Quit()
    destination.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(destination)
