import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
const source=readFileSync(new URL('../src/bulk-stock-model.ts',import.meta.url),'utf8');
const {bulkNeedsExactReview,bulkCanEstimate,eligibleBulkItem,stockLevelFromValue}=await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString('base64'));
const item={id:'bolts',name:'Bolts',areaId:'fab',itemType:'Part',trackingMode:'quantity',expectedQuantity:null,locationId:'bin-a',quantity:140};
const db={bulkStockLevels:true,areas:[{id:'fab'}],items:[item],locations:[{id:'bin-a',kind:'Bin'},{id:'bin-b',kind:'Box'},{id:'travel',tripId:'t'},{id:'archived',active:false}],logistics:{balances:[
 {itemId:'bolts',locationId:'bin-a',quantity:100,updatedAt:'v',stockLevel:'low'},
 {itemId:'bolts',locationId:'bin-b',quantity:40,updatedAt:'v',stockLevel:'full'},
 {itemId:'bolts',locationId:'travel',quantity:3,updatedAt:'v',stockLevel:'empty'},
 {itemId:'bolts',locationId:'archived',quantity:2,updatedAt:'v',stockLevel:'empty'}
]}};
test('low visuals surface even when exact quantity is large, per-location and area-filtered',()=>{
 assert.deepEqual(bulkNeedsExactReview(db).map(i=>[i.locationId,i.quantity,i.stockLevel]),[['bin-a',100,'low']]);
 assert.equal(bulkNeedsExactReview(db,'power').length,0);
 assert.equal(bulkNeedsExactReview({...db,bulkStockLevels:false}).length,0);
});
test('only nonindividual bulk items without a defined exact expectation qualify',()=>{
 for(const type of ['Part','Consumable','Raw Material'])assert.equal(eligibleBulkItem({...item,itemType:type}),true);
 for(const type of ['Tool','Asset'])assert.equal(eligibleBulkItem({...item,itemType:type}),false);
 assert.equal(eligibleBulkItem({...item,trackingMode:'individual'}),false);
 assert.equal(eligibleBulkItem({...item,expectedQuantity:10}),false);
 assert.equal(bulkCanEstimate(db,{...item,balanceLocationId:'bin-a',balanceUpdatedAt:'v',homeLocationId:'bin-a'}),true);
 assert.equal(bulkCanEstimate(db,{...item,balanceLocationId:'bin-a'}),false);
 assert.equal(stockLevelFromValue(null),undefined);
 assert.equal(stockLevelFromValue('empty'),'empty');
});
