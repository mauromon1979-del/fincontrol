/* =====================================================================
   FinControl v2 — calc.js
   Cálculos puros (sin DOM ni red): saldos, resumen del mes, presupuestos
   y recordatorios. Replican las vistas SQL de schema.sql para que la app
   funcione igual sin conexión.

   Todo el dinero se suma en CENTAVOS enteros para evitar errores de
   redondeo de JavaScript (0.1 + 0.2 !== 0.3).
   ===================================================================== */

/** Convierte un monto (número o texto) a centavos enteros. */
export const toCents = (x) => Math.round(Number(x || 0) * 100);
/** Convierte centavos a número con 2 decimales. */
export const fromCents = (c) => Math.round(c) / 100;

export const LIABILITY_KINDS = new Set(['credit_card', 'loan', 'payable']);
export const isLiability = (kind) => LIABILITY_KINDS.has(kind);

/** Filtra filas vivas (sin borrado lógico). */
export const alive = (rows) => rows.filter((r) => !r.deleted_at);

/** 'YYYY-MM' de una fecha 'YYYY-MM-DD'. */
export const monthOf = (date) => date.slice(0, 7);

/** Suma o resta meses a 'YYYY-MM'. */
export function addMonths(ym, n) {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Fecha local de hoy en formato 'YYYY-MM-DD' (hora del dispositivo). */
export function todayISO(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Días que tiene un mes 'YYYY-MM'. */
export function daysInMonth(ym) {
  const [y, m] = ym.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** Diferencia en días entre dos fechas 'YYYY-MM-DD' (b - a). */
export function diffDays(a, b) {
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
}

/** Suma n días a 'YYYY-MM-DD'. */
export function addDays(date, n) {
  const d = new Date(Date.parse(date + 'T00:00:00Z') + n * 86400000);
  return d.toISOString().slice(0, 10);
}

/* ---------------------------------------------------------------------
   Saldos
   Convención única "valor para ti": activos en positivo, deudas en negativo.
   display = lo que ve el usuario (las deudas en positivo).
   --------------------------------------------------------------------- */

/** Efecto de un movimiento sobre cada cuenta, en centavos: [[accountId, delta], ...]. */
export function txEffects(t) {
  const a = toCents(t.amount);
  switch (t.type) {
    case 'expense':    return [[t.account_id, -a]];
    case 'income':     return [[t.account_id, a]];
    case 'refund':     return [[t.account_id, a]];
    case 'adjustment': return [[t.account_id, a]];            // ya trae su signo
    case 'transfer':   return [[t.account_id, -a], [t.to_account_id, a]];
    default:           return [];
  }
}

/**
 * Saldos de todas las cuentas.
 * @param {Array} accounts  cuentas (incluye archivadas)
 * @param {Array} txs       movimientos
 * @param {string} [until]  fecha límite inclusive 'YYYY-MM-DD' (opcional)
 * @returns {Map<string, {value:number, display:number}>} en centavos
 */
export function balances(accounts, txs, until) {
  const out = new Map();
  for (const a of alive(accounts)) out.set(a.id, toCents(a.opening_balance));
  for (const t of alive(txs)) {
    if (until && t.date > until) continue;
    for (const [id, delta] of txEffects(t)) {
      if (out.has(id)) out.set(id, out.get(id) + delta);
    }
  }
  const res = new Map();
  for (const a of alive(accounts)) {
    const v = out.get(a.id);
    res.set(a.id, { value: v, display: isLiability(a.kind) ? -v : v });
  }
  return res;
}

/* ---------------------------------------------------------------------
   Categorías
   --------------------------------------------------------------------- */

/** Índice id -> categoría y función para obtener la categoría principal. */
export function categoryIndex(categories) {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const mainOf = (id) => {
    const c = byId.get(id);
    if (!c) return null;
    return c.parent_id ? byId.get(c.parent_id) || c : c;
  };
  return { byId, mainOf };
}

/* ---------------------------------------------------------------------
   Resumen del mes
   gasto neto = gastos - reembolsos (igual que monthly_expense_by_category)
   --------------------------------------------------------------------- */
export function monthSummary(txs, categories, ym) {
  const { mainOf } = categoryIndex(categories);
  let income = 0, expense = 0, refunds = 0;
  const byMain = new Map();      // id categoría principal -> centavos netos de gasto
  const incomeByMain = new Map();
  for (const t of alive(txs)) {
    if (monthOf(t.date) !== ym) continue;
    const a = toCents(t.amount);
    if (t.type === 'income') {
      income += a;
      const m = mainOf(t.category_id);
      if (m) incomeByMain.set(m.id, (incomeByMain.get(m.id) || 0) + a);
    } else if (t.type === 'expense' || t.type === 'refund') {
      const signed = t.type === 'expense' ? a : -a;
      if (t.type === 'expense') expense += a; else refunds += a;
      const m = mainOf(t.category_id);
      if (m) byMain.set(m.id, (byMain.get(m.id) || 0) + signed);
    }
  }
  return { income, expense, refunds, netExpense: expense - refunds, balance: income - (expense - refunds), byMain, incomeByMain };
}

/* ---------------------------------------------------------------------
   Presupuestos (igual que la vista budget_status)
   status: 'ok' | 'warn' | 'over'
   --------------------------------------------------------------------- */
export function budgetStatus(budgets, txs, categories, ym, warnPct = 80) {
  const { byMain } = monthSummary(txs, categories, ym);
  const catById = new Map(categories.map((c) => [c.id, c]));
  const month = ym + '-01';
  const rows = alive(budgets)
    .filter((b) => b.month === month)
    .map((b) => {
      const budget = toCents(b.amount);
      const spent = byMain.get(b.category_id) || 0;
      const pct = budget > 0 ? (spent / budget) * 100 : null;
      let status = 'ok';
      if (spent > budget) status = 'over';
      else if (budget > 0 && pct >= warnPct) status = 'warn';
      return { budget: b, category: catById.get(b.category_id), budgetCents: budget, spent, pct, status };
    })
    .filter((r) => r.category);
  rows.sort((a, b) => (b.pct ?? -1) - (a.pct ?? -1));
  const totalBudget = rows.reduce((s, r) => s + r.budgetCents, 0);
  const totalSpent = rows.reduce((s, r) => s + r.spent, 0);
  // Gasto en categorías sin presupuesto este mes
  const budgeted = new Set(rows.map((r) => r.budget.category_id));
  let outside = 0;
  for (const [id, v] of byMain) if (!budgeted.has(id)) outside += v;
  return { rows, totalBudget, totalSpent, outside };
}

/* ---------------------------------------------------------------------
   Recordatorios
   Un recordatorio se considera pagado si existe, dentro de la ventana de
   búsqueda alrededor del día de vencimiento, un movimiento que coincide:
     - por categoría: un gasto de esa subcategoría (o de sus hijas);
     - por cuenta: una transferencia hacia esa cuenta (pago de tarjeta o préstamo).
   status: 'paid' | 'overdue' | 'soon' | 'scheduled'
   --------------------------------------------------------------------- */
export function reminderStatus(reminders, txs, categories, ym, today) {
  const { byId } = categoryIndex(categories);
  const matchesCategory = (t, catId) => {
    if (!catId || t.type !== 'expense') return false;
    if (t.category_id === catId) return true;
    const c = byId.get(t.category_id);
    return !!c && c.parent_id === catId;
  };
  const live = alive(txs);
  return alive(reminders)
    .filter((r) => r.active !== false)
    .map((r) => {
      const day = Math.min(r.due_day, daysInMonth(ym));
      const due = `${ym}-${String(day).padStart(2, '0')}`;
      const from = addDays(due, -(r.search_days_before ?? 3));
      const to = addDays(due, r.search_days_after ?? 5);
      const paidTx = live.find((t) => t.date >= from && t.date <= to && (
        matchesCategory(t, r.match_category_id) ||
        (r.match_account_id && t.type === 'transfer' && t.to_account_id === r.match_account_id)
      ));
      const days = diffDays(today, due);   // >0 faltan días, <0 ya pasó
      let status;
      if (paidTx) status = 'paid';
      else if (days < 0) status = 'overdue';
      else if (days <= (r.warn_days_before ?? 1)) status = 'soon';
      else status = 'scheduled';
      return { reminder: r, due, days, status, paidTx };
    })
    .sort((a, b) => a.due.localeCompare(b.due));
}
