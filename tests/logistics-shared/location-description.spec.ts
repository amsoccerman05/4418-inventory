import {test,expect} from '@playwright/test';
const api='http://127.0.0.1:54329';
test('mentor can clear the description suffix without renaming the location',async({page})=>{
 const token=await page.request.post(api+'/auth/v1/token?grant_type=password',{data:{email:'mentor@example.test',password:'test-password'}}),session=await token.json(),headers={Authorization:'Bearer '+session.access_token};
 await page.addInitScript(session=>localStorage.setItem('sb-127-auth-token',JSON.stringify(session)),session);
 const response=await page.request.post(api+'/rest/v1/rpc/inventory_action',{headers,data:{p_action:'create_location',p_data:{name:'Synthetic Wire Management',kind:'Box',classification:'permanent',note:'Robot Service'}}});expect(response.ok()).toBe(true);const {id}=await response.json();
 await page.goto('/#location/'+id);
 await expect(page.getByRole('heading',{name:'Synthetic Wire Management — Robot Service',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Edit storage settings',exact:true}).click();await page.getByLabel('Description (optional)',{exact:true}).fill('');
 await page.getByRole('button',{name:'Save storage settings',exact:true}).click();await expect(page.getByRole('dialog')).toHaveCount(0);await expect(page.getByRole('heading',{name:'Synthetic Wire Management',exact:true})).toBeVisible();
 const [saved]=await (await page.request.get(api+'/rest/v1/locations?id=eq.'+id,{headers})).json();expect(saved.id).toBe(id);expect(saved.name).toBe('Synthetic Wire Management');expect(saved.description).toBe('');
});
