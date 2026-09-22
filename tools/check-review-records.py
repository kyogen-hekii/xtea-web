"""Check historical implementation and U17 research review records; not a code review.

python tools/check-review-records.py [--session R18_JSONL] [--e11-sessions] [--m08-sessions] [--r17-tabs-sessions] [--u17-sessions]
By default validates tracked hashes/ledgers. Optional source checks validate
original JSONL messages and identities without executing pi. New verification
records must not overwrite historical review counts or original reports.
"""
import argparse
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def load(path):
    return json.loads(path.read_text(encoding='utf-8'))


def verification_for(progress, key, value):
    candidates = [progress['latestVerification'], *progress.get('verificationHistory', {}).values()]
    matches = [v for v in candidates if v.get('independentReview', {}).get(key) == value]
    assert len(matches) == 1, f'Expected one preserved verification for {value}, got {len(matches)}'
    return matches[0]


def check_e11(progress, source_checks):
    verification = verification_for(progress, 'reports', 'docs/review/reports/E11-71a45b0.md')
    review = verification['independentReview']
    assert review['rounds'] == len(review['provenance']) == 4
    heads = set()
    for number, path in enumerate(review['provenance'], 1):
        meta = load(ROOT / path)
        assert meta['round'] == number
        assert meta['model'] == 'openai-codex/gpt-6-astra' and meta['thinking'] == 'xhigh'
        assert meta['actualModel'] == 'gpt-6-astra' and meta['actualProvider'] == 'openai-codex'
        assert meta['tools'] == ['read', 'grep', 'find', 'ls']
        assert meta['verdict'] == ('needs-fixes' if number <= 2 else 'no-findings-in-scope')
        raw = (ROOT / meta['rawReportPath']).read_bytes()
        assert hashlib.sha256(raw).hexdigest() == meta['stdoutSha256'], path
        heads.add(meta['head'])
        if source_checks:
            source_path = Path(meta['sourceSessionPath'])
            data = source_path.read_bytes()
            assert hashlib.sha256(data).hexdigest() == meta['sourceSessionSha256'], path
            entries = [json.loads(line) for line in data.splitlines()]
            assert entries[0]['id'] == meta['sessionId']
            entry = entries[meta['sourceFinalLine'] - 1]
            assert entry['id'] == meta['sourceFinalEntryId']
            assert entry['timestamp'] == meta['sourceFinalTimestamp']
            message = entry['message']
            assert message['role'] == 'assistant'
            assert message['model'] == meta['actualModel'] and message['provider'] == meta['actualProvider']
            text = '\n'.join(b['text'] for b in message['content'] if b.get('type') == 'text') + '\n'
            assert raw == text.encode('utf-8'), path
            request = (source_path.parent / 'request.md').read_bytes()
            assert hashlib.sha256(request).hexdigest() == meta['requestSha256'], path
            if 'resumedPrefixBytes' in meta:
                prefix = data[:meta['resumedPrefixBytes']]
                assert hashlib.sha256(prefix).hexdigest() == meta['resumedPrefixSha256'], path
        print(f'E11 round {number}: hash OK' + ('; source bytes/identity/request OK' if source_checks else ''))
    assert len(heads) == 4
    assert meta['head'] == verification['reviewedWorkerHead']


def check_m08(progress, source_checks):
    verification = verification_for(progress, 'reports', 'docs/review/reports/M08-776d76c.md')
    review = verification['independentReview']
    assert review['rounds'] == len(review['provenance']) == 2
    heads, calls = set(), set()
    previous = None
    for number, path in enumerate(review['provenance'], 1):
        meta = load(ROOT / path)
        assert meta['round'] == number and meta['exitCode'] == 0
        assert meta['model'] == 'openai-codex/gpt-6-astra' and meta['thinking'] == 'xhigh'
        assert meta['actualModel'] == 'gpt-6-astra' and meta['actualProvider'] == 'openai-codex'
        assert meta['tools'] == ['read', 'grep', 'find', 'ls']
        assert meta['sessionId'] != meta['implementationSession']
        assert meta['verdict'] == ('needs-fixes' if number == 1 else 'no-findings')
        raw = (ROOT / meta['rawReportPath']).read_bytes()
        assert hashlib.sha256(raw).hexdigest() == meta['stdoutSha256'], path
        heads.add(meta['head'])
        calls.add((meta['sourceFinalEntryId'], meta['sourceFinalTimestamp']))
        if source_checks:
            source_path = Path(meta['sourceSessionPath'])
            data = source_path.read_bytes()
            assert hashlib.sha256(data).hexdigest() == meta['sourceSessionSha256'], path
            entries = [json.loads(line) for line in data.splitlines()]
            assert entries[0]['id'] == meta['sessionId']
            entry = entries[meta['sourceFinalLine'] - 1]
            assert entry['id'] == meta['sourceFinalEntryId']
            assert entry['timestamp'] == meta['sourceFinalTimestamp']
            message = entry['message']
            assert message['role'] == 'assistant'
            assert message['model'] == meta['actualModel'] and message['provider'] == meta['actualProvider']
            text = '\n'.join(b['text'] for b in message['content'] if b.get('type') == 'text') + '\n'
            assert raw == text.encode('utf-8'), path
            assert hashlib.sha256((source_path.parent / 'request.md').read_bytes()).hexdigest() == meta['requestSha256']
            assert hashlib.sha256((source_path.parent / 'review.diff').read_bytes()).hexdigest() == meta['diffSha256']
            for item in entries:
                for block in item.get('message', {}).get('content', []):
                    if isinstance(block, dict) and block.get('type') == 'toolCall':
                        assert block['name'] in meta['tools'], path
            if previous is not None:
                old = Path(previous['sourceSessionPath']).read_bytes()
                assert hashlib.sha256(old).hexdigest() == meta['previousSessionSha256']
                assert len(old) == meta['previousSessionBytes'] and data.startswith(old)
                assert previous['sessionId'] == meta['sessionId']
        previous = meta
        print(f'M08 round {number}: hash OK' + ('; source bytes/identity/request/prefix OK' if source_checks else ''))
    assert len(heads) == len(calls) == 2
    assert meta['head'] == verification['reviewedWorkerHead']


def check_r17_tabs(progress, source_checks):
    verification = verification_for(progress, 'reports', 'docs/review/reports/R17-tabs-a5220da.md')
    review = verification['independentReview']
    assert review['rounds'] == len(review['provenance']) == 2
    expected_heads = ['a5220dad3d7589f8b69203d63588276122cdf68b',
                      '377d6760f55e2856ea08083ecd350c8c5ca9d88f']
    previous, calls = None, set()
    for number, path in enumerate(review['provenance'], 1):
        meta = load(ROOT / path)
        assert meta['round'] == number and meta['exitCode'] == 0
        assert meta['base'] == '01daaa82fece1803ec7e7d94d25237c9b84b4163'
        assert meta['head'] == expected_heads[number - 1]
        assert meta['model'] == 'openai-codex/gpt-6-astra' and meta['thinking'] == 'xhigh'
        assert meta['actualModel'] == 'gpt-6-astra' and meta['actualProvider'] == 'openai-codex'
        assert meta['tools'] == ['read', 'grep', 'find', 'ls']
        assert meta['sessionId'] not in [meta['implementationSession'], meta['normalImplementationSession']]
        assert meta['verdict'] == ('needs-fixes' if number == 1 else 'no-findings')
        raw = (ROOT / meta['rawReportPath']).read_bytes()
        assert hashlib.sha256(raw).hexdigest() == meta['stdoutSha256'], path
        calls.add((meta['sourceFinalEntryId'], meta['sourceFinalTimestamp']))
        if source_checks:
            source_path = Path(meta['sourceSessionPath'])
            data = source_path.read_bytes()
            assert hashlib.sha256(data).hexdigest() == meta['sourceSessionSha256'], path
            entries = [json.loads(line) for line in data.splitlines()]
            assert entries[0]['id'] == meta['sessionId']
            entry = entries[meta['sourceFinalLine'] - 1]
            assert entry['id'] == meta['sourceFinalEntryId'] and entry['timestamp'] == meta['sourceFinalTimestamp']
            message = entry['message']
            assert message['role'] == 'assistant' and message['model'] == meta['actualModel'] and message['provider'] == meta['actualProvider']
            text = '\n'.join(b['text'] for b in message['content'] if b.get('type') == 'text') + '\n'
            assert raw == text.encode('utf-8'), path
            for name, key in [('request.md', 'requestSha256'), ('review.diff', 'diffSha256')]:
                assert hashlib.sha256((source_path.parent / name).read_bytes()).hexdigest() == meta[key]
            for item in entries:
                for block in item.get('message', {}).get('content', []):
                    if isinstance(block, dict) and block.get('type') == 'toolCall':
                        assert block['name'] in meta['tools'], path
            if previous is not None:
                old = Path(previous['sourceSessionPath']).read_bytes()
                assert hashlib.sha256(old).hexdigest() == meta['previousSessionSha256']
                assert len(old) == meta['previousSessionBytes'] and data.startswith(old)
                assert previous['sessionId'] == meta['sessionId']
                assert hashlib.sha256((source_path.parent / 'correction.diff').read_bytes()).hexdigest() == meta['correctionSha256']
        previous = meta
        print(f'R17-tabs round {number}: hash OK' + ('; source bytes/identity/request/prefix OK' if source_checks else ''))
    assert len(calls) == 2 and meta['head'] == verification['reviewedWorkerHead']


def check_u17_research(verification, source_checks):
    assert verification['kind'] == 'research-only'
    assert verification['productRuntimeChanged'] is False
    assert verification['u17Resolved'] is False and verification['keyInputAccepted'] is False
    assert verification['parkedKeyIndependentReviews'] == 0
    assert verification['nativeObservations'] == 110
    assert verification['fixedSemanticAssertions'] == 39 and verification['otherObservations'] == 71
    review = verification['independentReview']
    assert review['rounds'] == len(review['provenance']) == 1
    assert review['reports'] == 'docs/review/reports/U17-9842fe3.md'
    meta = load(ROOT / review['provenance'][0])
    assert meta['round'] == 1 and meta['exitCode'] == 0
    assert meta['type'] == meta['kind'] == 'independent-research-artifact-review'
    assert meta['base'] == 'c570b0ab41bb25f6dd16c2475ffc7131ca6677a8'
    assert meta['head'] == verification['reviewedWorkerHead'] == '9842fe376bf460fa9fa0ffcbb05279121efded97'
    assert meta['model'] == 'openai-codex/gpt-6-astra' and meta['thinking'] == 'xhigh'
    assert meta['actualModel'] == 'gpt-6-astra' and meta['actualProvider'] == 'openai-codex'
    assert meta['sessionId'] != meta['implementationSession']
    assert meta['tools'] == ['read', 'grep', 'find', 'ls']
    assert meta['verdict'] == 'no-findings-in-research-artifact-scope'
    assert meta['noProductFix'] is True and meta['u17RemainsBlocked'] is True
    raw = (ROOT / meta['rawReportPath']).read_bytes()
    assert hashlib.sha256(raw).hexdigest() == meta['stdoutSha256']
    if source_checks:
        source_path = Path(meta['sourceSessionPath'])
        data = source_path.read_bytes()
        assert hashlib.sha256(data).hexdigest() == meta['sourceSessionSha256']
        entries = [json.loads(line) for line in data.splitlines()]
        assert entries[0]['id'] == meta['sessionId']
        entry = entries[meta['sourceFinalLine'] - 1]
        assert entry['id'] == meta['sourceFinalEntryId'] and entry['timestamp'] == meta['sourceFinalTimestamp']
        message = entry['message']
        assert message['role'] == 'assistant' and message['model'] == meta['actualModel'] and message['provider'] == meta['actualProvider']
        text = '\n'.join(b['text'] for b in message['content'] if b.get('type') == 'text') + '\n'
        assert raw == text.encode('utf-8')
        for name, key in [('request.md', 'requestSha256'), ('review.diff', 'diffSha256'), ('correction.diff', 'correctionDiffSha256'), ('source-derivatives.json', 'sourceDerivativesManifestSha256')]:
            assert hashlib.sha256((source_path.parent / name).read_bytes()).hexdigest() == meta[key]
        names = {block['name'] for item in entries for block in item.get('message', {}).get('content', []) if isinstance(block, dict) and block.get('type') == 'toolCall'}
        assert names <= set(meta['tools']) and sorted(names) == meta['actualToolNames']
    print('U17 research round 1: hash/scope OK' + ('; source bytes/identity/request/diffs/tools OK' if source_checks else ''))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--session', type=Path)
    parser.add_argument('--e11-sessions', action='store_true')
    parser.add_argument('--m08-sessions', action='store_true')
    parser.add_argument('--r17-tabs-sessions', action='store_true')
    parser.add_argument('--u17-sessions', action='store_true')
    args = parser.parse_args()
    alignment = load(ROOT / 'docs/review/reports/R18-294ed76-alignment.json')
    progress = load(ROOT / 'docs/milestones/progress.json')
    capabilities = load(ROOT / 'docs/inventory/capabilities.json')
    rounds = alignment['rounds']
    assert [r['round'] for r in rounds] == list(range(1, 12))
    r18 = verification_for(progress, 'recordAlignment', 'docs/review/reports/R18-294ed76-alignment.json')
    assert alignment['actualCalls'] == r18['independentReview']['rounds'] == 11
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
    check_e11(progress, args.e11_sessions)
    check_m08(progress, args.m08_sessions)
    check_r17_tabs(progress, args.r17_tabs_sessions)
    check_u17_research(load(ROOT / 'docs/inventory/number-provenance-verification.json'), args.u17_sessions)
    assert all(v.get('independentReview', {}).get('reports') != 'docs/review/reports/U17-9842fe3.md' for v in [progress['latestVerification'], *progress.get('verificationHistory', {}).values()])
    print('OK: historical R18 11 rounds + E11 4 rounds + M08 2 rounds + R17-tabs 2 rounds + separate U17 research 1; U17/key unresolved, R18 partial, 142 capabilities, 36 M1 criteria; no review invoked.')


if __name__ == '__main__':
    main()
