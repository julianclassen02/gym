# Gym

Training schedule built around your shifts, a simple logger, weekly sets per muscle and strength trends.
No build step. Files: index.html, sw.js, manifest.webmanifest, icon-180.png, icon-512.png.

Host on GitHub Pages: new repo (for example `gym`), Settings > Pages > Deploy from branch > main / root.
On iPhone: open the Pages address in Safari > Share > Add to Home Screen.

## Sync (same Supabase project as Kitchen Table)

Sync is automatic: on open, every 20 seconds while the app is open, after each change, and when you come back to the app. There is nothing to press. Settings (gear, top right) > Household sync shows one status line (tap it to retry).

One-time setup in Supabase > SQL Editor (safe to run more than once; Kitchen Table is not touched):

```sql
create table if not exists gym_docs (
  household text not null,
  k text not null,
  data jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (household, k)
);
alter table gym_docs enable row level security;
drop policy if exists "anon all" on gym_docs;
create policy "anon all" on gym_docs for all to anon using (true) with check (true);
grant select, insert, update, delete on public.gym_docs to anon;
```

- The gym app always reuses Kitchen Table's saved connection (same github.io address, so same browser storage). Open Kitchen Table once on a phone and the gym app connects by itself. Settings > Household sync > Connection is only for the rare case it cannot: paste Kitchen Table's setup link (Kitchen > Settings > Copy setup link) and tap Save connection.
- Shifts are read from Kitchen Table's `kt_docs` table with the same household code. Edits made in the gym app are written back in the same shape.
- Gym data (calibration, logs, weigh-ins, edited session times) lives in `gym_docs`.
- The row `link` in `gym_docs` holds the signals Kitchen Table can read later: weight trend and hard-session days.

## Reminders
See supabase/SETUP.md for the one-time Supabase setup (SQL, the gym-reminders function, turning it on per phone).
