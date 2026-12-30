import {locationPath,type Database,type Location} from './data';

const reserved=new Set(['44180000-0000-4000-8000-000000000099','local-unassigned']);
export function isNormalStorage(location:Location){
 return !reserved.has(location.id)&&!location.tripId&&(!location.classification||['permanent','project','robot','temporary','other'].includes(location.classification));
}
export function usableStorage(locations:Location[],id:string,allowArchived=false){
 const seen=new Set<string>();
 let current=locations.find(l=>l.id===id);
 while(current){
  if(seen.has(current.id)||!isNormalStorage(current)||(current.active===false&&!(allowArchived&&current.id===id)))return false;
  seen.add(current.id);
  if(!current.parentId)return true;
  current=locations.find(l=>l.id===current!.parentId);
 }
 return false;
}
export function descendants(locations:Location[],id:string) {
 const found=new Set([id]);let previous=0;
 while(previous!==found.size){previous=found.size;for(const location of locations)if(location.parentId&&found.has(location.parentId))found.add(location.id);}
 return locations.filter(l=>found.has(l.id));
}
export function moveTargets(locations:Location[],id:string){
 const target=locations.find(l=>l.id===id),subtree=descendants(locations,id);
 if(!target||!usableStorage(locations,id)||subtree.some(l=>!usableStorage(locations,l.id)))return [];
 const excluded=new Set([...subtree.map(l=>l.id),target.parentId]);
 return locations.filter(l=>!excluded.has(l.id)&&!['Drawer','Bin'].includes(l.kind||'')&&usableStorage(locations,l.id))
  .sort((a,b)=>locationPath(locations,a.id).localeCompare(locationPath(locations,b.id)));
}
export function archiveBlocker(db:Database,id:string):string|null{
 if(db.locations.some(l=>l.parentId===id))return 'Move sublocations to another container first.';
 if(db.items.some(i=>i.locationId===id)||db.logistics?.balances.some(b=>b.locationId===id))return 'This location has item or balance records.';
 if(db.logistics?.manifest.some(m=>m.homeLocationId===id||m.currentLocationId===id)||db.logistics?.movements.some(m=>m.from===id||m.to===id))return 'This location is referenced by travel or movement history.';
 if(db.logistics?.media.some(m=>m.entityType==='locations'&&m.entityId===id))return 'This location still has a photo reference.';
 return null; // The server also checks protected reports and concurrent changes.
}
