import type {Database,Item} from './data';
export const stockLevelOptions=['empty','low','some','full'] as const;
export type StockLevel=typeof stockLevelOptions[number];
export const bulkStockLabels:Record<StockLevel,string>={empty:'Empty',low:'Low',some:'Some',full:'Full'};
export function stockLevelFromValue(value:unknown):StockLevel|undefined {
 return stockLevelOptions.includes(value as StockLevel)?value as StockLevel:undefined;
}
export function eligibleBulkItem(item:Item){
 return ['Consumable','Part','Raw Material'].includes(item.itemType)&&item.trackingMode!=='individual'&&item.expectedQuantity===null;
}
export function bulkCanEstimate(db:Database,item:Item) {
 const location=db.locations.find(l=>l.id===item.balanceLocationId);
 return !!db.bulkStockLevels&&!!item.balanceUpdatedAt&&eligibleBulkItem(db.items.find(i=>i.id===item.id)??item)&&!!location&&location.active!==false&&!location.tripId&&!['travel','checkout'].includes(location.classification??'')&&!['44180000-0000-4000-8000-000000000099','local-unassigned'].includes(location.id)&&(item.homeLocationId===location.id||item.quantity>0);
}
export function hasVisualEstimate(db:Database,itemId:string){
 const item=db.items.find(i=>i.id===itemId);return !!item&&eligibleBulkItem(item)&&(db.logistics?.balances??[]).some(b=>b.itemId===itemId&&!!b.stockLevel);
}
export function bulkNeedsExactReview(db:Database,area=''){
 return (db.logistics?.balances??[]).flatMap(balance=>{
  if(!balance.stockLevel||!['empty','low'].includes(balance.stockLevel))return [];
  const item=db.items.find(i=>i.id===balance.itemId);
  if(!item||(area&&(area==='__unassigned__'?db.areas.some(a=>a.id===item.areaId):item.areaId!==area)))return [];
  const located:Item={...item,quantity:balance.quantity,homeLocationId:item.locationId,balanceLocationId:balance.locationId,locationId:balance.locationId,balanceUpdatedAt:balance.updatedAt,stockLevel:balance.stockLevel,stockObservedAt:balance.stockObservedAt};
  return bulkCanEstimate(db,located)?[located]:[];
 }).sort((a,b)=>Number(b.stockLevel==='empty')-Number(a.stockLevel==='empty')||a.name.localeCompare(b.name));
}
