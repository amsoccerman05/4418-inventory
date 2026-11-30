import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { allowRole } from './fixtures/admin-lead-db.mjs';

const db = new PGlite();
const roles = ['student','project_lead','admin_lead','lead','readonly','mentor','admin','inactive'];
const ids = Object.fromEntries(roles.map((role,n)=>[role,`00000000-0000-4000-8000-${String(n+1).padStart(12,'0')}`]));
const active = '10000000-0000-4000-8000-000000000001';
const archival = '10000000-0000-4000-8000-000000000002';
const nonexistent = '10000000-0000-4000-8000-000000000003';
const table = 'public.inventory_location_reports';
const role = (name,fn) => db.transaction(async tx=>{
 await tx.exec(`set local role ${name==='anon'?'anon':'authenticated'}`);
 await tx.query("select set_config('request.jwt.claim.sub',$1,true)",[ids[name]??'']);
 return fn(tx);
});
const report = (name,location=active,kind='not_here',item=null) => role(name,tx=>tx.query(`insert into ${table}(location_id,kind,item_id) values($1,$2,$3)`,[location,kind,item]));
const sqlState = code => ({code});
before(async()=>{
 await db.exec(`create role anon;create role authenticated;create schema auth;
 create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}');
 create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
 grant usage on schema auth to authenticated;grant execute on function auth.uid() to authenticated;
 create schema storage;create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
 create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text);alter table storage.objects enable row level security;
 grant usage on schema storage to authenticated;grant select,insert,update,delete on storage.objects to authenticated;`);
 for(const filename of ['001_initial_schema.sql','002_rls_policies.sql','003_operations_and_seed.sql','004_balances_travel_media.sql','005_private_inventory_media.sql'])await db.exec(await readFile(new URL('../supabase/migrations/'+filename,import.meta.url),'utf8'));
 await allowRole(db);
 await db.exec("alter table public.profiles drop constraint profiles_role_check; alter table public.profiles add check (role in ('readonly','student','project_lead','lead','admin_lead','admin','mentor'));");
 for(const [name,id] of Object.entries(ids)){
  await db.query('insert into auth.users(id,email) values($1,$2)',[id,name+'@example.test']);
  await db.query('update public.profiles set role=$1,active=$2 where id=$3',[name==='inactive'?'student':name,name!=='inactive',id]);
 }
 await db.query("insert into public.locations(id,name,location_type,active) values($1,'Synthetic test bin','Bin',true),($2,'Retired test bin','Bin',false)",[active,archival]);
 await db.exec(await readFile(new URL('../supabase/migrations/20261130204500_inventory_location_reports.sql',import.meta.url),'utf8'));
});
after(()=>db.close());

test('report scope, review scope, dedupe, and no stock/location/history writes',async()=>{
 const reserved='44180000-0000-4000-8000-000000000099';
 const snapshot=()=>db.query(`select (select jsonb_agg(to_jsonb(i) order by id) from public.inventory_items i) items,
  (select jsonb_agg(to_jsonb(l) order by id) from public.locations l) locations,
  (select jsonb_agg(to_jsonb(b) order by id) from public.inventory_balances b) balances,
  (select jsonb_agg(to_jsonb(e) order by id) from public.inventory_events e) events`);
 const original=(await snapshot()).rows;
 for(const user of ['student','project_lead','admin_lead','lead']) await report(user);
 await assert.rejects(report('student'),sqlState('23505'));
 await assert.rejects(report('admin'),sqlState('42501'));
 await assert.rejects(report('readonly'),sqlState('42501'));
 await assert.rejects(report('inactive'),sqlState('42501'));
 await assert.rejects(report('anon'),sqlState('42501'));
 await assert.rejects(report('student',archival),sqlState('42501'));
 await assert.rejects(report('student',reserved),sqlState('42501'));
 await assert.rejects(report('student',nonexistent),sqlState('42501'));
 await assert.rejects(report('student',active,'empty_bin',nonexistent),sqlState('42501'));
 await assert.rejects(report('student',active,'wrong_location',nonexistent),sqlState('42501'));
 await assert.rejects(report('student',active,'unknown'),sqlState('23514'));
 await report('student',active,'empty_bin');
 await report('student',active,'wrong_location');
 const read=name=>role(name,tx=>tx.query(`select id,kind from ${table} where not resolved`));
 assert.equal((await read('student')).rows.length,0);
 assert.equal((await read('admin_lead')).rows.length,0);
 assert.equal((await read('mentor')).rows.length,6);
 assert.equal((await read('admin')).rows.length,0);
 await assert.rejects(role('mentor',tx=>tx.query(`select reported_by from ${table}`)),sqlState('42501'));
 await assert.rejects(role('student',tx=>tx.query(`insert into ${table}(location_id,kind,reported_by) values($1,'not_here',$2)`,[active,ids.mentor])),sqlState('42501'));
 const reportId=(await db.query(`select id from ${table} where reported_by=$1 and kind='not_here'`,[ids.student])).rows[0].id;
 const resolve=name=>role(name,tx=>tx.query(`update ${table} set resolved=true where id=$1 and not resolved returning id`,[reportId]));
 assert.equal((await resolve('student')).rows.length,0);
 assert.equal((await resolve('mentor')).rows.length,1);
 assert.equal((await resolve('admin')).rows.length,0);
 await report('student');
 await assert.rejects(role('admin',tx=>tx.query(`delete from ${table}`)),sqlState('42501'));
 assert.deepEqual((await snapshot()).rows,original);
});
