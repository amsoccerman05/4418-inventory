import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRoleDb,adapterSql,ids,as,action,area,home,sql} from './fixtures/admin-lead-db.mjs';
let db;
const row=async id=>(await db.query('select * from locations where id=$1',[id])).rows[0];
const create=async(name,kind='Storage',parent=null,room='Synthetic room',classification='permanent',active=true)=>(await db.query('insert into locations(name,code,location_type,parent_id,room,classification,active) values($1,$1,$2,$3,$4,$5,$6) returning *',[name,kind,parent,room,classification,active])).rows[0];
const call=async(who,type,target,data={})=>action(db,who,type,{id:target.id,updatedAt:target.updated_at,...data});
const denied=message=>error=>error.code==='42501'||error.code==='22023'||(message&&error.message.includes(message));

before(async()=>{
 db=await createRoleDb();await db.exec(await adapterSql());await db.exec(await readFile(new URL('./fixtures/location-rename-live-baseline.sql',import.meta.url),'utf8'));
 await db.exec(await sql('20261230020000_inventory_account_lead_location_rename.sql'));
 await db.exec(await sql('20261130204500_inventory_location_reports.sql'));
 await db.exec(await sql('20261230023002_inventory_storage_reorganization.sql'));
});
after(()=>db?.close());

test('unassigned Lead, assigned Student, Admin Lead and mentor can move storage; ordinary Student and Readonly cannot',async()=>{
 const origin=await create('Cart 1'),destination=await create('Cart 2','Toolbox',null,'New room');
 for(const who of ['lead','assignedStudent','unassigned','mentor']){
  const source=await create('Bin '+who,'Bin',origin.id);
  assert.equal((await as(db,who,tx=>tx.query('select public.inventory_storage_reorganization_context() c'))).rows[0].c.can_reorganize,true);
  await call(who,'move_location',source,{parentId:destination.id});
  assert.equal((await row(source.id)).parent_id,destination.id);
 }
 for(const who of ['student','readonly','inactive','inactiveLead']){
  const source=await create('Denied '+who,'Bin',origin.id);
  await assert.rejects(()=>call(who,'move_location',source,{parentId:destination.id}),denied());
  await assert.rejects(()=>call(who,'archive_location',source),denied());
  assert.deepEqual(await row(source.id),source);
 }
 await assert.rejects(()=>as(db,'student',tx=>tx.query("select private.reorganize_inventory_location('archive_location','{}'::jsonb)")),/permission denied/);
});

test('move preserves location identity, all stock and historical records; inherited room follows parent',async()=>{
 const origin=await create('Cart A','Toolbox'),destination=await create('Cart B','Toolbox',null,'Second room'),shelf=await create('Shelf','Shelf',origin.id),bin=await create('Bin','Bin',shelf.id);
 const item=(await as(db,'mentor',tx=>tx.query("insert into inventory_items(name,area_id,category,quantity,location_id) values('Synthetic part',$1,'Tools',6,$2) returning id",[area,bin.id]))).rows[0].id;
 await action(db,'mentor','adjust',{itemId:item,from:bin.id,delta:2});
 const snapshot=async()=>Promise.all(['inventory_items','inventory_balances','inventory_movements','inventory_events'].map(t=>db.query('select * from '+t+' order by id')));
 const before=await snapshot();await call('lead','move_location',shelf,{parentId:destination.id});
 const moved=await row(shelf.id),child=await row(bin.id);
 assert.equal(moved.id,shelf.id);assert.equal(moved.parent_id,destination.id);assert.equal(moved.room,'Second room');assert.equal(moved.storage,destination.name);
 assert.equal(child.id,bin.id);assert.equal(child.parent_id,shelf.id);assert.equal(child.room,'Second room');assert.equal(child.name,bin.name);assert.equal(child.code,bin.code);
 assert.deepEqual(await snapshot(),before);
});

test('cycles, reserved, inactive and travel targets and noncontainer destinations fail closed; stale or broad patches rejected',async()=>{
 const root=await create('Cycle root'),child=await create('Cycle child','Shelf',root.id),leaf=await create('Leaf','Drawer',child.id);
 const inactive=await create('Inactive','Storage',null,'Room','permanent',false),travel=await create('Travel','Storage',null,'Room','travel');
 for(const target of [child.id,root.id,leaf.id,inactive.id,travel.id,'44180000-0000-4000-8000-000000000099']){
  await assert.rejects(()=>call('lead','move_location',root,{parentId:target}),denied());
 }
 const normal=await create('Fresh destination');
 await assert.rejects(()=>call('lead','move_location',root,{parentId:normal.id,name:'Not allowed'}),denied());
 await assert.rejects(()=>call('lead','move_location',root,{parentId:normal.id,updatedAt:new Date(0).toISOString()}),e=>e.code==='PT409');
 assert.deepEqual(await row(root.id),root);
});

test('empty unused storage is soft archived, mentor restores same id and QR path; lead cannot restore nor rename archive',async()=>{
 const empty=await create('Unused box','Box');
 await call('lead','archive_location',empty);const archived=await row(empty.id);
 assert.equal(archived.active,false);assert.equal(archived.id,empty.id);
 await assert.rejects(()=>call('lead','restore_location',archived),denied());
 await assert.rejects(()=>call('lead','rename_location',archived,{name:'No'}),denied());
 await call('mentor','restore_location',archived);assert.equal((await row(empty.id)).active,true);
 assert.equal((await row(empty.id)).id,empty.id);
});

test('archive blocks all live and historical references, even zero counts and reviewed reports',async()=>{
 const occupied=await create('Occupied'),parent=await create('Has children'),history=await create('Movement history'),balance=await create('Zero balance'),report=await create('Reported'),media=await create('Photo'),manifest=await create('Manifest');
 await create('Child','Bin',parent.id);
 const i=(await as(db,'mentor',tx=>tx.query("insert into inventory_items(name,area_id,category,quantity,location_id) values('Synthetic zero',$1,'Tools',0,$2) returning id",[area,occupied.id]))).rows[0].id;
 await db.query('insert into inventory_balances(inventory_item_id,location_id,quantity) values($1,$2,0)',[i,balance.id]);
 await db.query("insert into inventory_movements(item_name,quantity,from_location_id,movement_type) values('Synthetic historical',0,$1,'adjustment')",[history.id]);
 await db.query("insert into inventory_location_reports(location_id,kind,resolved) values($1,'empty_bin',true)",[report.id]);
 const path='locations/'+media.id+'/test.png';await db.query("insert into storage.objects(bucket_id,name) values('inventory-media',$1)",[path]);await db.query("insert into inventory_media(entity_type,entity_id,path) values('locations',$1,$2)",[media.id,path]);
 const trip=(await db.query("insert into trips(name) values('Synthetic archived trip record') returning id")).rows[0].id;
 await db.query("insert into trip_manifest_items(trip_id,inventory_item_id,quantity,home_location_id,current_location_id,ownership,status) values($1,$2,1,$3,$4,'FRC 4418','resolved')",[trip,i,manifest.id,home]);
 for(const l of [occupied,parent,history,balance,report,media,manifest]){
  await assert.rejects(()=>call('mentor','archive_location',l),denied());assert.equal((await row(l.id)).active,true);
 }
});

test('restore rejects an inactive parent; reserved location cannot archive',async()=>{
 const parent=await create('Inactive parent','Storage',null,'Room','permanent',false),child=await create('Archived child','Bin',parent.id,'Room','permanent',false);
 await assert.rejects(()=>call('mentor','restore_location',child),denied());
 const reserved=await row('44180000-0000-4000-8000-000000000099');await assert.rejects(()=>call('mentor','archive_location',reserved),denied());
});
