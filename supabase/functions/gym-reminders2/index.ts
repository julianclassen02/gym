// Gym accounts: phone reminders for every home. Runs every 5 minutes (pg_cron). At most once a day each:
//  - "Start logging" 5 minutes before a planned gym session or run
//  - a weigh-in nudge at the time the app works out from the shifts, until a weight is logged that day
//  - an evening creatine reminder, only for people who turned creatine on
// Each push goes only to that person's own phones (gym2_push.slot). Reads the plan the app saves ("link").
import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
webpush.setVapidDetails(Deno.env.get("VAPID_SUBJECT") || "mailto:gym@example.com", Deno.env.get("VAPID_PUBLIC")!, Deno.env.get("VAPID_PRIVATE")!);

const LEAD = 5, WORKOUT_WINDOW = 25, WEIGH_AT = 9 * 60, WEIGH_WINDOW = 120;
const CREATINE_AT = 22 * 60 + 30, CREATINE_LATEST = 23 * 60 + 30, CREATINE_WINDOW = 120;
function londonNow(d: Date) {
  const p: Record<string, string> = {};
  new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(d).forEach((x) => { p[x.type] = x.value; });
  return { iso: p.year + "-" + p.month + "-" + p.day, min: (+p.hour) * 60 + (+p.minute) };
}
function hm(m: number) { return String(Math.floor(m / 60) % 24).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0"); }
// deno-lint-ignore no-explicit-any
function decide(by: Record<string, any>, people: string[], now: { iso: string; min: number }) {
  // deno-lint-ignore no-explicit-any
  const out: any[] = [];
  people.forEach((who) => {
    const link = by.link && by.link.people && by.link.people[who];
    // deno-lint-ignore no-explicit-any
    const day = link && (link.next7 || []).find((d: any) => d.date === now.iso && (d.kind === "gym" || d.kind === "run") && d.from != null);
    const prof = by["p:" + who] || {};
    const log = by["l:" + who + ":" + now.iso];
    const logged = log && (log.finished || (log.entries && log.entries.length));
    if (day && !logged && prof.remWorkout !== false) {
      const at = day.from - LEAD;
      if (now.min >= at && now.min < at + WORKOUT_WINDOW && now.min < day.from + 60) {
        const gym = day.kind === "gym";
        out.push({ who, kind: "workout", title: (gym ? "Gym" : "Run") + " at " + hm(day.from), body: gym ? (day.name || "Workout") + ". Tap to start logging." : "Easy run. Tap when you're done.", url: "./#log", tag: "gym-workout" });
      }
    }
    const w = by["w:" + who] || {};
    // deno-lint-ignore no-explicit-any
    const today = link && (link.next7 || []).find((d: any) => d.date === now.iso);
    const at = today && typeof today.wake === "number" ? today.wake : WEIGH_AT;
    if (prof.remWeigh !== false && !(w[now.iso] > 0) && at >= 0 && now.min >= at && now.min < at + WEIGH_WINDOW) {
      out.push({ who, kind: "weigh", title: "Weigh-in", body: "Time for your weekly weigh-in.", url: "./#weigh", tag: "gym-weigh" });
    }
    const creatine = prof.creatine != null ? !!prof.creatine : who === "julian";
    if (creatine && !(today && today.kind === "away")) {
      let cat = CREATINE_AT;
      if (today && today.kind === "gym" && today.from != null) {
        const end = today.from + (+today.mins || 60) + 30;
        if (end > cat) cat = Math.min(end, CREATINE_LATEST);
      }
      if (now.min >= cat && now.min < cat + CREATINE_WINDOW) out.push({ who, kind: "creatine", title: "Creatine", body: "Time to take your creatine.", url: "./", tag: "gym-creatine" });
    }
  });
  return out;
}
// deno-lint-ignore no-explicit-any
async function pushTo(subs: any[], payload: unknown) {
  let ok = 0;
  for (const s of subs) {
    try { await webpush.sendNotification(s.sub, JSON.stringify(payload)); ok++; }
    catch (e) { const c = (e as { statusCode?: number }).statusCode; if (c === 404 || c === 410) await sb.from("gym2_push").delete().eq("id", s.id); }
  }
  return ok;
}
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" };
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const url = new URL(req.url), now = londonNow(new Date());
  // deno-lint-ignore no-explicit-any
  const out: any = { now, homes: [] };
  try {
    const { data: subs, error } = await sb.from("gym2_push").select("id,home_id,slot,sub").limit(2000);
    if (error) throw new Error(error.message);
    // deno-lint-ignore no-explicit-any
    const byHome: Record<string, any[]> = {};
    (subs || []).forEach((s) => { (byHome[s.home_id] = byHome[s.home_id] || []).push(s); });
    const claim = async (home: string, who: string, kind: string, at?: string) => {
      const r = await sb.from("gym2_push_log").upsert({ home_id: home, day: now.iso, who, kind, ...(at ? { sent_at: at } : {}) }, { onConflict: "home_id,day,who,kind", ignoreDuplicates: true }).select();
      return !r.error && (r.data || []).length > 0;
    };
    for (const home of Object.keys(byHome)) {
      const mine = byHome[home];
      const weighed = async (who: string) => {
        const r = await sb.from("gym2_docs").select("data").eq("home_id", home).eq("k", "w:" + who).maybeSingle();
        return !!(r.data && r.data.data && r.data.data[now.iso] > 0);
      };
      const sendWeigh = async (who: string) => {
        if (await weighed(who)) return 0;
        const pr = await sb.from("gym2_docs").select("data").eq("home_id", home).eq("k", "p:" + who).maybeSingle();
        if (pr.data && pr.data.data && pr.data.data.remWeigh === false) return 0;
        if (!(await claim(home, who, "weigh"))) return 0;
        return await pushTo(mine.filter((s) => s.slot === who), { title: "Weigh-in", body: "Good morning. Time to weigh in.", url: "./#weigh", tag: "gym-weigh" });
      };
      if (url.searchParams.get("test") === "1") {
        const who = url.searchParams.get("who");
        out.homes.push({ test: true, sent: await pushTo(mine.filter((s) => !who || s.slot === who), { title: "Gym", body: "Reminders are working.", url: "./", tag: "gym-test" }) });
        continue;
      }
      if (url.searchParams.get("weigh") === "1") {
        const who = url.searchParams.get("who") || "";
        if (!mine.some((s) => s.slot === who)) continue;
        const delay = Math.max(0, Math.min(120, parseInt(url.searchParams.get("delay") || "0", 10) || 0));
        // deno-lint-ignore no-explicit-any
        const row: any = { weigh: true, who, delay, sent: 0 };
        if (now.min < 4 * 60 || now.min >= 11 * 60) row.why = "outside the morning window";
        else if (await weighed(who)) row.why = "already weighed today";
        else if (delay === 0) row.sent = await sendWeigh(who);
        else row.queued = await claim(home, who, "weigh-wait", new Date(Date.now() + delay * 60000).toISOString());
        out.homes.push(row);
        continue;
      }
      const due = await sb.from("gym2_push_log").select("who").eq("home_id", home).eq("day", now.iso).eq("kind", "weigh-wait").lte("sent_at", new Date().toISOString());
      for (const d of due.data || []) {
        await sendWeigh(d.who);
        await sb.from("gym2_push_log").delete().eq("home_id", home).eq("day", now.iso).eq("who", d.who).eq("kind", "weigh-wait");
      }
      const people = Array.from(new Set(mine.map((s) => s.slot as string)));
      // deno-lint-ignore no-explicit-any
      const by: Record<string, any> = {};
      const docs = await sb.from("gym2_docs").select("k,data").eq("home_id", home).or("k.eq.link,k.like.w:*,k.like.p:*,k.like.l:%:" + now.iso).limit(2000);
      (docs.data || []).forEach((r) => { by[r.k] = r.data; });
      const todo = decide(by, people, now);
      const row = { todo: todo.map((t) => t.who + ":" + t.kind), sent: 0 };
      if (url.searchParams.get("dry") === "1") { out.homes.push(row); continue; }
      for (const t of todo) {
        if (await claim(home, t.who, t.kind)) row.sent += await pushTo(mine.filter((s) => s.slot === t.who), { title: t.title, body: t.body, url: t.url, tag: t.tag });
      }
      out.homes.push(row);
    }
  } catch (e) {
    out.error = String((e as Error).message || e);
    return new Response(JSON.stringify(out), { status: 500, headers: { "Content-Type": "application/json", ...CORS } });
  }
  return new Response(JSON.stringify(out), { headers: { "Content-Type": "application/json", ...CORS } });
});
