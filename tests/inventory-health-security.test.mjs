import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRoleDb,adapterSql,ids,as,item,home,destination,area,other,sql} from './fixtures/admin-lead-db.mjs';

let db,original,itemId;
const unassigned='10000000-0000-4000-8000-000000000199';
const errorCode=code=>error=>error.code===code;
const snapshot=async()=>({
 policies:(await db.query('select * from pg_policies order by schemaname,tablename,policyname')).rows,
 data:(await db.query(`select (select jsonb_agg(to_jsonb(i) order by id) from public.inventory_items i) items,
 (select jsonb_agg(to_jsonb(l) order by id) from public.locations l) locations,
 (select jsonb_agg(to_jsonb(b) order by id) from public.inventory_balances b) balances,
 (select jsonb_agg(to_jsonb(e) order by id) from public.inventory_events e) events,
 (select jsonb_agg(to_jsonb(r) order by id) from public.inventory_location_reports r) reports`)).rows
});
const aggregate=async(who,name='public.inventory_health_open_reports')=>(await as(db,who,tx=>tx.query(`select * from ${name}() order by area_id nulls first`))).rows;

before(async()=>{
 db=await createRoleDb();
 await db.exec(await adapterSql());
 await db.exec(await readFile(new URL('./fixtures/location-rename-live-baseline.sql',import.meta.url),'utf8'));
 await db.exec(await sql('20261230020000_inventory_account_lead_location_rename.sql'));
 await db.exec(await sql('20261130204500_inventory_location_reports.sql'));
 await db.query("insert into public.locations(id,name,code,location_type,area_id) values($1,'Synthetic unassigned bin','S-UN','Bin',null)",[unassigned]);
 itemId=await item(db,'mentor',other);
 // Different item/location areas: item association wins. Resolved report must not count.
 await db.query("insert into public.inventory_location_reports(location_id,item_id,kind,reported_by,resolved) values($1,null,'empty_bin',$2,false),($1,$3,'wrong_location',$2,false),($4,null,'not_here',$5,false),($6,null,'empty_bin',$5,false),($1,null,'not_here',$5,true)",[home,ids.student,itemId,destination,ids.lead,unassigned]);
 original=await snapshot();
 await db.exec(await sql('20261230023001_inventory_health_summary.sql'));
});
after(()=>db?.close());

test('only aggregate area IDs and counts are available to existing eligible leads and mentors',async()=>{
 const expected=[{area_id:null,open_count:1},{area_id:area,open_count:1},{area_id:other,open_count:2}];
 for(const who of ['mentor','lead','adminLead','unassigned','assigned','assignedStudent']){
  assert.deepEqual(await aggregate(who),expected,who);
  assert.deepEqual(await aggregate(who,'private.inventory_health_open_reports'),expected,who);
 }
 for(const who of ['student','readonly','inactive','inactiveLead','admin']){
  await assert.rejects(()=>aggregate(who),errorCode('42501'));
  await assert.rejects(()=>aggregate(who,'private.inventory_health_open_reports'),errorCode('42501'));
 }
 await assert.rejects(()=>db.transaction(async tx=>{await tx.exec('set local role anon');await tx.query('select * from public.inventory_health_open_reports()');}),errorCode('42501'));
 await assert.rejects(()=>as(db,'00000000-0000-4000-8000-000000000000',tx=>tx.query('select * from public.inventory_health_open_reports()')),errorCode('42501'));
});

test('demotion or assignment revocation removes access; no report row or writer privilege changes',async()=>{
 await db.query('update public.profiles set role=$1 where id=$2',['student',ids.lead]);
 try {await assert.rejects(()=>aggregate('lead'),errorCode('42501'));}finally {await db.query('update public.profiles set role=$1 where id=$2',['lead',ids.lead]);}
 await db.query('update public.team_member_positions set revoked_at=now() where user_id=$1',[ids.assignedStudent]);
 try {await assert.rejects(()=>aggregate('assignedStudent'),errorCode('42501'));}finally {await db.query('update public.team_member_positions set revoked_at=null where user_id=$1',[ids.assignedStudent]);}
 for(const who of ['student','lead','adminLead','assignedStudent']){
  assert.deepEqual((await as(db,who,tx=>tx.query('select id,kind from public.inventory_location_reports'))).rows,[]);
  assert.deepEqual((await as(db,who,tx=>tx.query('update public.inventory_location_reports set resolved=true where not resolved returning id'))).rows,[]);
 }
 await assert.rejects(()=>as(db,'mentor',tx=>tx.query('select reported_by from public.inventory_location_reports')),errorCode('42501'));
 assert.equal((await as(db,'mentor',tx=>tx.query('select id from public.inventory_location_reports where not resolved'))).rows.length,4);
 assert.deepEqual(await snapshot(),original);
});
