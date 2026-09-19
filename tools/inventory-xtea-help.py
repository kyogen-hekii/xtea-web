"""Index local X-TEA manuals without treating extracted labels as a complete feature list.

Usage: python tools/inventory-xtea-help.py <XTeaLab directory> <output.json>
The output is source evidence; curated implementation statuses belong in a separate document.
"""

import hashlib
import json
import re
import sys
from collections import Counter
from html.parser import HTMLParser
from pathlib import Path


class Manual(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.frames = []
        self.sections = []
        self.links = []
        self.anchors = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag in {"b", "strong", "h1", "h2", "h3", "h4", "h5", "h6", "title"}:
            self.frames.append({"tag": tag, "line": self.getpos()[0], "parts": []})
        if tag == "a" and attrs.get("href"):
            self.links.append(attrs["href"])
        anchor = attrs.get("id") or (attrs.get("name") if tag == "a" else None)
        if anchor:
            self.anchors.append({"name": anchor, "line": self.getpos()[0]})

    def handle_data(self, data):
        for frame in self.frames:
            frame["parts"].append(data)

    def handle_endtag(self, tag):
        index = next(
            (i for i in range(len(self.frames) - 1, -1, -1) if self.frames[i]["tag"] == tag),
            None,
        )
        if index is None:
            return
        frame = self.frames.pop(index)
        label = re.sub(r"\s+", " ", "".join(frame["parts"])).strip()
        if 2 <= len(label) <= 140:
            self.sections.append({"label": label, "line": frame["line"]})


def inspect(path, root):
    data = path.read_bytes()
    meta = re.search(br"charset\s*=\s*[\"']?([\w-]+)", data[:3000], re.I)
    declared = meta.group(1).decode("ascii") if meta else "Shift_JIS"
    encoding = "cp932" if declared.lower().replace("-", "_") in {"shift_jis", "sjis"} else declared
    # A decoding failure is visible instead of recording replacement characters as evidence.
    decoded = data.decode(encoding, errors="strict")
    parser = Manual()
    parser.feed(decoded)
    seen = set()
    sections = []
    for section in sorted(parser.sections, key=lambda section: section["line"]):
        if section["label"] not in seen:
            seen.add(section["label"])
            sections.append(section)
    return {
        "path": path.relative_to(root).as_posix(),
        "sha256": hashlib.sha256(data).hexdigest(),
        "bytes": len(data),
        "encoding": encoding,
        "auditStatus": "unreviewed",
        "sectionCandidates": sections,
        "anchors": parser.anchors,
        "links": sorted(set(parser.links)),
    }


def main():
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    root = Path(sys.argv[1]).resolve(strict=True)
    destination = Path(sys.argv[2]).resolve()
    try:
        destination.relative_to(root)
    except ValueError:
        pass
    else:
        raise SystemExit("Output must be outside the original X-TEA directory")
    pages = []
    supporting = []
    for component in ["modeler", "driver"]:
        for path in sorted((root / component / "help").iterdir(), key=lambda path: path.name.lower()):
            if path.suffix.lower() in {".html", ".htm"}:
                pages.append(inspect(path, root))
            elif path.suffix.lower() == ".pdf":
                data = path.read_bytes()
                supporting.append({"path": path.relative_to(root).as_posix(), "sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data), "auditStatus": "unreviewed"})
    for relative in ["modeler/Readme.txt", "modeler/manualServer/README.txt", "driver/Readme.txt"]:
        path = root / relative
        data = path.read_bytes()
        supporting.append({"path": relative, "sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data), "auditStatus": "unreviewed"})
    result = {
        "format": "xtea-help-source-index",
        "version": 1,
        "scope": "Installed distribution manuals only. Labels are candidates, not verified features or an exhaustive inventory. Source code, linked PDFs, menus and runtime behavior still require audit.",
        "counts": dict(sorted(Counter(page["path"].split("/")[0] for page in pages).items())),
        "pages": pages,
        "supportingSources": supporting,
    }
    destination.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"pages": len(pages), "sectionCandidates": sum(len(page["sectionCandidates"]) for page in pages), "supportingSources": len(supporting)}, ensure_ascii=True))


if __name__ == "__main__":
    main()
