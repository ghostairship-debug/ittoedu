"""Archive the original-workbook runs; leave diagnostics in the working directory."""
import json
from pathlib import Path, PureWindowsPath

HERE = Path(__file__).resolve().parent
RAW = HERE.parents[4] / "output/q14/calc"
TASKS = ("AX", "BX0", "BX", "CX0", "CX", "DX", "EX", "FX", "GX0", "GX", "HX", "IX", "JX", "RX", "SX")


def archive(task):
    raw = json.loads((RAW / f"{task}.json").read_text(encoding="utf-8"))
    record = {"task": task, "source": PureWindowsPath(raw["source"]).name}
    for key in ("sheet", "excel", "read_only", "automatic", "inputs", "input_errors",
                "formulas", "non_formula_cells"):
        if key in raw:
            record[key] = raw[key]
    record["cases"] = []
    for case in raw["cases"]:
        item = {key: case[key] for key in ("name", "fixture", "change", "actual", "display")
                if case.get(key)}
        # Excel can return tiny floating-point deviations. Preserve these separately
        # from the business mismatches that were recorded at calculation time.
        item["expected_differences"] = {
            cell: expected for cell, expected in case["expected"].items()
            if expected != case["actual"][cell]
        }
        item["errors"] = list(case["errors"])
        record["cases"].append(item)
    destination = HERE / "evidence" / f"{task}.json"
    destination.parent.mkdir(exist_ok=True)
    destination.write_text(json.dumps(record, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    for task in TASKS:
        archive(task)
