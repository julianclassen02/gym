// Gym: phone reminders. Runs every 5 minutes (pg_cron) and sends, at most once a day each:
//  - "Start logging" 15 minutes before a planned gym session or run
//  - a daily weigh-in nudge at the time the app works out from the shifts (link.next7[].wake: 45 min before Viv's early start,
//    an hour before Julian's start if earlier than 09:00, otherwise 09:00; none the morning after a night away),
//    and only until a weight has been logged that day
// It reads the plan the app saves in gym_docs ("link"), so it follows whatever the app shows.
import webpush from "npm:web-push@3.6.7";

const SB = Deno.env.get("SUPABASE_URL");
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const H = { apikey: KEY, Authorization: "Bearer " + KEY, "Content-Type": "application/json" };

webpush.setVapidDetails(
  Deno.env.get("VAPID_SUBJECT") || "mailto:gym@example.com",
  Deno.env.get("VAPID_PUBLIC"),
  Deno.env.get("VAPID_PRIVATE"),
);

async function rest(path, opt) {
  const r = await fetch(SB + "/rest/v1/" + path, Object.assign({ headers: H }, opt || {}));
  if (!r.ok) throw new Error(path + " " + r.status + " " + (await r.text()).slice(0, 200));
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}

// ===== CORE START =====
const PEOPLE = ["julian", "viv"];
const LEAD = 15;          // minutes before the session
const WORKOUT_WINDOW = 25; // keep trying for this long after the reminder time (a missed cron run)
const WEIGH_AT = 9 * 60;   // used when the app has not saved a time for the day
const WEIGH_WINDOW = 120;  // keep trying for two hours
function londonNow(d) {
  const p = {};
  new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(d).forEach((x) => { p[x.type] = x.value; });
  return { iso: p.year + "-" + p.month + "-" + p.day, min: (+p.hour) * 60 + (+p.minute) };
}
function addDays(iso, n) {
  const p = iso.split("-").map(Number), d = new Date(Date.UTC(p[0], p[1] - 1, p[2] + n));
  return d.getUTCFullYear() + "-" + String(d.getUTCMonth() + 1).padStart(2, "0") + "-" + String(d.getUTCDate()).padStart(2, "0");
}
function hm(m) { return String(Math.floor(m / 60) % 24).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0"); }
// Decide what to send right now. Pure: no network. rows = gym_docs rows (k, data).
function decide(rows, now) {
  const by = {};
  rows.forEach((r) => { by[r.k] = r.data; });
  const out = [];
  PEOPLE.forEach((who) => {
    // 1. a planned session today that has not been logged yet
    const link = by.link && by.link.people && by.link.people[who];
    const day = link && (link.next7 || []).find((d) => d.date === now.iso && (d.kind === "gym" || d.kind === "run") && d.from != null);
    const log = by["l:" + who + ":" + now.iso];
    const logged = log && (log.finished || (log.entries && log.entries.length));
    if (day && !logged) {
      const at = day.from - LEAD;
      if (now.min >= at && now.min < at + WORKOUT_WINDOW && now.min < day.from + 60) {
        const gym = day.kind === "gym";
        out.push({
          who: who, kind: "workout",
          title: (gym ? "Gym" : "Run") + " at " + hm(day.from),
          body: gym ? (day.name || "Workout") + ". Tap to start logging." : "Easy run. Tap when you're done.",
          url: "./#log", tag: "gym-workout",
        });
      }
    }
    // 2. weekly weigh-in
    const w = by["w:" + who] || {};
    const due = !(w[now.iso] > 0);
    // the app works out each morning's time from the shifts (wake); -1 = none, e.g. the morning after a night away
    const today = link && (link.next7 || []).find((d) => d.date === now.iso);
    const at = today && typeof today.wake === "number" ? today.wake : WEIGH_AT;
    if (due && at >= 0 && now.min >= at && now.min < at + WEIGH_WINDOW) {
      out.push({ who: who, kind: "weigh", title: "Weigh-in", body: "Time for your weekly weigh-in.", url: "./#weigh", tag: "gym-weigh" });
    }
  });
  return out;
}
// ===== CORE END =====

async function pushTo(subs, payload) {
  let ok = 0;
  for (const s of subs) {
    try { await webpush.sendNotification(s.sub, JSON.stringify(payload)); ok++; }
    catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) await rest("gym_push?id=eq." + s.id, { method: "DELETE" }).catch(() => {});
    }
  }
  return ok;
}

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" };
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const url = new URL(req.url);
  const now = londonNow(new Date());
  const out = { now: now, households: [] };
  try {
    const subs = await rest("gym_push?select=id,household,who,sub&limit=1000");
    const byHome = {};
    subs.forEach((s) => { (byHome[s.household] = byHome[s.household] || []).push(s); });
    for (const home of Object.keys(byHome)) {
      const mine = byHome[home];
      if (url.searchParams.get("test") === "1") {
        const who = url.searchParams.get("who");
        const sent = await pushTo(mine.filter((s) => !who || s.who === who), { title: "Gym", body: "Reminders are working.", url: "./", tag: "gym-test" });
        out.households.push({ home: home, test: true, sent: sent });
        continue;
      }
      const k = (x) => encodeURIComponent(x);
      const claimSlot = async (who, kind, at) => {
        const body = { household: home, day: now.iso, who: who, kind: kind };
        if (at) body.sent_at = at;
        const c = await fetch(SB + "/rest/v1/gym_push_log?on_conflict=household,day,who,kind", {
          method: "POST", headers: Object.assign({}, H, { Prefer: "resolution=ignore-duplicates,return=representation" }), body: JSON.stringify(body),
        });
        return c.ok ? (await c.json()).length > 0 : false;
      };
      const weighedToday = async (who) => {
        const r = await rest("gym_docs?select=data&household=eq." + k(home) + "&k=eq." + k("w:" + who));
        return !!(r[0] && r[0].data && r[0].data[now.iso] > 0);
      };
      const sendWeigh = async (who) => {
        if (await weighedToday(who)) return 0;
        if (!(await claimSlot(who, "weigh"))) return 0;
        return await pushTo(mine.filter((s) => s.who === who), { title: "Weigh-in", body: "Good morning. Time to weigh in.", url: "./#weigh", tag: "gym-weigh" });
      };
      // Shortcut hook: the alarm was just stopped. Queue the weigh-in for ?delay= minutes later (default 0 = now).
      if (url.searchParams.get("weigh") === "1") {
        const who = url.searchParams.get("who");
        const delay = Math.max(0, Math.min(120, parseInt(url.searchParams.get("delay") || "0", 10) || 0));
        const row = { home: home, weigh: true, who: who, delay: delay, sent: 0 };
        if (now.min < 4 * 60 || now.min >= 11 * 60) row.why = "outside the morning window";
        else if (await weighedToday(who)) row.why = "already weighed today";
        else if (delay === 0) row.sent = await sendWeigh(who);
        else row.queued = await claimSlot(who, "weigh-wait", new Date(Date.now() + delay * 60000).toISOString());
        out.households.push(row);
        continue;
      }
      // queued weigh-ins that are now due
      const due = await rest("gym_push_log?select=who&household=eq." + k(home) + "&day=eq." + now.iso + "&kind=eq.weigh-wait&sent_at=lte." + k(new Date().toISOString()));
      for (const d of due) {
        await sendWeigh(d.who);
        await rest("gym_push_log?household=eq." + k(home) + "&day=eq." + now.iso + "&who=eq." + d.who + "&kind=eq.weigh-wait", { method: "DELETE" }).catch(() => {});
      }
      const rows = await rest("gym_docs?select=k,data&household=eq." + k(home) +
        "&or=(k.eq.link,k.like.w:*,k.eq.l:julian:" + now.iso + ",k.eq.l:viv:" + now.iso + ")&limit=2000");
      const todo = decide(rows, now);
      const row = { home: home, todo: todo.map((t) => t.who + ":" + t.kind), sent: 0 };
      if (url.searchParams.get("dry") === "1") { out.households.push(row); continue; }
      for (const t of todo) {
        // once a day per person per kind: claim the slot first, so two runs can't both send
        const claim = await fetch(SB + "/rest/v1/gym_push_log?on_conflict=household,day,who,kind", {
          method: "POST", headers: Object.assign({}, H, { Prefer: "resolution=ignore-duplicates,return=representation" }),
          body: JSON.stringify({ household: home, day: now.iso, who: t.who, kind: t.kind }),
        });
        const claimed = claim.ok ? await claim.json() : [];
        if (claimed.length) row.sent += await pushTo(mine.filter((s) => s.who === t.who), { title: t.title, body: t.body, url: t.url, tag: t.tag });
      }
      out.households.push(row);
    }
  } catch (e) {
    out.error = String(e && e.message || e);
    return new Response(JSON.stringify(out), { status: 500, headers: Object.assign({ "Content-Type": "application/json" }, CORS) });
  }
  return new Response(JSON.stringify(out), { headers: Object.assign({ "Content-Type": "application/json" }, CORS) });
});
