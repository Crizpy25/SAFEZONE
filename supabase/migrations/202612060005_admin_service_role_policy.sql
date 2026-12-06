-- Allow only trusted Supabase Edge Functions to manage admin rows.
-- Frontend users do not receive this database role or its key.

alter table public.admins enable row level security;

do $$
begin
    if not exists (
        select 1
        from pg_policies
        where schemaname = 'public'
          and tablename = 'admins'
          and policyname = 'safezone_admins_service_role_access'
    ) then
        create policy safezone_admins_service_role_access
            on public.admins
            for all
            to service_role
            using (true)
            with check (true);
    end if;
end
$$;
