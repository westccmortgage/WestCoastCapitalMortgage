import {readFileSync,writeFileSync} from 'node:fs'
const page=readFileSync(new URL('inbox.html',import.meta.url),'utf8')
const html=page.split('function connectStaff')[0].replace('<title>',`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'none'; base-uri 'none'"><title>`)+`
$('demo').hidden=false;$('exit').hidden=true
const sample=['Morgan Sample','Alex Example','Casey Sample'].map((applicant_name,id)=>({
 id,applicant_name,nmls_id:'TEST-00'+(id+1),work_email:['morgan','alex','casey'][id]+'@example.invalid',
 requested_states:[['CA','TX'],['FL'],['TX']][id],received_at:new Date(),history:[]
}))
$('ref').defaultValue='REV-DEMO'
start(async data=>{
 if(data.op==='decide')sample[data.id].history.push({...data,revision:data.revision+1,reviewer:'Демо',decided_at:new Date()})
 return sample
})
</script></html>`
writeFileSync(process.argv[2],html)
