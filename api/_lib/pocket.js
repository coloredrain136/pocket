// Pocket — shared server helpers (pocket-1). Files under api/_lib are not routes.
const crypto = require('crypto');

const VERSION = 'pocket-1';
const TZ = process.env.POCKET_TZ || 'America/Detroit';
const SHOW_DAYS = 14;    // a bill shows once its pay-on date is this close
const EARLY_DAYS = 10;   // a payment this many days before a pay-on date counts for that cycle

function safeEqual(a, b) {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/* ---------- Dates (plain "YYYY-MM-DD" strings, local to TZ) ---------- */
const fmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});
function wall(ms) {
  const p = {};
  for (const x of fmt.formatToParts(new Date(ms))) p[x.type] = x.value;
  return p.year + '-' + p.month + '-' + p.day + 'T' + (p.hour === '24' ? '00' : p.hour) + ':' + p.minute;
}
const todayStr = (now) => wall(now == null ? Date.now() : now).slice(0, 10);
const D = (s) => new Date(s + 'T12:00:00Z');
const ymd = (d) => d.toISOString().slice(0, 10);
function addDays(s, n) { const d = D(s); d.setUTCDate(d.getUTCDate() + n); return ymd(d); }
function addMonths(month1, n) { const d = D(month1); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + n); return ymd(d); }
const monthOf = (s) => s.slice(0, 8) + '01';
function onDay(month1, day) { // the given day in that month, clamped to its last day (31 → Nov 30)
  const d = D(month1), last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  return month1.slice(0, 8) + String(Math.min(day, last)).padStart(2, '0');
}
const daysBetween = (a, b) => Math.round((D(b) - D(a)) / 864e5);
const MO = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const short = (s) => MO[+s.slice(5, 7) - 1] + ' ' + (+s.slice(8, 10));
const up = (n) => Math.ceil(Number(n || 0) - 1e-9); // Joe wants cents rounded up everywhere

/* ---------- Bill cycles ---------- */
// A cycle is one month. Pay-on = the day Joe plans to pay (the 1st); due = the real due date.
function cycleDates(item, cycle) {
  const pay = item.pay_day || 1, due = item.due_day || pay;
  return { pay_on: onDay(cycle, pay), due: due >= pay ? onDay(cycle, due) : onDay(addMonths(cycle, 1), due) };
}

// What one bill shows right now: overdue > coming up (pay-on within 14 days) > paid (green until due).
function billRow(item, payments, today) {
  const first = monthOf(item.starts_on || today);
  let c = addMonths(monthOf(today), -3);
  if (c < first) c = first;
  const last = addMonths(monthOf(today), 1);
  let overdue = null, open = null, paid = null;
  for (; c <= last; c = addMonths(c, 1)) {
    const { pay_on, due } = cycleDates(item, c);
    const p = payments.find((x) => x.item_id === item.id && x.cycle === c);
    if (!p) {
      if (today > due) { if (!overdue) overdue = { c, pay_on, due }; }
      else if (daysBetween(today, pay_on) <= SHOW_DAYS && !open) open = { c, pay_on, due };
    } else if (today <= due) paid = { c, pay_on, due, p };
  }
  const pick = overdue || open || paid;
  if (!pick) return null;
  const state = pick === overdue ? 'overdue' : pick === open ? 'due' : 'paid';
  const by = state === 'paid' ? (pick.p.source === 'muse' ? 'Muse' : 'You') : null;
  return {
    id: item.id, name: item.name, amount: Number(item.amount), show_amount: up(item.amount),
    cycle: pick.c.slice(0, 7), pay_on: pick.pay_on, due: pick.due,
    due_label: 'Due ' + short(pick.due), days_to_due: daysBetween(today, pick.due),
    state, paid_by: by,
    label: state === 'paid' ? 'Paid · ' + by : state === 'overdue' ? 'Overdue' : 'Due ' + short(pick.due)
  };
}

function bills(items, payments, today) {
  const rows = items.filter((i) => i.active && i.kind === 'bill')
    .map((i) => billRow(i, payments, today)).filter(Boolean)
    .sort((a, b) => ((b.state === 'overdue') - (a.state === 'overdue')) || (a.due < b.due ? -1 : a.due > b.due ? 1 : 0));
  const unpaid = rows.filter((r) => r.state !== 'paid');
  const left = unpaid.reduce((s, r) => s + r.show_amount, 0);
  // Next pay-on date: the next 1st (or whichever pay day) that's still ahead.
  const pays = items.filter((i) => i.active && i.kind === 'bill').map((i) => {
    let c = monthOf(today), d = cycleDates(i, c).pay_on;
    if (d <= today) d = cycleDates(i, addMonths(c, 1)).pay_on;
    return d;
  }).sort();
  const nextPayOn = pays[0] || null;
  const payNow = unpaid.some((r) => r.pay_on <= today);
  return {
    rows, left, next_pay_on: nextPayOn,
    header: rows.length === 0 ? 'Bills · All Paid' : payNow ? 'Bills · Pay Now' : 'Bills · Pay On ' + short(unpaid.length ? unpaid.map((r) => r.pay_on).sort()[0] : nextPayOn),
    empty: rows.length === 0 ? 'All Paid · Next Pay On ' + (nextPayOn ? short(nextPayOn) : '—') : ''
  };
}

/* ---------- Subs (autopay; drop off once the charge date passes) ---------- */
function subs(items, today) {
  const list = items.filter((i) => i.active && i.kind === 'sub');
  const total = list.reduce((s, i) => s + up(i.amount), 0);
  const next = list.filter((i) => i.due_day).map((i) => {
    const first = monthOf(i.starts_on || today);
    let c = monthOf(today); if (c < first) c = first;
    let d = onDay(c, i.due_day);
    if (d < today) d = onDay(addMonths(c, 1), i.due_day);
    const n = daysBetween(today, d);
    return { id: i.id, name: i.name, amount: Number(i.amount), show_amount: up(i.amount), date: d, in_days: n,
      when: n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : 'in ' + n + 'd' };
  }).sort((a, b) => a.in_days - b.in_days || (a.name < b.name ? -1 : 1));
  return { total, count: list.length, next, no_fixed_day: list.filter((i) => !i.due_day).map((i) => i.name) };
}

/* ---------- Money (from Muse's 8 AM post) ---------- */
function money(snap, billsOut, now) {
  if (!snap) return { has: false, label: 'Waiting On Muse' };
  const posted = Date.parse(snap.posted_at);
  const ageH = (now - posted) / 36e5;
  const w = wall(posted), h = +w.slice(11, 13), m = w.slice(14, 16);
  const time = (h % 12 || 12) + ':' + m + ' ' + (h < 12 ? 'AM' : 'PM');
  const checking = snap.checking == null ? null : Number(snap.checking);
  return {
    has: true, day: snap.day, checking, spent_week: snap.spent_week == null ? null : Number(snap.spent_week),
    after_bills: checking == null ? null : Math.floor(checking) - billsOut.left,
    posted_at: snap.posted_at, age_h: Math.round(ageH * 10) / 10, stale: ageH > 24,
    as_of: 'As of ' + (w.slice(0, 10) === todayStr(now) ? '' : short(w.slice(0, 10)) + ', ') + time
  };
}

/* ---------- Supabase (REST, secret key, server only) ---------- */
function sb() {
  const url = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) return null;
  const headers = { apikey: key, 'Content-Type': 'application/json' };
  if (!key.startsWith('sb_')) headers.Authorization = 'Bearer ' + key; // legacy service_role key
  async function call(method, path, body, prefer) {
    const r = await fetch(url + '/rest/v1/' + path, {
      method, headers: prefer ? { ...headers, Prefer: prefer } : headers,
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const text = await r.text();
    const j = text ? JSON.parse(text) : null;
    if (!r.ok) throw new Error((j && j.message) || ('Supabase error ' + r.status));
    return j;
  }
  return {
    get: (path) => call('GET', path),
    insert: (table, rows, prefer) => call('POST', table, rows, prefer || 'return=representation'),
    upsert: (table, rows, onConflict) => call('POST', table + '?on_conflict=' + onConflict, rows, 'resolution=merge-duplicates,return=representation'),
    del: (path) => call('DELETE', path, undefined, 'return=representation')
  };
}

async function loadAll(db) {
  const [items, payments, snaps] = await Promise.all([
    db.get('pocket_items?select=*&active=eq.true&order=sort.asc,name.asc'),
    db.get('pocket_payments?select=item_id,cycle,paid_on,amount,source,ref&order=cycle.desc&limit=500'),
    db.get('pocket_snapshot?select=*&order=day.desc&limit=1')
  ]);
  return { items, payments, snap: snaps[0] || null };
}

function keyOf(req, header) { return req.headers[header] || (req.query && req.query.key) || ''; }
function body(req) { return typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {}); }

module.exports = {
  VERSION, TZ, SHOW_DAYS, EARLY_DAYS, safeEqual, wall, todayStr, addDays, addMonths, monthOf, onDay, daysBetween, short, up,
  cycleDates, billRow, bills, subs, money, sb, loadAll, keyOf, body
};
