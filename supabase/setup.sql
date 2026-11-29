-- Gym: reminders. Run once in Supabase > SQL Editor > New query > Run.
-- Also gives the gym app its permission on gym_docs (the sync fix), so this is the only SQL needed.

-- 1. Each phone that turned reminders on (separate from Kitchen Table's kt_push, so nobody gets doubles)
create table if not exists gym_push (
  id bigserial primary key,
  household text not null,
  who text not null,
  endpoint text not null unique,
  sub jsonb not null,
  created_at timestamptz not null default now()
);
alter table gym_push enable row level security;
drop policy if exists "anon all" on gym_push;
create policy "anon all" on gym_push for all to anon using (true) with check (true);

-- 2. Remembers what was already sent today (server only)
create table if not exists gym_push_log (
  household text not null,
  day date not null,
  who text not null,
  kind text not null,
  sent_at timestamptz not null default now(),
  primary key (household, day, who, kind)
);
alter table gym_push_log enable row level security;

-- 3. Wake the function every 5 minutes
create extension if not exists pg_cron;
create extension if not exists pg_net;
select cron.unschedule('gym-reminders') where exists (select 1 from cron.job where jobname = 'gym-reminders');
select cron.schedule(
  'gym-reminders', '*/5 * * * *',
  $$ select net.http_post(
       url := 'https://YOUR-PROJECT-REF.supabase.co/functions/v1/gym-reminders',
       headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer YOUR-ANON-KEY'),
       body := '{}'::jsonb
     ) $$
);

-- 4. Permissions
grant usage on schema public to service_role;
grant all on public.gym_push to service_role;
grant all on public.gym_push_log to service_role;
grant select on public.gym_docs to service_role;
grant usage on schema public to anon;
grant select, insert, update, delete on public.gym_push to anon;
grant select, insert, update, delete on public.gym_docs to anon;
grant usage, select on all sequences in schema public to anon;
grant usage, select on all sequences in schema public to service_role;
