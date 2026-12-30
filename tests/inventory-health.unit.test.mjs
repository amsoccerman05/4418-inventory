import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

// Load production TS modules through TypeScript into in-memory data URLs.
const cache=new Map();
function moduleUrl(path) {
 if(cache.has(path))return cache.get(path);
 let source=readFileSync(new URL(path,import.meta.url),'utf8');
 let code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
 code=code.replace(/from ['"](\.[^'"]+)['"]/g,(_match,dep)=> {
  const next=new URL(dep+'.ts',new URL(path,import.meta.url));
  return 'from '+JSON.stringify(moduleUrl(next.href));
 });
 const url='data:text/javascript;base64,'+Buffer.from(code).toString('base64');cache.set(path,url);return url;
}
const {buildInventoryHealth,selectOpenReports,UNASSIGNED_AREA}=await import(moduleUrl('../src/inventory-health-model.ts'));
const now=Date.parse('2026-12-29T18:00:00Z');
const recent=new Date(now-86400000).toISOString(),old=new Date(now-91*86400000).toISOString();
const base={itemType:'Tool',expectedQuantity:4,ownership:'FRC 4418',areaId:'power',locationId:'drawer',quantity:2,minimum:1,lastVerified:recent,unit:'each'};
const items=[
 {...base,id:'a',name:'Wrench',quantity:4},
 {...base,id:'b',name:'Socket',quantity:2,minimum:2},
 {...base,id:'c',name:'  Socket ',areaId:'fab',quantity:1},
 {...base,id:'d',name:'Socket',locationId:'drawer2',quantity:3},
 {...base,id:'e',name:'Wire',itemType:'Consumable',expectedQuantity:null,locationId:'drawer',quantity:0},
 {...base,id:'f',name:'Zip ties',itemType:'Consumable',expectedQuantity:null,areaId:'unknown',locationId:'inactive',quantity:0},
];
const locations=[
 {id:'drawer',name:'Drawer 1',kind:'Drawer',areaId:'power'},
 {id:'drawer2',name:'Drawer 2',kind:'Drawer'},
 {id:'empty',name:'Empty drawer',kind:'Drawer'},
 {id:'away',name:'Away stock',kind:'Bin'},
 {id:'inactive',name:'Archived drawer',kind:'Drawer',active:false},
];
const db={version:1,areas:[{id:'power',name:'Power'},{id:'fab',name:'Fabrication'}],categories:[],items,locations,
 logistics:{balances:[
  {itemId:'a',locationId:'drawer',quantity:1,lastVerified:recent},
  {itemId:'a',locationId:'away',quantity:3,lastVerified:recent},
  {itemId:'b',locationId:'drawer',quantity:2,lastVerified:old},
  {itemId:'c',locationId:'drawer',quantity:1,lastVerified:''},
  {itemId:'d',locationId:'drawer2',quantity:3,lastVerified:recent},
  {itemId:'e',locationId:'drawer',quantity:0,lastVerified:recent},
  {itemId:'f',locationId:'inactive',quantity:0,lastVerified:''}
 ],trips:[],manifest:[],movements:[],media:[]}
};
test('uses total stock for true missing tools; deliberately moved units are accounted for',()=>{
 const h=buildInventoryHealth(db,'power',now);
 assert.deepEqual(h.missing.map(r=>[r.item.id,r.missing]),[['b',2],['d',1]]);
 assert.deepEqual(h.low.map(r=>r.id),['e','b']);
 assert.deepEqual(h.drawers.map(r=>[r.location.id,r.unchecked,r.tracked]),[['drawer',1,3]]);
 assert.deepEqual(h.duplicateRecords.map(r=>r.item.id),['b']);
 assert.equal(h.duplicateRecords[0].other[0].id,'c');
});
test('drawer count means stale actual balance, not stale item-global timestamp; empty and retired excluded',()=>{
 const h=buildInventoryHealth(db,'',now);
 assert.deepEqual(h.drawers.map(r=>[r.location.id,r.unchecked,r.tracked]),[['drawer',2,4]]);
 assert.deepEqual(buildInventoryHealth(db,'fab',now).drawers.map(r=>[r.location.id,r.unchecked]),[['drawer',1]]);
 assert.equal(buildInventoryHealth(db,UNASSIGNED_AREA,now).drawers.length,0);
 assert.deepEqual(db.items,items);
});
test('legacy pre-logistics drawer audits still work',()=>{
 const h=buildInventoryHealth({...db,logistics:undefined,items:[{...base,id:'legacy',name:'Legacy tool',lastVerified:''}]},'',now);
 assert.equal(h.drawers[0].unchecked,1);
 assert.equal(h.missing[0].missing,2);
});
test('report area totals are additive and unknown areas only appear in unassigned',()=>{
 const rows=[{areaId:null,count:2},{areaId:'unknown',count:1},{areaId:'fab',count:4},{areaId:'power',count:3}];
 assert.deepEqual(selectOpenReports(db,rows,'power'),{total:3,byArea:[{areaId:'power',count:3}]});
 assert.deepEqual(selectOpenReports(db,rows,UNASSIGNED_AREA),{total:3,byArea:[{areaId:null,count:3}]});
 assert.equal(selectOpenReports(db,rows,'').total,10);
});
