import {test,expect,type Page} from '@playwright/test';
const api='http://127.0.0.1:54329';
async function token(page:Page,role:string){const response=await page.request.post(api+'/auth/v1/token?grant_type=password',{data:{email:role+'@example.test',password:'test-password'}});expect(response.ok()).toBe(true);return response.json();}
async function login(page:Page,role:string,url='/#locations'){const t=await token(page,role);await page.addInitScript(t=>localStorage.setItem('sb-127-auth-token',JSON.stringify(t)),t);await page.goto(url);}
async function create(page:Page,headers:Record<string,string>,name:string,kind:string,parentId?:string){const r=await page.request.post(api+'/rest/v1/rpc/inventory_action',{headers,data:{p_action:'create_location',p_data:{name,kind,classification:'permanent',...(parentId?{parentId}:{})}}});expect(r.ok()).toBe(true);return (await r.json()).id as string;}
async function read(page:Page,headers:Record<string,string>,id:string){const response=await page.request.get(api+'/rest/v1/locations?id=eq.'+id,{headers});expect(response.ok()).toBe(true);return (await response.json())[0];}
test('Lead can move a normal bin, batch label and archive an unused location without changing identity',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const headers={Authorization:'Bearer '+(await token(page,'mentor')).access_token};
 const source=await create(page,headers,'Synthetic storage A','Toolbox'),destination=await create(page,headers,'Synthetic storage B','Toolbox'),bin=await create(page,headers,'Synthetic label bin','Bin',source);
 await login(page,'lead','/#location/'+bin);
 await page.getByRole('button',{name:'Move location',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Move location'});
 await dialog.getByLabel('Destination storage container',{exact:true}).selectOption(destination);await dialog.getByRole('button',{name:'Move location',exact:true}).click();
 await expect(dialog).toHaveCount(0);await expect(page).toHaveURL(new RegExp('#location/'+bin+'$'));expect((await read(page,headers,bin)).parent_id).toBe(destination);
 await page.goto('/#locations');await page.getByRole('button',{name:'Batch print QR labels',exact:true}).click();await page.getByLabel('Filter locations').fill('Synthetic storage B');
 await page.getByRole('checkbox',{name:'Synthetic storage B → Synthetic label bin',exact:true}).check();await expect(page.getByRole('status').filter({hasText:'1 selected'})).toBeVisible();
 // Print only the selected label, with the new physical path and permanent ID via QR.
 await expect(page.locator('.storage-print-labels > .bin-print-label')).toHaveCount(1);
 await expect(page.locator('.storage-print-labels .bin-label-title')).toContainText('Synthetic storage B → Synthetic label bin');
 await page.emulateMedia({media:'print'});await expect(page.locator('.storage-print-labels')).toBeVisible();await page.emulateMedia({media:'screen'});
 await page.goto('/#location/'+bin);await page.getByRole('button',{name:'Archive location',exact:true}).click();
 await page.getByRole('dialog',{name:'Archive location'}).getByRole('button',{name:'Archive location',exact:true}).click();
 await expect(page).toHaveURL(/#locations$/);expect((await read(page,headers,bin)).active).toBe(false);
 await page.goto('/#location/'+bin);await expect(page.getByRole('heading',{name:'Synthetic label bin',exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'Restore location',exact:true})).toHaveCount(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
test('mentor can restore an archived location from the archived list, ordinary Student lacks structural tools',async({page,browser})=>{
 const headers={Authorization:'Bearer '+(await token(page,'mentor')).access_token},id=await create(page,headers,'Synthetic archived box','Box'),r=await read(page,headers,id);
 expect((await page.request.post(api+'/rest/v1/rpc/inventory_action',{headers,data:{p_action:'archive_location',p_data:{id,updatedAt:r.updated_at}}})).ok()).toBe(true);
 await login(page,'mentor');await page.getByRole('button',{name:'Synthetic archived box',exact:true}).click();
 await page.getByRole('button',{name:'Restore location',exact:true}).click();await page.getByRole('dialog',{name:'Restore location'}).getByRole('button',{name:'Restore location',exact:true}).click();
 await expect(page).toHaveURL(/#locations$/);expect((await read(page,headers,id)).active).toBe(true);
 const student=await browser.newPage();try{await login(student,'student','/#location/'+id);await expect(student.getByRole('heading',{name:'Synthetic archived box',exact:true})).toBeVisible();
  await expect(student.getByRole('button',{name:'Move location',exact:true})).toHaveCount(0);await expect(student.getByRole('button',{name:'Archive location',exact:true})).toHaveCount(0);
 }finally{await student.close();}
});
