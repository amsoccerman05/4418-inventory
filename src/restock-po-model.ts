import type {Item} from './data';
export type RestockLink={
 id:string; item_id:string|null; item_name:string; area_id:string; unit:string; vendor:string;
 requested:number;stocked:number;closed_at:string|null;
 request_id:string;created_at:string;vendor_ordered_at:string|null;po_id:string;po_number:number;status:string;
 can_confirm_order:boolean;can_reconcile:boolean;
};
export type RestockContext={can_create:boolean;lines:RestockLink[]};
export const needed=(i:Item)=>Math.max(0,i.target-i.quantity);
export const sameOrderGroup=(a:Item,b:Item)=>a.areaId===b.areaId&&a.vendor.trim().toLowerCase()===b.vendor.trim().toLowerCase();
export const outstanding=(l:RestockLink)=>l.status!=='cancelled'&&!l.closed_at&&Number(l.stocked)<Number(l.requested);
export const validAmount=(value:string)=>/^(?:\d+)(?:\.\d{1,2})?$/.test(value)&&Number(value)>0&&Number(value)<=999999999999.99;
export const validQuantity=(value:string)=>/^(?:\d+)(?:\.\d{1,6})?$/.test(value)&&Number(value)>0&&Number(value)<=1000000000;
export const sheetTabURL=(value:string)=>/^https:\/\/docs\.google\.com\/spreadsheets\/d\/[A-Za-z0-9_-]+([/?#][^\s]*)?$/.test(value)&&/[?&#]gid=\d+([&#]|$)/.test(value);
export const vendorURL=(value:string)=>{
 try{const u=new URL(value);return ['https:','http:'].includes(u.protocol)&&!u.username&&!u.password?u.href:'';}catch{return '';}
};
export const financePOURL=(id:string)=>/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)?'https://finance.frc4418.org/#po/'+id:'';
// Only sanitize plain text cells. Strings starting with spreadsheet formula
// characters are literal values; tabs/newlines are collapsed so they cannot
// add a formula-bearing cell/row. Numeric quantities are validated independently.
export const sheetText=(value:string)=>{
 const clean=value.replace(/[\u200B-\u200F\u202A-\u202E\uFEFF]/g,'').replace(/[\x00-\x1f\x7f-\x9f]/g,' ').replace(/\s+/g,' ').trim();
 return /^[=+\-@＝＋－＠]/.test(clean)?"'"+clean:clean;
};
export function restockTSV(lines:{item:Item;quantity:string}[]){
 if(lines.some(l=>!validQuantity(l.quantity)))return '';
 return ['Item\tPart number\tQuantity\tUnit\tVendor\tProduct link', ...lines.map(({item:i,quantity})=>[sheetText(i.name),sheetText(i.partNumber),quantity,sheetText(i.unit),sheetText(i.vendor),sheetText(vendorURL(i.url))].join('\t'))].join('\n');
}
export function poStatus(l:RestockLink){
 if(l.status==='received')return 'Received by Finance';
 if(l.status==='submitted_to_school')return l.vendor_ordered_at?'Vendor order confirmed':'Submitted to school · vendor order unconfirmed';
 return ({draft:'Finance draft',awaiting_approval:'Awaiting approval',changes_requested:'Changes requested',approved:'Approved · not ordered',cancelled:'Cancelled'} as Record<string,string>)[l.status]||'Review in Finance';
}
