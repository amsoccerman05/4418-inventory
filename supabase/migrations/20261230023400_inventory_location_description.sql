-- Existing mentor-only settings can optionally set or clear the display description.
-- Old callers omit description and preserve its value; name-only rename stays independent.
begin;
do $migration$
declare definition text:=pg_get_functiondef('private.configure_inventory_location(jsonb)'::regprocedure);
 anchors text[]:=array[
  $a$key not in ('id','kind','classification','updatedAt')$a$,
  $a$if next_kind is null or next_kind not in$a$,
  $a$if target.location_type is distinct from next_kind or target.classification is distinct from next_class then$a$,
  $a$update public.locations set location_type=next_kind,classification=next_class where id=target.id;$a$
 ];
 replacements text[]:=array[
  $r$key not in ('id','kind','classification','updatedAt','description')$r$,
  $r$if p_data ? 'description' and (jsonb_typeof(p_data->'description') is distinct from 'string' or length(p_data->>'description')>10000) then
  raise exception 'Enter a description up to 10000 characters' using errcode='22023';
 end if;
 if next_kind is null or next_kind not in$r$,
  $r$if target.location_type is distinct from next_kind or target.classification is distinct from next_class
  or (p_data ? 'description' and target.description is distinct from trim(p_data->>'description')) then$r$,
  $r$update public.locations set location_type=next_kind,classification=next_class,
   description=case when p_data ? 'description' then trim(p_data->>'description') else target.description end where id=target.id;$r$
 ];
begin
 if not exists(select 1 from pg_proc where oid='private.configure_inventory_location(jsonb)'::regprocedure and not prosecdef)
  or position('key not in (''id'',''kind'',''classification'',''updatedAt'',''description'')' in definition)>0 then
  raise exception 'Storage settings definition drift; review before applying';end if;
 for i in 1..array_length(anchors,1) loop
  if (length(definition)-length(replace(definition,anchors[i],'')))/length(anchors[i])<>1 then
   raise exception 'Storage settings anchor drift; review before applying';end if;
  definition:=replace(definition,anchors[i],replacements[i]);
 end loop;
 execute definition;
end
$migration$;
commit;
