import {useEffect,useState,useRef} from 'react';
import {createPortal} from 'react-dom';
import {Archive,ArrowRightLeft,Printer,RotateCcw} from 'lucide-react';
import {locationPath,type Database,type Location} from './data';
import {labelUrl,InventoryQrLabel} from './location-tools';
import {CreationModal,type RunAction} from './logistics';
import {supabase} from './services/supabase';
import type {UserProfile} from './services/types';
import {usableStorage,moveTargets,archiveBlocker} from './storage-reorganization-model';
import './storage-reorganization.css';

function useStorageAccess(profile:UserProfile,enabled:boolean){
 const [access,setAccess]=useState<{id:string;role:string;version:string;reorganize:boolean;restore:boolean}|null>(null);
 const version=profile.updatedAt||'';
 useEffect(()=>{
  let active=true;let sequence=0;let controller:AbortController|undefined;
  setAccess(null);
  if(!enabled||!profile.active||!supabase||profile.role==='readonly')return;
  const refresh=async()=>{
   const n=++sequence;controller?.abort();const currentController=new AbortController();controller=currentController;const timer=setTimeout(()=>currentController.abort(),5000);
   try {
    const {data,error}=await supabase!.rpc('inventory_storage_reorganization_context',undefined,{get:true}).abortSignal(currentController.signal);
    if(active&&n===sequence)setAccess(!error&&data?.user_id===profile.id?{id:profile.id,role:profile.role,version,reorganize:data.can_reorganize===true,restore:data.can_restore===true}:null);
   }catch{if(active&&n===sequence)setAccess(null);}finally{clearTimeout(timer);}
  };
  void refresh();const timer=setInterval(refresh,30000);window.addEventListener('focus',refresh);
  return()=>{active=false;sequence++;controller?.abort();clearInterval(timer);window.removeEventListener('focus',refresh);};
 },[profile.id,profile.role,profile.active,version,enabled]);
 if(profile.active&&!supabase&&profile.id==='local-demo')return {reorganize:true,restore:true};
 return profile.active&&access?.id===profile.id&&access.role===profile.role&&access.version===version?access:{reorganize:false,restore:false};
}
type Operation='move_location'|'archive_location'|'restore_location';

function LocationStructure({db,location,run,reorganize,restore,go}:{db:Database;location:Location;run:RunAction;reorganize:boolean;restore:boolean;go:(path:string)=>void}){
 const [dialog,setDialog]=useState<Operation|null>(null),[parent,setParent]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false),[version,setVersion]=useState('');
 const submitting=useRef(false);
 const active=location.active!==false,canMove=active&&reorganize&&usableStorage(db.locations,location.id),canRestore=!active&&restore&&usableStorage(db.locations,location.id,true);
 const targets=canMove?moveTargets(db.locations,location.id):[];
 const blocker=archiveBlocker(db,location.id);
 useEffect(()=>{setDialog(null);setError('');},[location.id,reorganize,restore,active]);
 if(!canMove&&!canRestore)return null;
 const open=(mode:Operation)=>{setDialog(mode);setParent('');setError('');setVersion(location.updatedAt||'');};
 const submit=async(e:React.FormEvent)=>{
  e.preventDefault();if(!dialog||submitting.current)return;
  if(location.updatedAt!==version&&supabase){setError('Location changed. Close and reopen this form.');return;}
  if(dialog==='move_location'&&!targets.some(l=>l.id===parent)){setError('Select an available storage container.');return;}
  if(dialog==='archive_location'&&blocker){setError(blocker);return;}
  if(dialog==='restore_location'?!canRestore:!canMove){setError('Permission or location changed. Refresh first.');return;}
  submitting.current=true;setBusy(true);setError('');
  try{const ok=await run(dialog,{id:location.id,updatedAt:version,...(dialog==='move_location'?{parentId:parent}:{})});
   if(ok){setDialog(null);if(dialog!=='move_location')go('locations');}
   else setError('Location not changed. Review the current workspace message and reopen the form if needed.');
  }catch{setError('Location not changed. Refresh before trying again.');}
  finally{submitting.current=false;setBusy(false);}
 };
 const heading=dialog==='move_location'?'Move location':dialog==='archive_location'?'Archive location':'Restore location';
 return <section className="panel storage-tools" aria-label="Storage organization">
  <h2>Storage organization</h2>
  {active?<><p>Move the container itself, including its contents and sublocations. Item counts, identities and QR links stay the same.</p>
  <div className="storage-actions"><button type="button" className="secondary" onClick={()=>open('move_location')} disabled={!targets.length}><ArrowRightLeft size={16}/> Move location</button>
   <button type="button" className="secondary" onClick={()=>open('archive_location')} disabled={!!blocker}><Archive size={16}/> Archive location</button></div>{blocker&&<small>{blocker}</small>}
  </>:<><p>This location is archived and no longer available for new inventory assignments.</p><button type="button" className="secondary" onClick={()=>open('restore_location')}><RotateCcw size={16}/> Restore location</button></>}
  {dialog&&<CreationModal heading={heading} close={()=>setDialog(null)} busy={busy}><form onSubmit={submit}><div className="form-grid">
   <p className="full"><strong>{locationPath(db.locations,location.id)}</strong></p>
   {dialog==='move_location'?<><label className="full">Destination storage container<select aria-label="Destination storage container" required value={parent} onChange={e=>setParent(e.target.value)}><option value="">Choose container</option>{targets.map(l=><option key={l.id} value={l.id}>{locationPath(db.locations,l.id)}</option>)}</select></label><p className="full muted">Items and sublocations will move together. Their inventory IDs and counts stay unchanged.</p></>:
    <p className="full">{dialog==='archive_location'?'Only an unused location can be archived. Existing references, including historical records, block this operation. Mentors can restore it later.':'Restore this location to active storage under its current parent.'}</p>}
   {error&&<p className="full" role="alert">{error}</p>}
  </div><div className="modal-actions"><button type="button" className="secondary" onClick={()=>setDialog(null)} disabled={busy}>Cancel</button><button type="submit" className="primary" disabled={busy||(dialog==='move_location'&&!parent)}>{busy?'Saving…':heading}</button></div></form></CreationModal>}
 </section>;
}
const PRINT_LIMIT=100;
function BatchQrLabels({db}:{db:Database}){
 const [open,setOpen]=useState(false),[search,setSearch]=useState(''),[ids,setIds]=useState<string[]>([]);
 const eligible=db.locations.filter(l=>usableStorage(db.locations,l.id)&&labelUrl(l.id)).sort((a,b)=>locationPath(db.locations,a.id).localeCompare(locationPath(db.locations,b.id)));
 const filtered=eligible.filter(l=>locationPath(db.locations,l.id).toLowerCase().includes(search.trim().toLowerCase()));
 const selected=eligible.filter(l=>ids.includes(l.id));
 const toggle=(id:string)=>setIds(previous=>previous.includes(id)?previous.filter(x=>x!==id):previous.length<PRINT_LIMIT?[...previous,id]:previous);
 const selectVisible=()=>setIds(previous=>Array.from(new Set([...previous,...filtered.map(l=>l.id)])).slice(0,PRINT_LIMIT));
 return <section className="panel storage-tools">
  <h2>QR labels</h2><p>Print a batch of existing location labels. Each label uses the permanent location ID, so a rename or move does not break its QR link.</p>
  <button className="secondary" type="button" aria-expanded={open} onClick={()=>setOpen(!open)}><Printer size={16}/> Batch print QR labels</button>
  {open&&<><label className="storage-search">Filter locations <input aria-label="Filter locations" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Toolbox or location name"/></label>
   <div className="storage-actions"><button type="button" className="secondary" onClick={selectVisible} disabled={!filtered.length||ids.length>=PRINT_LIMIT}>Select visible (up to {PRINT_LIMIT})</button><button type="button" className="secondary" onClick={()=>setIds([])} disabled={!ids.length}>Clear selection</button></div>
   <div className="storage-label-options">{filtered.map(l=><label key={l.id}><input type="checkbox" aria-label={locationPath(db.locations,l.id)} checked={ids.includes(l.id)} disabled={ids.length>=PRINT_LIMIT&&!ids.includes(l.id)} onChange={()=>toggle(l.id)}/><span>{locationPath(db.locations,l.id)}</span></label>)}{!filtered.length&&<small>No matching locations with QR labels.</small>}</div>
   <div className="storage-actions"><span role="status">{selected.length} selected</span><button type="button" className="primary" disabled={!selected.length} onClick={()=>window.print()}><Printer size={16}/> Print selected labels</button></div>
   <small>Actual size, black and white. Test one label before printing a batch. Printed names may need replacing after reorganization.</small>
   {selected.length>0&&createPortal(<div className="storage-print-labels">{selected.map(l=><article className="bin-print-label" key={l.id}><InventoryQrLabel location={l} path={locationPath(db.locations,l.id)} url={labelUrl(l.id)!}/></article>)}</div>,document.body)}
  </>}
 </section>;
}
export function StorageReorganization({db,profile,location,run,go}:{db:Database;profile:UserProfile;location?:Location;run:RunAction;go:(path:string)=>void}){
 const {reorganize,restore}=useStorageAccess(profile,!!db.logistics);
 if(!db.logistics)return null;
 if(location)return <LocationStructure db={db} location={location} run={run} reorganize={reorganize} restore={restore} go={go}/>;
 if(!reorganize&&!restore)return null;
 const archived=restore?db.locations.filter(l=>l.active===false&&usableStorage(db.locations,l.id,true)):[];
 return <><BatchQrLabels db={db}/>{restore&&<section className="panel storage-tools"><h2>Archived locations</h2>{archived.length?<div className="storage-archive-list">{archived.map(l=><button type="button" className="text-button" key={l.id} onClick={()=>go('location/'+l.id)}>{locationPath(db.locations,l.id)}</button>)}</div>:<p>No archived normal storage locations.</p>}</section>}</>;
}
