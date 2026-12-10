-- Keep the existing public.admins table and allow all supported SAFEZONE roles.
-- Existing production values were inspected before this constraint was added.

do $$
declare
    constraint_record record;
begin
    -- Replace any older CHECK constraint that references admins.role so the
    -- role set is extended safely without changing unrelated constraints.
    for constraint_record in
        select conname
        from pg_constraint
        where conrelid = 'public.admins'::regclass
          and contype = 'c'
          and pg_get_constraintdef(oid) ilike '%role%'
    loop
        execute format('alter table public.admins drop constraint %I', constraint_record.conname);
    end loop;

    if not exists (
        select 1
        from pg_constraint
        where conrelid = 'public.admins'::regclass
          and conname = 'admins_role_check'
    ) then
        alter table public.admins
            add constraint admins_role_check
            check (role is not null and lower(trim(role::text)) in ('admin', 'dispatcher', 'responder'));
    end if;
end
$$;
