/* =====================================================================
   FinControl v2 — store.js
   Capa de datos "offline-first":

   1. Todo se guarda primero en el dispositivo (IndexedDB) y la pantalla se
      actualiza al instante, haya o no internet.
   2. Cada cambio entra a una cola (outbox). Cuando hay conexión, la cola se
      sube a Supabase y luego se descargan los cambios hechos en el otro
      dispositivo (pull incremental por updated_at).
   3. Los borrados son lógicos (deleted_at), así el otro dispositivo también
      se entera de que algo se eliminó.
   4. Conflictos: gana el último cambio guardado (suficiente para un usuario).
   ===================================================================== */
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

export const TABLES = ['settings', 'accounts', 'categories', 'transactions', 'budgets', 'templates', 'reminders'];
const KEY = { settings: 'user_id' };                   // clave primaria distinta de 'id'
const keyOf = (table) => KEY[table] || 'id';
const PAGE = 1000;                                     // máximo de filas por petición de PostgREST
const OVERLAP_MS = 5 * 60 * 1000;                      // margen al descargar (relojes y commits tardíos)
// Columnas que pone el servidor: nunca se envían.
const SERVER_COLS = new Set(['created_at', 'updated_at']);

/* ---------------------------------------------------------------------
   Estado en memoria (fuente para la interfaz)
   --------------------------------------------------------------------- */
export const state = {
  user: null,                 // { id, email }
  tables: Object.fromEntries(TABLES.map((t) => [t, new Map()])),
  sync: { online: navigator.onLine, syncing: false, pending: 0, failed: [], lastSync: null, error: null },
};

/** Filas vivas de una tabla, como arreglo. */
export const rows = (table) => [...state.tables[table].values()].filter((r) => !r.deleted_at);
/** Todas las filas, incluidas las borradas. */
export const allRows = (table) => [...state.tables[table].values()];
export const get = (table, id) => state.tables[table].get(id);

const listeners = new Set();
export const onChange = (fn) => listeners.add(fn);
const emit = (what) => listeners.forEach((fn) => fn(what));

/* ---------------------------------------------------------------------
   IndexedDB mínimo
   --------------------------------------------------------------------- */
let idb;
function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('fincontrol-v2', 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const t of TABLES) db.createObjectStore(t, { keyPath: keyOf(t) });
      db.createObjectStore('outbox', { keyPath: 'qid', autoIncrement: true });
      db.createObjectStore('meta', { keyPath: 'k' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
function tx(store, mode, fn) {
  return new Promise((resolve, reject) => {
    const t = idb.transaction(store, mode);
    const s = t.objectStore(store);
    const out = fn(s);
    t.oncomplete = () => resolve(out && 'result' in out ? out.result : out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}
const idbAll = (store) => tx(store, 'readonly', (s) => s.getAll());
const idbPutMany = (store, items) => tx(store, 'readwrite', (s) => { items.forEach((i) => s.put(i)); });
const idbDelMany = (store, keys) => tx(store, 'readwrite', (s) => { keys.forEach((k) => s.delete(k)); });
const idbClear = (store) => tx(store, 'readwrite', (s) => s.clear());
async function metaGet(k) { const r = await tx('meta', 'readonly', (s) => s.get(k)); return r ? r.v : undefined; }
const metaSet = (k, v) => idbPutMany('meta', [{ k, v }]);

/* ---------------------------------------------------------------------
   Supabase
   --------------------------------------------------------------------- */
export const configured = () =>
  !!SUPABASE_URL && !SUPABASE_URL.includes('TU-PROYECTO') && !!SUPABASE_ANON_KEY && !SUPABASE_ANON_KEY.includes('TU-');

let sb = null;
function client() {
  if (!sb) {
    sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, storageKey: 'fincontrol-auth' },
    });
  }
  return sb;
}

/* ---------------------------------------------------------------------
   Arranque y sesión
   --------------------------------------------------------------------- */

/**
 * Abre la base local y recupera la sesión.
 * Devuelve true si hay un usuario (en línea o con sesión guardada offline).
 */
export async function init() {
  idb = await openDB();
  for (const t of TABLES) {
    const items = await idbAll(t);
    state.tables[t] = new Map(items.map((r) => [r[keyOf(t)], r]));
  }
  state.sync.pending = (await idbAll('outbox')).length;
  state.sync.lastSync = (await metaGet('lastSync')) || null;
  state.sync.failed = (await metaGet('failed')) || [];

  const cachedUser = await metaGet('user');
  if (configured()) {
    // getSession lee la sesión guardada; no necesita internet.
    const { data } = await client().auth.getSession();
    if (data.session) state.user = { id: data.session.user.id, email: data.session.user.email };
  }
  // Sin conexión y con datos locales: se permite seguir trabajando offline.
  if (!state.user && cachedUser && !navigator.onLine) state.user = cachedUser;
  if (state.user) await metaSet('user', state.user);

  // El evento "online" puede llegar antes de que la red esté lista: se reintenta unos segundos.
  window.addEventListener('online', () => {
    state.sync.online = true; emit('sync');
    [300, 2000, 6000].forEach((ms) => setTimeout(() => { if (state.sync.pending || !state.sync.lastSync) sync(); }, ms));
  });
  window.addEventListener('offline', () => { state.sync.online = false; emit('sync'); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sync(); });
  setInterval(() => { if (document.visibilityState === 'visible') sync(); }, 60 * 1000);
  return !!state.user;
}

export async function signIn(email, password) {
  const { data, error } = await client().auth.signInWithPassword({ email, password });
  if (error) throw new Error(traducirError(error.message));
  const previo = await metaGet('user');
  // Si inicia otra cuenta en este dispositivo, se limpian los datos locales.
  if (previo && previo.id !== data.user.id) await wipeLocal();
  state.user = { id: data.user.id, email: data.user.email };
  await metaSet('user', state.user);
}

export async function signOut() {
  if (state.sync.pending > 0 && !confirm(`Hay ${state.sync.pending} cambios sin subir. Si cierras sesión se perderán. ¿Continuar?`)) return false;
  try { await client().auth.signOut(); } catch { /* sin internet: igual se borra lo local */ }
  await wipeLocal();
  state.user = null;
  return true;
}

async function wipeLocal() {
  for (const t of [...TABLES, 'outbox', 'meta']) await idbClear(t);
  for (const t of TABLES) state.tables[t] = new Map();
  Object.assign(state.sync, { pending: 0, failed: [], lastSync: null, error: null });
}

function traducirError(msg) {
  if (/Invalid login credentials/i.test(msg)) return 'Correo o contraseña incorrectos.';
  if (/Email not confirmed/i.test(msg)) return 'Debes confirmar tu correo antes de entrar.';
  if (/fetch|network/i.test(msg)) return 'Sin conexión con el servidor.';
  return msg;
}

/* ---------------------------------------------------------------------
   Escritura local + cola
   --------------------------------------------------------------------- */

/** Crea o actualiza una fila. Devuelve la fila guardada. */
export async function save(table, row) {
  const k = keyOf(table);
  const prev = state.tables[table].get(row[k]);
  const r = { ...prev, ...row };
  if (!r[k]) r[k] = crypto.randomUUID();
  if (!r.user_id) r.user_id = state.user.id;
  r.updated_at = new Date().toISOString();   // provisional; el servidor pone la hora real
  state.tables[table].set(r[k], r);
  await idbPutMany(table, [r]);
  await idbPutMany('outbox', [{ table, key: r[k] }]);
  state.sync.pending++;
  emit(table);
  sync();
  return r;
}

/** Guarda varias filas de una tabla en un solo paso. */
export async function saveMany(table, list) {
  const k = keyOf(table);
  const out = list.map((row) => {
    const r = { ...state.tables[table].get(row[k]), ...row };
    if (!r[k]) r[k] = crypto.randomUUID();
    if (!r.user_id) r.user_id = state.user.id;
    r.updated_at = new Date().toISOString();
    state.tables[table].set(r[k], r);
    return r;
  });
  await idbPutMany(table, out);
  await idbPutMany('outbox', out.map((r) => ({ table, key: r[k] })));
  state.sync.pending += out.length;
  emit(table);
  sync();
  return out;
}

/** Borrado lógico. */
export const remove = (table, id) => save(table, { [keyOf(table)]: id, deleted_at: new Date().toISOString() });

/**
 * UUID determinista (estilo v5) a partir de un texto. Se usa para presupuestos:
 * el mismo mes y categoría generan el mismo id en el teléfono y en la laptop,
 * así no chocan si se crean sin conexión en los dos.
 */
export async function stableId(text) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-1', new TextEncoder().encode(text)));
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const h = [...hash.slice(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/* ---------------------------------------------------------------------
   Sincronización
   --------------------------------------------------------------------- */
let syncing = null;
let again = false;

/** Sube la cola y descarga cambios. Si ya está corriendo, agenda otra pasada. */
export function sync(opts = {}) {
  if (!state.user || !configured()) return Promise.resolve();
  if (syncing) { again = true; return syncing; }
  // Importante: "syncing" se libera en .finally (asíncrono). Si se liberara dentro
  // de la función, una salida inmediata (sin red) lo dejaría bloqueado para siempre.
  syncing = (async () => {
    do {
      again = false;
      if (!navigator.onLine) break;
      state.sync.syncing = true; state.sync.error = null; emit('sync');
      try {
        const { data } = await client().auth.getSession();
        if (!data.session) throw new Error('La sesión expiró. Vuelve a iniciar sesión.');
        await push();
        await pull(opts.full);
        state.sync.lastSync = new Date().toISOString();
        await metaSet('lastSync', state.sync.lastSync);
      } catch (e) {
        state.sync.error = /fetch|network|Failed/i.test(e.message) ? 'Sin conexión con el servidor' : e.message;
        break;
      } finally {
        state.sync.syncing = false; emit('sync');
      }
    } while (again);
  })().finally(() => { syncing = null; });
  return syncing;
}

/** Fila lista para enviar: sin columnas del servidor ni campos locales. */
function payload(table, r) {
  const o = {};
  for (const [k, v] of Object.entries(r)) if (!SERVER_COLS.has(k) && !k.startsWith('_')) o[k] = v;
  return o;
}

async function push() {
  const queue = await idbAll('outbox');
  if (!queue.length) return;
  const failedKeys = new Set(state.sync.failed.map((f) => `${f.table}:${f.key}`));
  // Agrupar por tabla, en orden de dependencias, sin repetir filas.
  for (const table of TABLES) {
    const entries = queue.filter((q) => q.table === table && !failedKeys.has(`${table}:${q.key}`));
    if (!entries.length) continue;
    const keys = [...new Set(entries.map((q) => q.key))];
    let list = keys.map((k) => state.tables[table].get(k)).filter(Boolean);
    if (table === 'categories') list.sort((a, b) => (a.parent_id ? 1 : 0) - (b.parent_id ? 1 : 0));
    const body = list.map((r) => payload(table, r));
    const { error } = await client().from(table).upsert(body, { onConflict: keyOf(table) });
    if (error) {
      if (!error.code) throw new Error(error.message);       // error de red: reintentar luego
      // Error de datos: se sube fila por fila para aislar la que falla.
      for (let i = 0; i < body.length; i++) {
        const r = await client().from(table).upsert([body[i]], { onConflict: keyOf(table) });
        if (r.error && !r.error.code) throw new Error(r.error.message);
        if (r.error) state.sync.failed.push({ table, key: list[i][keyOf(table)], message: r.error.message });
      }
      await metaSet('failed', state.sync.failed);
    }
    const done = entries.filter((q) => !state.sync.failed.some((f) => f.table === table && f.key === q.key));
    await idbDelMany('outbox', done.map((q) => q.qid));
  }
  state.sync.pending = (await idbAll('outbox')).length;
}

async function pull(full = false) {
  const pendingKeys = new Set((await idbAll('outbox')).map((q) => `${q.table}:${q.key}`));
  for (const table of TABLES) {
    const metaKey = `lastPull:${table}`;
    const last = full ? null : await metaGet(metaKey);
    const since = last ? new Date(Date.parse(last) - OVERLAP_MS).toISOString() : '1970-01-01T00:00:00Z';
    let from = 0, maxSeen = last;
    const incoming = [];
    for (;;) {
      const { data, error } = await client().from(table).select('*')
        .gte('updated_at', since).order('updated_at', { ascending: true }).range(from, from + PAGE - 1);
      if (error) throw new Error(error.message);
      incoming.push(...data);
      if (data.length < PAGE) break;
      from += PAGE;
    }
    const k = keyOf(table);
    const toPut = [];
    for (const r of incoming) {
      if (!maxSeen || Date.parse(r.updated_at) > Date.parse(maxSeen)) maxSeen = r.updated_at;
      if (pendingKeys.has(`${table}:${r[k]}`)) continue;     // el cambio local pendiente es más nuevo
      normalize(r);
      state.tables[table].set(r[k], r);
      toPut.push(r);
    }
    if (toPut.length) { await idbPutMany(table, toPut); emit(table); }
    if (maxSeen) await metaSet(metaKey, maxSeen);
  }
}

/** PostgREST puede devolver numeric como texto: se normaliza a número. */
function normalize(r) {
  for (const c of ['amount', 'opening_balance', 'default_amount']) {
    if (r[c] != null) r[c] = Number(r[c]);
  }
}

/** Descarta un cambio que el servidor rechazó y recupera la versión del servidor. */
export async function discardFailed(table, key) {
  state.sync.failed = state.sync.failed.filter((f) => !(f.table === table && f.key === key));
  await metaSet('failed', state.sync.failed);
  const queue = (await idbAll('outbox')).filter((q) => q.table === table && q.key === key);
  await idbDelMany('outbox', queue.map((q) => q.qid));
  state.sync.pending = (await idbAll('outbox')).length;
  const { data } = await client().from(table).select('*').eq(keyOf(table), key).maybeSingle();
  if (data) { normalize(data); state.tables[table].set(key, data); await idbPutMany(table, [data]); }
  else { state.tables[table].delete(key); await idbDelMany(table, [key]); }
  emit(table);
}

/** Reintenta los cambios rechazados (por ejemplo, después de corregirlos). */
export async function retryFailed() {
  state.sync.failed = [];
  await metaSet('failed', []);
  return sync();
}
