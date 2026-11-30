import { expect, test, type Page } from '@playwright/test';
const bin='10000000-0000-4000-8000-000000000081', item='20000000-0000-4000-8000-000000000081';
const profile='30000000-0000-4000-8000-000000000081', area='40000000-0000-4000-8000-000000000081';
const reportId='50000000-0000-4000-8000-000000000081';
const target=`/#location/${bin}`;
const canonical=`https://inventory.frc4418.org${target}`;
async function fixture(page:Page,role:'student'|'mentor'|'readonly') {
 const writes:{path:string;data:unknown}[]=[];
 const user={id:profile,email:'synthetic@example.test',user_metadata:{},app_metadata:{},aud:'authenticated'};
 const jwt=Buffer.from(JSON.stringify({alg:'HS256',typ:'JWT'})).toString('base64url')+'.'+Buffer.from(JSON.stringify({sub:profile,exp:Math.floor(Date.now()/1000)+3600})).toString('base64url')+'.test';
 let resolved=false, sent=false;
 await page.route('http://127.0.0.1:54328/**',async route=>{
  const url=new URL(route.request().url());const path=url.pathname.split('/').at(-1)!;
  const method=route.request().method();const one=route.request().headers().accept?.includes('object+json');
  const send=(value:unknown,status=200)=>route.fulfill({status,json:value,headers:{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'GET,POST,PATCH,OPTIONS'}});
  if(method==='OPTIONS')return send({});
  if(path==='token')return send({access_token:jwt,refresh_token:'synthetic-refresh',expires_in:3600,token_type:'bearer',user});
  if(path==='user')return send({user});
  if(path==='inventory_features')return send(4);
  if(path==='inventory_location_creation_context')return send({user_id:profile,assigned_lead:false});
  if(path==='inventory_location_reports'){
   if(['POST','PATCH'].includes(method))writes.push({path,data:route.request().postDataJSON()});
   if(method==='POST'){if(sent)return send({code:'23505'},409);sent=true;return send(null,201);}
   if(method==='PATCH'){resolved=true;return send([{id:reportId}]);}
   return send(resolved?[]:[{id:reportId,location_id:bin,item_id:item,kind:'not_here',created_at:'2026-11-23T00:00:00Z'}]);
  }
  const data:Record<string,object[]>={profiles:[{id:profile,email:user.email,display_name:'Synthetic team member',role,active:true}],areas:[{id:area,slug:'software',name:'Software',active:true}],locations:[{id:bin,name:'Synthetic bin',location_type:'Bin',room:'Lab',storage:'Storage',active:true}],categories:[{name:'Tools'}],inventory_items:[{id:item,name:'Synthetic wrench',location_id:bin,area_id:area,category:'Tools',item_type:'Tool',quantity:4,expected_quantity:4,minimum_quantity:1,target_quantity:6,unit:'each',ownership:'FRC 4418'}],inventory_balances:[{id:'60000000-0000-4000-8000-000000000081',inventory_item_id:item,location_id:bin,quantity:4}]};
  if(method!=='GET')writes.push({path,data:route.request().postData()});
  return send(one?data[path]?.[0]??null:data[path]??[]);
 });
 return writes;
}
async function signIn(page:Page) {
 await page.getByLabel('Team account email').fill('synthetic@example.test');
 await page.getByLabel('Password',{exact:true}).fill('synthetic-pass');
 await page.getByRole('button',{name:'Sign in',exact:true}).click();
}
test('phone scan preserves the bin across sign-in and prints only an ID-based label',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const writes=await fixture(page,'student');
 await page.goto(target);
 await expect(page.getByRole('heading',{name:'Inventory sign in'})).toBeVisible();
 await expect(page.getByText('Synthetic wrench')).toHaveCount(0);
 await signIn(page);
 await expect(page).toHaveURL(new RegExp(bin+'$'));
 await expect(page.getByRole('heading',{name:'Synthetic bin'})).toBeVisible();
 await expect(page.getByRole('button',{name:'Synthetic wrench',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'QR label'}).click();
 await expect(page.getByRole('link',{name:'Open QR link'})).toHaveAttribute('href',canonical);
 await expect(page.locator('.bin-label-preview svg path')).toHaveCount(2);
 await page.emulateMedia({media:'print'});
 await expect(page.locator('.bin-print-label')).toBeVisible();
 await expect(page.locator('.app')).toBeHidden();
 await page.emulateMedia({media:'screen'});
 await page.getByRole('button',{name:'Report an issue'}).click();
 await page.getByRole('combobox',{name:'Issue',exact:true}).selectOption('empty_bin');
 await expect(page.getByRole('combobox',{name:'Item (optional)',exact:true})).toHaveCount(0);
 await page.getByRole('button',{name:'Send report',exact:true}).click();
 await expect(page.getByRole('status').filter({hasText:'Report sent'})).toContainText('Inventory was not changed');
 expect(writes).toEqual([{path:'inventory_location_reports',data:{kind:'empty_bin',item_id:null,location_id:bin}}]);
 await expect(page.getByRole('row').filter({hasText:'Synthetic wrench'})).toContainText('4');
});
test('mentor reviews a location report without writing an inventory item',async({page})=>{
 const writes=await fixture(page,'mentor');
 await page.goto('/#locations');await signIn(page);
 await page.getByRole('button',{name:'Location issue reports'}).click();
 await expect(page.getByText('Item not here · Synthetic wrench')).toBeVisible();
 await page.getByRole('button',{name:'Mark reviewed'}).click();
 await expect(page.getByText('No open reports.')).toBeVisible();
 expect(writes).toEqual([{path:'inventory_location_reports',data:{resolved:true}}]);
});
test('readonly member can open a valid bin but cannot report; stale labels show a recovery link',async({page})=>{
 const writes=await fixture(page,'readonly');
 await page.goto(target);await signIn(page);
 await expect(page.getByRole('heading',{name:'Synthetic bin'})).toBeVisible();
 await expect(page.getByRole('button',{name:'QR label'})).toBeVisible();
 await expect(page.getByRole('button',{name:'Report an issue'})).toHaveCount(0);
 await page.goto('/#location/10000000-0000-4000-8000-000000000099');
 await expect(page.getByRole('heading',{name:'Location unavailable'})).toBeVisible();
 await page.getByRole('button',{name:'Browse locations'}).click();
 await expect(page).toHaveURL(/#locations$/);
 expect(writes).toEqual([]);
});
