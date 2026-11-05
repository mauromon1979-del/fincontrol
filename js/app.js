/* =====================================================================
   FinControl v2 — app.js
   Interfaz: pantallas, formularios y navegación.
   Pantallas (por hash):  #/inicio  #/movimientos  #/presupuesto  #/mas
                          #/cuentas  #/cuenta/<id>  #/categorias
                          #/favoritos  #/recordatorios  #/ajustes
   ===================================================================== */
import * as S from './store.js';
import * as C from './calc.js';

/* ---------------------------------------------------------------------
   Utilidades
   --------------------------------------------------------------------- */
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtMoney = new Intl.NumberFormat('es-EC', { style: 'currency', currency: 'USD' });
/** Formatea centavos como dólares. */
const money = (cents) => (cents < 0 ? '−' : '') + fmtMoney.format(Math.abs(cents) / 100);
/** Monto con signo explícito (para movimientos). */
const signed = (cents) => (cents > 0 ? '+' : cents < 0 ? '−' : '') + fmtMoney.format(Math.abs(cents) / 100);
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const monthLabel = (ym) => cap(new Date(ym + '-15T12:00:00').toLocaleDateString('es-EC', { month: 'long', year: 'numeric' }));
const monthName = (ym) => new Date(ym + '-15T12:00:00').toLocaleDateString('es-EC', { month: 'long' });
function dayLabel(date) {
  const today = C.todayISO();
  if (date === today) return 'Hoy';
  if (date === C.addDays(today, -1)) return 'Ayer';
  return cap(new Date(date + 'T12:00:00').toLocaleDateString('es-EC', { weekday: 'long', day: 'numeric', month: 'long' }));
}
const shortDate = (date) => new Date(date + 'T12:00:00').toLocaleDateString('es-EC', { day: 'numeric', month: 'short' });
/** Lee un monto escrito por el usuario ("12,50" o "12.50"). */
function parseAmount(v) {
  const s = String(v ?? '').trim().replace(/\s/g, '');
  if (!s) return NaN;
  const norm = s.includes(',') && !s.includes('.') ? s.replace(',', '.') : s.replace(/,/g, '');
  return Math.round(Number(norm) * 100) / 100;
}
const lsGet = (k, d = null) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* sin almacenamiento */ } };

const KIND_LABEL = {
  cash: 'Efectivo', bank: 'Banco', savings: 'Ahorro', investment: 'Inversión', credit_card: 'Tarjeta de crédito',
  loan: 'Préstamo', payable: 'Deuda personal', receivable: 'Por cobrar', clearing: 'Cuenta técnica',
};
const GROUPS = [
  { name: 'Efectivo y bancos', kinds: ['cash', 'bank'] },
  { name: 'Ahorros e inversiones', kinds: ['savings', 'investment', 'receivable'] },
  { name: 'Tarjetas de crédito', kinds: ['credit_card'] },
  { name: 'Préstamos y deudas', kinds: ['loan', 'payable'] },
];
const TYPE_LABEL = { expense: 'Gasto', income: 'Ingreso', transfer: 'Transferencia', refund: 'Reembolso', adjustment: 'Ajuste de saldo' };

/* ---------------------------------------------------------------------
   Acceso a datos
   --------------------------------------------------------------------- */
const settings = () => S.rows('settings')[0] || { budget_warn_pct: 80 };
const bySort = (a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.name.localeCompare(b.name, 'es');
const accounts = ({ archived = false, clearing = false } = {}) =>
  S.rows('accounts').filter((a) => (archived || !a.archived) && (clearing || a.kind !== 'clearing')).sort(bySort);
const mainCats = (kind, { archived = false } = {}) =>
  S.rows('categories').filter((c) => c.kind === kind && !c.parent_id && (archived || !c.archived)).sort(bySort);
const subCats = (parentId, { archived = false } = {}) =>
  S.rows('categories').filter((c) => c.parent_id === parentId && (archived || !c.archived)).sort(bySort);
const catIdx = () => C.categoryIndex(S.allRows('categories'));
const accName = (id) => S.get('accounts', id)?.name ?? '—';
const balancesNow = () => C.balances(S.allRows('accounts'), S.rows('transactions'));

/** Texto de categoría "Principal › Sub" de un movimiento. */
function catPath(id) {
  const { byId } = catIdx();
  const c = byId.get(id);
  if (!c) return '';
  const p = c.parent_id ? byId.get(c.parent_id) : null;
  return p ? `${p.name} › ${c.name}` : c.name;
}

/* ---------------------------------------------------------------------
   Estado de la interfaz
   --------------------------------------------------------------------- */
const ui = {
  month: C.todayISO().slice(0, 7),
  filters: { q: '', type: 'all', account: '', category: '' },
  showArchived: false,
  catTab: 'expense',
  accountLimit: 60,
};
let installPrompt = null;

/* ---------------------------------------------------------------------
   Arranque
   --------------------------------------------------------------------- */
async function boot() {
  await waitForSupabase();
  const logged = await S.init();
  $('#boot').hidden = true;
  if (!S.configured()) {
    showLogin('Falta configurar la conexión: edita js/config.js con la URL y la llave pública de tu proyecto de Supabase.');
    return;
  }
  if (!logged) { showLogin(); return; }
  startApp();
}

function waitForSupabase() {
  return new Promise((resolve) => {
    const check = () => (window.supabase ? resolve() : setTimeout(check, 30));
    check();
  });
}

function showLogin(note = '') {
  $('#app').hidden = true;
  $('#login').hidden = false;
  $('#login-note').textContent = note;
  $('#login-form').querySelector('button').disabled = !S.configured();
}

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  const btn = e.target.querySelector('button');
  btn.disabled = true; btn.textContent = 'Entrando…';
  $('#login-error').textContent = '';
  try {
    await S.signIn(f.get('email').trim(), f.get('password'));
    $('#login').hidden = true;
    startApp(true);
  } catch (err) {
    $('#login-error').textContent = err.message;
  } finally {
    btn.disabled = false; btn.textContent = 'Entrar';
  }
});

let started = false;
async function startApp(firstLogin = false) {
  $('#app').hidden = false;
  if (!started) {
    started = true;
    S.onChange(scheduleRender);
    window.addEventListener('hashchange', () => { ui.accountLimit = 60; render(true); });
    if (!location.hash) location.hash = '#/inicio';
  }
  render(true);
  if (firstLogin || S.rows('transactions').length === 0) {
    toast('Descargando tus datos…');
    await S.sync({ full: true });
    toast('Datos al día');
  } else {
    S.sync();
  }
}

/* ---------------------------------------------------------------------
   Render con preservación del foco (para que la búsqueda no se corte)
   --------------------------------------------------------------------- */
let raf = 0;
function scheduleRender() { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => render(false)); }

function render(routeChanged) {
  const [path, query = ''] = location.hash.split('?');
  const [, route = 'inicio', param] = path.split('/');
  // Acceso directo del ícono instalado: "Registrar gasto"
  if (query.includes('nuevo=1')) {
    history.replaceState(null, '', path);
    setTimeout(() => openTxForm(), 0);
  }
  const active = document.activeElement;
  const focusId = active && active.id && $('#view').contains(active) ? active.id : null;
  const sel = focusId && 'selectionStart' in active ? [active.selectionStart, active.selectionEnd] : null;

  const views = { inicio, movimientos, presupuesto, mas, cuentas, cuenta, categorias, favoritos, recordatorios, ajustes };
  const fn = views[route] || inicio;
  $('#view').innerHTML = fn(param);
  const navRoute = ['cuentas', 'cuenta', 'categorias', 'favoritos', 'recordatorios', 'ajustes'].includes(route) ? 'mas' : route;
  $$('.nav [data-nav]').forEach((a) => (a.dataset.nav === navRoute ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));

  if (focusId) {
    const el = document.getElementById(focusId);
    if (el) { el.focus(); if (sel && el.setSelectionRange) el.setSelectionRange(...sel); }
  } else if (routeChanged) {
    window.scrollTo(0, 0);
  }
}

/* ---------------------------------------------------------------------
   Piezas reutilizables
   --------------------------------------------------------------------- */
function syncBadge() {
  const s = S.state.sync;
  let st = 'ok', txt = 'Al día';
  if (!s.online) { st = 'offline'; txt = s.pending ? `Sin conexión · ${s.pending} por subir` : 'Sin conexión'; }
  else if (s.failed.length) { st = 'error'; txt = 'Revisar cambios'; }
  else if (s.error) { st = 'error'; txt = 'Error al sincronizar'; }
  else if (s.syncing) { st = 'syncing'; txt = 'Sincronizando'; }
  else if (s.pending) { st = 'pending'; txt = `${s.pending} por subir`; }
  return `<button class="sync-dot" data-s="${st}" data-go="#/ajustes" title="Sincronización"><i></i>${esc(txt)}</button>`;
}

function monthSwitch() {
  const now = C.todayISO().slice(0, 7);
  return `<div class="month-switch">
    <button class="icon-btn" data-action="month" data-delta="-1" aria-label="Mes anterior"><svg viewBox="0 0 24 24"><path d="m15 6-6 6 6 6"/></svg></button>
    <strong>${esc(monthLabel(ui.month))}</strong>
    <button class="icon-btn" data-action="month" data-delta="1" aria-label="Mes siguiente" ${ui.month >= now ? 'disabled' : ''}><svg viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></svg></button>
  </div>`;
}

function backBar(title, href = '#/mas', extra = '') {
  return `<div class="topbar">
    <a class="icon-btn back" href="${href}" aria-label="Volver"><svg viewBox="0 0 24 24"><path d="m15 6-6 6 6 6"/></svg></a>
    <h1>${esc(title)}</h1>${extra}</div>`;
}

/** Fila de un movimiento. ctxAccount: si se ve desde una cuenta, el signo es para esa cuenta. */
function txRow(t, ctxAccount = null, runBal = null) {
  const { byId, mainOf } = catIdx();
  const main = mainOf(t.category_id);
  const c = byId.get(t.category_id);
  const a = C.toCents(t.amount);
  let icon = main?.icon || '↔', color = main?.color || '#64748b', title, sub, amt, cls;
  switch (t.type) {
    // Con comercio: el título es el comercio y el subtítulo la categoría completa.
    // Sin comercio: el título es la subcategoría y el subtítulo solo la principal (sin repetir).
    case 'expense': title = t.payee || c?.name || 'Gasto'; sub = t.payee ? catPath(t.category_id) : (main && main.id !== c?.id ? main.name : ''); amt = -a; break;
    case 'refund': title = t.payee || 'Reembolso'; sub = `Reembolso · ${catPath(t.category_id)}`; amt = a; break;
    case 'income': title = t.payee ? `${c?.name} · ${t.payee}` : c?.name || 'Ingreso'; sub = catPath(t.category_id); amt = a; break;
    case 'transfer':
      icon = '⇄'; color = '#64748b'; title = `${accName(t.account_id)} → ${accName(t.to_account_id)}`; sub = 'Transferencia';
      amt = ctxAccount ? (t.to_account_id === ctxAccount ? a : -a) : 0; break;
    case 'adjustment': icon = '±'; color = '#64748b'; title = 'Ajuste de saldo'; sub = accName(t.account_id); amt = a; break;
  }
  if (t.note && t.type !== 'transfer') sub = sub ? `${sub} — ${t.note}` : t.note; else if (t.note) sub = t.note;
  cls = amt > 0 ? 'pos' : amt < 0 ? '' : 'muted';
  const amtTxt = t.type === 'transfer' && !ctxAccount ? money(a) : signed(amt);
  const endSub = runBal != null ? `Saldo ${money(runBal)}` : (t.type === 'transfer' ? '' : esc(accName(t.account_id)));
  return `<button class="row" data-edit-tx="${t.id}">
    <span class="ico" style="--c:${esc(color)}">${esc(icon)}</span>
    <span class="row-main"><span class="row-title">${esc(title)}</span><span class="row-sub">${esc(sub)}</span></span>
    <span class="row-end"><span class="amt ${cls}">${amtTxt}</span><small>${endSub}</small></span>
  </button>`;
}

/** Regla del mes: gasto vs presupuesto con marca diaria y marca de "hoy". */
function ruler(spent, budget, ym) {
  const days = C.daysInMonth(ym);
  const today = C.todayISO();
  const pct = budget > 0 ? Math.min(100, (spent / budget) * 100) : 0;
  const st = budget > 0 ? (spent > budget ? 'over' : pct >= settings().budget_warn_pct ? 'warn' : 'ok') : 'ok';
  let todayMark = '';
  if (today.slice(0, 7) === ym) {
    const d = Number(today.slice(8, 10));
    const pos = ((d - 0.5) / days) * 100;
    todayMark = `<span class="ruler-today" style="left:${pos}%"><span>Hoy, día ${d}</span></span>`;
  }
  return `<div class="ruler" data-s="${st}" role="img" aria-label="Gastado ${Math.round(pct)}% del presupuesto">
    <div class="ruler-track" style="--days:${days}"><div class="ruler-fill" style="width:${pct}%"></div></div>
    ${todayMark}
    <div class="ruler-ends"><span>1</span><span>${days}</span></div>
  </div>`;
}

/* ---------------------------------------------------------------------
   Pantalla: Inicio
   --------------------------------------------------------------------- */
function inicio() {
  const txs = S.rows('transactions');
  const cats = S.allRows('categories');
  const sum = C.monthSummary(txs, cats, ui.month);
  const bud = C.budgetStatus(S.rows('budgets'), txs, cats, ui.month, settings().budget_warn_pct);
  const isCurrent = ui.month === C.todayISO().slice(0, 7);
  const left = bud.totalBudget - bud.totalSpent;

  // Encabezado y número principal
  let hero = `<div class="hero">
    <p class="hero-label">Gastado en ${esc(monthName(ui.month))}</p>
    <p class="hero-amount">${money(sum.netExpense)}</p>`;
  if (bud.totalBudget > 0) {
    hero += `<p class="hero-sub">${left >= 0
      ? `Te quedan <b>${money(left)}</b> de ${money(bud.totalBudget)} presupuestado`
      : `Te pasaste <b class="neg">${money(-left)}</b> de ${money(bud.totalBudget)} presupuestado`}</p>
      ${ruler(bud.totalSpent, bud.totalBudget, ui.month)}`;
  } else {
    hero += `<p class="hero-sub muted">Este mes no tiene presupuesto. <a href="#/presupuesto">Definir presupuesto</a></p><div style="height:18px"></div>`;
  }
  hero += `<div class="stats">
      <div class="stat"><span>Ingresos</span><strong class="pos">${money(sum.income)}</strong></div>
      <div class="stat"><span>Ingresos − gastos</span><strong class="${sum.balance < 0 ? 'neg' : ''}">${signed(sum.balance)}</strong></div>
    </div></div>`;

  // Avisos
  const alerts = [];
  const over = bud.rows.filter((r) => r.status === 'over');
  const warn = bud.rows.filter((r) => r.status === 'warn');
  if (over.length) alerts.push(`<button class="alert" data-s="over" data-go="#/presupuesto">🔴 <span><b>${over.map((r) => esc(r.category.name)).join(', ')}</b> ${over.length > 1 ? 'superaron' : 'superó'} el presupuesto.</span></button>`);
  if (warn.length) alerts.push(`<button class="alert" data-go="#/presupuesto">🟡 <span><b>${warn.map((r) => esc(r.category.name)).join(', ')}</b> ${warn.length > 1 ? 'están' : 'está'} cerca del límite.</span></button>`);
  let rems = [];
  if (isCurrent) {
    rems = C.reminderStatus(S.rows('reminders'), txs, cats, ui.month, C.todayISO());
    const overdue = rems.filter((r) => r.status === 'overdue').length;
    const soon = rems.filter((r) => r.status === 'soon').length;
    if (overdue) alerts.push(`<button class="alert" data-s="over" data-go="#/recordatorios">⏰ <span><b>${overdue}</b> ${overdue > 1 ? 'pagos vencidos' : 'pago vencido'} sin registrar.</span></button>`);
    if (soon) alerts.push(`<button class="alert" data-go="#/recordatorios">⏰ <span><b>${soon}</b> ${soon > 1 ? 'pagos vencen' : 'pago vence'} pronto.</span></button>`);
    const lastBk = lsGet('lastBackup');
    if (!lastBk || C.diffDays(lastBk, C.todayISO()) > 30) alerts.push(`<button class="alert" data-s="info" data-go="#/ajustes">💾 <span>Descarga tu respaldo mensual.</span></button>`);
  }
  if (S.state.sync.failed.length) alerts.push(`<button class="alert" data-s="over" data-go="#/ajustes">⚠️ <span>${S.state.sync.failed.length} cambios no se pudieron subir.</span></button>`);

  // Presupuestos (los más avanzados primero)
  const budRows = bud.rows.filter((r) => r.budgetCents > 0).slice(0, 6).map(budgetRow).join('');
  // Cuentas
  const bal = balancesNow();
  const accHtml = accountGroups(bal, true);
  // Próximos pagos (sin pagar)
  const remHtml = rems.filter((r) => r.status !== 'paid').slice(0, 4).map(reminderRow).join('');
  // Últimos movimientos
  const recent = txs.filter((t) => C.monthOf(t.date) === ui.month)
    .sort((a, b) => b.date.localeCompare(a.date) || (b.created_at || '').localeCompare(a.created_at || '')).slice(0, 6);

  return `<div class="topbar">${monthSwitch()}${syncBadge()}</div>
  <div class="cols">
    <div>
      ${hero}
      ${alerts.length ? `<div class="alerts">${alerts.join('')}</div>` : ''}
      <section class="section">
        <div class="section-head"><h2>Presupuestos</h2><a href="#/presupuesto">Ver todos</a></div>
        <div class="sheetlist">${budRows || '<p class="empty">Sin presupuesto para este mes.</p>'}</div>
      </section>
    </div>
    <div>
      <section class="section">
        <div class="section-head"><h2>Cuentas</h2><a href="#/cuentas">Administrar</a></div>
        ${accHtml}
      </section>
      ${remHtml ? `<section class="section"><div class="section-head"><h2>Próximos pagos</h2><a href="#/recordatorios">Ver todos</a></div><div class="sheetlist">${remHtml}</div></section>` : ''}
      <section class="section">
        <div class="section-head"><h2>Últimos movimientos</h2><a href="#/movimientos">Ver todos</a></div>
        <div class="sheetlist">${recent.map((t) => txRow(t)).join('') || '<p class="empty">Aún no hay movimientos este mes. Usa el botón + para registrar el primero.</p>'}</div>
      </section>
    </div>
  </div>`;
}

function budgetRow(r) {
  const pct = r.budgetCents > 0 ? Math.min(100, (r.spent / r.budgetCents) * 100) : 0;
  let pace = '';
  if (ui.month === C.todayISO().slice(0, 7)) {
    const d = Number(C.todayISO().slice(8, 10));
    pace = `<b style="left:${(d / C.daysInMonth(ui.month)) * 100}%"></b>`;
  }
  const c = r.category;
  return `<button class="row bud" data-s="${r.status}" data-edit-budget="${c.id}">
    <span class="bud-top">
      <span class="ico" style="--c:${esc(c.color)}">${esc(c.icon || '•')}</span>
      <span class="row-main"><span class="row-title">${esc(c.name)}</span>
        <span class="row-sub">${r.spent > r.budgetCents ? `Excedido por ${money(r.spent - r.budgetCents)}` : `Quedan ${money(r.budgetCents - r.spent)}`}</span></span>
      <span class="row-end"><span class="amt">${money(r.spent)}</span><small>de ${money(r.budgetCents)}</small></span>
    </span>
    <span class="bud-bar"><i style="width:${pct}%"></i>${pace}</span>
  </button>`;
}

function accountGroups(bal, summaryOnly) {
  let html = '';
  for (const g of GROUPS) {
    const list = accounts({ archived: !summaryOnly && ui.showArchived })
      // En Inicio se ocultan los saldos en $0, salvo efectivo y bancos (siempre visibles).
      .filter((a) => g.kinds.includes(a.kind) && (!summaryOnly ||
        (a.show_in_summary && (bal.get(a.id)?.display !== 0 || ['cash', 'bank'].includes(a.kind)))));
    if (!list.length) continue;
    // Los apartados se muestran debajo de su cuenta principal.
    const ordered = [];
    for (const a of list.filter((x) => !x.parent_id || !list.some((p) => p.id === x.parent_id))) {
      ordered.push(a);
      ordered.push(...list.filter((x) => x.parent_id === a.id));
    }
    const total = list.reduce((s, a) => s + (bal.get(a.id)?.display || 0), 0);
    html += `<div class="sheetlist" style="margin-bottom:10px"><div class="group-head"><span>${g.name}</span><span>${money(total)}</span></div>
      ${ordered.map((a) => `<a class="row" href="#/cuenta/${a.id}" ${a.parent_id ? 'style="padding-left:30px"' : ''}>
        <span class="swatch" style="--c:${esc(a.color)}"></span>
        <span class="row-main"><span class="row-title">${esc(a.name)}${a.archived ? ' <span class="pill">Archivada</span>' : ''}</span>
          <span class="row-sub">${esc(a.parent_id ? 'Apartado' : KIND_LABEL[a.kind])}${a.institution ? ` · ${esc(a.institution)}` : ''}</span></span>
        <span class="row-end"><span class="amt">${money(bal.get(a.id)?.display || 0)}</span></span>
      </a>`).join('')}</div>`;
  }
  return html || '<div class="sheetlist"><p class="empty">Sin cuentas. Crea la primera en Más › Cuentas.</p></div>';
}

function reminderRow(r) {
  const label = { paid: 'Pagado', overdue: `Venció hace ${-r.days} d`, soon: r.days === 0 ? 'Vence hoy' : `En ${r.days} d`, scheduled: shortDate(r.due) }[r.status];
  return `<div class="row">
    <span class="ico">⏰</span>
    <span class="row-main"><span class="row-title">${esc(r.reminder.name)}</span>
      <span class="row-sub">Día ${r.reminder.due_day}${r.reminder.amount ? ` · ${money(C.toCents(r.reminder.amount))}` : ''}</span></span>
    <span class="row-end"><span class="pill" data-s="${r.status}">${esc(label)}</span>
      ${r.status !== 'paid' ? `<br><button class="link-btn" data-pay-reminder="${r.reminder.id}">Registrar</button>` : ''}</span>
  </div>`;
}

/* ---------------------------------------------------------------------
   Pantalla: Movimientos
   --------------------------------------------------------------------- */
function filteredTxs() {
  const f = ui.filters;
  const q = f.q.trim().toLowerCase();
  const { mainOf } = catIdx();
  return S.rows('transactions').filter((t) => {
    if (C.monthOf(t.date) !== ui.month) return false;
    if (f.type !== 'all') {
      if (f.type === 'expense' && !(t.type === 'expense' || t.type === 'refund')) return false;
      if (f.type === 'income' && t.type !== 'income') return false;
      if (f.type === 'transfer' && !(t.type === 'transfer' || t.type === 'adjustment')) return false;
    }
    if (f.account && t.account_id !== f.account && t.to_account_id !== f.account) return false;
    if (f.category && t.category_id !== f.category && mainOf(t.category_id)?.id !== f.category) return false;
    if (q) {
      const hay = [t.payee, t.note, catPath(t.category_id), accName(t.account_id), t.to_account_id && accName(t.to_account_id), String(t.amount)]
        .join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  }).sort((a, b) => b.date.localeCompare(a.date) || (b.created_at || '').localeCompare(a.created_at || ''));
}

function movimientos() {
  const list = filteredTxs();
  let exp = 0, inc = 0;
  for (const t of list) {
    const a = C.toCents(t.amount);
    if (t.type === 'expense') exp += a; else if (t.type === 'refund') exp -= a; else if (t.type === 'income') inc += a;
  }
  const byDay = new Map();
  for (const t of list) { if (!byDay.has(t.date)) byDay.set(t.date, []); byDay.get(t.date).push(t); }
  const days = [...byDay].map(([d, ts]) => {
    const net = ts.reduce((s, t) => s + (t.type === 'expense' ? -C.toCents(t.amount) : t.type === 'refund' ? C.toCents(t.amount) : 0), 0);
    return `<div class="day-head"><b>${esc(dayLabel(d))}</b><span>${net ? signed(net) : ''}</span></div>
      <div class="sheetlist">${ts.map((t) => txRow(t)).join('')}</div>`;
  }).join('');

  const chip = (v, l) => `<button class="chip" data-filter-type="${v}" aria-pressed="${ui.filters.type === v}">${l}</button>`;
  const accOpts = accounts({ archived: true }).map((a) => `<option value="${a.id}" ${ui.filters.account === a.id ? 'selected' : ''}>${esc(a.name)}</option>`).join('');
  const catOpts = ['expense', 'income'].map((k) => `<optgroup label="${k === 'expense' ? 'Gastos' : 'Ingresos'}">${mainCats(k, { archived: true }).map((c) =>
    `<option value="${c.id}" ${ui.filters.category === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</optgroup>`).join('');

  return `<div class="topbar">${monthSwitch()}${syncBadge()}</div>
    <input id="q" class="search" type="search" placeholder="Buscar comercio, nota, categoría o monto" value="${esc(ui.filters.q)}" aria-label="Buscar movimientos">
    <div class="chips" style="margin-top:10px">${chip('all', 'Todos')}${chip('expense', 'Gastos')}${chip('income', 'Ingresos')}${chip('transfer', 'Transferencias')}</div>
    <div class="filters">
      <select id="f-account" aria-label="Cuenta"><option value="">Todas las cuentas</option>${accOpts}</select>
      <select id="f-category" aria-label="Categoría"><option value="">Todas las categorías</option>${catOpts}</select>
    </div>
    <div class="totals"><span><b>${list.length}</b> movimientos</span><span>Gastos <b>${money(exp)}</b></span><span>Ingresos <b class="pos">${money(inc)}</b></span></div>
    ${days || '<div class="sheetlist" style="margin-top:16px"><p class="empty">No hay movimientos con estos filtros.</p></div>'}`;
}

/* ---------------------------------------------------------------------
   Pantalla: Presupuesto
   --------------------------------------------------------------------- */
function presupuesto() {
  const txs = S.rows('transactions');
  const cats = S.allRows('categories');
  const bud = C.budgetStatus(S.rows('budgets'), txs, cats, ui.month, settings().budget_warn_pct);
  const sum = C.monthSummary(txs, cats, ui.month);
  const byCat = new Map(bud.rows.map((r) => [r.category.id, r]));
  const budgetable = mainCats('expense').filter((c) => c.in_budget);
  const rowsHtml = budgetable.map((c) => {
    const r = byCat.get(c.id) || { category: c, budgetCents: 0, spent: sum.byMain.get(c.id) || 0, status: 'ok' };
    if (r.budgetCents === 0) {
      return `<button class="row" data-edit-budget="${c.id}">
        <span class="ico" style="--c:${esc(c.color)}">${esc(c.icon || '•')}</span>
        <span class="row-main"><span class="row-title">${esc(c.name)}</span><span class="row-sub">Sin presupuesto · gastado ${money(r.spent)}</span></span>
        <span class="row-end"><span class="link-btn">Definir</span></span></button>`;
    }
    return budgetRow(r);
  }).join('');
  // Gastos en categorías que no llevan presupuesto
  const outside = mainCats('expense', { archived: true }).filter((c) => !budgetable.includes(c) && (sum.byMain.get(c.id) || 0) !== 0);
  const prev = lastBudgetMonth();
  const prevCount = prev ? 1 : 0;

  return `<div class="topbar">${monthSwitch()}${syncBadge()}</div>
    <div class="hero">
      <p class="hero-label">Presupuesto de ${esc(monthName(ui.month))}</p>
      <p class="hero-amount">${money(bud.totalBudget)}</p>
      <p class="hero-sub">Gastado ${money(bud.totalSpent)}${bud.totalBudget ? ` · ${bud.totalBudget - bud.totalSpent >= 0 ? `quedan ${money(bud.totalBudget - bud.totalSpent)}` : `<span class="neg">excedido ${money(bud.totalSpent - bud.totalBudget)}</span>`}` : ''}</p>
      ${bud.totalBudget ? ruler(bud.totalSpent, bud.totalBudget, ui.month) : ''}
    </div>
    ${prevCount ? `<div class="btn-row" style="margin:6px 0 4px"><button class="btn small" data-action="copy-budget">Copiar montos de ${esc(monthName(prev))}</button></div>` : ''}
    <section class="section"><div class="section-head"><h2>Por categoría</h2><span class="small muted">Toca para editar</span></div>
      <div class="sheetlist">${rowsHtml || '<p class="empty">Ninguna categoría lleva presupuesto. Actívalo en Más › Categorías.</p>'}</div></section>
    ${outside.length ? `<section class="section"><div class="section-head"><h2>Fuera de presupuesto</h2><span class="small muted">${money(bud.outside)}</span></div>
      <div class="sheetlist">${outside.map((c) => `<div class="row"><span class="ico" style="--c:${esc(c.color)}">${esc(c.icon || '•')}</span>
        <span class="row-main"><span class="row-title">${esc(c.name)}</span></span><span class="row-end"><span class="amt">${money(sum.byMain.get(c.id))}</span></span></div>`).join('')}</div></section>` : ''}`;
}

/* ---------------------------------------------------------------------
   Pantalla: Más
   --------------------------------------------------------------------- */
function mas() {
  const link = (href, icon, title, sub) => `<a class="row" href="${href}"><span class="ico">${icon}</span>
    <span class="row-main"><span class="row-title">${title}</span><span class="row-sub">${sub}</span></span>
    <svg viewBox="0 0 24 24" class="muted"><path d="m9 6 6 6-6 6"/></svg></a>`;
  return `<div class="topbar"><h1>Más</h1>${syncBadge()}</div>
    <div class="sheetlist">
      ${link('#/cuentas', '🏦', 'Cuentas', 'Crear, editar, archivar y ajustar saldos')}
      ${link('#/categorias', '🗂️', 'Categorías', 'Gastos e ingresos, subcategorías y presupuesto')}
      ${link('#/favoritos', '⭐', 'Favoritos', 'Movimientos frecuentes en dos toques')}
      ${link('#/recordatorios', '⏰', 'Recordatorios de pago', 'Pagos mensuales y su estado')}
      ${link('#/ajustes', '⚙️', 'Sincronización y respaldo', 'Estado, exportar datos y alertas')}
    </div>
    ${installPrompt ? `<button class="btn primary block" style="margin-top:16px" data-action="install">Instalar FinControl en este dispositivo</button>` : ''}
    <section class="section">
      <p class="small muted">Sesión iniciada como ${esc(S.state.user?.email || '')}</p>
      <button class="btn block" style="margin-top:10px" data-action="logout">Cerrar sesión</button>
    </section>`;
}

/* ---------------------------------------------------------------------
   Pantalla: Cuentas y detalle de cuenta
   --------------------------------------------------------------------- */
function cuentas() {
  const bal = balancesNow();
  let net = 0;
  for (const a of accounts()) net += bal.get(a.id)?.value || 0;
  return `${backBar('Cuentas', '#/mas', `<button class="btn small" data-action="new-account">Nueva</button>`)}
    <div class="stats" style="margin-bottom:16px">
      <div class="stat"><span>Patrimonio neto</span><strong class="${net < 0 ? 'neg' : ''}">${money(net)}</strong></div>
      <div class="stat"><span>Cuentas activas</span><strong>${accounts().length}</strong></div>
    </div>
    ${accountGroups(bal, false)}
    <label class="check"><input type="checkbox" data-action="toggle-archived" ${ui.showArchived ? 'checked' : ''}> Mostrar cuentas archivadas</label>`;
}

function cuenta(id) {
  const a = S.get('accounts', id);
  if (!a || a.deleted_at) return `${backBar('Cuenta', '#/cuentas')}<p class="empty">Esta cuenta no existe.</p>`;
  const bal = balancesNow().get(id)?.display || 0;
  // Movimientos de la cuenta con saldo corrido (orden cronológico)
  const txs = S.rows('transactions').filter((t) => t.account_id === id || t.to_account_id === id)
    .sort((x, y) => x.date.localeCompare(y.date) || (x.created_at || '').localeCompare(y.created_at || ''));
  const liab = C.isLiability(a.kind);
  let run = C.toCents(a.opening_balance);
  const withBal = txs.map((t) => {
    for (const [acc, d] of C.txEffects(t)) if (acc === id) run += d;
    return { t, bal: liab ? -run : run };
  }).reverse();
  const shown = withBal.slice(0, ui.accountLimit);
  return `${backBar(a.name, '#/cuentas', `<button class="btn small" data-edit-account="${id}">Editar</button>`)}
    <div class="hero">
      <p class="hero-label">${esc(KIND_LABEL[a.kind])}${liab ? ' · saldo adeudado' : ''}${a.archived ? ' · archivada' : ''}</p>
      <p class="hero-amount">${money(bal)}</p>
      <p class="hero-sub muted">Saldo inicial ${money(liab ? -C.toCents(a.opening_balance) : C.toCents(a.opening_balance))} al ${esc(shortDate(a.opening_date))}</p>
    </div>
    <div class="btn-row" style="margin-top:14px">
      <button class="btn small" data-action="new-tx" data-account="${id}">Registrar movimiento</button>
      <button class="btn small" data-adjust="${id}">Ajustar saldo</button>
    </div>
    <section class="section"><div class="section-head"><h2>Movimientos</h2><span class="small muted">${txs.length}</span></div>
      <div class="sheetlist">${shown.map(({ t, bal: b }) => txRow(t, id, b).replace('<span class="row-sub">', `<span class="row-sub">${esc(shortDate(t.date))} · `)).join('') || '<p class="empty">Sin movimientos.</p>'}</div>
      ${withBal.length > shown.length ? `<button class="btn block" style="margin-top:10px" data-action="more-account">Mostrar más</button>` : ''}
    </section>`;
}

/* ---------------------------------------------------------------------
   Pantalla: Categorías
   --------------------------------------------------------------------- */
function categorias() {
  const k = ui.catTab;
  const mains = mainCats(k, { archived: ui.showArchived });
  const body = mains.map((c) => `<div>
      <button class="row" data-edit-cat="${c.id}">
        <span class="ico" style="--c:${esc(c.color)}">${esc(c.icon || '•')}</span>
        <span class="row-main"><span class="row-title">${esc(c.name)}${c.archived ? ' <span class="pill">Archivada</span>' : ''}</span>
          <span class="row-sub">${k === 'expense' ? (c.in_budget ? 'Con presupuesto' : 'Sin presupuesto') : 'Ingreso'}</span></span>
      </button>
      <div class="chips" style="padding:0 14px 12px">
        ${subCats(c.id, { archived: ui.showArchived }).map((s) => `<button class="chip" data-edit-cat="${s.id}" ${s.archived ? 'style="opacity:.5"' : ''}>${esc(s.name)}</button>`).join('')}
        <button class="chip add" data-new-sub="${c.id}">+ Subcategoría</button>
      </div></div>`).join('');
  return `${backBar('Categorías', '#/mas', `<button class="btn small" data-action="new-cat">Nueva</button>`)}
    <div class="seg" style="grid-template-columns:1fr 1fr;margin-bottom:14px">
      <button data-cat-tab="expense" aria-pressed="${k === 'expense'}">Gastos</button>
      <button data-cat-tab="income" aria-pressed="${k === 'income'}">Ingresos</button>
    </div>
    <div class="sheetlist">${body || '<p class="empty">Sin categorías.</p>'}</div>
    <label class="check"><input type="checkbox" data-action="toggle-archived" ${ui.showArchived ? 'checked' : ''}> Mostrar archivadas</label>`;
}

/* ---------------------------------------------------------------------
   Pantalla: Favoritos
   --------------------------------------------------------------------- */
function favoritos() {
  const list = S.rows('templates').sort(bySort);
  return `${backBar('Favoritos', '#/mas', `<button class="btn small" data-action="new-template">Nuevo</button>`)}
    <p class="small muted" style="margin-bottom:12px">Aparecen arriba del formulario al tocar +. Un favorito con monto se registra en dos toques.</p>
    <div class="sheetlist">${list.map((t) => `<button class="row" data-edit-template="${t.id}">
      <span class="ico">${esc(t.emoji || '⭐')}</span>
      <span class="row-main"><span class="row-title">${esc(t.name)}</span>
        <span class="row-sub">${esc(TYPE_LABEL[t.type])}${t.category_id ? ` · ${esc(catPath(t.category_id))}` : ''}${t.account_id ? ` · ${esc(accName(t.account_id))}` : ''}</span></span>
      <span class="row-end"><span class="amt">${t.default_amount ? money(C.toCents(t.default_amount)) : ''}</span></span>
    </button>`).join('') || '<p class="empty">Sin favoritos.</p>'}</div>`;
}

/* ---------------------------------------------------------------------
   Pantalla: Recordatorios
   --------------------------------------------------------------------- */
function recordatorios() {
  const st = C.reminderStatus(S.rows('reminders'), S.rows('transactions'), S.allRows('categories'), ui.month, C.todayISO());
  return `${backBar('Recordatorios de pago', '#/mas', `<button class="btn small" data-action="new-reminder">Nuevo</button>`)}
    <div class="topbar">${monthSwitch()}</div>
    <p class="small muted" style="margin-bottom:12px">Un pago se marca como hecho cuando registras el gasto de su categoría, o la transferencia a su cuenta, cerca de la fecha.</p>
    <div class="sheetlist">${st.map((r) => reminderRow(r).replace('<div class="row">', `<div class="row" data-edit-reminder="${r.reminder.id}" role="button" tabindex="0">`)).join('') || '<p class="empty">Sin recordatorios.</p>'}</div>`;
}

/* ---------------------------------------------------------------------
   Pantalla: Sincronización y respaldo
   --------------------------------------------------------------------- */
function ajustes() {
  const s = S.state.sync;
  const failed = s.failed.map((f) => `<div class="row"><span class="row-main"><span class="row-title">${esc(f.table)}</span><span class="row-sub">${esc(f.message)}</span></span>
    <button class="btn small" data-discard="${esc(f.table)}|${esc(f.key)}">Descartar</button></div>`).join('');
  return `${backBar('Sincronización y respaldo')}
    <div class="sheetlist">
      <div class="row"><span class="row-main"><span class="row-title">Conexión</span></span><span>${s.online ? 'En línea' : 'Sin conexión'}</span></div>
      <div class="row"><span class="row-main"><span class="row-title">Cambios por subir</span></span><span>${s.pending}</span></div>
      <div class="row"><span class="row-main"><span class="row-title">Última sincronización</span></span><span>${s.lastSync ? new Date(s.lastSync).toLocaleString('es-EC', { dateStyle: 'short', timeStyle: 'short' }) : 'Nunca'}</span></div>
      ${s.error ? `<div class="row"><span class="row-main"><span class="row-title neg">Error</span><span class="row-sub">${esc(s.error)}</span></span></div>` : ''}
    </div>
    <div class="btn-row" style="margin-top:12px">
      <button class="btn small" data-action="sync-now">Sincronizar ahora</button>
      <button class="btn small" data-action="sync-full">Descargar todo de nuevo</button>
    </div>
    ${failed ? `<section class="section"><div class="section-head"><h2>Cambios rechazados</h2><button class="link-btn" data-action="retry-failed">Reintentar</button></div><div class="sheetlist">${failed}</div></section>` : ''}
    <section class="section"><div class="section-head"><h2>Respaldo</h2></div>
      <p class="small muted" style="margin-bottom:10px">El plan gratuito de Supabase no guarda copias automáticas. Descarga un respaldo cada mes.${lsGet('lastBackup') ? ` Último: ${esc(shortDate(lsGet('lastBackup')))}.` : ''}</p>
      <div class="btn-row">
        <button class="btn small" data-action="export-json">Respaldo completo (.json)</button>
        <button class="btn small" data-action="export-csv">Movimientos (.csv)</button>
      </div>
    </section>
    <section class="section"><div class="section-head"><h2>Alertas de presupuesto</h2></div>
      <form id="warn-form" class="field-row" style="align-items:end">
        <label class="field"><span>Avisar al llegar al (%)</span><input name="pct" type="number" min="1" max="100" value="${settings().budget_warn_pct}" inputmode="numeric"></label>
        <button class="btn" type="submit">Guardar</button>
      </form>
    </section>`;
}

/* ---------------------------------------------------------------------
   Hoja inferior (dialog)
   --------------------------------------------------------------------- */
const sheet = $('#sheet');
function openSheet(title, html, onMount) {
  $('#sheet-title').textContent = title;
  $('#sheet-body').innerHTML = html;
  if (!sheet.open) sheet.showModal();
  $('#sheet-body').scrollTop = 0;
  onMount?.($('#sheet-body'));
}
function closeSheet() { if (sheet.open) sheet.close(); }
sheet.addEventListener('click', (e) => { if (e.target === sheet) closeSheet(); });   // tocar fuera cierra

/* ---------------------------------------------------------------------
   Formulario de movimiento (registro en pocos toques)
   --------------------------------------------------------------------- */
/** Categorías principales ordenadas por uso en los últimos 90 días. */
function catsByUse(kind) {
  const since = C.addDays(C.todayISO(), -90);
  const { mainOf } = catIdx();
  const count = new Map();
  for (const t of S.rows('transactions')) {
    if (t.date < since || !t.category_id) continue;
    const m = mainOf(t.category_id);
    if (m) count.set(m.id, (count.get(m.id) || 0) + 1);
  }
  return mainCats(kind).sort((a, b) => (count.get(b.id) || 0) - (count.get(a.id) || 0) || bySort(a, b));
}
/** Cuentas ordenadas por uso reciente para el tipo de movimiento. */
function accountsByUse(type) {
  const since = C.addDays(C.todayISO(), -60);
  const count = new Map();
  for (const t of S.rows('transactions')) {
    if (t.date < since || t.type !== type) continue;
    count.set(t.account_id, (count.get(t.account_id) || 0) + 1);
  }
  return accounts().sort((a, b) => (count.get(b.id) || 0) - (count.get(a.id) || 0) || bySort(a, b));
}

function openTxForm(opts = {}) {
  const existing = opts.id ? S.get('transactions', opts.id) : null;
  const { byId } = catIdx();
  const f = existing ? { ...existing } : {
    type: opts.type || 'expense', amount: opts.amount ?? '', date: C.todayISO(), account_id: opts.account_id || null,
    to_account_id: opts.to_account_id || null, category_id: opts.category_id || null, payee: opts.payee || '', note: '',
  };
  if (!existing && opts.template) applyTemplate(f, opts.template);
  if (!f.account_id) f.account_id = lsGet(`lastAccount:${f.type}`) && S.get('accounts', lsGet(`lastAccount:${f.type}`)) ? lsGet(`lastAccount:${f.type}`) : accountsByUse(f.type)[0]?.id;
  // Categoría seleccionada se maneja como principal + subcategoría
  const initCat = byId.get(f.category_id);
  let mainId = initCat ? (initCat.parent_id || initCat.id) : null;
  let subId = initCat?.parent_id ? initCat.id : null;

  const draw = () => {
    const type = f.type;
    const catKind = type === 'income' ? 'income' : 'expense';
    const needsCat = ['expense', 'income', 'refund'].includes(type);
    const isAdj = type === 'adjustment';
    const tpls = !existing ? S.rows('templates').sort(bySort) : [];
    const accList = accountsByUse(type === 'refund' ? 'refund' : type);
    if (f.account_id && !accList.some((a) => a.id === f.account_id)) { const a = S.get('accounts', f.account_id); if (a) accList.unshift(a); }
    const accChips = (field, exclude) => accList.filter((a) => a.id !== exclude).map((a) =>
      `<button type="button" class="chip" data-set="${field}" data-val="${a.id}" aria-pressed="${f[field] === a.id}">${esc(a.name)}</button>`).join('');
    const payees = [...new Set(S.rows('transactions').filter((t) => t.payee).map((t) => t.payee))].sort((a, b) => a.localeCompare(b, 'es'));
    const today = C.todayISO(), yday = C.addDays(today, -1);

    return `<form id="txf" novalidate>
      ${isAdj ? `<p class="muted">Ajuste de saldo de ${esc(accName(f.account_id))}. Un monto positivo aumenta el valor de la cuenta.</p>` : `
      <div class="seg" role="group" aria-label="Tipo de movimiento">
        ${['expense', 'income', 'transfer', 'refund'].map((t) => `<button type="button" data-type="${t}" aria-pressed="${type === t}">${TYPE_LABEL[t]}</button>`).join('')}
      </div>`}
      ${tpls.length ? `<span class="label">Favoritos</span><div class="chips">${tpls.map((t) =>
        `<button type="button" class="chip" data-tpl="${t.id}">${esc(t.emoji || '⭐')} ${esc(t.name)}</button>`).join('')}</div>` : ''}
      <label class="amount-in"><span>$</span>
        <input id="amount" name="amount" inputmode="decimal" autocomplete="off" placeholder="0,00" value="${f.amount !== '' && f.amount != null ? esc(String(f.amount).replace('.', ',')) : ''}" aria-label="Monto">
      </label>
      ${needsCat ? `<span class="label">${type === 'refund' ? 'Categoría del gasto que se reembolsa' : 'Categoría'}</span>
        <div class="cat-grid">${catsByUse(catKind).map((c) => `<button type="button" class="cat-tile" style="--c:${esc(c.color)}" data-main="${c.id}" aria-pressed="${mainId === c.id}"><em>${esc(c.icon || '•')}</em>${esc(c.name)}</button>`).join('')}</div>
        ${mainId && subCats(mainId).length ? `<span class="label">Subcategoría (opcional)</span><div class="chips">${subCats(mainId).map((s) =>
          `<button type="button" class="chip" data-sub="${s.id}" aria-pressed="${subId === s.id}">${esc(s.name)}</button>`).join('')}</div>` : ''}` : ''}
      <span class="label">${type === 'expense' ? 'Pagado con' : type === 'transfer' ? 'Desde' : isAdj ? 'Cuenta' : 'Entra a'}</span>
      <div class="chips">${accChips('account_id')}</div>
      ${type === 'transfer' ? `<span class="label">Hacia</span><div class="chips">${accChips('to_account_id', f.account_id)}</div>` : ''}
      <span class="label">Fecha</span>
      <div class="chips">
        <button type="button" class="chip" data-date="${today}" aria-pressed="${f.date === today}">Hoy</button>
        <button type="button" class="chip" data-date="${yday}" aria-pressed="${f.date === yday}">Ayer</button>
        <input type="date" id="date" class="chip" value="${f.date}" max="${C.addDays(today, 366)}" aria-label="Otra fecha">
      </div>
      ${type !== 'transfer' && !isAdj ? `<label class="field" style="margin-top:14px"><span>Comercio o persona (opcional)</span>
        <input id="payee" list="payees" value="${esc(f.payee || '')}" autocomplete="off"><datalist id="payees">${payees.map((p) => `<option value="${esc(p)}">`).join('')}</datalist></label>` : ''}
      <label class="field" style="margin-top:12px"><span>Nota (opcional)</span><input id="note" value="${esc(f.note || '')}" autocomplete="off"></label>
      <p class="form-error" id="tx-error" role="alert"></p>
      <div class="sheet-actions">
        <button class="btn primary block" type="submit">${existing ? 'Guardar cambios' : `Guardar ${TYPE_LABEL[type].toLowerCase()}`}</button>
        <div class="btn-row">
          ${existing ? `<button type="button" class="btn danger" data-action="delete-tx">Eliminar</button>` : ''}
          ${!isAdj ? `<button type="button" class="btn" data-action="save-as-template">Guardar como favorito</button>` : ''}
        </div>
      </div>
    </form>`;
  };

  // Lee los campos de texto antes de redibujar, para no perder lo escrito.
  const readInputs = (root) => {
    const amt = $('#amount', root); if (amt) f.amount = amt.value;
    const p = $('#payee', root); if (p) f.payee = p.value;
    const n = $('#note', root); if (n) f.note = n.value;
    const d = $('#date', root); if (d && d.value) f.date = d.value;
  };
  // read=false cuando los valores ya se cambiaron por código (p. ej. al aplicar un favorito),
  // para no sobrescribirlos con lo que tenían los campos antes.
  const redraw = (root, read = true) => {
    if (read) readInputs(root);
    const st = root.scrollTop;
    root.innerHTML = draw();
    root.scrollTop = st;
  };

  openSheet(existing ? `Editar ${TYPE_LABEL[f.type].toLowerCase()}` : 'Registrar', draw(), (root) => {
    if (!existing && !f.amount) setTimeout(() => $('#amount', root)?.focus(), 60);
    root.onclick = (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.type) {
        readInputs(root);
        f.type = b.dataset.type;
        const kindNow = f.type === 'income' ? 'income' : 'expense';
        if (mainId && byId.get(mainId)?.kind !== kindNow) { mainId = null; subId = null; }
        if (f.type !== 'transfer') f.to_account_id = null;
        redraw(root);
      } else if (b.dataset.main) { mainId = mainId === b.dataset.main ? null : b.dataset.main; subId = null; redraw(root); }
      else if (b.dataset.sub) { subId = subId === b.dataset.sub ? null : b.dataset.sub; redraw(root); }
      else if (b.dataset.set) { f[b.dataset.set] = b.dataset.val; if (f.to_account_id === f.account_id) f.to_account_id = null; redraw(root); }
      else if (b.dataset.date) { f.date = b.dataset.date; redraw(root); }
      else if (b.dataset.tpl) {
        readInputs(root);
        applyTemplate(f, S.get('templates', b.dataset.tpl));
        const c = byId.get(f.category_id); mainId = c ? (c.parent_id || c.id) : null; subId = c?.parent_id ? c.id : null;
        redraw(root, false);
        // Si el favorito trae monto, el siguiente toque es "Guardar".
        (f.amount ? $('#txf button[type=submit]', root) : $('#amount', root))?.focus();
      } else if (b.dataset.action === 'delete-tx') {
        if (!confirm('¿Eliminar este movimiento?')) return;
        S.remove('transactions', existing.id).then(() => { closeSheet(); toast('Movimiento eliminado', () => S.save('transactions', { id: existing.id, deleted_at: null })); });
      } else if (b.dataset.action === 'save-as-template') {
        readInputs(root);
        const name = prompt('Nombre del favorito', f.payee || byId.get(subId || mainId)?.name || '');
        if (!name) return;
        const amount = parseAmount(f.amount);
        S.save('templates', {
          name, emoji: byId.get(mainId)?.icon || '⭐', type: f.type, account_id: f.account_id || null,
          to_account_id: f.type === 'transfer' ? f.to_account_id : null, category_id: subId || mainId || null,
          payee: f.payee || null, default_amount: amount > 0 ? amount : null, sort_order: S.rows('templates').length,
        }).then(() => toast('Favorito guardado'));
      }
    };
    root.onchange = (e) => {
      if (e.target.id === 'date') { f.date = e.target.value; redraw(root); }
      if (e.target.id === 'payee' && !mainId && f.type === 'expense') {
        // Autocompletar categoría con la del último movimiento de ese comercio.
        const last = S.rows('transactions').filter((t) => t.payee === e.target.value && t.category_id).sort((a, b) => b.date.localeCompare(a.date))[0];
        if (last) { const c = byId.get(last.category_id); mainId = c.parent_id || c.id; subId = c.parent_id ? c.id : null; redraw(root); }
      }
    };
    root.onsubmit = async (e) => {
      e.preventDefault();
      readInputs(root);
      const err = (m) => { $('#tx-error', root).textContent = m; };
      const amount = parseAmount(f.amount);
      const isAdj = f.type === 'adjustment';
      if (!amount || Number.isNaN(amount) || (!isAdj && amount <= 0)) return err('Escribe un monto mayor que cero.');
      if (!f.account_id) return err('Elige la cuenta.');
      const needsCat = ['expense', 'income', 'refund'].includes(f.type);
      if (needsCat && !mainId) return err('Elige una categoría.');
      if (f.type === 'transfer' && (!f.to_account_id || f.to_account_id === f.account_id)) return err('Elige la cuenta de destino.');
      if (!f.date) return err('Elige la fecha.');
      const row = {
        id: existing?.id, date: f.date, type: f.type, amount, account_id: f.account_id,
        to_account_id: f.type === 'transfer' ? f.to_account_id : null,
        category_id: needsCat ? subId || mainId : null,
        payee: f.type !== 'transfer' && !isAdj && f.payee?.trim() ? f.payee.trim() : null,
        note: f.note?.trim() || null,
      };
      const saved = await S.save('transactions', row);
      lsSet(`lastAccount:${f.type}`, f.account_id);
      closeSheet();
      if (C.monthOf(f.date) !== ui.month && !existing) ui.month = C.monthOf(f.date);
      toast(existing ? 'Cambios guardados' : `${TYPE_LABEL[f.type]} guardado`, existing ? null : () => S.remove('transactions', saved.id));
    };
  });
}

function applyTemplate(f, t) {
  if (!t) return;
  f.type = t.type;
  f.account_id = t.account_id || f.account_id;
  f.to_account_id = t.to_account_id || null;
  f.category_id = t.category_id || null;
  f.payee = t.payee || '';
  if (t.default_amount) f.amount = t.default_amount;
}

/* ---------------------------------------------------------------------
   Otros formularios
   --------------------------------------------------------------------- */
async function openBudgetForm(categoryId) {
  const c = S.get('categories', categoryId);
  const month = ui.month + '-01';
  const current = S.rows('budgets').find((b) => b.month === month && b.category_id === categoryId);
  openSheet(`Presupuesto de ${c.name}`, `<form id="bf" class="stack">
      <p class="muted">${esc(monthLabel(ui.month))}</p>
      <label class="amount-in"><span>$</span><input id="bamount" inputmode="decimal" value="${current ? String(current.amount).replace('.', ',') : ''}" placeholder="0,00" aria-label="Monto mensual"></label>
      <label class="check"><input type="checkbox" id="bnext"> Aplicar también a los próximos 11 meses</label>
      <p class="form-error" id="b-error"></p>
      <div class="sheet-actions"><button class="btn primary block" type="submit">Guardar presupuesto</button>
        ${current ? '<button class="btn danger block" type="button" data-action="del-budget">Quitar presupuesto</button>' : ''}</div>
    </form>`, (root) => {
    setTimeout(() => $('#bamount', root).focus(), 60);
    root.onsubmit = async (e) => {
      e.preventDefault();
      const amount = parseAmount($('#bamount', root).value);
      if (Number.isNaN(amount) || amount < 0) { $('#b-error', root).textContent = 'Escribe un monto válido.'; return; }
      const months = $('#bnext', root).checked ? Array.from({ length: 12 }, (_, i) => C.addMonths(ui.month, i)) : [ui.month];
      const list = [];
      for (const m of months) {
        list.push({ id: await S.stableId(`${S.state.user.id}|${m}-01|${categoryId}`), month: `${m}-01`, category_id: categoryId, amount, deleted_at: null });
      }
      await S.saveMany('budgets', list);
      closeSheet(); toast('Presupuesto guardado');
    };
    root.onclick = (e) => {
      if (e.target.dataset.action === 'del-budget') { S.remove('budgets', current.id).then(() => { closeSheet(); toast('Presupuesto quitado'); }); }
    };
  });
}

/** Último mes anterior al visible que tenga presupuestos ('YYYY-MM' o null). */
function lastBudgetMonth() {
  const months = [...new Set(S.rows('budgets').map((b) => b.month.slice(0, 7)))].filter((m) => m < ui.month).sort();
  return months.pop() || null;
}

async function copyBudget() {
  const prev = lastBudgetMonth() + '-01';
  const month = ui.month + '-01';
  const existing = new Set(S.rows('budgets').filter((b) => b.month === month).map((b) => b.category_id));
  const list = [];
  for (const b of S.rows('budgets').filter((x) => x.month === prev && !existing.has(x.category_id))) {
    list.push({ id: await S.stableId(`${S.state.user.id}|${month}|${b.category_id}`), month, category_id: b.category_id, amount: b.amount, deleted_at: null });
  }
  if (!list.length) { toast('Este mes ya tiene esos presupuestos'); return; }
  await S.saveMany('budgets', list);
  toast(`${list.length} presupuestos copiados`);
}

function openAccountForm(id) {
  const a = id ? S.get('accounts', id) : null;
  const liab = a ? C.isLiability(a.kind) : false;
  const opening = a ? (liab ? -a.opening_balance : a.opening_balance) : 0;
  const banks = accounts().filter((x) => ['bank', 'savings'].includes(x.kind) && !x.parent_id && x.id !== id);
  openSheet(a ? 'Editar cuenta' : 'Nueva cuenta', `<form id="af" class="stack">
      <label class="field"><span>Nombre</span><input name="name" required value="${esc(a?.name || '')}"></label>
      <div class="field-row">
        <label class="field"><span>Tipo</span><select name="kind">${Object.entries(KIND_LABEL).filter(([k]) => k !== 'clearing' || a?.kind === 'clearing').map(([k, l]) => `<option value="${k}" ${a?.kind === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <label class="field"><span>Color</span><input name="color" type="color" value="${esc(a?.color || '#1F6B4A')}"></label>
      </div>
      <label class="field"><span>Institución (opcional)</span><input name="institution" value="${esc(a?.institution || '')}"></label>
      <label class="field"><span>Apartado de (opcional)</span><select name="parent_id"><option value="">Ninguna</option>${banks.map((b) => `<option value="${b.id}" ${a?.parent_id === b.id ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></label>
      <div class="field-row">
        <label class="field"><span id="opening-label">Saldo inicial</span><input name="opening" inputmode="decimal" value="${String(opening).replace('.', ',')}"></label>
        <label class="field"><span>Al día</span><input name="opening_date" type="date" value="${a?.opening_date || C.todayISO()}"></label>
      </div>
      <p class="small muted">En tarjetas, préstamos y deudas, escribe lo que debes como número positivo.</p>
      <label class="check"><input type="checkbox" name="show_in_summary" ${a ? (a.show_in_summary ? 'checked' : '') : 'checked'}> Mostrar en Inicio</label>
      ${a ? `<label class="check"><input type="checkbox" name="archived" ${a.archived ? 'checked' : ''}> Archivada (se oculta, conserva su historial)</label>` : ''}
      <p class="form-error" id="a-error"></p>
      <div class="sheet-actions"><button class="btn primary block" type="submit">${a ? 'Guardar cambios' : 'Crear cuenta'}</button></div>
    </form>`, (root) => {
    root.onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const name = fd.get('name').trim();
      if (!name) { $('#a-error', root).textContent = 'Escribe un nombre.'; return; }
      if (S.rows('accounts').some((x) => x.name.toLowerCase() === name.toLowerCase() && x.id !== id)) { $('#a-error', root).textContent = 'Ya existe una cuenta con ese nombre.'; return; }
      const kind = fd.get('kind');
      const op = parseAmount(fd.get('opening') || '0');
      if (Number.isNaN(op)) { $('#a-error', root).textContent = 'Saldo inicial inválido.'; return; }
      await S.save('accounts', {
        id: a?.id, name, kind, color: fd.get('color'), institution: fd.get('institution').trim() || null,
        parent_id: fd.get('parent_id') || null, opening_balance: C.isLiability(kind) ? -op : op,
        opening_date: fd.get('opening_date') || C.todayISO(), show_in_summary: fd.has('show_in_summary'),
        archived: fd.has('archived'), sort_order: a?.sort_order ?? S.rows('accounts').length,
      });
      closeSheet(); toast(a ? 'Cuenta actualizada' : 'Cuenta creada');
    };
  });
}

function openAdjustForm(id) {
  const a = S.get('accounts', id);
  const cur = balancesNow().get(id)?.display || 0;
  openSheet('Ajustar saldo', `<form id="adj" class="stack">
      <p class="muted">${esc(a.name)}: el saldo en la app es <b>${money(cur)}</b>. Escribe el saldo real de hoy y se creará un ajuste por la diferencia (no cuenta como ingreso ni gasto).</p>
      <label class="amount-in"><span>$</span><input id="real" inputmode="decimal" placeholder="0,00" aria-label="Saldo real"></label>
      <p class="form-error" id="adj-error"></p>
      <div class="sheet-actions"><button class="btn primary block" type="submit">Crear ajuste</button></div>
    </form>`, (root) => {
    setTimeout(() => $('#real', root).focus(), 60);
    root.onsubmit = async (e) => {
      e.preventDefault();
      const real = parseAmount($('#real', root).value);
      if (Number.isNaN(real)) { $('#adj-error', root).textContent = 'Escribe el saldo real.'; return; }
      const diffDisplay = C.toCents(real) - cur;
      if (diffDisplay === 0) { closeSheet(); toast('El saldo ya coincide'); return; }
      const value = C.isLiability(a.kind) ? -diffDisplay : diffDisplay;   // convención de la base
      await S.save('transactions', { date: C.todayISO(), type: 'adjustment', amount: C.fromCents(value), account_id: id, to_account_id: null, category_id: null, payee: null, note: 'Ajuste de saldo' });
      closeSheet(); toast(`Ajuste de ${signed(diffDisplay)} creado`);
    };
  });
}

function openCategoryForm(id, { parentId = null, kind = ui.catTab } = {}) {
  const c = id ? S.get('categories', id) : null;
  const parent = c?.parent_id || parentId;
  const k = c?.kind || (parent ? S.get('categories', parent).kind : kind);
  const isMain = !parent;
  openSheet(c ? 'Editar categoría' : parent ? `Nueva subcategoría de ${S.get('categories', parent).name}` : 'Nueva categoría', `<form class="stack">
      <label class="field"><span>Nombre</span><input name="name" required value="${esc(c?.name || '')}"></label>
      ${isMain ? `<div class="field-row">
        <label class="field"><span>Emoji</span><input name="icon" maxlength="4" value="${esc(c?.icon || '')}"></label>
        <label class="field"><span>Color</span><input name="color" type="color" value="${esc(c?.color || '#64748b')}"></label></div>
        ${k === 'expense' ? `<label class="check"><input type="checkbox" name="in_budget" ${c ? (c.in_budget ? 'checked' : '') : 'checked'}> Lleva presupuesto mensual</label>` : ''}` : ''}
      ${c ? `<label class="check"><input type="checkbox" name="archived" ${c.archived ? 'checked' : ''}> Archivada (no aparece al registrar; conserva el historial)</label>` : ''}
      <p class="form-error" id="c-error"></p>
      <div class="sheet-actions"><button class="btn primary block" type="submit">${c ? 'Guardar cambios' : 'Crear'}</button></div>
    </form>`, (root) => {
    root.onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const name = fd.get('name').trim();
      if (!name) { $('#c-error', root).textContent = 'Escribe un nombre.'; return; }
      const dup = S.rows('categories').some((x) => x.kind === k && (x.parent_id || null) === (parent || null) && x.name.toLowerCase() === name.toLowerCase() && x.id !== id);
      if (dup) { $('#c-error', root).textContent = 'Ya existe una categoría con ese nombre aquí.'; return; }
      const pc = parent ? S.get('categories', parent) : null;
      await S.save('categories', {
        id: c?.id, kind: k, name, parent_id: parent || null,
        icon: isMain ? fd.get('icon') || null : c?.icon || null,
        color: isMain ? fd.get('color') : pc?.color || c?.color || '#64748b',
        in_budget: isMain ? (k === 'expense' && fd.has('in_budget')) : pc?.in_budget ?? false,
        archived: fd.has('archived'),
        sort_order: c?.sort_order ?? (parent ? subCats(parent, { archived: true }).length : mainCats(k, { archived: true }).length),
      });
      closeSheet(); toast(c ? 'Categoría actualizada' : 'Categoría creada');
    };
  });
}

/** Opciones de categoría agrupadas, para formularios de favoritos y recordatorios. */
function categoryOptions(kind, selected) {
  return mainCats(kind).map((m) => `<optgroup label="${esc(m.name)}">
    <option value="${m.id}" ${selected === m.id ? 'selected' : ''}>${esc(m.name)} (general)</option>
    ${subCats(m.id).map((s) => `<option value="${s.id}" ${selected === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</optgroup>`).join('');
}
const accountOptions = (selected, empty = '') => (empty ? `<option value="">${empty}</option>` : '') +
  accounts().map((a) => `<option value="${a.id}" ${selected === a.id ? 'selected' : ''}>${esc(a.name)}</option>`).join('');

function openTemplateForm(id) {
  const t = id ? S.get('templates', id) : { type: 'expense' };
  const draw = (type) => `<form class="stack">
      <div class="field-row">
        <label class="field"><span>Nombre</span><input name="name" required value="${esc(t.name || '')}"></label>
        <label class="field"><span>Emoji</span><input name="emoji" maxlength="4" value="${esc(t.emoji || '⭐')}"></label>
      </div>
      <label class="field"><span>Tipo</span><select name="type">${['expense', 'income', 'transfer', 'refund'].map((x) => `<option value="${x}" ${type === x ? 'selected' : ''}>${TYPE_LABEL[x]}</option>`).join('')}</select></label>
      <label class="field"><span>${type === 'transfer' ? 'Desde' : 'Cuenta'}</span><select name="account_id">${accountOptions(t.account_id, 'Elegir al registrar')}</select></label>
      ${type === 'transfer' ? `<label class="field"><span>Hacia</span><select name="to_account_id">${accountOptions(t.to_account_id, 'Elegir')}</select></label>`
        : `<label class="field"><span>Categoría</span><select name="category_id"><option value="">Elegir al registrar</option>${categoryOptions(type === 'income' ? 'income' : 'expense', t.category_id)}</select></label>
           <label class="field"><span>Comercio (opcional)</span><input name="payee" value="${esc(t.payee || '')}"></label>`}
      <label class="field"><span>Monto fijo (opcional)</span><input name="default_amount" inputmode="decimal" value="${t.default_amount ? String(t.default_amount).replace('.', ',') : ''}"></label>
      <p class="form-error" id="t-error"></p>
      <div class="sheet-actions"><button class="btn primary block" type="submit">${id ? 'Guardar cambios' : 'Crear favorito'}</button>
        ${id ? '<button type="button" class="btn danger block" data-action="del-template">Eliminar favorito</button>' : ''}</div>
    </form>`;
  openSheet(id ? 'Editar favorito' : 'Nuevo favorito', draw(t.type), (root) => {
    root.onchange = (e) => { if (e.target.name === 'type') { t.type = e.target.value; t.category_id = null; const n = $('[name=name]', root).value; root.innerHTML = draw(t.type); $('[name=name]', root).value = n; } };
    root.onclick = (e) => { if (e.target.dataset.action === 'del-template' && confirm('¿Eliminar este favorito?')) S.remove('templates', id).then(() => { closeSheet(); toast('Favorito eliminado'); }); };
    root.onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const type = fd.get('type');
      const amt = fd.get('default_amount') ? parseAmount(fd.get('default_amount')) : null;
      if (!fd.get('name').trim()) { $('#t-error', root).textContent = 'Escribe un nombre.'; return; }
      if (amt !== null && (Number.isNaN(amt) || amt <= 0)) { $('#t-error', root).textContent = 'Monto inválido.'; return; }
      await S.save('templates', {
        id: id || undefined, name: fd.get('name').trim(), emoji: fd.get('emoji') || null, type,
        account_id: fd.get('account_id') || null, to_account_id: type === 'transfer' ? fd.get('to_account_id') || null : null,
        category_id: type === 'transfer' ? null : fd.get('category_id') || null,
        payee: type === 'transfer' ? null : (fd.get('payee') || '').trim() || null, default_amount: amt,
        sort_order: t.sort_order ?? S.rows('templates').length,
      });
      closeSheet(); toast('Favorito guardado');
    };
  });
}

function openReminderForm(id) {
  const r = id ? S.get('reminders', id) : { due_day: 1, warn_days_before: 2 };
  const mode = r.match_account_id ? 'account' : 'category';
  const draw = (m) => `<form class="stack">
      <label class="field"><span>Nombre</span><input name="name" required value="${esc(r.name || '')}"></label>
      <div class="field-row">
        <label class="field"><span>Día del mes</span><input name="due_day" type="number" min="1" max="31" inputmode="numeric" value="${r.due_day}"></label>
        <label class="field"><span>Monto (opcional)</span><input name="amount" inputmode="decimal" value="${r.amount ? String(r.amount).replace('.', ',') : ''}"></label>
      </div>
      <label class="field"><span>Se marca pagado cuando registro</span><select name="mode">
        <option value="category" ${m === 'category' ? 'selected' : ''}>Un gasto de una categoría</option>
        <option value="account" ${m === 'account' ? 'selected' : ''}>Un pago a una cuenta (tarjeta o préstamo)</option></select></label>
      ${m === 'category' ? `<label class="field"><span>Categoría</span><select name="match_category_id" required>${categoryOptions('expense', r.match_category_id)}</select></label>`
        : `<label class="field"><span>Cuenta</span><select name="match_account_id" required>${accountOptions(r.match_account_id)}</select></label>`}
      <label class="field"><span>Favorito para registrarlo (opcional)</span><select name="template_id"><option value="">Ninguno</option>
        ${S.rows('templates').sort(bySort).map((t) => `<option value="${t.id}" ${r.template_id === t.id ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></label>
      <label class="field"><span>Avisar con días de anticipación</span><input name="warn_days_before" type="number" min="0" max="15" value="${r.warn_days_before ?? 2}"></label>
      <p class="form-error" id="r-error"></p>
      <div class="sheet-actions"><button class="btn primary block" type="submit">${id ? 'Guardar cambios' : 'Crear recordatorio'}</button>
        ${id ? '<button type="button" class="btn danger block" data-action="del-reminder">Eliminar recordatorio</button>' : ''}</div>
    </form>`;
  openSheet(id ? 'Editar recordatorio' : 'Nuevo recordatorio', draw(mode), (root) => {
    root.onchange = (e) => {
      if (e.target.name !== 'mode') return;
      const fd = new FormData(root.querySelector('form'));
      Object.assign(r, { name: fd.get('name'), due_day: fd.get('due_day'), amount: fd.get('amount') ? parseAmount(fd.get('amount')) : null });
      root.innerHTML = draw(e.target.value);
    };
    root.onclick = (e) => { if (e.target.dataset.action === 'del-reminder' && confirm('¿Eliminar este recordatorio?')) S.remove('reminders', id).then(() => { closeSheet(); toast('Recordatorio eliminado'); }); };
    root.onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const day = Number(fd.get('due_day'));
      if (!fd.get('name').trim() || !(day >= 1 && day <= 31)) { $('#r-error', root).textContent = 'Revisa el nombre y el día (1 a 31).'; return; }
      const amt = fd.get('amount') ? parseAmount(fd.get('amount')) : null;
      const m = fd.get('mode');
      await S.save('reminders', {
        id: id || undefined, name: fd.get('name').trim(), due_day: day, amount: amt && !Number.isNaN(amt) ? amt : null,
        template_id: fd.get('template_id') || null,
        match_category_id: m === 'category' ? fd.get('match_category_id') : null,
        match_account_id: m === 'account' ? fd.get('match_account_id') : null,
        warn_days_before: Number(fd.get('warn_days_before') || 2),
        warn_days_after: r.warn_days_after ?? 10, search_days_before: r.search_days_before ?? 3, search_days_after: r.search_days_after ?? 5,
        active: true,
      });
      closeSheet(); toast('Recordatorio guardado');
    };
  });
}

/** "Registrar" desde un recordatorio: usa su favorito o arma el movimiento. */
function payReminder(id) {
  const r = S.get('reminders', id);
  const tpl = r.template_id ? S.get('templates', r.template_id) : null;
  if (tpl && !tpl.deleted_at) { openTxForm({ template: { ...tpl, default_amount: r.amount || tpl.default_amount } }); return; }
  if (r.match_account_id) openTxForm({ type: 'transfer', to_account_id: r.match_account_id, amount: r.amount ?? '' });
  else openTxForm({ type: 'expense', category_id: r.match_category_id, amount: r.amount ?? '' });
}

/* ---------------------------------------------------------------------
   Exportar respaldo
   --------------------------------------------------------------------- */
function download(name, content, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
function exportJSON() {
  const data = { app: 'FinControl v2', exported_at: new Date().toISOString(), tables: {} };
  for (const t of S.TABLES) data.tables[t] = S.rows(t);
  download(`FinControl_respaldo_${C.todayISO()}.json`, JSON.stringify(data, null, 1), 'application/json');
  lsSet('lastBackup', C.todayISO());
  toast('Respaldo descargado');
}
function exportCSV() {
  const { byId } = catIdx();
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const head = ['fecha', 'tipo', 'monto', 'cuenta', 'cuenta_destino', 'categoria', 'subcategoria', 'comercio', 'nota'];
  const lines = S.rows('transactions').sort((a, b) => a.date.localeCompare(b.date)).map((t) => {
    const c = byId.get(t.category_id);
    const main = c?.parent_id ? byId.get(c.parent_id) : c;
    return [t.date, TYPE_LABEL[t.type], String(t.amount), accName(t.account_id), t.to_account_id ? accName(t.to_account_id) : '',
      main?.name || '', c?.parent_id ? c.name : '', t.payee || '', t.note || ''].map(q).join(',');
  });
  download(`FinControl_movimientos_${C.todayISO()}.csv`, '﻿' + [head.join(','), ...lines].join('\r\n'), 'text/csv');
  lsSet('lastBackup', C.todayISO());
  toast('Movimientos exportados');
}

/* ---------------------------------------------------------------------
   Avisos flotantes con "Deshacer"
   --------------------------------------------------------------------- */
let toastTimer;
function toast(msg, undo) {
  const el = $('#toast');
  el.innerHTML = `<span>${esc(msg)}</span>${undo ? '<button type="button">Deshacer</button>' : ''}`;
  el.hidden = false;
  if (undo) el.querySelector('button').onclick = () => { undo(); el.hidden = true; };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, undo ? 6000 : 2600);
}

/* ---------------------------------------------------------------------
   Eventos globales (delegación)
   --------------------------------------------------------------------- */
document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-action],[data-go],[data-edit-tx],[data-edit-budget],[data-edit-account],[data-adjust],[data-edit-cat],[data-new-sub],[data-cat-tab],[data-edit-template],[data-edit-reminder],[data-pay-reminder],[data-filter-type],[data-discard]');
  if (!el) return;
  const d = el.dataset;
  if (d.go) { location.hash = d.go; return; }
  if (d.editTx) return openTxForm({ id: d.editTx });
  if (d.payReminder) { e.stopPropagation(); return payReminder(d.payReminder); }
  if (d.editBudget) return openBudgetForm(d.editBudget);
  if (d.editAccount) return openAccountForm(d.editAccount);
  if (d.adjust) return openAdjustForm(d.adjust);
  if (d.editCat) return openCategoryForm(d.editCat);
  if (d.newSub) return openCategoryForm(null, { parentId: d.newSub });
  if (d.catTab) { ui.catTab = d.catTab; return render(); }
  if (d.editTemplate) return openTemplateForm(d.editTemplate);
  if (d.editReminder) return openReminderForm(d.editReminder);
  if (d.filterType) { ui.filters.type = d.filterType; return render(); }
  if (d.discard) { const [t, k] = d.discard.split('|'); return S.discardFailed(t, k); }
  switch (d.action) {
    case 'new-tx': return openTxForm({ account_id: d.account || null });
    case 'close-sheet': return closeSheet();
    case 'month': ui.month = C.addMonths(ui.month, Number(d.delta)); return render();
    case 'copy-budget': return copyBudget();
    case 'new-account': return openAccountForm(null);
    case 'new-cat': return openCategoryForm(null, { kind: ui.catTab });
    case 'new-template': return openTemplateForm(null);
    case 'new-reminder': return openReminderForm(null);
    case 'more-account': ui.accountLimit += 100; return render();
    case 'sync-now': toast('Sincronizando…'); await S.sync(); return toast(S.state.sync.error || 'Datos al día');
    case 'sync-full': toast('Descargando todo…'); await S.sync({ full: true }); return toast(S.state.sync.error || 'Datos al día');
    case 'retry-failed': return S.retryFailed();
    case 'export-json': return exportJSON();
    case 'export-csv': return exportCSV();
    case 'install': if (installPrompt) { installPrompt.prompt(); installPrompt = null; render(); } return;
    case 'logout': if (await S.signOut()) { showLogin(); } return;
  }
});
document.addEventListener('change', (e) => {
  if (e.target.matches('[data-action="toggle-archived"]')) { ui.showArchived = e.target.checked; render(); }
  if (e.target.id === 'f-account') { ui.filters.account = e.target.value; render(); }
  if (e.target.id === 'f-category') { ui.filters.category = e.target.value; render(); }
});
document.addEventListener('input', (e) => {
  if (e.target.id === 'q') { ui.filters.q = e.target.value; scheduleRender(); }
});
document.addEventListener('submit', async (e) => {
  if (e.target.id === 'warn-form') {
    e.preventDefault();
    const pct = Math.min(100, Math.max(1, Number(new FormData(e.target).get('pct')) || 80));
    await S.save('settings', { ...settings(), user_id: S.state.user.id, budget_warn_pct: pct });
    toast('Alerta actualizada');
  }
});
// Enter/espacio en filas que actúan como botón
document.addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[role=button][data-edit-reminder]')) { e.preventDefault(); e.target.click(); }
  // Atajo de escritorio: N abre el registro
  if (e.key.toLowerCase() === 'n' && !e.ctrlKey && !e.metaKey && !sheet.open && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) && !$('#app').hidden) {
    e.preventDefault(); openTxForm();
  }
});

/* ---------------------------------------------------------------------
   PWA: instalación y actualizaciones
   --------------------------------------------------------------------- */
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; if (location.hash === '#/mas') render(); });
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').then((reg) => {
    reg.addEventListener('updatefound', () => {
      const nw = reg.installing;
      nw?.addEventListener('statechange', () => {
        if (nw.state === 'installed' && navigator.serviceWorker.controller) {
          toast('Hay una nueva versión', () => { updateRequested = true; nw.postMessage('skipWaiting'); });
          $('#toast button').textContent = 'Actualizar';
        }
      });
    });
  }).catch(() => { /* sin service worker: la app funciona igual en línea */ });
  // Solo se recarga cuando el usuario tocó "Actualizar". En la primera visita el
  // service worker también toma el control, y recargar ahí borraría lo que se escribe.
  let updateRequested = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (updateRequested) { updateRequested = false; location.reload(); } });
}

boot();
