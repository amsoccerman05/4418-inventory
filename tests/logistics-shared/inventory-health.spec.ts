import {expect,test,type Page} from '@playwright/test';
const api='http://127.0.0.1:54329';
const power='44180000-0000-4000-8000-000000000001';
const second='44180000-0000-4000-8000-000000000002';
async function login(page:Page,role:string){
 const response=await page.request.post(api+'/auth/v1/token?grant_type=password',{data:{email:role+'@example.test',password:'test-password'}});
 const session=await response.json();
 await page.addInitScript(session=>localStorage.setItem('sb-127-auth-token',JSON.stringify(session)),session);
}

for(const [role,width] of [['mentor',1440],['lead',390],['assigned',320]] as const)test(`${role} sees read-only health and team-area report totals on ${width}px`,async({page})=>{
 await page.setViewportSize({width,height:900});await login(page,role);
 const requests:string[]=[];
 await page.route(/\/rpc\/inventory_health_open_reports(?:\?.*)?$/,route=>{
  requests.push(route.request().method());return route.fulfill({status:200,json:[{area_id:power,open_count:2},{area_id:second,open_count:3},{area_id:null,open_count:1}]});
 });
 await page.goto('/#dashboard');
 await page.getByRole('button',{name:'Open inventory health'}).click();
 await expect(page.getByRole('heading',{name:'Inventory health',exact:true})).toBeVisible();
 const reports=page.getByRole('region',{name:'Open location reports'});
 const filter=page.getByLabel('Health team area');
 await filter.selectOption('');await expect(reports.getByRole('heading')).toHaveText('Open location reports 6');
 await filter.selectOption(second);await expect(reports.getByRole('heading')).toHaveText('Open location reports 3');
 await filter.selectOption('__unassigned__');await expect(reports.getByRole('heading')).toHaveText('Open location reports 1');
 for(const name of ['Missing tools','Low / out of stock','Unverified drawers','Possible duplicates'])await expect(page.getByRole('region',{name,exact:true})).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
 await expect(reports.getByRole('button',{name:'Review reports in Locations'})).toHaveCount(role==='mentor'?1:0);
 expect(requests.length).toBeGreaterThan(0);
 expect(requests.every(method=>method==='GET')).toBe(true);
 await page.getByRole('button',{name:'← Dashboard',exact:true}).click();
 await expect(page.getByRole('button',{name:'Open inventory health'})).toBeVisible();
 await page.unrouteAll({behavior:'wait'});
});

for(const role of ['student','readonly'])test(`${role} cannot open health by navigating directly`,async({page})=>{
 await login(page,role);let called=false;
 await page.route(/\/rpc\/inventory_health_open_reports(?:\?.*)?$/,route=>{called=true;return route.fulfill({status:200,json:[]});});
 await page.goto('/#health');
 await expect(page.getByRole('heading',{name:'Inventory health is restricted'})).toBeVisible();
 await expect(page.getByRole('region',{name:'Open location reports'})).toHaveCount(0);
 expect(called).toBe(false);
 await page.unrouteAll({behavior:'wait'});
});

test('report API rejection never masquerades as zero; retry succeeds without a write',async({page})=>{
 await login(page,'mentor');let fail=true;
 await page.route(/\/rpc\/inventory_health_open_reports(?:\?.*)?$/,route=>route.fulfill(fail?{status:503,json:{code:'PGRST202',message:'Synthetic unavailable'}}:{status:200,json:[]}));
 await page.goto('/#health');
 const reports=page.getByRole('region',{name:'Open location reports'});
 await expect(reports.getByRole('alert')).toContainText('Unknown is not zero');
 await expect(reports.getByText('No open reports in this selection.')).toHaveCount(0);
 fail=false;await reports.getByRole('button',{name:'Retry report totals'}).click();
 await expect(reports.getByRole('heading')).toHaveText('Open location reports 0');
 await page.unrouteAll({behavior:'wait'});
});
