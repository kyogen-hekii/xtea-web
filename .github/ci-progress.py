#!/usr/bin/env python3
"""Publish gate progress to a GitHub check run while the gate runs (CI only).

GitHub serves job logs only after a job finishes, so this posts the current
stage, a log tail and machine load to the "gate-progress" check run every
PROGRESS_INTERVAL seconds (default 60). It also appends one metrics line per
interval to .scratch/ci-metrics.log for the uploaded artifact.

Usage: ci-progress.py watch <pid>   (returns when <pid> exits)
Standard library only; API failures are reported and never fail the gate.
"""
import glob
import json
import os
import subprocess
import sys
import time
import urllib.request

API = os.environ.get('GITHUB_API_URL', 'https://api.github.com')
REPO = os.environ.get('GITHUB_REPOSITORY', '')
SHA = os.environ.get('GITHUB_SHA', '')
TOKEN = os.environ.get('GITHUB_TOKEN', '')
INTERVAL = max(10, int(os.environ.get('PROGRESS_INTERVAL', '60')))
CONSOLE = '.scratch/ci-gate-console.log'
METRICS = '.scratch/ci-metrics.log'


def call(method, path, body):
    request = urllib.request.Request(
        API + path,
        data=json.dumps(body).encode(),
        method=method,
        headers={
            'Authorization': 'Bearer ' + TOKEN,
            'Accept': 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28',
        },
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)


def sh(command):
    try:
        return subprocess.run(
            command, shell=True, capture_output=True, text=True, timeout=20
        ).stdout.rstrip()
    except Exception as error:  # report, never fail the gate
        return f'({error})'


def tail(path, lines):
    try:
        with open(path, 'rb') as file:
            file.seek(0, 2)
            file.seek(max(0, file.tell() - 131072))
            text = file.read().decode('utf-8', 'replace')
    except OSError:
        return ''
    return '\n'.join(text.splitlines()[-lines:])


def current_stage_log():
    logs = [p for p in glob.glob('.scratch/gate/*.log') if p.count('.') >= 3]
    return max(logs, key=os.path.getmtime) if logs else ''


def counts(path):
    passed = failed = 0
    try:
        with open(path, encoding='utf-8', errors='replace') as file:
            for line in file:
                stripped = line.lstrip()
                if stripped.startswith('✓'):
                    passed += 1
                elif stripped.startswith(('×', '❯', 'FAIL')):
                    failed += 1
    except OSError:
        pass
    return passed, failed


def snapshot(started):
    elapsed = int(time.time() - started)
    vm = sh('vmstat 1 2 | tail -1').split()
    # r b swpd free buff cache si so bi bo in cs us sy id wa st
    cpu = (
        f'us {vm[12]} sy {vm[13]} id {vm[14]} wa {vm[15]} st {vm[16]}'
        if len(vm) >= 17
        else 'n/a'
    )
    swap = f'si {vm[6]} so {vm[7]} bi {vm[8]} bo {vm[9]}' if len(vm) >= 10 else 'n/a'
    load = sh('cut -d" " -f1-3 /proc/loadavg')
    memory = sh("free -m | awk '/Mem:/{print $3\"/\"$2\" MiB used\"} /Swap:/{print \"swap \"$3\"/\"$2\" MiB\"}'")
    stage_log = current_stage_log()
    passed, failed = counts(stage_log)
    stages = '\n'.join(
        line
        for line in tail(CONSOLE, 400).splitlines()
        if line.startswith(('PASS', 'FAIL', 'GATE', 'gate ', 'runtime '))
    )
    with open(METRICS, 'a', encoding='utf-8') as file:
        file.write(
            f'{time.strftime("%H:%M:%S")} +{elapsed // 60}m load {load} | {cpu} | {swap} '
            f'| {" ".join(memory.splitlines())} | {os.path.basename(stage_log)} ok {passed} bad {failed}\n'
        )
    summary = '\n'.join(
        [
            f'**Elapsed:** {elapsed // 60} min {elapsed % 60} s',
            f'**Current log:** `{os.path.basename(stage_log) or "-"}` ({passed} passed lines, {failed} failed lines)',
            f'**Load:** {load}',
            f'**CPU %:** {cpu}',
            f'**Swap/IO:** {swap}',
            f'**Memory:** {" | ".join(memory.splitlines())}',
            '',
            '**Stages so far:**',
            '```',
            stages or '(none yet)',
            '```',
        ]
    )
    text = '\n'.join(
        [
            '### Current log tail',
            '```',
            tail(stage_log or CONSOLE, 40),
            '```',
            '### Top processes',
            '```',
            sh('ps -eo pcpu,pmem,rss,etime,args --sort=-pcpu | head -8 | cut -c1-180'),
            '```',
        ]
    )
    return summary[:60000], text[:60000]


def watch(pid):
    started = time.time()
    os.makedirs('.scratch', exist_ok=True)
    run_id = None
    try:
        created = call(
            'POST',
            f'/repos/{REPO}/check-runs',
            {
                'name': 'gate-progress',
                'head_sha': SHA,
                'status': 'in_progress',
                'output': {'title': 'Gate running', 'summary': 'Starting.'},
            },
        )
        run_id = created['id']
        print(f'gate-progress check run {run_id}', flush=True)
    except Exception as error:
        print(f'gate-progress: cannot create the check run: {error}', flush=True)

    def publish(final):
        summary, text = snapshot(started)
        if run_id is None:
            return
        body = {
            'output': {
                'title': 'Gate finished' if final else 'Gate running',
                'summary': summary,
                'text': text,
            }
        }
        if final:
            body.update(status='completed', conclusion='neutral')
        try:
            call('PATCH', f'/repos/{REPO}/check-runs/{run_id}', body)
        except Exception as error:
            print(f'gate-progress: update failed: {error}', flush=True)

    while os.path.exists(f'/proc/{pid}'):
        publish(False)
        for _ in range(INTERVAL):
            if not os.path.exists(f'/proc/{pid}'):
                break
            time.sleep(1)
    publish(True)


if __name__ == '__main__':
    if len(sys.argv) != 3 or sys.argv[1] != 'watch':
        sys.exit('usage: ci-progress.py watch <pid>')
    watch(int(sys.argv[2]))
