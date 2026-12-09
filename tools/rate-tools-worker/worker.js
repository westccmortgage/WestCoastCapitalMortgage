// Isolated, tracker-free Cloudflare Worker for West Coast Capital Mortgage Rate Tool
// Hosted at https://tools.westcoastcapitalmortgage.com

const HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Rate Sheet Tool (Internal) | West Coast Capital Mortgage</title>
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">
<style>
  :root{
    --black:#0b2345;
    --charcoal:#0b2345;
    --white:#ffffff;
    --light:#f5f6f7;
    --gray:#666666;
    --border:#dddddd;
    --blue:#0073e6;
    --blue-dark:#005db8;
    --navy:#0b2345;
  }
  *,*::before,*::after{box-sizing:border-box}
  body{
    margin:0;
    font-family:'Inter',system-ui,-apple-system,'Segoe UI',Roboto,Arial,sans-serif;
    color:var(--black);
    background:var(--white);
    line-height:1.65;
    font-size:16px;
    -webkit-font-smoothing:antialiased;
  }
  h1,h2{margin:0 0 .5em;line-height:1.15;letter-spacing:-.015em;font-weight:800;color:var(--charcoal)}
  h1{font-size:clamp(1.75rem,3.5vw,2.4rem)}
  .muted{color:var(--gray)}
  code{background:#eef2f6;padding:2px 6px;border-radius:4px;font-size:.9em}
  .btn{
    display:inline-flex;align-items:center;justify-content:center;gap:8px;
    font:inherit;font-weight:600;font-size:.86rem;letter-spacing:.04em;text-transform:uppercase;
    padding:12px 22px;border-radius:6px;border:2px solid transparent;cursor:pointer;
    transition:background .18s,color .18s,border-color .18s,transform .18s;white-space:nowrap;
  }
  .btn:hover:not(:disabled){transform:translateY(-1px)}
  .btn:disabled{opacity:.6;cursor:not-allowed}
  .btn-blue{background:var(--blue);color:#fff;border-color:var(--blue)}
  .btn-blue:hover:not(:disabled){background:var(--blue-dark);border-color:var(--blue-dark)}
  .btn-outline{background:transparent;color:var(--charcoal);border-color:var(--charcoal)}
  .btn-outline:hover:not(:disabled){background:var(--charcoal);color:#fff}
  .btn-row{display:flex;gap:12px;flex-wrap:wrap}

  .rt-wrap{max-width:1000px;margin:0 auto;padding:36px 24px 56px}
  .rt-head{border-bottom:1px solid var(--border);padding-bottom:18px;margin-bottom:26px}
  .rt-badge{display:inline-block;font-size:.7rem;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:#fff;background:var(--charcoal);border-radius:999px;padding:4px 11px}
  .rt-drop{border:2px dashed var(--border);border-radius:14px;padding:34px;text-align:center;background:var(--light);transition:.15s}
  .rt-drop.drag{border-color:var(--blue);background:#eef5ff}
  .rt-row{display:flex;gap:18px;flex-wrap:wrap;align-items:flex-end;margin:22px 0}
  .rt-field{display:flex;flex-direction:column;gap:6px}
  .rt-field label{font-size:.8rem;font-weight:600;color:var(--gray)}
  .rt-field input{padding:11px 13px;border:1px solid var(--border);border-radius:8px;font:inherit;width:160px}
  table.rt{width:100%;border-collapse:collapse;margin-top:18px;font-size:.95rem}
  table.rt th,table.rt td{text-align:left;padding:10px 12px;border-bottom:1px solid var(--border)}
  table.rt th{font-size:.72rem;letter-spacing:.08em;text-transform:uppercase;color:var(--gray)}
  table.rt td.num{text-align:right;font-variant-numeric:tabular-nums}
  .rt-status{margin:16px 0;font-size:.92rem;color:var(--gray)}
  .rt-err{color:#b00020;font-weight:600}
  textarea#json{width:100%;min-height:200px;margin-top:14px;border:1px solid var(--border);border-radius:10px;padding:14px;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:.82rem;background:#fafbfc}
  .hide{display:none}
  .rt-note{font-size:.84rem;color:var(--charcoal);line-height:1.6;background:#fff8e6;border:1px solid #ffe3a3;border-radius:10px;padding:14px 16px;margin-top:18px}
  .rt-tok{margin-top:14px}
  @media(max-width:600px){
    .rt-wrap{padding:24px 16px 40px}
    .rt-drop{padding:24px 16px}
    .btn{white-space:normal}
  }
</style>
</head>
<body>
<div class="rt-wrap">
  <div class="rt-head">
    <span class="rt-badge">Internal Tool &mdash; Isolated Subdomain</span>
    <h1 style="margin:14px 0 6px">Rate Sheet &rarr; Website Updater</h1>
    <p class="muted" style="margin:0">West Coast Capital Mortgage &middot; Isolated, tracker-free workspace. Converts the PennyMac TPO rate sheet into <code>rates.json</code> for your public &ldquo;Today&rsquo;s Sample Rates&rdquo; board. Everything runs in your browser &mdash; the rate sheet is never uploaded anywhere.</p>
  </div>

  <div class="rt-drop" id="drop">
    <p style="margin:0 0 12px;font-weight:600">Drop the rate sheet <code>.xlsx</code> here, or</p>
    <input type="file" id="file" accept=".xlsx">
  </div>

  <div class="rt-row">
    <div class="rt-field">
      <label for="comp">Your comp + costs (points)</label>
      <input id="comp" type="number" step="0.125" value="2.75">
    </div>
    <div class="rt-field" style="align-self:center">
      <span class="muted" style="font-size:.85rem">Higher points &rarr; higher borrower rate (rebate must cover your comp + admin fee).</span>
    </div>
  </div>

  <div id="status" class="rt-status">Waiting for a rate sheet&hellip;</div>

  <div id="result" class="hide">
    <h2 style="font-size:1.3rem">Preview &mdash; best&#8209;case borrower sample rates</h2>
    <table class="rt">
      <thead><tr><th>Product</th><th class="num">Wholesale par</th><th class="num">Borrower rate (no points)</th></tr></thead>
      <tbody id="tbody"></tbody>
    </table>

    <h2 style="font-size:1.1rem;margin-top:30px">Publish to the website</h2>
    <div class="btn-row">
      <button class="btn btn-blue" id="publish" type="button">&#9650; Publish to website</button>
      <button class="btn btn-outline" id="download" type="button">Download rates.json</button>
      <button class="btn btn-outline" id="copy" type="button">Copy</button>
    </div>
    <p id="pubstatus" class="rt-status" style="margin-top:10px"></p>
    <details class="rt-tok" id="tokwrap">
      <summary style="cursor:pointer;font-weight:600;font-size:.9rem">GitHub access token (set once)</summary>
      <p class="muted" style="font-size:.85rem;margin:8px 0">Paste a GitHub <b>fine&#8209;grained token</b> with <b>Contents: Read &amp; write</b> on <code>westccmortgage/WestCoastCapitalMortgage</code>. Stored only in this isolated subdomain&rsquo;s browser storage, never in the page or repo.</p>
      <div class="btn-row" style="align-items:center">
        <input id="ghtoken" type="password" autocomplete="off" placeholder="github_pat_&hellip;" style="flex:1;min-width:240px;padding:10px 12px;border:1px solid var(--border);border-radius:8px;font:inherit">
        <button class="btn btn-outline" id="savetok" type="button">Save token</button>
        <button class="btn btn-outline" id="cleartok" type="button">Forget</button>
      </div>
    </details>
    <textarea id="json" spellcheck="false" readonly></textarea>

    <div class="rt-note">
      <b>One&#8209;click publish:</b> click <b>Publish to website</b> &rarr; it commits <code>rates.json</code> to GitHub &rarr; Netlify auto&#8209;deploys &rarr; the public <b>Today&rsquo;s Rates</b> page updates in about a minute. The full wholesale sheet stays private &mdash; only these curated borrower numbers go live. (<b>Download</b> remains as a manual fallback.)
    </div>
  </div>

  <p class="muted" style="font-size:.78rem;margin-top:34px">Wholesale figures are for licensed mortgage professionals only and are not consumer offers. Published sample rates are estimates, not a Loan Estimate, rate quote, rate lock, or commitment to lend.</p>
</div>

<script src="https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js"></script>
<script src="https://cdn.jsdelivr.net/npm/fflate@0.8.2/umd/index.js"></script>
<script>
(function(){
  "use strict";
  var COMMIT = 30;            // lock period to read
  var EXCL = /NOO|SH |NY|FL|TX|< 700|>= 95|High Balance/;
  // [display name, membership test on LpName]
  var FAMILIES = [
    ["Conventional 30-Year Fixed", function(n){return n.indexOf("Conv 25/30Yr Fixed")===0 && !EXCL.test(n);}],
    ["Conventional 15-Year Fixed", function(n){return n.indexOf("Conv 15Yr Fixed")===0 && n.indexOf("High Balance")<0;}],
    ["FHA 30-Year Fixed", function(n){return n.indexOf("FHA 20/25/30Yr Fixed")===0 && n.indexOf("NY")<0 && n.indexOf("High Balance")<0;}],
    ["VA 30-Year Fixed", function(n){return n.indexOf("VA 20/25/30Yr Fixed")===0 && n.indexOf("High Balance")<0;}],
    ["USDA 30-Year Fixed", function(n){return n.indexOf("USDA 30Yr Fixed")===0 && n.indexOf("High Balance")<0;}],
    ["Jumbo 30-Year Fixed", function(n){return n==="Jumbo 30Yr Fixed";}],
    ["Non-QM (A+) 30-Year Fixed", function(n){return n==="Non-QM A+ 30Yr Fixed";}],
    ["DSCR Investor 30-Year Fixed", function(n){return n==="Non-QM DSCR 30Yr Fixed";}]
  ];

  var DATA=null, EFF="", CHOSEN=30;
  var statusEl=document.getElementById('status');
  function status(msg,err){statusEl.textContent=msg; statusEl.className="rt-status"+(err?" rt-err":"");}

  // The workbook stores a wrong dimension for the Price tab, so SheetJS reads only
  // the header row. Recompute the real used range from the actual cell addresses.
  function fixRange(ws){
    var maxR=-1, maxC=-1;
    for(var k in ws){
      if(k.charAt(0)==='!') continue;
      var a=XLSX.utils.decode_cell(k);
      if(a.r>maxR)maxR=a.r; if(a.c>maxC)maxC=a.c;
    }
    if(maxR>=0) ws['!ref']=XLSX.utils.encode_range({s:{r:0,c:0},e:{r:maxR,c:maxC}});
  }
  // Since 09.28.2026 PennyMac ships the sheet with ZIP64 headers (sizes = 0xFFFFFFFF);
  // SheetJS 0.18.5 then tries to allocate 4 GB. Re-zip it with the real sizes first.
  function repackZip64(u, fflate){
    var dv=new DataView(u.buffer,u.byteOffset,u.byteLength), e=-1;
    for(var i=u.length-22;i>=Math.max(0,u.length-65557);i--){ if(dv.getUint32(i,true)===0x06054b50){e=i;break;} }
    if(e<0) return u;
    var n=dv.getUint16(e+10,true), p=dv.getUint32(e+16,true), out={}, z64=false;
    for(var k=0;k<n;k++){
      if(dv.getUint32(p,true)!==0x02014b50) return u;
      var meth=dv.getUint16(p+10,true), cs=dv.getUint32(p+20,true), us=dv.getUint32(p+24,true),
          nl=dv.getUint16(p+28,true), el=dv.getUint16(p+30,true), cl=dv.getUint16(p+32,true), off=dv.getUint32(p+42,true),
          name=new TextDecoder().decode(u.subarray(p+46,p+46+nl)), x=p+46+nl, xe=x+el;
      while(x+4<=xe){
        var id=dv.getUint16(x,true), sz=dv.getUint16(x+2,true), q=x+4;
        if(id===1){ z64=true;
          if(us===0xFFFFFFFF){us=Number(dv.getBigUint64(q,true));q+=8;}
          if(cs===0xFFFFFFFF){cs=Number(dv.getBigUint64(q,true));q+=8;}
          if(off===0xFFFFFFFF){off=Number(dv.getBigUint64(q,true));q+=8;}
        }
        x+=4+sz;
      }
      var d=off+30+dv.getUint16(off+26,true)+dv.getUint16(off+28,true), raw=u.subarray(d,d+cs);
      if(!/\\/$/.test(name)) out[name]= meth===0 ? raw.slice() : fflate.inflateSync(raw,{out:new Uint8Array(us)});
      p+=46+nl+el+cl;
    }
    return z64 ? fflate.zipSync(out) : u;
  }
  function num(v){ if(typeof v==='number') return v; if(v==null) return NaN; return parseFloat(String(v).replace(/[^0-9.\\-]/g,'')); }

  function parse(buf){
    status("Reading rate sheet\u2026");
    var wb;
    try{ wb=XLSX.read(repackZip64(new Uint8Array(buf),fflate),{type:'array'}); }
    catch(e){ status("Could not read this file. Is it the .xlsx rate sheet? ("+e.message+")",true); return; }
    var ws=wb.Sheets["Price"];
    if(!ws){ status("No \u201CPrice\u201D tab found \u2014 this doesn\u2019t look like the PennyMac rate sheet.",true); return; }
    fixRange(ws);
    var rows=XLSX.utils.sheet_to_json(ws,{header:1, blankrows:false, defval:null});
    if(rows.length<2){ status("The Price tab appears to be empty after parsing.",true); return; }
    var hdr=(rows[0]||[]).map(function(x){return String(x==null?'':x).trim().toLowerCase();});
    function col(name,def){ var i=hdr.indexOf(name); return i<0?def:i; }
    var cC=col('commitperiod',1), cR=col('noterate',2), cP=col('finalbaseprice',3), cN=col('lpname',5), cE=col('effectivetime',6);
    var seen={};
    for(var i=1;i<rows.length;i++){ var rr=rows[i]; if(!rr)continue; var cm=num(rr[cC]); if(isFinite(cm)) seen[Math.round(cm)]=1; }
    var avail=Object.keys(seen).map(Number);
    var chosen = avail.indexOf(30)>=0 ? 30 : (avail.length?Math.min.apply(null,avail):30);
    var byName={}; EFF="";
    for(i=1;i<rows.length;i++){
      var r=rows[i]; if(!r) continue;
      var name=r[cN], rate=num(r[cR]), price=num(r[cP]), cm=Math.round(num(r[cC]));
      if(name==null||name===''||!isFinite(rate)||!isFinite(price)) continue;
      if(!EFF && r[cE]!=null && r[cE]!=='') EFF=fmtEff(r[cE]);
      if(cm!==chosen) continue;
      (byName[name]||(byName[name]=[])).push([rate,price]);
    }
    if(!Object.keys(byName).length){ status("Parsed "+(rows.length-1).toLocaleString()+" rows but couldn\u2019t match the pricing columns/lock period.",true); return; }
    DATA=byName; CHOSEN=chosen;
    status("Loaded "+(rows.length-1).toLocaleString()+" price points \u00B7 "+chosen+"-day lock \u00B7 effective "+(EFF||"(unknown)")+".");
    compute();
  }

  function fmtEff(v){
    if(v instanceof Date){ try{return v.toLocaleString('en-US',{month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit'})+" PT";}catch(e){} }
    var s=String(v);
    var m=s.match(/(\\d{4})-(\\d{2})-(\\d{2})[ T](\\d{2}):(\\d{2})/);
    if(m){
      var mo=["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][parseInt(m[2],10)-1];
      var h=parseInt(m[4],10), ap=h>=12?"PM":"AM", h12=((h+11)%12)+1;
      return mo+" "+parseInt(m[3],10)+", "+m[1]+" \u00B7 "+h12+":"+m[5]+" "+ap+" PT";
    }
    return s;
  }

  function bestByRate(testFn){
    var b={};
    for(var name in DATA){
      if(!testFn(name)) continue;
      var arr=DATA[name];
      for(var i=0;i<arr.length;i++){
        var rate=arr[i][0], price=arr[i][1];
        if(!(rate in b) || price<b[rate]) b[rate]=price;
      }
    }
    return b;
  }
  function fmtRate(r){ return (Math.round(r*1000)/1000).toFixed(3).replace(/0+$/,'').replace(/\\.$/,'')+"%"; }

  function compute(){
    if(!DATA) return;
    var comp=parseFloat(document.getElementById('comp').value)||0;
    var tbody=document.getElementById('tbody'); tbody.innerHTML="";
    var products=[];
    FAMILIES.forEach(function(fam){
      var b=bestByRate(fam[1]);
      var rates=Object.keys(b).map(Number).sort(function(a,c){return a-c;});
      if(!rates.length) return;
      var par=null, bor=null;
      for(var i=0;i<rates.length;i++){ if(b[rates[i]]<=0){par=rates[i];break;} }
      for(var j=0;j<rates.length;j++){ if(b[rates[j]]<=-comp){bor=rates[j];break;} }
      var rateVal = bor!=null?bor:(rates[rates.length-1]);
      products.push({name:fam[0], rate:Math.round(rateVal*1000)/1000});
      var tr=document.createElement('tr');
      var td1=document.createElement('td'); td1.textContent=fam[0];
      var td2=document.createElement('td'); td2.className='num'; td2.textContent=par!=null?fmtRate(par):"\u2014";
      var td3=document.createElement('td'); td3.className='num';
      var bEl=document.createElement('b'); bEl.textContent=fmtRate(rateVal);
      td3.appendChild(bEl);
      tr.appendChild(td1); tr.appendChild(td2); tr.appendChild(td3);
      tbody.appendChild(tr);
    });
    var out={
      effective: EFF||"",
      source:"Lender wholesale base pricing; best-case borrower profile.",
      comp_points: comp,
      products: products
    };
    document.getElementById('json').value=JSON.stringify(out,null,2);
    document.getElementById('result').classList.remove('hide');
    window.__rates=out;
  }

  var fileEl=document.getElementById('file'), drop=document.getElementById('drop');
  function handle(file){
    if(!file) return;
    var fr=new FileReader();
    fr.onload=function(){ parse(fr.result); };
    fr.onerror=function(){ status("Could not read the file.",true); };
    fr.readAsArrayBuffer(file);
  }
  fileEl.addEventListener('change',function(){ handle(fileEl.files[0]); });
  ['dragover','dragenter'].forEach(function(ev){drop.addEventListener(ev,function(e){e.preventDefault();drop.classList.add('drag');});});
  ['dragleave','drop'].forEach(function(ev){drop.addEventListener(ev,function(e){e.preventDefault();drop.classList.remove('drag');});});
  drop.addEventListener('drop',function(e){ if(e.dataTransfer.files[0]) handle(e.dataTransfer.files[0]); });
  document.getElementById('comp').addEventListener('input',compute);
  document.getElementById('download').addEventListener('click',function(){
    var blob=new Blob([JSON.stringify(window.__rates,null,2)],{type:'application/json'});
    var a=document.createElement('a'); a.href=URL.createObjectURL(blob); a.download="rates.json"; a.click();
    setTimeout(function(){URL.revokeObjectURL(a.href);},2000);
  });
  document.getElementById('copy').addEventListener('click',function(){
    document.getElementById('json').select(); document.execCommand('copy'); status("Copied rates.json to clipboard.");
  });

  /* ---- Publish: commit rates.json to GitHub (Netlify auto-deploys) ---- */
  var GH={owner:"westccmortgage", repo:"WestCoastCapitalMortgage", branch:"main", path:"wccm-corporate/assets/rates.json"};
  var TOKKEY="wccm_gh_token";
  var tokInput=document.getElementById('ghtoken');
  if(tokInput && localStorage.getItem(TOKKEY)) tokInput.value=localStorage.getItem(TOKKEY);
  function pub(msg,err){var e=document.getElementById('pubstatus'); if(e){e.textContent=msg; e.className="rt-status"+(err?" rt-err":"");}}
  var stBtn=document.getElementById('savetok');
  if(stBtn) stBtn.addEventListener('click',function(){ var v=(tokInput.value||"").trim(); if(v){localStorage.setItem(TOKKEY,v); pub("Token saved in this isolated subdomain's browser storage.");} else pub("Paste a token first.",true); });
  var clBtn=document.getElementById('cleartok');
  if(clBtn) clBtn.addEventListener('click',function(){ localStorage.removeItem(TOKKEY); if(tokInput)tokInput.value=""; pub("Token removed from this browser."); });
  function b64utf8(s){ return btoa(unescape(encodeURIComponent(s))); }
  var pubBtn=document.getElementById('publish');
  if(pubBtn) pubBtn.addEventListener('click',function(){
    if(!window.__rates){ pub("Load a rate sheet first.",true); return; }
    var token=((tokInput&&tokInput.value)||localStorage.getItem(TOKKEY)||"").trim();
    if(!token){ pub("Add your GitHub token first (open \u201CGitHub access token\u201D below).",true); var w=document.getElementById('tokwrap'); if(w)w.open=true; return; }
    localStorage.setItem(TOKKEY,token);
    pubBtn.disabled=true; pub("Publishing\u2026");
    var url="https://api.github.com/repos/"+GH.owner+"/"+GH.repo+"/contents/"+GH.path;
    var headers={"Authorization":"Bearer "+token,"Accept":"application/vnd.github+json","X-GitHub-Api-Version":"2022-11-28"};
    var content=b64utf8(JSON.stringify(window.__rates,null,2));
    fetch(url+"?ref="+encodeURIComponent(GH.branch),{headers:headers,cache:"no-store"})
      .then(function(r){ if(r.status===200) return r.json(); if(r.status===404) return null; return r.json().then(function(j){ throw new Error((j&&j.message)||("HTTP "+r.status)); }); })
      .then(function(cur){
        var body={message:"Update rates.json via rate-tools ("+(window.__rates.effective||"")+")", content:content, branch:GH.branch};
        if(cur&&cur.sha) body.sha=cur.sha;
        return fetch(url,{method:"PUT",headers:headers,body:JSON.stringify(body)});
      })
      .then(function(r){ return r.json().then(function(j){ return {ok:r.ok,status:r.status,j:j}; }); })
      .then(function(res){
        pubBtn.disabled=false;
        if(res.ok) pub("\u2713 Published to GitHub. The live Today\u2019s Rates page updates in ~1 minute.");
        else if(res.status===409) pub("Publish failed: rates.json changed on GitHub while publishing \u2014 click Publish again.",true);
        else pub("Publish failed: "+((res.j&&res.j.message)||("HTTP "+res.status))+" \u2014 check the token has Contents: Read & write on this repo.",true);
      })
      .catch(function(e){ pubBtn.disabled=false; pub("Publish failed: "+e.message+" (token, permissions, or network).",true); });
  });
})();
</script>
</body>
</html>`;

const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="6" fill="#0b2345"/><text x="16" y="22" text-anchor="middle" font-family="Arial,sans-serif" font-weight="800" font-size="14" fill="#ffffff">W</text></svg>`;

const SECURITY_HEADERS = {
  "X-Robots-Tag": "noindex, nofollow",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
  "Content-Security-Policy": [
    "default-src 'none'",
    "script-src 'unsafe-inline' https://cdn.jsdelivr.net",
    "style-src 'unsafe-inline' https://fonts.googleapis.com",
    "font-src https://fonts.gstatic.com",
    "connect-src https://api.github.com",
    "img-src 'self' data:",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; "),
};

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method Not Allowed", { status: 405, headers: SECURITY_HEADERS });
    }
    if (url.pathname === "/robots.txt") {
      return new Response("User-agent: *\nDisallow: /\n", {
        status: 200,
        headers: {
          ...SECURITY_HEADERS,
          "Content-Type": "text/plain; charset=utf-8",
        },
      });
    }
    if (url.pathname === "/favicon.svg") {
      return new Response(FAVICON_SVG, {
        status: 200,
        headers: {
          ...SECURITY_HEADERS,
          "Content-Type": "image/svg+xml; charset=utf-8",
        },
      });
    }
    if (url.pathname === "/" || url.pathname === "/rate-tools" || url.pathname === "/rate-tools.html") {
      if (url.pathname !== "/") {
        return Response.redirect(`${url.origin}/`, 301);
      }
      return new Response(HTML, {
        status: 200,
        headers: {
          ...SECURITY_HEADERS,
          "Content-Type": "text/html; charset=utf-8",
        },
      });
    }
    return new Response("Not Found", {
      status: 404,
      headers: {
        ...SECURITY_HEADERS,
        "Content-Type": "text/plain; charset=utf-8",
      },
    });
  },
};
