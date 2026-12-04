#!/usr/bin/env python3
"""Business-purpose investor programs live on westcoastcapitalinvestment.com (Dec 2026).

WCCM keeps owner-occupied / Non-QM / jumbo / refinance content. Every link to a
WCCM investor-program page is rewritten to the matching WCCI page, and those
pages are dropped from WCCM's sitemap. The pages themselves are 301-redirected
in wccm-corporate/_redirects, so old links and Google's index move to WCCI.
Idempotent; runs on every build after tools/install_investor_links.py.
"""
from __future__ import annotations
import re
from pathlib import Path

PUBLISH = Path(__file__).resolve().parent.parent / "wccm-corporate"
WCCI = "https://westcoastcapitalinvestment.com"
MAP = {
    "investor-loans": "/loan-programs/",
    "investment-property-loans": "/loan-programs/",
    "fix-and-flip-loans": "/fix-and-flip-loans/",
    "ground-up-construction-loans": "/ground-up-construction-loans/",
    "bridge-loans": "/stabilized-bridge-loans/",
    "rental-portfolio-loans": "/rental-portfolio-loans/",
    "multifamily-bridge-loans": "/multifamily-bridge-loans/",
    "hard-money-loans-los-angeles": "/california/",
    "hard-money-loans": "/hard-money-loans/",
    "florida-dscr-loans": "/florida/",
    "miami-dscr-foreign-national-loans": "/foreign-national-dscr-loans/",
    "dscr-loans": "/dscr-rental-loans/",
}
SLUGS = "|".join(sorted(map(re.escape, MAP), key=len, reverse=True))
HREF_RE = re.compile(
    r'href="(?:https?://(?:www\.)?westcoastcapitalmortgage\.com)?(?:\.\./)*/?(?P<slug>' + SLUGS + r')(?:\.html)?(?P<q>\?[^"#]*)?(?:#[^"]*)?"',
    re.I,
)
DSCR_DIR_RE = re.compile(r'href="(?:https?://(?:www\.)?westcoastcapitalmortgage\.com)?(?:\.\./)*/?loans/dscr/[^"]*"', re.I)


def target(m: re.Match) -> str:
    slug = m.group("slug").lower()
    q = m.group("q") or ""
    if slug == "dscr-loans" and "state=fl" in q.lower():
        return f'href="{WCCI}/florida/"'
    return f'href="{WCCI}{MAP[slug]}"'


def main() -> int:
    changed = links = 0
    for path in PUBLISH.rglob("*.html"):
        text = path.read_text(encoding="utf-8")
        new, n1 = HREF_RE.subn(target, text)
        new, n2 = DSCR_DIR_RE.subn(f'href="{WCCI}/dscr-rental-loans/"', new)
        if n1 or n2:
            path.write_text(new, encoding="utf-8")
            changed += 1
            links += n1 + n2
    sm = PUBLISH / "sitemap.xml"
    if sm.exists():
        s = sm.read_text(encoding="utf-8")
        urls = re.findall(r"<url>.*?</url>", s, re.S)
        drop = [u for u in urls if re.search(r"<loc>https://westcoastcapitalmortgage\.com/(?:(?:" + SLUGS + r")(?:\.html)?|loans/dscr/[^<]*)</loc>", u, re.I)]
        for u in drop:
            s = s.replace(u, "")
        s = re.sub(r"\n\s*\n", "\n", s)
        sm.write_text(s, encoding="utf-8")
    else:
        drop = []
    print(f"Investor links -> WCCI: {links} links in {changed} files; {len(drop)} sitemap URLs removed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
