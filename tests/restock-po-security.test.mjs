import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {createRoleDb,ids,area,other,home,as} from './fixtures/admin-lead-db.mjs';
let db;
const read=(path)=>readFile(new URL(path,import.meta.url),'utf8');
const migration=()=>read('../supabase/migrations/20261230023003_inventory_restock_po.sql');
before(async()=>{
 db=await createRoleDb();
 await db.exec(await read('./fixtures/restock-finance-v1.sql'));
 await db.exec(await read('./fixtures/restock-finance-current-shape.sql'));
 await db.exec(await migration());
 await db.exec("insert into public.team_positions(key) values('finance_lead'),('lead_coach_1')");
 await db.query("insert into public.team_member_positions values($1,'finance_lead',null),($2,'lead_coach_1',null)",[ids.assigned,ids.mentor]);
});
after(()=>db.close());
const rpc=(who,query,params=[])=>as(db,who,tx=>tx.query(query,params)).then(r=>r.rows[0]?.result);
const context=who=>rpc(who,'select public.inventory_restock_context() result');
const row=async id=>(await db.query("select to_jsonb(i) result from public.inventory_items i where id=$1",[id])).rows[0].result;
const purchase=async id=>(await db.query("select to_jsonb(p) result from public.finance_purchase_orders p where id=$1",[id])).rows[0].result;
const newItem=async (a=area,vendor='Synthetic Supplier')=>{
 const id=await rpc('mentor',"insert into public.inventory_items(name,area_id,category,quantity,minimum_quantity,target_quantity,location_id,vendor,unit) values('Synthetic fastener',$1,'Parts',2,3,10,$2,$3,'each') returning id result",[a,home,vendor]);
 return row(id);
};
const po=(a=area)=>({area_id:a,vendor:'Synthetic Supplier',sheet_url:'https://docs.google.com/spreadsheets/d/Test_Workbook/edit#gid=42',amount:'12.34',purpose:'Restock test',sheet_confirmed:true});
const line=(i,quantity=8)=>({item_id:i.id,quantity,updated_at:i.updated_at});
const create=(who,lines,data=po(),key=randomUUID())=>rpc(who,'select public.inventory_restock_create($1,$2::jsonb,$3::jsonb) result',[key,JSON.stringify(lines),JSON.stringify(data)]);
const record=(who,action,subject,data,key=randomUUID())=>rpc(who,'select public.inventory_restock_record($1,$2,$3,$4::jsonb) result',[key,action,subject,JSON.stringify(data)]);
const finance=async(who,action,id,data={})=>rpc(who,'select public.finance_mutate($1,$2::jsonb) result',[action,JSON.stringify({id,version:(await purchase(id)).version,...data})]);
const submitSchool=async (who,id)=>{
 await finance(who,'submit',id);await finance('assigned','approve',id,{slot:'finance_approver'});
 await finance('mentor','approve',id,{slot:'po_approver'});await finance('mentor','school_submit',id);
};

test('create a real Finance draft, preserve school worksheet and author, no stock/approval/notification writes; same key idempotent',async()=>{
 const i=await newItem(),key=randomUUID(),p=po(),lines=[line(i)];
 const id=await create('student',lines,p,key), saved=await purchase(id);
 assert.equal(saved.status,'draft');assert.equal(saved.requester_id,ids.student);assert.equal(saved.sheet_url,p.sheet_url);
 assert.deepEqual(await row(i.id),i);
 assert.equal(await create('student',lines,p,key),id);
 assert.equal((await context('student')).lines.find(l=>l.po_id===id).requested,8);
 assert.equal((await context('lead')).lines.some(l=>l.po_id===id),false,'a lead cannot see another requester draft');
 assert.equal((await context('mentor')).lines.some(l=>l.po_id===id),true);
 assert.equal((await db.query('select count(*)::int count from public.finance_po_approvals where po_id=$1',[id])).rows[0].count,0);
 assert.equal((await db.query('select count(*)::int count from finance_private.history where po_id=$1 and action=\'created\'',[id])).rows[0].count,1);
 await assert.rejects(()=>create('student',lines,{...p,amount:'99.99'},key),/cannot be reused/);
 await assert.rejects(()=>create('lead',lines,p),/unavailable for a new draft/);
});

test('reject malformed, stale, duplicate, wrong area/vendor and unauthorized selection atomically',async()=>{
 const i=await newItem(),j=await newItem(other),k=await newItem(area,'Other vendor'), before=(await db.query('select count(*)::int n from public.finance_purchase_orders')).rows[0].n;
 for(const [lines,p] of [[[line(i),line(j)],po()],[[line(i),line(k)],po()],[[line(i),line(i)],po()],[[line(i,-1)],po()],[[line(i)],{...po(),sheet_url:'https://other.example/'}],[[line(i)],{...po(),sheet_url:'https://docs.google.com/spreadsheets/d/Test/edit'}],[[line(i)],{...po(),requester_id:ids.mentor}],[[line(i)],{...po(),sheet_confirmed:false}],[[{...line(i),updated_at:'2000-01-01T00:00:00Z'}],po()]])
  await assert.rejects(()=>create('student',lines,p));
 for(const who of ['readonly','inactive'])await assert.rejects(()=>create(who,[line(i)]),e=>e.code==='42501');
 assert.equal((await db.query('select count(*)::int n from public.finance_purchase_orders')).rows[0].n,before);
 assert.deepEqual(await row(i.id),i);
 await assert.rejects(()=>as(db,'student',tx=>tx.query('select * from private.inventory_restock_lines')),e=>e.code==='42501');
 await assert.rejects(()=>db.transaction(async tx=>{await tx.exec('set local role anon');await tx.query('select public.inventory_restock_context()');}),e=>e.code==='42501');
});

test('Finance lifecycle preserves source permissions, vendor confirmation distinct, physical receipt explicit, partial and idempotent',async()=>{
 const i=await newItem(),id=await create('student',[line(i)]), l0=(await context('student')).lines.find(l=>l.po_id===id);
 assert.equal(l0.status,'draft');assert.ok(!l0.vendor_ordered_at);
 await assert.rejects(()=>record('mentor','receive',l0.id,{confirmed:true,expected_stocked:0,quantity:8,home_id:home}),/Review the Finance PO/);
 await submitSchool('student',id);
 const l=(await context('lead')).lines.find(l=>l.po_id===id);
 assert.equal(l.status,'submitted_to_school');assert.equal(l.vendor_ordered_at,null);
 await assert.rejects(()=>record('lead','confirm_order',l.request_id,{confirmed:true}),e=>e.code==='42501');
 assert.equal(await record('mentor','confirm_order',l.request_id,{confirmed:true}),true);
 assert.ok((await context('student')).lines.find(l=>l.po_id===id).vendor_ordered_at);
 assert.equal((await row(i.id)).quantity,2);
 await finance('mentor','receive',id);
 assert.equal((await row(i.id)).quantity,2,'Finance receipt must not change stock');
 const payload={confirmed:true,expected_stocked:0,quantity:3,home_id:home}, token=randomUUID();
 await assert.rejects(()=>record('student','receive',l.id,payload),e=>e.code==='42501');
 assert.equal((await context('student')).lines.find(v=>v.id===l.id).can_reconcile,false);
 await assert.rejects(()=>record('lead','receive',l.id,{...payload,quantity:9}),/unreconciled/);
 assert.equal(await record('lead','receive',l.id,payload,token),true);
 assert.equal(await record('lead','receive',l.id,payload,token),true);
 assert.equal((await row(i.id)).quantity,5);
 assert.equal((await context('student')).lines.find(v=>v.id===l.id).stocked,3);
 await assert.rejects(()=>record('lead','receive',l.id,payload),/Receipt changed/);
 await assert.rejects(()=>record('lead','receive',l.id,{...payload,quantity:5,expected_stocked:3,home_id:'10000000-0000-4000-8000-000000000102'}),/home or authorization changed/);
 assert.equal((await row(i.id)).quantity,5);
 await record('lead','close',l.id,{confirmed:true,expected_stocked:3});
 assert.equal((await row(i.id)).quantity,5);
 assert.ok((await context('student')).lines.find(v=>v.id===l.id).closed_at);
 const m=await db.query("select note,quantity from public.inventory_movements where inventory_item_id=$1 and movement_type='adjustment'",[i.id]);
 assert.deepEqual(m.rows.map(v=>v.note),['Physical restock receipt']);
 assert.equal(Number(m.rows[0].quantity),3);
});

test('only matching-account area lead or mentor can reconcile even when general can_edit grants all students',async()=>{
 const i=await newItem(other),id=await create('student',[line(i)],po(other));
 await submitSchool('student',id);await finance('mentor','receive',id);
 const l=(await context('mentor')).lines.find(l=>l.po_id===id);
 await assert.rejects(()=>record('student','receive',l.id,{confirmed:true,expected_stocked:0,quantity:8,home_id:home}),e=>e.code==='42501');
 await assert.rejects(()=>record('lead','receive',l.id,{confirmed:true,expected_stocked:0,quantity:8,home_id:home}),e=>e.code==='42501');
 await record('mentor','receive',l.id,{confirmed:true,expected_stocked:0,quantity:8,home_id:home});
 assert.equal((await row(i.id)).quantity,10);
});

test('cannot receive into a home below an inactive ancestor',async()=>{
 const i=await newItem(),id=await create('student',[line(i)]);
 await submitSchool('student',id);await finance('mentor','receive',id);
 const l=(await context('mentor')).lines.find(l=>l.po_id===id);
 const parent=randomUUID();
 await db.query("insert into public.locations(id,name,code,location_type) values($1,'Synthetic parent','S-PARENT','Storage')",[parent]);
 await db.query('update public.locations set parent_id=$1 where id=$2',[parent,home]);
 try{
  await db.query('update public.locations set active=false where id=$1',[parent]);
  await assert.rejects(()=>record('mentor','receive',l.id,{confirmed:true,expected_stocked:0,quantity:8,home_id:home}),/home or authorization changed/);
  assert.equal((await row(i.id)).quantity,2);
 }finally{
  await db.query('update public.locations set active=true where id=$1',[parent]);
  await db.query('update public.locations set parent_id=null where id=$1',[home]);
 }
});
