import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRoleDb,as,item} from './fixtures/admin-lead-db.mjs';
const prior=await readFile(new URL('./fixtures/inventory-apply-before-conflict.sql',import.meta.url),'utf8');
const migration=await readFile(new URL('../supabase/migrations/20261223040703_inventory_nonretryable_stale_edit.sql',import.meta.url),'utf8');
test('stale inventory updates and deletes reject as PT409 without changing inventory; fresh edits still save',async()=>{
 const db=await createRoleDb();
 try {
  await db.exec(prior);
  const meta=()=>db.query("select proacl::text,proowner,prosecdef,proconfig,pg_get_functiondef(oid) as definition from pg_proc where oid='public.apply_inventory_changes(jsonb)'::regprocedure").then(r=>r.rows[0]);
  const before=await meta();
  await db.exec(migration);
  const after=await meta();
  assert.deepEqual(after,{...before,definition:before.definition.replaceAll("errcode='40001'","errcode='PT409'")});
  const id=await item(db);
  const row=async()=> (await db.query('select to_jsonb(i) as record from inventory_items i where id=$1',[id])).rows[0].record;
  const original=await row(), stale='2000-01-01T00:00:00Z';
  const apply=(payload,who='mentor')=>as(db,who,tx=>tx.query('select public.apply_inventory_changes($1)',[JSON.stringify(payload)]));
  for(const payload of [{items:[{record:{...original,name:'Stale update'},expected_updated_at:stale}]},{deleted_items:[{id,updated_at:stale}]},{items:[{record:{...original,id:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'},expected_updated_at:stale}]}]){
   await assert.rejects(()=>apply(payload),e=>e.code==='PT409');
   assert.deepEqual(await row(),original);
  }
  await apply({items:[{record:{...original,name:'Fresh change'},expected_updated_at:original.updated_at}]});
  assert.equal((await row()).name,'Fresh change');
  await db.exec(migration);
  assert.deepEqual(await meta(),after);
 } finally {await db.close();}
});
