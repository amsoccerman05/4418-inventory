-- Test-only bridge for the currently deployed canonical role permission shape.
-- Legacy admins still exist in historical local fixtures; allow them only here.
create function private.can_create_location() returns boolean language sql stable security definer set search_path='' as $$
 select private.is_admin() or exists(
  select 1 from public.profiles p join auth.users u on u.id=p.id
  where p.id=auth.uid() and p.active and p.role::text in ('lead','admin_lead')
   and u.email_confirmed_at is not null and u.last_sign_in_at is not null
   and (u.banned_until is null or u.banned_until<=now())
 )
$$;
create function private.can_rename_location() returns boolean language sql stable security definer set search_path='' as $$
 select coalesce(private.current_role() in ('admin_lead','mentor'),false) or private.can_create_assigned_lead_location() or coalesce(private.current_role()='admin',false)
$$;
revoke all on function private.can_create_location(),private.can_rename_location() from public,anon,authenticated;
grant execute on function private.can_create_location(),private.can_rename_location() to authenticated;
create or replace function public.inventory_location_creation_context() returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('user_id',auth.uid(),'assigned_lead',private.can_create_assigned_lead_location(),'can_create',private.can_create_location(),'can_rename',private.can_rename_location())
$$;
do $fixture$
declare definition text:=pg_get_functiondef('private.rename_inventory_location(jsonb)'::regprocedure);
begin
 execute replace(definition,'private.is_admin() or private.can_create_assigned_lead_location()','private.can_rename_location()');
end
$fixture$;
