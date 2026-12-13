"""Q16 author costs. Run python output/q16/meter/usage.py after the four first turns.

UTC start/end are the first turn_context and task_complete. Count model responses
with reported usage, not tool calls or turn_context records. The last per-turn
usage is cumulative. Input includes cache hits, output includes reasoning.
"""

import argparse
import csv
import json
import re
from datetime import datetime, timezone
from pathlib import Path

OUT = Path(__file__).resolve().parent
RUNS = OUT.parent / "runs"
SESSIONS = Path.home() / ".codex/sessions/2026/12"
PARENT = "01a26e53-1346-7ea2-bdf4-bc6e8d7c0b4c"
CODES = ("quartz", "reed", "cobalt", "wheat")
TOKENS = ("input_tokens", "cached_input_tokens", "output_tokens", "reasoning_output_tokens",
          "total_tokens", "uncached_input_tokens", "uncached_input_plus_output_tokens")
EVENTS = re.compile(rb'"type":\s*"(?:turn_context|token_usage_record|token_count|task_complete|(?:custom_tool|function)_call(?:_output)?)"')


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
            if not re.fullmatch(r"/root/[^/]+", agent):
                continue
            code = re.split("[/_-]", agent)[-1]
            if code not in codes:
                continue
            if code in matches:
                raise SystemExit(f"{code} 对应多个作者会话")
            matches[code] = path, meta["id"]
    missing = set(codes) - matches.keys()
    if missing:
        raise SystemExit("未找到作者会话 " + ", ".join(sorted(missing)))
    return matches


def first_turn(path, sid):
    contexts, requests, tools, pending = [], [], [], {}
    snapshot = None
    with path.open("rb") as stream:
        for line in stream:
            if not EVENTS.search(line[:180]) or not line.endswith(b"\n"):
                continue
            item = json.loads(line)
            kind, p, t = item["type"], item["payload"], stamp(item["timestamp"])
            if kind == "turn_context":
                contexts.append((t, p["turn_id"], p["model"], p.get("effort")))
                continue
            if not contexts:
                continue
            turn = contexts[0][1]
            if kind == "token_usage_record" and p["thread_id"] == sid and p["turn_id"] == turn:
                requests.append((t, p["usage"], p["turn_token_usage"]))
            elif kind == "response_item":
                event = p["type"]
                if event in ("custom_tool_call", "function_call"):
                    pending[p["call_id"]] = (t, p["name"])
                elif event in ("custom_tool_call_output", "function_call_output"):
                    call = pending.pop(p["call_id"], None)
                    if call:
                        tools.append((call[0], t, call[1]))
            elif kind == "event_msg":
                if p["type"] == "token_count" and p.get("info"):
                    snapshot = p["info"].get("total_token_usage")
                elif p["type"] == "task_complete":
                    if p.get("turn_id") != turn or not requests:
                        raise SystemExit(f"{sid} 首轮缺少匹配的完成标识或用量记录")
                    notes = []
                    if snapshot and measures(snapshot) != measures(requests[-1][2]):
                        notes.append("会话累计与首轮累计不同，采用首轮累计")
                    if pending:
                        notes.append(f"{len(pending)} 次工具调用未记录返回时间")
                    return contexts, requests, sorted(tools), t, p.get("duration_ms"), notes
    raise SystemExit(f"{sid} 未见首轮完成记录")


def tool_seconds(tools, left, right):
    """Measure the union of call-to-result intervals, clipped to the phase."""
    elapsed = 0.0
    for start, end, _ in tools:
        a, b = max(start, left), min(end, right)
        if a < b:
            elapsed += (b - a).total_seconds()
            left = b
    return round(elapsed, 3)


def author(code, path, sid):
    contexts, requests, tools, end, duration, notes = first_turn(path, sid)
    start = contexts[0][0]
    settings = list(dict.fromkeys((m, e) for _, _, m, e in contexts))
    row = {
        "code": code, "thread_id": sid, "parent_thread_id": PARENT,
        "model": " → ".join(m for m, _ in settings),
        "effort": " → ".join(e or "?" for _, e in settings),
        "start_at": iso(start), "completed_at": iso(end),
        "complete_seconds": seconds(start, end), "task_duration_ms": duration,
        "requests": len(requests), "usage_at": iso(requests[-1][0]), **measures(requests[-1][2]),
        "tools": len(tools), "tool_seconds": tool_seconds(tools, start, end),
    }
    folder = RUNS / code
    milestones = []
    for stage in ("first", "final"):
        for suffix, filename in [("", f"{stage}.glx"), ("_page", f"{stage}/page.png"),
                                 ("_after", f"{stage}/after.png")]:
            target = folder / filename
            t = None
            if target.is_file():
                t = datetime.fromtimestamp(target.stat().st_mtime, timezone.utc)
                if start <= t <= end:
                    milestones.append((t, filename))
                else:
                    notes.append(f"{filename} 修改时间在首轮之外")
                    t = None
            else:
                notes.append(f"未见 {filename}")
            row[stage + suffix + "_at"] = iso(t)
            row[stage + suffix + "_seconds"] = seconds(start, t)

    phases, previous = [], start
    for t, name in sorted(milestones) + [(end, "task_complete")]:
        phases.append({"code": code, "until": name, "start_at": iso(previous), "end_at": iso(t),
                       "seconds": seconds(previous, t), "tool_seconds": tool_seconds(tools, previous, t)})
        previous = t

    calls = []
    log = folder / "calls.jsonl"
    if log.is_file():
        with log.open(encoding="utf-8-sig") as stream:
            for line in stream:
                if not line.strip():
                    continue
                obj = json.loads(line)
                at = stamp(obj["at"])
                if start <= at <= end:
                    calls.append({"code": code, "at": iso(at), "name": obj["name"], "ms": obj["ms"]})
    else:
        notes.append("未见 calls.jsonl")
    row["calls"] = len(calls) if log.is_file() else None
    row["calls_ms_sum"] = round(sum(c["ms"] for c in calls), 3) if log.is_file() else None
    row["notes"] = "，".join(notes)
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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--codes", nargs="+", choices=CODES, default=CODES,
                        help="Only report these authors. Each run replaces the output tables.")
    codes = list(dict.fromkeys(parser.parse_args().codes))
    matches = sessions(codes)
    results = [author(code, *matches[code]) for code in codes]
    rows = [r[0] for r in results]
    totals = {"completed": codes,
              "batch_elapsed_seconds": seconds(min(stamp(r["start_at"]) for r in rows),
                                               max(stamp(r["completed_at"]) for r in rows)),
              "sum_author_seconds": round(sum(r["complete_seconds"] for r in rows), 3),
              "sum_tool_seconds": round(sum(r["tool_seconds"] for r in rows), 3),
              **{k: sum(r[k] for r in rows) for k in ("requests", "tools", *TOKENS)}}
    for name, obj in [("usage.json", rows), ("totals.json", totals)]:
        (OUT / name).write_text(json.dumps(obj, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    write_csv("usage.csv", rows)
    for index, (name, fields) in enumerate([
        ("requests.csv", None),
        ("tools.csv", ["code", "tool", "start_at", "end_at", "seconds"]),
        ("phases.csv", None),
        ("calls.csv", ["code", "at", "name", "ms"]),
    ], 1):
        write_csv(name, [item for result in results for item in result[index]], fields)
    for row in rows:
        print(row["code"], row["model"], row["effort"], row["complete_seconds"],
              row["requests"], row["total_tokens"], row["notes"])


if __name__ == "__main__":
    main()
