import fs from 'node:fs';

const file = 'california-jumbo-loan-limits-2027.html';
let html = fs.readFileSync(file, 'utf8');
const marker = '<h2>Key California county limits for 2027</h2>';
const id = 'early-845k-reference';

if (!html.includes(id)) {
  if (!html.includes(marker)) throw new Error('BeforeJumbo limit-table insertion marker not found');
  const block = `
    <div id="${id}" class="limit-callout">
      <p class="source-note"><strong>FHFA update &middot; November 24, 2026</strong></p>
      <h2 style="margin-top:.35rem">What changed from 2026</h2>
      <p>FHFA raised the one-unit baseline to <strong>$855,400</strong> (up $22,650 from $832,750 in 2026), with a high-cost ceiling of <strong>$1,283,100</strong> (up from $1,249,125). The county figures below are the 2027 limits.</p>
      <p>The early $845,000&ndash;$850,000 limits some lenders offered in September 2026 are superseded by the official 2027 baseline.</p>
      <p><a class="btn btn--primary" href="/early-conforming-loan-limit-845000">Read the 2027 limit update &rarr;</a></p>
    </div>
`;
  html = html.replace(marker, () => block + marker);
  fs.writeFileSync(file, html);
  console.log('Installed BeforeJumbo 2027 limit update block');
} else {
  console.log('BeforeJumbo 2027 limit update block already installed');
}
