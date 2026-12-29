import pg from 'pg'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {version,wording} from './policy.mjs'
assert.equal(process.env.WCCM_DISPOSABLE,'yes')
assert.equal(process.env.PGSERVICE,undefined)
const pool=new pg.Pool({host:'127.0.0.1',port:54573,user:'qa',database:'postgres'})
const epoch=Math.floor(Date.now()/1000),limit=epoch+8640000
const q=async(sql,p)=>(await pool.query(sql,p)).rows?.[0]
try{
 assert.ok((await q("select inet_server_addr()='127.0.0.1'::inet and to_regnamespace('wccm_paypal') is null and to_regclass('public.wccm_mlo_members') is null as ok")).ok)
 await q(`create role anon;create role authenticated;create role service_role bypassrls;create role isolated_tester;
 create table public.wccm_mlo_members(subject text primary key);
 create table public.wccm_mlo_applications(id uuid primary key,nmls_id text,requested_states text[],qa boolean);
  insert into public.wccm_mlo_applications values(gen_random_uuid(),'99999999','{CA}',false);
  alter table public.wccm_mlo_members add column approval_ref text default 'fixture',add column eligibility_until bigint default ${limit},
    add column consent_ref text default '',add column consent_at bigint default 0, add column terms text,add column consent_states text,add column version int default 0,
    add column status text,add column reserved_consent text,add column attempt text,add column subscription text,add column price text,add column monthly_cents integer check(monthly_cents in(12900,17900,22900));
  create table public.wccm_mlo_state_change_requests(proposed_monthly_cents int check(proposed_monthly_cents in(12900,17900,22900)));
  create table public.wccm_mlo_consent_records(consent_ref text primary key,subject text,approved_states text,exact_wording text,terms text,monthly_cents int check(monthly_cents in(12900,17900,22900)),currency text,cadence text,next_renewal_at text,consented_at bigint,action text);
  create table public.wccm_mlo_approved_states(subject text,state text,mlo_ref text,entity_ref text,reviewed_at bigint,valid_until bigint);
  create table public.wccm_mlo_qualification(application_id uuid,subject text,state text,approval_ref text,reviewer text,reviewed_at timestamptz,valid_until timestamptz,name_matches boolean,individual_eligible boolean,entity_eligible boolean,sponsorship_eligible boolean,sponsorship_effective boolean,terms_ref text,regulator_clearance_ref text,official_record_ref text);
  insert into public.wccm_mlo_members(subject) values('01234567-1234-4321-8321-123456789012');
  insert into public.wccm_mlo_approved_states values('01234567-1234-4321-8321-123456789012','CA','m','e',${epoch-20},${limit});
  insert into public.wccm_mlo_qualification select id,'01234567-1234-4321-8321-123456789012','CA','fixture','staff',now()-interval '10 seconds',now()+interval '120 days',true,true,true,true,true,'${version}','reg','official' from public.wccm_mlo_applications;`)
 await q(await readFile('../supabase/migrations/20261229_wccm_paypal_inbox.sql','utf8'))
 const sql=await readFile('./qa/ledger.fixture.sql','utf8')
 await q('begin;'+sql+'rollback;')
 assert.equal((await q("select to_regnamespace('wccm_paypal') as n")).n,null)
 await q('begin;'+sql+'commit;')
await q("-- REVIEW ONLY. Do not run before owner approval.\nbegin;\nset local lock_timeout='2s';\ndo $$ begin\n if exists(select from pg_proc where pronamespace='public'::regnamespace and prosecdef and has_function_privilege('public',oid,'execute')) then raise exception 'Shared definer permission';end if;\nend $$;\ncreate role wccm_paypal_runtime nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls connection limit 4;\nalter role wccm_paypal_runtime set search_path=pg_catalog;\nalter role wccm_paypal_runtime set statement_timeout='5s';\nalter role wccm_paypal_runtime set idle_in_transaction_session_timeout='5s';\ngrant connect on database postgres to wccm_paypal_runtime;\ngrant usage on schema wccm_paypal to wccm_paypal_runtime;\ngrant execute on function wccm_paypal.accept_offer(text,uuid,text,text,boolean) to wccm_paypal_runtime;\ngrant execute on function wccm_paypal.bind_subscription(text,uuid,text,text,text) to wccm_paypal_runtime;\ngrant execute on function wccm_paypal.entitled(text) to wccm_paypal_runtime;\ngrant execute on function wccm_paypal.request_cancel(text,uuid) to wccm_paypal_runtime;\ngrant execute on function wccm_paypal.settle(text,uuid,text,text,text,text,integer,text,bigint,bigint,text) to wccm_paypal_runtime;\ndo $$ begin\n if not coalesce((select identity_ok and database_ok and usage_ok and exact_api and no_legacy and no_tables and limited from (\nselect 'wccm_paypal_runtime'='wccm_paypal_runtime' as identity_ok,current_database()='postgres' as database_ok,\n has_schema_privilege('wccm_paypal_runtime','wccm_paypal','usage') as usage_ok,\n (select array_agg(proname::text order by proname) from pg_proc where pronamespace='wccm_paypal'::regnamespace and has_function_privilege('wccm_paypal_runtime',oid,'execute')) =\n array['accept_offer','bind_subscription','entitled','request_cancel','settle'] as exact_api,\n not exists(select from pg_proc where pronamespace='public'::regnamespace and prosecdef and has_function_privilege('wccm_paypal_runtime',oid,'execute')) as no_legacy,\n not exists(select from pg_class where relnamespace in ('public'::regnamespace,'wccm_paypal'::regnamespace,'wccm_paypal_inbox'::regnamespace)\n and relkind in ('r','p','v','m') and has_table_privilege('wccm_paypal_runtime',oid,'select,insert,update,delete,truncate,references,trigger')) as no_tables,\n (select not (rolsuper or rolbypassrls or rolcreaterole or rolcreatedb or rolreplication or rolinherit) from pg_roles where rolname='wccm_paypal_runtime') as limited\n ) flags),false) then raise exception 'Unexpected effective grants';end if;\nend $$;\ncommit;\n")
 await q(`create schema auth; create table auth.users(id uuid,email text,email_confirmed_at timestamptz);
 insert into auth.users values('01234567-1234-4321-8321-123456789012','test@example.invalid',now());
 alter table public.wccm_mlo_applications add column work_email text default 'test@example.invalid';
 create table public.wccm_review_log(application uuid,state text,revision int,decision text,checks jsonb,reviewer uuid,evidence text,decided_at timestamptz);`)
 await q(await readFile('./member-state.review.sql','utf8'))
 const issue=()=>q("select wccm_paypal.issue_reviewed('01234567-1234-4321-8321-123456789012',id,'fixture','contract','clearance','HOOK0000000000000') as id from public.wccm_mlo_applications")
 await assert.rejects(issue(),/review required/)
 await q(`insert into public.wccm_review_log select id,'CA',1,'approve','[true,true,true,true,true,true]',gen_random_uuid(),'evidence',now() from public.wccm_mlo_applications`)
 await q("update public.wccm_mlo_qualification set individual_eligible=false")
 await assert.rejects(issue(),/qualification required/)
 assert.equal((await q("select count(*)::int n from wccm_paypal.approval_order")).n,0)
 await q("update public.wccm_mlo_qualification set individual_eligible=true")
 await q(`insert into public.wccm_mlo_members(subject) select 'seed'||i from generate_series(1,99)i;
 insert into wccm_paypal.approval_order(subject,nmls,ordinal,initial_approval) select 'seed'||i, i::text,i,'test' from generate_series(1,99)i;`)
 const [{id:ref},{id:other}]=await Promise.all([issue(),issue()])
 assert.equal(ref,other)
 assert.equal((await q('select ordinal from wccm_paypal.offer')).ordinal,100)
 await q(`insert into public.wccm_mlo_members(subject) values('01234567-1234-4321-8321-123456789013');
 insert into auth.users values('01234567-1234-4321-8321-123456789013','second@example.invalid',now());
 insert into public.wccm_mlo_applications values(gen_random_uuid(),'99999998','{CA}',false,'second@example.invalid');
 insert into public.wccm_review_log select id,'CA',1,'approve','[true,true,true,true,true,true]',gen_random_uuid(),'test',now() from public.wccm_mlo_applications where nmls_id='99999998';
 insert into public.wccm_mlo_approved_states select '01234567-1234-4321-8321-123456789013',state,mlo_ref,entity_ref,reviewed_at,valid_until from public.wccm_mlo_approved_states;
 insert into public.wccm_mlo_qualification select id,'01234567-1234-4321-8321-123456789013','CA','fixture','staff',now(),now()+interval '120 days',true,true,true,true,true,'WCCM-MLO-2026-12-28-v1','reg','official' from public.wccm_mlo_applications where nmls_id='99999998';`)
 const second=await q("select wccm_paypal.issue_reviewed('01234567-1234-4321-8321-123456789013',id,'fixture','contract','clearance','HOOK0000000000000') as id from public.wccm_mlo_applications where nmls_id='99999998'")
 assert.match((await q('select wording from wccm_paypal.offer where ordinal=101 and ref=$1',[second.id])).wording,/USD \$199 at/)
 console.log('PASS #100/$99 and #101/$199')
 const text=(await q("select wording from wccm_paypal.offer where ordinal=100")).wording
 const renewal=Date.parse(/Estimated next charge: (\S+Z)/.exec(text)[1])/1000
 assert.equal(text,wording(['CA'],9900,renewal,true))
 assert.equal((await q("select count(*)::int n from wccm_paypal.intent")).n,0)
 console.log('PASS review required, unqualified denied, concurrent issue once, exact wording, no pre-consent intent')
 const run=async(role,sql,p)=>{
  const c=await pool.connect()
  try{await c.query('begin');await c.query('set local role '+role);const v=await c.query(sql,p);await c.query('commit');return v.rows[0]?.v}
  catch(e){await c.query('rollback');throw e}finally{c.release()}
 }
 for(const role of ['anon','authenticated','service_role']){
  await assert.rejects(run(role,"select wccm_paypal.entitled('01234567-1234-4321-8321-123456789012')"),{code:'42501'})
  await assert.rejects(run(role,"select * from wccm_paypal.intent"),{code:'42501'})
 }
 
 const call=(sql,p)=>run('wccm_paypal_runtime','select wccm_paypal.'+sql+' as v',p)
 assert.equal(await call("member_state('unknown')"),null)
 assert.equal((await call("member_state('01234567-1234-4321-8321-123456789012')")).wording,text)
 for(const role of ['anon','authenticated','service_role'])await assert.rejects(run(role,"select wccm_paypal.member_state('01234567-1234-4321-8321-123456789012')"),{code:'42501'})
 await assert.rejects(call("issue_reviewed('01234567-1234-4321-8321-123456789012',gen_random_uuid(),'none','none','none','none')"),{code:'42501'})
 console.log('PASS private read and issuer scope')
 const accept=(subject='01234567-1234-4321-8321-123456789012',confirmed=true,words=text)=>call('accept_offer($1,$2,$3,$4,$5)',[subject,ref,words,version,confirmed])
 for(const [tbl,field,bad,good] of [['applications','nmls_id',"'0'","'99999999'"],['qualification','individual_eligible','false','true'],['qualification','reviewer',"''","'staff'"],['members','approval_ref',"'unapproved'","'fixture'"]]){
 await q('update public.wccm_mlo_'+tbl+' set '+field+'='+bad)
 await assert.rejects(accept(),/not eligible/)
 await q('update public.wccm_mlo_'+tbl+' set '+field+'='+good)
 console.log('DENIED',field)}
 await assert.rejects(accept('unknown'));await assert.rejects(accept('01234567-1234-4321-8321-123456789012',false));await assert.rejects(accept('01234567-1234-4321-8321-123456789012',true,'changed'))
 await q('update public.wccm_mlo_qualification set name_matches=false')
 await assert.rejects(accept())
 await q('update public.wccm_mlo_qualification set name_matches=true')
 const wins=(await Promise.allSettled([accept(),accept()])).filter(x=>x.status==='fulfilled')
 assert.equal(wins.length,1)
 const {plan,cents}=wins[0].value
 assert.equal(cents,9900)
 const bind=()=>call("bind_subscription('01234567-1234-4321-8321-123456789012',$1,'I-NEWQA',$2,'PROD-16W22398270114812')",[ref,plan])
 assert.deepEqual((await Promise.all([bind(),bind()])).sort(),[false,true])
 const access=()=>call("entitled('01234567-1234-4321-8321-123456789012')")
 assert.equal(await access(),false)
 const t=Date.now(),pay=(id='EVENT4',amount=9900,sale='SALE4',original=null)=>call("settle($1,$2,'I-NEWQA',$3,$4,'PROD-16W22398270114812',$5,'USD',$6,$7,$8)",[id,ref,sale,plan,amount,t,t+2592000000,original])
 await assert.rejects(pay())
 await q("select public.wccm_pp_receive('EVENT4','PAYMENT.SALE.COMPLETED','SALE4','HOOK0000000000000')")
 await assert.rejects(pay('EVENT4',19500))
 assert.deepEqual((await Promise.all([pay(),pay()])).sort(),['duplicate','recorded'])
 assert.equal(await access(),true)
 await q('update public.wccm_mlo_qualification set sponsorship_effective=false')
 assert.equal(await access(),false)
 await q('update public.wccm_mlo_qualification set sponsorship_effective=true')
 const cancel=()=>call("request_cancel('01234567-1234-4321-8321-123456789012',$1)",[ref])
 assert.equal(await cancel(),await cancel())
 assert.equal(await access(),true)
 await q("select public.wccm_pp_receive('EVENT5','PAYMENT.SALE.REFUNDED','REFUND5','HOOK0000000000000')")
 await assert.rejects(pay('EVENT5',9900,'REFUND5','OTHER'))
 await pay('EVENT5',9900,'REFUND5','SALE4')
 assert.equal(await access(),false)
 console.log('PASS isolated RPC: rollback, denial x6, consent, concurrent reserve/bind/settle, no inbox, wrong amount, revocation, cancel replay, unmatched and valid refund')
}finally{await pool.end()}


