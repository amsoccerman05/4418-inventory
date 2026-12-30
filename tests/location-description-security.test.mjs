import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {createRoleDb,adapterSql,action,area,home,item,sql} from './fixtures/admin-lead-db.mjs';
let db;
const row=async()=>(await db.query('select * from public.locations where id=$1',[home])).rows[0];
const configure=async(who,previous,patch={})=>action(db,who,'configure_location',{id:home,updatedAt:previous.updated_at,kind:previous.location_type,classification:previous.classification,...patch});
before(async()=>{db=await createRoleDb();await db.exec(await adapterSql());await db.exec(await sql('20261230023400_inventory_location_description.sql'));await db.query("update locations set description='Synthetic Robot Service' where id=$1",[home]);await item(db,'mentor',area);});
after(()=>db?.close());
test('mentor clears optional display description while preserving name, IDs, item and balance records',async()=>{
 const before=await row(),snapshot=async()=>Promise.all(['inventory_items','inventory_balances','inventory_movements','inventory_events'].map(t=>db.query('select * from '+t+' order by id'))),previous=await snapshot();
 await configure('mentor',before,{description:''});const current=await row();assert.equal(current.description,'');assert.equal(current.name,before.name);assert.equal(current.id,before.id);assert.equal(current.parent_id,before.parent_id);assert.equal(current.classification,before.classification);assert.equal(current.location_type,before.location_type);
 assert.deepEqual(await snapshot(),previous);
 await configure('mentor',current,{description:' New description '});assert.equal((await row()).description,'New description');
 const set=await row();await configure('mentor',set,{classification:'project'});assert.equal((await row()).description,'New description');
});
test('nonmentors and stale/invalid writes cannot change the description',async()=>{
 const before=await row();for(const who of ['student','assignedStudent','lead','adminLead','readonly','inactive'])await assert.rejects(()=>configure(who,before,{description:'Forbidden'}),e=>e.code==='42501');
 for(const extra of [{name:'Not permitted'},{description:null},{description:100},{description:'x'.repeat(10001)},{updatedAt:new Date(0).toISOString()}])await assert.rejects(()=>configure('mentor',before,extra),e=>['22023','40001'].includes(e.code));
 assert.deepEqual(await row(),before);
});
