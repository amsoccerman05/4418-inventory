import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {createRoleDb,adapterSql,ids,as,action,home,destination,area,sql} from './fixtures/admin-lead-db.mjs';
let db,part,tool,unobserved;
const getItem=id=>db.query('select id,quantity,last_verified_at,updated_at::text from inventory_items where id=$1',[id]).then(r=>r.rows[0]);
const getBalance=(id,loc=home)=>db.query('select *,updated_at::text as updated_at_text from inventory_balances where inventory_item_id=$1 and location_id=$2',[id,loc]).then(r=>r.rows[0]);
const mark=(who,id,loc,level,versions)=>as(db,who,tx=>tx.query('select public.record_inventory_stock_level($1,$2,$3,$4,$5)',[id,loc,level,versions.i,versions.b]));
async function versions(id,loc=home){return {i:(await getItem(id)).updated_at,b:(await getBalance(id,loc)).updated_at_text};}
before(async()=>{
 db=await createRoleDb();await db.exec(await adapterSql());await db.exec(await sql('20261028170803_inventory_post_lock_authority.sql'));
 for(const [name,type,quantity] of [['Synthetic bolts','Part',80],['Synthetic tool','Tool',3],['Synthetic washers','Consumable',100]]){
  const id=(await as(db,'mentor',tx=>tx.query("insert into public.inventory_items(name,area_id,category,item_type,quantity,location_id) values($1,$2,'Hardware',$3,$4,$5) returning id",[name,area,type,quantity,home]))).rows[0].id;
  if(type==='Part')part=id;else if(type==='Tool')tool=id;else unobserved=id;
 }
 await action(db,'mentor','move',{itemId:part,from:home,to:destination,quantity:20});
 await db.exec(await sql('20261231001444_inventory_bulk_stock_level.sql'));
});
after(()=>db?.close());
test('per-location visual levels persist separately, never invent quantity or verification; untouched is null',async()=>{
 const exact=await getItem(part); const source=await getBalance(part), target=await getBalance(part,destination);
 await mark('student',part,home,'low',await versions(part));await mark('lead',part,destination,'full',await versions(part,destination));
 const s=await getBalance(part),t=await getBalance(part,destination);
 assert.equal(s.stock_level,'low');assert.equal(t.stock_level,'full');assert.ok(s.stock_observed_at);assert.ok(t.stock_observed_at);
 assert.equal(s.quantity,source.quantity);assert.equal(t.quantity,target.quantity);assert.deepEqual(await getItem(part),exact);
 assert.equal(s.last_verified_at,source.last_verified_at);assert.equal(t.last_verified_at,target.last_verified_at);
 assert.equal((await getBalance(unobserved)).stock_level,null);
 assert.equal((await db.query("select count(*)::int n from inventory_events where event_type='stock_level_observed' and inventory_item_id=$1 and quantity_after is null",[part])).rows[0].n,2);
 const rows=(await as(db,'readonly',tx=>tx.query('select stock_level from inventory_balances where inventory_item_id=$1 order by stock_level',[part]))).rows;
 assert.deepEqual(rows,[{stock_level:'full'},{stock_level:'low'}]);
});
test('roles, exact tooling, individual tracking and stale retries fail closed',async()=>{
 let v=await versions(part);
 for(const who of ['readonly','inactive','inactiveLead'])await assert.rejects(()=>mark(who,part,home,'empty',v),e=>e.code==='42501');
 await assert.rejects(()=>mark('student',part,home,'tons',v),e=>e.code==='22023');
 const tv=await versions(tool);await assert.rejects(()=>mark('student',tool,home,'low',tv),e=>e.code==='22023');
 await assert.rejects(()=>as(db,'student',tx=>tx.query("update inventory_balances set stock_level='empty' where inventory_item_id=$1",[part])),e=>e.code==='42501');
 const old=await versions(part);await mark('student',part,home,'some',old);
 await assert.rejects(()=>mark('student',part,home,'empty',old),e=>e.code==='PT409');
 assert.equal((await getBalance(part)).stock_level,'some');
 await assert.rejects(()=>db.transaction(async tx=>{await tx.exec('set local role anon');await tx.query('select public.record_inventory_stock_level($1,$2,$3,$4,$5)',[part,home,'empty',old.i,old.b]);}),e=>e.code==='42501');
});
test('drawer verification skips visual rows but exact tool continues normally; exact receipt/adjustment invalidates only affected bin',async()=>{
 const before=await getBalance(part);const t0=await getBalance(tool);
 const expected=(await db.query('select id,updated_at::text as updated_at from inventory_items where location_id=$1',[home])).rows;
 await as(db,'student',tx=>tx.query('select public.verify_balance_location($1,$2)',[home,JSON.stringify(expected)]));
 assert.equal((await getBalance(part)).stock_level,before.stock_level);assert.equal((await getBalance(part)).last_verified_at,before.last_verified_at);
 assert.notDeepEqual((await getBalance(tool)).last_verified_at,t0.last_verified_at);
 const count=await getBalance(part); await action(db,'mentor','adjust',{itemId:part,from:home,delta:5});
 const after=await getBalance(part);assert.equal(after.stock_level,null);assert.equal(after.stock_observed_at,null);assert.equal(Number(after.quantity),Number(count.quantity)+5);
 assert.equal((await getBalance(part,destination)).stock_level,'full');
 assert.equal((await getBalance(tool)).stock_level,null);
});
test('no direct privileges expanded, wrapper invoker only, balance events are readable only under existing RLS',async()=>{
 const r=(await db.query("select has_table_privilege('authenticated','public.inventory_balances','UPDATE') as direct,has_function_privilege('anon','public.record_inventory_stock_level(uuid,uuid,text,timestamptz,timestamptz)','EXECUTE') as anon,public.inventory_features() as features")).rows[0];
 assert.deepEqual(r,{direct:false,anon:false,features:5});
 assert.equal((await db.query("select prosecdef from pg_proc where oid='public.record_inventory_stock_level(uuid,uuid,text,timestamptz,timestamptz)'::regprocedure")).rows[0].prosecdef,false);
});
