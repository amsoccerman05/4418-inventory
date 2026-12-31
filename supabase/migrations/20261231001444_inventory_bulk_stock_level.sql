-- Add visual estimates to each physical item/location balance, independently
-- of numerical stock. No backfill, no stock corrections, no new table access.
begin;
alter table public.inventory_balances
 add column stock_level text check(stock_level in ('empty','low','some','full')),
 add column stock_observed_at timestamptz,
 add constraint stock_observation_pair check((stock_level is null) = (stock_observed_at is null));

alter table public.inventory_events drop constraint inventory_events_event_type_check;
alter table public.inventory_events add constraint inventory_events_event_type_check
 check(event_type in ('quantity_changed','item_created','item_updated','item_deleted','item_verified','drawer_verified','location_changed','stock_level_observed'));

-- Any numerical count/movement/receipt supersedes the visual observation at
-- the affected bin, even when the new exact count equals the old count.
create function private.invalidate_inventory_stock_level() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
 new.stock_level:=null;
 new.stock_observed_at:=null;
 return new;
end $$;
revoke all on function private.invalidate_inventory_stock_level() from public,anon,authenticated;
create trigger invalidate_inventory_stock_level before update of quantity,last_verified_at
 on public.inventory_balances for each row execute function private.invalidate_inventory_stock_level();

-- The current balance schema deliberately grants authenticated SELECT only.
-- Keep all writes behind a narrow RPC with the existing count authority and
-- a fresh post-lock role check. No arbitrary record payload, no count mutation.
create function private.record_inventory_stock_level_impl(p_item uuid,p_location uuid,p_level text,p_item_version timestamptz,p_balance_version timestamptz)
returns void language plpgsql security definer set search_path='' as $$
declare i public.inventory_items; b public.inventory_balances; l public.locations; actor uuid:=auth.uid(); ts timestamptz;
begin
 if actor is null or not coalesce(private.can_count(),false) then
  raise exception 'You do not have permission to check stock' using errcode='42501';
 end if;
 if p_level is null or p_level not in ('empty','low','some','full') then
  raise exception 'Choose Empty, Low, Some or Full' using errcode='22023';
 end if;
 select * into strict i from public.inventory_items where id=p_item for update;
 select * into strict l from public.locations where id=p_location for share;
 select * into strict b from public.inventory_balances where inventory_item_id=p_item and location_id=p_location for update;
 if not exists(select 1 from public.profiles where id=actor and active and role::text in ('student','project_lead','lead','admin_lead','admin','mentor')) or not coalesce(private.can_count(),false) then
  raise exception 'You do not have permission to check stock' using errcode='42501';
 end if;
 if i.item_type not in ('Consumable','Part','Raw Material') or i.tracking_mode<>'quantity' or i.expected_quantity is not null then
  raise exception 'This item requires an exact count' using errcode='22023';
 end if;
 if not l.active or l.trip_id is not null or l.classification in ('travel','checkout')
    or l.id='44180000-0000-4000-8000-000000000099'::uuid
    or (i.location_id is distinct from p_location and b.quantity<=0) then
  raise exception 'Choose an active non-travel stock location' using errcode='22023';
 end if;
 if i.updated_at is distinct from p_item_version or b.updated_at is distinct from p_balance_version then
  raise exception 'This stock changed. Review the latest inventory before checking again.' using errcode='PT409';
 end if;
 ts:=clock_timestamp();
 update public.inventory_balances set stock_level=p_level,stock_observed_at=ts,updated_at=ts where id=b.id;
 insert into public.inventory_events(inventory_item_id,item_name,area_id,user_id,event_type,notes)
 values(i.id,i.name,i.area_id,actor,'stock_level_observed',initcap(p_level)||' · '||l.name||' · estimate only');
end $$;
revoke all on function private.record_inventory_stock_level_impl(uuid,uuid,text,timestamptz,timestamptz) from public,anon,authenticated;
grant execute on function private.record_inventory_stock_level_impl(uuid,uuid,text,timestamptz,timestamptz) to authenticated;
create function public.record_inventory_stock_level(p_item uuid,p_location uuid,p_level text,p_item_version timestamptz,p_balance_version timestamptz)
returns void language sql security invoker set search_path='' as $$
 select private.record_inventory_stock_level_impl(p_item,p_location,p_level,p_item_version,p_balance_version)
$$;
revoke all on function public.record_inventory_stock_level(uuid,uuid,text,timestamptz,timestamptz) from public,anon;
grant execute on function public.record_inventory_stock_level(uuid,uuid,text,timestamptz,timestamptz) to authenticated;

-- The exact drawer audit must not certify a visual estimate as an exact count.
-- Preserve the current function/ACL/locking/role checks; skip only eligible
-- rows already visually checked, after the existing stale-write check.
do $migration$
declare sig regprocedure:='public.verify_balance_location(uuid,jsonb)'::regprocedure;
 def text:=pg_get_functiondef(sig);
 anchor constant text:='  insert into public.inventory_balances(inventory_item_id,location_id,quantity) values(r.id,p_location,0) on conflict do nothing;';
 replacement constant text:=$body$  if r.item_type in ('Consumable','Part','Raw Material') and r.tracking_mode='quantity' and r.expected_quantity is null
     and exists(select 1 from public.inventory_balances where inventory_item_id=r.id and location_id=p_location and stock_level is not null) then
   continue;
  end if;
  insert into public.inventory_balances(inventory_item_id,location_id,quantity) values(r.id,p_location,0) on conflict do nothing;$body$;
begin
 -- Production and the synthetic role-adapter fixture have different canonical
 -- role sets. Both definitions were checked before making this narrow edit.
 if md5(def) not in ('9e96fd748cc8a23050d13b99938166d0','4805c944675d74537c1e985e7e180a7f') then
  raise exception 'Drawer verification definition drift; review before deploying';
 end if;
 if (length(def)-length(replace(def,anchor,'')))<>length(anchor)
  or not exists(select 1 from pg_proc where oid=sig and prosecdef and proacl::text='{postgres=X/postgres,authenticated=X/postgres}' and proconfig=ARRAY['search_path=""']) then
  raise exception 'Unexpected drawer verification security or anchor';
 end if;
 execute replace(def,anchor,replacement);
end $migration$;

-- Old clients only test >=4; new clients display visual controls at >=5.
create or replace function public.inventory_features() returns integer language sql stable as $$select 5$$;
revoke all on function public.inventory_features() from public,anon;
grant execute on function public.inventory_features() to authenticated;
commit;
