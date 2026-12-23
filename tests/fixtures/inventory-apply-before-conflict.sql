CREATE OR REPLACE FUNCTION public.apply_inventory_changes(p_changes jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare r jsonb; payload jsonb; existing public.inventory_items; value public.inventory_items;
begin
 for r in select * from jsonb_array_elements(coalesce(p_changes->'areas','[]')) loop
  payload:=r->'record';
  insert into public.areas(id,slug,name,lead_name,active) values((payload->>'id')::uuid,payload->>'slug',payload->>'name',coalesce(payload->>'lead_name',''),true)
  on conflict(id) do update set name=excluded.name,lead_name=excluded.lead_name,updated_at=clock_timestamp();
 end loop;
 for r in select * from jsonb_array_elements(coalesce(p_changes->'locations','[]')) loop
  payload:=r->'record';
  insert into public.locations(id,name,code,parent_id,location_type,description,room,storage,classification,area_id) values((payload->>'id')::uuid,payload->>'name',payload->>'code',(payload->>'parent_id')::uuid,payload->>'location_type',payload->>'description',coalesce(payload->>'room',''),coalesce(payload->>'storage',''),coalesce(payload->>'classification','permanent'),nullif(payload->>'area_id','')::uuid)
  on conflict(id) do update set name=excluded.name,code=excluded.code,parent_id=excluded.parent_id,location_type=excluded.location_type,description=excluded.description,room=excluded.room,storage=excluded.storage,classification=excluded.classification,area_id=excluded.area_id;
 end loop;
 for r in select * from jsonb_array_elements(coalesce(p_changes->'categories','[]')) loop
  insert into public.categories(name) values(r#>>'{}') on conflict do nothing;
 end loop;
 for r in select * from jsonb_array_elements(coalesce(p_changes->'items','[]')) loop
  payload:=r->'record';
  select * into existing from public.inventory_items where id=(payload->>'id')::uuid for update;
  if found then
   -- A row lock may have waited across a committed role downgrade. Do not
   -- let RLS silently turn an intended save into a zero-row success response.
   perform 1 from public.profiles where id=auth.uid() and active and role::text in ('student','project_lead','lead','admin_lead','mentor');
   if not found then raise exception 'You cannot change inventory' using errcode='42501';end if;
   if r->>'expected_updated_at' is null or existing.updated_at<>(r->>'expected_updated_at')::timestamptz then raise exception 'An item changed on another device. Refresh and retry.' using errcode='40001';end if;
   value:=jsonb_populate_record(existing,payload);
   update public.inventory_items set name=value.name,item_type=value.item_type,ownership=value.ownership,area_id=value.area_id,category=value.category,quantity=value.quantity,expected_quantity=value.expected_quantity,minimum_quantity=value.minimum_quantity,target_quantity=value.target_quantity,unit=value.unit,location_id=value.location_id,slot_position=value.slot_position,manufacturer=value.manufacturer,manufacturer_part_number=value.manufacturer_part_number,vendor=value.vendor,vendor_url=value.vendor_url,approx_unit_cost=value.approx_unit_cost,notes=value.notes,last_verified_at=value.last_verified_at,legacy_updated_by=value.legacy_updated_by,order_status=value.order_status,tracking_mode=value.tracking_mode where id=existing.id;
   if not found then raise exception 'You cannot change inventory' using errcode='42501';end if;
  else
   if r->>'expected_updated_at' is not null then raise exception 'An item was removed on another device. Refresh and retry.' using errcode='40001';end if;
   value:=jsonb_populate_record(null::public.inventory_items,payload);
   insert into public.inventory_items(id,name,item_type,ownership,area_id,category,quantity,expected_quantity,minimum_quantity,target_quantity,unit,location_id,slot_position,manufacturer,manufacturer_part_number,vendor,vendor_url,approx_unit_cost,notes,last_verified_at,legacy_updated_by,order_status,tracking_mode)
   values(value.id,value.name,value.item_type,value.ownership,value.area_id,value.category,value.quantity,value.expected_quantity,value.minimum_quantity,value.target_quantity,value.unit,value.location_id,value.slot_position,value.manufacturer,value.manufacturer_part_number,value.vendor,value.vendor_url,value.approx_unit_cost,value.notes,value.last_verified_at,value.legacy_updated_by,value.order_status,value.tracking_mode);
  end if;
 end loop;
 for r in select * from jsonb_array_elements(coalesce(p_changes->'deleted_items','[]')) loop
  select * into existing from public.inventory_items where id=(r->>'id')::uuid for update;
  if not found or r->>'updated_at' is null or existing.updated_at<>(r->>'updated_at')::timestamptz then raise exception 'An item changed on another device. Refresh and retry.' using errcode='40001';end if;
  if not coalesce(private.can_delete_item(existing.area_id),false) then raise exception 'You cannot delete this item' using errcode='42501';end if;
  delete from public.inventory_items where id=existing.id;
  if not found then raise exception 'You cannot delete this item' using errcode='42501';end if;
 end loop;
end $function$
