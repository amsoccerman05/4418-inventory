import {bulkNeedsExactReview,bulkStockLabels} from './bulk-stock-model';
import {useEffect,useMemo,useState,type ReactNode} from 'react';
import {Activity,AlertTriangle,ArrowRight,ClipboardCheck,Copy,Flag,Wrench} from 'lucide-react';
import type {Database,Item} from './data';
import {locationPath} from './data';
import {teamAreaLabel} from './team-areas';
import {inventoryRepository} from './services/repository';
import {supabase} from './services/supabase';
import type {UserProfile} from './services/types';
import {buildInventoryHealth,selectOpenReports,UNASSIGNED_AREA,type OpenReportCount} from './inventory-health-model';
import './inventory-health.css';

type Access = 'loading'|'allowed'|'denied'|'unavailable';
type Props = {db:Database;profile:UserProfile;go:(route:string)=>void;openItem:(item:Item)=>void;stale?:boolean};

function useHealthAccess(profile:UserProfile):Access {
 const key=JSON.stringify([profile.id,profile.role,profile.active,profile.updatedAt]);
 const [result,setResult]=useState<{key:string;access:Access}>({key:'',access:'loading'});
 const mentor=profile.active&&profile.role==='mentor';
 const possible=profile.active&&['student','project_lead','lead','admin_lead'].includes(profile.role);
 useEffect(()=>{
  if(mentor||!possible||!supabase)return;
  let live=true,sequence=0;
  const refresh=async()=>{
   const seq=++sequence;
   const context=await inventoryRepository.locationCreationContext();
   if(!live||seq!==sequence)return;
   // Server capability includes active account leads and functional lead assignments.
   const access=context.userId!==profile.id?'unavailable':(context.canRename===true?'allowed':'denied');
   setResult({key,access});
  };
  void refresh();const timer=setInterval(()=>void refresh(),30000);
  window.addEventListener('focus',refresh);
  return ()=>{live=false;sequence++;clearInterval(timer);window.removeEventListener('focus',refresh);};
 },[key,mentor,possible,profile.id]);
 if(mentor)return 'allowed';
 if(!possible||!supabase)return 'denied';
 return result.key===key?result.access:'loading';
}

/** A quick link on the existing Dashboard, not a separate navigation system. */
export function InventoryHealthEntry({profile,go}:{profile:UserProfile;go:(route:string)=>void}) {
 const access=useHealthAccess(profile);
 return access==='allowed'?<section className="panel health-entry">
  <div><h2><Activity size={19}/> Inventory health</h2><p>Check shortages, drawer audits, inventory discrepancies and possible duplicates in one place.</p></div>
  <button type="button" className="secondary" onClick={()=>go('health')}>Open inventory health <ArrowRight size={16}/></button>
 </section>:null;
}
export function InventoryHealth(props:Props) {
 const access=useHealthAccess(props.profile);
 if(access==='loading')return <section className="panel health-panel"><p role="status">Checking inventory health access…</p></section>;
 if(access!=='allowed')return <section className="panel health-panel"><h2>Inventory health is restricted</h2><p>{access==='unavailable'?'The team’s permission service is unavailable. Retry loading inventory health.':'Only active eligible leads and mentors can open this dashboard.'}</p><button className="secondary" onClick={()=>props.go('dashboard')}>Back to dashboard</button></section>;
 return <HealthContent {...props}/>;
}

const rowLimit=6;
function HealthPanel<T>({id,title,description,empty,rows,render,icon}:{id:string;title:string;description:string;empty:string;rows:T[];render:(row:T)=>ReactNode;icon:ReactNode}) {
 const [expanded,setExpanded]=useState(false);
 return <section id={id} className="panel health-panel" aria-label={title}>
  <header className="health-panel-heading"><div>{icon}<div><h2>{title} <span className="count">{rows.length}</span></h2><p>{description}</p></div></div></header>
  {rows.length?<ul className="health-rows">{(expanded?rows:rows.slice(0,rowLimit)).map(render)}</ul>:<p className="health-empty">{empty}</p>}
  {rows.length>rowLimit&&<button className="text-button health-expand" onClick={()=>setExpanded(!expanded)} aria-expanded={expanded}>{expanded?'Show fewer':`Show all ${rows.length}`}</button>}
 </section>;
}

function HealthContent({db,profile,go,openItem,stale}:Props) {
 const [area,setArea]=useState(()=>db.areas.some(a=>a.id===profile.primaryAreaId)&&profile.role==='lead'?profile.primaryAreaId!:'');
 const effectiveArea=area===UNASSIGNED_AREA||db.areas.some(a=>a.id===area)?area:'';
 const health=useMemo(()=>buildInventoryHealth(db,effectiveArea),[db,effectiveArea]);
 const visualReview=bulkNeedsExactReview(db,effectiveArea);
 const [reports,setReports]=useState<{state:'loading'|'ready'|'error'|'demo';rows:OpenReportCount[]}>({state:supabase?'loading':'demo',rows:[]});
 const [attempt,retry]=useState(0);
 useEffect(()=>{
  if(!supabase)return;
  let live=true,sequence=0;let controller:AbortController|undefined;
  const refresh=async()=>{
   const seq=++sequence;controller?.abort();const currentController=new AbortController();controller=currentController;
   const timeout=setTimeout(()=>currentController.abort(),5000);
   try {
    const {data,error}=await supabase!.rpc('inventory_health_open_reports',undefined,{get:true}).abortSignal(currentController.signal);
    if(!live||seq!==sequence)return;
    if(error||!Array.isArray(data))throw error??new Error('Unexpected report summary');
    const rows:OpenReportCount[]=data.map((r:unknown)=>{
     if(typeof r!=='object'||r===null||!('area_id' in r)||!('open_count' in r))throw new Error('Unexpected report summary row');
     const count=typeof r.open_count==='string'&&/^\d+$/.test(r.open_count)?Number(r.open_count):r.open_count;
     if(!(r.area_id===null||typeof r.area_id==='string')||typeof count!=='number'||!Number.isSafeInteger(count)||count<0)throw new Error('Unexpected report summary values');
     return {areaId:r.area_id,count};
    });
    setReports({state:'ready',rows});
   } catch {
    // Never retain report counts after an authorization or connectivity failure.
    if(live&&seq===sequence)setReports({state:'error',rows:[]});
   } finally {clearTimeout(timeout);}
  };
  setReports({state:'loading',rows:[]});void refresh();
  const timer=setInterval(()=>void refresh(),30000);
  window.addEventListener('focus',refresh);
  return ()=>{live=false;sequence++;controller?.abort();clearInterval(timer);window.removeEventListener('focus',refresh);};
 },[profile.id,profile.role,profile.updatedAt,attempt]);
 const reportSummary=useMemo(()=>selectOpenReports(db,reports.rows,effectiveArea),[db,reports.rows,effectiveArea]);
 const areaLabel=(id:string|null)=>teamAreaLabel(db.areas.find(a=>a.id===id));
 const itemRow=(item:Item,detail:ReactNode)=><li key={item.id}><div><button type="button" className="item-link" onClick={()=>openItem(item)}>{item.name}</button><small>{areaLabel(item.areaId)} · {locationPath(db.locations,item.locationId)}</small></div><span className="health-row-detail">{detail}</span></li>;
 return <div className="health-page">
  <div className="health-controls">
   <button className="text-button" onClick={()=>go('dashboard')}>← Dashboard</button>
   <label>Team area <select aria-label="Health team area" value={effectiveArea} onChange={e=>setArea(e.target.value)}>
    <option value="">All team areas</option>{db.areas.map(a=><option key={a.id} value={a.id}>{teamAreaLabel(a)}{a.active===false?' (inactive)':''}</option>)}<option value={UNASSIGNED_AREA}>Unassigned / unknown area</option>
   </select></label>
  </div>
  {stale&&<p className="notice" role="status">Inventory refresh failed. These stock and audit figures are based on the last successful inventory load.</p>}
  <div className="health-totals" aria-label="Inventory health summary">
   {[
    {label:'Missing tools',value:health.missing.length,caption:'Item records with missing units',icon:Wrench,tone:'red'},
    {label:'Low / out of stock',value:health.low.length,caption:'At or below minimum',icon:AlertTriangle,tone:'amber'},
    {label:'Unverified drawers',value:health.drawers.length,caption:'Counts not checked in 90 days',icon:ClipboardCheck,tone:'amber'},
    {label:'Open location reports',value:reports.state==='ready'?reportSummary.total:'—',caption:reports.state==='ready'?'Awaiting mentor review':reports.state==='demo'?'Not available in demo':reports.state==='error'?'Unavailable': 'Loading…',icon:Flag,tone:'amber'},
    {label:'Possible duplicates',value:health.duplicateRecords.length,caption:'Flagged item records',icon:Copy,tone:'amber'},
   ].map(s=><div className="stat" key={s.label}><div>{s.label}<s.icon className={s.tone} size={18}/></div><strong>{s.value}</strong><small>{s.caption}</small></div>)}
  </div>
  <div className="health-panels">
   <HealthPanel id="missing-tools" title="Missing tools" description="Expected units not accounted for anywhere in inventory." empty="No missing tools in this selection." rows={health.missing} icon={<Wrench size={18}/>} render={({item,missing})=>itemRow(item,<span className="badge missing">{missing} missing</span>)}/>
   <HealthPanel id="low-stock" title="Low / out of stock" description="Total tracked quantity, including stock at other locations." empty="No low or out-of-stock items in this selection." rows={health.low} icon={<AlertTriangle size={18}/>} render={item=>itemRow(item,<>{item.totalQuantity??item.quantity} {item.unit} · min {item.minimum}</>)}/>
   {db.bulkStockLevels&&<HealthPanel id="visual-stock" title="Low / empty visual checks" description="Estimated bin levels; review exact counts before ordering. Not part of numeric stock totals." empty="No low or empty visual checks in this selection." rows={visualReview} icon={<AlertTriangle size={18}/>} render={i=><li key={i.id+'-'+i.locationId}><div><button className="item-link" onClick={()=>go('location/'+i.locationId)}>{i.name}</button><small>{locationPath(db.locations,i.locationId)} · Recorded {i.quantity} {i.unit}</small></div><span className="badge low">{bulkStockLabels[i.stockLevel!]}</span></li>}/>}
   <HealthPanel id="drawer-audits" title="Unverified drawers" description="Drawers with tracked item counts that have never been verified or are over 90 days old, for the selected area. Empty drawers do not require a count." empty="No configured drawer counts need verification in this selection." rows={health.drawers} icon={<ClipboardCheck size={18}/>} render={({location,unchecked,tracked})=><li key={location.id}><div><button className="item-link" onClick={()=>go(`location/${location.id}`)}>{locationPath(db.locations,location.id)}</button><small>Open drawer audit</small></div><span>{unchecked} of {tracked} counts unchecked</span></li>}/>
   <section className="panel health-panel" aria-label="Open location reports">
    <header className="health-panel-heading"><div><Flag size={18}/><div><h2>Open location reports {reports.state==='ready'&&<span className="count">{reportSummary.total}</span>}</h2><p>Aggregated by the reported item’s team area, or the location’s area when no item is specified. Individual reports and review remain mentor-only.</p></div></div></header>
    {reports.state==='loading'&&<p role="status" className="health-empty">Loading report totals…</p>}
    {reports.state==='demo'&&<p className="health-empty">Location reporting requires the shared workspace.</p>}
    {reports.state==='error'&&<div className="health-empty"><p role="alert">Could not load report totals. Unknown is not zero.</p><button className="secondary" onClick={()=>retry(n=>n+1)}>Retry report totals</button></div>}
    {reports.state==='ready'&&(reportSummary.total===0?<p className="health-empty">No open reports in this selection.</p>:<ul className="health-rows">{reportSummary.byArea.map(row=><li key={row.areaId??'unassigned'}><span>{areaLabel(row.areaId)}</span><strong>{row.count}</strong></li>)}</ul>)}
    {profile.role==='mentor'&&reports.state!=='demo'&&<button className="text-button health-expand" onClick={()=>go('locations')}>Review reports in Locations <ArrowRight size={14}/></button>}
   </section>
   <HealthPanel id="duplicates" title="Possible duplicates" description="Matching names, types, ownership and home location. Review each record; these may be legitimate separate entries." empty="No possible duplicate records in this selection." rows={health.duplicateRecords} icon={<Copy size={18}/>} render={({item,other})=>itemRow(item,<span className="badge low">{other.length} matching {other.length===1?'record':'records'}</span>)}/>
  </div>
  <p className="health-footnote">Health data is read-only. Open an item or drawer to use the existing authorized editing and audit controls.</p>
 </div>;
}
