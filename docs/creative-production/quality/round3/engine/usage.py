"""Read the Q15 author sessions' timing and cumulative usage, never the decks."""

import argparse
import csv
import json
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SESSIONS = Path.home() / ".codex/sessions/2026/12/13"
SHANGHAI = timezone(timedelta(hours=8))
TOKEN_FIELDS = ("input_tokens", "cached_input_tokens", "output_tokens",
                "reasoning_output_tokens", "total_tokens")
MEASURES = TOKEN_FIELDS + ("uncached_input_tokens", "uncached_input_plus_output_tokens")
EVENT = re.compile(rb'"type":\s*"(?:turn_context|token_count|task_complete|custom_tool_call(?:_output)?)"')


def stamp(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(SHANGHAI)


def iso(t):
    return t.isoformat(timespec="milliseconds") if t else None


def seconds(start, end):
    return round((end - start).total_seconds(), 3) if start and end else None


def written(file):
    try:
        return datetime.fromtimestamp(file.stat().st_mtime, SHANGHAI)
    except FileNotFoundError:
        return None


def measures(values):
    result = {key: values.get(key) for key in TOKEN_FIELDS}
    raw, cached, output = [result[key] for key in TOKEN_FIELDS[:3]]
    uncached = raw - cached if None not in (raw, cached) else None
    result["uncached_input_tokens"] = uncached
    result["uncached_input_plus_output_tokens"] = (
        uncached + output if None not in (uncached, output) else None
    )
    return result


def totals(rows):
    complete = [r for r in rows if r["completed_at"]]
    result = {"completed": [r["code"] for r in complete]}
    for prefix in ("first_", "first_build_", ""):
        for key in MEASURES:
            values = [r[prefix + key] for r in complete]
            result[prefix + key] = sum(values) if values and None not in values else None
    return result


def select_sessions(parent, codes, ids):
    """Only inspect the first (session_meta) record until a session is selected."""
    matches = {}
    for file in SESSIONS.glob("rollout-*.jsonl"):
        if ids and file.stem[-36:] not in ids:
            continue
        with file.open("rb") as stream:
            header = stream.readline()
        if not header.endswith(b"\n"):
            continue
        meta = json.loads(header)
        if meta["type"] != "session_meta":
            continue
        p = meta["payload"]
        sid, pid = p["id"], p.get("parent_thread_id")
        if (ids and sid not in ids) or (parent and pid != parent):
            continue
        match = re.fullmatch(r"/root/make_([\w-]+)", p.get("agent_path") or "")
        if not match or (codes and match[1] not in codes):
            continue
        code = match[1]
        if code in matches:
            raise SystemExit(f"{code} 对应多个会话，请用 --ids 明确选择。")
        matches[code] = (file, sid, pid, stamp(p["timestamp"]))
    if ids and set(ids) != {m[1] for m in matches.values()}:
        raise SystemExit("指定的 ID 未全部匹配到作者会话，请核对日期、ID 和代号。")
    if len({m[2] for m in matches.values()}) > 1:
        raise SystemExit("指定的作者会话不属于同一父会话。")
    if len(matches) != 4:
        raise SystemExit(f"已识别的作者为 {', '.join(sorted(matches)) or '无'}，需要四个作者会话。")
    return matches


def usage_row(code, file, sid, pid, created):
    folder = ROOT / "studio" / code
    first = written(folder / "first.pptx")
    final = written(folder / "final.pptx")
    requests, snapshots = [], []
    done = duration_ms = None
    tool_starts = {}
    build_start = build_end = None
    built = (None, {})
    pending_build = False
    with file.open("rb") as stream:
        for line in stream:
            # Codex puts the outer record type and event subtype before any text.
            if not EVENT.search(line[:180]) or not line.endswith(b"\n"):
                continue
            record = json.loads(line)
            p = record["payload"]
            if record["type"] == "turn_context":
                requests.append((stamp(record["timestamp"]), p.get("model"), p.get("effort")))
            elif record["type"] == "response_item" and first:
                # Match timestamps only. Do not copy the command, arguments or tool result.
                if p["type"] == "custom_tool_call":
                    pending_build = False
                    tool_starts[p["call_id"]] = stamp(record["timestamp"])
                elif p["type"] == "custom_tool_call_output":
                    begin = tool_starts.pop(p["call_id"], None)
                    end = stamp(record["timestamp"])
                    if begin and begin <= first <= end:
                        build_start, build_end = begin, end
                        pending_build = True
            elif record["type"] == "event_msg":
                if p["type"] == "task_complete":
                    done = stamp(record["timestamp"])
                    duration_ms = p.get("duration_ms")
                    break
                elif p["type"] == "token_count":
                    usage = (p.get("info") or {}).get("total_token_usage")
                    if usage:
                        snapshots.append((stamp(record["timestamp"]), usage))
                        if pending_build:
                            built = snapshots[-1]
                            pending_build = False

    start = requests[0][0] if requests else None
    settings = list(dict.fromkeys((m, e) for _, m, e in requests))
    issues = []
    if not start:
        issues.append("缺首个请求时间")
    if not done:
        issues.append("未见本轮完成记录")
    if len(settings) > 1:
        issues.append("模型或推理强度有变更")
    def usable_time(filename, t):
        if not t:
            issues.append(f"缺 {filename}.pptx")
        elif (start and t < start) or (done and t > done):
            issues.append(f"{filename}.pptx 修改时间在会话范围外")
        else:
            return t

    first = usable_time("first", first)
    final = usable_time("final", final)
    if first and final and final < first:
        issues.append("终稿修改时间早于首稿")

    before = (None, {})
    if first and start:
        before = next(((t, v) for t, v in reversed(snapshots) if start <= t <= first), before)
    latest = snapshots[-1] if snapshots else (None, {})
    if first and not before[1]:
        issues.append("首稿前无可用累计用量")
    if first and not built[1]:
        issues.append("未匹配首稿写盘调用的用量")
    if not latest[1]:
        issues.append("缺累计用量")
    row = {
        "code": code, "thread_id": sid, "parent_thread_id": pid,
        "model": " → ".join(m or "?" for m, _ in settings),
        "effort": " → ".join(e or "?" for _, e in settings),
        "turns": len(requests), "created_at": iso(created), "start_at": iso(start),
        "first_at": iso(first), "final_at": iso(final), "completed_at": iso(done),
        "first_seconds": seconds(start, first), "final_seconds": seconds(start, final),
        "complete_seconds": seconds(start, done), "task_duration_ms": duration_ms,
        "first_usage_at": iso(before[0]),
        "first_usage_gap_seconds": seconds(before[0], first), "usage_at": iso(latest[0]),
        "first_build_start_at": iso(build_start), "first_build_end_at": iso(build_end),
        "first_build_usage_at": iso(built[0]),
        "first_build_usage_lag_seconds": seconds(first, built[0]),
    }
    # first_* keeps the last pre-write reading for compatibility. first_build_* also
    # includes the generation call itself, whose usage is logged after tool return.
    for prefix, (_, values) in [("first_", before), ("first_build_", built), ("", latest)]:
        row.update({prefix + key: value for key, value in measures(values).items()})
    row["notes"] = "，".join(issues)
    return row


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--parent", help="parent_thread_id")
    source.add_argument("--ids", nargs=4, help="四个子会话各自的 session_meta.id")
    parser.add_argument("--codes", nargs=4, help="可选，按给定代号筛选并排序")
    args = parser.parse_args()
    if args.ids and len(set(args.ids)) != 4:
        parser.error("--ids 应为四个不同的子会话 ID")
    if args.codes and len(set(args.codes)) != 4:
        parser.error("--codes 应为四个不同的作者代号")
    matches = select_sessions(args.parent, args.codes, args.ids)
    rows = [usage_row(code, *matches[code]) for code in args.codes or sorted(matches)]
    out = ROOT / "meter"
    out.mkdir(exist_ok=True)
    (out / "usage.json").write_text(json.dumps(rows, ensure_ascii=False, indent=2) + "\n",
                                    encoding="utf-8")
    (out / "totals.json").write_text(json.dumps(totals(rows), ensure_ascii=False, indent=2) + "\n",
                                     encoding="utf-8")
    with (out / "usage.csv").open("w", encoding="utf-8-sig", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
    for row in rows:
        print(row["code"], row["model"], row["effort"], row["complete_seconds"],
              row["total_tokens"], row["notes"])


if __name__ == "__main__":
    main()
