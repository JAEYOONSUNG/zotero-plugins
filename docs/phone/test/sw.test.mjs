/* The app's own copy on the phone: how a release gets there, and what happens when one does not work.

   sw.js and the script at the top of index.html are run as they are, in a phone made of the parts they touch: a cache
   storage, a site that is deployed to again and again, a signal that can go away or swallow what is sent, and the
   rules by which a browser lets one worker take the place of another. What is asserted is what a page is made of:
   one build, never two, and never nothing. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {parseHTML} from '../../../zotero-style-custom/node_modules/linkedom/esm/index.js';

const root = new URL('../', import.meta.url);
const read = name => fs.readFileSync(new URL(name, root), 'utf8');
const SW = read('sw.js');
const BASE = 'https://x.test/phone/';

const shellOf = source => [.../const SHELL = \[([^\]]*)\]/.exec(source)[1].matchAll(/'([^']+)'/g)].map(m => m[1]);
/* sw.js of another release: the same file, under another name. */
const swOf = (build, source = SW) => source.replace(/const CACHE = '[^']+'/, `const CACHE = '${build}'`);
const TYPES = {js: 'application/javascript; charset=utf-8', css: 'text/css; charset=utf-8', html: 'text/html; charset=utf-8',
               png: 'image/png', webmanifest: 'application/manifest+json'};
const typeOf = path => TYPES[/\.(\w+)$/.exec(path)?.[1]] || 'application/octet-stream';

/* The worker as it was up to v55, which the phones have now: every file by itself, whichever comes first. */
const V55 = `const CACHE = 'nonmun-v55';
const SHELL = ['./', 'index.html', 'app.css', 'app.js',
               'read.js', 'play.js', 'files.js', 'pdfview.js', 'marks.js', 'figures.js', 'list.js', 'net.js', 'translate.js', 'i18n.js', 'en.js',
               'manifest.webmanifest', 'icon-192.png?v=4', 'icon-512.png?v=4', 'icon-180.png?v=4'];
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(names => Promise.all(names.filter(name => name !== CACHE).map(name => caches.delete(name))))
    .then(() => self.clients.claim()));
});
const IMMUTABLE = /\\/vendor\\//;
const SLOW = 2500;
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== location.origin) return;
  event.respondWith((async () => {
    const held = await caches.match(event.request);
    if (IMMUTABLE.test(url.pathname) && held) return held;
    const cacheable = !url.search || /^\\?v=\\d+$/.test(url.search);
    const live = fetch(event.request).then(response => {
      if (response.ok && cacheable) {
        const copy = response.clone();
        caches.open(CACHE).then(cache => cache.put(event.request, copy)).catch(() => {});
      }
      return response;
    });
    if (!held) return live;
    const patience = new Promise(resolve => setTimeout(() => resolve(null), SLOW));
    const quick = await Promise.race([live.catch(() => null), patience]);
    return quick || held;
  })());
});`;

/* One release as it lies on the site. Every file says which build it is of; app.js asks files.js for a name that is
   new in each build, which is what a real one does sooner or later. */
function release(build, {source = SW, broken = ''} = {}) {
  const fn = build.replace(/\W/g, '_'), out = new Map();
  for (const name of shellOf(source)) {
    const path = name.split('?')[0].replace(/^\.\/$/, 'index.html');
    out.set(path, `/* ${path} of ${build} */\n${{
      'app.js': `import {${fn}, kept as was} from './files.js';\nexport const BUILD = '${build}';\n${broken}`,
      'files.js': `export const ${fn} = 1, kept = 2;`,
      'en.js': 'export default {};'
    }[path] || ''}`);
  }
  out.set('sw.js', swOf(build, source));
  out.set('vendor/pdf.min.js', 'pdf.js');
  out.set('vendor/pdf.worker.min.js', 'pdf.js worker');
  return out;
}

/* The phone. Its time goes by only when nothing else is going on, so that waiting two and a half seconds for a file
   takes none, and comes out the same on a busy machine. LIMIT is in seconds of ours: past that something is stuck. */
const LIMIT = 30_000;
function phone() {
  const stores = new Map(), windows = new Set(), asked = [], timers = [];
  const signal = {on: true, swallows: false, says: 0};
  let site = new Map(), stale = new Map(), now = 0, drivers = 0;
  const later = (fn, ms = 0, ...rest) => { timers.push({at: now + ms, run: () => fn(...rest)}); return timers.length; };
  const turn = () => new Promise(resolve => setImmediate(resolve));
  /* What is asked for is carried on with until it is done; time is moved on whenever nothing else moves. */
  let moves = 0;
  async function run(promise) {
    const mine = ++drivers, began = performance.now();
    let over = null, idle = 0, seen = -1;
    Promise.resolve(promise).then(value => { over = {value}; }, error => { over = {error}; });
    try {
      while (!over) {
        await turn();
        if (performance.now() - began > LIMIT) throw new Error('it goes on and on');
        if (moves !== seen) { seen = moves; idle = 0; }
        if (drivers !== mine || ++idle < 12) continue;
        idle = 0;
        timers.sort((a, b) => a.at - b.at);
        const next = timers.shift();
        if (!next) throw new Error('nothing is going on, and nothing is left to wait for');
        now = Math.max(now, next.at);
        next.run();
      }
    } finally { drivers--; }
    if (over.error) throw over.error;
    return over.value;
  }

  const urlOf = request => { moves++; return new URL(typeof request === 'string' ? request : request.url, BASE).href; };
  const copy = held => new Response(held.body, {status: held.status, headers: held.headers});
  const cacheOf = store => ({
    async match(request) { const held = store.get(urlOf(request)); return held ? copy(held) : undefined; },
    async put(request, response) {
      const body = await response.arrayBuffer();
      if (world.full) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
      if (world.cut > 0 && --world.cut === 0) { world.killed = true; }
      if (world.killed) return new Promise(() => {});
      store.set(urlOf(request), {body, status: response.status, headers: [...response.headers]});
    },
    async delete(request) { return store.delete(urlOf(request)); },
    async keys() { return [...store.keys()].map(url => ({url})); },
    async addAll(names) {
      const got = await Promise.all(names.map(async name => [name, await fetchImpl(name)]));
      if (got.some(([, response]) => !response.ok)) throw new TypeError('addAll');
      for (const [name, response] of got) await this.put(name, response);
    }
  });
  const caches = {
    async open(name) { if (!stores.has(name)) stores.set(name, new Map()); return cacheOf(stores.get(name)); },
    async has(name) { return stores.has(name); },
    async keys() { return [...stores.keys()]; },
    async delete(name) { return stores.delete(name); },
    async match(request) {
      for (const store of stores.values()) { const held = store.get(urlOf(request)); if (held) return copy(held); }
      return undefined;
    }
  };

  async function fetchImpl(request, init = {}) {
    const url = new URL(urlOf(request)), path = url.pathname.replace('/phone/', '') || 'index.html';
    asked.push({path, search: url.search, cache: init.cache || 'default'});
    await turn();
    if (signal.swallows) return new Promise(() => {});
    if (!signal.on) throw new TypeError('Load failed');
    if (world.slow.has(path)) await new Promise(resolve => later(resolve, world.slow.get(path)));
    if (signal.says) return new Response('Service Unavailable', {status: signal.says, headers: {'Content-Type': 'text/html'}});
    // The servers in between keep a file for ten minutes under the name it was asked for by.
    const from = stale.has(path) && (!url.search || world.blind) ? stale : site;
    if (!from.has(path)) return new Response('not found', {status: 404, headers: {'Content-Type': 'text/html'}});
    return new Response(from.get(path), {status: 200, headers: {'Content-Type': typeOf(path), Vary: 'Accept-Encoding'}});
  }

  /* One worker, and the promises its events are kept alive by. */
  function worker(code) {
    const listeners = {}, alive = new Set();
    const own = {code, state: 'parsed', skipped: false, changed: [], build: /const CACHE = '([^']+)'/.exec(code)[1]};
    const self = {
      addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); },
      skipWaiting: async () => { own.skipped = true; await settle(own); },
      clients: {
        claim: async () => { for (const page of windows) turnTo(page, own); },
        matchAll: async () => [...windows].filter(page => page.by === own).map(page => ({postMessage: data => page.said(data)}))
      }
    };
    new Function('self', 'caches', 'fetch', 'location', 'navigator', 'setTimeout', code)(
      self, caches, fetchImpl, new URL('sw.js', BASE), {get onLine() { return signal.on; }}, later);
    own.fire = (type, extra = {}) => {
      const event = {...extra, waitUntil: promise => {
        event.kept = promise;
        const held = Promise.resolve(promise).catch(() => {}).then(() => alive.delete(held));
        alive.add(held);
      }};
      for (const fn of listeners[type] || []) fn(event);
      return event;
    };
    own.done = async () => { while (alive.size) await Promise.all([...alive]); };
    return own;
  }
  const turnTo = (page, by) => { if (page.by !== by) { page.by = by; page.turned?.(); } };

  const reg = {active: null, waiting: null};
  /* A browser's own rule: the one that waits takes over when it has asked to, or when no page is left — and in
     either case not before the one in charge has finished what it was doing. */
  async function settle(next) {
    if (reg.waiting !== next || !(next.skipped || !windows.size || !reg.active)) return;
    if (reg.active) await reg.active.done();
    if (reg.waiting !== next) return;
    reg.waiting = null; reg.active = next; next.state = 'activating';
    const event = next.fire('activate');
    for (const page of windows) if (page.by) turnTo(page, next);
    await Promise.resolve(event.kept).catch(() => {});
    next.state = 'activated';
  }

  /* What a browser does by itself after a page has been opened: sw.js is asked for, and one that is different is
     installed, the whole file run anew. */
  async function update() {
    let code = '';
    try { const answer = await fetchImpl('sw.js?browser'); if (answer.ok) code = await answer.text(); } catch (_) { return 'offline'; }
    const last = reg.waiting || reg.active;
    if (!code || (last && last.code === code)) return 'same';
    const next = worker(code), turnsInto = state => { next.state = state; for (const fn of [...next.changed]) fn(); };
    reg.installing = next;
    for (const fn of [...world.found]) fn();
    try { await next.fire('install').kept; } catch (error) { world.refused = String(error.message); turnsInto('redundant'); return 'refused'; }
    Object.assign(reg, {installing: null, waiting: next});
    turnsInto('installed');
    await settle(next);
    return 'installed';
  }
  function ask(url, {mode = 'cors', method = 'GET', by = reg.active} = {}) {
    const request = {url: new URL(url, BASE).href, method, mode};
    if (!by) return fetchImpl(request);
    let answer = null;
    by.fire('fetch', {request, respondWith: promise => { answer = Promise.resolve(promise); }});
    return answer || fetchImpl(request);
  }
  /* A page: index.html, and then every part of the app one after the other. */
  async function open(url = './', {mid = null} = {}) {
    const page = {by: reg.active, heard: [], said: data => page.heard.push(data), builds: new Set(), missing: [], files: new Map()};
    const part = async (name, options) => {
      const answer = await Promise.resolve(ask(name, options)).catch(() => null);
      const text = answer && answer.ok ? await answer.text() : '', build = /nonmun-v[\w.]+/.exec(text)?.[0];
      if (build) page.builds.add(build); else page.missing.push(name);
      page.files.set(name, text);
    };
    await part(url, {mode: 'navigate', by: page.by});
    windows.add(page);
    if (mid) await mid(page);
    for (const name of shellOf(SW).filter(file => /\.(js|css)$/.test(file))) await part(name, {by: page.by});
    page.build = [...page.builds].join(' + ');
    page.close = () => windows.delete(page);
    return page;
  }
  /* What a page says to the worker in charge of it, and what it hears back. */
  async function tell(page, data, by = page.by) {
    let heard;
    const event = by.fire('message', {data, ports: [{postMessage: said => { heard = said; }}]});
    await event.kept;
    return heard;
  }

  const world = {
    stores, signal, asked, reg, windows, caches, later, fetchImpl, update, ask, open, tell,
    slow: new Map(), full: false, cut: 0, killed: false, blind: false, refused: '', found: new Set(),
    run,
    held: () => [...stores.keys()].sort(),
    deploy(files, {holding = []} = {}) {
      stale = new Map([...stale, ...holding.map(path => [path, site.get(path)])]);
      site = files;
    },
    caughtUp() { stale = new Map(); },
    get site() { return site; },
    get now() { return now; },
    pass: ms => run(new Promise(resolve => later(resolve, ms))),
    /* iOS stops a worker whenever it likes, and starts it again from the file with nothing in its memory. */
    restart() {
      const again = worker(reg.active.code);
      for (const page of windows) if (page.by === reg.active) page.by = again;
      reg.active = again;
    },
    /* Everything put away: what the worker had still to do is done. */
    rest: () => run((async () => { for (const by of [reg.active, reg.waiting]) if (by) await by.done(); })()),
    /* The usual visit: opened, up, everything that goes on behind it finished, and closed again. */
    async visit(url) {
      const page = await run(open(url));
      const build = page.files.get('app.js') && /BUILD = '([^']+)'/.exec(page.files.get('app.js'))?.[1];
      if (page.by) await run(tell(page, {ask: 'opened', build}));
      await run(update());
      if (reg.waiting) await run(tell(page, {ask: 'take over'}, reg.waiting));
      await world.rest();
      page.close();
      return page;
    }
  };
  return world;
}

/* A phone that has had the app for a while. */
async function used(build = 'nonmun-v70') {
  const p = phone();
  p.deploy(release(build));
  await p.visit();
  const page = await p.visit();
  assert.equal(page.build, build, p.refused);
  p.asked.length = 0;
  return p;
}
const plain = asked => asked.filter(({path, search}) => shellOf(SW).some(name => name.split('?')[0] === path) && !/build=/.test(search));

/* ---------- a release arriving ---------- */
test('a page is never made of two builds, whatever the signal does while a release is arriving', async () => {
  const p = await used('nonmun-v70');
  p.deploy(release('nonmun-v71'));
  /* The signal lasts for some of the files and not for the rest: app.js of the new build used to be put beside
     files.js of the old one, and one name missing between them leaves the whole page blank. */
  for (const name of ['files.js', 'net.js', 'en.js']) p.slow.set(name, 30_000);
  const before = p.now, page = await p.run(p.open());
  assert.equal(page.build, 'nonmun-v70', 'all of it is the build this phone had');
  assert.deepEqual(page.missing, []);
  assert.ok(p.now - before <= 3500, `and it is not waited for longer than a reader would (${p.now - before} ms)`);

  // It goes on coming down behind the page, and the next opening is all of the new one.
  await p.run(p.tell(page, {ask: 'opened', build: 'nonmun-v70'}));
  await p.rest();
  assert.equal(page.heard.at(-1)?.build, 'nonmun-v71', 'and the page that is open is told that it is here');
  page.close();
  assert.equal((await p.run(p.open())).build, 'nonmun-v71');
});

/* A new version of the app has to arrive the next time 논문 is opened. Serving the cache first and refreshing behind
   it meant a change landed only on the opening after that, which is how a setting that had been shipped was not on
   the phone. So the site is asked first, and only what has the same name for good is taken from the phone unasked. */
test('with signal an opening is given the new build, all of it, and pdf.js comes from this phone', async () => {
  const p = await used('nonmun-v70');
  // The servers in between still hand out the old files under their plain names.
  p.deploy(release('nonmun-v71'), {holding: ['app.js', 'files.js', 'index.html']});
  const page = await p.run(p.open());
  assert.equal(page.build, 'nonmun-v71', 'the opening that comes after the release has it');
  assert.deepEqual(page.missing, []);
  const got = p.asked.filter(({search}) => /build=/.test(search));
  assert.equal(got.length, shellOf(SW).length, 'every file of it was fetched');
  assert.ok(got.every(({search, cache}) => search.includes('build=nonmun-v71') && cache === 'no-store'),
    'under the name of the build, so that no older copy could answer for it');
  assert.deepEqual(plain(p.asked), [], 'and none under its plain name');

  p.asked.length = 0;
  const pdf = await p.run(p.ask('vendor/pdf.min.js'));
  assert.equal(await pdf.text(), 'pdf.js');
  assert.ok(!p.asked.some(({path}) => path.startsWith('vendor/')), 'pdf.js is not fetched again');
});

test('with no signal, or one that swallows what is sent, the app opens whole from the phone', async () => {
  const p = await used('nonmun-v70');
  p.deploy(release('nonmun-v71'));
  p.signal.on = false;
  const off = await p.run(p.open());
  assert.equal(off.build, 'nonmun-v70');
  assert.deepEqual(off.missing, []);
  off.close();
  // In a tunnel the phone goes on saying that it has signal. The site is given its second, and no longer.
  Object.assign(p.signal, {on: true, swallows: true});
  const before = p.now;
  const tunnel = await p.run(p.open());
  assert.equal(tunnel.build, 'nonmun-v70');
  assert.deepEqual(tunnel.missing, []);
  assert.ok(p.now - before <= 1000, `and not after ${p.now - before} ms of a blank screen`);
  assert.equal(await (await p.run(p.ask('vendor/pdf.worker.min.js'))).text(), 'pdf.js worker', 'and a saved PDF opens too');
});

test('a site that is falling over is not put in place of a copy that works', async () => {
  const p = await used('nonmun-v70');
  for (const says of [503, 404]) {
    p.signal.says = says;
    const page = await p.run(p.open());
    assert.equal(page.build, 'nonmun-v70', `the site says ${says}`);
    assert.deepEqual(page.missing, []);
    page.close();
  }
});

test('a release that is not all there is not taken in, and is once it is', async () => {
  const half = {
    'a file that has not come up yet': files => files.delete('marks.js'),
    'app.js still the one before': files => files.set('app.js', release('nonmun-v70').get('app.js')),
    'app.js still the one before, though it would start': files =>
      files.set('app.js', release('nonmun-v70').get('app.js').replace('nonmun_v70', 'nonmun_v71')),
    'a module still the one before, without the name app.js asks for': files => files.set('files.js', release('nonmun-v70').get('files.js')),
    'a page of somebody else’s in place of a script': files => files.delete('net.js')
  };
  for (const [what, spoil] of Object.entries(half)) {
    const p = await used('nonmun-v70');
    const files = release('nonmun-v71');
    spoil(files);
    p.deploy(files);
    const page = await p.visit();
    assert.equal(page.build, 'nonmun-v70', what);
    assert.equal(await p.run(p.update()), 'refused', `${what}: the new worker does not have it either`);
    assert.ok(!(await p.run(p.tell(page, {ask: 'look'}, p.reg.active)))?.build?.includes('v71'), what);

    p.deploy(release('nonmun-v71'));
    assert.equal((await p.visit()).build, 'nonmun-v71', `${what}: and the whole of it is taken in when it is there`);
  }
});

test('servers that keep old files whatever they are asked cannot put a mixture together either', async () => {
  const p = await used('nonmun-v70');
  p.deploy(release('nonmun-v71'), {holding: ['files.js']});
  p.blind = true;                          // the build's name in the address makes no difference to these
  const page = await p.visit();
  assert.equal(page.build, 'nonmun-v70');
  assert.match(p.refused, /app\.js asks files\.js for nonmun_v71/, 'the two do not fit, and that is noticed before it is put away');
  p.caughtUp();
  assert.equal((await p.visit()).build, 'nonmun-v71');
});

/* GitHub's servers do just that: they go by the address without what follows the question mark. */
test('one file of the release before is enough to keep a release out, whichever it is and though it would fit', async () => {
  for (const name of shellOf(SW).filter(file => /\.(js|css|html)$/.test(file))) {
    const p = await used('nonmun-v70'), files = release('nonmun-v71');
    files.set(name, files.get(name).replaceAll('nonmun-v71', 'nonmun-v70'));
    p.deploy(files);
    assert.equal((await p.visit()).build, 'nonmun-v70', name);
    assert.match(p.refused, new RegExp(`${name.replace('.', '\\.')} is not of nonmun-v71`));
    p.deploy(release('nonmun-v71'));
    assert.equal((await p.visit()).build, 'nonmun-v71', `${name}: and then all of it`);
  }
});

test('every file of the app says which build it is of, and all say the same', () => {
  const build = /const CACHE = '([^']+)'/.exec(SW)[1];
  for (const name of ['sw.js', ...shellOf(SW).filter(file => /\.(js|css|html)$/.test(file))]) {
    // Changed all at once, by the one command that the README has for it.
    const said = [...new Set(read(name).match(/nonmun-v\d[\w.]*/g))];
    assert.deepEqual(said, [build], `${name}: phones take in nothing of a release in which one file has another name`);
  }
});

test('cut off while it is being put away, or with no room for it, a build is not there at all', async () => {
  const p = await used('nonmun-v70');
  p.deploy(release('nonmun-v71'));
  p.full = true;
  const page = await p.run(p.open());
  assert.equal(page.build, 'nonmun-v70', 'no room');
  page.close();
  assert.ok(!p.held().includes('nonmun-v71'), 'and what there was room for does not stay to take it up');
  p.full = false;

  p.cut = 6;                               // iOS stops the worker in the middle of it
  const cut = await p.run(p.open());
  assert.equal(cut.build, 'nonmun-v70', 'cut off');
  cut.close();
  Object.assign(p, {cut: 0, killed: false});
  p.restart();
  const next = await p.run(p.open());
  assert.equal(next.build, 'nonmun-v71', 'taken in from the start the next time');
  assert.deepEqual(next.missing, []);
});

/* ---------- pdf.js ---------- */
test('pdf.js outlasts every release, and is on the phone before the first PDF is opened', async () => {
  const p = await used('nonmun-v70');
  const viewer = () => [...(p.stores.get(p.held().find(name => /pdfjs/.test(name))) || new Map()).keys()].map(url => url.replace(BASE, ''));
  assert.deepEqual(viewer().sort(), ['vendor/pdf.min.js', 'vendor/pdf.worker.min.js'], 'nobody has opened a PDF yet');
  await p.run(p.ask('vendor/cmaps/UniKS-UCS2-H.bcmap')).catch(() => {});
  for (const build of ['nonmun-v71', 'nonmun-v72', 'nonmun-v73']) {
    p.deploy(release(build));
    assert.equal((await p.visit()).build, build);
  }
  p.signal.on = false;
  p.asked.length = 0;
  assert.equal(await (await p.run(p.ask('vendor/pdf.min.js'))).text(), 'pdf.js', 'three releases later, with no signal');
  assert.deepEqual(p.asked, []);
});

test('another pdf.js would be kept under another name', () => {
  const version = /const VENDOR = 'nonmun-pdfjs-([\d.]+)'/.exec(SW)?.[1];
  assert.ok(version, 'the cache is named after the release of pdf.js');
  assert.ok(!/^nonmun-v\d/.test(`nonmun-pdfjs-${version}`), 'and is not taken for a build of the app');
  for (const file of ['vendor/pdf.min.js', 'vendor/pdf.worker.min.js']) {
    assert.ok(read(file).includes(`"${version}"`), `${file} is that release: files under vendor/ are never fetched twice under one name`);
  }
});

/* ---------- from one worker to the next ---------- */
test('the worker of a newer build does not take over in the middle of a page', async () => {
  const p = await used('nonmun-v70');
  p.deploy(release('nonmun-v71'));
  p.signal.swallows = true;                // the page itself is given out in a tunnel: the build the phone has
  const page = await p.run(p.open('./', {mid: async () => {
    p.signal.swallows = false;             // and then the new worker comes down whole while its scripts are on their way
    assert.equal(await p.update(), 'installed');
    assert.ok(p.reg.waiting, 'it is here, and it waits');
  }}));
  assert.equal(page.build, 'nonmun-v70', 'every file of the page is of the build its first was');
  assert.deepEqual(page.missing, []);

  assert.equal(p.reg.active.build, 'nonmun-v70');
  await p.run(p.tell(page, {ask: 'take over'}, p.reg.waiting));
  assert.equal(p.reg.active.build, 'nonmun-v71', 'the page is up and lets it in');
  page.close();
  assert.equal((await p.run(p.open())).build, 'nonmun-v71');
});

test('a worker that iOS has stopped goes on giving out the same build', async () => {
  const p = await used('nonmun-v70');
  const page = await p.run(p.open('./', {mid: async () => { p.restart(); }}));
  assert.equal(page.build, 'nonmun-v70');
  assert.deepEqual(page.missing, []);
});

test('two workers bringing in the same build at once do not undo each other', async () => {
  const p = await used('nonmun-v70');
  p.deploy(release('nonmun-v71'));
  // The browser looks for a new worker by itself, just as the old one is taking the new build in for an opening.
  const [page] = await p.run(Promise.all([p.open(), p.update()]));
  assert.ok(['nonmun-v70', 'nonmun-v71'].includes(page.build), page.build);
  assert.deepEqual(page.missing, []);
  page.close();
  await p.rest();
  const next = await p.run(p.open());
  assert.equal(next.build, 'nonmun-v71');
  assert.deepEqual(next.missing, []);
});

test('a phone on the worker from before this is brought over, with its pdf.js, and what is not ours is left alone', async () => {
  const p = phone();
  p.deploy(release('nonmun-v55', {source: V55}));
  await p.visit();
  assert.equal((await p.visit()).build, 'nonmun-v55');
  await p.run(p.ask('vendor/pdf.min.js'));
  await p.rest();
  await p.run(p.caches.open('somebody-elses'));
  assert.ok([...p.stores.get('nonmun-v55').keys()].some(url => /vendor/.test(url)), 'pdf.js lies among the files of the build');

  p.deploy(release('nonmun-v56'));
  const page = await p.run(p.open());
  assert.equal(await p.run(p.update()), 'installed');
  assert.equal(p.reg.active.build, 'nonmun-v56', 'one that hands files out one at a time is not left to it');
  await p.rest();
  page.close();
  assert.ok(!p.held().includes('nonmun-v55'), 'what it kept goes');
  assert.ok(p.held().includes('somebody-elses'), 'and nothing else does');
  p.signal.on = false;
  p.asked.length = 0;
  assert.equal(await (await p.run(p.ask('vendor/pdf.min.js'))).text(), 'pdf.js');
  assert.deepEqual(p.asked, [], 'a PDF opened under the old one opens under the new with no signal');
  assert.equal((await p.run(p.open())).build, 'nonmun-v56');
});

/* The rounds before a release change sw.js without changing the name of the build. */
test('the same build under another worker is taken in whole over what the old one had put together', async () => {
  const p = phone();
  p.deploy(release('nonmun-v55', {source: V55}));
  await p.visit();
  await p.visit();
  await p.run(p.ask('vendor/pdf.min.js'));
  await p.rest();
  p.deploy(release('nonmun-v55'));
  await p.visit();
  p.signal.on = false;
  const page = await p.run(p.open());
  assert.equal(page.build, 'nonmun-v55');
  assert.deepEqual(page.missing, []);
  assert.equal(await (await p.run(p.ask('vendor/pdf.min.js'))).text(), 'pdf.js');
});

/* ---------- a build that does not work ---------- */
test('a build that did not come up is not given again, and the one before it is', async () => {
  const p = await used('nonmun-v70');
  p.deploy(release('nonmun-v71'));
  const page = await p.run(p.open());
  assert.equal(page.build, 'nonmun-v71');
  assert.deepEqual(await p.run(p.tell(page, {ask: 'failed', why: 'TypeError: x is not a function'})), {again: true});
  page.close();
  for (let i = 0; i < 3; i++) {
    assert.equal((await p.visit()).build, 'nonmun-v70', 'opened again, and again, it is the one that works');
  }
  // With no signal as well, and whichever worker is in charge by now.
  p.signal.on = false;
  p.restart();
  const back = await p.run(p.open());
  assert.equal(back.build, 'nonmun-v70');
  assert.deepEqual(await p.run(p.tell(back, {ask: 'opened', build: 'nonmun-v70'})),
    {build: 'nonmun-v70', failed: 'nonmun-v71', why: 'TypeError: x is not a function'}, 'and the page is told why it is');
  back.close();
  p.signal.on = true;
  p.deploy(release('nonmun-v72'));
  assert.equal((await p.visit()).build, 'nonmun-v72', 'until there is a newer one');
});

test('what did not come up is held against the build of that page, not against one that came in behind it', async () => {
  const p = await used('nonmun-v70');
  p.deploy(release('nonmun-v71'));
  p.slow.set('files.js', 30_000);
  const page = await p.run(p.open());
  assert.equal(page.build, 'nonmun-v70', 'the new one takes too long to be waited for');
  await p.rest();
  p.slow.clear();
  p.restart();                                                // iOS stops the worker, and it no longer knows
  assert.deepEqual(await p.run(p.tell(page, {ask: 'failed', why: 'x', build: 'nonmun-v70'})), {again: true});
  page.close();
  const next = await p.run(p.open());
  assert.equal(next.build, 'nonmun-v71', 'which nobody has opened yet, and which there is nothing against');
  assert.equal((await p.run(p.tell(next, {ask: 'look'}))).failed, '');
  // One that is no longer here has nothing to be held against it, and nor has any other.
  assert.deepEqual(await p.run(p.tell(next, {ask: 'failed', why: 'x', build: 'nonmun-v1'})), {again: true});
  next.close();
  assert.equal((await p.run(p.open())).build, 'nonmun-v71');
});

test('asked for by hand, a build that did not come up is fetched once more and tried again', async () => {
  const p = await used('nonmun-v70');
  p.deploy(release('nonmun-v71'));
  const page = await p.run(p.open());
  await p.run(p.tell(page, {ask: 'failed', why: 'out of memory'}));
  page.close();
  const back = await p.run(p.open());
  assert.equal((await p.run(p.tell(back, {ask: 'look'}))).build, 'nonmun-v70', 'not by itself');
  assert.equal((await p.run(p.tell(back, {ask: 'look', again: true}))).build, 'nonmun-v71', 'but when the reader asks');
  back.close();
  assert.equal((await p.run(p.open())).build, 'nonmun-v71');
});

test('with nothing to go back to, the build is fetched afresh', async () => {
  const p = phone();
  p.deploy(release('nonmun-v70'));
  await p.visit();
  // Something in it is not as it was published.
  const store = p.stores.get('nonmun-v70');
  store.set(`${BASE}files.js`, {...store.get(`${BASE}files.js`), body: new TextEncoder().encode('/* files.js of nonmun-v69 */').buffer});
  const page = await p.run(p.open());
  assert.equal(page.build, 'nonmun-v70 + nonmun-v69');
  assert.deepEqual(await p.run(p.tell(page, {ask: 'failed'})), {again: true});
  page.close();
  assert.equal((await p.run(p.open())).build, 'nonmun-v70', 'and is of a piece again');

  // With no signal that cannot be done, and it is not said to have been.
  const off = await p.run(p.open());
  p.signal.on = false;
  assert.match((await p.run(p.tell(off, {ask: 'failed'}))).error, /Load failed/);
  off.close();
  assert.equal((await p.run(p.open())).build, 'nonmun-v70', 'what is here is still given: it may do better this time');
});

test('two builds are kept, and the one to go back to is one that has opened here', async () => {
  const p = await used('nonmun-v70');
  // Two releases come down behind a page that stays open and never open themselves; both turn out not to work.
  for (const build of ['nonmun-v71', 'nonmun-v72']) {
    p.deploy(release(build));
    const page = await p.run(p.open());
    assert.equal(page.build, build);
    await p.run(p.tell(page, {ask: 'failed'}));
    page.close();
    assert.equal((await p.visit()).build, 'nonmun-v70');
  }
  assert.deepEqual(p.held().filter(name => /-v\d/.test(name)), ['nonmun-v70', 'nonmun-v72'], 'the newest, and the one that works');
  for (const build of ['nonmun-v73', 'nonmun-v74', 'nonmun-v75']) { p.deploy(release(build)); await p.visit(); }
  assert.deepEqual(p.held().filter(name => /-v\d/.test(name)), ['nonmun-v74', 'nonmun-v75']);
});

test('when the site goes back to an earlier build the phone goes with it, whatever its clock says', async t => {
  const p = await used('nonmun-v70');
  t.mock.timers.enable({apis: ['Date'], now: Date.now() + 1e10});       // a clock that is months ahead for a while
  p.deploy(release('nonmun-v71'));
  assert.equal((await p.visit()).build, 'nonmun-v71');
  t.mock.timers.reset();
  p.deploy(release('nonmun-v70'));
  assert.equal((await p.visit()).build, 'nonmun-v70', 'the site has taken v71 back');
  p.deploy(release('nonmun-v72'));
  assert.equal((await p.visit()).build, 'nonmun-v72');
});

test('a phone that has lost its copy takes it in again by itself', async () => {
  const p = await used('nonmun-v70');
  for (const name of p.held()) p.stores.delete(name);      // iOS clears what a site has kept, and leaves the worker
  const page = await p.visit();
  assert.equal(page.build, 'nonmun-v70');
  assert.deepEqual(page.missing, []);
  p.signal.on = false;
  const off = await p.run(p.open());
  assert.equal(off.build, 'nonmun-v70', 'and has it for the next time there is no signal');
  assert.deepEqual(off.missing, []);
});

/* ---------- what is asked of it ---------- */
test('coming back from Dropbox or Google the app opens from the phone, and the code stays on it', async () => {
  const p = await used('nonmun-v70');
  const page = await p.run(p.open('./?code=SECRET&state=abc'));
  assert.equal(page.build, 'nonmun-v70');
  await p.rest();
  assert.ok(!p.asked.some(({search}) => /SECRET/.test(search)), 'the code is not sent to the site');
  assert.ok(![...p.stores.values()].some(store => [...store.keys()].some(url => /SECRET/.test(url))), 'nor written down');
});

test('what is not the app is none of its business', async () => {
  const p = await used('nonmun-v70');
  const by = p.reg.active, answered = [];
  const fire = request => by.fire('fetch', {request, respondWith: () => answered.push(request.url)});
  fire({url: 'https://api.zotero.org/users/1/items', method: 'GET', mode: 'cors'});
  fire({url: `${BASE}app.js`, method: 'POST', mode: 'cors'});
  fire({url: 'https://x.test/images/one.png', method: 'GET', mode: 'no-cors'});
  fire({url: `${BASE}README.md`, method: 'GET', mode: 'navigate'});
  assert.deepEqual(answered, []);
});

/* ---------- the page that does not come up ---------- */
const GUARD = [...parseHTML(read('index.html')).document.querySelectorAll('head script')].map(node => node.textContent)
  .find(text => /window\.gate/.test(text));

/* One page load as a browser goes about it: the script at the top of the page, then app.js, which starts only if every
   name it asks for is there. `then` is what the reader, the signal or the site does while it is on the screen. */
async function load(p, {language = 'ko-KR', stored = {}, session = new Map(), silent = false} = {}) {
  const page = await p.run(p.open()), {document} = parseHTML(read('index.html'));
  // The page is of the build it came out of.
  document.querySelector('meta[name="build"]').setAttribute('content', /nonmun-v[\w.]+/.exec(page.files.get('./'))?.[0] || '');
  const heard = {}, onTurn = [], onFound = new Set();
  const on = (type, fn) => { (heard[type] ||= []).push(fn); };
  const outOf = ({by}) => by && {
    get state() { return by.state; },
    postMessage: (data, ports = []) => { by.fire('message', {data, ports}); },
    addEventListener: (type, fn) => by.changed.push(fn)
  };
  page.turned = () => { for (const fn of onTurn) fn(); };
  const reg = {
    get waiting() { return outOf({by: p.reg.waiting}) || null; },
    get installing() { return outOf({by: p.reg.installing}) || null; },
    addEventListener: (type, fn) => { onFound.add(fn); p.found.add(fn); },
    update: () => p.update(),
    unregister: async () => { Object.assign(p.reg, {active: null, waiting: null}); }
  };
  const world = {page, document, session, reloaded: false, opened: false, asleep: false, reg};
  const window = {caches: p.caches}, own = new Map(Object.entries(stored));
  const kept = map => ({getItem: key => (map.has(key) ? map.get(key) : null), setItem: (key, value) => { map.set(key, String(value)); }});
  class Channel {
    constructor() { this.port1 = {onmessage: null}; this.port2 = {postMessage: data => { p.later(() => this.port1.onmessage?.({data})); }}; }
  }
  Object.defineProperty(document, 'visibilityState', {get: () => (world.asleep ? 'hidden' : 'visible'), configurable: true});
  document.addEventListener = on;
  new Function('window', 'document', 'navigator', 'location', 'localStorage', 'sessionStorage', 'caches', 'fetch',
    'setTimeout', 'clearTimeout', 'addEventListener', 'MessageChannel', GUARD)(
    window, document,
    {language, serviceWorker: {
      get controller() { return outOf({by: page.by}) || null; },
      addEventListener: (type, fn) => { if (type === 'controllerchange') onTurn.push(fn); },
      register: async () => { void p.update().catch(() => {}); return reg; },
      getRegistration: async () => (p.reg.active ? reg : undefined)
    }},
    {reload() { world.reloaded = true; }}, kept(own), session === null ? undefined : kept(session), p.caches,
    (file, init) => p.fetchImpl(file, init),
    (fn, ms) => { const id = {}; p.later(() => { if (!id.off && !page.gone) fn(); }, ms); return id; },
    id => { if (id) id.off = true; }, on, Channel);
  world.fire = (type, event = {}) => { for (const fn of heard[type] || []) fn(event); };
  world.gate = window.gate;
  world.stuck = document.getElementById('stuck');
  world.leave = () => { page.gone = true; page.close(); for (const fn of onFound) p.found.delete(fn); };

  const app = page.files.get('app.js'), files = page.files.get('files.js');
  const wanted = /import \{(\w+)/.exec(app)?.[1];
  if (silent) return world;                                                          // nothing is heard of app.js
  if (!app || !wanted || !files.includes(`const ${wanted}`)) world.fire('error', {target: {tagName: 'SCRIPT', src: `${BASE}app.js`}});
  else if (/throw/.test(app)) world.fire('error', {target: window, message: 'broken', error: new TypeError('broken')});
  else { window.gate.running = true; window.gate.open(); world.opened = true; }
  return world;
}
/* Until it is so, by this phone's own clock. */
const until = (p, so, ms = 120_000) => p.run((async () => {
  for (let waited = 0; !so(); waited += 50) {
    if (waited > ms) throw new Error('it never came to that');
    await new Promise(resolve => p.later(resolve, 50));
  }
})());
/* The app opened, and whatever it does by itself until it is on the screen or says that it is not. */
async function launch(p, options = {}) {
  const session = options.session === undefined ? new Map() : options.session, trail = [];
  for (let i = 0; i < 12; i++) {
    const world = await load(p, {...options, session});
    trail.push(world.page.build);
    await until(p, () => world.reloaded || world.opened || !world.stuck.hidden);
    if (!world.reloaded) return Object.assign(world, {trail});
    world.leave();
  }
  throw new Error(`it goes round and round: ${trail.join(', ')}`);
}

test('a release that does not start on this phone puts the one before it back by itself', async () => {
  const p = await used('nonmun-v70');
  p.deploy(release('nonmun-v71', {broken: 'throw new TypeError("broken");'}));
  const app = await launch(p);
  assert.deepEqual(app.trail, ['nonmun-v71', 'nonmun-v70'], 'tried once, and then the one that works, with nobody touching anything');
  assert.equal(app.opened, true);
  assert.equal(app.stuck.hidden, true, 'and nothing said about it going wrong');
  app.leave();
  const next = await launch(p);
  assert.deepEqual(next.trail, ['nonmun-v70'], 'it is not tried again every time');
  next.leave();
  p.deploy(release('nonmun-v72'));
  assert.deepEqual((await launch(p)).trail, ['nonmun-v72'], 'until there is a repaired one');
});

test('the first visit, put together by the site out of two releases, comes up all the same', async () => {
  const p = phone();
  p.deploy(release('nonmun-v70'));
  p.deploy(release('nonmun-v71'), {holding: ['files.js']});
  const app = await launch(p);
  assert.equal(app.trail[0], 'nonmun-v71 + nonmun-v70', 'this is what came');
  assert.equal(app.stuck.hidden, false, 'which is said, rather than left blank');
  // The worker takes the whole of it in, and the page is opened again out of that.
  await until(p, () => app.reloaded);
  app.leave();
  const next = await launch(p, {session: app.session});
  assert.deepEqual(next.trail, ['nonmun-v71']);
  assert.equal(next.opened, true);
});

test('when nothing helps the page says so instead of staying blank, and opens as soon as something does', async () => {
  const p = phone();
  p.deploy(release('nonmun-v70', {broken: 'throw new TypeError("broken");'}));
  await p.run(p.update());                                   // the worker is here; no build has ever opened
  const app = await launch(p);
  assert.ok(app.trail.length <= 4, `it does not go round and round (${app.trail.length})`);
  assert.equal(app.stuck.hidden, false);
  assert.match(app.stuck.textContent, /앱이 열리지 않았습니다/);
  assert.match(app.stuck.textContent, /보내지 않은 변경은 그대로 있습니다/, 'and that nothing has been lost');
  assert.equal(app.document.getElementById('stuck-why').textContent, 'broken', 'with what went wrong, for whoever repairs it');

  // The repaired one comes out while this is on the screen: the browser finds its worker, and that is enough.
  p.deploy(release('nonmun-v71'));
  await p.run(p.update());
  await until(p, () => app.reloaded);
  app.leave();
  const next = await launch(p, {session: app.session});
  assert.deepEqual(next.trail, ['nonmun-v71']);
  assert.equal(next.opened, true);
  assert.equal(next.stuck.hidden, true);
});

test('left on that page, the app opens by itself once there is something to open, and does not ask for it all the time', async () => {
  const p = phone();
  p.deploy(release('nonmun-v70', {broken: 'throw new TypeError("broken");'}));
  await p.run(p.update());
  const app = await launch(p);
  assert.equal(app.stuck.hidden, false);
  // Half of the repaired one is there: every look at it brings all of it down, and it is not taken in.
  const half = release('nonmun-v71');
  half.delete('marks.js');
  p.deploy(half);
  p.asked.length = 0;
  await p.pass(10 * 60_000);
  const looks = p.asked.filter(({path, search}) => path === 'sw.js' && search === '?browser').length;
  assert.ok(looks >= 3 && looks <= 8, `${looks} looks in ten minutes`);
  assert.equal(app.reloaded, false);
  p.deploy(release('nonmun-v71'));
  await until(p, () => app.reloaded, 6 * 60_000);
  app.leave();
  assert.deepEqual((await launch(p, {session: app.session})).trail, ['nonmun-v71'], 'nobody has touched anything');
});

test('stuck with no signal, it opens by itself when there is some, or when the app is brought back', async () => {
  for (const [type, extra] of [['online', {}], ['visibilitychange', {}]]) {
    const p = phone();
    p.deploy(release('nonmun-v70', {broken: 'throw new TypeError("broken");'}));
    await p.run(p.update());
    p.signal.on = false;
    const app = await launch(p);
    assert.equal(app.stuck.hidden, false);
    assert.equal(app.reloaded, false);
    p.deploy(release('nonmun-v71'));
    p.signal.on = true;
    app.fire(type, extra);
    assert.equal(app.reloaded, true, type);
    app.leave();
    const next = await launch(p, {session: app.session});
    assert.deepEqual(next.trail, ['nonmun-v71'], `${type}: the site is asked again`);
  }
});

test('tried again by hand with no signal, the page says that there is none, and can be tried again', async () => {
  const p = phone();
  p.deploy(release('nonmun-v70', {broken: 'throw new TypeError("broken");'}));
  await p.run(p.update());
  const app = await launch(p), $ = id => app.document.getElementById(id);
  assert.equal($('stuck-signal').hidden, true);
  p.signal.on = false;
  $('stuck-again').onclick();
  assert.equal($('stuck-again').disabled, true);
  await until(p, () => !$('stuck-signal').hidden);
  assert.match($('stuck-signal').textContent, /신호가 없습니다/);
  assert.equal($('stuck-again').disabled, false);
  assert.equal(app.reloaded, false, 'the same page again would say nothing');
  p.signal.on = true;
  p.deploy(release('nonmun-v71'));
  $('stuck-again').onclick();
  assert.equal($('stuck-signal').hidden, true);
  await until(p, () => app.reloaded);
  app.leave();
  assert.deepEqual((await launch(p, {session: app.session})).trail, ['nonmun-v71']);
});

test('the worker is told which build the page is of', async () => {
  const p = await used('nonmun-v70'), heard = [];
  const app = await load(p, {silent: true}), {fire} = app.page.by;
  app.page.by.fire = (type, extra) => { if (type === 'message') heard.push(extra.data); return fire(type, extra); };
  app.gate.fail(new Error('x'));
  assert.deepEqual(heard, [{ask: 'failed', why: 'x', build: 'nonmun-v70'}]);
});

test('an app that is slow to come up is said to be, and nothing is said any more once it has', async () => {
  const p = await used('nonmun-v70');
  const slow = await load(p, {silent: true});
  assert.equal(slow.stuck.hidden, true, 'not at once: that is an ordinary opening');
  await p.run(new Promise(resolve => p.later(resolve, 14_000)));
  assert.equal(slow.stuck.hidden, true);
  await p.run(new Promise(resolve => p.later(resolve, 2000)));
  assert.equal(slow.stuck.hidden, false, 'fifteen seconds of a blank page is something else');
  slow.gate.running = true;
  slow.gate.open();
  assert.equal(slow.stuck.hidden, true);
  slow.fire('online'); slow.fire('visibilitychange'); slow.page.turned();
  assert.equal(slow.reloaded, false, 'and an app that is open is not opened again under the reader');
  assert.equal(slow.page.by.build, 'nonmun-v70');
  assert.equal((await launch(p)).trail[0], 'nonmun-v70', 'slow is not broken: the build is not held against it');
});

test('what goes wrong in an app that is up is no reason to take it away', async () => {
  const p = await used('nonmun-v70');
  const app = await launch(p);
  app.fire('error', {target: {}, message: 'something in a click', error: new Error('x')});
  app.fire('unhandledrejection', {reason: new Error('y')});
  app.gate.fail(new Error('z'));
  // Nor is a picture that did not come, before it is up.
  const next = await load(p, {silent: true});
  next.fire('error', {target: {tagName: 'IMG', src: 'icon-192.png'}});
  // And once app.js has been read to its end it says for itself whether it has come up; a slip on the way is not it.
  const later = await load(p, {silent: true});
  later.gate.running = true;
  later.fire('error', {target: {}, message: 'something on the way', error: new Error('x')});
  later.fire('unhandledrejection', {reason: new Error('y')});
  await p.pass(5000);
  for (const world of [app, next, later]) assert.deepEqual([world.reloaded, world.stuck.hidden], [false, true]);
  later.gate.fail(new Error('this is it saying so'));
  await until(p, () => later.reloaded);
});

/* While the worker of v55 is still in charge it can put this page together with the app.js of v55, which knows
   nothing of the gate and comes up without a word. */
test('an app.js from before the gate is seen to be up, and is left alone', async () => {
  for (const screen of ['main', 'setup']) {
    const p = await used('nonmun-v70');
    const old = await load(p, {silent: true});
    old.document.getElementById(screen).hidden = false;
    old.fire('error', {target: {}, message: 'something in a click', error: new Error('x')});
    old.fire('unhandledrejection', {reason: new Error('y')});
    await p.pass(20_000);
    old.fire('visibilitychange');
    old.fire('online');
    await p.pass(5000);
    assert.deepEqual([old.reloaded, old.stuck.hidden], [false, true], `#${screen} is on the screen`);
    old.leave();
    assert.equal((await launch(p)).trail[0], 'nonmun-v70', 'and nothing is held against the build');
  }
});

test('without anywhere to count how often it has been tried, it is not tried over and over', async () => {
  const p = await used('nonmun-v70');
  p.deploy(release('nonmun-v71', {broken: 'throw new TypeError("broken");'}));
  const app = await launch(p, {session: null});
  // Opened a second time for the worker that goes with the build, and a worker is only new once.
  assert.ok(app.trail.length <= 2, app.trail.join(', '));
  assert.equal(app.stuck.hidden, false, 'it is said, and left to the reader');
  await p.rest();
  assert.equal(app.reloaded, false);
});

test('fetching the app again throws nothing away until the site has answered, and never what is not the app’s', async () => {
  const p = await used('nonmun-v70');
  await p.run(p.caches.open('somebody-elses'));
  const app = await launch(p), before = p.held();
  p.signal.swallows = true;
  await assert.rejects(p.run(app.gate.afresh()), 'a tunnel');
  p.signal.swallows = false;
  p.signal.says = 503;
  await assert.rejects(p.run(app.gate.afresh()), /503/, 'a site that is falling over');
  p.signal.says = 0;
  assert.deepEqual(p.held(), before);
  assert.ok(p.reg.active, 'all of it is still here, and so is the worker');

  await p.run(app.gate.afresh());
  assert.deepEqual(p.held(), before.filter(name => !/-v\d/.test(name)), 'the copies of the app are gone; pdf.js is not');
  assert.equal(p.reg.active, null);
});

test('the page says it in the language of the phone, in the words the app itself has for it', async () => {
  const {default: EN} = await import('../en.js');
  const {document} = parseHTML(read('index.html'));
  const said = [...document.querySelectorAll('#stuck [data-en]')];
  assert.ok(said.length >= 3);
  for (const node of said) assert.equal(EN[node.textContent.trim()], node.getAttribute('data-en'), 'en.js may be what did not come');

  for (const [language, stored, english] of [['ko-KR', {}, false], ['en-GB', {}, true], ['de', {}, true],
    ['ko-KR', {'np.lang': 'en'}, true], ['en-GB', {'np.lang': 'ko'}, false], ['', {}, false]]) {
    const p = phone();
    p.deploy(release('nonmun-v70', {broken: 'throw new TypeError("broken");'}));
    const app = await launch(p, {language, stored, session: null});
    assert.equal(/[가-힣]/.test(app.stuck.textContent), !english, `${language} ${JSON.stringify(stored)}`);
  }
});

test('the script that stands by when nothing else does can be read by any phone', () => {
  const code = GUARD.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  for (const [what, pattern] of [['an arrow', /=>/], ['const or let', /\b(?:const|let)\b/], ['a template', /`/],
    ['a question dot', /\?\./], ['async', /\basync\b/], ['a class', /\bclass\b/]]) {
    assert.doesNotMatch(code, pattern, `${what} would stop all of it on a phone that does not know it`);
  }
  const html = read('index.html');
  assert.ok(html.indexOf('window.gate') < html.indexOf('src="app.js"'), 'and it is there before app.js is');
  assert.ok(html.indexOf('window.gate') < html.indexOf('</head>'));
});

/* The files as they are here, through the worker as it is here: what a phone will do with the next release. */
test('this release goes in whole', async () => {
  const p = phone(), files = new Map();
  for (const name of [...shellOf(SW).map(file => file.split('?')[0]), 'sw.js', 'vendor/pdf.min.js', 'vendor/pdf.worker.min.js']) files.set(name, read(name));
  p.deploy(files);
  assert.equal(await p.run(p.update()), 'installed', p.refused);
  const kept = [...p.stores.get(/const CACHE = '([^']+)'/.exec(SW)[1]).keys()].map(url => url.replace(BASE, ''));
  for (const name of shellOf(SW)) assert.ok(kept.includes(name), `${name} is on the phone`);

  // And it is noticed if a name one module asks another for is not there. Were it not, nothing would start.
  files.set('files.js', read('files.js').replace('export function createDropbox', 'function createDropbox'));
  const next = phone();
  next.deploy(files);
  assert.equal(await next.run(next.update()), 'refused');
  assert.match(next.refused, /app\.js asks files\.js for createDropbox/);
});
