-- Return HTTP 409 on an application-level stale write, without touching RLS,
-- lock checks, update statements, privileges, or actual inventory rows.
-- PostgREST retries SQLSTATE 40001 as a serialization failure; the stale
-- version is permanent until the client refreshes, so use PT409 instead.
begin;
do $migration$
declare
  signature regprocedure := 'public.apply_inventory_changes(jsonb)'::regprocedure;
  definition text := pg_get_functiondef(signature);
  before_hash constant text := '045454490435eb87869d1e6ee44a62f3';
  after_hash constant text := 'e7a531784e81cd9d532b628dae5195af';
begin
  if md5(definition) not in (before_hash, after_hash) then
    raise exception 'Inventory conflict hotfix: unexpected function definition';
  end if;
  if not exists (select 1 from pg_proc where oid=signature and not prosecdef
     and pg_get_userbyid(proowner)='postgres'
     and proacl::text='{postgres=X/postgres,authenticated=X/postgres}'
     and proconfig=ARRAY['search_path=""']) then
    raise exception 'Inventory conflict hotfix: unexpected security metadata';
  end if;
  if md5(definition)=before_hash then
    execute replace(definition, 'errcode=''40001''', 'errcode=''PT409''');
  end if;
  if md5(pg_get_functiondef(signature)) <> after_hash then
    raise exception 'Inventory conflict hotfix: unexpected resulting definition';
  end if;
  if not exists (select 1 from pg_proc where oid=signature and not prosecdef
     and pg_get_userbyid(proowner)='postgres'
     and proacl::text='{postgres=X/postgres,authenticated=X/postgres}'
     and proconfig=ARRAY['search_path=""']) then
    raise exception 'Inventory conflict hotfix: unexpected resulting security metadata';
  end if;
end
$migration$;
commit;
