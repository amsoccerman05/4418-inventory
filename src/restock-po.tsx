import {hasVisualEstimate} from './bulk-stock-model';
import {useEffect,useRef,useState} from 'react';
import {ShoppingCart,Download,ExternalLink,Copy,ClipboardCheck} from 'lucide-react';
import {supabase,friendlyError} from './services/supabase';
import {isAdmin,type UserProfile} from './services/types';
import {Photo} from './logistics';
import {EmptyState} from './feedback';
import {teamAreaLabel,isStorageArea} from './team-areas';
import {locationPath,orderStates,orderStatus,type OrderState,type Database,type Item} from './data';
import {createId} from './utils/id';
import {needed,sameOrderGroup,outstanding,validAmount,validQuantity,sheetTabURL,vendorURL,financePOURL,restockTSV,poStatus,type RestockContext,type RestockLink} from './restock-po-model';
import './restock-po.css';

const call=async(name:string,args:Record<string,unknown>={})=>{
 if(!supabase)throw new Error('Shared workspace required');
 const {data,error}=await supabase.rpc(name,args,name==='inventory_restock_context'?{get:true}:undefined);
 if(error)throw error;return data;
};
type Props={db:Database;profile:UserProfile;shared:boolean;busy:boolean;accessBlocked:boolean;restock:Item[];displayed:Item[];area:string;orderState:OrderState|'';
 setArea:(v:string)=>void;setOrderState:(v:OrderState|'')=>void;openItem:(i:Item)=>void;download:()=>void;browse:()=>void;refresh:()=>Promise<void>};
type Draft={items:Item[];quantities:Record<string,string>;sheet:string;amount:string;purpose:string;confirmed:boolean;requestId:string};
type Receipt={line:RestockLink;kind:'receive'|'close'|'confirm_order';quantity:string;confirmed:boolean;operationId:string;home:string};
const uuid=()=>createId();
const showError=(e:unknown)=>friendlyError(e);
export function RestockWorkspace({db,profile,shared,busy,accessBlocked,restock,displayed,area,orderState,setArea,setOrderState,openItem,download,browse,refresh}:Props){
 const [context,setContext]=useState<RestockContext|null>(null),[loadFailure,setLoadFailure]=useState(''),[checking,setChecking]=useState(false);
 const [selection,setSelection]=useState<string[]>([]),[draft,setDraft]=useState<Draft|null>(null),[receipt,setReceipt]=useState<Receipt|null>(null);
 const [submitting,setSubmitting]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState('');
 const [savedPO,setSavedPO]=useState<string|null>(null);
 const alive=useRef(true),loadToken=useRef(0),inflight=useRef(false);
 const allowed=shared&&profile.active&&!accessBlocked;
 const disabled=busy||submitting||accessBlocked;
 const getContext=async()=>{
  const t=++loadToken.current;setChecking(true);setLoadFailure('');
  try{
   const data=await call('inventory_restock_context') as RestockContext;
   if(alive.current&&t===loadToken.current){setContext(data&&Array.isArray(data.lines)&&typeof data.can_create==='boolean'?data:null);if(!data||!Array.isArray(data.lines))setLoadFailure('Restock tracking is not available.');}
  }catch{if(alive.current&&t===loadToken.current){setContext(null);setLoadFailure('Purchase tracking is unavailable. Your existing stock list is still available.');}}
  finally{if(alive.current&&t===loadToken.current)setChecking(false);}
 };
 useEffect(()=>{
  alive.current=true;loadToken.current++;setContext(null);setDraft(null);setReceipt(null);setSelection([]);setSavedPO(null);setError('');setMessage('');
  if(allowed)void getContext();
  const focus=()=>{if(allowed)void getContext();};
  const timer=setInterval(focus,30000);window.addEventListener('focus',focus);
  return()=>{alive.current=false;loadToken.current++;clearInterval(timer);window.removeEventListener('focus',focus);};
 },[allowed,profile.id,profile.role,profile.updatedAt]);
 const selected=displayed.filter(i=>selection.includes(i.id)),group=selected[0];
 const linked=new Set(context?.lines.filter(outstanding).map(l=>l.item_id)||[]);
 const canSelect=(i:Item)=>!hasVisualEstimate(db,i.id)&&!disabled&&!draft&&context?.can_create===true&&needed(i)>0&&i.vendor.trim()!==''&&orderStatus(i)!=='Ordered'&&!linked.has(i.id)&&
  !!db.areas.find(a=>a.id===i.areaId&&a.active!==false&&!isStorageArea(a))&&(!group||sameOrderGroup(group,i));
 const clearSelection=()=>{setSelection([]);setDraft(null);};
 const changeFilter=(fn:()=>void)=>{clearSelection();fn();};
 const prepare=()=>{
  if(!selected.length||selected.some(i=>!canSelect(i)))return;
  setSavedPO(null);setError('');setMessage('');
  setDraft({items:selected,quantities:Object.fromEntries(selected.map(i=>[i.id,String(needed(i))])),sheet:'',amount:'',purpose:'Restock '+teamAreaLabel(db.areas.find(a=>a.id===selected[0].areaId)),confirmed:false,requestId:uuid()});
 };
 const updateDraft=(patch:Partial<Draft>)=>setDraft(d=>d?{...d,...patch}:null);
 const submitDraft=async()=>{
  if(!draft||disabled||!context?.can_create||inflight.current)return;
  if(draft.items.some(i=>hasVisualEstimate(db,i.id))){setError('A selected item has a visual estimate. Confirm exact counts before saving a purchase draft.');return;}
  const quantities=draft.items.map(item=>({item_id:item.id,quantity:Number(draft.quantities[item.id]),updated_at:item.updatedAt}));
  if(!draft.confirmed||!sheetTabURL(draft.sheet.trim())||!validAmount(draft.amount.trim())||!draft.purpose.trim()||draft.items.some(i=>!validQuantity(draft.quantities[i.id]))){setError('Review quantities, Google Sheet tab link and confirmed total before saving.');return;}
  inflight.current=true;setSubmitting(true);setError('');setMessage('');
  try{
   const id=await call('inventory_restock_create',{p_request_id:draft.requestId,p_lines:quantities,p_po:{area_id:draft.items[0].areaId,vendor:draft.items[0].vendor.trim(),sheet_url:draft.sheet.trim(),amount:draft.amount.trim(),purpose:draft.purpose.trim(),sheet_confirmed:true}});
   if(typeof id!=='string'||!financePOURL(id))throw new Error('Unexpected draft response. Refresh tracking and confirm before retrying.');
   if(alive.current){clearSelection();setSavedPO(id);setMessage('Draft saved in Finance. Open it to submit for approval when ready. No stock changed.');}
  }catch(e){if(alive.current)setError(showError(e)+' Review the tracker before retrying. The same request cannot create a second draft.');}
  finally{inflight.current=false;if(alive.current){setSubmitting(false);void getContext();}}
 };
 const startReceipt=(line:RestockLink,kind:Receipt['kind'])=>{
  setError('');setMessage('');
  const i=db.items.find(i=>i.id===line.item_id);setReceipt({line,kind,quantity:String(Number(line.requested)-Number(line.stocked)),confirmed:false,operationId:uuid(),home:i?.locationId||''});
 };
 const record=async()=>{
  if(!receipt||!receipt.confirmed||disabled||!context||inflight.current)return;
  const {line,kind,quantity,operationId,home}=receipt;
  if(kind==='receive'&&(!validQuantity(quantity)||Number(quantity)>Number(line.requested)-Number(line.stocked))){setError('Enter the actual new quantity, no more than the remaining requested amount.');return;}
  inflight.current=true;setSubmitting(true);setError('');setMessage('');
  try{
   const data=kind==='confirm_order'?{confirmed:true}:kind==='close'?{confirmed:true,expected_stocked:Number(line.stocked)}:{confirmed:true,expected_stocked:Number(line.stocked),quantity:Number(quantity),home_id:home};
   const ok=await call('inventory_restock_record',{p_operation_id:operationId,p_action:kind,p_subject_id:kind==='confirm_order'?line.request_id:line.id,p_data:data});
   if(ok!==true)throw new Error('Unexpected result. Refresh tracking before retrying.');
   if(alive.current){setReceipt(null);setMessage(kind==='receive'?'Physical receipt recorded. Stock was updated once.':kind==='close'?'Remainder closed without changing stock.':'Actual vendor order confirmed without changing stock.');}
   if(kind==='receive'){try{await refresh();}catch{if(alive.current)setMessage('Receipt saved, but stock could not refresh. Reload Inventory; do not count this shipment again.');}}
  }catch(e){if(alive.current)setError(showError(e)+' Refresh tracking before retrying; the same operation cannot be recorded twice.');}
  finally{inflight.current=false;if(alive.current){setSubmitting(false);void getContext();}}
 };
 const draftValid=!!draft&&draft.items.every(i=>validQuantity(draft.quantities[i.id]));
 const groupName=group?teamAreaLabel(db.areas.find(a=>a.id===group.areaId))+' · '+group.vendor:'';
 const isCurrentHome=(l:RestockLink)=>{const i=db.items.find(i=>i.id===l.item_id),home=i&&db.locations.find(x=>x.id===i.locationId);return !!(i&&home&&i.areaId===l.area_id&&i.unit===l.unit&&home.active!==false&&!home.tripId&&!['travel','checkout'].includes(home.classification||'')&&home.id!=='44180000-0000-4000-8000-000000000099');};
 const perPO=new Map<string,RestockLink[]>();for(const l of context?.lines||[]){const lines=perPO.get(l.po_id)||[];lines.push(l);perPO.set(l.po_id,lines);}
 return <>
 <div className="restock-note"><ShoppingCart size={20}/><span><b>{displayed.length} of {restock.length} items need restocking</b> Quantities update automatically as your inventory changes.</span><button className="secondary" disabled={!isAdmin(profile)} onClick={download}><Download size={16}/>Export restock list</button></div>
 {allowed&&(loadFailure||checking&&!context)&&<p className="restock-po-status" role="status">{loadFailure||'Checking purchase tracking…'}{loadFailure&&<button className="text-button" disabled={checking} onClick={()=>void getContext()}>Retry purchase tracking</button>}</p>}
 {message&&<div className="notice" role="status">{message}{savedPO&&<a href={financePOURL(savedPO)} target="_blank" rel="noopener noreferrer">Open draft in Finance <ExternalLink size={14}/></a>}</div>}
 {error&&<div role="alert" className="alert">{error}</div>}
 <section className="panel">
 <div className="filters"><div className="filter-row restock-filters"><select aria-label="Restock area" value={area} disabled={!!draft||submitting} onChange={e=>changeFilter(()=>setArea(e.target.value))}><option value="">All areas</option>{db.areas.map(a=><option key={a.id} value={a.id}>{teamAreaLabel(a)}</option>)}</select><select aria-label="Restock order status" value={orderState} disabled={!!draft||submitting} onChange={e=>changeFilter(()=>setOrderState(e.target.value as OrderState|''))}><option value="">All order statuses</option>{orderStates.map(state=><option key={state}>{state}</option>)}</select><button className="text-button" disabled={!!draft||submitting} onClick={()=>changeFilter(()=>{setArea('');setOrderState('');})}>Clear filters</button></div></div>
 {context?.can_create&&<div className="restock-selection"><div><strong>{selected.length?selected.length+' selected':'Select items for a purchase request'}</strong><small>{groupName||'One draft per vendor and team area. Set missing vendor details first.'}</small></div><div><button className="text-button" disabled={!selected.length||!!draft||submitting} onClick={clearSelection}>Clear selection</button><button className="primary" disabled={!selected.length||!!draft||disabled} onClick={prepare}>Prepare PO draft</button></div></div>}
 <div className="table-scroll"><table><thead><tr>{context?.can_create&&<th scope="col">PO</th>}{['Item / Area','Current','Minimum','Target','Needed','Vendor','Status'].map(t=><th key={t}>{t}</th>)}</tr></thead><tbody>{displayed.map(i=><tr key={i.id} className="clickable-row" onClick={e=>{if(!(e.target as HTMLElement).closest('button,a,input,select,textarea,.stepper'))openItem(i);}}>
 {context?.can_create&&<td><input type="checkbox" aria-label={'Select '+i.name+' for purchase request'} checked={selected.some(x=>x.id===i.id)} disabled={!canSelect(i)} onChange={e=>setSelection(s=>e.target.checked?[...s,i.id]:s.filter(id=>id!==i.id))}/></td>}
 <td><Photo compact alt={i.name} itemType={i.itemType} photo={db.logistics?.media.find(p=>p.entityType==='items'&&p.entityId===i.id)}/><button className="item-link" onClick={()=>openItem(i)}>{i.name}</button><small>{teamAreaLabel(db.areas.find(a=>a.id===i.areaId))}</small></td><td>{i.quantity} {i.unit}{hasVisualEstimate(db,i.id)&&<small>Visual estimate — verify count</small>}</td><td>{i.minimum}</td><td>{i.target}</td><td>{hasVisualEstimate(db,i.id)?'Count first':<b>+{needed(i)}</b>}</td><td>{vendorURL(i.url)?<a href={vendorURL(i.url)} target="_blank" rel="noopener noreferrer">{i.vendor||'View vendor'} <ExternalLink size={12}/></a>:i.vendor||'—'}</td><td><span className={`badge ${orderStatus(i)==='Received'?'good':'low'}`}>{orderStatus(i)}</span>{linked.has(i.id)&&<small>Linked PO below</small>}</td></tr>)}</tbody></table>
 {!displayed.length&&<EmptyState title={restock.length?'No items match these filters':db.items.length?'Stock levels look good':'No inventory items available'} description={restock.length?'Try another area or order status, or clear the restock filters.':db.items.length?'No available items currently need restocking.':'There are no available items to check for restocking. Ask your lead or mentor if you expected inventory.'}><button className="secondary" onClick={browse}>Browse inventory</button></EmptyState>}</div></section>
 {draft&&<section className="panel restock-po-editor" aria-labelledby="restock-draft-heading"><h2 id="restock-draft-heading">Prepare Finance draft</h2><p>One PO for {draft.items[0].vendor}. Copy these line items into the school's actual PO tab. The Google Sheet stays authoritative.</p>
 <form onSubmit={e=>{e.preventDefault();void submitDraft();}}>
 <div className="restock-po-lines">{draft.items.map(i=><div key={i.id}><span><strong>{i.name}</strong><small>{i.partNumber||i.unit} · {i.vendor}</small></span><label>Quantity ({i.unit})<input type="number" min="0.000001" max="1000000000" step="any" required aria-label={'Requested quantity for '+i.name} value={draft.quantities[i.id]} disabled={submitting} onChange={e=>updateDraft({quantities:{...draft.quantities,[i.id]:e.target.value},confirmed:false})}/></label></div>)}</div>
 <label>Rows to copy into Google Sheets<textarea readOnly rows={5} value={restockTSV(draft.items.map(item=>({item,quantity:draft.quantities[item.id]})))}/></label>
 <button type="button" className="secondary" disabled={!draftValid||submitting} onClick={()=>{if(!navigator.clipboard){setMessage('Select and copy the rows manually.');return;}void navigator.clipboard.writeText(restockTSV(draft.items.map(item=>({item,quantity:draft.quantities[item.id]})))).then(()=>setMessage('Rows copied. Paste them into the existing PO tab.')).catch(()=>setMessage('Select and copy the rows manually.'));}}><Copy size={15}/>Copy PO line items</button>
 <div className="restock-po-fields"><label>Google Sheet tab link<input type="url" required maxLength={2000} placeholder="https://docs.google.com/spreadsheets/d/…/edit#gid=…" value={draft.sheet} disabled={submitting} onChange={e=>updateDraft({sheet:e.target.value,confirmed:false})}/></label><label>Confirmed sheet total (USD)<input type="number" min="0.01" max="999999999999.99" step="0.01" required value={draft.amount} disabled={submitting} onChange={e=>updateDraft({amount:e.target.value,confirmed:false})}/></label><label>Purpose<textarea rows={2} maxLength={2000} required value={draft.purpose} disabled={submitting} onChange={e=>updateDraft({purpose:e.target.value})}/></label></div>
 <label className="restock-po-check"><input type="checkbox" required checked={draft.confirmed} disabled={submitting} onChange={e=>updateDraft({confirmed:e.target.checked})}/>I prepared the school's existing PO tab and checked the quantities and total against it.</label>
 <div className="restock-po-actions"><button type="button" className="secondary" disabled={submitting} onClick={()=>{setDraft(null);setError('');}}>Cancel</button><button className="primary" type="submit" disabled={disabled||!draft.confirmed||!draftValid||!context?.can_create}>Save Finance draft</button></div><small>Nothing is submitted for approval or ordered automatically.</small></form></section>}
 {context&&<section className="panel restock-po-tracker" aria-labelledby="restock-tracker-heading"><header><div><h2 id="restock-tracker-heading">Purchase tracker</h2><p>Linked POs you already have permission to see. Finance status is separate from counted inventory.</p></div><button className="secondary" disabled={checking||submitting} onClick={()=>void getContext()}>Refresh tracking</button></header>
 {!perPO.size&&<p>No linked purchase requests available yet.</p>}
 {[...perPO].map(([id,lines])=>{const first=lines[0];return <details key={id} open={lines.some(outstanding)||undefined}><summary><span><strong>PO #{first.po_number}</strong> · {first.vendor}</span><span className="badge">{poStatus(first)}</span></summary><div className="restock-po-detail"><a href={financePOURL(id)} target="_blank" rel="noopener noreferrer">Open in Finance <ExternalLink size={13}/></a>{first.can_confirm_order&&<button className="secondary" disabled={disabled||!!receipt} onClick={()=>startReceipt(first,'confirm_order')}>Confirm vendor order</button>}
 {lines.map(l=><div className="restock-tracked-line" key={l.id}><div><strong>{l.item_name}</strong><small>{Number(l.requested)} {l.unit} requested · {Number(l.stocked)} counted into inventory{l.closed_at?' · remainder closed':Number(l.stocked)===Number(l.requested)?' · reconciled':''}</small></div>
 {l.can_reconcile&&<div className="restock-line-actions"><button className="secondary" disabled={!isCurrentHome(l)||disabled||!!receipt} onClick={()=>startReceipt(l,'receive')}><ClipboardCheck size={15}/>Record physical receipt</button><button className="text-button" disabled={disabled||!!receipt} onClick={()=>startReceipt(l,'close')}>Close remainder</button>{!isCurrentHome(l)&&<small>Current item/home needs review before recording stock.</small>}</div>}</div>)}</div></details>;})}
 <small>Shows up to 500 permitted line links, outstanding first. The school's PO sheet is the source of truth; compare actual delivery against it. For quantities beyond the tracked request, use the existing Inventory count workflow.</small>
 </section>}
 {receipt&&<section className="panel restock-po-editor" aria-label="Confirm purchase tracking action"><h2>{receipt.kind==='receive'?'Record physical receipt':receipt.kind==='close'?'Close remaining requested quantity':'Confirm vendor order placed'}</h2><p>{receipt.kind==='confirm_order'?'PO #'+receipt.line.po_number:receipt.line.item_name}</p>
 {receipt.kind==='receive'&&<><p>Home: {locationPath(db.locations,receipt.home)}. Finance already marked this PO received.</p><label>New units physically delivered<input type="number" min="0.000001" max={Number(receipt.line.requested)-Number(receipt.line.stocked)} step="any" value={receipt.quantity} disabled={submitting} onChange={e=>setReceipt({...receipt,quantity:e.target.value,confirmed:false})}/></label></>}
 <label className="restock-po-check"><input type="checkbox" checked={receipt.confirmed} disabled={submitting} onChange={e=>setReceipt({...receipt,confirmed:e.target.checked})}/>{receipt.kind==='receive'?'I checked the school PO, physically counted these new units at the shown home, and have not already added them to inventory.':receipt.kind==='close'?'I reviewed the school PO and confirm no more units should be added for this line. Closing does not change counts.':'I have confirmation that the actual vendor order was placed. Submitting to school alone is not confirmation.'}</label>
 <div className="restock-po-actions"><button className="secondary" disabled={submitting} onClick={()=>{setReceipt(null);setError('');}}>Cancel</button><button className="primary" type="button" disabled={disabled||!receipt.confirmed||!context} onClick={()=>void record()}>{receipt.kind==='receive'?'Confirm and add stock':receipt.kind==='close'?'Close without stock change':'Record vendor confirmation'}</button></div></section>}
 </>;
}
