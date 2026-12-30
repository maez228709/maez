// Pruebas del borrado de proyectos en la base (función admin_delete_project,
// permisos y registro). Corre Postgres real dentro de Node con PGlite.
//   cd pruebas && npm install && npm test
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const aqui = new URL('.', import.meta.url);
const leer = (r) => readFileSync(new URL(r, aqui), 'utf8');

const U = {
  admin:   '00000000-0000-0000-0000-00000000000a',
  usuario: '00000000-0000-0000-0000-00000000000b',
  otroAdm: '00000000-0000-0000-0000-00000000000c',
  super:   '00000000-0000-0000-0000-00000000000d',
  inactivo:'00000000-0000-0000-0000-00000000000e',
};
let db, taera, otra;

async function como(uid, fn) {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${uid || ''}', false);`);
  try { return await fn(); }
  finally { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`); }
}
const rpc = (id, nombre) => db.query('select public.admin_delete_project($1, $2) as r', [id, nombre]);
const existe = async (id) => (await db.query('select 1 from project where id=$1', [id])).rows.length === 1;

async function nuevoProyecto(nombre, empresa = taera, extra = {}) {
  const p = (await db.query(
    'insert into project(name, code, lead_company_id, parent_project_id) values ($1,$2,$3,$4) returning id',
    [nombre, extra.code || null, empresa, extra.padre || null])).rows[0].id;
  const ot = (await db.query(`insert into work_order(project_id, code, photos) values ($1,'OT-1','[{"u":"a"},{"u":"b"}]') returning id`, [p])).rows[0].id;
  await db.query('insert into wo_line(work_order_id) values ($1),($1),($1)', [ot]);
  await db.query(`insert into project_block(project_id, block_type) values ($1,'B1'),($1,'B2')`, [p]);
  await db.query(`insert into project_access(project_id, role) values ($1,'viewer')`, [p]);
  await db.query(`insert into project_attributes(project_id, key) values ($1,'k')`, [p]);
  await db.query(`insert into record(project_id, title) values ($1,'r')`, [p]);
  await db.query('insert into project_company_access(project_id, company_id) values ($1,$2)', [p, otra]);
  return p;
}

before(async () => {
  db = new PGlite();
  await db.exec(leer('./esquema_base.sql'));
  await db.exec(leer('../supabase/migrations/20261230170000_eliminar_proyecto_admin.sql'));
  taera = (await db.query(`insert into company(name) values ('TAERA') returning id`)).rows[0].id;
  otra  = (await db.query(`insert into company(name) values ('OTRA') returning id`)).rows[0].id;
  const perfil = (auth, emp, rol, activo = true, nombre = rol) => db.query(
    'insert into user_profile(auth_id, company_id, global_role, is_active, full_name, email) values ($1,$2,$3,$4,$5,$6)',
    [auth, emp, rol, activo, nombre, nombre + '@x.ec']);
  await perfil(U.admin, taera, 'admin', true, 'Miguel');
  await perfil(U.usuario, taera, 'user');
  await perfil(U.otroAdm, otra, 'admin');
  await perfil(U.super, otra, 'superadmin');
  await perfil(U.inactivo, taera, 'admin', false);
});

test('un usuario normal no puede borrar, ni por la función ni directo', async () => {
  const p = await nuevoProyecto('Prueba usuario');
  await como(U.usuario, async () => {
    await assert.rejects(rpc(p, 'Prueba usuario'), /Solo el administrador/);
    await assert.rejects(db.query('delete from project where id=$1', [p]), /permission denied/);
  });
  assert.ok(await existe(p));
});

test('el admin tampoco puede borrar directo: solo por la función (que deja registro)', async () => {
  const p = await nuevoProyecto('Directo');
  await como(U.admin, () => assert.rejects(db.query('delete from project where id=$1', [p]), /permission denied/));
  assert.ok(await existe(p));
});

test('sin sesión no se puede', async () => {
  const p = await nuevoProyecto('Sin sesion');
  await como(null, () => assert.rejects(rpc(p, 'Sin sesion'), /Inicia sesión/));
  assert.ok(await existe(p));
});

test('admin inactivo o de otra empresa no puede', async () => {
  const p = await nuevoProyecto('Ajeno');
  await como(U.inactivo, () => assert.rejects(rpc(p, 'Ajeno'), /Solo el administrador/));
  await como(U.otroAdm, () => assert.rejects(rpc(p, 'Ajeno'), /Solo el administrador/));
  assert.ok(await existe(p));
});

test('si el nombre escrito no coincide, no borra', async () => {
  const p = await nuevoProyecto('BUQUE PRUEBA 286');
  await como(U.admin, async () => {
    await assert.rejects(rpc(p, 'BUQUE PRUEBA 28'), /no coincide/);
    await assert.rejects(rpc(p, ''), /no coincide/);
    await assert.rejects(rpc(p, null), /no coincide/);
  });
  assert.ok(await existe(p));
});

test('la vista previa cuenta lo que se va a borrar, solo para admin', async () => {
  const p = await nuevoProyecto('Vista previa');
  await nuevoProyecto('Hijo', taera, { padre: p });
  await como(U.usuario, () => assert.rejects(db.query('select project_delete_preview($1)', [p]), /Solo el administrador/));
  const r = await como(U.admin, () => db.query('select project_delete_preview($1) as r', [p]));
  assert.deepEqual(
    { ...r.rows[0].r, id: undefined },
    { id: undefined, name: 'Vista previa', code: null, ordenes: 1, lineas: 3, fotos: 2, bloques: 2,
      accesos: 1, campos: 1, registros: 1, empresas: 1, subproyectos: 1 });
});

test('el admin borra: datos dependientes fuera, subproyecto suelto, registro guardado', async () => {
  const p = await nuevoProyecto('Prueba1 · Varada dic 2026', taera, { code: 'P-01' });
  const hijo = await nuevoProyecto('Subproyecto', taera, { padre: p });
  const r = await como(U.admin, () => rpc(p, '  prueba1 ·   VARADA dic 2026 '));
  assert.equal(r.rows[0].r.ok, true);
  assert.equal(await existe(p), false);
  for (const t of ['work_order', 'project_block', 'project_access', 'project_attributes', 'record', 'project_company_access'])
    assert.equal((await db.query(`select count(*)::int n from ${t} where project_id=$1`, [p])).rows[0].n, 0, t);
  assert.equal((await db.query(`select count(*)::int n from wo_line l left join work_order w on w.id=l.work_order_id where w.id is null`)).rows[0].n, 0);
  assert.ok(await existe(hijo));
  assert.equal((await db.query('select parent_project_id from project where id=$1', [hijo])).rows[0].parent_project_id, null);

  const log = (await db.query('select * from deletion_log where entity_id=$1', [p])).rows;
  assert.equal(log.length, 1);
  assert.equal(log[0].entity_name, 'Prueba1 · Varada dic 2026');
  assert.equal(log[0].entity_code, 'P-01');
  assert.equal(log[0].company_id, taera);
  assert.equal(log[0].deleted_by_auth, U.admin);
  assert.equal(log[0].deleted_by_name, 'Miguel');
  assert.equal(log[0].summary.ordenes, 1);
  assert.equal(log[0].summary.subproyectos, 1);
  assert.equal(log[0].snapshot.name, 'Prueba1 · Varada dic 2026');
  assert.ok(log[0].deleted_at);
});

test('el superadmin puede borrar en cualquier empresa', async () => {
  const p = await nuevoProyecto('De TAERA');
  await como(U.super, () => rpc(p, 'De TAERA'));
  assert.equal(await existe(p), false);
});

test('proyecto sin nombre: se confirma con el código', async () => {
  const p = await nuevoProyecto(null, taera, { code: 'SIN-NOMBRE-9' });
  await como(U.admin, async () => {
    await assert.rejects(rpc(p, ''), /no coincide/);
    await rpc(p, 'sin-nombre-9');
  });
  assert.equal(await existe(p), false);
});

test('el registro: el admin ve el de su empresa, nadie lo puede escribir ni borrar', async () => {
  const ajena = await nuevoProyecto('De la otra', otra);
  await como(U.otroAdm, () => rpc(ajena, 'De la otra'));
  const vistos = await como(U.admin, () => db.query('select company_id from deletion_log'));
  assert.ok(vistos.rows.length > 0);
  assert.ok(vistos.rows.every((x) => x.company_id === taera));
  assert.equal((await como(U.usuario, () => db.query('select * from deletion_log'))).rows.length, 0);
  await como(U.admin, async () => {
    await assert.rejects(db.query(`insert into deletion_log(entity_id) values (gen_random_uuid())`), /permission denied/);
    await assert.rejects(db.query('delete from deletion_log'), /permission denied/);
    await assert.rejects(db.query(`update deletion_log set entity_name='x'`), /permission denied/);
  });
});

test('leer, crear y editar proyectos sigue igual para usuarios de la empresa', async () => {
  await como(U.usuario, async () => {
    const n = (await db.query(`insert into project(name, lead_company_id) values ('Nuevo', $1) returning id`, [taera])).rows[0].id;
    await db.query(`update project set name='Nuevo 2' where id=$1`, [n]);
    const r = await db.query('select name from project where id=$1', [n]);
    assert.equal(r.rows[0].name, 'Nuevo 2');
    await assert.rejects(db.query(`insert into project(name, lead_company_id) values ('Ajeno', $1)`, [otra]), /row-level security/);
  });
});
