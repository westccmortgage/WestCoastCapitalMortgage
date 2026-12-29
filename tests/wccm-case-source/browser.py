from playwright.sync_api import sync_playwright
from pathlib import Path
import json
cases=[]
with sync_playwright() as pw:
 b=pw.chromium.launch(executable_path=__import__('os').environ['CHROMIUM'],args=[])
 email='utm_source=email-fix&utm_medium=email&utm_campaign=first100'
 social='utm_campaign=mlo_flip&utm_medium=organic_social&utm_source=linkedin&utm_content=tag_en'
 for query,consent,expected in [(email,True,'first100_email_fix'),(social,True,'mlo_flip_488615155'),(email,False,None),('',False,None),(email+'&utm_source=other',False,None)]:
  p=b.new_page(service_workers='block');p.set_default_timeout(2500)
  url='https://westcoastcapitalmortgage.com/partner-with-us?'+query
  def handler(r):
   req=r.request
   if req.resource_type=='document' and req.method=='GET':return r.fulfill(path='partner.html')
   if req.url.endswith('/.netlify/functions/mlo-application'):
    cases.append([req.post_data_json,req.headers.get('x-wccm-campaign')])
    return r.fulfill(status=202,json={'received':True})
   r.abort()
  p.context.route('**/*',handler);p.goto(url)
  p.fill('#individual-id','999999997');p.click('#next-details')
  p.fill('#legal-name','QA ONLY');p.fill('#work-email','qa@example.invalid')
  assert p.is_visible('#source-opt')==(query in [email,social])
  assert not p.is_checked('#source-opt')
  if consent:p.check('#source-opt')
  p.click('#individual-details button');assert 'Select at least' in p.inner_text('#review-result')
  p.check('[value=TX] >> nth=0');p.click('#individual-details button')
  p.wait_for_function("()=>document.querySelector('#individual-review').hidden")
  assert cases[-1][1]==expected and cases[-1][0]['states']==['TX'] and len(cases[-1][0])==4
  p.context.close()
 assert len(cases)==5
 Path('cases.json').write_text(json.dumps(cases))
 print('PASS 5 browser cases, intercepted requests only')
