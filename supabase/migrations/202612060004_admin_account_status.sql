-- Additive only: supports safe dispatcher activation/deactivation.
-- No existing rows, roles, passwords, or authentication records are deleted.

alter table public.admins
    add column if not exists is_active boolean;

update public.admins
set is_active = true
where is_active is null;

alter table public.admins
    alter column is_active set default true,
    alter column is_active set not null;

create index if not exists admins_role_active_idx
    on public.admins (role, is_active);
