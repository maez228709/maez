# Pruebas de ENGRAVIS

No forman parte de la app publicada: solo sirven para comprobar cambios antes de unirlos.

```
cd pruebas
npm install
npm test
```

- `eliminar_proyecto_sql.test.mjs`: corre Postgres real (PGlite) con `esquema_base.sql`
  (copia mínima del esquema de Supabase) y la migración de `supabase/migrations/`.
- `eliminar_proyecto_ui.test.mjs`: ejecuta el código real de `index.html` en un navegador
  simulado (jsdom).
