-- Use settled as the canonical terminal status for public.incidents reports.
-- Legacy resolved/completed rows are converted without changing the table design.

do $$
declare
    function_definition text;
begin
    select pg_get_functiondef(p.oid)
      into function_definition
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname = 'normalize_incident_workflow'
       and pg_get_function_identity_arguments(p.oid) = ''
     limit 1;

    if function_definition is null then
        raise exception 'normalize_incident_workflow() was not found';
    end if;

    -- Preserve the existing trigger behavior while extending its allowed
    -- terminal status from resolved/completed to settled.
    function_definition := replace(function_definition, '''resolved''', '''settled''');
    function_definition := replace(function_definition, '''completed''', '''settled''');
    execute function_definition;
end
$$;

do $$
declare
    constraint_record record;
begin
    -- Replace an older status CHECK constraint if it does not allow settled.
    for constraint_record in
        select conname
        from pg_constraint
        where conrelid = 'public.incidents'::regclass
          and contype = 'c'
          and pg_get_constraintdef(oid) ilike '%status%'
    loop
        execute format('alter table public.incidents drop constraint %I', constraint_record.conname);
    end loop;

    update public.incidents
    set status = 'settled'
    where lower(trim(status::text)) in ('resolved', 'completed');

    alter table public.incidents
        add constraint incidents_status_check
        check (
            status is null
            or lower(trim(status::text)) in (
                'active', 'pending', 'new', 'ringing',
                'responding', 'assigned', 'en_route', 'in_progress', 'in progress',
                'settled', 'cancelled', 'canceled'
            )
        );
end
$$;
