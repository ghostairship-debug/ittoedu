"""Q17 author costs. Run python output/q17/meter/usage.py to refresh the tables.

UTC start/end are the first turn_context and task_complete. Count model responses
with reported usage, not tool calls or turn_context records. The last per-turn
usage is cumulative. Input includes cache hits, output includes reasoning.
Incomplete turns retain observed usage and elapsed time through the last event.

first_at/final_at and screenshot times refer to the files left on disk.
first_call_at is the earliest recorded document call, including failed attempts.
first_run_at is the earliest run start available in a saved record. first_save_at
is that type of record's earliest end, after save and shutdown. first_render_ok_at
is the first successful render end. calls_ms_sum is a raw Q16-compatible sum
including overlap. saved.ms contains the document calls. Never add these costs
to author elapsed time or tool time.
"""

import argparse
import csv
import json
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path

OUT = Path(__file__).resolve().parent
RUNS = OUT.parent / "runs"
SESSIONS = Path.home() / ".codex/sessions/2026/12"
PARENT = "01a26e53-1346-7ea2-bdf4-bc6e8d7c0b4c"
CODES = ("oak", "shale", "bay", "flint")
TOKENS = ("input_tokens", "cached_input_tokens", "output_tokens", "reasoning_output_tokens",
          "total_tokens", "uncached_input_tokens", "uncached_input_plus_output_tokens")
EVENTS = re.compile(rb'"type":\s*"(turn_context|token_usage_record|token_count|task_complete|turn_aborted|(?:custom_tool|function)_call(?:_output)?)"')
TOOL_META = re.compile(rb'"(name|call_id)":\s*"([^"]+)"')


def stamp(s):
    return datetime.fromisoformat(s.replace("Z", "+00:00")).astimezone(timezone.utc)


def iso(t):
    return t.isoformat(timespec="milliseconds").replace("+00:00", "Z") if t else None


def seconds(a, b):
    return round((b - a).total_seconds(), 3) if a and b else None


def measures(v):
    result = {k: v[k] for k in TOKENS[:5]}
    result["uncached_input_tokens"] = v["input_tokens"] - v["cached_input_tokens"]
    result["uncached_input_plus_output_tokens"] = result["uncached_input_tokens"] + v["output_tokens"]
    return result


def sessions(codes):
    """Read only session headers for discovery. No task text or tool payloads."""
    matches = {}
    for day in ("13", "14"):
        for path in (SESSIONS / day).glob("rollout-*.jsonl"):
            with path.open("rb") as stream:
                header = stream.readline()
            if PARENT.encode() not in header or not header.endswith(b"\n"):
                continue
            meta = json.loads(header)["payload"]
            if meta.get("parent_thread_id") != PARENT:
                continue
            agent = meta.get("agent_path") or ""
            code = agent.removeprefix("/root/")
            if code not in codes or agent != "/root/" + code:
                continue
            if code in matches:
                raise SystemExit(f"{code} 对应多个作者会话")
            matches[code] = path, meta["id"]
    return matches


def first_turn(path, sid):
    contexts, requests, tools, pending, notes = [], [], [], {}, []
    snapshot = duration = last = None
    status = "incomplete"
    with path.open("rb") as stream:
        for line in stream:
            match = EVENTS.search(line[:180])
            if not match or not line.endswith(b"\n"):
                continue
            kind = match[1].decode()
            t = stamp(re.search(rb'"timestamp":\s*"([^"]+)"', line[:100])[1].decode())
            if kind.endswith(("_call", "_output")):
                # Function calls can place call_id after the encoded arguments.
                p = {k.decode(): v.decode() for k, v in TOOL_META.findall(line)}
            elif kind in ("task_complete", "turn_aborted"):
                # Do not extract the agent's final message.
                p = {}
                for key in ("turn_id", "duration_ms"):
                    field = re.search(rb'"' + key.encode() + rb'":\s*("[^"]*"|\d+)', line)
                    if field:
                        p[key] = json.loads(field[1])
            else:
                p = json.loads(line)["payload"]
            if kind == "turn_context":
                if contexts and p["turn_id"] != contexts[0][1]:
                    break
                contexts.append((t, p["turn_id"], p["model"], p.get("effort")))
                last = t
                continue
            if not contexts:
                continue
            turn = contexts[0][1]
            if kind == "token_usage_record":
                if p["thread_id"] != sid or p["turn_id"] != turn:
                    continue
                requests.append((t, p["usage"], p["turn_token_usage"]))
            elif kind.endswith("_call"):
                pending[p["call_id"]] = (t, p["name"])
            elif kind.endswith("_output"):
                call = pending.pop(p["call_id"], None)
                if call:
                    tools.append((call[0], t, call[1]))
            elif kind == "token_count" and p.get("info"):
                snapshot = p["info"].get("total_token_usage")
            elif kind in ("task_complete", "turn_aborted") and p.get("turn_id", turn) == turn:
                status = "completed" if kind == "task_complete" else "aborted"
                duration, last = p.get("duration_ms"), t
                break
            last = t
    if snapshot and requests and measures(snapshot) != measures(requests[-1][2]):
        notes.append("会话累计与首轮累计不同，采用首轮累计")
    if status != "completed":
        notes.append("首轮未完成，仅计已记录成本")
    if not requests:
        notes.append("未见逐请求用量" + ("，采用会话累计" if snapshot else ""))
    if pending:
        notes.append(f"{len(pending)} 次工具调用未记录返回时间，仅计已返回的工具耗时")
        tools.extend((start, None, name) for start, name in pending.values())
    return contexts, requests, sorted(tools, key=lambda x: x[0]), last, duration, notes, status, snapshot


def tool_seconds(tools, left, right):
    """Measure the union of call-to-result intervals, clipped to the phase."""
    elapsed = 0.0
    for start, end, _ in tools:
        if not end:
            continue
        a, b = max(start, left), min(end, right)
        if a < b:
            elapsed += (b - a).total_seconds()
            left = b
    return round(elapsed, 3)


def read_calls(code, folder, start, limit, notes):
    calls = []
    log = folder / "calls.jsonl"
    if not log.is_file():
        notes.append("未见 calls.jsonl")
        return calls
    with log.open(encoding="utf-8-sig") as stream:
        for line in stream:
            if not line.strip():
                continue
            # lab.cjs writes the timing fields before the document operation.
            head, sep, _ = line.partition(',"input":')
            try:
                obj = json.loads(head + "}" if sep else line)
            except json.JSONDecodeError:
                notes.append("一条调用记录不完整，未计入")
                continue
            at = stamp(obj["at"])
            if start <= at <= limit:
                end = at + timedelta(milliseconds=obj["ms"])
                calls.append({"code": code, "stage": obj["stage"], "v": obj["v"],
                              "at": iso(at), "end_at": iso(end), "name": obj["name"],
                              "ms": obj["ms"], "ok": obj.get("ok")})
    return calls


def author(code, path, sid):
    contexts, requests, tools, end, duration, notes, status, snapshot = first_turn(path, sid)
    if not contexts:
        return None
    start = contexts[0][0]
    settings = list(dict.fromkeys((m, e) for _, _, m, e in contexts))
    folder = RUNS / code
    limit = datetime.now(timezone.utc) if status == "incomplete" else end
    calls = read_calls(code, folder, start, limit, notes)
    operations = [c for c in calls if c["name"] not in ("saved", "render")]
    saves = [c for c in calls if c["name"] == "saved"]
    renders = [c for c in calls if c["name"] == "render"]
    failed = [c for c in renders if c["ok"] is False]
    usage = requests[-1][2] if requests else snapshot
    row = {
        "code": code, "thread_id": sid, "parent_thread_id": PARENT,
        "model": " → ".join(m for m, _ in settings),
        "effort": " → ".join(e or "?" for _, e in settings),
        "status": status, "start_at": iso(start), "task_duration_ms": duration,
        "requests": len(requests), "usage_at": iso(requests[-1][0]) if requests else None,
        **(measures(usage) if usage else dict.fromkeys(TOKENS)),
        "tools": len(tools), "calls": len(calls), "calls_ms_sum": sum(c["ms"] for c in calls),
        "document_calls": len(operations), "document_ms": sum(c["ms"] for c in operations),
        "saves": len(saves), "renders": len(renders), "render_ms": sum(c["ms"] for c in renders),
        "failed_renders": len(failed), "failed_render_ms": sum(c["ms"] for c in failed),
    }
    milestones = []
    for key, items, when in [
        ("first_call", operations, "at"), ("first_run", saves, "at"), ("first_save", saves, "end_at"),
        ("first_render_ok", [c for c in renders if c["ok"] is True], "end_at"),
    ]:
        t = min((stamp(c[when]) for c in items), default=None)
        row[key + "_at"] = iso(t)
        row[key + "_seconds"] = seconds(start, t)
        if t and t <= limit:
            milestones.append((t, key))

    for stage in ("first", "final"):
        attempted = stage == "first" or any(c["stage"] == stage for c in calls)
        for suffix, filename in [("", f"{stage}.glx"), ("_page", f"{stage}/page.png"),
                                 ("_after", f"{stage}/after.png")]:
            target = folder / filename
            t = None
            if target.is_file():
                t = datetime.fromtimestamp(target.stat().st_mtime, timezone.utc)
                if start <= t <= limit:
                    milestones.append((t, filename))
                else:
                    notes.append(f"{filename} 修改时间在首轮之外")
                    t = None
            elif attempted:
                notes.append(f"未见 {filename}")
            row[stage + suffix + "_at"] = iso(t)
            row[stage + suffix + "_seconds"] = seconds(start, t)

    if status == "incomplete":
        end = max([end] + [t for t, _ in milestones] + [stamp(c["end_at"]) for c in calls])
    completed = end if status == "completed" else None
    row.update(completed_at=iso(completed), complete_seconds=seconds(start, completed),
               observed_at=iso(end), observed_seconds=seconds(start, end),
               tool_seconds=tool_seconds(tools, start, end), notes="，".join(notes))
    phases, previous = [], start
    terminal = {"completed": "task_complete", "aborted": "turn_aborted", "incomplete": "last_observed"}
    for t, name in sorted(milestones) + [(end, terminal[status])]:
        phases.append({"code": code, "until": name, "start_at": iso(previous), "end_at": iso(t),
                       "seconds": seconds(previous, t), "tool_seconds": tool_seconds(tools, previous, t)})
        previous = t

    per_request = [{"code": code, "request": i, "usage_at": iso(t), **measures(usage),
                    "total_so_far": cumulative["total_tokens"]}
                   for i, (t, usage, cumulative) in enumerate(requests, 1)]
    per_tool = [{"code": code, "tool": name, "start_at": iso(a), "end_at": iso(b),
                 "seconds": seconds(a, b)} for a, b, name in tools]
    return row, per_request, per_tool, phases, calls


def write_csv(name, rows, fields=None):
    with (OUT / name).open("w", encoding="utf-8-sig", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=fields or list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)


def totals_for(codes, rows):
    return {
        "completed": [r["code"] for r in rows if r["status"] == "completed"],
        "unfinished": [r["code"] for r in rows if r["status"] != "completed"],
        "not_observed": [code for code in codes if not any(r["code"] == code for r in rows)],
        "missing_usage": [r["code"] for r in rows if r["total_tokens"] is None],
        "batch_elapsed_seconds": seconds(min(stamp(r["start_at"]) for r in rows),
                                         max(stamp(r["observed_at"]) for r in rows)),
        "sum_author_seconds": round(sum(r["observed_seconds"] for r in rows), 3),
        "sum_tool_seconds": round(sum(r["tool_seconds"] for r in rows), 3),
        **{k: sum(r[k] for r in rows if r[k] is not None)
           for k in ("requests", "tools", *TOKENS, "document_calls", "document_ms", "saves",
                     "renders", "render_ms", "failed_renders", "failed_render_ms")},
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--codes", nargs="+", choices=CODES, default=CODES,
                        help="Only report these authors. Each run replaces the output tables.")
    codes = list(dict.fromkeys(parser.parse_args().codes))
    matches = sessions(codes)
    results = [author(code, *matches[code]) for code in codes if code in matches]
    results = [r for r in results if r]
    if not results:
        raise SystemExit("未见已开始的作者首轮")
    rows = [r[0] for r in results]
    totals = totals_for(codes, rows)
    if totals["not_observed"]:
        print("未见已开始的首轮", ", ".join(totals["not_observed"]))
    for name, obj in [("usage.json", rows), ("totals.json", totals)]:
        (OUT / name).write_text(json.dumps(obj, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    write_csv("usage.csv", rows)
    for index, (name, fields) in enumerate([
        ("requests.csv", ["code", "request", "usage_at", *TOKENS, "total_so_far"]),
        ("tools.csv", ["code", "tool", "start_at", "end_at", "seconds"]),
        ("phases.csv", None),
        ("calls.csv", ["code", "stage", "v", "at", "end_at", "name", "ms", "ok"]),
    ], 1):
        write_csv(name, [item for result in results for item in result[index]], fields)
    for row in rows:
        print(row["code"], row["model"], row["effort"], row["status"], row["observed_seconds"],
              row["requests"], row["total_tokens"], row["notes"])


if __name__ == "__main__":
    main()
