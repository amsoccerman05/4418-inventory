import {test,expect,type Page} from '@playwright/test';
const area='44180000-0000-4000-8000-000000000001',home='10000000-0000-4000-8000-000000000001',item='20000000-0000-4000-8000-000000000001';
const po='50000000-0000-4000-8000-000000000001',line='60000000-0000-4000-8000-000000000001',req='70000000-0000-4000-8000-000000000001';
const row={id:item,name:'Synthetic low-stock bolts',area_id:area,category:'Tools',item_type:'Hardware',ownership:'FRC 4418',quantity:2,expected_quantity:2,minimum_quantity:3,target_quantity:10,unit:'each',location_id:home,vendor:'Example Supply',manufacturer_part_number:'EX01',vendor_url:'https://example.test/bolts',order_status:'Needs Order',updated_at:'2026-12-01T00:00:00Z'};
const track=(status:string)=>({id:line,item_id:item,item_name:row.name,area_id:area,unit:'each',vendor:row.vendor,requested:8,stocked:0,closed_at:null,request_id:req,created_at:row.updated_at,vendor_ordered_at:null,po_id:po,po_number:42,status,can_confirm_order:false,can_reconcile:status==='received'});
async function login(page:Page,role:string){
 let r=await page.request.post('http://127.0.0.1:54329/auth/v1/token?grant_type=password',{data:{email:role+'@example.test',password:'test-password'}});
 const session=await r.json();await page.addInitScript(session=>localStorage.setItem('sb-127-auth-token',JSON.stringify(session)),session);
 await page.route('**/rest/v1/inventory_items*',async route=>route.request().method()==='GET'?route.fulfill({json:[row]}):route.continue());
 await page.goto('/#restock');
}
test('requester selects low-stock item and creates an explicit Finance draft without stock update',async({page})=>{
 let created:any=null,stockWrites=0;
 await page.route('**/rest/v1/rpc/inventory_restock_context',route=>route.fulfill({json:{can_create:true,lines:created?[track('draft')]:[]}}));
 await page.route('**/rest/v1/rpc/inventory_restock_create',route=>{created=route.request().postDataJSON();return route.fulfill({json:po});});
 await page.route('**/rest/v1/rpc/inventory_action',route=>{stockWrites++;return route.continue();});
 await login(page,'student');
 await page.getByRole('checkbox',{name:'Select '+row.name+' for purchase request'}).check();
 await page.getByRole('button',{name:'Prepare PO draft'}).click();
 await expect(page.getByLabel('Requested quantity for '+row.name)).toHaveValue('8');
 await expect(page.getByLabel('Rows to copy into Google Sheets')).toHaveValue(/Example Supply/);
 await page.getByLabel('Google Sheet tab link').fill('https://docs.google.com/spreadsheets/d/SYNTHETIC/edit#gid=42');
 await page.getByLabel('Confirmed sheet total (USD)').fill('10.50');
 await expect(page.getByRole('button',{name:'Save Finance draft'})).toBeDisabled();
 await page.getByLabel('I prepared the school').check();
 await page.getByRole('button',{name:'Save Finance draft'}).click();
 await expect(page.getByText('Draft saved in Finance.',{exact:false})).toBeVisible();
 expect(created.p_lines).toEqual([{item_id:item,quantity:8,updated_at:row.updated_at}]);
 expect(created.p_po.sheet_confirmed).toBe(true);expect(stockWrites).toBe(0);
 await expect(page.getByText('Finance draft',{exact:true})).toBeVisible();
 await expect(page.getByRole('link',{name:'Open draft in Finance'})).toHaveAttribute('href','https://finance.frc4418.org/#po/'+po);
});
test('purchase tracker unavailable leaves normal restock list usable',async({page})=>{
 await page.route('**/rest/v1/rpc/inventory_restock_context',route=>route.fulfill({status:404,json:{message:'unavailable'}}));
 await login(page,'student');
 await expect(page.getByText('Purchase tracking is unavailable.',{exact:false})).toBeVisible();
 await expect(page.getByRole('button',{name:row.name})).toBeVisible();
 await expect(page.getByRole('button',{name:'Prepare PO draft'})).toHaveCount(0);
});
