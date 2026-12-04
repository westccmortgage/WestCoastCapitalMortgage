#!/usr/bin/env python3
"""Link the Google review page (/leave-a-review, with QR) from every footer.

The page existed but nothing linked to it. Adds one "Leave a Google Review"
link to the footer's About Us / Company column. Idempotent; runs every build.
"""
from __future__ import annotations
import re
from pathlib import Path

PUBLISH = Path(__file__).resolve().parent.parent / "wccm-corporate"
LINK = '<a href="/leave-a-review">Leave a Google Review</a>'
COL_RE = re.compile(r'(<h4>(?:About Us|Company)</h4>)(.*?)(</div>)', re.S)
FOOTER_RE = re.compile(r'<footer\b.*?</footer>', re.S | re.I)


def main() -> int:
    changed = 0
    for path in PUBLISH.rglob("*.html"):
        s = path.read_text(encoding="utf-8")
        m = FOOTER_RE.search(s)
        if not m or "leave-a-review" in m.group(0):
            continue
        footer = m.group(0)
        new_footer, n = COL_RE.subn(lambda c: c.group(1) + c.group(2) + LINK + c.group(3), footer, count=1)
        if n:
            path.write_text(s[:m.start()] + new_footer + s[m.end():], encoding="utf-8")
            changed += 1
    print(f"Review link added to {changed} footers")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
