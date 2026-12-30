import {locationTrail, missingTools, possibleDuplicates, status, type Database, type Item, type Location} from './data';
import {atLocation, locationItems, unaccounted} from './services/logistics-model';

export const ALL_AREAS = '';
export const UNASSIGNED_AREA = '__unassigned__';
export type OpenReportCount = {areaId:string|null; count:number};

function matchesArea(db:Database, areaId:string|null|undefined, filter:string):boolean {
 return !filter || (filter===UNASSIGNED_AREA ? !areaId || !db.areas.some(area=>area.id===areaId) : areaId===filter);
}
function physicalDrawer(db:Database,location:Location) {
 const trail=locationTrail(db.locations,location.id);
 return location.kind==='Drawer' && trail.length>0 && !trail[0].parentId && trail.every(l=>l.active!==false&&!l.tripId&&!['checkout','travel'].includes(l.classification??'')&&l.id!=='44180000-0000-4000-8000-000000000099');
}
function staleVerification(item:Item, now:number) {
 const date=Date.parse(item.lastVerified);
 return !Number.isFinite(date)||date>now||now-date>90*86400000;
}

/** Read-only health metrics share the existing stock, missing and duplicate definitions.
 * Missing is unaccounted total, never tools intentionally stored elsewhere. Drawer
 * verification uses direct home/positive balance rows, not item-global timestamps.
 */
export function buildInventoryHealth(db:Database,filter=ALL_AREAS,now=Date.now()) {
 const items=db.items.filter(item=>matchesArea(db,item.areaId,filter));
 const missing=items
  .filter(item=>item.itemType==='Tool'&&item.expectedQuantity!==null)
  .map(item=>({item,atHome:atLocation(db,item,item.locationId)}))
  .filter(({atHome})=>missingTools(atHome))
  .map(({item,atHome})=>({item,missing:unaccounted(atHome),homeQuantity:atHome.quantity}))
  .sort((a,b)=>b.missing-a.missing||a.item.name.localeCompare(b.item.name));
 const low=items.filter(item=>status(item)!=='GOOD').sort((a,b)=>Number(status(b)==='OUT')-Number(status(a)==='OUT')||a.name.localeCompare(b.name));
 const drawers=db.locations.filter(location=>physicalDrawer(db,location)).flatMap(location=>{
  const tracked=locationItems(db,location.id).filter(item=>matchesArea(db,item.areaId,filter));
  const stale=tracked.filter(item=>staleVerification(item,now));
  // Empty drawers have no configured count to verify; do not present them as failed audits.
  return stale.length?[{location,unchecked:stale.length,tracked:tracked.length}]:[];
 }).sort((a,b)=>b.unchecked-a.unchecked||a.location.id.localeCompare(b.location.id));
 const duplicateRecords=items.map(item=>({item,other:possibleDuplicates(db.items,item)})).filter(row=>row.other.length>0).sort((a,b)=>a.item.name.localeCompare(b.item.name));
 return {missing,low,drawers,duplicateRecords};
}

export function selectOpenReports(db:Database,rows:OpenReportCount[],filter:string) {
 const counts=new Map<string|null,number>();
 for(const row of rows) {
  if(!matchesArea(db,row.areaId,filter))continue;
  const areaId=db.areas.some(area=>area.id===row.areaId)?row.areaId:null;
  counts.set(areaId,(counts.get(areaId)??0)+row.count);
 }
 const byArea=Array.from(counts,([areaId,count])=>({areaId,count})).sort((a,b)=>b.count-a.count);
 return {total:byArea.reduce((sum,row)=>sum+row.count,0),byArea};
}
