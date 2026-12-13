"""Join frozen votes to the same authorized usage metadata used for round 5.
No prompts or conversational responses are read from session logs.
Run from the independent worktree root after the six reviews are complete.
"""
from pathlib import Path
import json
import runpy
from statistics import median

root = Path("output/amp-r6")
meter = runpy.run_path(str(root / "fixtures/round5/meter/usage.py"))
base = root / "choice"
out = Path("docs/development-plan/creative-leverage-r6")
read = lambda file: json.loads((base / file).read_text(encoding="utf-8-sig"))
keys = read("key.json")
facts = read("receipts.json")
roster = meter["sessions"](list(keys))
rows = []
for code, info in keys.items():
    decisions = read(code+"/decision.json")
    path, sid = roster[code]
    contexts, requests, calls, end, duration, notes, status, snapshot = meter["first_turn"](path, sid)
    metrics = meter["measures"](requests[-1][2] if requests else snapshot)
    scored = []
    for vote, ans in zip(decisions, info["answer"], strict=True):
        scored.append({**vote, "answer": ans, "correct": vote["choice"] == ans,
                       "preferred_compliant": vote["beauty"] == ans})
    row = dict(reviewer=code, arm=info["condition"], order=info["order"], decisions=scored,
               model=contexts[0][2], effort=contexts[0][3], status=status, notes=notes,
               start=meter["iso"](contexts[0][0]), end=meter["iso"](end),
               seconds=meter["seconds"](contexts[0][0], end),
               requests=len(requests), **metrics)
    rows.append(row)
    print(*[row[key] for key in ("reviewer","model","effort","status","seconds","total_tokens","uncached_input_plus_output_tokens","output_tokens","requests")])
summary=[]
for arm in (0,1):
    group = [row for row in rows if row["arm"]==arm]
    totals = {key:[sum(row["decisions"][i][key] for row in group) for i in range(2)] for key in ("correct","preferred_compliant")}
    med = {key:median(row[key] for row in group) for key in ("seconds","total_tokens","uncached_input_plus_output_tokens","output_tokens","requests")}
    summary.append(dict(arm=arm, count=len(group), **totals, medians=med))
    print(summary[-1])
result = dict(conditions=["8 images","4 after images with live measurements and saved frame link metadata"],
              variants=[{k:v[k] for k in ("origin","data","measurementMs","fullMs","bytes")} for v in facts],
              summary=summary, reviews=rows)
(out / "choice.json").write_text(json.dumps(result, ensure_ascii=False, indent=2)+"\n", encoding="utf-8")
