"""Recalculate the round-five author budget using only the archived fixture."""
import csv
import json
from datetime import datetime
from pathlib import Path


ROOT = Path(__file__).resolve().parents[3]
FIXTURE = ROOT / "output/amp-r6/fixtures/round5"
REPORT = ROOT / "docs/development-plan/creative-leverage-r6/budget.json"


def table(name):
    with (FIXTURE / "meter" / f"{name}.csv").open(encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def total(rows, field):
    return sum(int(row[field]) for row in rows)


def author(session, requests, calls):
    # saved spans the run, including document calls. Its duration would double count.
    writes = [c for c in calls if c["name"] not in {"saved", "render"}]
    first = min(c["at"] for c in writes)
    before = [r for r in requests if r["usage_at"] < first]
    failures = [c for c in calls if c["name"] == "render" and c["ok"] == "False"]
    elapsed = datetime.fromisoformat(first) - datetime.fromisoformat(session["start_at"])
    return {
        "first_call_at": first,
        "before_first_call_seconds": elapsed.total_seconds(),
        "complete_seconds": float(session["complete_seconds"]),
        "before_first_call_requests": len(before),
        "requests": len(requests),
        "before_first_call_output_tokens": total(before, "output_tokens"),
        "before_first_call_reasoning_tokens": total(before, "reasoning_output_tokens"),
        "output_tokens": total(requests, "output_tokens"),
        "reasoning_output_tokens": total(requests, "reasoning_output_tokens"),
        "input_tokens": total(requests, "input_tokens"),
        "cached_input_tokens": total(requests, "cached_input_tokens"),
        "document_calls": len(writes),
        "document_ms": total(writes, "ms"),
        "failed_renders": len(failures),
        "failed_render_ms": total(failures, "ms"),
    }


def drawing(code, script, spans):
    path = FIXTURE / "evidence" / code / "source" / script
    data = path.read_bytes()
    lines = data.splitlines(keepends=True)
    return {
        "file": path.relative_to(FIXTURE).as_posix(),
        "bytes": len(data),
        "sections": [
            {"name": name, "lines": [start, end], "bytes": sum(map(len, lines[start-1:end]))}
            for name, start, end in spans
        ],
    }


def main():
    requests, calls = table("requests"), table("calls")
    authors = {}
    for session in table("usage"):
        code = session["code"]
        authors[code] = author(session, [r for r in requests if r["code"] == code],
                               [c for c in calls if c["code"] == code])
    totals = {key: round(sum(a[key] for a in authors.values()), 3)
              for key in next(iter(authors.values())) if key != "first_call_at"}
    result = {
        "fixture": FIXTURE.relative_to(ROOT).as_posix(),
        "totals": totals,
        "authors": authors,
        "scripts_at_first_call": [
            drawing("oak", "first-1.txt", [("drawing", 2, 226), ("moonMoth", 44, 190)]),
            drawing("bay", "first-2.txt", [("drawing", 2, 177), ("moth", 22, 115), ("tile", 164, 177)]),
        ],
    }
    REPORT.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
