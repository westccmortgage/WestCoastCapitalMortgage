// Local PostgreSQL only. Requires @electric-sql/pglite in a disposable workspace.
import { PGlite } from '@electric-sql/pglite'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
const db=new PGlite()
try {
 await db.exec('create role anon; create role authenticated; create role service_role')
 for(const name of ['20261226_wccm_mlo_billing','20261227_wccm_intake','20261227_wccm_approval']){
   await db.exec(readFileSync(new URL('./supabase/migrations/'+name+'.sql',import.meta.url),'utf8'))
 }
 await db.exec(`insert into wccm_mlo_members(subject,customer,consent_states,eligibility_until,approval_ref,terms,consent_at,consent_ref,price,monthly_cents)
 select i::text,'c'||i,'',4102444800,'review','',0,'','pending',19900 from generate_series(1,102) i;
 insert into wccm_mlo_approved_states select subject,'CA','mlo','entity',1,4102444800 from wccm_mlo_members where subject<>'102';`)
 const approve=async i=>(await db.query("select wccm_mlo_finalize_approval($1,'review') n",[String(i)])).rows[0].n
 await assert.rejects(()=>approve(1),/manual qualification/)
 await db.exec(`insert into wccm_mlo_applications(nmls_id,applicant_name,work_email,requested_states)
 select subject,'Synthetic Applicant','qa@example.test',array['CA'] from wccm_mlo_members;
 update wccm_mlo_members m set verified_application=a.id from wccm_mlo_applications a where m.subject=a.nmls_id;
 insert into wccm_mlo_qualification(application_id,subject,state,reviewer,valid_until,official_record_ref,license_type,license_status,
 name_matches,individual_eligible,entity_eligible,sponsorship_eligible,regulator_clearance_ref,sponsorship_effective,terms_ref,approval_ref)
 select verified_application,subject,'CA','reviewer','2101-01-01','synthetic','test','test',true,true,true,true,'test',false,'WCCM-MLO-2026-12-27','review' from wccm_mlo_members;`)
 await assert.rejects(()=>approve(1),/manual qualification/)
 await db.exec('update wccm_mlo_qualification set sponsorship_effective=true')
 await assert.rejects(()=>approve(102),/invalid state/)
 await db.exec("set role authenticated")
 await assert.rejects(()=>approve(1),/permission denied/)
 await db.exec("reset role")
 await db.exec("begin")
 assert.equal(await approve(1),1)
 await db.exec('rollback')
 for(let i=1;i<=101;i++)assert.equal(await approve(i),i)
 assert.equal(await approve(100),100)
 assert.deepEqual((await db.query('select monthly_cents from wccm_mlo_members where approval_number>=100 order by approval_number')).rows.map(r=>r.monthly_cents),[9900,19900])
 await assert.rejects(db.exec("update wccm_mlo_members set approval_number=2 where subject='101'"),/immutable/)
 const member=async()=> (await db.query("select * from wccm_mlo_members where subject='100'")).rows[0]
 const reserve=async key=>{
  const m=await member()
  const snapshot=JSON.stringify([m.customer,m.price,m.consent_states,m.consent_ref,Number(m.consent_at),m.terms,m.approval_ref,m.monthly_cents])
  return (await db.query("select wccm_mlo_reserve_checkout('100',$1,10,3610,$2) r",[key,snapshot])).rows[0].r
 }
 const webhook=async(event,version,attempt,sub,status)=>(await db.query(
  "select wccm_mlo_apply_webhook($1,10,'100',$2,'c100',$3,'price_F1',9900,$4,$5,null,true,$5) r",
  [event,version,attempt,sub,status])).rows[0].r
 const agree=async ref=>db.query("select wccm_mlo_record_consent($1,'100','CA','test','terms',9900,'next',9,'confirm','price_F1')",[ref])
 await agree('one')
 assert.equal((await reserve('a')).ok,true)
 assert.equal((await webhook('e1',1,'a','sub_old','incomplete_expired')).ok,true)
 assert.equal((await webhook('e1',1,'a','sub_old','incomplete_expired')).duplicate,true)
 assert.equal((await member()).attempt,null)
 assert.equal((await member()).founding_ended,false)
 assert.equal((await reserve('b')).ok,false)
 await agree('two')
 assert.equal((await reserve('b')).ok,true)
 assert.equal((await webhook('late',1,'a','sub_old','incomplete_expired')).ok,false)
 assert.equal((await webhook('e2',3,'b','sub_new','active')).ok,true)
 assert.equal((await reserve('c')).ok,false)
 assert.equal((await member()).paid_once,true)
 assert.equal((await webhook('e3',4,'b','sub_new','canceled')).ok,true)
 assert.equal((await member()).founding_ended,true)
 assert.equal(await approve(100),100)
 assert.equal((await db.query("select count(*)::int n from wccm_mlo_consent_records where subject='100'")).rows[0].n,2)
 console.log('Local PG: #100 expiry, duplicate, re-consent, new attempt, stale event, paid activation and cancellation passed')
 await db.exec("update wccm_mlo_members set status='active' where subject='1'")
 await db.exec("update wccm_mlo_members set cancel_at=4102444800 where subject='1'")
 const ended=async()=> (await db.query("select founding_ended from wccm_mlo_members where subject='1'")).rows[0].founding_ended
 assert.equal(await ended(),false)
 await db.exec("update wccm_mlo_members set status='canceled' where subject='1'; update wccm_mlo_members set status=null, founding_ended=false where subject='1'")
 assert.equal(await ended(),true)
 await assert.rejects(db.exec("update wccm_mlo_members set consent_ref='x', consent_states='CA',monthly_cents=9900 where subject='1'"),/scope mismatch/)
 assert.equal(await approve(1),1)
 console.log('Local PG: approval 1–101, rollback, retry, role denial, invalid eligibility, no recycling or reinstatement passed')
} finally {await db.close()}
