-- Copia mínima del esquema real de ENGRAVIS (Supabase) para las pruebas:
-- mismas tablas, llaves y reglas que tocan al borrado de proyectos.
create role anon nologin;
create role authenticated nologin;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth to anon, authenticated;
grant usage on schema public to anon, authenticated;

create table company (id uuid primary key default gen_random_uuid(), name varchar not null);
create table user_profile (
  id uuid primary key default gen_random_uuid(), company_id uuid not null references company(id),
  full_name varchar, email varchar not null, global_role varchar not null default 'user',
  is_active boolean not null default true, auth_id uuid);
create table project (
  id uuid primary key default gen_random_uuid(), name varchar, code varchar,
  lead_company_id uuid references company(id), parent_project_id uuid references project(id),
  project_type varchar, status varchar, created_at timestamp default now());
create table work_order (id uuid primary key default gen_random_uuid(),
  project_id uuid references project(id) on delete cascade, code varchar, photos jsonb);
create table wo_line (id uuid primary key default gen_random_uuid(),
  work_order_id uuid not null references work_order(id) on delete cascade, company_id uuid);
create table project_block (id uuid primary key default gen_random_uuid(),
  project_id uuid references project(id) on delete cascade, block_type varchar);
create table project_access (id uuid primary key default gen_random_uuid(),
  project_id uuid references project(id) on delete cascade, role text);
create table project_attributes (id uuid primary key default gen_random_uuid(),
  project_id uuid references project(id) on delete cascade, key varchar);
create table record (id uuid primary key default gen_random_uuid(),
  project_id uuid not null references project(id), title varchar);
create table project_company_access (project_id uuid not null references project(id),
  company_id uuid not null references company(id));

grant all on all tables in schema public to anon, authenticated;

create function auth_company_id() returns uuid language sql stable security definer set search_path to 'public' as $$
  select company_id from public.user_profile where auth_id = auth.uid() and is_active is true limit 1; $$;
create function is_superadmin() returns boolean language sql stable security definer set search_path to 'public' as $$
  select exists(select 1 from public.user_profile where auth_id = auth.uid() and global_role = 'superadmin' and is_active is true); $$;

alter table project enable row level security;
create policy project_rls on project for all
  using ((lead_company_id = auth_company_id()) or is_superadmin())
  with check ((lead_company_id = auth_company_id()) or is_superadmin());
