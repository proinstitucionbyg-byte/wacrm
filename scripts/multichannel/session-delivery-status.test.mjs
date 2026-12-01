import {PGlite} from '../../output/multichannel-verification/node_modules/@electric-sql/pglite/dist/index.js';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import assert from 'node:assert/strict';
test('uncertain delivery stops the spinner, preserves the review job and accepts a later real receipt',async()=>{
 const db=new PGlite(),a='4d761b3c-4c6c-4986-bcd8-d95f1754fe35',c='11111111-1111-4111-8111-111111111111',m='22222222-2222-4222-8222-222222222222',j='33333333-3333-4333-8333-333333333333';
 try{
  await db.exec(`create role anon;create role authenticated;create role service_role;
   create table conversations(id uuid primary key,account_id uuid);
   create table messages(id uuid primary key,conversation_id uuid,status text,delivery_error jsonb);
   create table whatsapp_session_outbound_jobs(id uuid primary key,account_id uuid,conversation_id uuid,message_row_id uuid,status text,provider_message_id text);
   create function whatsapp_session_outbound_step_fixture(s text) returns text language sql as $$select case s WHEN 'needs_review' THEN 'sending' else 'sent' end$$;
   insert into conversations values('${c}','${a}');insert into messages values('${m}','${c}','sending',null);
   insert into whatsapp_session_outbound_jobs values('${j}','${a}','${c}','${m}','dispatching',null);`);
  const sql=await readFile(new URL('../../supabase/migrations/20261130235128_session_uncertain_delivery_status.sql',import.meta.url),'utf8');await db.exec(sql);
  assert.equal((await db.query(`select whatsapp_session_outbound_step_fixture('needs_review') as state`)).rows[0].state,'failed');
  await db.exec(`update whatsapp_session_outbound_jobs set status='needs_review' where id='${j}'`);
  let row=(await db.query(`select * from messages where id='${m}'`)).rows[0];assert.equal(row.status,'failed');assert.equal(row.delivery_error.reason,'needs_review');
  assert.equal((await db.query(`select status from whatsapp_session_outbound_jobs where id='${j}'`)).rows[0].status,'needs_review');
  await db.exec(`update messages set status='delivered' where id='${m}';update whatsapp_session_outbound_jobs set status='read',provider_message_id='real-provider-id' where id='${j}'`);
  row=(await db.query(`select * from messages where id='${m}'`)).rows[0];assert.equal(row.delivery_error,null);assert.equal(row.status,'delivered');
  await db.exec(`update whatsapp_session_outbound_jobs set status='needs_review' where id='${j}'`);
  assert.equal((await db.query(`select status from messages where id='${m}'`)).rows[0].status,'delivered','never overwrite confirmed delivery');
  await db.exec(sql);assert.equal((await db.query(`select whatsapp_session_outbound_step_fixture('needs_review') as state`)).rows[0].state,'failed','migration is repeatable');
 }finally{await db.close();}
});
