-- ════════════════════════════════════════════════════════════════════════════
-- ENGRAVIS · Eliminar proyecto: solo el administrador, con confirmación por
-- nombre y registro de quién, cuándo y qué se borró. (30-Dic-2026)
--
-- Antes: la política project_rls (FOR ALL) dejaba que CUALQUIER usuario activo
-- de la empresa borrara proyectos directamente desde el navegador.
-- Ahora:
--   · Nadie borra la tabla project directamente (se quita el permiso DELETE a
--     anon y authenticated). Leer, crear y editar siguen igual que antes.
--   · El único camino es la función admin_delete_project(id, nombre), que:
--       1. exige sesión iniciada;
--       2. exige ser admin activo de la empresa dueña del proyecto, o superadmin;
--       3. exige que el nombre escrito coincida con el del proyecto
--          (sin importar mayúsculas ni espacios de más);
--       4. guarda el registro en deletion_log (quién, cuándo, qué y cuánto);
--       5. borra el proyecto y sus datos dependientes en una sola transacción.
--   · project_delete_preview(id) dice qué se va a borrar (solo para admin).
--
-- Datos dependientes del proyecto:
--   · Se borran con él (ya estaban en ON DELETE CASCADE): órdenes de trabajo
--     (work_order) y sus líneas (wo_line), bloques (project_block), accesos
--     compartidos (project_access) y campos adicionales (project_attributes).
--   · Se borran explícitamente (su llave no tenía cascada y habrían impedido
--     el borrado): record y project_company_access.
--   · Subproyectos: NO se borran. Quedan como proyectos sueltos (se les quita
--     el padre), porque son proyectos con vida propia.
--   · Fotos subidas al Storage: los archivos quedan en el bucket; en el registro
--     se anota cuántas había.
-- ════════════════════════════════════════════════════════════════════════════

-- ¿El usuario de esta sesión es admin activo de esa empresa, o superadmin?
create or replace function public.is_company_admin(p_company uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists(
    select 1 from public.user_profile
    where auth_id = auth.uid() and is_active is true
      and (global_role = 'superadmin' or (global_role = 'admin' and company_id = p_company))
  );
$$;

create table if not exists public.deletion_log (
  id                 uuid primary key default gen_random_uuid(),
  deleted_at         timestamptz not null default now(),
  entity             text not null default 'project',
  entity_id          uuid not null,
  entity_name        text,
  entity_code        text,
  company_id         uuid,
  deleted_by_auth    uuid,
  deleted_by_profile uuid,
  deleted_by_name    text,
  deleted_by_email   text,
  summary            jsonb not null default '{}'::jsonb,
  snapshot           jsonb
);
create index if not exists deletion_log_company_idx on public.deletion_log (company_id, deleted_at desc);

alter table public.deletion_log enable row level security;
drop policy if exists deletion_log_read on public.deletion_log;
create policy deletion_log_read on public.deletion_log for select
  using (public.is_superadmin() or public.is_company_admin(company_id));
-- El registro solo lo escribe la función; desde el navegador solo se lee.
revoke insert, update, delete, truncate on public.deletion_log from anon, authenticated;
grant select on public.deletion_log to authenticated;

-- Nombre normalizado para comparar: sin espacios de más y sin mayúsculas.
create or replace function public._nombre_norm(t text)
returns text language sql immutable as $$
  select lower(regexp_replace(btrim(coalesce(t, '')), '\s+', ' ', 'g'));
$$;

-- Lo que hay que escribir para confirmar: el nombre, o el código si no tiene nombre.
create or replace function public._project_confirm_text(p public.project)
returns text language sql immutable as $$
  select coalesce(nullif(public._nombre_norm(p.name), ''), public._nombre_norm(p.code));
$$;

create or replace function public._project_dependents(p_id uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'ordenes',        (select count(*) from public.work_order where project_id = p_id),
    'lineas',         (select count(*) from public.wo_line l join public.work_order w on w.id = l.work_order_id where w.project_id = p_id),
    'fotos',          (select coalesce(sum(case when jsonb_typeof(w.photos) = 'array' then jsonb_array_length(w.photos) else 0 end), 0) from public.work_order w where w.project_id = p_id),
    'bloques',        (select count(*) from public.project_block where project_id = p_id),
    'accesos',        (select count(*) from public.project_access where project_id = p_id),
    'campos',         (select count(*) from public.project_attributes where project_id = p_id),
    'registros',      (select count(*) from public.record where project_id = p_id),
    'empresas',       (select count(*) from public.project_company_access where project_id = p_id),
    'subproyectos',   (select count(*) from public.project where parent_project_id = p_id)
  );
$$;

create or replace function public.project_delete_preview(p_project_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v public.project;
begin
  if auth.uid() is null then
    raise exception 'Inicia sesión para continuar' using errcode = '42501';
  end if;
  select * into v from public.project where id = p_project_id;
  if not found then
    raise exception 'Proyecto no encontrado' using errcode = 'P0002';
  end if;
  if not public.is_company_admin(v.lead_company_id) then
    raise exception 'Solo el administrador puede eliminar proyectos' using errcode = '42501';
  end if;
  return jsonb_build_object('id', v.id, 'name', v.name, 'code', v.code)
         || public._project_dependents(v.id);
end;
$$;

create or replace function public.admin_delete_project(p_project_id uuid, p_confirm_name text)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare
  v    public.project;
  me   public.user_profile;
  dep  jsonb;
begin
  if auth.uid() is null then
    raise exception 'Inicia sesión para continuar' using errcode = '42501';
  end if;
  select * into v from public.project where id = p_project_id for update;
  if not found then
    raise exception 'Proyecto no encontrado' using errcode = 'P0002';
  end if;
  if not public.is_company_admin(v.lead_company_id) then
    raise exception 'Solo el administrador puede eliminar proyectos' using errcode = '42501';
  end if;
  if public._nombre_norm(p_confirm_name) = '' or public._nombre_norm(p_confirm_name) <> public._project_confirm_text(v) then
    raise exception 'El nombre escrito no coincide con el del proyecto' using errcode = '22023';
  end if;

  -- Quién borra: su perfil admin de esa empresa, o el de superadmin.
  select * into me from public.user_profile
   where auth_id = auth.uid() and is_active is true
     and (global_role = 'superadmin' or (global_role = 'admin' and company_id = v.lead_company_id))
   order by (company_id = v.lead_company_id) desc
   limit 1;

  dep := public._project_dependents(v.id);

  insert into public.deletion_log (entity, entity_id, entity_name, entity_code, company_id,
         deleted_by_auth, deleted_by_profile, deleted_by_name, deleted_by_email, summary, snapshot)
  values ('project', v.id, v.name, v.code, v.lead_company_id,
         auth.uid(), me.id, me.full_name, me.email, dep, to_jsonb(v));

  update public.project set parent_project_id = null where parent_project_id = v.id;
  delete from public.record where project_id = v.id;
  delete from public.project_company_access where project_id = v.id;
  delete from public.project where id = v.id;   -- lo demás cae por ON DELETE CASCADE

  return jsonb_build_object('ok', true, 'id', v.id, 'name', v.name) || dep;
end;
$$;

revoke all on function public.admin_delete_project(uuid, text) from public, anon;
revoke all on function public.project_delete_preview(uuid) from public, anon;
revoke all on function public._project_dependents(uuid) from public, anon, authenticated;
grant execute on function public.admin_delete_project(uuid, text) to authenticated;
grant execute on function public.project_delete_preview(uuid) to authenticated;
grant execute on function public.is_company_admin(uuid) to authenticated;

-- Tabla project: misma regla de antes para leer, crear y editar; borrar, nunca directo.
drop policy if exists project_rls on public.project;
drop policy if exists project_select on public.project;
drop policy if exists project_insert on public.project;
drop policy if exists project_update on public.project;
create policy project_select on public.project for select
  using ((lead_company_id = public.auth_company_id()) or public.is_superadmin());
create policy project_insert on public.project for insert
  with check ((lead_company_id = public.auth_company_id()) or public.is_superadmin());
create policy project_update on public.project for update
  using ((lead_company_id = public.auth_company_id()) or public.is_superadmin())
  with check ((lead_company_id = public.auth_company_id()) or public.is_superadmin());
revoke delete, truncate on public.project from anon, authenticated;
