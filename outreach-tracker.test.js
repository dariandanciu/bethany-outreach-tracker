// Tests for the logic inside outreach-tracker.html. Node 20+, no npm packages.
//
// Run:  node --test outreach-tracker.test.js
//
// The page's <script> is read out of the HTML and run in a sandbox with a fake
// document, localStorage and fetch, so nothing is sent anywhere. data.json is
// only read (as a check that the real saved data still loads), never written.
// Set TRACKER_HTML to test another copy of the page.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const HTML = process.env.TRACKER_HTML || path.join(__dirname, 'outreach-tracker.html');
const DATA = path.join(__dirname, 'data.json');

// objects made inside the sandbox have their own prototypes; compare plain copies
const plain = x => JSON.parse(JSON.stringify(x));

function load({ fetch } = {}) {
  const src = fs.readFileSync(HTML, 'utf8').match(/<script>([\s\S]*?)<\/script>/)[1];
  const el = () => ({ innerHTML: '', textContent: '', className: '' });
  const els = {};
  const timers = [], alerts = [], stored = [];
  const ctx = {
    console,
    location: { protocol: 'file:' },
    document: { querySelector: s => (els[s] = els[s] || el()), querySelectorAll: () => [], addEventListener() {} },
    localStorage: { getItem: () => null, setItem: key => stored.push(key) },
    navigator: {},
    fetch: fetch || (() => Promise.reject(new Error('no network in tests'))),
    alert: msg => alerts.push(msg),
    confirm: () => true,
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout() {},
  };
  vm.createContext(ctx);
  vm.runInContext(src + `
;globalThis.__T = { calc, migrate, push, pull, RECIPES, ui, ACTIONS, CHANGES, KEY, shown,
  get S() { return S; }, set S(v) { S = v; }, get dirty() { return dirty; }, set dirty(v) { dirty = v; } };`, ctx);
  return Object.assign(ctx.__T, { timers, alerts, stored, status: () => (els['#sync'] || {}).textContent });
}

const res = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body });

/* ---------------- calc ---------------- */

// Two outreaches, listed out of date order on purpose.
function money() {
  const jan = { id: 'jan', date: '2026-01-10', carry: false, fundOverride: 100, tax: 5, target: 0, start: {}, counted: {}, recipe: {},
    donations: [{ name: 'Ann', amount: 50 }, { name: 'Bob', amount: '$25' }, { name: 'Zed', amount: 0 }],
    purchases: [
      { itemId: 'socks', qty: 10, cost: 30, paidBy: '', donated: false },        // from the fund
      { itemId: 'hats', qty: 5, cost: 20, paidBy: ' Cal ', donated: false },     // paid personally
      { itemId: 'socks', qty: 4, cost: 99, paidBy: 'Dee', donated: true },       // given, costs nothing
    ] };
  const feb = { id: 'feb', date: '2026-02-10', carry: true, fundOverride: null, target: 0, start: {}, counted: {}, recipe: {},
    donations: [], purchases: [{ itemId: 'hats', qty: 2, cost: 200, paidBy: '', donated: false }] };
  return { me: 'Me', items: [{ id: 'socks' }, { id: 'hats' }], outreaches: [feb, jan], jan, feb };
}

test('calc: fund, cash, personal payments and tax add up for one outreach', () => {
  const T = load(); const S = T.S = money();
  const c = T.calc(S.jan);
  assert.equal(c.startFund, 100);
  assert.equal(c.cash, 75);            // "$25" typed with a dollar sign still counts
  assert.equal(c.itemsCost, 50);       // donated row's cost is ignored
  assert.equal(c.fundSpent, 35);       // fund line + tax
  assert.equal(c.personal, 20);
  assert.equal(c.spent, 55);
  assert.equal(c.cover, 0);
  assert.equal(c.raised, 95);
  assert.equal(c.endFund, 140);
});

test('calc: givers lists cash donors and personal payers by trimmed name', () => {
  const T = load(); const S = T.S = money();
  assert.deepEqual(plain(T.calc(S.jan).givers), {
    Ann: { cash: 50, paid: 0, cover: 0 }, Bob: { cash: 25, paid: 0, cover: 0 }, Cal: { cash: 0, paid: 20, cover: 0 } });
});

test('calc: payers merges lines from the same person typed with extra spaces', () => {
  const T = load(); const S = T.S = money();
  S.jan.purchases.push({ itemId: '', qty: 0, cost: 10, paidBy: 'Cal', donated: false });
  assert.deepEqual(plain(T.calc(S.jan).payers), { Cal: 30 });
});

test('calc: carries the previous outreach (by date) fund forward', () => {
  const T = load(); const S = T.S = money();
  const c = T.calc(S.feb);
  assert.equal(c.useCarry, true);
  assert.equal(c.carriedFund, 140);
  assert.equal(c.startFund, 140);
});

test('calc: a fund shortfall is covered by me and the fund ends at zero', () => {
  const T = load(); const S = T.S = money();
  const c = T.calc(S.feb);             // 140 in the fund, 200 spent from it
  assert.equal(c.cover, 60);
  assert.equal(c.raised, 60);
  assert.equal(c.endFund, 0);
  assert.deepEqual(plain(c.givers), { Me: { cash: 0, paid: 0, cover: 60 } });
});

test('calc: a shortfall under half a cent is not counted as cover', () => {
  const T = load(); const S = T.S = money();
  S.feb.fundOverride = 199.996;
  assert.equal(T.calc(S.feb).cover, 0);
});

test('calc: "money left from before" overrides the carried fund', () => {
  const T = load(); const S = T.S = money();
  S.feb.fundOverride = 300;
  const c = T.calc(S.feb);
  assert.equal(c.hasOverride, true);
  assert.equal(c.carriedFund, 140);
  assert.equal(c.startFund, 300);
  assert.equal(c.endFund, 100);
});

test('calc: an empty override box falls back to the carried fund', () => {
  const T = load(); const S = T.S = money();
  S.feb.fundOverride = '';
  assert.equal(T.calc(S.feb).startFund, 140);
});

test('calc: carry turned off starts from zero and the outreach\'s own start counts', () => {
  const T = load(); const S = T.S = money();
  S.feb.carry = false; S.feb.start = { hats: 7 };
  const c = T.calc(S.feb);
  assert.equal(c.useCarry, false);
  assert.equal(c.startFund, 0);
  assert.equal(c.rows.find(r => r.it.id === 'hats').st, 7);
});

// Supplies: Jan makes packs from a recipe; Feb carries what was left.
function supplies() {
  const S = money();
  Object.assign(S.jan, { target: 6, start: { care: 2, socks: 3 }, recipe: { socks: 2 }, counted: { hats: 1 } });
  Object.assign(S.feb, { target: 10, recipe: { socks: 3 }, counted: { care: 1 } });
  return S;
}
const row = (c, id) => plain({ ...c.rows.find(r => r.it.id === id), it: undefined });

test('calc: item rows add start, bought and donated, and subtract what packs need', () => {
  const T = load(); const S = T.S = supplies();
  const c = T.calc(S.jan);
  assert.equal(c.toMake, 4);                       // 6 wanted, 2 already made
  assert.deepEqual(row(c, 'socks'), { st: 3, bought: 10, donated: 4, total: 17, need: 8, expectLeft: 9,
    counted: null, given: 8, estimated: true, short: 0 });
  assert.deepEqual(row(c, 'hats'), { st: 0, bought: 5, donated: 0, total: 5, need: 0, expectLeft: 5,
    counted: 1, given: 4, estimated: false, short: 0 });
});

test('calc: uncounted packs are all assumed handed out, so none carry forward; end stock uses counts first', () => {
  const T = load(); const S = T.S = supplies();
  const c = T.calc(S.jan);
  assert.equal(c.packsGiven, 6);
  assert.deepEqual(plain(c.end), { care: 0, socks: 9, hats: 1 });   // given + left always = on hand + made
});

test('calc: a counted pack total always carries forward, even above what was made', () => {
  const T = load(); const S = T.S = supplies();
  S.jan.counted.care = 16;                         // like Feb 2026: 16 left, number made not recorded
  const c = T.calc(S.jan);
  assert.equal(c.packsGiven, 0);
  assert.equal(c.end.care, 16);
  assert.equal(T.calc(S.feb).startPacks, 16);
});

test('calc: next outreach starts from the previous end stock and shows what is short', () => {
  const T = load(); const S = T.S = supplies();
  const c = T.calc(S.feb);
  assert.deepEqual(plain(c.start), { care: 0, socks: 9, hats: 1 });
  assert.equal(c.toMake, 10);
  assert.equal(c.packsGiven, 9);                   // 0 on hand + 10 made − 1 counted left
  assert.equal(row(c, 'socks').short, 21);         // need 30 (10 packs × 3), have 9
  assert.equal(row(c, 'hats').total, 3);
});

test('calc: target below packs on hand makes nothing (never negative)', () => {
  const T = load(); const S = T.S = supplies();
  S.jan.target = 1;
  const c = T.calc(S.jan);
  assert.equal(c.toMake, 0);
  assert.equal(row(c, 'socks').need, 0);
});

/* ---------------- migrate ---------------- */

function v2() {
  return { version: 2, items: [{ id: 'socks', name: 'Socks', perPack: 2 }, { id: 'bags', name: 'Bags', perPack: 1 }, { id: 'hats', name: 'Hats', perPack: '0' }],
    outreaches: [
      { id: 'a', date: '2030-01-01', handedOut: 3, givenPacks: 2,
        donations: [{ id: 'd1', name: 'Ann', amount: 50, itemId: '', qty: 0 }, { id: 'd2', name: 'Bob', amount: 0, itemId: 'socks', qty: 6 },
          { id: 'd3', name: 'Cy', amount: 20, itemId: 'hats', qty: 2 }],
        purchases: [{ id: 'p1', itemId: 'socks', qty: 1, cost: 2 }] },
      { id: 'b', date: '2026-07-25', counted: { handwarmers: 35 }, donations: [], purchases: [] },
      { id: 'c', date: '2030-02-01', recipe: { hats: 5 }, counted: { handwarmers: 35 }, purchases: [] },
      { id: 'e', date: '2024-11-01', donations: [], purchases: [] },
    ] };
}
const migrated = () => { const T = load(); const d = T.migrate(v2()); return { T, d, o: Object.fromEntries(d.outreaches.map(o => [o.id, o])) }; };

test('migrate: v2 becomes v3 with item kinds and no perPack', () => {
  const { d } = migrated();
  assert.equal(d.version, 3);
  assert.deepEqual(plain(d.items), [{ id: 'socks', name: 'Socks', kind: 'give' }, { id: 'bags', name: 'Bags', kind: 'supply' }, { id: 'hats', name: 'Hats', kind: 'give' }]);
});

test('migrate: recipe comes from the known list by date, else from old perPack (bags excluded)', () => {
  const { o } = migrated();
  assert.deepEqual(plain(o.a.recipe), { socks: 2 });
  assert.deepEqual(plain(o.b.recipe), { socks: 1, fruitsnacks: 1, electrolytes: 2, wipes: 1 });
  assert.deepEqual(plain(o.c.recipe), { hats: 5 });   // already set: kept
  assert.deepEqual(plain(o.e.recipe), {});             // known date with an empty list
});

test('migrate: recipe from the known list is a copy, not shared', () => {
  const { T, o } = migrated();
  o.b.recipe.socks = 9;
  assert.equal(T.RECIPES['2026-07-25'].socks, 1);
});

test('migrate: item donations move to supplies as donated rows; cash stays', () => {
  const { o } = migrated();
  assert.deepEqual(plain(o.a.donations), [{ id: 'd1', name: 'Ann', amount: 50 }, { id: 'd3', name: 'Cy', amount: 20 }]);
  const moved = plain(o.a.purchases.slice(1)).map(({ id, ...p }) => p);
  assert.deepEqual(moved, [
    { desc: '6 Socks', itemId: 'socks', qty: 6, cost: 0, store: '', paidBy: 'Bob', donated: true },
    { desc: '2 Hats', itemId: 'hats', qty: 2, cost: 0, store: '', paidBy: 'Cy', donated: true }]);
  assert.equal(o.a.purchases[0].donated, false);
  assert.ok(o.a.purchases[1].id && o.a.purchases[1].id !== o.a.purchases[2].id);
});

test('migrate: old handedOut/givenPacks fields are dropped and missing donations become []', () => {
  const { o } = migrated();
  assert.equal('handedOut' in o.a, false);
  assert.equal('givenPacks' in o.a, false);
  assert.deepEqual(plain(o.c.donations), []);
});

test('migrate: July 2026 counts get the Google Sheet fixes, other dates do not', () => {
  const { o } = migrated();
  assert.deepEqual(plain(o.b.counted), { handwarmers: 36, blankets: 7 });
  assert.deepEqual(plain(o.c.counted), { handwarmers: 35 });
});

test('migrate: current data is returned as is; empty or unknown versions give null', () => {
  const T = load();
  const d = { version: 3, items: [], outreaches: [] };
  assert.equal(T.migrate(d), d);
  assert.equal(T.migrate(null), null);
  assert.equal(T.migrate({ version: 3 }), null);
  assert.equal(T.migrate({ version: 1, items: [], outreaches: [] }), null);
  assert.equal(T.migrate({ version: 4, items: [], outreaches: [] }), null);
});

test('real data.json loads unchanged and every outreach calculates to real numbers', { skip: !fs.existsSync(DATA) && 'no data.json' }, () => {
  const text = fs.readFileSync(DATA, 'utf8');      // read only
  const T = load();
  const d = T.migrate(JSON.parse(text));
  assert.ok(d, 'migrate rejected data.json');
  assert.deepEqual(plain(d), JSON.parse(text));
  T.S = d;
  for (const o of d.outreaches) {
    const c = T.calc(o);
    for (const k of ['startFund', 'cash', 'raised', 'spent', 'endFund', 'packsGiven'])
      assert.ok(Number.isFinite(c[k]), `${o.title}: ${k} = ${c[k]}`);
    assert.ok(c.endFund > -0.005, `${o.title}: fund went negative (${c.endFund})`);
    for (const r of c.rows) assert.ok(Number.isFinite(r.total) && Number.isFinite(r.given), `${o.title}: ${r.it.id}`);
  }
});

/* ---------------- navigation vs saving ---------------- */

test('moving around (tabs, opening an outreach) never saves the data', () => {
  const T = load(); T.S = money();
  T.stored.length = 0;
  T.ACTIONS.tab('team'); T.ACTIONS.tab('overview'); T.ACTIONS.open(T.S.outreaches[0].id);
  assert.equal(T.stored.includes(T.KEY), false, 'navigation wrote the shared data');
  assert.equal(T.ui.tab, 'outreach');
  assert.equal(T.ui.current, T.S.outreaches[0].id);
});

test('changing data does save it', () => {
  const T = load(); T.S = money();
  T.ACTIONS.tab('outreach'); T.stored.length = 0;
  T.ACTIONS.removeTeam('nobody');                  // any data change goes through commit()
  assert.equal(T.stored.includes(T.KEY), true);
});

test('each outreach builds on the one before it by date, not by list order', () => {
  const T = load(); const S = T.S = money();      // money() lists feb before jan on purpose
  assert.equal(T.calc(S.jan).prev, null);
  assert.equal(T.calc(S.feb).prev.endFund, T.calc(S.jan).endFund);
});

test('privacy: Overview amounts are hidden by default and showing them is a per-device view setting', () => {
  const T = load(); T.S = money();
  assert.equal(T.ui.hideMoney, true);
  assert.equal(T.shown(239.15), '$•••');
  T.stored.length = 0;
  T.CHANGES.hideMoney({ checked: false });
  assert.equal(T.shown(239.15), '$239.15');
  assert.equal(T.stored.includes(T.KEY), false, 'turning it off saved the shared data');
  assert.equal('hideMoney' in T.S, false);
});

/* ---------------- receipt photos ---------------- */

function receiptsTest(handler) {
  const calls = [];
  const T = load({ fetch: async (url, opts = {}) => { calls.push({ url, ...opts }); return handler(url, opts); } });
  T.S = money(); T.ui.current = 'jan';
  return { T, calls, o: T.S.jan };
}
const photo = (type = 'image/jpeg') => ({ type, size: 10 });   // stands in for a picked file

test('receipts: each picked photo is uploaded and recorded on the outreach', async () => {
  const names = ['a'.repeat(32) + '.jpg', 'b'.repeat(32) + '.jpg'];
  const { T, calls, o } = receiptsTest(() => res(200, { file: names.shift() }));
  T.stored.length = 0;
  await T.CHANGES.addReceipt({ files: [photo(), photo()] });
  assert.deepEqual(calls.map(c => [c.url, c.method]), [['api/receipts', 'POST'], ['api/receipts', 'POST']]);
  assert.equal(calls[0].headers['Content-Type'], 'image/jpeg');
  assert.deepEqual(plain(o.receipts.map(r => r.file)), ['a'.repeat(32) + '.jpg', 'b'.repeat(32) + '.jpg']);
  assert.ok(o.receipts.every(r => r.id && r.note === '' && r.date));
  assert.equal(T.stored.includes(T.KEY), true, 'the new receipts were not saved');
  assert.equal(T.alerts.length, 0);
});

test('receipts: a failed upload warns and keeps the photos that did upload', async () => {
  let n = 0;
  const { T, o } = receiptsTest(() => ++n === 1 ? res(200, { file: 'c'.repeat(32) + '.jpg' }) : res(400, {}));
  await T.CHANGES.addReceipt({ files: [photo(), photo()] });
  assert.equal(o.receipts.length, 1);
  assert.equal(T.alerts.length, 1);
});

test('receipts: deleting removes it from the outreach and asks the server to delete the file', async () => {
  const { T, calls, o } = receiptsTest(() => res(200, { ok: true }));
  o.receipts = [{ id: 'r1', file: 'd'.repeat(32) + '.jpg', note: 'Walmart' }, { id: 'r2', file: 'e'.repeat(32) + '.jpg', note: '' }];
  T.ACTIONS.removeReceipt('r1');
  assert.deepEqual(plain(o.receipts.map(r => r.id)), ['r2']);
  assert.deepEqual([calls[0].url, calls[0].method], ['api/receipts/' + 'd'.repeat(32) + '.jpg', 'DELETE']);
});

test('a brand-new computer starts with the usual items and nothing else', () => {
  const T = load();
  assert.equal(T.S.outreaches.length, 0);
  assert.equal(T.S.items.find(i => i.id === 'bags').kind, 'supply');
  assert.equal('reset' in T.ACTIONS, false);
});

/* ---------------- push / pull ---------------- */

const server = (over = {}) => ({ version: 3, rev: 9, me: 'Them', items: [{ id: 'socks', name: 'Socks', kind: 'give' }],
  outreaches: [{ id: 'theirs', date: '2026-01-01', donations: [], purchases: [] }], tab: 'overview', current: 'theirs', ...over });

function withFetch(handler) {
  const calls = [];
  const T = load({ fetch: async (url, opts = {}) => { calls.push({ url, ...opts }); return handler(calls.length, opts); } });
  T.S = { version: 3, rev: 4, me: 'Me', items: [], outreaches: [{ id: 'mine', date: '2026-01-01', donations: [], purchases: [] }] };
  Object.assign(T.ui, { tab: 'items', current: 'mine' });
  T.dirty = true;
  return { T, calls };
}

test('push: sends the data with its rev and keeps the new rev on success', async () => {
  const { T, calls } = withFetch(() => res(200, { ok: true, rev: 5 }));
  await T.push();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'PUT');
  assert.equal(calls[0].headers['X-Rev'], '4');
  assert.equal(JSON.parse(calls[0].body).outreaches[0].id, 'mine');
  assert.equal(T.S.rev, 5);
  assert.equal(T.dirty, false);
  assert.equal(T.timers.length, 0);
});

test('push: 409 stale loads the newer server data instead of overwriting it', async () => {
  const { T, calls } = withFetch(n => n === 1 ? res(409, { error: 'stale', rev: 9 }) : res(200, server()));
  await T.push();
  assert.deepEqual(calls.map(c => c.method || 'GET'), ['PUT', 'GET']);
  assert.equal(T.S.rev, 9);
  assert.equal(T.S.outreaches[0].id, 'theirs');
  assert.equal(T.ui.tab, 'items');                 // stays on this device's screen
  assert.equal(T.ui.current, 'mine');
  assert.equal('tab' in T.S, false);               // and the screen isn't part of the shared data
  assert.equal(T.dirty, false);
  assert.equal(T.alerts.length, 1);
  assert.equal(T.timers.length, 0);                // no retry that would overwrite
  assert.match(T.status(), /Reloaded/);
});

test('push: a network error schedules a retry and keeps the change unsaved', async () => {
  const { T } = withFetch(() => { throw new Error('offline'); });
  await T.push();
  assert.equal(T.timers.length, 1);
  assert.equal(T.timers[0].ms, 5000);
  assert.equal(T.timers[0].fn, T.push);
  assert.equal(T.dirty, true);
  assert.equal(T.S.rev, 4);
});

test('push: a non-409 server error also retries', async () => {
  const { T } = withFetch(() => res(500, {}));
  await T.push();
  assert.equal(T.timers.length, 1);
  assert.equal(T.alerts.length, 0);
});

test('pull: current-version data replaces S but keeps this screen', async () => {
  const { T } = withFetch(() => res(200, server()));
  assert.equal(await T.pull(), 'ok');
  assert.equal(T.S.rev, 9);
  assert.equal(T.S.me, 'Them');
  assert.equal(T.ui.tab, 'items');
  assert.equal(T.ui.current, 'mine');
  assert.equal('current' in T.S, false);
});

test('pull: old-version data is migrated and reported so it gets saved', async () => {
  const { T } = withFetch(() => res(200, v2()));
  assert.equal(await T.pull(), 'migrated');
  assert.equal(T.S.version, 3);
});

test('pull: no data on the server reports empty and keeps S', async () => {
  const { T } = withFetch(() => res(200, null));
  assert.equal(await T.pull(), 'empty');
  assert.equal(T.S.outreaches[0].id, 'mine');
});

test('pull: server or network failure reports fail and keeps S', async () => {
  for (const handler of [() => res(500, {}), () => { throw new Error('offline'); }]) {
    const { T } = withFetch(handler);
    assert.equal(await T.pull(), 'fail');
    assert.equal(T.S.outreaches[0].id, 'mine');
  }
});
