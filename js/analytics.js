/* =====================================================================
   FinControl v2 — analytics.js
   Cálculos de la pantalla Análisis (sin DOM ni red). Igual que calc.js:
   todo el dinero va en CENTAVOS enteros y gasto neto = gastos - reembolsos.
   ===================================================================== */
import { alive, toCents, monthOf, addMonths, categoryIndex, balances, budgetStatus, daysInMonth, isLiability } from './calc.js';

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

/**
 * Mes que por sí solo cambia el signo del balance: el periodo queda a favor,
 * pero sin ese mes habría faltado dinero. Devuelve { ym, income, rest } o null.
 */
export function pivotMonth(rows) {
  if (rows.length < 3) return null;
  const total = sum(rows.map((r) => r.balance));
  const top = rows.reduce((a, b) => (b.balance > a.balance ? b : a));
  const rest = total - top.balance;
  return total > 0 && rest < 0 ? { ym: top.ym, income: top.income, rest } : null;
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
/** Saldos al cierre de cada mes: deudas sin hipoteca, hipoteca, tarjetas y disponible. */
export function balanceHistory(accounts, txs, months) {
  const live = alive(accounts);
  return months.map((ym) => {
    const bal = balances(accounts, txs, `${ym}-${daysInMonth(ym)}`);
    const add = (test) => sum(live.filter(test).map((a) => bal.get(a.id).display));
    return {
      ym, bal,
      debt: add((a) => isLiability(a.kind) && !isMortgage(a)), mortgage: add(isMortgage),
      cards: add((a) => a.kind === 'credit_card'), available: add((a) => ['cash', 'bank', 'savings'].includes(a.kind)),
    };
  });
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
    const [a, b] = balanceHistory(accounts, txs, [addMonths(ym, -1), ym]);
    if (b.cards - a.cards >= 100) {
      const card = alive(accounts).filter((x) => x.kind === 'credit_card')
        .map((x) => ({ x, d: b.bal.get(x.id).display - a.bal.get(x.id).display })).sort((p, q) => q.d - p.d)[0];
      out.push({ kind: 'cards', ym, diff: b.cards - a.cards, account: card.x });
    }
  }
  return out;
}
