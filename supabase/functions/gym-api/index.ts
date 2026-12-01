// gym-api: accounts, sessions and data access for the multi-user Gym app.
// Tables gym2_* are not readable by the public API keys; every request here is checked against a session token.
import { createClient } from "npm:@supabase/supabase-js@2";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
class Err extends Error { constructor(public code: string, public status = 400) { super(code); } }
const out = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });

const enc = new TextEncoder();
const hex = (b: ArrayBuffer | Uint8Array) => Array.from(new Uint8Array(b)).map((x) => x.toString(16).padStart(2, "0")).join("");
const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const rand = (n: number) => crypto.getRandomValues(new Uint8Array(n));
async function sha256(s: string) { return hex(await crypto.subtle.digest("SHA-256", enc.encode(s))); }
async function pbkdf2(pw: string, saltHex: string, iters: number) {
  const key = await crypto.subtle.importKey("raw", enc.encode(pw), "PBKDF2", false, ["deriveBits"]);
  const salt = new Uint8Array(saltHex.match(/../g)!.map((h) => parseInt(h, 16)));
  return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: iters }, key, 256));
}
function same(a: string, b: string) { if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; }

const ITERS = 120000;
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
function newCode() { return Array.from(rand(8)).map((x) => CODE_CHARS[x % CODE_CHARS.length]).join(""); }
function cleanUser(u: unknown) {
  const s = String(u || "").trim().toLowerCase();
  if (!/^[a-z0-9_.-]{3,24}$/.test(s)) throw new Err("bad_username");
  return s;
}
function cleanPass(p: unknown) {
  const s = String(p || "");
  if (s.length < 8 || s.length > 200) throw new Err("bad_password");
  return s;
}
function cleanName(n: unknown) { return String(n || "").trim().slice(0, 40); }

async function db<T>(p: PromiseLike<{ data: T; error: { message: string } | null }>): Promise<T> {
  const r = await p;
  if (r.error) throw new Err("db_" + r.error.message.slice(0, 80), 500);
  return r.data;
}

async function newSession(userId: string) {
  const token = b64u(rand(32));
  await db(sb.from("gym2_sessions").insert({ token_hash: await sha256(token), user_id: userId }));
  return token;
}
async function ctxOf(userId: string) {
  const m = await db(sb.from("gym2_members").select("home_id,slot").eq("user_id", userId).maybeSingle());
  if (!m) throw new Err("no_home", 500);
  const home = await db(sb.from("gym2_homes").select("id,code").eq("id", m.home_id).single());
  const mem = await db(sb.from("gym2_members").select("slot,user_id").eq("home_id", m.home_id));
  const ids = mem.map((x: { user_id: string }) => x.user_id);
  const us = await db(sb.from("gym2_users").select("id,name,username").in("id", ids));
  const members = mem.map((x: { slot: string; user_id: string }) => {
    const u = us.find((y: { id: string }) => y.id === x.user_id);
    return { slot: x.slot, name: u ? u.name : "" };
  });
  const me = us.find((y: { id: string }) => y.id === userId);
  return { slot: m.slot as string, homeId: m.home_id as string, code: home.code as string, members, user: { username: me ? me.username : "", name: me ? me.name : "" } };
}
async function auth(token: unknown) {
  if (!token || typeof token !== "string") throw new Err("no_session", 401);
  const h = await sha256(token);
  const s = await db(sb.from("gym2_sessions").select("user_id,last_seen").eq("token_hash", h).maybeSingle());
  if (!s) throw new Err("no_session", 401);
  if (Date.now() - new Date(s.last_seen).getTime() > 3600e3) await sb.from("gym2_sessions").update({ last_seen: new Date().toISOString() }).eq("token_hash", h);
  return { userId: s.user_id as string, ...(await ctxOf(s.user_id)) };
}
function view(c: Awaited<ReturnType<typeof ctxOf>>) {
  return { slot: c.slot, code: c.code, members: c.members, user: c.user };
}

// ---- calendar fetch with basic protection against private addresses ----
function privateIp(ip: string) {
  if (ip.includes(":")) { const l = ip.toLowerCase(); return l === "::1" || l.startsWith("fc") || l.startsWith("fd") || l.startsWith("fe80") || l.startsWith("::ffff:"); }
  const p = ip.split(".").map(Number);
  return p[0] === 10 || p[0] === 127 || p[0] === 0 || (p[0] === 169 && p[1] === 254) || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168) || (p[0] === 100 && p[1] >= 64 && p[1] <= 127);
}
async function checkHost(u: URL) {
  if (u.protocol !== "https:") throw new Err("https_only");
  const h = u.hostname;
  if (!h.includes(".") || /^[\d.]+$/.test(h) || h.includes(":") || /(^|\.)(local|localhost|internal|lan)$/i.test(h)) throw new Err("host_not_allowed");
  let ips: string[] = [];
  try { ips = ips.concat(await Deno.resolveDns(h, "A")); } catch (_) { /* none */ }
  try { ips = ips.concat(await Deno.resolveDns(h, "AAAA")); } catch (_) { /* none */ }
  if (!ips.length || ips.some(privateIp)) throw new Err("host_not_allowed");
}
async function fetchIcs(raw: string) {
  let u = new URL(raw.trim().replace(/^webcal:/i, "https:"));
  for (let i = 0; i < 4; i++) {
    await checkHost(u);
    const r = await fetch(u.toString(), { redirect: "manual", headers: { "User-Agent": "gym-app" }, signal: AbortSignal.timeout(12000) });
    if (r.status >= 300 && r.status < 400 && r.headers.get("location")) { u = new URL(r.headers.get("location")!, u); continue; }
    if (!r.ok) throw new Err("http_" + r.status, 502);
    const t = await r.text();
    if (t.length > 3000000) throw new Err("too_big", 502);
    if (!/BEGIN:VCALENDAR/i.test(t)) throw new Err("not_calendar", 502);
    return t;
  }
  throw new Err("too_many_redirects", 502);
}

async function handle(b: Record<string, unknown>) {
  const op = String(b.op || "");
  if (op === "signup") {
    const username = cleanUser(b.username), pw = cleanPass(b.password), name = cleanName(b.name) || username;
    const { count } = await sb.from("gym2_users").select("id", { count: "exact", head: true }).gte("created_at", new Date(Date.now() - 3600e3).toISOString());
    if ((count || 0) > 30) throw new Err("busy", 429);
    const exists = await db(sb.from("gym2_users").select("id").eq("username", username).maybeSingle());
    if (exists) throw new Err("username_taken", 409);
    let home: { id: string; code: string } | null = null;
    const invite = String(b.invite || "").trim().toUpperCase();
    if (invite) {
      home = await db(sb.from("gym2_homes").select("id,code").eq("code", invite).maybeSingle());
      if (!home) throw new Err("bad_invite");
      const n = await db(sb.from("gym2_members").select("user_id").eq("home_id", home.id));
      if (n.length >= 4) throw new Err("home_full");
    }
    const salt = hex(rand(16));
    const user = await db(sb.from("gym2_users").insert({ username, name, salt, hash: await pbkdf2(pw, salt, ITERS), iters: ITERS }).select("id").single());
    if (!home) home = await db(sb.from("gym2_homes").insert({ code: newCode() }).select("id,code").single());
    await db(sb.from("gym2_members").insert({ user_id: user.id, home_id: home!.id, slot: "p" + hex(rand(3)) }));
    const token = await newSession(user.id);
    return { token, ...view(await ctxOf(user.id)) };
  }
  if (op === "login") {
    const username = cleanUser(b.username), pw = String(b.password || "");
    const since = new Date(Date.now() - 15 * 60e3).toISOString();
    const { count } = await sb.from("gym2_attempts").select("username", { count: "exact", head: true }).eq("username", username).gte("at", since);
    if ((count || 0) >= 8) throw new Err("too_many_attempts", 429);
    const u = await db(sb.from("gym2_users").select("id,salt,hash,iters").eq("username", username).maybeSingle());
    const ok = u ? same(await pbkdf2(pw, u.salt, u.iters), u.hash) : (await pbkdf2(pw, "00".repeat(16), ITERS), false);
    if (!ok) { await sb.from("gym2_attempts").insert({ username }); throw new Err("bad_login", 401); }
    await sb.from("gym2_attempts").delete().eq("username", username);
    const token = await newSession(u!.id);
    return { token, ...view(await ctxOf(u!.id)) };
  }
  const a = await auth(b.token);
  switch (op) {
    case "logout": {
      await sb.from("gym2_sessions").delete().eq("token_hash", await sha256(String(b.token)));
      return { ok: true };
    }
    case "me": return view(a);
    case "rename": {
      await db(sb.from("gym2_users").update({ name: cleanName(b.name) || a.user.username }).eq("id", a.userId));
      return view(await ctxOf(a.userId));
    }
    case "password": {
      const u = await db(sb.from("gym2_users").select("salt,hash,iters").eq("id", a.userId).single());
      if (!same(await pbkdf2(String(b.old || ""), u.salt, u.iters), u.hash)) throw new Err("bad_login", 401);
      const salt = hex(rand(16));
      await db(sb.from("gym2_users").update({ salt, hash: await pbkdf2(cleanPass(b.password), salt, ITERS), iters: ITERS }).eq("id", a.userId));
      return { ok: true };
    }
    case "docs.list": {
      const rows: unknown[] = [];
      for (let from = 0; from < 20000; from += 1000) {
        const part = await db(sb.from("gym2_docs").select("k,data,updated_at").eq("home_id", a.homeId).order("k").range(from, from + 999));
        rows.push(...part);
        if (part.length < 1000) break;
      }
      return { rows };
    }
    case "docs.put": {
      const rows = Array.isArray(b.rows) ? b.rows as { k: string; data: unknown; updated_at?: string }[] : [];
      if (rows.length > 300) throw new Err("too_many");
      const now = new Date().toISOString();
      const put = rows.filter((r) => typeof r.k === "string" && r.k.length > 0 && r.k.length <= 200 && r.data !== undefined)
        .map((r) => ({ home_id: a.homeId, k: r.k, data: r.data, updated_at: r.updated_at || now }));
      if (put.length) await db(sb.from("gym2_docs").upsert(put, { onConflict: "home_id,k" }));
      return { ok: true, n: put.length };
    }
    case "docs.del": {
      const keys = Array.isArray(b.keys) ? (b.keys as unknown[]).map(String).slice(0, 300) : [];
      if (keys.length) await db(sb.from("gym2_docs").delete().eq("home_id", a.homeId).in("k", keys));
      return { ok: true };
    }
    case "claim": {
      const who = String(b.who || "");
      const r = await sb.rpc("gym2_claim", { p_user: a.userId, p_code: String(b.code || "").trim(), p_who: who });
      if (r.error) { const m = /(bad_who|no_such_household|already_migrated|account_not_empty|slot_taken)/.exec(r.error.message); throw new Err(m ? m[1] : "claim_failed", 400); }
      return { ...r.data, ...view(await ctxOf(a.userId)) };
    }
    case "join": {
      const code = String(b.code || "").trim().toUpperCase();
      const home = await db(sb.from("gym2_homes").select("id,code").eq("code", code).maybeSingle());
      if (!home) throw new Err("bad_invite");
      if (home.id === a.homeId) throw new Err("already_member");
      const mine = await db(sb.from("gym2_docs").select("k").eq("home_id", a.homeId).limit(1));
      if (mine.length) throw new Err("account_not_empty");
      const n = await db(sb.from("gym2_members").select("user_id").eq("home_id", home.id));
      if (n.length >= 4) throw new Err("home_full");
      await db(sb.from("gym2_members").update({ home_id: home.id, slot: "p" + hex(rand(3)) }).eq("user_id", a.userId));
      await sb.from("gym2_homes").delete().eq("id", a.homeId);
      return view(await ctxOf(a.userId));
    }
    case "push.sub": {
      const ep = String(b.endpoint || "");
      if (!ep.startsWith("https://") || !b.sub) throw new Err("bad_sub");
      await db(sb.from("gym2_push").upsert({ user_id: a.userId, home_id: a.homeId, slot: a.slot, endpoint: ep, sub: b.sub }, { onConflict: "endpoint" }));
      return { ok: true };
    }
    case "push.unsub": {
      await sb.from("gym2_push").delete().eq("user_id", a.userId).eq("endpoint", String(b.endpoint || ""));
      return { ok: true };
    }
    case "ics": return { text: await fetchIcs(String(b.url || "")) };
    default: throw new Err("unknown_op");
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const b = await req.json();
    return out(await handle(b));
  } catch (e) {
    if (e instanceof Err) return out({ error: e.code }, e.status);
    return out({ error: "server_error" }, 500);
  }
});
