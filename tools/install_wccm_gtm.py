#!/usr/bin/env python3
"""Install WCCM tracking on production HTML documents.

The publish tree contains normal pages plus a few redirect/legacy .html stubs.
Normal documents receive GTM plus the Google Ads base tag. The Ads tag also
listens for the site's existing `wccm_lead_submit` dataLayer event and sends the
Google Ads `WCCM - Mortgage Lead` conversion only after a form was accepted.
When OPENAI_PIXEL_ID is set, the OpenAI Ads (ChatGPT ads) measurement pixel is
installed right after the Google Ads block and reports the same accepted
`wccm_lead_submit` events as `lead_created`.
Nonstandard stubs are skipped, while critical lead and paid-search pages are
explicitly required to contain both tracking layers.
"""
from __future__ import annotations

import re
from pathlib import Path

GTM_ID = "GTM-K2X3X454"
GOOGLE_ADS_ID = "AW-18417657219"
GOOGLE_ADS_LEAD_DESTINATION = "AW-18417657219/LiA7CPWd4eocEIPLnM5E"
# GA4 shares the same gtag.js loader as Ads (one library, two config calls).
GA4_ID = "G-GB57YWMKBH"
# Keep in step with the script.js stamp in tools/install_wccm_ads_readiness.py.
ASSET_VERSION = "20261220-state-routing"
BANK_STATEMENT_ASSET_VERSION = "20261220-bank-disclosure"
ADS_BLOCK_START = "<!-- Google tag (gtag.js) - Google Ads -->"
ADS_BLOCK_END = "<!-- End Google tag - Google Ads -->"
# OpenAI Ads Manager > Conversions > data source (pixel) ID. Empty = not installed.
OPENAI_PIXEL_ID = "SJQeDxdLY3Jhg74ed29uyH"
OPENAI_BLOCK_START = "<!-- OpenAI Ads pixel -->"
OPENAI_BLOCK_END = "<!-- End OpenAI Ads pixel -->"
# Meta Events Manager > dataset (pixel) ID. Empty = not installed.
META_PIXEL_ID = "2219426878697742"
META_BLOCK_START = "<!-- Meta pixel -->"
META_BLOCK_END = "<!-- End Meta pixel -->"

GTM_HEAD_SNIPPET = f"""<!-- Google Tag Manager -->
<script>(function(w,d,s,l,i){{w[l]=w[l]||[];w[l].push({{'gtm.start':
new Date().getTime(),event:'gtm.js'}});var f=d.getElementsByTagName(s)[0],
j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src=
'https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);
}})(window,document,'script','dataLayer','{GTM_ID}');</script>
<!-- End Google Tag Manager -->"""

GTM_BODY_SNIPPET = f"""<!-- Google Tag Manager (noscript) -->
<noscript><iframe src="https://www.googletagmanager.com/ns.html?id={GTM_ID}"
height="0" width="0" style="display:none;visibility:hidden"></iframe></noscript>
<!-- End Google Tag Manager (noscript) -->"""

GOOGLE_ADS_HEAD_SNIPPET = f"""{ADS_BLOCK_START}
<script async src="https://www.googletagmanager.com/gtag/js?id={GOOGLE_ADS_ID}"></script>
<script>
window.dataLayer=window.dataLayer||[];
window.gtag=window.gtag||function(){{window.dataLayer.push(arguments);}};

/* Direct WCCM lead conversion. Keep this conversion out of GTM unless this
   direct implementation is removed, so the same lead cannot be counted twice. */
(function(){{
  if(window.__wccmAdsLeadConversionHook)return;
  window.__wccmAdsLeadConversionHook=true;
  window.__wccmAdsLeadCursor=0;
  window.__wccmAdsLeadSentIds=window.__wccmAdsLeadSentIds||{{}};
  var safePagePath=function(){{
    var path=(window.location.pathname||'/').replace(/[/]index[.]html$/i,'/').replace(/[.]html$/i,'');
    return (path.length<=160&&new RegExp('^[/a-z0-9-]+$','i').test(path))?path:'/';
  }};
  var scan=function(){{
    var dl=window.dataLayer||[];
    while(window.__wccmAdsLeadCursor<dl.length){{
      var item=dl[window.__wccmAdsLeadCursor++];
      /* Taps on our phone numbers and on the loan application link, for GA4 only:
         they are not Google Ads conversions. The number sent is ours, digits only. */
      if(item&&item.event==='wccm_phone_click'&&!item.__wccmGa4Sent){{
        item.__wccmGa4Sent=true;
        window.gtag('event','click_call',{{
          'send_to':'{GA4_ID}',
          'phone_number':String(item.phone_number||'').replace(new RegExp('[^0-9]','g'),'').slice(0,15),
          'page_path':safePagePath()
        }});
        continue;
      }}
      if(item&&item.event==='wccm_application_start'&&!item.__wccmGa4Sent){{
        item.__wccmGa4Sent=true;
        window.gtag('event','application_start',{{
          'send_to':'{GA4_ID}',
          'page_path':safePagePath()
        }});
        continue;
      }}
      if(item&&item.event==='wccm_lead_submit'&&!item.__wccmAdsLeadSent){{
        item.__wccmAdsLeadSent=true;
        var leadEventId=item.lead_event_id||'';
        if(leadEventId&&window.__wccmAdsLeadSentIds[leadEventId])continue;
        if(leadEventId)window.__wccmAdsLeadSentIds[leadEventId]=true;
        window.gtag('event','conversion',{{
          'send_to':'{GOOGLE_ADS_LEAD_DESTINATION}',
          'value':1.0,
          'currency':'USD',
          'transaction_id':leadEventId
        }});
        /* Only emit known mortgage categories and technical form/page identifiers.
           Never send borrower text, contact fields, or URL query parameters to GA4. */
        var knownPrograms=[
          'General mortgage inquiry','Jumbo','DSCR / Investor',
          'Self-employed','Bank Statement / Self-Employed','HELOC / Home Equity',
          'Condo','Foreign National','Mortgage Second Opinion',
          'Investor Loans','Fix & Flip','Ground-Up Construction','Bridge',
          'Rental Portfolio','Multifamily Bridge'
        ];
        var rawProgram=typeof item.program_interest==='string'?item.program_interest:'';
        /* The Florida lead funnel prefixes otherwise approved mortgage categories.
           Retain that market context while still rejecting arbitrary or personal text. */
        var floridaPrefix='Florida / ';
        var isFlorida=rawProgram.indexOf(floridaPrefix)===0;
        var baseProgram=isFlorida?rawProgram.slice(floridaPrefix.length):rawProgram;
        var safeProgram=knownPrograms.indexOf(baseProgram)>=0?
          (isFlorida?floridaPrefix:'')+baseProgram:'Other Mortgage Inquiry';
        var rawForm=typeof item.form_name==='string'?item.form_name:'';
        var safeForm=(rawForm.length>0&&rawForm.length<=64&&new RegExp('^[a-z0-9-]+$').test(rawForm))?rawForm:'lead_form';
        var rawPath=(window.location.pathname||'/').replace(/[/]index[.]html$/i,'/').replace(/[.]html$/i,'');
        var safePath=(rawPath.length<=160&&new RegExp('^[/a-z0-9-]+$','i').test(rawPath))?rawPath:'/';
        window.gtag('event','generate_lead',{{
          'send_to':'{GA4_ID}',
          'value':1.0,
          'currency':'USD',
          'lead_event_id':leadEventId,
          'form_name':safeForm,
          'program_interest':safeProgram,
          'page_path':safePath
        }});
      }}
    }}
  }};
  var dl=window.dataLayer=window.dataLayer||[];
  if(typeof dl.push==='function'&&!dl.__wccmAdsPushWrapped){{
    var origPush=dl.push;
    dl.push=function(){{
      var res=origPush.apply(dl,arguments);
      try{{scan();}}catch(e){{}}
      return res;
    }};
    dl.__wccmAdsPushWrapped=true;
  }}
  window.__wccmAdsLeadScanner=setInterval(scan,5000);
  /* A tap on the application link leaves the page: read the queue right after
     the click instead of waiting for the next tick. */
  if(typeof document!=='undefined'&&document.addEventListener){{
    document.addEventListener('click',function(){{setTimeout(scan,0);}});
  }}
}})();

window.gtag('js',new Date());
window.gtag('config','{GOOGLE_ADS_ID}');
window.gtag('config','{GA4_ID}');
</script>
{ADS_BLOCK_END}"""

OPENAI_PIXEL_HEAD_SNIPPET = f"""{OPENAI_BLOCK_START}
<script>
(function(w,d,s,u){{
  if(w.oaiq)return;
  var q=function(){{q.q.push(arguments);}};
  q.q=[];
  w.oaiq=q;
  var js=d.createElement(s);js.async=true;js.src=u;
  var f=d.getElementsByTagName(s)[0];f.parentNode.insertBefore(js,f);
}})(window,document,"script","https://bzrcdn.openai.com/sdk/oaiq.min.js");
window.oaiq("init",{{pixelId:"{OPENAI_PIXEL_ID}"}});

/* Same accepted-lead signal as the Google Ads block; lead_event_id doubles as
   the OpenAI event_id so a resent lead is deduplicated. */
(function(){{
  if(window.__wccmOpenAiLeadHook)return;
  window.__wccmOpenAiLeadHook=true;
  window.__wccmOpenAiLeadCursor=0;
  window.__wccmOpenAiLeadSentIds=window.__wccmOpenAiLeadSentIds||{{}};
  var scan=function(){{
    var dl=window.dataLayer||[];
    while(window.__wccmOpenAiLeadCursor<dl.length){{
      var item=dl[window.__wccmOpenAiLeadCursor++];
      if(!item||item.event!=='wccm_lead_submit'||item.__wccmOpenAiLeadSent)continue;
      item.__wccmOpenAiLeadSent=true;
      var leadEventId=item.lead_event_id||'';
      if(leadEventId&&window.__wccmOpenAiLeadSentIds[leadEventId])continue;
      if(leadEventId)window.__wccmOpenAiLeadSentIds[leadEventId]=true;
      window.oaiq("measure","lead_created",{{type:"customer_action"}},
        leadEventId?{{event_id:leadEventId}}:undefined);
    }}
  }};
  var dl=window.dataLayer=window.dataLayer||[];
  if(typeof dl.push==='function'&&!dl.__wccmOpenAiPushWrapped){{
    var origPush=dl.push;
    dl.push=function(){{
      var res=origPush.apply(dl,arguments);
      try{{scan();}}catch(e){{}}
      return res;
    }};
    dl.__wccmOpenAiPushWrapped=true;
  }}
  setInterval(scan,5000);
}})();
</script>
{OPENAI_BLOCK_END}"""

META_PIXEL_HEAD_SNIPPET = f"""{META_BLOCK_START}
<script>
(function(w,d,s,u){{
  /* Financial-services pilot: only the public home page, no query strings,
     explicit advertising consent, and no form or loan conversion events. */
  if(w.fbq||navigator.globalPrivacyControl===true)return;
  if(w.location.hostname!=='westcoastcapitalmortgage.com'&&w.location.hostname!=='www.westcoastcapitalmortgage.com')return;
  if(w.location.pathname!=='/'&&w.location.pathname!=='/index.html')return;
  if(w.location.search||w.location.hash)return;
  function start(){{
  if(w.fbq||navigator.globalPrivacyControl===true)return;
  var n=w.fbq=function(){{n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments);}};
  if(!w._fbq)w._fbq=n;
  n.push=n;n.loaded=true;n.version='2.0';n.queue=[];
  var js=d.createElement(s);js.async=true;js.src=u;
  var f=d.getElementsByTagName(s)[0];f.parentNode.insertBefore(js,f);
  w.fbq('set','autoConfig',false,'{META_PIXEL_ID}');
  w.fbq('init','{META_PIXEL_ID}');
  w.fbq('track','PageView');

  }}
  function preferences(){{
    var isMob=(typeof w.innerWidth==='number'&&w.innerWidth<=760);
    var box=d.createElement('div');
    box.setAttribute('role','group');
    box.setAttribute('aria-label','Advertising privacy preferences');
    box.style.cssText=isMob
      ?'position:fixed;bottom:78px;left:12px;right:12px;max-width:none;padding:14px 16px;background:#fff;color:#0b2345;border:1px solid #d5dce4;border-radius:10px;z-index:9999;font:13.5px/1.5 Inter,system-ui,-apple-system,sans-serif;box-shadow:0 12px 32px rgba(11,35,69,.18)'
      :'position:fixed;bottom:16px;right:16px;left:auto;max-width:360px;padding:16px 18px;background:#fff;color:#0b2345;border:1px solid #d5dce4;border-radius:10px;z-index:9999;font:13.5px/1.5 Inter,system-ui,-apple-system,sans-serif;box-shadow:0 12px 32px rgba(11,35,69,.16)';
    var text=d.createElement('p');text.style.cssText='margin:0 0 12px;color:#0b2345';text.textContent='Optional advertising measurement: allow Meta to receive a visit to this public homepage? We do not send loan or application details.';box.appendChild(text);
    var actions=d.createElement('div');actions.style.cssText='display:flex;gap:8px;justify-content:flex-end';
    var yes=d.createElement('button');yes.type='button';yes.textContent='Allow';yes.style.cssText='min-height:38px;padding:8px 16px;border-radius:6px;border:1px solid #0073e6;background:#0073e6;color:#fff;font:inherit;font-weight:600;font-size:13px;cursor:pointer';
    var no=d.createElement('button');no.type='button';no.textContent='Decline';no.style.cssText='min-height:38px;padding:8px 16px;border-radius:6px;border:1px solid #cfd6de;background:#fff;color:#0b2345;font:inherit;font-weight:600;font-size:13px;cursor:pointer';
    yes.addEventListener('click',function(){{box.remove();start();}});
    no.addEventListener('click',function(){{box.remove();}});
    actions.appendChild(yes);actions.appendChild(no);box.appendChild(actions);d.body.appendChild(box);
  }}
  if(d.readyState==='loading')d.addEventListener('DOMContentLoaded',preferences,{{once:true}});else preferences();
}})(window,document,"script","https://connect.facebook.net/en_US/fbevents.js");
</script>
{META_BLOCK_END}"""

HEAD_TAG_RE = re.compile(r"<head(?:\s[^>]*)?>", re.IGNORECASE)
BODY_TAG_RE = re.compile(r"<body(?:\s[^>]*)?>", re.IGNORECASE)
GTM_ID_RE = re.compile(r"GTM-[A-Z0-9]+", re.IGNORECASE)
ADS_ID_RE = re.compile(r"AW-[0-9]+", re.IGNORECASE)
INLINE_SCRIPT_RE = re.compile(r"<script\b[^>]*>(.*?)</script\s*>", re.I | re.S)
SCRIPT_ASSET_RE = re.compile(
    r"<script\b([^>]*?)\bsrc=([\"'])([^\"']*script\.js)(?:\?[^\"']*)?\2",
    re.IGNORECASE,
)
STYLE_ASSET_RE = re.compile(
    r"(<link\b[^>]*\bhref=[\"'][^\"']*styles\.css)(?:\?[^\"']*)?([\"'])",
    re.IGNORECASE,
)
# Cloudflare lets browsers keep i18n.js for hours; a versioned URL makes new
# translations reach returning visitors right after a deploy.
I18N_ASSET_RE = re.compile(
    r"<script\b([^>]*?)\bsrc=([\"'])([^\"']*i18n(?:-investor)?\.js)(?:\?[^\"']*)?\2",
    re.IGNORECASE,
)


def _stamp_deferred_script(match: re.Match[str], version: str) -> str:
    attrs = match.group(1).strip()
    quote, src = match.group(2), match.group(3)
    if "defer" not in attrs.lower():
        attrs = f"defer {attrs}".strip()
    return f"<script {attrs} src={quote}{src}?v={version}{quote}"

CRITICAL_PAGES = (
    "index.html",
    "bank-statement-loans.html",
    "self-employed-borrowers.html",
    "jumbo-loans.html",
    "dscr-loans.html",
    "loans/jumbo/los-angeles-county.html",
    "investor-loans.html",
    "fix-and-flip-loans.html",
    "ground-up-construction-loans.html",
    "bridge-loans.html",
    "rental-portfolio-loans.html",
    "multifamily-bridge-loans.html",
)


def verify_gtm_bootstrap(text: str, path: Path) -> None:
    """Reject damaged or duplicate loaders instead of checking only the ID."""
    blocks = [code for code in INLINE_SCRIPT_RE.findall(text)
              if "googletagmanager.com/gtm.js" in code]
    expected = INLINE_SCRIPT_RE.search(GTM_HEAD_SNIPPET).group(1)
    if len(blocks) != 1 or re.sub(r"\s+", "", blocks[0]) != re.sub(r"\s+", "", expected):
        raise SystemExit(f"GTM bootstrap missing, duplicated or modified: {path}")


def replace_ads_block(text: str) -> tuple[str, bool]:
    """Install or upgrade the authoritative direct Google Ads block."""
    start = text.find(ADS_BLOCK_START)
    end = text.find(ADS_BLOCK_END)
    if start >= 0 and end >= start:
        end += len(ADS_BLOCK_END)
        existing = text[start:end]
        if existing == GOOGLE_ADS_HEAD_SNIPPET:
            return text, False
        return text[:start] + GOOGLE_ADS_HEAD_SNIPPET + text[end:], True

    marker = "<!-- End Google Tag Manager -->"
    pos = text.find(marker)
    if pos >= 0:
        pos += len(marker)
        return text[:pos] + "\n" + GOOGLE_ADS_HEAD_SNIPPET + text[pos:], True

    head = HEAD_TAG_RE.search(text)
    if not head:
        return text, False
    return text[: head.end()] + "\n" + GOOGLE_ADS_HEAD_SNIPPET + text[head.end() :], True


def replace_openai_block(text: str) -> tuple[str, bool]:
    """Install, upgrade or (with no pixel ID) remove the OpenAI Ads pixel block."""
    start = text.find(OPENAI_BLOCK_START)
    end = text.find(OPENAI_BLOCK_END)
    if start >= 0 and end >= start:
        end += len(OPENAI_BLOCK_END)
        if not OPENAI_PIXEL_ID:
            return text[:start].rstrip("\n") + text[end:], True
        if text[start:end] == OPENAI_PIXEL_HEAD_SNIPPET:
            return text, False
        return text[:start] + OPENAI_PIXEL_HEAD_SNIPPET + text[end:], True
    if not OPENAI_PIXEL_ID:
        return text, False

    # Keep it next to the Google Ads block, which inject() installs first.
    pos = text.find(ADS_BLOCK_END)
    if pos < 0:
        return text, False
    pos += len(ADS_BLOCK_END)
    return text[:pos] + "\n" + OPENAI_PIXEL_HEAD_SNIPPET + text[pos:], True


def replace_meta_block(text: str) -> tuple[str, bool]:
    """Install, upgrade or (with no pixel ID) remove the Meta pixel block."""
    start = text.find(META_BLOCK_START)
    end = text.find(META_BLOCK_END)
    if start >= 0 and end >= start:
        end += len(META_BLOCK_END)
        if not META_PIXEL_ID:
            return text[:start].rstrip("\n") + text[end:], True
        if text[start:end] == META_PIXEL_HEAD_SNIPPET:
            return text, False
        return text[:start] + META_PIXEL_HEAD_SNIPPET + text[end:], True
    if not META_PIXEL_ID:
        return text, False

    # Last of the three: after the OpenAI block when there is one, else after Google Ads.
    marker = OPENAI_BLOCK_END if OPENAI_BLOCK_END in text else ADS_BLOCK_END
    pos = text.find(marker)
    if pos < 0:
        return text, False
    pos += len(marker)
    return text[:pos] + "\n" + META_PIXEL_HEAD_SNIPPET + text[pos:], True


def inject(path: Path) -> tuple[bool, str | None]:
    text = path.read_text(encoding="utf-8")
    lower = text.lower()

    # Some legacy .html files are redirect/fragment stubs rather than documents.
    if "<html" not in lower and "<!doctype html" not in lower:
        return False, "non-document"

    head = HEAD_TAG_RE.search(text)
    body = BODY_TAG_RE.search(text)
    if not head or not body:
        return False, "nonstandard-document"

    # Never silently install alongside a different GTM container.
    if "googletagmanager.com/gtm.js" in text or "googletagmanager.com/ns.html" in text:
        ids = {m.upper() for m in GTM_ID_RE.findall(text)}
        if ids and ids != {GTM_ID}:
            raise SystemExit(f"Conflicting GTM container(s) in {path}: {sorted(ids)}")

    # Never silently install alongside a different direct Google Ads tag.
    if "googletagmanager.com/gtag/js" in text:
        ads_ids = {m.upper() for m in ADS_ID_RE.findall(text)}
        if ads_ids and GOOGLE_ADS_ID not in ads_ids:
            raise SystemExit(f"Conflicting Google Ads tag(s) in {path}: {sorted(ads_ids)}")

    changed = False
    if "googletagmanager.com/gtm.js" not in text:
        head = HEAD_TAG_RE.search(text)
        text = text[: head.end()] + "\n" + GTM_HEAD_SNIPPET + text[head.end() :]
        changed = True

    text, ads_changed = replace_ads_block(text)
    text, openai_changed = replace_openai_block(text)
    text, meta_changed = replace_meta_block(text)
    changed = changed or ads_changed or openai_changed or meta_changed

    # Bust stale browser/CDN copies whenever the shared lead form or its styles
    # change. The build applies this consistently to every deployable page.
    # tools/install_wccm_ads_readiness.py runs after this script and stamps
    # script.js again; keep its Bank Statement override in step here.
    asset_version = BANK_STATEMENT_ASSET_VERSION if path.name == "bank-statement-loans.html" else ASSET_VERSION
    text, script_versioned = SCRIPT_ASSET_RE.subn(
        lambda match: _stamp_deferred_script(match, asset_version), text
    )
    text, style_versioned = STYLE_ASSET_RE.subn(
        lambda match: f"{match.group(1)}?v={asset_version}{match.group(2)}", text
    )
    text, i18n_versioned = I18N_ASSET_RE.subn(
        lambda match: _stamp_deferred_script(match, ASSET_VERSION), text
    )
    changed = changed or bool(script_versioned) or bool(style_versioned) or bool(i18n_versioned)

    if "googletagmanager.com/ns.html" not in text:
        body = BODY_TAG_RE.search(text)
        text = text[: body.end()] + "\n" + GTM_BODY_SNIPPET + text[body.end() :]
        changed = True

    required = (
        GTM_ID,
        "googletagmanager.com/gtm.js",
        "googletagmanager.com/ns.html",
        GOOGLE_ADS_ID,
        f"gtag/js?id={GOOGLE_ADS_ID}",
        GOOGLE_ADS_LEAD_DESTINATION,
        GA4_ID,
        "wccm_lead_submit",
    )
    if not all(token in text for token in required):
        raise SystemExit(f"Tracking verification failed for {path}")

    verify_gtm_bootstrap(text, path)

    if changed:
        path.write_text(text, encoding="utf-8")
    return changed, None


def verify_critical(path: Path) -> None:
    if not path.is_file():
        raise SystemExit(f"Critical WCCM page missing: {path}")
    text = path.read_text(encoding="utf-8")
    required = (
        GTM_ID,
        "googletagmanager.com/gtm.js",
        "googletagmanager.com/ns.html",
        GOOGLE_ADS_ID,
        f"gtag/js?id={GOOGLE_ADS_ID}",
        GOOGLE_ADS_LEAD_DESTINATION,
        GA4_ID,
        "wccm_lead_submit",
    )
    if OPENAI_PIXEL_ID:
        required += (OPENAI_PIXEL_ID, "bzrcdn.openai.com/sdk/oaiq.min.js")
    if META_PIXEL_ID:
        required += (META_PIXEL_ID, "connect.facebook.net/en_US/fbevents.js")
    if not all(token in text for token in required):
        raise SystemExit(f"Critical WCCM page is not fully instrumented: {path}")


def main() -> int:
    repo = Path(__file__).resolve().parents[1]
    publish = repo / "wccm-corporate"
    pages = sorted(publish.rglob("*.html"))
    if not pages:
        raise SystemExit(f"No HTML pages found under {publish}")

    changed = 0
    installed_docs = 0
    skipped_non_document = 0
    skipped_nonstandard = 0

    for page in pages:
        page_changed, skip_reason = inject(page)
        if skip_reason == "non-document":
            skipped_non_document += 1
            continue
        if skip_reason == "nonstandard-document":
            skipped_nonstandard += 1
            continue
        installed_docs += 1
        changed += int(page_changed)

    for rel in CRITICAL_PAGES:
        verify_critical(publish / rel)

    print(
        f"WCCM tracking GTM={GTM_ID} Ads={GOOGLE_ADS_ID} GA4={GA4_ID}: "
        f"verified={installed_docs}, changed={changed}, "
        f"non_document_stubs={skipped_non_document}, "
        f"nonstandard_stubs={skipped_nonstandard}, "
        f"critical_pages={len(CRITICAL_PAGES)}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
