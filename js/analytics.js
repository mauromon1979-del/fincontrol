/* =====================================================================
   FinControl v2 — analytics.js
   Cálculos de la pantalla Análisis (sin DOM ni red). Igual que calc.js:
   todo el dinero va en CENTAVOS enteros y gasto neto = gastos - reembolsos.
   ===================================================================== */
import { alive, toCents, monthOf, addMonths, categoryIndex, txEffects, budgetStatus, daysInMonth, isLiability } from './calc.js';

/* ---------------------------------------------------------------------
   Ingresos extraordinarios
   Se marcan con una etiqueta en la nota del movimiento. Así viajan entre
   dispositivos sin cambiar la base de datos y se pueden buscar.
   --------------------------------------------------------------------- */
export const EXTRA_TAG = '#extraordinario';
export const isExtra = (t) => t.type === 'income' && (t.note || '').toLowerCase().includes(EXTRA_TAG);
/** Nota sin la etiqueta. */
export const stripExtra = (note) => (note || '').replace(/\s*#extraordinario\b/gi, '').trim();
/** Agrega o quita la etiqueta de una nota. */
export const withExtra = (note, on) => [stripExtra(note), on ? EXTRA_TAG : ''].filter(Boolean).join(' ');

/* ---------------------------------------------------------------------
   Utilidades
   --------------------------------------------------------------------- */
export function median(list) {
  if (!list.length) return 0;
  const s = [...list].sort((a, b) => a - b);
  const i = s.length >> 1;
  return s.length % 2 ? s[i] : Math.round((s[i - 1] + s[i]) / 2);
}
const sum = (list) => list.reduce((a, b) => a + b, 0);

/** Primer mes con movimientos, o null. */
export function firstMonth(txs) {
  let min = null;
  for (const t of alive(txs)) if (!min || t.date < min) min = t.date;
  return min ? monthOf(min) : null;
}

/** Meses 'YYYY-MM' entre dos, inclusive. */
export function monthRange(from, to) {
  const out = [];
  for (let m = from; m <= to; m = addMonths(m, 1)) out.push(m);
  return out;
}

/**
 * Meses del periodo elegido, sin los anteriores al primer movimiento.
 * period: '3' | '6' | 'year' | 'custom'
 */
export function periodMonths({ period, from, to }, current, first) {
  let a = current, b = current;
  if (period === '3' || period === '6') a = addMonths(current, 1 - Number(period));
  else if (period === 'year') a = `${current.slice(0, 4)}-01`;
  else if (period === 'custom' && from && to) { a = from; b = to; }
  if (b > current) b = current;
  if (first && a < first) a = first;
  return a > b ? [] : monthRange(a, b);
}

/* ---------------------------------------------------------------------
   Flujo mensual: ingresos, gastos, pago con tarjeta y detalle por categoría
   opts.account       limita a una cuenta
   opts.withoutExtra  deja fuera los ingresos extraordinarios
   --------------------------------------------------------------------- */
export function flow(txs, categories, accounts, months, opts = {}) {
  const { mainOf } = categoryIndex(categories);
  const cards = new Set(accounts.filter((a) => a.kind === 'credit_card').map((a) => a.id));
  const byMonth = new Map(months.map((m) => [m, { ym: m, income: 0, expense: 0, card: 0, extra: 0, cats: new Map(), sources: new Map() }]));
  for (const t of alive(txs)) {
    const row = byMonth.get(monthOf(t.date));
    if (!row || (opts.account && t.account_id !== opts.account)) continue;
    const a = toCents(t.amount);
    const main = mainOf(t.category_id)?.id;
    if (t.type === 'income') {
      if (isExtra(t)) { row.extra += a; if (opts.withoutExtra) continue; }
      row.income += a;
      if (main) row.sources.set(main, (row.sources.get(main) || 0) + a);
    } else if (t.type === 'expense' || t.type === 'refund') {
      const v = t.type === 'expense' ? a : -a;
      row.expense += v;
      if (cards.has(t.account_id)) row.card += v;
      if (main) row.cats.set(main, (row.cats.get(main) || 0) + v);
    }
  }
  return [...byMonth.values()].map((r) => ({ ...r, balance: r.income - r.expense }));
}

/** Totales y mes típico. El mes en curso cuenta en los totales, no en lo típico. */
export function totals(rows, current) {
  const closed = rows.filter((r) => r.ym < current);
  const income = sum(rows.map((r) => r.income)), expense = sum(rows.map((r) => r.expense));
  return {
    income, expense, balance: income - expense, extra: sum(rows.map((r) => r.extra)),
    typicalIncome: median(closed.map((r) => r.income)), typicalExpense: median(closed.map((r) => r.expense)),
    closed: closed.length, deficit: closed.filter((r) => r.balance < 0).length,
  };
}

/** Total por clave (categoría o fuente) en el periodo, de mayor a menor. */
export function totalsBy(rows, field) {
  const out = new Map();
  for (const r of rows) for (const [id, v] of r[field]) out.set(id, (out.get(id) || 0) + v);
  return [...out].map(([id, total]) => ({ id, total })).filter((x) => x.total !== 0).sort((a, b) => b.total - a.total);
}

/**
 * Categorías por mes, con el nivel de cada celda frente al promedio de su
 * propia categoría en meses cerrados: 0 habitual, 1 alto, 2 el doble o más.
 * Con menos de 3 meses cerrados no hay referencia y todo queda en 0.
 */
export function categoryMatrix(rows, current) {
  const closed = rows.filter((r) => r.ym < current);
  return totalsBy(rows, 'cats').map(({ id, total }) => {
    const avg = closed.length ? sum(closed.map((r) => r.cats.get(id) || 0)) / closed.length : 0;
    const cells = rows.map((r) => {
      const v = r.cats.get(id) || 0;
      const notable = closed.length >= 3 && avg > 0 && v - avg >= 1000;   // al menos $10 de diferencia
      return { ym: r.ym, value: v, level: notable ? (v >= avg * 2 ? 2 : v >= avg * 1.35 ? 1 : 0) : 0 };
    });
    return { id, total, cells };
  });
}

/** Cambio por categoría de un mes frente al promedio de hasta 3 meses anteriores. */
export function changes(txs, categories, accounts, ym, first, opts = {}) {
  const from = addMonths(ym, -3) < first ? first : addMonths(ym, -3);
  if (from >= ym) return null;
  const rows = flow(txs, categories, accounts, monthRange(from, ym), opts);
  const now = rows.pop();
  const avgOf = (get) => sum(rows.map(get)) / rows.length;
  const ids = new Set([...now.cats.keys(), ...rows.flatMap((r) => [...r.cats.keys()])]);
  const list = [...ids].map((id) => ({ id, diff: Math.round((now.cats.get(id) || 0) - avgOf((r) => r.cats.get(id) || 0)) }))
    .filter((x) => Math.abs(x.diff) >= 100)
    .sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff)).slice(0, 8).sort((a, b) => b.diff - a.diff);
  return { ym, from, to: addMonths(ym, -1), months: rows.length, total: Math.round(now.expense - avgOf((r) => r.expense)), list };
}

/** Presupuesto y gasto real de los meses que tienen presupuesto. */
export function budgetHistory(budgets, txs, categories, months) {
  return months.map((ym) => ({ ym, ...budgetStatus(budgets, txs, categories, ym) })).filter((b) => b.totalBudget > 0);
}

const isMortgage = (a) => a.kind === 'loan' && /hipotec/i.test(a.name);
/** Dinero disponible: lo que está en efectivo, bancos y ahorros. */
export const LIQUID_KINDS = new Set(['cash', 'bank', 'savings']);

/**
 * Desde cuándo existe cada cuenta: la fecha de su saldo inicial o la de su
 * primer movimiento, lo que ocurra antes. Así un préstamo abierto en noviembre
 * no aparece como deuda desde enero.
 */
function openings(accounts, txs) {
  const out = new Map(accounts.map((a) => [a.id, a.opening_date || '0000-00-00']));
  for (const t of txs) for (const [id] of txEffects(t)) if (out.has(id) && t.date < out.get(id)) out.set(id, t.date);
  return out;
}

/**
 * Saldos en centavos ("valor para ti": deudas en negativo) al terminar un día,
 * o al empezarlo si start es true (incluye los saldos iniciales de ese día).
 */
function snapshot(accounts, txs, opened, date, start = false) {
  const out = new Map();
  for (const a of accounts) out.set(a.id, opened.get(a.id) <= date ? toCents(a.opening_balance) : 0);
  for (const t of txs) {
    if (start ? t.date >= date : t.date > date) continue;
    for (const [id, d] of txEffects(t)) if (out.has(id)) out.set(id, out.get(id) + d);
  }
  return out;
}

/** Resume un snapshot: disponible, deudas sin hipoteca, hipoteca y tarjetas. */
function summary(accounts, bal) {
  const add = (test, sign = 1) => sum(accounts.filter(test).map((a) => bal.get(a.id) * sign)) || 0;
  return {
    bal, available: add((a) => LIQUID_KINDS.has(a.kind)),
    debt: add((a) => isLiability(a.kind) && !isMortgage(a), -1), mortgage: add(isMortgage, -1),
    cards: add((a) => a.kind === 'credit_card', -1),
  };
}

/** Saldos al empezar el periodo y al cierre de cada mes. */
export function balanceHistory(accounts, txs, months) {
  const acc = alive(accounts), live = alive(txs), opened = openings(acc, live);
  const from = `${months[0]}-01`, last = months[months.length - 1], to = `${last}-${daysInMonth(last)}`;
  return {
    // Deudas que empezaron dentro del periodo, por su saldo inicial.
    newDebt: sum(acc.filter((a) => isLiability(a.kind) && opened.get(a.id) > from && opened.get(a.id) <= to).map((a) => -toCents(a.opening_balance))),
    start: summary(acc, snapshot(acc, live, opened, `${months[0]}-01`, true)),
    months: months.map((ym) => ({ ym, ...summary(acc, snapshot(acc, live, opened, `${ym}-${daysInMonth(ym)}`)) })),
  };
}

/**
 * A dónde fue el dinero: explica, línea por línea, el cambio entre el saldo al
 * empezar y al terminar el periodo. Sin accountId mira todo el dinero disponible;
 * con accountId, solo esa cuenta. La suma de las líneas siempre es end - start.
 * Los pagos a una deuda aparecen por el tipo de cuenta que los recibe.
 */
export function moneyTrail(accounts, txs, months, accountId = null) {
  const acc = alive(accounts), live = alive(txs), opened = openings(acc, live);
  const byId = new Map(acc.map((a) => [a.id, a]));
  const inside = (id) => (accountId ? id === accountId : LIQUID_KINDS.has(byId.get(id)?.kind));
  const from = `${months[0]}-01`, last = months[months.length - 1], to = `${last}-${daysInMonth(last)}`;
  const total = (bal) => sum([...bal].filter(([id]) => inside(id)).map(([, v]) => v));
  const start = total(snapshot(acc, live, opened, from, true)), end = total(snapshot(acc, live, opened, to));

  const l = { income: 0, expense: 0, refund: 0, cards: 0, debts: 0, received: 0, sent: 0, other: 0, adjustment: 0, opened: 0 };
  const retained = new Map();      // ingresos que no pasaron por una cuenta disponible
  let cardPurchases = 0;
  for (const a of acc) if (inside(a.id) && opened.get(a.id) > from && opened.get(a.id) <= to) l.opened += toCents(a.opening_balance);
  for (const t of live) {
    if (t.date < from || t.date > to) continue;
    const a = toCents(t.amount), kind = byId.get(t.account_id)?.kind;
    if (!accountId) {
      if (t.type === 'income' && !inside(t.account_id) && kind !== 'investment') retained.set(t.account_id, (retained.get(t.account_id) || 0) + a);
      if (kind === 'credit_card' && t.type === 'expense') cardPurchases += a;
      if (kind === 'credit_card' && t.type === 'refund') cardPurchases -= a;
    }
    if (t.type !== 'transfer') {
      if (inside(t.account_id)) l[t.type] += t.type === 'expense' ? -a : a;
      continue;
    }
    const out = inside(t.account_id), into = inside(t.to_account_id);
    if (out === into) continue;                       // entre cuentas propias: no cambia el total
    const v = into ? a : -a;
    if (accountId) { l[into ? 'received' : 'sent'] += v; continue; }
    const other = byId.get(into ? t.account_id : t.to_account_id)?.kind;
    l[other === 'credit_card' ? 'cards' : other === 'loan' || other === 'payable' ? 'debts' : 'other'] += v;
  }
  return {
    start, end, change: end - start, lines: l, cardPurchases,
    retained: [...retained].map(([id, v]) => ({ account: byId.get(id), total: v })).filter((x) => x.account).sort((a, b) => b.total - a.total),
  };
}

/** Categorías de los gastos cargados a una cuenta en el periodo (p. ej. descuentos del rol). */
export function expenseNames(txs, categories, months, accountId) {
  const { mainOf } = categoryIndex(categories);
  return [...new Set(alive(txs).filter((t) => t.type === 'expense' && t.account_id === accountId && months.includes(monthOf(t.date)))
    .map((t) => mainOf(t.category_id)?.name).filter(Boolean))];
}

/* ---------------------------------------------------------------------
   Detalle de una categoría en el periodo: subcategorías y comercios
   --------------------------------------------------------------------- */
export function categoryDetail(txs, categories, months, mainId, opts = {}) {
  const { byId, mainOf } = categoryIndex(categories);
  const inside = new Set(months);
  const subs = new Map(), payees = new Map();
  for (const t of alive(txs)) {
    if (!['expense', 'refund'].includes(t.type) || !inside.has(monthOf(t.date))) continue;
    if (opts.account && t.account_id !== opts.account) continue;
    if (mainOf(t.category_id)?.id !== mainId) continue;
    const v = toCents(t.amount) * (t.type === 'expense' ? 1 : -1);
    const s = t.category_id === mainId ? 'General' : byId.get(t.category_id).name;
    subs.set(s, (subs.get(s) || 0) + v);
    if (t.payee) payees.set(t.payee, (payees.get(t.payee) || 0) + v);
  }
  const top = (m) => [...m].map(([name, total]) => ({ name, total })).filter((x) => x.total > 0).sort((a, b) => b.total - a.total);
  return { subs: top(subs), payees: top(payees).slice(0, 6) };
}

/* ---------------------------------------------------------------------
   Sugerencias. Cada regla devuelve datos; el texto lo arma la pantalla.
   ym = último mes cerrado; current = mes en curso.
   --------------------------------------------------------------------- */
export function suggestions({ txs, categories, accounts, budgets, ym, current, first }) {
  const out = [];
  const { byId, mainOf } = categoryIndex(categories);
  const past = ym >= first ? monthRange(addMonths(ym, -12) < first ? first : addMonths(ym, -12), ym).slice(0, -1) : [];

  // 1. Subcategoría habitual que subió 30 % o más, y al menos $20, frente a su promedio.
  if (past.length >= 3) {
    const by = new Map();
    for (const t of alive(txs)) {
      const m = monthOf(t.date);
      if (!['expense', 'refund'].includes(t.type) || m < past[0] || m > ym) continue;
      const c = byId.get(t.category_id);
      if (!c?.parent_id) continue;
      if (!by.has(c.id)) by.set(c.id, new Map());
      by.get(c.id).set(m, (by.get(c.id).get(m) || 0) + toCents(t.amount) * (t.type === 'expense' ? 1 : -1));
    }
    let best = null;
    for (const [id, m] of by) {
      const now = m.get(ym) || 0;
      const recent = past.slice(-6);
      if (recent.filter((x) => (m.get(x) || 0) > 0).length < Math.min(3, recent.length)) continue;
      const avg = Math.round(sum(past.map((x) => m.get(x) || 0)) / past.length);
      if (now < avg * 1.3 || now - avg < 2000) continue;
      if (!best || now - avg > best.now - best.avg) best = { kind: 'rising', id, main: mainOf(id), now, avg, ym };
    }
    if (best) out.push(best);
  }

  // 2. Categoría que se pasó de su presupuesto en la mayoría de los meses (mínimo 3).
  const hist = budgetHistory(budgets, txs, categories, monthRange(first, ym));
  const over = new Map();
  for (const h of hist) for (const r of h.rows) {
    if (r.budgetCents <= 0) continue;
    const o = over.get(r.category.id) || { kind: 'over', category: r.category, times: 0, of: 0, excess: 0 };
    o.of++; if (r.status === 'over') { o.times++; o.excess += r.spent - r.budgetCents; }
    over.set(r.category.id, o);
  }
  const worst = [...over.values()].filter((o) => o.times >= 3 && o.times / o.of > .5).sort((a, b) => b.excess - a.excess)[0];
  if (worst) out.push(worst);

  // 3. El mes en curso no tiene presupuesto, pero antes sí hubo.
  const has = (m) => alive(budgets).some((b) => monthOf(b.month) === m && Number(b.amount) > 0);
  if (!has(current) && alive(budgets).some((b) => monthOf(b.month) < current)) out.push({ kind: 'nobudget', ym: current });

  // 4. La deuda de tarjetas subió en el último mes cerrado.
  if (ym > first) {
    const [a, b] = balanceHistory(accounts, txs, [addMonths(ym, -1), ym]).months;
    if (b.cards - a.cards >= 100) {
      const card = alive(accounts).filter((x) => x.kind === 'credit_card')
        .map((x) => ({ x, d: a.bal.get(x.id) - b.bal.get(x.id) })).sort((p, q) => q.d - p.d)[0];
      out.push({ kind: 'cards', ym, diff: b.cards - a.cards, account: card.x });
    }
  }
  return out;
}
