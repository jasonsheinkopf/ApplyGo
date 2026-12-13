#!/usr/bin/env python3
"""Extract Mermaid fenced blocks from Markdown for renderer validation.

With no arguments every Markdown file is scanned. With Markdown paths as
arguments (CI passes the files a change touched) only those are scanned.
"""
from __future__ import annotations

import pathlib
import re
import shutil
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
OUT = ROOT / ".mermaid-validation"
FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})([^\n]*)$")
ESCAPED_MERMAID = re.compile(r"^ {0,3}(?:\\`){3,}mermaid\s*$")
IGNORED = {".git", "node_modules", ".venv", "venv"}


def extract_blocks(text: str, source: str) -> list[str]:
    """Read Markdown fences without mistaking literal examples for diagrams.

    Escaped fences are prose to GitHub, so fail instead of silently omitting
    them from the renderer check. Respect longer/tilde fences and other code
    blocks so a documented example inside one is not rendered as a diagram.
    """
    blocks = []
    fence = None
    mermaid = False
    start = 0
    body: list[str] = []
    for number, line in enumerate(text.splitlines(), start=1):
        if fence is not None:
            if re.fullmatch(r" {0,3}" + re.escape(fence[0]) +
                            r"{" + str(len(fence)) + r",}\s*", line):
                if mermaid:
                    blocks.append("\n".join(body).strip() + "\n")
                fence = None
            elif mermaid:
                body.append(line)
            continue
        if ESCAPED_MERMAID.fullmatch(line):
            raise ValueError(f"{source}:{number}: escaped Mermaid fence; use literal backticks")
        match = FENCE.fullmatch(line)
        if match:
            marker, info = match.groups()
            # Backticks are forbidden in a backtick fence's info string.
            if marker[0] == "`" and "`" in info:
                continue
            fence = marker
            mermaid = info.strip() == "mermaid"
            start = number
            body = []
    if fence is not None and mermaid:
        raise ValueError(f"{source}:{start}: unclosed Mermaid fence")
    return blocks


def main(argv: list[str]) -> int:
    if argv:
        paths = sorted({(ROOT / arg).resolve() for arg in argv if arg.endswith(".md")})
        paths = [path for path in paths if path.is_file()]
    else:
        paths = sorted(ROOT.rglob("*.md"))

    if OUT.exists():
        shutil.rmtree(OUT)
    OUT.mkdir()

    count = 0
    for path in paths:
        if IGNORED.intersection(path.relative_to(ROOT).parts):
            continue
        text = path.read_text(encoding="utf-8")
        try:
            blocks = extract_blocks(text, path.relative_to(ROOT).as_posix())
        except ValueError as error:
            print(f"ERROR: {error}", file=sys.stderr)
            return 1
        for index, block in enumerate(blocks, start=1):
            count += 1
            relative = path.relative_to(ROOT).as_posix().replace("/", "__")
            (OUT / f"{relative}__{index}.mmd").write_text(block, encoding="utf-8")

    print(f"Extracted {count} Mermaid diagram(s) to {OUT}")
    if count == 0 and not argv:
        print("ERROR: expected at least one Mermaid diagram", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))

