begin;
-- A report flags a discrepancy for review; it never writes inventory stock or metadata.
create table public.inventory_location_reports (
 id uuid primary key default gen_random_uuid(),
 location_id uuid not null references public.locations(id) on delete cascade,
 item_id uuid, -- Keep the observation identifier even if an item is later removed.
 kind text not null check (kind in ('not_here','wrong_location','empty_bin')),
 reported_by uuid default auth.uid() references public.profiles(id) on delete set null,
 created_at timestamptz not null default now(),
 resolved boolean not null default false,
 check (kind <> 'empty_bin' or item_id is null)
);
create index inventory_open_location_reports
 on public.inventory_location_reports (created_at desc) where not resolved;
create unique index inventory_dedupe_open_location_reports
 on public.inventory_location_reports (reported_by,location_id,kind,coalesce(item_id,'00000000-0000-0000-0000-000000000000'::uuid))
 where not resolved;
alter table public.inventory_location_reports enable row level security;
revoke all on public.inventory_location_reports from public, anon, authenticated;
grant select (id,location_id,item_id,kind,created_at,resolved) on public.inventory_location_reports to authenticated;
grant insert (location_id,item_id,kind) on public.inventory_location_reports to authenticated;
grant update (resolved) on public.inventory_location_reports to authenticated;

create policy inventory_location_reports_submit on public.inventory_location_reports for insert to authenticated
with check (
  private.current_role() in ('student','project_lead','lead','admin_lead','mentor') and reported_by=(select auth.uid()) and not resolved
 and exists (select 1 from public.locations l where l.id=inventory_location_reports.location_id and l.active and l.trip_id is null
   and l.classification in ('permanent','project','robot','temporary','other')
   and l.id<>'44180000-0000-4000-8000-000000000099'::uuid)
 and (item_id is null or exists (select 1 from public.inventory_items i where i.id=inventory_location_reports.item_id))
);
create policy inventory_location_reports_review on public.inventory_location_reports for select to authenticated
using (private.current_role()='mentor');
create policy inventory_location_reports_resolve on public.inventory_location_reports for update to authenticated
using (private.current_role()='mentor' and not resolved) with check (private.current_role()='mentor' and resolved);
commit;
