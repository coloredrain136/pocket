// Pocket — Muse's daily post (pocket-1). Muse runs at 8:00 AM, reads Plaid, and sends this.
//
//   POST /api/muse        header x-pocket-muse-key: <POCKET_MUSE_KEY>
//   body {
//     checking: 1234.56,            checking balance right now
//     spent_week: 210.40,           spent since Monday (positive number)
//     paid: [ { item: "Spectrum", amount: 20.00, date: "2026-11-01", ref: "plaid-txn-id" }, ... ]
//   }
//   item can be the Pocket bill's exact name, its id, or the bank's description (matched on match_words).
//
//   200 { ok, day, marked:[{item, cycle}], already:[...], unknown:[...] }
//   Safe to send the same payment again: the same item + cycle (or same date + amount, or ref) is one mark.
//   Anything that doesn't match a bill is logged and ignored (subs are autopay and never need marks).
const P = require('./_lib/pocket');

const num = (v) => (v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : NaN);

function matchItem(billsList, text) {
  const t = String(text || '').trim().toLowerCase();
  if (!t) return null;
  let hit = billsList.find((i) => i.id === t) || billsList.find((i) => i.name.toLowerCase() === t);
  if (hit) return hit;
  // Bank description: the bill whose longest match word appears. Ties between two bills = no match.
  let best = null, bestLen = 0, tie = false;
  for (const i of billsList) {
    for (const w of i.match_words || []) {
      const x = String(w).trim().toLowerCase();
      if (!x || t.indexOf(x) < 0) continue;
      if (x.length > bestLen) { best = i; bestLen = x.length; tie = false; }
      else if (x.length === bestLen && best && best.id !== i.id) tie = true;
    }
  }
  return tie ? null : best;
}

// Which cycle a payment on `date` pays: the earliest unpaid cycle whose pay-on is no more than
// 10 days after the payment (so paying Oct 29 counts for Nov 1, and a late Nov 10 payment still counts for Nov).
function cycleFor(item, payments, date) {
  let c = P.monthOf(item.starts_on || date);
  const last = P.addMonths(P.monthOf(date), 1);
  for (; c <= last; c = P.addMonths(c, 1)) {
    const { pay_on } = P.cycleDates(item, c);
    if (P.daysBetween(date, pay_on) > P.EARLY_DAYS) break;
    if (!payments.some((p) => p.item_id === item.id && p.cycle === c)) return c;
  }
  return null;
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const key = process.env.POCKET_MUSE_KEY;
  if (!key) return res.status(503).json({ error: 'not_configured', message: 'POCKET_MUSE_KEY is not set.' });
  if (!P.safeEqual(req.headers['x-pocket-muse-key'], key)) return res.status(401).json({ error: 'bad_key' });
  if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
  const db = P.sb();
  if (!db) return res.status(503).json({ error: 'not_configured' });

  let b;
  try { b = P.body(req); } catch (e) { return res.status(400).json({ error: 'bad_body', message: 'Body must be JSON.' }); }
  const checking = num(b.checking), spent = num(b.spent_week);
  if (Number.isNaN(checking) || Number.isNaN(spent)) return res.status(400).json({ error: 'bad_body', message: 'checking and spent_week must be numbers.' });
  const paid = Array.isArray(b.paid) ? b.paid : [];

  try {
    const now = Date.now(), day = P.todayStr(now);
    const items = await db.get('pocket_items?select=*&active=eq.true&kind=eq.bill');
    const payments = await db.get('pocket_payments?select=item_id,cycle,paid_on,amount,ref&order=cycle.desc&limit=500');

    const marked = [], already = [], unknown = [];
    for (const p of paid) {
      const date = /^\d{4}-\d{2}-\d{2}$/.test(String(p && p.date)) ? p.date : day;
      const amount = num(p && p.amount);
      const item = matchItem(items, p && p.item);
      if (!item) { unknown.push({ item: String((p && p.item) || '').slice(0, 120), amount, date }); continue; }
      const dup = payments.find((x) => x.item_id === item.id &&
        ((p.ref && x.ref === String(p.ref)) || (x.paid_on === date && (amount == null || Number(x.amount) === amount))));
      if (dup) { already.push({ item: item.name, cycle: dup.cycle.slice(0, 7) }); continue; }
      const cycle = cycleFor(item, payments, date);
      if (!cycle) { already.push({ item: item.name, cycle: null }); continue; }
      const row = { item_id: item.id, cycle, paid_on: date, amount: amount == null ? item.amount : amount, source: 'muse', ref: p.ref ? String(p.ref).slice(0, 120) : null };
      const ins = await db.insert('pocket_payments?on_conflict=item_id,cycle', [row], 'resolution=ignore-duplicates,return=representation');
      payments.push(row);
      (ins && ins.length ? marked : already).push({ item: item.name, cycle: cycle.slice(0, 7) });
    }
    if (unknown.length) console.log('pocket muse: unmatched', JSON.stringify(unknown));

    await db.upsert('pocket_snapshot', [{
      day, checking, spent_week: spent, posted_at: new Date(now).toISOString(),
      raw: { checking, spent_week: spent, paid, unknown }
    }], 'day');

    res.status(200).json({ ok: true, version: P.VERSION, day, marked, already, unknown });
  } catch (e) {
    res.status(502).json({ error: 'supabase', message: e.message });
  }
};
