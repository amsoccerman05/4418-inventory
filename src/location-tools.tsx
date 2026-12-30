import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { Printer, QrCode } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { locationLabel, locationPath, type Database, type Item, type Location } from './data';
import { supabase } from './services/supabase';
import './location-tools.css';

const kinds = [
 ['not_here', 'Item not here'],
 ['wrong_location', 'Wrong location'],
 ['empty_bin', 'Empty bin'],
] as const;
type Kind = typeof kinds[number][0];
type Report = { id:string; location_id:string; item_id:string|null; kind:Kind; created_at:string };
const SELECT = 'id,location_id,item_id,kind,created_at';
export const labelUrl = (id:string) => /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(id)
 ? `https://inventory.frc4418.org/#location/${id.toLowerCase()}` : null;
const notInstalled = (e:{code?:string}) => ['42P01','PGRST205'].includes(e.code ?? '');

export function InventoryQrLabel({location,path,url}:{location:Location;path:string;url:string}){
 return <><div className="bin-label-title"><small>TEAM 4418 • INVENTORY</small><strong>{locationLabel(location)}</strong><span>{path}</span></div><QRCodeSVG title="Scan to open this location" value={url} size={144} level="M" marginSize={4}/><small>Scan to open · Sign-in required</small></>;
}

export function LocationTools({db,location,items,canReport}:{db:Database;location:Location;items:Item[];canReport:boolean}) {
 const [label,setLabel]=useState(false), [form,setForm]=useState(false), [kind,setKind]=useState<Kind>('not_here');
 const [item,setItem]=useState(''), [message,setMessage]=useState(''), [error,setError]=useState(''), [busy,setBusy]=useState(false);
 const pending=useRef(false);
 const url=labelUrl(location.id);
 const path=locationPath(db.locations,location.id);
 if(location.active===false||location.tripId||['checkout','travel'].includes(location.classification??'')||location.id==='44180000-0000-4000-8000-000000000099'||!url)return null;
 const submit=async(e:FormEvent)=>{
  e.preventDefault();
  if(pending.current||!supabase||!canReport)return;
  pending.current=true;setBusy(true);setMessage('');setError('');
  try {
   const {error}=await supabase.from('inventory_location_reports').insert({location_id:location.id, item_id:kind==='empty_bin'?null:item||null, kind});
   if(error && error.code!=='23505')throw error;
   setMessage(error?'You already reported this. It’s waiting for review.':'Report sent for review. Inventory was not changed.');
   setForm(false);setItem('');
  } catch(e) {
   setError(notInstalled(e as {code?:string})?'Location reports are not available yet. Tell your mentor about the issue.':'Couldn’t send the report. Try again. Inventory was not changed.');
  } finally { pending.current=false;setBusy(false); }
 };
 const qr=<InventoryQrLabel location={location} path={path} url={url}/>;
 return <section className="panel bin-tools" aria-label="Location label and reporting">
  <div className="bin-tools-actions">
   <button type="button" className="secondary" aria-expanded={label} onClick={()=>setLabel(!label)}><QrCode size={17}/> QR label</button>
   {canReport&&supabase&&<button type="button" className="secondary" aria-expanded={form} onClick={()=>{setForm(!form);setMessage('');setError('');}} disabled={busy}>Report an issue</button>}
  </div>
  {label&&<><div className="bin-label-preview">{qr}</div><div className="bin-tools-actions">
   <button type="button" className="secondary" onClick={()=>window.print()}><Printer size={17}/> Print label</button><a href={url}>Open QR link</a>
  </div><small>Print at actual size, leave the white border clear, and test one label before printing more.</small>
  {createPortal(<article className="bin-print-label">{qr}</article>,document.body)}</>}
  {form&&<form className="bin-report-form" onSubmit={submit}>
   <p>Flag a discrepancy for a mentor. This won’t change counts or locations.</p>
   <label>Issue<select value={kind} disabled={busy} onChange={e=>{setKind(e.target.value as Kind);setItem('');}}>{kinds.map(([value,name])=><option key={value} value={value}>{name}</option>)}</select></label>
   {kind!=='empty_bin'&&items.length>0&&<label>Item (optional)<select value={item} disabled={busy} onChange={e=>setItem(e.target.value)}><option value="">Location only</option>{items.map(entry=><option key={entry.id} value={entry.id}>{entry.name}</option>)}</select></label>}
   <button className="primary" disabled={busy}>{busy?'Sending…':'Send report'}</button>
  </form>}
  {message&&<p role="status">{message}</p>}{error&&<p role="alert">{error}</p>}
 </section>;
}

export function LocationReportQueue({db,go}:{db:Database;go:(path:string)=>void}) {
 const [reports,setReports]=useState<Report[]>([]),[open,setOpen]=useState(false),[busy,setBusy]=useState(false);
 const [error,setError]=useState(''),[loaded,setLoaded]=useState(false);
 useEffect(()=>{
  if(!open||!supabase)return;
  let active=true;setLoaded(false);setError('');
  void supabase.from('inventory_location_reports').select(SELECT).eq('resolved',false).order('created_at',{ascending:false}).limit(50).then(({data,error})=>{
   if(!active)return;
   if(error)setError(notInstalled(error)?'Location reports are not available yet.':'Couldn’t load reports. Close and reopen to retry.');
   else {setReports((data??[]) as Report[]);setLoaded(true);}
  });
  return ()=>{active=false;};
 },[open]);
 if(!supabase)return null;
 const resolve=async(id:string)=>{
  setBusy(true);setError('');
  try {
   const {data,error}=await supabase!.from('inventory_location_reports').update({resolved:true}).eq('id',id).eq('resolved',false).select('id');
   if(error||!data?.length)throw error;
   setReports(rows=>rows.filter(r=>r.id!==id));
  } catch {setError('Couldn’t mark this reviewed. Reopen the list to check its current status.');}
  finally {setBusy(false);}
 };
 return <section className="panel bin-tools">
  <button type="button" className="secondary" aria-expanded={open} disabled={busy} onClick={()=>setOpen(!open)}>Location issue reports</button>
  {open&&<><p>Review the latest 50 open reports. Marking one reviewed doesn’t edit inventory.</p>{error&&<p role="alert">{error}</p>}
   {loaded&&!reports.length&&<p role="status">No open reports.</p>}
   {loaded&&reports.map(r=><div className="bin-report-row" key={r.id}>
    <button type="button" className="text-button" onClick={()=>go(`location/${r.location_id}`)}>{locationPath(db.locations,r.location_id)}</button>
    <span>{kinds.find(([value])=>value===r.kind)?.[1]}{r.item_id&&db.items.find(i=>i.id===r.item_id)?` · ${db.items.find(i=>i.id===r.item_id)!.name}`:''}</span>
    <time dateTime={r.created_at}>{new Date(r.created_at).toLocaleDateString()}</time>
    <button type="button" className="secondary" disabled={busy} onClick={()=>void resolve(r.id)}>Mark reviewed</button>
   </div>)}</>}
 </section>;
}
