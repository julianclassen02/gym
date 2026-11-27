# Gym

Training schedule built around your shifts, a simple logger, weekly sets per muscle and strength trends.
No build step. Files: index.html, sw.js, manifest.webmanifest, icon-180.png, icon-512.png.

Host on GitHub Pages: new repo (for example `gym`), Settings > Pages > Deploy from branch > main / root.
On iPhone: open the Pages address in Safari > Share > Add to Home Screen.

## Sync (same Supabase project as Kitchen Table)

Run this once in Supabase > SQL Editor. It only adds a new table; Kitchen Table is not touched.

```sql
create table gym_docs (
  household text not null,
  k text not null,
  data jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (household, k)
);
alter table gym_docs enable row level security;
create policy "anon all" on gym_docs for all to anon using (true) with check (true);
```

- Shifts are read from Kitchen Table's `kt_docs` table with the same household code. Edits made in the gym app are written back in the same shape.
- Because the gym app is served from the same github.io address as Kitchen Table, it picks up Kitchen Table's saved connection automatically. Otherwise use Me > Sync, or the setup link.
- Gym data (calibration, logs, weigh-ins, plans, kit) lives in `gym_docs`.
- The row `link` in `gym_docs` holds the signals Kitchen Table can read later: weight trend, hard-session days, hunger log.
