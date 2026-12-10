// Pocket — mark a bill paid by hand (pocket-1; pocket-24: writes Ledger's ledger_bill_payments). The backup for when Muse misses one.
//
//   POST /api/paid        header x-pocket-key: <POCKET_KEY>
//   body { item_id, cycle:'YYYY-MM' }               → marks it paid ("Paid · You")
//   body { item_id, cycle:'YYYY-MM', undo:true }    → removes a mark you made (Muse's marks stay)
//   200 { ok, state:'paid'|'already_paid'|'unpaid' }
const P = require('./_lib/pocket');

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const key = process.env.POCKET_KEY;
  if (!key) return res.status(503).json({ error: 'not_configured' });
  if (!P.safeEqual(P.keyOf(req, 'x-pocket-key'), key)) return res.status(401).json({ error: 'bad_key' });
  if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
  const db = P.sb();
  if (!db) return res.status(503).json({ error: 'not_configured' });

  let b;
  try { b = P.body(req); } catch (e) { return res.status(400).json({ error: 'bad_body' }); }
  const id = String(b.item_id || ''), cycleM = String(b.cycle || '');
  if (!/^[a-z0-9_-]{1,40}$/i.test(id) || !/^\d{4}-\d{2}$/.test(cycleM)) return res.status(400).json({ error: 'bad_body' });
  const cycle = cycleM + '-01';

  try {
    const bills = await db.get('ledger_bills?select=id,amount&id=eq.' + encodeURIComponent(id));
    if (!bills.length) return res.status(404).json({ error: 'not_found' });
    if (b.undo) {
      await db.del('ledger_bill_payments?bill_id=eq.' + encodeURIComponent(id) + '&cycle=eq.' + cycle + '&source=eq.you');
      return res.status(200).json({ ok: true, state: 'unpaid' });
    }
    const rows = await db.insert('ledger_bill_payments?on_conflict=bill_id,cycle', [{
      bill_id: id, cycle, paid_on: P.todayStr(), amount: bills[0].amount, source: 'you'
    }], 'resolution=ignore-duplicates,return=representation');
    res.status(200).json({ ok: true, state: rows && rows.length ? 'paid' : 'already_paid' });
  } catch (e) {
    res.status(502).json({ error: 'supabase', message: e.message });
  }
};
