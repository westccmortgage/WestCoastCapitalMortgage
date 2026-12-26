#!/usr/bin/env python3
"""Inject idempotent AI Strategy Advisor & Fix & Flip/DSCR Estimator CTAs on WCCM pages."""
from __future__ import annotations

import re
from pathlib import Path

PUBLISH_DIR = Path(__file__).resolve().parent.parent / "wccm-corporate"

TOPBAR_LINK = '<a href="https://walletwccm.com/" target="_blank" rel="noopener" data-cta="wallet-wccm-topbar">AI Advisor</a>'
TOPBAR_ANCHOR = '<a href="https://westcoastcapitalinvestment.com" rel="noopener" data-cta="wcci-site">Investment</a>'

HOME_AI_START = "<!-- WALLET-WCCM-AI-CARD:start -->"
HOME_AI_END = "<!-- WALLET-WCCM-AI-CARD:end -->"
HOME_AI_CARD = (
    HOME_AI_START
    + """
      <a class="mortgage-funnel-card" href="https://walletwccm.com/" target="_blank" rel="noopener noreferrer" data-cta="wallet-wccm-home-card">
        <span class="mortgage-funnel-meta"><b>AI</b><b>60-SEC STRATEGY CHECK</b></span>
        <h2>Wallet WCCM AI Advisor</h2>
        <p>Estimate real Cash-to-Close and compare Non-QM, Bank Statement, DSCR &amp; HELOC paths with zero credit pull.</p>
        <span class="mortgage-funnel-action">LAUNCH AI ADVISOR <span aria-hidden="true">&rarr;</span></span>
      </a>
"""
    + HOME_AI_END
)

STRIP_START = "<!-- WCCM-AI-FUNNEL-STRIP:start -->"
STRIP_END = "<!-- WCCM-AI-FUNNEL-STRIP:end -->"
STRIP_RE = re.compile(re.escape(STRIP_START) + r".*?" + re.escape(STRIP_END), re.S)

INVESTOR_PAGES = {
    "fix-and-flip-loans.html",
    "dscr-loans.html",
    "investor-loans.html",
    "florida-dscr-loans.html",
    "miami-dscr-foreign-national-loans.html",
}
ADVISOR_PAGES = {
    "bank-statement-loans.html",
    "non-qm-loans.html",
    "heloc.html",
    "florida.html",
    "florida-bank-statement-loans.html",
    "florida-condo-financing.html",
    "florida-jumbo-loans.html",
    "boca-raton-mortgage-loans.html",
    "fort-lauderdale-broward-mortgage.html",
    "texas.html",
    "california-mortgage-locations.html",
}


def build_strip(is_investor: bool) -> str:
    if is_investor:
        eyebrow = "FREE 60-SECOND DEAL TOOLS · NO CREDIT PULL"
        heading = "Run your Fix &amp; Flip or DSCR numbers before paying for an appraisal"
        lead = (
            "Test purchase price, rehab budget, ARV, or rental cash flow in 60 seconds, "
            "or chat with our AI Mortgage Strategy Advisor for Non-QM &amp; Cash-to-Close options."
        )
        btn1 = '<a class="btn btn-lg btn-blue" href="https://westcoastcapitalinvestment.com/#calculator" target="_blank" rel="noopener noreferrer" data-cta="wcci-calc-strip">Open Fix &amp; Flip / DSCR Estimator &rarr;</a>'
        btn2 = '<a class="btn btn-lg btn-outline" href="https://walletwccm.com/" target="_blank" rel="noopener noreferrer" data-cta="wallet-wccm-strip">Try Wallet WCCM AI Advisor</a>'
    else:
        eyebrow = "FREE 60-SECOND AI ADVISOR · NO CREDIT PULL"
        heading = "Check your Non-QM, Bank Statement, DSCR or HELOC scenario in 60 seconds"
        lead = (
            "Use Wallet WCCM AI to estimate real Cash-to-Close and compare loan paths privately before applying, "
            "or run investor Fix &amp; Flip / DSCR deal numbers."
        )
        btn1 = '<a class="btn btn-lg btn-blue" href="https://walletwccm.com/" target="_blank" rel="noopener noreferrer" data-cta="wallet-wccm-strip">Launch Wallet WCCM AI Advisor &rarr;</a>'
        btn2 = '<a class="btn btn-lg btn-outline" href="https://westcoastcapitalinvestment.com/#calculator" target="_blank" rel="noopener noreferrer" data-cta="wcci-calc-strip">Fix &amp; Flip / DSCR Estimator</a>'

    return (
        f"\n{STRIP_START}\n"
        '<section class="bg-light" aria-label="Interactive AI mortgage tools" style="border-top:1px solid rgba(15,23,42,.08);padding:48px 0">'
        '<div class="wrap" style="max-width:860px;text-align:center">'
        f'<span class="eyebrow" style="color:var(--blue)">{eyebrow}</span>'
        f'<h2 style="margin-top:8px">{heading}</h2>'
        f'<p class="lead" style="margin:12px auto 24px;max-width:680px">{lead}</p>'
        f'<div class="btn-row" style="justify-content:center;gap:12px;flex-wrap:wrap">{btn1}{btn2}</div>'
        '<p style="margin-top:14px;font-size:.8rem;color:#64748b">Educational planning tools only; not a loan approval, rate quote, or commitment to lend. West Coast Capital Mortgage Inc. · NMLS #2817729.</p>'
        "</div></section>\n"
        f"{STRIP_END}\n"
    )


def update_home() -> int:
    path = PUBLISH_DIR / "index.html"
    if not path.is_file():
        return 0
    text = path.read_text(encoding="utf-8")
    orig = text

    if 'data-cta="wallet-wccm-topbar"' not in text and TOPBAR_ANCHOR in text:
        text = text.replace(TOPBAR_ANCHOR, TOPBAR_ANCHOR + "\n      " + TOPBAR_LINK, 1)

    card_re = re.compile(re.escape(HOME_AI_START) + r".*?" + re.escape(HOME_AI_END), re.S)
    if card_re.search(text):
        text = card_re.sub(HOME_AI_CARD, text, count=1)
    else:
        anchor = '<a class="mortgage-funnel-card" href="refinance.html">'
        if anchor in text:
            text = text.replace(anchor, HOME_AI_CARD + "\n      " + anchor, 1)

    if text != orig:
        path.write_text(text, encoding="utf-8")
        return 1
    return 0


def update_strips() -> int:
    changed = 0
    footer_anchor = '<footer class="site-footer">'
    for name in sorted(INVESTOR_PAGES | ADVISOR_PAGES):
        path = PUBLISH_DIR / name
        if not path.is_file():
            continue
        text = path.read_text(encoding="utf-8")
        orig = text
        strip = build_strip(name in INVESTOR_PAGES)
        if STRIP_RE.search(text):
            text = STRIP_RE.sub(strip.strip(), text, count=1)
        elif footer_anchor in text:
            text = text.replace(footer_anchor, strip + footer_anchor, 1)
        if text != orig:
            path.write_text(text, encoding="utf-8")
            changed += 1
    return changed


SATELLITE_HOMES = [
    Path(__file__).resolve().parent.parent / "californiamtg" / "index.html",
    Path(__file__).resolve().parent.parent / "beforejumboloan" / "index.html",
    Path(__file__).resolve().parent.parent / "kwestmortgage" / "index.html",
]

TRACKING_START = "<!-- WCCM-UNIFIED-TRACKING:start -->"
TRACKING_END = "<!-- WCCM-UNIFIED-TRACKING:end -->"
TRACKING_SNIPPET = (
    TRACKING_START
    + """
<script>(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src='https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);})(window,document,'script','dataLayer','GTM-K2X3X454');</script>
<script async src="https://www.googletagmanager.com/gtag/js?id=AW-18417657219"></script>
<script>window.dataLayer=window.dataLayer||[];function gtag(){window.dataLayer.push(arguments);}gtag('js',new Date());gtag('config','AW-18417657219');</script>
<script>!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init','1144514885230362');fbq('track','PageView');</script>
"""
    + TRACKING_END
)


def update_satellites() -> int:
    changed = 0
    for path in SATELLITE_HOMES:
        if not path.is_file():
            continue
        text = path.read_text(encoding="utf-8")
        orig = text
        if TRACKING_START not in text and "GTM-K2X3X454" not in text and "</head>" in text:
            text = text.replace("</head>", TRACKING_SNIPPET + "\n</head>", 1)
        strip = build_strip(False)
        if STRIP_RE.search(text):
            text = STRIP_RE.sub(strip.strip(), text, count=1)
        elif '<footer class="site-footer">' in text:
            text = text.replace('<footer class="site-footer">', strip + '<footer class="site-footer">', 1)
        if text != orig:
            path.write_text(text, encoding="utf-8")
            changed += 1
    return changed


def main() -> None:
    h = update_home()
    s = update_strips()
    sat = update_satellites()
    print(f"install_ai_funnel_ctas: home={h}, strips={s}, satellites={sat}")


if __name__ == "__main__":
    main()
