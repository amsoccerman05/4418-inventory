import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRoleDb,adapterSql,ids,as,action,item,destination,other,sql} from './fixtures/admin-lead-db.mjs';

let db, original;
const snapshot=async()=>({
 functions:(await db.query("select n.nspname name,p.proname,p.proacl::text,p.prosecdef,p.proconfig,pg_get_functiondef(p.oid) definition from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','private') order by n.nspname,p.oid")).rows,
 policies:(await db.query("select * from pg_policies order by schemaname,tablename,policyname")).rows,
 locations:(await db.query('select * from locations order by id')).rows,
});
const row=async(id=destination)=>(await db.query('select * from locations where id=$1',[id])).rows[0];
const errorCode=code=>error=>error.code===code;
const capability=async(who)=>(await as(db,who,tx=>tx.query('select public.inventory_location_creation_context() context'))).rows[0].context;
const rename=async(who,target,extra={})=>action(db,who,'rename_location',{id:target.id,updatedAt:target.updated_at,name:'Synthetic renamed',...extra});
const migration='20261230020000_inventory_account_lead_location_rename.sql';
before(async()=>{
 db=await createRoleDb();
 await db.exec(await adapterSql());
 await db.exec(await readFile(new URL('./fixtures/location-rename-live-baseline.sql',import.meta.url),'utf8'));
 assert.equal((await capability('lead')).can_rename,false);
 original=await snapshot();
 await db.exec(await sql(migration));
});
after(()=>db?.close());

test('only the private rename capability changes; no grants, policies or location rows change',async()=>{
 const now=await snapshot();
 assert.deepEqual(now.policies,original.policies);
 assert.deepEqual(now.locations,original.locations);
 const changed=now.functions.filter((fn,i)=>fn.definition!==original.functions[i].definition);
 assert.deepEqual(changed.map(fn=>fn.proname),['can_rename_location']);
 assert.deepEqual(now.functions.map(({definition,...fn})=>fn),original.functions.map(({definition,...fn})=>fn));
});

test('active account Lead with no functional assignment and Admin Lead without assignment can rename; existing grants stay',async()=>{
 for(const who of ['lead','unassigned','adminLead','assignedStudent','mentor']){
  const before=await row();const c=await capability(who);
  assert.equal(c.can_rename,true,who);if(['lead','unassigned','adminLead'].includes(who))assert.equal(c.assigned_lead,false);
  assert.ok((await rename(who,before,{name:'Synthetic rename by '+who})).rows[0].result.id);
  const now=await row();assert.equal(now.name,'Synthetic rename by '+who);
  const omit=({name,updated_at,...rest})=>rest;assert.deepEqual(omit(now),omit(before));
 }
 const id=await item(db,'mentor',other);await action(db,'mentor','move',{itemId:id,from:'10000000-0000-4000-8000-000000000101',to:destination,quantity:2});
 const before=await db.query('select * from inventory_items where id=$1',[id]);
 const balances=await db.query('select * from inventory_balances where inventory_item_id=$1 order by id',[id]);
 await rename('lead',await row());
 assert.deepEqual(await db.query('select * from inventory_items where id=$1',[id]),before);
 assert.deepEqual(await db.query('select * from inventory_balances where inventory_item_id=$1 order by id',[id]),balances);
});

test('ordinary students, readonly, inactive and unready Lead accounts remain denied',async()=>{
 for(const who of ['student','readonly','inactive','inactiveLead']){
  assert.equal((await capability(who)).can_rename,false);
  const target=await row();await assert.rejects(()=>rename(who,target),errorCode('42501'));
 }
 const scenarios=[
 ["update auth.users set last_sign_in_at=null where id=$1","update auth.users set last_sign_in_at=now() where id=$1"],
 ["update auth.users set email_confirmed_at=null where id=$1","update auth.users set email_confirmed_at=now() where id=$1"],
 ["update auth.users set banned_until=now()+interval '1 day' where id=$1","update auth.users set banned_until=null where id=$1"],
 ["insert into team_attendance_members values($1,'inactive')","delete from team_attendance_members where student_id=$1"],
 ["update profiles set role='student' where id=$1","update profiles set role='lead' where id=$1"],
 ];
 for(const [deny,restore] of scenarios){
  await db.query(deny,[ids.lead]);try{
   assert.equal((await capability('lead')).can_rename,false,deny);
   const target=await row();await assert.rejects(()=>rename('lead',target),errorCode('42501'));
  }finally{await db.query(restore,[ids.lead]);}
 }
});
test('Lead cannot change type, move, delete, bypass name-only RPC or overwrite a stale version',async()=>{
 const target=await row();
 for(const data of [{kind:'Box'},{parentId:target.id},{active:false},{name:'   '}])await assert.rejects(()=>rename('lead',target,data),errorCode('22023'));
 await assert.rejects(()=>action(db,'lead','configure_location',{id:target.id,updatedAt:target.updated_at,kind:'Box',classification:'other'}),errorCode('42501'));
 assert.equal((await as(db,'lead',tx=>tx.query("update locations set name='Forbidden' where id=$1 returning id",[target.id]))).rows.length,0);
 assert.equal((await as(db,'lead',tx=>tx.query('delete from locations where id=$1 returning id',[target.id]))).rows.length,0);
 await rename('lead',target,{name:'First edit'});await assert.rejects(()=>rename('lead',target,{name:'Stale edit'}),errorCode('40001'));
 assert.equal((await row()).name,'First edit');
 const reserved=await row('44180000-0000-4000-8000-000000000099');
 await assert.rejects(()=>rename('lead',reserved),errorCode('42501'));
});
