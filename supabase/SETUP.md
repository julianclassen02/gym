# Gym reminders: Supabase setup

Same Supabase project as Kitchen Table. The VAPID secrets are already there.

1. **SQL.** SQL Editor > New query. Paste `setup.sql`, replace `YOUR-PROJECT-REF` and `YOUR-ANON-KEY`, Run. This also fixes the sync permission on `gym_docs`.
2. **Function.** Edge Functions > Deploy a new function > Via Editor. Name it exactly `gym-reminders`, file `index.ts`, paste `functions/gym-reminders/index.ts`, turn **Verify JWT off**, Deploy.
3. **Each phone.** Open the gym app from the Home Screen icon > gear > Reminders > Turn on, then Send a test.

What it sends (Europe/London time, once a day each):
- 15 minutes before a planned gym session or run: "Gym at 17:30 · Full body A. Tap to start logging." Skipped if the session is already logged.
- Weigh-in, daily until a weight is logged that day: sent when your alarm is stopped (an iPhone Shortcut calls `.../functions/v1/gym-reminders?weigh=1&who=julian&delay=20`, 20 minutes later), or at 09:00 as a fallback.

Check without sending: `https://YOUR-PROJECT-REF.supabase.co/functions/v1/gym-reminders?dry=1` (with the anon key in the headers).

## Screenshot import (workout-from-image)

Reads a workout from screenshots on the Workouts tab (Workout ideas → From screenshot). It reuses the
`ANTHROPIC_API_KEY` secret Kitchen Table already stored in the same Supabase project, so there is nothing
new to add. Deploy `functions/workout-from-image/index.ts` with verify_jwt off (the function checks the
household code itself).
