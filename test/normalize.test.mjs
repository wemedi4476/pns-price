import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseSize, effectivePrice, normalizeProduct, isProductCode, queryUrl, searchPns, productCategoryFromHtml, xmlProductToJson } from '../worker/normalize.js';

// contentSizeUnit → packs + total weight/volume
assert.deepEqual(parseSize('250MLX6'), { packs: 6, amount: 1500, kind: 'ml', per: '100ml' });
assert.equal(parseSize('250MLX24').amount, 6000);
assert.deepEqual(parseSize('90G'), { packs: 1, amount: 90, kind: 'g', per: '100g' });
assert.equal(parseSize('6X250ML').packs, 6);
assert.equal(parseSize('1L').amount, 1000);
assert.equal(parseSize('1.5KG').amount, 1500);
assert.equal(parseSize('500ML').amount, 500);
assert.equal(parseSize('500ML').packs, 1);
assert.equal(parseSize(''), null);
assert.equal(parseSize('30片'), null);

// code search vs keyword search
assert.equal(isProductCode('185711'), true);
assert.equal(isProductCode('BP_185711'), true);
assert.equal(isProductCode('檸檬茶'), false);
assert.ok(queryUrl('185711').includes('productCodeOnly=true'));
assert.ok(!queryUrl('檸檬茶').includes('productCodeOnly'));
// caller-provided ordering: sortCode forwarded, ignoreSort turned off
assert.ok(queryUrl('檸檬茶', 24, 'mostRelevant').includes('sortCode=mostRelevant'));
assert.ok(queryUrl('檸檬茶', 24, 'mostRelevant').includes('ignoreSort=false'));
assert.ok(!queryUrl('檸檬茶', 24, 'mostRelevant').includes('ignoreSort=true'));
assert.ok(queryUrl('檸檬茶').includes('ignoreSort=true') && !queryUrl('檸檬茶').includes('sortCode='));

const now = new Date('2026-11-28T12:00:00+08:00');
const later = new Date('2030-01-01');
const early = new Date('2020-01-01');

// the three products from the spec
const six = {
  code: 'BP_185711', name: '檸檬茶', contentSizeUnit: '250MLX6',
  price: { value: 19 }, elabOldPrice: { value: 25 },
};
const nine = {
  code: 'BP_193709', name: '維他檸檬茶飲品250毫升 9包裝', contentSizeUnit: '250MLX9',
  url: '/維他檸檬茶飲品250毫升-9包裝/p/BP_193709',
  price: { value: 27 }, elabOldPrice: { value: 36 },
  elabFirstMultiBuyDatas: [{
    quantity: 2, avgDiscountedPrice: { value: 22 },
    startDate: '2026-11-26T16:00:00+0000', endDate: '2026-12-03T15:59:00+0000',
  }],
};
const case24 = {
  code: 'BP_420106', name: '原箱檸檬茶飲品２５０毫升６包裝Ｘ４', contentSizeUnit: '250MLX24',
  price: { value: 66 }, elabOldPrice: { value: 66 },
};
const chips = {
  code: 'BP_188089', name: '卡樂B薄餅薯片90克', contentSizeUnit: '90G',
  price: { value: 7.9 }, elabOldPrice: { value: 9 },
};

// per 100ml: 19/1500*100, 22/2250*100, 66/6000*100 → 193709 is cheapest
const a = normalizeProduct(six, now);
const b = normalizeProduct(nine, now);
const c = normalizeProduct(case24, now);
assert.equal(a.unitPrice, 1.267);
assert.equal(b.unitPrice, 0.978);
assert.equal(c.unitPrice, 1.1);
assert.deepEqual([a, b, c].sort((x, y) => x.unitPrice - y.unitPrice).map((p) => p.code),
  ['BP_193709', 'BP_420106', 'BP_185711']);
assert.equal(b.price, 22);
assert.ok(b.promo && b.promo.qty === 2);

// product links: pns.hk product URL, or a code search fallback when missing
assert.ok(b.url.startsWith('https://www.pns.hk/') && b.url.includes('BP_193709'));
assert.equal(a.url, 'https://www.pns.hk/zh-hk/search?q=BP_185711');

// weight product normalised per 100g
const d = normalizeProduct(chips, now);
assert.equal(d.unitPrice, 8.778);
assert.equal(d.per, '100g');
assert.equal(d.amount, 90);
assert.equal(d.kind, 'g');

// stock label: lowStock is still available, only outOfStock is 缺貨
const low = normalizeProduct({ code: 'BP_407043', name: '凍茶', contentSizeUnit: '42G', price: { value: 34.9 }, stock: { stockLevelStatus: 'lowStock' } }, now);
assert.equal(low.stockLabel, '少量存貨');
assert.equal(normalizeProduct({ code: 'BP_1', name: 'X', contentSizeUnit: '', price: { value: 5 }, stock: { stockLevelStatus: 'outOfStock' } }, now).stockLabel, '缺貨');
assert.equal(normalizeProduct({ code: 'BP_2', name: 'Y', contentSizeUnit: '', price: { value: 5 }, stock: { stockLevelStatus: 'inStock' } }, now).stockLabel, '');

// unreadable size → fall back to price per item
const noSize = normalizeProduct({ code: 'BP_1', name: 'X', contentSizeUnit: '', price: { value: 5 } }, now);
assert.equal(noSize.per, '件');
assert.equal(noSize.unitPrice, 5);

// promo only counts while active; expired promo falls back to shelf price
assert.equal(effectivePrice(nine, now).price, 22);
assert.equal(effectivePrice(nine, early).price, 27);
assert.equal(effectivePrice(nine, later).price, 27);
assert.equal(normalizeProduct(nine, later).unitPrice, 1.2);

// Real Browser Run scrape output (raw OCC XML inside the XML viewer) — see fixtures/
const fixture = readFileSync(new URL('./fixtures/scrape-body.html', import.meta.url), 'utf8');
const doc = productCategoryFromHtml(fixture);
const fromXml = (Array.isArray(doc.products) ? doc.products : [doc.products])
  .map(xmlProductToJson).map((p) => normalizeProduct(p, now));
assert.deepEqual(fromXml.map((p) => [p.code, p.price, p.unitPrice]), [['BP_193709', 22, 0.978]]);
assert.equal(fromXml[0].promo.label, '買 2 件 $22.00/件');
assert.ok(fromXml[0].url.startsWith('https://www.pns.hk/') && fromXml[0].url.includes('BP_193709'));

// searchPns unwraps the scrape envelope: result[0].results[0].html → XML → products
const xml = `<div id="webkit-xml-viewer-source-xml"><productCategorySearchPage xmlns="">
<products><code>BP_193709</code><name>維他檸檬茶飲品250毫升 9包裝</name><contentSizeUnit>250MLX9</contentSizeUnit>
<price><value>27.0</value></price><elabOldPrice><value>36.0</value></elabOldPrice>
<elabFirstMultiBuyDatas><avgDiscountedPrice><value>22.0</value></avgDiscountedPrice><endDate>2030-01-01T00:00:00+0000</endDate><quantity>2</quantity><startDate>2020-01-01T00:00:00+0000</startDate></elabFirstMultiBuyDatas>
<images><url>https://x/img.jpg</url></images><stock><stockLevelStatus>inStock</stockLevelStatus></stock>
<masterBrand><name>維他</name></masterBrand><url>/p/BP_193709</url></products>
</productCategorySearchPage></div>`;
const fakeEnv = {
  BROWSER: {
    quickAction: async () => Response.json({ success: true, result: [{ results: [{ html: xml }] }] }),
  },
};
const viaBrowserRun = await searchPns('BP_193709', { env: fakeEnv });
assert.equal(viaBrowserRun.length, 1);
assert.equal(viaBrowserRun[0].code, 'BP_193709');
assert.equal(viaBrowserRun[0].unitPrice, 0.978);
assert.equal(viaBrowserRun[0].promo.label, '買 2 件 $22.00/件');

// sortCode forwarded to pns.hk and applied locally only for 'mostRelevant'
let seenUrl = '';
const spyEnv = { BROWSER: { quickAction: async (_m, opts) => { seenUrl = opts.url; return Response.json({ success: true, result: [{ results: [{ html: xml }] }] }); } } };
await searchPns('維他', { env: spyEnv, sortCode: 'mostRelevant' });
assert.ok(seenUrl.includes('sortCode=mostRelevant') && seenUrl.includes('ignoreSort=false'));
await searchPns('維他', { env: spyEnv, sortCode: 'priceAsc' });
assert.ok(seenUrl.includes('sortCode=priceAsc') && !seenUrl.includes('sortCode=mostRelevant'));

// relevance ordering: exact code > code match > exact name > full-query match > prefix > all tokens > partial > brand
import { sortByRelevance, relevanceScore } from '../worker/normalize.js';
const rel = (q, list) => sortByRelevance(list, q).map((p) => p.name);
const prods = [
  { code: 'BP_100001', name: '維他檸檬茶飲品250毫升 9包裝', brand: '維他' },
  { code: 'BP_100002', name: '檸檬茶', brand: 'PNS' },
  { code: 'BP_100003', name: '檸檬茶飲品', brand: 'PNS' },
  { code: 'BP_100004', name: '鮮奶茶', brand: '檸檬' },
];
assert.deepEqual(rel('檸檬茶', prods), ['檸檬茶', '檸檬茶飲品', '維他檸檬茶飲品250毫升 9包裝', '鮮奶茶']);
assert.equal(sortByRelevance(prods, 'BP_100004')[0].code, 'BP_100004');
assert.equal(sortByRelevance(prods, '100004')[0].code, 'BP_100004');
assert.equal(rel('維他 檸檬茶', prods)[0], '維他檸檬茶飲品250毫升 9包裝');
// stable: equal scores keep original order
const tied = [{ code: 'A', name: '豆腐花' }, { code: 'B', name: '豆腐花' }];
assert.deepEqual(sortByRelevance(tied, '完全無關').map((p) => p.code), ['A', 'B']);
assert.ok(relevanceScore({ name: '檸檬茶' }, '檸檬茶') > relevanceScore({ name: '檸檬茶飲品' }, '檸檬茶'));

console.log('ok: per-100g/ml prices, promo window, size parsing, XML scrape unwrap, relevance ordering');
