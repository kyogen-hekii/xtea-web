"""Validate the started-issue handoff without Java, a running server, or business data."""

import argparse
import hashlib
import json
import re
import sys
from pathlib import Path
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parents[1]
DIRECTORY = ROOT / "docs/handoff/issues"
SECTIONS = (
    "あるべき姿と範囲",
    "現在の実装と残る差",
    "仕様を確認する場所",
    "既存実装との対応",
    "修正設計と作業順",
    "既存テストの維持・移行",
    "追加する確認ケース",
    "実行する確認と完了条件",
    "次の担当者が記録する欄",
)


def load(path):
    return json.loads((ROOT / path).read_text(encoding="utf-8"))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--snapshot",
        action="store_true",
        help="Also require every recorded code/test/ledger hash and line position to match.",
    )
    args = parser.parse_args()
    manifest = load("docs/handoff/issues/manifest.json")
    capabilities = load("docs/inventory/capabilities.json")["items"]
    progress = load("docs/milestones/progress.json")
    all_criteria = [c for group in progress["groups"] for c in group["criteria"]]
    expected = {c["id"] for c in capabilities if c["status"] == "partial"}
    expected.update(c["id"] for c in all_criteria if c["status"] == "in_progress")
    issues = manifest["issues"]
    ids = {item["id"] for item in issues}
    errors = []
    warnings = []
    if len(ids) != len(issues):
        errors.append("Duplicate issue IDs in manifest")
    if expected != ids:
        message = f"Started ledger scope changed: missing={sorted(expected - ids)}, extra={sorted(ids - expected)}"
        (errors if args.snapshot else warnings).append(message)
    actual = {p.stem for p in DIRECTORY.glob("*.md") if re.fullmatch(r"[MERSIO]\d{2}|G\d{2}\.\d+", p.stem)}
    if actual != ids:
        errors.append(f"Markdown/manifest mismatch: missing={sorted(ids - actual)}, extra={sorted(actual - ids)}")
    all_ids = {c["id"] for c in capabilities} | {c["id"] for c in all_criteria}
    indexed = (DIRECTORY / "README.md").read_text(encoding="utf-8")
    test_count = 0
    code_count = 0
    for item in issues:
        file = ROOT / item["path"]
        if not file.is_file():
            errors.append(f"Missing issue file: {item['path']}")
            continue
        text = file.read_text(encoding="utf-8")
        if not text.startswith(f"# {item['id']} — "):
            errors.append(f"Wrong heading: {item['path']}")
        for section in SECTIONS:
            if f"## {section}\n" not in text:
                errors.append(f"Missing section {section}: {item['id']}")
        if f"({item['id']}.md)" not in indexed:
            errors.append(f"Missing index link: {item['id']}")
        if item["caseCount"] < 3 or not item["tests"] or not item["implementation"]:
            errors.append(f"Insufficient design/test references: {item['id']}")
        for dep in item["dependencies"]:
            if dep not in all_ids:
                errors.append(f"Unknown dependency {dep}: {item['id']}")
        for reference in item["implementation"]:
            code_count += 1
            target = ROOT / reference["path"]
            if not target.is_file():
                errors.append(f"Missing implementation: {reference['path']}")
                continue
            code = target.read_text(encoding="utf-8")
            if reference["needle"] and reference["needle"] not in code:
                errors.append(f"Implementation declaration moved/removed: {item['id']} {reference['path']} {reference['needle']}")
            if args.snapshot and reference["needle"]:
                lines = code.splitlines()
                if reference["line"] > len(lines) or reference["declaration"] != lines[reference["line"] - 1].strip():
                    errors.append(f"Implementation line differs: {item['id']} {reference['path']}")
        for reference in item["tests"]:
            test_count += 1
            target = ROOT / reference["path"]
            if not target.is_file():
                errors.append(f"Missing test: {reference['path']}")
                continue
            code = target.read_text(encoding="utf-8")
            if reference["title"] not in code:
                errors.append(f"Test case removed/renamed: {item['id']} {reference['path']} {reference['title']}")
            if reference["title"] not in text:
                errors.append(f"Test case absent from issue: {item['id']} {reference['title']}")
            if args.snapshot:
                location = "\n".join(code.splitlines()[reference["line"] - 1 : reference["line"] + 8])
                if reference["title"] not in location:
                    errors.append(f"Test line differs: {item['id']} {reference['path']} L{reference['line']}")
    # Check all local links in the issue set, including the common instructions and index.
    link_count = 0
    for file in DIRECTORY.glob("*.md"):
        text = re.sub(r"```[^\n]*\n[\s\S]*?```", "", file.read_text(encoding="utf-8"))
        for match in re.finditer(r"\[[^\]\n]+\]\(([^\)\n]+)\)", text):
            destination = match.group(1).strip("<>")
            if re.match(r"[a-zA-Z][a-zA-Z0-9+.-]*:", destination):
                continue
            path, _, anchor = destination.partition("#")
            target = (file.parent / unquote(path)).resolve() if path else file
            link_count += 1
            if not target.is_file():
                errors.append(f"Broken link: {file.name}: {destination}")
            elif anchor and target.suffix == ".md":
                headings = [re.sub(r"[^\w\-\u3000-\uffef]", "", h.lower().replace(" ", "-")) for h in re.findall(r"^#+ (.+)$", target.read_text(encoding="utf-8"), re.M)]
                if unquote(anchor) not in headings:
                    errors.append(f"Missing anchor: {file.name}: {destination}")
    source_manifest = {x["id"]: x["sha256"] for x in load("docs/inventory/sources.json")["items"]}
    for name, expected_hash in manifest["originalSourceHashes"].items():
        if source_manifest.get(name) != expected_hash:
            errors.append(f"Original source manifest differs: {name}")
    changed = []
    for name, expected_hash in {**manifest["evidenceHashes"], **manifest["ledgerHashes"]}.items():
        file = ROOT / name
        if not file.is_file():
            errors.append(f"Missing recorded evidence: {name}")
        elif hashlib.sha256(file.read_bytes()).hexdigest() != expected_hash:
            changed.append(name)
    if changed:
        (errors if args.snapshot else warnings).append("Evidence changed since handoff; review the affected issues: " + ", ".join(changed))
    for warning in warnings:
        print("WARNING:", warning)
    for error in errors:
        print("ERROR:", error)
    if errors:
        return 1
    print(f"OK: {len(ids)} issues, {code_count} implementation references, {test_count} named test references, {link_count} local links")
    print("Documentation integrity only; no application or compatibility tests were executed.")
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    raise SystemExit(main())
