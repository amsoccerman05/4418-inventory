-- Synthetic fixture only: combines public Finance V1 create/audit logic and
-- current deployed authorization function metadata (inspected 2026-12-29;
-- no live rows). The budget and email side effects are intentionally not reproduced.
-- Do not apply this fixture to production.
alter table public.profiles drop constraint profiles_role_check;
alter table public.profiles add constraint profiles_role_check check(role in ('readonly','student','project_lead','lead','admin_lead','admin','mentor'));
create or replace function private.can_count() returns boolean language sql stable security definer set search_path='' as $$
 select coalesce(private.current_role() in ('student','project_lead','lead','admin_lead','mentor'),false)
$$;
create or replace function private.can_edit(area uuid) returns boolean language sql stable security definer set search_path='' as $$ select private.can_count() $$;

create function public.team_has_position(position_name text) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.team_member_positions mp join public.team_positions pos on pos.key=mp.position_key
 where mp.user_id=auth.uid() and mp.position_key=position_name and mp.revoked_at is null and pos.active)
$$;
create function public.team_has_any_position(position_names text[]) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from unnest(position_names) k where public.team_has_position(k))
$$;
create or replace function finance_private.role() returns text language sql stable security definer set search_path='' as $$
 select role::text from public.profiles where id=auth.uid() and active and role::text in ('readonly','student','project_lead','lead','admin_lead','mentor')
$$;
create or replace function finance_private.admin() returns boolean language sql stable security definer set search_path='' as $$
 select coalesce(finance_private.role() in ('mentor') or finance_private.cap('finance_admin'),false)
$$;
create or replace function finance_private.creator() returns boolean language sql stable security definer set search_path='' as $$
 select coalesce(finance_private.admin() or finance_private.role() in ('lead','admin_lead','student','project_lead'),false)
$$;
create or replace function finance_private.cap(c text) returns boolean language sql stable security definer set search_path='' as $$
 select coalesce(finance_private.role() in ('student','project_lead','lead','admin_lead','mentor'),false) and case c
 when 'finance_approver' then public.team_has_position('finance_lead')
 when 'po_approver' then public.team_has_any_position(array['lead_coach_1','lead_coach_2'])
 when 'school_submitter' then coalesce(finance_private.role()='admin_lead' or (finance_private.role() in ('student','project_lead','lead','admin_lead','mentor') and exists(select 1 from public.finance_assignments where user_id=auth.uid() and capability=c and active)),false)
 else coalesce(finance_private.role() in ('student','project_lead','lead','admin_lead','mentor'),false) and exists(select 1 from public.finance_assignments where user_id=auth.uid() and capability=c and active) end
$$;
create or replace function finance_private.visible(pid uuid) returns boolean language sql stable security definer set search_path='' as $$
 select finance_private.role() is not null and exists(select 1 from public.finance_purchase_orders p where p.id=pid and
 (p.requester_id=auth.uid() or finance_private.admin() or (p.status<>'draft' and
 (finance_private.cap('finance_approver') or finance_private.cap('po_approver') or finance_private.cap('school_submitter') or
 (finance_private.role() in ('lead','admin_lead') and p.area_id=(select primary_area_id from public.profiles where id=auth.uid()))))))
$$;
alter table public.finance_purchase_orders drop constraint finance_purchase_orders_status_check,
 add constraint finance_purchase_orders_status_check check(status in ('draft','awaiting_approval','changes_requested','approved','submitted_to_school','received','cancelled')),
 add column received_by uuid references public.profiles(id),add column received_at timestamptz,add column receipt_note text not null default '';
alter function public.finance_mutate(text,jsonb) set schema finance_private;
alter function finance_private.finance_mutate(text,jsonb) rename to mutate_before_received;
revoke all on function finance_private.mutate_before_received(text,jsonb) from public,anon,authenticated;
create function public.finance_mutate(action text,p jsonb) returns uuid language plpgsql security definer set search_path='' as $$
declare po public.finance_purchase_orders; pid uuid;
begin
 perform pg_advisory_xact_lock(4418,20);
 if finance_private.role() is null or finance_private.role()='readonly' then raise exception 'This account is read-only' using errcode='42501';end if;
 if action in ('create','assignment') then return finance_private.mutate_before_received(action,p);end if;
 pid:=(p->>'id')::uuid;
 if not finance_private.visible(pid) then raise exception 'Purchase order unavailable' using errcode='42501';end if;
 select * into po from public.finance_purchase_orders where id=pid for update;
 if po.version is distinct from (p->>'version')::integer then raise exception 'This PO changed';end if;
 if po.status='received' then raise exception 'This PO is locked';end if;
 if action is distinct from 'receive' then return finance_private.mutate_before_received(action,p);end if;
 if not coalesce(finance_private.cap('school_submitter') or finance_private.role()='mentor',false) then raise exception 'School submission capability required' using errcode='42501';end if;
 if po.status<>'submitted_to_school' or po.school_submitted_at is null or po.school_submitted_by is null or not finance_private.revision_approved(pid,po.revision) then raise exception 'Only a submitted-to-school PO with both current-revision approvals can be received';end if;
 update public.finance_purchase_orders set status='received',received_by=auth.uid(),received_at=clock_timestamp(),version=version+1 where id=pid;
 insert into finance_private.history(po_id,revision,action,actor_id,details) values(pid,po.revision,'receive',auth.uid(),'{}');
 return pid;
end $$;
revoke all on function public.finance_mutate(text,jsonb) from public,anon,authenticated;
grant execute on function public.finance_mutate(text,jsonb) to authenticated;
