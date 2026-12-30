"""Make the public build consistent after the page and tracking generators run."""
from pathlib import Path
import json
import re

ROOT = Path(__file__).resolve().parents[1] / 'wccm-corporate'
CHECKLISTS = {
    'bank-statement-loans': 'Identify the accounts you use for business, business ownership and recurring deposits. Ask which statements, expense records and reserves the lender will review.',
    'conventional-loans': 'Compare cash at closing, monthly payment and mortgage insurance. Ask which conditions apply to cancellation of mortgage insurance.',
    'fha-loans': 'Check the local loan limit, mortgage insurance costs, property condition and whether the home will be your primary residence.',
    'heloc': 'Have your estimated home value and current loan balance ready. Compare the draw period, rate adjustments, fees and repayment schedule. State rules apply.',
    'investment-property-loans': 'Tell us the investment property location, intended use and exit plan. We review business-purpose projects in all 50 states, subject to lender and location requirements.',
    'jumbo-loans': 'Compare the amount you need with the county loan limit. Ask how reserves, documentation, occupancy and property type affect the available options.',
    'non-qm-loans': 'Review how you document income and assets. Alternative documentation can affect rates, fees, required reserves and the amount you can borrow.',
    'self-employed-borrowers': 'Describe how you pay yourself and how long you have owned the business. Ask which tax returns, business statements or income records are needed.',
    'va-loans': 'Check your Certificate of Eligibility, available entitlement, occupancy and possible funding fee. Ask about exemptions and estimated cash to close.',
}
INVESTMENT = 'We review business-purpose real estate projects in all 50 states. Programs vary by lender and location.'
REPLACE = {
    'West Coast Capital Mortgage &middot; NMLS #2817729': 'West Coast Capital Mortgage Inc. &middot; Company NMLS #2817729',
    'West Coast Capital Mortgage &mdash; NMLS #2817729': 'West Coast Capital Mortgage Inc. &mdash; Company NMLS #2817729',
    'West Coast Capital Mortgage. NMLS #2817729': 'West Coast Capital Mortgage Inc. Company NMLS #2817729',
    '"legalName": "West Coast Capital Mortgage"': '"legalName": "West Coast Capital Mortgage Inc."',
    '"legalName":"West Coast Capital Mortgage"': '"legalName":"West Coast Capital Mortgage Inc."',
    "Today's Rates</a>": 'Rate Review</a>',
    "Today&rsquo;s Rates</a>": 'Rate Review</a>',
    'Sample Rates</a>': 'Rate Review</a>',
    'Investment property loans for investors and developers in many states:': 'Business-purpose project review in all 50 states. Ask about',
    'investment property loans in many states across the U.S.': 'business-purpose project review in all 50 states, subject to lender and location requirements.',
    'Fix and flip, construction, bridge and rental loans in many states across the U.S.: our term sheet, our team and our borrower portal, with our private lender behind every loan.': INVESTMENT,
    'Many states across the U.S. Check availability for your property on': INVESTMENT + ' Check availability for your property on',
    'Many other states, at West Coast Capital Investment.': 'All 50 states for project review at West Coast Capital Investment.',
    'Many states</b><span>across the U.S., confirmed for each property': '50 states</b><span>for project review, subject to lender requirements',
    'loans for investors in many states across the U.S., closed in your LLC or corporation.': 'loans for investors. ' + INVESTMENT,
    'Investment property loans are available in many states across the U.S.': INVESTMENT,
    'investment property loans are available in many states across the U.S.': 'business-purpose projects are reviewed in all 50 states, subject to lender and location requirements.',
    'DSCR loans in many states across the U.S., compared across our wholesale lenders.': 'Submit a DSCR scenario in any of the 50 states for lender review.',
    'In many states, yes. West Coast Capital Mortgage reviews eligible DSCR investment-property scenarios across the U.S.': 'We review DSCR scenarios in all 50 states. Program availability depends on the property and lender.',
    'We also lend in many other states.': INVESTMENT,
    'West Coast Capital Mortgage in Los Angeles offers hard money loans across Los Angeles County, the rest of California and many other states: fix and flip, bridge and construction loans.': 'West Coast Capital Mortgage Inc. reviews fix and flip, bridge and construction projects in Los Angeles County and across California. ' + INVESTMENT,
    'Statewide in California <small>and in many other states</small>': '50 states <small>for project review</small>',
    'statewide in California and in many other states</small>': 'project review in all 50 states</small>',
}
NOTICE = '<a href="/texas#texas-consumer-notice" style="display:inline-block;margin-right:18px;text-decoration:underline">Texas Consumer Complaint and Recovery Fund Notice</a>'
PATTERN = re.compile(r'<form\b[^>]*\bname="partial-lead"[^>]*>.*?</form>', re.S | re.I)
for page in ROOT.rglob('*.html'):
    html = page.read_text(encoding='utf-8')
    original = html
    html = html.replace("styles.css?v=20261220-state-routing", "styles.css?v=20261229-no-pegasus-bar")
    html = PATTERN.sub('',html)
    if page.name == 'texas.html' and 'mortgage-company-complaint-recovery-fund-notice/' not in html:
        html = html.replace('<p><strong>CONSUMERS WISHING', '<p><a href="https://www.sml.texas.gov/download/mortgage-company-complaint-recovery-fund-notice/" style="text-decoration:underline">Texas Department of Savings and Mortgage Lending · Official consumer complaint notice</a></p>\n    <p><strong>CONSUMERS WISHING', 1)
    if page.stem in CHECKLISTS:
        html = re.sub(r'^ *<div class="grid grid-4"><div class="card center">[^\n]*Best available terms across our wholesale lenders, September 2026[^\n]*</p> *$',
                      '<div class="card"><h2>What to review</h2><p>'+CHECKLISTS[page.stem]+'</p></div>',html,flags=re.M)
    for old, new in REPLACE.items():
        html = html.replace(old,new)
    if '/texas#texas-consumer-notice' not in html:
        html = html.replace('<nav aria-label="Legal">','<nav aria-label="Legal">\n          '+NOTICE)
    # Keep the contact methods in sync. Collapse paired old office/direct labels.
    html = re.sub(r'<b>Office(?: / Loan Officer Questions)?:</b>\s*<a href="tel:3106541577">310-654-1577</a><br><b>Anatoliy Direct:</b>', '<b>Call:</b>',html)
    html = html.replace('3106541577','3106865053').replace('310-654-1577','310-686-5053').replace('(310) 654-1577','(310) 686-5053')
    html = re.sub(r'(<a\b[^<>]*?\bhref=")/?(?:index[.]html)(?=["?#])',r'\1/',html) if page.parent==ROOT else html
    if page.parent==ROOT:
        html = re.sub(r'(<a\b[^<>]*?\bhref=")/?(buy|contact)[.]html(?=["?#])',r'\1/\2',html)
    if 'Best available terms across our wholesale lenders, September 2026' in html or 'name="partial-lead"' in html:
        raise ValueError('Stale disclosure or legacy form in '+str(page))
    if html != original:
        page.write_text(html,encoding='utf-8')

# Currency examples are retained in version control only.
(ROOT/'assets'/'rates.json').unlink(missing_ok=True)
# Add translations alongside those generated on source pages.
WORDS = {
    "Where is your home?": ["¿En qué estado está su vivienda?", "В каком штате находится жильё?", "房屋在哪个州？"],
    "Choose a state to explore buying a home, refinancing or using your equity.": ["Elija un estado para explorar la compra, la refinanciación o el uso del capital de su vivienda.", "Выберите штат, чтобы обсудить покупку, рефинансирование или кредит под залог жилья.", "请选择所在州，了解购房、再融资或房屋净值贷款。"],
    "Investment project in any of the 50 states?": ["¿Tiene un proyecto de inversión en uno de los 50 estados?", "Инвестиционный проект в любом из 50 штатов?", "在美国任一州有投资项目？"],
    "Loan officers: we are recruiting in CA, FL and TX.": ["Originadores de préstamos: buscamos en CA, FL y TX.", "MLO: набираем в CA, FL и TX.", "招募贷款专员：加州、佛州和德州。"],
    "$99/month for the first 100 approved members. No percentage split.": ["$99 al mes para los primeros 100 miembros aprobados. Sin reparto porcentual.", "$99 в месяц для первых 100 одобренных участников. Без процента со сделки.", "前100名获批会员每月$99，不按比例抽成。"],
    "See what you get →": ["Vea qué incluye →", "Что вы получаете →", "查看会员内容 →"],
    "Explore financing →": ["Ver financiación →", "Посмотреть варианты →", "查看融资方案 →"],
    "Property state": ["Estado de la propiedad", "Штат объекта", "房产所在州"],
    "Select a state": ["Elija un estado", "Выберите штат", "请选择州"],
    "Rate Review": ["Revisión de tasas", "Сравнение ставок", "比较利率"],
    "Review your purchase budget and the documents you may need.": ["Revise su presupuesto y los documentos que puede necesitar.", "Уточните бюджет покупки и перечень документов.", "了解购房预算和所需资料。"],
    "We review business-purpose projects in all 50 states. Options vary by lender, location and project.": ["Revisamos proyectos comerciales en los 50 estados. Las opciones varían por prestamista, ubicación y proyecto.", "Рассматриваем бизнес-проекты во всех 50 штатах. Условия зависят от кредитора, объекта и региона.", "我们在全美50个州评估商业用途项目。方案取决于贷款机构、地点及具体项目。"],
    INVESTMENT: ["Revisamos proyectos de inversión inmobiliaria en los 50 estados. Los programas varían según el prestamista y la ubicación.", "Рассматриваем инвестиционные проекты во всех 50 штатах. Доступность программ зависит от кредитора и региона.", "我们在全美50个州评估商业房地产投资项目。具体方案取决于贷款机构和地点。"],
    "How will you use the property?": ["¿Cómo usará la propiedad?", "Как будет использоваться жильё?", "房产用途是什么？"],
    "Home equity / HELOC": ["Capital de vivienda / HELOC", "Кредит под залог жилья / HELOC", "房屋净值贷款 / HELOC"],
}
dictionary = ROOT / 'i18n-dict.js'
js = dictionary.read_text(encoding='utf-8')
if '/* Mortgage state routes */' not in js:
    for name, table in [('ZH',{k:v[2] for k,v in WORDS.items()}),('DICT',{k:v[:2] for k,v in WORDS.items()})]:
        start = 'var '+name+' = {'
        js = js.replace(start,start+'\n    /* Mortgage state routes */\n'+json.dumps(table,ensure_ascii=False,indent=4)[1:-1]+',\n',1)
    dictionary.write_text(js,encoding='utf-8')
