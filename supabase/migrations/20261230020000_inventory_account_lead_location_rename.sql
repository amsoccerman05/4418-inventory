-- Name-only location rename for active account Leads, in addition to existing
-- Admin Leads, Mentors and assigned functional leads. No creation or other
-- location privileges are changed. Requires deployed can_rename_location and
-- can_create_location helpers from the canonical role rollout.
begin;
do $migration$
declare
 definition text:=pg_get_functiondef('private.can_rename_location()'::regprocedure);
 anchor text:=$old$coalesce(private.current_role() in ('admin_lead','mentor'),false) or private.can_create_assigned_lead_location()$old$;
 replacement text:=$new$coalesce(private.current_role() in ('admin_lead','mentor'),false) or private.can_create_assigned_lead_location()
  or (coalesce(private.current_role()='lead',false) and private.can_create_location()
   and not exists(select 1 from public.team_attendance_members m where m.student_id=auth.uid() and m.member_status='inactive'))$new$;
begin
 if position(replacement in definition)>0 then return;end if;
 if (length(definition)-length(replace(definition,anchor,'')))/length(anchor)<>1
  or not exists(select 1 from pg_proc where oid='private.can_rename_location()'::regprocedure and prosecdef and provolatile='s') then
  raise exception 'Inventory rename permission definition drift; review before applying';
 end if;
 execute replace(definition,anchor,replacement);
end
$migration$;
commit;
