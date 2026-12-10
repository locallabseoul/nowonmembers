-- Minimal PostgREST -> PostgreSQL reachability probe; no application data access.
begin;

create function public.studio_health()
returns boolean
language sql
volatile
security invoker
set search_path = pg_catalog
as $$ select true; $$;

revoke all on function public.studio_health() from public;
-- The health route uses only the existing anon key, without a user session.
grant execute on function public.studio_health() to anon;

commit;
