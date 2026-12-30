import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
const source=readFileSync(new URL('../src/restock-po-model.ts',import.meta.url),'utf8');
const exports={};new Function('exports',ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText)(exports);
const {sheetText,restockTSV,validQuantity,validAmount,sheetTabURL,vendorURL,poStatus,sameOrderGroup}=exports;
test('prevents spreadsheet formulas and extra cells when copying a restock list',()=>{
 assert.equal(sheetText('  =HYPERLINK("https://example.test")'),"'=HYPERLINK(\"https://example.test\")");
 assert.equal(sheetText('\u200b+1+1'),"'+1+1");
 assert.equal(sheetText('@SUM(1,2)'),"'@SUM(1,2)");
 assert.equal(sheetText('-42'),"'-42");
 assert.equal(sheetText('test\t=1\r\nmore'),'test =1 more');
 let data=restockTSV([{item:{name:'=1+1',partNumber:'P\t1',unit:'each',vendor:'vendor',url:'javascript:alert(1)'},quantity:'2'}]);
 assert.equal(data.split('\n').length,2);
 assert.equal(data.split('\n')[1],"'=1+1\tP 1\t2\teach\tvendor\t");
});
test('checks numeric and sheet link input independently',()=>{
 for(const x of ['-2','0','1e12','123.1234567','NaN','Infinity']) assert.equal(validQuantity(x),false,x);
 assert.equal(validQuantity('0.125'),true);assert.equal(validAmount('100.25'),true);assert.equal(validAmount('100.005'),false);
 assert.equal(sheetTabURL('https://docs.google.com/spreadsheets/d/FAKE/edit#gid=123'),true);
 for(const x of ['https://docs.google.com/spreadsheets/d/FAKE/edit','https://docs.google.com.evil/spreadsheets/d/FAKE/edit#gid=1','https://evil.test/foo?gid=1'])assert.equal(sheetTabURL(x),false);
 assert.equal(vendorURL('https://user:password@example.test/product'),'');
 assert.equal(vendorURL('javascript:alert(1)'),'');
 assert.equal(sameOrderGroup({areaId:'a',vendor:' Acme '},{areaId:'a',vendor:'ACME'}),true);
 assert.equal(sameOrderGroup({areaId:'a',vendor:'Acme'},{areaId:'b',vendor:'Acme'}),false);
});
test('school submission does not imply vendor ordered or physical receipt',()=>{
 assert.match(poStatus({status:'submitted_to_school'}),/unconfirmed/);
 assert.equal(poStatus({status:'submitted_to_school',vendor_ordered_at:'test'}),'Vendor order confirmed');
 assert.equal(poStatus({status:'received'}),'Received by Finance');
});
