// Pocket — widget feed (pocket-1; pocket-24 reads Ledger). Read-only. pocket.js (Scriptable) calls this.
//
//   GET /api/widget        header x-pocket-key: <POCKET_KEY>   (or ?key=)
//
//   200 { v:1, app:'pocket', version, tz, generated_at, today,
//         bills:{ header, left, next_pay_on, empty, rows:[{ id, name, show_amount, cycle, due, due_label, state, paid_by, label }] },
//         subs:{ total, count, next:[{ name, show_amount, date, in_days, when }], no_fixed_day:[names] },
//         money:{ has, checking, spent_week, after_bills, as_of, age_h, stale } }
//   All math happens here; the widget only formats. Amounts are rounded up to whole dollars.
const P = require('./_lib/pocket');

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const key = process.env.POCKET_KEY;
  if (!key) return res.status(503).json({ error: 'not_configured', message: 'POCKET_KEY is not set. Add it in Vercel, then Redeploy.' });
  if (!P.safeEqual(P.keyOf(req, 'x-pocket-key'), key)) return res.status(401).json({ error: 'bad_key' });
  if (req.method !== 'GET') return res.status(405).json({ error: 'method' });
  const db = P.sb();
  if (!db) return res.status(503).json({ error: 'not_configured', message: 'SUPABASE_URL / SUPABASE_SECRET_KEY are missing.' });

  try {
    const now = Date.now(), today = P.todayStr(now);
    const { items, payments, snap } = await P.loadAll(db);
    const b = P.bills(items, payments, today);
    res.status(200).json({
      v: 1, app: 'pocket', version: P.VERSION, tz: P.TZ, generated_at: new Date(now).toISOString(), today,
      bills: b, subs: P.subs(items, today), money: P.money(snap, b, now)
    });
  } catch (e) {
    res.status(502).json({ error: 'supabase', message: e.message });
  }
};
