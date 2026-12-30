begin;
-- Requires the deployed canonical lead/mentor capability, including the account
-- Lead name-only rename update. Read-only aggregates intentionally share just that
-- existing authorization boundary. The underlying reports RLS remains mentor-only.
create function private.inventory_health_open_reports()
returns table(area_id uuid, open_count bigint)
language plpgsql stable security definer set search_path='' as $$
begin
 if auth.uid() is null or not coalesce(private.current_role() in ('student','project_lead','lead','admin_lead','mentor'),false)
    or not coalesce(private.can_rename_location(),false) then
  raise exception 'Inventory health is restricted to eligible leads and mentors' using errcode='42501';
 end if;
 return query
 select coalesce(i.area_id,l.area_id) as area_id,count(*) as open_count
 from public.inventory_location_reports r
 join public.locations l on l.id=r.location_id
 left join public.inventory_items i on i.id=r.item_id
 where not r.resolved
 group by coalesce(i.area_id,l.area_id);
end
$$;
revoke all on function private.inventory_health_open_reports() from public,anon,authenticated;
grant execute on function private.inventory_health_open_reports() to authenticated;

-- Only fixed aggregate columns are exposed through the Data API. There is no
-- area/role argument, reporter identifier, record ID, report text, or write.
create function public.inventory_health_open_reports()
returns table(area_id uuid,open_count bigint)
language sql stable security invoker set search_path='' as $$
 select * from private.inventory_health_open_reports()
$$;
revoke all on function public.inventory_health_open_reports() from public,anon,authenticated;
grant execute on function public.inventory_health_open_reports() to authenticated;
commit;
