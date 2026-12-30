-- Narrow structural actions for normal storage. No table writes or permissions
-- are needed to install this migration. Existing name/type/creation actions stay independent.
begin;
create function public.inventory_storage_reorganization_context() returns jsonb
language sql stable security invoker set search_path='' as $$
 select jsonb_build_object('user_id',auth.uid(),
   'can_reorganize',coalesce(auth.uid() is not null and private.can_rename_location(),false),
   'can_restore',coalesce(private.current_role()='mentor',false))
$$;
revoke all on function public.inventory_storage_reorganization_context() from public,anon,authenticated;
grant execute on function public.inventory_storage_reorganization_context() to authenticated;

-- Private, invoker-only helper. The existing controlled inventory_action dispatcher
-- grants access to these exact actions; the helper is not callable by API roles.
create function private.reorganize_inventory_location(p_action text,p_data jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare target public.locations; parent public.locations;
 target_id uuid; destination_id uuid; expected timestamptz;
 normal_types text[]:=array['permanent','project','robot','temporary','other'];
begin
 if auth.uid() is null or not coalesce(private.can_rename_location(),false) then
  raise exception 'A lead or mentor is required to reorganize storage' using errcode='42501';end if;
 if p_action not in ('move_location','archive_location','restore_location')
  or jsonb_typeof(p_data) is distinct from 'object'
  or exists(select 1 from jsonb_object_keys(p_data) k where k not in ('id','updatedAt') and not(p_action='move_location' and k='parentId')) then
  raise exception 'Only the specified storage operation is allowed' using errcode='22023';end if;
 target_id:=nullif(p_data->>'id','')::uuid;
 expected:=nullif(p_data->>'updatedAt','')::timestamptz;
 destination_id:=nullif(p_data->>'parentId','')::uuid;
 if target_id is null then raise exception 'Choose a storage location' using errcode='22023';end if;
 if p_action='restore_location' and private.current_role() is distinct from 'mentor' then
  raise exception 'Only mentors may restore archived locations' using errcode='42501';end if;
 -- Serialize hierarchy and authority in the existing order. Never wait for a
 -- busy inventory transaction while holding these locks: ask for a fresh review.
 if not pg_try_advisory_xact_lock(4418) or not pg_try_advisory_xact_lock(4419) then
  raise exception 'Storage is being edited. Refresh and try again.' using errcode='PT409';end if;
 if p_action='archive_location' then
  -- Archival is rare; protect its zero-reference check from concurrent assignment
  -- or reports. NOWAIT avoids queueing or blocking an already-active inventory write.
  lock table public.locations,public.inventory_items,public.inventory_balances,
   public.trip_manifest_items,public.inventory_movements,public.inventory_media,
   public.inventory_location_reports in share row exclusive mode nowait;
 end if;
 select * into target from public.locations l where l.id=target_id for update nowait;
 if not found then raise exception 'Location unavailable' using errcode='42501';end if;
 if expected is null or target.updated_at is distinct from expected then
  raise exception 'This location changed. Close and reopen the form.' using errcode='PT409';end if;
 if target.active is distinct from (p_action<>'restore_location') then
  raise exception 'The location is not in the required active or archived state' using errcode='22023';end if;

 -- These checks include ancestors: never move/restore a hidden child of
 -- reserved, inactive, trip-only or checkout storage.
 if exists(with recursive ancestors as (
   select l.id,l.parent_id,l.active,l.trip_id,l.classification from public.locations l where l.id=target_id
   union select l.id,l.parent_id,l.active,l.trip_id,l.classification from public.locations l join ancestors a on l.id=a.parent_id
  ) select 1 from ancestors where id='44180000-0000-4000-8000-000000000099'::uuid
   or (not active and (id<>target_id or p_action<>'restore_location'))
   or trip_id is not null or classification<>all(normal_types)) then
  raise exception 'Only normal storage outside reserved and travel locations can be reorganized' using errcode='42501';end if;

 if p_action='move_location' then
  if destination_id is null then raise exception 'Choose a destination storage container' using errcode='22023';end if;
  select * into parent from public.locations l where l.id=destination_id for share nowait;
  if not found or parent.location_type in ('Drawer','Bin') or exists(
   with recursive ancestors as (
    select l.id,l.parent_id,l.active,l.trip_id,l.classification from public.locations l where l.id=destination_id
    union select l.id,l.parent_id,l.active,l.trip_id,l.classification from public.locations l join ancestors a on l.id=a.parent_id
   ) select 1 from ancestors where id in (target_id,'44180000-0000-4000-8000-000000000099'::uuid)
    or not active or trip_id is not null or classification<>all(normal_types)) then
   raise exception 'Choose an active normal container outside the location’s own subtree' using errcode='22023';end if;
  if exists(
   with recursive subtree as (
    select l.id,l.active,l.trip_id,l.classification from public.locations l where l.id=target_id
    union select l.id,l.active,l.trip_id,l.classification from public.locations l join subtree t on l.parent_id=t.id
   ) select 1 from subtree where not active or trip_id is not null or classification<>all(normal_types)
    or id='44180000-0000-4000-8000-000000000099'::uuid) then
   raise exception 'A reserved, archived or travel sublocation cannot be moved' using errcode='22023';end if;
  -- Lock all descendants before inherited room updates. Changes elsewhere
  -- in inventory are not locked for a move.
  perform 1 from public.locations l where l.id in (
   with recursive subtree as(select target_id id union select x.id from public.locations x join subtree t on x.parent_id=t.id)
   select id from subtree) order by l.id for update nowait;
 elsif p_action='archive_location' then
  -- Preserve every existing reference, including zero balances, reviewed
  -- observations and history. A location containing children is not unused.
  if exists(select 1 from public.locations l where l.parent_id=target_id)
   or exists(select 1 from public.inventory_items i where i.location_id=target_id)
   or exists(select 1 from public.inventory_balances b where b.location_id=target_id)
   or exists(select 1 from public.trip_manifest_items m where m.home_location_id=target_id or m.current_location_id=target_id)
   or exists(select 1 from public.inventory_movements m where m.from_location_id=target_id or m.to_location_id=target_id)
   or exists(select 1 from public.inventory_media m where m.entity_type='locations' and m.entity_id=target_id)
   or exists(select 1 from public.inventory_location_reports r where r.location_id=target_id) then
   raise exception 'This location is still referenced. Move its contents or keep it for history.' using errcode='22023';end if;
 end if;

 -- Fresh authority after all lock acquisition; a role or functional assignment
 -- lost while opening this form cannot authorize the update.
 perform 1 from public.profiles where id=auth.uid() and active and role::text in ('student','project_lead','lead','admin_lead','mentor','admin') for share nowait;
 if not found then raise exception 'No permission to reorganize storage' using errcode='42501';end if;
 if private.current_role() in ('student','project_lead','lead') then
  perform 1 from public.team_member_positions mp join public.team_positions pos on pos.key=mp.position_key and pos.active
   where mp.user_id=auth.uid() and mp.revoked_at is null for share of mp,pos nowait;
 end if;
 if not coalesce(private.can_rename_location(),false) or (p_action='restore_location' and private.current_role() is distinct from 'mentor') then
  raise exception 'No permission to reorganize storage' using errcode='42501';end if;

 if p_action='move_location' and target.parent_id is distinct from destination_id then
  update public.locations l set parent_id=parent.id,room=parent.room,storage=parent.name where l.id=target_id;
  -- Children's parent IDs, names, legacy storage labels and history remain
  -- unchanged; update inherited room only when necessary.
  update public.locations l set room=parent.room where l.id<>target_id and l.room is distinct from parent.room and l.id in (
   with recursive subtree as(select target_id id union select x.id from public.locations x join subtree t on x.parent_id=t.id)
   select id from subtree);
 elsif p_action='archive_location' then
  update public.locations l set active=false where l.id=target_id;
 elsif p_action='restore_location' then
  update public.locations l set active=true where l.id=target_id;
 end if;
 return jsonb_build_object('id',target_id);
exception when lock_not_available then
 raise exception 'Storage is being edited. Refresh and try again.' using errcode='PT409';
end
$$;
revoke all on function private.reorganize_inventory_location(text,jsonb) from public,anon,authenticated;

-- Add three explicit cases without replacing accounting, travel or rename logic.
do $migration$
declare definition text:=pg_get_functiondef('public.inventory_action(text,jsonb)'::regprocedure);
 anchor text:=$a$if p_action='rename_location' then$a$;
 insertion text:=$i$if p_action in ('move_location','archive_location','restore_location') then
  return private.reorganize_inventory_location(p_action,p_data);
 end if;
 $i$;
begin
 if (length(definition)-length(replace(definition,anchor,'')))/length(anchor)<>1
 or position('private.reorganize_inventory_location' in definition)>0
 or not exists(select 1 from pg_proc where oid='public.inventory_action(text,jsonb)'::regprocedure and prosecdef) then
  raise exception 'Inventory action definition drift; review before applying';end if;
 execute replace(definition,anchor,insertion||anchor);
end
$migration$;
commit;
