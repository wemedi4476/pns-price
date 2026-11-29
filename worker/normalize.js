// PNS (pns.hk) product normalisation, shared by the Worker and the local test.
// Unit price = effective pack price ÷ total weight/volume × 100, e.g. 250MLX9 with
// 買2件$22 → 22 / 2250ml × 100 = $0.98 per 100ml. Unparsable sizes fall back to per item.

const API = 'https://api.pns.hk/api/v2/pnshk/products/search';

export function isProductCode(s) {
  return /^(BP_)?\d{3,}$/i.test(String(s).trim());
}

export function queryUrl(q, pageSize = 24, sortCode) {
  const query = String(q).trim();
  const params = {
    fields: 'PRODUCT_CAROUSEL',
    query,
    pageSize: String(pageSize),
    ignoreSort: 'true',
    stockDeliveryMode: 'HomeDelivery',
    lang: 'zh_HK',
    curr: 'HKD',
  };
  // "BP_185711 BP_193709" too: every token a code → code-only search.
  if (query.split(/\s+/).every(isProductCode)) params.productCodeOnly = 'true';
  // caller-provided ordering, e.g. sortCode=mostRelevant → let pns.hk sort too
  if (sortCode) { params.sortCode = String(sortCode); params.ignoreSort = 'false'; }
  // URLSearchParams encodes spaces as "+"; pns.hk wants "%20".
  return `${API}?${Object.entries(params).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}`;
}

const WEIGHT = new Set(['G', 'KG']);

// "250MLX6" → 6 packs of 250ml; "90G" → 90g; "6X250ML" → 6 packs. Null if unreadable.
export function parseSize(size) {
  const s = String(size || '').toUpperCase().replace(/\s+/g, '');
  if (!s) return null;
  let packs = 1;
  let core = s;
  let m = /^(.+?)(?:X|\*)(\d+)$/.exec(s); // 250MLX6
  if (m) { core = m[1]; packs = Number(m[2]); }
  else if ((m = /^(\d+)(?:X|\*)(.+)$/.exec(s))) { packs = Number(m[1]); core = m[2]; } // 6X250ML
  const a = /^(\d+(?:\.\d+)?)(ML|L|G|KG)$/.exec(core);
  if (!a) return null;
  let amount = Number(a[1]);
  const unit = a[2];
  if (unit === 'L' || unit === 'KG') amount *= 1000;
  const kind = WEIGHT.has(unit) ? 'g' : 'ml';
  return { packs, amount: +(amount * packs).toFixed(3), kind, per: kind === 'g' ? '100g' : '100ml' };
}

function dateOf(s) {
  // PNS sends "2026-12-03T15:59:00+0000"; add the colon so Date parses it.
  const d = new Date(String(s || '').replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  return Number.isNaN(d.getTime()) ? null : d;
}

// Active multi-buy tiers (e.g. 買 2 件 $22/件). The tier price is per item.
export function effectivePrice(p, now = new Date()) {
  const base = p.price?.value ?? p.elabMarkDownPrice?.value ?? null;
  const tiers = (p.elabFirstMultiBuyDatas || []).filter((m) => {
    const start = dateOf(m.startDate);
    const end = dateOf(m.endDate);
    return (
      m.quantity >= 2 &&
      m.avgDiscountedPrice?.value != null &&
      start && end &&
      start <= now && now <= end
    );
  });
  if (!tiers.length || base == null) return { price: base, qty: 0, label: '' };
  // ponytail: cheapest active tier only; PNS publishes one tier per product today.
  const best = tiers.reduce((a, b) => (b.avgDiscountedPrice.value < a.avgDiscountedPrice.value ? b : a));
  return {
    price: best.avgDiscountedPrice.value,
    qty: best.quantity,
    label: `買 ${best.quantity} 件 $${best.avgDiscountedPrice.value.toFixed(2)}/件`,
  };
}

export function normalizeProduct(p, now = new Date()) {
  const size = parseSize(p.contentSizeUnit);
  const eff = effectivePrice(p, now);
  const price = eff.price ?? 0;
  return {
    code: p.code,
    name: p.name,
    brand: p.masterBrand?.name || '',
    size: p.contentSizeUnit || '',
    amount: size ? size.amount : null,
    kind: size ? size.kind : null,
    per: size ? size.per : '件',
    wasPrice: p.elabOldPrice?.value ?? null,
    promo: eff.qty ? { qty: eff.qty, price: eff.price, label: eff.label } : null,
    price,
    // price per 100g / 100ml; per item when the size string is unreadable
    unitPrice: size ? +(price / size.amount * 100).toFixed(3) : +price.toFixed(3),
    image: p.images?.[0]?.url || '',
    // PNS stockLevelStatus: inStock / lowStock / outOfStock
    stockLabel: p.stock?.stockLevelStatus === 'outOfStock' ? '缺貨'
      : p.stock?.stockLevelStatus === 'lowStock' ? '少量存貨' : '',
    url: p.url
      ? 'https://www.pns.hk' + encodeURI(p.url)
      : 'https://www.pns.hk/zh-hk/search?q=' + encodeURIComponent(p.code || ''),
  };
}

function decodeEntities(s) {
  return s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return ({ quot: '"', amp: '&', lt: '<', gt: '>', apos: "'", nbsp: ' ' })[e.toLowerCase()] ?? m;
  });
}

function addChild(obj, name, value) {
  if (!(name in obj)) obj[name] = value;
  else if (Array.isArray(obj[name])) obj[name].push(value);
  else obj[name] = [obj[name], value];
}

// Tiny XML reader for the OCC payload: elements, text, repeated siblings → arrays.
export function parseXml(xml) {
  const root = {};
  const stack = [{ node: root, text: '' }];
  let i = 0;
  while (i < xml.length) {
    const lt = xml.indexOf('<', i);
    if (lt === -1) break;
    if (lt > i) stack[stack.length - 1].text += decodeEntities(xml.slice(i, lt));
    if (xml.startsWith('<!--', lt)) { i = xml.indexOf('-->', lt) + 3; continue; }
    if (xml.startsWith('<?', lt) || xml.startsWith('<!', lt)) { i = xml.indexOf('>', lt) + 1; continue; }
    const gt = xml.indexOf('>', lt);
    if (gt === -1) break;
    const tag = xml.slice(lt + 1, gt);
    if (tag.startsWith('/')) {
      const { node, text } = stack.pop();
      const t = text.trim();
      if (t && Object.keys(node).length === 0) node.__text = t;
      i = gt + 1;
      continue;
    }
    const selfClose = tag.endsWith('/');
    const name = tag.replace(/\/$/, '').trim().split(/\s/)[0];
    const node = {};
    addChild(stack[stack.length - 1].node, name, node);
    if (!selfClose) stack.push({ node, text: '' });
    i = gt + 1;
  }
  return finalizeXml(root);
}

function finalizeXml(node) {
  for (const k of Object.keys(node)) {
    const v = node[k];
    if (Array.isArray(v)) node[k] = v.map(finalizeXml);
    else if (v && typeof v === 'object') node[k] = finalizeXml(v);
  }
  const keys = Object.keys(node).filter((k) => k !== '__text');
  if (!keys.length && '__text' in node) return node.__text;
  delete node.__text;
  return node;
}

const arr = (v) => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);
const num = (v) => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const xmlPrice = (p) => (p && typeof p === 'object' ? { value: num(p.value) } : null);

// OCC XML is the same DTO as the JSON API, so normalizeProduct can consume the result.
export function xmlProductToJson(x) {
  return {
    code: x.code,
    name: x.name,
    contentSizeUnit: x.contentSizeUnit,
    price: xmlPrice(x.price),
    elabOldPrice: xmlPrice(x.elabOldPrice),
    elabMarkDownPrice: xmlPrice(x.elabMarkDownPrice),
    elabFirstMultiBuyDatas: arr(x.elabFirstMultiBuyDatas).map((m) => ({
      quantity: num(m.quantity) ?? 0,
      avgDiscountedPrice: xmlPrice(m.avgDiscountedPrice),
      startDate: m.startDate,
      endDate: m.endDate,
    })),
    images: arr(x.images).map((im) => ({ url: im && im.url })).filter((im) => im.url),
    url: typeof x.url === 'string' ? x.url : undefined,
    stock: x.stock ? { stockLevelStatus: x.stock.stockLevelStatus } : undefined,
    masterBrand: x.masterBrand ? { name: x.masterBrand.name } : undefined,
  };
}

// The scrape HTML holds the raw XML inside the viewer wrapper div; find the data payload.
export function productCategoryFromHtml(html) {
  const tree = parseXml(html);
  for (const d of arr(tree.div)) {
    if (d && typeof d === 'object' && d.productCategorySearchPage) return d.productCategorySearchPage;
  }
  return tree.productCategorySearchPage;
}

// Browser Run (real Chrome on Cloudflare) is the only egress pns.hk's Akamai allows.
// `scrape` returns the raw OCC XML from the viewer DOM. Free plan: 1 request per 10s.
async function browserRunProducts(env, target, tries = 3) {
  for (let i = 0; i < tries; i++) {
    const res = await env.BROWSER.quickAction('scrape', {
      url: target,
      elements: [{ selector: 'body' }],
    });
    if (res.ok) {
      const text = await res.text();
      let payload = text;
      try {
        const parsed = JSON.parse(text);
        if (parsed && parsed.result !== undefined) payload = parsed.result;
      } catch { /* raw html */ }
      const entry = (Array.isArray(payload) ? payload[0] : payload) || {};
      const html = typeof entry === 'string'
        ? entry
        : entry.results?.[0]?.html || entry.html || '';
      const doc = productCategoryFromHtml(html);
      if (!doc) throw new Error('scrape: response has no productCategorySearchPage');
      return arr(doc.products).map(xmlProductToJson);
    }
    const detail = String(await res.text()).slice(0, 160).replace(/\s+/g, ' ');
    if (res.status === 429 && i + 1 < tries) {
      const wait = Math.min((Number(res.headers.get('retry-after')) || 10) + Math.random() * 3, 15);
      await new Promise((r) => setTimeout(r, wait * 1000));
      continue;
    }
    throw new Error(`browser-run ${res.status}: ${detail}`);
  }
}

const norm = (s) => String(s || '').toLowerCase().normalize('NFKC').trim();
const codeKey = (c) => norm(c).replace(/^bp_/, '');
const tokenize = (s) => norm(s).replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(/\s+/).filter(Boolean);

function orderedSubset(hay, needles) {
  let idx = 0;
  for (const n of needles) {
    const at = hay.indexOf(n, idx);
    if (at === -1) return false;
    idx = at + n.length;
  }
  return true;
}

// Relevance ordering for search results (highest first):
//   exact product code > code prefix/contains > exact name > full-query match >
//   name prefix > every token present > token hits > token order > brand match.
export function relevanceScore(p, query) {
  const q = norm(query);
  if (!q) return 0;
  const name = norm(p.name);
  const brand = norm(p.brand);
  const code = norm(p.code);
  const digits = codeKey(code);
  const toks = tokenize(q);
  let score = 0;

  // product-code match (whole query or any token)
  const codeQueries = (isProductCode(q) ? [q] : []).concat(toks.filter(isProductCode));
  for (const cq of codeQueries) {
    const ck = codeKey(cq);
    if (!ck) continue;
    if (code === norm(cq) || digits === ck) score += 10000;
    else if (digits.startsWith(ck) || code.startsWith(norm(cq))) score += 5000;
    else if (digits.includes(ck) || code.includes(norm(cq))) score += 2000;
  }

  // name matching
  if (name === q) score += 4000;
  if (name.includes(q)) score += 800;
  if (name.startsWith(q)) score += 400;

  if (toks.length) {
    const nameToks = tokenize(name);
    const hits = toks.filter((t) => name.includes(t));
    score += hits.length * 100;
    if (hits.length === toks.length) score += 300;
    if (hits.length && orderedSubset(name, hits)) score += 120;
    score += toks.filter((t) => nameToks.includes(t)).length * 60;
    if (brand && toks.some((t) => brand.includes(t))) score += 50;
  }

  return score;
}

// Stable sort, best match first; original order breaks ties.
export function sortByRelevance(products, query) {
  const q = norm(query);
  if (!q || products.length < 2) return products;
  return products
    .map((p, i) => ({ p, i, s: relevanceScore(p, q) }))
    .sort((a, b) => (b.s - a.s) || (a.i - b.i))
    .map((x) => x.p);
}

// sortCode controls ordering: 'mostRelevant' (default) keeps pns.hk's order AND
// applies our own stable relevance sort; other values forward to pns.hk and keep
// its order. 
export async function searchPns(q, { pageSize = 24, env, sortCode = 'mostRelevant' } = {}) {
  const query = String(q).trim();
  const products = await browserRunProducts(env, queryUrl(query, pageSize, sortCode));
  const list = products.filter((p) => p.code).map((p) => normalizeProduct(p));
  return sortCode === 'mostRelevant' ? sortByRelevance(list, query) : list;
}
