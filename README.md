# Pocket

Joe's iPhone widgets for bills, subs and money (plus his Glance schedule), built in Scriptable.
This repo is only the server: Vercel functions in `api/`, no pages. The widget script, `pocket.js`,
lives in iCloud Drive/Scriptable on the iPhone.

## Files
| File | What it is |
|---|---|
| `api/widget.js` | `GET` feed for the widgets: bills with their state, subs, money. Since pocket-24 bills, subs and payments come from Ledger (`ledger_*`). Header `x-pocket-key` |
| `api/muse.js` | `POST` from Muse at 8:00 AM: balance, spent this week, paid bills. Header `x-pocket-muse-key` |
| `api/paid.js` | `POST` from a widget tap: mark a bill paid by hand (or undo). Header `x-pocket-key` |
| `api/_lib/pocket.js` | Shared helpers: bill cycles, subs, money, Supabase (not a route) |
| `version.json` | Current build, checked after each deploy |

## Env vars (Vercel → Settings → Environment Variables)
| Name | Value |
|---|---|
| `POCKET_KEY` | Long random secret. Same value in the iPhone keychain as `pocket_key` |
| `POCKET_MUSE_KEY` | Long random secret. Only Muse has it |
| `SUPABASE_URL` | Builds project URL |
| `SUPABASE_SECRET_KEY` | Builds secret key (`sb_secret_…`) |
| `POCKET_TZ` | Optional. Defaults to `America/Detroit` |

**Env var changes need a Redeploy.**

## Rules
- Bills show once their pay-on date (the 1st) is 14 days away or less. Paid = green until the due date, then gone. Unpaid past due = red Overdue until paid.
- A payment counts for the earliest unpaid cycle whose pay-on is no more than 10 days after it.
- Subs are autopay: they drop off once the charge date passes. No fixed day = in the monthly total only.
- Every amount shows rounded up to the dollar.
