-- Allow the SAFEZONE web and mobile clients to read and update emergency call records.
-- The app uses the Supabase publishable (anon) key, so authenticated-only policies
-- would prevent the dashboard call records and call lifecycle updates from working.

alter table public.emergency_alerts enable row level security;

do $$
begin
    if not exists (
        select 1
        from pg_policies
        where schemaname = 'public'
          and tablename = 'emergency_alerts'
          and policyname = 'safezone_emergency_alerts_select'
    ) then
        create policy safezone_emergency_alerts_select
            on public.emergency_alerts
            for select
            to anon, authenticated
            using (true);
    end if;

    if not exists (
        select 1
        from pg_policies
        where schemaname = 'public'
          and tablename = 'emergency_alerts'
          and policyname = 'safezone_emergency_alerts_insert'
    ) then
        create policy safezone_emergency_alerts_insert
            on public.emergency_alerts
            for insert
            to anon, authenticated
            with check (true);
    end if;

    if not exists (
        select 1
        from pg_policies
        where schemaname = 'public'
          and tablename = 'emergency_alerts'
          and policyname = 'safezone_emergency_alerts_update'
    ) then
        create policy safezone_emergency_alerts_update
            on public.emergency_alerts
            for update
            to anon, authenticated
            using (true)
            with check (true);
    end if;
end
$$;
