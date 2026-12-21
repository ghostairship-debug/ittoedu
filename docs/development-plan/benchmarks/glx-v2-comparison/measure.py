"""Offline aggregation of *sanitized* per-turn ledgers. Does not locate clients or inspect profiles."""
import csv
import json
import sys
from datetime import datetime
from pathlib import Path

LANES = ('independent', 'internal', 'acp')
TOKENS = ('input', 'cached', 'uncached', 'output', 'total', 'cache_write', 'reasoning')


def read(file):
    return json.loads(file.read_text('utf-8-sig')) if file.exists() else {}


def events(file):
    return [json.loads(line) for line in file.read_text('utf-8-sig').splitlines() if line.strip()] if file.exists() else []


def number(value):
    return value if type(value) in (int, float) and value >= 0 else None


def usage(raw):
    def pick(*names):
        for key in names:
            if raw.get(key) is not None:
                return number(raw[key])
        return None

    i = pick('inputTokens', 'input_tokens')
    c = pick('cachedInputTokens', 'cached_input_tokens')
    if c is None:
        c = number((raw.get('input_tokens_details') or {}).get('cached_tokens'))
    o = pick('outputTokens', 'output_tokens')
    total = pick('totalTokens', 'total_tokens')
    if i is not None and c is not None and i < c:
        raise ValueError('cached exceeds input')
    if None not in (i, o):
        if total not in (None, i + o):
            raise ValueError('inconsistent total')
        total = i + o
    return dict(input=i, cached=c, uncached=i - c if None not in (i, c) else None, output=o, total=total,
                cache_write=pick('cacheWriteInputTokens', 'cache_write_input_tokens'),
                reasoning=pick('reasoningOutputTokens', 'reasoningTokens', 'reasoning_output_tokens'))


def roll(rows):
    # Missing rows remain lower bounds. Missing fields never become zero.
    return {key: sum(values) if (values := [r[key] for r in rows if r.get(key) is not None]) else None
            for key in TOKENS}


def packets(folder, lane):
    rows, names, issues = [], set(), []
    cumulative, sends = None, None
    if lane == 'acp':
        native = read(folder / 'native.json')
        turns = [x.get('turnId') for x in native.get('events', []) if x.get('type') == 'turn_context']
        turn = turns[-1] if turns else None
        if not turn:
            issues.append('missing ACP turn id')
        seen = set()
        for req in native.get('requests', []):
            if not turn or req.get('turnId') != turn:
                continue
            identity = req.get('response')
            if identity and identity in seen:
                issues.append('repeated ACP response')
                continue
            if not identity:
                issues.append('missing ACP response id')
            seen.add(identity)
            rows.append(usage(req.get('usage') or {}))
            names.add(req.get('model'))
        if native.get('total'):
            cumulative = usage(native['total'])
    elif lane == 'internal':
        log = events(folder / 'usage.jsonl')
        sent = [x.get('number') for x in log if x.get('phase') == 'sending']
        sends = len(sent) if sent else None
        closed = set()
        for event in log:
            if event.get('phase') != 'closed':
                continue
            identity = event.get('number')
            if identity is not None and identity in closed:
                issues.append('repeated closed event')
                continue
            closed.add(identity)
            if event.get('status') != 'response.completed':
                issues.append('noncompleted response')
            rows.append(usage(event.get('usage') or {}))
            names.add(event.get('actualModel'))
        if not sent or len(sent) != len(rows) or set(sent) != closed or None in closed:
            issues.append('send/close unmatched')
    else:
        root = read(folder / 'summary.json').get('root')
        prior_update = None
        for event in events(folder / 'usage.jsonl'):
            if event.get('phase') != 'usage':
                continue
            if not root or event.get('id') != root:
                issues.append('unattributed thread')
                continue
            info = event.get('usage') or {}
            # The app server can repeat the latest usage notification when
            # interrupting. A positive usage already included in the identical
            # cumulative total for this thread and turn is counted once.
            update = (event.get('turnId'), info)
            if info.get('total') and update == prior_update:
                issues.append('duplicate cumulative notification excluded')
                continue
            prior_update = update
            rows.append(usage(info.get('last') or {}))
            cumulative = usage(info['total']) if info.get('total') else None
    if not rows or any(any(x[k] is None for k in ('input', 'cached', 'output')) for x in rows):
        issues.append('missing usage')
    if lane != 'internal' and not cumulative:
        issues.append('missing cumulative usage')
    return rows, cumulative, issues, sorted(name for name in names if name), sends


def duration(start, end):
    if not start or not end:
        return None
    a, b = (datetime.fromisoformat(s.replace('Z', '+00:00')) for s in (start, end))
    if not a.tzinfo or not b.tzinfo or b < a:
        raise ValueError('timestamps need explicit timezone and chronological order')
    return round((b - a).total_seconds(), 3)


def measure(folder, lane, previous):
    facts = read(folder / 'facts.json')
    raw, cumulative, issues, observed, sends = packets(folder, lane)
    actual = facts.get('model')
    if observed and observed != [actual]:
        issues.append('model mismatch')
    if facts.get('usageComplete') is not True:
        issues.append('unverified ledger')
    cold = lane == 'independent' and read(folder / 'summary.json').get('cold') is True
    if cold:
        issues.append('new thread, original draft')
    if cumulative:
        running = roll(raw if cold else previous + raw)
        if any(running[k] is None or running[k] != cumulative[k] for k in ('input', 'cached', 'output', 'total')):
            issues.append('thread cumulative mismatch')
    previous.extend(raw)
    start, delivered = facts.get('startedAt'), facts.get('deliveredAt')
    invoice = facts.get('invoice') or {}
    priced = bool(invoice.get('source') and invoice.get('currency') and number(invoice.get('amount')) is not None)
    elapsed = duration(start, delivered or facts.get('endedAt'))
    limit = facts.get('budgetSeconds')
    return {
        'lane': lane, 'scope': folder.name, 'state': facts.get('state', 'missing'),
        'model': actual, 'meter_models': '|'.join(observed), 'effort': facts.get('effort'), 'fast': facts.get('fast'),
        'client': facts.get('client'), 'budget_s': limit,
        'started': start, 'seconds': elapsed, 'to_delivery_s': duration(start, delivered),
        'to_feedback_s': duration(start, facts.get('firstFeedbackAt')),
        'to_first_usable_s': duration(start, facts.get('firstUsableAt')),
        'to_confirmation_s': duration(start, facts.get('verifiedAt')),
        'within_budget': elapsed <= limit if delivered and limit is not None else None,
        'ledger': '; '.join(issues) or 'complete', 'records': len(raw) or None, 'http_sends': sends,
        **roll(raw), 'first_uncached': raw[0]['uncached'] if raw else None,
        'first_failure': facts.get('firstFailure'), 'retries': facts.get('retries'),
        'manual_s': facts.get('manualActiveSeconds'), 'sync_s': facts.get('manualSyncSeconds'),
        'review_s': facts.get('independentReviewSeconds'), 'quality': facts.get('quality'),
        'amount': invoice.get('amount') if priced else None, 'currency': invoice.get('currency') if priced else None,
        'evidence': facts.get('source'), 'notes': facts.get('notes'),
    }


def both(rows, field):
    values = [row.get(field) for row in rows]
    return round(sum(values), 3) if all(number(v) is not None for v in values) else None


def main(root):
    report = []
    for lane in LANES:
        previous = []
        rounds = [measure(root / lane / name, lane, previous) for name in ('r1', 'r2')]
        report.extend(rounds)
        hand = read(root / lane / 'handoff.json')
        currency = rounds[0]['currency'] if rounds[0]['currency'] == rounds[1]['currency'] else None
        totals = {field: both(rounds, field) for field in ('records', 'seconds', 'manual_s', 'sync_s', 'review_s', 'retries')}
        report.append({
            'lane': lane, 'scope': 'both', 'state': '/'.join(row['state'] for row in rounds),
            'budget_s': both(rounds, 'budget_s'), 'ledger': 'complete' if all(row['ledger'] == 'complete' for row in rounds) else 'partial',
            **roll(rounds), **totals, 'amount': both(rounds, 'amount') if currency else None, 'currency': currency,
            'handoff_s': duration(hand.get('startedAt'), hand.get('endedAt')),
            'handoff_passed': hand.get('passed'), 'cold_open': hand.get('offlineColdOpen'),
            **{field: hand.get(field) for field in ('locateSeconds', 'editSeconds', 'verifySeconds', 'publishSeconds')},
        })
    for row in report:
        reference = next(item for item in report if item['lane'] == 'independent' and item['scope'] == row['scope'])
        if row['lane'] == 'independent':
            continue
        pairs = [item for item in report if item['lane'] in ('independent', row['lane']) and item['scope'] != 'both'
                 and row['scope'] in ('both', item['scope'])]
        matched = all(item['model'] and item['model'] == pairs[0]['model'] and item['effort'] == 'high'
                      and item['fast'] is False and item['budget_s'] == (600 if item['scope'] == 'r1' else 420)
                      and item['within_budget'] is True and item['ledger'] == 'complete' for item in pairs)
        row['comparable_meters'] = matched
        if matched:
            for field in ('input', 'cached', 'uncached', 'output', 'seconds', 'manual_s', 'handoff_s'):
                if None not in (row.get(field), reference.get(field)):
                    row[field + '_delta'] = round(row[field] - reference[field], 3)
    keys = list(dict.fromkeys(key for row in report for key in row))
    with (root / 'comparison.csv').open('w', encoding='utf-8-sig', newline='') as stream:
        writer = csv.DictWriter(stream, fieldnames=keys)
        writer.writeheader()
        writer.writerows(report)
    (root / 'comparison.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), 'utf8')
    for row in report:
        print(row['lane'], row['scope'], row['state'], row['ledger'], 'uncached', row['uncached'],
              'seconds', row.get('seconds'), 'amount', row.get('amount'))


if __name__ == '__main__':
    main(Path(sys.argv[1]).resolve())
