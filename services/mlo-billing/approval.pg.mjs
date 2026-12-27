// Local PostgreSQL only. Requires @electric-sql/pglite in a disposable workspace.
import { PGlite } from '@electric-sql/pglite'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
const db=new PGlite()
try {
 await db.exec('create role anon; create role authenticated; create role service_role')
 for(const name of ['20261226_wccm_mlo_billing','20261227_wccm_approval']){
   await db.exec(readFileSync(new URL('./supabase/migrations/'+name+'.sql',import.meta.url),'utf8'))
 }
 await db.exec(`insert into wccm_mlo_members(subject,customer,consent_states,eligibility_until,approval_ref,terms,consent_at,consent_ref,price,monthly_cents)
 select i::text,'c'||i,'',4102444800,'review','',0,'','pending',19900 from generate_series(1,102) i;
 insert into wccm_mlo_approved_states select subject,'CA','mlo','entity',1,4102444800 from wccm_mlo_members where subject<>'102';`)
 const approve=async i=>(await db.query("select wccm_mlo_finalize_approval($1,'review') n",[String(i)])).rows[0].n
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
 await db.exec("update wccm_mlo_members set cancel_at=4102444800 where subject='1'")
 const ended=async()=> (await db.query("select founding_ended from wccm_mlo_members where subject='1'")).rows[0].founding_ended
 assert.equal(await ended(),false)
 await db.exec("update wccm_mlo_members set status='canceled' where subject='1'; update wccm_mlo_members set status=null, founding_ended=false where subject='1'")
 assert.equal(await ended(),true)
 await assert.rejects(db.exec("update wccm_mlo_members set consent_ref='x', consent_states='CA',monthly_cents=9900 where subject='1'"),/scope mismatch/)
 assert.equal(await approve(1),1)
 console.log('Local PG: approval 1–101, rollback, retry, role denial, invalid eligibility, no recycling or reinstatement passed')
} finally {await db.close()}
