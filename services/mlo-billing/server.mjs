import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'
import { billing, ledger } from './billing.mjs'

export function identity(env, transport=fetch) {
  return async authorization=>{
    if(!/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(env.AUTH_ORIGIN) ||
       !/^sb_publishable_[\w-]+$/.test(env.AUTH_PUBLIC_KEY))return null
    const res=await transport(env.AUTH_ORIGIN+'/auth/v1/user',{
      redirect:'error',cache:'no-store',signal:AbortSignal.timeout(5000),
      headers:{apikey:env.AUTH_PUBLIC_KEY,authorization}
    })
    if(!res.ok)return null
    const u=await res.json()
    return u.role==='authenticated' && !u.is_anonymous && u.email_confirmed_at &&
      /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(u.id)?u.id:null
  }
}

// Bind locally behind a trusted TLS proxy only. No routes on the public site by default.
export function server(handle) {
  return createServer({requestTimeout:15000,headersTimeout:10000},async(req,res)=>{
    res.setHeader('Cache-Control','no-store')
    try {
      if(!['/billing/checkout','/billing/cancel','/billing/webhook'].includes(req.url) ||
         req.method!=='POST' || req.headers['content-encoding']) {
        res.writeHead(400).end()
        return
      }
      let count=0
      const chunks=[]
      for await(const chunk of req){
        count+=chunk.length
        if(count>262144){ res.writeHead(413).end(); return }
        chunks.push(chunk)
      }
      const headers=new Headers()
      for(const k of ['origin','authorization','stripe-signature']){
        if(req.headers[k]) headers.set(k,req.headers[k])
      }
      const result=await handle(new Request('https://westcoastcapitalmortgage.com'+req.url,
        {method:'POST',headers,body:count?Buffer.concat(chunks):undefined}))
      res.writeHead(result.status,Object.fromEntries(result.headers))
      res.end(await result.text())
    }catch{res.writeHead(503).end()}
  })
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  process.umask(0o077)
  const env=Object.fromEntries(Object.entries(process.env)
    .filter(([key])=>key.startsWith('WCCM_')).map(([k,v])=>[k.slice(5),v]))
  if(!env.DB_PATH?.startsWith('/') || env.RUNTIME!=='production')throw Error('Missing private host configuration')
  const db=ledger(env.DB_PATH)
  server(billing({db,env,authenticate:identity(env)})).listen(8789,'127.0.0.1')
}
