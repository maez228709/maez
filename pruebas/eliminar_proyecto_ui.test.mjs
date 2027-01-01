// Pruebas de la interfaz de "Eliminar proyecto" con el código real de index.html
// (se extrae el bloque y se ejecuta en un navegador simulado con jsdom).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const entre = (a, b) => { const i = html.indexOf(a); const j = html.indexOf(b, i); assert.ok(i >= 0 && j > i, a); return html.slice(i, j); };
const BLOQUE = entre('// >>> ELIMINAR PROYECTO', '// <<< ELIMINAR PROYECTO');
const TARJETA = entre('function _buildProjectCard(p,isShared){', '\nfunction navigate(');
const MENU = html.split('\n').find((l) => l.startsWith('function lpMenuProyecto(')) || '';
const espera = () => new Promise((r) => setTimeout(r, 0));

function montar(rol, rpc) {
  const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only' });
  const w = dom.window;
  const llamadas = [], avisos = [], menus = [];
  w.profile = { id: 'u1', global_role: rol };
  w.isAdminRole = (p) => !!(p && (p.global_role === 'admin' || p.global_role === 'superadmin'));
  w.toast = (m) => avisos.push(m);
  w.renderProjectsPage = () => avisos.push('lista');
  w.updateActiveProjectBadge = () => {};
  w.openProject = () => {}; w.openEditProject = () => {};
  w._gdChips = () => '';
  w.lpMenu = (L) => menus.push(L.filter(Boolean).map((x) => x[0]));
  w.sb = { rpc: async (f, a) => { llamadas.push([f, a]); return rpc(f, a); } };
  w.eval('var activeProject=null;\n' + BLOQUE + '\n' + TARJETA + '\n' + MENU);
  return { w, llamadas, avisos, menus };
}
const prev = { data: { id: 'p1', name: 'BUQUE PRUEBA 286', code: 'X', ordenes: 3, lineas: 9, fotos: 2, bloques: 26, accesos: 0, campos: 0, registros: 0, empresas: 0, subproyectos: 1 } };
const P = { id: 'p1', name: 'BUQUE PRUEBA 286', project_type: 'Mantenimiento en dique', status: 'active' };

test('el código de todos los <script> de index.html sigue siendo válido', () => {
  const re = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi; let m, n = 0;
  while ((m = re.exec(html))) { if (/type=["'](?!text\/javascript|module)/i.test(m[0].slice(0, 80))) continue; new vm.Script(m[1]); n++; }
  assert.ok(n > 0);
});

test('ya no queda ningún borrado directo de la tabla project', () => {
  assert.equal(/from\(['"]project['"]\)\s*\.delete\(/.test(html), false);
});

test('el botón Eliminar de la lista y del menú ⋯ solo aparece al admin', () => {
  for (const [rol, ve] of [['admin', true], ['superadmin', true], ['user', false], ['manager', false], ['designer', false]]) {
    const { w, menus } = montar(rol, () => prev);
    const card = w._buildProjectCard(P, false);
    assert.equal(!!card.querySelector('.proj-del-btn'), ve, 'lista ' + rol);
    assert.ok(card.querySelector('.proj-edit-btn'), 'Editar sigue para ' + rol);
    w._varP = P; w.lpMenuProyecto();
    assert.equal(menus[0].includes('Eliminar proyecto'), ve, 'menú ' + rol);
  }
});

test('un no admin que llama a la función no ve la ventana ni toca la base', async () => {
  const { w, llamadas, avisos } = montar('user', () => prev);
  await w.proyEliminar(P);
  assert.equal(w.document.getElementById('pe-m'), null);
  assert.equal(llamadas.length, 0);
  assert.match(avisos[0], /Solo el administrador/);
});

test('el admin ve lo que se borra y solo puede confirmar escribiendo el nombre', async () => {
  const { w, llamadas, avisos } = montar('admin', (f) => f === 'project_delete_preview' ? prev : { data: { ok: true } });
  await w.proyEliminar(P);
  const d = w.document;
  const si = d.getElementById('pe-si'), inp = d.getElementById('pe-i');
  assert.match(d.getElementById('pe-l').textContent, /3 órdenes de trabajo y sus 9 líneas/);
  assert.match(d.getElementById('pe-l').textContent, /26 bloques/);
  assert.match(d.getElementById('pe-l').textContent, /1 subproyecto no se borra/);
  assert.equal(si.disabled, true);
  const escribe = (t) => { inp.value = t; inp.dispatchEvent(new w.Event('input')); };
  escribe('BUQUE PRUEBA 28'); assert.equal(si.disabled, true);
  escribe('  buque   prueba 286 '); assert.equal(si.disabled, false);
  si.click(); await espera(); await espera();
  assert.deepEqual(JSON.parse(JSON.stringify(llamadas[1])), ['admin_delete_project', { p_project_id: 'p1', p_confirm_name: '  buque   prueba 286 ' }]);
  assert.equal(d.getElementById('pe-m'), null);
  assert.deepEqual(avisos, ['Proyecto eliminado', 'lista']);
});

test('si el servidor se niega, no se cierra y muestra el motivo', async () => {
  const { w, avisos } = montar('admin', (f) => f === 'project_delete_preview' ? prev : { error: { message: 'Solo el administrador puede eliminar proyectos' } });
  await w.proyEliminar(P);
  const d = w.document, inp = d.getElementById('pe-i'), si = d.getElementById('pe-si');
  inp.value = 'BUQUE PRUEBA 286'; inp.dispatchEvent(new w.Event('input'));
  si.click(); await espera(); await espera();
  assert.ok(d.getElementById('pe-m'));
  assert.match(d.getElementById('pe-e').textContent, /No se eliminó: Solo el administrador/);
  assert.equal(si.disabled, false);
  assert.equal(avisos.length, 0);
});

test('si no se puede revisar el proyecto, el botón queda bloqueado', async () => {
  const { w } = montar('admin', () => ({ error: { message: 'Could not find the function' } }));
  await w.proyEliminar(P);
  const d = w.document, inp = d.getElementById('pe-i');
  inp.value = 'BUQUE PRUEBA 286'; inp.dispatchEvent(new w.Event('input'));
  assert.equal(d.getElementById('pe-si').disabled, true);
  assert.match(d.getElementById('pe-e').textContent, /Could not find/);
});

test('Cancelar y Escape cierran sin borrar; el nombre se muestra escapado', async () => {
  const { w, llamadas } = montar('admin', () => prev);
  await w.proyEliminar({ id: 'p2', name: '<img src=x onerror=alert(1)>' });
  const d = w.document;
  assert.equal(d.querySelector('#pe-m img'), null);
  d.getElementById('pe-no').click();
  assert.equal(d.getElementById('pe-m'), null);
  await w.proyEliminar(P);
  d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape' }));
  assert.equal(d.getElementById('pe-m'), null);
  assert.ok(llamadas.every(([f]) => f === 'project_delete_preview'));
});
