-- Additive Inventory → existing Finance workflow. Apply once after the live
-- Inventory logistics + Finance receiving migrations (no data backfill).
-- Only new private associations/audit and narrow invoker API wrappers.
begin;
do $$
begin
 if to_regprocedure('public.finance_mutate(text,jsonb)') is null
  or to_regprocedure('finance_private.creator()') is null
  or to_regprocedure('finance_private.visible(uuid)') is null
  or to_regprocedure('finance_private.cap(text)') is null
  or to_regprocedure('public.inventory_action(text,jsonb)') is null
  or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='finance_purchase_orders' and column_name='received_at')
 then raise exception 'Install reviewed Inventory logistics and Finance receiving before restock integration'; end if;
end $$;

create table private.inventory_restock_requests(
 request_id uuid primary key, po_id uuid not null unique references public.finance_purchase_orders(id) on delete cascade,
 actor_id uuid not null, payload_hash text not null, created_at timestamptz not null default clock_timestamp(),
 vendor_ordered_at timestamptz, vendor_ordered_by uuid,
 check((vendor_ordered_at is null)=(vendor_ordered_by is null))
);
create table private.inventory_restock_lines(
 id uuid primary key default gen_random_uuid(),request_id uuid not null references private.inventory_restock_requests(request_id) on delete cascade,
 item_id uuid references public.inventory_items(id) on delete set null,
 item_name text not null,area_id uuid not null,unit text not null,vendor text not null,
 requested numeric not null check(requested>0 and requested<=1000000000),
 stocked numeric not null default 0 check(stocked>=0 and stocked<=requested),
 closed_at timestamptz,closed_by uuid,
 check((closed_at is null)=(closed_by is null)),unique(request_id,item_id)
);
create index inventory_restock_item_idx on private.inventory_restock_lines(item_id);
create table private.inventory_restock_actions(
 id uuid primary key,request_id uuid not null references private.inventory_restock_requests(request_id) on delete cascade,
 line_id uuid references private.inventory_restock_lines(id) on delete cascade,
 actor_id uuid not null,kind text not null check(kind in ('confirm_order','receive','close')),
 payload_hash text not null,quantity numeric,created_at timestamptz not null default clock_timestamp()
);
alter table private.inventory_restock_requests enable row level security;
alter table private.inventory_restock_lines enable row level security;
alter table private.inventory_restock_actions enable row level security;
revoke all on private.inventory_restock_requests,private.inventory_restock_lines,private.inventory_restock_actions from public,anon,authenticated;

-- The live generic edit predicate is broad in some releases. This new
-- stock-reconciliation workflow remains explicitly leadership-only.
create function private.inventory_restock_can_reconcile(p_area uuid) returns boolean
language sql stable security invoker set search_path='' as $$
 select coalesce(private.can_edit(p_area) and (private.current_role() in ('mentor','admin')
  or (private.current_role() in ('lead','admin_lead') and private.current_area()=p_area)),false)
$$;
revoke all on function private.inventory_restock_can_reconcile(uuid) from public,anon,authenticated;

-- Check both source applications. No Finance details or role assignments returned.
create function private.inventory_restock_context_impl() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 if auth.uid() is null or private.current_role() is null or finance_private.role() is null then
   raise exception 'Active team account required' using errcode='42501';
 end if;
 return jsonb_build_object(
  'can_create',coalesce(private.can_count() and finance_private.creator(),false),
  'lines',(
   select coalesce(jsonb_agg(to_jsonb(v) order by v.created_at desc,v.id),'[]'::jsonb) from (
    select l.id,l.item_id,l.item_name,l.area_id,l.unit,l.vendor,l.requested,l.stocked,l.closed_at,
     r.request_id,r.created_at,r.vendor_ordered_at,p.id po_id,p.po_number,p.status,
     coalesce(private.can_count() and (finance_private.cap('school_submitter') or finance_private.role() in ('mentor','admin'))
      and p.status='submitted_to_school' and r.vendor_ordered_at is null,false) can_confirm_order,
     coalesce(private.can_count() and private.inventory_restock_can_reconcile(l.area_id) and p.status='received'
      and l.stocked<l.requested and l.closed_at is null and p.area_id=l.area_id,false) can_reconcile
    from private.inventory_restock_lines l
    join private.inventory_restock_requests r on r.request_id=l.request_id
    join public.finance_purchase_orders p on p.id=r.po_id
    where finance_private.visible(p.id)
    order by (l.closed_at is null and l.stocked<l.requested and p.status<>'cancelled') desc,r.created_at desc,l.id
    limit 500
   ) v
  )
 );
end $$;

-- One explicit, already-prepared school sheet + same-area/vendor selected items.
-- The existing finance_mutate creates the PO draft, allocates the PO number,
-- and records requester/history under existing approval/season rules. No writes to Sheets.
create function private.inventory_restock_create_impl(p_request_id uuid,p_lines jsonb,p_po jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); existing private.inventory_restock_requests;
 pid uuid; selected record; i public.inventory_items; n integer:=0;
 area uuid; vendor_name text; payload text:=md5(jsonb_build_object('lines',p_lines,'po',p_po)::text);
begin
 if actor is null or not coalesce(private.can_count() and finance_private.creator(),false) then
  raise exception 'Purchase request access required' using errcode='42501';
 end if;
 if p_request_id is null or jsonb_typeof(p_lines) is distinct from 'array'
  or jsonb_typeof(p_po) is distinct from 'object' then raise exception 'Invalid restock draft'; end if;
 if jsonb_array_length(p_lines) not between 1 and 50 then raise exception 'Choose 1–50 items';end if;
 if exists(select 1 from jsonb_object_keys(p_po) k where k not in ('area_id','vendor','sheet_url','amount','purpose','sheet_confirmed'))
  or p_po->'sheet_confirmed' is distinct from 'true'::jsonb
  or coalesce(p_po->>'sheet_url','') !~ '^https://docs\.google\.com/spreadsheets/d/[A-Za-z0-9_-]+([/?#][^[:space:]]*)?$'
  or coalesce(p_po->>'sheet_url','') !~ '[?&#]gid=[0-9]+([&#]|$)' then raise exception 'Review and link the existing Google Sheet tab (including its gid)';end if;
 area:=(p_po->>'area_id')::uuid; vendor_name:=trim(coalesce(p_po->>'vendor',''));
 if area is null or vendor_name='' then raise exception 'Choose one area and vendor';end if;
 -- Serialize against existing Finance mutations, school receipt and retry/revision changing.
 perform pg_advisory_xact_lock(4418,20);
 if not coalesce(private.can_count() and finance_private.creator(),false) then
  raise exception 'Purchase request access required' using errcode='42501';
 end if;
 select * into existing from private.inventory_restock_requests where request_id=p_request_id;
 if found then
  if existing.actor_id=actor and existing.payload_hash=payload and finance_private.visible(existing.po_id) then return existing.po_id;end if;
  raise exception 'This draft request cannot be reused; refresh first';
 end if;
 -- Match the inventory stock/hierarchy lock order before touching item rows.
 if not pg_try_advisory_xact_lock(4419) then
  raise exception 'Inventory is updating. Refresh and retry.' using errcode='PT409';
 end if;
 if (select count(distinct x->>'item_id') from jsonb_array_elements(p_lines) x)<>jsonb_array_length(p_lines) then raise exception 'Choose each item once';end if;
 for selected in select x as line from jsonb_array_elements(p_lines) x order by x->>'item_id' loop
  if jsonb_typeof(selected.line) is distinct from 'object' then raise exception 'Invalid restock line';end if;
  if exists(select 1 from jsonb_object_keys(selected.line) k where k not in ('item_id','quantity','updated_at'))
   or jsonb_typeof(selected.line->'quantity') is distinct from 'number'
   or (selected.line->>'quantity')::numeric<=0 or (selected.line->>'quantity')::numeric>1000000000
   or round((selected.line->>'quantity')::numeric,6)<>(selected.line->>'quantity')::numeric
  then raise exception 'Each quantity must be positive and finite (up to six decimals)';end if;
  select * into i from public.inventory_items where id=(selected.line->>'item_id')::uuid for update;
  if not found or i.area_id is distinct from area or lower(trim(i.vendor)) is distinct from lower(vendor_name)
   or i.updated_at is distinct from (selected.line->>'updated_at')::timestamptz
   or i.quantity>i.minimum_quantity or i.target_quantity<=i.quantity or i.order_status='Ordered'
  then raise exception 'One or more parts changed or are unavailable for restocking. Refresh and review the selection.';end if;
  -- Hidden linked POs must not disclose their ID, requester or status on a conflict.
  if exists(select 1 from private.inventory_restock_lines l
      join private.inventory_restock_requests r using(request_id)
      join public.finance_purchase_orders p on p.id=r.po_id
      where l.item_id=i.id and l.closed_at is null and l.stocked<l.requested and p.status<>'cancelled') then
    raise exception 'One or more parts are unavailable for a new draft. Review the restock list with Finance.';
  end if;
  n:=n+1;
 end loop;
 if n<>jsonb_array_length(p_lines) then raise exception 'Invalid restock selection';end if;
 -- Recheck authority after lock wait; no change to finance_mutate or its policy.
 if not coalesce(private.can_count() and finance_private.creator(),false) then raise exception 'Purchase request access required' using errcode='42501';end if;
 pid:=public.finance_mutate('create',jsonb_build_object('area_id',area,'vendor',vendor_name,'sheet_url',p_po->>'sheet_url',
   'amount',p_po->>'amount','purpose',p_po->>'purpose','notes','','needed_by',''));
 insert into private.inventory_restock_requests(request_id,po_id,actor_id,payload_hash) values(p_request_id,pid,actor,payload);
 insert into private.inventory_restock_lines(request_id,item_id,item_name,area_id,unit,vendor,requested)
 select p_request_id,part.id,part.name,part.area_id,part.unit,part.vendor,(x->>'quantity')::numeric
 from jsonb_array_elements(p_lines) x join public.inventory_items part on part.id=(x->>'item_id')::uuid;
 return pid;
end $$;

-- Explicit physical confirmation only. Finance marks its PO received separately.
-- Receipt idempotency and expected remaining amount avoid duplicate stock increments.
create function private.inventory_restock_record_impl(p_operation_id uuid,p_action text,p_subject_id uuid,p_data jsonb) returns boolean
language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); r private.inventory_restock_requests; l private.inventory_restock_lines;
 po public.finance_purchase_orders; i public.inventory_items; previous private.inventory_restock_actions;
 payload text:=md5(jsonb_build_object('subject',p_subject_id,'data',p_data)::text); qty numeric;
begin
 if actor is null or not coalesce(private.can_count(),false) then raise exception 'Inventory write access required' using errcode='42501';end if;
 if p_operation_id is null or p_subject_id is null or p_action is null or p_action not in ('confirm_order','receive','close')
  or jsonb_typeof(p_data) is distinct from 'object' or p_data->'confirmed' is distinct from 'true'::jsonb
 then raise exception 'Explicit confirmation required';end if;
 if p_action='confirm_order' and exists(select 1 from jsonb_object_keys(p_data) k where k<>'confirmed') then raise exception 'Unexpected order fields';end if;
 if p_action='close' and exists(select 1 from jsonb_object_keys(p_data) k where k not in ('confirmed','expected_stocked')) then raise exception 'Unexpected reconciliation fields';end if;
 if p_action='receive' and exists(select 1 from jsonb_object_keys(p_data) k where k not in ('confirmed','expected_stocked','quantity','home_id')) then raise exception 'Unexpected receipt fields';end if;
 perform pg_advisory_xact_lock(4418,20);
 if p_action='confirm_order' then
   select * into r from private.inventory_restock_requests where request_id=p_subject_id;
 else
   select * into l from private.inventory_restock_lines where id=p_subject_id;
   select * into r from private.inventory_restock_requests where request_id=l.request_id;
 end if;
 if r.request_id is null or not coalesce(finance_private.visible(r.po_id),false) then raise exception 'Purchase request unavailable' using errcode='42501';end if;
 select * into po from public.finance_purchase_orders where id=r.po_id for update;
 if not coalesce(private.can_count() and finance_private.visible(r.po_id),false) then raise exception 'Purchase request unavailable' using errcode='42501';end if;
 if p_action='confirm_order' then
  if not coalesce(finance_private.cap('school_submitter') or finance_private.role() in ('mentor','admin'),false) then raise exception 'School submission authority required' using errcode='42501';end if;
 else
  if not coalesce(private.inventory_restock_can_reconcile(l.area_id),false) then raise exception 'Only the assigned area lead or mentor can reconcile stock' using errcode='42501';end if;
 end if;
 select * into previous from private.inventory_restock_actions where id=p_operation_id;
 if found then
   if previous.actor_id=actor and previous.kind=p_action and previous.payload_hash=payload and previous.request_id=r.request_id then return true;end if;
   raise exception 'This operation ID cannot be reused';
 end if;
 if p_action='confirm_order' then
   if po.status<>'submitted_to_school' or r.vendor_ordered_at is not null then raise exception 'Confirm a vendor order only after submission to school';end if;
   update private.inventory_restock_requests set vendor_ordered_at=clock_timestamp(),vendor_ordered_by=actor where request_id=r.request_id;
 else
   if po.status<>'received' or l.closed_at is not null or l.stocked>=l.requested or po.area_id<>l.area_id then raise exception 'Review the Finance PO before stock reconciliation';end if;
   if jsonb_typeof(p_data->'expected_stocked') is distinct from 'number'
     or l.stocked is distinct from (p_data->>'expected_stocked')::numeric then raise exception 'Receipt changed; refresh before continuing';end if;
   if p_action='close' then
     update private.inventory_restock_lines set closed_at=clock_timestamp(),closed_by=actor where id=l.id;
   else
     if jsonb_typeof(p_data->'quantity') is distinct from 'number' then raise exception 'Enter actual delivered quantity';end if;
     qty:=(p_data->>'quantity')::numeric;
     if qty<=0 or qty>l.requested-l.stocked or round(qty,6)<>qty then raise exception 'Delivered quantity must be positive and not exceed the unreconciled request';end if;
     -- Stock adjustment and location hierarchy changes already use 4419.
     -- Acquire it before item row locks, or fail promptly on contention.
     if not pg_try_advisory_xact_lock(4419) then
       raise exception 'Inventory is updating. Refresh and retry.' using errcode='PT409';
     end if;
     select * into i from public.inventory_items where id=l.item_id for update;
     -- Current area, unit, home, active authority and Finance visibility after lock.
     if not found or i.area_id<>l.area_id or i.unit<>l.unit or i.location_id is null
       or i.location_id is distinct from (p_data->>'home_id')::uuid
       or not coalesce(private.can_count() and private.inventory_restock_can_reconcile(i.area_id) and finance_private.visible(r.po_id),false)
       or not exists(select 1 from public.locations where id=i.location_id)
       or exists(
         with recursive ancestors as (
           select id,parent_id,active,trip_id,classification from public.locations where id=i.location_id
           union select loc.id,loc.parent_id,loc.active,loc.trip_id,loc.classification
           from public.locations loc join ancestors a on loc.id=a.parent_id
         )
         select 1 from ancestors where id='44180000-0000-4000-8000-000000000099'::uuid
         or not active or trip_id is not null or classification not in ('permanent','project','robot','temporary','other')
       )
     then raise exception 'Item home or authorization changed. Refresh; use the normal Inventory workflow to reconcile a changed item.';end if;
     perform public.inventory_action('adjust',jsonb_build_object('itemId',i.id,'from',i.location_id,'delta',qty,'note','Physical restock receipt'));
     update private.inventory_restock_lines set stocked=stocked+qty where id=l.id;
   end if;
 end if;
 insert into private.inventory_restock_actions(id,request_id,line_id,actor_id,kind,payload_hash,quantity)
 values(p_operation_id,r.request_id,case when p_action='confirm_order' then null else l.id end,actor,p_action,payload,qty);
 return true;
end $$;

revoke all on function private.inventory_restock_context_impl(),private.inventory_restock_create_impl(uuid,jsonb,jsonb),private.inventory_restock_record_impl(uuid,text,uuid,jsonb) from public,anon,authenticated;
grant execute on function private.inventory_restock_context_impl(),private.inventory_restock_create_impl(uuid,jsonb,jsonb),private.inventory_restock_record_impl(uuid,text,uuid,jsonb) to authenticated;
create function public.inventory_restock_context() returns jsonb language sql stable security invoker set search_path='' as $$ select private.inventory_restock_context_impl() $$;
create function public.inventory_restock_create(p_request_id uuid,p_lines jsonb,p_po jsonb) returns uuid language sql security invoker set search_path='' as $$ select private.inventory_restock_create_impl(p_request_id,p_lines,p_po) $$;
create function public.inventory_restock_record(p_operation_id uuid,p_action text,p_subject_id uuid,p_data jsonb) returns boolean language sql security invoker set search_path='' as $$ select private.inventory_restock_record_impl(p_operation_id,p_action,p_subject_id,p_data) $$;
revoke all on function public.inventory_restock_context(),public.inventory_restock_create(uuid,jsonb,jsonb),public.inventory_restock_record(uuid,text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.inventory_restock_context(),public.inventory_restock_create(uuid,jsonb,jsonb),public.inventory_restock_record(uuid,text,uuid,jsonb) to authenticated;
commit;
