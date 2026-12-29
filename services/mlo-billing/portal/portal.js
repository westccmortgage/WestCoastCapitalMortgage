// Only the authenticated member session may mount these controls. No stored bearer.
export async function mountMembership(root,token){
 const call=async(action,data)=>{
  const r=await fetch('/billing/paypal/'+action,{method:'POST',redirect:'error',credentials:'omit',cache:'no-store',
   headers:{authorization:'Bearer '+await token(),'content-type':'application/json'},body:JSON.stringify(data)})
  if(!r.ok)throw Error()
  return r.json()
 }
 const el=(tag,text)=>{const n=document.createElement(tag);n.textContent=text;root.append(n);return n}
 root.replaceChildren()
 const failed=()=>{root.textContent='Status unavailable. Check PayPal or contact westccmortgage@gmail.com before retrying.'}
 try{
  const o=await call('offer',{})
  if(o.wording){
   el('h2','Review your monthly membership')
   el('p',o.wording)
   const label=el('label','I agree to these recurring charges and cancellation terms.')
   const box=document.createElement('input');box.type='checkbox';label.prepend(box)
   const go=el('button','Continue to PayPal');go.type='button';go.disabled=true
   box.onchange=()=>go.disabled=!box.checked
   go.onclick=async()=>{
    if(!box.checked||go.disabled)return
    go.disabled=box.disabled=true
    try{
     const result=await call('subscribe',{...o,confirm:true})
     if(new URL(result.redirect).origin!=='https://www.paypal.com')throw Error()
     location.assign(result.redirect)
    }catch{failed()}
   }
  }else{
   el('p',o.active?'Paid access confirmed.':'No active access confirmed.')
   if(!o.canCancel)return
   const stop=el('button','Cancel automatic renewal');stop.type='button'
   stop.onclick=async()=>{
    if(!confirm('Stop automatic renewal? Paid access continues while eligible through the paid period.'))return
    stop.disabled=true
    try{const r=await call('unsubscribe',{ref:o.ref,cancel:true});if(!r.cancelled)throw Error()
     root.textContent='Automatic renewal stopped.'
    }catch{failed()}
   }
  }
 }catch{failed()}
}

const form=document.querySelector('#member-login')
if(form) (async()=>{
 const config=await fetch('/billing/paypal/config',{cache:'no-store',redirect:'error'})
 if(!config.ok)return
 const {publicKey,accepting}=await config.json()
 if(!/^sb_publishable_[\w-]+$/.test(publicKey))return
 if(accepting){
  document.querySelector('#gate-badge').textContent='Approved members only'
  document.querySelector('#hold').hidden=true
 }
 form.addEventListener('submit',async e=>{
  e.preventDefault()
  const button=form.querySelector('button')
  button.disabled=true
  try{
   const result=await fetch('https://diqukqhbmqcheffhensp.supabase.co/auth/v1/token?grant_type=password',{
    method:'POST',cache:'no-store',redirect:'error',credentials:'omit',
    headers:{'content-type':'application/json',apikey:publicKey},
    body:JSON.stringify({email:form.elements.email.value.trim(),password:form.elements.password.value})})
   if(!result.ok)throw Error()
   const {access_token}=await result.json()
   if(!access_token)throw Error()
   form.hidden=true
   await mountMembership(document.querySelector('#membership'),()=>access_token)
  }catch{form.querySelector('output').textContent='Sign-in unavailable.'}
  finally{form.reset();button.disabled=false}
 })
 form.hidden=false
})().catch(()=>{})
