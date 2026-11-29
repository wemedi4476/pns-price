import { searchPns } from './normalize.js';

const HKT_MS = 8 * 3600 * 1000; // HKT is UTC+8, no DST
const hkDate = (ms = Date.now()) => new Date(ms + HKT_MS).toISOString().slice(0, 10);
const histKey = (code) => `hist2:${code}`;
const codeOk = (c) => /^BP_\d+$/.test(c);
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

async function tracked(env) {
  return (await env.KV.get('tracked', 'json')) || [];
}

async function setTracked(env, code, add) {
  const c = String(code || '').trim().toUpperCase();
  if (!codeOk(c)) return { error: 'bad code' };
  const list = new Set(await tracked(env));
  if (add) list.add(c); else list.delete(c);
  await env.KV.put('tracked', JSON.stringify([...list]));
  return { ok: true, count: list.size };
}

async function historyOf(env, codes) {
  const out = {};
  await Promise.all(
    codes.map(async (c) => { out[c] = (await env.KV.get(histKey(c), 'json')) || []; }),
  );
  return out;
}

// Cron at 09/12/15/18 HKT (plus retries): first success of the day snapshots every tracked
// (bookmarked) code and writes lastsnap, so the rest are no-ops. Keeps last 7 days.
async function snapshot(env, force = false) {
  const codes = await tracked(env);
  if (!codes.length) return 0;
  const today = hkDate();
  if (!force && (await env.KV.get('lastsnap')) === today) return 0;
  const products = await searchPns(codes.join(' '), { pageSize: 100, env });
  let saved = 0;
  for (const p of products) {
    if (p.unitPrice == null) continue;
    const hist = (await env.KV.get(histKey(p.code), 'json')) || [];
    const entry = { d: today, u: p.unitPrice, p: p.price };
    if (hist.at(-1)?.d === today) hist[hist.length - 1] = entry; else hist.push(entry);
    await env.KV.put(histKey(p.code), JSON.stringify(hist.slice(-7)));
    saved++;
  }
  if (saved) await env.KV.put('lastsnap', today);
  return saved;
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    try {
      if (url.pathname === '/api/search') {
        const q = (url.searchParams.get('q') || '').trim();
        if (!q) return json({ products: [] });
        const sortCode = ((url.searchParams.get('sortCode') || '').trim()) || 'mostRelevant';
        return json({ products: await searchPns(q, { env, sortCode }) });
      }
      if (url.pathname === '/api/history' && req.method === 'GET') {
        const codes = (url.searchParams.get('codes') || '')
          .split(',').map((s) => s.trim().toUpperCase()).filter(codeOk).slice(0, 50);
        return json({ history: await historyOf(env, codes) });
      }
      if (url.pathname === '/api/track' && req.method === 'POST') {
        const body = await req.json().catch(() => ({}));
        return json(await setTracked(env, body.code, true));
      }
      if (url.pathname === '/api/track' && req.method === 'DELETE') {
        return json(await setTracked(env, url.searchParams.get('code'), false));
      }
      // manual snapshot (UI button); at most once a minute per account
      if (url.pathname === '/api/snapshot' && req.method === 'POST') {
        const last = Number(await env.KV.get('lastmanual')) || 0;
        if (Date.now() - last < 60_000) return json({ ok: true, skipped: true });
        await env.KV.put('lastmanual', String(Date.now()));
        return json({ ok: true, saved: await snapshot(env, true) });
      }
      return json({ error: 'not found' }, 404);
    } catch (e) {
      return json({ error: String(e?.message || e) }, 502);
    }
  },
  async scheduled(controller, env) {
    await snapshot(env);
  },
};
