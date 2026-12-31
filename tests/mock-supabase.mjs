// Local test contract, not a Supabase emulator or production server.
// Uses the actual migration SQL/RLS and mimics only the Auth/PostgREST/Realtime calls this app uses.
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {WebSocketServer} from 'ws';
import {allowRole,adapterSql} from './fixtures/admin-lead-db.mjs';
const db=new PGlite();const logistics=process.env.TEST_LOGISTICS==='1';const files=new Map();
const ids={mentor:'00000000-0000-4000-8000-000000000001',student:'00000000-0000-4000-8000-000000000002',lead:'00000000-0000-4000-8000-000000000003',readonly:'00000000-0000-4000-8000-000000000004',inactive:'00000000-0000-4000-8000-000000000005',assigned:'00000000-0000-4000-8000-000000000006',programManager:'00000000-0000-4000-8000-000000000007',projectManager:'00000000-0000-4000-8000-000000000008',pendingLead:'00000000-0000-4000-8000-000000000009',leadUnassigned:'00000000-0000-4000-8000-000000000010',leadStorage:'00000000-0000-4000-8000-000000000011',leadInactiveArea:'00000000-0000-4000-8000-000000000012',admin:'00000000-0000-4000-8000-000000000013'};
if(logistics)Object.assign(ids,{adminLead:'00000000-0000-4000-8000-000000000014',adminLeadUnassigned:'00000000-0000-4000-8000-000000000015',adminLeadAssigned:'00000000-0000-4000-8000-000000000016',adminLeadInactive:'00000000-0000-4000-8000-000000000017'});
const area='44180000-0000-4000-8000-000000000001',power='44180000-0000-4000-8000-000000000002';
const drawer='10000000-0000-4000-8000-000000000001',item='20000000-0000-4000-8000-000000000001';
await db.exec("create role anon;create role authenticated;create schema auth;create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}',last_sign_in_at timestamptz default now(),email_confirmed_at timestamptz default now(),banned_until timestamptz);create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;grant usage on schema auth to authenticated;grant execute on function auth.uid() to authenticated;");
if(logistics)await db.exec("create schema storage;create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text);alter table storage.objects enable row level security;grant usage on schema storage to authenticated;grant select,insert,update,delete on storage.objects to authenticated;");
for(const [role,id]of Object.entries(ids))await db.query('insert into auth.users(id,email) values($1,$2)',[id,role+'@example.test']);
for(const file of ['001_initial_schema.sql','002_rls_policies.sql','003_operations_and_seed.sql'])await db.exec(await readFile(new URL('../supabase/migrations/'+file,import.meta.url),'utf8'));
if(logistics)await allowRole(db);
await db.exec("insert into public.areas(id,slug,name,active) values('44180000-0000-4000-8000-000000000098','storage-closet','Storage Closet',true),('44180000-0000-4000-8000-000000000097','retired-area','Retired Area',false)");
for(const [role,id]of Object.entries(ids))await db.query('update public.profiles set role=$1,display_name=$2,primary_area_id=$3,active=$4 where id=$5',[role.startsWith('adminLead')?'admin_lead':role.startsWith('lead')?'lead':['inactive','assigned','programManager','projectManager','pendingLead'].includes(role)?'student':role,role[0].toUpperCase()+role.slice(1),['lead','adminLead','adminLeadInactive'].includes(role)?area:role==='leadStorage'?'44180000-0000-4000-8000-000000000098':role==='leadInactiveArea'?'44180000-0000-4000-8000-000000000097':null,!['inactive','adminLeadInactive'].includes(role),id]);
const asUser=(id,fn)=>db.transaction(async tx=>{await tx.exec('set local role authenticated');await tx.query("select set_config('request.jwt.claim.sub',$1,true)",[id]);return fn(tx);});
await asUser(ids.mentor,async tx=>{
 await tx.query("insert into public.locations(id,name,code,location_type) values($1,'TA-01','TA-01','Drawer')",[drawer]);
 await tx.query("insert into public.categories(name) values('Tools')");
 await tx.query("insert into public.inventory_items(id,name,area_id,category,item_type,ownership,quantity,expected_quantity,minimum_quantity,target_quantity,location_id) values($1,'5/32\" Allen wrench',$2,'Tools','Tool','Shared / School',4,4,2,6,$3),('20000000-0000-4000-8000-000000000002','Power tool',$4,'Tools','Tool','FRC 4418',2,2,1,3,$3)",[item,area,drawer,power]);
});
if(logistics)for(const file of ['004_balances_travel_media.sql','005_private_inventory_media.sql'])await db.exec(await readFile(new URL('../supabase/migrations/'+file,import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../supabase/migrations/20261021021658_student_item_creation.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('../supabase/migrations/20261028020953_lead_item_creation.sql',import.meta.url),'utf8'));
if(logistics){
 await db.exec(`create table public.team_positions(key text primary key,active boolean not null default true);
 create table public.team_member_positions(user_id uuid references public.profiles,position_key text references public.team_positions,revoked_at timestamptz);
 create table public.team_attendance_members(student_id uuid primary key references public.profiles,member_status text not null);
 alter table public.team_positions enable row level security;alter table public.team_member_positions enable row level security;alter table public.team_attendance_members enable row level security;
 revoke all on public.team_positions,public.team_member_positions,public.team_attendance_members from public,anon,authenticated;
 insert into public.team_positions(key) values('software_lead'),('program_manager'),('product_technical_manager');`);
 for(const [who,key] of [['assigned','software_lead'],['programManager','program_manager'],['projectManager','product_technical_manager'],['pendingLead','software_lead'],['adminLeadAssigned','software_lead'],['adminLeadInactive','software_lead'],['readonly','software_lead']])await db.query('insert into public.team_member_positions(user_id,position_key) values($1,$2)',[ids[who],key]);
 await db.query("insert into public.team_attendance_members(student_id,member_status) values($1,'prospective')",[ids.student]);
 await db.query('update auth.users set last_sign_in_at=null where id=$1',[ids.pendingLead]);
 await db.exec(await readFile(new URL('../supabase/migrations/20261028011601_assigned_student_lead_location_creation.sql',import.meta.url),'utf8'));
 await db.exec(await readFile(new URL('../supabase/migrations/20261028020701_normal_location_types_and_rename.sql',import.meta.url),'utf8'));
 await db.exec(await adapterSql());
 await db.exec(await readFile(new URL('../supabase/migrations/20261028170803_inventory_post_lock_authority.sql',import.meta.url),'utf8'));
 await db.exec(await readFile(new URL('./fixtures/location-rename-live-baseline.sql',import.meta.url),'utf8'));
 await db.exec(await readFile(new URL('../supabase/migrations/20261230020000_inventory_account_lead_location_rename.sql',import.meta.url),'utf8'));
 await db.exec(await readFile(new URL('../supabase/migrations/20261230023400_inventory_location_description.sql',import.meta.url),'utf8'));
 await db.exec(await readFile(new URL('../supabase/migrations/20261130204500_inventory_location_reports.sql',import.meta.url),'utf8'));
 await db.exec(await readFile(new URL('../supabase/migrations/20261230023001_inventory_health_summary.sql',import.meta.url),'utf8'));
 await db.exec(await readFile(new URL('../supabase/migrations/20261230023002_inventory_storage_reorganization.sql',import.meta.url),'utf8'));
 await db.exec(await readFile(new URL('../supabase/migrations/20261231001444_inventory_bulk_stock_level.sql',import.meta.url),'utf8'));
}

const jwt=id=>Buffer.from(JSON.stringify({alg:'HS256',typ:'JWT'})).toString('base64url')+'.'+Buffer.from(JSON.stringify({sub:id,aud:'authenticated',role:'authenticated',exp:Math.floor(Date.now()/1000)+3600,iat:Math.floor(Date.now()/1000)})).toString('base64url')+'.test-signature';
const user=id=>({id,email:Object.keys(ids).find(k=>ids[k]===id)+'@example.test',aud:'authenticated',role:'authenticated',app_metadata:{provider:'email',providers:['email']},user_metadata:{},created_at:new Date().toISOString()});
const session=id=>({access_token:jwt(id),refresh_token:'refresh-'+id,expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,token_type:'bearer',user:user(id)});
const identity=req=>{try{return JSON.parse(Buffer.from(req.headers.authorization.split(' ')[1].split('.')[1],'base64url').toString()).sub;}catch{return null;}};
const clients=new Map();
const broadcast=()=>{for(const [socket,info]of clients)if(socket.readyState===1)socket.send(JSON.stringify([info.joinRef,null,info.topic,'postgres_changes',{ids:info.changes.map(c=>c.id),data:{schema:'public',table:'inventory_items',type:'UPDATE',commit_timestamp:new Date().toISOString(),columns:[{name:'id',type:'uuid'}],record:{id:item},old_record:{}}}]));};
const server=createServer(async(req,res)=>{
 res.setHeader('Access-Control-Allow-Origin','*');res.setHeader('Access-Control-Allow-Headers','*');res.setHeader('Access-Control-Allow-Methods','GET,POST,PATCH,PUT,DELETE,OPTIONS');res.setHeader('Content-Type','application/json');
 const send=(status,data)=>{res.statusCode=status;res.end(JSON.stringify(data));};
 if(req.method==='OPTIONS'){res.writeHead(204);res.end();return;}
 const chunks=[];for await(const c of req)chunks.push(c);const bytes=Buffer.concat(chunks);const input=bytes.length&&req.headers['content-type']?.includes('application/json')?JSON.parse(bytes.toString()):{};
 const url=new URL(req.url,'http://127.0.0.1:54329');
 if(url.pathname==='/health'){send(200,{ok:true});return;}
 if(url.pathname==='/auth/v1/token'){
  const role=input.email?.split('@')[0];const id=url.searchParams.get('grant_type')==='refresh_token'?input.refresh_token?.replace('refresh-',''):ids[role];
  if(!id||input.password&&input.password!=='test-password'){send(400,{error:'invalid_grant',error_description:'Invalid login credentials',msg:'Invalid login credentials'});return;}send(200,session(id));return;
 }
 if(url.pathname==='/auth/v1/recover'){send(200,{});return;}
 if(url.pathname.startsWith('/storage/v1/object/sign/inventory-media/')&&req.method==='GET'){const path=decodeURIComponent(url.pathname.replace('/storage/v1/object/sign/inventory-media/',''));const file=files.get(path);if(!file){send(404,{message:'Not found'});return;}res.setHeader('Content-Type',file.type);res.end(file.bytes);return;}
 const id=identity(req);if(!id){send(401,{message:'Authentication required'});return;}
 if(url.pathname==='/auth/v1/user'){send(200,user(id));return;}
 if(url.pathname==='/auth/v1/logout'){send(200,{});return;}
 try{
  if(logistics&&url.pathname.startsWith('/storage/v1/object/')){
   const path=decodeURIComponent(url.pathname.replace(/^\/storage\/v1\/object\/(sign\/)?inventory-media\/?/,''));
   if(url.pathname.includes('/sign/')){const r=await asUser(id,tx=>tx.query("select name from storage.objects where bucket_id='inventory-media' and name=$1",[path]));if(!r.rows.length)throw new Error('Photo not found');send(200,{signedURL:'/object/sign/inventory-media/'+path+'?token=test-only'});return;}
   if(req.method==='POST'){await asUser(id,tx=>tx.query("insert into storage.objects(bucket_id,name) values('inventory-media',$1)",[path]));files.set(path,{bytes,type:req.headers['content-type']});send(200,{Key:'inventory-media/'+path});return;}
   if(req.method==='DELETE'){for(const name of input.prefixes??[]){await asUser(id,tx=>tx.query("delete from storage.objects where bucket_id='inventory-media' and name=$1",[name]));files.delete(name);}send(200,[]);return;}
  }
  if(url.pathname.startsWith('/rest/v1/rpc/')){
   const fn=url.pathname.split('/').at(-1);let result;
   if(fn==='inventory_features'){send(logistics?200:404,logistics?5:{code:'PGRST202',message:'V1 fixture has no logistics migration'});return;}
   if(fn==='inventory_storage_reorganization_context'){if(!logistics){send(404,{code:'PGRST202',message:'Storage organization migration is not installed'});return;}const context=await asUser(id,tx=>tx.query('select public.inventory_storage_reorganization_context() result'));send(200,context.rows[0].result);return;}
   if(fn==='inventory_health_open_reports'){if(!logistics){send(404,{code:'PGRST202',message:'Inventory health migration is not installed'});return;}const r=await asUser(id,tx=>tx.query('select * from public.inventory_health_open_reports()'));send(200,r.rows);return;}
   if(fn==='inventory_location_creation_context'){if(!logistics){send(404,{code:'PGRST202',message:'Location permission migration is not installed'});return;}const context=await asUser(id,tx=>tx.query('select public.inventory_location_creation_context() result'));send(200,context.rows[0].result);return;}
   if(fn==='change_inventory_quantity')result=await asUser(id,tx=>tx.query('select public.change_inventory_quantity($1,$2,$3,$4,$5) as result',[input.p_id,input.p_delta,input.p_quantity,input.p_expected_updated_at,input.p_verify]));
   else if(fn==='inventory_action')result=await asUser(id,tx=>tx.query('select public.inventory_action($1,$2) as result',[input.p_action,JSON.stringify(input.p_data)]));
   else if(fn==='record_inventory_stock_level')result=await asUser(id,tx=>tx.query('select public.record_inventory_stock_level($1,$2,$3,$4,$5) as result',[input.p_item,input.p_location,input.p_level,input.p_item_version,input.p_balance_version]));
   else if(fn==='verify_balance_location')result=await asUser(id,tx=>tx.query('select public.verify_balance_location($1,$2) as result',[input.p_location,JSON.stringify(input.p_expected)]));
   else if(fn==='verify_inventory_drawer')result=await asUser(id,tx=>tx.query('select public.verify_inventory_drawer($1,$2) as result',[input.p_location_id,JSON.stringify(input.p_expected)]));
   else if(fn==='apply_inventory_changes')result=await asUser(id,tx=>tx.query('select public.apply_inventory_changes($1) as result',[JSON.stringify(input.p_changes)]));
   else throw new Error('Unknown RPC');
   send(200,result.rows[0]?.result??null);broadcast();return;
  }
  const table=url.pathname.split('/').at(-1);if(!['profiles','inventory_items','inventory_events','areas','locations','categories','inventory_balances','inventory_movements','trip_manifest_items','trips','inventory_media'].includes(table))throw new Error('Unknown table');
  const values=[],clauses=[];for(const [key,val]of url.searchParams)if(['id','updated_at','inventory_item_id','area_id','entity_id','trip_id'].includes(key)&&val.startsWith('eq.')){values.push(val.slice(3));clauses.push(`${key}=$${values.length}`);}
  let sql;
  if(table==='inventory_media'&&req.method==='POST'){
   sql='insert into public.inventory_media(entity_type,entity_id,path,alt_text) values($1,$2,$3,$4) returning *';values.push(input.entity_type,input.entity_id,input.path,input.alt_text);
  }else if(table==='inventory_media'&&req.method==='DELETE'){
   sql=`delete from public.inventory_media ${clauses.length?'where '+clauses.join(' and '):''} returning *`;
  }else if(req.method==='PATCH'&&['profiles','inventory_media'].includes(table)){
   const sets=[];for(const key of (table==='profiles'?['display_name','role','primary_area_id','active']:['path','alt_text','entity_type','entity_id']))if(key in input){values.push(input[key]);sets.push(`${key}=$${values.length}`);}
   sql=`update public.${table} set ${sets.join(',')} ${clauses.length?'where '+clauses.join(' and '):''} returning *`;
  }else{
   const order=url.searchParams.get('order')?.startsWith('created_at')?'created_at desc':table==='categories'?'name':'id';
   sql=`select * from public.${table} ${clauses.length?'where '+clauses.join(' and '):''} order by ${order} limit ${Math.min(Number(url.searchParams.get('limit')??1000),1000)} offset ${Number(url.searchParams.get('offset')??0)}`;
  }
  const result=await asUser(id,tx=>tx.query(sql,values));
  if(req.headers.accept?.includes('vnd.pgrst.object')){if(result.rows.length!==1){send(406,{message:'Profile not found'});return;}send(200,result.rows[0]);}
  else send(200,result.rows);
  if(req.method==='PATCH')broadcast();
 }catch(e){send(e.code==='42501'?403:409,{message:e.message,code:e.code??'ERROR'});}
});
const ws=new WebSocketServer({server});
ws.on('connection',socket=>socket.on('message',raw=>{
 const [join_ref,ref,topic,event,payload]=JSON.parse(raw.toString());const message={join_ref,ref,topic,event,payload};
 if(message.event==='phx_join'){
  const changes=(message.payload.config?.postgres_changes??[]).map((c,n)=>({...c,id:n+1}));clients.set(socket,{topic:message.topic,changes,joinRef:message.join_ref});
  socket.send(JSON.stringify([message.join_ref,message.ref,message.topic,'phx_reply',{status:'ok',response:{postgres_changes:changes}}]));
 }else if(message.event==='heartbeat')socket.send(JSON.stringify([message.join_ref,message.ref,'phoenix','phx_reply',{status:'ok',response:{}}]));
 else if(message.event==='phx_leave'){clients.delete(socket);socket.send(JSON.stringify([message.join_ref,message.ref,message.topic,'phx_reply',{status:'ok',response:{}}]));}
}));
server.listen(54329,'127.0.0.1',()=>console.log('Local Supabase contract fixture ready'));
