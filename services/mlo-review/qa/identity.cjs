const {chromium}=require('playwright'),fs=require('fs'),assert=require('assert/strict')
;(async()=>{
const browser=await chromium.launch({executablePath:await (await import('@sparticuz/chromium')).default.executablePath(),args:(await import('@sparticuz/chromium')).default.args.filter(x=>x!=='--single-process'&&!x.includes('disable-web-security'))})
try {
for(let width of [375,1366]){
 const {staff}=await import('../../../netlify/functions/wccm-staff.mjs')
 const origin='https://westcoastcapitalmortgage.com',db='https://diqukqhbmqcheffhensp.supabase.co'
 const env={CONTEXT:'production',WCCM_AUTH_ORIGIN:db,WCCM_SUPABASE_URL:db,WCCM_MERCHANT:'WCCM',WCCM_SUPABASE_SERVICE_ROLE_KEY:'fixture',WCCM_AUTH_PUBLIC_KEY:'sb_publishable_mock'}
 const id='11111111-1111-4111-8111-111111111111'
 const jwt='mock.'+Buffer.from(JSON.stringify({sub:id,iss:db+'/auth/v1',aal:'aal2',session_id:'test',exp:Math.floor(Date.now()/1000)+60})).toString('base64url')+'.mock'
 let page=await browser.newPage({viewport:{width,height:850}})
 page.on('pageerror',e=>console.log(e.message));page.setDefaultTimeout(3500)

 const profile={id,email:'owner@example.test',confirmed_at:'2026-01-01',invited_at:'2025-12-31',app_metadata:{},user_metadata:{}}
 const auth={access_token:jwt,refresh_token:'test',expires_at:Math.floor(Date.now()/1000)+3600,expires_in:3600,token_type:'bearer'}
 const req=(headers={})=>new Request(origin+'/staff/mlo/review',{method:'POST',headers:{origin,'sec-fetch-site':'same-origin','content-type':'application/json','x-wccm-review':'1',...headers},body:'{"op":"check"}'})
 const response=(u)=>Response.json(u)
 const api=async (url,opt)=>url==='https://westccmortgage.netlify.app/.netlify/identity/user'?response(profile):url.endsWith('wccm_identity_review')&&JSON.parse(opt.body).p_identity===id?response([]):Response.error()
 for(const [headers,status] of [[{},401],[{origin:'https://evil.invalid'},403],[{cookie:'nf_jwt='+jwt},200],[{cookie:'nf_jwt='+jwt+'; nf_jwt='+jwt},401]])assert.equal((await staff(req(headers),env,api)).status,status)
 for(const x of ['invited_at','confirmed_at','email','id'])assert.equal((await staff(req({cookie:'nf_jwt='+jwt}),env,async()=>response({...profile,[x]:null}))).status,403)
 let rejection=0,verified=0
 await page.route('**/*',async route=>{
 const r=route.request(),url=new URL(r.url())
 if(url.pathname.startsWith('/.netlify/identity/')){
  assert.equal(url.origin,'https://westccmortgage.netlify.app')
  const headers={'access-control-allow-origin':origin}
  if(url.pathname.endsWith('/verify')){
    verified++
    if(rejection)return route.fulfill({status:rejection,headers,json:{msg:'Token has expired'}})
  }
  return route.fulfill({headers,json:url.pathname.endsWith('/user')?profile:auth})
 }
 assert.equal(url.origin,origin)
 const result=await staff(new Request(r.url(),{headers:{'sec-fetch-site':'same-origin',origin,...await r.allHeaders()},method:r.method(),body:r.postData()}),env,api)
 return route.fulfill({status:result.status,headers:Object.fromEntries(result.headers),body:await result.text()})
 })
 await page.goto(origin+'/staff/mlo#invite_token=never-issued')
 await page.fill('#pass','example-demo-12345');await page.fill('#again','example-demo-12346');await page.click('#go')
 assert.equal(verified,0);assert.match(await page.textContent('#notice'),/не совпадают/)
 for(const [status,expected] of [[405,/Нет ответа/],[429,/Слишком много/],[422,/Ссылка недействительна/]]){
  rejection=status
  await page.fill('#pass','example-demo-12345');await page.fill('#again','example-demo-12345');await page.click('#go')
  await page.waitForFunction(()=>document.querySelector('#notice').textContent.length>0)
  assert.match(await page.textContent('#notice'),expected)
 }
 rejection=0
 for(const kind of ['invite','recovery']){
 await page.goto('about:blank');console.log(kind);await page.goto(origin+'/staff/mlo#'+kind+'_token=synthetic')
 await page.fill('#pass','example-demo-12345');await page.fill('#again','example-demo-12345');await page.click('#go')
 await page.waitForFunction(()=>document.querySelector('#notice').textContent.length>0)
 assert.match(await page.textContent('#notice'),/^Пароль сохранён/)
 await page.click('#retry')
 }
 await page.fill('#mail',profile.email);await page.fill('#pass','example-demo-12345');await page.click('#go')
 await page.waitForSelector('#queue').catch(async e=>{console.log(await page.textContent('#notice'));throw e});assert.match(await page.textContent('#queue'),/Заявок пока нет/)
 await page.click('#exit');await page.waitForSelector('#mail')
 console.log(width,'OK invite recovery login list logout denies')
 await page.close()
 }
}finally{await browser.close()}
})()
