"""Check R18's recorded 11 calls and unchanged report bodies; not a code review.

python tools/check-review-records.py [--session PATH]
Without --session, validates the tracked hashes/ledger. With it, also checks
source JSONL messages and dispatch/result identities, without executing pi.
"""
import argparse
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def load(path):
    return json.loads(path.read_text(encoding='utf-8'))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--session', type=Path)
    args = parser.parse_args()
    alignment = load(ROOT / 'docs/review/reports/R18-294ed76-alignment.json')
    progress = load(ROOT / 'docs/milestones/progress.json')
    capabilities = load(ROOT / 'docs/inventory/capabilities.json')
    rounds = alignment['rounds']
    assert [r['round'] for r in rounds] == list(range(1, 12))
    assert alignment['actualCalls'] == progress['latestVerification']['independentReview']['rounds'] == 11
    assert len({r['callId'] for r in rounds}) == 11
    assert len(capabilities['items']) == 142
    assert len([c for g in progress['groups'] for c in g['criteria']]) == 36
    assert next(c for c in capabilities['items'] if c['id'] == 'R18')['status'] == 'partial'
    entries = [json.loads(line) for line in args.session.read_bytes().splitlines()] if args.session else None
    for r in rounds:
        raw = (ROOT / r['file']).read_bytes()
        assert hashlib.sha256(raw).hexdigest() == r['sha256'], r['file']
        if entries is not None:
            source = entries[r['sourceLine'] - 1]
            assert source['id'] == r['messageId']
            texts = [b['text'] for b in source['message']['content']
                     if b.get('type') == 'text' and '## 1. 結論' in b['text']]
            text = max(texts, key=len)
            assert raw == text[text.index('## 1. 結論'):].encode('utf-8'), r['file']
            call = entries[r['callLine'] - 1]
            tool = next(b for b in call['message']['content'] if b.get('id') == r['callId'])
            assert tool['name'] == 'bash' and '| pi -p ' in tool['arguments']['command']
            result = entries[r['resultLine'] - 1]
            assert result['message']['toolCallId'] == r['callId']
            assert call['timestamp'] == r['start'] and result['timestamp'] == r['end']
        print(f"round {r['round']}: hash OK" + ('; source bytes/call/result OK' if entries else ''))
    print('OK: 11 rounds, R18 partial, 142 capabilities, 36 M1 criteria; no review invoked.')


if __name__ == '__main__':
    main()
