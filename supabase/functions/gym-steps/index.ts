// Gym: daily step count from an iPhone Shortcut.
//   GET/POST .../gym-steps?household=CODE&who=julian&steps=8421[&date=YYYY-MM-DD]
// Stores {date: steps} in gym_docs under "s:<who>" (kept for ~800 days); the app reads it through its normal sync.
const SB = Deno.env.get("SUPABASE_URL");
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const H = { apikey: KEY, Authorization: "Bearer " + KEY, "Content-Type": "application/json" };
const J = { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" };
const reply = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: J });

function londonDay(d: Date) {
  const p: Record<string, string> = {};
  new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(d).forEach((x) => { p[x.type] = x.value; });
  return p.year + "-" + p.month + "-" + p.day;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: { ...J, "Access-Control-Allow-Headers": "*" } });
  const u = new URL(req.url);
  let q: Record<string, string> = Object.fromEntries(u.searchParams);
  if (req.method === "POST") { try { q = { ...q, ...(await req.json()) }; } catch (_) { /* query only */ } }
  const home = String(q.household || "").trim(), who = String(q.who || "").trim().toLowerCase();
  const steps = Math.round(Number(String(q.steps || "").replace(/[, ]/g, "")));
  if (!home || (who !== "julian" && who !== "viv")) return reply({ error: "household and who (julian or viv) are required" }, 400);
  if (!(steps >= 0 && steps < 200000)) return reply({ error: "steps must be a number" }, 400);
  let day = /^\d{4}-\d{2}-\d{2}$/.test(String(q.date || "")) ? String(q.date) : londonDay(new Date());
  try {
    const k = "s:" + who, h = encodeURIComponent(home);
    // only known households: it must already have rows
    const known = await fetch(SB + "/rest/v1/gym_docs?select=k&household=eq." + h + "&limit=1", { headers: H });
    if (!known.ok || !(await known.json()).length) return reply({ error: "unknown household" }, 403);
    const cur = await (await fetch(SB + "/rest/v1/gym_docs?select=data&household=eq." + h + "&k=eq." + encodeURIComponent(k), { headers: H })).json();
    const data: Record<string, number> = (cur[0] && cur[0].data) || {};
    data[day] = steps;
    const keep = Object.keys(data).sort().slice(-800), out: Record<string, number> = {};
    keep.forEach((d) => { out[d] = data[d]; });
    const w = await fetch(SB + "/rest/v1/gym_docs?on_conflict=household,k", {
      method: "POST", headers: { ...H, Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify([{ household: home, k: k, data: out, updated_at: new Date().toISOString() }]),
    });
    if (!w.ok) return reply({ error: "write failed " + w.status }, 500);
    return reply({ ok: true, who: who, date: day, steps: steps });
  } catch (e) {
    return reply({ error: String((e as Error).message || e) }, 500);
  }
});
