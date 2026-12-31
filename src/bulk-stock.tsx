import type {Database,Item} from './data';
import {bulkCanEstimate,bulkStockLabels,stockLevelOptions, type StockLevel} from './bulk-stock-model';
import './bulk-stock.css';

export type RecordStockLevel=(item:Item,level:StockLevel)=>Promise<boolean>;

/** Visual checks are distinct from the exact quantity ledger. */
export function BulkStockControl({db,item,save,busy=false,alwaysOpen=false}:{db:Database;item:Item;save?:RecordStockLevel;busy?:boolean;alwaysOpen?:boolean}) {
 if(!bulkCanEstimate(db,item))return null;
 const visual=item.stockLevel, label=visual?bulkStockLabels[visual]:undefined;
 if(!save&&!visual)return null;
 const content=<>
  {save&&<div role="group" aria-label={`Visual stock check for ${item.name}`} className="bulk-stock-buttons">{stockLevelOptions.map(level=><button type="button" key={level} aria-label={`Mark ${item.name} ${bulkStockLabels[level]}`} aria-pressed={visual===level} className={`bulk-stock-level level-${level}`} disabled={busy} onClick={()=>void save(item,level)}>{bulkStockLabels[level]}</button>)}</div>}
  <small className="bulk-stock-caption">{label?`Last visual check: ${label}${item.stockObservedAt?` · ${new Date(item.stockObservedAt).toLocaleString()}`:''}`:'Not visually checked yet'}</small>
  <small className="bulk-stock-caption">{visual?'Recorded quantity is unchanged; count it exactly before ordering or moving.':'Estimate the amount in this bin without counting individual pieces.'}</small>
 </>;
 return <div className="bulk-stock-control">{alwaysOpen||item.itemType==='Consumable'||visual?<><span className="bulk-stock-title">Visual stock level</span>{content}</>:<details><summary>Quick visual check</summary>{content}</details>}</div>;
}
