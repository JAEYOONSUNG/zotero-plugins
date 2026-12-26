/* 논문's own checks. The app has no build step, so it is loaded here into a fake phone: a DOM
   from linkedom, a fake IndexedDB and a fake api.zotero.org. What is asserted is the part that
   can silently break and would only show up on the phone: how the library is paged in, what a
   status or rating write actually sends, and that the list shows what was asked for. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {registerHooks} from 'node:module';
import {parseHTML} from '../../../zotero-style-custom/node_modules/linkedom/esm/index.js';

const here = new URL('.', import.meta.url);
const read = name => fs.readFileSync(new URL(`../${name}`, here), 'utf8');

/* A library of three papers: one being read, one unread with a rating, one finished. */
const ITEMS = [
  {key: 'AAA', version: 10, data: {key: 'AAA', version: 10, itemType: 'journalArticle', title: 'Retron Septu defence', date: '2025-01-03',
    creators: [{creatorType: 'author', lastName: 'Seo', firstName: 'H'}, {creatorType: 'author', lastName: 'Kim', firstName: 'K'}],
    publicationTitle: 'Science', DOI: '10.1126/science.abc1234', tags: [{tag: '/reading', type: 1}, {tag: 'phage'}], collections: ['C1'], extra: 'Citations: 89', dateModified: '2026-10-10T00:00:00Z'}},
  {key: 'BBB', version: 11, data: {key: 'BBB', version: 11, itemType: 'journalArticle', title: 'PET depolymerase landscape', date: '2026',
    creators: [{creatorType: 'author', lastName: 'Hong', firstName: 'H'}], publicationTitle: 'Nature', tags: [{tag: '/unread', type: 1}],
    collections: [], extra: 'Rating: 4\nCitations: 7', dateModified: '2026-10-09T00:00:00Z'}},
  {key: 'CCC', version: 12, data: {key: 'CCC', version: 12, itemType: 'journalArticle', title: 'Immune sensing in bacteria', date: '2026',
    creators: [], publicationTitle: 'Nat Rev Microbiol', tags: [{tag: '/done', type: 1}], collections: ['C1'], extra: '', dateModified: '2026-10-08T00:00:00Z'}},
  // Not a paper: an attachment must never reach the list.
  {key: 'DDD', version: 13, data: {key: 'DDD', version: 13, itemType: 'attachment', parentItem: 'AAA', title: 'full text', tags: [], dateModified: '2026-10-08T00:00:00Z'}}
];
const COLLECTIONS = [{key: 'C1', version: 5, data: {key: 'C1', name: 'Phage defence', parentCollection: false}}];

/* The smallest IndexedDB that answers what the app asks of it. Each store remembers the keyPath
   it was made with, because a store keyed by something other than `key` is exactly where a wrong
   assumption hides: a row put under one name and deleted under another is never deleted.

   It fails the way a phone's does, when it is told to. `drop()` takes the connections away, as iOS does
   to an app in the background, and `cut` = n cuts off the n-th transaction from now halfway through.
   `full`: whatever would put something in is turned down. `shut`: it cannot be opened. `deaf` = n: the
   next n requests to open it are never answered at all. What is turned down or cut off ends in an abort
   and nothing else, and leaves the store as it was. */
function fakeIndexedDB() {
  const stores = new Map();
  const paths = new Map();
  const store = name => { if (!stores.has(name)) stores.set(name, new Map()); return stores.get(name); };
  const idOf = (name, row) => row[paths.get(name) || 'key'];
  const lost = () => new DOMException('Connection to Indexed Database server lost. Refresh the page to try again', 'UnknownError');
  const links = [];
  const idb = {
    cut: 0, full: false, shut: false, deaf: 0, links,
    drop({said = true} = {}) {
      for (const db of links.filter(link => !link.closed)) { db.closed = true; if (said && db.onclose) db.onclose(); }
    },
    open() {
      const db = {
        closed: false, onclose: null, onversionchange: null, close() { db.closed = true; },
        objectStoreNames: {contains: name => stores.has(name)},
        createObjectStore(name, options = {}) { store(name); paths.set(name, options.keyPath || 'key'); return {}; },
        transaction(name) {
          if (db.closed) throw new DOMException('The database connection is closing.', 'InvalidStateError');
          const held = store(name), undo = [];
          let fault = idb.cut > 0 && --idb.cut === 0 ? lost() : null;
          const task = result => { const req = {result, onsuccess: null, onerror: null}; queueMicrotask(() => !fault && req.onsuccess && req.onsuccess()); return req; };
          const change = (id, row) => {
            const had = held.has(id), was = held.get(id);
            undo.unshift(() => (had ? held.set(id, was) : held.delete(id)));
            if (row) held.set(id, row); else held.delete(id);
          };
          const tx = {error: null, oncomplete: null, onerror: null, onabort: null,
            objectStore: () => ({
              getAll: () => task([...held.values()]),
              getAllKeys: () => task([...held.keys()]),
              get: key => task(held.get(key)),
              put: row => {
                if (idb.full) fault ||= new DOMException('The quota has been exceeded.', 'QuotaExceededError');
                else change(idOf(name, row), row);
                return task();
              },
              delete: key => { change(key); return task(); },
              clear: () => { for (const id of [...held.keys()]) change(id); return task(); }
            })};
          queueMicrotask(() => queueMicrotask(() => {
            if (!fault) { if (tx.oncomplete) tx.oncomplete(); return; }
            for (const back of undo) back();
            tx.error = fault;
            if (tx.onabort) tx.onabort({target: tx});
          }));
          return tx;
        }
      };
      const req = {result: db, error: null, onupgradeneeded: null, onsuccess: null, onerror: null};
      if (idb.deaf > 0) { idb.deaf--; return req; }
      links.push(db);
      queueMicrotask(() => {
        if (idb.shut) { req.error = lost(); if (req.onerror) req.onerror({target: req}); return; }
        req.onupgradeneeded && req.onupgradeneeded();
        req.onsuccess && req.onsuccess();
      });
      return req;
    },
    _stores: stores
  };
  return idb;
}

let boots = 0;
/* Each boot gets its own clock. The globals a module reads are replaced on the next boot, so a
   timer left running by the one before would otherwise redraw this phone's screen. */
let timers = [], repeats = [];
const realAfter = globalThis.setTimeout, realStop = globalThis.clearTimeout;
const realEvery = globalThis.setInterval, realStopEvery = globalThis.clearInterval;
function ownClock() {
  const after = (fn, ms, ...rest) => { const id = realAfter(fn, ms, ...rest); timers.push(id); return id; };
  const every = (fn, ms, ...rest) => { const id = realEvery(fn, ms, ...rest); repeats.push(id); return id; };
  return {after, stop: id => realStop(id), every, stopEvery: id => realStopEvery(id)};
}
function stopOldTimers() {
  for (const id of timers) realStop(id);
  // The reading watchdog repeats for as long as a paper is being read; a test that ends mid-paper
  // would otherwise leave it ticking and the whole run would never finish.
  for (const id of repeats) realStopEvery(id);
  timers = []; repeats = [];
}

/* The phone's voice: utterances are collected, and step() speaks the oldest one through. */
const ONE_VOICE = [{voiceURI: 'v-sam', name: 'Samantha', lang: 'en-US', localService: true, default: true}];
function fakeSpeech(voices = ONE_VOICE) {
  const queue = [], spoken = [];
  class Utterance {
    constructor(text) { this.text = text; this.onstart = null; this.onend = null; this.onerror = null; }
  }
  const synth = {
    getVoices: () => voices,
    speak(u) { queue.push(u); },
    cancel() { queue.length = 0; },
    pause() { synth.paused = true; },
    resume() { synth.paused = false; },
    addEventListener() {}, removeEventListener() {},
    paused: false
  };
  return {synth, Utterance, spoken, queue,
    /* The phone starts the oldest utterance, and finishes it when the voice reaches the end. */
    start() { const u = queue[0]; if (u) { spoken.push(u.text); u.onstart?.(); } return u; },
    finish() { const u = queue.shift(); if (u) u.onend?.(); return u; },
    step() { this.start(); return this.finish(); }};
}

/* api.zotero.org, enough of it: paged listings with the headers the app reads, and PATCH/POST
   that record what was sent. */
/* One page of what Zotero indexed for a PDF: a running head, the body, a caption, references. */
const FULLTEXT = [
  `Seo et al., Science 387, 41 (2026)

Introduction

Microbial decomposers can degrade newly encountered materials [1]. The enzyme works at fif-
ty degrees.

Fig. 1. The landscape, coloured by cluster.

1`,
  `Seo et al., Science 387, 41 (2026)

References

1. H. Seo, Nature 500, 1 (2019).

2`
].join('\f');

function fakeServer({items = ITEMS, collections = COLLECTIONS, children = null, fulltext = null,
                     signal = {on: true}, conflicts = 0} = {}) {
  const sent = [];
  let refused = 0;
  const page = (rows, url) => {
    const limit = Number(url.searchParams.get('limit') || 25), start = Number(url.searchParams.get('start') || 0);
    const named = url.searchParams.get('itemKey') || url.searchParams.get('collectionKey');
    const mine = named ? rows.filter(row => named.split(',').includes(row.key)) : rows;
    // Every key and the version it is at, all at once: what the phone holds itself against.
    const body = url.searchParams.get('format') === 'versions'
      ? Object.fromEntries(mine.map(row => [row.key, row.version])) : mine.slice(start, start + limit);
    return new Response(JSON.stringify(body), {status: 200, headers: {
      'Total-Results': String(mine.length), 'Last-Modified-Version': '42', 'Content-Type': 'application/json'}});
  };
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    // No signal: the request dies on the way out, the way a phone's fetch does, and never arrives.
    if (!signal.on) throw new TypeError('Load failed');
    sent.push({method: init.method || 'GET', path: url.pathname + url.search, headers: init.headers || {}, body: init.body ? JSON.parse(init.body) : null});
    if (!url.pathname.startsWith('/users/90000001')) return new Response('no', {status: 404});
    const rest = url.pathname.replace('/users/90000001', '');
    if ((init.method || 'GET') === 'PATCH' && refused < conflicts) { refused++; return new Response('', {status: 412}); }
    if (rest === '/collections') return page(collections, url);
    if (rest === '/items') {
      if ((init.method || 'GET') === 'POST') return new Response(JSON.stringify({successful: {0: {key: 'NNN'}}, failed: {}}), {status: 200, headers: {'Last-Modified-Version': '43'}});
      return page(items, url);
    }
    if (rest === '/deleted') return new Response(JSON.stringify({items: [], collections: []}), {status: 200, headers: {'Last-Modified-Version': '42'}});
    if (/^\/items\/\w+\/fulltext$/.test(rest)) {
      if (fulltext === null) return new Response('Not found', {status: 404});
      return new Response(JSON.stringify({content: fulltext, indexedPages: 2, totalPages: 2}), {status: 200, headers: {'Content-Type': 'application/json'}});
    }
    if (/^\/items\/\w+\/children$/.test(rest)) {
      // A library where one paper has a PDF and the next has none is the shape of a real one.
      const parent = rest.split('/')[2];
      const mine = typeof children === 'function' ? children(parent) : children;
      return new Response(JSON.stringify(mine || []), {status: 200, headers: {'Content-Type': 'application/json'}});
    }
    if (/^\/items\/\w+\/file$/.test(rest)) return new Response(new Uint8Array(900).fill(37), {status: 200, headers: {'Content-Type': 'application/pdf'}});
    if (/^\/items\/\w+$/.test(rest)) {
      if ((init.method || 'GET') === 'GET') {
        const key = rest.split('/').pop();
        const row = items.find(i => i.key === key);
        // The paper as it is NOW: someone else moved it on, which is why the write was refused.
        return new Response(JSON.stringify(row ? {...row, version: 99, data: {...row.data, version: 99, tags: [...(row.data.tags || []), {tag: 'added-elsewhere'}]}} : {}),
          {status: row ? 200 : 404, headers: {'Content-Type': 'application/json'}});
      }
      // 204 carries no body, and constructing one with a body throws rather than answering.
      return new Response(null, {status: 204, headers: {'Last-Modified-Version': '44'}});
    }
    return new Response('no', {status: 404});
  };
  return {fetchImpl, sent};
}

/* The real pdf.js does not start here, and most tests stop at the bytes arriving. One that has to see a page
   hands boot() its own. */
registerHooks({
  resolve: (what, context, next) => (globalThis.fakePdfjs && what.endsWith('vendor/pdf.min.js')
    ? {url: 'fake:pdf.js', format: 'module', shortCircuit: true} : next(what, context)),
  load: (url, context, next) => (url === 'fake:pdf.js'
    ? {format: 'module', shortCircuit: true, source: 'export const GlobalWorkerOptions = {}, getDocument = asked => globalThis.fakePdfjs.getDocument(asked); export class TextLayer { constructor(asked) { return new globalThis.fakePdfjs.TextLayer(asked); } }'}
    : next(url, context))
});
/* The app, loaded into that phone. Returns the window it runs in. `idb` is the database of a phone
   that has been used before: the app closed and opened again, rather than a new one. `gate` stands in for the
   script at the top of index.html, which sw.test.mjs runs, and `page` can make that page another one. `pdfjs`
   is what the app gets for pdf.js. */
async function boot({server = fakeServer(), stored = {'np.user': '90000001', 'np.key': 'k'.repeat(24)}, hash = '',
                     voices = ONE_VOICE, nav = {}, idb = fakeIndexedDB(), gate = null, page = html => html, pdfjs = null} = {}) {
  const {window, document} = parseHTML(page(read('index.html')));
  const storage = new Map(Object.entries(stored)), session = new Map();
  if (gate) window.gate = gate;
  // An answer with nothing in it (204) has a body in a browser all the same, and no bytes in that.
  const fetchImpl = async (...asked) => {
    const answer = await server.fetchImpl(...asked);
    if (answer && answer.status === 204) Object.defineProperty(answer, 'body', {value: new Response('').body});
    return answer;
  };
  Object.assign(window, {
    localStorage: {
      getItem: k => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, v),
      removeItem: k => storage.delete(k),
      get length() { return storage.size; },
      key: i => [...storage.keys()][i] ?? null
    },
    indexedDB: idb,
    fetch: fetchImpl,
    requestAnimationFrame: fn => setTimeout(fn, 0),
    matchMedia: () => ({matches: false, addEventListener() {}}),
    Response, Request, Headers, URL, URLSearchParams, queueMicrotask, console
  });
  stopOldTimers();
  const clock = ownClock();
  window.setTimeout = clock.after;
  window.clearTimeout = clock.stop;
  window.setInterval = clock.every;
  window.clearInterval = clock.stopEvery;
  /* app.js is a real module (it imports read.js and play.js), so the fake phone is put in the
     globals the module will read and the module is imported fresh for each boot. */
  const location = {origin: 'https://x.test', pathname: '/phone/', search: '', hash, reloads: 0, reload() { this.reloads++; }};
  /* A history with a real stack, so the back gesture can be exercised: pushState adds, go(-n)
     walks back and fires popstate the way a browser does. */
  const stack = [{depth: 0}];
  let at = 0;
  const history = {
    get state() { return stack[at]; },
    replaceState(entry, _title, url) {
      stack[at] = entry || stack[at];
      if (url !== undefined) { location.hash = ''; location.pathname = String(url).split('#')[0]; }
    },
    pushState(entry) { stack.splice(at + 1); stack.push(entry || {}); at = stack.length - 1; },
    go(n) {
      const to = Math.max(0, Math.min(stack.length - 1, at + n));
      if (to === at) return;
      at = to;
      queueMicrotask(() => window.dispatchEvent(new window.Event('popstate')));
    },
    back() { history.go(-1); }
  };
  window.location = location;
  const speech = fakeSpeech(voices);
  const audios = [];
  const globals = {
    window, document, localStorage: window.localStorage, indexedDB: window.indexedDB, fetch: window.fetch,
    sessionStorage: {getItem: k => session.get(k) ?? null, setItem: (k, v) => session.set(k, String(v)), removeItem: k => session.delete(k)},
    requestAnimationFrame: window.requestAnimationFrame, Response, URL, URLSearchParams, location, history,
    matchMedia: () => ({matches: false, addEventListener() {}}),
    setTimeout: clock.after, clearTimeout: clock.stop,
    setInterval: clock.every, clearInterval: clock.stopEvery,
    addEventListener: (type, fn, opts) => window.addEventListener?.(type, fn, opts),
    // No service worker in this test phone, and linkedom's navigator is read-only.
    navigator: {userAgent: 'test', ...nav},
    fakePdfjs: pdfjs,
    // What a phone hands the lock screen and the car; the page only ever constructs one.
    MediaMetadata: class { constructor(info) { Object.assign(this, info); } },
    speechSynthesis: speech.synth, SpeechSynthesisUtterance: speech.Utterance,
    /* An audio element the test can move through time, and the Blob/URL a file is handed to it as.
       The phone plays a baked paper with one of these rather than with its own voice. */
    Blob: class { constructor(parts, options) { this.parts = parts; this.type = options && options.type; } },
    Audio: class {
      constructor(src) {
        this.src = src; this.currentTime = 0; this.playbackRate = 1; this.volume = 1; this.paused = true;
        this.preload = ''; this.handlers = {}; audios.push(this);
      }
      addEventListener(name, fn) { (this.handlers[name] ||= []).push(fn); }
      removeEventListener(name, fn) { this.handlers[name] = (this.handlers[name] || []).filter(held => held !== fn); }
      play() { this.paused = false; return Promise.resolve(); }
      pause() { this.paused = true; }
      fire(name) { for (const fn of this.handlers[name] || []) fn(); }
      to(seconds) { this.currentTime = seconds; this.fire('timeupdate'); }
    }
  };
  const RealURL = URL;
  class BlobURL extends RealURL {
    static createObjectURL() { return 'blob:baked'; }
    static revokeObjectURL() {}
  }
  globals.URL = BlobURL;
  const put = (name, value) => Object.defineProperty(globalThis, name, {value, configurable: true, writable: true});
  for (const [name, value] of Object.entries(globals)) put(name, value);
  await import(new URL(`../app.js?boot=${++boots}`, here));
  /* Turn the crank until everything in flight has landed. Waiting out a busy server takes
     longer than the usual round, so those tests ask for more rounds. */
  const settle = async (rounds = 60) => { for (let i = 0; i < rounds; i++) await new Promise(r => realAfter(r, 4)); };
  return {window, document, settle, storage, location, speech, audios};
}

import {after as afterAll} from 'node:test';
afterAll(() => stopOldTimers());

test('a stored key goes straight to the library, and no key shows the setup screen', async () => {
  const open = await boot();
  await open.settle();
  assert.equal(open.document.getElementById('main').hasAttribute('hidden'), false, 'the library is shown');
  assert.equal(open.document.getElementById('setup').hasAttribute('hidden'), true, 'the setup screen is not');

  const fresh = await boot({stored: {}});
  await fresh.settle();
  assert.equal(fresh.document.getElementById('setup').hasAttribute('hidden'), false, 'with no key the setup screen is shown');
  assert.equal(fresh.document.getElementById('setup-user').value, '', 'no personal user number is pre-filled for new users');
});

test('a key carried in the link is taken in on the first launch and wiped from the address', async () => {
  const server = fakeServer();
  const open = await boot({server, stored: {}, hash: '#k=' + 'k'.repeat(24) + '&u=90000001'});
  await open.settle();
  assert.equal(open.storage.get('np.user'), '90000001', 'the user number was taken from the link');
  assert.equal(open.storage.get('np.key'), 'k'.repeat(24), 'and so was the key');
  assert.equal(open.document.getElementById('main').hasAttribute('hidden'), false, 'it goes straight to the library');
  assert.ok(!String(open.location.hash || '').includes('k='), 'the key does not stay in the address');
});

test('the first screen a new phone sees asks for two things, as rows', async () => {
  const fresh = await boot({stored: {}});
  await fresh.settle();
  const box = fresh.document.querySelector('#setup .setup-box');
  assert.ok(box.querySelector('.app-mark'), "the app's own mark is at the top of it");
  assert.equal(box.querySelector('h1').textContent, 'Zotero Link');
  // The two things it needs are rows in a card, the way the rest of the app asks for anything.
  const rows = [...box.querySelectorAll('.card.rows .set-row')];
  assert.deepEqual(rows.map(r => r.querySelector('.what')?.textContent || r.textContent),
    ['사용자 번호', 'API 키', '붙여넣기']);
  assert.equal(box.querySelectorAll('.set-field input').length, 2);
  assert.equal(box.querySelector('#setup-key').type, 'password', 'a key is not read over a shoulder');
  assert.equal(box.querySelectorAll('.field').length, 0, 'nothing on this screen is a form field');
  assert.equal(box.querySelector('#setup-go').textContent, '연결');
  // Where to get a key, in small print, under the button rather than above it.
  const note = [...box.querySelectorAll('.set-note')].map(n => n.textContent).join(' ');
  assert.match(note, /zotero\.org\/settings\/keys/);
  assert.match(note, /Allow write access/);
});

test('a link with no key, or a broken one, still shows the setup screen', async () => {
  for (const hash of ['', '#k=short&u=90000001', '#k=' + 'k'.repeat(24) + '&u=abc']) {
    const open = await boot({stored: {}, hash});
    await open.settle();
    assert.equal(open.document.getElementById('setup').hasAttribute('hidden'), false, `setup is shown for ${hash || '(no hash)'}`);
    assert.equal(open.storage.has('np.key'), false, 'nothing was stored');
  }
});

test('the whole library is paged in, cached, and drawn without the attachments', async () => {
  const server = fakeServer();
  const open = await boot({server});
  await open.settle();
  const rows = [...open.document.querySelectorAll('#list .row')];
  assert.equal(rows.length, 3, 'three papers, not the attachment');
  assert.match(rows[0].textContent, /Retron Septu/);
  assert.match(rows[0].textContent, /Seo · Kim|Seo/, 'the authors are named');
  assert.match(open.document.getElementById('count').textContent, /3/);
  // The listings are asked for with paging, and the key travels in the header, never in the URL.
  const listing = server.sent.filter(r => r.path.startsWith('/users/90000001/items?'));
  assert.ok(listing.length >= 1, 'the items were listed');
  assert.ok(listing.every(r => !/k{10}/.test(r.path)), 'the key is not in the URL');
  assert.equal(listing[0].headers['Zotero-API-Key'], 'k'.repeat(24));
  assert.equal(listing[0].headers['Zotero-API-Version'], '3');
});

test('the status filter and the search narrow the list', async () => {
  const open = await boot();
  await open.settle();
  const press = label => {
    const button = [...open.document.querySelectorAll('#filters button')].find(b => b.textContent === label);
    assert.ok(button, `${label} is offered`);
    button.dispatchEvent(new open.window.Event('click'));
  };
  press('읽는 중');
  assert.deepEqual([...open.document.querySelectorAll('#list .row h2')].map(h => h.textContent), ['Retron Septu defence']);
  press('완료');
  assert.deepEqual([...open.document.querySelectorAll('#list .row h2')].map(h => h.textContent), ['Immune sensing in bacteria']);
  press('전체');
  assert.equal(open.document.querySelectorAll('#list .row').length, 3);

  const box = open.document.getElementById('q');
  box.value = 'nature';
  box.dispatchEvent(new open.window.Event('input'));
  await open.settle();   // the search waits for the typist to stop
  assert.deepEqual([...open.document.querySelectorAll('#list .row h2')].map(h => h.textContent), ['PET depolymerase landscape'],
    'the search reaches the journal, not only the title');
  box.value = 'müller';
  box.dispatchEvent(new open.window.Event('input'));
  await open.settle();
  assert.equal(open.document.querySelectorAll('#list .row').length, 0, 'an accent that is not in the library finds nothing');
});

test('changing the status sends the tags the desktop plugin reads, and keeps the others', async () => {
  const server = fakeServer();
  const open = await boot({server});
  await open.settle();
  open.document.querySelectorAll('#list .row')[0].dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle();
  const button = [...open.document.querySelectorAll('#detail .seg button')].find(b => b.textContent === '완료');
  button.dispatchEvent(new open.window.Event('click'));
  await open.settle();
  const write = server.sent.find(r => r.method === 'PATCH');
  assert.ok(write, 'a PATCH was sent');
  assert.equal(write.path, '/users/90000001/items/AAA');
  assert.equal(write.headers['If-Unmodified-Since-Version'], '10', 'the version this phone holds guards the write');
  assert.equal(server.sent.filter(r => r.method === 'PATCH').length, 1, 'sent once, not retried behind the scenes');
  const tags = write.body.tags.map(t => t.tag);
  assert.deepEqual(tags.filter(t => t.startsWith('/')), ['/done'], 'exactly one status tag');
  assert.ok(tags.includes('phage'), "the paper's own tags are kept");
});

test('a rating is written as the Rating line in Extra, and pressing it again clears it', async () => {
  const server = fakeServer();
  const open = await boot({server});
  await open.settle();
  open.document.querySelectorAll('#list .row')[0].dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle();
  const stars = [...open.document.querySelectorAll('#detail .rate button')];
  stars[3].dispatchEvent(new open.window.Event('click'));            // four stars
  await open.settle();
  const first = server.sent.filter(r => r.method === 'PATCH').at(-1);
  assert.match(first.body.extra, /^Rating: 4$/m);
  assert.match(first.body.extra, /Citations: 89/, 'the rest of Extra survives');
});

test('the note editor posts a child note, escaped, and the paragraphs are kept', async () => {
  const server = fakeServer();
  const open = await boot({server});
  await open.settle();
  open.document.querySelectorAll('#list .row')[0].dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle();
  const box = open.document.querySelector('#detail textarea');
  box.value = 'first & <b>bold</b>\n\nsecond';
  [...open.document.querySelectorAll('#detail button')].find(b => b.textContent === '메모 저장').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  const post = server.sent.find(r => r.method === 'POST');
  assert.ok(post, 'a note was posted');
  assert.equal(post.body[0].itemType, 'note');
  assert.equal(post.body[0].parentItem, 'AAA');
  assert.match(post.body[0].note, /first &amp; &lt;b&gt;bold&lt;\/b&gt;/, 'the text is escaped, not injected');
  assert.match(post.body[0].note, /<p>.*<\/p>\s*<p>/s, 'two paragraphs stay two paragraphs');
});

test('a second sync asks only for what changed', async () => {
  const server = fakeServer();
  const open = await boot({server});
  await open.settle();
  server.sent.length = 0;
  open.document.getElementById('btn-sync').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.ok(server.sent.some(r => /\/items\?since=42/.test(r.path)), 'the items are asked for since the stored version');
  assert.ok(server.sent.some(r => /\/deleted\?since=42/.test(r.path)), 'and so are the deletions');
});

test('the service worker never caches an answer from the Zotero API', () => {
  const sw = read('sw.js');
  assert.match(sw, /url\.origin\s*!==\s*location\.origin/, 'only this origin is cached');
  const shell = /const SHELL = \[([^\]]*)\]/.exec(sw);
  assert.ok(shell, 'the shell list is there');
  assert.doesNotMatch(shell[1], /https?:/, 'nothing off this origin is pre-cached');
});

/* Every module app.js imports has to be in the shell, or the first opening with no signal gets a
   page that cannot start. This went wrong twice: list.js and net.js were written after the shell
   list and nobody added them to it. */
test('everything the app imports is kept for opening with no signal', () => {
  const app = read('app.js');
  const sw = read('sw.js');
  const shell = /const SHELL = \[([\s\S]*?)\]/.exec(sw)[1];
  const imported = [...app.matchAll(/from '\.\/([\w.-]+)'/g)].map(m => m[1]);
  assert.ok(imported.length >= 6, `app.js imports several modules (${imported.join(', ')})`);
  for (const name of imported) assert.ok(shell.includes(`'${name}'`), `${name} is in the shell`);
  assert.ok(shell.includes("'app.css'") && shell.includes("'index.html'"), 'and so are the page and its look');
});

/* How a new build gets here, and that the opening after a release has it, is in sw.test.mjs. Here is what the app
   has to do with it: say that it has come up, let the next worker in, and give way to a newer build when nobody
   would notice. `workers` is what the app talks to; it answers with whatever `news` says at the time. */
function fakeWorkers(news) {
  const said = [], heard = {}, let_in = [];
  const on = (type, fn) => { (heard[type] ||= []).push(fn); };
  const reg = {waiting: null, installing: null, addEventListener: on, update: async () => { reg.updated = (reg.updated || 0) + 1; }};
  const next = () => ({state: 'installing', postMessage: data => let_in.push(data), addEventListener: on});
  return {
    said, reg, let_in, next, fire: (type, event = {}) => { for (const fn of heard[type] || []) fn(event); },
    nav: {serviceWorker: {
      controller: {postMessage: (data, [port]) => { said.push(data); port.postMessage(news(data)); }},
      addEventListener: on, register: async () => reg, getRegistration: async () => reg
    }}
  };
}
const buildOfThis = /const CACHE = '([^']+)'/.exec(read('sw.js'))[1];
const minutesLater = async (minutes, run) => {
  const real = Date.now;
  Date.now = () => real() + minutes * 60_000;
  try { return await run(); } finally { Date.now = real; }
};

test('the app says that it has come up, and only then lets the worker of a newer build in', async () => {
  const workers = fakeWorkers(() => ({build: buildOfThis, failed: ''})), idb = fakeIndexedDB();
  workers.reg.waiting = workers.next();
  await (await boot({idb})).settle();
  const calls = [];
  const gate = {open: () => calls.push(document.querySelectorAll('#list .row').length), fail: error => calls.push(error)};
  const open = await boot({nav: workers.nav, gate, idb});
  assert.equal(gate.running, true, 'app.js has been read to its end');
  await open.settle();
  assert.deepEqual(calls, [3], 'once, with the library on the screen');
  assert.deepEqual(workers.said[0], {ask: 'opened', build: buildOfThis}, 'the worker is told which build it was');
  assert.deepEqual(workers.let_in, [], 'nobody takes over while the page may still be asking for its files');
  open.window.dispatchEvent(new open.window.Event('load'));
  await open.settle(5);
  assert.deepEqual(workers.let_in, [{ask: 'take over'}], 'the one that was waiting is let in');

  // And one that is found while the app is open, as soon as it has everything.
  workers.reg.installing = workers.next();
  workers.fire('updatefound');
  workers.fire('statechange');
  assert.equal(workers.let_in.length, 1, 'not before it does');
  workers.reg.installing.state = 'installed';
  workers.fire('statechange');
  assert.equal(workers.let_in.length, 2);
  // A new worker may not know the build on the screen as one that opens, so it is told as well.
  workers.fire('controllerchange');
  assert.equal(workers.said.filter(({ask}) => ask === 'opened').length, 2);
});

test('the setup screen of a new phone counts as the app having come up', async () => {
  let opened = 0;
  const open = await boot({stored: {}, gate: {open: () => { opened++; }, fail: error => { throw error; }}});
  await open.settle();
  assert.equal(opened, 1);
});

test('an app that cannot put itself on the screen says so, and does not leave the page blank', async () => {
  const failed = [], quiet = console.error;
  console.error = () => {};
  try {
    // This app.js with the page of another build, which has no place for the filters.
    const open = await boot({page: html => html.replace('id="filters"', 'id="filters-of-old"'),
      gate: {open: () => failed.push('opened'), fail: error => failed.push(error)}});
    await open.settle();
  } finally { console.error = quiet; }
  assert.equal(failed.length, 1);
  assert.ok(failed[0] instanceof TypeError, String(failed[0]));
});

test('brought back after a while, the app asks for news, and gives way to a newer build', async () => {
  let build = buildOfThis;
  const workers = fakeWorkers(() => ({build, failed: ''}));
  const open = await boot({nav: workers.nav, stored: {'np.user': '90000001', 'np.key': 'k'.repeat(24), 'np.version': '42'}});
  await open.settle();
  const {SWAP_AFTER} = await import(new URL(`../app.js?boot=${boots}`, here));
  const back = () => open.document.dispatchEvent(new open.window.Event('visibilitychange'));
  const asked = () => workers.said.filter(({ask}) => ask === 'look').length;
  const wait = () => new Promise(resolve => realAfter(resolve, SWAP_AFTER + 60));

  back();
  assert.equal(asked(), 0, 'it was opened a moment ago, and that asked already');
  await minutesLater(11, async () => { back(); await open.settle(5); });
  assert.equal(asked(), 1);
  await wait();
  assert.equal(open.location.reloads, 0, 'nothing new');

  build = 'nonmun-v999';
  await minutesLater(22, async () => { back(); await open.settle(5); });
  assert.equal(open.location.reloads, 0, 'not in the same moment: a finger may be on its way');
  // It was. What the reader is doing now is not taken away; the next time the app is brought back will do.
  open.document.querySelector('#list .row').dispatchEvent(new open.window.Event('pointerdown', {bubbles: true}));
  await wait();
  assert.equal(open.location.reloads, 0);
  back();
  await wait();
  assert.equal(open.location.reloads, 1, 'nobody has touched it, and there is nothing to lose');
  back();
  await wait();
  assert.equal(open.location.reloads, 1, 'and should it come back as it was, it is left at that');
});

test('the app does not give way while there is anything to lose', async () => {
  const signal = {on: true}, server = fakeServer({signal});
  const open = await boot({server, stored: {'np.user': '90000001', 'np.key': 'k'.repeat(24), 'np.version': '42'}});
  await open.settle();
  const {nothingToLose} = await import(new URL(`../app.js?boot=${boots}`, here));
  const $ = id => open.document.getElementById(id), click = node => node.dispatchEvent(new open.window.Event('click', {bubbles: true}));
  // Every step below is a touch, so the app is brought back after each to be asked what it would do now.
  const asked = async () => { await open.settle(3); open.document.dispatchEvent(new open.window.Event('visibilitychange')); return nothingToLose(); };
  assert.equal(await asked(), true, 'the list, as it opens');

  Object.defineProperty(open.document, 'visibilityState', {value: 'hidden', configurable: true});
  assert.equal(nothingToLose(), false, 'put away: it may be stopped half way through being loaded');
  Object.defineProperty(open.document, 'visibilityState', {value: 'visible', configurable: true});

  click(open.document.querySelector('#list .row'));
  assert.equal(await asked(), false, 'a paper is open');
  click($('back'));
  await open.settle(5);
  assert.equal(await asked(), true);

  click($('btn-sort'));
  assert.equal(await asked(), false, 'a menu');
  click($('btn-sort'));

  $('q').value = 'retron';
  $('q').dispatchEvent(new open.window.Event('input'));
  await open.settle(60);
  assert.equal(await asked(), false, 'something looked for');
  click($('q-clear'));
  await open.settle(5);
  assert.equal(await asked(), true);

  click([...open.document.querySelectorAll('#filters button')][1]);
  assert.equal(await asked(), false, 'the list narrowed');
  click([...open.document.querySelectorAll('#filters button')][0]);
  assert.equal(await asked(), true);

  Object.defineProperty($('list'), 'scrollTop', {value: 900, configurable: true, writable: true});
  assert.equal(await asked(), false, 'a place far down the list');
  $('list').scrollTop = 0;

  open.location.hash = '#k=secret&u=1';
  assert.equal(await asked(), false, 'the key in the address, on its way to a home screen');
  open.location.hash = '';
  assert.equal(await asked(), true);

  open.storage.set('np.version', '0');
  assert.equal(await asked(), false, 'a first sync, which would start from the beginning');
  open.storage.set('np.version', '42');

  // A change that has left and has not been answered yet.
  const {fetchImpl} = server;
  let answer = null;
  globalThis.fetch = (input, init = {}) => (init.method === 'PATCH'
    ? new Promise(resolve => { answer = () => resolve(fetchImpl(input, init)); }) : fetchImpl(input, init));
  click(open.document.querySelector('#list .row'));
  await open.settle(5);
  click([...open.document.querySelectorAll('#detail .rate button')][3]);
  await open.settle(5);
  click($('back'));
  await open.settle(5);
  assert.ok(answer, 'it is on its way');
  assert.equal(await asked(), false, 'a change on its way to Zotero');
  answer();
  await open.settle(10);
  assert.equal(await asked(), true);
});

test('a new build says so once, and one that does not open here is on the settings screen', async () => {
  const short = buildOfThis.replace(/^nonmun-/, '');
  const first = await boot();
  await first.settle();
  assert.ok(first.document.getElementById('toast').hidden, 'a phone that is new to all of it is told nothing');
  assert.equal(first.storage.get('np.build'), buildOfThis);

  const workers = fakeWorkers(({ask, again}) => (again ? {error: 'Load failed'} : {build: buildOfThis, failed: 'nonmun-v999', why: 'TypeError: x'}));
  const open = await boot({nav: {...workers.nav, clipboard: {writeText: async text => { open.copied = text; }}},
    stored: {'np.user': '90000001', 'np.key': 'k'.repeat(24), 'np.build': 'nonmun-v1'}});
  await open.settle();
  assert.equal(open.document.getElementById('toast').textContent, `업데이트했습니다 · ${short}`);
  assert.equal(open.storage.get('np.build'), buildOfThis, 'and is not told again');

  open.document.getElementById('btn-settings-main').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  const rows = [...open.document.querySelectorAll('#settings-body .set-row')], row = name => rows.find(r => r.textContent === name);
  assert.equal(rows.find(r => r.querySelector('.what')?.textContent === '버전').querySelector('.val').textContent, `${short} · v999 열리지 않음`);
  row('진단 정보 복사').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.match(open.copied, new RegExp(`Zotero Link ${short} \\(v999 did not open: TypeError: x\\)`), 'with why, for whoever repairs it');

  // Asked for by hand it is tried again. That it could not be is not the same as there being nothing new.
  const toast = () => open.document.getElementById('toast').textContent;
  row('업데이트 확인').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.deepEqual(workers.said.at(-1), {ask: 'look', again: true});
  assert.equal(workers.reg.updated, 1);
  assert.equal(toast(), '확인하지 못했습니다');
  assert.equal(open.location.reloads, 0);
});

test('checking for an update waits for all of the build, and then opens it', async () => {
  let arrive = null;
  const workers = fakeWorkers(() => ({build: buildOfThis, failed: ''}));
  const open = await boot({nav: workers.nav});
  await open.settle();
  workers.nav.serviceWorker.controller = {postMessage: (_, [port]) => { arrive = news => port.postMessage(news); }};
  open.document.getElementById('btn-settings-main').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  const check = [...open.document.querySelectorAll('#settings-body .set-row')].find(r => r.textContent === '업데이트 확인');
  check.dispatchEvent(new open.window.Event('click'));
  await open.settle(300);
  // It used to be opened again after a second whatever had come by then, which gave the old one back.
  assert.equal(open.location.reloads, 0, 'half a minute of it coming down is half a minute');
  assert.equal(check.disabled, true);
  assert.match(check.textContent, /받는 중/, 'and it is said for as long as it goes on');
  arrive({build: 'nonmun-v999', failed: ''});
  await open.settle(5);
  assert.match(open.document.getElementById('toast').textContent, /새 버전을 받았습니다/);
  assert.equal(check.textContent, '업데이트 확인');
  await open.settle(260);
  assert.equal(open.location.reloads, 1);
});

/* A library of a few thousand is what this is for. Everything that matches has to be reachable:
   it used to stop at 400 rows with a line saying so, which on a real library hid most of it. */
const MANY = Array.from({length: 900}, (_, i) => ({
  key: `P${i}`, version: 10 + i, data: {key: `P${i}`, version: 10 + i, itemType: 'journalArticle',
    title: `Paper number ${i}`, date: String(2000 + (i % 26)), dateAdded: `2026-01-01T00:${String(i % 60).padStart(2, '0')}:00Z`,
    dateModified: '2026-10-01T00:00:00Z', creators: [{creatorType: 'author', lastName: `Author${i % 7}`}],
    publicationTitle: i % 2 ? 'Science' : 'Nature', tags: i % 3 ? [] : [{tag: 'phage'}], collections: [], extra: i % 5 ? '' : 'Rating: 4'}}));

test('a big library draws a screenful at once and the rest as it is scrolled, all of it reachable', async () => {
  const open = await boot({server: fakeServer({items: MANY})});
  await open.settle();
  const list = open.document.getElementById('list');
  const drawn = () => open.document.querySelectorAll('#list .row').length;
  assert.equal(open.document.getElementById('count').textContent, '900편', 'all of them are counted');
  assert.ok(drawn() > 0 && drawn() <= 120, `a screenful to begin with, not 900 (${drawn()})`);
  assert.doesNotMatch(list.textContent, /만 보입니다/, 'nothing says the list has been cut');

  // Scrolling to the end keeps asking for more until there is no more.
  for (let i = 0; i < 40 && drawn() < 900; i++) {
    Object.defineProperty(list, 'scrollTop', {value: 1e6, configurable: true});
    Object.defineProperty(list, 'clientHeight', {value: 800, configurable: true});
    Object.defineProperty(list, 'scrollHeight', {value: 1000, configurable: true});
    list.dispatchEvent(new open.window.Event('scroll'));
    await new Promise(r => setTimeout(r, 1));
  }
  assert.equal(drawn(), 900, 'the whole library can be reached by scrolling');
});

test('scrolling deep into the library and opening a paper comes back to the same place', async () => {
  const open = await boot({server: fakeServer({items: MANY})});
  await open.settle();
  const list = open.document.getElementById('list');
  const drawn = () => open.document.querySelectorAll('#list .row').length;
  const push = () => {
    Object.defineProperty(list, 'scrollTop', {value: 1e6, configurable: true, writable: true});
    Object.defineProperty(list, 'clientHeight', {value: 800, configurable: true});
    Object.defineProperty(list, 'scrollHeight', {value: 1000, configurable: true});
    list.dispatchEvent(new open.window.Event('scroll'));
  };
  for (let i = 0; i < 5; i++) push();
  const deep = drawn();
  assert.ok(deep > 120, `scrolled well in (${deep} rows)`);

  // A scroll listener added on every draw would make each flick draw several screenfuls.
  const before = drawn();
  list.dispatchEvent(new open.window.Event('scroll'));
  assert.equal(drawn(), before + 60, 'one flick draws one screenful, not one per redraw');

  open.document.querySelectorAll('#list .row')[100].dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle();
  open.document.getElementById('back').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.ok(drawn() >= deep, `the list came back as long as it was (${drawn()} of ${deep})`);
});

test('the order can be changed, and it is remembered', async () => {
  const open = await boot();
  await open.settle();
  const titles = () => [...open.document.querySelectorAll('#list .row h2')].map(h => h.textContent);
  const button = open.document.getElementById('btn-sort');
  button.dispatchEvent(new open.window.Event('click'));
  const rows = [...open.document.querySelectorAll('.menu.float .menu-row')];
  assert.deepEqual(rows.map(r => r.textContent.trim()),
    ['최근 추가', '최근 본', '최근 변경', '연도', '별점', '제목', 'JIF', '인용'], 'every order is offered');
  assert.equal(button.getAttribute('aria-expanded'), 'true');
  assert.equal(rows[0].getAttribute('aria-pressed'), 'true', 'with a tick against the one it is in');
  rows[5].dispatchEvent(new open.window.Event('click'));
  assert.deepEqual(titles(), ['Immune sensing in bacteria', 'PET depolymerase landscape', 'Retron Septu defence']);
  assert.equal(open.storage.get('np.sort'), 'title', 'and kept for next time');
  assert.equal(open.document.querySelectorAll('.menu.float').length, 0, 'the menu goes once it is used');
  assert.equal(button.getAttribute('aria-expanded'), 'false');
  // The same button again means putting it away, not opening a second one.
  button.dispatchEvent(new open.window.Event('click'));
  assert.equal(open.document.querySelectorAll('.menu.float').length, 1);
  button.dispatchEvent(new open.window.Event('click'));
  assert.equal(open.document.querySelectorAll('.menu.float').length, 0);
});

test('the collections screen says which one you are already in', async () => {
  const open = await boot();
  await open.settle();
  const openIt = async () => {
    open.document.getElementById('btn-collections').dispatchEvent(new open.window.Event('click'));
    await open.settle();
    return [...open.document.querySelectorAll('#collections .row.nav')];
  };
  let rows = await openIt();
  assert.deepEqual(rows.map(r => r.querySelector('h2').textContent), ['전체', 'Phage defence']);
  assert.equal(rows[0].classList.contains('here'), true, 'the whole library, to begin with');
  assert.equal(rows[0].getAttribute('aria-current'), 'true', 'and said out loud');
  assert.equal(rows[1].classList.contains('here'), false);
  assert.deepEqual(rows.map(r => r.querySelector('.n').textContent), ['3편', '2편'],
    'with how many are in each, counted as picking one counts');

  // Into a collection, and back in: that is where it says you are.
  rows[1].dispatchEvent(new open.window.Event('click'));
  await open.settle();
  rows = await openIt();
  assert.equal(rows[1].classList.contains('here'), true, 'the one being looked at');
  assert.equal(rows[0].classList.contains('here'), false, 'and no longer the whole library');
  // What is already where you are does not pretend to lead anywhere: it is ticked, not chevroned.
  assert.notEqual(rows[1].querySelector('.chev').innerHTML, rows[0].querySelector('.chev').innerHTML);
});

test('a collection and a tag show as chips that take themselves off again', async () => {
  const open = await boot();
  await open.settle();
  const scope = open.document.getElementById('scope');
  assert.equal(scope.hidden, true, 'nothing to say about the whole library, so it takes no room');
  open.document.getElementById('btn-collections').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  const tag = [...open.document.querySelectorAll('#collections .pick-chip')].find(c => /phage/.test(c.textContent));
  assert.ok(tag, 'the tags in use are offered');
  tag.dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.deepEqual([...open.document.querySelectorAll('#list .row h2')].map(h => h.textContent), ['Retron Septu defence']);
  const chip = [...open.document.querySelectorAll('#scope .scope-chip')].find(c => /phage/.test(c.textContent));
  assert.ok(chip, 'the narrowing is on screen');
  assert.equal(scope.hidden, false, 'and now the row is there to say it');
  chip.dispatchEvent(new open.window.Event('click'));
  assert.equal(open.document.querySelectorAll('#list .row').length, 3, 'and comes off again');
  assert.equal(scope.hidden, true, 'and the row goes with it');
});

/* The phone's own back — the swipe from the edge of a home-screen app, the back button in
   Safari — has to close the screen on top rather than leave 논문 altogether. */
test('the phone\u2019s back closes the screen on top, one at a time, and leaves the list alone', async () => {
  const open = await boot();
  await open.settle();
  const shown = id => open.document.getElementById(id).hidden === false;
  const back = async () => { open.window.history.back(); await open.settle(); };

  open.document.getElementById('btn-collections').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.ok(shown('collections'), '컬렉션 is open');
  open.document.getElementById('btn-settings').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.ok(shown('settings') && shown('collections'), '설정 opens on top of it');

  await back();
  assert.ok(!shown('settings'), 'back closed 설정');
  assert.ok(shown('collections'), 'and left 컬렉션 where it was');
  await back();
  assert.ok(!shown('collections'), 'back closed 컬렉션 too');
  assert.ok(shown('main'), 'the library is still there');
});

test('closing with the button and closing with the gesture end in the same place', async () => {
  const open = await boot();
  await open.settle();
  open.document.querySelectorAll('#list .row')[0].dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle();
  assert.equal(open.document.getElementById('detail').hidden, false);
  open.document.getElementById('back').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(open.document.getElementById('detail').hidden, true, 'the button closed it');
  // And the history went back with it, so one more back does not strand a hidden screen.
  open.window.history.back();
  await open.settle();
  assert.equal(open.document.getElementById('detail').hidden, true);
  assert.equal(open.document.getElementById('main').hidden, false);
});

/* A change made on a train must not vanish, and a paper someone moved on the Mac must not be
   overwritten with what this phone happened to be holding. */
async function pressStatus(open, label, rounds = 60) {
  open.document.querySelectorAll('#list .row')[0].dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle();
  const button = [...open.document.querySelectorAll('#detail .seg button')].find(b => b.textContent === label);
  assert.ok(button, `${label} is offered`);
  button.dispatchEvent(new open.window.Event('click'));
  await open.settle(rounds);
}

test('a change made with no signal is shown, kept, and sent when the signal comes back', async () => {
  const signal = {on: true};
  const server = fakeServer({signal});
  const open = await boot({server});
  await open.settle();
  signal.on = false;
  await pressStatus(open, '완료', 400);

  assert.equal(server.sent.filter(r => r.method === 'PATCH').length, 0, 'nothing reached the server');
  const held = open.document.getElementById('held');
  assert.equal(held.hidden, false, 'the phone says it is holding something');
  assert.match(held.textContent, /1건/);
  const pressed = [...open.document.querySelectorAll('#detail .seg button')].find(b => b.textContent === '완료');
  assert.equal(pressed.getAttribute('aria-pressed'), 'true', 'the screen does not lie about what was pressed');

  signal.on = true;
  open.window.dispatchEvent(new open.window.Event('online'));
  await open.settle(200);
  const write = server.sent.find(r => r.method === 'PATCH');
  assert.ok(write, 'it went out once there was signal');
  assert.deepEqual(write.body.tags.map(t => t.tag).filter(t => t.startsWith('/')), ['/done']);
  console.log('DEBUG held=', JSON.stringify(open.document.getElementById('held').textContent),
    'queue=', JSON.stringify([...(open.window.indexedDB._stores.get('queue')?.entries() || [])]),
    'patches=', server.sent.filter(r => r.method === 'PATCH').map(r => r.path).join(','));
  assert.equal(open.document.getElementById('held').hidden, true, 'and nothing is left waiting');
});

test('two changes made at once are both kept, neither writing over the other', async () => {
  const signal = {on: true};
  const open = await boot({server: fakeServer({signal})});
  await open.settle();
  signal.on = false;

  open.document.querySelectorAll('#list .row')[0].dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle();
  const done = [...open.document.querySelectorAll('#detail .seg button')].find(b => b.textContent === '완료');
  const stars = open.document.querySelectorAll('#detail .rate button');
  // Pressed together, as a thumb does, before either has finished failing.
  done.dispatchEvent(new open.window.Event('click'));
  stars[3].dispatchEvent(new open.window.Event('click'));
  await open.settle(400);

  const held = [...open.window.indexedDB._stores.get('queue').values()];
  assert.equal(held.length, 2, `both changes are waiting (${held.map(w => w.kind).join(', ')})`);
  assert.deepEqual(held.map(w => w.kind).sort(), ['rating', 'status']);
  assert.match(open.document.getElementById('held').textContent, /2건/);
});

test('a paper changed on the Mac is fetched afresh and the change meant here is applied to that', async () => {
  const server = fakeServer({conflicts: 1});
  const open = await boot({server});
  await open.settle();
  await pressStatus(open, '완료');

  const writes = server.sent.filter(r => r.method === 'PATCH');
  assert.equal(writes.length, 2, 'refused once, then sent again');
  assert.equal(writes[0].headers['If-Unmodified-Since-Version'], '10', 'the first guarded the version this phone held');
  assert.equal(writes[1].headers['If-Unmodified-Since-Version'], '99', 'the second guarded the version the server has');
  const tags = writes[1].body.tags.map(t => t.tag);
  assert.deepEqual(tags.filter(t => t.startsWith('/')), ['/done'], 'what was pressed here still happened');
  assert.ok(tags.includes('added-elsewhere'), "and what was added on the Mac was not wiped out");
  assert.ok(tags.includes('phage'), 'nor were the paper\u2019s own tags');
});

test('a busy server is waited out rather than reported as a failure', async () => {
  let tries = 0;
  const base = fakeServer();
  const server = {sent: base.sent, fetchImpl: async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    if (url.pathname.endsWith('/items') && (init.method || 'GET') === 'GET') {
      tries++;
      if (tries <= 2) return new Response('', {status: 429, headers: {'Retry-After': '0'}});
    }
    return base.fetchImpl(input, init);
  }};
  const open = await boot({server});
  await open.settle();
  assert.ok(tries >= 3, `the listing was asked for again (${tries})`);
  assert.equal(open.document.querySelectorAll('#list .row').length, 3, 'and the library arrived');
});

/* A library that moves on the way the real one does: every write is one version, every answer says
   which version it was read at, `since` is honoured, and the trash is listed only when asked for. A post
   goes in once under the token it came with, for as long as the token is remembered (`forget`).
   The server above says 42 to everything, and a phone that skips what the Mac did passes on that. */
function livingServer(count = 3) {
  let version = 100;
  const items = new Map(), shelves = new Map(), erased = [], sent = [], tokens = new Set();
  const under = key => [...items.values()].filter(row => row.data.parentItem === key && !row.data.deleted);
  const write = (key, data) => {
    version++;
    items.set(key, {key, version, data: {...items.get(key)?.data, ...data, key, version}});
  };
  const paper = (title, added) => ({itemType: 'journalArticle', title, date: '2026', creators: [], tags: [],
    collections: [], extra: '', dateAdded: new Date(added).toISOString()});
  const mac = {
    add: (key, title) => write(key, paper(title, Date.UTC(2026, 5, 1) + version)),
    edit: write,
    shelve: (key, name) => { version++; shelves.set(key, {key, version, data: {key, version, name, parentCollection: false}}); },
    trash: key => write(key, {deleted: 1}),
    restore: key => write(key, {deleted: undefined}),
    erase: key => { version++; items.delete(key); erased.push({key, version}); }
  };
  for (let i = 1; i <= count; i++) write(`P${i}`, paper(`Paper ${i}`, Date.UTC(2026, 0, 1) - i * 864e5));

  const reply = (url, init) => {
    const method = init.method || 'GET', rest = url.pathname.replace('/users/90000001', '');
    const ask = name => url.searchParams.get(name), since = Number(ask('since') || 0);
    sent.push(`${method} ${rest}${url.search}`);
    const answer = (body, status = 200, headers = {}) => new Response(body === null ? null : JSON.stringify(body),
      {status, headers: {'Last-Modified-Version': String(version), ...headers}});
    if (rest === '/deleted') return answer({items: erased.filter(e => e.version > since).map(e => e.key), collections: []});
    if (/\/children$/.test(rest)) return answer(under(rest.split('/')[2]).filter(row => !ask('itemType') || row.data.itemType === ask('itemType')));
    if (/\/fulltext$/.test(rest)) return answer(null, 404);
    if (method === 'POST') {
      const token = init.headers['Zotero-Write-Token'];
      if (server.busy) return answer(null, 503, {'Retry-After': '0'});
      if (tokens.has(token)) return answer(null, 412);
      tokens.add(token);
      return answer({successful: {...JSON.parse(init.body).map((data, i) => {
        const key = `MADE${version}${i}`;
        write(key, {dateAdded: new Date().toISOString(), ...data});
        return items.get(key);
      })}, failed: {}});
    }
    if (rest === '/items' || rest === '/collections') {
      const named = (ask('itemKey') || ask('collectionKey'))?.split(','), start = Number(ask('start') || 0);
      const rows = [...(rest === '/items' ? items : shelves).values()]
        .filter(row => row.version > since && (ask('includeTrashed') || !row.data.deleted) && (!named || named.includes(row.key)))
        .sort((a, b) => b.version - a.version);          // what changed last comes first, as it does there
      const total = {'Total-Results': String(rows.length)};
      return ask('format') === 'versions'
        ? answer(server.says || Object.fromEntries(rows.map(row => [row.key, row.version])), 200, total)
        : answer(rows.slice(start, start + Number(ask('limit') || 25)), 200, total);
    }
    const row = items.get(rest.split('/')[2]);
    if (!row) return answer(null, 404);
    if (method === 'GET') return answer(row);
    if (server.busy) return answer(null, 503, {'Retry-After': '0'});
    if (row.version > Number(init.headers['If-Unmodified-Since-Version'])) return answer(null, 412);
    if (method === 'DELETE') mac.erase(row.key); else write(row.key, JSON.parse(init.body));
    return answer(null, 204);
  };
  /* `busy` takes no writes; `says` answers the versions listing with something else; `between` runs
     once an answer has been written and before it arrives, which is where the Mac gets in, and where an
     answer is lost. */
  const server = {mac, sent, busy: false, says: null, between: null, under, forget: () => tokens.clear(),
    row: key => items.get(key), get version() { return version; },
    fetchImpl: async (input, init = {}) => {
      const url = new URL(typeof input === 'string' ? input : input.url), answered = reply(url, init);
      if (server.between) await server.between(url, init.method || 'GET');
      return answered;
    }};
  return server;
}
const shownTitles = open => [...open.document.querySelectorAll('#list .row h2')].map(h => h.textContent);
const waiting = open => open.window.indexedDB._stores.get('queue').size;
const tap = (open, where, label) => [...open.document.querySelectorAll(`${where} button`)]
  .find(b => b.textContent === label).dispatchEvent(new open.window.Event('click'));
async function syncNow(open, rounds = 40) {
  open.document.getElementById('btn-sync').dispatchEvent(new open.window.Event('click'));
  await open.settle(rounds);
}

test('a change made here does not hide what the Mac changed before it', async () => {
  const server = livingServer();
  const open = await boot({server});
  await open.settle();
  const stopped = server.version;
  assert.equal(open.storage.get('np.version'), String(stopped), 'the phone knows how far it has got');

  server.mac.add('N1', 'Added on the Mac');
  server.mac.edit('P3', {title: 'Renamed on the Mac'});
  await pressStatus(open, '완료');
  assert.equal(server.version, stopped + 3, 'the phone wrote after the Mac had');
  assert.equal(open.storage.get('np.version'), String(stopped), 'a write says nothing about what came before it');

  await syncNow(open);
  assert.deepEqual(shownTitles(open).sort(), ['Added on the Mac', 'Paper 1', 'Paper 2', 'Renamed on the Mac'],
    'both of the Mac\u2019s changes arrived');
  assert.equal(open.storage.get('np.version'), String(server.version), 'and now it has got that far');
  tap(open, '#filters', '완료');
  assert.deepEqual(shownTitles(open), ['Paper 1'], 'what was marked here is still marked');
});

test('what the Mac adds while the answers are still arriving is asked for next time, not jumped over', async () => {
  const server = livingServer(150);
  const open = await boot({server});
  await open.settle();
  for (let i = 1; i <= 150; i++) server.mac.edit(`P${i}`, {extra: 'Citations: 1'});
  const first = server.version;
  server.between = url => {
    if (!url.pathname.endsWith('/items') || url.searchParams.get('start') !== '0') return;
    server.between = null;
    server.mac.add('LATE', 'Added between two pages');
  };
  server.sent.length = 0;
  await syncNow(open);
  assert.equal(server.sent.filter(r => /^GET \/items\?since=/.test(r)).length, 2, 'it took two pages');
  assert.ok(!shownTitles(open).includes('Added between two pages'), 'the second one could not have had it');
  assert.equal(open.storage.get('np.version'), String(first), 'so the phone stops at the older page');
  await syncNow(open);
  assert.equal(shownTitles(open)[0], 'Added between two pages', 'and the next sync brings it');

  // The collections are asked for before any paper, so theirs is the page that counts — the first of two, here.
  const shelves = open.window.indexedDB._stores.get('collections');
  for (let i = 1; i <= 120; i++) server.mac.shelve(`S${i}`, `Shelf ${i}`);
  server.between = url => {
    if (!url.pathname.endsWith('/collections')) return;
    server.between = null;
    server.mac.shelve('LATER', 'Made between two pages');
  };
  await syncNow(open);
  assert.equal(shelves.size, 120, 'the shelf made meanwhile was too late for either page');
  await syncNow(open);
  assert.equal(shelves.has('LATER'), true, 'and is in the next sync');
});

test('a paper thrown away on the Mac leaves the phone at once, and comes back when it is taken out of the trash', async () => {
  const server = livingServer();
  const open = await boot({server});
  await open.settle();
  server.mac.trash('P2');
  await syncNow(open);
  assert.deepEqual(shownTitles(open), ['Paper 1', 'Paper 3'], 'it does not wait for the trash to be emptied');
  server.mac.restore('P2');
  await syncNow(open);
  assert.deepEqual(shownTitles(open), ['Paper 1', 'Paper 2', 'Paper 3']);

  // A change still waiting here for a paper thrown away there reaches it, and does not put it back in the list.
  server.busy = true;
  await pressStatus(open, '완료');
  assert.equal(waiting(open), 1);
  server.mac.trash('P1');
  server.busy = false;
  await syncNow(open);
  assert.equal(waiting(open), 0, 'nothing is left waiting');
  assert.deepEqual(server.row('P1').data.tags.map(t => t.tag), ['/done'], 'the paper has the change');
  assert.deepEqual(shownTitles(open), ['Paper 2', 'Paper 3'], 'and stays in the trash');
});

test('what was pressed here is not taken back by a sync that had not heard of it', async () => {
  const server = livingServer();
  const open = await boot({server});
  await open.settle();
  await pressStatus(open, '읽는 중');              // the next sync brings this back, as it does any change

  let arrive = null;
  server.between = url => (url.pathname.endsWith('/items') && url.searchParams.has('since')
    ? new Promise(resolve => { arrive = resolve; }) : null);
  await syncNow(open, 10);
  assert.ok(arrive, 'the page has left Zotero and not arrived');
  tap(open, '#detail .seg', '완료');
  await open.settle(10);
  assert.deepEqual(server.row('P1').data.tags.map(t => t.tag), ['/done'], 'and the change overtook it');
  server.between = null;
  arrive();
  await open.settle(40);
  tap(open, '#filters', '완료');
  assert.deepEqual(shownTitles(open), ['Paper 1'], 'the older copy did not go over the newer one');

  // Nor while the change is still on this phone, because Zotero is too busy to take it.
  server.busy = true;
  tap(open, '#detail .seg', '읽는 중');
  await open.settle(20);
  server.sent.length = 0;
  await syncNow(open);
  assert.ok(server.sent.some(r => r.startsWith('PATCH')), 'it was tried again');
  assert.equal(waiting(open), 1, 'and is still waiting');
  tap(open, '#filters', '읽는 중');
  assert.deepEqual(shownTitles(open), ['Paper 1'], 'the screen says what was pressed, not what Zotero last heard');
});

test('a phone that had already skipped something finds it by itself, without starting over', async () => {
  const server = livingServer();
  const open = await boot({server});
  await open.settle();
  // As v55 left it: a write moved the phone past a paper added, one renamed and one erased.
  server.mac.add('N1', 'Never arrived');
  server.mac.edit('P2', {title: 'Renamed since'});
  server.mac.erase('P3');
  open.storage.set('np.version', String(server.version));
  open.storage.delete('np.checked');
  server.sent.length = 0;
  await syncNow(open);
  assert.deepEqual(shownTitles(open), ['Never arrived', 'Paper 1', 'Renamed since']);
  assert.match(open.document.getElementById('sync-state').textContent, /3건 갱신/, 'and it says so');
  const byName = server.sent.filter(r => r.includes('itemKey='));
  assert.equal(byName.length, 1);
  assert.match(byName[0], /N1/);
  assert.match(byName[0], /P2/);
  assert.doesNotMatch(byName[0], /P1/, 'only what was missing or out of date was fetched');

  // Not at every sync, but again when a week has gone by.
  const checks = () => server.sent.filter(r => r.includes('format=versions')).length;
  const once = checks();
  await syncNow(open);
  assert.equal(checks(), once, 'it does not check again straight away');
  open.storage.set('np.checked', String(Date.now() - 8 * 864e5));
  await syncNow(open);
  assert.ok(checks() > once, 'but does a week later');

  // An answer that lists nothing must not empty the phone, nor pass for a check that was made.
  for (const says of [{}, []]) {
    server.says = says;
    open.storage.delete('np.checked');
    await syncNow(open);
    assert.equal(shownTitles(open).length, 3, `${JSON.stringify(says)} clears nothing`);
    assert.equal(open.storage.has('np.checked'), false, `and ${JSON.stringify(says)} leaves the check still to be made`);
  }
  server.says = null;

  // Nor do collections it cannot make sense of keep it from looking at the papers.
  open.window.indexedDB._stores.get('collections').set('OLD', {key: 'OLD', version: 1, data: {key: 'OLD', name: 'Old', deleted: true}});
  server.mac.edit('P1', {title: 'Skipped as well'});
  open.storage.set('np.version', String(server.version));
  await syncNow(open);
  assert.ok(shownTitles(open).includes('Skipped as well'), 'the paper was found all the same');
  server.mac.edit('P1', {title: 'Paper 1'});
  await syncNow(open);

  // A phone whose own copy is gone says it is up to date and shows nothing. It asks again instead.
  open.window.indexedDB._stores.get('items').clear();
  open.storage.set('np.checked', String(Date.now()));
  await syncNow(open);
  assert.deepEqual(shownTitles(open), ['Never arrived', 'Paper 1', 'Renamed since'], 'the library came back');
});

/* ---- changes Zotero did not take ---- */
/* The same server on a bad day. `how` is asked about every request first, and answers it in Zotero's
   place or lets it through; `tried` is every write that was sent, whatever became of it. */
function badDay(server) {
  const well = server.fetchImpl;
  Object.assign(server, {how: null, tried: []});
  server.fetchImpl = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url), method = init.method || 'GET';
    const asked = {method, path: url.pathname.replace('/users/90000001', ''),
      body: init.body ? JSON.parse(init.body) : null, token: (init.headers || {})['Zotero-Write-Token']};
    if (method !== 'GET') server.tried.push(asked);
    return (server.how && await server.how(asked)) || well(input, init);
  };
  return server;
}
const no = status => new Response('', {status, headers: {'Retry-After': '0'}});
/* The request taken, and the one thing in it refused by name. */
const notThis = (code, message) => new Response(JSON.stringify({successful: {}, unchanged: {}, failed: {0: {code, message}}}), {status: 200});
/* An answer that has begun to arrive when the train goes into the tunnel. */
const cutShort = () => new Response(new ReadableStream({pull: c => c.error(new TypeError('Load failed'))}), {status: 200});
const onWrites = answer => ({method}) => (method === 'GET' ? null : answer());

const queued = open => [...open.window.indexedDB._stores.get('queue').values()];
const chip = open => (open.document.getElementById('held').hidden ? '' : open.document.getElementById('held').textContent);
/* How many the app says are waiting. In its queue (`waiting`) a change is from the moment it is made, before it is sent; it is
   said to be waiting when it did not get there. */
const waits = open => Number((/\d+/.exec(chip(open)) || [0])[0]);
/* Changes that were already waiting when the app was opened. */
const hold = (open, ...rows) => rows.forEach((row, i) =>
  open.window.indexedDB._stores.get('queue').set(`${row.kind}:${row.key}`, {id: `${row.kind}:${row.key}`, at: i + 1, ...row}));
async function sendNow(open, rounds = 30) {
  open.document.getElementById('held').dispatchEvent(new open.window.Event('click'));
  await open.settle(rounds);
}
const menuSays = open => [...open.document.querySelectorAll('.menu.float > *')].map(row => row.textContent).filter(Boolean);
async function choose(open, label) {
  const row = [...open.document.querySelectorAll('.menu.float .menu-row')].find(node => node.textContent === label);
  assert.ok(row, `${label} is offered (${menuSays(open).join(' / ')})`);
  row.dispatchEvent(new open.window.Event('click'));
  await open.settle(30);
}
const statusTags = row => row.data.tags.map(tag => tag.tag);

test('a change Zotero cannot take just now is kept, whatever it says, and goes out when it can', async () => {
  const server = badDay(livingServer());
  const open = await boot({server});
  await open.settle();
  await pressStatus(open, '읽는 중');
  const days = {
    'the library is locked by another write': onWrites(() => no(409)),
    'the request took too long': onWrites(() => no(408)),
    'the server fell over': onWrites(() => no(500)),
    'the gateway gave up': onWrites(() => no(504)),
    'the paper keeps moving': onWrites(() => no(412)),
    // It is refused as out of date, asked for again, and the signal goes while it is being read.
    'the paper died on its way here': ({method, path}) => (method === 'PATCH' ? no(412) : path === '/items/P1' ? cutShort() : null)
  };
  let to = ['완료', '/done'], other = ['읽는 중', '/reading'];
  const tried = () => until(open, () => /^보낼 변경/.test(chip(open)), 9);      // what breaks off is asked for four times over
  for (const [what, how] of Object.entries(days)) {
    server.how = how;
    tap(open, '#detail .seg', to[0]);
    await open.settle(30);
    assert.equal(waiting(open), 1, `${what}: the change is on the phone`);
    await tried();
    await sendNow(open);
    await tried();
    assert.equal(waiting(open), 1, `${what}: trying again did not lose it`);
    assert.match(chip(open), /보낼 변경 1건/, `${what}: and the phone says that it waits`);
    server.how = null;
    await sendNow(open);
    assert.equal(waiting(open), 0, `${what}: it went as soon as it could`);
    assert.deepEqual(statusTags(server.row('P1')), [to[1]], `${what}: as it was meant`);
    [to, other] = [other, to];
  }
  assert.equal(chip(open), '');
});

test('changes that cannot go yet do not stand in the way of the ones that can', async () => {
  const server = badDay(livingServer(6));
  const open = await boot({server});
  await open.settle();
  hold(open, ...[1, 2, 3, 4, 5, 6].map(n => ({kind: 'status', key: `P${n}`, value: 'done'})));
  const asked = () => [...new Set(server.tried.splice(0).map(write => write.path.slice(-2)))];
  server.how = ({method, path}) => (method === 'PATCH' && !/P[56]$/.test(path) ? no(500) : null);

  await sendNow(open);
  assert.deepEqual(asked(), ['P1', 'P2', 'P3'], 'three in a row and it is taken for the server: the rest are not tried');
  assert.equal(waiting(open), 6);
  await sendNow(open);
  assert.deepEqual(asked().slice(0, 3), ['P4', 'P5', 'P6'], 'and the next time what was not tried comes first');
  assert.deepEqual([statusTags(server.row('P5')), statusTags(server.row('P6'))], [['/done'], ['/done']]);
  assert.deepEqual(queued(open).map(row => row.key), ['P1', 'P2', 'P3', 'P4'], 'nothing that did not go was let go of');

  server.how = null;
  await sendNow(open);
  assert.equal(waiting(open), 0);
  assert.deepEqual(statusTags(server.row('P1')), ['/done']);
});

test('what Zotero refuses for good is set aside where it can be seen, sent again, or thrown away', async () => {
  const server = badDay(livingServer());
  const open = await boot({server});
  await open.settle();
  server.how = onWrites(() => no(503));
  await pressStatus(open, '완료');
  hold(open, {kind: 'status', key: 'P2', value: 'done'});
  server.how = ({method, path}) => (method === 'PATCH' && path === '/items/P1' ? no(400) : null);
  await sendNow(open);
  assert.deepEqual(queued(open).map(row => [row.key, row.refused]), [['P1', 400]], 'the one behind it went all the same');
  assert.equal(chip(open), '못 보낸 변경 1건');
  assert.match(open.document.getElementById('toast').textContent, /받지 않은 변경 1건을 따로 두었습니다/);
  tap(open, '#filters', '완료');
  assert.deepEqual(shownTitles(open), ['Paper 2'], 'the list says what Zotero has, and not what it would not have');

  // There is nothing to send, so a tap shows what there is — and what can be done about it.
  server.tried.length = 0;
  await sendNow(open);
  assert.equal(server.tried.length, 0, 'it is not sent again by itself: the answer would be the same');
  assert.deepEqual(menuSays(open), ['못 보낸 변경', '읽기 상태 · Paper 1']);
  await choose(open, '읽기 상태 · Paper 1');
  assert.deepEqual(menuSays(open), ['Zotero 서버 오류 (400)', '다시 보내기', '버리기']);
  await choose(open, '다시 보내기');
  assert.equal(server.tried.length, 1, 'sent again because it was asked for');
  assert.equal(chip(open), '못 보낸 변경 1건', 'and refused again, it is still here');

  // Beside one that only waits, the two are told apart, and each says what was said of it.
  hold(open, {kind: 'rating', key: 'P3', value: 5});
  server.how = ({method, path}) => (method === 'PATCH' ? no(path === '/items/P1' ? 400 : 500) : null);
  server.tried.length = 0;
  await sendNow(open);
  assert.ok(server.tried.every(write => write.path === '/items/P3'), 'what waits is sent, and what was refused is not');
  assert.equal(chip(open), '보낼 변경 1건 · 못 보낸 1건');
  open.document.getElementById('held').dispatchEvent(Object.assign(new open.window.Event('contextmenu'), {preventDefault() {}}));
  await open.settle(20);
  assert.deepEqual(menuSays(open), ['못 보낸 변경', '읽기 상태 · Paper 1',
    'Zotero 서버 오류 (500)', '모두 지금 보내기', '별점 취소 · Paper 3']);
  await choose(open, '별점 취소 · Paper 3');
  assert.equal(chip(open), '못 보낸 변경 1건');
  server.how = onWrites(() => no(400));

  await open.settle(180);                                    // the hold is still being answered: the next tap is its end
  await sendNow(open);
  await choose(open, '읽기 상태 · Paper 1');
  await choose(open, '버리기');
  assert.deepEqual([waiting(open), chip(open)], [0, ''], 'thrown away because the reader said so');
  open.document.querySelector('#toast .undo').dispatchEvent(new open.window.Event('click'));
  await open.settle(10);
  assert.equal(chip(open), '못 보낸 변경 1건', 'and even that can be taken back');

  server.how = null;
  await sendNow(open);
  await choose(open, '읽기 상태 · Paper 1');
  await choose(open, '다시 보내기');
  assert.deepEqual([waiting(open), chip(open), statusTags(server.row('P1'))], [0, '', ['/done']], 'once Zotero will have it, it goes');

  // Several at a time are dealt with at a time, and a newer change takes the place of one that was refused.
  hold(open, {kind: 'status', key: 'P1', value: 'unread', refused: 400}, {kind: 'rating', key: 'P2', value: 9, refused: 400});
  tap(open, '#detail .seg', '읽는 중');
  await open.settle(20);
  assert.deepEqual(queued(open).map(row => row.kind), ['rating'], 'the older status is not left to be sent after the newer');
  hold(open, {kind: 'tagAdd', key: 'P3', value: 'phage', refused: 413});
  await sendNow(open);
  await choose(open, '모두 버리기');
  assert.equal(waiting(open), 0);
});

test('a change for a paper that was erased on the Mac is not lost without a word', async () => {
  const server = livingServer();
  const open = await boot({server});
  await open.settle();
  server.busy = true;
  await pressStatus(open, '완료');
  server.busy = false;
  server.mac.erase('P1');
  await syncNow(open);
  assert.deepEqual(shownTitles(open), ['Paper 2', 'Paper 3'], 'the paper is gone from here as well');
  assert.equal(chip(open), '못 보낸 변경 1건');
  await sendNow(open);
  assert.deepEqual(menuSays(open), ['못 보낸 변경', '읽기 상태 · Paper 1'], 'and the change still says which paper it was for');
  await choose(open, '읽기 상태 · Paper 1');
  assert.equal(menuSays(open)[0], 'Zotero에서 지워진 항목입니다');
});

test('what was taken back, or changed again, while the others were going out is not sent as it was', async () => {
  const server = badDay(livingServer());
  const open = await boot({server});
  await open.settle();
  await press(open, '#list .row[data-key="P2"]');
  hold(open, ...['P1', 'P2', 'P3'].map(key => ({kind: 'status', key, value: 'done'})));
  let go = null;
  server.how = ({method, path}) => (method === 'PATCH' && path === '/items/P1' ? new Promise(resolve => { go = () => resolve(null); }) : null);
  await sendNow(open, 10);
  assert.ok(go, 'the first is on its way');
  tap(open, '#detail .seg', '읽는 중');                                    // P2, which was waiting to be marked done
  open.window.indexedDB._stores.get('queue').delete('status:P3');          // taken back
  hold(open, {kind: 'rating', key: 'P3', value: 4});                       // and another change made meanwhile
  await open.settle(20);
  go();
  await open.settle(40);
  assert.equal(waiting(open), 0);
  assert.deepEqual(statusTags(server.row('P1')), ['/done']);
  assert.deepEqual(statusTags(server.row('P2')), ['/reading'], 'what was pressed last is what it is');
  assert.deepEqual(statusTags(server.row('P3')), [], 'what was taken back did not go');
  assert.equal(server.row('P3').data.extra, 'Rating: 4', 'and what was changed meanwhile did not have to wait for another day');
});

test('a note that is refused keeps its words, and is sent again under a new name', async () => {
  const signal = {on: true};
  const server = badDay(fakeServer({signal}));
  let copied = '';
  const open = await boot({server, nav: {clipboard: {writeText: async text => { copied = text; }}}});
  await open.settle();
  await press(open, '#list .row[data-key="AAA"]', 20);
  const words = 'Ask about the operon.\n\nIt may be the retron.';
  open.document.querySelector('#detail .note-box').value = words;
  signal.on = false;
  tap(open, '#detail', '메모 저장');
  await open.settle(20);
  assert.equal(chip(open), '보낼 변경 1건');

  signal.on = true;
  const names = () => server.tried.filter(write => write.method === 'POST').map(write => write.token);
  const [first] = names();
  server.how = onWrites(() => notThis(413, 'Note too long'));
  await sendNow(open);
  assert.equal(queued(open)[0].refused, 413);
  assert.equal(names().at(-1), first, 'the one that never left goes out under the name it had');
  server.tried.length = 0;
  await sendNow(open);
  await choose(open, '메모 추가 · Retron Septu defence');
  assert.deepEqual(menuSays(open), ['Zotero가 받기에 너무 깁니다', '다시 보내기', '내용 복사', '버리기']);
  await choose(open, '내용 복사');
  assert.equal(copied, words, 'the words are the reader\u2019s, line breaks and all');

  /* Refused by name in an answer that took the request, a 409 is no locked library, and what Zotero said
     of it is shown: waiting would only have hidden it. */
  server.how = onWrites(() => notThis(409, 'Parent item AAA not found'));
  await sendNow(open);
  await choose(open, '메모 추가 · Retron Septu defence');
  await choose(open, '다시 보내기');
  assert.equal(queued(open)[0].refused, 409);
  await sendNow(open);
  await choose(open, '메모 추가 · Retron Septu defence');
  assert.equal(menuSays(open)[0], 'Parent item AAA not found');
  // Nor is a 412 said of the note by name the one that says a post had already gone up.
  server.how = onWrites(() => notThis(412, 'Note is out of date'));
  await choose(open, '다시 보내기');
  assert.equal(queued(open)[0].refused, 412);
  await sendNow(open);
  await choose(open, '메모 추가 · Retron Septu defence');
  server.how = null;
  await choose(open, '다시 보내기');
  assert.equal(waiting(open), 0);
  assert.equal(new Set([first, ...names()]).size, 4, 'and after each no, under a name Zotero has not heard before');
});

test('words written on something that is gone from Zotero are not taken for sent', async () => {
  const server = badDay(fakeServer({children: MARKED}));
  const open = await boot({server});
  await open.settle();
  hold(open, {kind: 'noteEdit', key: 'N1', value: {key: 'N1', version: 4, text: 'better words', parentKey: 'AAA'}},
    {kind: 'comment', key: 'M1', value: {key: 'M1', version: 4, comment: 'look again'}},
    // What was to be done to it, on the other hand, no longer needs doing.
    {kind: 'noteDelete', key: 'N2', value: {key: 'N2', version: 4}}, {kind: 'unmark', key: 'M2', value: {key: 'M2', version: 4}},
    {kind: 'recolour', key: 'M3', value: {key: 'M3', version: 4, colour: '#5fb236'}});
  server.how = ({path}) => (/^\/items\/[NM]\d$/.test(path) ? no(404) : null);
  await sendNow(open);
  assert.deepEqual(queued(open).map(row => [row.kind, row.refused]), [['noteEdit', 404], ['comment', 404]]);

  // And a write whose version this phone never knew is still guarded: without one Zotero takes none of them.
  open.window.indexedDB._stores.get('queue').clear();
  server.tried.length = 0;
  hold(open, {kind: 'noteDelete', key: 'AAA', value: {key: 'AAA', version: 0}});
  server.how = ({method}) => (method === 'PATCH' && server.tried.length === 1 ? no(412) : null);
  await sendNow(open);
  assert.equal(server.tried.length, 2, 'refused as out of date, looked up, and sent again');
  assert.equal(waiting(open), 0);
});

/* Up to v55 these were kept only when there was no signal, or when Zotero said that it was busy: a stroke
   drawn while it was falling over was wiped off the page. */
test('a line, a pencil stroke, a memo and a rubbing-out all outlast a server that falls over', async () => {
  const server = badDay(fakeServer({children: MARKED}));
  const open = await boot({server});
  await open.settle();
  await press(open, '#list .row[data-key="AAA"]', 20);
  const {sendMark, sendInk, clearMark, saveMarkComment} = await import(new URL(`../app.js?boot=${boots}`, here));
  const line = () => sendMark({attachment: 'PDF1', picked: PICKED});
  const stroke = () => sendInk({attachment: 'PDF1', paths: [[72, 700, 180, 680]], pageHeight: 792});

  for (const status of [409, 500, 502, 504]) {
    server.how = onWrites(() => no(status));
    server.tried.length = 0;
    const [drawn, inked] = [await line(), await stroke()], rubbed = await clearMark({key: 'M1', version: 4});
    await saveMarkComment('M2', `memo ${status}`);
    assert.deepEqual([drawn.held, inked.held, rubbed.held], [true, true, true], `${status}: none of them is thrown back`);
    assert.deepEqual([drawn.offline, inked.offline, rubbed.offline], [false, false, false], `${status}: nor put down to the signal`);
    assert.match(open.document.getElementById('toast').textContent, /서버가 바빠/);
    assert.deepEqual(queued(open).map(row => row.kind), ['mark', 'mark', 'unmark', 'comment']);
    assert.match(chip(open), /4건/);

    /* Nobody knows whether a server that fell over had made the mark first, so it is sent again under the
       same name, and Zotero can tell. A library that was locked has made nothing. */
    const first = server.tried.filter(write => write.method === 'POST').map(write => write.token);
    server.how = null;
    server.tried.length = 0;
    await sendNow(open);
    assert.equal(waiting(open), 0, `${status}: and out they went`);
    assert.deepEqual(server.tried.map(write => write.method), ['POST', 'POST', 'DELETE', 'PATCH']);
    assert.equal(server.tried[3].body.annotationComment, `memo ${status}`);
    const again = server.tried.slice(0, 2).map(write => write.token);
    if (status === 409) assert.notDeepEqual(again, first); else assert.deepEqual(again, first);
  }

  // What is refused for good, or because of the key, is said there and then, while the reader is looking.
  for (const status of [400, 403, 404, 413]) {
    server.how = onWrites(() => no(status));
    await assert.rejects(line, error => error.status === status);
    await assert.rejects(stroke, error => error.status === status);
  }
  // And a mark that somebody has changed on the Mac is not rubbed out over their heads.
  server.how = onWrites(() => no(412));
  await assert.rejects(() => clearMark({key: 'M1', version: 4}), /먼저 바뀌었습니다/);
  assert.equal(waiting(open), 0);
});

test('a line whose answer was lost is not drawn twice, and learns the name it was given', async () => {
  const fulltext = 'Introduction\n\nThe defense system provided effective protection against a broad range of phages in bacterial hosts.\n\n'
    + 'Results\n\nExpression of the operon abolished plaque formation across all tested isolates.\n';
  let up = null;                                             // what Zotero made of the first post
  const server = badDay(fakeServer({fulltext, children: parent => (parent === 'PDF1' ? (up ? [up] : []) : PDF_CHILD)}));
  server.how = ({method, body}) => {
    if (method !== 'POST') return null;
    if (up) return no(412);
    up = {key: 'NEW1', version: 43, data: {...body[0], key: 'NEW1', version: 43}};
    return cutShort();
  };
  const open = await boot({server});
  await open.settle();
  await press(open, '#list .row[data-key="AAA"]', 20);
  await press(open, '#detail .paper-start', 20);
  await press(open, '#paper-msg [data-open-article]', 20);
  const {sendMark, applyPendingMarks} = await import(new URL(`../app.js?boot=${boots}`, here));
  const picked = {...PICKED, text: 'provided effective protection against a broad range', pageIndex: 0, pageLabel: '1'};
  const {held, offline} = await sendMark({attachment: 'PDF1', picked});
  assert.deepEqual([held, offline], [true, true], 'the answer died on its way back, which is no signal like any other');
  await applyPendingMarks('PDF1');
  const drawn = () => [...open.document.querySelectorAll('#paper-article mark.art-mark')].map(mark => mark.dataset.markKey || '');
  assert.deepEqual(drawn(), [''], 'it is on the page, and has no name yet');

  await sendNow(open);
  assert.equal(waiting(open), 0);
  const [one, two, ...more] = server.tried.map(write => write.token);
  assert.deepEqual([one === two, more], [true, []], 'the same name both times, which is how Zotero knew');
  assert.deepEqual(drawn(), ['NEW1'], 'and now it can be taken off again');
});

/* ---- the phone's own storage on a bad day ---- */
/* iOS takes the database away from an app it has put in the background and cuts off what was being
   written just then, and a phone that is full turns writes down. Up to v55 a change made after the first
   was said to be saved and was not, and after either of the others nobody ever answered: the change was
   lost, and everything behind it waited for good. */
const reopened = (open, server) =>
  boot({server, idb: open.window.indexedDB, stored: Object.fromEntries(open.storage)});

test('a change made after iOS has taken the database away is in it all the same, and goes out once', async () => {
  const server = badDay(livingServer());
  const open = await boot({server});
  await open.settle();
  await press(open, '#list .row[data-key="P1"]', 20);
  const idb = open.window.indexedDB;
  const days = {
    'the connection had gone, and the page was told': () => idb.drop(),
    'the connection had gone, and nobody said': () => idb.drop({said: false}),
    'a newer build had asked for the database': () => {
      const db = idb.links.at(-1);
      db.onversionchange();
      assert.ok(db.closed, 'which this one does not stand in the way of');
    }
  };
  // And wherever in the reading and the writing of it iOS stepped in.
  for (let nth = 1; nth <= 8; nth++) days[`number ${nth} from there was cut off halfway`] = () => { idb.cut = nth; };
  let to = ['완료', 'done'], other = ['읽는 중', 'reading'];
  for (const [what, happens] of Object.entries(days)) {
    server.how = onWrites(() => no(503));
    happens();
    tap(open, '#detail .seg', to[0]);
    await open.settle(20);
    assert.deepEqual(queued(open).map(row => row.value), [to[1]], `${what}: the change is in the database`);
    assert.equal(chip(open), '보낼 변경 1건', what);

    server.how = null;
    server.tried.length = 0;
    happens();
    await sendNow(open, 20);
    assert.equal(server.tried.length, 1, `${what}: it was sent, and once`);
    assert.deepEqual(statusTags(server.row('P1')), [`/${to[1]}`], what);
    assert.deepEqual([waiting(open), chip(open)], [0, ''], `${what}: and it is not still waiting`);
    idb.cut = 0;
    [to, other] = [other, to];
  }
});

test('a phone with no room left keeps a change beside the key, past being closed, until there is room again', async () => {
  const server = badDay(livingServer());
  let open = await boot({server});
  await open.settle();
  const idb = open.window.indexedDB;
  await press(open, '#list .row[data-key="P1"]', 20);
  server.how = onWrites(() => no(503));
  idb.full = true;
  tap(open, '#detail .seg', '완료');
  await open.settle(20);
  open.document.querySelectorAll('#detail .rate button')[3].dispatchEvent(new open.window.Event('click'));
  await open.settle(20);
  assert.equal(waiting(open), 0, 'the database would not have them');
  assert.equal(chip(open), '보낼 변경 2건', 'they are kept all the same, and the first did not hold up the second');
  // But not at any size: the key and the settings are kept in the same place, and must still have room there.
  open.document.querySelector('#detail .note-box').value = 'a word '.repeat(150000);
  tap(open, '#detail', '메모 저장');
  await open.settle(20);
  assert.match(on(open, 'toast').textContent, /^보내지도, 이 폰에 저장하지도 못했습니다/);
  assert.equal(chip(open), '보낼 변경 2건');

  // Closed, and opened again with no signal and no more room than there was.
  server.how = () => { throw new TypeError('Load failed'); };
  open = await reopened(open, server);
  await open.settle(20);
  assert.equal(chip(open), '보낼 변경 2건');
  tap(open, '#filters', '완료');
  assert.deepEqual(shownTitles(open), ['Paper 1'], 'the list says what was pressed, and not what it was before that');

  // With room again they go where they belong, whether or not Zotero will have them yet.
  idb.full = false;
  server.how = onWrites(() => no(503));
  await sendNow(open);
  assert.deepEqual([waiting(open), open.storage.has('np.held')], [2, false]);
  server.how = null;
  server.tried.length = 0;
  await sendNow(open);
  assert.deepEqual(server.tried.map(write => Object.keys(write.body)), [['tags'], ['extra']], 'each of them once');
  assert.deepEqual([statusTags(server.row('P1')), server.row('P1').data.extra], [['/done'], 'Rating: 4']);
  assert.deepEqual([waiting(open), chip(open)], [0, '']);
});

test('what has gone out is not sent again because the phone could not write that down', async () => {
  const server = badDay(livingServer());
  let open = await boot({server});
  await open.settle();
  const idb = open.window.indexedDB;
  hold(open, {kind: 'status', key: 'P1', value: 'done'}, {kind: 'status', key: 'P2', value: 'done'});
  // The database goes while the first is on its way, and does not come back until the app is next opened.
  server.how = ({method, path}) => {
    if (method !== 'PATCH') return null;
    idb.shut = true;
    idb.drop();
    return path === '/items/P1' ? null : no(503);
  };
  const sent = key => server.tried.filter(write => write.path === `/items/${key}`).length;
  await sendNow(open);
  assert.deepEqual([sent('P1'), waiting(open)], [1, 2], 'it went, and it still lies in the database');
  assert.match(chip(open), /^보낼 변경 1건/, 'but the phone knows that it went, and that the other has not');
  open.window.dispatchEvent(new open.window.Event('online'));
  await open.settle(20);
  assert.equal(sent('P1'), 1);

  server.mac.edit('P1', {tags: [{tag: '/unread', type: 1}]});            // and then the Mac said otherwise
  idb.shut = false;
  server.how = null;
  open = await reopened(open, server);
  await open.settle();
  assert.equal(sent('P1'), 1, 'nor was it sent by the app that was opened after that');
  assert.deepEqual(statusTags(server.row('P1')), ['/unread'], 'what the Mac said stands');
  assert.deepEqual(statusTags(server.row('P2')), ['/done'], 'and the other went when it could');
  assert.deepEqual([waiting(open), open.storage.has('np.held')], [0, false], 'and both have been cleared away');
});

test('what can be neither sent nor kept is said to be neither, and nothing on the screen says it was made', async () => {
  const fulltext = 'Introduction\n\nThe defense system provided effective protection against a broad range of phages in bacterial hosts.\n\n'
    + 'Results\n\nExpression of the operon abolished plaque formation across all tested isolates.\n';
  const line = {key: 'M1', version: 4, data: {key: 'M1', itemType: 'annotation', parentItem: 'PDF1', annotationType: 'highlight',
    annotationColor: '#ffd400', annotationText: 'provided effective protection against a broad range', annotationComment: '',
    annotationSortIndex: '00000|000020|00100', annotationPosition: JSON.stringify({pageIndex: 0, rects: [[80, 680, 280, 692]]})}};
  const server = badDay(fakeServer({fulltext, children: [...PDF_CHILD, line]}));
  const open = await boot({server});
  await open.settle();
  await press(open, '#list .row[data-key="AAA"]', 20);
  server.how = onWrites(() => no(503));
  const idb = open.window.indexedDB, {localStorage} = open.window, {setItem} = localStorage;
  idb.full = true;
  localStorage.setItem = (key, value) => {
    if (key === 'np.held') throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    setItem(key, value);
  };
  const isToldSo = what => {
    assert.match(on(open, 'toast').textContent, /^보내지도, 이 폰에 저장하지도 못했습니다/, `${what}: the reader is told`);
    assert.equal(chip(open), '', `${what}: and nothing says that it waits`);
    on(open, 'toast').textContent = '';
  };
  const status = () => open.document.querySelector('#detail .seg[aria-label="상태"] button[aria-pressed="true"]').textContent;

  tap(open, '#detail .seg', '완료');
  await open.settle(20);
  isToldSo('a status');
  assert.equal(status(), '읽는 중', 'the paper is what it was');
  tap(open, '#filters', '완료');
  assert.deepEqual(shownTitles(open), ['Immune sensing in bacteria'], 'in the library too');
  tap(open, '#filters', '전체');
  const box = open.document.querySelector('#detail .note-box');
  box.value = 'Ask about the operon.';
  tap(open, '#detail', '메모 저장');
  await open.settle(20);
  isToldSo('a note');
  assert.equal(box.value, 'Ask about the operon.', 'and the words are still there to be saved another time');

  await press(open, '#detail .paper-start', 20);
  await press(open, '#paper-msg [data-open-article]', 20);
  const {sendMark, saveMarkComment} = await import(new URL(`../app.js?boot=${boots}`, here));
  const drawn = () => [...open.document.querySelectorAll('#paper-article mark.art-mark')]
    .map(mark => [mark.dataset.markKey, mark.style.getPropertyValue('--mark'), mark.classList.contains('has-note')]);
  const asItWas = [['M1', '#ffd400', false]];
  assert.deepEqual(drawn(), asItWas);
  await saveMarkComment('M1', 'look again');
  isToldSo('a memo on a line');
  assert.deepEqual(drawn(), asItWas);
  await press(open, '#paper-article mark.art-mark', 10);
  await press(open, '#paper-mark .dot[aria-label="녹색"]', 20);
  isToldSo('another colour');
  assert.deepEqual(drawn(), asItWas);
  await press(open, '#paper-article mark.art-mark', 10);
  tap(open, '#paper-mark', '지우기');
  await open.settle(20);
  isToldSo('a rubbing-out');
  assert.deepEqual(drawn(), asItWas);
  await assert.rejects(() => sendMark({attachment: 'PDF1', picked: PICKED}), /^Error: 보내지도/, 'and a new line is not taken for one that waits');

  // The moment there is room for it, the same press does what it says.
  idb.full = false;
  tap(open, '#detail .seg', '완료');
  await open.settle(20);
  assert.deepEqual([status(), waiting(open), chip(open)], ['완료', 1, '보낼 변경 1건']);
  // And a change to a paper that has one waiting already is no different. A star it had not really been
  // given is given by the next press; one that only looked given would be taken away by it.
  const star = async () => {
    open.document.querySelectorAll('#detail .rate button')[3].dispatchEvent(new open.window.Event('click'));
    await open.settle(20);
  };
  idb.full = true;
  await star();
  assert.match(on(open, 'toast').textContent, /^보내지도/);
  assert.equal(chip(open), '보낼 변경 1건', 'what was kept before is still kept');
  idb.full = false;
  await star();
  assert.deepEqual(queued(open).map(row => [row.kind, row.value]), [['status', 'done'], ['rating', 4]]);
});

test('what has gone in from a phone with no room left stays on the paper as it was made', async () => {
  const {open, server} = await noted();
  server.how = noSignal;
  tap(open, '#detail .seg', '완료');
  await until(open, () => waits(open));
  open.document.querySelectorAll('#detail .rate button')[3].dispatchEvent(new open.window.Event('click'));
  await until(open, () => waits(open) === 2);
  await press(open, '#back', 8);
  open.window.indexedDB.full = true;
  server.how = null;
  await sendNow(open);
  await until(open, () => !waiting(open), 5);
  assert.deepEqual([statusTags(server.row('P1')), server.row('P1').data.extra], [['/done'], 'Rating: 4']);
  const now = {status: '완료', stars: 4, tags: [], inside: []};
  assert.deepEqual(await pageOf(open), now, 'though the phone could not write that into its own copy');
  await press(open, '#list .row[data-key="P1"]', 20);
  await tagged(open, 'mine');
  await until(open, () => statusTags(server.row('P1')).includes('mine'), 5);
  await press(open, '#back', 8);
  assert.deepEqual([await pageOf(open), server.row('P1').data.extra], [{...now, tags: ['mine']}, 'Rating: 4'], 'nor does the next change take it off');
});

test('a phone with no room left still opens a paper, and says why it cannot take in the library', async () => {
  const server = train();
  let open = await boot({server, stored: CONNECTED});
  await open.settle();
  await press(open, '#list .row[data-key="AAA"]', 20);
  open.window.indexedDB.full = true;
  await press(open, '#detail .paper-start', 30);
  assert.deepEqual(keptFiles(open), [], 'the file could not be put away');
  assert.doesNotMatch(on(open, 'paper-msg').textContent, /찾는 중|내려받는 중|신호/, 'and was handed over all the same');

  const mac = livingServer();
  open = await boot({server: mac});
  await open.settle();
  mac.mac.add('N1', 'Added on the Mac');
  open.window.indexedDB.full = true;
  await syncNow(open);
  assert.equal(on(open, 'toast').textContent, '저장 공간이 부족합니다');
  assert.equal(on(open, 'btn-sync').getAttribute('aria-busy'), 'false', 'it is not left turning for good');
  open.window.indexedDB.full = false;
  await syncNow(open);
  assert.ok(shownTitles(open).includes('Added on the Mac'), 'and with room again it is there the next time it is asked');
});

test('an app whose database does not open, or does not answer, opens all the same', async () => {
  const server = livingServer(), idb = fakeIndexedDB();
  let copied = '';
  idb.shut = true;
  let open = await boot({server, idb, nav: {clipboard: {writeText: async text => { copied = text; }}}});
  await open.settle();
  assert.equal(on(open, 'main').hidden, false);
  assert.match(on(open, 'toast').textContent, /저장소를 쓸 수 없습니다/, 'it says what is wrong');
  assert.equal(on(open, 'btn-sync').getAttribute('aria-busy'), 'false');
  assert.match(on(open, 'list').textContent, /아직 받은 논문이 없습니다/, 'and does not go on saying that the papers are on their way');
  await press(open, '#btn-settings-main', 10);
  tap(open, '#settings-body', '진단 정보 복사');
  await open.settle(5);
  assert.match(copied, /^Storage: UnknownError: Connection to Indexed Database server lost/m, 'and what the browser said of it can be passed on');
  idb.shut = false;
  await syncNow(open);
  assert.equal(shownTitles(open).length, 3, 'and is well as soon as the database is');

  // A request to open it that is never answered is not waited for longer than it could take.
  idb.deaf = 1;
  open = await reopened(open, server);
  const {OPENING} = await import(new URL(`../app.js?boot=${boots}`, here));
  await new Promise(done => realAfter(done, OPENING + 50));
  await open.settle(20);
  assert.equal(shownTitles(open).length, 3, 'it was asked again, and answered');
});

test('a paper shows where it sits, where to read it, and how far it was listened to', async () => {
  const stored = {'np.user': '90000001', 'np.key': 'k'.repeat(24), 'np.pct.AAA': '42'};
  const open = await boot({stored});
  await open.settle();
  const row = [...open.document.querySelectorAll('#list .row')].find(r => /Retron/.test(r.textContent));
  assert.match(row.textContent, /42%/, 'how far the reading got is on the row');

  row.dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle();
  const detail = open.document.getElementById('detail');
  assert.match(detail.textContent, /Phage defence/, 'the collection it is in');
  const out = detail.querySelector('a.out');
  assert.ok(out, 'a way out to the publisher');
  assert.equal(out.getAttribute('rel'), 'noopener', 'and it is opened safely');
});

test('the marks come out of a paper in one tap, in the order they appear', async () => {
  const open = await boot({server: fakeServer({children: MARKED, fulltext: FULLTEXT})});
  await open.settle();
  const {marksAsText} = await import(new URL(`../app.js?boot=${boots}`, here));
  open.document.querySelectorAll('#list .row')[0].dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle();
  const card = [...open.document.querySelectorAll('#detail .card')]
    .find(c => /주석/.test(c.querySelector('h3')?.textContent || ''));
  const pill = card.querySelector('.pills .pill');
  assert.equal(pill.textContent, '주석 모두 복사');

  let copied = '';
  globalThis.navigator = {userAgent: 'test', clipboard: {writeText: async text => { copied = text; }}};
  pill.dispatchEvent(new open.window.Event('click'));
  await open.settle();
  globalThis.navigator = {userAgent: 'test'};
  const lines = copied.split('\n');
  assert.match(lines[0], /^Seo & Kim \(2025\)/, 'the paper it came from, at the top');
  assert.equal(lines[1], '', 'then a blank line, then the marks');
  assert.match(lines[2], /^p\.1 “first thing said”$/, 'the earlier one first');
  assert.match(lines[3], /^p\.3 “the enzyme degrades PET”$/);
  assert.match(open.document.getElementById('toast').textContent, /주석 2개를 복사했습니다/);

  // A mark with a note of its own carries it; one with no text at all still says what it is.
  const withNote = marksAsText({data: {title: 'T', creators: [], date: '2020'}}, [
    {mark: {data: {annotationText: 'said', annotationComment: 'my note'}}, place: {page: 4}},
    {mark: {data: {}}, place: null}
  ]).split('\n');
  assert.equal(withNote[2], 'p.4 “said” — my note');
  assert.equal(withNote[3], '(그림 주석)');
});

test('the marks made in Zotero are listed in the order they appear, and lead into the paper', async () => {
  const open = await boot({server: fakeServer({children: MARKED, fulltext: FULLTEXT})});
  await open.settle();
  open.document.querySelectorAll('#list .row')[0].dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle();
  const rows = [...open.document.querySelectorAll('#detail .mark-row')];
  assert.equal(rows.length, 2, 'both marks are there');
  assert.match(rows[0].textContent, /first thing said/, 'the one earlier in the paper comes first');
  assert.match(rows[0].textContent, /1쪽/);
  assert.match(rows[1].textContent, /3쪽/, 'pageIndex 2 is page three');

  rows[1].dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(open.document.getElementById('paper').hidden, false, 'a mark opens the paper at its page');
});

/* ---- 줄 긋기 ---- */
/* A mark made on the phone has to be the same object Zotero would have made, or the Mac shows
   nothing: a child of the PDF, its place in the page's own coordinates, a sort index of the shape
   Zotero's own validator demands. A fake phone never gets as far as drawing a page, so what is
   pressed here is the seam underneath the bar — which is exactly what reaches api.zotero.org. */
const PICKED = {
  page: 3, pageIndex: 2, pageLabel: '43', text: 'the enzyme works at fif-\nty degrees',
  rects: [[100, 700, 300, 712]], pageHeight: 842, offset: 1234, spans: false
};

test('줄을 그으면 Zotero가 만들었을 것과 같은 주석이 PDF에 달린다', async () => {
  const server = fakeServer({children: PDF_CHILD, fulltext: FULLTEXT});
  const open = await boot({server});
  await open.settle();
  const {sendMark} = await import(new URL(`../app.js?boot=${boots}`, here));

  const {body, saved, held} = await sendMark({attachment: 'PDF1', picked: PICKED,
                                              kind: 'highlight', colour: '#5fb236'});
  assert.equal(held, false, 'there was signal, so nothing was kept back');
  const post = server.sent.find(r => r.method === 'POST' && r.path === '/users/90000001/items');
  assert.ok(post, 'it went to the library as an item');
  assert.equal(post.headers['Zotero-API-Key'], 'k'.repeat(24));
  const [sent] = post.body;
  assert.equal(sent.itemType, 'annotation');
  assert.equal(sent.parentItem, 'PDF1', 'hung off the FILE, not off the paper');
  assert.equal(sent.annotationType, 'highlight');
  assert.equal(sent.annotationColor, '#5fb236');
  assert.equal(sent.annotationText, 'the enzyme works at fifty degrees',
    'the words read as a sentence, not as the column they were set in');
  assert.equal(sent.annotationPageLabel, '43');
  assert.match(sent.annotationSortIndex, /^\d{5}\|\d{6}\|\d{5}$/, "Zotero's own shape, or it is refused");
  assert.equal(sent.annotationSortIndex, '00002|001234|00130');
  assert.deepEqual(JSON.parse(sent.annotationPosition), {pageIndex: 2, rects: [[100, 700, 300, 712]]});
  // And the item that comes back carries the key, so the mark can be taken off again.
  assert.equal(saved.key, 'NNN');
  assert.equal(saved.data.annotationType, 'highlight');
  assert.deepEqual(body.tags, [], 'a mark carries no tags of its own');
});

test('밑줄도 줄 긋기다: 종류만 다르고 자리는 같다', async () => {
  const server = fakeServer({children: PDF_CHILD});
  const open = await boot({server});
  await open.settle();
  const {sendMark} = await import(new URL(`../app.js?boot=${boots}`, here));
  await sendMark({attachment: 'PDF1', picked: PICKED, kind: 'underline', colour: '#ffd400'});
  const [sent] = server.sent.find(r => r.method === 'POST').body;
  assert.equal(sent.annotationType, 'underline');
  assert.deepEqual(JSON.parse(sent.annotationPosition).rects, [[100, 700, 300, 712]]);
  // A colour Zotero has no name for never leaves the phone.
  await sendMark({attachment: 'PDF1', picked: PICKED, kind: 'highlight', colour: '#123456'});
  const last = server.sent.filter(r => r.method === 'POST').pop().body[0];
  assert.equal(last.annotationColor, '#ffd400', 'it falls back to Zotero’s first colour');
});

test('신호가 없을 때 그은 줄은 사라지지 않고, 신호가 오면 그대로 올라간다', async () => {
  const signal = {on: true};
  const server = fakeServer({children: PDF_CHILD, signal});
  const open = await boot({server});
  await open.settle();
  const {sendMark} = await import(new URL(`../app.js?boot=${boots}`, here));

  signal.on = false;
  const first = await sendMark({attachment: 'PDF1', picked: PICKED, kind: 'highlight', colour: '#ffd400'});
  const second = await sendMark({attachment: 'PDF1', picked: {...PICKED, offset: 90, rects: [[100, 660, 280, 672]]},
                                 kind: 'underline', colour: '#2ea8e5'});
  assert.equal(first.held, true);
  assert.equal(second.held, true);
  const queue = [...open.window.indexedDB._stores.get('queue').values()];
  assert.equal(queue.length, 2, `two marks are two marks (${queue.map(w => w.kind).join(', ')})`);
  assert.deepEqual(queue.map(w => w.kind), ['mark', 'mark'], 'neither wrote over the other');
  assert.match(open.document.getElementById('held').textContent, /2건/);

  signal.on = true;
  open.window.dispatchEvent(new open.window.Event('online'));
  await open.settle(200);
  const posts = server.sent.filter(r => r.method === 'POST' && r.path === '/users/90000001/items');
  assert.equal(posts.length, 2, 'both went out, once each');
  assert.deepEqual(posts.map(p => p.body[0].annotationType).sort(), ['highlight', 'underline']);
  assert.equal(open.document.getElementById('held').hidden, true, 'and nothing is left waiting');
});

test('지운 표시는 지워지고, 신호가 없으면 지우라는 뜻이 남는다', async () => {
  const signal = {on: true};
  const server = fakeServer({children: MARKED, signal});
  const open = await boot({server});
  await open.settle();
  const {clearMark} = await import(new URL(`../app.js?boot=${boots}`, here));

  const gone = await clearMark({key: 'M1', version: 7});
  assert.equal(gone.gone, true);
  const sent = server.sent.find(r => r.method === 'DELETE');
  assert.equal(sent.path, '/users/90000001/items/M1');
  // Zotero refuses a delete that does not know what it is deleting.
  assert.equal(sent.headers['If-Unmodified-Since-Version'], '7');

  signal.on = false;
  const kept = await clearMark({key: 'M2', version: 8});
  assert.equal(kept.held, true, 'with no signal the intention is kept');
  const queue = [...open.window.indexedDB._stores.get('queue').values()];
  assert.deepEqual(queue.map(w => w.kind), ['unmark']);
  assert.equal(queue[0].value.key, 'M2');

  signal.on = true;
  open.window.dispatchEvent(new open.window.Event('online'));
  await open.settle(200);
  assert.ok(server.sent.some(r => r.method === 'DELETE' && r.path === '/users/90000001/items/M2'),
    'and it is taken off once there is signal');
});

test('표시할 글이 없으면 아무것도 보내지 않고 그 까닭을 말한다', async () => {
  const server = fakeServer({children: PDF_CHILD});
  const open = await boot({server});
  await open.settle();
  const {sendMark} = await import(new URL(`../app.js?boot=${boots}`, here));
  await assert.rejects(() => sendMark({attachment: '', picked: PICKED}), /PDF 첨부가 없어/);
  await assert.rejects(() => sendMark({attachment: 'PDF1', picked: null}), /먼저 선택/);
  await assert.rejects(() => sendMark({attachment: 'PDF1', picked: {...PICKED, rects: []}}), /먼저 선택/);
  assert.equal(server.sent.filter(r => r.method === 'POST').length, 0, 'nothing reached the server');
});

test('선택한 글 위에 서는 막대는 선택을 가리지 않고, 화면 밖으로 나가지 않는다', async () => {
  const {barPlace} = await import('../app.js');
  const room = {width: 390, height: 844};
  const bar = {width: 240, height: 76};
  // Under the words, centred on them: iOS puts its own 복사 bar above a selection.
  const under = barPlace({at: {left: 60, right: 300, top: 300, bottom: 340}, bar, room});
  assert.equal(under.top, 352, 'twelve below the last line');
  assert.equal(under.left, 60, 'centred on the selection: 180 - 120');
  // Low on the screen there is no room below, so it goes above instead.
  const above = barPlace({at: {left: 60, right: 300, top: 760, bottom: 800}, bar, room});
  assert.equal(above.top, 760 - 76 - 12);
  // And at either edge it is brought inside rather than hanging off.
  assert.equal(barPlace({at: {left: 0, right: 40, top: 300, bottom: 340}, bar, room}).left, 8);
  assert.equal(barPlace({at: {left: 350, right: 390, top: 300, bottom: 340}, bar, room}).left, 390 - 240 - 8);
  // Nothing known about where it is about: the middle of the screen, and still on it.
  const nowhere = barPlace({bar, room});
  assert.equal(nowhere.left, 75);
  assert.ok(nowhere.top >= 8 && nowhere.top + bar.height <= room.height);
});

test('a paper hands over a citation worth pasting', async () => {
  const open = await boot();
  await open.settle();
  let copied = '';
  // linkedom's window.navigator is read-only; the module reads the global one.
  Object.defineProperty(globalThis, 'navigator', {
    value: {userAgent: 'test', clipboard: {writeText: async text => { copied = text; }}},
    configurable: true, writable: true});
  open.document.querySelectorAll('#list .row')[0].dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle();
  const button = [...open.document.querySelectorAll('#detail button')].find(b => b.textContent === '인용 복사');
  assert.ok(button, 'a citation is offered');
  button.dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.match(copied, /Seo & Kim \(2025\)/, 'two authors are both named');
  assert.match(copied, /Retron Septu defence/);
  assert.match(copied, /Science/);
  assert.match(copied, /doi\.org\/10\.1126/);
});

/* ---- listening ---- */
const PDF_CHILD = [{key: 'PDF1', version: 3, data: {key: 'PDF1', itemType: 'attachment', contentType: 'application/pdf', filename: 'seo.pdf'}}];

async function openListening({voices, nav, stored, dropbox, ...options} = {}) {
  const zotero = fakeServer({children: PDF_CHILD, fulltext: FULLTEXT, ...options});
  const server = dropbox ? {sent: zotero.sent, fetchImpl: async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    return /dropboxapi\.com|dropbox\.com/.test(url) ? dropbox.handle(url, init) : zotero.fetchImpl(input, init);
  }} : zotero;
  const open = await boot({server, ...(voices ? {voices} : {}), ...(nav ? {nav} : {}),
    stored: {'np.user': '90000001', 'np.key': 'k'.repeat(24), ...(dropbox ? DROPBOX_LINKED : {}), ...(stored || {})}});
  await open.settle();
  open.document.querySelectorAll('#list .row')[0].dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle();
  const start = [...open.document.querySelectorAll('#detail .listen-start')][0];
  start.dispatchEvent(new open.window.Event('click'));
  await open.settle();
  return {open, server};
}

test('listening shows the body only: no running head, no caption, no reference list', async () => {
  const {open} = await openListening();
  const lines = [...open.document.querySelectorAll('#listen .sent')].map(n => n.textContent);
  assert.ok(lines.length, 'there are sentences to read');
  assert.ok(lines.some(l => /Microbial decomposers/.test(l)), 'the body is there');
  assert.ok(lines.some(l => /fifty degrees/.test(l)), 'a word broken across a line is put back together');
  assert.ok(!lines.some(l => /Seo et al\., Science/.test(l)), 'the running head is not read');
  assert.ok(!lines.some(l => /coloured by cluster/.test(l)), 'captions are not read unless asked for');
  assert.ok(!lines.some(l => /Nature 500/.test(l)), 'the reference list is not read');
  assert.equal(open.document.getElementById('listen').hidden, false);
});

test('pressing play speaks the first sentence without its citation, and the place is remembered', async () => {
  const {open} = await openListening();
  open.document.getElementById('listen-play').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(open.speech.queue.length > 0, true, 'the phone was asked to speak');
  open.speech.start();
  await open.settle();
  assert.match(open.speech.spoken[0], /Introduction\. Microbial decomposers/, 'the section name comes first');
  assert.ok(!/\[1\]/.test(open.speech.spoken[0]), 'the citation is not read out');
  assert.equal(open.storage.get('np.at.AAA'), '0');
  const current = open.document.querySelector('#listen .sent[aria-current="true"]');
  assert.ok(current, 'the sentence being read is marked');
  assert.equal(open.document.getElementById('listen-play').getAttribute('aria-label'), '일시정지');

  // The next sentence is read without a gap, and the place moves with it.
  open.speech.finish();
  open.speech.start();
  await open.settle();
  assert.equal(open.speech.spoken.length, 2);
  assert.equal(open.storage.get('np.at.AAA'), '1');
});

test('what has already been heard is set back, and going back to a sentence undoes that', async () => {
  const {open} = await openListening();
  const sents = () => [...open.document.querySelectorAll('#listen .sent')];
  const past = () => sents().filter(n => n.classList.contains('past')).length;
  assert.equal(past(), 0, 'nothing has been heard yet');
  open.document.getElementById('listen-play').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  open.speech.start();
  await open.settle();
  assert.equal(past(), 0, 'nor while the first one is the one being read');
  open.speech.finish(); open.speech.start();
  await open.settle();
  assert.equal(past(), 1, 'the first has been heard once the second is being read');
  assert.ok(!sents()[1].classList.contains('past'), 'and the one being read is not');

  // Tapping back to the first sentence takes the mark off everything after it.
  sents()[0].dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle();
  assert.equal(past(), 0, 'read it again and it has not been heard');
});

/* What app.css says of an element, by every rule that takes it in, whatever that rule was written for. */
const rulesOver = node => [...read('app.css').replace(/\/\*[^]*?\*\//g, '').matchAll(/([^{};]+)\{([^{}]*)\}/g)]
  .filter(([, names]) => names.split(/,(?![^(]*\))/).some(name => { try { return node.matches(name.trim()); } catch (_) { return false; } }))
  .map(([, , rule]) => rule);
/* What it says last of one thing. */
const styled = (node, what, rules = rulesOver(node)) => rules.map(rule => new RegExp(`(?:^|[;\\s])${what}:([^;]+)`).exec(rule)?.[1].trim()).filter(Boolean).at(-1);
/* app.css as a window of some size reads it: what it says of an element, how long a length there is, and from where to where the
   element goes across the window — its own box, and what is left inside its padding. `left`, `right` and `foot` are what the
   phone keeps free beside its screen and under it; what the app has told a screen itself (--bar) counts as well.
   windowsOf(open) is the page as it is now, and gives a window of any size: after a change of the page, ask for it again. */
const apiece = (text, at) => {
  const out = [''];
  let deep = 0;
  for (const c of text) { deep += (c === '(') - (c === ')'); if (!deep && at.test(c)) out.push(''); else out[out.length - 1] += c; }
  return out.map(one => one.trim()).filter(Boolean);
};
const APP_CSS = [...read('app.css').replace(/\/\*[^]*?\*\/|@keyframes[^{]+\{(?:[^{}]*\{[^{}]*\})*\s*\}/g, '').matchAll(/@media([^{]+)\{((?:[^{}]*\{[^{}]*\})*)\s*\}|[^{}@]+\{[^{}]*\}/g)]
  .flatMap(([all, when, inside]) => [...(when ? inside : all).matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map(([, who, what]) => ({when, who: apiece(who, /,/), what: apiece(what, /;/).map(one => [one.slice(0, one.indexOf(':')).trim(), one.slice(one.indexOf(':') + 1).trim()])})));
const weight = name => [[/#[\w-]+/g, 1e4], [/\.[\w-]+|\[[^\]]*\]|:[a-z-]+/g, 100], [/(^|[\s>+~(])[a-z][\w-]*/g, 1]]
  .reduce((sum, [like, worth]) => sum + (name.replace(/:(?:not|is|has)\(/g, ' (').match(like) || []).length * worth, 0);
function windowsOf({document}) {
  const found = new Map(), set = so => !!so && !/^(auto|none)$/.test(so);
  const rules = node => found.get(node) || found.set(node, APP_CSS.map(({when, who, what}) =>
    ({when, what, heavy: Math.max(...who.map(name => { try { return node.matches(name) ? weight(name) : -1; } catch (_) { return -1; } }))}))
    .filter(rule => rule.heavy >= 0).sort((a, b) => a.heavy - b.heavy)).get(node);
  return ({wide, high = 800, left = 0, right = left, foot = 0}) => {
    const holds = when => !when || apiece(when, /,/).some(one => [...one.matchAll(/\(([\w-]+):([^)]+)\)/g)].every(([, what, so]) =>
      ({'min-width': wide >= parseFloat(so), 'max-width': wide <= parseFloat(so), 'max-height': high <= parseFloat(so), orientation: so === (wide > high ? 'landscape' : 'portrait')}[what])));
    const says = node => rules(node).filter(rule => holds(rule.when)).flatMap(rule => rule.what);     // the word that counts comes last
    const last = (node, name) => says(node).filter(([what]) => what === name).at(-1)?.[1];
    const known = (node, name) => {
      for (let at = node; at; at = at.parentElement) { const own = at.style?.getPropertyValue(name) || last(at, name); if (own && own !== 'inherit') return plain(at, own); }
      return '';
    };
    const plain = (node, text) => text.replace(/var\((--[\w-]+)(?:,([^()]*))?\)/g, (_, name, or) => `(${known(node, name) || or || 0})`);
    const px = (node, text, all = 0) => Function(`return ${plain(node, text).replace(/env\(safe-area-inset-(\w+)[^)]*\)/g, (_, at) => `${{left, right, bottom: foot}[at] || 0}px`)
      .replace(/([\d.]+)(%|vw|px)/g, (_, n, of) => `(${n * {'%': all / 100, vw: wide / 100, px: 1}[of]})`).replace(/calc\(/g, '(').replace(/\b(min|max)\(/g, 'Math.$1(')}`)();
    /* What is said of one end (0, 1) of its padding, its margin, or its inset. */
    const end = (node, what, at) => {
      const alone = [`${what}-inline-${at ? 'end' : 'start'}`, `${what === 'inset' ? '' : `${what}-`}${at ? 'right' : 'left'}`];
      let own;
      for (const [name, so] of says(node)) {
        const some = apiece(so, /\s/);
        if (name === what) own = at ? some[1] ?? some[0] : some[3] ?? some[1] ?? some[0];
        else if (name === `${what}-inline`) own = some[at] ?? some[0];
        else if (alone.includes(name)) own = so;
      }
      return own;
    };
    const around = node => {                   // what it is laid out in
      if (!/absolute|fixed/.test(last(node, 'position'))) return inside(node.parentElement);
      let up = node.parentElement;
      while (up !== document.body && !/absolute|fixed|relative|sticky/.test(last(up, 'position'))) up = up.parentElement;
      return box(up);
    };
    const box = node => {
      if (node === document.body) return [0, wide];
      const [from, to] = around(node), all = to - from, off = /absolute|fixed/.test(last(node, 'position'));
      const long = (so, or) => (set(so) ? px(node, so, all) : or), inset = [0, 1].map(at => (off ? end(node, 'inset', at) : '')), margin = [0, 1].map(at => end(node, 'margin', at));
      const [near, far] = [0, 1].map(at => long(inset[at], 0) + long(margin[at], 0)), own = Math.min(long(last(node, 'width'), all - near - far), long(last(node, 'max-width'), Infinity));
      const at = set(inset[1]) && !set(inset[0]) ? to - far - own : from + near + (margin.every(so => so === 'auto') || last(node, 'align-self') === 'center' ? (all - near - far - own) / 2 : 0);
      return [at, at + own];
    };
    const inside = node => {
      const [from, to] = box(node), [a, b] = node === document.body ? [0, wide] : around(node), [near, far] = [0, 1].map(at => px(node, end(node, 'padding', at) || '0px', b - a));
      return [from + near, to - far];
    };
    const round = ends => ends.map(at => Math.round(at * 10) / 10);
    return {last, px, box: node => round(box(node)), inside: node => round(inside(node))};
  };
}
test('a sentence that has been heard is still there to be read: only the line for a screen reader is out of sight', async () => {
  const {open} = await openListening({fulltext: SEVEN}), sents = () => [...open.document.querySelectorAll('#listen .sent')];
  const gone = /clip-path|display:none|visibility:hidden|opacity:0[;}\s]|position:absolute|(^|[^-])(width|height):1px/;
  await press(open, '#listen-play', 5);
  for (let i = 0; i < 2; i++) { open.speech.start(); await open.settle(5); open.speech.finish(); }
  open.speech.start();
  await open.settle(5);
  assert.equal(sents().findIndex(node => node.getAttribute('aria-current') === 'true'), 2, 'two of them have been heard');
  for (const node of sents()) for (const rule of rulesOver(node)) assert.doesNotMatch(rule, gone, `“${node.textContent.slice(0, 40)}”, ${node.className}`);
  assert.ok(rulesOver(sents()[0]).some(rule => /color:var\(--faint\)/.test(rule)), 'what has been heard is in a quieter ink');
  assert.ok(!rulesOver(sents().at(-1)).some(rule => /color:var\(--faint\)/.test(rule)), 'and what is to come is not');
  assert.ok(rulesOver(on(open, 'said')).some(rule => gone.test(rule) && !/display:none/.test(rule)), 'that line is read out and not seen');
});

test('a reader who scrolled away from the voice is offered the way back', async () => {
  const {open} = await openListening();
  const body = open.document.getElementById('listen-body');
  const here = open.document.getElementById('listen-here');
  assert.ok(here, 'the way back is on the screen');
  assert.equal(here.hidden, true, 'and is not offered while the voice is in view');
  // A real scroller knows how tall it is and where each line sits; this one is told.
  body.clientHeight = 500;
  const sents = [...open.document.querySelectorAll('#listen .sent')];
  sents.forEach((node, i) => { node.getBoundingClientRect = () => ({top: i * 60 - (body.scrollTop || 0), height: 0}); });
  open.document.getElementById('listen-play').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  body.scrollTop = 0;
  body.dispatchEvent(new open.window.Event('scroll'));
  assert.equal(here.hidden, true, 'the first sentence is in view');

  body.scrollTop = 2000;                       // scrolled a long way past it
  body.dispatchEvent(new open.window.Event('scroll'));
  assert.equal(here.hidden, false, 'scrolled away, the way back is offered');

  here.dispatchEvent(new open.window.Event('click'));
  assert.equal(body.scrollTop, 0, 'and taking it goes to the sentence being read');
  assert.equal(here.hidden, true, 'the offer closes behind it');
  assert.equal(open.document.querySelector('#listen .to-now'), here, 'it sticks to the bottom of the transcript');
});

/* iOS downloads its good voices only when somebody goes and asks for them, so what one phone can
   speak with has nothing to do with the next. Everything it does have is offered. */
const MANY_VOICES = [
  {voiceURI: 'v-sam', name: 'Samantha', lang: 'en-US', localService: true, default: true},
  {voiceURI: 'v-ava', name: 'Ava (Premium)', lang: 'en-US'},
  {voiceURI: 'v-zarvox', name: 'Zarvox', lang: 'en-US'},
  {voiceURI: 'v-yuna', name: 'Yuna', lang: 'ko-KR'},
  {voiceURI: 'v-sora', name: 'Sora (Enhanced)', lang: 'ko-KR'},
  {voiceURI: 'v-kyoko', name: 'Kyoko', lang: 'ja-JP'}
];

test('every voice the phone has is offered, by language, best first, and chosen by hearing it', async () => {
  const {open} = await openListening({voices: MANY_VOICES});
  const $id = id => open.document.getElementById(id);
  const click = node => node.dispatchEvent(new open.window.Event('click', {bubbles: true}));
  assert.equal($id('listen-voice-now').textContent, '자동 · Ava', 'the button says which voice is doing the reading');

  click($id('listen-voice'));
  const menu = open.document.querySelector('.menu.float');
  assert.ok(menu, 'the voices are a menu, not a dropdown nobody opens');
  const heads = [...menu.querySelectorAll('.menu-head')].map(n => n.textContent);
  assert.equal(heads[0], '영어 · 3', "the paper's own language first, and how many it has");
  assert.deepEqual(heads.slice(1), ['한국어 · 2', '일본어 · 1'], 'then every other language the phone can speak');
  const rows = [...menu.querySelectorAll('.menu-row')].map(n => n.textContent);
  assert.match(rows[0], /^자동/, 'leaving it to the app is the first thing offered');
  assert.deepEqual(rows.slice(1, 4), ['Ava · 프리미엄', 'Samantha', 'Zarvox'], 'the good one first, the toy one last');
  assert.match(rows[rows.length - 1], /목소리 더 받기/, 'and where to get more of them');

  // Choosing one speaks a line in it: a voice cannot be told from its name.
  const before = open.speech.spoken.length;
  click([...menu.querySelectorAll('.menu-row')].find(n => n.textContent === 'Samantha'));
  await open.settle();
  assert.equal(open.storage.get('np.voice.en'), 'v-sam', 'the choice is kept for the next English paper');
  assert.equal($id('listen-voice-now').textContent, 'Samantha');
  open.speech.start();
  assert.ok(open.speech.spoken.length > before, 'and it says a line of its own');
  assert.match(open.speech.spoken[open.speech.spoken.length - 1], /read your paper/);
});

test('how loud is the reader\'s own, and the words carry it', async () => {
  const {open} = await openListening();
  const $id = id => open.document.getElementById(id);
  assert.equal($id('listen-vol-now').textContent, '최대', 'as loud as the phone goes, to begin with');
  const slider = $id('listen-vol');
  slider.value = '55';
  slider.dispatchEvent(new open.window.Event('input', {bubbles: true}));
  await open.settle();
  assert.equal(open.storage.get('np.vol'), '0.55');
  assert.equal($id('listen-vol-now').textContent, '55%');
  $id('listen-play').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(open.speech.queue[0].volume, 0.55, 'the loudness travels with the sentence');
});

test('the sentence being read is kept in the middle of the screen, every sentence', async () => {
  const {open} = await openListening();
  const body = open.document.getElementById('listen-body');
  body.clientHeight = 600;
  body.scrollTop = 0;
  const sents = [...open.document.querySelectorAll('#listen .sent')];
  sents.forEach((node, i) => { node.offsetTop = i * 400; node.getBoundingClientRect = () => ({top: i * 400 - body.scrollTop, height: 300}); });
  open.document.getElementById('listen-play').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  open.speech.start();
  await open.settle();
  // The first sentence is already above the middle, so there is nowhere to scroll to.
  assert.equal(body.scrollTop, 0);
  // Every sentence after that is brought to the middle, not merely onto the screen: the old rule
  // left it wherever it happened to land until it fell off the bottom.
  for (let i = 1; i < sents.length; i++) {
    open.speech.finish(); open.speech.start();
    await open.settle();
    const at = sents.findIndex(n => n.getAttribute('aria-current') === 'true');
    if (at !== i) break;
    const middle = body.scrollTop + 600 * 0.38;
    assert.ok(Math.abs(sents[at].offsetTop + 150 - middle) <= 2,
      `sentence ${at} sits at the middle of the screen (scrolled to ${body.scrollTop})`);
  }
  assert.ok(body.scrollTop > 0, 'the transcript followed the voice down the paper');
});

/* The listening screen as a browser would lay it out: the bar at the top, sentences of these heights under each other from
   its edge down, all told from the top of the screen, and the bar at the foot over the end of them, `foot` high. */
function laidOut(open, {head = 52, height = 700, foot = () => 235, tall}) {
  const body = on(open, 'listen-body'), sents = [...open.document.querySelectorAll('#listen .sent')], room = {height};
  Object.defineProperty(body, 'clientHeight', {configurable: true, get: () => room.height});
  body.getBoundingClientRect = () => ({top: head, height: room.height});
  on(open, 'listen-bar').getBoundingClientRect = () => ({height: foot()});
  body.scrollTop = 0;
  let down = head;
  sents.forEach((node, i) => { node.offsetTop = down; node.offsetHeight = tall[i % tall.length]; down += node.offsetHeight;
    node.getBoundingClientRect = () => ({top: node.offsetTop - body.scrollTop, height: node.offsetHeight}); });
  const now = () => sents.find(node => node.getAttribute('aria-current') === 'true');
  // What is over the edge of either bar, and how far from the edge of the one at the top it begins.
  return {body, sents, room, now, seen: () => {
    const from = now().offsetTop - head - body.scrollTop, to = from + now().offsetHeight - (room.height - foot());
    return {over: Math.max(0, -from), under: Math.max(0, to), from};
  }};
}
const SEVEN = `Introduction\n\n${Array.from({length: 7}, (_, i) => `The cells that carried operon number ${i + 1} outlived every phage they were given in the assay.`).join(' ')}`;
test('a sentence is read between the two bars: all of it where there is the room, or else from its first line', async () => {
  const {open} = await openListening({fulltext: SEVEN}), extra = on(open, 'listen-extra');
  const {body, sents, room, now, seen} = laidOut(open, {foot: () => (extra.hidden ? 235 : 560), tall: [100, 100, 440, 460, 600, 130]});
  assert.ok(sents.length >= 6, 'there is one of each');
  await press(open, '#listen-play', 5);
  for (let i = 0; i < 6; i++) {
    if (i) { open.speech.finish(); }
    open.speech.start();
    await open.settle(5);
    const tall = now().offsetHeight, {over, under, from} = seen();
    assert.equal(now(), sents[i]);
    if (tall > 465) assert.deepEqual([over, from], [0, 8], 'one that is longer than what is seen begins at the top of it');
    else assert.deepEqual([over, under], [0, 0], `one of ${tall} is all there`);
  }
  // The usual one stands where it always has: its middle a little above the middle of the screen.
  const inPlace = () => Math.abs(now().offsetTop + 65 - body.scrollTop - 700 * 0.38) <= 1;
  assert.ok(inPlace());
  // With the settings open there is less of it to see, and with the phone lying down.
  await press(open, '#listen-more', 5);
  assert.deepEqual([seen().over, seen().under], [0, 0], 'it makes way for them');
  await press(open, '#listen-more', 5);
  assert.ok(inPlace(), 'and is back in its place without them');
  room.height = 380;
  open.window.dispatchEvent(new open.window.Event('resize'));
  await open.settle(5);
  assert.deepEqual([seen().over, seen().under], [0, 0], 'turned round');
  assert.equal(on(open, 'listen-here').hidden, true, 'nobody has looked away from it');
});

test('the page goes on following the voice when one move of it comes on top of another', async () => {
  const {open} = await openListening({fulltext: SEVEN}), {body, sents, now, seen} = laidOut(open, {tall: [300]}), {setTimeout: after, clearTimeout: stop} = globalThis, glides = new Map();
  // The time a move is given, held until the test says that it is over.
  globalThis.setTimeout = (fn, ms, ...rest) => { const id = after(ms === 700 ? () => {} : fn, ms, ...rest); if (ms === 700) glides.set(id, fn); return id; };
  globalThis.clearTimeout = id => { glides.delete(id); stop(id); };
  const over = id => { const fn = glides.get(id); glides.delete(id); if (fn) fn(); };
  const next = async () => { open.speech.finish(); open.speech.start(); await open.settle(3); };
  await press(open, '#listen-play', 5);
  open.speech.start();
  await next();
  const [first] = glides.keys();
  await next();
  assert.ok(first !== undefined && body.scrollTop > 0, 'two moves, the second before the first was over');
  over(first);
  body.dispatchEvent(new open.window.Event('scroll'));          // the page, still on its way
  for (const id of [...glides.keys()]) over(id);
  await next();
  assert.equal(now(), sents[3]);
  assert.deepEqual([seen().over, seen().under], [0, 0], 'nobody has touched it, and the next sentence is followed too');
  // A finger is another matter.
  for (const id of [...glides.keys()]) over(id);
  body.scrollTop = 0;
  body.dispatchEvent(new open.window.Event('scroll'));
  assert.equal(on(open, 'listen-here').hidden, false);
  await next();
  assert.equal(now(), sents[4]);
  assert.equal(body.scrollTop, 0, 'who looks elsewhere is left there');
});

/* A transcript that lays itself out as a browser would: every sentence of it under the one before, the one being read
   taller than the others, and no further to go than there is something to see. */
function laysOut(open, {head = 52, height = 700, foot = 235, tall = 300, more = 120, under = () => 400} = {}) {
  const {document} = open, body = on(open, 'listen-body'), sents = () => [...document.querySelectorAll('#listen .sent')];
  const reading = node => node.getAttribute('aria-current') === 'true', high = node => (node.classList.contains('sent') ? tall + (reading(node) ? more : 0) : 0);
  const top = node => head + sents().slice(0, sents().indexOf(node)).reduce((sum, one) => sum + high(one), 0), sent = [];
  const lay = node => Object.defineProperties(node, {offsetHeight: {configurable: true, get: () => high(node)}, offsetTop: {configurable: true, get: () => top(node)},
    getBoundingClientRect: {configurable: true, writable: true, value: () => ({top: top(node) - body.scrollTop, height: high(node)})}});
  const make = document.createElement;
  document.createElement = function (...how) { return lay(make.apply(this, how)); };
  sents().forEach(lay);
  let at = 0;
  const end = () => Math.max(0, sents().reduce((sum, one) => sum + high(one), 0) + under() - height);
  Object.defineProperties(body, {getBoundingClientRect: {configurable: true, value: () => ({top: head, height})}, clientHeight: {configurable: true, get: () => height},
    scrollTop: {configurable: true, get: () => Math.min(at, end()), set: to => { at = Math.max(0, Math.min(to, end())); }}});
  on(open, 'listen-bar').getBoundingClientRect = () => ({height: foot});
  Object.defineProperty(on(open, 'listen-bar'), 'offsetHeight', {configurable: true, get: () => foot});
  const now = () => sents().find(reading), scrolled = () => { at = body.scrollTop; body.dispatchEvent(new open.window.Event('scroll')); };
  body.scrollTo = ({top: to, behavior}) => { sent.push({from: body.scrollTop, to, behavior}); body.scrollTop = to; Promise.resolve().then(scrolled); };
  return {body, sents, now, sent, scrolled, at: () => sents().indexOf(now()), from: node => node.offsetTop - head - body.scrollTop,
          inPlace: () => Math.abs(now().offsetTop + now().offsetHeight / 2 - body.scrollTop - Math.max(height * 0.38, head + (tall + more) / 2)) <= 9 || body.scrollTop === end() || body.scrollTop === 0};
}
test('a paper that is opened again is at the sentence that was being read, at its beginning, in its middle and at its end', async () => {
  const {open} = await openListening({fulltext: SEVEN}), page = laysOut(open), {body} = page, last = page.sents().length - 1, real = Date.now;
  const again = async () => {
    await press(open, '#listen-back', 5);
    open.document.querySelector('#detail .listen-start').dispatchEvent(new open.window.Event('click'));
    assert.equal(page.sents().length, 0, 'the words are on their way');
    page.scrolled();                           // a page with nothing on it has gone to its top, and the browser says so
    page.sent.length = 0;
    await open.settle();
  };
  assert.equal(last, 6);
  try {
    for (const n of [0, 3, last]) {
      await press(open, '#listen-play', 5);
      const seek = on(open, 'listen-seek');
      seek.value = String(n);
      seek.dispatchEvent(new open.window.Event('change'));
      await open.settle(5);
      assert.equal(page.at(), n);
      const place = page.from(page.now());
      assert.ok(place >= 0 && place + 420 <= 465 && page.inPlace(), `the ${n}th is in its place: ${place}`);
      await again();
      assert.equal(page.at(), n, 'the same one again');
      assert.equal(page.from(page.now()), place, 'where it stood');
      assert.ok(page.sent.every(one => one.behavior === 'auto'), 'at once, and not after a ride through the paper');
      assert.equal(on(open, 'listen-here').hidden, true);
    }
    // A hand on it is another matter: the way back is offered, and for six seconds nobody is taken there.
    body.scrollTop = 0;
    page.scrolled();
    assert.equal(on(open, 'listen-here').hidden, false, 'the way back');
    await press(open, '#listen-prev', 5);
    assert.deepEqual([page.at(), body.scrollTop], [last - 1, 0], 'left where they look');
    Date.now = () => real() + 6100;
    await press(open, '#listen-prev', 5);
    assert.equal(page.at(), last - 2);
    assert.ok(body.scrollTop > 0 && page.inPlace(), 'and then the voice is followed again');
    // What was looked for in it before it was closed is not looked for any more.
    body.scrollTop = 0;
    page.scrolled();
    await again();
    assert.ok(page.at() === last - 2 && body.scrollTop > 0 && page.inPlace(), 'it opens at the sentence that was being read');
  } finally { Date.now = real; }
});

test('a long paper is opened again at the sentence itself, and not at the nearest hundredth of it', async () => {
  const fulltext = `Introduction\n\n${Array.from({length: 300}, (_, i) => `Case number ${i + 1} outlived every phage that it was given in the assay.`).join(' ')}`;
  const sents = open => [...open.document.querySelectorAll('#listen .sent')], at = open => sents(open).findIndex(node => node.getAttribute('aria-current') === 'true');
  const {open} = await openListening({fulltext}), last = sents(open).length - 1, seek = on(open, 'listen-seek');
  assert.ok(last >= 299);
  for (const n of [2, 137, last - 1]) {
    seek.value = String(n);
    seek.dispatchEvent(new open.window.Event('change'));
    await open.settle(5);
    await press(open, '#listen-back', 5);
    await press(open, '#detail .listen-start', 25);
    assert.equal(at(open), n);
  }
  // Counted among others than these, it is as far in as it was among those.
  const {open: other} = await openListening({fulltext, stored: {'np.at.AAA': '200', 'np.pct.AAA': '20'}});
  assert.equal(at(other), Math.round(last * .2));
});

test('a long way through a paper is the app’s own for all of the time that it takes, until a hand takes the page away', async () => {
  const {open} = await openListening({fulltext: SEVEN}), page = laysOut(open), {body} = page, {setTimeout: after, clearTimeout: stop} = globalThis, waits = new Map();
  let count = 0;
  globalThis.setTimeout = (fn, ms, ...rest) => { if (ms !== 700) return after(fn, ms, ...rest); waits.set(--count, fn); return count; };
  globalThis.clearTimeout = id => { if (!waits.delete(id)) stop(id); };
  const passed = () => { for (const [id, fn] of [...waits]) { waits.delete(id); fn(); } };
  try {
    await press(open, '#listen-play', 5);
    const {scrollTo: jump} = body;
    body.scrollTo = ({top}) => { body.goes = top; };          // a glide: it is on its way, and has not arrived
    await press(open, '#listen-sections button', 5);
    const seek = on(open, 'listen-seek');
    seek.value = '6';
    seek.dispatchEvent(new open.window.Event('change'));
    await open.settle(5);
    const goal = body.goes, [first] = waits.keys();
    assert.ok(goal > 1200);
    for (const part of [.2, .5, .8, 1]) {
      body.scrollTop = goal * part;
      page.scrolled();
      assert.equal(on(open, 'listen-here').hidden, true, 'nobody has looked away');
    }
    assert.ok(!waits.has(first) && waits.size === 1, 'the time it is given begins again with every step of it');
    passed();
    body.scrollTo = jump;
    await press(open, '#listen-prev', 5);
    assert.ok(page.at() === 5 && page.inPlace() && body.scrollTop < goal, 'and the next one is followed');
    // Straight after that, while the page is still the app's, it is pushed: by a line, which is nothing, and by all of it.
    body.scrollTop -= 40;
    page.scrolled();
    await press(open, '#listen-prev', 5);
    assert.ok(page.at() === 4 && page.inPlace(), 'followed still');
    body.scrollTop = 0;
    page.scrolled();
    assert.equal(on(open, 'listen-here').hidden, false, 'somebody is looking for something');
    await press(open, '#listen-prev', 5);
    assert.deepEqual([page.at(), body.scrollTop], [3, 0], 'and is left to it');
  } finally { Object.assign(globalThis, {setTimeout: after, clearTimeout: stop}); }
});

test('the next sentence sets out from where it was seen, though the one over it is set smaller', async () => {
  const {open} = await openListening({fulltext: SEVEN}), page = laysOut(open);
  await press(open, '#listen-play', 5);
  open.speech.start();
  await open.settle(5);
  const onward = async () => { open.speech.finish(); open.speech.start(); await open.settle(5); };
  await onward();                              // there is nothing over the top of a page to come down from
  for (let i = 2; i < 5; i++) {
    const next = page.sents()[i], seen = page.from(next);
    page.sent.length = 0;
    await onward();
    assert.equal(page.now(), next);
    const [{from, to, behavior}] = page.sent;
    assert.equal(next.offsetTop - 52 - from, seen, 'it has not moved yet');
    assert.ok(to !== from && behavior === 'smooth', 'and glides from there to its place');
    assert.ok(page.inPlace());
  }
});

test('the way back to the voice goes all of the way from the very end of a paper too, and so does the app by itself', async () => {
  const {open} = await openListening({fulltext: SEVEN}), here = on(open, 'listen-here'), height = 700, foot = 235, real = Date.now;
  // By app.css: what the button takes of the page while it is offered, and what is kept free under the last sentence.
  const [over, , below = over] = styled(here, 'margin').split(' ').map(one => parseFloat(one)), high = parseFloat(styled(here, 'height'));
  const win = windowsOf(open)({wide: 390, high: 844}), under = () => win.px(body, win.last(body, '--room')) + (here.hidden ? 0 : over + high + below);
  const page = laysOut(open, {height, foot, more: 0, under: () => under()}), {body} = page;
  open.window.dispatchEvent(new open.window.Event('resize'));          // the app sees how high the two are, and tells the page
  // A page that is shorter all at once than where it has got to is pulled back to its end, and has then given up where it was going.
  let goes = null;
  body.scrollTo = ({top}) => { goes = {top, from: body.scrollTop}; };
  const ride = () => { if (goes && body.scrollTop === goes.from) body.scrollTop = goes.top; goes = null; page.scrolled(); };
  const toTheEnd = () => { for (let i = 0; i < 2; i++) { body.scrollTop = Infinity; page.scrolled(); } };
  const seek = on(open, 'listen-seek');
  seek.value = '2';
  seek.dispatchEvent(new open.window.Event('change'));
  await open.settle(5);
  ride();
  const place = body.scrollTop;
  assert.ok(page.at() === 2 && place > 0);
  toTheEnd();
  assert.equal(here.hidden, false, 'the way back is offered');
  const last = page.sents().at(-1);
  assert.ok(page.from(last) + last.offsetHeight <= height - foot - 6 - high, 'under the last sentence, and not on it');
  await press(open, '#listen-here', 5);
  ride();
  assert.deepEqual([body.scrollTop, here.hidden], [place, true], 'to the sentence that is being read');
  try {
    toTheEnd();
    assert.equal(here.hidden, false);
    Date.now = () => real() + 6100;
    await press(open, '#listen-next', 5);
    ride();
    assert.deepEqual([page.at(), body.scrollTop, here.hidden], [3, place + 300, true], 'left alone, the voice is followed from there as well');
  } finally { Date.now = real; }
  // At the end of the words or in the middle of them, it stands in the same place.
  assert.deepEqual([height - high - win.px(here, win.last(here, 'top'), height), win.px(here, win.last(here, 'bottom'), height)], [foot + 6, foot + 6], 'just over the bar');
});

test('운전 모드: the page is one sentence and one pause button', async () => {
  const {open} = await openListening();
  const $id = id => open.document.getElementById(id);
  const click = node => node.dispatchEvent(new open.window.Event('click', {bubbles: true}));
  assert.equal($id('listen').classList.contains('driving'), false);
  click($id('listen-drive'));
  await open.settle();
  assert.equal($id('listen').classList.contains('driving'), true);
  assert.equal($id('listen-drive').getAttribute('aria-pressed'), 'true');
  assert.equal(open.storage.get('np.drive'), '1');
  assert.equal(open.storage.get('np.chain'), '1', 'and a car is never left in silence at the end of a paper');

  // The whole page is the pause button: nobody aims at a sentence at seventy.
  click($id('listen-play'));
  await open.settle();
  open.speech.start();
  await open.settle();
  assert.equal($id('listen-play').getAttribute('aria-label'), '일시정지');
  click($id('listen-body'));
  await open.settle();
  assert.equal($id('listen-play').getAttribute('aria-label'), '재생', 'a tap anywhere stops it');
  const sents = [...open.document.querySelectorAll('#listen .sent')];
  const at = sents.findIndex(n => n.getAttribute('aria-current') === 'true');
  click(sents[sents.length - 1]);
  await open.settle();
  assert.equal(sents.findIndex(n => n.getAttribute('aria-current') === 'true'), at, 'and a tap on a sentence does not jump the reading');

  // It is a mode the phone stays in, and one tap leaves it.
  click($id('listen-drive'));
  assert.equal($id('listen').classList.contains('driving'), false);
  assert.equal(open.storage.get('np.drive'), '0');
});

test('one paper after another, so a drive is not a paper and then silence', async () => {
  const {open} = await openListening();
  const $id = id => open.document.getElementById(id);
  const click = node => node.dispatchEvent(new open.window.Event('click', {bubbles: true}));
  const on = [...$id('listen-chain').querySelectorAll('button')].find(b => b.textContent === '이어서 계속');
  assert.ok(on, 'what happens at the end of a paper is a choice on the listening screen');
  click(on);
  assert.equal(open.storage.get('np.chain'), '1');

  const sents = [...open.document.querySelectorAll('#listen .sent')];
  click(sents[sents.length - 1]);            // the last sentence of the paper
  await open.settle();
  open.speech.start();
  await open.settle();
  open.speech.finish();
  await open.settle(40);
  assert.match($id('listen-title').textContent, /PET depolymerase/, 'the next paper in the library begins');
  assert.equal(open.storage.get('np.lastkind'), 'listen');
  // It begins at ITS beginning, not wherever the paper before it got to.
  assert.equal(open.storage.get('np.at.AAA'), String(sents.length - 1), 'the paper that ended is remembered where it ended');
  assert.equal(open.storage.get('np.at.BBB'), '0', 'and the one that follows begins at its own beginning');
  // Driving, the screen is not where you find out what started: the paper says its own name first.
  open.speech.start();
  await open.settle();
  assert.match(open.speech.spoken[open.speech.spoken.length - 1], /^다음 논문\. PET depolymerase landscape\. Introduction/);
  open.speech.finish(); open.speech.start();
  await open.settle();
  assert.ok(!/다음 논문/.test(open.speech.spoken[open.speech.spoken.length - 1]), 'and only once');
});

test('이어서 계속: 다음 논문에 읽을 본문이 없으면 멈춘다 — 앞 논문을 다시 읽지 않고', async () => {
  /* The paper that ended was still loaded in the player. Opening one with nothing to read left
     it there, and "the next paper" read the last one over again, under the new one's name. */
  const {open} = await openListening({children: key => key === 'AAA' ? PDF_CHILD : []});
  const $id = id => open.document.getElementById(id);
  const click = node => node.dispatchEvent(new open.window.Event('click', {bubbles: true}));
  click([...$id('listen-chain').querySelectorAll('button')].find(b => b.textContent === '이어서 계속'));
  const sents = [...open.document.querySelectorAll('#listen .sent')];
  click(sents[sents.length - 1]);
  await open.settle();
  open.speech.start();
  await open.settle();
  const heard = open.speech.spoken.length;
  open.speech.finish();                        // the paper ends and the next one is opened
  await open.settle(40);
  assert.match($id('listen-title').textContent, /PET depolymerase/, 'the next paper was opened');
  assert.match($id('listen-body').textContent, /읽을 본문이 없습니다/, 'and says it has nothing to read');
  assert.equal(open.speech.queue.length, 0, 'nothing is being spoken');
  assert.equal(open.speech.spoken.length, heard, 'the paper that ended was not read again');
  assert.equal($id('listen-bar').hidden, true, 'and there is no player over a paper there is none for');
});

test('the paper after this one is fetched before it is wanted, so a tunnel does not end the drive', async () => {
  const {open, server} = await openListening();
  const $id = id => open.document.getElementById(id);
  const click = node => node.dispatchEvent(new open.window.Event('click', {bubbles: true}));
  click([...$id('listen-chain').querySelectorAll('button')].find(b => b.textContent === '이어서 계속'));
  const asked = () => server.sent.filter(r => /\/items\/BBB\/children/.test(r.path)).length;
  assert.equal(asked(), 0, 'nothing is fetched for a paper nobody has got to yet');
  const sents = [...open.document.querySelectorAll('#listen .sent')];
  click(sents[0]);
  await open.settle();
  assert.equal(asked(), 0, 'nor at the top of the one being read');
  click(sents[sents.length - 1]);        // most of the way through
  await open.settle(20);
  assert.equal(asked(), 1, 'the next paper is got ready while this one is still being read');
  click(sents[Math.max(0, sents.length - 2)]);
  await open.settle(20);
  assert.equal(asked(), 1, 'and only once');
});

test('the car\'s own buttons are given the player while driving', async () => {
  const handlers = {};
  const nav = {mediaSession: {setActionHandler: (name, fn) => { handlers[name] = fn; }, metadata: null, playbackState: ''}};
  const {open} = await openListening({nav});
  const $id = id => open.document.getElementById(id);
  $id('listen-drive').dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle();
  assert.deepEqual(Object.keys(handlers).sort(),
    ['nexttrack', 'pause', 'play', 'previoustrack', 'seekbackward', 'seekforward'].sort(),
    'the steering wheel and the lock screen can work the player');
  handlers.play();
  await open.settle();
  open.speech.start();
  await open.settle();
  assert.equal($id('listen-play').getAttribute('aria-label'), '일시정지', 'a button on the wheel starts it');
  handlers.nexttrack();
  await open.settle();
  assert.equal(nav.mediaSession.playbackState, 'playing', 'and the car is told what is happening');
  assert.match(nav.mediaSession.metadata.title, /Retron Septu/, 'with the paper on the dashboard');
  handlers.pause();
  await open.settle();
  assert.equal($id('listen-play').getAttribute('aria-label'), '재생');
});

test('the text Zotero indexed is asked for once and then kept on the phone', async () => {
  const {open, server} = await openListening();
  open.document.getElementById('listen-back').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  [...open.document.querySelectorAll('#detail .listen-start')][0].dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(server.sent.filter(r => /\/fulltext$/.test(r.path)).length, 1, 'the second time it comes from the phone');
});

test('captions are added to the reading when asked for', async () => {
  const {open} = await openListening();
  const captions = [...open.document.querySelectorAll('#listen-what button')].find(b => b.textContent === '캡션까지');
  captions.dispatchEvent(new open.window.Event('click'));
  await open.settle();
  const lines = [...open.document.querySelectorAll('#listen .sent')].map(n => n.textContent);
  assert.ok(lines.some(l => /coloured by cluster/.test(l)));
});

test('a PDF Zotero has not indexed says what to do instead of failing silently', async () => {
  const {open} = await openListening({fulltext: null});
  const said = open.document.getElementById('listen-body').textContent;
  assert.match(said, /색인/);
  assert.equal(open.document.getElementById('listen-bar').hidden, true, 'no player is offered');
});

test('a paper Zotero has not indexed is read from its abstract instead of saying nothing', async () => {
  const withAbstract = ITEMS.map(item => item.key === 'AAA'
    ? {...item, data: {...item.data, abstractNote: 'Retrons are bacterial defence systems that abort infection. '.repeat(4)}}
    : item);
  const {open} = await openListening({items: withAbstract, fulltext: null});
  const lines = [...open.document.querySelectorAll('#listen .sent')].map(n => n.textContent);
  assert.ok(lines.length, 'there is something to read');
  assert.ok(lines.some(l => /Retrons are bacterial defence/.test(l)), 'the abstract is what is read');
  assert.match(open.document.getElementById('toast').textContent, /초록/, 'and it says that is what this is');
});

test('a paper with neither body nor abstract still says what to do', async () => {
  const {open} = await openListening({fulltext: null});
  assert.match(open.document.getElementById('listen').textContent, /색인하지 않았습니다/);
});

test('a paper with no PDF says so', async () => {
  const {open} = await openListening({children: []});
  assert.match(open.document.getElementById('listen-body').textContent, /PDF 첨부가 없습니다/);
});

test('one pasted string fills both boxes, whether it is the key alone or number and key', async () => {
  const open = await boot({stored: {}});
  await open.settle();
  const user = open.document.getElementById('setup-user'), key = open.document.getElementById('setup-key');
  key.value = '90000001:' + 'k'.repeat(24);
  key.dispatchEvent(new open.window.Event('paste'));
  await new Promise(r => setTimeout(r, 10));
  assert.equal(user.value, '90000001', 'the number went to its own box');
  assert.equal(key.value, 'k'.repeat(24), 'and the key to its own');
});

test('the manifest does not fix where the icon opens, so the keys in the address survive', () => {
  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.equal('start_url' in manifest, false, 'iOS would open the icon there and drop the address');
  assert.match(read('app.js'), /link\[rel="manifest"\]'\)\?\.remove/, 'and the link goes before the icon is added');
});

test('a long paper can be jumped about in by part, and the place shows on the slider', async () => {
  const {open} = await openListening();
  const section = open.document.getElementById('listen-section');
  const names = [...section.querySelectorAll('option')].map(o => o.textContent);
  assert.ok(names.includes('Introduction'), `the parts are offered (${names.join(', ')})`);

  const target = [...section.querySelectorAll('option')].find(o => o.textContent === 'Introduction');
  for (const option of section.querySelectorAll('option')) option.selected = option === target;
  section.dispatchEvent(new open.window.Event('change'));
  await open.settle();
  const seek = open.document.getElementById('listen-seek');
  assert.equal(seek.value, target.value, 'the slider followed');
  assert.ok(Number(seek.max) >= 1, 'and knows how long the paper is');

  // Dragging the slider moves the reading.
  seek.value = String(Number(seek.max));
  seek.dispatchEvent(new open.window.Event('change'));
  await open.settle();
  const marked = open.document.querySelector('#listen .sent[aria-current="true"]');
  assert.ok(marked, 'a sentence is marked');
  assert.equal(marked, open.document.querySelectorAll('#listen .sent')[Number(seek.max)]);
});

test('a held sentence offers the two things that are not starting the voice there', async () => {
  const {open} = await openListening();
  const sent = open.document.querySelectorAll('#listen .sent')[0];
  const event = new open.window.Event('touchstart', {bubbles: true});
  event.touches = [{clientX: 40, clientY: 200}];
  sent.dispatchEvent(event);
  await new Promise(r => setTimeout(r, 560));
  const rows = [...open.document.querySelectorAll('.menu.float .menu-row')].map(r => r.textContent.trim());
  assert.deepEqual(rows, ['문장 복사', '메모에 저장', '여기서부터 듣기', '1쪽 보기'],
    'copy it, save it as a note, read from it, or go to the page it is on');

  // Copying takes the sentence as the voice says it, not as the screen has broken it up.
  let copied = '';
  globalThis.navigator = {userAgent: 'test', clipboard: {writeText: async text => { copied = text; }}};
  [...open.document.querySelectorAll('.menu.float .menu-row')][0].dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.match(copied, /Microbial decomposers/);
  globalThis.navigator = {userAgent: 'test'};

  // And the tap that ended the hold does not also start the voice there.
  sent.dispatchEvent(event);
  await new Promise(r => setTimeout(r, 560));
  open.document.querySelector('.menu.float .menu-row').dispatchEvent(new open.window.Event('click'));
  sent.dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle(6);
  assert.equal(open.speech.queue.length, 0, 'nothing was spoken by the tap that let go');
});

test('how big the words are is the reader\'s own choice, and it is kept', async () => {
  const {open} = await openListening();
  open.document.getElementById('listen-more').dispatchEvent(new open.window.Event('click'));
  const track = open.document.getElementById('listen-size');
  const buttons = [...track.querySelectorAll('button')];
  assert.deepEqual(buttons.map(b => b.textContent), ['작게', '보통', '크게', '더 크게']);
  assert.equal(buttons[1].getAttribute('aria-pressed'), 'true', '보통 to begin with');

  buttons[2].dispatchEvent(new open.window.Event('click'));
  assert.equal(open.storage.get('np.read'), '1.15', 'the choice is kept');
  assert.equal(open.document.documentElement.style.getPropertyValue('--read'), '1.15',
    'and the words it applies to are told');
  assert.equal(buttons[2].getAttribute('aria-pressed'), 'true');
  assert.equal(buttons[1].getAttribute('aria-pressed'), 'false');

  // It is only the reading that grows: the chrome is not what anyone is reading.
  const css = read('app.css');
  assert.match(css, /\.transcript \.sent \{[^}]*font-size:calc\(16px \* var\(--read\)\)/);
  assert.match(css, /\.note \{[^}]*font-size:calc\(14px \* var\(--read\)\)/);
  assert.ok(!/\.row h2 \{[^}]*var\(--read\)/.test(css), 'a row of the library is chrome, not reading');

  // Next time the app opens, that is the size it opens at.
  const again = await boot({stored: {'np.user': '90000001', 'np.key': 'k'.repeat(24), 'np.read': '1.32'}});
  await again.settle();
  assert.equal(again.document.documentElement.style.getPropertyValue('--read'), '1.32');
  // Something nonsensical in the store is not allowed to shrink the app to nothing.
  const odd = await boot({stored: {'np.user': '90000001', 'np.key': 'k'.repeat(24), 'np.read': '0'}});
  await odd.settle();
  assert.equal(odd.document.documentElement.style.getPropertyValue('--read'), '1');
});

test('the player says where in the paper on one side and how much is left on the other', async () => {
  const {open} = await openListening();
  open.document.getElementById('listen-play').dispatchEvent(new open.window.Event('click'));
  open.speech.start();
  await open.settle();
  const where = open.document.getElementById('listen-where');
  const left = open.document.getElementById('listen-left');
  assert.match(where.textContent, /^1 \/ \d+/, 'which sentence of how many');
  assert.match(where.textContent, /1쪽/, 'and what page it is on');
  assert.match(left.textContent, /^남은 \d+분$/, 'how long is left, at the other end');
  // The slider is above them, as it is in a player, not below.
  const bar = open.document.getElementById('listen-bar');
  const order = [...bar.children].map(node => node.id || node.className);
  assert.ok(order.indexOf('listen-seek') < order.findIndex(name => /player-meta/.test(name)),
    'the slider is above the two ends it belongs to');

  // A sleep timer takes over the right-hand end, because that is the number that now matters.
  const sleep = open.document.getElementById('listen-sleep');
  for (const option of sleep.querySelectorAll('option')) option.selected = option.value === '20';
  // linkedom's <select>.value is a getter that does not follow option.selected.
  Object.defineProperty(sleep, 'value', {value: '20', configurable: true});
  sleep.dispatchEvent(new open.window.Event('change'));
  await open.settle();
  assert.match(open.document.getElementById('toast').textContent, /20분 뒤에 멈춥니다/);
  open.speech.finish(); open.speech.start();
  await open.settle();
  assert.match(left.textContent, /^잠들기 \d+분$/, 'the sleep timer is what is counting down now');
});

test('the sleep timer stops the reading, and says so', async () => {
  const {open} = await openListening();
  const play = open.document.getElementById('listen-play');
  play.dispatchEvent(new open.window.Event('click'));
  open.speech.start();
  await open.settle();

  const sleep = open.document.getElementById('listen-sleep');
  for (const option of sleep.querySelectorAll('option')) option.selected = option.value === 'section';
  sleep.dispatchEvent(new open.window.Event('change'));
  await open.settle();
  assert.match(open.document.getElementById('toast').textContent, /멈춥니다/);

  // Reading on into the next part is where it stops.
  const sentences = open.document.querySelectorAll('#listen .sent');
  for (let i = 0; i < sentences.length + 2; i++) { open.speech.step(); }
  await open.settle();
  assert.notEqual(open.document.getElementById('listen-play').getAttribute('aria-label'), '일시정지',
    'it is no longer playing');
});

test('tapping a sentence reads from there', async () => {
  const {open} = await openListening();
  const sentences = [...open.document.querySelectorAll('#listen .sent')];
  assert.ok(sentences.length > 1);
  const third = sentences[Math.min(2, sentences.length - 1)];
  third.dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle();
  open.speech.start();
  assert.equal(open.speech.spoken[0], third.textContent.replace(/^/, ''), 'it started at the sentence tapped');
  assert.equal(open.document.querySelector('#listen .sent[aria-current="true"]'), third);
});

test('the card above the library does one thing at a time, never two', async () => {
  const base = fakeServer();
  let refuse = false;
  const server = {sent: base.sent, fetchImpl: async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    if (refuse && url.pathname.endsWith('/items') && (init.method || 'GET') === 'GET') return new Response('', {status: 403});
    return base.fetchImpl(input, init);
  }};
  const open = await boot({server});
  await open.settle();
  // First it offers to carry the keys to the home screen.
  assert.match(open.document.getElementById('pair').textContent, /홈 화면에 추가/);

  // Then the key is refused, and the same card says that instead.
  refuse = true;
  open.document.getElementById('btn-sync').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.match(open.document.getElementById('pair').textContent, /거부했습니다/);

  // Pressing it opens the settings and does NOT also put the keys in the address.
  open.document.getElementById('pair-go').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(open.document.getElementById('settings').hidden, false);
  assert.ok(!String(open.location.hash || '').includes('k='), 'the keys did not go into the address as well');
});

test('a key Zotero refuses is said once, where it can be put right', async () => {
  const base = fakeServer();
  const server = {sent: base.sent, fetchImpl: async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    if (url.pathname.endsWith('/items') && (init.method || 'GET') === 'GET') return new Response('', {status: 403});
    return base.fetchImpl(input, init);
  }};
  const open = await boot({server});
  await open.settle();
  const card = open.document.getElementById('pair');
  assert.equal(card.hidden, false, 'the trouble is on screen');
  assert.match(card.textContent, /거부|Allow library access/);
  open.document.getElementById('pair-go').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(open.document.getElementById('settings').hidden, false, 'and it leads to where the key goes');
});

test('what is under a sheet is out of reach while it is open, and comes back after', async () => {
  const open = await boot();
  await open.settle();
  const main = open.document.getElementById('main');
  assert.equal(main.hasAttribute('inert'), false);
  open.document.getElementById('btn-collections').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(main.hasAttribute('inert'), true, 'the library is out of reach');
  assert.equal(open.document.getElementById('collections').getAttribute('aria-modal'), 'true');

  open.document.getElementById('btn-settings').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(open.document.getElementById('collections').hasAttribute('inert'), true,
    'and so is the sheet underneath the new one');

  open.window.history.back();
  await open.settle();
  assert.equal(open.document.getElementById('collections').hasAttribute('inert'), false, 'it comes back');
  open.window.history.back();
  await open.settle();
  assert.equal(main.hasAttribute('inert'), false, 'and so does the library');
});

/* ---- the PDF itself ---- */
/* Almost every file in this library is a linked file: Zotero knows only its path, and the bytes
   sit in a Dropbox folder. These check that the phone asks the right service for them. pdf.js is
   not loaded in the fake phone, so what is asserted stops at the bytes arriving. */
const LINKED_CHILD = [{key: 'PDF1', version: 3, data: {key: 'PDF1', itemType: 'attachment', linkMode: 'linked_file',
  contentType: 'application/pdf', filename: 'seo.pdf', path: 'attachments:Defense system/seo.pdf'}}];
const MARKED = [...LINKED_CHILD,
  {key: 'M1', version: 4, data: {key: 'M1', itemType: 'annotation', annotationType: 'highlight',
    annotationColor: '#ffd400', annotationText: 'the enzyme degrades PET', annotationSortIndex: '00002|000100|00050',
    annotationPosition: JSON.stringify({pageIndex: 2, rects: [[60, 700, 300, 740]]})}},
  {key: 'M2', version: 5, data: {key: 'M2', itemType: 'annotation', annotationType: 'highlight',
    annotationColor: '#5fb236', annotationText: 'first thing said', annotationSortIndex: '00000|000100|00050',
    annotationPosition: JSON.stringify({pageIndex: 0, rects: [[60, 100, 300, 140]]})}}];
const STORED_CHILD = [{key: 'PDF2', version: 3, data: {key: 'PDF2', itemType: 'attachment', linkMode: 'imported_file',
  contentType: 'application/pdf', filename: 'seo.pdf'}}];
const DROPBOX_ON = {'np.db.app': 'APPKEY', 'np.db.refresh': 'RT', 'np.db.base': '/0.Personal folder/0. Zotero'};

/* Dropbox, answering the two calls the app makes of it. */
function fakeDropbox() {
  const asked = [];
  const handle = async (url, init = {}) => {
    asked.push({url, arg: init.headers && init.headers['Dropbox-API-Arg'], body: init.body});
    if (/oauth2\/token/.test(url)) return new Response(JSON.stringify({access_token: 'AT', expires_in: 14400}), {status: 200});
    if (/files\/download/.test(url)) return new Response(new Uint8Array(4096).fill(1), {status: 200});
    return new Response('{}', {status: 200});
  };
  return {handle, asked, get paths() { return asked.filter(a => a.arg).map(a => JSON.parse(a.arg).path); }};
}

async function openPdf({children = LINKED_CHILD, stored = {}, dropbox = fakeDropbox()} = {}) {
  const zotero = fakeServer({children, fulltext: FULLTEXT});
  // One fetch for both: Zotero's own host and Dropbox's.
  const server = {sent: zotero.sent, fetchImpl: async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    return /dropboxapi\.com|dropbox\.com/.test(url) ? dropbox.handle(url, init) : zotero.fetchImpl(input, init);
  }};
  const open = await boot({server, stored: {'np.user': '90000001', 'np.key': 'k'.repeat(24), ...stored}});
  await open.settle();
  open.document.querySelectorAll('#list .row')[0].dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle();
  const start = open.document.querySelector('#detail .paper-start');
  assert.ok(start, 'the paper offers its PDF');
  start.dispatchEvent(new open.window.Event('click'));
  await open.settle();
  return {open, zotero, dropbox};
}

test('a paper offers its PDF, and a linked file is fetched from Dropbox by the path the library points at', async () => {
  const {open, dropbox} = await openPdf({stored: DROPBOX_ON});
  assert.equal(open.document.getElementById('paper').hidden, false, 'the PDF screen is open');
  assert.deepEqual(dropbox.paths, ['/0.Personal folder/0. Zotero/Defense system/seo.pdf']);
  assert.ok(dropbox.asked.some(a => /oauth2\/token/.test(a.url)), 'a fresh token was fetched first');
});

test('a paper opened in the dark opens dark, until the reader says otherwise', async () => {
  const {open} = await openPdf({stored: DROPBOX_ON});
  const {nightWanted} = await import(new URL(`../app.js?boot=${boots}`, here));
  // Nothing said: the page follows the phone.
  assert.equal(nightWanted(null, true), true, 'a dark phone opens a dark page');
  assert.equal(nightWanted(null, false), false);
  // Said once, and that is what it does, whatever the phone is doing.
  assert.equal(nightWanted('off', true), false, 'turned off, it stays off in the dark');
  assert.equal(nightWanted('on', false), true, 'and on, it stays on in the light');

  // The button says which way it is, and turning it over is remembered.
  const view = open.document.getElementById('paper-view');
  const button = open.document.getElementById('paper-night');
  assert.equal(view.classList.contains('night'), false, 'this fake phone is a light one');
  assert.equal(button.getAttribute('aria-pressed'), 'false');
  button.dispatchEvent(new open.window.Event('click'));
  assert.equal(view.classList.contains('night'), true);
  assert.equal(button.getAttribute('aria-pressed'), 'true');
  assert.equal(open.storage.get('np.pdf.night'), 'on', 'and the choice is kept');
  button.dispatchEvent(new open.window.Event('click'));
  assert.equal(open.storage.get('np.pdf.night'), 'off', 'turning it back off is a choice too');
});

test('a tap gives the whole screen to the paper, and a double tap is still a zoom', async () => {
  const {open} = await openPdf({stored: DROPBOX_ON});
  const paper = open.document.getElementById('paper');
  const view = open.document.getElementById('paper-view');
  const tap = () => view.dispatchEvent(new open.window.Event('click'));
  assert.equal(paper.classList.contains('bare'), false, 'the bar is there to begin with');
  // A fake phone never gets as far as rendering a page, so the bar is told what it would say.
  open.document.getElementById('paper-count').textContent = '3 / 12';

  // One tap, after the moment it waits to see whether a second is coming.
  tap();
  await new Promise(r => setTimeout(r, 340));
  assert.equal(paper.classList.contains('bare'), true, 'the bar folded away');
  const now = open.document.getElementById('paper-now');
  assert.equal(now.hidden, false, 'and the page number stands in for it');
  assert.equal(now.textContent, '3 / 12', 'saying what the bar was saying');
  tap();
  await new Promise(r => setTimeout(r, 340));
  assert.equal(paper.classList.contains('bare'), false, 'another brings it back');

  // Two taps in quick succession are pdf.js zooming, and must not also fold the bar.
  tap(); tap();
  await new Promise(r => setTimeout(r, 340));
  assert.equal(paper.classList.contains('bare'), false, 'a double tap left the bar alone');

  // Leaving puts it back, so the next paper does not open with no bar.
  tap();
  await new Promise(r => setTimeout(r, 340));
  assert.equal(paper.classList.contains('bare'), true);
  open.document.getElementById('paper-back').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(paper.classList.contains('bare'), false, 'and the bar is back for the next one');
});

test('a file Zotero itself stores is fetched from Zotero, not from Dropbox', async () => {
  const {zotero, dropbox} = await openPdf({children: STORED_CHILD, stored: DROPBOX_ON});
  assert.ok(zotero.sent.some(r => r.path === '/users/90000001/items/PDF2/file'), 'the bytes came from Zotero');
  assert.equal(dropbox.paths.length, 0, 'Dropbox was not troubled');
});

test('the same PDF is fetched once and then read off this phone', async () => {
  const {open, dropbox} = await openPdf({stored: DROPBOX_ON});
  assert.equal(dropbox.paths.length, 1);
  open.document.getElementById('paper-back').dispatchEvent(new open.window.Event('click'));
  open.document.querySelector('#detail .paper-start').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(dropbox.paths.length, 1, 'the second opening needed no signal');
});

test('with no Dropbox connected the PDF screen says why and offers to connect it', async () => {
  const {open, dropbox} = await openPdf();
  assert.equal(dropbox.paths.length, 0, 'nothing was asked of Dropbox');
  const message = open.document.getElementById('paper-msg');
  assert.equal(message.hidden, false);
  assert.match(message.textContent, /Dropbox/);
  const connect = [...message.querySelectorAll('button')].find(b => /Dropbox/.test(b.textContent));
  assert.ok(connect, 'there is a way to connect it');
  connect.dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(open.document.getElementById('settings').hidden, false, 'it leads to the settings');
  assert.match(open.document.getElementById('settings-body').textContent, /Redirect URIs|앱 키/);
});

test('a paper whose file is out of reach can still be listened to and searched', async () => {
  const {open} = await openPdf();   // no Dropbox: the PDF cannot be fetched
  assert.equal(open.document.getElementById('paper-msg').hidden, false, 'it says the PDF did not open');
  assert.equal(open.document.getElementById('paper-bar').hidden, false, 'but the voice is there anyway');

  open.document.getElementById('paper-find').dispatchEvent(new open.window.Event('click'));
  const box = open.document.getElementById('paper-q');
  box.value = 'decomposers';
  box.dispatchEvent(new open.window.Event('input'));
  await open.settle();
  const found = [...open.document.querySelectorAll('#paper-found .found')];
  assert.equal(found.length, 1, 'the word is found in the text Zotero indexed');
  assert.match(found[0].textContent, /1쪽/, 'and it says which page to turn to');
  assert.match(open.document.getElementById('paper-hits').textContent, /1곳/);
});

test('an attachment that is only a web link is not offered as a file', async () => {
  const link = [{key: 'L1', version: 3, data: {key: 'L1', itemType: 'attachment', linkMode: 'linked_url',
    contentType: 'application/pdf', title: 'full text', url: 'https://example.org/a.pdf'}}];
  const {open} = await openPdf({children: link, stored: DROPBOX_ON});
  assert.match(open.document.getElementById('paper-msg').textContent, /링크|열지 못했습니다/);
});

test('the Dropbox connection travels to the home-screen app in the same link as the key', async () => {
  const taken = await boot({stored: {}, hash: '#k=' + 'k'.repeat(24) + '&u=90000001&a=APPKEY&d=RT&b=%2FPapers'});
  await taken.settle();
  assert.equal(taken.storage.get('np.db.app'), 'APPKEY');
  assert.equal(taken.storage.get('np.db.refresh'), 'RT');
  assert.equal(taken.storage.get('np.db.base'), '/Papers');
});

/* One session, end to end, the way it is actually used: find a paper, mark it, listen to it, look
   at it, search inside it, and come back out. The pieces are each checked above; this is whether
   they still fit together. */
test('a whole session: find, mark, listen, look, search, and back out again', async () => {
  const server = fakeServer({children: MARKED, fulltext: FULLTEXT});
  const open = await boot({server, stored: {'np.user': '90000001', 'np.key': 'k'.repeat(24), ...DROPBOX_ON}});
  await open.settle();
  const $ = id => open.document.getElementById(id);
  const click = node => node.dispatchEvent(new open.window.Event('click', {bubbles: true}));
  const shown = id => $(id).hidden === false;

  // Find it by a word from its journal, not its title.
  const box = $('q');
  box.value = 'science';
  box.dispatchEvent(new open.window.Event('input'));
  await open.settle();
  const rows = [...open.document.querySelectorAll('#list .row h2')].map(h => h.textContent);
  assert.deepEqual(rows, ['Retron Septu defence'], `found by journal (${rows.join(', ')})`);

  // Open it, mark it read, give it four.
  click(open.document.querySelector('#list .row'));
  await open.settle();
  assert.ok(shown('detail'));
  click([...open.document.querySelectorAll('#detail .seg button')].find(b => b.textContent === '완료'));
  await open.settle();
  click(open.document.querySelectorAll('#detail .rate button')[3]);
  await open.settle();
  const writes = server.sent.filter(r => r.method === 'PATCH');
  assert.equal(writes.length, 2, 'both changes went out');
  assert.match(String(writes[1].body.extra), /Rating: 4/);

  // Listen to it, and jump to a part of it.
  click(open.document.querySelector('#detail .listen-start'));
  await open.settle();
  assert.ok(shown('listen'), 'the transcript is up');
  assert.ok(open.document.querySelectorAll('#listen .sent').length > 1);
  click($('listen-play'));
  open.speech.start();
  await open.settle();
  assert.equal($('listen-play').getAttribute('aria-label'), '일시정지', 'it is reading');

  // Over to the PDF; it stacks on the transcript and carries the same place in the paper.
  click($('listen-pdf'));
  await open.settle();
  assert.ok(shown('paper'), 'the paper is up');
  assert.ok(shown('listen'), 'and the transcript is still behind it');
  assert.equal($('paper-bar').hidden, false, 'the voice came with it');

  // Search inside the paper.
  click($('paper-find'));
  const find = $('paper-q');
  find.value = 'microbial';
  find.dispatchEvent(new open.window.Event('input'));
  await open.settle();
  assert.equal(open.document.querySelectorAll('#paper-found .found').length, 1, 'found in the body');

  // Back out: paper, transcript, paper screen, list — each one at a time, nothing stranded.
  open.window.history.back(); await open.settle();
  assert.ok(!shown('paper') && shown('listen'), 'back left the transcript');
  open.window.history.back(); await open.settle();
  assert.ok(!shown('listen') && shown('detail'), 'and then the paper');
  open.window.history.back(); await open.settle();
  assert.ok(!shown('detail') && shown('main'), 'and then the library');
  assert.equal(open.document.querySelectorAll('#list .row').length, 1, 'with the search still narrowing it');
  assert.equal(open.document.getElementById('main').hasAttribute('inert'), false, 'and reachable again');
});

test('the phone\'s keyboard neither hides the end of a list nor leaves the app off the top', async () => {
  const open = await boot();
  await open.settle();
  const {keyboardGap} = await import(new URL(`../app.js?boot=${boots}`, here));
  // Nothing up: the viewport is the whole screen.
  assert.equal(keyboardGap(844, {height: 844, offsetTop: 0}), 0);
  // Up: what is below the visible viewport is under the keys.
  assert.equal(keyboardGap(844, {height: 508, offsetTop: 0}), 336);
  // And when the page itself has been lifted, that counts too.
  assert.equal(keyboardGap(844, {height: 508, offsetTop: 40}), 296);
  assert.equal(keyboardGap(844, null), 0, 'a phone that does not report one is no trouble');

  // iOS lifts the whole page to make room; the app is put back where it belongs.
  let put = 0;
  open.window.scrollY = 120;
  open.window.scrollTo = (x, y) => { put++; open.window.scrollY = y; };
  open.window.dispatchEvent(new open.window.Event('scroll'));
  assert.equal(put, 1, 'a page that has been lifted is put back');
  assert.equal(open.window.scrollY, 0);
  open.window.dispatchEvent(new open.window.Event('scroll'));
  assert.equal(put, 1, 'and one that is where it should be is left alone');

  // The end of the list stays reachable while the keyboard is up.
  assert.match(read('app.css'), /\.list \{[^}]*padding:[^;]*var\(--kb/, 'the list keeps clear of the keys');
});

test('a sheet is pulled back off by a finger from the left edge', async () => {
  const open = await boot();
  await open.settle();
  open.document.querySelectorAll('#list .row')[0].dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle();
  const detail = open.document.getElementById('detail');
  assert.equal(detail.hasAttribute('hidden'), false, 'the paper is open');

  const drag = (type, x, y = 300, on = detail) => {
    const event = new open.window.Event(type);
    event.touches = [{clientX: x, clientY: y}];
    on.dispatchEvent(event);
  };
  // A finger that starts in the middle of the screen is not asking to leave.
  drag('touchstart', 180);
  drag('touchmove', 330);
  assert.equal(detail.style.transform, '', 'only the edge begins it');
  detail.dispatchEvent(new open.window.Event('touchend'));

  // Nor is one that goes down the screen.
  drag('touchstart', 8);
  drag('touchmove', 14, 380);
  assert.equal(detail.style.transform, '', 'a scroll stays a scroll');
  detail.dispatchEvent(new open.window.Event('touchend'));

  // Begun at the edge, taken a little way and let go slowly: it springs shut again.
  drag('touchstart', 8);
  drag('touchmove', 48);
  assert.match(detail.style.transform, /translateX\(\d+px\)/, 'it follows the finger');
  assert.equal(detail.classList.contains('dragging'), true, 'without a transition fighting it');
  await new Promise(r => setTimeout(r, 300));
  detail.dispatchEvent(new open.window.Event('touchend'));
  await open.settle(4);
  assert.equal(detail.style.transform, '', 'a short pull is undone');
  assert.equal(detail.hasAttribute('hidden'), false, 'and the paper is still open');

  // The same distance thrown off quickly is a flick, and a flick means it.
  drag('touchstart', 8);
  drag('touchmove', 90);
  await new Promise(r => setTimeout(r, 40));
  detail.dispatchEvent(new open.window.Event('touchend'));
  assert.equal(detail.style.transform, 'translateX(100%)', 'a flick sends it off');
  await open.settle(80);
  assert.equal(detail.hasAttribute('hidden'), true);

  // And so does taking it slowly past a third of the way across.
  open.document.querySelectorAll('#list .row')[0].dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle();
  assert.equal(detail.hasAttribute('hidden'), false);
  drag('touchstart', 8);
  drag('touchmove', 300);
  await new Promise(r => setTimeout(r, 400));
  detail.dispatchEvent(new open.window.Event('touchend'));
  assert.equal(detail.style.transform, 'translateX(100%)', 'it leaves by the edge it came in from');
  await open.settle(80);
  assert.equal(detail.hasAttribute('hidden'), true, 'and the paper is closed');
  assert.equal(detail.style.transform, '', 'ready to come back in');
  assert.equal(open.document.getElementById('main').hasAttribute('inert'), false, 'the library is live again');
});

test('a PDF pushed sideways is being read, not dismissed', async () => {
  const open = await boot();
  await open.settle();
  open.document.querySelectorAll('#list .row')[0].dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle();
  const detail = open.document.getElementById('detail');
  // A list of the open sheet that has been scrolled sideways — a zoomed page — keeps its gesture.
  const body = open.document.getElementById('detail-body');
  body.scrollLeft = 40;
  const drag = (type, x) => { const e = new open.window.Event(type); e.touches = [{clientX: x, clientY: 300}]; detail.dispatchEvent(e); };
  drag('touchstart', 6);
  drag('touchmove', 300);
  assert.equal(detail.style.transform, '', 'the screen did not move');
  detail.dispatchEvent(new open.window.Event('touchend'));
  await open.settle(4);
  assert.equal(detail.hasAttribute('hidden'), false, 'and the paper is still open');
});

test('the top of a paper reads like its title page', async () => {
  const open = await boot();
  await open.settle();
  open.document.querySelectorAll('#list .row')[0].dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle();
  const hero = open.document.querySelector('#detail-body .hero');
  assert.ok(hero, 'the paper opens with a title page');
  assert.match(hero.querySelector('.name').textContent, /Retron Septu/, 'its own name first');
  assert.equal(hero.querySelector('.by').textContent, 'Seo, H · Kim, K', 'then who wrote it');
  assert.equal(hero.querySelector('.where').textContent, 'Science · 2025', 'then where it came out');
  assert.match(hero.querySelector('.doi').textContent, /^doi:10\.1126\//, 'and what it is called');
  // Not a form: no label stands against any of those lines.
  assert.equal(hero.querySelector('.kv'), null, 'nothing is labelled like a form');
  assert.equal(hero.querySelector('b'), null);
  // What it is filed under, and the taps a paper offers, read as chips rather than wide buttons.
  assert.deepEqual([...hero.querySelectorAll('.tags .chip')].map(c => c.textContent), ['Phage defence', '+ 컬렉션']);
  assert.deepEqual([...hero.querySelectorAll('.pills > *')].map(c => c.textContent),
    ['DOI 열기', '링크 복사', '인용 복사', 'BibTeX', 'Markdown', 'RIS']);
  assert.equal(hero.querySelector('.pills .out').getAttribute('href'), 'https://doi.org/10.1126/science.abc1234');
  // Nothing on this screen is styled by hand in the markup.
  assert.equal([...open.document.querySelectorAll('#detail-body [style]')]
    .filter(node => !node.matches('.heard i, .swatch')).length, 0, 'and nothing carries its own style');
});

test('the settings screen is groups of rows, not a form', async () => {
  const open = await boot();
  await open.settle();
  open.document.getElementById('btn-settings-main').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  const body = open.document.getElementById('settings-body');
  const heads = [...body.querySelectorAll('.set-head')].map(h => h.textContent);
  assert.deepEqual(heads, ['Zotero', '번역', '앱', '읽기 설정', '독서 현황', '라이브러리', 'Dropbox — PDF 원본', 'Google Drive — PDF 원본', '홈 화면 앱'],
    'who this phone is first, then translation, reading defaults, stats, clouds, and what it holds');
  // Every group is a card of rows with a quiet label above it and the explaining below.
  for (const group of body.querySelectorAll('.set-group')) {
    assert.ok(group.querySelector('.card.rows'), 'a card of rows');
    assert.ok(group.querySelector('.card.rows .set-row'), 'with rows in it');
  }
  const said = row => [...row.childNodes].map(n => n.textContent).join(' ');
  const rows = [...body.querySelectorAll('.set-row')];
  const find = what => rows.find(r => r.querySelector('.what')?.textContent === what);
  assert.match(said(find('사용자 번호')), /90000001/);
  assert.match(said(find('논문')), /3편/);
  assert.match(said(find('컬렉션')), /1개/);
  assert.ok(find('받아 둔 PDF'), 'and what has been downloaded');
  // The light beside 연결 comes before the word, and says which way it is.
  const linked = find('연결');
  assert.ok(linked.querySelector('.dot.off'), 'not connected, and the light says so');
  // The text boxes are rows themselves, right-aligned, not boxed-off fields.
  assert.equal(body.querySelectorAll('.field').length, 0, 'nothing is a form field any more');
  assert.equal(body.querySelectorAll('.set-field input').length, 7,
    'Zotero API key, translation AI key, Dropbox app key/folder, and Google Drive client ID/secret/folder are rows');
  // What can be pressed stands in the tint that says so, and what cannot be undone is red.
  const go = [...body.querySelectorAll('.set-go')].map(b => b.textContent);
  assert.deepEqual(go, ['API 키 저장', '번역 키 저장', '업데이트 확인', '앱 새로 받기', '단축키 보기', '진단 정보 복사', 'PDF 비우기',
    '라이브러리 다시 받기', '연결', '폴더만 저장', 'Google Drive 연결', 'Google Drive 폴더 저장',
    '키까지 함께 담기', '키 복사', '백업 파일 저장']);
});

test('a paper comes out as BibTeX a reference manager will take', async () => {
  const open = await boot();
  await open.settle();
  const {bibtexOf} = await import(new URL(`../app.js?boot=${boots}`, here));
  const out = bibtexOf(ITEMS[0]);
  assert.match(out, /^@article\{seo2025retron,/, 'an article, keyed by author, year and first word');
  assert.match(out, /author = \{Seo, H and Kim, K\}/);
  assert.match(out, /title = \{Retron Septu defence\}/, 'braced, so a journal keeps its capitals');
  assert.match(out, /journal = \{Science\}/);
  assert.match(out, /year = \{2025\}/);
  assert.match(out, /doi = \{10\.1126\/science\.abc1234\}/);
  assert.ok(!/url = /.test(out), 'a DOI is the link; printing both is noise');
  assert.match(out, /\n\}$/, 'and it closes');

  // A book is not an article, and a paper with nothing in it still comes out valid.
  const book = {key: 'Z', data: {itemType: 'book', title: 'Phage', creators: [{creatorType: 'author', name: 'Twort'}],
    publisher: 'MIT Press', date: '1931', tags: []}};
  assert.match(bibtexOf(book), /^@book\{twort1931phage,/);
  assert.match(bibtexOf(book), /publisher = \{MIT Press\}/);
  assert.match(bibtexOf(book), /author = \{Twort\}/);
  const bare = bibtexOf({key: 'Y', data: {itemType: 'journalArticle', title: '', creators: [], tags: []}});
  assert.match(bare, /^@article\{paper\n\}$/, 'nothing to say, and nothing broken');

  // Braces in a title would end the entry early, so they do not survive.
  const odd = bibtexOf({key: 'X', data: {itemType: 'journalArticle', title: 'A {curly} case', creators: [], tags: []}});
  assert.match(odd, /title = \{A curly case\}/);

  // And it is one of the things a paper's own screen offers.
  open.document.querySelectorAll('#list .row')[0].dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle();
  const pills = [...open.document.querySelectorAll('#detail .hero .pills > *')].map(p => p.textContent);
  assert.deepEqual(pills, ['DOI 열기', '링크 복사', '인용 복사', 'BibTeX', 'Markdown', 'RIS']);
});

test('what changed is said once and quietly, not a thousand papers over again', async () => {
  const open = await boot({server: fakeServer({items: MANY})});
  await open.settle();
  const list = open.document.getElementById('list');
  const said = open.document.getElementById('said');
  // A live region over the list itself would read every row out on every redraw.
  assert.equal(list.hasAttribute('aria-live'), false, 'the list is not a live region');
  assert.equal(said.getAttribute('aria-live'), 'polite');
  assert.equal(said.getAttribute('role'), 'status');
  await open.settle(140);                 // it waits for the drawing to settle before speaking
  assert.match(said.textContent, /^900편$/, 'what is being looked at, as a number');

  // Narrowed, and the number is said again; marking one paper changes nothing to say.
  const box = open.document.getElementById('q');
  box.value = 'number 7';
  box.dispatchEvent(new open.window.Event('input'));
  await open.settle();
  await open.settle(140);
  const narrowed = said.textContent;
  assert.notEqual(narrowed, '900편');
  assert.match(narrowed, /편$/);
  box.value = 'zzzz nothing';
  box.dispatchEvent(new open.window.Event('input'));
  await open.settle(140);
  assert.equal(said.textContent, '해당하는 논문이 없습니다');

  // It is said, never drawn: out of the flow, but still in the accessibility tree.
  assert.match(read('app.css'), /\.said \{[^}]*clip-path:inset\(50%\)/);
  assert.ok(!/\.said \{[^}]*display:none/.test(read('app.css')), 'display:none would take it out of the tree');
});

/* The usual answer to "is the new version on my phone?" should not be "close the app completely
   and open it again". The build is on the settings screen, and the service worker keeps the shell
   under that same name — so if the two ever drift, the number on screen is a lie. */
test('the build on the settings screen is the one the service worker keeps', async () => {
  const open = await boot();
  await open.settle();
  const {BUILD} = await import(new URL(`../app.js?boot=${boots}`, here));
  const cache = /const CACHE = '([^']+)'/.exec(read('sw.js'))[1];
  assert.equal(BUILD, cache, 'the app and its shell are the same build');

  open.document.getElementById('btn-settings-main').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  const rows = [...open.document.querySelectorAll('#settings-body .set-row')];
  const version = rows.find(r => r.querySelector('.what')?.textContent === '버전');
  assert.ok(version, 'it is on the screen');
  assert.equal(version.querySelector('.val').textContent, cache.replace(/^nonmun-/, ''));

  // And it can be asked for a newer one rather than being closed and opened again.
  let asked = 0;
  globalThis.navigator = {userAgent: 'test', serviceWorker: {
    getRegistration: async () => ({update: async () => { asked++; }})
  }};
  const check = rows.find(r => r.textContent === '업데이트 확인');
  check.dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(asked, 1, 'the shell was asked whether there is a newer one');
  assert.match(open.document.getElementById('toast').textContent, /최신입니다/);
  globalThis.navigator = {userAgent: 'test'};
});

/* ---------- the look ---------- */
/* The status used to be a labelled dot in the row's third line, and `.dot` was later given a
   second meaning in the settings screen — nine pixels square with a grey fill — which turned every
   row's status into a sliver of stacked letters on the phone. A class that is used but never
   styled, or styled twice over for two different things, looks exactly like a broken app, so what
   the markup asks for and what the stylesheet offers are checked against each other. */
const classesIn = text => new Set([
  ...text.matchAll(/class="([^"]*)"/g),      // the page
  ...text.matchAll(/class: *'([^']*)'/g),    // what the app draws
  ...text.matchAll(/class: *`([^`]*)`/g)     // and what it draws with a state in the name
].flatMap(m => m[1].replace(/\$\{[^}]*\}/g, ' ').split(/\s+/))
 .filter(name => /^[a-z][a-z0-9-]*$/.test(name)));

test('every class the app asks for is one the stylesheet draws', () => {
  const css = read('app.css');
  const wanted = new Set([...classesIn(read('index.html')), ...classesIn(read('app.js'))]);
  // Drawn by the phone, not by us: the states the app toggles are checked below by name.
  for (const state of ['on', 'off', 'ready', 'night', 'with-player', 'shrunk', 'lifted', 'busy']) wanted.delete(state);
  const missing = [...wanted].filter(name => !new RegExp(`\\.${name}[^a-z0-9-]`).test(css));
  assert.deepEqual(missing, [], `these classes are used but never styled: ${missing.join(', ')}`);
});

test('the search folds away with the big title, but never while it is being used', () => {
  const css = read('app.css');
  assert.match(css, /\.top\.shrunk \.top-row \{[^}]*max-height:0/, 'scrolled, the search row folds');
  /* The gap the header puts between its rows has to be taken back with it, or folding the row
     away leaves its share of the gap behind as a hole. */
  const gap = /\.top \{[^}]*gap:(\d+)px/.exec(css);
  const pull = /\.top\.shrunk \.top-row \{[^}]*margin-bottom:-(\d+)px/.exec(css);
  assert.ok(gap && pull, 'both are set');
  assert.equal(pull[1], gap[1], 'and the row takes its own gap with it');
  /* A field being typed into must not fold away under the finger using it. The two guards are
     rules of their own: a browser that does not know :has() would otherwise throw away the fold
     itself and leave the header as tall as it ever was. */
  for (const guard of [':has(#q:focus)', ':has(#q:not(:placeholder-shown))']) {
    const rule = new RegExp(`\\.top\\.shrunk${guard.replace(/[()#:*+?^$\\.\[\]{}|\/-]/g, '\\$&')} \\.top-row \\{[^}]*max-height:40px`);
    assert.match(css, rule, `the fold is called off by ${guard}`);
  }
  assert.ok(!/\.top-row[^{]*,[^{]*:has\(/.test(css), 'and :has() never stands in a list with a plain selector');
});

/* The other way round: a rule for a class nobody asks for any more is a rule nobody will dare
   touch either, and it was a stale second meaning for one name that broke the list in the first
   place. The names that are built from a value rather than written out are listed here, because
   no reading of the source can find them. */
const FROM_VALUES = [
  'unread', 'reading', 'done',   // a paper's status, as `flag ${status}`
  'clear',                       // the push that takes a mark off a paper
  'left',                        // which way it was pushed
  'off',                         // the Dropbox light when it is not connected
  'caption',                     // a sentence that is a figure's caption
  'underline',                   // what kind of mark was made on the page
  'read'                         // which of the two a paper was last left in the middle of
];
test('every rule in the stylesheet is for a class the app still asks for', () => {
  const asked = new Set(FROM_VALUES);
  const text = ['app.js', 'pdfview.js', 'play.js', 'read.js', 'files.js', 'net.js', 'list.js', 'index.html']
    .map(read).join('\n');
  /* A class written inside a template's own ${…} — `row nav${here ? ' here' : ''}` — is still a
     class the app asks for, so the quoted parts of an interpolation are read rather than thrown
     away with it. */
  const add = value => String(value || '')
    .replace(/\$\{([^}]*)\}/g, (_, inner) => ` ${(inner.match(/'[^']*'/g) || []).join(' ').replace(/'/g, '')} `)
    .split(/[^a-zA-Z0-9-]+/)
    .forEach(name => { if (/^[a-z][a-z0-9-]*$/.test(name)) asked.add(name); });
  for (const m of text.matchAll(/class="([^"]*)"/g)) add(m[1]);
  for (const m of text.matchAll(/class: *'([^']*)'/g)) add(m[1]);
  for (const m of text.matchAll(/class: *`([^`]*)`/g)) add(m[1]);
  for (const m of text.matchAll(/classList\.(?:add|remove|toggle|contains)\(([^)]*)\)/g)) add(m[1]);
  for (const m of text.matchAll(/className *= *[`'"]([^`'"]*)/g)) add(m[1]);
  for (const m of text.matchAll(/setAttribute\('class', *'([^']*)'\)/g)) add(m[1]);
  for (const m of text.matchAll(/(?:querySelector|querySelectorAll|matches|closest)\('([^']*)'\)/g)) add(m[1]);
  const styled = new Set();
  for (const m of read('app.css').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/\.([a-z][a-z0-9-]*)/g)) styled.add(m[1]);
  const stale = [...styled].filter(name => !asked.has(name));
  assert.deepEqual(stale, [], `these are styled but nothing asks for them: ${stale.join(', ')}`);
});

/* $ returns null for an id that is not there, and almost everything in this app then quietly
   does nothing — a renamed id would not throw, it would just stop working. So every id the app
   reaches for is held against the page. */
test('every id the app reaches for is on the page', () => {
  const html = read('index.html'), js = read('app.js');
  const onPage = new Set([...html.matchAll(/id="([^"]+)"/g)].map(m => m[1]));
  const wanted = [...new Set([...js.matchAll(/\$\('([^']+)'\)/g)].map(m => m[1]))];
  assert.ok(wanted.length > 80, `there are a great many of them (${wanted.length})`);
  const missing = wanted.filter(id => !onPage.has(id));
  assert.deepEqual(missing, [], `these are looked up but not on the page: ${missing.join(', ')}`);
  // And nothing on the page is given an id twice over, which would make $ a coin toss.
  const all = [...html.matchAll(/id="([^"]+)"/g)].map(m => m[1]);
  const twice = all.filter((id, at) => all.indexOf(id) !== at);
  assert.deepEqual(twice, [], `these ids are used twice: ${twice.join(', ')}`);
});

/* On an iPad the app keeps a phone's measure and sits in the middle of the window. Anything
   pinned to an edge has to be pinned to the edge of that measure instead, or it ends up on its
   own in the margin. */
test('a pointer gets a hover, and only a real pointer does', () => {
  const css = read('app.css');
  const block = /@media \(hover:hover\) and \(pointer:fine\) \{([\s\S]*?)\n\}/.exec(css);
  assert.ok(block, 'hover is behind a real pointer');
  // A touch screen that reports hover would leave the last thing tapped looking pressed.
  assert.ok(!/^\.row\.paper:hover/m.test(css.replace(block[1], '')), 'nothing hovers unconditionally');
  for (const what of ['.row.paper:hover', '.menu-row:hover', '.pill:hover', '.icon-btn:hover']) {
    assert.ok(block[1].includes(what), `${what} answers a pointer`);
  }
});

test('on a wide screen, what is pinned to an edge is pinned to the list, not the window', async () => {
  const open = await boot(), look = windowsOf(open);
  for (const wide of [620, 744, 780, 792, 800, 844, 1180, 1440, 1920]) {
    const win = look({wide}), [from, to] = win.inside(on(open, 'list'));
    assert.deepEqual([to - from, from], [Math.min(760, wide - 32), wide - to], `${wide}: the list keeps a readable measure, in the middle`);
    // Out of the list's own two ends, so that they cannot drift apart.
    assert.deepEqual(['rail', 'btn-top'].map(id => win.box(on(open, id))[1]), [to + 16, to], `${wide}: and the rail and the way to the top come in with it`);
  }
});

test('what is read has the edges of the bar and of the title line, and the name of its part begins where it begins', async () => {
  const {open} = await openListening({fulltext: SEVEN}), look = windowsOf(open), first = name => open.document.querySelector(`#listen ${name}`);
  for (const wide of [320, 390, 568, 620, 667, 744, 780, 800, 844, 1180, 1920]) {
    const win = look({wide}), bar = win.box(on(open, 'listen-seek')), pad = Math.max(16, wide / 2 - 380);
    assert.deepEqual([bar, win.box(first('.sent')), win.box(first('.sec')), win.inside(first('.top'))], Array(4).fill([pad, wide - pad]), `${wide} wide`);
    assert.equal(win.inside(first('.sec'))[0], win.inside(first('.sent'))[0], 'one line for the words of both');
  }
});

/* The settings screen was given a .note for its small print while .note was already a paper's
   abstract and its memos, and the second rule quietly made every abstract twelve-pixel grey.
   Two bare rules for one class, each setting a different size, is that mistake exactly. */
test('no one class is given two different sizes in two different places', () => {
  const css = read('app.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const sizes = new Map();
  for (const m of css.matchAll(/^\.([a-z][a-z0-9-]*) \{([^}]*)\}/gm)) {
    const size = /font-size:\s*([^;]+)/.exec(m[2]);
    if (!size) continue;
    const seen = sizes.get(m[1]) || new Set();
    seen.add(size[1].trim());
    sizes.set(m[1], seen);
  }
  const split = [...sizes].filter(([, seen]) => seen.size > 1)
    .map(([name, seen]) => `${name} (${[...seen].join(' vs ')})`);
  assert.deepEqual(split, [], `these classes are sized twice over: ${split.join(', ')}`);
});

test('a status is a mark in the margin, and the three of them are told apart by colour', () => {
  const css = read('app.css');
  for (const status of ['unread', 'reading', 'done']) {
    assert.match(css, new RegExp(`\\.flag\\.${status}\\s*\\{[^}]*background`), `${status} has its own colour`);
  }
  // Never a bar down the edge of a row: a mark in the margin is a dot, and small.
  assert.match(css, /\.flag\s*\{[^}]*border-radius:999px/);
});

test('a paper with nothing to add draws no third line, and one with a rating draws it once', async () => {
  const open = await boot();
  await open.settle();
  const rows = [...open.document.querySelectorAll('#list .row')];
  const byTitle = title => rows.find(row => row.querySelector('h2').textContent.includes(title));
  const read1 = byTitle('Retron Septu');                       // reading, tagged "phage"
  assert.ok(read1.querySelector('.flag.reading'), 'the one being read is marked as such');
  assert.equal(read1.querySelector('.flag').getAttribute('aria-label'), '읽는 중', 'and says so out loud');
  assert.ok(read1.querySelector('.foot .chip'), 'its tag is shown');
  const rated = byTitle('PET depolymerase');                   // unread, four stars
  assert.ok(rated.querySelector('.flag.unread'));
  assert.match(rated.querySelector('.stars').textContent, /^★★★★☆$/);
  const plain = byTitle('Immune sensing');                     // done, nothing else to say
  assert.ok(plain.querySelector('.flag.done'));
  assert.ok(!plain.querySelector('.foot'), 'nothing to say, so no line to say it on');
});

test('the big title gives way to the small one as the library is scrolled, and does not flicker', async () => {
  const open = await boot();
  await open.settle();
  const {followScroll} = await import(new URL(`../app.js?boot=${boots}`, here));
  const list = open.document.getElementById('list');
  const top = open.document.querySelector('#main .top');
  const paint = followScroll(list, top);
  assert.equal(top.classList.contains('shrunk'), false, 'at the top it is the big title');
  assert.equal(top.classList.contains('lifted'), false, 'and the bar has no line under it');
  list.scrollTop = 8; paint();
  assert.equal(top.classList.contains('shrunk'), false, 'a nudge is not a scroll');
  assert.equal(top.classList.contains('lifted'), true, 'but the line is drawn as soon as anything is under it');
  list.scrollTop = 40; paint();
  assert.equal(top.classList.contains('shrunk'), true);
  list.scrollTop = 8; paint();
  assert.equal(top.classList.contains('shrunk'), true, 'coming back up a little does not throw the title about');
  list.scrollTop = 0; paint();
  assert.equal(top.classList.contains('shrunk'), false, 'back at the top, the big title is back');
  assert.equal(followScroll(null, top), null, 'and a screen without a list is no trouble');

  /* A paper's own screen says its name as the first thing on it, so the bar waits for the whole
     title block to go by rather than for a nudge — or the name would be said twice at once. */
  const other = open.document.createElement('main');
  const bar = open.document.createElement('header');
  other.scrollTop = 0;
  const far = followScroll(other, bar, {after: 112});
  other.scrollTop = 40; far();
  assert.equal(bar.classList.contains('shrunk'), false, 'forty pixels is still the title block');
  assert.equal(bar.classList.contains('lifted'), true, 'though the line is already drawn');
  other.scrollTop = 130; far();
  assert.equal(bar.classList.contains('shrunk'), true, 'past it, the bar takes over the name');
  other.scrollTop = 105; far();
  assert.equal(bar.classList.contains('shrunk'), true, 'and does not flicker on the way back');
  other.scrollTop = 80; far();
  assert.equal(bar.classList.contains('shrunk'), false);
  assert.match(read('app.css'), /#detail \.top\.shrunk \.detail-title \{[^}]*opacity:1/,
    'which is when the name in the bar is drawn');
});

test('the toolbar at the bottom opens the collections and the settings', async () => {
  const open = await boot();
  await open.settle();
  const bar = open.document.getElementById('statusbar');
  const tabs = [...bar.querySelectorAll('.tab')];
  assert.deepEqual(tabs.map(t => t.textContent.trim()), ['컬렉션', '설정'], 'both are named, not just drawn');
  tabs[0].dispatchEvent(new open.window.Event('click'));
  await open.settle(4);
  assert.equal(open.document.getElementById('collections').hasAttribute('hidden'), false);
  tabs[1].dispatchEvent(new open.window.Event('click'));
  await open.settle(4);
  assert.equal(open.document.getElementById('settings').hasAttribute('hidden'), false);
  // The count moved up beside the title; the bar now carries what the library is doing.
  assert.ok(bar.querySelector('#sync-state'), 'the state of the sync is still shown');
  assert.ok(!bar.querySelector('#count'), 'the count is no longer down here');
  assert.ok(open.document.querySelector('.title-row #count'), 'it is beside the title');
});

test('the list is broken up by headings that follow the order it is in', async () => {
  const open = await boot();
  await open.settle();
  const label = {title: '제목', rating: '별점'};
  const pick = how => {
    open.document.getElementById('btn-sort').dispatchEvent(new open.window.Event('click'));
    const row = [...open.document.querySelectorAll('.menu.float .menu-row')]
      .find(b => b.textContent.includes(label[how]));
    assert.ok(row, `${label[how]} is offered as an order`);
    row.dispatchEvent(new open.window.Event('click', {bubbles: true}));
  };
  pick('title');
  const named = node => node.querySelector('span').textContent;
  const headings = [...open.document.querySelectorAll('#list .group')].map(named);
  assert.deepEqual(headings, ['I', 'P', 'R'], 'by title, each letter says where it starts');
  // A heading is drawn once, above the first paper under it, never twice over.
  const inOrder = [...open.document.querySelectorAll('#list .group, #list .row')].map(n => n.className);
  assert.ok(!inOrder.some((cls, i) => cls === 'group' && inOrder[i + 1] === 'group'), 'no heading stands alone');
  assert.equal(inOrder[0], 'group', 'the list starts with one');
  pick('rating');
  // A heading says how many are under it; one paper on its own needs no counting.
  const counts = [...open.document.querySelectorAll('#list .group')]
    .map(h => h.querySelector('.n')?.textContent || '');
  assert.deepEqual(counts, ['', '2편'], 'the stars have one paper, the unrated two');
  assert.deepEqual([...open.document.querySelectorAll('#list .group')].map(named),
    ['★★★★', '별점 없음'], 'by rating, the stars themselves');
});

test('what is not reading itself sits behind one button over a paper', async () => {
  const {open} = await openPdf();
  const $id = id => open.document.getElementById(id);
  const click = node => node.dispatchEvent(new open.window.Event('click'));
  const menu = $id('paper-menu');
  assert.equal(menu.hidden, true, 'the bar over a paper starts clear');
  assert.equal($id('paper-more').getAttribute('aria-expanded'), 'false');
  click($id('paper-more'));
  assert.equal(menu.hidden, false);
  assert.equal($id('paper-more').getAttribute('aria-expanded'), 'true', 'and it says so to a reader who cannot see it');
  assert.deepEqual([...menu.querySelectorAll('.menu-row')].map(b => b.textContent.trim()),
    ['야간 모드', '세피아 모드', '명조체', '줄간격 · 보통', '여백 줄이기', '줄번호 숨기기', '확대', '축소', '폭 맞춤', '읽기 완료', '다른 앱으로 열기']);
  // Turning the page dark is one thing, then the menu is out of the way again.
  click($id('paper-night'));
  assert.equal(menu.hidden, true);
  assert.equal($id('paper-view').classList.contains('night'), true);
  click($id('paper-more'));
  click($id('paper-view'));
  assert.equal(menu.hidden, true, 'and a tap on the paper puts it away');
  // Nothing is left hanging over the next paper either.
  click($id('paper-more'));
  click($id('paper-back'));
  await open.settle(6);
  assert.equal(menu.hidden, true, 'a menu never outlives the screen it was opened on');
});

test('the listening settings are one tap away, not in the way of the buttons', async () => {
  const open = await boot();
  await open.settle();
  const $id = id => open.document.getElementById(id);
  const click = node => node.dispatchEvent(new open.window.Event('click', {bubbles: true}));
  click([...open.document.querySelectorAll('#list .row')][0]);
  await open.settle(10);
  click(open.document.querySelector('#detail .listen-start'));
  await open.settle(10);
  const extra = $id('listen-extra');
  assert.equal(extra.hidden, true, 'the voice, the range, the section and the timer are put away');
  for (const id of ['listen-voice', 'listen-what', 'listen-section', 'listen-sleep']) {
    assert.ok(extra.contains($id(id)), `${id} is behind the button`);
  }
  for (const id of ['listen-play', 'listen-prev', 'listen-next', 'listen-rate', 'listen-seek', 'listen-pdf']) {
    assert.ok(!extra.contains($id(id)), `${id} is not`);
  }
  click($id('listen-more'));
  assert.equal(extra.hidden, false);
  assert.equal($id('listen-more').getAttribute('aria-expanded'), 'true');
  click($id('listen-more'));
  assert.equal(extra.hidden, true);
});

test('the listening settings are one row like the next, begin at the first of them, and say that they go on', async () => {
  const {open} = await openListening(), rows = on(open, 'listen-rows'), extra = on(open, 'listen-extra'), bar = on(open, 'listen-bar');
  const css = read('app.css').replace(/\/\*[\s\S]*?\*\//g, ''), rule = what => new RegExp(`(?:^|\\n)${what.replace(/[.#]/g, '\\$&')} \\{([^}]*)\\}`).exec(css)?.[1] || '';
  // Every one of them is a line of the same height; one with a name has it in the same place, and what it sets after it.
  for (const row of extra.children) {
    assert.ok(row.classList.contains('set-line'), row.textContent);
    if (row.classList.contains('whole')) continue;
    const [name, value] = row.children;
    assert.equal(name.className, 'muted small');
    assert.ok(name.textContent && value, 'a name, and what it sets');
  }
  assert.match(rule('.set-line'), /height:var\(--tall\)/);
  assert.match(rule('.set-line > .muted:first-child'), /width:var\(--name\)/);
  // Driving, all of it is put away with them: then it is nowhere, does not move, and is where it was when it is seen again.
  let at = 0;
  Object.defineProperty(rows, 'scrollTop', {configurable: true, get: () => (extra.hidden ? 0 : at), set: to => { if (!extra.hidden) at = to; }});
  Object.defineProperty(rows, 'scrollHeight', {configurable: true, get: () => (extra.hidden ? 0 : 360)});
  Object.defineProperty(rows, 'clientHeight', {configurable: true, get: () => (extra.hidden ? 0 : 200)});
  await press(open, '#listen-drive', 3);
  const marks = () => ['rows-gone-by', 'rows-go-on'].filter(name => bar.classList.contains(name));
  await press(open, '#listen-more', 3);
  assert.deepEqual(marks(), ['rows-go-on']);
  rows.scrollTop = 160;
  rows.dispatchEvent(new open.window.Event('scroll'));
  assert.deepEqual(marks(), ['rows-gone-by'], 'at the end there is no more, but there is what has gone by');
  await press(open, '#listen-more', 3);
  assert.deepEqual(marks(), []);
  await press(open, '#listen-more', 3);
  assert.equal(at, 0, 'opened again they begin at the first');
  assert.deepEqual(marks(), ['rows-go-on']);
  for (const name of ['rows-gone-by', 'rows-go-on']) assert.match(css, new RegExp(`#listen-bar\\.${name}\\b[^{]*\\{[^}]*(?:mask-image|--g)`), name);
});

test('what the listening screen says is over the name of the paper, never over its buttons', async () => {
  const {open} = await openListening(), css = read('app.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const at = '#listen:not([hidden]) ~ #paper[hidden] ~ .toast', of = what => css.slice(css.indexOf(`${what} {`)).split('}')[0];
  assert.equal(open.document.querySelector('#listen ~ #paper ~ .toast'), on(open, 'toast'), 'as the page is made');
  for (const {win, wide, line: [from, to]} of everyWindow(open)) assert.ok(win.px(on(open, 'toast'), win.last(on(open, 'toast'), 'max-width')) <= to - from - 87.9, `${wide} wide: between the two buttons`);
  assert.match(of(at), /top:calc\(var\(--top\)[^;]*;\s*bottom:auto/);
  assert.match(of(at), /pointer-events:none/, 'and what is under it can be pressed: driving, all of the page is a button');
  assert.match(of(`${at} .undo`), /pointer-events:auto/, 'the way back in it can be too');
  // The next paper’s name is on the screen as well: here it takes up two lines and no more.
  await press(open, '#listen-drive', 3);
  assert.equal(on(open, 'toast').classList.contains('brief'), false, 'what has to be read is all there');
  await press(open, '#listen-skip-paper', 5);
  assert.match(say(open), /^다음 논문 · /);
  assert.equal(on(open, 'toast').classList.contains('brief'), true);
  assert.match(of('.toast.brief span'), /-webkit-line-clamp:2/);
});

test('a paper is marked without opening it, by holding a finger on its row', async () => {
  const server = fakeServer();
  const open = await boot({server});
  await open.settle();
  const row = open.document.querySelectorAll('#list .row')[0];      // Retron Septu, 읽는 중
  const touch = (type, x = 40, y = 200) => {
    // Bubbling, as a real touch does: the library listens for these on itself, not on each row.
    const event = new open.window.Event(type, {bubbles: true});
    event.touches = [{clientX: x, clientY: y}];
    row.dispatchEvent(event);
  };
  // A finger that moves is a scroll, not a hold.
  touch('touchstart');
  touch('touchmove', 40, 260);
  await new Promise(r => setTimeout(r, 560));
  assert.equal(open.document.querySelectorAll('.menu.float').length, 0, 'scrolling never opens it');

  touch('touchstart');
  await new Promise(r => setTimeout(r, 560));
  const menu = open.document.querySelector('.menu.float');
  assert.ok(menu, 'holding it does');
  const rows = [...menu.querySelectorAll('.menu-row')];
  assert.deepEqual(rows.map(r => r.textContent.trim()),
    ['본문 듣기', 'PDF 보기', '인용 복사', '공유', '안 읽음', '읽는 중', '완료', '표시 없음', '여러 개 선택'],
    'everything the paper can be done to from here, then what it can be marked as');
  assert.equal(menu.querySelectorAll('.menu-line').length, 2, 'with a line around the marks');
  for (const at of [0, 1, 2, 3]) {
    assert.equal(rows[at].hasAttribute('aria-pressed'), false, 'an action is not a state');
    assert.ok(rows[at].querySelector('.tick svg'), 'and says what it would do');
  }
  const marks = rows.slice(4, 8);
  assert.equal(marks[1].getAttribute('aria-pressed'), 'true', 'with a tick against what it is now');
  marks[2].dispatchEvent(new open.window.Event('click'));
  await open.settle();
  const write = server.sent.find(r => r.method === 'PATCH');
  assert.ok(write, 'the mark was written');
  assert.deepEqual(write.body.tags.map(t => t.tag).filter(t => t.startsWith('/')), ['/done']);
  assert.ok(open.document.querySelector('#list .row .flag.done'), 'and the row says so straight away');

  // The tap that ended the hold must not also open the paper.
  touch('touchstart');
  await new Promise(r => setTimeout(r, 560));
  row.dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle(6);
  assert.equal(open.document.getElementById('detail').hasAttribute('hidden'), true, 'the paper did not open behind it');
});

test('the two gestures are said once, and the line goes the moment one of them is used', async () => {
  const open = await boot({server: fakeServer({items: MANY})});
  await open.settle();
  const tip = () => open.document.querySelector('#list .tip');
  assert.ok(tip(), 'a library that has them says so');
  assert.match(tip().textContent, /밀면|꾹/);

  // Used once, and it is not said again — not on this screen and not on the next boot.
  const row = open.document.querySelectorAll('#list .row.paper')[0];
  const touch = (type, x) => { const e = new open.window.Event(type, {bubbles: true}); e.touches = [{clientX: x, clientY: 200}]; row.dispatchEvent(e); };
  touch('touchstart', 200); touch('touchmove', 100);
  row.dispatchEvent(new open.window.Event('touchend', {bubbles: true}));
  await open.settle();
  assert.ok(!tip(), 'and once it has been used it goes');
  assert.equal(open.storage.get('np.tip'), 'off', 'for good');

  const again = await boot({server: fakeServer({items: MANY}),
    stored: {'np.user': '90000001', 'np.key': 'k'.repeat(24), 'np.tip': 'off'}});
  await again.settle();
  assert.ok(!again.document.querySelector('#list .tip'), 'a phone that knows is not told again');

  // So does closing it by hand.
  const third = await boot({server: fakeServer({items: MANY})});
  await third.settle();
  third.document.querySelector('#list .tip .x').dispatchEvent(new third.window.Event('click'));
  assert.ok(!third.document.querySelector('#list .tip'));
  assert.equal(third.storage.get('np.tip'), 'off');
});

test('a paper pushed aside is marked, and the same swipe pushed again clears it', async () => {
  const server = fakeServer();
  const open = await boot({server});
  await open.settle();
  const row = open.document.querySelectorAll('#list .row')[1];     // PET depolymerase, 안 읽음
  const face = row.querySelector('.face'), act = row.querySelector('.act');
  assert.ok(face && act, 'a paper carries a face that slides and something behind it');
  const touch = (type, x, y = 200) => {
    const event = new open.window.Event(type, {bubbles: true});
    event.touches = [{clientX: x, clientY: y}];
    row.dispatchEvent(event);
  };
  const swipe = async (to, {lift = true} = {}) => {
    touch('touchstart', 200);
    touch('touchmove', to, 204);
    if (lift) { row.dispatchEvent(new open.window.Event('touchend', {bubbles: true})); await open.settle(); }
  };

  // A finger that goes down the screen is a scroll: the row must not budge.
  touch('touchstart', 200);
  touch('touchmove', 192, 280);
  assert.equal(face.style.transform, '', 'a scroll never drags a row sideways');
  row.dispatchEvent(new open.window.Event('touchend', {bubbles: true}));

  // Far enough left, and what the release will do is drawn behind the row before it happens.
  await swipe(100, {lift: false});
  assert.ok(act.classList.contains('on') && act.classList.contains('done'), 'what it would do is shown');
  assert.match(act.textContent, /완료/);
  assert.match(face.style.transform, /translateX\(-\d+px\)/, 'and the row has followed the finger');
  row.dispatchEvent(new open.window.Event('touchend', {bubbles: true}));
  await open.settle();
  let write = server.sent.filter(r => r.method === 'PATCH').pop();
  assert.ok(write, 'the mark was written');
  assert.deepEqual(write.body.tags.map(t => t.tag).filter(t => t.startsWith('/')), ['/done']);

  // Not far enough is not an answer: the row springs back and nothing is sent.
  const sent = server.sent.filter(r => r.method === 'PATCH').length;
  const again = open.document.querySelectorAll('#list .row')[1];
  const nudge = (type, x) => { const e = new open.window.Event(type, {bubbles: true}); e.touches = [{clientX: x, clientY: 200}]; again.dispatchEvent(e); };
  nudge('touchstart', 200); nudge('touchmove', 170);
  again.dispatchEvent(new open.window.Event('touchend', {bubbles: true}));
  await open.settle();
  assert.equal(server.sent.filter(r => r.method === 'PATCH').length, sent, 'a short push asks nothing');
  assert.equal(again.querySelector('.face').style.transform, '', 'and the row is back where it was');

  // The other way marks it 안 읽음 — and a paper already 안 읽음 is cleared by it, so the gesture
  // undoes itself rather than needing a second one to learn.
  const third = open.document.querySelectorAll('#list .row')[1];
  const over = (type, x) => { const e = new open.window.Event(type, {bubbles: true}); e.touches = [{clientX: x, clientY: 200}]; third.dispatchEvent(e); };
  over('touchstart', 100); over('touchmove', 200);
  const plan = third.querySelector('.act');
  assert.ok(plan.classList.contains('unread'), '안 읽음 on the way back');
  third.dispatchEvent(new open.window.Event('touchend', {bubbles: true}));
  await open.settle();
  write = server.sent.filter(r => r.method === 'PATCH').pop();
  assert.deepEqual(write.body.tags.map(t => t.tag).filter(t => t.startsWith('/')), ['/unread']);
  const fourth = open.document.querySelectorAll('#list .row')[1];
  const back = (type, x) => { const e = new open.window.Event(type, {bubbles: true}); e.touches = [{clientX: x, clientY: 200}]; fourth.dispatchEvent(e); };
  back('touchstart', 100); back('touchmove', 200);
  assert.ok(fourth.querySelector('.act').classList.contains('clear'), 'pushed the same way again, it clears');
  fourth.dispatchEvent(new open.window.Event('touchend', {bubbles: true}));
  await open.settle();
  write = server.sent.filter(r => r.method === 'PATCH').pop();
  assert.deepEqual(write.body.tags.map(t => t.tag).filter(t => t.startsWith('/')), []);
});

test('a paper is listened to, read or handed over without being opened first', async () => {
  const open = await boot();
  await open.settle();
  const hold = async at => {
    const row = open.document.querySelectorAll('#list .row.paper')[at];
    const event = new open.window.Event('touchstart', {bubbles: true});
    event.touches = [{clientX: 40, clientY: 200}];
    row.dispatchEvent(event);
    await new Promise(r => setTimeout(r, 560));
    return [...open.document.querySelectorAll('.menu.float .menu-row')];
  };
  const take = label => {
    const found = [...open.document.querySelectorAll('.menu.float .menu-row')]
      .find(r => r.textContent.trim() === label);
    assert.ok(found, `${label} is offered`);
    found.dispatchEvent(new open.window.Event('click'));
  };

  // Listening is two taps away through the paper's own screen; here it is one hold and one tap.
  await hold(0);
  take('본문 듣기');
  await open.settle();
  assert.equal(open.document.getElementById('listen').hidden, false, 'the voice started from the library');
  open.window.history.back();
  await open.settle();

  // The line that finds the paper again, copied without opening anything.
  let copied = '';
  open.window.navigator = undefined;
  globalThis.navigator = {userAgent: 'test', clipboard: {writeText: async text => { copied = text; }}};
  await hold(0);
  take('인용 복사');
  await open.settle();
  assert.match(copied, /Seo & Kim \(2025\)/, 'the citation went to the clipboard');
  assert.match(open.document.getElementById('toast').textContent, /인용/);

  // Handed over through the phone's own share sheet, with the link rather than the file.
  let shared = null;
  globalThis.navigator = {userAgent: 'test', share: async what => { shared = what; }};
  await hold(0);
  take('공유');
  await open.settle();
  assert.deepEqual(shared, {title: 'Retron Septu defence', url: 'https://doi.org/10.1126/science.abc1234'});
  globalThis.navigator = {userAgent: 'test'};
});

test('several papers are picked at once and marked together', async () => {
  const server = fakeServer();
  const open = await boot({server});
  await open.settle();
  const rows = () => [...open.document.querySelectorAll('#list .row.paper')];
  const tap = node => node.dispatchEvent(new open.window.Event('click', {bubbles: true}));
  const $id = id => open.document.getElementById(id);

  // The way in is the paper's own menu, as it is on this phone.
  const event = new open.window.Event('touchstart', {bubbles: true});
  event.touches = [{clientX: 40, clientY: 200}];
  rows()[0].dispatchEvent(event);
  await new Promise(r => setTimeout(r, 560));
  // The finger lifting off the hold is a tap the row swallows; then the menu is used.
  rows()[0].dispatchEvent(new open.window.Event('click', {bubbles: true}));
  [...open.document.querySelectorAll('.menu.float .menu-row')]
    .find(r => r.textContent.trim() === '여러 개 선택').dispatchEvent(new open.window.Event('click'));
  await open.settle();

  assert.equal(open.document.getElementById('main').classList.contains('picking'), true);
  assert.equal($id('pickbar').hidden, false, 'what can be done to them is along the bottom');
  assert.equal($id('statusbar').hidden, true, 'and the usual bar steps aside');
  assert.equal($id('btn-sort').hidden, true, 'as do the two buttons at the top');
  assert.equal($id('btn-picked').hidden, false, 'with the way out in their place');
  assert.equal($id('count').textContent, '1편 선택', 'the one it was begun from is already picked');
  assert.ok(rows()[0].querySelector('.pick-mark.on'), 'and says so');
  assert.ok(!rows()[1].querySelector('.pick-mark.on'), 'the others do not');

  // A finger across a row is not a mark while a shelf is being picked.
  const across = (type, x) => {
    const event = new open.window.Event(type, {bubbles: true});
    event.touches = [{clientX: x, clientY: 300}];
    rows()[1].dispatchEvent(event);
  };
  across('touchstart', 200); across('touchmove', 90);
  assert.equal(rows()[1].querySelector('.face').style.transform, '', 'the row did not budge');
  rows()[1].dispatchEvent(new open.window.Event('touchend', {bubbles: true}));
  await open.settle();
  assert.equal(server.sent.filter(r => r.method === 'PATCH').length, 0, 'and nothing was marked');

  // A tap picks rather than opens.
  tap(rows()[1]);
  assert.equal($id('count').textContent, '2편 선택');
  assert.equal($id('detail').hasAttribute('hidden'), true, 'and nothing was opened');
  tap(rows()[1]);
  assert.equal($id('count').textContent, '1편 선택', 'tapped again it is let go');
  tap(rows()[1]);

  // Marked together: one write per paper, each against the paper as the server has it.
  tap($id('pick-mark'));
  const marks = [...open.document.querySelectorAll('.menu.float .menu-row')].map(r => r.textContent.trim());
  assert.deepEqual(marks, ['안 읽음', '읽는 중', '완료', '표시 없음']);
  [...open.document.querySelectorAll('.menu.float .menu-row')]
    .find(r => r.textContent.trim() === '완료').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  const writes = server.sent.filter(r => r.method === 'PATCH');
  assert.equal(writes.length, 2, 'two papers, two writes');
  for (const write of writes) {
    assert.deepEqual(write.body.tags.map(t => t.tag).filter(t => t.startsWith('/')), ['/done']);
  }
  assert.match($id('toast').textContent, /2편을 완료로 표시했습니다/);
  // And the picking is over, because the thing it was for has been done.
  assert.equal(open.document.getElementById('main').classList.contains('picking'), false);
  assert.equal($id('statusbar').hidden, false);
  assert.equal($id('count').textContent, '3편', 'the count is the library again');
});

test('a mark can be taken back, one paper or a whole shelf of them', async () => {
  const server = fakeServer();
  const open = await boot({server});
  await open.settle();
  const toast = open.document.getElementById('toast');
  const rows = () => [...open.document.querySelectorAll('#list .row.paper')];

  // One paper, pushed aside: the line that says so carries the way back.
  const row = rows()[0];                       // Retron Septu, 읽는 중
  const touch = (type, x) => {
    const event = new open.window.Event(type, {bubbles: true});
    event.touches = [{clientX: x, clientY: 200}];
    row.dispatchEvent(event);
  };
  touch('touchstart', 200); touch('touchmove', 100);
  row.dispatchEvent(new open.window.Event('touchend', {bubbles: true}));
  await open.settle();
  assert.match(toast.textContent, /완료/);
  const undo = toast.querySelector('.undo');
  assert.ok(undo, 'the way back is offered');
  assert.ok(open.document.querySelector('#list .flag.done'), 'it was marked');

  undo.dispatchEvent(new open.window.Event('click'));
  await open.settle();
  const back = server.sent.filter(r => r.method === 'PATCH').pop();
  assert.deepEqual(back.body.tags.map(t => t.tag).filter(t => t.startsWith('/')), ['/reading'],
    'and what it was before is what it is again');
  assert.match(toast.textContent, /읽는 중으로 되돌렸습니다/);
  assert.ok(!toast.querySelector('.undo'), 'and undoing an undo is not offered');

  // A whole shelf: each paper back to what it was, not all to one thing.
  const event = new open.window.Event('touchstart', {bubbles: true});
  event.touches = [{clientX: 40, clientY: 200}];
  rows()[0].dispatchEvent(event);
  await new Promise(r => setTimeout(r, 560));
  rows()[0].dispatchEvent(new open.window.Event('click', {bubbles: true}));
  [...open.document.querySelectorAll('.menu.float .menu-row')]
    .find(r => r.textContent.trim() === '여러 개 선택').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  open.document.getElementById('pick-all').dispatchEvent(new open.window.Event('click'));
  open.document.getElementById('pick-mark').dispatchEvent(new open.window.Event('click'));
  [...open.document.querySelectorAll('.menu.float .menu-row')]
    .find(r => r.textContent.trim() === '완료').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.match(toast.textContent, /3편을 완료로 표시했습니다/);
  server.sent.length = 0;
  toast.querySelector('.undo').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  const writes = server.sent.filter(r => r.method === 'PATCH');
  assert.equal(writes.length, 3, 'one write per paper on the way back too');
  const put = writes.map(w => w.body.tags.map(t => t.tag).filter(t => t.startsWith('/')).join('')).sort();
  assert.deepEqual(put, ['/done', '/reading', '/unread'],
    'each one back to what it was, not all three to one thing');
  assert.match(toast.textContent, /3편을 되돌렸습니다/);
});

test('picking the whole library, and letting it all go again', async () => {
  const server = fakeServer();
  const open = await boot({server});
  await open.settle();
  const $id = id => open.document.getElementById(id);
  const event = new open.window.Event('touchstart', {bubbles: true});
  event.touches = [{clientX: 40, clientY: 200}];
  open.document.querySelector('#list .row.paper').dispatchEvent(event);
  await new Promise(r => setTimeout(r, 560));
  open.document.querySelector('#list .row.paper').dispatchEvent(new open.window.Event('click', {bubbles: true}));
  [...open.document.querySelectorAll('.menu.float .menu-row')]
    .find(r => r.textContent.trim() === '여러 개 선택').dispatchEvent(new open.window.Event('click'));
  await open.settle();

  $id('pick-all').dispatchEvent(new open.window.Event('click'));
  assert.equal($id('count').textContent, '3편 선택', 'all of what is being looked at');
  assert.equal($id('pick-all').textContent, '해제', 'and the button turns into the way back');
  assert.equal(open.document.querySelectorAll('#list .pick-mark.on').length, 3);
  $id('pick-all').dispatchEvent(new open.window.Event('click'));
  assert.equal($id('count').textContent, '선택', 'nothing picked');
  assert.equal($id('pick-mark').disabled, true, 'and nothing to do with it');

  // 별점 gives all of them the same number of stars.
  $id('pick-all').dispatchEvent(new open.window.Event('click'));
  $id('pick-rate').dispatchEvent(new open.window.Event('click'));
  const stars = [...open.document.querySelectorAll('.menu.float .menu-row')].map(r => r.textContent.trim());
  assert.deepEqual(stars, ['★★★★★', '★★★★', '★★★', '★★', '★', '별점 없음']);
  [...open.document.querySelectorAll('.menu.float .menu-row')]
    .find(r => r.textContent.trim() === '★★★').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  const writes = server.sent.filter(r => r.method === 'PATCH');
  assert.equal(writes.length, 3);
  for (const write of writes) assert.match(write.body.extra, /^Rating: 3$|\nRating: 3|Rating: 3/);
  assert.match($id('toast').textContent, /3편을 3점을 주었습니다|3편을/);

  // And the way out puts everything back.
  assert.equal($id('btn-picked').hidden, true);
  assert.equal($id('btn-sync').hidden, false);
});

test('a menu dims what is behind it and leaves its own row lit', async () => {
  const open = await boot();
  await open.settle();
  const row = open.document.querySelectorAll('#list .row.paper')[0];
  const touch = (type, x = 40, y = 200) => {
    const event = new open.window.Event(type, {bubbles: true});
    event.touches = [{clientX: x, clientY: y}];
    row.dispatchEvent(event);
  };
  touch('touchstart');
  await new Promise(r => setTimeout(r, 560));
  assert.ok(open.document.querySelector('.menu.float'), 'the marks are offered');
  assert.ok(open.document.querySelector('body > .scrim'), 'and everything else is dimmed');
  assert.equal(row.classList.contains('lifted-row'), true, 'but not the row being asked about');

  // Answered, and the screen is itself again.
  open.document.querySelector('.menu.float .menu-row').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.ok(!open.document.querySelector('body > .scrim'), 'the dimming goes with the menu');
  assert.ok(!open.document.querySelector('.lifted-row'), 'and so does the lift');

  // A menu put away by a tap elsewhere leaves nothing behind either.
  touch('touchstart');
  await new Promise(r => setTimeout(r, 560));
  open.document.getElementById('count').dispatchEvent(new open.window.Event('click', {bubbles: true}));
  assert.ok(!open.document.querySelector('body > .scrim'));
  assert.ok(!open.document.querySelector('.lifted-row'));
  // The sort menu hangs off a button and lifts nothing, since nothing is being asked about.
  open.document.getElementById('btn-sort').dispatchEvent(new open.window.Event('click'));
  assert.ok(open.document.querySelector('.menu.float'));
  assert.ok(!open.document.querySelector('.lifted-row'), 'a menu about the whole list lifts no row');
});

test('a mouse asking for the marks does not swallow the next real tap', async () => {
  const open = await boot();
  await open.settle();
  const row = open.document.querySelectorAll('#list .row.paper')[0];
  // A right-click asks the same question a held finger does, but it ends in no tap at all.
  row.dispatchEvent(new open.window.Event('contextmenu', {bubbles: true}));
  assert.ok(open.document.querySelector('.menu.float'), 'the marks are offered');
  open.document.querySelector('.menu.float').remove();
  // A flag left standing would eat the next tap; a moment that has passed does not.
  await new Promise(r => setTimeout(r, 760));
  row.dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle();
  assert.equal(open.document.getElementById('detail').hasAttribute('hidden'), false, 'the paper opens');
});

test('the library answers for every row, including the ones scrolled into view later', async () => {
  const server = fakeServer({items: MANY});
  const open = await boot({server});
  await open.settle();
  const list = open.document.getElementById('list');
  // Scrolled to the end of what is drawn, so the next pages are drawn too.
  Object.defineProperty(list, 'scrollTop', {value: 0, configurable: true, writable: true});
  Object.defineProperty(list, 'clientHeight', {value: 800, configurable: true});
  Object.defineProperty(list, 'scrollHeight', {value: 1000, configurable: true});
  for (let i = 0; i < 3; i++) { list.dispatchEvent(new open.window.Event('scroll')); await open.settle(2); }
  const rows = [...open.document.querySelectorAll('#list .row.paper')];
  assert.ok(rows.length > 60, 'there are rows the first draw did not make');
  const late = rows[rows.length - 1];

  /* A finger lands on the title, not on the row's own box, so the gesture has to be answered for
     whatever inside the row it started on. */
  const on = late.querySelector('h2');
  assert.ok(on, 'the title is what a finger actually touches');
  const touch = (type, x) => {
    const event = new open.window.Event(type, {bubbles: true});
    event.touches = [{clientX: x, clientY: 400}];
    on.dispatchEvent(event);
  };
  touch('touchstart', 200);
  touch('touchmove', 100);
  on.dispatchEvent(new open.window.Event('touchend', {bubbles: true}));
  await open.settle();
  const write = server.sent.filter(r => r.method === 'PATCH').pop();
  assert.ok(write, 'a row drawn long after the list was wired is marked all the same');
  assert.deepEqual(write.body.tags.map(t => t.tag).filter(t => t.startsWith('/')), ['/done']);
  /* And nothing is hung on a paper's own row to make that work: drawRow returns a row with no
     listeners on it, which is the whole point — a library scrolled to its end would otherwise be
     carrying a listener for every gesture times every paper. */
  const draws = /function drawRow\(item, list\) \{([\s\S]*?)\n\}/.exec(read('app.js'));
  assert.ok(draws, 'drawRow is there to be read');
  assert.ok(!/addEventListener/.test(draws[1]), 'and hangs nothing on the row it draws');
});

test('the swipe that marked a paper does not also open it', async () => {
  const open = await boot();
  await open.settle();
  const row = open.document.querySelectorAll('#list .row')[1];
  const touch = (type, x) => { const e = new open.window.Event(type, {bubbles: true}); e.touches = [{clientX: x, clientY: 200}]; row.dispatchEvent(e); };
  touch('touchstart', 200); touch('touchmove', 100);
  row.dispatchEvent(new open.window.Event('touchend', {bubbles: true}));
  row.dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle(6);
  assert.equal(open.document.getElementById('detail').hasAttribute('hidden'), true, 'the paper stayed shut');
});

test('a change made far down the library leaves the reader where they were', async () => {
  const server = fakeServer({items: MANY});
  const open = await boot({server});
  await open.settle();
  const list = open.document.getElementById('list');
  /* A real list loses its place the moment it is emptied: the scroll has nothing left to be
     measured against. linkedom keeps whatever it is told, so the phone's own behaviour is put
     back here, or this would pass however the app behaved. */
  let at = 0;
  const text = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Object.getPrototypeOf(list)), 'textContent')
    || Object.getOwnPropertyDescriptor(Object.getPrototypeOf(list), 'textContent');
  Object.defineProperty(list, 'scrollTop', {get: () => at, set: v => { at = Number(v) || 0; }, configurable: true});
  Object.defineProperty(list, 'textContent', {
    get: () => text.get.call(list),
    set: value => { if (!value) at = 0; text.set.call(list, value); },
    configurable: true
  });
  // Scrolled a long way in, with more drawn than a screenful.
  list.scrollHeight = 40000; list.clientHeight = 700;
  for (let i = 0; i < 4; i++) { list.dispatchEvent(new open.window.Event('scroll')); await open.settle(2); }
  list.scrollTop = 2400;
  const drawn = open.document.querySelectorAll('#list .row').length;
  const row = open.document.querySelectorAll('#list .row')[9];
  const touch = type => { const e = new open.window.Event(type, {bubbles: true}); e.touches = [{clientX: 40, clientY: 400}]; row.dispatchEvent(e); };
  touch('touchstart');
  await new Promise(r => setTimeout(r, 560));
  const done = [...open.document.querySelectorAll('.menu.float .menu-row')].find(b => b.textContent.includes('완료'));
  done.dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(list.scrollTop, 2400, 'the list did not jump back to the first paper');
  assert.equal(open.document.querySelectorAll('#list .row').length, drawn, 'and as much of it is still drawn');
});

/* A library whose titles spread over twenty letters, Hangul and Latin, five papers each — more
   than one page of the list, so reaching the last letter means drawing the rest of it. */
const LETTERS = ['가', '나', '다', '라', '마', '바', '사', '아', '자', '차',
                 '카', '타', '파', '하', 'Alpha', 'Beta', 'Gamma', 'Delta', 'Omega', 'Zeta'];
const SPREAD = LETTERS.flatMap((word, g) => Array.from({length: 5}, (_, i) => ({
  key: `S${g}-${i}`, version: 10 + g * 5 + i,
  data: {key: `S${g}-${i}`, version: 10 + g * 5 + i, itemType: 'journalArticle',
    title: `${word} ${i} 논문`, date: '2026', dateAdded: '2026-01-01T00:00:00Z',
    dateModified: '2026-10-01T00:00:00Z', creators: [], publicationTitle: 'Science',
    tags: [], collections: [], extra: ''}})));

test('a long library carries landmarks down its right edge, and a finger on them moves it', async () => {
  const open = await boot({server: fakeServer({items: SPREAD}),
    stored: {'np.user': '90000001', 'np.key': 'k'.repeat(24), 'np.sort': 'title'}});
  await open.settle();
  const rail = open.document.getElementById('rail');
  assert.equal(rail.hidden, false, 'a library this long is offered the rail');
  const steps = () => [...rail.querySelectorAll('.step')];
  assert.equal(steps().length, 20, 'one landmark per letter');
  assert.deepEqual(steps().map(s => s.textContent.length), Array(20).fill(1), 'each of one character');
  assert.ok(steps().some(s => /[ㄱ-ㅎ]/.test(s.textContent)), 'Hangul is filed under its leading consonant');

  // The place is taken from the rail's own height, so the fake phone need only say how tall it is.
  rail.getBoundingClientRect = () => ({top: 100, height: 240, bottom: 340, left: 0, right: 27, width: 27});
  const touch = (type, y) => {
    const event = new open.window.Event(type);
    event.touches = [{clientX: 20, clientY: y}];
    rail.dispatchEvent(event);
  };
  const names = steps().map(s => s.textContent);
  // Nine tenths of the way down the rail is the nineteenth of twenty landmarks.
  touch('touchstart', 100 + 240 * 0.92);
  await open.settle(4);
  assert.equal(rail.classList.contains('held'), true, 'the rail says it is being used');
  const now = rail.querySelector('.now');
  assert.ok(now.textContent, 'and says in full what the finger is over');
  assert.equal(steps()[18].classList.contains('on'), true, 'the landmark under the finger is the lit one');
  assert.equal(now.textContent, names[18], 'and the bubble names that same landmark');
  // Reaching it meant drawing the rest of a list that only had its first page: the heading is there.
  const heads = [...open.document.querySelectorAll('#list .group')].map(h => h.querySelector('span').textContent);
  assert.ok(heads.includes(now.textContent), `the library was drawn as far as ${now.textContent}`);
  assert.ok(open.document.querySelectorAll('#list .row.paper').length > 60, 'which is more than one page');

  rail.dispatchEvent(new open.window.Event('touchend'));
  assert.equal(rail.classList.contains('held'), false, 'and lets go');
  assert.equal(steps().filter(s => s.classList.contains('on')).length, 0);
});

test('the landmarks are only offered where they would mean something', async () => {
  // Three papers: there is nothing to get lost in.
  const small = await boot();
  await small.settle();
  assert.equal(small.document.getElementById('rail').hidden, true, 'a short library has no rail');

  // Dates have no one-character name, so the orders that group by date go without.
  const dated = await boot({server: fakeServer({items: MANY}),
    stored: {'np.user': '90000001', 'np.key': 'k'.repeat(24), 'np.sort': 'added'}});
  await dated.settle();
  assert.equal(dated.document.getElementById('rail').hidden, true, '최근 추가 has no rail');

  // Years do: the last two digits of each.
  const byYear = await boot({server: fakeServer({items: MANY}),
    stored: {'np.user': '90000001', 'np.key': 'k'.repeat(24), 'np.sort': 'year'}});
  await byYear.settle();
  const rail = byYear.document.getElementById('rail');
  assert.equal(rail.hidden, false, '연도 does');
  const steps = [...rail.querySelectorAll('.step')];
  assert.ok(steps.length >= 6 && steps.length <= 24, `between six and twenty-four landmarks, not ${steps.length}`);
  for (const step of steps) assert.match(step.textContent, /^\d{2}$/, 'a year is its last two digits');
});

test('the bar at the top is the way back to the top of the library', async () => {
  const open = await boot({server: fakeServer({items: MANY})});
  await open.settle();
  const list = open.document.getElementById('list');
  let at = 1800;
  Object.defineProperty(list, 'scrollTop', {get: () => at, set: v => { at = Number(v) || 0; }, configurable: true});
  const tap = on => on.dispatchEvent(new open.window.Event('click', {bubbles: true}));

  // The count beside the name is part of the bar, not a thing of its own.
  tap(open.document.getElementById('count'));
  assert.equal(list.scrollTop, 0, 'a tap anywhere on the bar goes back to the top');

  // The two buttons standing in it are still buttons.
  at = 1800;
  tap(open.document.getElementById('btn-sort'));
  assert.equal(list.scrollTop, 1800, 'the sort button is not the title');
  assert.ok(open.document.querySelector('.menu.float'), 'it opens the order instead');
});

test('the bar along the bottom says whether the library is current, and whether the phone can reach anything', async () => {
  const open = await boot();
  await open.settle();
  const said = () => open.document.getElementById('sync-state').textContent;
  assert.match(said(), /갱신|최신/, 'what the sync just did, while it is still news');

  // The phone loses its signal: that is the state, not an error to be waited for.
  globalThis.navigator = {userAgent: 'test', onLine: false};
  open.window.dispatchEvent(new open.window.Event('offline'));
  assert.equal(said(), '오프라인');
  globalThis.navigator = {userAgent: 'test', onLine: true};
  open.window.dispatchEvent(new open.window.Event('online'));
  await open.settle();
  assert.match(said(), /마지막 업데이트/, 'and back again when it returns');
  globalThis.navigator = {userAgent: 'test'};

  // An hour-old library says so in hours, and one never synced says that.
  const old = await boot({stored: {'np.user': '90000001', 'np.key': 'k'.repeat(24),
    'np.synced': String(Date.now() - 3 * 3600_000)}});
  await old.settle();
  globalThis.navigator = {userAgent: 'test', onLine: true};
  old.window.dispatchEvent(new old.window.Event('online'));
  await old.settle();
  assert.match(old.document.getElementById('sync-state').textContent, /마지막 업데이트/);
  globalThis.navigator = {userAgent: 'test'};
});

test('a keyboard, for the iPad with one attached', async () => {
  const {open} = await openListening();
  const key = (name, on = open.window) => {
    const event = new open.window.Event('keydown');
    event.key = name;
    let stopped = false;
    event.preventDefault = () => { stopped = true; };
    on.dispatchEvent(event);
    return stopped;
  };
  // Space is play and pause, wherever a paper is being read.
  assert.equal(key(' '), true, 'space is taken');
  await open.settle();
  assert.equal(open.speech.queue.length > 0, true, 'the voice started');
  open.speech.start();
  await open.settle();
  assert.equal(open.document.getElementById('listen-play').getAttribute('aria-label'), '일시정지');
  key(' ');
  await open.settle();
  assert.equal(open.document.getElementById('listen-play').getAttribute('aria-label'), '재생', 'and stopped');

  // The arrows are the sentence either side.
  const at = () => open.storage.get('np.at.AAA');
  key('ArrowRight');
  open.speech.start();
  await open.settle();
  assert.equal(at(), '1', 'forward one sentence');
  key('ArrowLeft');
  open.speech.start();
  await open.settle();
  assert.equal(at(), '0', 'and back again');

  // Escape leaves the screen; on the library, a slash is the search box.
  key('Escape');
  await open.settle();
  assert.equal(open.document.getElementById('listen').hidden, true, 'escape closed the transcript');
  key('Escape');                      // and the paper's own screen under it
  await open.settle();
  assert.equal(open.document.getElementById('detail').hasAttribute('hidden'), true);
  let focused = null;
  open.document.getElementById('q').focus = () => { focused = 'q'; };
  key('/');
  assert.equal(focused, 'q', 'a slash is the search box');
  key('f');
  assert.equal(focused, 'q', 'and so is f, as it is in a browser');

  // Nothing fires while something is being typed into.
  focused = null;
  Object.defineProperty(open.document, 'activeElement',
    {value: open.document.getElementById('q'), configurable: true});
  assert.equal(key(' '), false, 'a space typed into a box is a space');
  assert.equal(key('/'), false);
});

test('a search shows what matched, where it matched', async () => {
  const open = await boot();
  await open.settle();
  const {markTerms} = await import(new URL(`../app.js?boot=${boots}`, here));
  const marked = (text, terms) => {
    const node = open.document.createElement('p');
    markTerms(node, text, terms);
    return [...node.childNodes].map(n => (n.tagName === 'B' ? `[${n.textContent}]` : n.textContent)).join('');
  };
  assert.equal(marked('Retron Septu defence', ['septu']), 'Retron [Septu] defence');
  assert.equal(marked('Retron Septu defence', []), 'Retron Septu defence', 'nothing searched, nothing marked');
  assert.equal(marked('', ['x']), '');
  assert.equal(marked('Phage phage', ['phage']), '[Phage] [phage]', 'every time it appears');
  // Folded, so an accent in the text is still found by a plain letter.
  assert.equal(marked('Müller and Muller', ['muller']), '[Müller] and [Muller]');
  // Two words that overlap in the text are one mark, not two nested ones.
  assert.equal(marked('defences', ['defence', 'ences']), '[defences]');
  // Korean is not taken apart by the folding, so the indexes still line up.
  assert.equal(marked('박테리아 면역 체계', ['면역']), '박테리아 [면역] 체계');

  // And it is the rows of the library that show it.
  const box = open.document.getElementById('q');
  box.value = 'retron';
  box.dispatchEvent(new open.window.Event('input'));
  await open.settle();
  const row = open.document.querySelector('#list .row.paper');
  assert.equal(row.querySelector('h2 b').textContent, 'Retron', 'the title says what matched');
  // An author matched shows in the line that has the author in it, not in the title.
  box.value = 'hong';
  box.dispatchEvent(new open.window.Event('input'));
  await open.settle();
  const other = open.document.querySelector('#list .row.paper');
  assert.equal(other.querySelector('h2 b'), null, 'nothing in the title matched');
  assert.equal(other.querySelector('.meta b').textContent, 'Hong');
});

test('the search box remembers what has been searched for before', async () => {
  const open = await boot();
  await open.settle();
  const box = open.document.getElementById('q');
  const cancel = open.document.getElementById('q-cancel');
  const panel = open.document.getElementById('recent');
  const list = open.document.getElementById('list');
  // linkedom has no focus of its own, so the field says it is the active one.
  const focus = node => Object.defineProperty(open.document, 'activeElement', {value: node, configurable: true});

  assert.equal(cancel.hidden, true, 'nothing to cancel until the box is open');
  focus(box);
  box.dispatchEvent(new open.window.Event('focus'));
  assert.equal(cancel.hidden, false, 'open, and there is a way out of searching');
  assert.equal(panel.hidden, true, 'but nothing has been searched for yet');

  // Searched for, then left: that is a search worth remembering.
  box.value = 'retron';
  box.dispatchEvent(new open.window.Event('input'));
  await open.settle();
  assert.equal(panel.hidden, true, 'what was typed is not in the way of the answer');
  focus(open.document.body);
  box.dispatchEvent(new open.window.Event('blur'));
  await open.settle();
  assert.deepEqual(JSON.parse(open.storage.get('np.recent')), ['retron']);

  // A second one goes in front of the first, and a keystroke is not a search.
  box.value = 'phage'; box.dispatchEvent(new open.window.Event('input'));
  await open.settle();
  box.dispatchEvent(new open.window.Event('blur'));
  await open.settle();
  box.value = 'p'; box.dispatchEvent(new open.window.Event('input'));
  await open.settle();
  box.dispatchEvent(new open.window.Event('blur'));
  await open.settle();
  assert.deepEqual(JSON.parse(open.storage.get('np.recent')), ['phage', 'retron']);

  // Opened again on an empty box: they stand over the library, newest first.
  box.value = ''; state_q(box, open);
  focus(box);
  box.dispatchEvent(new open.window.Event('focus'));
  assert.equal(panel.hidden, false, 'they are offered');
  assert.equal(list.hidden, true, 'over the library, not under it');
  assert.deepEqual([...panel.querySelectorAll('.recent-row h2')].map(h => h.textContent), ['phage', 'retron']);

  // One of them taps straight back into that search.
  panel.querySelector('.recent-row .face').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(box.value, 'phage');
  assert.equal(panel.hidden, true, 'and the panel gets out of the way');
  assert.equal(list.hidden, false);

  // And one of them can be forgotten.
  box.value = ''; state_q(box, open);
  focus(box);
  box.dispatchEvent(new open.window.Event('focus'));
  panel.querySelector('.recent-row .x').dispatchEvent(new open.window.Event('click'));
  assert.deepEqual(JSON.parse(open.storage.get('np.recent')), ['retron']);
  assert.deepEqual([...panel.querySelectorAll('.recent-row h2')].map(h => h.textContent), ['retron']);

  // 취소 means out of searching altogether.
  box.value = 'zzz'; box.dispatchEvent(new open.window.Event('input'));
  await open.settle();
  cancel.dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(box.value, '');
  assert.equal(cancel.hidden, true);
  assert.equal(open.document.querySelectorAll('#list .row.paper').length, 3, 'the library is back');
});
// The field's value and the app's idea of it are set together, as typing does.
function state_q(box, open) { box.dispatchEvent(new open.window.Event('input')); }

test('changing what is being looked at starts the list again from the top', async () => {
  const open = await boot({server: fakeServer({items: MANY})});
  await open.settle();
  const list = open.document.getElementById('list');
  let at = 0;
  Object.defineProperty(list, 'scrollTop', {get: () => at, set: v => { at = Number(v) || 0; }, configurable: true});
  const deep = () => { at = 4200; };
  const tap = node => node.dispatchEvent(new open.window.Event('click', {bubbles: true}));
  const filter = label => [...open.document.querySelectorAll('#filters button')].find(b => b.textContent === label);

  // Three hundred papers down one list is nowhere in particular in another.
  deep();
  tap(filter('완료'));
  await open.settle();
  assert.equal(list.scrollTop, 0, 'a different filter starts at the top');

  deep();
  tap(filter('전체'));
  await open.settle();
  assert.equal(list.scrollTop, 0);

  // So does a different order.
  deep();
  tap(open.document.getElementById('btn-sort'));
  [...open.document.querySelectorAll('.menu.float .menu-row')]
    .find(r => r.textContent.trim() === '제목').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(list.scrollTop, 0, 'a different order starts at the top');

  // And so does a search, and clearing one.
  deep();
  const box = open.document.getElementById('q');
  box.value = 'number 7';
  box.dispatchEvent(new open.window.Event('input'));
  await open.settle();
  assert.equal(list.scrollTop, 0);
});

test('a library narrowed to nothing offers the way back out of it', async () => {
  const open = await boot();
  await open.settle();
  const box = open.document.getElementById('q');
  box.value = 'zzzz nothing matches this';
  box.dispatchEvent(new open.window.Event('input'));
  await open.settle();
  const empty = open.document.querySelector('#list .empty');
  assert.ok(empty, 'the screen says so');
  assert.ok(empty.querySelector('.empty-mark svg'), 'with a mark rather than a bare line of text');
  assert.match(empty.textContent, /찾는 논문이 없습니다/);
  const out = empty.querySelector('button');
  assert.equal(out.textContent, '검색과 필터 지우기', 'and a way out');
  out.dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(box.value, '', 'the search is cleared');
  assert.equal(open.document.querySelectorAll('#list .row.paper').length, 3, 'and the library is back');

  // A filter can empty it too, and the same button clears that.
  const done = [...open.document.querySelectorAll('#filters button')].find(b => b.textContent === '완료');
  done.dispatchEvent(new open.window.Event('click'));
  await open.settle();
  // One paper is 완료, so narrow further until nothing is left.
  box.value = 'zzzz';
  box.dispatchEvent(new open.window.Event('input'));
  await open.settle();
  open.document.querySelector('#list .empty button').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(open.document.querySelectorAll('#list .row.paper').length, 3, 'both are cleared at once');
  assert.equal(open.document.querySelector('#filters button[aria-pressed="true"]').textContent, '전체',
    'and the filter row says so');
});

test('pulling the library down asks for it again, and the ring turns until it has arrived', async () => {
  const server = fakeServer();
  const open = await boot({server});
  await open.settle();
  const list = open.document.getElementById('list');
  const mark = open.document.querySelector('#main .pull');
  assert.ok(mark, 'the ring sits above the list, so it pushes rather than covers');
  const touch = (type, y) => {
    const event = new open.window.Event(type);
    event.touches = [{clientX: 100, clientY: y}];
    list.dispatchEvent(event);
  };
  list.scrollTop = 0;
  server.sent.length = 0;

  // Pulled a little: it shows, but letting go asks for nothing.
  touch('touchstart', 100);
  touch('touchmove', 140);
  assert.equal(mark.classList.contains('on'), true, 'it follows the finger');
  assert.equal(mark.classList.contains('pulling'), true, 'exactly, with no easing in the way');
  assert.equal(mark.classList.contains('ready'), false, 'and does not yet say it would go');
  list.dispatchEvent(new open.window.Event('touchend'));
  await open.settle(4);
  assert.equal(server.sent.length, 0, 'a short pull asks for nothing');
  assert.equal(mark.style.getPropertyValue('--pull'), '0px', 'and shuts again');

  // Pulled far enough, and it is full round by the time letting go would mean it.
  touch('touchstart', 100);
  touch('touchmove', 240);
  assert.equal(mark.classList.contains('ready'), true, 'it says letting go would go');
  assert.equal(mark.style.getPropertyValue('--turn'), '290deg', 'the ring is full');
  list.dispatchEvent(new open.window.Event('touchend'));
  assert.equal(mark.classList.contains('busy'), true, 'and it keeps turning where it is');
  assert.equal(mark.style.getPropertyValue('--pull'), '44px', 'held open while it does');
  await open.settle();
  assert.ok(server.sent.some(r => /\/items\?/.test(r.path)), 'the library was asked for again');
  assert.equal(mark.classList.contains('busy'), false, 'and it stops once the library has arrived');
  assert.equal(mark.style.getPropertyValue('--pull'), '0px');

  // A list already scrolled is being read, not refreshed.
  list.scrollTop = 300;
  server.sent.length = 0;
  touch('touchstart', 100);
  touch('touchmove', 240);
  list.dispatchEvent(new open.window.Event('touchend'));
  await open.settle(4);
  assert.equal(server.sent.length, 0, 'the gesture belongs to the top of the list only');
});

test('a first sync of thousands says how much has arrived, not just that something is happening', async () => {
  const open = await boot({server: fakeServer({items: MANY})});
  await open.settle();
  const {showSyncBar} = await import(new URL(`../app.js?boot=${boots}`, here));
  const bar = open.document.getElementById('syncbar');
  const share = () => Number(bar.style.getPropertyValue('--done'));
  // A fake server answers in no time, so the middle of a sync is asked for rather than caught.
  assert.equal(bar.hidden, true, 'nothing to wait for, nothing drawn');
  showSyncBar(120, 900);
  assert.equal(bar.hidden, false, 'while it is arriving, the line is drawn');
  assert.ok(Math.abs(share() - 120 / 900) < 0.01, 'as the share that has arrived');
  showSyncBar(600, 900);
  assert.ok(share() > 0.6, 'and it grows with it');
  showSyncBar(900, 900);
  assert.equal(bar.hidden, true, 'and goes when there is nothing left to wait for');
  // Something always shows, so a line that has only just started is not an invisible one.
  showSyncBar(0, 900);
  assert.ok(share() > 0, 'a sync that has just begun still draws something');
  // A library that fits in one page has nothing to wait for.
  showSyncBar(10, 40);
  assert.equal(bar.hidden, true);
  showSyncBar(0, 0);
  assert.equal(bar.hidden, true);
  assert.match(read('app.css'), /\.syncbar i \{[^}]*scaleX\(var\(--done,0\)\)/, 'drawn by a transform, not a width');
});

test('the refresh button says, by turning, that something is happening', async () => {
  const open = await boot();
  await open.settle();
  const button = open.document.getElementById('btn-sync');
  assert.equal(button.classList.contains('spinning'), false, 'and stops when there is not');
  button.dispatchEvent(new open.window.Event('click'));
  assert.equal(button.classList.contains('spinning'), true);
  assert.equal(button.getAttribute('aria-busy'), 'true', 'which is also said out loud');
  await open.settle();
  assert.equal(button.classList.contains('spinning'), false);
  assert.equal(button.getAttribute('aria-busy'), 'false');
});

/* The instruction this app is written under says text keeps 4.5:1 and is at least 11px. Colour is
   the one part of a look that cannot be judged by eye in the dark, so it is measured here: every
   ink, against the card it is written on, and the two quiet ones against the canvas as well,
   because that is where the count and the headings sit. */
const hexToRgb = hex => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16) / 255);
const luminance = hex => {
  const [r, g, b] = hexToRgb(hex).map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const inksIn = block => Object.fromEntries([...block.matchAll(/--([a-z-]+):\s*(#[0-9a-f]{6}|#[0-9a-f]{3})\b/g)]
  .map(m => [m[1], m[2].length === 4 ? '#' + [...m[2].slice(1)].map(c => c + c).join('') : m[2]]));

/* A shadow says nothing on a black canvas: anything lifted off the page needs an edge in the
   dark instead, which is what the two tokens carry. A rule that spells its own shadow out has
   forgotten the dark, so the only ones allowed to are the two that sit on a grey of their own. */
test('anything lifted off the page is lifted by a token, so the dark is not forgotten', () => {
  const css = read('app.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const ownShadow = [];
  for (const m of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const selector = m[1].trim(), body = m[2];
    if (/^:root|^@/.test(selector) || selector.includes('--')) continue;
    for (const shadow of body.matchAll(/box-shadow:\s*([^;]+)/g)) {
      if (!/rgba\(/.test(shadow[1])) continue;
      ownShadow.push(selector.split('\n').pop().trim());
    }
  }
  assert.deepEqual(ownShadow.sort(), ['.mark-row .swatch', '.pdf-page'].sort(),
    `these spell out a shadow of their own: ${ownShadow.join(', ')}`);
  // And both tokens exist in both schemes.
  for (const [scheme, block] of [
    ['light', /:root \{([\s\S]*?)\n\}/.exec(css)[1]],
    ['dark', /@media \(prefers-color-scheme: dark\) \{\n  :root:not\(\[data-theme="light"\]\) \{([\s\S]*?)\n  \}/.exec(css)[1]]
  ]) {
    for (const name of ['lift', 'over']) {
      assert.match(block, new RegExp(`--${name}:`), `${scheme} says what --${name} is`);
    }
  }
  // In the dark they carry an edge, since a shadow there is invisible.
  const dark = /@media \(prefers-color-scheme: dark\) \{\n  :root:not\(\[data-theme="light"\]\) \{([\s\S]*?)\n  \}/.exec(css)[1];
  for (const name of ['lift', 'over']) {
    const value = new RegExp(`--${name}:([^;]+)`).exec(dark)[1];
    assert.match(value, /rgba\(255,255,255/, `--${name} draws an edge in the dark`);
  }
});

test('every ink the app writes in can be read on the paper it is written on', () => {
  const css = read('app.css');
  const schemes = {
    light: inksIn(/:root \{([\s\S]*?)\n\}/.exec(css)[1]),
    dark: inksIn(/@media \(prefers-color-scheme: dark\) \{\n  :root:not\(\[data-theme="light"\]\) \{([\s\S]*?)\n  \}/.exec(css)[1])
  };
  for (const [scheme, ink] of Object.entries(schemes)) {
    assert.ok(ink.card && ink.canvas, `${scheme} says what a card and the canvas are`);
    for (const name of ['ink', 'muted', 'faint', 'link', 'bad', 'good', 'warm']) {
      assert.ok(ink[name], `${scheme} has --${name}`);
      const on = contrast(ink[name], ink.card);
      assert.ok(on >= 4.5, `${scheme}: --${name} on a card is ${on.toFixed(2)}:1, under 4.5`);
    }
    // 1,203편 beside the title, and the headings down the list, are written straight on the canvas.
    for (const name of ['muted', 'faint']) {
      const on = contrast(ink[name], ink.canvas);
      assert.ok(on >= 4.5, `${scheme}: --${name} on the canvas is ${on.toFixed(2)}:1, under 4.5`);
    }
    /* And some of those four are fills rather than ink: what a push aside says it will do, the
       count of what is waiting to be sent. In the dark they are light tints read as ink on black,
       so anything written on top of one has to turn dark — a white word on a pale green pill is
       the sort of thing only a measurement catches. */
    assert.ok(ink['on-fill'], `${scheme} says what is written on a fill`);
    for (const name of ['good', 'link', 'faint', 'warm']) {
      const on = contrast(ink['on-fill'], ink[name]);
      assert.ok(on >= 4.5, `${scheme}: writing on --${name} is ${on.toFixed(2)}:1, under 4.5`);
    }
  }
  // Nothing is written smaller than 11px, whatever it is.
  const sizes = [...css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)].map(m => Number(m[1]));
  assert.equal(sizes.filter(size => size < 11).length, 0, `smallest is ${Math.min(...sizes)}px`);
});

test('how far a paper got is one number, whichever road it got there by', async () => {
  const open = await boot();
  await open.settle();
  const {shareOf} = await import(new URL(`../app.js?boot=${boots}`, here));
  assert.equal(shareOf({heard: 42}), 42, 'the sentences the voice has said');
  assert.equal(shareOf({page: 5, pages: 20}), 25, 'or the pages a finger has turned');
  assert.equal(shareOf({heard: 42, page: 18, pages: 20}), 90, 'whichever is further on');
  assert.equal(shareOf({page: 1, pages: 20}), 0, 'the first page is not progress');
  assert.equal(shareOf({page: 7}), 0, 'and a page out of nothing known is not a share');
  assert.equal(shareOf(), 0);

  // A paper read in the PDF shows its progress in the library, as a heard one does.
  const read1 = await boot({stored: {'np.user': '90000001', 'np.key': 'k'.repeat(24),
    'np.page.BBB': '9', 'np.of.BBB': '12'}});
  await read1.settle();
  const row = [...read1.document.querySelectorAll('#list .row.paper')]
    .find(r => /PET depolymerase/.test(r.textContent));
  assert.match(row.textContent, /75%/, 'three quarters of the way through, from the pages alone');
  assert.ok(row.querySelector('.foot .heard'), 'with the bar that says so');

  // And the paper's own 읽기 card says it in words, both ways if both happened.
  row.dispatchEvent(new read1.window.Event('click', {bubbles: true}));
  await read1.settle();
  const card = [...read1.document.querySelectorAll('#detail .card')]
    .find(c => /읽기/.test(c.querySelector('h3')?.textContent || ''));
  assert.match(card.textContent, /9쪽까지 봄 \(12쪽 중\)/);
  assert.ok(!/들음/.test(card.textContent), 'nothing was heard, so nothing is claimed');
});

test('whichever of the two a paper was left in the middle of is what is offered back', async () => {
  const open = await boot();
  await open.settle();
  const {resumeOf} = await import(new URL(`../app.js?boot=${boots}`, here));
  // Listening: how far through, as a share of the sentences.
  assert.deepEqual(resumeOf({key: 'A', kind: 'listen', heard: 42}),
    {kind: 'listen', said: '이어 듣기 · 42%', label: '이어 듣기', pct: 42});
  assert.equal(resumeOf({key: 'A', kind: 'listen', heard: 0}), null, 'not started is not half done');
  assert.equal(resumeOf({key: 'A', kind: 'listen', heard: 99}), null, 'and finished is not either');
  // Reading: which page, out of how many.
  assert.deepEqual(resumeOf({key: 'A', kind: 'read', page: 5, pages: 20}),
    {kind: 'read', said: '이어 읽기 · 5쪽', label: '이어 읽기', pct: 25});
  assert.equal(resumeOf({key: 'A', kind: 'read', page: 1, pages: 20}), null, 'the first page is not progress');
  assert.equal(resumeOf({key: 'A', kind: 'read', page: 20, pages: 20}), null, 'nor is the last one');
  assert.equal(resumeOf({key: '', kind: 'read', page: 5, pages: 20}), null);
  // A page with no total still carries on, just with no bar to show.
  assert.deepEqual(resumeOf({key: 'A', kind: 'read', page: 5, pages: 0}).pct, 0);

  // On the library, the card says which it was and goes back to that screen.
  const reading = await boot({stored: {'np.user': '90000001', 'np.key': 'k'.repeat(24),
    'np.last': 'BBB', 'np.lastkind': 'read', 'np.page.BBB': '7', 'np.of.BBB': '14'}});
  await reading.settle();
  const card = reading.document.querySelector('#list .resume');
  assert.ok(card, 'it is offered');
  assert.match(card.textContent, /이어 읽기 · 7쪽/);
  assert.ok(card.querySelector('.go.read'), 'with the mark for a page rather than a voice');
  card.querySelector('button').dispatchEvent(new reading.window.Event('click'));
  await reading.settle();
  assert.equal(reading.document.getElementById('paper').hidden, false, 'and it opens the PDF, not the voice');
});

test('a paper left half heard is offered back at the top of the library', async () => {
  const open = await boot({stored: {'np.user': '90000001', 'np.key': 'k'.repeat(24),
    'np.last': 'BBB', 'np.pct.BBB': '42'}});
  await open.settle();
  const card = open.document.querySelector('#list .resume');
  assert.ok(card, 'it is there');
  assert.match(card.textContent, /PET depolymerase/);
  assert.match(card.textContent, /이어 듣기 · 42%/);
  assert.ok(open.document.querySelector('#list .row'), 'and the library is still under it');

  // Under a search or a filter it would be a paper that is not in what is being looked at.
  const box = open.document.getElementById('q');
  box.value = 'retron';
  box.dispatchEvent(new open.window.Event('input'));
  await open.settle();
  // assert.ok rather than assert.equal(…, null): a DOM node in a failure message is walked by
  // node's own inspector until the stack runs out, and the real reason is never printed.
  assert.ok(!open.document.querySelector('#list .resume'), 'so it stays out of the way');

  // A paper heard to the end is finished, not half heard.
  const done = await boot({stored: {'np.user': '90000001', 'np.key': 'k'.repeat(24),
    'np.last': 'BBB', 'np.pct.BBB': '99'}});
  await done.settle();
  assert.ok(!done.document.querySelector('#list .resume'), 'a paper heard to the end is not offered back');

  // Opening one to listen is what makes it the paper to carry on with.
  const fresh = await boot();
  await fresh.settle();
  fresh.document.querySelectorAll('#list .row')[0].dispatchEvent(new fresh.window.Event('click', {bubbles: true}));
  await fresh.settle(10);
  fresh.document.querySelector('#detail .listen-start').dispatchEvent(new fresh.window.Event('click'));
  await fresh.settle(10);
  assert.equal(fresh.storage.get('np.last'), 'AAA');
});

/* Driving mode strips the bar down to a thumb's worth of buttons, and it had stripped away the one
   button that opens the settings — so the voice, the volume and what is read were all behind a door
   that driving mode had taken off its hinges. Someone who leaves driving mode on, which is the point
   of it, could never change any of them. */
test('운전 모드에서도 설정은 열린다: 목소리, 소리, 읽을 범위', async () => {
  const {open} = await openListening();
  const $id = id => open.document.getElementById(id);
  const click = node => node.dispatchEvent(new open.window.Event('click', {bubbles: true}));
  const css = read('app.css');

  click($id('listen-drive'));
  await open.settle();
  assert.equal($id('listen').classList.contains('driving'), true);
  // The door is still there, and nothing in the stylesheet takes it away.
  assert.ok(!/#listen\.driving[^{]*#listen-more[^{]*\{[^}]*display:\s*none/.test(css), 'driving mode hides the settings button');
  assert.match(css, /#listen\.driving #listen-pdf \{ display:none; \}/, 'the PDF button is still put away');

  click($id('listen-more'));
  await open.settle();
  assert.equal($id('listen-extra').hidden, false);
  assert.equal($id('listen-more').getAttribute('aria-expanded'), 'true');
  assert.equal($id('listen').classList.contains('settings'), true, 'so the sheet can carry its own size');
  // The three the reader came for are inside it.
  for (const id of ['listen-voice', 'listen-vol', 'listen-what']) {
    assert.ok($id('listen-extra').contains($id(id)), `${id} is not in the settings sheet`);
  }
  assert.deepEqual([...$id('listen-what').querySelectorAll('button')].map(b => b.textContent), ['본문만', '캡션까지', '참고문헌까지']);
  // Speed comes back while the sheet is open, and goes away again with it.
  assert.match(css, /#listen\.driving:not\(\.settings\) #listen-rate \{ display:none; \}/);
  // Big enough to hit at the wheel: every control in the sheet is sized up while driving.
  assert.match(css, /#listen\.driving #listen-extra \.small-seg button \{[^}]*height:46px/);

  click($id('listen-more'));
  await open.settle();
  assert.equal($id('listen').classList.contains('settings'), false);
});

test('읽을 범위는 세 단계: 본문만, 캡션까지, 참고문헌까지 — 그리고 고른 것이 기억된다', async () => {
  const {open} = await openListening();
  const scope = () => [...open.document.querySelectorAll('#listen-what button')];
  const press = label => { scope().find(b => b.textContent === label).dispatchEvent(new open.window.Event('click')); };
  const lines = () => [...open.document.querySelectorAll('#listen .sent')].map(n => n.textContent);

  assert.deepEqual(scope().map(b => b.textContent), ['본문만', '캡션까지', '참고문헌까지']);
  assert.equal(scope()[0].getAttribute('aria-pressed'), 'true');
  assert.ok(!lines().some(l => /coloured by cluster/.test(l)));
  assert.ok(!lines().some(l => /Nature 500/.test(l)));

  press('캡션까지');
  await open.settle();
  assert.ok(lines().some(l => /coloured by cluster/.test(l)), 'the caption is read');
  assert.ok(!lines().some(l => /Nature 500/.test(l)), 'but not the reference list yet');

  press('참고문헌까지');
  await open.settle();
  assert.ok(lines().some(l => /coloured by cluster/.test(l)), 'each step keeps the one before it');
  assert.ok(lines().some(l => /Nature 500/.test(l)), 'and adds the reference list');
  assert.equal(scope()[2].getAttribute('aria-pressed'), 'true');
  assert.equal(scope().filter(b => b.getAttribute('aria-pressed') === 'true').length, 1);
  assert.equal(open.storage.get('np.reads'), 'references');

  press('본문만');
  await open.settle();
  assert.ok(!lines().some(l => /Nature 500/.test(l)));
  assert.equal(open.storage.get('np.reads'), 'body');
});

test('참고문헌까지 고른 뒤 다음 논문을 열어도 그대로 읽는다', async () => {
  const {open} = await openListening({stored: {'np.user': '90000001', 'np.key': 'k'.repeat(24), 'np.reads': 'references'}});
  assert.equal(open.document.querySelectorAll('#listen-what button')[2].getAttribute('aria-pressed'), 'true');
  const lines = [...open.document.querySelectorAll('#listen .sent')].map(n => n.textContent);
  assert.ok(lines.some(l => /Nature 500/.test(l)), 'the choice carried over to this paper');
});

/* ---- English beside the Korean ---- */
/* The app is written in Korean and the Korean sentence is the key, so a string with no English
   still reads. That makes it easy for a new line to go in with no English and for nobody to notice,
   which is what this checks: every Korean string that can reach the screen has an entry. */
const SCREEN = [
  /text: *'([^'\n]*[가-힣][^'\n]*)'/g, /label: *'([^'\n]*[가-힣][^'\n]*)'/g,
  /title: *'([^'\n]*[가-힣][^'\n]*)'/g, /'aria-label': *'([^'\n]*[가-힣][^'\n]*)'/g,
  /placeholder: *'([^'\n]*[가-힣][^'\n]*)'/g, /toast\('([^'\n]*[가-힣][^'\n]*)'/g,
  /said: *'([^'\n]*[가-힣][^'\n]*)'/g, /\bt\('([^'\n]*[가-힣][^'\n]*)'\)/g,
  /\bT\('([^'\n]*[가-힣][^'\n]*)'/g,
  /html: *'([^'\n]*[가-힣][^'\n]*)'/g,
  // the label beside an id in a list of choices: ['body', '본문만']
  /\['[a-z0-9.-]*', *'([^'\n]*[가-힣][^'\n]*)'[,\]]/g,
  /textContent *= *'([^'\n]*[가-힣][^'\n]*)'/g,
  // a fallback for something the server did not give: … || '제목 없음'
  /\|\| *'([^'\n]*[가-힣][^'\n]*)'/g,
  /\? *'([^'\n]*[가-힣][^'\n]*)' *:/g, /: *'([^'\n]*[가-힣][^'\n]*)';/g,
  // why something could not be done, which a card or a toast passes on, and how far a download has come
  /new Error\([^'\n]*'([^'\n]*[가-힣][^'\n]*)'/g, /^ *[?:] '([^'\n]*[가-힣][^'\n]*)'/gm, /onStep\('([^'\n]*[가-힣][^'\n]*)'/g
];
const koreanOnScreen = () => {
  const found = new Set();
  for (const file of ['app.js', 'play.js', 'list.js', 'files.js']) {
    const source = read(file).replace(/\/\*[\s\S]*?\*\//g, '');
    for (const pattern of SCREEN) for (const m of source.matchAll(pattern)) found.add(m[1]);
  }
  const {document: page} = parseHTML(read('index.html'));
  const walker = page.createTreeWalker(page.body, 4);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.nodeValue.trim();
    if (text && /[가-힣]/.test(text)) found.add(text);
  }
  for (const node of page.body.querySelectorAll('[aria-label],[placeholder],[title],[aria-valuetext]')) {
    for (const name of ['aria-label', 'placeholder', 'title', 'aria-valuetext']) {
      const text = (node.getAttribute(name) || '').trim();
      if (text && /[가-힣]/.test(text)) found.add(text);
    }
  }
  return found;
};

test('every Korean string that reaches the screen has English beside it', async () => {
  const {default: EN} = await import('../en.js');
  const missing = [...koreanOnScreen()].filter(key => typeof EN[key] !== 'string' || !EN[key]);
  assert.deepEqual(missing, [], `these have no English: ${missing.map(s => JSON.stringify(s)).join(', ')}`);
});

test('nothing is translated that the app never says', async () => {
  const {default: EN} = await import('../en.js');
  const said = koreanOnScreen();
  const stale = Object.keys(EN).filter(key => !said.has(key));
  assert.deepEqual(stale, [], `these are translated but never said: ${stale.join(', ')}`);
});

test('a phone set to English gets English, a Korean one Korean, and the choice overrides both', async () => {
  const i18n = await import('../i18n.js');
  const {default: EN} = await import('../en.js');
  i18n.set(EN);
  assert.equal(i18n.use('auto', {language: 'en-GB'}), 'en');
  assert.equal(i18n.t('논문'), 'Papers');
  assert.equal(i18n.use('auto', {language: 'ko-KR'}), 'ko');
  assert.equal(i18n.t('논문'), '논문', 'Korean costs nothing: the table is not consulted');
  assert.equal(i18n.use('en', {language: 'ko-KR'}), 'en', 'the reader can ask for English on a Korean phone');
  assert.equal(i18n.use('ko', {language: 'en-GB'}), 'ko');
  // A browser that says nothing is not a browser; that is the harness, and it keeps the written language.
  assert.equal(i18n.use('auto', {language: ''}), 'ko');
  // A string with no entry is still readable.
  i18n.use('en', {language: 'en'});
  assert.equal(i18n.t('아직 영어가 없는 문장'), '아직 영어가 없는 문장');
  // Counts: the table writes the plural and one is made singular, verb and all.
  i18n.set({...EN, '{0}편이 남았습니다': '{0} papers are left'});
  assert.equal(i18n.T('{0}편', 3), '3 papers');
  assert.equal(i18n.T('{0}편', 1), '1 paper');
  assert.equal(i18n.T('{0}편이 남았습니다', 1), '1 paper is left');
  assert.equal(i18n.T('{0}편이 남았습니다', 12), '12 papers are left');
  // A number that is part of someone's title is not a count.
  assert.equal(i18n.T('다음 논문 · {0}', '1 papers in a title'), 'Next paper · 1 papers in a title');
  i18n.use('ko', {language: 'ko'});
  i18n.set(EN);
});

test('a phone in English reads English all the way through, markup and all', async () => {
  const open = await boot({nav: {language: 'en-GB', languages: ['en-GB']}});
  await open.settle();
  const page = open.document;
  // The page's own markup, swapped in place at start-up.
  assert.equal(page.getElementById('setup-go').textContent, 'Connect');
  assert.match(page.getElementById('q').getAttribute('placeholder'), /Title, author/);
  // Nothing Korean is left anywhere a reader can see it.
  const walker = page.createTreeWalker(page.body, 4);
  const left = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (!parent || parent.closest('[hidden]') || parent.tagName === 'SCRIPT' || parent.tagName === 'STYLE') continue;
    const text = node.nodeValue.trim();
    if (text && /[가-힣]/.test(text)) left.push(text);
  }
  assert.deepEqual(left, [], `Korean left on an English phone: ${left.join(' | ')}`);
});

test('the language can be set by hand, and the setting is what the app starts with next time', async () => {
  const open = await boot({nav: {language: 'ko-KR', languages: ['ko-KR']}});
  await open.settle();
  open.document.getElementById('btn-settings-main').dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle();
  // 화면 offers a 자동 of its own now, so the row is found by its own name rather than by its words.
  const row = [...open.document.querySelectorAll('#settings .set-row')]
    .find(r => r.querySelector('.what')?.textContent === '언어');
  const buttons = [...row.querySelectorAll('.seg button')];
  assert.deepEqual(buttons.map(b => b.textContent), ['자동', '한국어', 'English']);
  assert.equal(buttons[0].getAttribute('aria-pressed'), 'true', 'a phone follows itself until told otherwise');
  buttons[2].dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(open.storage.get('np.lang'), 'en');
  assert.equal(open.location.reloads, 1, 'everything on screen was drawn from Korean, so it is drawn again');
});

/* ---- hearing the translation instead of the paper ---- */
const TRANSLATION_NOTE = {
  key: 'TRN1', version: 4,
  data: {key: 'TRN1', itemType: 'note', dateModified: '2026-10-14T00:00:00Z',
    note: '<div><h1>Retron defence (KO)</h1><p><em>Claude 계정 (이 Mac) · 2026-10-14</em></p>'
      + '<h2>Introduction (p. 1)</h2><p>Microbial decomposers can degrade newly encountered materials.</p>'
      + '<blockquote><p>미생물 분해자는 새로 만난 물질을 분해할 수 있다. 이 효소는 오십 도에서 작동한다.</p></blockquote>'
      + '<h2>Results (p. 3)</h2><p>The enzyme works at fifty degrees.</p>'
      + '<blockquote><p>변이체는 활성을 유지했다.</p><p><em>DeepL</em></p></blockquote></div>'}
};

test('번역 노트가 있으면 원문 대신 번역을 읽을 수 있다', async () => {
  const {open} = await openListening({children: [...PDF_CHILD, TRANSLATION_NOTE],
    voices: [...ONE_VOICE, {voiceURI: 'v-yuna', name: 'Yuna', lang: 'ko-KR', localService: true}]});
  const row = open.document.getElementById('listen-saying');
  assert.equal(row.hidden, false, 'this paper has a translation, so the choice is offered');
  const buttons = [...row.querySelectorAll('button')];
  assert.deepEqual(buttons.map(b => b.textContent), ['원문', '번역']);
  assert.equal(buttons[0].getAttribute('aria-pressed'), 'true', 'the paper itself unless asked');

  const lines = () => [...open.document.querySelectorAll('#listen .sent')].map(n => n.textContent);
  assert.ok(lines().some(l => /Microbial decomposers/.test(l)));

  buttons[1].dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.ok(lines().some(l => /미생물 분해자는/.test(l)), 'the translation is what is read now');
  assert.ok(!lines().some(l => /Microbial decomposers/.test(l)), 'and the original is not read twice');
  // The headings came across with it, and so did the page each one is on.
  assert.ok([...open.document.querySelectorAll('#listen .sec')].some(n => /Introduction/.test(n.textContent)));
  assert.equal(open.storage.get('np.said'), 'tr');
  // A translation is another language: the voice is chosen again for it.
  open.document.getElementById('listen-play').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  const said = open.speech.queue[0];
  assert.ok(said, 'something was queued to say');
  assert.match(String(said.lang || ''), /^ko/, 'a Korean translation is read by a Korean voice');
  assert.match(said.text, /미생물|Introduction/);

  buttons[0].dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.ok(lines().some(l => /Microbial decomposers/.test(l)), 'and back again');
  assert.equal(open.storage.get('np.said'), 'raw');
});

test('번역 노트가 없으면 그 줄은 아예 나오지 않는다', async () => {
  const {open} = await openListening();
  assert.equal(open.document.getElementById('listen-saying').hidden, true);
  assert.equal(open.document.querySelectorAll('#listen-saying button').length, 0);
});

/* ---- the voice the Mac baked, played on the phone ---- */
const BAKED_MARKS = {
  title: 'Retron Septu defence', seconds: 9.4, audio: 'Retron Septu defence.m4b',
  chapters: [{chapter: 0, at: 0, title: 'Introduction'}],
  marks: [{at: 0, seconds: 3, chapter: 0, text: 'Retron Septu defence.'},
          {at: 3.2, seconds: 3, chapter: 0, text: 'Microbial decomposers can degrade new materials.'},
          {at: 6.4, seconds: 3, chapter: 0, text: 'The enzyme works at fifty degrees.'}]
};
const DROPBOX_LINKED = {'np.db.app': 'APPKEY', 'np.db.refresh': 'RT', 'np.db.access': 'AT', 'np.db.until': String(Date.now() + 3600000)};
/* Dropbox answered at the network, the way the PDF tests do it: the app builds its own client. */
function bakedDropbox({has = ['/논문 음성/Retron Septu defence.m4b'], marks = BAKED_MARKS,
                      links = true} = {}) {
  const paths = [];
  return {
    paths,
    handle: async (url, init = {}) => {
      if (/oauth2\/token/.test(url)) return new Response(JSON.stringify({access_token: 'AT', expires_in: 14400}), {status: 200});
      if (/files\/list_folder/.test(url)) {
        paths.push('list');
        return new Response(JSON.stringify({entries: has.map(p => ({'.tag': 'file', name: p.split('/').pop(), path_display: p, size: 24}))}), {status: 200});
      }
      /* The link an audio element plays from. The path is in the body here, not in the header the
         download endpoint reads it from. */
      if (/get_temporary_link/.test(url)) {
        const asked = init.body ? JSON.parse(init.body).path : '';
        paths.push(`link:${asked}`);
        if (!links || !has.includes(asked)) return new Response(JSON.stringify({error_summary: 'path/not_found/'}), {status: 409});
        return new Response(JSON.stringify({link: `https://dl.dropboxusercontent.com${asked}`}), {status: 200});
      }
      const arg = init.headers && init.headers['Dropbox-API-Arg'];
      const path = arg ? JSON.parse(arg).path : '';
      paths.push(path);
      if (path.endsWith('.json')) return new Response(JSON.stringify(marks), {status: 200});
      if (has.includes(path)) return new Response(new Uint8Array([0, 0, 0, 24]), {status: 200});
      return new Response(JSON.stringify({error_summary: 'path/not_found/'}), {status: 409});
    }
  };
}

test('맥이 구운 음성이 있으면 폰이 그것으로 읽는다 — 화면을 꺼도 멈추지 않는 파일로', async () => {
  const {open} = await openListening({dropbox: bakedDropbox()});
  await open.settle();
  const row = open.document.getElementById('listen-saying');
  assert.equal(row.hidden, false, 'the Mac made one, so it is offered');
  const buttons = [...row.querySelectorAll('button')];
  /* The Mac's voice comes first and is what reads, without being asked: the paper was baked
     precisely so the phone would not have to say it in its own voice, which the reader calls 후지다.
     The phone's own is named as the stand-in it is, not as "원문" standing level with it. */
  assert.deepEqual(buttons.map(b => b.textContent), ['맥 음성', '폰 음성']);
  assert.equal(buttons[0].getAttribute('aria-pressed'), 'true', 'the Mac’s voice is the one in use');
  assert.equal(buttons[1].getAttribute('aria-pressed'), 'false');

  // The list is the sentences the Mac actually spoke, so a tap lands on the right moment.
  const lines = [...open.document.querySelectorAll('#listen .sent')].map(n => n.textContent);
  assert.deepEqual(lines, BAKED_MARKS.marks.map(m => m.text));

  open.document.getElementById('listen-play').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  const audio = open.audios.at(-1);
  assert.ok(audio, 'an audio element is what plays it, not the phone’s own voice');
  assert.equal(audio.paused, false);
  assert.equal(audio.currentTime, 0);
  assert.equal(open.speech.queue.length, 0, 'nothing was handed to speechSynthesis');

  // It moves through the paper by itself, on the times the Mac wrote down.
  audio.to(3.2);
  await open.settle();
  assert.equal(open.document.querySelector('#listen .sent[aria-current="true"]').textContent,
    'Microbial decomposers can degrade new materials.');
  // And a tap on a sentence seeks the file to it.
  [...open.document.querySelectorAll('#listen .sent')][2].dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle();
  assert.equal(audio.currentTime, 6.4);

  // Back to the phone's own voice: the file stops, and it reads the paper itself.
  [...row.querySelectorAll('button')][1].dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(audio.paused, true, 'the file was left behind, not left playing');
  const back = [...open.document.querySelectorAll('#listen .sent')].map(n => n.textContent);
  assert.ok(back.some(l => /Microbial decomposers can degrade newly/.test(l)), 'the paper is back');
  open.document.getElementById('listen-play').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.ok(open.speech.queue.length > 0, 'and it is the phone speaking it, not the file');
  assert.equal(open.storage.get('np.said'), 'raw');
});

test('구운 음성이 없거나 Dropbox가 없으면 그 선택지는 나오지 않는다', async () => {
  const {open} = await openListening({dropbox: bakedDropbox({has: []})});
  assert.equal(open.document.getElementById('listen-saying').hidden, true);
  const off = await openListening();          // no Dropbox at all
  assert.equal(off.open.document.getElementById('listen-saying').hidden, true);
});

test('폰 기본 음성은 떔빵이다 — 구운 파일이 있으면 지난번에 원문을 눌렀더라도 그것이 읽는다', async () => {
  /* The reader calls the phone's own voice 후지다 and wants it only where the Mac has not read
     first, so a past tap on the phone's voice is not a standing instruction. */
  const {open} = await openListening({dropbox: bakedDropbox(), stored: {'np.said': 'raw'}});
  await open.settle();
  const buttons = [...open.document.querySelectorAll('#listen-saying button')];
  assert.deepEqual(buttons.map(b => b.textContent), ['맥 음성', '폰 음성']);
  assert.equal(buttons[0].getAttribute('aria-pressed'), 'true', 'the Mac reads it all the same');
  open.document.getElementById('listen-play').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(open.audios.at(-1).paused, false);
  assert.equal(open.speech.queue.length, 0, 'the phone did not say a word of it');
});

test('파일을 못 읽으면 폰 목소리가 이어 읽는다 — 달리는 차가 조용해지지 않게', async () => {
  const dropbox = bakedDropbox(), {open} = await openListening({dropbox});
  await open.settle();
  open.document.getElementById('listen-play').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  const audio = open.audios.at(-1);
  assert.equal(audio.paused, false, 'the file is playing');
  // The signal dies and the file cannot go on.
  dropbox.handle = async () => { throw new TypeError('Load failed'); };
  audio.fire('error');
  await open.settle();
  assert.equal(open.document.getElementById('listen-source').textContent, '폰 음성', 'the phone’s voice took over');
  assert.ok(open.speech.queue.length > 0, 'and it is reading, not silent');
  assert.match(open.document.getElementById('toast').textContent, /폰 목소리/);
});

test('한참 들은 논문은 신호 없는 길을 위해 폰이 받아 둔다', async () => {
  const dropbox = bakedDropbox();
  const {open} = await openListening({dropbox});
  await open.settle();
  open.document.getElementById('listen-play').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  const audio = open.audios.at(-1);
  assert.ok(!dropbox.paths.includes('/논문 음성/Retron Septu defence.m4b'), 'nothing was fetched to begin with');
  audio.to(20);
  await open.settle();
  assert.ok(!dropbox.paths.includes('/논문 음성/Retron Septu defence.m4b'), 'a glance costs no bytes');
  audio.to(75);
  await open.settle();
  assert.ok(dropbox.paths.includes('/논문 음성/Retron Septu defence.m4b'), 'a real listen is put away');
});

/* ---- a paper that is on this phone opens from this phone ---- */
/* The library as Zotero really lists it: the files, the notes and the marks are items in it as well,
   each naming what it hangs off. A phone that has taken the library in holds every one of them. */
const HUNG = [...MARKED, TRANSLATION_NOTE,
  {key: 'NOTE1', version: 6, data: {key: 'NOTE1', itemType: 'note', note: '<p>Ask about the Septu operon</p>'}}]
  .map(row => ({...row, data: {...row.data, parentItem: row.data.itemType === 'annotation' ? 'PDF1' : 'AAA'}}));
const under = rows => key => rows.filter(row => row.data.parentItem === key);
const VOICE = '/논문 음성/Retron Septu defence.m4b', TIMES = VOICE.replace('.m4b', '.json');
const CONNECTED = {'np.user': '90000001', 'np.key': 'k'.repeat(24), ...DROPBOX_LINKED, 'np.db.base': '/Zotero'};
const ABSTRACT = 'Retrons are bacterial defence systems that abort infection. '.repeat(4);

/* One signal for everything, as on a phone: Zotero and the cloud go silent together, and nothing says
   so — the request simply dies. What was tried is written down even when it got nowhere. */
function train({hung = HUNG, papers = ITEMS, children = under(hung), dropbox = bakedDropbox({has: []}), fulltext = FULLTEXT} = {}) {
  const signal = {on: true}, tried = [];
  const zotero = fakeServer({items: [...papers, ...hung], children, fulltext, signal});
  return {signal, tried, sent: zotero.sent, dropbox, fetchImpl: async (input, init = {}) => {
    const url = String(typeof input === 'string' ? input : input.url), arg = init.headers && init.headers['Dropbox-API-Arg'];
    tried.push(arg ? JSON.parse(arg).path : url);
    if (!signal.on) throw new TypeError('Load failed');
    if (!/dropbox/.test(url)) return zotero.fetchImpl(input, init);
    return /\.pdf$/.test(tried.at(-1)) ? new Response(new Uint8Array(4096).fill(1)) : dropbox.handle(url, init);
  }};
}
/* The app closed and opened again on the same phone, with the paper's own screen on top. */
async function again(open, server, {nav = {}, stored = {}} = {}) {
  const next = await boot({server, idb: open.window.indexedDB, stored: {...Object.fromEntries(open.storage), ...stored}, nav});
  await next.settle(20);
  await press(next, '#list .row[data-key="AAA"]', 20);
  return next;
}
async function press(open, where, rounds = 60) {
  open.document.querySelector(where).dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle(rounds);
}
const on = (open, id) => open.document.getElementById(id);
const said = open => [...open.document.querySelectorAll('#listen .sent')].map(n => n.textContent);
const voices = open => [...open.document.querySelectorAll('#listen-saying button')]
  .map(b => `${b.textContent}${b.getAttribute('aria-pressed') === 'true' ? '*' : ''}`);
const keptFiles = open => [...open.window.indexedDB._stores.get('files').keys()].sort();

test('a paper opened once opens again in a tunnel, and does not wait to be told there is no signal', async () => {
  const server = train();
  let open = await boot({server, stored: CONNECTED});
  await open.settle();
  await press(open, '#list .row[data-key="AAA"]');
  await press(open, '#detail .paper-start');
  assert.deepEqual(keptFiles(open), ['PDF1'], 'the file was put away when it was opened');
  // A fake phone gets no further than handing the file over, and this is what its screen says then.
  const opened = on(open, 'paper-msg').textContent;
  assert.doesNotMatch(opened, /찾는 중|신호/);

  server.signal.on = false;
  for (const nav of [{}, {onLine: false}]) {              // a phone that has not noticed, and one that has
    open = await again(open, server, {nav});
    server.tried.length = 0;
    await press(open, '#detail .paper-start', 30);
    assert.equal(on(open, 'paper').hidden, false);
    assert.equal(on(open, 'paper-msg').textContent, opened, 'it got exactly as far as it does with signal');
    assert.ok(!server.tried.some(url => /\.pdf$|\/file$/.test(url)), 'and the file was not asked for again');
  }
});

test('with no signal a paper is read from the words kept here, and only failing those from its abstract', async () => {
  const papers = ITEMS.map(row => (row.data.itemType === 'journalArticle' ? {...row, data: {...row.data, abstractNote: ABSTRACT}} : row));
  const server = train({papers, hung: [...HUNG, {key: 'PDFB', version: 7, data: {...LINKED_CHILD[0].data, key: 'PDFB', parentItem: 'BBB'}}]});
  let open = await boot({server, stored: CONNECTED});
  await open.settle();
  await press(open, '#list .row[data-key="AAA"]');
  await press(open, '#detail .listen-start');
  assert.ok(said(open).some(line => /Microbial decomposers/.test(line)));

  server.signal.on = false;
  open = await again(open, server);
  await press(open, '#detail .listen-start', 30);
  assert.ok(said(open).some(line => /Microbial decomposers/.test(line)), 'the body, off the phone');
  assert.ok(!said(open).some(line => /abort infection/.test(line)), 'and not the abstract in its place');

  // One never opened before has nothing but its abstract here, and the reason given is the real one.
  open = await again(open, server, {nav: {onLine: false}});
  on(open, 'back').dispatchEvent(new open.window.Event('click'));
  await open.settle(20);
  await press(open, '#list .row[data-key="BBB"]', 20);
  await press(open, '#detail .listen-start', 30);
  assert.ok(said(open).some(line => /abort infection/.test(line)));
  assert.match(on(open, 'toast').textContent, /신호가 없어 초록만/, 'it was not that nobody had indexed it');
});

test('a paper’s notes and marks are there with no signal, as they were left and not as they were synced', async () => {
  const server = train();
  let open = await boot({server, stored: CONNECTED});
  await open.settle();
  const listed = () => [...open.document.querySelectorAll('#detail .mark-row')].map(row => row.textContent);
  // Zotero's answer about the paper has its file and its notes; the marks hang off the file.
  await press(open, '#list .row[data-key="AAA"]');
  assert.deepEqual(listed().map(line => /degrades PET/.test(line)), [false, true], 'with signal both are listed, in order');
  const {sendMark, clearMark} = await import(new URL(`../app.js?boot=${boots}`, here));
  // Done this morning with signal. Nothing has been synced since.
  await sendMark({attachment: 'PDF1', picked: PICKED, kind: 'highlight', colour: '#5fb236'});
  await clearMark({key: 'M1', version: 4});
  await open.settle(10);

  server.signal.on = false;
  open = await again(open, server, {nav: {onLine: false}});
  assert.match(on(open, 'detail-body').textContent, /Ask about the Septu operon/, 'the note is there to read');
  const marks = listed();
  assert.equal(marks.length, 2);
  assert.match(marks[0], /first thing said/, 'a mark Zotero had');
  assert.match(marks[1], /the enzyme works at fifty degrees/, 'the one made this morning is not lost');
  assert.ok(!marks.some(line => /degrades PET/.test(line)), 'and the one rubbed out has not come back');
});

test('a saved translation is offered with no signal, and a question nobody answered is not taken for "none"', async () => {
  const server = train();
  let open = await boot({server, stored: CONNECTED});
  await open.settle();
  await press(open, '#list .row[data-key="AAA"]');
  await press(open, '#detail .listen-start');
  server.signal.on = false;
  open = await again(open, server);
  await press(open, '#detail .listen-start', 30);
  assert.deepEqual(voices(open), ['원문*', '번역'], 'it came with the library, so it is here');

  // Made on the Mac since the last sync: not here, and with no signal there is nobody to ask.
  const [file] = HUNG, late = train({hung: [file], children: under(HUNG)});
  open = await boot({server: late, stored: CONNECTED});
  await open.settle();
  late.signal.on = false;
  globalThis.navigator = {userAgent: 'test', onLine: false};
  await press(open, '#list .row[data-key="AAA"]', 20);
  await press(open, '#detail .listen-start', 30);
  assert.equal(on(open, 'listen-saying').hidden, true);
  late.signal.on = true;
  globalThis.navigator = {userAgent: 'test', onLine: true};
  on(open, 'listen-back').dispatchEvent(new open.window.Event('click'));
  await open.settle(10);
  await press(open, '#detail .listen-start');
  assert.deepEqual(voices(open), ['원문*', '번역'], 'asked again once there is signal, it is found');
});

/* Three sentences of forty seconds, so a minute's listening ends in the middle of the paper. */
const LONG_MARKS = {...BAKED_MARKS, seconds: 120, marks: BAKED_MARKS.marks.map((mark, i) => ({...mark, at: i * 40, seconds: 40}))};
/* The Mac's voice listened to for more than a minute, which is when the phone puts it away. */
async function heardFor(seconds, options = {}) {
  const server = train({hung: HUNG.slice(0, 1), dropbox: bakedDropbox({marks: LONG_MARKS}), ...options});
  const open = await boot({server, stored: CONNECTED});
  await open.settle();
  await press(open, '#list .row[data-key="AAA"]');
  await press(open, '#detail .listen-start');
  await press(open, '#listen-play');
  const audio = open.audios.at(-1);
  audio.to(41);
  audio.to(seconds);
  await open.settle(20);
  return {open, server, audio};
}

test('the Mac’s voice kept on this phone reads in a tunnel, from the sentence it was left at', async () => {
  const {open: before, server} = await heardFor(61);
  assert.deepEqual(keptFiles(before), [TIMES, VOICE].sort(), 'the voice was put away with the times beside it');
  assert.equal(server.dropbox.paths.filter(path => path === TIMES).length, 1, 'and the times it was already following were not fetched twice');

  server.signal.on = false;
  // With Dropbox still connected, and with the connection gone: the file is here either way.
  for (const stored of [{}, {'np.db.refresh': ''}]) {
    const open = await again(before, server, {stored});
    await press(open, '#detail .listen-start', 30);
    assert.deepEqual(voices(open), ['맥 음성*', '폰 음성']);
    assert.deepEqual(said(open), LONG_MARKS.marks.map(mark => mark.text), 'the sentences the Mac spoke');
    assert.equal(open.document.querySelector('#listen .sent[aria-current="true"]').textContent, LONG_MARKS.marks[1].text);
    await press(open, '#listen-play', 20);
    const audio = open.audios.at(-1);
    assert.equal(audio.src, 'blob:baked', 'off this phone, not over the air');
    assert.equal(audio.paused, false);
    assert.equal(audio.currentTime, 40);
    assert.equal(open.speech.queue.length, 0, 'the phone’s own voice did not stand in');
  }
});

test('a voice kept here does not wait for words nobody has', async () => {
  // Zotero never indexed this one, so there is nothing for the phone’s own voice to read: only the file.
  const {open: before, server} = await heardFor(61, {fulltext: null});
  assert.deepEqual(keptFiles(before), [TIMES, VOICE].sort());
  server.signal.on = false;
  const open = await again(before, server);
  await press(open, '#detail .listen-start', 420);          // the network is given a moment, and no more
  assert.deepEqual(voices(open), ['맥 음성*']);
  assert.deepEqual(said(open), LONG_MARKS.marks.map(mark => mark.text));
});

test('a voice an earlier version put away without its times is given them while there is signal', async () => {
  const {open: before, server} = await heardFor(61);
  for (const store of ['files', 'file_meta']) before.window.indexedDB._stores.get(store).delete(TIMES);
  const online = await again(before, server);
  await press(online, '#detail .listen-start', 30);
  assert.deepEqual(voices(online), ['맥 음성*', '폰 음성']);
  assert.deepEqual(keptFiles(online), [TIMES, VOICE].sort());
  server.signal.on = false;
  const open = await again(online, server);
  await press(open, '#detail .listen-start', 30);
  assert.deepEqual(voices(open), ['맥 음성*', '폰 음성'], 'so the next tunnel does not lose it');
});

test('the signal dies under a voice already put away, and the same voice carries on from the phone', async () => {
  for (const paused of [false, true]) {
    const {open, server, audio} = await heardFor(61);
    if (paused) await press(open, '#listen-play', 10);
    server.signal.on = false;
    audio.fire('error');
    await open.settle(30);
    const now = open.audios.at(-1);
    assert.notEqual(now, audio);
    assert.equal(now.src, 'blob:baked');
    assert.deepEqual(voices(open), ['맥 음성*', '폰 음성'], 'not the phone’s own voice in the middle of a paper');
    assert.equal(open.document.querySelector('#listen .sent[aria-current="true"]').textContent, LONG_MARKS.marks[1].text);
    assert.equal(now.paused, paused, paused ? 'one that was paused does not start talking' : 'and it does not stop');
    if (!paused) assert.equal(now.currentTime, 40);
  }
});

test('a PDF that is not here says it is the signal, in words', async () => {
  const server = train();
  const open = await boot({server, stored: CONNECTED});
  await open.settle();
  server.signal.on = false;
  globalThis.navigator = {userAgent: 'test', onLine: false};
  await press(open, '#list .row[data-key="AAA"]', 20);
  await press(open, '#detail .paper-start', 30);
  const message = on(open, 'paper-msg').textContent;
  assert.match(message, /신호가 없습니다\. 이 PDF는 아직 이 폰에 저장되지 않았습니다/);
  assert.doesNotMatch(message, /Load failed/);
});

test('a Zotero that will not answer does not shut a paper whose file is in a cloud that is well', async () => {
  const server = train();
  const open = await boot({server, stored: CONNECTED});
  await open.settle();
  const answer = server.fetchImpl;
  globalThis.fetch = async (input, init) => (/\/children/.test(String(input)) ? new Response('no', {status: 403}) : answer(input, init));
  await press(open, '#list .row[data-key="AAA"]', 20);
  await press(open, '#detail .paper-start', 30);
  assert.deepEqual(keptFiles(open), ['PDF1'], 'the last sync knew where it was');
});

test('of two PDFs, the one Zotero puts first is opened while it can be asked, and the one that is here when it cannot', async () => {
  const pdf = (key, name, day) => ({key, version: 7, data: {...LINKED_CHILD[0].data, key, filename: `${name}.pdf`,
    path: `attachments:${name}.pdf`, parentItem: 'AAA', dateModified: `2026-10-${day}T00:00:00Z`}});
  const first = [pdf('PDF1', 'preprint', '01')], both = [pdf('PDF2', 'published', '20'), ...first];
  const server = train({hung: first});
  let open = await boot({server, stored: CONNECTED});
  await open.settle();
  await press(open, '#list .row[data-key="AAA"]');
  await press(open, '#detail .paper-start');
  assert.deepEqual(keptFiles(open), ['PDF1']);

  // The published one is added on the Mac, and the phone hears of it. In a tunnel, what is here is what there is.
  const later = train({hung: both});
  later.signal.on = true;
  open = await again(open, later, {stored: {'np.version': '1', 'np.checked': ''}});
  await open.settle();
  later.signal.on = false;
  globalThis.navigator = {userAgent: 'test', onLine: false};
  await press(open, '#detail .paper-start');
  assert.doesNotMatch(on(open, 'paper-msg').textContent, /찾는 중|신호/);
  assert.deepEqual(keptFiles(open), ['PDF1']);
  assert.equal(on(open, 'paper-instead').hidden, false, 'and it is said that it is not the paper’s own file');
  assert.match(on(open, 'paper-instead').textContent, /다른 파일을 열었습니다 · preprint\.pdf/);
  globalThis.navigator = {userAgent: 'test', onLine: true};
  on(open, 'paper-back').dispatchEvent(new open.window.Event('click'));
  await open.settle(10);

  later.signal.on = true;
  later.tried.length = 0;
  await press(open, '#detail .paper-start');
  assert.ok(later.tried.includes('/Zotero/published.pdf'), 'with signal it is the one it always would have been');
  assert.equal(on(open, 'paper-instead').hidden, true, 'and there is nothing to say about it');
  assert.deepEqual(keptFiles(open), ['PDF1', 'PDF2']);
});

/* A signal that is slow and works: the answers to `slow` are on their way until the test lets them come. */
function slowly(server, slow) {
  const waiting = [];
  let free = false;
  return {...server, waiting, come() { free = true; for (const go of waiting.splice(0)) go(); }, fetchImpl: async (input, init = {}) => {
    if (!free && slow(String(typeof input === 'string' ? input : input.url))) await new Promise(resolve => waiting.push(resolve));
    return server.fetchImpl(input, init);
  }};
}
/* Waited for by the clock and not by the round: the app tries what will not come three times over, with real seconds in
   between, and a machine with nothing else to do is through its rounds before that. */
const until = async (open, so, seconds = 40) => { const end = performance.now() + seconds * 1000; while (!so() && performance.now() < end) await open.settle(1); };
/* Longer than this phone waits where it can answer for itself (PATIENCE), and nowhere near no signal at all (GONE). */
const pastPatience = () => new Promise(resolve => realAfter(resolve, 1700));

test('a slow signal is waited for: the paper’s own file is opened and read, not another that is here', async () => {
  const pdf = (key, name, day) => ({key, version: 7, data: {...LINKED_CHILD[0].data, key, filename: `${name}.pdf`,
    path: `attachments:${name}.pdf`, parentItem: 'AAA', dateModified: `2026-10-${day}T00:00:00Z`}});
  const both = [pdf('PDF2', 'published', '20'), pdf('PDF1', 'supplement', '01')];
  const server = train({hung: both}), slow = slowly(server, url => /\/children/.test(url));
  let open = await boot({server: slow, stored: CONNECTED});
  await open.settle();
  const put = (store, row) => open.window.indexedDB._stores.get(store).set(row.key, row);
  const supplementHere = () => {
    put('files', {key: 'PDF1', bytes: new Uint8Array(4096).fill(1).buffer, size: 4096, at: 1});
    put('file_meta', {key: 'PDF1', size: 4096, at: 1});
    put('text', {key: 'PDF1', content: 'Supplementary methods\n\nThe strains were grown overnight in the usual way before they were used.', at: 1});
  };
  supplementHere();
  await press(open, '#list .row[data-key="AAA"]', 20);
  await press(open, '#detail .paper-start', 5);
  await pastPatience();
  assert.match(on(open, 'paper-msg').textContent, /찾는 중/, 'it is still being asked for');
  assert.ok(!server.tried.some(url => /\.pdf$/.test(url)));
  slow.come();
  await until(open, () => server.tried.includes('/Zotero/published.pdf'));
  assert.ok(server.tried.includes('/Zotero/published.pdf'), 'the paper itself is fetched');
  await open.settle(20);
  assert.equal(on(open, 'paper-instead').hidden, true);
  on(open, 'paper-back').dispatchEvent(new open.window.Event('click'));
  await open.settle(10);
  open.window.indexedDB._stores.get('text').delete('PDF2');
  await press(open, '#detail .listen-start');
  assert.ok(said(open).some(line => /Microbial decomposers/.test(line)), 'and it is what is read aloud');
  assert.ok(!said(open).some(line => /grown overnight/.test(line)));
  assert.doesNotMatch(on(open, 'listen-warn').textContent, /다른 파일/);

  // With no signal at all the other one does, and the screen says that it is another.
  open.window.indexedDB._stores.get('text').delete('PDF2');
  server.signal.on = false;
  open = await again(open, server, {nav: {onLine: false}});
  await press(open, '#detail .listen-start', 30);
  assert.ok(said(open).some(line => /grown overnight/.test(line)));
  assert.match(on(open, 'listen-warn').textContent, /다른 파일의 본문을 읽습니다 · supplement\.pdf\n폰 음성 · /);
});

test('words that come late to a paper the Mac’s voice is already reading bring the phone’s own voice with them', async () => {
  const {open: before, server} = await heardFor(61);
  before.window.indexedDB._stores.get('text').clear();
  const slow = slowly(server, url => /\/fulltext/.test(url)), open = await again(before, slow);
  await press(open, '#detail .listen-start', 5);
  await until(open, () => voices(open).length);
  assert.deepEqual(voices(open), ['맥 음성*'], 'it does not wait for them');
  slow.come();
  await open.settle(20);
  assert.deepEqual(voices(open), ['맥 음성*', '폰 음성'], 'and they are not lost for having been late');
  [...open.document.querySelectorAll('#listen-saying button')][1].dispatchEvent(new open.window.Event('click'));
  await open.settle(10);
  assert.ok(said(open).some(line => /Microbial decomposers/.test(line)), 'it reads them');
});

/* A paper whose translation was made, and gone over by hand, on the Mac since this phone last synced. */
async function translatedOnTheMac({slow = false, local = false} = {}) {
  const fulltext = 'Introduction\n\nBacteria have evolved diverse immune pathways to counter viral predation across natural environments.\n\n';
  const html = words => '<h1>Defense Islands (KO)</h1><h2>Introduction (p. 1)</h2>'
    + '<p>Bacteria have evolved diverse immune pathways to counter viral predation across natural environments.</p>'
    + `<blockquote><p>${words}</p></blockquote>`;
  const note = words => ({key: 'TR1', version: 9, data: {key: 'TR1', itemType: 'note', parentItem: 'AAA', dateModified: '2026-12-01T00:00:00Z', note: html(words)}});
  const lag = {on: false}, mac = {note: note('사람이 다듬은 좋은 번역이다.')}, patched = [], posted = [];
  const base = fakeServer({items: local ? [...ITEMS, mac.note] : ITEMS, children: () => [...PDF_CHILD, mac.note], fulltext});
  const server = slowly({sent: base.sent, fetchImpl: async (input, init = {}) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (/translate\.googleapis|mymemory/.test(url)) {
      return new Response(JSON.stringify([[['기계가 새로 번역한 문장이다.', 'src']]]), {status: 200, headers: {'Content-Type': 'application/json'}});
    }
    if (/\/items\/TR1$/.test(url)) {
      if (init.method !== 'PATCH') return new Response(JSON.stringify(mac.note), {status: 200});
      patched.push(JSON.parse(init.body).note);
      return new Response(null, {status: 204, headers: {'Last-Modified-Version': '60'}});
    }
    if (init.method === 'POST') posted.push(url);
    return base.fetchImpl(input, init);
  }}, url => lag.on && /\/children/.test(url));
  const open = await boot({server});
  await open.settle();
  await press(open, '#list .row[data-key="AAA"]', 20);
  await press(open, '#detail .paper-start', 20);
  await press(open, '#paper-msg [data-open-article]', 20);
  lag.on = slow;                      // the file is found; it is the question about the translation that takes its time
  await press(open, '#paper-tr', 20);
  return {open, server, mac, note, patched, posted, shown: () => on(open, 'paper-tr-body').textContent};
}

test('a translation saved on the Mac is shown when it comes, however slowly, and a machine’s is not saved over it unseen', async () => {
  const {open, server, patched, posted, shown} = await translatedOnTheMac({slow: true});
  await until(open, () => /기계가/.test(shown()));
  assert.match(shown(), /기계가 새로/, 'meanwhile a machine does');
  // Saved in that very moment: the note on Zotero has not been on this screen.
  await press(open, '#paper-tr-save', 5);
  server.come();
  await open.settle(40);
  assert.deepEqual([patched, posted], [[], []], 'nothing is written over what nobody has seen');
  assert.match(shown(), /다듬은 좋은 번역/, 'it is shown instead');
  assert.doesNotMatch(shown(), /기계가 새로/);
  assert.match(on(open, 'toast').textContent, /덮어쓰지 않고 불러왔습니다/, 'and that is said');

  // Left alone it comes by itself.
  const later = await translatedOnTheMac({slow: true});
  await until(later.open, () => /기계가/.test(later.shown()));
  assert.match(later.shown(), /기계가 새로/);
  later.server.come();
  await later.open.settle(20);
  assert.match(later.shown(), /다듬은 좋은 번역/);
  assert.equal(on(later.open, 'paper-tr-save').hidden, true, 'there is nothing to save');
});

test('a translation changed on the Mac since the last sync is not written over by the one this phone still has', async () => {
  const {open, mac, note, patched, shown} = await translatedOnTheMac({local: true});
  await open.settle(30);
  assert.match(shown(), /다듬은 좋은 번역/);
  mac.note = note('맥에서 한 번 더 고친 번역이다.');
  on(open, 'paper-tr-save').dispatchEvent(new open.window.Event('click'));
  await open.settle(30);
  assert.deepEqual(patched, []);
  assert.match(shown(), /한 번 더 고친 번역/);
  // Seen now, it may be: pressing again is the reader’s own word for it.
  on(open, 'paper-tr-save').dispatchEvent(new open.window.Event('click'));
  await open.settle(30);
  assert.equal(patched.length, 1);
  assert.match(patched[0], /한 번 더 고친 번역/);
});

test('a mark made while the phone holds itself against the library stays in its own copy', async () => {
  const base = fakeServer({items: [...ITEMS, ...HUNG], children: under(HUNG)});
  let make = null, there = null;
  const items = open => open.window.indexedDB._stores.get('items');
  const server = {sent: base.sent, fetchImpl: async (input, init = {}) => {
    const url = String(typeof input === 'string' ? input : input.url), answer = await base.fetchImpl(input, init);
    if (/\/items\?.*format=versions/.test(url) && make) { const now = make; make = null; await now(); }
    return answer;
  }};
  make = () => made;
  let begin = null;
  const made = new Promise(resolve => { begin = resolve; });
  const open = await boot({server, stored: {'np.user': '90000001', 'np.key': 'k'.repeat(24), 'np.version': '42'}});
  const {sendMark} = await import(new URL(`../app.js?boot=${boots}`, here));
  await open.settle(20);
  await sendMark({attachment: 'PDF1', picked: PICKED, kind: 'highlight', colour: '#5fb236'});
  await open.settle(10);
  there = items(open).has('NNN');
  begin();
  await open.settle(60);
  assert.equal(there, true, 'it was put into this phone’s copy when Zotero took it');
  assert.equal(items(open).has('NNN'), true, 'the answer was from before it, which does not make it gone');
  assert.ok(open.storage.get('np.checked'), 'and the check was done');
});

test('the app does not give way while a paper or a voice is on its way to this phone', async () => {
  const base = fakeServer({children: STORED_CHILD});
  let arrive = null;
  const server = {sent: base.sent, fetchImpl: (input, init = {}) => (/\/file$/.test(String(typeof input === 'string' ? input : input.url))
    ? new Promise(resolve => { arrive = () => resolve(new Response(new Uint8Array(4096).fill(1))); }) : base.fetchImpl(input, init))};
  const open = await boot({server, stored: {'np.user': '90000001', 'np.key': 'k'.repeat(24), 'np.version': '42'}});
  await open.settle();
  const {nothingToLose} = await import(new URL(`../app.js?boot=${boots}`, here));
  const asked = () => { open.document.dispatchEvent(new open.window.Event('visibilitychange')); return nothingToLose(); };
  await press(open, '#list .row[data-key="AAA"]', 20);
  await press(open, '#detail .pdf-offline-btn', 10);
  await press(open, '#back', 10);
  assert.ok(arrive, 'the PDF is on its way');
  assert.equal(asked(), false);
  arrive();
  await open.settle(20);
  assert.equal(asked(), true, 'and once it is here the app may');

  // The Mac’s voice, put away after a minute of it.
  const dropbox = bakedDropbox({marks: LONG_MARKS}), {handle} = dropbox;
  let voice = null;
  dropbox.handle = (url, init = {}) => (/download/.test(url) && /\.m4b/.test(String(init.headers && init.headers['Dropbox-API-Arg']))
    ? new Promise(resolve => { voice = () => resolve(handle(url, init)); }) : handle(url, init));
  const {open: car} = await heardFor(61, {dropbox});
  const {nothingToLose: inCar} = await import(new URL(`../app.js?boot=${boots}`, here));
  await press(car, '#listen-back', 10);
  await press(car, '#back', 10);
  car.document.dispatchEvent(new car.window.Event('visibilitychange'));
  assert.ok(voice, 'the voice is on its way');
  assert.equal(inCar(), false);
  voice();
  await car.settle(20);
  car.document.dispatchEvent(new car.window.Event('visibilitychange'));
  assert.equal(inCar(), true);
});

test('a long menu keeps its rows whole and is scrolled, and a line about what happened is as wide as it needs to be', async () => {
  const css = read('app.css');
  assert.match(/^\.menu-row \{([^}]*)\}/m.exec(css)[1], /flex:none/, 'a row squeezed to 44 pixels had its words over the next one');
  const toast = /^\.toast \{([^}]*)\}/m.exec(css)[1], warn = /^\.warn-line \{([^}]*)\}/m.exec(css)[1];
  assert.match(toast, /width:max-content/, 'half the screen was all it had from left:50%');
  assert.match(toast, /word-break:keep-all/, 'a Korean word is not broken in the middle');
  for (const line of [toast, warn]) assert.match(line, /overflow-wrap:anywhere/, 'and the name of a file, which has no spaces, stays on the screen');
  assert.match(warn, /white-space:pre-line/, 'two things said are two lines');
  const open = await boot();
  await open.settle(5);
  const {TOAST, toastFor} = await import(new URL(`../app.js?boot=${boots}`, here));
  assert.equal(toastFor('상태를 바꿨습니다'), TOAST);
  assert.ok(toastFor('보내지도, 이 폰에 저장하지도 못했습니다. 이 화면을 닫으면 사라집니다. 신호가 있는 곳에서 다시 해 주세요') >= 5000, 'long enough to read');
  assert.ok(toastFor('x'.repeat(4000)) <= 12_000);
});

test('when room has to be made, a voice and its times go together, and never the times alone', async () => {
  const {open} = await heardFor(61);
  const store = name => open.window.indexedDB._stores.get(name);
  const MB = 1024 * 1024;
  const fill = rows => {
    for (const name of ['files', 'file_meta']) store(name).clear();
    for (const [key, size, at] of rows) {
      store('files').set(key, {key, bytes: new Uint8Array(8), size, at});
      store('file_meta').set(key, {key, size, at});
    }
  };
  const openIt = async () => {
    on(open, 'listen-back').dispatchEvent(new open.window.Event('click'));
    await open.settle(10);
    await press(open, '#detail .paper-start');
    on(open, 'paper-back').dispatchEvent(new open.window.Event('click'));
    await open.settle(10);
  };
  // The times are the oldest thing here, and dropping them alone would be room enough.
  fill([['/논문 음성/Old.json', MB, 1], ['OLDPDF', 100 * MB, 2], ['/논문 음성/Old.m4b', 149 * MB, 3]]);
  await openIt();
  assert.deepEqual(keptFiles(open), ['/논문 음성/Old.json', '/논문 음성/Old.m4b', 'PDF1'].sort(), 'the oldest whole thing went instead');
  // And when it is the voice’s turn the times do not stay behind.
  fill([['/논문 음성/Old.json', MB, 9], ['/논문 음성/Old.m4b', 200 * MB, 1], ['OLDPDF', 49 * MB, 5]]);
  await openIt();
  assert.deepEqual(keptFiles(open), ['OLDPDF', 'PDF1']);
});

test('what this phone can answer for itself waits for the network only so long', async () => {
  const open = await boot();
  await open.settle(5);
  const {inTime} = await import(new URL(`../app.js?boot=${boots}`, here));
  assert.equal(await inTime(Promise.resolve('here'), 50), 'here');
  await assert.rejects(inTime(Promise.reject(new Error('refused')), 50), /refused/, 'an answer is passed on, whatever it is');
  await assert.rejects(inTime(new Promise(() => {}), 10), error => error.offline === true);
  // One that fails after it was given up on is nobody’s business any more.
  await assert.rejects(inTime(new Promise((_, no) => setTimeout(() => no(new Error('late')), 20)), 5), error => error.offline === true);
  await new Promise(resolve => setTimeout(resolve, 40));
});

/* ---- a paper that has been left keeps off the next one ---- */
/* Two papers with a PDF each in Zotero's own storage: its own lines, three pages of them and two, and one mark
   somebody made on the Mac. */
const LEAVES = {
  PDFA: [['Introduction', 'Retrons guard the cell against phages by ending the infection early.',
    'The reverse transcriptase makes many copies of a short piece of single stranded DNA.'],
  ['Results', 'Cells that carried the operon outlived every phage they were given in the assay.'],
  ['Discussion', 'What the retron senses is still not known for most of the families found so far.', 'References',
    '1. Millman A, Bernheim A, Sorek R. Bacterial retrons function in anti-phage defense. Cell 183, 1551 (2020).']],
  PDFB: [['Introduction', 'Enzymes take the plastic apart at fifty degrees and leave its building blocks.',
    'The landscape of depolymerases was drawn from a hundred thousand sequences.'],
  ['Results', 'The best of the new enzymes worked for longer than the one everybody uses.']]
};
const SHELVED = [['AAA', 'PDFA'], ['BBB', 'PDFB']].flatMap(([paper, file], i) => [
  {key: file, version: 3, data: {...STORED_CHILD[0].data, key: file, parentItem: paper, filename: `${paper}.pdf`}},
  {key: `MARK${paper}`, version: 4, data: {...MARKED[2].data, key: `MARK${paper}`, parentItem: file, annotationText: `marked in ${paper}`,
    annotationSortIndex: `00000|00010${i}|00050`}}
]);
const SHEET = {width: 612, height: 792};
const pdfjsOf = (leaves, reads, getOutline, draws = () => Promise.resolve(), opens = () => Promise.resolve()) => ({getDocument: ({data}) => {
  const pages = leaves[`PDF${String.fromCharCode(new Uint8Array(data)[0])}`];
  return {promise: opens().then(() => ({numPages: pages.length, getPageLabels: async () => null, getOutline, destroy() {}, getPage: async n => ({
    getViewport: ({scale = 1} = {}) => ({width: SHEET.width * scale, height: SHEET.height * scale, viewBox: [0, 0, SHEET.width, SHEET.height]}),
    streamTextContent: () => null,
    getTextContent: async () => {
      await reads();
      return {items: pages[n - 1].map((str, i) => ({str, width: 440, height: 10, transform: [10, 0, 0, 10, 72, 700 - i * 14]}))};
    },
    render: () => ({promise: draws(), cancel() {}})
  })}))};
}});
/* The library with those two in it. `slow` is held back until the test says `server.come()`, `answer` may say
   something else, the page gives up its words once `reads` has and is drawn once `draws` is, and the file is open once `opens` is and gives its `outline`; the reader opens on the page
   itself unless `mode` says otherwise. */
async function shelf({slow = () => false, answer = () => null, reads = () => {}, draws, opens, outline, mode = 'pdf', stored = {}, leaves = LEAVES, nav = {},
                      zotero = fakeServer({items: [...ITEMS, ...SHELVED], children: under(SHELVED)})} = {}) {
  const server = slowly({sent: zotero.sent, fetchImpl: async (input, init = {}) => {
    const url = String(typeof input === 'string' ? input : input.url), [, file, what] = /\/items\/(PDF[AB])\/(file|fulltext)/.exec(url) || [];
    const other = answer(url, init);
    if (other) return other;
    if (what === 'file') return new Response(new Uint8Array(900).fill(file.charCodeAt(3)));
    if (what) return new Response(JSON.stringify({content: leaves[file].map(lines => lines.join('\n\n')).join('\f')}));
    return zotero.fetchImpl(input, init);
  }}, slow);
  const open = await boot({server, nav, pdfjs: pdfjsOf(leaves, reads, outline, draws, opens), stored: {'np.user': '90000001', 'np.key': 'k'.repeat(24), 'np.paper.mode': mode, ...stored}});
  await open.settle(20);
  return {open, server};
}
const take = async (open, paper, {button = '.paper-start', rounds = 25} = {}) => {
  await press(open, `#list .row[data-key="${paper}"]`, 10);
  await press(open, `#detail ${button}`, rounds);
};
const putBack = async (open, screen = 'paper') => { await press(open, `#${screen}-back`, 8); await press(open, '#back', 8); };
/* What the reader has open, by what is on the screen: how many pages there are, and whose marks are on them. */
const sheetsShown = open => open.document.querySelectorAll('#paper-view .pdf-page').length;
const marksShown = open => [...open.document.querySelectorAll('#paper-view .pdf-mark')].map(bit => bit.title);
const postedOn = server => server.sent.filter(r => r.method === 'POST' && r.path.endsWith('/items')).map(r => r.body[0].parentItem);
/* A stroke of the pen on the first page. `up` = false: the pen is still on the glass. */
async function pen(open, {up = true} = {}) {
  if (on(open, 'paper-ink').getAttribute('aria-pressed') !== 'true') await press(open, '#paper-ink', 2);
  const view = on(open, 'paper-view'), page = view.querySelector('.pdf-page');
  page.getBoundingClientRect = () => ({left: 0, top: 0, right: 390, bottom: 520, width: 390, height: 520});
  const move = (type, clientX, clientY) => view.dispatchEvent(Object.assign(new open.window.Event(type, {bubbles: true}),
    {pointerId: 1, pointerType: 'pen', button: 0, clientX, clientY}));
  move('pointerdown', 50, 100); move('pointermove', 120, 140); move('pointermove', 180, 160);
  if (up) move('pointerup', 180, 160);
  await open.settle(15);
}

test('a paper whose file comes after it was left does not open under the next one', async () => {
  // The answer that is late is the list of its files, the file itself, or the file that turns out not to come at all.
  for (const [late, fails] of [[/AAA\/children/], [/PDFA\/file/], [/PDFA\/file/, true]]) {
    const {open, server} = await shelf({slow: url => late.test(url), answer: url => (fails && /PDFA\/file/.test(url) ? new Response('', {status: 404}) : null)});
    await take(open, 'AAA', {rounds: 5});
    assert.match(on(open, 'paper-msg').textContent, /찾는 중|받는 중/, 'it is on its way');
    await putBack(open);
    await take(open, 'BBB');
    assert.equal(sheetsShown(open), 2, 'the next paper opens without waiting for it');
    if (fails) await pastPatience();
    server.come();
    await open.settle(25);
    assert.equal(sheetsShown(open), 2, `${late}: and is the one that stays open`);
    assert.equal(on(open, 'paper-count').textContent, '1 / 2');
    assert.equal(on(open, 'paper-title').textContent, 'PET depolymerase landscape');
    assert.equal(on(open, 'paper-msg').hidden, true, 'what happened to the other is not said over it');
    assert.deepEqual(marksShown(open), ['marked in BBB']);
    await pen(open);
    assert.deepEqual(postedOn(server), ['PDFB'], 'and what is drawn on it is hung on its own file');
  }
});

const lost = () => new Response('Not found', {status: 404});
const firstPlay = async open => { await press(open, '#paper-play', 5); open.speech.start(); await open.settle(5); };

test('the words of a paper that was left, or the want of them, are not the next one’s', async () => {
  for (const gone of [false, true]) {
    const late = {slow: url => /PDFA\/fulltext/.test(url), answer: url => (gone && /PDFA\/fulltext/.test(url) ? lost() : null)};
    // On the page.
    let {open, server} = await shelf(late);
    await take(open, 'AAA', {rounds: 20});
    await putBack(open);
    await take(open, 'BBB');
    const bar = on(open, 'paper-where').textContent;
    assert.match(bar, /^1 \/ \d+ · 1쪽/);
    server.come();
    await open.settle(25);
    assert.equal(on(open, 'paper-where').textContent, bar, 'the player under the page is the one that was there');
    assert.equal(on(open, 'paper-play').hidden, false);

    // And where a paper is listened to, in the middle of it.
    ({open, server} = await shelf(late));
    await take(open, 'AAA', {button: '.listen-start', rounds: 5});
    assert.match(on(open, 'listen-body').textContent, /가져오는 중/);
    await putBack(open, 'listen');
    await take(open, 'BBB', {button: '.listen-start'});
    await press(open, '#listen-play', 5);
    open.speech.start();
    const lines = said(open), reading = open.speech.queue[0].text;
    assert.match(reading, /Enzymes take the plastic apart/);
    server.come();
    await open.settle(25);
    assert.deepEqual(said(open), lines, 'its sentences stay where they are');
    assert.equal(open.speech.queue[0]?.text, reading, 'and go on being read');
    assert.equal(on(open, 'listen-bar').hidden, false);
  }
});

test('the voice of a paper that was left does not read on under the next one, and each keeps its own place', async () => {
  // The Mac has read the first and not the second, and the second was left half way last time.
  const cloud = bakedDropbox();
  let {open, server} = await shelf({stored: {...DROPBOX_LINKED, 'np.at.BBB': '1', 'np.pct.BBB': '50'},
    answer: (url, init) => (/dropbox/.test(url) ? cloud.handle(url, init) : null)});
  const place = key => ['np.at.', 'np.pct.', 'np.baked.at.'].map(at => open.storage.get(at + key));
  await take(open, 'AAA', {button: '.listen-start'});
  await press(open, '#listen-play', 5);
  const [voice] = open.audios;
  voice.to(6.5);
  await putBack(open, 'listen');
  const [heard] = place('AAA');
  assert.equal(heard, '2');
  await take(open, 'BBB');
  assert.match(on(open, 'paper-where').textContent, /^2 \/ 3 · 1쪽/, 'where it was left, by its own count');
  await firstPlay(open);
  assert.equal(voice.paused, true);
  assert.match(open.speech.queue[0].text, /landscape of depolymerases/, 'and it is this paper that is read out');
  // Nor does the first one’s voice failing now take anything away.
  voice.fire('error');
  await open.settle(10);
  assert.match(open.speech.queue[0]?.text, /landscape of depolymerases/);
  assert.doesNotMatch(on(open, 'toast').textContent, /맥 음성/);
  await putBack(open);
  assert.deepEqual(place('BBB'), ['1', '50', undefined]);

  // Left again before its own words were there, there is nothing to write down about it.
  ({open, server} = await shelf({slow: url => /PDFB\/fulltext/.test(url), stored: {'np.at.BBB': '1', 'np.pct.BBB': '50'}}));
  await take(open, 'AAA', {button: '.listen-start'});
  [...open.document.querySelectorAll('#listen .sent')].at(-1).dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await putBack(open, 'listen');
  await take(open, 'BBB');
  await putBack(open);
  assert.deepEqual(place('BBB'), ['1', '50', undefined]);
});

test('what a paper refers to is not listed under the next one while that one’s own words are on their way', async () => {
  const {open} = await shelf({slow: url => /PDFB\/fulltext/.test(url)});
  await take(open, 'AAA', {button: '.listen-start'});
  await putBack(open, 'listen');
  await take(open, 'BBB');
  await press(open, '#paper-guide', 5);
  [...open.document.querySelectorAll('#paper-nav button')].find(b => /참고문헌/.test(b.textContent)).dispatchEvent(new open.window.Event('click'));
  await open.settle(5);
  assert.equal(open.document.querySelectorAll('#paper-nav .ref-card').length, 0);
  assert.doesNotMatch(on(open, 'paper-nav').textContent, /Bacterial retrons/);
});

/* This phone slow to read and to write one of its own stores, until the test lets it. */
function slowStore(open, name) {
  let done = () => {};
  const waits = new Promise(resolve => { done = resolve; });
  for (const link of open.window.indexedDB.links) {
    const {transaction} = link;
    link.transaction = store => {
      const tx = transaction(store);
      let then = null;
      if (store === name) Object.defineProperty(tx, 'oncomplete', {set: fn => { then = fn; }, get: () => () => waits.then(() => then?.())});
      return tx;
    };
  }
  return done;
}

test('a line waiting to be sent to one paper is not drawn on another', async () => {
  const {open} = await shelf();
  hold(open, {kind: 'mark', key: 'PDFA:1', value: {itemType: 'annotation', parentItem: 'PDFA', annotationType: 'highlight', annotationText: 'waiting for AAA',
    annotationColor: '#ffd400', annotationSortIndex: '00000|000200|00050', annotationPosition: JSON.stringify({pageIndex: 0, rects: [[60, 600, 300, 612]]})}});
  await take(open, 'AAA');
  assert.deepEqual(marksShown(open), ['marked in AAA', 'waiting for AAA']);
  await putBack(open);
  // Once more, and this time the phone is slow to say what is waiting.
  const done = slowStore(open, 'queue');
  await take(open, 'AAA', {rounds: 10});
  await putBack(open);
  await take(open, 'BBB');
  done();
  await open.settle(20);
  assert.deepEqual(marksShown(open), ['marked in BBB']);
});

test('a line that waited is not drawn on the paper whose page is open when it goes out, nor rubbed out of its own from there', async () => {
  // B has no marks of its own yet, so whatever is at hand would be taken for them.
  const zotero = badDay(livingServer(0));
  for (const row of [...ITEMS, ...SHELVED].filter(row => row.key !== 'MARKBBB')) zotero.mac.edit(row.key, row.data);
  const {open} = await shelf({zotero}), lines = () => zotero.under('PDFA').map(row => row.data.annotationText);
  const drawn = () => open.document.querySelectorAll('#paper-view .pdf-ink-svg path').length;
  await take(open, 'AAA');
  zotero.how = noSignal;
  await pen(open);
  await until(open, () => waits(open));
  assert.equal(drawn(), 1);
  await putBack(open);
  await press(open, '#list .row[data-key="BBB"]', 20);
  await until(open, () => !/불러오는 중/.test(open.document.querySelector('#detail .notes').textContent), 15);
  zotero.how = null;
  await sendNow(open);
  assert.deepEqual([waiting(open), lines().length], [0, 2], 'it is in Zotero, on the paper it was drawn on');
  await press(open, '#detail .paper-start', 25);
  assert.equal(sheetsShown(open), LEAVES.PDFB.length);
  assert.deepEqual([marksShown(open), drawn()], [[], 0]);
  const at = on(open, 'paper-view');
  open.document.querySelector('#paper-view .pdf-page').getBoundingClientRect = () => ({left: 0, top: 0, right: 390, bottom: 520, width: 390, height: 520});
  at.dispatchEvent(Object.assign(new open.window.Event('click', {bubbles: true}), {clientX: 120, clientY: 140}));
  await open.settle(5);
  assert.equal([...on(open, 'paper-mark').querySelectorAll('button')].some(b => b.textContent === '지우기'), false, 'nothing there to rub out');
  await putBack(open);
  await take(open, 'AAA');
  assert.deepEqual([marksShown(open), drawn()], [['marked in AAA'], 1], 'and there it is');

  // The page of its own paper may be what is open then: it is on the paper all the same.
  await putBack(open);
  zotero.how = noSignal;
  await take(open, 'AAA');
  await pen(open);
  await until(open, () => waits(open));
  await press(open, '#paper-back', 8);
  await press(open, '#back', 8);
  await press(open, '#list .row[data-key="AAA"]', 20);
  await until(open, () => !/불러오는 중/.test(open.document.querySelector('#detail .notes').textContent), 15);
  zotero.how = null;
  await sendNow(open);
  await press(open, '#detail .paper-start', 25);
  assert.equal(drawn(), 2);
});

/* Words held in the reading view, as a long press leaves them, and the bar that comes up under them. */
async function holdWords(open, words) {
  const block = [...open.document.querySelectorAll('#paper-article .art-p')].find(p => p.textContent.includes(words));
  const range = {commonAncestorContainer: block, startContainer: block, startOffset: 0, endContainer: block, endOffset: 0,
    getBoundingClientRect: () => ({left: 20, right: 300, top: 200, bottom: 220, width: 280, height: 20})};
  open.window.getSelection = () => ({isCollapsed: false, rangeCount: 1, getRangeAt: () => range, removeAllRanges() {}, toString: () => words});
  open.document.dispatchEvent(new open.window.Event('selectionchange'));
  await open.settle(50);
  open.window.getSelection = () => null;
}

test('a stroke or a line rubbed out before Zotero was heard of does not come back, on the paper or in Zotero', async () => {
  const strokes = open => open.document.querySelectorAll('#paper-view .pdf-ink-svg path').length;
  const ink = zotero => zotero.under('PDFA').filter(row => row.data.annotationType === 'ink').length;
  for (const way of ['on its way', 'waited, and on its way']) {
    const {open, zotero} = await living();
    let come = null;
    const slow = () => { come = null; zotero.between = (url, how) => (how === 'POST' ? new Promise(resolve => { come = resolve; }) : null); };
    if (way === 'on its way') { slow(); await pen(open); }
    else {
      zotero.how = noSignal;
      await pen(open);
      await until(open, () => waits(open));
      zotero.how = null; slow();
      await sendNow(open, 2);
    }
    await until(open, () => come);
    assert.equal(strokes(open), 1);
    tap(open, '#paper-ink-bar', '실행 취소');
    await open.settle(10);
    // Its answer is still to come when the paper is opened again, or the list of its marks comes in.
    await putBack(open);
    await take(open, 'AAA');
    assert.equal(strokes(open), 0, `${way}: it is not put back`);
    zotero.between = null; come();
    await until(open, () => !ink(zotero), 5);
    await open.settle(10);
    assert.deepEqual([strokes(open), ink(zotero), waiting(open)], [0, 0, 0], way);
  }

  // A line that waits has a button to rub it out with, and may be on its way when that is pressed.
  const {open, zotero} = await living();
  hold(open, {kind: 'mark', key: 'PDFA:1', token: 'l'.repeat(32), at: Date.now(), value: {itemType: 'annotation', parentItem: 'PDFA', annotationType: 'highlight', annotationText: 'waiting for AAA',
    annotationColor: '#ffd400', annotationSortIndex: '00000|000200|00050', annotationPosition: JSON.stringify({pageIndex: 0, rects: [[60, 500, 300, 512]]})}});
  await putBack(open);
  await take(open, 'AAA');
  assert.deepEqual(marksShown(open), ['marked in AAA', 'waiting for AAA']);
  let come = null;
  zotero.between = (url, how) => (how === 'POST' ? new Promise(resolve => { come = resolve; }) : null);
  await sendNow(open, 2);
  await until(open, () => come);
  open.document.querySelector('#paper-view .pdf-page').getBoundingClientRect = () => ({left: 0, top: 0, right: 612, bottom: 792, width: 612, height: 792});
  on(open, 'paper-view').dispatchEvent(Object.assign(new open.window.Event('click', {bubbles: true}), {clientX: 100, clientY: 792 - 506}));
  await open.settle(5);
  tap(open, '#paper-mark', '지우기');
  zotero.between = null; come();
  await until(open, () => zotero.under('PDFA').length === 1, 5);
  await open.settle(10);
  assert.deepEqual([marksShown(open), zotero.under('PDFA').length, waiting(open)], [['marked in AAA'], 1, 0]);
});

test('a line begun in one paper is saved to it when the next is already open, and is not drawn there', async () => {
  const words = 'makes many copies of a short piece';
  /* Late is the page saying where the words stand, or Zotero saying that it has the line. */
  for (const late of ['the words', 'the answer']) {
    let give = () => {}, asked = 0;
    const {open, server} = await shelf({mode: 'read', slow: url => late === 'the answer' && /\/items$/.test(url),
      reads: () => (late === 'the words' && ++asked > 3 ? new Promise(resolve => { give = resolve; }) : null)});
    await take(open, 'AAA');
    await holdWords(open, words);
    tap(open, '#paper-mark', '하이라이트');
    await open.settle(10);
    open.storage.set('np.paper.mode', 'pdf');
    await putBack(open);
    asked = -99;
    await take(open, 'BBB');
    give();
    server.come();
    await open.settle(25);
    assert.deepEqual(postedOn(server), ['PDFA'], `${late}: the line went where it was drawn`);
    const [{body: [line]}] = server.sent.filter(r => r.method === 'POST');
    assert.equal(line.annotationText, words);
    assert.equal(JSON.parse(line.annotationPosition).pageIndex, 0);
    assert.deepEqual(marksShown(open), ['marked in BBB'], late);
    assert.equal(on(open, 'toast').hidden || !/찾지 못했습니다/.test(on(open, 'toast').textContent), true);
  }
});

test('the Mac’s voice for a paper that was left does not read under the next one', async () => {
  for (const [button, screen] of [['.listen-start', 'listen'], ['.paper-start', 'paper']]) {
    const waits = [], cloud = bakedDropbox({marks: LONG_MARKS});
    const {open} = await shelf({stored: DROPBOX_LINKED, mode: 'read', answer: (url, init) => {
      if (!/dropboxapi\.com|dropbox\.com/.test(url)) return null;
      // The voice is known to be there; its times, or the link to it, take their time.
      const its = /\.json/.test(String(init.headers && init.headers['Dropbox-API-Arg'])) || /get_temporary_link/.test(url);
      return its ? new Promise(resolve => waits.push(resolve)).then(() => cloud.handle(url, init)) : cloud.handle(url, init);
    }});
    await take(open, 'AAA', {button});
    assert.ok(waits.length, `${screen}: it has been asked for`);
    await putBack(open, screen);
    await take(open, 'BBB', {button});
    const now = () => shownIn(on(open, screen)).join('\n'), its = now(), lines = said(open);
    for (const go of waits.splice(0)) go();
    await open.settle(30);
    for (const go of waits.splice(0)) go();
    await open.settle(30);
    assert.equal(now(), its, `${screen}: nothing on the screen has changed`);
    assert.deepEqual(said(open), lines);
    await press(open, `#${screen}-play`, 10);
    assert.match(open.speech.queue[0]?.text || '', /Enzymes take the plastic apart|Introduction/, 'and it is read in the phone’s own voice');
    assert.ok(open.audios.every(audio => audio.paused), 'not in the Mac’s');
  }
});

test('a stroke Zotero is slow to take is not drawn on the paper that is open by then', async () => {
  const {open, zotero} = await living();
  let come = null;
  zotero.between = (url, how) => (how === 'POST' ? new Promise(resolve => { come = resolve; }) : null);
  await pen(open);
  assert.ok(come);
  await putBack(open);
  await take(open, 'BBB');
  const strokes = () => open.document.querySelectorAll('#paper-view .pdf-ink-svg path').length;
  assert.equal(strokes(), 0);
  come();
  await open.settle(20);
  assert.equal(strokes(), 0);
  assert.deepEqual(marksShown(open), ['marked in BBB']);
  await press(open, '#paper-guide', 10);
  assert.equal(strokes(), 0, 'nor when it is drawn once more');
});

test('the outline of a paper that was left is not the next one’s', async () => {
  let give = null;
  const {open} = await shelf({mode: 'read', outline: () => (give ? null : new Promise(resolve => { give = () => resolve([]); }))});
  await take(open, 'AAA');
  assert.ok(give, 'its pages have been gone through, and it is asked for its outline');
  await putBack(open);
  await take(open, 'BBB', {rounds: 45});
  const article = () => on(open, 'paper-article').textContent;
  assert.match(article(), /Enzymes take the plastic apart/);
  give();
  await open.settle(40);
  assert.match(article(), /Enzymes take the plastic apart/);
  assert.doesNotMatch(article(), /Retrons guard the cell/);
  // Nor in what is made of it: the page is drawn once more from what is held.
  await press(open, '#paper-font-up', 10);
  await press(open, '#paper-guide', 10);
  assert.doesNotMatch(on(open, 'paper').textContent, /Retrons guard the cell|What the retron senses/);
});

test('a drive goes no further once its screen is closed, and the next drive is not held up by it', async () => {
  const slow = {slow: url => /PDFB\/fulltext/.test(url), stored: {'np.chain': '1'}};
  const toTheEnd = async open => {
    await take(open, 'AAA', {button: '.listen-start'});
    [...open.document.querySelectorAll('#listen .sent')].at(-1).dispatchEvent(new open.window.Event('click', {bubbles: true}));
    await press(open, '#listen-play', 5);
    open.speech.step();
    await open.settle(20);
  };
  const {open, server} = await shelf(slow), title = () => on(open, 'listen-title').textContent;
  await toTheEnd(open);
  assert.equal(title(), 'PET depolymerase landscape', 'the next one is on its way');
  await putBack(open, 'listen');
  // Its words have not come, and may never. The next drive goes on to it as this one did.
  await toTheEnd(open);
  assert.equal(title(), 'PET depolymerase landscape');
  await putBack(open, 'listen');
  server.come();
  await open.settle(25);
  assert.equal(open.speech.queue.length, 0, 'nobody is listening any more: nothing is read out');
  await toTheEnd(open);
  await open.settle(20);
  assert.match(open.speech.queue[0]?.text || '', /^다음 논문\. PET depolymerase landscape\. /);
});

test('the marks of the paper whose own screen was open are not laid on another', async () => {
  const {open} = await shelf();
  await take(open, 'AAA');
  await putBack(open);
  await press(open, '#list .row[data-key="BBB"]', 20);
  assert.match(on(open, 'detail').textContent, /marked in BBB/);
  await press(open, '#back', 8);
  // Back into the first by the menu of its row, which does not go through its own screen.
  open.document.querySelector('#list .row[data-key="AAA"]').dispatchEvent(new open.window.Event('contextmenu', {bubbles: true}));
  await open.settle(5);
  tap(open, '.menu.float', 'PDF 보기');
  await open.settle(25);
  assert.equal(on(open, 'paper-title').textContent, 'Retron Septu defence');
  assert.deepEqual(marksShown(open), ['marked in AAA']);
});

test('a mark that could not be rubbed out comes back to the paper it is in, and to no other', async () => {
  const {open, server} = await shelf({mode: 'read', slow: url => /MARKAAA/.test(url), answer: (url, init) => (init.method === 'DELETE' ? new Response('', {status: 412}) : null)});
  await take(open, 'AAA');
  const page = open.document.querySelector('#paper-view .pdf-page');
  page.getBoundingClientRect = () => ({left: 0, top: 0, right: 612, bottom: 792, width: 612, height: 792});
  open.storage.set('np.paper.mode', 'pdf');
  await press(open, '#paper-mode button:last-child', 10);
  on(open, 'paper-view').dispatchEvent(Object.assign(new open.window.Event('click', {bubbles: true}), {clientX: 100, clientY: 792 - 120}));
  await open.settle(5);
  tap(open, '#paper-mark', '지우기');
  await open.settle(10);
  assert.deepEqual(marksShown(open), []);
  await putBack(open);
  await take(open, 'BBB');
  server.come();
  await open.settle(25);
  assert.deepEqual(marksShown(open), ['marked in BBB']);
});

test('a paper opened again before it had opened is there once, with its words', async () => {
  let give = () => {};
  const waits = new Promise(resolve => { give = resolve; });
  // Before its file has come, and once more while its words are being taken off the page.
  const {open, server} = await shelf({mode: 'read', slow: url => /PDFA\/file/.test(url), reads: () => waits});
  for (let i = 0; i < 2; i++) { await take(open, 'AAA', {rounds: 10}); await putBack(open); }
  await take(open, 'AAA', {rounds: 10});
  server.come();
  await open.settle(30);
  assert.equal(sheetsShown(open), 3);
  await putBack(open);
  await take(open, 'AAA', {rounds: 20});
  give();
  await open.settle(25);
  assert.equal(sheetsShown(open), 3);
  assert.equal(on(open, 'paper-article').hidden, false, 'read as it was asked to be');
  assert.match(on(open, 'paper-article').textContent, /Retrons guard the cell/);
  assert.doesNotMatch(on(open, 'toast').textContent, /텍스트가 없어/);
});

test('what was pressed in one paper and is not answered does not leave the button dead in the next', async () => {
  const {open, server} = await shelf({slow: url => /\/items\/AAA$/.test(url)});
  await take(open, 'AAA');
  await press(open, '#paper-done', 5);
  assert.equal(on(open, 'paper-done').disabled, true);
  await putBack(open);
  await take(open, 'BBB');
  assert.equal(on(open, 'paper-done').disabled, false);
  await press(open, '#paper-done', 20);
  assert.ok(server.sent.some(r => r.method === 'PATCH' && /\/items\/BBB$/.test(r.path)), 'it is done, and Zotero is told');
});

test('a stroke that could not be taken back is not left to be taken back in the next paper', async () => {
  const {open, server} = await shelf({slow: url => /\/items\/NNN$/.test(url), answer: (url, init) => (init.method === 'DELETE' ? new Response('', {status: 412}) : null)});
  const undo = () => [...open.document.querySelectorAll('#paper-ink-bar button')].find(b => b.textContent === '실행 취소');
  await take(open, 'AAA');
  await pen(open);
  assert.equal(undo().disabled, false);
  undo().dispatchEvent(new open.window.Event('click'));
  await open.settle(5);
  await putBack(open);
  await take(open, 'BBB');
  server.come();
  await open.settle(20);
  await press(open, '#paper-ink', 5);
  assert.equal(undo().disabled, true, 'nothing has been drawn on this one');
});

test('the voices of the phone coming late are not chosen for a paper that was left', async () => {
  const hangul = {voiceURI: 'v-yuna', name: 'Yuna', lang: 'ko-KR', localService: true};
  const korean = 'Introduction\n\n레트론은 세균이 파지에 맞서는 방어 체계이다. 역전사 효소가 짧은 디옥시리보핵산을 많이 만든다.';
  const {open} = await shelf({stored: {'np.voice.en': 'v-sam'}, answer: url => (/PDFA\/fulltext/.test(url) ? new Response(JSON.stringify({content: korean})) : null)});
  const {synth} = open.speech, told = [], voices = synth.getVoices();
  synth.addEventListener = (type, fn) => told.push(fn);
  synth.getVoices = () => [];
  await take(open, 'AAA', {button: '.listen-start'});
  await putBack(open, 'listen');
  await take(open, 'BBB', {button: '.listen-start'});
  synth.getVoices = () => [...voices, hangul];
  for (const tell of told) tell();
  await press(open, '#listen-play', 5);
  assert.notEqual(open.speech.queue[0].voice?.lang, 'ko-KR');
});

test('the paragraph to be translated in one paper is not gone to in the next', async () => {
  const {open} = await shelf({mode: 'read', answer: url => (/translate/.test(url) ? new Response(JSON.stringify([[['번역된 문장입니다.', '']]])) : null)});
  await take(open, 'AAA');
  const done = slowStore(open, 'translations');
  const last = [...open.document.querySelectorAll('#paper-article .art-p')].at(-1);
  last.dispatchEvent(Object.assign(new open.window.Event('touchstart', {bubbles: true}), {touches: [{clientX: 40, clientY: 300}]}));
  await open.settle(165);
  tap(open, '#paper-mark', '이 문단 번역');
  await open.settle(5);
  await putBack(open);
  await take(open, 'BBB');
  await press(open, '#paper-tr', 5);
  done();
  await open.settle(25);
  assert.equal(open.document.querySelector('#paper-tr-body .tr-block.active')?.dataset.trId, 'art-p-0', 'it opens where it is being read');
});

test('the language chosen for one translation is not taken for the next paper’s', async () => {
  const english = url => (/translate/.test(url) ? new Response(JSON.stringify([[['번역된 문장입니다.', '']]])) : null);
  const {open} = await shelf({mode: 'read', answer: english});
  await take(open, 'AAA');
  await press(open, '#paper-tr', 30);
  // The phone is slow to write down what it has so far.
  const done = slowStore(open, 'translations');
  await press(open, '#paper-tr-lang', 5);
  await putBack(open);
  await take(open, 'BBB', {rounds: 10});
  done();
  await open.settle(30);
  assert.equal(open.storage.get('np.tr.lang.AAA'), 'en');
  assert.equal(open.storage.get('np.tr.lang.BBB'), undefined);
});

/* The lock screen and the buttons of the car, and the silence that is played to be allowed them. As in Safari, which
   writes there by itself that something plays when a sound is started, and that it is paused when one is told to stop,
   whether or not that one was playing and whatever else is. */
function dashboard() {
  const works = {}, session = {metadata: null, playbackState: 'none', setActionHandler: (name, fn) => { works[name] = fn; }};
  return {nav: {mediaSession: session}, works, says: () => [session.playbackState, session.metadata && session.metadata.title],
    // The page asks for an audio element once there is a voice, and the test phone has none to give. This one never
    // gets as far as sounding, and says so when it is stopped, as a browser does.
    silence(open) {
      const make = open.document.createElement.bind(open.document), begun = [], {play, pause} = Audio.prototype;
      const hum = {paused: true, play() { hum.paused = false; session.playbackState = 'playing'; return new Promise((_, no) => begun.push(no)); },
        pause() { hum.paused = true; session.playbackState = 'paused'; for (const no of begun.splice(0)) no(new Error('The play() request was interrupted by a call to pause()')); }};
      Audio.prototype.play = function () { session.playbackState = 'playing'; return play.call(this); };
      Audio.prototype.pause = function () { session.playbackState = 'paused'; return pause.call(this); };
      open.document.createElement = name => (name === 'audio' ? hum : make(name));
      return hum;
    }};
}

/* What there is to see in it, down to the last button: what is put away is left out, however it was left. */
const shownIn = node => (node.hidden ? [] : [[node.tagName, ...[...node.attributes].map(({name, value}) => `${name}=${value}`).sort(),
  ...[...node.childNodes].filter(one => one.nodeType === 3 && one.data.trim()).map(one => `“${one.data.trim()}”`)].join(' '), ...[...node.children].flatMap(shownIn)]);

test('a paper opened after another is just what it would have been by itself', async () => {
  const cannot = [
    ['none of it comes', url => { if (/BBB|PDFB/.test(url)) throw new TypeError('Load failed'); }],
    ['its words have not been indexed', url => (/PDFB\/fulltext/.test(url) ? lost() : null)],
    ['all of it is there', () => null]];
  for (const [what, answer] of cannot) for (const screen of ['paper', 'listen', 'detail']) {
    const button = {paper: '.paper-start', listen: '.listen-start'}[screen];
    const open1 = async (open, key, rounds) => (button ? take(open, key, {button, rounds}) : press(open, `#list .row[data-key="${key}"]`, rounds));
    const seen = {};
    for (const first of ['gone through', 'left before it had come', '']) {
      const late = first === 'left before it had come', car = dashboard();
      const {open, server} = await shelf({nav: car.nav, answer, mode: 'read', slow: url => late && /AAA|PDFA/.test(url)}), hum = car.silence(open);
      if (first) await open1(open, 'AAA', 25);
      if (first && !late && button) {
        // It is read out from its second sentence on, looked through and translated, and left with all that open.
        await press(open, `#${screen}-play`, 3); open.speech.start(); await press(open, `#${screen}-next`, 3);
        if (screen === 'paper') {
          await press(open, '#paper-tr', 10); await press(open, '#paper-guide', 5); await press(open, '#paper-find', 3);
          on(open, 'paper-q').value = 'phages'; state_q(on(open, 'paper-q'), open); await open.settle(5);
        }
      }
      if (first && button) await press(open, `#${screen}-back`, 8);
      if (first) await press(open, '#back', 8);
      await open1(open, 'BBB', 45);
      if (late) { assert.ok(server.waiting.length, 'there is something of the first that is still to come'); server.come(); await open.settle(30); }
      const now = [`lock screen: ${car.says()}`, `silence: ${hum.paused ? 'none' : 'played'}`, ...shownIn(on(open, screen))];
      // And so is whatever is opened over it.
      for (const door of {paper: ['paper-more', 'paper-count', 'paper-find', 'paper-guide', 'paper-tr'], listen: ['listen-more'], detail: []}[screen]) {
        await press(open, `#${door}`, 12);
        now.push(`---- ${door}`, ...shownIn(on(open, screen)));
        await press(open, `#${door}`, 4);
      }
      seen[first] = now;
    }
    for (const first of ['gone through', 'left before it had come']) assert.deepEqual(seen[first], seen[''], `${screen}, the other ${first}: ${what}`);
  }
});

test('under a paper that cannot be read out there is no button for it, no speed, and no time left', async () => {
  const far = {on: true}, voice = ['paper-left', 'paper-prev', 'paper-play', 'paper-next', 'paper-rate'];
  const {open} = await shelf({answer: url => { if (far.on && /BBB|PDFB/.test(url)) throw new TypeError('Load failed'); }});
  const shown = () => voice.filter(id => !on(open, id).hidden);
  await take(open, 'AAA');
  assert.match(on(open, 'paper-left').textContent, /^남은 \d+분$/);
  assert.deepEqual(shown(), voice);
  await putBack(open);
  await take(open, 'BBB');
  await until(open, () => !on(open, 'paper-bar').hidden);
  assert.match(on(open, 'paper-where').textContent, /신호가 없어 본문을 가져오지 못했습니다/);
  assert.deepEqual(shown(), []);
  // They are there again with its words, and not before.
  far.on = false;
  open.window.dispatchEvent(new open.window.Event('online'));
  await until(open, () => shown().length);
  assert.match(on(open, 'paper-where').textContent, /^1 \/ \d+ · 1쪽/);
  assert.deepEqual(shown(), voice);
});

test('a paper that has been left is not on the lock screen any more, nor is its silence still played', async () => {
  for (const [screen, button] of [['paper', '.paper-start'], ['listen', '.listen-start']]) {
    const car = dashboard(), {open} = await shelf({nav: car.nav}), hum = car.silence(open), title = 'Retron Septu defence';
    await take(open, 'AAA', {button});
    await press(open, `#${screen}-play`, 3); open.speech.start(); await open.settle(3);
    assert.deepEqual(car.says(), ['playing', title]);
    assert.equal(typeof car.works.play, 'function');
    assert.equal(hum.paused, false);
    await press(open, `#${screen}-play`, 3);
    assert.deepEqual(car.says(), ['paused', title], `${screen}: stopped, it can be gone on with from there`);
    await press(open, `#${screen}-back`, 8);
    assert.deepEqual(car.says(), ['none', null], `${screen}: left, it cannot`);
    assert.equal(car.works.play, null);
    assert.equal(hum.paused, true);
    // Put on again it is there again.
    await press(open, `#detail ${button}`, 20);
    await press(open, `#${screen}-play`, 3); open.speech.start(); await open.settle(3);
    assert.deepEqual(car.says(), ['playing', title]);
    // Read on from its page, which is then put away again: it is still being listened to underneath.
    if (screen === 'listen') {
      await press(open, '#listen-pdf', 20); await press(open, '#paper-play', 3); open.speech.start();
      await press(open, '#paper-back', 8);
      assert.deepEqual(car.says(), ['playing', title]);
      assert.equal(typeof car.works.pause, 'function');
      assert.equal(hum.paused, false);
    }
  }
});

test('the Mac’s voice is not said to be paused while it reads, nor a paper that was left, whatever Safari writes there itself', async () => {
  // In the car the silence is played from the moment the paper is opened, and is put down for the Mac's voice.
  const car = dashboard(), cloud = bakedDropbox({marks: LONG_MARKS});
  const {open} = await shelf({nav: car.nav, stored: {...DROPBOX_LINKED, 'np.drive': '1'}, answer: (url, init) => (/dropbox/.test(url) ? cloud.handle(url, init) : null)});
  const hum = car.silence(open), title = 'Retron Septu defence';
  await take(open, 'BBB', {button: '.listen-start', rounds: 45});
  assert.deepEqual([hum.paused, car.says()[1]], [false, 'PET depolymerase landscape'], 'opened, and not put on yet');
  await putBack(open, 'listen');
  assert.deepEqual([hum.paused, ...car.says()], [true, 'none', null]);
  await take(open, 'AAA', {button: '.listen-start', rounds: 45});
  await press(open, '#listen-play', 5);
  const voice = open.audios.at(-1);
  assert.deepEqual([voice.paused, hum.paused, ...car.says()], [false, true, 'playing', title]);
  voice.to(41); await open.settle(5);
  assert.match(on(open, 'listen-where').textContent, /^2 \/ 3/);
  assert.deepEqual(car.says(), ['playing', title], 'and at the next sentence');
  await press(open, '#listen-play', 5);
  assert.deepEqual(car.says(), ['paused', title]);
});

test('a paper gone on to is on the lock screen while it is on its way, and the car keeps its buttons', async () => {
  const car = dashboard(), {open, server} = await shelf({nav: car.nav, slow: url => /PDFB\/fulltext/.test(url)}), next = 'PET depolymerase landscape';
  car.silence(open);
  await take(open, 'AAA', {button: '.listen-start'});
  await press(open, '#listen-play', 3); open.speech.start(); await open.settle(3);
  await press(open, '#listen-skip-paper', 5);
  assert.match(on(open, 'listen-body').textContent, /가져오는 중/);
  assert.equal(car.says()[1], next);
  assert.equal(typeof car.works.play, 'function');
  server.come();
  await open.settle(25); open.speech.start(); await open.settle(3);
  assert.deepEqual(car.says(), ['playing', next]);
});

test('what becomes of a voice once its paper has been left starts nothing, and puts nothing back on the lock screen', async () => {
  const nothing = (open, car, what) => {
    assert.ok(open.audios.every(one => one.paused) && !open.speech.queue.length, `${what}: nobody asked for it to be read`);
    assert.deepEqual(car.says(), ['none', null], what);
    assert.doesNotMatch(on(open, 'toast').textContent, /받지 못해|다 구웠습니다/, what);
  };
  for (const [screen, button] of [['listen', '.listen-start'], ['paper', '.paper-start']]) {
    /* The Mac's, and the signal it was coming over dies: it has been listened to for long enough to be on this phone, and
       would go on from here, or it has not. It falls silent and the paper is closed, or that is the other way round, or
       the paper has been opened again and not been put on. */
    for (const [seconds, when] of [[61, 'and is closed'], [61, 'closed before'], [61, 'opened again'], [45, 'closed before']]) {
      const what = `${screen}, ${seconds} s, ${when}`, far = {on: false}, car = dashboard(), cloud = bakedDropbox({marks: LONG_MARKS});
      const {open} = await shelf({nav: car.nav, stored: DROPBOX_LINKED, answer: (url, init) => {
        if (far.on) throw new TypeError('Load failed');
        return /dropbox/.test(url) ? cloud.handle(url, init) : null;
      }});
      car.silence(open);
      await take(open, 'AAA', {button, rounds: 45});
      await press(open, `#${screen}-play`, 5);
      const voice = open.audios.at(-1);
      voice.to(41); voice.to(seconds);
      await open.settle(20);
      assert.deepEqual([voice.paused, car.says()[0]], [false, 'playing'], what);
      if (when !== 'and is closed') await press(open, `#${screen}-back`, 8);
      if (when === 'opened again') await press(open, `#detail ${button}`, 45);
      far.on = true;
      open.audios.at(-1).fire('error');
      if (when === 'and is closed') on(open, `${screen}-back`).dispatchEvent(new open.window.Event('click'));
      await open.settle(30);
      if (when === 'opened again') { assert.ok(open.audios.every(one => one.paused), `${what}: it does not put itself on`); await press(open, `#${screen}-back`, 8); }
      else nothing(open, car, what);
      // It is there for the next time, from where it was left: off the phone, or once there is a signal again.
      far.on = seconds > 60;
      await press(open, `#detail ${button}`, 45);
      await press(open, `#${screen}-play`, 10);
      const now = open.audios.at(-1);
      assert.deepEqual([now === voice, now.paused, now.currentTime, open.speech.queue.length], [false, false, 40, 0], what);
      if (far.on) assert.equal(now.src, 'blob:baked');
    }
    // The phone's own, while the Mac was still at it: that it has finished is heard of when the paper has been closed.
    const has = [], late = {on: false}, car = dashboard(), cloud = bakedDropbox({has});
    const {open, server} = await shelf({nav: car.nav, stored: DROPBOX_LINKED, slow: url => late.on && /dropbox/.test(url),
      answer: (url, init) => (/dropbox/.test(url) ? cloud.handle(url, init) : null)});
    car.silence(open);
    await take(open, 'AAA', {button, rounds: 45});
    await press(open, `#${screen}-play`, 3); open.speech.start(); await open.settle(3);
    has.push(VOICE); late.on = true;
    open.document.dispatchEvent(new open.window.Event('visibilitychange'));
    await open.settle(5);
    assert.ok(server.waiting.length, 'it is being looked for');
    await press(open, `#${screen}-back`, 8);
    server.come();
    await open.settle(30);
    nothing(open, car, `${screen}, found late`);
    await press(open, `#detail ${button}`, 45);
    await press(open, `#${screen}-play`, 5);
    assert.deepEqual([open.audios.at(-1)?.paused, open.speech.queue.length], [false, 0], `${screen}: and it is what reads the next time`);
  }
});

/* ---- what went in without this phone hearing of it goes in once ---- */
/* A paper with a note, and with a file that has a mark on it, in a library that minds versions and tokens the
   way Zotero does. */
async function noted({note = '<p>old words</p>', open: before = null, server = badDay(livingServer(2))} = {}) {
  if (!before) {
    server.mac.edit('NOTE', {itemType: 'note', parentItem: 'P1', note, tags: []});
    server.mac.edit('FILE', {...STORED_CHILD[0].data, parentItem: 'P1'});
    server.mac.edit('MARK', {...MARKED[2].data, parentItem: 'FILE'});
  }
  const open = before ? await reopened(before, server) : await boot({server});
  await open.settle(25);
  await press(open, '#list .row[data-key="P1"]', 20);
  return {open, server};
}
const notesIn = server => server.under('P1').filter(row => row.data.itemType === 'note').map(row => row.data.note.replace(/<[^>]*>|\n/g, ''));
/* Zotero does what it is asked, and the answer to the next `times` of them is lost on its way here. */
const lose = (server, method, times = 1, meanwhile = () => {}) => {
  server.between = (url, how) => { if (how === method && times-- > 0) { meanwhile(); throw new TypeError('Load failed'); } };
};
/* The note on the paper's own screen, made to say something else. */
async function rewrite(open, words, so = () => !open.document.querySelector('.note-edit-box')) {
  tap(open, '#detail .note-item', '수정');
  open.document.querySelector('.note-edit-box').value = words;
  tap(open, '#detail .note-item', '저장');
  await until(open, so);
  await open.settle(10);
}

test('a note that was changed is one note still when the answer to that is lost', async () => {
  // One answer lost, or two and it waits to be sent again; and Zotero may say the words back in a wrapper of its own.
  for (const [losses, wrapped] of [[1, false], [2, false], [1, true], [2, true]]) {
    const {open, server} = await noted(), what = `${losses} lost${wrapped ? ', and said back in a wrapper' : ''}`;
    const wrap = data => { if (wrapped && !/^<div/.test(data.note)) data.note = `<div class="zotero-note znv1">${data.note}\n</div>`; };
    lose(server, 'PATCH', losses, () => wrap(server.row('NOTE').data));
    await rewrite(open, 'new words\n\nand <more> of them');
    assert.equal(waiting(open), losses - 1, what);
    if (losses === 2) await sendNow(open);
    assert.deepEqual(notesIn(server), ['new wordsand &lt;more&gt; of them'], what);
    assert.deepEqual([waiting(open), chip(open)], [0, ''], what);
    assert.deepEqual([...open.document.querySelectorAll('#detail .note')].map(n => n.textContent), ['new words\n\nand <more> of them'], what);
  }
});

test('a note changed again before Zotero was heard is one note, with the words that were written last', async () => {
  for (const closed of [false, true]) {
    let {open, server} = await noted();
    lose(server, 'PATCH', 2);
    await rewrite(open, 'new words');                          // it is in Zotero, and waits here all the same
    assert.equal(waiting(open), 1);
    if (closed) {
      // Changed again with no signal at all, and the app is closed on it.
      server.how = onWrites(() => { throw new TypeError('Load failed'); });
      await rewrite(open, 'newer words');
      assert.equal(waiting(open), 1);
      server.how = null;
      ({open} = await noted({open, server}));
      await until(open, () => !waiting(open));
    } else {
      server.how = ({path}) => { if (/children/.test(path)) throw new TypeError('Load failed'); };
      await rewrite(open, 'newer words');
    }
    assert.deepEqual(notesIn(server), ['newer words']);
    assert.equal(waiting(open), 0);
  }
});

test('a note changed again while the first change is on its way is one note, whichever gets there first', async () => {
  for (const first of [true, false]) {
    const {open, server} = await noted();
    const before = JSON.stringify(server.under('P1'));         // what the paper's screen is told when it is opened again: it was read before the change
    let come = null;
    const later = () => new Promise(resolve => { come = () => resolve(null); });
    if (first) server.between = (url, how) => (how === 'PATCH' && !come ? later() : null);       // it is there, and the answer takes its time
    server.how = ({method, path}) => (/children/.test(path) ? new Response(before)
      : !first && method === 'PATCH' && !come ? later() : null);                                 // or it is still on its way there
    await rewrite(open, 'new words', () => come);
    await press(open, '#back', 8);
    await press(open, '#list .row[data-key="P1"]', 20);
    await rewrite(open, 'newer words');
    assert.deepEqual(notesIn(server), ['newer words'], 'the second does not wait for the answer to the first');
    come();
    await open.settle(30);
    assert.deepEqual(notesIn(server), ['newer words'], 'nor does the first come back when it is heard of');
    assert.equal(waiting(open), 0);
  }
});

test('a change that waits is not pushed out by the one before it, whether that goes in at last or dies', async () => {
  for (const arrives of [true, false]) {
    const {open, server} = await noted(), before = JSON.stringify(server.under('P1'));
    let come = null;
    server.how = ({method, path}) => {
      if (/children/.test(path)) return new Response(before);
      if (method !== 'PATCH') return null;
      if (come) throw new TypeError('Load failed');
      return new Promise((resolve, reject) => { come = () => (arrives ? resolve(null) : reject(new TypeError('Load failed'))); });
    };
    await rewrite(open, 'new words', () => come);
    await press(open, '#back', 8);
    await press(open, '#list .row[data-key="P1"]', 20);
    await rewrite(open, 'newer words');
    assert.equal(waiting(open), 1);
    come();
    await open.settle(300);                                    // one that dies is tried once more first
    assert.deepEqual(queued(open).map(row => row.value.text), ['newer words']);
    server.how = null;
    await sendNow(open);
    assert.deepEqual([notesIn(server), waiting(open)], [['newer words'], 0]);
  }
});

test('a note the Mac has written something else in is left alone, and what was written here is put beside it once', async () => {
  const {open, server} = await noted();
  lose(server, 'PATCH', 2);
  await rewrite(open, 'new words');
  server.mac.edit('NOTE', {note: '<p>the Mac says otherwise</p>'});
  lose(server, 'POST');                                          // nor is anything heard of the copy
  await sendNow(open);
  assert.equal(waiting(open), 1);
  await sendNow(open);
  assert.deepEqual(notesIn(server), ['the Mac says otherwise', 'new words']);
  assert.equal(waiting(open), 0);

  // Nor is a change of the lines alone taken for no change, when the note has moved on for a reason of its own.
  const other = await noted();
  other.server.mac.edit('NOTE', {tags: [{tag: 'methods'}]});
  await rewrite(other.open, 'old\n\nwords');
  assert.equal(other.server.row('NOTE').data.note, '<p>old</p><p>words</p>');
  assert.equal(notesIn(other.server).length, 1);
});

/* A note as it is in Zotero, and what else the paper has in the way of notes. */
const notesNow = server => [server.row('NOTE').data.note, ...notesIn(server).slice(1)];
test('what the Mac has put into a note is not written over by the next change from here, though its words were written here', async () => {
  const theirs = {
    'a picture': '<p>first words</p><p><img data-attachment-key="PIC" width="300"></p>',
    'a citation': '<p>first words<span class="citation" data-citation="%7B%7D"></span></p>',
    'a bold word': '<div data-schema-version="9"><p>first <strong>words</strong></p></div>',
    'an indent': '<p style="padding-left: 40px">first words</p>'
  };
  const ways = ['in a tunnel', 'closed in a tunnel', 'while the words were being written', 'and the first change was never heard of'];
  for (const [what, mac] of Object.entries(theirs)) for (const way of what === 'a picture' ? ways : ways.slice(0, 1)) {
    let {open, server} = await noted();
    if (way === ways[3]) lose(server, 'PATCH', 2);
    await rewrite(open, 'first words');
    if (way === ways[2]) {
      tap(open, '#detail .note-item', '수정');
      server.mac.edit('NOTE', {note: mac});
      open.document.querySelector('.note-edit-box').value = 'second words';
      tap(open, '#detail .note-item', '저장');
    } else {
      server.how = noSignal;
      await rewrite(open, 'second words');
      server.mac.edit('NOTE', {note: mac});
      server.how = null;
      if (way === ways[1]) ({open} = await noted({open, server})); else await sendNow(open);
    }
    await until(open, () => !waiting(open) && notesIn(server).length > 1, 5);
    assert.deepEqual([notesNow(server), waiting(open)], [[mac, 'second words'], 0], `${what}, ${way}`);
  }
});

test('words the Mac has gone back to are the Mac’s, though they were written here before', async () => {
  const {open, server} = await noted();
  await rewrite(open, 'first words');
  await rewrite(open, 'second words');
  tap(open, '#detail .note-item', '수정');
  server.mac.edit('NOTE', {note: '<p>first words</p>'});
  open.document.querySelector('.note-edit-box').value = 'third words';
  tap(open, '#detail .note-item', '저장');
  await until(open, () => notesIn(server).length > 1, 5);
  assert.deepEqual(notesIn(server), ['first words', 'third words']);
});

test('words put beside the Mac’s are there once, though the answer to that was lost and they are sent again', async () => {
  const {open, server} = await noted();
  tap(open, '#detail .note-item', '수정');
  server.mac.edit('NOTE', {note: '<p>what the Mac wrote</p>'});
  lose(server, 'POST');
  open.document.querySelector('.note-edit-box').value = 'what the phone wrote';
  tap(open, '#detail .note-item', '저장');
  await until(open, () => waits(open));
  assert.deepEqual(notesIn(server), ['what the Mac wrote', 'what the phone wrote'], 'it is there, and that is not known');
  await sendNow(open);
  await until(open, () => !waiting(open));
  assert.deepEqual(notesIn(server), ['what the Mac wrote', 'what the phone wrote']);
});

test('a note changed twice is one note, though its list was read before the first of the changes', async () => {
  const {open, server} = await noted(), before = JSON.stringify(server.under('P1'));
  server.how = ({path}) => (/children/.test(path) ? new Response(before) : null);
  await rewrite(open, 'first words');
  assert.equal(open.document.querySelector('#detail .note').textContent, 'old words', 'the list has not heard of it');
  server.tried.length = 0;
  await rewrite(open, 'second words');
  assert.deepEqual([notesIn(server), server.tried.length], [['second words'], 1], 'and it sets out from what is there now');
});

test('a waiting change to a note, changed once more, does not take away what the Mac has written in it meanwhile', async () => {
  for (const closed of [false, true]) {
    let {open, server} = await noted();
    server.how = onWrites(() => no(409));                      // it can be read, and not written to
    await rewrite(open, 'phone one');
    server.mac.edit('NOTE', {note: '<p>the Mac wrote a long paragraph here</p>'});
    if (closed) ({open} = await noted({open, server}));
    else { await press(open, '#back', 8); await press(open, '#list .row[data-key="P1"]', 20); }
    assert.equal(open.document.querySelector('#detail .note').textContent, 'phone one', 'what waits is what is shown');
    server.how = null;
    await rewrite(open, 'phone two');
    await until(open, () => !waiting(open), 5);
    assert.deepEqual([notesIn(server), waiting(open)], [['the Mac wrote a long paragraph here', 'phone two'], 0], `${closed ? 'closed' : 'open'}`);
  }
});

/* The two papers of the shelf in such a library, with the first of them open at its first page. */
async function living({before = () => {}, ...options} = {}) {
  const zotero = badDay(livingServer(0));
  for (const row of [...ITEMS, ...SHELVED]) zotero.mac.edit(row.key, row.data);
  before(zotero);
  const {open, server} = await shelf({zotero, ...options});
  await take(open, 'AAA');
  open.document.querySelector('#paper-view .pdf-page').getBoundingClientRect = () => ({left: 0, top: 0, right: 612, bottom: 792, width: 612, height: 792});
  return {open, server, zotero, mark: () => zotero.row('MARKAAA').data};
}
/* The mark on that page touched, so that its bar is there: the colour it is in, and its memo. */
async function touch(open) {
  on(open, 'paper-view').dispatchEvent(Object.assign(new open.window.Event('click', {bubbles: true}), {clientX: 100, clientY: 792 - 120}));
  await open.settle(5);
  const dot = on(open, 'paper-mark').querySelector('.dot[aria-pressed="true"]');
  return {colour: dot && dot.getAttribute('aria-label'), memo: on(open, 'paper-mark').querySelector('.mark-memo')?.textContent || ''};
}
const paint = (open, name) => on(open, 'paper-mark').querySelector(`.dot[aria-label="${name}"]`).dispatchEvent(new open.window.Event('click'));
const say = open => on(open, 'toast').textContent;
/* What the network is doing has been done. */
const quiet = (open, zotero, times) => until(open, () => zotero.tried.length >= times).then(() => open.settle(15));

test('a colour, a memo and a rubbing-out are as they were asked for when only the answer was lost', async () => {
  const {open, zotero, mark} = await living();
  lose(zotero, 'PATCH');
  await touch(open);
  paint(open, '파랑');
  await quiet(open, zotero, 2);
  assert.equal(mark().annotationColor, '#2ea8e5');
  assert.equal((await touch(open)).colour, '파랑', 'and it is on the page');
  assert.doesNotMatch(say(open), /다른 곳에서/, 'nobody else has changed it');

  zotero.tried.length = 0;
  lose(zotero, 'PATCH');
  tap(open, '#paper-mark', '메모');
  open.document.querySelector('#paper-mark .mark-note-input').value = 'look again';
  tap(open, '#paper-mark', '메모 저장');
  await quiet(open, zotero, 2);
  assert.equal(mark().annotationComment, 'look again');
  assert.equal(say(open), '메모를 저장했습니다');
  assert.deepEqual(await touch(open), {colour: '파랑', memo: 'look again'});

  zotero.tried.length = 0;
  paint(open, '보라');
  await quiet(open, zotero, 1);
  assert.deepEqual([mark().annotationColor, zotero.tried.length], ['#a28ae5', 1], 'the version it is at is known now');

  zotero.tried.length = 0;
  lose(zotero, 'DELETE');
  await touch(open);
  tap(open, '#paper-mark', '지우기');
  await quiet(open, zotero, 2);
  assert.equal(zotero.row('MARKAAA'), undefined);
  assert.deepEqual(marksShown(open), [], 'it does not come back');
  assert.equal(say(open), '표시를 지웠습니다');
  assert.equal(waiting(open), 0);
});

test('a mark changed twice on a slow signal is as it was put last', async () => {
  // The first change is there and its answer is late; it is late in getting there; or it does not get there at all, and neither does the second yet.
  for (const day of ['answered late', 'there late', 'neither']) {
    const {open, zotero, mark} = await living();
    let come = null;
    const later = then => new Promise((resolve, reject) => { come = () => then(resolve, reject); });
    const dead = () => { throw new TypeError('Load failed'); };
    if (day === 'answered late') zotero.between = (url, how) => (how === 'PATCH' && !come ? later(go => go()) : null);
    else zotero.how = ({method}) => (method !== 'PATCH' ? null : !come ? later(day === 'neither' ? (_, no) => no(new TypeError('Load failed')) : go => go(null)) : day === 'neither' ? dead() : null);
    await touch(open);
    paint(open, '파랑');
    await open.settle(5);
    assert.equal((await touch(open)).colour, '파랑', `${day}: it is on the page at once`);
    paint(open, '보라');
    await quiet(open, zotero, 2);
    if (day === 'neither') await until(open, () => waits(open));
    come();
    await open.settle(day === 'neither' ? 300 : 30);
    assert.equal((await touch(open)).colour, '보라', `${day}: what was put last is on the page`);
    assert.doesNotMatch(say(open), /다른 곳에서/, day);
    zotero.how = null;
    if (day === 'neither') {
      assert.deepEqual(queued(open).map(row => row.value.colour), ['#a28ae5'], 'and it is what waits to be sent');
      await sendNow(open);
    }
    assert.equal(mark().annotationColor, '#a28ae5', `${day}: and in Zotero`);
    assert.equal(waiting(open), 0, day);
  }
});

test('what the Mac has done to a mark is not written over, and what it has not touched is no hindrance', async () => {
  const {open, zotero, mark} = await living();
  zotero.mac.edit('MARKAAA', {annotationColor: '#ff6666'});
  await touch(open);
  paint(open, '파랑');
  await quiet(open, zotero, 1);
  assert.equal(mark().annotationColor, '#ff6666');
  assert.match(say(open), /다른 곳에서 먼저 바뀌었습니다/);
  assert.equal((await touch(open)).colour, '녹색', 'the page goes back to what it was');

  tap(open, '#paper-mark', '메모');
  open.document.querySelector('#paper-mark .mark-note-input').value = 'look again';
  tap(open, '#paper-mark', '메모 저장');
  await quiet(open, zotero, 2);
  assert.deepEqual([mark().annotationComment, mark().annotationColor], ['look again', '#ff6666'], 'the memo is another matter than the colour');
  assert.equal(say(open), '메모를 저장했습니다');
});

test('a colour or a memo the Mac has gone back to is not written over, though it was given here before', async () => {
  const {open, zotero, mark} = await living();
  await touch(open); paint(open, '파랑'); await quiet(open, zotero, 1);
  await touch(open); paint(open, '보라'); await quiet(open, zotero, 2);
  zotero.mac.edit('MARKAAA', {annotationColor: '#2ea8e5'});
  await touch(open); paint(open, '빨강'); await quiet(open, zotero, 3);
  assert.equal(mark().annotationColor, '#2ea8e5');
  assert.match(say(open), /다른 곳에서 먼저 바뀌었습니다/);

  const write = async (words, times) => {
    zotero.tried.length = 0;
    await touch(open);
    tap(open, '#paper-mark', '메모');
    open.document.querySelector('#paper-mark .mark-note-input').value = words;
    tap(open, '#paper-mark', '메모 저장');
    await quiet(open, zotero, times);
  };
  await write('look again', 1);
  await write('look here', 1);
  zotero.mac.edit('MARKAAA', {annotationComment: 'look again'});
  await write('look there', 1);
  assert.equal(mark().annotationComment, 'look again');
  assert.match(say(open), /다른 곳에서 먼저 바뀌었습니다/);
});

test('a tag put on and taken off again is off, though the first of the two was never answered', async () => {
  const {open, server} = await noted();
  const names = () => server.row('P1').data.tags.map(tag => tag.tag);
  const tag = () => [...open.document.querySelectorAll('#detail .tags .chip-btn')].map(b => b.textContent).filter(name => name !== '+ 태그');
  const put = async name => {
    tap(open, '#detail .tags', '+ 태그');
    open.document.querySelector('#detail .tag-input').value = name;
    tap(open, '#detail .tag-add-row', '추가');
    await until(open, () => tag().includes(name));
  };
  const drop = async name => {
    open.document.querySelector(`#detail .chip-x[aria-label^="${name}"]`).dispatchEvent(new open.window.Event('click'));
    await until(open, () => !tag().includes(name));
  };
  lose(server, 'PATCH', 2);
  await put('phage');
  assert.deepEqual([names(), waiting(open)], [['phage'], 1], 'Zotero has it, and this phone does not know');
  server.how = onWrites(() => { throw new TypeError('Load failed'); });
  await drop('phage');
  server.how = null;
  await sendNow(open);
  assert.deepEqual([names(), waiting(open), tag()], [[], 0, []]);

  // And the other way about: what was taken off and put back is on.
  await put('phage');
  lose(server, 'PATCH', 2);
  await drop('phage');
  assert.deepEqual([names(), waiting(open)], [[], 1]);
  server.how = onWrites(() => { throw new TypeError('Load failed'); });
  await put('phage');
  server.how = null;
  await sendNow(open);
  assert.deepEqual([names(), waiting(open), tag()], [['phage'], 0, ['phage']]);
});

test('a tag or a shelf put on and taken off again here stays when it is the Mac that has put it on', async () => {
  // The signal is back, or the library is read again first: then the phone's own copy has it already.
  for (const [word, how] of [['tag', sendNow], ['tag', syncNow], ['shelf', sendNow], ['shelf', syncNow]]) {
    const server = badDay(livingServer(2));
    server.mac.shelve('C1', 'Phage defence');
    server.mac.shelve('C2', 'Reading group');
    const open = await boot({server});
    await open.settle(20);
    await press(open, '#list .row[data-key="P1"]', 20);
    server.how = noSignal;
    if (word === 'tag') {
      await tagged(open, 'phage');
      await until(open, () => says(open).tags.includes('phage'));
      open.document.querySelector('#detail .chip-x[aria-label^="phage"]').dispatchEvent(new open.window.Event('click'));
    } else for (const label of ['Phage defence', '✓ Phage defence']) {
      tap(open, '#detail', '+ 컬렉션');
      await choose(open, label);
      await until(open, () => waits(open));
      await open.settle(5);
    }
    await until(open, () => /Remove$/.test(queued(open)[0]?.kind));
    server.mac.edit('P1', word === 'tag' ? {tags: [{tag: 'phage'}, {tag: 'capsid'}]} : {collections: ['C1', 'C2']});
    server.how = null;
    await how(open);
    await until(open, () => !waiting(open), 5);
    const {tags, collections} = server.row('P1').data, there = word === 'tag' ? tags.map(({tag}) => tag) : collections;
    assert.deepEqual([there, waiting(open)], [word === 'tag' ? ['phage', 'capsid'] : ['C1', 'C2'], 0], `${word}, ${how.name}`);
    await press(open, '#back', 8);
    if (word === 'tag') assert.deepEqual((await pageOf(open)).tags, ['phage', 'capsid'], 'and the paper has it here too');
  }
});

test('a note is saved once however long the answer takes, and what is written meanwhile is kept', async () => {
  const {open, server} = await noted();
  const box = () => open.document.querySelector('#detail .note-box:not(.note-edit-box)');
  const save = () => [...open.document.querySelectorAll('#detail button')].find(b => b.textContent === '메모 저장');
  const type = words => { box().value = words; box().dispatchEvent(new open.window.Event('input')); };
  const posts = () => server.tried.filter(write => write.method === 'POST').length;
  let come = [];
  server.between = (url, how) => (how === 'POST' ? new Promise(resolve => come.push(resolve)) : null);
  type('Ask about the operon.');
  tap(open, '#detail', '메모 저장');
  await open.settle(5);
  assert.equal(save().disabled, true, 'it is on its way');

  // Left, and opened again: the words are still there, for they have not been heard of, but they are not to be saved twice.
  await press(open, '#back', 8);
  await press(open, '#list .row[data-key="P1"]', 20);
  assert.deepEqual([box().value, save().disabled], ['Ask about the operon.', true]);
  save().dispatchEvent(new open.window.Event('click'));
  await open.settle(5);
  assert.equal(posts(), 1);
  // Something else may be, and does not wait for the first.
  type('And the strain list.');
  assert.equal(save().disabled, false);
  tap(open, '#detail', '메모 저장');
  await open.settle(5);
  type('Then a third');
  for (const go of come.splice(0)) go();
  await open.settle(20);
  assert.deepEqual(notesIn(server), ['old words', 'Ask about the operon.', 'And the strain list.']);
  assert.equal(box().value, 'Then a third', 'the box is not emptied under the pen');
  assert.equal(open.storage.get('np.draft.P1'), 'Then a third');
  assert.equal(save().disabled, false);

  // The screen that is open when the answer comes is the one that is put right.
  type('Ask again.');
  tap(open, '#detail', '메모 저장');
  await open.settle(5);
  await press(open, '#back', 8);
  await press(open, '#list .row[data-key="P1"]', 20);
  for (const go of come.splice(0)) go();
  await open.settle(20);
  assert.deepEqual([box().value, open.storage.has('np.draft.P1'), posts()], ['', false, 3]);
  assert.match(open.document.querySelector('#detail .notes').textContent, /Ask again\./);
});

test('a line that is on its way is on the page when its paper is opened again, and is there once', async () => {
  const {open, zotero} = await living();
  let come = null;
  zotero.between = (url, how) => (how === 'POST' ? new Promise(resolve => { come = resolve; }) : null);
  await pen(open);
  const strokes = () => open.document.querySelectorAll('#paper-view .pdf-ink-svg path').length;
  assert.equal(strokes(), 1);
  assert.ok(come, 'nobody has answered yet');
  await putBack(open);
  await take(open, 'AAA');
  assert.equal(strokes(), 1, 'it has not gone from the page for that');
  come();
  await open.settle(20);
  assert.equal(strokes(), 1);
  assert.equal(zotero.under('PDFA').length, 2, 'the mark from the Mac, and the one stroke');
  assert.equal(waiting(open), 0);
});

test('a list of notes is not drawn afresh under somebody who is writing in it, and is as soon as they have done', async () => {
  for (const end of ['취소', '저장']) {
    const {open, server} = await noted();
    const box = open.document.querySelector('#detail .note-box:not(.note-edit-box)'), shown = () => [...open.document.querySelectorAll('#detail .note')].map(n => n.textContent);
    let come = null;
    server.between = (url, how) => (how === 'POST' ? new Promise(resolve => { come = resolve; }) : null);
    box.value = 'A new thought.'; box.dispatchEvent(new open.window.Event('input'));
    tap(open, '#detail', '메모 저장');
    await until(open, () => come);
    tap(open, '#detail .note-item', '수정');
    const edit = open.document.querySelector('.note-edit-box');
    edit.value = 'half a sen';
    server.between = null; come();
    await open.settle(30);
    assert.equal(open.document.querySelector('.note-edit-box'), edit, 'what is being written is left alone');
    assert.deepEqual([edit.value, notesIn(server)], ['half a sen', ['old words', 'A new thought.']]);
    tap(open, '#detail .note-item', end);
    await until(open, () => shown().length === 2, 5);
    assert.deepEqual(shown(), [end === '취소' ? 'old words' : 'half a sen', 'A new thought.'], `${end}: what was saved meanwhile is in the list`);
  }
});

test('a note or a line that waited until Zotero had forgotten its token is looked for before it is sent again', async () => {
  const {open, server} = await noted(), day = 24 * 3600_000;
  const line = {itemType: 'annotation', parentItem: 'FILE', annotationType: 'highlight', annotationText: 'the enzyme', annotationSortIndex: '00001|000100|00050',
    annotationPosition: '{"pageIndex":1,"rects":[[72,700,300,712]]}', annotationColor: '#ffd400'};
  const at = Date.now() - day, then = new Date(at - 5000).toISOString();
  // Yesterday both went in, and neither was heard of. The same words had been written once before, a week ago.
  server.mac.edit('OLD', {itemType: 'note', parentItem: 'P1', note: '<p>Check this.</p>', tags: [], dateAdded: new Date(at - 7 * day).toISOString()});
  server.mac.edit('NEW', {itemType: 'note', parentItem: 'P1', note: '<p>Ask about the operon.</p>', tags: [], dateAdded: then});
  server.mac.edit('LINE', {...line, dateAdded: then});
  server.forget();
  hold(open, {kind: 'note', key: 'P1', value: 'Ask about the operon.', at, token: 'a'.repeat(32)},
    {kind: 'mark', key: 'FILE:00001|000100|00050', value: line, at, token: 'b'.repeat(32)});
  await sendNow(open);
  assert.deepEqual([notesIn(server), waiting(open)], [['old words', 'Check this.', 'Ask about the operon.'], 0]);
  assert.equal(server.under('FILE').length, 2);
  // What is not there goes, and so do words that were only written there before.
  hold(open, {kind: 'note', key: 'P1', value: 'Check this.', at, token: 'c'.repeat(32)},
    {kind: 'mark', key: 'FILE:00001|000200|00050', value: {...line, annotationSortIndex: '00001|000200|00050'}, at, token: 'd'.repeat(32)});
  await sendNow(open);
  assert.deepEqual([notesIn(server), waiting(open)], [['old words', 'Check this.', 'Ask about the operon.', 'Check this.'], 0]);
  assert.equal(server.under('FILE').length, 3);
  // While nobody can say, it waits.
  hold(open, {kind: 'note', key: 'P1', value: 'Another day.', at, token: 'e'.repeat(32)});
  server.how = ({method, path}) => { if (method === 'GET' && /children/.test(path)) throw new TypeError('Load failed'); };
  open.document.getElementById('held').dispatchEvent(new open.window.Event('click'));
  await open.settle(30);
  assert.equal(waiting(open), 1);
});

test('a translation is one note in Zotero when the answer to saving it was lost, or takes its time', async () => {
  const machine = url => (/translate\.googleapis|mymemory/.test(url)
    ? new Response(JSON.stringify([[['기계가 새로 번역한 문장이다.', 'src']]]), {status: 200, headers: {'Content-Type': 'application/json'}}) : null);
  const saver = open => on(open, 'paper-tr-save'), notes = zotero => zotero.under('AAA').filter(row => row.data.itemType === 'note').length;
  const translated = async () => {
    const world = await living({mode: 'read', answer: machine});
    await press(world.open, '#paper-tr', 20);
    await until(world.open, () => !saver(world.open).hidden);
    return world;
  };
  const {open, zotero} = await translated();
  lose(zotero, 'POST');
  await press(open, '#paper-tr-save', 20);
  assert.equal(notes(zotero), 1);
  assert.match(say(open), /신호/, 'nobody said so');
  await press(open, '#paper-tr-save', 30);
  assert.equal(notes(zotero), 1);
  assert.equal(say(open), 'Zotero 번역 노트로 저장했습니다', 'it is the very same, so it is saved');
  assert.equal(saver(open).hidden, true);

  const slow = await translated();
  let come = null;
  slow.zotero.between = (url, how) => (how === 'POST' ? new Promise(resolve => { come = resolve; }) : null);
  await press(slow.open, '#paper-tr-save', 10);
  assert.ok(come);
  await putBack(slow.open);
  await take(slow.open, 'AAA');
  await press(slow.open, '#paper-tr', 20);
  assert.equal(saver(slow.open).disabled, true, 'it is being saved, whichever screen it was asked for on');
  await press(slow.open, '#paper-tr-save', 10);
  come();
  await slow.open.settle(20);
  assert.equal(notes(slow.zotero), 1);
  assert.equal(saver(slow.open).disabled, false);
});

/* ---- a change taken back in the list of what waits ---- */
const noSignal = () => { throw new TypeError('Load failed'); };
async function listOf(open) {
  on(open, 'held').dispatchEvent(Object.assign(new open.window.Event('contextmenu'), {preventDefault() {}}));
  await open.settle(15);
}
async function takeBack(open, label) {
  await listOf(open);
  await choose(open, label);
}
const wayBack = open => (on(open, 'toast').hidden ? null : open.document.querySelector('#toast .undo'));
async function putItBack(open) {
  assert.ok(wayBack(open), `there is a way back (${say(open)})`);
  wayBack(open).dispatchEvent(new open.window.Event('click'));
  await open.settle(15);
}
/* What the page of the paper that is open says of it, and the same for one that is opened to look. */
const says = open => {
  const all = where => [...open.document.querySelectorAll(`#detail ${where}`)];
  return {status: all('.seg button').find(b => b.getAttribute('aria-pressed') === 'true').textContent, stars: all('.rate .on').length,
    tags: all('.chip-wrap .chip-btn').map(b => b.textContent), inside: all('.hero .tags .chip-btn:not(.chip-add)').map(b => b.textContent)};
};
async function pageOf(open, key = 'P1') {
  await press(open, `#list .row[data-key="${key}"]`, 20);
  const there = says(open);
  await press(open, '#back', 8);
  return there;
}
async function tagged(open, tag) {
  tap(open, '#detail', '+ 태그');
  open.document.querySelector('#detail .tag-input').value = tag;
  tap(open, '#detail .tag-add-row', '추가');
}

test('whatever is taken back in the list of what waits can be put back, just as it was', async () => {
  const {open, server} = await noted();
  server.how = noSignal;
  const mark = {...MARKED[2].data, parentItem: 'FILE'}, words = {key: 'NOTE', version: 1, baseHtml: '<p>old words</p>', parentKey: 'P1'};
  for (const [word, row] of Object.entries({
    '메모 추가': {kind: 'note', key: 'P1', value: 'a thought\n\nand another', token: 't'.repeat(32), tried: 2, why: 'busy'},
    '메모 수정': {kind: 'noteEdit', key: 'NOTE', value: {...words, text: 'new words'}},
    '메모 삭제': {kind: 'noteDelete', key: 'NOTE', value: {key: 'NOTE', version: 1}},
    '주석 추가': {kind: 'mark', key: 'FILE', value: mark},
    '주석 삭제': {kind: 'unmark', key: 'MARK', value: {key: 'MARK', version: 1}},
    '주석 색 변경': {kind: 'recolour', key: 'MARK', value: {key: 'MARK', version: 1, colour: '#2ea8e5'}},
    '주석 메모': {kind: 'comment', key: 'MARK', value: {key: 'MARK', version: 1, comment: 'look again'}},
    '읽기 상태': {kind: 'status', key: 'P1', value: 'done'},
    '별점': {kind: 'rating', key: 'P1', value: 4},
    '태그 추가': {kind: 'tagAdd', key: 'P1', value: 'mine'},
    '태그 삭제': {kind: 'tagRemove', key: 'P1', value: 'phage'},
    '컬렉션 추가': {kind: 'colAdd', key: 'P1', value: 'C1'},
    '컬렉션 제거': {kind: 'colRemove', key: 'P1', value: 'C1'}
  })) {
    hold(open, row);
    const [before] = queued(open);
    await takeBack(open, `${word} 취소 · Paper 1`);
    assert.deepEqual([waiting(open), chip(open)], [0, ''], `${word}: it waits no more`);
    await putItBack(open);
    assert.deepEqual([queued(open), chip(open)], [[before], '보낼 변경 1건'], `${word}: it waits again, as it was`);
    open.window.indexedDB._stores.get('queue').clear();
  }
});

test('a note taken back stays so when the app is closed on it, and one put back goes in once', async () => {
  for (const back of [false, true]) {
    let {open, server} = await noted();
    server.how = noSignal;
    open.document.querySelector('#detail .note-box').value = 'a thought';
    tap(open, '#detail', '메모 저장');
    await until(open, () => waits(open));
    const kept = queued(open);
    await takeBack(open, '메모 추가 취소 · Paper 1');
    if (back) await putItBack(open);
    open = await reopened(open, server);
    await open.settle(20);
    assert.deepEqual([queued(open), chip(open)], back ? [kept, '보낼 변경 1건'] : [[], '']);
    server.how = null;
    server.tried.length = 0;
    lose(server, 'POST');                                      // nor is anything heard of it the first time
    await syncNow(open, 60);
    if (back) {
      await until(open, () => server.tried.length);
      await open.settle(15);
      await sendNow(open);
    }
    assert.deepEqual(notesIn(server), back ? ['old words', 'a thought'] : ['old words']);
    assert.deepEqual([server.tried.length, waiting(open)], [back ? 2 : 0, 0]);
  }
});

test('a change taken back is off the paper too, with no signal and when the app is opened again', async () => {
  const server = badDay(livingServer(2));
  server.mac.shelve('C1', 'Phage defence');
  server.mac.shelve('C2', 'Reading group');
  server.mac.edit('P1', {tags: [{tag: '/unread', type: 1}, {tag: 'phage'}], extra: 'Rating: 2\nCitations: 7', collections: ['C1']});
  let open = await boot({server});
  await open.settle();
  const was = {status: '안 읽음', stars: 2, tags: ['phage'], inside: ['Phage defence']}, there = JSON.stringify(server.row('P1'));
  assert.deepEqual(await pageOf(open), was);

  // All that can be pressed on the page of a paper, with no signal.
  server.how = noSignal;
  await press(open, '#list .row[data-key="P1"]', 20);
  tap(open, '#detail .seg', '완료');
  await until(open, () => waits(open));
  open.document.querySelectorAll('#detail .rate button')[4].dispatchEvent(new open.window.Event('click'));
  await open.settle(10);
  await tagged(open, 'mine');
  await open.settle(10);
  await press(open, '#detail .chip-x', 10);
  for (const shelf of ['✓ Phage defence', 'Reading group']) { tap(open, '#detail', '+ 컬렉션'); await choose(open, shelf); }
  await press(open, '#back', 8);
  const now = {status: '완료', stars: 5, tags: ['mine'], inside: ['Reading group']};
  assert.deepEqual([await pageOf(open), waiting(open)], [now, 6]);

  await takeBack(open, '읽기 상태 취소 · Paper 1');
  assert.deepEqual(await pageOf(open), {...now, status: '안 읽음'}, 'that one, and none of the others');
  await takeBack(open, '별점 취소 · Paper 1');
  await putItBack(open);
  assert.deepEqual(await pageOf(open), {...now, status: '안 읽음'}, 'and what is put back is there again');
  open = await reopened(open, server);
  await open.settle(20);
  assert.deepEqual([await pageOf(open), waiting(open)], [{...now, status: '안 읽음'}, 5], 'the app says the same when it is opened again');

  for (const word of ['컬렉션 추가', '태그 삭제', '별점', '태그 추가', '컬렉션 제거']) await takeBack(open, `${word} 취소 · Paper 1`);
  assert.deepEqual([await pageOf(open), waiting(open)], [was, 0]);
  open = await reopened(open, server);
  await open.settle(20);
  assert.deepEqual(await pageOf(open), was);
  server.how = null;
  await syncNow(open);
  assert.equal(JSON.stringify(server.row('P1')), there, 'and Zotero never heard of any of it');
});

test('a change taken back does not go out with the next one to that paper, nor one that waits with another', async () => {
  const server = badDay(livingServer(2));
  const open = await boot({server});
  await open.settle();
  server.how = noSignal;
  await pressStatus(open, '완료', 5);
  await until(open, () => waits(open));
  await takeBack(open, '읽기 상태 취소 · Paper 1');
  server.how = null;
  await tagged(open, 'mine');
  await until(open, () => server.row('P1').data.tags.length);
  assert.deepEqual(statusTags(server.row('P1')), ['mine']);

  // Two wait, and the signal goes again when the first of them is in: the other is still this phone's own.
  await open.settle(15);
  server.how = noSignal;
  tap(open, '#detail .seg', '읽는 중');
  await until(open, () => waits(open));
  await tagged(open, 'later');
  await until(open, () => waits(open) === 2);
  let through = 1;
  server.how = ({method}) => (method === 'PATCH' && through-- > 0 ? null : noSignal());
  await sendNow(open, 5);
  await until(open, () => waits(open) === 1 && /1건/.test(chip(open)));
  assert.deepEqual(statusTags(server.row('P1')), ['mine', '/reading'], 'each goes by itself');
  await press(open, '#back', 8);
  assert.deepEqual((await pageOf(open)).tags, ['mine', 'later'], 'while the page has them both');
  await takeBack(open, '태그 추가 취소 · Paper 1');
  server.how = null;
  await syncNow(open);
  assert.deepEqual(statusTags(server.row('P1')), ['mine', '/reading']);
  assert.deepEqual(await pageOf(open), {status: '읽는 중', stars: 0, tags: ['mine'], inside: []});
});

test('what is on its way to Zotero is taken back if it does not get there, and what is there is not said to have been', async () => {
  const {open, server} = await noted();
  const online = () => open.window.dispatchEvent(new open.window.Event('online'));
  let come = null;
  hold(open, {kind: 'note', key: 'P1', value: 'a thought'});
  // The list is open when the signal comes back, and what is in it sets out from under it.
  for (const arrives of [false, true]) {
    come = null;
    server.how = ({method}) => (method !== 'POST' ? null
      : new Promise((resolve, reject) => { come = () => (arrives ? resolve(null) : reject(new TypeError('Load failed'))); }));
    await listOf(open);
    online();
    await until(open, () => come);
    await choose(open, '메모 추가 취소 · Paper 1');
    assert.match(say(open), /보내는 중/, 'whether it can be is not known yet');
    assert.equal(wayBack(open), null, 'nothing was done that could be undone');
    come();
    await until(open, () => !/보내는 중/.test(chip(open) + say(open)));
    assert.match(say(open), arrives ? /이미 보낸 변경|1건을 보냈습니다/ : /취소했습니다/);
    assert.deepEqual([waiting(open), !!wayBack(open)], [0, !arrives]);
    await sendNow(open);
    assert.deepEqual(notesIn(server), arrives ? ['old words', 'a thought'] : ['old words'], 'and it does not go out after that');
    if (!arrives) { server.how = noSignal; await putItBack(open); assert.equal(waiting(open), 1); }
  }

  server.how = null;
  hold(open, {kind: 'note', key: 'P1', value: 'another', token: 'a'.repeat(32)});
  await listOf(open);
  online();
  await until(open, () => !waiting(open));
  await open.settle(10);
  await choose(open, '메모 추가 취소 · Paper 1');
  assert.match(say(open), /이미 보낸 변경/);
  assert.equal(wayBack(open), null);
  assert.deepEqual(notesIn(server), ['old words', 'a thought', 'another']);
});

test('a change that is being taken back, or has been, is not said to have been sent when it is pressed again', async () => {
  const {open, server} = await noted(), line = '메모 추가 취소 · Paper 1';
  const online = () => open.window.dispatchEvent(new open.window.Event('online'));
  let come = null;
  hold(open, {kind: 'note', key: 'P1', value: 'a thought'});
  // The second press comes while the first is still waiting to hear; or from a list that was opened then, after it has.
  for (const second of ['meanwhile', 'after']) {
    come = null;
    server.how = ({method}) => (method !== 'POST' ? null : new Promise((_, reject) => { come = () => reject(new TypeError('Load failed')); }));
    await listOf(open);
    online();
    await until(open, () => come);
    await choose(open, line);
    assert.match(say(open), /보내는 중/);
    await listOf(open);
    if (second === 'meanwhile') {
      on(open, 'toast').textContent = 'what something else has to say';
      await choose(open, line);
      assert.equal(say(open), 'what something else has to say', 'it says nothing over it');
      on(open, 'toast').hidden = true;
      await listOf(open);
      await choose(open, line);
      assert.match(on(open, 'toast').hidden ? '' : say(open), /보내는 중/, 'with nothing else said, what it waits for is said again');
    }
    come();
    await until(open, () => /취소했습니다/.test(say(open)));
    await open.settle(10);
    if (second === 'after') await choose(open, line);
    assert.match(say(open), /취소했습니다/, second);
    assert.equal(waiting(open), 0);
    server.how = noSignal;
    await putItBack(open);
    assert.equal(waiting(open), 1, 'the way back is still there, and it is back');
  }
  // Back among the ones waiting it is one of them: it can be taken out again, and once it has gone out that is what is said.
  await takeBack(open, line);
  assert.match(say(open), /취소했습니다/);
  await putItBack(open);
  await listOf(open);
  server.how = null;
  online();
  await until(open, () => !waiting(open));
  await open.settle(10);
  await choose(open, line);
  assert.match(say(open), /이미 보낸 변경/);
});

test('what cannot be taken out is not said to have been, and what cannot be put back can still be', async () => {
  const {open, server} = await noted();
  server.how = noSignal;
  hold(open, {kind: 'note', key: 'P1', value: 'a thought'});
  const idb = open.window.indexedDB, shelf = open.window.localStorage, keep = shelf.setItem;
  const broken = is => { idb.shut = is; if (is) idb.drop(); shelf.setItem = is ? () => { throw new Error('no room'); } : keep; };
  await listOf(open);
  broken(true);
  await choose(open, '메모 추가 취소 · Paper 1');
  assert.match(say(open), /저장소를 쓸 수 없습니다/);
  assert.equal(waiting(open), 1);

  broken(false);
  await takeBack(open, '메모 추가 취소 · Paper 1');
  assert.equal(waiting(open), 0);
  broken(true);
  await putItBack(open);
  assert.match(say(open), /저장소를 쓸 수 없습니다/);
  broken(false);
  await putItBack(open);                                       // the words were nowhere but here
  assert.deepEqual(queued(open).map(row => row.value), ['a thought']);
});

test('a note changed twice is not lost when the later change is taken back and the first one never arrives', async () => {
  for (const undone of [false, true]) {
    const {open, server} = await noted(), before = JSON.stringify(server.under('P1'));
    let die = null;
    server.how = ({method, path}) => {
      if (/children/.test(path)) return new Response(before);
      if (method !== 'PATCH') return null;
      return die ? noSignal() : new Promise((resolve, reject) => { die = () => reject(new TypeError('Load failed')); });
    };
    await rewrite(open, 'new words', () => die);
    await press(open, '#back', 8);
    await press(open, '#list .row[data-key="P1"]', 20);
    await rewrite(open, 'newer words');
    assert.deepEqual(queued(open).map(row => row.value.text), ['newer words']);
    await press(open, '#back', 8);
    await takeBack(open, '메모 수정 취소 · Paper 1');
    if (undone) await putItBack(open);
    die();
    await open.settle(300);                                    // one that dies is tried once more first
    assert.deepEqual(queued(open).map(row => row.value.text), [undone ? 'newer words' : 'new words']);
    server.how = null;
    await sendNow(open);
    assert.deepEqual([notesIn(server), waiting(open)], [[undone ? 'newer words' : 'new words'], 0]);
  }
});

/* Up to v56 a change was written into this phone's own copy of the paper as well, and what was there before it is not known. */
async function keptBefore(server, {kind = 'status', value = 'done', copy = ({tags}) => ({tags: [...tags, {tag: '/done', type: 1}]})} = {}) {
  let open = await boot({server});
  await open.settle();
  const items = open.window.indexedDB._stores.get('items'), row = items.get('P1');
  items.set('P1', {...row, data: {...row.data, ...copy(row.data)}});
  hold(open, {kind, key: 'P1', value});
  server.how = noSignal;
  open = await reopened(open, server);
  await open.settle(20);
  return open;
}

test('a change kept by the version before is off the paper as soon as Zotero can be asked', async () => {
  for (const back of [false, true]) {
    const server = badDay(livingServer(2)), open = await keptBefore(server);
    let come = null;
    server.how = ({path}) => (path === '/items/P1' ? new Promise(resolve => { come = () => resolve(null); }) : null);
    await takeBack(open, '읽기 상태 취소 · Paper 1');
    await until(open, () => come);
    assert.ok(come, 'Zotero is asked what the paper is');
    // The answer takes its time, and the reader does not wait for it.
    if (back) await putItBack(open);
    await press(open, '#list .row[data-key="P2"]', 20);
    come();
    await open.settle(20);
    assert.equal(on(open, 'detail-title').textContent, 'Paper 2');
    assert.equal(says(open).status, '없음');
    await press(open, '#back', 8);
    assert.deepEqual([(await pageOf(open)).status, waiting(open)], back ? ['완료', 1] : ['없음', 0]);
  }

  // With no signal, or with one that never answers, it cannot be known yet. It is by the next sync, and goes out with nothing until then.
  for (const first of ['opened again', 'never answered', 'changed again']) {
    const server = badDay(livingServer(2));
    let open = await keptBefore(server);
    if (first === 'never answered') server.how = ({path}) => (path === '/items/P1' ? new Promise(() => {}) : null);
    await takeBack(open, '읽기 상태 취소 · Paper 1');
    if (first !== 'changed again') {
      server.tried.length = 0;
      if (first === 'opened again') { server.how = null; open = await reopened(open, server); }
      await syncNow(open);
      await until(open, () => open.storage.has('np.checked'));   // held against the library, key by key
      await open.settle(10);
      assert.deepEqual([(await pageOf(open)).status, server.tried.length], ['없음', 0], first);
    } else {
      server.how = null;
      await press(open, '#list .row[data-key="P1"]', 20);
      await tagged(open, 'mine');
      await until(open, () => server.row('P1').data.tags.length);
      assert.deepEqual(statusTags(server.row('P1')), ['mine']);
    }
  }
});

test('what the version before kept does not go out with the next change either when it was changed here, and that was taken back', async () => {
  const click = (open, node) => node.dispatchEvent(new open.window.Event('click'));
  for (const [what, before, change, taken] of [
    ['읽기 상태', {}, open => tap(open, '#detail .seg', '읽는 중'), '읽기 상태 취소'],
    ['별점', {kind: 'rating', value: 4, copy: () => ({extra: 'Rating: 4'})}, open => click(open, open.document.querySelectorAll('#detail .rate button')[1]), '별점 취소'],
    ['태그', {kind: 'tagAdd', value: 'phage', copy: ({tags}) => ({tags: [...tags, {tag: 'phage'}]})}, open => click(open, open.document.querySelector('#detail .chip-x')), '태그 삭제 취소']
  ]) {
    const server = badDay(livingServer(2)), open = await keptBefore(server, before), [first] = queued(open);
    await press(open, '#list .row[data-key="P1"]', 20);
    change(open);
    await until(open, () => queued(open)[0].id !== first.id && waits(open), 5);
    await open.settle(10);
    await takeBack(open, `${taken} · Paper 1`);
    await until(open, () => !waiting(open), 10);              // it may have been on its way, and is heard of first
    assert.equal(waiting(open), 0, what);
    server.how = null;
    await tagged(open, 'mine');
    await until(open, () => statusTags(server.row('P1')).includes('mine'), 5);
    await open.settle(10);
    assert.deepEqual([statusTags(server.row('P1')), server.row('P1').data.extra], [['mine'], ''], `${what}: only what was asked for goes to Zotero`);
    await press(open, '#back', 8);
    assert.deepEqual(await pageOf(open), {status: '없음', stars: 0, tags: ['mine'], inside: []}, `${what}: and the page says the same`);
  }
});

test('a change taken back that had gone in unheard is on the paper again as soon as that is known', async () => {
  const server = badDay(livingServer(2));
  const open = await boot({server});
  await open.settle();
  lose(server, 'PATCH', 2);
  await pressStatus(open, '완료', 5);
  await until(open, () => waits(open));
  assert.deepEqual(statusTags(server.row('P1')), ['/done']);
  await press(open, '#back', 8);
  await takeBack(open, '읽기 상태 취소 · Paper 1');
  assert.equal((await pageOf(open)).status, '없음');
  await syncNow(open);
  assert.equal((await pageOf(open)).status, '완료', 'the page says what Zotero has');
});

test('beside the list, the page of the paper follows what is taken back and put back', async () => {
  const {open, server} = await noted();
  open.window.innerWidth = 1180;
  open.window.dispatchEvent(new open.window.Event('resize'));
  await open.settle(10);
  server.how = noSignal;
  tap(open, '#detail .seg', '완료');
  await until(open, () => waits(open));
  tap(open, '#detail .note-item', '삭제');
  tap(open, '#detail .note-item', '정말 삭제');
  await until(open, () => waits(open) === 2);
  await open.settle(10);
  const notes = () => [...open.document.querySelectorAll('#detail .note')].map(n => n.textContent);
  assert.deepEqual([says(open).status, notes()], ['완료', []]);

  await takeBack(open, '읽기 상태 취소 · Paper 1');
  await takeBack(open, '메모 삭제 취소 · Paper 1');
  await until(open, () => notes().length);
  assert.deepEqual([says(open).status, notes()], ['없음', ['old words']]);

  // And a note that is being written on that page is left alone.
  tap(open, '#detail .note-item', '수정');
  open.document.querySelector('.note-edit-box').value = 'half a sent';
  await putItBack(open);
  assert.deepEqual([waiting(open), open.document.querySelector('.note-edit-box')?.value], [1, 'half a sent']);
});

/* ---- a translation is its own language's, and what is in a saved one stays in it ---- */
/* A paper whose results run over five pages, as the Mac puts its translation down: a section has one heading, with the
   page it begins on, however long it is. */
const PARTS = [['Introduction', 'Retrons guard the cell against phages by ending the infection early.'],
  ['Results', 'Cells that carried the operon outlived every phage they were given in the assay.'],
  ['Results', 'The toxin was held back by the antitoxin until a phage came into the cell.'],
  ['Results', 'Three phages got past the defence by changing one protein of their tail fibres.'],
  ['Results', 'Growth without any phage was the same with the operon as it was without one.'],
  ['Results', 'The structure shows two copies of the enzyme around one strand of short DNA.'],
  ['Discussion', 'What the retron senses is still not known for most of the families found so far.']]
  .map(([heading, text], i) => ({heading, text, page: i + 1}));
const opens = i => PARTS[i].heading !== PARTS[i - 1]?.heading;
const LONG = {...LEAVES, PDFA: PARTS.map(({heading, text}, i) => (opens(i) ? [heading, text] : [text]))};
const onTheMac = (lang, words, more = () => '') => `<div><h1>Retron Septu defence (${lang})</h1><p><em>DeepL · 2026-12-01</em></p>${
  PARTS.map(({heading, text, page}, i) => (words[i]
    ? `${opens(i) ? `<h2>${heading} (p. ${page})</h2>` : ''}<p>${text}</p><blockquote><p>${words[i]}</p></blockquote>` : '') + more(i)).join('')}</div>`;
const KOREAN = PARTS.map((_, i) => `사람이 다듬은 ${i + 1}번째 문단의 번역이다.`);
const ENGLISH = PARTS.map((_, i) => `The way a person put paragraph ${i + 1} into English.`);
/* A machine says it in the language it is asked for. */
const machine = url => {
  if (!/translate\.googleapis/.test(url)) return null;
  const asked = new URL(url).searchParams, i = PARTS.findIndex(({text}) => asked.get('q').startsWith(text));
  const words = asked.get('tl') === 'en' ? `What a machine made of paragraph ${i + 1}.` : `기계가 옮긴 ${i + 1}번째 문단이다.`;
  return new Response(JSON.stringify([[[words, '']]]), {status: 200, headers: {'Content-Type': 'application/json'}});
};
/* That paper with these notes in Zotero, `since` the last sync of this phone or before it, and its translation open. */
async function translatedAs(notes, {since = false, ...options} = {}) {
  const write = zotero => { for (const [key, note, on = '2026-12-01'] of notes) zotero.mac.edit(key, {itemType: 'note', parentItem: 'AAA', tags: [], note, dateModified: `${on}T00:00:00Z`}); };
  const world = await living({mode: 'read', leaves: LONG, answer: machine, before: since ? undefined : write, ...options});
  if (since) write(world.zotero);
  await press(world.open, '#paper-tr', 30);
  return {...world, inZotero: () => Object.fromEntries(world.zotero.under('AAA').filter(row => row.data.itemType === 'note').map(row => [row.key, row.data.note]))};
}
const cards = open => [...open.document.querySelectorAll('#paper-tr-body .tr-block')].map(node => node.textContent);
const language = async (open, rounds = 30) => press(open, '#paper-tr-lang', rounds);
async function translateAll(open) {
  if (!on(open, 'paper-tr-all').hidden) await press(open, '#paper-tr-all', 5);
  await until(open, () => on(open, 'paper-tr-all').hidden);
}
const wordsOf = html => [...html.matchAll(/<blockquote><p>(.*?)<\/p>/g)].map(found => found[1]);

test('a Korean translation is not shown, or saved, as the English one', async () => {
  const korean = onTheMac('KO', KOREAN), {open, inZotero} = await translatedAs([['KO1', korean]]);
  assert.equal(cards(open)[0], KOREAN[0]);
  await language(open);
  await translateAll(open);
  assert.ok(cards(open).every(text => /^What a machine made/.test(text)), cards(open).join('\n'));
  await press(open, '#paper-tr-save', 30);
  assert.equal(say(open), 'Zotero 번역 노트로 저장했습니다');
  const {KO1, ...others} = inZotero(), [english, ...none] = Object.values(others);
  assert.equal(KO1, korean, 'the Korean one is as it was');
  assert.deepEqual(none, []);
  assert.match(english, /^<h1>Retron Septu defence \(EN\)<\/h1>/);
  assert.doesNotMatch(english, /[가-힣]/);
  assert.equal(wordsOf(english).length, PARTS.length);
  // And back again there is nothing to do.
  await language(open);
  assert.deepEqual(cards(open), KOREAN);
  assert.equal(on(open, 'paper-tr-save').hidden, true);
});

test('each language is taken from its own note, and saved to it', async () => {
  // The Mac calls it EN-US. It is the newer of the two, and has the first two paragraphs.
  const korean = onTheMac('KO', KOREAN), some = ENGLISH.slice(0, 2);
  const {open, inZotero} = await translatedAs([['KO1', korean, '2026-11-01'], ['EN1', onTheMac('EN-US', some), '2026-12-01']]);
  assert.deepEqual(cards(open), KOREAN);
  await language(open);
  assert.deepEqual(cards(open).slice(0, 2), some);
  await translateAll(open);
  await press(open, '#paper-tr-save', 30);
  const now = inZotero();
  assert.deepEqual(Object.keys(now).sort(), ['EN1', 'KO1'], 'it went into the one there is');
  assert.equal(now.KO1, korean);
  assert.match(now.EN1, /\(EN-US\)<\/h1>/);
  assert.deepEqual(wordsOf(now.EN1), [...some, ...PARTS.slice(2).map(({page}) => `What a machine made of paragraph ${page}.`)]);
});

test('what an earlier version put under the wrong language is not taken for it', async () => {
  // Its “(EN)” note has the Korean in it, and so has what it kept of the English one beside what a machine made.
  const korean = onTheMac('KO', KOREAN), wrong = onTheMac('EN', KOREAN.map(text => `${text} (예전)`));
  const {open, inZotero} = await translatedAs([['KO1', korean, '2026-11-01'], ['EN1', wrong, '2026-12-01']]);
  assert.deepEqual(cards(open), KOREAN, 'the one that says it is Korean');
  const {hashBlockText} = await import('../translate.js');
  const kept = [KOREAN[0], KOREAN[1], ENGLISH[2]].map((text, i) => [hashBlockText(PARTS[i].text), text]);
  open.window.indexedDB._stores.get('translations').set('AAA:en', {key: 'AAA:en', target: 'en', map: Object.fromEntries(kept), at: 1});
  await language(open);
  await translateAll(open);
  assert.deepEqual(cards(open).filter(text => /[가-힣]/.test(text)), []);
  assert.equal(cards(open)[2], ENGLISH[2], 'what was English is kept');
  await press(open, '#paper-tr-save', 30);
  const {KO1, EN1, ...others} = inZotero();
  assert.deepEqual([KO1, EN1], [korean, wrong], 'neither is written over');
  assert.deepEqual(Object.values(others).map(html => wordsOf(html).length), [PARTS.length]);
  // The next time it is the new one that is English, and with the Korean one gone the words are still found.
  await language(open);
  assert.deepEqual(cards(open), KOREAN);
  await language(open);
  assert.deepEqual(cards(open).filter(text => /[가-힣]/.test(text)), []);
});

test('a Korean translation under an English title is shown, and what is added to it goes into a note of its own', async () => {
  const wrong = onTheMac('EN', KOREAN.map((text, i) => (i === 2 ? '' : text))), {open, inZotero} = await translatedAs([['EN1', wrong]]);
  assert.deepEqual(cards(open).filter((_, i) => i !== 2), KOREAN.filter((_, i) => i !== 2), 'by its words it is Korean');
  await translateAll(open);
  await press(open, '#paper-tr-save', 30);
  const {EN1, ...others} = inZotero(), [korean, ...none] = Object.values(others);
  assert.equal(EN1, wrong, 'a note that says it is English is not added to');
  assert.deepEqual(none, []);
  assert.match(korean, /\(KO\)<\/h1>/);
  assert.equal(wordsOf(korean).length, PARTS.length);
});

test('a language is not filled with the other while Zotero is slow to say what it has', async () => {
  const slow = {on: false}, english = onTheMac('EN-US', ENGLISH);
  const world = async () => {
    slow.on = false;
    const made = await translatedAs([['KO1', onTheMac('KO', KOREAN)]], {slow: url => slow.on && /AAA\/children/.test(url)});
    made.zotero.mac.edit('EN1', {itemType: 'note', parentItem: 'AAA', tags: [], note: english, dateModified: '2026-12-02T00:00:00Z'});
    slow.on = true;
    return made;
  };
  // Made on the Mac since the last sync, and found out late: it comes by itself.
  const {open, server} = await world();
  assert.deepEqual(cards(open), KOREAN);
  await language(open, 3);
  assert.deepEqual(cards(open).filter(text => /[가-힣]{3} 다듬은/.test(text)), [], 'the Korean goes at once');
  await until(open, () => cards(open).some(text => /^What a machine/.test(text)));
  server.come();
  await open.settle(20);
  assert.deepEqual(cards(open), ENGLISH);

  // Changed back meanwhile, it stays out of the Korean; nor does it follow the reader into the next paper.
  const back = await world();
  await language(back.open, 5);
  await language(back.open, 20);
  back.server.come();
  await back.open.settle(420);
  assert.deepEqual(cards(back.open), KOREAN);
  assert.equal(on(back.open, 'paper-tr-save').hidden, true);

  const left = await world();
  await language(left.open, 5);
  await putBack(left.open);
  await take(left.open, 'BBB');
  left.server.come();
  await press(left.open, '#paper-tr', 30);
  assert.deepEqual(cards(left.open).filter(text => /person/.test(text)), []);
});

test('a quick change of language and back does not mix the two', async () => {
  const {open} = await translatedAs([['KO1', onTheMac('KO', KOREAN)]]);
  const {hashBlockText} = await import('../translate.js');
  open.window.indexedDB._stores.get('translations').set('AAA:en', {key: 'AAA:en', target: 'en',
    map: Object.fromEntries(PARTS.map(({text}, i) => [hashBlockText(text), ENGLISH[i]])), at: 1});
  const done = slowStore(open, 'translations');
  await language(open, 3);
  await language(open, 3);
  done();
  await open.settle(40);
  assert.deepEqual(cards(open), KOREAN);
});

test('while nobody can say what there is in Zotero no second English note is made, and that is said', async () => {
  const slow = {on: false}, {open, zotero, inZotero} = await translatedAs([['KO1', onTheMac('KO', KOREAN)]], {slow: url => slow.on && /AAA\/children/.test(url)});
  zotero.mac.edit('EN1', {itemType: 'note', parentItem: 'AAA', tags: [], note: onTheMac('EN', ENGLISH), dateModified: '2026-12-02T00:00:00Z'});
  slow.on = true;                                  // and it never answers
  await language(open, 5);
  await until(open, () => cards(open).some(text => /^What a machine/.test(text)));
  await translateAll(open);
  // The twenty seconds it is given (GONE) go by faster here.
  const after = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...rest) => after(fn, ms === 20_000 ? 600 : ms, ...rest);
  await press(open, '#paper-tr-save', 20);
  assert.equal(on(open, 'paper-tr-save').disabled, true);
  await until(open, () => !on(open, 'paper-tr-save').disabled);
  globalThis.setTimeout = after;
  assert.match(say(open), /신호가 없어 저장해 두었습니다/);
  assert.deepEqual(Object.keys(inZotero()).sort(), ['EN1', 'KO1']);
  assert.ok(cards(open).every(text => /^What a machine/.test(text)), 'and what was made is still there');
  // It waits, and by the time it can be asked there is one that says all of it already.
  assert.deepEqual([waiting(open), chip(open)], [1, '보낼 변경 1건']);
  slow.on = false;
  zotero.tried.length = 0;
  await sendNow(open);
  await until(open, () => !waiting(open));
  assert.deepEqual([Object.keys(inZotero()).sort(), wordsOf(inZotero().EN1), waiting(open), zotero.tried], [['EN1', 'KO1'], ENGLISH, 0, []]);
});

test('an English translation is one note when the answer to saving it was lost', async () => {
  const {open, zotero, inZotero} = await translatedAs([['KO1', onTheMac('KO', KOREAN)]]);
  await language(open);
  await translateAll(open);
  lose(zotero, 'POST');
  await press(open, '#paper-tr-save', 30);
  assert.match(say(open), /신호/);
  await press(open, '#paper-tr-save', 30);
  assert.equal(say(open), 'Zotero 번역 노트로 저장했습니다');
  assert.equal(Object.keys(inZotero()).length, 2);
});

test('all of a translation from the Mac is on the screen, however long the section is', async () => {
  const {open} = await translatedAs([['KO1', onTheMac('KO', KOREAN)]]);
  assert.deepEqual(cards(open), KOREAN);
  assert.equal(on(open, 'paper-tr-save').hidden, true, 'and there is nothing to save');
});

test('what is in a saved translation and not on this screen is still in it when it is saved', async () => {
  // Paragraph 3 was not translated there. A caption was, which this phone does not show, and something is written under two paragraphs.
  const words = KOREAN.map((text, i) => (i === 2 ? '' : text));
  const caption = '<h2>Figure 2 (p. 4)</h2><p>Tail fibres of the three phages that got past, side by side.</p><blockquote><p>방어를 뚫은 세 파지의 꼬리 섬유를 나란히 놓았다.</p></blockquote>';
  const saved = onTheMac('KO', words, i => ({1: '<p>여기는 다시 볼 것.</p>', 3: `${caption}<h2>Results (p. 5)</h2>`, 6: '<p>끝까지 읽음.</p>'})[i] || '');
  const {open, inZotero} = await translatedAs([['KO1', saved]]);
  assert.deepEqual(cards(open).filter((_, i) => i !== 2), words.filter(Boolean));
  await translateAll(open);
  // And one that is there is made again.
  open.document.querySelectorAll('#paper-tr-body .tr-block')[4].dispatchEvent(Object.assign(new open.window.Event('contextmenu', {bubbles: true}), {preventDefault() {}}));
  await choose(open, '다시 번역');
  await press(open, '#paper-tr-save', 30);
  assert.equal(say(open), 'Zotero 번역 노트로 저장했습니다');
  const made = `<p>${PARTS[2].text}</p>\n<blockquote><p>기계가 옮긴 3번째 문단이다.</p></blockquote>\n`;
  const next = `<p>${PARTS[3].text}</p>`;
  assert.equal(inZotero().KO1, saved.replace(next, made + next).replace(KOREAN[4], '기계가 옮긴 5번째 문단이다.'));
  assert.equal(on(open, 'paper-tr-save').hidden, true);
});

test('what was translated again here and saved does not go back to what it was', async () => {
  const {open, inZotero} = await translatedAs([['KO1', onTheMac('KO', KOREAN.map((text, i) => (i === 2 ? '' : text)))]]);
  await translateAll(open);
  open.document.querySelectorAll('#paper-tr-body .tr-block')[0].dispatchEvent(Object.assign(new open.window.Event('contextmenu', {bubbles: true}), {preventDefault() {}}));
  await choose(open, '다시 번역');
  await press(open, '#paper-tr-save', 30);
  assert.match(inZotero().KO1, /기계가 옮긴 1번째 문단이다/);
  // Seen as the pages it was printed on, and as an article again.
  tap(open, '#paper-mode', 'PDF');
  await open.settle(20);
  tap(open, '#paper-mode', '읽기');
  await open.settle(30);
  assert.equal(cards(open)[0], '기계가 옮긴 1번째 문단이다.');
});

test('a translation none of which fits this text is added to, and said so first', async () => {
  const other = '<h1>Retron Septu defence (KO)</h1><p>앞서 손으로 옮겨 둔 것</p><blockquote><p>초고를 통째로 옮긴 글이다.</p></blockquote>';
  const {open, inZotero} = await translatedAs([['KO1', other]]);
  await translateAll(open);
  await press(open, '#paper-tr-save', 30);
  assert.equal(inZotero().KO1, other);
  assert.match(say(open), /다른 번역 노트가 있습니다.*한 번 더 누르면/);
  assert.doesNotMatch(say(open), /바꿉니다/, 'it does not go');
  await press(open, '#paper-tr-save', 30);
  const {KO1, ...none} = inZotero();
  assert.deepEqual(none, {});
  assert.ok(KO1.startsWith(other), 'what was there is there');
  assert.deepEqual(wordsOf(KO1).slice(1), PARTS.map(({page}) => `기계가 옮긴 ${page}번째 문단이다.`));
});

test('of two translations the one that is not in the paper’s own language is heard', async () => {
  const english = {key: 'TRN2', version: 5, data: {key: 'TRN2', itemType: 'note', dateModified: '2026-11-20T00:00:00Z',
    note: TRANSLATION_NOTE.data.note.replace('(KO)', '(EN)').replace(/<blockquote><p>[^<]*/g, '<blockquote><p>The same again in the language it was written in.')}};
  const {open} = await openListening({children: [...PDF_CHILD, TRANSLATION_NOTE, english], stored: {'np.user': '90000001', 'np.key': 'k'.repeat(24), 'np.said': 'tr'}});
  assert.ok([...open.document.querySelectorAll('#listen .sent')].some(node => /미생물 분해자는/.test(node.textContent)));
});

/* ---- a change that is on its way when the app is closed ---- */
/* Everything that can be changed on the page of a paper, by pressing it there, and what Zotero has of it in the end. */
const papersPage = async () => {
  const server = badDay(livingServer(2));
  server.mac.shelve('C1', 'Phage defence');
  server.mac.shelve('C2', 'Reading group');
  server.mac.edit('P1', {tags: [{tag: '/unread', type: 1}, {tag: 'phage'}], extra: 'Rating: 2', collections: ['C1']});
  const {open} = await noted({server});
  return {open, server, zotero: server};
};
const shelve = label => async open => { tap(open, '#detail', '+ 컬렉션'); await choose(open, label); };
const starred = n => open => open.document.querySelectorAll('#detail .rate button')[n - 1].dispatchEvent(new open.window.Event('click'));
const jot = words => open => {
  const box = open.document.querySelector('#detail .note-box:not(.note-edit-box)');
  box.value = words;
  box.dispatchEvent(new open.window.Event('input'));
  tap(open, '#detail', '메모 저장');
};
const memo = words => async open => {
  await touch(open);
  tap(open, '#paper-mark', '메모');
  open.document.querySelector('#paper-mark .mark-note-input').value = words;
  tap(open, '#paper-mark', '메모 저장');
};
const marksIn = (zotero, type) => zotero.under('PDFA').filter(row => row.data.annotationType === type && row.key !== 'MARKAAA').map(row => row.data.annotationText || 'a stroke');
const CHANGES = {
  'its status': [papersPage, open => tap(open, '#detail .seg', '완료'), zotero => statusTags(zotero.row('P1')), ['phage', '/done']],
  'its stars': [papersPage, starred(4), zotero => zotero.row('P1').data.extra, 'Rating: 4'],
  'a tag put on it': [papersPage, open => tagged(open, 'mine'), zotero => statusTags(zotero.row('P1')), ['/unread', 'phage', 'mine']],
  'a tag taken off': [papersPage, open => press(open, '#detail .chip-x', 2), zotero => statusTags(zotero.row('P1')), ['/unread']],
  'a shelf it is put on': [papersPage, shelve('Reading group'), zotero => zotero.row('P1').data.collections, ['C1', 'C2']],
  'a shelf it is taken off': [papersPage, shelve('✓ Phage defence'), zotero => zotero.row('P1').data.collections, []],
  'a new note': [papersPage, jot('a thought'), notesIn, ['old words', 'a thought']],
  'a note changed': [papersPage, open => {
    tap(open, '#detail .note-item', '수정');
    open.document.querySelector('.note-edit-box').value = 'new words';
    tap(open, '#detail .note-item', '저장');
  }, notesIn, ['new words']],
  'a note thrown away': [papersPage, open => { tap(open, '#detail .note-item', '삭제'); tap(open, '#detail .note-item', '정말 삭제'); }, notesIn, []],
  'the colour of a mark': [living, async open => { await touch(open); paint(open, '파랑'); }, zotero => zotero.row('MARKAAA').data.annotationColor, '#2ea8e5'],
  'the memo on a mark': [living, memo('look again'), zotero => zotero.row('MARKAAA').data.annotationComment, 'look again'],
  'a mark rubbed out': [living, async open => { await touch(open); tap(open, '#paper-mark', '지우기'); }, zotero => zotero.under('PDFA').length, 0],
  'a stroke of the pen': [living, pen, zotero => marksIn(zotero, 'ink'), ['a stroke']],
  'a line': [() => living({mode: 'read'}), async open => { await holdWords(open, 'makes many copies of a short piece'); tap(open, '#paper-mark', '하이라이트'); },
    zotero => marksIn(zotero, 'highlight'), ['makes many copies of a short piece']],
  'a translation': [async () => { const made = await translatedAs([]); await translateAll(made.open); return made; }, open => press(open, '#paper-tr-save', 2),
    zotero => zotero.under('AAA').filter(row => row.data.itemType === 'note').map(row => wordsOf(row.data.note).length), [PARTS.length]]
};
/* Zotero has done what it was asked (`there`), or has never heard of it, and either way no answer comes: the app is closed on that. */
async function closedOn({open, server, zotero}, act, there, {meanwhile = () => {}, sets = 1} = {}) {
  const never = () => new Promise(() => {});
  zotero.tried.length = 0;
  if (there) zotero.between = (url, how) => (how === 'GET' ? null : never()); else zotero.how = onWrites(never);
  await act(open);
  await until(open, () => zotero.tried.length, 5);
  if (sets) assert.equal(zotero.tried.length, sets, 'it has set out');
  await open.settle(5);
  assert.equal(chip(open), '', 'and while it is on its way it is not one of those that wait');
  zotero.between = zotero.how = null;
  meanwhile(zotero);
  const next = await reopened(open, server);
  await next.settle(5);
  return next;
}
for (const [what, [world, act, is, to]] of Object.entries(CHANGES)) test(`the app closed before Zotero has answered: ${what} is not lost, and is there once`, async () => {
  for (const there of [false, true]) {
    const made = await world(), open = await closedOn(made, act, there);
    await until(open, () => !waiting(open) && JSON.stringify(is(made.zotero)) === JSON.stringify(to), 8);
    await open.settle(15);
    assert.deepEqual([is(made.zotero), waiting(open), chip(open)], [to, 0, ''], there ? 'it had got there' : 'it had not');
  }
});

/* What the Mac says at a time: so many minutes after what has just been pressed here, or before it. */
const macsAt = minutes => ({dateModified: new Date(Date.now() + minutes * 60_000).toISOString()});
test('what the Mac has said since then stands when the app was closed on a change, and what it had said before that does not', async () => {
  for (const [world, act, key, macs, is, ours, theirs] of [
    [papersPage, open => tap(open, '#detail .seg', '완료'), 'P1', {tags: [{tag: '/reading', type: 1}]}, zotero => statusTags(zotero.row('P1')), ['/done'], ['/reading']],
    [papersPage, starred(4), 'P1', {extra: 'Rating: 1'}, zotero => zotero.row('P1').data.extra, 'Rating: 4', 'Rating: 1'],
    // A colour is left as the Mac has it, whenever it was put there.
    [living, async open => { await touch(open); paint(open, '파랑'); }, 'MARKAAA', {annotationColor: '#ff6666'}, zotero => zotero.row('MARKAAA').data.annotationColor, '#ff6666', '#ff6666']
  ]) for (const [there, minutes, to] of [[true, 1, theirs], [false, -1, ours]]) {
    const made = await world(), open = await closedOn(made, act, there, {meanwhile: zotero => zotero.mac.edit(key, {...macs, ...macsAt(minutes)})});
    await until(open, () => !waiting(open), 8);
    await open.settle(15);
    assert.deepEqual([is(made.zotero), waiting(open), chip(open)], [to, 0, ''], there ? 'said after it' : 'said before it');
    if (key === 'P1') assert.equal(say(open), there ? '다른 곳에서 나중에 바꾼 것을 그대로 두었습니다' : '다른 곳에서 바꾼 것을 여기서 고른 것으로 바꿨습니다');
  }
});

test('words the app was closed on do not go over those the Mac has put on the mark since, and are not lost either', async () => {
  const made = await living(), theirs = {annotationComment: 'said on the Mac'};
  const open = await closedOn(made, memo('look again'), false, {meanwhile: zotero => zotero.mac.edit('MARKAAA', {...theirs, ...macsAt(1)})});
  await until(open, () => /못 보낸/.test(chip(open)), 8);
  assert.deepEqual([made.mark().annotationComment, chip(open), queued(open).map(row => row.value.comment)], ['said on the Mac', '못 보낸 변경 1건', ['look again']]);
  await listOf(open);
  await choose(open, menuSays(open).find(row => /^주석 메모/.test(row)));
  assert.match(menuSays(open)[0], /다른 곳에서 먼저 바뀌었습니다/);
  // Sent again it is said by somebody who has been told, and goes below that.
  await choose(open, '다시 보내기');
  await until(open, () => !waiting(open));
  assert.deepEqual([made.mark().annotationComment, waiting(open), chip(open)], ['said on the Mac\n\nlook again', 0, '']);
});

test('several changes made before the first of them is heard of are all there, and once, when the app is opened again', async () => {
  const again = async open => { await press(open, '#back', 8); await press(open, '#list .row[data-key="P1"]', 20); };
  const note = words => open => {
    tap(open, '#detail .note-item', '수정');
    open.document.querySelector('.note-edit-box').value = words;
    tap(open, '#detail .note-item', '저장');
  };
  for (const [what, world, act, is, to] of [
    ['of every kind on one paper', papersPage, async open => { tap(open, '#detail .seg', '완료'); starred(4)(open); await tagged(open, 'mine'); jot('a thought')(open); },
      zotero => [statusTags(zotero.row('P1')).sort(), zotero.row('P1').data.extra, notesIn(zotero)], [['/done', 'mine', 'phage'], 'Rating: 4', ['old words', 'a thought']]],
    ['one after the other in the same place', papersPage, open => { tap(open, '#detail .seg', '읽는 중'); starred(4)(open); tap(open, '#detail .seg', '완료'); starred(5)(open); },
      zotero => [statusTags(zotero.row('P1')), zotero.row('P1').data.extra], [['phage', '/done'], 'Rating: 5']],
    ['a note changed, and changed again', papersPage, async open => { note('first words')(open); await again(open); note('second words')(open); }, notesIn, ['second words']],
    ['a note changed, and thrown away', papersPage, async open => { note('first words')(open); await again(open); tap(open, '#detail .note-item', '삭제'); tap(open, '#detail .note-item', '정말 삭제'); }, notesIn, []],
    ['a mark in one colour, and in another', living, async open => { for (const name of ['파랑', '빨강']) { await touch(open); paint(open, name); } }, zotero => zotero.row('MARKAAA').data.annotationColor, '#ff6666'],
    ['a mark coloured, and rubbed out', living, async open => { await touch(open); paint(open, '파랑'); await touch(open); tap(open, '#paper-mark', '지우기'); }, zotero => zotero.under('PDFA').length, 0]
  ]) for (const there of [false, true]) {
    const made = await world(), open = await closedOn(made, act, there, {sets: null});
    await until(open, () => !waiting(open) && JSON.stringify(is(made.zotero)) === JSON.stringify(to), 8);
    await open.settle(15);
    assert.deepEqual([is(made.zotero), waiting(open), chip(open)], [to, 0, ''], `${what}: ${there ? 'the first had got there' : 'nothing had'}`);
  }
});

/* These papers picked in the list, and one thing done to all of them. */
async function picked(open, keys, act) {
  const row = key => open.document.querySelector(`#list .row[data-key="${key}"]`), touching = new open.window.Event('touchstart', {bubbles: true});
  touching.touches = [{clientX: 40, clientY: 200}];
  row(keys[0]).dispatchEvent(touching);
  await new Promise(done => setTimeout(done, 560));
  row(keys[0]).dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await choose(open, '여러 개 선택');
  for (const key of keys.slice(1)) row(key).dispatchEvent(new open.window.Event('click', {bubbles: true}));
  on(open, 'pick-mark').dispatchEvent(new open.window.Event('click'));
  [...open.document.querySelectorAll('.menu.float .menu-row')].find(node => node.textContent === act).dispatchEvent(new open.window.Event('click'));
}
test('many papers marked at once are all marked although the app is closed at the first of them, and so when that is undone', async () => {
  const all = ['P1', 'P2', 'P3'], server = badDay(livingServer(3)), never = onWrites(() => new Promise(() => {}));
  const says = () => all.map(key => statusTags(server.row(key)).join());
  server.mac.edit('P2', {tags: [{tag: '/reading', type: 1}]});
  let open = await boot({server});
  await open.settle();
  server.how = never;
  await picked(open, all, '완료');
  await until(open, () => server.tried.length);
  assert.deepEqual([waiting(open), chip(open), says()], [3, '', ['', '/reading', '']]);
  server.how = null;
  open = await reopened(open, server);
  await until(open, () => !waiting(open), 8);
  assert.deepEqual([says(), chip(open)], [['/done', '/done', '/done'], '']);

  await open.settle(20);
  await picked(open, all, '표시 없음');
  await until(open, () => wayBack(open));
  assert.deepEqual(says(), ['', '', '']);
  server.tried.length = 0;
  server.how = never;
  wayBack(open).dispatchEvent(new open.window.Event('click'));
  await until(open, () => server.tried.length);
  server.how = null;
  open = await reopened(open, server);
  await until(open, () => !waiting(open), 8);
  assert.deepEqual([says(), chip(open)], [['/done', '/done', '/done'], ''], 'each is what it was');
});

test('what waited goes once, and none of it is lost, when the app is closed while it is being sent', async () => {
  for (const there of [false, true]) {
    const made = await papersPage(), {server, zotero} = made, never = () => new Promise(() => {});
    zotero.how = noSignal;
    for (const act of [jot('a thought'), open => tap(open, '#detail .seg', '완료'), jot('another')]) {
      const before = waits(made.open);
      act(made.open);
      await until(made.open, () => waits(made.open) > before);
    }
    zotero.tried.length = 0;
    if (there) { zotero.how = null; zotero.between = (url, how) => (how === 'GET' ? null : never()); } else zotero.how = onWrites(never);
    await sendNow(made.open, 5);
    await until(made.open, () => zotero.tried.length);
    assert.deepEqual([zotero.tried.length, waiting(made.open)], [1, 3]);
    zotero.how = zotero.between = null;
    const open = await reopened(made.open, server);
    await until(open, () => !waiting(open), 8);
    await open.settle(10);
    assert.deepEqual([statusTags(zotero.row('P1')), notesIn(zotero), chip(open)], [['phage', '/done'], ['old words', 'a thought', 'another'], ''], there ? 'the first had got there' : 'it had not');
  }
  // It had got there, and the Mac has said something else since.
  const made = await papersPage();
  await withoutSignal(made.zotero, async () => { tap(made.open, '#detail .seg', '완료'); await until(made.open, () => waits(made.open)); });
  made.zotero.between = (url, how) => (how === 'GET' ? null : new Promise(() => {}));
  await sendNow(made.open, 5);
  await until(made.open, () => statusTags(made.zotero.row('P1')).includes('/done'), 5);
  made.zotero.between = null;
  made.zotero.mac.edit('P1', {tags: [{tag: '/reading', type: 1}], ...macsAt(1)});
  const open = await reopened(made.open, made.server);
  await until(open, () => !waiting(open), 8);
  await open.settle(10);
  assert.deepEqual([statusTags(made.zotero.row('P1')), chip(open)], [['/reading'], '']);
});

const noteAs = words => async open => {
  if (!open.document.querySelector('#detail .note-item')) await press(open, '#list .row[data-key="P1"]', 20);
  tap(open, '#detail .note-item', '수정');
  open.document.querySelector('.note-edit-box').value = words;
  tap(open, '#detail .note-item', '저장');
};
const inColour = name => async open => { await touch(open); paint(open, name); };
/* One change, and another in the same place before the first was heard of. */
const TWICE = {
  'the colour of a mark': [living, inColour('파랑'), inColour('빨강'), zotero => zotero.row('MARKAAA').data.annotationColor, '#ff6666'],
  'the memo on a mark': [living, memo('first words'), memo('second words'), zotero => zotero.row('MARKAAA').data.annotationComment, 'second words'],
  'a note': [papersPage, noteAs('first words'), async open => { await press(open, '#back', 8); await noteAs('second words')(open); }, notesIn, ['second words']]
};
for (const [what, [world, first, second, is, to]] of Object.entries(TWICE)) test(`a change that did not get there does not come back over the one made after it: ${what}`, async () => {
  for (const [there, tunnel] of [[false, false], [false, true], [true, false], [true, true]]) {
    const {open, zotero} = await world();
    let lost = null, on = true;
    const late = () => (on ? new Promise((_, no) => { on = false; lost = () => no(new TypeError('Load failed')); }) : null);
    if (there) zotero.between = (url, how) => (how === 'GET' ? null : late()); else zotero.how = onWrites(late);
    await first(open);
    await until(open, () => lost, 5);
    await second(open);
    await until(open, () => JSON.stringify(is(zotero)) === JSON.stringify(to), 6);
    await open.settle(10);
    if (tunnel) zotero.how = noSignal;
    lost();
    await new Promise(done => realAfter(done, 1200));                 // it is tried once more by itself
    await open.settle(20);
    assert.deepEqual([is(zotero), waiting(open), chip(open)], [to, 0, ''],
      `the first ${there ? 'had got there' : 'had not'}, ${tunnel ? 'and then there is no signal' : 'and the signal is back'}`);
  }
});

test('what Zotero will not have leaves nothing waiting, and what waited there before it waits still', async () => {
  for (const [what, act, ours] of [
    ['its status', open => tap(open, '#detail .seg', '완료'), row => row.value],
    ['its stars', starred(4), row => row.value],
    ['a note changed', open => { tap(open, '#detail .note-item', '수정'); open.document.querySelector('.note-edit-box').value = 'new words'; tap(open, '#detail .note-item', '저장'); }, row => row.value.text]
  ]) for (const status of [400, 403, 413]) {
    const {open, server} = await papersPage();
    server.how = onWrites(() => no(status));
    act(open);
    await until(open, () => server.tried.length && !waiting(open), 5);
    assert.deepEqual([waiting(open), chip(open)], [0, ''], `${what}, ${status}`);
    // The same once more, and this time something waits there from when there was no signal.
    server.how = noSignal;
    if (what === 'a note changed') tap(open, '#detail .note-item', '취소');
    act(open);
    await until(open, () => waits(open), 5);
    const [before] = queued(open);
    server.how = onWrites(() => no(status));
    server.tried.length = 0;
    act(open);
    await until(open, () => server.tried.length && waits(open), 5);
    await open.settle(10);
    assert.deepEqual([queued(open).map(row => [row.id, ours(row)]), chip(open)], [[[before.id, ours(before)]], '보낼 변경 1건'], `${what}, ${status}: the one before`);
  }
});

for (const [what, [world, act, is, to]] of Object.entries(CHANGES)) test(`an answer that takes its time: ${what} goes once, and is not said to wait`, async () => {
  const {open, zotero} = await world();
  zotero.tried.length = 0;
  zotero.between = (url, how) => (how === 'GET' ? null : new Promise(go => setTimeout(go, 2000)));
  await act(open);
  await until(open, () => zotero.tried.length, 5);
  // The reader goes to another paper meanwhile, and the signal comes and goes.
  for (const back of ['paper-back', 'back']) if (!on(open, back).closest('[hidden]')) await press(open, `#${back}`, 8);
  open.window.dispatchEvent(new open.window.Event('online'));
  await open.settle(60);
  assert.deepEqual([zotero.tried.length, chip(open)], [1, ''], 'while it is out');
  await until(open, () => !waiting(open), 6);
  await open.settle(15);
  assert.deepEqual([is(zotero), zotero.tried.length, waiting(open), chip(open)], [to, 1, 0, '']);
});

test('a change goes out although the phone’s storage does not answer', async () => {
  const idb = fakeIndexedDB(), server = badDay(livingServer(2)), open = await boot({server, idb});
  await open.settle();
  await press(open, '#list .row[data-key="P1"]', 20);
  idb.drop({said: false});
  idb.deaf = 99;
  tap(open, '#detail .seg', '완료');
  await until(open, () => statusTags(server.row('P1')).length, 5);
  assert.deepEqual(statusTags(server.row('P1')), ['/done']);
});

test('a note the app was closed on is not in the box as well when its paper is opened again', async () => {
  for (const there of [false, true]) {
    const made = await papersPage(), open = await closedOn(made, jot('a thought'), there);
    await press(open, '#list .row[data-key="P1"]', 20);
    assert.equal(open.document.querySelector('#detail .note-box:not(.note-edit-box)').value, '');
    await until(open, () => !waiting(open), 8);
    assert.deepEqual([notesIn(made.zotero), open.storage.has('np.draft.P1')], [['old words', 'a thought'], false]);
  }
});

const strokesOn = open => open.document.querySelectorAll('#paper-view .pdf-ink-svg path').length;
test('a stroke taken back before Zotero was heard of is not there in the end, whether the app is closed on that or not', async () => {
  for (const closed of [false, true]) for (const there of [false, true]) {
    const {server, zotero, ...made} = await living(), what = `${closed ? 'closed' : 'left open'}, ${there ? 'it had got there' : 'it had not'}`;
    let come = null, {open} = made;
    const wait = () => new Promise(resolve => { come = resolve; });
    if (there) zotero.between = (url, how) => (how === 'GET' ? null : wait()); else zotero.how = onWrites(wait);
    await pen(open);
    await until(open, () => zotero.tried.length, 5);
    tap(open, '#paper-ink-bar', '실행 취소');
    await until(open, () => queued(open).some(row => row.kind === 'unmark') && !queued(open).some(row => row.kind === 'mark'), 5);
    zotero.between = zotero.how = null;
    if (closed) { open = await reopened(open, server); await open.settle(10); } else come();
    await until(open, () => !waiting(open), 8);
    await open.settle(15);
    assert.deepEqual([marksIn(zotero, 'ink'), waiting(open), chip(open)], [[], 0, ''], what);
    if (!closed) assert.equal(strokesOn(open), 0, what);
  }
});

test('a stroke taken back and drawn again before Zotero was heard of is there once', async () => {
  for (const closed of [false, true]) for (const there of [false, true]) {
    const {server, zotero, ...made} = await living(), come = [], wait = () => new Promise(resolve => come.push(resolve));
    let {open} = made;
    if (there) zotero.between = (url, how) => (how === 'GET' ? null : wait()); else zotero.how = onWrites(wait);
    await pen(open);
    await until(open, () => come.length);
    for (const label of ['실행 취소', '다시 실행']) { tap(open, '#paper-ink-bar', label); await open.settle(10); }
    assert.equal(strokesOn(open), 1);
    zotero.between = zotero.how = null;
    if (closed) open = await reopened(open, server); else for (const go of come) go();
    await until(open, () => !waiting(open), 8);
    await open.settle(20);
    assert.deepEqual([marksIn(zotero, 'ink'), waiting(open), chip(open)], [['a stroke'], 0, ''], `${closed ? 'closed' : 'left open'}, ${there ? 'it had got there' : 'it had not'}`);
    if (!closed) assert.equal(strokesOn(open), 1);
  }
});

test('a stroke taken back while it waits is not in Zotero either when it had got there, and one that never left leaves nothing behind', async () => {
  const {open, zotero} = await living();
  lose(zotero, 'POST');
  await pen(open);
  await until(open, () => waits(open));
  assert.deepEqual(marksIn(zotero, 'ink'), ['a stroke']);
  tap(open, '#paper-ink-bar', '실행 취소');
  await until(open, () => !waiting(open) && !marksIn(zotero, 'ink').length, 8);
  assert.deepEqual([marksIn(zotero, 'ink'), waiting(open), chip(open), strokesOn(open)], [[], 0, '', 0]);

  zotero.how = noSignal;
  globalThis.navigator = {userAgent: 'test', onLine: false};
  await pen(open);
  await until(open, () => waits(open));
  tap(open, '#paper-ink-bar', '실행 취소');
  await open.settle(20);
  assert.deepEqual([waiting(open), chip(open), strokesOn(open)], [0, '', 0]);
});

test('a line can be rubbed out while it is on its way, and stays that', async () => {
  const {open, zotero} = await living({mode: 'read'});
  let come = null;
  zotero.between = (url, how) => (how === 'POST' ? new Promise(resolve => { come = resolve; }) : null);
  await holdWords(open, 'makes many copies of a short piece');
  tap(open, '#paper-mark', '하이라이트');
  await until(open, () => come);
  const [[left, bottom, right, top]] = JSON.parse(zotero.tried.at(-1).body[0].annotationPosition).rects;
  tap(open, '#paper-mode', 'PDF');
  await open.settle(20);
  assert.equal(marksShown(open).length, 2);
  open.document.querySelector('#paper-view .pdf-page').getBoundingClientRect = () => ({left: 0, top: 0, right: 612, bottom: 792, width: 612, height: 792});
  on(open, 'paper-view').dispatchEvent(Object.assign(new open.window.Event('click', {bubbles: true}), {clientX: (left + right) / 2, clientY: 792 - (bottom + top) / 2}));
  await open.settle(5);
  tap(open, '#paper-mark', '지우기');
  await open.settle(10);
  assert.deepEqual(marksShown(open), ['marked in AAA']);
  zotero.between = null;
  come();
  await until(open, () => !waiting(open) && !marksIn(zotero, 'highlight').length, 8);
  await open.settle(10);
  assert.deepEqual([marksShown(open), marksIn(zotero, 'highlight'), waiting(open)], [['marked in AAA'], [], 0]);
});

const byMachine = i => `기계가 옮긴 ${i + 1}번째 문단이다.`;
/* With no signal, and the phone knows it. */
async function withoutSignal(zotero, act) {
  zotero.how = noSignal;
  globalThis.navigator = {userAgent: 'test', onLine: false};
  await act();
  zotero.how = null;
  globalThis.navigator = {userAgent: 'test', onLine: true};
}
async function saveTranslation(open) {
  await press(open, '#paper-tr-save', 2);
  await until(open, () => !on(open, 'paper-tr-save').disabled, 10);
  await open.settle(5);
}
test('a translation saved with no signal waits, and is one note when there is one', async () => {
  const {open, zotero, inZotero} = await translatedAs([]);
  await translateAll(open);
  await withoutSignal(zotero, async () => {
    await saveTranslation(open);
    assert.equal(say(open), '신호가 없어 저장해 두었습니다. 연결되면 보냅니다');
    await saveTranslation(open);                  // and pressed once more
    assert.deepEqual([waiting(open), chip(open)], [1, '보낼 변경 1건']);
    await listOf(open);
    assert.ok(menuSays(open).some(row => /^번역 노트 취소 · Retron/.test(row)), menuSays(open).join(' / '));
  });
  await choose(open, '모두 지금 보내기');
  await until(open, () => !waiting(open));
  assert.deepEqual(Object.values(inZotero()).map(wordsOf), [PARTS.map((_, i) => byMachine(i))]);
  assert.deepEqual([chip(open), on(open, 'paper-tr-save').hidden], ['', true], 'and its screen knows');
});

test('a translation that waited goes beside what the Mac has written in that note since, and never over it', async () => {
  const some = KOREAN.slice(0, 3), {open, zotero, inZotero} = await translatedAs([['KO1', onTheMac('KO', some)]]);
  await translateAll(open);
  await withoutSignal(zotero, () => saveTranslation(open));
  const macs = ['맥에서 고쳐 쓴 첫 문단이다.', some[1], some[2], '', '맥에서 옮긴 다섯째 문단이다.'];
  zotero.mac.edit('KO1', {note: onTheMac('KO', macs)});
  await sendNow(open);
  await until(open, () => !waiting(open));
  assert.deepEqual(Object.keys(inZotero()), ['KO1']);
  assert.deepEqual(wordsOf(inZotero().KO1), [macs[0], some[1], some[2], byMachine(3), macs[4], byMachine(5), byMachine(6)]);

  // Thrown away there meanwhile, there is none to put it in.
  const gone = await translatedAs([['KO1', onTheMac('KO', some)]]);
  await translateAll(gone.open);
  await withoutSignal(gone.zotero, () => saveTranslation(gone.open));
  gone.zotero.mac.trash('KO1');
  await sendNow(gone.open);
  await until(gone.open, () => !waiting(gone.open));
  assert.deepEqual(Object.values(gone.inZotero()).map(wordsOf), [[...some, ...[3, 4, 5, 6].map(byMachine)]]);
});

test('the translations into two languages wait side by side, and are a note each', async () => {
  const {open, zotero, inZotero} = await translatedAs([]);
  await translateAll(open);
  await language(open);
  await translateAll(open);
  await withoutSignal(zotero, async () => { await saveTranslation(open); await language(open); await saveTranslation(open); });
  assert.deepEqual([waiting(open), chip(open)], [2, '보낼 변경 2건']);
  await sendNow(open);
  await until(open, () => !waiting(open));
  const notes = Object.values(inZotero());
  assert.deepEqual(notes.map(html => /\((KO|EN)\)<\/h1>/.exec(html)[1]).sort(), ['EN', 'KO']);
  assert.deepEqual(notes.map(html => wordsOf(html).length), [PARTS.length, PARTS.length]);
});

/* Two accounts, each with a key and a library of its own; `asked` is all that was asked of the second. */
const OTHERS = {user: '70000002', key: 'o'.repeat(24)};
async function twoAccounts({write = true} = {}) {
  const first = badDay(livingServer(2)), second = badDay(livingServer(0)), asked = [];
  second.mac.add('Q1', 'A paper of the other');
  first.mac.edit('NOTE', {itemType: 'note', parentItem: 'P1', note: '<p>old words</p>', tags: []});
  let mine = {};
  const server = {fetchImpl: async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url), its = url.pathname.startsWith(`/users/${OTHERS.user}/`);
    if (url.pathname === '/keys/current') {
      const {user} = init.headers['Zotero-API-Key'] === OTHERS.key ? OTHERS : mine;
      return new Response(JSON.stringify({userID: Number(user), access: {user: {library: true, notes: true, write}}}), {status: 200});
    }
    if (!its) return first.fetchImpl(input, init);
    asked.push(`${init.method || 'GET'} ${url.pathname.replace(`/users/${OTHERS.user}`, '')}`);
    url.pathname = url.pathname.replace(OTHERS.user, mine.user);
    return second.fetchImpl(String(url), init);
  }};
  const open = await boot({server});
  mine = {user: open.storage.get('np.user'), key: open.storage.get('np.key')};
  await open.settle(20);
  await press(open, '#list .row[data-key="P1"]', 20);
  /* The key of an account put in in the settings. */
  const use = async ({user, key}) => {
    if (on(open, 'settings').hidden) await press(open, '#btn-settings-main', 10);
    open.document.querySelector('#settings-body input[type="password"]').value = key;
    tap(open, '#settings-body', 'API 키 저장');
    await until(open, () => open.storage.get('np.user') === user, 10);
    await open.settle(30);
  };
  // Nothing was asked of the second that is of the first, and nothing at all was sent there.
  const apart = () => asked.filter(line => !/^GET/.test(line) || /P1|P2|NOTE|PDFA/.test(line));
  return {open, server, first, second, mine, use, apart};
}
const parked = open => [...open.window.indexedDB._stores.get('auth').values()].filter(row => /^waiting:/.test(row.key)).flatMap(row => row.rows);

test('what is on its way when the key of another account is put in is never the other’s, and is not lost', async () => {
  for (const day of ['no answer, it had not got there', 'no answer, it had', 'the answer is late', 'changed on the Mac first']) {
    const {open, first, mine, use, apart} = await twoAccounts();
    const never = () => new Promise(() => {});
    if (day === 'no answer, it had not got there') first.how = onWrites(never);
    if (day === 'no answer, it had') first.between = (url, how) => (how === 'GET' ? null : never());
    if (day === 'the answer is late') first.between = (url, how) => (how === 'GET' ? null : new Promise(go => setTimeout(go, 900)));
    if (day === 'changed on the Mac first') first.how = ({method, path}) => (method === 'GET' ? (/P1$|NOTE$/.test(path) ? never() : null) : method === 'PATCH' ? no(412) : never());
    tap(open, '#detail .seg', '완료');
    jot('a thought')(open);
    await until(open, () => first.tried.length === 2, 5);
    await use(OTHERS);
    first.how = first.between = null;
    const late = day === 'the answer is late';
    assert.deepEqual([apart(), waiting(open), chip(open), shownTitles(open), parked(open).length], [[], 0, '', ['A paper of the other'], late ? 0 : 2], day);
    assert.match(say(open), late ? /^API 키를 저장했습니다/ : /^앞 계정에서 보내지 못한 변경 2건은 이 폰에 두었습니다/);
    await use(mine);
    await until(open, () => !waiting(open) && statusTags(first.row('P1')).length, 10);
    await open.settle(20);
    assert.deepEqual([statusTags(first.row('P1')), notesIn(first), parked(open), waiting(open), chip(open), apart()], [['/done'], ['old words', 'a thought'], [], 0, '', []], `${day}, and back`);
  }
});

test('what waits, and what was not taken, stays its account’s while another is here', async () => {
  const {open, first, mine, use, apart} = await twoAccounts();
  // One from before there was a number on them, one that Zotero did not take, and two made with no signal.
  hold(open, {kind: 'tagAdd', key: 'P2', value: 'phage'}, {kind: 'note', key: 'P2', value: 'far too long', token: 'n'.repeat(32), refused: 413, why: ''});
  first.how = noSignal;
  tap(open, '#detail .seg', '완료');
  await until(open, () => waits(open) === 2);
  jot('a thought')(open);
  await until(open, () => waits(open) === 3);
  assert.equal(chip(open), '보낼 변경 3건 · 못 보낸 1건');
  await use(OTHERS);
  assert.deepEqual([apart(), waiting(open), chip(open), parked(open).length, open.storage.has('np.held')], [[], 0, '', 4, false]);
  assert.match(say(open), /변경 4건/);
  // The other account writes for itself meanwhile.
  await press(open, '#settings-back', 8);
  await press(open, '#list .row[data-key="Q1"]', 20);
  first.how = null;
  tap(open, '#detail .seg', '읽는 중');
  await open.settle(20);
  await use(mine);
  await until(open, () => chip(open) === '못 보낸 변경 1건', 10);
  assert.deepEqual([statusTags(first.row('P1')), statusTags(first.row('P2')), notesIn(first), first.under('P2'), parked(open), queued(open).map(row => row.value)],
    [['/done'], ['phage'], ['old words', 'a thought'], [], [], ['far too long']]);
});

test('closed in the middle of a change of account, the app has everything still', async () => {
  const {open, server, first, mine} = await twoAccounts();
  const row = {id: 'status:P1:x', kind: 'status', key: 'P1', value: 'done', at: Date.now(), user: mine.user, name: 'Paper 1'};
  open.window.indexedDB._stores.get('auth').set(`waiting:${mine.user}`, {key: `waiting:${mine.user}`, rows: [row]});
  const next = await reopened(open, server);
  await until(next, () => statusTags(first.row('P1')).length, 8);
  await next.settle(10);
  assert.deepEqual([statusTags(first.row('P1')), parked(next), waiting(next), chip(next)], [['/done'], [], 0, '']);
});

/* ---- the same thing changed here and on the Mac ---- */
/* Asked for with a signal; with none, and there is one again when the Mac has had its turn; or so, and the app was closed meanwhile. */
const WAYS = ['at once', 'when there is a signal', 'when the app is opened again'];
async function bothAt(way, {open, server, zotero}, here, macs, over = () => true) {
  if (way === WAYS[0]) { macs(zotero.mac); await here(open); await open.settle(30); return open; }
  await withoutSignal(zotero, async () => { await here(open); await until(open, () => waits(open)); });
  macs(zotero.mac);
  if (way === WAYS[1]) await sendNow(open); else open = await reopened(open, server);
  await until(open, () => over(open) && (!waiting(open) || /못 보낸/.test(chip(open))), 8);
  await open.settle(10);
  return open;
}
const everyNote = zotero => ['NOTE', ...zotero.under('P1').map(row => row.key).filter(key => /^MADE/.test(key))].map(key => zotero.row(key))
  .map(({data}) => `${data.note.replace(/<[^>]*>|\n/g, '')}${data.deleted ? ' (in the trash)' : ''}`);
const notesShown = open => [...open.document.querySelectorAll('#detail .note')].map(node => node.textContent);

test('what is written into a note that is in the trash by now is a note of its own, and that is said', async () => {
  for (const way of WAYS) {
    const made = await papersPage();
    const open = await bothAt(way, made, noteAs('new words'), mac => mac.trash('NOTE'));
    assert.deepEqual([everyNote(made.zotero), waiting(open), chip(open)], [['old words (in the trash)', 'new words'], 0, ''], way);
    assert.equal(say(open), '다른 곳에서 지운 메모라, 여기서 쓴 글은 새 메모로 넣었습니다', way);
  }
});

test('a note changed here and on the Mac is two notes, and that is said', async () => {
  for (const way of WAYS) {
    const made = await papersPage();
    const open = await bothAt(way, made, noteAs('new words'), mac => mac.edit('NOTE', {note: '<p>said on the Mac</p>'}));
    assert.deepEqual([everyNote(made.zotero), waiting(open), chip(open)], [['said on the Mac', 'new words'], 0, ''], way);
    assert.equal(say(open), '다른 곳에서도 고친 메모라, 여기서 쓴 글은 새 메모로 따로 두었습니다', way);
  }
});

test('a note is not thrown away with words in it that were not on this screen, and that is said', async () => {
  const away = open => { tap(open, '#detail .note-item', '삭제'); tap(open, '#detail .note-item', '정말 삭제'); };
  for (const way of WAYS) {
    const made = await papersPage();
    let open = await bothAt(way, made, away, mac => mac.edit('NOTE', {note: '<p>said on the Mac</p>'}));
    assert.deepEqual([everyNote(made.zotero), waiting(open), chip(open)], [['said on the Mac'], 0, ''], way);
    assert.equal(say(open), '다른 곳에서 고친 메모라 지우지 않았습니다', way);
    if (way === WAYS[2]) await press(open, '#list .row[data-key="P1"]', 20);
    assert.deepEqual(notesShown(open), ['said on the Mac'], `${way}: and it is on its page`);
    // Now that it has been seen it goes.
    away(open);
    await until(open, () => !notesIn(made.zotero).length, 5);
    assert.deepEqual([everyNote(made.zotero), say(open)], [['said on the Mac (in the trash)'], '메모를 지웠습니다'], way);

    // Something else about it is no hindrance; nor are words that were written here, heard of or not.
    const other = await papersPage();
    open = await bothAt(way, other, away, mac => mac.edit('NOTE', {tags: [{tag: 'read'}]}));
    assert.deepEqual([everyNote(other.zotero), waiting(open)], [['old words (in the trash)'], 0], way);
  }
  const slow = await papersPage();
  slow.zotero.between = (url, how) => (how === 'GET' && /children/.test(url.pathname) ? new Promise(() => {}) : null);
  await noteAs('new words')(slow.open);
  await until(slow.open, () => say(slow.open) === '메모를 수정했습니다', 5);
  away(slow.open);                                    // while the notes are being asked for again
  await until(slow.open, () => !notesIn(slow.zotero).length, 5);
  assert.deepEqual([everyNote(slow.zotero), say(slow.open)], [['new words (in the trash)'], '메모를 지웠습니다']);
  for (const there of [false, true]) for (const closed of [false, true]) {
    let {open, server, zotero} = await papersPage();
    if (there) lose(zotero, 'PATCH', 2); else zotero.how = noSignal;
    await noteAs('new words')(open);
    await until(open, () => waits(open));
    zotero.how = noSignal;
    away(open);
    await until(open, () => waits(open) && queued(open)[0].kind === 'noteDelete', 5);
    zotero.how = null;
    if (closed) open = await reopened(open, server); else await sendNow(open);
    await until(open, () => !waiting(open), 8);
    assert.deepEqual([everyNote(zotero), waiting(open)], [[`${there ? 'new' : 'old'} words (in the trash)`], 0]);
  }
});

test('the memo of a mark that the Mac has changed first stays, and what was written here is set aside', async () => {
  for (const way of WAYS) for (const minutes of [-5, 5]) {
    const made = await living(), theirs = {annotationComment: 'said on the Mac', ...macsAt(minutes)};
    const open = await bothAt(way, made, memo('look again'), mac => mac.edit('MARKAAA', theirs), next => /못 보낸/.test(chip(next)));
    assert.deepEqual([made.mark().annotationComment, chip(open), queued(open).map(row => [row.value.comment, row.refused])],
      ['said on the Mac', '못 보낸 변경 1건', [['look again', 412]]], way);
    assert.match(say(open), way === WAYS[0] ? /^다른 곳에서 먼저 바뀌었습니다\. 여기서 쓴 글은/ : /^다른 곳에서 먼저 바뀐 메모 1건은 덮지 않고/);
    if (way !== WAYS[2]) assert.equal((await touch(open)).memo, 'said on the Mac', `${way}: and that is on the page`);
    // Sent again by somebody who has been told, it goes below that: nothing of either is lost.
    await listOf(open);
    await choose(open, menuSays(open).find(row => /^주석 메모/.test(row)));
    assert.match(menuSays(open)[0], /다른 곳에서 먼저 바뀌었습니다/);
    let times = 0;                                     // the first is told that it is out of date; the one after that goes in
    if (minutes > 0) made.zotero.between = (url, how) => { if (how === 'PATCH' && [2, 3].includes(++times)) throw new TypeError('Load failed'); };
    await choose(open, '다시 보내기');
    if (minutes > 0) { await until(open, () => /보낼 변경/.test(chip(open)), 5); await sendNow(open); }        // in once, though it was not heard of
    await until(open, () => !waiting(open), 5);
    assert.deepEqual([made.mark().annotationComment, chip(open)], ['said on the Mac\n\nlook again', ''], way);
    if (minutes < 0) assert.equal(say(open), '다른 곳에서 쓴 메모 아래에 이어 적었습니다');
  }
});

test('the colour of a mark that the Mac has changed first stays, and that is said', async () => {
  for (const way of WAYS.slice(1)) for (const minutes of [-5, 5]) {
    const made = await living(), blue = async open => { await touch(open); paint(open, '파랑'); };
    const open = await bothAt(way, made, blue, mac => mac.edit('MARKAAA', {annotationColor: '#ff6666', ...macsAt(minutes)}));
    assert.deepEqual([made.mark().annotationColor, waiting(open), chip(open)], ['#ff6666', 0, ''], way);
    assert.equal(say(open), '다른 곳에서 먼저 바꾼 색을 그대로 두었습니다', way);
    if (way === WAYS[1]) assert.equal((await touch(open)).colour, '빨강', 'and it is the one on the page');
  }
});

test('what the Mac has done to the rest of a mark is no hindrance to what waits for it', async () => {
  for (const way of WAYS.slice(1)) {
    const made = await living(), blue = async open => { await touch(open); paint(open, '파랑'); };
    let open = await bothAt(way, made, blue, mac => mac.edit('MARKAAA', {annotationComment: 'said on the Mac', ...macsAt(5)}));
    assert.deepEqual([made.mark().annotationColor, made.mark().annotationComment, waiting(open), chip(open)], ['#2ea8e5', 'said on the Mac', 0, ''], way);
    const other = await living();
    open = await bothAt(way, other, memo('look again'), mac => mac.edit('MARKAAA', {annotationColor: '#ff6666', ...macsAt(5)}));
    assert.deepEqual([other.mark().annotationColor, other.mark().annotationComment, waiting(open), chip(open)], ['#ff6666', 'look again', 0, ''], way);
  }
  // The same words on both sides are one thing; and a memo that was taken off there is no words to be written over.
  for (const way of WAYS) for (const [macs, words] of [['look again', 'look again'], ['', 'look here']]) {
    const made = await living({before: zotero => zotero.mac.edit('MARKAAA', {annotationComment: 'before'})});
    const open = await bothAt(way, made, memo(words), mac => mac.edit('MARKAAA', {annotationComment: macs, ...macsAt(5)}));
    assert.deepEqual([made.mark().annotationComment, waiting(open), chip(open)], [words, 0, ''], `${way}, ${macs || 'taken off'}`);
  }
});

test('what went in from here is not the Mac\'s doing when it is changed again, the app having been closed and with no signal', async () => {
  for (const [world, first, second, is, to] of [TWICE['the memo on a mark'], TWICE['the colour of a mark'], [papersPage, noteAs('first words'), noteAs('second words'), notesIn, ['second words']]]) {
    const {open, server, zotero} = await world(), was = JSON.stringify(is(zotero));
    await first(open);
    await until(open, () => JSON.stringify(is(zotero)) !== was, 5);
    await open.settle(15);
    zotero.how = noSignal;
    const next = await boot({server, idb: open.window.indexedDB, pdfjs: pdfjsOf(LEAVES, () => {}), stored: Object.fromEntries(open.storage)});
    await until(next, () => next.document.querySelector('#list .row'), 5);
    if (world === living) {
      await take(next, 'AAA');
      next.document.querySelector('#paper-view .pdf-page').getBoundingClientRect = () => ({left: 0, top: 0, right: 612, bottom: 792, width: 612, height: 792});
    } else { await press(next, '#list .row[data-key="P1"]', 20); await until(next, () => next.document.querySelector('#detail .note-item'), 15); }
    await second(next);
    await until(next, () => waits(next));
    zotero.how = null;
    await sendNow(next);
    await until(next, () => !waiting(next), 5);
    assert.deepEqual([is(zotero), waiting(next), chip(next)], [to, 0, '']);
  }
});

test('a mark on which something was written on the Mac since is not rubbed out, and that is said', async () => {
  const off = async open => { await touch(open); tap(open, '#paper-mark', '지우기'); };
  for (const way of WAYS.slice(1)) {
    const made = await living();
    const open = await bothAt(way, made, off, mac => mac.edit('MARKAAA', {annotationComment: 'said on the Mac'}));
    assert.deepEqual([made.zotero.row('MARKAAA')?.data.annotationComment, waiting(open), chip(open)], ['said on the Mac', 0, ''], way);
    assert.equal(say(open), '다른 곳에서 메모를 적은 표시라 지우지 않았습니다', way);
    if (way === WAYS[1]) assert.deepEqual(marksShown(open), ['marked in AAA'], 'and it is on the page again');
    // The memo that was on this screen is no hindrance.
    const other = await living({before: zotero => zotero.mac.edit('MARKAAA', {annotationComment: 'before'})});
    const next = await bothAt(way, other, off, mac => mac.edit('MARKAAA', {annotationColor: '#ff6666'}));
    assert.deepEqual([other.zotero.row('MARKAAA'), waiting(next)], [undefined, 0], way);
  }
  // Nor is what was written on it here, whether it was heard of or not, and whether this waits as well or is still being tried.
  for (const there of [false, true]) for (const waits2 of [false, true]) {
    const {open, zotero} = await living();
    if (there) lose(zotero, 'PATCH', 2); else zotero.how = noSignal;
    await memo('look again')(open);
    await until(open, () => waits(open));
    zotero.how = noSignal;
    await off(open);
    if (waits2) await until(open, () => /2건/.test(chip(open)), 5); else await open.settle(10);
    zotero.how = null;
    await sendNow(open);
    await until(open, () => !waiting(open), 5);
    assert.deepEqual([zotero.row('MARKAAA'), waiting(open), chip(open)], [undefined, 0, '']);
  }
});

test('two changes in the same place are the last of them, though the first is heard of in the middle of the second', async () => {
  for (const [what, [world, first, second, is, to]] of Object.entries(TWICE)) {
    const {open, zotero} = await world();
    let come = null, heard = false;
    zotero.between = (url, how) => {
      if (how === 'PATCH' && !come) return new Promise(resolve => { come = () => { heard = true; resolve(); }; });
      // The second has been told that it is out of date, and asks: the answer to the first comes before the one to that.
      if (how === 'GET' && come && !heard && /\/items\/(NOTE|MARKAAA)$/.test(url.pathname)) { come(); return new Promise(done => realAfter(done, 40)); }
      return null;
    };
    await first(open);
    await until(open, () => come, 5);
    await second(open);
    await until(open, () => heard, 5);
    await open.settle(40);
    assert.deepEqual([heard, is(zotero), waiting(open), chip(open)], [true, to, 0, ''], what);
  }
});

test('a translation is not saved into a note that is in the trash, and that is said', async () => {
  const some = KOREAN.slice(0, 3), all = [...some, ...[3, 4, 5, 6].map(byMachine)];
  for (const waited of [false, true]) {
    const {open, zotero, inZotero} = await translatedAs([['KO1', onTheMac('KO', some)]]);
    await translateAll(open);
    if (waited) await withoutSignal(zotero, () => saveTranslation(open));
    zotero.mac.trash('KO1');
    if (waited) { await sendNow(open); await until(open, () => !waiting(open), 5); } else await saveTranslation(open);
    assert.deepEqual([wordsOf(zotero.row('KO1').data.note), Object.values(inZotero()).map(wordsOf)], [some, [all]]);
    assert.equal(say(open), '다른 곳에서 지운 번역 노트라 새 노트로 저장했습니다');
    assert.equal(on(open, 'paper-tr-save').hidden, true);
    // From here on it is that one.
    await saveTranslation(open);
    assert.equal(Object.keys(inZotero()).length, 1);
  }
  // Another was made there in its place: that is the one, and it is put on the screen before anything goes into it.
  const {open, zotero, inZotero} = await translatedAs([['KO1', onTheMac('KO', some)]]);
  await translateAll(open);
  zotero.mac.trash('KO1');
  zotero.mac.edit('KO2', {itemType: 'note', parentItem: 'AAA', tags: [], note: onTheMac('KO', KOREAN.slice(0, 5)), dateModified: '2026-12-03T00:00:00Z'});
  await saveTranslation(open);
  assert.match(say(open), /덮어쓰지 않고 불러왔습니다/);
  assert.deepEqual(cards(open).slice(0, 5), KOREAN.slice(0, 5));
  await saveTranslation(open);
  assert.deepEqual([Object.keys(inZotero()), wordsOf(inZotero().KO2)], [['KO2'], [...KOREAN.slice(0, 5), byMachine(5), byMachine(6)]]);
});

test('a paragraph the note keeps another translation of is not said to have been saved', async () => {
  // Korean, but nearly all of it names: by its letters the note could be English, and it is not shown.
  const names = i => `Microsoft Excel 365, GraphPad Prism 9.0, Zoom Workplace, Notion Calendar 로 하였다 (${i})`;
  for (const [there, line] of [[2, /^Zotero 번역 노트로 저장했습니다\. 노트에 다른 번역이 있던 문단 2개는 그대로 두었습니다$/], [PARTS.length, /^노트에 이미 다른 번역이 있어 그대로 두었습니다$/]]) {
    const had = PARTS.slice(0, there).map((_, i) => names(i)), {open, zotero, inZotero} = await translatedAs([['KO1', onTheMac('KO', had)]]);
    await translateAll(open);
    await saveTranslation(open);
    if (there < PARTS.length) {
      assert.match(say(open), /한 번 더 누르면/, 'there is one, and that is said first');
      await saveTranslation(open);
    }
    assert.deepEqual(wordsOf(inZotero().KO1), PARTS.map((_, i) => (i < there ? names(i) : byMachine(i))));
    assert.match(say(open), line);
    if (there === PARTS.length) assert.deepEqual(zotero.tried, [], 'and nothing was written');
    assert.equal(on(open, 'paper-tr-save').hidden, true, 'there is no more to be saved');
  }
});

test('words that wait for a paper that is in the trash by now are set aside', async () => {
  for (const way of WAYS.slice(1)) {
    const made = await papersPage();
    const open = await bothAt(way, made, jot('a thought'), mac => mac.trash('P1'), next => /못 보낸/.test(chip(next)));
    assert.deepEqual([notesIn(made.zotero), queued(open).map(row => [row.value, row.refused]), chip(open)], [['old words'], [['a thought', 404]], '못 보낸 변경 1건'], way);
    // Taken out of there again, it has a place.
    made.zotero.mac.restore('P1');
    await syncNow(open);
    await listOf(open);
    await choose(open, menuSays(open).find(row => /^메모 추가/.test(row)));
    await choose(open, '다시 보내기');
    await until(open, () => !waiting(open), 5);
    assert.deepEqual([notesIn(made.zotero), chip(open)], [['old words', 'a thought'], ''], way);
  }
});

test('a status or stars that waited go over what the Mac has made of them, and that is said', async () => {
  for (const [act, macs, is, to] of [
    [open => tap(open, '#detail .seg', '완료'), {tags: [{tag: '/reading', type: 1}]}, zotero => statusTags(zotero.row('P1')), ['/done']],
    [starred(4), {extra: 'Rating: 1'}, zotero => zotero.row('P1').data.extra, 'Rating: 4']
  ]) for (const way of WAYS.slice(1)) {
    const made = await papersPage();
    const open = await bothAt(way, made, act, mac => mac.edit('P1', macs));
    assert.deepEqual([is(made.zotero), waiting(open)], [to, 0], way);
    assert.equal(say(open), '다른 곳에서 바꾼 것을 여기서 고른 것으로 바꿨습니다', way);
    // Where nobody else has touched it there is nothing to be said.
    const quiet = await papersPage(), next = await bothAt(way, quiet, act, mac => mac.edit('P1', {title: 'Paper one'}));
    assert.equal(waiting(next), 0);
    assert.doesNotMatch(say(next), /다른 곳에서/, way);
  }
});

/* ---- the Mac's voice that is there, though nobody could say so for a moment ---- */
/* The cloud with the Mac's voices in it, and with what the Mac knows of the papers (`facts`). What `wrong` names — the list,
   the times, the link — is refused, dies on its way, is not there, or is never answered (`how`), until the test says otherwise. */
function voicesIn({has = [VOICE], marks = LONG_MARKS, facts = null, wrong = null, how = 'refused'} = {}) {
  const files = [...has], inner = bakedDropbox({has: files, marks}), knows = made => { facts = made; files.push('/논문 음성/library.json'); };
  if (facts) knows(facts);
  const cloud = {wrong, how, asked: [], knows, handle: async (url, init = {}) => {
    const arg = init.headers && init.headers['Dropbox-API-Arg'], what = arg ? JSON.parse(arg).path : url;
    cloud.asked.push(what);
    if (cloud.wrong && cloud.wrong.test(what)) {
      if (cloud.how === 'never') await new Promise(() => {});
      if (cloud.how === 'late') await new Promise(come => { cloud.come = come; });
      else if (cloud.how === 'dies') throw new TypeError('Load failed');
      else return new Response(JSON.stringify({error_summary: 'path/not_found/'}), {status: cloud.how === 'none' ? 409 : 503});
    }
    return facts && what.endsWith('library.json') ? new Response(JSON.stringify(facts)) : inner.handle(url, init);
  }};
  return cloud;
}
/* On the phone that is open, the pauses of five seconds and more go by as the test says, and by no clock. `quick`: and the shorter ones in
   a tenth of their time. */
function skipping({quick = false} = {}) {
  const {setTimeout: after, clearTimeout: stop} = globalThis, held = new Map();
  globalThis.setTimeout = (fn, ms, ...rest) => {
    const id = after(ms >= 5000 ? () => {} : fn, quick && ms > 600 && ms < 5000 ? ms / 10 : ms, ...rest);
    if (ms >= 5000) held.set(id, {fn, left: ms / 1000});
    return id;
  };
  globalThis.clearTimeout = id => { held.delete(id); stop(id); };
  const pass = seconds => { for (const [id, one] of [...held]) if ((one.left -= seconds) <= 0) { held.delete(id); one.fn(); } };
  return {pass, next: () => Math.min(...[...held.values()].map(one => one.left))};
}
const voiced = open => [...open.document.querySelectorAll('#list .row.paper .voiced')].map(node => node.closest('.row').dataset.key);
const shown = open => [...open.document.querySelectorAll('#list .row.paper')].map(row => row.dataset.key);
const warned = open => (on(open, 'listen-warn').hidden ? '' : on(open, 'listen-warn').textContent);
const NOT_BAKED = /굽지 않았습니다/, LOOKING = /맥 음성이 있는지 아직 알아보는 중/, NOT_YET = /맥 음성을 아직 받지 못해 계속 다시 받아/;

test('a list of voices that cannot be had again leaves what was known: on the papers, in the filter and on the page of one', async () => {
  const cloud = voicesIn({facts: FACTS}), open = await boot({server: train({dropbox: cloud}), stored: CONNECTED});
  await until(open, () => voiced(open).length && open.document.querySelector('#list .jif'));
  assert.deepEqual(voiced(open), ['AAA']);
  await press(open, '#btn-baked', 10);
  assert.deepEqual(shown(open), ['AAA']);
  cloud.wrong = /list_folder/;
  for (const how of ['refused', 'dies']) {
    cloud.how = how;
    const asked = cloud.asked.length;
    await syncNow(open);
    assert.ok(cloud.asked.length > asked, 'the folder was asked again');
    assert.deepEqual([voiced(open), shown(open)], [['AAA'], ['AAA']], how);
    assert.ok(open.document.querySelector('#list .jif'), how);
  }
  await press(open, '#btn-baked', 10);
  await press(open, '#list .row[data-key="AAA"]', 20);
  assert.match(open.document.querySelector('#detail .listen-start').textContent, /맥 음성/);
});

test('what could not be had of the Mac’s folder is asked for again by itself, and at once when there may be a signal again', async () => {
  for (const how of ['waits', 'online', 'visibilitychange']) {
    const cloud = voicesIn({facts: FACTS, wrong: /dropbox/}), open = await boot({server: train({dropbox: cloud}), stored: CONNECTED});
    await open.settle(30);
    assert.deepEqual(voiced(open), []);
    cloud.wrong = null;
    if (how !== 'waits') (how === 'online' ? open.window : open.document).dispatchEvent(new open.window.Event(how));
    await until(open, () => voiced(open).length && open.document.querySelector('#list .jif'), how === 'waits' ? 12 : 3);
    assert.deepEqual(voiced(open), ['AAA'], how);
    assert.ok(open.document.querySelector('#list .jif'), `${how}: and what it knows of the papers`);
  }
});

test('it is asked for less and less often while it cannot be had, and the filter does not go blank for it each time', async () => {
  const cloud = voicesIn(), open = await boot({server: train({dropbox: cloud}), stored: {...CONNECTED, 'np.baked.only': 'on'}});
  await until(open, () => voiced(open).length);
  const clock = skipping(), lists = () => cloud.asked.filter(what => /list_folder/.test(what)).length;
  cloud.wrong = /list_folder/;
  await syncNow(open);
  const pauses = [];
  for (let i = 0; i < 6; i++) {
    const was = lists(), pause = clock.next();
    pauses.push(pause);
    clock.pass(pause);
    await open.settle(15);
    assert.equal(lists(), was + 1, 'one question at a time');
    assert.deepEqual(shown(open), ['AAA']);
  }
  assert.deepEqual(pauses, [5, 15, 45, 120, 300, 300]);
  // Put away, the app asks nothing, and does so at once when it is back.
  const eye = to => { Object.defineProperty(open.document, 'visibilityState', {value: to, configurable: true}); open.document.dispatchEvent(new open.window.Event('visibilitychange')); };
  eye('hidden');
  const before = lists();
  clock.pass(300);
  await open.settle(15);
  assert.equal(lists(), before);
  cloud.wrong = null;
  eye('visible');
  await open.settle(15);
  assert.equal(lists(), before + 1);
  assert.equal(clock.next(), Infinity, 'had, it is left alone');
  cloud.wrong = /list_folder/;
  await syncNow(open);
  assert.equal(clock.next(), 5, 'and the next time it is asked for soon again');
  // Never had at all, the papers are shown for the while, and stay shown while it is asked for.
  const none = voicesIn({wrong: /list_folder/}), next = await boot({server: train({dropbox: none}), stored: {...CONNECTED, 'np.baked.only': 'on'}});
  skipping();
  await next.settle(30);
  const all = shown(next);
  assert.ok(all.length > 1);
  none.how = 'late';
  next.window.dispatchEvent(new next.window.Event('online'));
  await next.settle(10);
  assert.deepEqual(shown(next), all);
  none.come();
  await until(next, () => shown(next).length === 1);
  assert.deepEqual(shown(next), ['AAA']);
});

/* The paper of the Mac's voice, listened to on a phone whose cloud has something wrong with it from the start. */
async function heardWith(cloud, {stored = {}, nav = {}, idb = fakeIndexedDB(), played = false, quick = false, ...options} = {}) {
  const open = await boot({server: train({hung: HUNG.slice(0, 1), dropbox: cloud, ...options}), stored: {...CONNECTED, ...stored}, nav, idb});
  const clock = skipping({quick});
  await open.settle(20);
  await press(open, '#list .row[data-key="AAA"]', 20);
  await press(open, '#detail .listen-start', 40);
  if (played) await press(open, '#listen-play', 10);
  return {open, clock};
}
const PLACE = {'np.baked.at.AAA': JSON.stringify({i: 1, t: 40, n: 3}), 'np.at.AAA': '1', 'np.pct.AAA': '50'};

test('while nobody can say whether the Mac has read a paper the phone’s voice does not say that it has not, and gives way when it can', async () => {
  for (const how of ['refused', 'dies', 'never', 'late']) for (const played of [false, true]) {
    const say = `${how}, ${played ? 'playing' : 'not started'}`, cloud = voicesIn({wrong: /list_folder/, how});
    const {open, clock} = await heardWith(cloud, {stored: PLACE, played});
    assert.ok(said(open).some(line => /Microbial decomposers can degrade newly/.test(line)), `${say}: its words are here`);
    assert.equal(open.speech.queue.length > 0, played);
    assert.match(warned(open), LOOKING, say);
    cloud.wrong = null;
    if (how === 'late') cloud.come();
    if (how === 'never') { clock.pass(20); await open.settle(5); assert.match(warned(open), LOOKING); }
    if (how !== 'late') clock.pass(5);
    await until(open, () => voices(open).length, 5);
    assert.deepEqual(voices(open), ['맥 음성*', '폰 음성'], say);
    assert.equal(warned(open), '');
    // Not started, it is at the very sentence it was left at; being read, it goes on from there.
    assert.equal(open.document.querySelector('#listen .sent[aria-current="true"]').textContent, LONG_MARKS.marks[1].text, say);
    assert.equal(Boolean(open.audios.at(-1) && !open.audios.at(-1).paused), played, say);
    assert.equal(open.speech.queue.length, 0, say);
  }
});

test('a voice whose times or whose sound cannot be had yet is said to be on its way, and takes over when it can be followed', async () => {
  for (const [wrong, how] of [[/\.json$/, 'refused'], [/\.json$/, 'dies'], [/\.json$/, 'none'], [/\.json$/, 'never'], [/\.json$/, 'late'], [/link|m4b$/, 'dies']]) {
    const say = `${wrong} ${how}`, cloud = voicesIn({wrong, how});
    const {open, clock} = await heardWith(cloud, {played: true});
    assert.match(warned(open), how === 'never' || how === 'late' ? LOOKING : NOT_YET, say);
    // It is not dropped at the first pause either.
    if (how === 'refused') {
      clock.pass(5); await open.settle(15);
      assert.match(warned(open), NOT_YET);
      cloud.how = 'never';               // nor is it less certain to be there for an answer that does not come
      clock.pass(15); await open.settle(15); clock.pass(20); await open.settle(5);
      assert.match(warned(open), NOT_YET);
      assert.equal(voices(open).length, 0);
    }
    cloud.wrong = null;
    if (how === 'late') cloud.come();
    else if (how === 'never') { clock.pass(20); await open.settle(5); assert.match(warned(open), LOOKING); }
    if (how !== 'late') clock.pass(clock.next());
    await until(open, () => voices(open).length, 5);
    assert.deepEqual(voices(open), ['맥 음성*', '폰 음성'], say);
    assert.equal(open.audios.at(-1).paused, false, 'and goes on reading');
    assert.equal(open.speech.queue.length, 0);
    // Asked for once more, it is said when it comes; one that was only slow is there without a word, as any other.
    if (how !== 'late') assert.match(on(open, 'toast').textContent, /맥에서 구운 음성으로 읽습니다/, say);
  }
});

test('a paper the Mac has not read is said to be that once the list is here, and is not asked about over and over', async () => {
  const cloud = voicesIn({has: []}), {open, clock} = await heardWith(cloud);
  assert.match(warned(open), NOT_BAKED);
  assert.equal(clock.next(), Infinity);
});

test('a voice looked for again keeps off the paper gone on to meanwhile, and off a screen that was closed', async () => {
  // Closed before it was looked for again, it is not looked for.
  {
    const cloud = voicesIn({wrong: /\.json$/}), {open, clock} = await heardWith(cloud);
    assert.match(warned(open), NOT_YET);
    await putBack(open, 'listen');
    const asked = cloud.asked.length;
    for (let i = 0; i < 3; i++) { clock.pass(300); await open.settle(10); }
    assert.ok(!cloud.asked.slice(asked).some(what => /Septu/.test(what)));
  }
  // That there is none for the paper before says nothing about this one.
  {
    const cloud = voicesIn({has: ['/논문 음성/PET depolymerase landscape.m4b'], wrong: /list_folder/, how: 'late'});
    const {open} = await heardWith(cloud, {papers: ITEMS, hung: [HUNG[0], {...HUNG[0], key: 'PDF9', data: {...HUNG[0].data, key: 'PDF9', parentItem: 'BBB'}}]});
    const list = cloud.come;
    await putBack(open, 'listen');
    await press(open, '#list .row[data-key="BBB"]', 10);
    await press(open, '#detail .listen-start', 30);
    assert.deepEqual([on(open, 'listen-bar').hidden, said(open).length > 1], [false, true], 'this one has words');
    assert.match(warned(open), LOOKING);
    cloud.wrong = /\.json$/;
    list();
    await open.settle(20);
    assert.match(warned(open), LOOKING);
    cloud.come();
    await until(open, () => voices(open).length, 5);
    assert.deepEqual(voices(open), ['맥 음성*', '폰 음성']);
  }
  for (const next of [true, false]) {
    const cloud = voicesIn({wrong: /\.json$/}), {open, clock} = await heardWith(cloud, {papers: ITEMS, played: true});
    assert.match(warned(open), NOT_YET);
    cloud.how = 'late';
    clock.pass(5);
    await open.settle(5);
    await putBack(open, 'listen');
    if (next) {
      await press(open, '#list .row[data-key="BBB"]', 10);
      await press(open, '#detail .listen-start', 30);
    }
    const asked = cloud.asked.length;
    cloud.wrong = null;
    cloud.come();
    await open.settle(20);
    clock.pass(300);
    await open.settle(20);
    assert.equal(voices(open).length, 0);
    assert.equal(open.audios.filter(audio => !audio.paused).length, 0);
    assert.equal(open.speech.queue.length, 0);
    assert.ok(!cloud.asked.slice(asked).some(what => /Septu/.test(what)), 'nor is it asked for any more');
    if (next) assert.doesNotMatch(on(open, 'listen-title').textContent, /Septu/);
  }
});

test('with no words to read either, the voice that is there is waited for, and reads when it comes', async () => {
  const cloud = voicesIn({wrong: /\.json$/}), {open, clock} = await heardWith(cloud, {fulltext: null});
  await until(open, () => open.document.querySelector('#listen .card'));
  assert.match(open.document.querySelector('#listen .card').textContent, /맥 음성은 있지만 아직 받지 못했습니다/);
  cloud.wrong = null;
  clock.pass(5);
  await until(open, () => voices(open).length, 5);
  assert.deepEqual(voices(open), ['맥 음성*']);
  assert.deepEqual(said(open), LONG_MARKS.marks.map(mark => mark.text));
  assert.equal(on(open, 'listen-bar').hidden, false);
});

test('a voice that comes after the words were chosen by hand is offered, and does not take over', async () => {
  for (const choice of ['번역', '원문']) {
    const cloud = voicesIn({wrong: /\.json$/}), {open, clock} = await heardWith(cloud, {hung: HUNG, stored: {'np.said': 'tr'}});
    const pick = label => { [...on(open, 'listen-saying').querySelectorAll('button')].find(button => button.textContent === label).dispatchEvent(new open.window.Event('click', {bubbles: true})); };
    await until(open, () => voices(open).length, 5);
    assert.deepEqual(voices(open), ['원문', '번역*']);
    if (choice === '원문') pick('원문');
    await press(open, '#listen-play', 10);
    const words = said(open);
    cloud.wrong = null;
    clock.pass(5);
    await until(open, () => voices(open).length === 3, 5);
    assert.deepEqual(voices(open), choice === '원문' ? ['맥 음성', '폰 음성*', '번역'] : ['맥 음성', '폰 음성', '번역*']);
    assert.deepEqual(said(open), words);
    assert.equal(open.audios.filter(audio => !audio.paused).length, 0);
    assert.ok(open.speech.queue.length > 0, 'it reads on as it was');
    assert.match(warned(open), /맥 음성은 안 멈춥니다/);
    pick('맥 음성');
    await open.settle(10);
    assert.equal(open.audios.at(-1).paused, false);
  }
});

test('beside the pages of a paper too, the Mac’s voice takes over when it can be had', async () => {
  const cloud = voicesIn({wrong: /list_folder/}), open = await boot({server: train({dropbox: cloud}), stored: CONNECTED}), clock = skipping();
  await open.settle(20);
  await take(open, 'AAA', {rounds: 40});
  await until(open, () => !on(open, 'paper-bar').hidden);
  await press(open, '#paper-play', 10);
  assert.ok(open.speech.queue.length > 0);
  cloud.wrong = null;
  clock.pass(5);
  await until(open, () => open.audios.some(audio => !audio.paused), 5);
  assert.equal(open.audios.at(-1).paused, false);
  assert.equal(open.speech.queue.length, 0);
  assert.match(on(open, 'toast').textContent, /맥에서 구운 음성으로 읽습니다/);
});

const setting = (open, label) => [...open.document.querySelectorAll('#settings-body .set-go')].find(button => button.textContent === label);
const typed = (open, name, value) => {
  const box = [...open.document.querySelectorAll('#settings-body .set-field')].find(row => row.textContent.trim().startsWith(name)).querySelector('input');
  box.value = value;
  return box;
};

test('a folder is saved without a word about the keys that stand beside it', async () => {
  const drive = {'np.gd.client': 'CLIENT', 'np.gd.secret': 'SECRET', 'np.gd.refresh': 'GRT'};
  const open = await boot({server: train(), stored: {...CONNECTED, ...drive}});
  await open.settle(20);
  await press(open, '#btn-settings-main', 20);
  typed(open, '앱 키', '');
  [...open.document.querySelectorAll('#settings-body .set-field')].filter(row => /^폴더/.test(row.textContent.trim())).forEach((row, i) => { row.querySelector('input').value = i ? '/Drive papers' : '/Papers'; });
  typed(open, 'Client ID', 'mistyped');
  typed(open, 'Client Secret', '');
  for (const label of ['폴더만 저장', 'Google Drive 폴더 저장']) { setting(open, label).dispatchEvent(new open.window.Event('click')); await open.settle(10); }
  assert.deepEqual([open.storage.get('np.db.base'), open.storage.get('np.gd.base')], ['/Papers', '/Drive papers']);
  assert.equal(open.storage.get('np.db.app'), 'APPKEY');
  assert.deepEqual([open.storage.get('np.gd.client'), open.storage.get('np.gd.secret')], ['CLIENT', 'SECRET']);
});

test('a test of the connection that fails says so, and takes nothing away', async () => {
  const cloud = voicesIn({facts: FACTS}), open = await boot({server: train({dropbox: cloud}), stored: CONNECTED});
  await until(open, () => voiced(open).length && open.document.querySelector('#list .jif'));
  await press(open, '#btn-settings-main', 20);
  const row = name => [...open.document.querySelectorAll('#settings-body .set-row')].find(node => node.querySelector('.what')?.textContent === name).querySelector('.val').textContent;
  assert.equal(row('맥 음성'), '1편');
  for (const [how, says] of [['dies', '오프라인'], ['refused', '목록 오류']]) {
    Object.assign(cloud, {wrong: /./, how});
    setting(open, '클라우드 연결 테스트').dispatchEvent(new open.window.Event('click'));
    await open.settle(20);
    assert.deepEqual([row('맥 음성'), row('메타 정보')], [says, says], how);
  }
  await press(open, '#settings-back', 10);
  for (const drawn of [['AAA'], shown(open)]) {
    await press(open, '#btn-baked', 10);         // the papers are drawn anew: those with a voice, and then all of them
    assert.deepEqual([voiced(open), shown(open)], [['AAA'], drawn]);
    assert.ok(open.document.querySelector('#list .jif'));
  }
  // Looked at again, they are asked for again.
  cloud.wrong = null;
  await press(open, '#btn-settings-main', 20);
  assert.deepEqual([row('맥 음성'), row('메타 정보')], ['1편', '3편 반영']);
  /* An answer that never comes: while the list is asked for the papers with a voice can still be picked out, and what the Mac
     knows of the papers is not waited for for ever either. */
  const clock = skipping(), test = () => setting(open, '클라우드 연결 테스트').dispatchEvent(new open.window.Event('click'));
  Object.assign(cloud, {wrong: /./, how: 'never'});
  test();
  await open.settle(10);
  await press(open, '#settings-back', 10);
  await press(open, '#btn-baked', 10);
  assert.deepEqual(shown(open), ['AAA']);
  assert.match(on(open, 'sync-state').textContent, /클라우드 확인 중/);
  clock.pass(20);
  await open.settle(10);
  assert.doesNotMatch(on(open, 'sync-state').textContent, /클라우드 확인 중/);
  assert.equal(on(open, 'btn-baked').getAttribute('title'), null, 'no signal is not an error of the cloud');
  cloud.wrong = null;
  clock.pass(5);
  await open.settle(20);
  await press(open, '#btn-settings-main', 20);
  assert.deepEqual([row('맥 음성'), row('메타 정보')], ['1편', '3편 반영']);
});

test('what the Mac has put there since is found when the connection is tested, and not only when the list is old', async () => {
  const cloud = voicesIn(), open = await boot({server: train({dropbox: cloud}), stored: CONNECTED});
  await until(open, () => voiced(open).length);
  await press(open, '#btn-settings-main', 20);
  const row = name => [...open.document.querySelectorAll('#settings-body .set-row')].find(node => node.querySelector('.what')?.textContent === name).querySelector('.val').textContent;
  assert.equal(row('메타 정보'), 'library.json 없음');
  cloud.knows(FACTS);
  setting(open, '클라우드 연결 테스트').dispatchEvent(new open.window.Event('click'));
  await open.settle(20);
  assert.equal(row('메타 정보'), '3편 반영');
});

test('the list of a folder that is no longer the one is not taken for the list of the next', async () => {
  for (const next of ['none', 'never']) {         // there is nothing of that name, or nobody has said yet
    const cloud = voicesIn({facts: FACTS, wrong: /list_folder/, how: 'late'}), open = await boot({server: train({dropbox: cloud}), stored: CONNECTED});
    await open.settle(20);
    const first = cloud.come;
    await press(open, '#btn-settings-main', 20);
    [...open.document.querySelectorAll('#settings-body .set-row')].find(node => node.querySelector('.what')?.textContent === '음성 폴더').dispatchEvent(new open.window.Event('click'));
    const box = open.document.querySelector('#settings-body .set-edit input');
    box.value = '/다른 폴더';
    Object.assign(cloud, {wrong: /dropbox/, how: next});
    box.dispatchEvent(Object.assign(new open.window.Event('keydown', {bubbles: true}), {key: 'Enter'}));
    await open.settle(20);
    cloud.wrong = null;
    first();
    await open.settle(20);
    await press(open, '#settings-back', 10);
    assert.deepEqual(voiced(open), [], next);
    assert.ok(!open.document.querySelector('#list .jif'), next);
  }
});

test('two files of one name are said to be that, where the paper would be', async () => {
  const cloud = bakedDropbox({has: []}), copies = ['/Zotero/B/seo.pdf', '/Zotero/C/seo.pdf'];
  const inner = train({dropbox: {handle: async (url, init) => (/search_v2/.test(url)
    ? new Response(JSON.stringify({matches: copies.map(path => ({metadata: {metadata: {name: 'seo.pdf', path_display: path}}}))})) : cloud.handle(url, init))}});
  const open = await boot({server: {...inner, fetchImpl: (input, init = {}) => {
    const arg = init.headers && init.headers['Dropbox-API-Arg'];
    return arg && JSON.parse(arg).path.endsWith('.pdf') ? Promise.resolve(new Response('{"error_summary":"path/not_found/"}', {status: 409})) : inner.fetchImpl(input, init);
  }}, stored: CONNECTED});
  await open.settle(20);
  await take(open, 'AAA', {rounds: 30});
  await until(open, () => /PDF를 열지 못했습니다/.test(on(open, 'paper-msg').textContent), 5);
  assert.match(on(open, 'paper-msg').textContent, /이름이 같은 파일이 여러 개/);
  assert.deepEqual(keptFiles(open), []);
});

/* ---- what is read out does not fall silent, and stops when it is to ---- */
const plays = open => open.audios.some(audio => !audio.paused), speaks = open => open.speech.queue.length > 0;
const readAt = open => open.document.querySelector('#listen .sent[aria-current="true"]')?.textContent;
const goingOn = open => on(open, 'listen-play').getAttribute('aria-label') === '일시정지';

test('on a drive the way back to the voice is only that, and not a press on the page as well', async () => {
  const {open} = await openListening({stored: {'np.drive': '1'}});
  for (const was of [false, true]) {
    if (was) { await press(open, '#listen-play', 5); open.speech.start(); await open.settle(5); }
    assert.equal(goingOn(open), was);
    await press(open, '#listen-here', 10);
    assert.equal(goingOn(open), was, was ? 'it reads on' : 'nor is it put on');
  }
  // Anywhere else the page is the pause button, on a sentence as well.
  await press(open, '#listen .sent', 10);
  assert.equal(goingOn(open), false);
});

test('when the Mac’s voice breaks off the phone’s own reads on from there, and gives way again once all of the Mac’s is here', async () => {
  for (const how of ['dies', 'refused', 'never', 'late']) for (const played of [true, false]) {
    const say = `${how}, ${played ? 'playing' : 'paused'}`, cloud = voicesIn(), {open, clock} = await heardWith(cloud, {played: true, quick: true});
    const audio = open.audios.at(-1);
    audio.to(41);
    await open.settle(5);
    if (!played) await press(open, '#listen-play', 5);
    Object.assign(cloud, {wrong: /./, how});
    audio.fire('error');
    await until(open, () => NOT_YET.test(warned(open)), 5);
    assert.match(warned(open), NOT_YET, say);
    assert.deepEqual([speaks(open), plays(open), goingOn(open)], [played, false, played], say);
    assert.ok(said(open).some(line => /Microbial decomposers can degrade newly/.test(line)), `${say}: the phone has its own words`);
    assert.notEqual(readAt(open), said(open)[0], `${say}: and has not begun again`);
    assert.deepEqual(voices(open), [], `${say}: what cannot be had is not offered`);
    cloud.wrong = null;
    if (how === 'late') cloud.come();
    clock.pass(5);
    await until(open, () => voices(open).length, 5);
    const now = open.audios.at(-1);
    assert.deepEqual([voices(open), now.src, now.paused, speaks(open)], [['맥 음성*', '폰 음성'], 'blob:baked', !played, false], say);
    assert.deepEqual(keptFiles(open), [TIMES, VOICE].sort(), `${say}: it has broken off on its way here once`);
    assert.equal(readAt(open), LONG_MARKS.marks[1].text, say);
  }
});

test('a voice whose address is no longer good goes on from another one, from the same sentence, and nobody else is heard', async () => {
  for (const played of [true, false]) {
    const {open} = await heardWith(voicesIn(), {played: true}), audio = open.audios.at(-1);
    audio.to(41);
    await open.settle(5);
    if (!played) await press(open, '#listen-play', 5);
    audio.fire('error');
    await open.settle(20);
    const now = open.audios.at(-1);
    assert.notEqual(now, audio);
    assert.match(now.src, /^https:/);
    assert.deepEqual([now.paused, goingOn(open), speaks(open), readAt(open)], [!played, played, false, LONG_MARKS.marks[1].text]);
    assert.doesNotMatch(say(open), /폰 목소리/);
    if (!played) await press(open, '#listen-play', 10);
    assert.deepEqual([now.paused, now.currentTime], [false, 40]);
  }
});

test('the phone’s own voice is not silent either when the address of the Mac’s had run out and no other can be had', async () => {
  const cloud = voicesIn(), {open} = await heardWith(cloud, {played: true, quick: true}), audio = open.audios.at(-1), real = Date.now;
  audio.to(41);
  await open.settle(5);
  Object.assign(cloud, {wrong: /./, how: 'dies'});
  try {
    Date.now = () => real() + 4 * 3600e3;
    audio.fire('error');
    await until(open, () => speaks(open), 5);
  } finally { Date.now = real; }
  assert.deepEqual([speaks(open), goingOn(open)], [true, true]);
  assert.match(say(open), /맥 음성을 받지 못해 폰 목소리로 읽습니다/);
});

test('a voice this phone will not play, or that stops of itself, does not leave silence behind it', async () => {
  for (const how of ['not allowed', 'said to be at its end']) {
    const {open} = await heardWith(voicesIn(), {quick: true}), {play} = Audio.prototype;
    if (how === 'not allowed') Audio.prototype.play = function () { return Promise.reject(Object.assign(new Error('The request is not allowed'), {name: 'NotAllowedError'})); };
    await press(open, '#listen-play', 5);
    if (how !== 'not allowed') {
      const audio = open.audios.at(-1);
      Audio.prototype.play = function () { this.paused = false; queueMicrotask(() => { this.duration = 120; this.currentTime = 50; this.fire('ended'); }); return Promise.resolve(); };
      audio.to(41); audio.duration = 120;
      for (let i = 0; i < 3; i++) { audio.currentTime = 50; audio.fire('ended'); }
    }
    await until(open, () => speaks(open), 5);
    assert.deepEqual([speaks(open), goingOn(open)], [true, true], how);
    if (how !== 'not allowed') { assert.match(say(open), /맥 음성을 받지 못해 폰 목소리로 읽습니다/); continue; }
    // There is nothing wrong with the voice, only it may not begin by itself. A finger on its name is what it takes.
    assert.match(say(open), /‘맥 음성’을 누르면 그것으로 읽습니다/);
    assert.deepEqual([voices(open), open.audios.length], [['맥 음성', '폰 음성*'], 1], 'nor is it tried again and again');
    Audio.prototype.play = play;
    [...open.document.querySelectorAll('#listen-saying button')][0].dispatchEvent(new open.window.Event('click'));
    await open.settle(10);
    assert.deepEqual([voices(open), plays(open), speaks(open)], [['맥 음성*', '폰 음성'], true, false]);
  }
});

test('a voice paused before it has begun to sound is paused, and nothing has gone wrong with it', async () => {
  const {open} = await heardWith(voicesIn(), {quick: true}), begun = [];
  const {play, pause} = Audio.prototype;
  Audio.prototype.play = function () { this.paused = false; return new Promise((_, no) => begun.push(no)); };
  Audio.prototype.pause = function () { pause.call(this); for (const no of begun.splice(0)) no(Object.assign(new Error('The play() request was interrupted by a call to pause()'), {name: 'AbortError'})); };
  await press(open, '#listen-play', 5);
  await press(open, '#listen-play', 30);
  assert.deepEqual([goingOn(open), speaks(open), plays(open), voices(open)], [false, false, false, ['맥 음성*', '폰 음성']]);
  assert.match(on(open, 'listen-where').textContent, /^1 \/ 3/);
  assert.doesNotMatch(say(open), /폰 목소리/);
  Audio.prototype.play = play;
  await press(open, '#listen-play', 10);
  assert.deepEqual([goingOn(open), plays(open)], [true, true]);
});

/* For the reading, and for the watch over it, a second is fifty from here on: until it is told to be one again. */
function fifty() {
  const every = globalThis.setInterval, real = Date.now, began = real();
  globalThis.setInterval = (fn, ms) => every(fn, ms / 50);
  Date.now = () => began + (real() - began) * 50;
  return () => { globalThis.setInterval = every; Date.now = real; };
}
const moment = ms => new Promise(go => setTimeout(go, ms));

test('a voice that has run dry on its way here does not leave the car in silence, and in a pocket it is left to come back by itself', async () => {
  let one = () => {};
  try {
    for (const hidden of [false, true]) {
      one();
      const cloud = voicesIn(), {open} = await heardWith(cloud, {quick: true}), seen = state => {
        Object.defineProperty(open.document, 'visibilityState', {value: state, configurable: true});
        open.document.dispatchEvent(new open.window.Event('visibilitychange'));
      };
      one = fifty();
      await press(open, '#listen-play', 10);
      const audio = open.audios.at(-1);
      audio.to(41);
      if (hidden) seen('hidden');
      Object.assign(cloud, {wrong: /./, how: 'never', asked: []});
      await moment(60);
      assert.deepEqual([plays(open), speaks(open)], [true, false], 'a moment is nothing');
      if (hidden) {
        await moment(600);
        assert.deepEqual([plays(open), speaks(open)], [true, false], 'the phone’s own could not be heard there');
        seen('visible');
      }
      await until(open, () => speaks(open), 3);
      assert.deepEqual([plays(open), speaks(open), goingOn(open)], [false, true, true], hidden ? 'come back to' : 'read on for');
      assert.deepEqual(cloud.asked, [], 'and nothing more is waited for before that');
      // Nor does what it was waiting for start anything any more.
      audio.to(42); audio.fire('playing');
      await open.settle(5);
      assert.deepEqual([plays(open), speaks(open)], [false, true]);
    }
  } finally { one(); }
});

test('while a voice that has broken off is being had again, what is pressed is what becomes of it', async () => {
  for (const by of ['the screen', 'the car', 'the page on a drive']) for (const presses of [1, 2]) {
    const car = dashboard(), cloud = voicesIn(), how = `${by}, ${presses}`;
    const {open} = await heardWith(cloud, {played: true, nav: car.nav, stored: {'np.drive': by === 'the page on a drive' ? '1' : '0'}}), audio = open.audios.at(-1);
    audio.to(41);
    await open.settle(5);
    Object.assign(cloud, {wrong: /./, how: 'late'});
    audio.fire('error');
    await open.settle(5);
    assert.match(on(open, 'listen-where').textContent, /맥 음성이 끊겨 다시 받는 중/, how);
    assert.deepEqual([goingOn(open), car.says()[0]], [true, 'playing'], how);
    for (let i = 0; i < presses; i++) {
      if (by === 'the car') car.works[i ? 'play' : 'pause'](); else await press(open, by === 'the screen' ? '#listen-play' : '#listen .sent', 0);
      await open.settle(3);
      assert.deepEqual([goingOn(open), car.says()[0]], i ? [true, 'playing'] : [false, 'paused'], how);
    }
    cloud.wrong = null;
    cloud.come();
    await open.settle(30);
    const now = open.audios.at(-1);
    assert.notEqual(now, audio, how);
    assert.deepEqual([now.paused, goingOn(open), speaks(open)], [presses === 1, presses === 2, false], how);
  }
  // The time to sleep comes just then: it sleeps.
  {
    const cloud = voicesIn(), {open, clock} = await heardWith(cloud, {played: true}), audio = open.audios.at(-1);
    await sleepFor(open, '10');
    audio.to(41);
    Object.assign(cloud, {wrong: /./, how: 'late'});
    audio.fire('error');
    await open.settle(5);
    clock.pass(600);
    cloud.wrong = null;
    cloud.come();
    await until(open, () => open.audios.at(-1) !== audio, 5);
    await open.settle(10);
    assert.deepEqual([plays(open), speaks(open), goingOn(open)], [false, false, false]);
  }
  // Or the phone's own voice is chosen, and does not wait for the other to be here or not.
  {
    const cloud = voicesIn(), {open} = await heardWith(cloud, {played: true}), audio = open.audios.at(-1);
    audio.to(41);
    Object.assign(cloud, {wrong: /./, how: 'late'});
    audio.fire('error');
    await open.settle(5);
    [...open.document.querySelectorAll('#listen-saying button')][1].dispatchEvent(new open.window.Event('click'));
    await open.settle(5);
    assert.deepEqual([plays(open), speaks(open), goingOn(open)], [false, true, true]);
    cloud.wrong = null;
    cloud.come();
    await open.settle(30);
    assert.deepEqual([plays(open), speaks(open), goingOn(open)], [false, true, true], 'it was asked for by hand');
  }
  // As when it ran dry, and what this phone had kept of it has been cleared away since.
  const cloud = voicesIn(), idb = fakeIndexedDB(), {open} = await heardWith(cloud, {quick: true, idb}), one = fifty();
  try {
    await press(open, '#listen-play', 10);
    const audio = open.audios.at(-1);
    audio.to(41); audio.to(61);
    await until(open, () => idb._stores.get('file_meta').has(VOICE), 3);
    for (const name of ['files', 'file_meta']) idb._stores.get(name).clear();
    Object.assign(cloud, {wrong: /./, how: 'never'});
    await until(open, () => /다시 받는 중/.test(on(open, 'listen-where').textContent), 5);
    await press(open, '#listen-play', 0);
    await until(open, () => said(open).some(line => /Microbial decomposers/.test(line)), 5);
    await open.settle(20);
    assert.deepEqual([speaks(open), plays(open), goingOn(open)], [false, false, false]);
  } finally { one(); }
});

test('the phone’s voices may come after the paper is open, and the place in the Mac’s is not moved by that', async () => {
  const cloud = voicesIn(), own = [], told = [];
  const open = await boot({server: train({hung: HUNG.slice(0, 1), dropbox: cloud}), stored: {...CONNECTED, ...PLACE}, voices: own});
  open.speech.synth.addEventListener = (name, fn) => { if (name === 'voiceschanged') told.push(fn); };
  await open.settle(20);
  Object.assign(cloud, {wrong: /./, how: 'late'});
  await take(open, 'AAA', {button: '.listen-start', rounds: 40});
  assert.deepEqual([said(open).length > 1, voices(open), told.length], [true, [], 1], 'the phone’s own stands in for it');
  own.push(...ONE_VOICE);
  for (const fn of told) fn();
  await open.settle(5);
  assert.deepEqual(Object.keys(PLACE).map(key => open.storage.get(key)), Object.values(PLACE));
  cloud.wrong = null;
  cloud.come();
  await until(open, () => voices(open).length, 5);
  await press(open, '#listen-play', 10);
  assert.deepEqual([plays(open), open.audios.at(-1).currentTime], [true, 40]);
});

test('for a paper whose words nobody has, the phone reads on in the words the Mac has read', async () => {
  const cloud = voicesIn(), {open, clock} = await heardWith(cloud, {fulltext: null, played: true, quick: true});
  assert.deepEqual(voices(open), ['맥 음성*'], 'there is nothing else to choose');
  const audio = open.audios.at(-1);
  audio.to(41);
  await open.settle(5);
  Object.assign(cloud, {wrong: /./, how: 'dies'});
  audio.fire('error');
  await until(open, () => speaks(open), 5);
  assert.deepEqual(said(open), LONG_MARKS.marks.map(mark => mark.text));
  assert.equal(readAt(open), LONG_MARKS.marks[1].text);
  assert.equal(open.speech.queue[0].text, LONG_MARKS.marks[1].text);
  cloud.wrong = null;
  clock.pass(5);
  await until(open, () => plays(open), 5);
  assert.deepEqual([open.audios.at(-1).currentTime, speaks(open)], [40, false]);
});

test('a voice that cannot be played however often it is had is tried less and less often and not without end, and the phone’s own reads on', async () => {
  const {open, clock} = await heardWith(voicesIn(), {played: true, quick: true});
  Audio.prototype.play = function () { this.paused = false; queueMicrotask(() => this.fire('error')); return Promise.resolve(); };
  open.audios.at(-1).fire('error');
  const pauses = [];
  for (let i = 0; i < 5; i++) {
    await until(open, () => speaks(open) && Number.isFinite(clock.next()), 5);
    assert.deepEqual([speaks(open), goingOn(open)], [true, true]);
    pauses.push(clock.next());
    const tried = open.audios.length;
    clock.pass(clock.next());
    await until(open, () => open.audios.length > tried, 5);
  }
  assert.deepEqual(pauses, [5, 15, 45, 120, 300]);
  // It breaks into what is read no more after that. It is there for whoever wants to try it.
  await until(open, () => speaks(open) && Number.isFinite(clock.next()), 5);
  clock.pass(clock.next());
  await until(open, () => voices(open).length, 5);
  await open.settle(30);
  assert.deepEqual([voices(open), speaks(open), clock.next()], [['맥 음성', '폰 음성*'], true, Infinity]);
});

/* Every voice made from here on, and what each says of itself until it is told otherwise: how much of it there is to play, and
   whether it is still being loaded. */
function voicesThat(signs) {
  const made = [], Plain = globalThis.Audio;
  globalThis.Audio = class extends Plain {
    constructor(src) { super(src); Object.assign(this, signs, {begun: 0}); made.push(this); }
    play() { this.begun++; return super.play(); }
  };
  return made;
}
const LOADS = {readyState: 0, networkState: 2}, IDLES = {readyState: 0, networkState: 1};
/* The Mac's voice has broken off, the phone's own reads, and the Mac's can be had again from now on. */
async function brokenOffAt(seconds, {has = [VOICE], ...options} = {}) {
  const cloud = voicesIn({has}), {open, clock} = await heardWith(cloud, {played: true, quick: true, ...options}), audio = open.audios.at(-1);
  audio.to(seconds);
  Object.assign(cloud, {wrong: /./, how: 'dies'});
  audio.fire('error');
  await until(open, () => speaks(open) && Number.isFinite(clock.next()), 5);
  cloud.wrong = null;
  return {open, clock};
}

test('a voice that is here again but cannot be played does not break into what the phone’s own reads, and one that never says so does it once', async () => {
  for (const how of ['says that it cannot', 'says nothing']) {
    const {open, clock} = await brokenOffAt(41), had = voicesThat(LOADS), pauses = [], one = fifty(), silent = how === 'says nothing';
    const {createObjectURL, revokeObjectURL} = URL, held = {now: 0};
    Object.assign(URL, {createObjectURL: blob => { held.now++; return createObjectURL(blob); }, revokeObjectURL: url => { held.now--; revokeObjectURL(url); }});
    try {
      for (let i = 0; i < 5; i++) {
        pauses.push(clock.next());
        clock.pass(clock.next());
        await until(open, () => had.length > i, 5);
        await open.settle(5);
        assert.deepEqual([had.length, had[i].begun, speaks(open), goingOn(open), voices(open)], [i + 1, 0, true, true, []], how);
        if (silent) clock.pass(clock.next());                                       // which is as long as it is given
        else Object.assign(had[i], {error: {code: 4}, networkState: 3}).fire('error');
        if (silent && !i) {
          await until(open, () => had[0].begun, 5);
          assert.deepEqual([plays(open), speaks(open)], [true, false], 'it may be one that loads when it is played');
          await until(open, () => speaks(open), 5);                                  // it is not: it has run dry
        }
        await open.settle(5);
        await until(open, () => Number.isFinite(clock.next()), 5);
        assert.deepEqual([had[i].begun > 0, plays(open), speaks(open), goingOn(open), held.now], [silent && !i, false, true, true, 0], how);
        assert.match(warned(open), NOT_YET);
      }
      assert.deepEqual(pauses, [5, 15, 45, 120, 300], how);
      // After that it is there for whoever wants to try it.
      clock.pass(clock.next());
      await until(open, () => voices(open).length, 5);
      assert.deepEqual([voices(open), speaks(open), had.at(-1).begun, clock.next()], [['맥 음성', '폰 음성*'], true, 0, Infinity], how);
    } finally { one(); }
  }
});

test('a voice that is here again takes over as soon as it can be played, however long that takes, and at once where it loads only when it is', async () => {
  for (const how of ['slow', 'loads when played', 'left', 'the phone’s own is paused']) {
    const {open, clock} = await brokenOffAt(41, {papers: ITEMS, has: [VOICE, '/논문 음성/PET depolymerase landscape.m4b']});
    const had = voicesThat(how === 'loads when played' ? IDLES : LOADS), paused = /paused/.test(how);
    if (paused) await press(open, '#listen-play', 5);
    clock.pass(5);
    await until(open, () => had.length, 5);
    await open.settle(5);
    const [voice] = had, comes = async () => { voice.readyState = 1; voice.fire('loadedmetadata'); await open.settle(10); };
    if (how !== 'loads when played') {
      assert.deepEqual([speaks(open), goingOn(open), voice.begun, voices(open)], [true, !paused, 0, []], how);      // paused, it keeps what it was to say
      // Nor is another one begun beside it when there may be a signal again.
      open.window.dispatchEvent(new open.window.Event('online'));
      await open.settle(10);
      assert.equal(had.length, 1, how);
    }
    if (how === 'left') {
      await putBack(open, 'listen');
      await press(open, '#list .row[data-key="BBB"]', 10);
      await press(open, '#detail .listen-start', 10);
      await until(open, () => voices(open).length, 5);
      await press(open, '#listen-play', 5);
      await comes();
      assert.deepEqual([had.length, voice.begun, had[1].paused, speaks(open)], [2, 0, false, false], 'the other paper is read, in its own voice');
      assert.match(on(open, 'listen-title').textContent, /PET depolymerase/);
      continue;
    }
    if (how !== 'loads when played') await comes();
    assert.deepEqual([speaks(open), voice.begun > 0, voices(open), had.length], [false, !paused, ['맥 음성*', '폰 음성'], 1], how);
    if (!paused) assert.equal(readAt(open), LONG_MARKS.marks[1].text, how);
  }
});

test('a voice that broke off starts nothing on the paper gone on to meanwhile, and does not take the place of its own', async () => {
  for (const its of [[], ['/논문 음성/PET depolymerase landscape.m4b']]) {
    const cloud = voicesIn({has: [VOICE, ...its]}), {open} = await heardWith(cloud, {papers: ITEMS, played: true, quick: true}), audio = open.audios.at(-1);
    audio.to(41);
    await open.settle(5);
    Object.assign(cloud, {wrong: /./, how: 'late'});
    audio.fire('error');
    await open.settle(5);
    cloud.wrong = null;
    await putBack(open, 'listen');
    await press(open, '#list .row[data-key="BBB"]', 10);
    await press(open, '#detail .listen-start', 10);
    await until(open, () => (its.length ? voices(open).length : on(open, 'listen').querySelector('.card') || said(open).length), 5);
    if (its.length) await press(open, '#listen-play', 5);
    const mine = open.audios.at(-1);
    cloud.come();
    await open.settle(30);
    assert.deepEqual([plays(open), speaks(open), open.audios.at(-1) === mine], [!!its.length, false, true]);
    if (its.length) assert.deepEqual(voices(open), ['맥 음성*']);
    assert.match(on(open, 'listen-title').textContent, /PET depolymerase/);
    assert.doesNotMatch(say(open), /폰 목소리/);
  }
});


/* What keeps the screen on, and what of it has not been let go of. `slow`: it is had only when the test says so. `low`: the phone takes it
   back as soon as it is had. */
function screenLock({slow = false} = {}) {
  const lock = {asked: 0, low: false, out: new Set(), wait: [], come: () => { for (const go of lock.wait.splice(0)) go(); }};
  lock.nav = {wakeLock: {request: async () => {
    if (++lock.asked > 999) throw new Error('asked for without end');
    if (slow) await new Promise(go => lock.wait.push(go));
    if (lock.low) return {released: true, release: async () => {}};
    const one = {released: false, release: async () => { one.released = true; lock.out.delete(one); }};
    lock.out.add(one);
    return one;
  }}};
  return lock;
}

test('the screen is kept on while a paper is read, in either voice, and may go off again after', async () => {
  for (const mac of [true, false]) for (const slow of [false, true]) {
    const lock = screenLock({slow}), cloud = voicesIn({has: mac ? [VOICE] : []});
    const open = await boot({server: train({hung: HUNG.slice(0, 1), dropbox: cloud}), stored: CONNECTED, nav: lock.nav});
    await open.settle(20);
    await press(open, '#list .row[data-key="AAA"]', 20);
    await press(open, '#detail .listen-start', 40);
    await press(open, '#listen-play', 5);
    if (mac) open.audios.at(-1).to(41); else open.speech.start();
    await open.settle(5);
    const say = `${mac ? 'the Mac’s' : 'the phone’s'}, ${slow ? 'had late' : 'had at once'}`;
    if (slow) lock.come();
    await open.settle(5);
    assert.equal(lock.out.size, 1, `${say}: one is enough`);
    await press(open, '#listen-play', 5);
    assert.equal(lock.out.size, 0, `${say}: paused`);
    await press(open, '#listen-play', 5);
    if (!mac) open.speech.start();
    // Stopped before it was had: then it is not wanted any more.
    await press(open, '#listen-play', 5);
    lock.come();
    await open.settle(5);
    assert.equal(lock.out.size, 0, `${say}: paused at once`);
    await press(open, '#listen-play', 5);
    lock.come();
    await open.settle(5);
    assert.equal(lock.out.size, 1, say);
    // The phone takes it back when the app is put away, and it is asked for again.
    for (const one of lock.out) { one.released = true; lock.out.delete(one); }
    open.document.dispatchEvent(new open.window.Event('visibilitychange'));
    await open.settle(5);
    lock.come();
    await open.settle(5);
    assert.equal(lock.out.size, 1, `${say}: come back to`);
    await putBack(open, 'listen');
    assert.equal(lock.out.size, 0, `${say}: closed`);
  }
  // A phone that is low lets nobody have it: it is asked for now and then, and had when it can be.
  const lock = screenLock(), open = await boot({server: train({hung: HUNG.slice(0, 1), dropbox: voicesIn({has: []})}), stored: CONNECTED, nav: lock.nav});
  lock.low = true;
  await open.settle(20);
  await take(open, 'AAA', {button: '.listen-start'});
  await press(open, '#listen-play', 5);
  open.speech.start();
  await open.settle(20);
  assert.ok(lock.asked && lock.asked < 10, `${lock.asked} times`);
  lock.low = false;
  open.speech.step();
  open.speech.start();
  await open.settle(5);
  assert.equal(lock.out.size, 1);
});

/* A drive through a library of these, in the order of the list: 'words' has some to be read, 'bare' has no file at all, 'unread' one that
   Zotero has not indexed, 'stamped' a scan of which it has only the line that is on every page, and the words of 'far' cannot be had until the
   road is `near` them (`how`: they die on their way, are late, or are refused). On a drive it is `driving`; without it there is somebody there.
   `cloud` is where the Mac's voices are. */
async function onTheRoad(kinds, {how = 'dies', driving = true, stored = {}, nav = {}, cloud = null} = {}) {
  const papers = kinds.map((_, i) => ({key: `R${i}`, version: i + 1, data: {key: `R${i}`, version: i + 1, itemType: 'journalArticle', title: `Paper number ${i}`,
    date: '2026', creators: [], publicationTitle: 'Nature', tags: [], collections: [], extra: '', dateModified: new Date(Date.UTC(2026, 9, 28) - i * 864e5).toISOString()}}));
  const kindOf = key => kinds[Number(key.slice(1))], signal = {on: true};
  const filesOf = key => (kindOf(key) === 'bare' ? [] : [{...STORED_CHILD[0], key: `PDF${key}`, data: {...STORED_CHILD[0].data, key: `PDF${key}`, parentItem: key}}]);
  const zotero = fakeServer({items: papers.flatMap(paper => [paper, ...filesOf(paper.key)]), signal, children: filesOf});
  const road = {signal, near: false, asked: [], waits: [], come() { road.near = true; for (const go of road.waits.splice(0)) go(); }};
  const server = {sent: zotero.sent, fetchImpl: async (input, init = {}) => {
    const url = String(typeof input === 'string' ? input : input.url), [, key] = /\/items\/PDF(R\d+)\/fulltext/.exec(url) || [];
    if (cloud && /dropboxapi\.com/.test(url)) return cloud.handle(url, init);
    if (!key || !signal.on) return zotero.fetchImpl(input, init);
    road.asked.push(key);
    if (kindOf(key) === 'unread') return lost();
    if (kindOf(key) === 'stamped') return new Response(JSON.stringify({content: Array(9).fill('Downloaded from https://example.org by guest on 1 January 2020').join('\n\f')}));
    if (kindOf(key) === 'far' && !road.near) {
      if (how === 'dies') throw new TypeError('Load failed');
      if (how === 'refused') return new Response('', {status: 403});
      await new Promise(go => road.waits.push(go));
    }
    return new Response(JSON.stringify({content: `Introduction\n\nThe words of ${key} begin here, and there are some of them.\n\nResults\n\nWhat came of ${key} is told at the end of it.`}));
  }};
  const open = await boot({server, nav, stored: {'np.user': CONNECTED['np.user'], 'np.key': CONNECTED['np.key'], ...(cloud ? CONNECTED : {}), 'np.chain': '1', 'np.drive': driving ? '1' : '0', ...stored}});
  const clock = skipping({quick: true});
  await open.settle(20);
  await take(open, 'R0', {button: '.listen-start'});
  await press(open, '#listen-play', 5);
  open.speech.start();
  await open.settle(5);
  /* To the last word of the paper that is read, and past it. */
  const ends = async () => {
    const now = on(open, 'listen-title').textContent;
    for (let i = 0; i < 20 && speaks(open) && on(open, 'listen-title').textContent === now; i++) { open.speech.step(); await open.settle(3); }
  };
  return {open, road, clock, ends, reads: () => (speaks(open) ? on(open, 'listen-title').textContent : ''), sees: () => on(open, 'listen').querySelector('.card')?.textContent || ''};
}

const onCard = open => [...open.document.querySelectorAll('#listen .card button')].map(button => button.textContent);

test('on a drive a paper with nothing to read is passed over, and how many were is said', async () => {
  for (const by of ['the end of the paper', 'a press']) {
    const {open, ends, reads} = await onTheRoad(['words', 'bare', 'unread', 'words', 'words']);
    if (by === 'a press') await press(open, '#listen-skip-paper', 10); else await ends();
    await until(open, reads, 5);
    assert.equal(reads(), 'Paper number 3', by);
    assert.equal(say(open), '읽을 본문이 없는 논문 2편을 건너뛰었습니다');
    assert.match(open.speech.queue[0].text, /^읽을 본문이 없는 논문 2편을 건너뛰었습니다\. 다음 논문\. Paper number 3\. Introduction\. The words of R3/, 'and to whoever has no eyes for it');
    // Counted anew from there.
    open.speech.start(); await open.settle(3);
    await ends();
    await until(open, reads, 5);
    assert.equal(reads(), 'Paper number 4');
    assert.match(open.speech.queue[0].text, /^다음 논문\. Paper number 4\. /);
    assert.doesNotMatch(say(open), /건너뛰/);
  }
});

test('a scan of which there is only the line on every page has nothing to read either', async () => {
  const {open, ends, reads} = await onTheRoad(['words', 'stamped', 'words']);
  await ends();
  await until(open, reads, 5);
  assert.equal(reads(), 'Paper number 2');
  assert.equal(say(open), '읽을 본문이 없는 논문 1편을 건너뛰었습니다');
  // Opened by hand, that is what is said of it, and not a screen with nothing on it.
  await putBack(open, 'listen');
  await take(open, 'R1', {button: '.listen-start'});
  assert.match(on(open, 'listen').querySelector('.card').textContent, /읽을 본문이 없습니다/);
});

test('where somebody is there, and at the end of the list, a paper with nothing to read is where it stops', async () => {
  {
    const {open, ends, sees} = await onTheRoad(['words', 'bare', 'words'], {driving: false});
    await ends();
    await until(open, sees, 5);
    await open.settle(30);
    assert.deepEqual([speaks(open), on(open, 'listen-title').textContent], [false, 'Paper number 1']);
    assert.match(sees(), /읽을 본문이 없습니다/);
    assert.doesNotMatch(sees(), /받는 대로/);
    // It can be gone on from. Opened by hand it is one paper like any other, with nothing to go on from.
    assert.deepEqual(onCard(open), ['다시 시도', '다음 논문']);
    await press(open, '#listen .card button:last-child', 10);
    await until(open, () => on(open, 'listen-title').textContent === 'Paper number 2' && speaks(open), 5);
    assert.equal(speaks(open), true);
    await putBack(open, 'listen');
    await take(open, 'R1', {button: '.listen-start'});
    assert.deepEqual(onCard(open), ['다시 시도']);
  }
  const {open, ends, sees} = await onTheRoad(['words', 'bare', 'unread']);
  await ends();
  await until(open, () => /목록이 끝났습니다/.test(say(open)), 5);
  assert.equal(say(open), '읽을 본문이 없는 논문 2편을 건너뛰고 목록이 끝났습니다');
  assert.equal(speaks(open), false);
  assert.match(sees(), /읽을 본문이 없습니다/);
  assert.deepEqual(onCard(open), ['다시 시도'], 'there is none after it');
});

test('papers with nothing to read are not passed over without end', async () => {
  for (const looked of [false, true]) {
    const {open, road, ends, sees} = await onTheRoad(['words', ...Array(14).fill('unread'), 'words']);
    if (looked) {
      open.speech.step(); await open.settle(5); open.speech.start();
      await until(open, () => road.asked.includes('R9'), 5);
      await open.settle(20);
    }
    await ends();
    await until(open, () => /이어져 멈췄습니다/.test(say(open)), 8);
    assert.equal(say(open), '읽을 본문이 없는 논문이 10편 이어져 멈췄습니다');
    assert.equal(on(open, 'listen-title').textContent, 'Paper number 10');
    await open.settle(60);
    assert.ok(!road.asked.includes('R11'), 'nor is it gone on with behind it');
    assert.equal(speaks(open), false);
    assert.match(sees(), /읽을 본문이 없습니다/);
  }
});

test('a paper whose words cannot be had for the moment is not passed over: it is read as soon as they are here, though nobody presses anything', async () => {
  for (const how of ['dies', 'late', 'refused']) for (const back of ['by itself', 'online']) for (const driving of [true, false]) {
    if (how === 'refused' && back === 'online') continue;       // that is not for want of a signal
    const lock = screenLock(), say = `${how}, ${back}, ${driving ? 'driving' : 'not driving'}`;
    const {open, road, clock, ends, reads, sees} = await onTheRoad(['words', 'far', 'words'], {how, driving, nav: lock.nav});
    await ends();
    if (how === 'late') { await open.settle(20); clock.pass(20); }
    await until(open, sees, 5);
    assert.match(sees(), /받는 대로 이어서 읽습니다/, say);
    assert.deepEqual([speaks(open), on(open, 'listen-title').textContent], [false, 'Paper number 1'], say);
    assert.equal(lock.out.size, driving ? 1 : 0, `${say}: a phone asleep asks nothing`);
    // Asked again and again without an answer, it is still that one.
    clock.pass(5);
    await until(open, sees, 5);
    await open.settle(10);
    assert.equal(on(open, 'listen-title').textContent, 'Paper number 1', say);
    if (how === 'late') { road.near = true; } else road.come();
    if (back === 'online') open.window.dispatchEvent(new open.window.Event('online'));
    else clock.pass(20);
    await until(open, reads, 5);
    assert.equal(reads(), 'Paper number 1', say);
    assert.match(open.speech.queue[0].text, /^다음 논문\. Paper number 1\. /, say);
  }
});

test('the time to sleep, and leaving, end a drive that is waiting for its next paper', async () => {
  for (const what of ['asleep', 'left', 'another by hand', 'another on top of it']) {
    const {open, road, clock, ends, reads, sees} = await onTheRoad(['words', 'far', 'words']);
    if (what === 'asleep' || what === 'another on top of it') await sleepFor(open, '10');
    await ends();
    await until(open, sees, 5);
    if (what === 'asleep') { clock.pass(600); await open.settle(5); assert.match(say(open), /잠들기 시간이 되어 멈췄습니다/); }
    else if (what !== 'another on top of it') await putBack(open, 'listen');
    road.come();
    const asked = road.asked.length;
    if (/^another/.test(what)) {
      await take(open, 'R2', {button: '.listen-start'});
      assert.deepEqual([on(open, 'listen-title').textContent, sleepShown(open)], ['Paper number 2', ['0']], 'and it was not for this one that the time was set');
    }
    clock.pass(300);
    open.window.dispatchEvent(new open.window.Event('online'));
    await open.settle(40);
    assert.equal(reads(), '', what);
    if (/^another/.test(what)) assert.equal(on(open, 'listen-title').textContent, 'Paper number 2', what);
    if (what === 'left') assert.equal(road.asked.length, asked, 'nor is it asked for any more');
    if (what === 'asleep') assert.ok(said(open).length, 'it is there, and not put on');
  }
});

test('what is ahead of a drive is looked at past the papers with nothing to read, so that a tunnel at the end of this one is none', async () => {
  const {open, road, ends, reads} = await onTheRoad(['words', 'bare', 'unread', 'words', 'words']);
  open.speech.step(); await open.settle(5); open.speech.start();         // the last sentence of the first has begun
  await until(open, () => road.asked.includes('R3'), 5);
  assert.ok(road.asked.includes('R3') && !road.asked.includes('R4'), 'as far as the next that can be read');
  await open.settle(20);
  road.signal.on = false;
  await ends();
  await until(open, reads, 5);
  assert.equal(reads(), 'Paper number 3');
  assert.match(say(open), /2편을 건너뛰었습니다/);
});

test('while the next paper is on its way a press does not go past it, and one that cannot be had is gone past by a press', async () => {
  {
    const {open, road, reads} = await onTheRoad(['words', 'far', 'words'], {how: 'late'});
    await press(open, '#listen-skip-paper', 3);
    await press(open, '#listen-skip-paper', 3);
    await press(open, '#listen-body', 3);
    assert.equal(on(open, 'listen-title').textContent, 'Paper number 1');
    road.come();
    await until(open, reads, 5);
    assert.equal(reads(), 'Paper number 1');
  }
  const {open, sees, reads, clock} = await onTheRoad(['words', 'far', 'words']);
  await press(open, '#listen-skip-paper', 10);
  await until(open, sees, 5);
  assert.deepEqual(onCard(open), ['다시 시도', '다음 논문']);
  await press(open, '#listen .card button:last-child', 10);
  await until(open, reads, 5);
  assert.equal(reads(), 'Paper number 2');
  clock.pass(300);
  await open.settle(20);
  assert.equal(reads(), 'Paper number 2', 'and that is where it stays');
});

test('an opening that fails by some fault of its own does not bar the way to the next press', async () => {
  const {open, reads} = await onTheRoad(['words', 'words', 'words']), {setItem} = localStorage;
  localStorage.setItem = (key, value) => { if (key === 'np.last' && value === 'R1') throw new Error('full'); return setItem(key, value); };
  await press(open, '#listen-skip-paper', 10);
  localStorage.setItem = setItem;
  await press(open, '#listen-skip-paper', 10);
  await until(open, reads, 5);
  assert.notEqual(reads(), '');
  assert.notEqual(on(open, 'listen-title').textContent, 'Paper number 0');
});

test('on a drive a paper that only the Mac has read is no paper with nothing to read', async () => {
  for (const looked of [false, true]) {
    const cloud = voicesIn({has: ['/논문 음성/Paper number 2.m4b']}), {open, road, ends} = await onTheRoad(['words', 'bare', 'unread', 'words'], {cloud});
    if (looked) {
      open.speech.step(); await open.settle(5); open.speech.start();
      await until(open, () => road.asked.includes('R2'), 5);
      await open.settle(20);
      assert.ok(!road.asked.includes('R3'), 'nor is anything beyond it had before its time');
    }
    await ends();
    await until(open, () => plays(open), 5);
    assert.deepEqual([on(open, 'listen-title').textContent, plays(open), speaks(open), voices(open)], ['Paper number 2', true, false, ['맥 음성*']], looked ? 'looked at before' : '');
    assert.match(say(open), /1편을 건너뛰었습니다/);
  }
  // Its voice is on the list and cannot be had for the moment: it is waited for as words are.
  const cloud = voicesIn({has: ['/논문 음성/Paper number 1.m4b'], wrong: /temporary_link|Paper number 1/}), {open, clock, ends, sees} = await onTheRoad(['words', 'unread', 'words'], {cloud});
  await ends();
  await until(open, sees, 5);
  assert.match(sees(), /맥 음성은 있지만 아직 받지 못했습니다.*받는 대로 이어서 읽습니다/);
  assert.deepEqual([on(open, 'listen-title').textContent, speaks(open)], ['Paper number 1', false]);
  clock.pass(5);
  await open.settle(40);
  assert.equal(on(open, 'listen-title').textContent, 'Paper number 1');
  cloud.wrong = null;
  clock.pass(20);
  await until(open, () => plays(open), 5);
  assert.deepEqual([on(open, 'listen-title').textContent, plays(open), speaks(open)], ['Paper number 1', true, false]);
});

const sleepFor = async (open, value) => {
  const sleep = on(open, 'listen-sleep');
  Object.defineProperty(sleep, 'value', {value, configurable: true});
  for (const option of sleep.querySelectorAll('option')) option.selected = option.value === value;
  sleep.dispatchEvent(new open.window.Event('change'));
  await open.settle(5);
};
const sleepShown = open => [...on(open, 'listen-sleep').querySelectorAll('option')].filter(option => option.selected).map(option => option.value);

test('the time to sleep goes with the listener from one paper to the next, and is over when it has come', async () => {
  for (const when of ['on the next paper', 'on the way to it']) {
    const {open, road, clock, ends, reads} = await onTheRoad(['words', when === 'on the way to it' ? 'far' : 'words', 'words'], {how: 'late', driving: false});
    await sleepFor(open, '20');
    await ends();
    if (when === 'on the next paper') {
      await until(open, reads, 5);
      assert.equal(reads(), 'Paper number 1');
      open.speech.start(); await open.settle(3);
      assert.match(on(open, 'listen-left').textContent, /^잠들기 \d+분$/);
      assert.deepEqual(sleepShown(open), ['20']);
    }
    clock.pass(1200);
    await open.settle(5);
    assert.match(say(open), /잠들기 시간이 되어 멈췄습니다/, when);
    if (when === 'on the way to it') { road.come(); await until(open, () => said(open).length, 5); await open.settle(10); }
    assert.equal(goingOn(open), false, when);
    assert.deepEqual(sleepShown(open), ['0'], 'and it can be set again');
    assert.doesNotMatch(on(open, 'listen-left').textContent, /잠들기/);
  }
  // Closed, it is over as well: the next paper that is put on by hand has none.
  const {open, clock} = await onTheRoad(['words', 'words']);
  await sleepFor(open, '20');
  await putBack(open, 'listen');
  await take(open, 'R1', {button: '.listen-start'});
  await press(open, '#listen-play', 5);
  clock.pass(1200);
  await open.settle(5);
  assert.deepEqual([goingOn(open), sleepShown(open)], [true, ['0']]);
});

test('“to the end of this part” is not read past at the end of a paper either', async () => {
  const {open, ends} = await onTheRoad(['words', 'words'], {driving: false});
  open.speech.step(); await open.settle(5); open.speech.start(); await open.settle(5);
  assert.equal(readAt(open), 'What came of R0 is told at the end of it.');
  await sleepFor(open, 'section');
  assert.match(say(open), /Results이\(가\) 끝나면 멈춥니다/);
  await ends();
  await open.settle(30);
  assert.deepEqual([speaks(open), on(open, 'listen-title').textContent, sleepShown(open)], [false, 'Paper number 0', ['0']]);
  assert.equal(say(open), '구간이 끝나 멈췄습니다');
  // Gone on to the next by hand, it is the part that is read there.
  const next = await onTheRoad(['words', 'words'], {driving: true});
  await sleepFor(next.open, 'section');
  await press(next.open, '#listen-skip-paper', 10);
  await until(next.open, next.reads, 5);
  next.open.speech.start(); await next.open.settle(5);
  assert.equal(next.reads(), 'Paper number 1');
  assert.deepEqual([on(next.open, 'listen-left').textContent, sleepShown(next.open)], ['Introduction까지', ['section']]);
  next.open.speech.finish(); next.open.speech.start(); await next.open.settle(5);
  assert.equal(goingOn(next.open), false);
  assert.equal(say(next.open), '구간이 끝나 멈췄습니다');
});

const MB = 1024 * 1024;
/* A voice of so many megabytes in the cloud, handed over one at a time as the phone takes them: its first megabyte is all ones, the next all
   twos. `most` is how much of it the phone has had in its hands at once, given to it and not put away. After so many it `stops`: it dies, or
   hangs until it may go on (`go`). */
function bigVoice(size, idb, options = {}) {
  const inner = bakedDropbox({marks: LONG_MARKS, ...options}), here = () => piecesOf(idb).reduce((sum, row) => sum + row.bytes.byteLength, 0);
  const big = {paths: inner.paths, most: 0, asked: 0, handed: 0, stops: Infinity, how: 'dies', go: () => {}, handle: async (url, init = {}) => {
    const arg = init.headers && init.headers['Dropbox-API-Arg'];
    if (!arg || JSON.parse(arg).path !== VOICE) return inner.handle(url, init);
    let given = 0;
    big.asked++;
    const before = here();
    return new Response(new ReadableStream({pull: async to => {
      big.most = Math.max(big.most, given * MB - (here() - before));
      if (given === big.stops && big.how === 'dies') { to.error(new TypeError('Load failed')); return; }
      if (given === big.stops) await new Promise(go => { big.go = go; });
      if (given === size) to.close(); else { big.handed++; to.enqueue(new Uint8Array(MB).fill(++given)); }
    }}, {highWaterMark: 0}));
  }};
  return big;
}
const piecesOf = idb => [...(idb._stores.get('files') || new Map()).values()].filter(row => row.bytes && row.key.startsWith(VOICE));
const isKept = (idb, key = VOICE) => idb._stores.get('file_meta').has(key);
/* That voice listened to for so long that it is put away. */
async function longVoice(size, {idb = fakeIndexedDB(), seconds = 61, links = true, ...how} = {}) {
  const big = Object.assign(bigVoice(size, idb, {links}), how), server = train({hung: HUNG.slice(0, 1), dropbox: big});
  const open = await boot({server, stored: CONNECTED, idb});
  await open.settle(20);
  await press(open, '#list .row[data-key="AAA"]', 20);
  await press(open, '#detail .listen-start', 40);
  if (!links) await until(open, () => voices(open).length, 8);
  await press(open, '#listen-play', 10);
  const audio = open.audios.at(-1);
  audio.to(41); audio.to(seconds);
  return {open, idb, big, server, audio};
}
/* What the audio element was given to play, down to the first byte of every megabyte. */
const watchBlobs = () => { const made = []; URL.createObjectURL = blob => { made.push(blob); return 'blob:baked'; }; return made; };
const flat = part => (part.parts ? part.parts.flatMap(flat) : [new Uint8Array(part.buffer || part)]);
const inside = blob => { const bytes = flat(blob); return [bytes.reduce((sum, one) => sum + one.byteLength, 0) / MB, bytes.flatMap(one => [...one].filter((_, i) => i % MB === 0))]; };
const upTo = n => Array.from({length: n}, (_, i) => i + 1);

test('a long voice is put away as it comes, and no more than a piece of it is ever in hand', async () => {
  const {open, idb, big, server} = await longVoice(11);
  await until(open, () => isKept(idb), 10);
  assert.ok(isKept(idb));
  assert.ok(big.most <= 4 * MB, `${big.most / MB} MB at once`);
  assert.ok(piecesOf(idb).every(row => row.bytes.byteLength <= 4 * MB));
  assert.equal(idb._stores.get('file_meta').get(VOICE).size, 11 * MB, 'it takes the room that it takes');
  // It is the whole voice, from its beginning to its end, with no signal.
  server.signal.on = false;
  const next = await again(open, server), made = watchBlobs();
  await press(next, '#detail .listen-start', 30);
  assert.deepEqual(voices(next), ['맥 음성*', '폰 음성']);
  await press(next, '#listen-play', 10);
  assert.equal(next.audios.at(-1).src, 'blob:baked');
  assert.equal(next.audios.at(-1).paused, false);
  assert.deepEqual(inside(made.at(-1)), [11, upTo(11)]);
});

test('a voice that comes no further than half way is not taken for one, and leaves nothing behind it', async () => {
  const whole = async (open, idb, big) => {
    big.stops = Infinity;
    open.audios.at(-1).to(41); open.audios.at(-1).to(61);
    await until(open, () => isKept(idb), 10);
    assert.deepEqual([isKept(idb), piecesOf(idb).reduce((sum, row) => sum + row.bytes.byteLength, 0) / MB], [true, 11], 'and that is all there is of it');
  };
  // The signal dies on the way.
  {
    const {open, idb, big, server, audio} = await longVoice(11, {stops: 9});
    await until(open, () => big.asked && !piecesOf(idb).length, 10);
    await open.settle(20);
    assert.deepEqual([isKept(idb), piecesOf(idb).length, audio.paused], [false, 0, false], 'the voice is played on as it was');
    const next = await again(open, server);
    await press(next, '#detail .listen-start', 40);
    await press(next, '#listen-play', 10);
    assert.match(next.audios.at(-1).src, /^https:/);
    await whole(next, idb, big);
  }
  // The app is closed on it.
  {
    const {open, idb, big, server} = await longVoice(11, {stops: 9, how: 'hangs'});
    await until(open, () => piecesOf(idb).length === 2, 10);
    const next = await again(open, server);
    await press(next, '#detail .listen-start', 40);
    assert.deepEqual([voices(next), isKept(idb)], [['맥 음성*', '폰 음성'], false]);
    await press(next, '#listen-play', 10);
    await whole(next, idb, big);
  }
});

test('a voice that hangs on its way is given up after a while, and brought here the next time', async () => {
  const {open, idb, big} = await longVoice(11, {stops: 6, how: 'hangs', seconds: 45}), every = globalThis.setInterval;
  // What is looked at every ten seconds is looked at a hundred times as often.
  globalThis.setInterval = (fn, ms) => every(fn, ms >= 10_000 ? ms / 100 : ms);
  const hear = () => { open.audios.at(-1).to(41); open.audios.at(-1).to(61); };
  hear();
  await until(open, () => piecesOf(idb).length, 5);
  assert.equal(piecesOf(idb).length, 1);
  await until(open, () => !piecesOf(idb).length, 5);
  assert.deepEqual([piecesOf(idb).length, isKept(idb), open.audios.at(-1).paused], [0, false, false], 'half of it takes no room, and it is played on');
  big.stops = Infinity;
  const old = big.go;
  await putBack(open, 'listen');
  await take(open, 'AAA', {button: '.listen-start', rounds: 40});
  await press(open, '#listen-play', 10);
  hear();
  old();                                       // the one that was given up comes to life again: it is wanted no more
  await until(open, () => isKept(idb), 5);
  await open.settle(20);
  assert.deepEqual([isKept(idb), piecesOf(idb).reduce((sum, row) => sum + row.bytes.byteLength, 0) / MB, big.asked], [true, 11, 2]);
  assert.equal(big.handed, 6 + 1 + 11);
});

test('a phone that has no more room does not keep half a voice, and plays it on', async () => {
  const {open, idb, big, audio} = await longVoice(11, {stops: 6, how: 'hangs'});
  await until(open, () => piecesOf(idb).length === 1, 10);
  idb.full = true;
  big.go();
  await until(open, () => !piecesOf(idb).length, 10);
  await open.settle(10);
  assert.deepEqual([isKept(idb), piecesOf(idb).length, audio.paused, big.asked], [false, 0, false, 1]);
});

test('a voice whose beginning is cleared away while the rest of it comes in is not said to be here', async () => {
  const {open, idb, big, audio} = await longVoice(11, {stops: 6, how: 'hangs'});
  await until(open, () => piecesOf(idb).length === 1, 10);
  for (const name of ['files', 'file_meta']) idb._stores.get(name).clear();
  big.go();
  await until(open, () => big.handed === 11, 10);
  await open.settle(20);
  assert.deepEqual([isKept(idb), piecesOf(idb).length, audio.paused], [false, 0, false]);
});

test('a voice that is put away is asked for once, however often its paper is opened meanwhile', async () => {
  const {open, idb, big} = await longVoice(11, {stops: 6, how: 'hangs'});
  await until(open, () => piecesOf(idb).length === 1, 10);
  await putBack(open, 'listen');
  await take(open, 'AAA', {button: '.listen-start', rounds: 40});
  await press(open, '#listen-play', 10);
  open.audios.at(-1).to(41); open.audios.at(-1).to(61);
  await open.settle(30);
  assert.equal(big.asked, 1);
});

test('when room has to be made a long voice goes as a whole, and when a part of it is gone it is not here', async () => {
  const {open, idb, server} = await longVoice(11), store = name => idb._stores.get(name);
  await until(open, () => isKept(idb), 10);
  {
    const held = [new Map(store('files')), new Map(store('file_meta'))];
    store('file_meta').set(VOICE, {...store('file_meta').get(VOICE), at: 1});
    store('files').set('OLDPDF', {key: 'OLDPDF', bytes: new Uint8Array(8), size: 245 * MB, at: 5});
    store('file_meta').set('OLDPDF', {key: 'OLDPDF', size: 245 * MB, at: 5});
    await putBack(open, 'listen');
    await take(open, 'AAA', {rounds: 40});
    assert.deepEqual(keptFiles(open), ['OLDPDF', 'PDF1']);
    ['files', 'file_meta'].forEach((name, i) => { store(name).clear(); for (const [key, row] of held[i]) store(name).set(key, row); });
  }
  store('files').delete(piecesOf(idb).at(-1).key);
  const next = await again(open, server);
  await press(next, '#detail .listen-start', 40);
  await press(next, '#listen-play', 10);
  assert.match(next.audios.at(-1).src, /^https:/, 'it comes over the air again');
  next.audios.at(-1).to(41); next.audios.at(-1).to(61);
  await until(next, () => isKept(idb) && piecesOf(idb).length === 3, 10);
  assert.equal(piecesOf(idb).reduce((sum, row) => sum + row.bytes.byteLength, 0), 11 * MB, 'and is put away again');
});

test('a cloud that gives no address to play from is not held in hand whole either', async () => {
  const idb = fakeIndexedDB(), {open, big} = await longVoice(11, {idb, links: false}), made = watchBlobs();
  assert.deepEqual(voices(open), ['맥 음성*', '폰 음성']);
  assert.ok(big.most <= 4 * MB, `${big.most / MB} MB at once`);
  assert.equal(open.audios.at(-1).paused, false);
  assert.ok(isKept(idb));
  void made;
  // With no room here for it, it is still played.
  const full = fakeIndexedDB(), next = await boot({server: train({hung: HUNG.slice(0, 1), dropbox: bigVoice(11, full, {links: false})}), stored: CONNECTED, idb: full});
  await next.settle(20);
  await press(next, '#list .row[data-key="AAA"]', 20);
  full.full = true;
  await press(next, '#detail .listen-start', 40);
  await until(next, () => voices(next).length, 8);
  await press(next, '#listen-play', 10);
  assert.deepEqual([voices(next), next.audios.at(-1).paused, isKept(full)], [['맥 음성*', '폰 음성'], false, false]);
});

/* ---- a paper opens where it was left, and what is drawn in it meanwhile moves nothing ---- */
/* Ten pages of a made-up paper: a paragraph to a page, two pages that are a figure and no words, spoken of on the page before the last one,
   and no two lines alike. */
const ATLAS = (() => {
  const bag = 'cells carried small operon outlived every phage given assay while others lost within hour nobody could say what growing slowly under light warm water glass plate colony river stone early winter table paper signal letter window garden silver copper simple narrow quiet distant common between around before during without against toward'.split(' ');
  let seed = 11;
  const word = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return bag[Math.floor(seed / 65536) % bag.length]; };
  const some = n => Array.from({length: n}, word).join(' ');
  const prose = (n, seen = '') => Array.from({length: 18}, (_, i) => `${i % 3 === 0 ? 'On' : 'and'} leaf ${'abcdefghij'[n - 1]}${'klmnopqrstuvwxyzab'[i]} ${some(7)}${i % 3 === 2 ? (i === 8 && seen ? ` (${seen}).` : '.') : ''}`);
  return [['Introduction', ...prose(1)], prose(2, 'Figure 1'), ['Figure 1. A plain legend of the first picture.'], prose(4, 'Figure 2'), prose(5), prose(6),
    ['Figure 2. A plain legend of the second picture.'], ['Results', ...prose(8)], prose(9), ['Discussion', ...prose(10)]];
})();
/* The article as a phone lays it out: 44 letters to a line of 28 px, a figure as high as its picture, and a window of 600. What changes its
   height over the top edge pushes what is under it, as in Safari: nobody holds the line still but the app. A page of the PDF is 800. */
function typeset(open, {wide = 44} = {}) {
  const host = on(open, 'paper-article'), sheet = on(open, 'paper-view'), size = {wide}, make = open.document.createElement.bind(open.document), inked = new Map(), gliding = new Map();
  const away = node => { for (let up = node; up && up !== host; up = up.parentElement) if (up.hidden) return true; return host.hidden || on(open, 'paper').hidden || on(open, 'paper-stage').hidden; };
  const shape = node => { const [w, h] = String((node && node.style.aspectRatio) || '').split('/').map(Number); return node ? 350 * (w > 0 && h > 0 ? h / w : 0.5) : 0; };
  const tall = node => (away(node) ? 0 : node.classList.contains('art-p') ? Math.ceil(node.textContent.length / size.wide) * 28 : node.classList.contains('art-fig') ? 90 + shape(node.querySelector('canvas')) : 40);
  const lay = () => { const at = new Map(); let y = 20; for (const node of host.querySelectorAll('.art-head, .art-abs-label, .art-sec-head, .art-p, .art-fig')) { const high = tall(node); at.set(node, [y, y + high]); y += high ? high + 15 : 0; } return {at, end: y + 100}; };
  const scrolling = (node, most) => {
    let top = 0, told = false;
    const held = () => (top = Math.max(0, Math.min(top, most())));
    const go = to => {
      const was = held();
      top = to;
      if (held() === was || told) return;
      told = true;
      setTimeout(() => { told = false; node.dispatchEvent(new open.window.Event('scroll')); }, 0);
    };
    /* Smoothly: to where it stood when it was asked for, a step at a time, and given up as soon as the page is put somewhere else. */
    let glide = 0;
    gliding.set(node, to => { const mine = ++glide, from = held(); for (let i = 1; i <= 6; i++) setTimeout(() => { if (mine === glide) go(from + (to - from) * i / 6); }, i * 12); });
    return {configurable: true, get: () => (node.hidden ? 0 : held()), set(value) { glide++; go(Number(value) || 0); }};
  };
  const box = node => {
    if (away(node)) return {left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0};
    const {at} = lay(), parts = at.has(node) ? [at.get(node)] : [...at].filter(([part]) => node.contains(part)).map(([, part]) => part).filter(([a, b]) => b > a);
    if (!parts.length) return {left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0};
    const from = 100 - host.scrollTop, top = from + Math.min(...parts.map(p => p[0])), bottom = from + Math.max(...parts.map(p => p[1]));
    return {left: 20, right: 370, top, bottom, width: 350, height: bottom - top};
  };
  const pages = () => [...sheet.querySelectorAll('.pdf-page')];
  open.document.createElement = (tag, ...rest) => {
    const node = make(tag, ...rest);
    node.getBoundingClientRect = () => (host.contains(node) ? box(node) : {left: 0, right: 390, top: 0, bottom: 800, width: 390, height: 800});
    node.scrollIntoView = ({behavior} = {}) => {
      const pane = [host, sheet].find(one => one.contains(node));
      if (!pane) return;
      const to = pane === host ? host.scrollTop + box(node).top - 100 : node.offsetTop;
      if (behavior === 'smooth') gliding.get(pane)(to); else pane.scrollTop = to;
    };
    Object.defineProperty(node, 'offsetTop', {configurable: true, get: () => Math.max(0, pages().indexOf(node)) * 800});
    // Of every page that is drawn the upper two fifths have ink on them, which is what a figure is cut down to.
    if (tag === 'canvas') node.getContext = () => ({drawImage() {}, clearRect() {}, fillRect() {}, getImageData: (x, y, w, h) => {
      if (!inked.has(`${w} ${h}`)) inked.set(`${w} ${h}`, new Uint8ClampedArray(w * h * 4).fill(255).fill(0, w * 4 * 12, w * 4 * Math.floor(h * 0.4)).map((v, i) => (i % 4 === 3 ? 255 : v)));
      return {data: inked.get(`${w} ${h}`)};
    }});
    return node;
  };
  Object.defineProperties(host, {getBoundingClientRect: {configurable: true, value: () => ({left: 0, right: 390, top: 100, bottom: 700, width: 390, height: 600})},
    clientHeight: {configurable: true, get: () => (host.hidden ? 0 : 600)}, scrollHeight: {configurable: true, get: () => lay().end}, scrollTop: scrolling(host, () => lay().end - 600)});
  Object.defineProperties(sheet, {clientHeight: {configurable: true, get: () => (sheet.hidden ? 0 : 600)}, clientWidth: {configurable: true, get: () => (sheet.hidden ? 0 : 390)}, scrollTop: scrolling(sheet, () => pages().length * 800 - 600)});
  const edge = () => [...host.querySelectorAll('.art-p')].find(p => box(p).bottom > 101);
  return {
    size, host, sheet, box,
    // What is at the top of the window: which paragraph, and how far under or over the edge it begins.
    line: () => { const p = edge(); return p ? [p.textContent.slice(0, 14), Math.round(box(p).top - 100)] : null; },
    // And the words there, in whatever other paragraphs or letters they stand now.
    words: () => { const p = edge(), r = box(p); return p.textContent.slice(Math.floor(p.textContent.length * Math.max(0, 100 - r.top) / r.height)).slice(0, 26); },
    to: share => { host.scrollTop = Math.round((lay().end - 600) * share); },
    by: px => { host.scrollTop += px; },
    figures: () => [...host.querySelectorAll('.art-fig-canvas')], drawn: () => host.querySelectorAll('.art-fig-ready').length
  };
}
/* The library with that paper in it, its words read out of the PDF once `reads` lets them be and its figures drawn once `draws` does. The words
   Zotero has of it are broken into other paragraphs; without the `legends` there are no figures in them either. */
async function atlas({mode = 'read', reads, draws, slow, legends = true, stored = {}, answer = () => null, ...more} = {}) {
  const leaves = {...LEAVES, PDFA: ATLAS};
  const both = await shelf({mode, reads, draws, slow, leaves, stored: {'np.said': 'raw', ...stored}, ...more,
    answer: (url, init) => answer(url, init) || (/\/items\/PDFA\/fulltext/.test(url) ? new Response(JSON.stringify({content: ATLAS.map(lines => (legends || !/^Figure/.test(lines[0]) ? lines.join('\n') : '')).join('\f')})) : null)});
  return {...both, art: typeset(both.open), kept: () => JSON.parse(both.open.storage.get('np.art.at.AAA') || 'null'), page: () => both.open.storage.get('np.page.AAA')};
}
const settled = async (open, art, figures = 2) => { await until(open, () => art.drawn() >= figures, 8); await moment(420); await open.settle(6); };
const opened = async (open, art) => { await take(open, 'AAA', {rounds: 12}); await settled(open, art); };
/* Moved, and at rest for as long as it takes to be written down. */
async function rested(open, art, move) {
  move();
  await open.settle(8);
  const share = () => art.host.scrollTop / (art.host.scrollHeight - 600);
  await until(open, () => Math.abs(Number(open.storage.get('np.art.scroll.AAA')) - share()) < 0.0001, 4);
  await open.settle(2);
}
const inTheMiddle = async (open, art) => { await rested(open, art, () => art.to(0.62)); await rested(open, art, () => art.by(33)); };

test('a paper with figures opens at the very line it was left at, however often it is opened', async () => {
  // Its words are on the phone, and they are on the screen before the PDF has given up its own and its figures; or they are not.
  for (const late of [60, 0]) {
    const {open, art, page} = await atlas({reads: () => moment(late)});
    await opened(open, art);
    assert.equal(art.figures().length, 2, 'there are figures in it, or this shows nothing');
    await inTheMiddle(open, art);
    const line = art.line(), on = page();
    assert.ok(line[1] < -40, `in the middle of a paragraph: ${line}`);
    for (const time of [1, 2, 3]) {
      await putBack(open);
      await opened(open, art);
      assert.deepEqual([art.line(), page()], [line, on], `opened again ${time}, late ${late}`);
    }
  }
});

/* How many letters of the paper there are between two places in it, however it is broken into lines and paragraphs. */
const PRINT = ATLAS.flat().join('').replace(/[^a-z]/gi, '');
const lettersApart = (one, other) => Math.abs(PRINT.indexOf(one.replace(/[^a-z]/gi, '').slice(0, 14)) - PRINT.indexOf(other.replace(/[^a-z]/gi, '').slice(0, 14)));

test('the words come first and the figures after them: the reader stays at the line they are at, moved or not', async () => {
  for (const moved of [false, true]) {
    let go = null, held = null;
    const {open, art} = await atlas({reads: () => held, legends: false});
    await opened(open, art);
    await inTheMiddle(open, art);
    const words = art.words(), blocks = art.host.querySelectorAll('.art-p').length;
    await putBack(open);
    held = new Promise(so => { go = so; });
    await take(open, 'AAA', {rounds: 12});
    await until(open, () => art.host.querySelector('.art-p'), 8); await moment(420);
    assert.equal(art.figures().length, 0, 'its words alone');
    assert.notEqual(art.host.querySelectorAll('.art-p').length, blocks, 'and broken into other paragraphs');
    assert.ok(lettersApart(art.words(), words) <= 44, `there already: ${art.words()} / ${words}`);
    if (moved) await rested(open, art, () => art.by(-900));
    const now = art.words();
    held = null; go();
    await settled(open, art);
    assert.equal(art.figures().length, 2);
    assert.ok(lettersApart(art.words(), now) <= 44, `${moved ? 'moved' : 'not moved'}: ${art.words()} / ${now}`);
    if (!moved) assert.equal(art.words(), words, 'and to the letter, as nobody has moved');
  }
});

test('a figure that is drawn above the reader moves nothing under their eyes', async () => {
  let draw = null;
  const {open, art} = await atlas({draws: () => new Promise(so => { const was = draw; draw = () => { was?.(); so(); }; })});
  await take(open, 'AAA', {rounds: 12});
  await until(open, () => art.figures().length === 2 && draw, 8);
  await rested(open, art, () => art.to(0.7));
  const line = art.line(), high = art.host.scrollHeight;
  await until(open, () => { draw(); return art.drawn() === 2; }, 8); await moment(420);
  assert.ok(art.host.scrollHeight < high - 200, 'they were cut down to what is on them');
  assert.deepEqual(art.line(), line);
});
/* The article turned to the PDF and back, by the two buttons over it. */
const turnTo = async (open, mode) => { open.document.querySelectorAll('#paper-mode button')[mode === 'pdf' ? 1 : 0].dispatchEvent(new open.window.Event('click', {bubbles: true})); await open.settle(12); };
/* The paper open and its reader somewhere in the middle of it, at rest. */
async function midway(options) {
  const all = await atlas(options), {open, art} = all;
  await opened(open, art);
  await inTheMiddle(open, art);
  return {...all, line: art.line(), words: art.words()};
}

test('a paper closed while it is still opening is left where it was', async () => {
  let held = null;
  const {open, art, line, page, kept} = await midway({reads: () => held}), on = page(), was = kept();
  assert.ok(Number(on) > 1 && was.words.length === 60, `${on} ${JSON.stringify(was)}`);
  await putBack(open);
  held = new Promise(() => {});        // the PDF is open on its first page, and its words are not out of it yet
  for (const rounds of [1, 6, 40]) {
    await take(open, 'AAA', {rounds});
    await putBack(open);
    assert.deepEqual([page(), kept()], [on, was], `closed after ${rounds}`);
  }
  held = null;
  await opened(open, art);
  assert.deepEqual(art.line(), line);
});

test('from the article to the PDF and back is the same line, and a page the PDF was turned to is where that page begins', async () => {
  const {open, art, line, page} = await midway(), on = page();
  for (const time of [1, 2]) {
    await turnTo(open, 'pdf');
    assert.equal(page(), on, 'the PDF is on the page of the article');
    await turnTo(open, 'read'); await settled(open, art);
    assert.deepEqual([art.line(), page()], [line, on], `back ${time}`);
  }
  // Looked up in the PDF from its card, a figure of another page: that is no page anybody turned to.
  art.host.querySelectorAll('.art-fig')[1].querySelectorAll('.pill')[2].dispatchEvent(new open.window.Event('click'));
  await open.settle(12);
  assert.deepEqual([on !== '7', page(), art.host.hidden], [true, '7', true]);
  await turnTo(open, 'read'); await settled(open, art);
  assert.deepEqual(art.line(), line);
  // Turned on to the fifth: there, and not at the figure of the seventh that stands over it in the text.
  for (const [n, first] of [[5, 'On leaf ek'], [1, 'On leaf ak'], [9, 'On leaf ik']]) {
    await turnTo(open, 'pdf');
    art.sheet.scrollTop = (n - 1) * 800;
    await open.settle(12);
    assert.equal(page(), String(n));
    await turnTo(open, 'read'); await settled(open, art);
    assert.equal(art.line()[0].slice(0, 10), first, `page ${n}`);
    assert.ok(art.line()[1] >= 0 && art.line()[1] < 130, `at the beginning of it: ${art.line()}`);
  }
});

test('opened at a page, a paper is at the beginning of it and stays there while its figures are drawn', async () => {
  const marks = [...SHELVED, {key: 'MARKFIVE', version: 5, data: {...MARKED[2].data, key: 'MARKFIVE', parentItem: 'PDFA', annotationText: 'on the fifth', annotationSortIndex: '00004|000100|00050',
    annotationPosition: JSON.stringify({pageIndex: 4, rects: [[60, 100, 300, 140]]})}}];
  const {open, art, page} = await atlas({reads: () => moment(60), zotero: fakeServer({items: [...ITEMS, ...marks], children: under(marks)})});
  await press(open, '#list .row[data-key="AAA"]', 20);
  const row = [...open.document.querySelectorAll('#detail .mark-row')].find(line => /on the fifth/.test(line.textContent));
  row.dispatchEvent(new open.window.Event('click'));
  await settled(open, art);
  assert.deepEqual([art.line()[0].slice(0, 10), art.line()[1]], ['On leaf ek', 0]);
  assert.equal(page(), '5');
});

test('what the versions before this one wrote down is where the paper opens; and what was read last, whoever wrote it', async () => {
  // Their page and how far down the article was, which belong together.
  const first = await midway(), {line} = first, held = ['np.page.AAA', 'np.of.AAA', 'np.art.scroll.AAA'].map(key => [key, first.open.storage.get(key)]);
  assert.equal(Number(first.open.storage.get('np.art.scroll.AAA')), first.kept().pct, 'and they find what they know in what this one writes');
  const theirs = await atlas({reads: () => moment(60), stored: Object.fromEntries(held)});
  await opened(theirs.open, theirs.art);
  assert.equal(theirs.art.line()[0], line[0]);
  assert.ok(Math.abs(theirs.art.line()[1] - line[1]) <= 2, `${theirs.art.line()} / ${line}`);
  // A page that does not go with them was read in the PDF since: with the words of this version there as well, or without.
  for (const more of [{}, {'np.art.at.AAA': first.open.storage.get('np.art.at.AAA')}]) {
    const later = await atlas({reads: () => moment(60), stored: {...Object.fromEntries(held), ...more, 'np.page.AAA': '9'}});
    await opened(later.open, later.art);
    assert.deepEqual([later.art.line()[0].slice(0, 10), later.art.line()[1], later.page()], ['On leaf ik', 0, '9']);
  }
  // An older version that read on in the same page and wrote only its own.
  const on = {...Object.fromEntries(held), 'np.art.at.AAA': first.open.storage.get('np.art.at.AAA'), 'np.art.scroll.AAA': (Number(first.open.storage.get('np.art.scroll.AAA')) + 0.02).toFixed(4)};
  const since = await atlas({stored: on});
  await opened(since.open, since.art);
  assert.equal(since.page(), first.page());
  assert.ok(since.art.line()[1] < line[1] - 40, `${since.art.line()} / ${line}`);
});

test('in letters of another size it opens at the same words', async () => {
  const {open, art, words} = await midway();
  await putBack(open);
  art.size.wide = 31;
  await opened(open, art);
  assert.ok(lettersApart(art.words(), words) <= 31, `${art.words()} / ${words}`);
});

/* What is put off for a moment (a third of a second and more) does not come until the test lets it: a slow machine is no slow reader. */
async function atOnce(run) {
  const after = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...rest) => after(ms >= 300 && ms <= 1000 ? () => {} : fn, ms, ...rest);
  try { return await run(); } finally { globalThis.setTimeout = after; }
}
test('left a moment after it was moved, or gone from the screen with the app, the paper is where it was moved to', async () => {
  const {open, art, kept, page} = await midway(), on = page();
  await atOnce(async () => { art.by(40); await open.settle(8); });
  const moved = art.line();
  assert.equal(page(), on, 'on the same page, so that nothing is written of it yet');
  await putBack(open);
  // Another paper meanwhile: what was put by is the one's own.
  await take(open, 'BBB', {rounds: 40});
  assert.equal(open.storage.get('np.art.at.BBB'), undefined);
  await putBack(open);
  await opened(open, art);
  assert.deepEqual(art.line(), moved, 'closed at once');
  await rested(open, art, () => art.by(-20));
  const before = kept();
  await atOnce(async () => { art.by(-20); await open.settle(8); });
  const again = art.line();
  assert.deepEqual(kept(), before, 'nothing is written while it may be moving on');
  Object.defineProperty(open.document, 'visibilityState', {configurable: true, value: 'hidden'});
  open.document.dispatchEvent(new open.window.Event('visibilitychange'));
  assert.notDeepEqual(kept(), before, 'written as it goes');
  const stored = Object.fromEntries(open.storage);
  // And on to another page, where the phone stops dead: the page is written at once, and it is not written alone.
  await atOnce(async () => { art.by(700); await open.settle(8); });
  const far = art.line(), dead = Object.fromEntries(open.storage);
  assert.notEqual(page(), on);
  for (const [held, line, why] of [[stored, again, 'the app closed on it'], [dead, far, 'and stopped dead']]) {
    const next = await atlas({stored: held});
    await opened(next.open, next.art);
    assert.deepEqual(next.art.line(), line, why);
  }
});

test('a figure drawn over the reader waits while the page is moving, and a way they are being taken is not cut short', async () => {
  let draw = null;
  const {open, art} = await atlas({draws: () => new Promise(so => { const was = draw; draw = () => { was?.(); so(); }; })});
  await take(open, 'AAA', {rounds: 12});
  await until(open, () => art.figures().length === 2 && draw, 8);
  await rested(open, art, () => art.to(0.55));
  // Moving all the time: figures are drawn, and nothing over the reader is another height for it.
  const high = art.host.scrollHeight, clock = Date.now, at = clock();
  Date.now = () => at;                   // from one move to the next is no time at all, however slow the machine
  try {
    for (let i = 0; i < 10; i++) { art.by(2); await open.settle(1); }
    await until(open, () => { art.by(2); draw(); return art.drawn() === 2; }, 8);
    for (let i = 0; i < 40; i++) { art.by(1); await open.settle(1); }
    assert.equal(art.host.scrollHeight, high, 'not under a moving page');
  } finally { Date.now = clock; }
  await open.settle(3);
  const line = art.line();
  await until(open, () => art.host.scrollHeight < high - 200, 8); await moment(420);
  assert.ok(art.host.scrollHeight < high - 200, 'when it has come to rest');
  assert.deepEqual(art.line(), line);
  // On the way to where a button takes them: they get there.
  await turnTo(open, 'pdf'); await turnTo(open, 'read');
  await until(open, () => art.figures().length === 2 && art.drawn() === 0, 8);
  const there = () => art.line()[0].startsWith('On leaf jk'), then = clock();
  Date.now = () => then;
  try {
    open.document.querySelector('#paper-strip .strip-jump[data-jump-page="10"]').dispatchEvent(new open.window.Event('click'));
    await open.settle(1);
    await until(open, () => { draw(); return art.drawn() === 2 && there(); }, 20);
  } finally { Date.now = clock; }
  await moment(420);
  assert.ok(there(), art.line()[0]);
});

test('a paper with no words in its PDF opens on the page it was left on', async () => {
  const {open, art, page} = await atlas({answer: url => (/\/fulltext/.test(url) ? new Response('not found', {status: 404}) : null),
    stored: {'np.page.AAA': '4'}, leaves: {...LEAVES, PDFA: Array.from({length: 6}, () => [])}});
  await take(open, 'AAA', {rounds: 60});
  await until(open, () => art.host.hidden && !art.sheet.hidden, 8); await open.settle(12);
  assert.deepEqual([art.host.hidden, page(), art.sheet.scrollTop], [true, '4', 2400]);
});

test('its words read on while the file would not come: the PDF opens where they have been read to', async () => {
  const off = {on: false};
  const {open, art, page} = await atlas({legends: false, answer: url => { if (off.on && /\/items\/PDFA\/file/.test(url)) throw new TypeError('Failed to fetch'); return null; }});
  off.on = true;
  await take(open, 'AAA', {rounds: 12});
  await until(open, () => open.document.querySelector('#paper-msg [data-open-article]'), 30);
  open.document.querySelector('#paper-msg [data-open-article]').dispatchEvent(new open.window.Event('click'));
  await open.settle(12);
  await rested(open, art, () => art.to(0.7));
  const on = page(), words = art.words();
  assert.ok(Number(on) > 4, on);
  off.on = false;
  await turnTo(open, 'pdf');
  await until(open, () => !art.sheet.hidden && art.sheet.scrollTop > 0, 30);
  assert.deepEqual([page(), art.sheet.scrollTop], [on, (Number(on) - 1) * 800]);
  // And back in the article, now with its figures, it is the line they were at.
  await turnTo(open, 'read'); await settled(open, art);
  assert.ok(lettersApart(art.words(), words) <= 44, `${art.words()} / ${words}`);
});

test('words that came without their pages are not gone to the end of for a page they do not know', async () => {
  let held = new Promise(() => {});
  const {open, art} = await atlas({reads: () => held, stored: {'np.page.AAA': '6'},
    answer: url => (/\/items\/PDFA\/fulltext/.test(url) ? new Response(JSON.stringify({content: ATLAS.flat().filter(line => !/^Figure/.test(line)).join('\n')})) : null)});
  await take(open, 'AAA', {rounds: 12});
  await until(open, () => art.host.querySelectorAll('.art-p').length > 4, 8); await moment(300);
  assert.equal(art.host.scrollTop, 0);
});

test('with sections folded further on, the place is where the reader is and not after them', async () => {
  const {open, art} = await atlas({leaves: {...LEAVES, PDFA: ATLAS.map((lines, i) => (i === 4 ? ['Methods', ...lines] : lines))}});
  await opened(open, art);
  const [, methods, results, discussion] = art.host.querySelectorAll('.art-sec');
  assert.deepEqual([methods, results, discussion].map(sec => sec.dataset.secTitle), ['Methods', 'Results', 'Discussion']);
  results.dataset.secLevel = '2';        // the results are a part of the methods in this one, and are folded up with them
  methods.querySelector('.art-sec-toggle').dispatchEvent(new open.window.Event('click'));
  assert.deepEqual([methods.classList.contains('art-collapsed'), results.hidden, discussion.hidden], [true, true, false]);
  const card = () => art.host.querySelectorAll('.art-fig')[1], top = () => Math.round(art.box(card()).top - 100);
  await rested(open, art, () => art.by(top() + 60));
  assert.equal(top(), -60);
  await putBack(open);
  await opened(open, art);
  assert.equal(top(), -60);
});

test('the one of the two that is chosen, pressed again, and the PDF gone back to before there is an article: nobody is moved', async () => {
  const {open, art, line, page} = await midway();
  await turnTo(open, 'read'); await settled(open, art);
  assert.deepEqual(art.line(), line, 'the article');
  await turnTo(open, 'pdf');
  art.sheet.scrollTop = 800 * 2 + 300; await open.settle(12);
  await turnTo(open, 'pdf');
  assert.deepEqual([art.sheet.scrollTop, page()], [1900, '3'], 'the PDF');
  // Its words are not out of it yet, and there is nothing to read when it is asked for.
  let held = new Promise(() => {});
  const early = await atlas({mode: 'pdf', reads: () => held, answer: url => (/\/fulltext/.test(url) ? new Response('not found', {status: 404}) : null)});
  await take(early.open, 'AAA', {rounds: 40});
  early.art.sheet.scrollTop = 800 * 3 + 200; await early.open.settle(12);
  await turnTo(early.open, 'read');
  assert.equal(early.art.host.querySelectorAll('.art-p').length, 0);
  await turnTo(early.open, 'pdf');
  assert.deepEqual([early.art.sheet.scrollTop, early.page()], [2600, '4']);
});

test('where its words are not the ones it was left at, the page is shown and the words are kept for when they are', async () => {
  let held = null;
  const on = 6, {open, art, line, kept, page} = await midway({reads: () => held, answer: url => (/\/items\/PDFA\/fulltext/.test(url)
    ? new Response(JSON.stringify({content: ATLAS.map((lines, i) => (i === Number(on) - 1 ? '' : `Page ${i + 1} of another edition of it. ${'Nothing in here is said in the words of the other one, or at that length. '.repeat(3)}`)).join('\f')})) : null)});
  const was = kept();
  assert.equal(page(), String(on));
  await putBack(open);
  held = new Promise(() => {});
  await take(open, 'AAA', {rounds: 12});
  await until(open, () => art.host.querySelector('.art-p'), 8); await moment(420);
  assert.match(art.line()[0], /^Page |^Nothing /, 'the other edition');
  assert.notEqual(page(), String(on), 'which has no words on that page');
  await putBack(open);
  assert.equal(kept().words, was.words);
  held = null;
  await opened(open, art);
  assert.deepEqual(art.line(), line);
});

test('a figure at the top of the window is there again, as high as it was before it is drawn and after', async () => {
  let go = null, held = null;
  const {open, art, page} = await atlas({reads: () => moment(40), draws: () => held});
  await opened(open, art);
  const card = () => art.host.querySelectorAll('.art-fig')[1], top = () => Math.round(art.box(card()).top - 100);
  for (const over of [30, 170]) {        // a little of it gone over the edge, and most of the picture
    await rested(open, art, () => art.by(top() + over));
    assert.equal(top(), -over);
    const on = page();
    await putBack(open);
    held = new Promise(so => { go = so; });
    await take(open, 'AAA', {rounds: 12});
    await until(open, () => art.figures().length === 2 && top() === -over, 8); await moment(300);
    assert.deepEqual([top(), art.drawn()], [-over, 0], 'before it is drawn');
    held = null; go();
    await settled(open, art);
    assert.deepEqual([top(), page()], [-over, on]);
  }
});
/* ---- a line asked for while the PDF is still opening ---- */
const PIECE = 'makes many copies of a short piece';
/* Its words can be read as soon as the file is here, and the PDF is open only when the test says so: `come`, or `fail`. */
async function opening({before = () => {}, zotero = badDay(livingServer(0)), start = shelf, ...more} = {}) {
  const asked = [], over = how => asked.splice(0).forEach(one => one[how](new Error('Invalid PDF structure.')));
  for (const row of [...ITEMS, ...SHELVED]) zotero.mac.edit(row.key, row.data);
  before(zotero);
  const {open, server} = await start({zotero, mode: 'read', opens: () => new Promise((come, fail) => asked.push({come, fail})), ...more});
  await take(open, 'AAA');
  await until(open, () => asked.length && open.document.querySelector('#paper-article .art-p'), 8);
  return {open, server, zotero, come: () => over('come'), fail: () => over('fail')};
}
const inked = open => [...open.document.querySelectorAll('#paper-article .art-mark')].map(bit => bit.textContent).join('');
/* These words held, and marked; or with a memo on them. */
async function asksFor(open, words = PIECE, note = '') {
  await holdWords(open, words);
  tap(open, '#paper-mark', note ? '메모' : '하이라이트');
  if (note) { open.document.querySelector('#paper-mark .mark-note-input').value = note; tap(open, '#paper-mark', '메모 저장'); }
  await open.settle(10);
}
const lineIn = zotero => zotero.under('PDFA').filter(row => row.data.annotationText === PIECE).map(({data}) => [data.annotationType, data.annotationComment, JSON.parse(data.annotationPosition).pageIndex, JSON.parse(data.annotationPosition).rects.length]);
const LATER = '저장해 두었습니다. PDF가 열리면 보냅니다';

test('a line asked for while the PDF is still opening is on the page at once, and is sent when that is open, wherever the reader is by then', async () => {
  for (const by of ['still at it', 'in the next paper', 'in the library', 'back in it']) {
    const {open, zotero, come} = await opening();
    await asksFor(open);
    assert.deepEqual([inked(open), lineIn(zotero), waiting(open), chip(open)], [PIECE, [], 1, ''], `${by}: it is there, and written down`);
    assert.ok(on(open, 'toast').hidden, say(open));
    if (by !== 'still at it') await putBack(open);
    if (by === 'in the next paper') { await take(open, 'BBB'); assert.equal(inked(open), '', 'and not in that one'); }
    if (by === 'back in it') { await take(open, 'AAA'); assert.equal(inked(open), PIECE, 'and there again'); }
    come();
    await until(open, () => lineIn(zotero).length, 8);
    await open.settle(20);
    assert.deepEqual([lineIn(zotero), waiting(open), chip(open)], [[['highlight', '', 0, 1]], 0, ''], by);
    assert.equal(inked(open), /it$/.test(by) ? PIECE : '', by);
    assert.ok(on(open, 'toast').hidden, say(open));
  }
});

test('a line is looked for in the PDF from the moment it is asked for: the paper can be left at once', async () => {
  for (const by of ['while it opens', 'when it is open']) {
    const {open, zotero, come} = await opening();
    if (by === 'when it is open') { come(); await open.settle(30); }
    await holdWords(open, PIECE);
    tap(open, '#paper-mark', '하이라이트');
    on(open, 'paper-back').dispatchEvent(new open.window.Event('click'));
    await open.settle(10);
    come();
    await until(open, () => lineIn(zotero).length, 8);
    await open.settle(20);
    assert.deepEqual([lineIn(zotero), waiting(open), on(open, 'toast').hidden], [[['highlight', '', 0, 1]], 0, true], by);
  }
});

test('where the same words stand twice on a page, the line is on the ones that were held', async () => {
  const said = 'cells grew in the light', page = ['Introduction', `The first ${said} of the window.`, 'Nobody had asked them to.', 'It was a cold winter.', 'The room was empty.',
    'Then came the evening.', `The other ${said} of a lamp.`, 'They were counted twice.', 'No more was said of it.'];
  const {open} = await opening({leaves: {...LEAVES, PDFA: [page]}});
  const blocks = [...open.document.querySelectorAll('#paper-article .art-p')].filter(p => p.textContent.includes(said));
  assert.equal(blocks.length, 2);
  const [, held] = blocks, range = {commonAncestorContainer: held, startContainer: held, startOffset: 0, endContainer: held, endOffset: 0,
    getBoundingClientRect: () => ({left: 20, right: 300, top: 200, bottom: 220, width: 280, height: 20})};
  open.window.getSelection = () => ({isCollapsed: false, rangeCount: 1, getRangeAt: () => range, removeAllRanges() {}, toString: () => said});
  open.document.dispatchEvent(new open.window.Event('selectionchange'));
  await open.settle(50);
  open.window.getSelection = () => null;
  tap(open, '#paper-mark', '하이라이트');
  await open.settle(5);
  assert.deepEqual(blocks.map(p => p.querySelectorAll('.art-mark').length), [0, 1]);
});

test('several lines asked for before the PDF is open are all sent, each once and with what was written on it', async () => {
  const {open, zotero, come} = await opening();
  await asksFor(open);
  await asksFor(open, 'ending the infection early', 'look again');
  await asksFor(open, 'outlived every phage');
  assert.deepEqual([waiting(open), zotero.tried.filter(r => r.method !== 'GET').length], [3, 0]);
  come();
  await until(open, () => marksIn(zotero, 'highlight').length === 3, 8);
  await open.settle(20);
  assert.deepEqual(marksIn(zotero, 'highlight').sort(), ['ending the infection early', PIECE, 'outlived every phage']);
  assert.deepEqual(zotero.under('PDFA').map(row => row.data.annotationComment).filter(Boolean), ['look again']);
  assert.deepEqual([waiting(open), chip(open)], [0, '']);
});

/* The app opened again on what it had kept, by a phone that can open a PDF. */
const anew = open => ({mode, zotero, opens, ...more}) => {
  const server = slowly({sent: zotero.sent, fetchImpl: async (input, init = {}) => {
    const [, file, what] = /\/items\/(PDF[AB])\/(file|fulltext)/.exec(String(typeof input === 'string' ? input : input.url)) || [];
    if (what === 'file') return new Response(new Uint8Array(900).fill(file.charCodeAt(3)));
    if (what) return new Response(JSON.stringify({content: LEAVES[file].map(lines => lines.join('\n\n')).join('\f')}));
    return zotero.fetchImpl(input, init);
  }}, () => false);
  return boot({server, idb: open.window.indexedDB, stored: Object.fromEntries(open.storage), pdfjs: pdfjsOf(LEAVES, () => {}, undefined, undefined, opens), ...more})
    .then(async next => { await next.settle(20); return {open: next, server}; });
};
test('the app closed on a line before the PDF was open: it waits, says for what, and is sent when the paper is opened again', async () => {
  const first = await opening(), {zotero} = first;
  await asksFor(first.open, PIECE, 'look again');
  let next = null;
  const {open, come} = await opening({zotero, start: async options => {
    next = await anew(first.open)(options);
    // Before the paper is opened: nothing can be done about it, nor is anything thrown away for that.
    await until(next.open, () => chip(next.open), 8);
    assert.equal(chip(next.open), '보낼 변경 1건');
    hold(next.open, {kind: 'status', key: 'BBB', value: 'done'});
    await sendNow(next.open);
    await until(next.open, () => waiting(next.open) === 1, 8);
    assert.deepEqual([chip(next.open), statusTags(zotero.row('BBB')).includes('/done'), zotero.tried.filter(r => r.method === 'POST')], ['보낼 변경 1건', true, []], 'what can go has gone');
    await sendNow(next.open);
    const [why, line, ...others] = menuSays(next.open);
    assert.equal(why, LATER);
    assert.match(line, /^주석 추가 취소 · Retron/);
    assert.deepEqual(others, []);
    next.open.document.body.dispatchEvent(new next.open.window.Event('pointerdown', {bubbles: true}));
    await next.open.settle(10);
    return next;
  }});
  assert.equal(inked(open), PIECE, 'it is on the page before the PDF is open');
  assert.deepEqual(lineIn(zotero), []);
  come();
  await until(open, () => lineIn(zotero).length, 8);
  await open.settle(20);
  assert.deepEqual([lineIn(zotero), waiting(open), chip(open), inked(open)], [[['highlight', 'look again', 0, 1]], 0, '', PIECE]);
});

test('a PDF that does not open, or not for a long time, does not lose the line: that is said, and it goes once it is open after all', async () => {
  for (const how of ['it could not be opened', 'it could not be opened when it was asked for', 'nothing is heard of it', 'it was asked for with no signal']) {
    const {open, zotero, come, fail} = await opening(), pass = twenty(), failed = /could not/.test(how);
    if (/when/.test(how)) {
      // The words were held before that was known, and what is to be written on them has been begun.
      await holdWords(open, PIECE);
      tap(open, '#paper-mark', '메모');
      fail();
      await open.settle(10);
      open.document.querySelector('#paper-mark .mark-note-input').value = 'look again';
      tap(open, '#paper-mark', '메모 저장');
    } else await asksFor(open, PIECE, 'look again');
    if (failed) fail(); else if (how === 'nothing is heard of it') pass(); else { zotero.how = noSignal; come(); }
    await until(open, () => chip(open), 8);
    await open.settle(10);
    assert.deepEqual([chip(open), waiting(open), lineIn(zotero)], ['보낼 변경 1건', 1, []], how);
    assert.equal(say(open), how === 'it was asked for with no signal' ? '신호가 없어 저장해 두었습니다. 연결되면 보냅니다' : LATER, how);
    if (failed) {
      // Its words are read on without the PDF, and the line is in them. The PDF turned to, it is asked for once more.
      await press(open, '#paper-msg [data-open-article]', 10);
      assert.equal(inked(open), PIECE);
      await turnTo(open, 'pdf');
      await turnTo(open, 'read');
    }
    zotero.how = null;
    if (how === 'it was asked for with no signal') await sendNow(open); else come();
    await until(open, () => lineIn(zotero).length, 8);
    await open.settle(20);
    assert.deepEqual([lineIn(zotero), waiting(open), chip(open), inked(open)], [[['highlight', 'look again', 0, 1]], 0, '', PIECE], how);
  }
});

test('a line rubbed out before the PDF is open is over, and one like it can be drawn again', async () => {
  const {open, zotero, come} = await opening(), sets = () => zotero.tried.filter(r => r.method !== 'GET').length;
  const rub = async () => {
    open.document.querySelector('#paper-article .art-mark').dispatchEvent(new open.window.Event('click', {bubbles: true}));
    await open.settle(5);
    tap(open, '#paper-mark', '지우기');
    await open.settle(10);
  };
  await asksFor(open);
  await rub();
  assert.deepEqual([inked(open), waiting(open), chip(open)], ['', 0, '']);
  come();
  await open.settle(40);
  assert.deepEqual([inked(open), waiting(open), sets(), lineIn(zotero)], ['', 0, 0, []], 'nothing of it was sent');
  assert.equal(say(open), '표시를 지웠습니다');
  await asksFor(open);
  await until(open, () => lineIn(zotero).length, 8);
  await open.settle(10);
  assert.deepEqual([inked(open), waiting(open), lineIn(zotero).length], [PIECE, 0, 1]);

  // One that waited from an earlier time, too.
  const later = await opening();
  await asksFor(later.open);
  const back = await opening({zotero: later.zotero, start: anew(later.open)});
  assert.equal(inked(back.open), PIECE);
  back.open.document.querySelector('#paper-article .art-mark').dispatchEvent(new back.open.window.Event('click', {bubbles: true}));
  await back.open.settle(5);
  tap(back.open, '#paper-mark', '지우기');
  await back.open.settle(10);
  back.come();
  await back.open.settle(40);
  assert.deepEqual([inked(back.open), waiting(back.open), chip(back.open), lineIn(back.zotero)], ['', 0, '', []]);
});

test('words the PDF does not have cannot be marked in it: that is said, and what was written on them is kept', async () => {
  const only = 'A sentence that nothing but the index has.';
  const index = {...LEAVES, PDFA: [[...LEAVES.PDFA[0], only], ...LEAVES.PDFA.slice(1)]};
  for (const note of ['', 'look again']) for (const at of ['while it opens', 'when it is open']) {
    // Once the words of the PDF itself are read, there are no others on the page: that is held back.
    let held = at === 'when it is open' ? [] : null;
    const {open, zotero, come} = await opening({reads: () => held && new Promise(go => held.push(go)), answer: url => (/PDFA\/fulltext/.test(url) ? new Response(JSON.stringify({content: index.PDFA.map(lines => lines.join('\n\n')).join('\f')})) : null)});
    if (held) { come(); await until(open, () => held.length, 8); }
    await asksFor(open, only, note);
    if (held) { const go = held; held = null; go.forEach(one => one()); } else come();
    await until(open, () => !on(open, 'toast').hidden, 8);
    await open.settle(10);
    assert.equal(say(open), `원본 PDF에서 선택한 위치를 찾지 못했습니다${note ? '. 여기서 쓴 글은 ‘못 보낸 변경’에 두었습니다' : ''}`);
    assert.deepEqual([inked(open), waiting(open), chip(open), marksIn(zotero, 'highlight')], ['', note ? 1 : 0, note ? '못 보낸 변경 1건' : '', []]);
    if (!note) continue;
    const copied = [];
    globalThis.navigator.clipboard = {writeText: async text => { copied.push(text); }};
    await sendNow(open);
    await choose(open, menuSays(open).find(row => /^주석 추가/.test(row)));
    assert.equal(menuSays(open)[0], '원본 PDF에서 선택한 위치를 찾지 못했습니다');
    await choose(open, '내용 복사');
    assert.deepEqual(copied, [`${only}\n\n${note}`]);
    // Asked for once more it is looked for once more, the PDF being open, and no more found than before.
    on(open, 'toast').textContent = '';
    await sendNow(open);
    await choose(open, menuSays(open).find(row => /^주석 추가/.test(row)));
    await choose(open, '다시 보내기');
    await until(open, () => /못 보낸/.test(chip(open)) && say(open), 8);
    assert.match(say(open), /찾지 못했습니다. 여기서 쓴 글은/);
    assert.deepEqual([waiting(open), chip(open), marksIn(zotero, 'highlight')], [1, '못 보낸 변경 1건', []]);
  }
});

test('a line that waits for its PDF when the key of another account is put in is never the other’s, and is not lost', async () => {
  const second = badDay(livingServer(0)), asked = [], mine = {user: CONNECTED['np.user'], key: CONNECTED['np.key']};
  second.mac.add('Q1', 'A paper of the other');
  const {open, zotero, come} = await opening({stored: {'np.user': mine.user, 'np.key': mine.key}, answer: (url, init = {}) => {
    const to = new URL(url);
    if (to.pathname === '/keys/current') {
      const {user} = init.headers['Zotero-API-Key'] === OTHERS.key ? OTHERS : mine;
      return new Response(JSON.stringify({userID: Number(user), access: {user: {library: true, notes: true, write: true}}}), {status: 200});
    }
    if (!to.pathname.startsWith(`/users/${OTHERS.user}/`)) return null;
    asked.push(`${init.method || 'GET'} ${to.pathname}`);
    return second.fetchImpl(url.replace(OTHERS.user, mine.user), init);
  }});
  const use = async ({user, key}) => {
    if (on(open, 'settings').hidden) await press(open, '#btn-settings-main', 10);
    open.document.querySelector('#settings-body input[type="password"]').value = key;
    tap(open, '#settings-body', 'API 키 저장');
    await until(open, () => open.storage.get('np.user') === user, 12);
    await open.settle(30);
  };
  await asksFor(open, PIECE, 'look again');
  await use(OTHERS);
  come();
  await open.settle(40);
  assert.deepEqual([asked.filter(line => !/^GET/.test(line)), lineIn(zotero), waiting(open), parked(open).length], [[], [], 0, 1]);
  await use(mine);
  await until(open, () => chip(open), 8);
  assert.deepEqual([chip(open), parked(open).length], ['보낼 변경 1건', 0]);
  await press(open, '#settings-back', 8);
  await take(open, 'AAA');
  come();
  await until(open, () => lineIn(zotero).length, 8);
  await open.settle(20);
  assert.deepEqual([lineIn(zotero), waiting(open), asked.filter(line => !/^GET/.test(line))], [[['highlight', 'look again', 0, 1]], 0, []]);
});


/* ---- a memo on the words that are held ---- */
/* The words of a page as the PDF view lays them over the picture of it, and a finger on some of them. */
const lettered = () => { globalThis.fakePdfjs.TextLayer = class { constructor({container}) { this.at = container; this.textContentItemsStr = []; } async render() { this.at.textContent = PIECE; } cancel() {} }; };
async function holdOnPage(open, words) {
  const frame = open.document.querySelector('#paper-view .pdf-page.ready');
  frame.getBoundingClientRect = () => ({left: 0, top: 0, right: 612, bottom: 792, width: 612, height: 792});
  const range = {commonAncestorContainer: frame.querySelector('.pdf-text'), getClientRects: () => [{left: 72, right: 240, top: 90, bottom: 102, width: 168, height: 12}]};
  open.document.getSelection = () => ({isCollapsed: false, rangeCount: 1, getRangeAt: () => range, toString: () => words});
  open.document.dispatchEvent(new open.window.Event('selectionchange'));
  await open.settle(40);
}

test('the field for a memo stays while it is written in, though its focus takes the held words away', async () => {
  for (const view of ['read', 'pdf']) {
    const {open, zotero, come} = await opening();
    lettered();
    come();
    await open.settle(30);
    if (view === 'pdf') await turnTo(open, 'pdf');
    const hold = () => (view === 'pdf' ? holdOnPage : holdWords)(open, PIECE), bar = on(open, 'paper-mark'), field = () => bar.querySelector('.mark-note-input');
    /* The page has no selection any more: the finger is elsewhere, or the caret is in a field, where every letter moves it. */
    const caret = async () => { open.document.getSelection = () => null; open.document.dispatchEvent(new open.window.Event('selectionchange')); await open.settle(50); };
    await hold();
    assert.ok(!bar.hidden, view);
    await caret();
    assert.ok(bar.hidden, `${view}: with no words held the bar goes`);

    await hold();
    tap(open, '#paper-mark', '메모');
    const [there] = [field()];
    await hold();
    assert.equal(field() === there, true, `${view}: the same words told of once more change nothing`);
    await caret();
    assert.ok(!bar.hidden && field(), `${view}: the field stays`);
    field().value = 'look again';
    await caret();
    assert.equal(field()?.value, 'look again', `${view}: and what is written in it`);
    tap(open, '#paper-mark', '메모 저장');
    const mine = () => zotero.under('PDFA').filter(row => row.data.annotationComment === 'look again').map(row => row.data.annotationText);
    await until(open, () => mine().length, 8);
    assert.deepEqual([mine(), bar.hidden], [[PIECE], true], view);
  }
});

/* ---- the first page ---- */
test('in the article a number after the name of an author is no button, and one in the text of the same page is', async () => {
  const refs = Array.from({length: 9}, (_, i) => `${i + 1}. Writer${'ABCDEFGHI'[i]}, A. et al. Made-up reference on moss. J. Moss ${10 + i}, ${100 + i}-${120 + i} (20${10 + i}).`);
  const {open} = await shelf({mode: 'read', leaves: {...LEAVES, PDFA: [['Mira Fenwick1 and Otto Brandel2,3', 'Institute of Moss, Northtown, Norland', 'Introduction', 'Mosses hold water for many weeks4 and their leaves close at noon5,6.', 'They open again when the rain is back, and nobody has counted them.'],
    ['The walls were built of old stone, as others have shown7,8.', 'They stand in the rain.'], ['References', ...refs]]}});
  await take(open, 'AAA');
  await until(open, () => open.document.querySelector('#paper-article .art-sup'), 8);
  assert.match(open.document.querySelector('#paper-article').textContent, /Mira Fenwick1 and Otto Brandel2,3/);
  assert.deepEqual([...open.document.querySelectorAll('#paper-article .art-sup')].map(bit => bit.textContent), ['4', '5,6', '7,8']);
});

/* ---- one line down each side of a screen ---- */
const WIDTHS = [320, 375, 390, 440, 568, 619, 620, 667, 744, 792, 793, 820, 844, 859, 860, 899, 900, 932, 1024, 1180, 1366, 1440, 1920];
/* What a phone keeps free beside its screen: nothing, or a strip for its camera, on both sides or on the one that it is on. */
const CAMERAS = [{}, {left: 47}, {left: 59, right: 0}, {left: 0, right: 59}];
/* Every one of these windows of the page as it is now: where its line has to be, and how to ask for a thing and its ends. */
function* everyWindow(open, widths = WIDTHS) {
  const look = windowsOf(open);
  for (const wide of widths) for (const camera of CAMERAS) {
    const win = look({wide, ...camera}), free = Math.max(0, camera.left || 0, camera.right || 0), edge = Math.max(16, free), from = Math.max(edge, wide / 2 - 380);
    const same = (names, line, how = 'inside') => {
      for (const name of names) assert.deepEqual(win[how](open.document.querySelector(name)), line, `${name}, ${wide} wide, ${JSON.stringify(camera)}`);
    };
    const strips = name => { const node = open.document.querySelector(name), [a, b] = win.box(node), [c, d] = win.inside(node); return [b - a, c - a, b - d].map(n => Math.round(n * 10) / 10); };
    yield {win, wide, free, edge, line: [from, wide - from], same, strips};
  }
}

test('everything on a screen begins on one line and ends on one, in a window of any width and beside a camera', async () => {
  const {open} = await shelf({mode: 'read'});
  await take(open, 'AAA');
  await until(open, () => open.document.querySelector('#paper-article .art-p'), 8);
  for (const {win, wide, free, edge, line, same} of everyWindow(open)) {
    same(['#main .title-row', '#main .top-row', '#main .filter-bar', '#scope', '#list', '#recent', '#settings .top', '#settings-body', '#collections .top', '#collections-body',
      '#detail .top', '#detail-body', '#listen .top', '#listen-body', '#listen-sections', '#listen-seek', '#listen .player-meta', '#listen .deck', '#listen-rows',
      '#paper .finder-row', '#paper-found', '#paper .jump-row', '#paper-msg', '#paper-bar .player-meta', '#paper-bar .player-row', '#paper-tr-head', '#paper-tr-body'], line);
    // The navigator and a pinned figure stand under the reader's bar up to this width, and from there on beside the paper: then it is as wide as all of them.
    same(['#paper .paper-row'], wide < 860 ? line : [edge, wide - edge]);
    if (wide < 860) same(['#paper-nav .nav-head', '#paper-nav .nav-search', '#paper-nav-body'], line);
    if (wide >= 620 && wide < 860) same(['#paper-pin-tabs', '#paper-pin .pin-head', '#paper-pin-cap'], line);
    // A phone's own bar at the foot has always had less beside it. The bars are as wide as the window, whatever is on them.
    if (wide >= 620) same(['#statusbar', '#pickbar'], line);
    same(['#statusbar', '#pickbar', '#listen-bar', '#paper-bar', '#main .top', '#listen .top'], [0, wide], 'box');
    // What hangs at the end of it: the way to the top, the letters down its edge, the menu under a button.
    const right = name => win.box(open.document.querySelector(name))[1];
    assert.deepEqual([right('#btn-top'), right('#rail'), right('#paper-menu')], [line[1], line[1] + 16, (wide < 860 ? line[1] : wide - edge) + 6], `${wide} wide`);
    const [from, to] = win.box(on(open, 'pair'));
    assert.deepEqual([from - line[0], to - from], [line[1] - to, Math.min(line[1] - line[0], wide < 620 ? wide : 520)], `the card of the home screen, ${wide} wide`);
    // The text of a paper has a measure of its own, in the middle, and so has a figure that is looked at: they keep clear of the camera as well.
    const [begins, ends] = win.inside(open.document.querySelector('#paper-article .art-inner'));
    assert.deepEqual([begins, begins >= Math.max(20, free), ends - begins <= 640], [wide - ends, true, true], `the article, ${wide} wide`);
    same(['#paper-lb'], [Math.max(10, free), wide - Math.max(10, free)]);
    assert.equal(win.box(on(open, 'paper-bare-back'))[0], Math.max(12, free), `the way out with no bar over the paper, ${wide} wide`);
    assert.deepEqual([win.box(on(open, 'paper-slider'))[0], win.last(on(open, 'paper-slider'), 'margin')], [line[0], '0'], 'a browser would put a little beside it');
  }
  // Folded to one line, the reader's bar keeps to it too.
  on(open, 'paper-bar').classList.toggle('compact');
  for (const {line, same} of everyWindow(open)) same(['#paper-bar'], line);
  on(open, 'paper-bar').classList.toggle('compact');
  for (const {line, same} of everyWindow(open)) same(['#paper-bar'], line);
});

test('what stands beside something else has its own edge on that side, and what the camera needs on the other', async () => {
  const {open} = await shelf({mode: 'read'}), stage = on(open, 'paper-stage'), wideOnes = WIDTHS.filter(wide => wide >= 900);
  open.window.innerWidth = 1180;
  await press(open, '#list .row[data-key="AAA"]', 10);
  assert.ok(open.document.body.classList.contains('split-detail'), 'the paper stands beside the library');
  for (const {win, wide, edge, same} of everyWindow(open, wideOnes)) {
    const [, middle] = win.box(on(open, 'main')), half = (wide - middle) / 2 - 394, there = [middle + Math.max(16, half), wide - Math.max(edge, half)];
    assert.deepEqual([win.box(on(open, 'main'))[0], win.box(on(open, 'detail'))], [0, [middle, wide]], 'they share the window');
    assert.equal(middle, 374 + edge, 'and the library is as wide as ever, whatever the camera takes');
    same(['#main .title-row', '#main .top-row', '#main .filter-bar', '#list', '#statusbar', '#pickbar'], [edge, middle - 16]);
    same(['#pair'], [edge, middle - 16], 'box');
    assert.deepEqual(['btn-top', 'rail'].map(id => win.box(on(open, id))[1]), [middle - 16, middle]);
    same(['#detail .top', '#detail-body'], there.map(at => Math.round(at * 10) / 10));
  }
  await press(open, '#detail .paper-start', 25);
  for (const {wide, edge, strips} of everyWindow(open, wideOnes)) {
    const beside = Math.min(340, wide * .32), pinned = Math.min(420, wide * .38), r = n => Math.round(n * 10) / 10;
    for (const name of ['.nav-head', '.nav-search', '.nav-body']) assert.deepEqual(strips(`#paper-nav ${name}`), [r(beside + edge - 16), edge, 16], `${name}, ${wide} wide`);
    for (const name of ['.pin-tabs', '.pin-head', '.pin-cap']) assert.deepEqual(strips(`#paper-pin ${name}`), [r(pinned + edge - 16), 16, edge], `${name}, ${wide} wide`);
  }
  // A translation under the paper has the navigator over it, on the one line again; beside the paper it begins where that ends.
  stage.classList.add('tr-stack');
  for (const {line, same} of everyWindow(open, wideOnes)) same(['#paper-nav .nav-head', '#paper-nav-body', '#paper-tr-head', '#paper-tr-body'], line);
  stage.classList.replace('tr-stack', 'tr-side');
  for (const {wide, edge, strips} of everyWindow(open)) {
    if (wide < 620) for (const name of ['.pin-tabs', '.pin-head', '.pin-cap']) {
      assert.deepEqual(strips(`#paper-pin ${name}`).slice(1), [edge, edge], `${name}, ${wide} wide`);
    }
    for (const name of ['#paper-tr-head', '#paper-tr-body']) assert.deepEqual(strips(name).slice(1), [16, edge], `${name}, ${wide} wide`);
    if (wide <= 680) assert.deepEqual(strips('#paper-article .art-inner').slice(1), [edge, 16], `the article, ${wide} wide`);
  }
});

test('the chosen filter is measured again when a paper opens beside the library, and when it is gone', async () => {
  const {open} = await shelf(), track = on(open, 'filters'), chosen = track.querySelector('[aria-pressed="true"]'), beside = () => open.document.body.classList.contains('split-detail');
  const pill = () => track.style.getPropertyValue('--ind-w');
  track.getBoundingClientRect = () => ({left: 0, width: beside() ? 358 : 760});
  chosen.getBoundingClientRect = () => ({left: 2, width: beside() ? 88 : 189});
  open.window.innerWidth = 1180;
  open.window.dispatchEvent(new open.window.Event('resize'));
  assert.equal(pill(), '189px');
  await press(open, '#list .row[data-key="AAA"]', 10);
  assert.deepEqual([beside(), pill()], [true, '88px'], 'as wide as the choice is now, and not over the one beside it');
  await press(open, '#back', 10);
  assert.deepEqual([beside(), pill()], [false, '189px']);
});

/* ---- the two ends of what is read out ---- */
test('at the very end of a paper a line of its last sentence is in sight, however little there is between the two bars', async () => {
  const {open} = await openListening({fulltext: SEVEN}), body = on(open, 'listen-body'), bar = on(open, 'listen-bar'), told = name => on(open, 'listen').style.getPropertyValue(name);
  const last = [...open.document.querySelectorAll('#listen .sent')].at(-1), sizes = [...open.document.querySelectorAll('#listen-size button')];
  let high = 700, foot = 230;
  Object.defineProperty(body, 'clientHeight', {configurable: true, get: () => high});
  Object.defineProperty(bar, 'offsetHeight', {configurable: true, get: () => foot});
  assert.ok(sizes.length >= 3);
  for (const driving of [false, true]) {
    [high, foot] = driving ? [700, 260] : [700, 230];
    if (driving) await press(open, '#listen-drive', 5);
    if (driving) assert.deepEqual([told('--bar'), told('--seen')], ['260px', '440px'], 'the bar is another height then, and the page is told at once');
    for (const size of sizes) {
      size.dispatchEvent(new open.window.Event('click', {bubbles: true}));
      await open.settle(5);
      const look = windowsOf(open);
      for (const seen of [0, 39, 42, 60, 77, 94, 109, 130, 505]) {
        high = foot + seen;
        open.window.dispatchEvent(new open.window.Event('resize'));
        const win = look({wide: 844, high}), px = (node, name) => win.px(node, win.last(node, name)), line = px(last, 'font-size') * Number(win.last(last, 'line-height'));
        const blank = win.px(last, win.last(last, 'padding').split(' ')[0]), room = px(body, '--room') - foot, where = `${seen} to see, letters ${size.textContent}${driving ? ', driving' : ''}`;
        assert.ok(room >= 0 && room <= 50, `${where}: ${room}`);
        assert.ok(room === 0 || seen - room - blank >= line, `${where}: a line of ${line} in ${seen - room - blank}`);
        if (seen >= 50 + blank + line + 3) assert.equal(room, 50, `${where}: room for the way back to the voice under it`);
      }
    }
  }
});

test('what is said before the words come begins where they will', async () => {
  const {open} = await openListening({fulltext: SEVEN}), widths = [320, 390, 568, 744, 844, 1180];
  const begins = where => { const look = windowsOf(open), node = open.document.querySelector(where); return widths.map(wide => look({wide}).inside(node)); };
  for (const driving of [false, true]) {
    if (driving) await press(open, '#listen-drive', 5);
    const words = begins('#listen .sent');
    await press(open, '#listen-back', 5);
    open.document.querySelector('#detail .listen-start').dispatchEvent(new open.window.Event('click'));
    assert.match(open.document.querySelector('#listen-body > p').textContent, /본문을 가져오는 중/);
    assert.deepEqual(begins('#listen-body > p'), words, driving ? 'driving' : 'at home');
    await until(open, () => open.document.querySelector('#listen .sent'), 8);
  }
});
/* ---- a request that is never answered: what waits for it does not wait for good ---- */
/* A signal that swallows what the test says (`gone`): it has neither an answer nor an end, until the app lets go of it (`cut`) or
   the test has the answer come after all (`come`, to so many of them). `there` says that Zotero had got it all the same, and `dead`
   that such a request dies at once from now on. `out` is what was asked for. As in Chrome a question does not leave while the
   same one is out, unless its answer is not to be kept. */
function swallowing(server) {
  const well = server.fetchImpl, held = [], on = new Set();
  return Object.assign(server, {gone: null, there: false, dead: false, out: [], cut: [],
    come(many = Infinity) { for (const go of held.splice(0, many)) go(); },
    asked: so => server.out.filter(what => so.test(what)).length,
    fetchImpl: async (input, init = {}) => {
      const url = new URL(typeof input === 'string' ? input : input.url);
      const what = `${init.method || 'GET'} ${url.pathname.replace(/^\/users\/\d+/, '')}${url.search}`;
      if (on.has(what) && init.cache !== 'no-store') return new Promise(() => {});
      server.out.push(what);
      if (!server.gone || !server.gone.test(what)) return well(input, init);
      if (server.dead) throw new TypeError('Load failed');
      const answer = server.there ? await well(input, init) : null;
      on.add(what);
      return new Promise((resolve, reject) => {
        let over = false;
        const end = () => { const first = !over; over = true; on.delete(what); return first; };
        held.push(async () => { if (end()) resolve(answer || await well(input, init)); });
        if (init.signal) init.signal.addEventListener('abort', () => { if (end()) { server.cut.push(what); realAfter(() => reject(new DOMException('Fetch is aborted', 'AbortError')), 1); } });
      });
    }});
}
/* What Zotero has listed, a piece at a time as the test hands them out. */
function inPieces(text, many) {
  let push = null, over = null;
  const bytes = new TextEncoder().encode(text), size = Math.ceil(bytes.length / many);
  const body = new ReadableStream({start(c) { push = part => c.enqueue(part); over = how => (how ? c.error(how) : c.close()); }});
  return {body, next: i => push(bytes.slice(i * size, (i + 1) * size)), end: how => over(how)};
}
const syncing = open => on(open, 'btn-sync').classList.contains('spinning');
const syncSays = open => on(open, 'sync-state').textContent;
/* A library the Mac has changed since: one paper is new here, one has another name, and one is gone. */
async function changedSince() {
  const server = swallowing(livingServer()), open = await boot({server});
  await open.settle();
  server.mac.edit('P2', {title: 'Renamed on the Mac'});
  server.mac.add('N1', 'Added on the Mac');
  server.mac.erase('P3');
  server.out.length = 0;
  return {open, server, to: ['Added on the Mac', 'Paper 1', 'Renamed on the Mac']};
}
const QUESTIONS = {collections: /^GET \/collections\?since/, papers: /^GET \/items\?since/, 'what was thrown away': /^GET \/deleted/};

test('a question of the sync that is swallowed is asked again, and the sync comes to its end by itself', async () => {
  for (const [what, so] of Object.entries(QUESTIONS)) {
    const {open, server, to} = await changedSince(), pass = goingBy();
    server.gone = so;
    await syncNow(open, 15);
    assert.deepEqual([server.asked(so), syncing(open)], [1, true], what);
    pass(19);
    await open.settle(5);
    assert.equal(server.asked(so), 1, `${what}: slow is not lost`);
    server.gone = null;                        // there is a signal again, and nothing says so
    pass(1);
    await open.settle(40);
    assert.equal(server.asked(so), 2, `${what}: asked once more`);
    assert.deepEqual([shownTitles(open).sort(), syncing(open)], [to, false], what);
    assert.match(syncSays(open), /건 갱신|최신/, what);
    assert.equal(open.storage.get('np.version'), String(server.version), `${what}: and it knows how far it has got`);
    assert.equal(server.cut.length, 1, `${what}: the first is let go of, and is not in the way of the next one`);
  }
});

test('a sync that nobody answers says so and is over, and the next one brings everything', async () => {
  for (const [what, so] of Object.entries(QUESTIONS)) {
    const {open, server, to} = await changedSince(), pass = goingBy(), from = open.storage.get('np.version');
    server.gone = so;
    await syncNow(open, 15);
    await syncNow(open, 5);
    assert.equal(server.asked(so), 1, `${what}: pressed again while it is on, nothing is asked twice`);
    pass(20);
    await open.settle(10);
    assert.deepEqual([server.asked(so), syncing(open), syncSays(open)], [2, true, '신호를 기다리는 중…'], what);
    pass(20);
    await open.settle(10);
    assert.deepEqual([syncing(open), syncSays(open)], [false, '오프라인'], what);
    assert.equal(server.cut.length, 2, `${what}: and what was out is let go of`);
    assert.equal(open.storage.get('np.version'), from, `${what}: what it did not hear it does not think it has`);
    if (what === 'papers') { await pastPatience(); assert.equal(server.asked(so), 2, 'nor does it go on asking'); }
    server.gone = null;
    await syncNow(open);
    assert.deepEqual([shownTitles(open).sort(), syncing(open)], [to, false], what);
    assert.equal(open.storage.get('np.version'), String(server.version), what);
  }
});

test('an answer that is slow is used whenever it comes, though it was asked for again meanwhile', async () => {
  for (const [late, dies] of [[5], [25], [39], [25, true]]) {
    const {open, server, to} = await changedSince(), pass = goingBy(), say = `${late} seconds${dies ? ', and there is no signal for the second' : ''}`;
    server.gone = /^GET \/items\?since/;
    await syncNow(open, 15);
    for (let gone = 1; gone <= late; gone++) { if (dies && gone === 20) server.dead = true; pass(1); await open.settle(1); }
    assert.deepEqual([server.asked(server.gone), syncing(open)], [late < 20 ? 1 : 2, true], say);
    server.dead = false;
    server.come(1);                            // the first of them
    await open.settle(40);
    assert.deepEqual([shownTitles(open).sort(), syncing(open)], [to, false], say);
    assert.match(syncSays(open), /건 갱신/);
    assert.equal(server.asked(/^GET \/items\?since/), late < 20 ? 1 : 2, 'and it is not asked for once more');
    pass(20); pass(20);                        // nothing goes off after that
    await open.settle(5);
    assert.deepEqual([syncing(open), server.cut.length], [false, late < 20 || dies ? 0 : 1], `${say}: and the other is let go of`);
  }
});

test('papers that come a little at a time are waited for as long as they come, and asked for again when they stop', async () => {
  for (const how of ['slow', 'stops', 'breaks off']) {
    const {open, server, to} = await changedSince(), pass = goingBy(), well = server.fetchImpl;
    let parts = null, begin = null, first = true;
    server.fetchImpl = async (input, init) => {
      const answer = await well(input, init);
      if (!first || !/\/items\?since/.test(String(input))) return answer;
      first = false;
      parts = inPieces(await answer.text(), 6);
      await new Promise(go => { begin = go; });
      return new Response(parts.body, {status: 200, headers: answer.headers});
    };
    open.window.fetch = globalThis.fetch = server.fetchImpl;
    await syncNow(open, 15);
    pass(15); begin(); await open.settle(3); pass(15);                             // that there is an answer is something heard as well
    for (let i = 0; i < 4; i++) { parts.next(i); await open.settle(3); pass(15); await open.settle(1); }
    assert.deepEqual([server.asked(/^GET \/items\?since/), syncing(open)], [1, true], how);
    if (how === 'slow') { parts.next(4); parts.next(5); parts.end(); }
    if (how === 'breaks off') parts.end(new TypeError('Load failed'));
    if (how === 'stops') { pass(5); await open.settle(5); }
    await until(open, () => !syncing(open), 8);
    assert.deepEqual([shownTitles(open).sort(), syncing(open)], [to, false], how);
    assert.equal(server.asked(/^GET \/items\?since/), how === 'slow' ? 1 : 2, how);
    assert.equal(say(open) || '', '1건이 삭제되어 함께 지웠습니다', `${how}: and nothing is said of it`);
  }
});

test('a library that is being taken in does not stop at a page that is swallowed', async () => {
  const server = swallowing(livingServer(150)), open = await boot({server}), second = /^GET \/items\?includeTrashed=1&limit=100&start=100/;
  await open.settle();
  const here = open.window.indexedDB._stores.get('items');
  assert.equal(here.size, 150);
  for (const there of [true, false]) {
    here.clear();
    open.storage.delete('np.version');
    const pass = goingBy();
    server.out.length = 0;
    server.gone = second;
    await syncNow(open, 25);
    assert.deepEqual([server.asked(second), here.size, syncing(open)], [1, 100, true]);
    if (there) server.gone = null;
    pass(20);
    await open.settle(40);
    if (there) assert.deepEqual([server.asked(second), here.size, syncing(open), open.storage.get('np.version')], [2, 150, false, String(server.version)]);
    else {
      pass(20);
      await open.settle(20);
      // What did come stays here, and the phone does not think that it is all there is.
      assert.deepEqual([here.size, syncing(open), syncSays(open), open.storage.get('np.version') || ''], [100, false, '오프라인', '']);
    }
  }
});

test('the check of the whole library lets go as well, and is made another time', async () => {
  for (const so of [/format=versions/, /itemKey=/]) {
    const {open, server, to} = await changedSince();
    // Jumped over once, as v55 did, so that it is only to be found by its name.
    open.storage.set('np.version', String(server.version));
    open.storage.delete('np.checked');
    const pass = goingBy();
    server.gone = so;
    await syncNow(open, 25);
    assert.deepEqual([server.asked(so), syncing(open)], [1, true], String(so));
    pass(20);
    await open.settle(5);
    pass(20);
    await open.settle(10);
    assert.deepEqual([server.asked(so), syncing(open), open.storage.has('np.checked')], [2, false, false], String(so));
    server.gone = null;
    await syncNow(open);
    assert.deepEqual([shownTitles(open).sort(), open.storage.has('np.checked')], [to, true], String(so));
  }
});

test('once it is given up nothing more is said or asked, though it had been tried before', async () => {
  const {open, server} = await changedSince(), pass = goingBy(), so = QUESTIONS.collections;
  Object.assign(server, {gone: so, dead: true});               // the first dies on its way out, and the one after it is swallowed
  await syncNow(open, 10);
  server.dead = false;
  await until(open, () => server.asked(so) === 2, 5);
  pass(20); await open.settle(5); pass(20); await open.settle(10);
  assert.deepEqual([server.asked(so), syncing(open), syncSays(open)], [3, false, '오프라인']);
  await pastPatience();
  assert.deepEqual([server.asked(so), syncSays(open)], [3, '오프라인']);
});

test('what is given up with the account it was of is not asked for once more under it', async () => {
  const {open, first, use} = await twoAccounts(), server = swallowing(first), asked = () => [/^PATCH/, /^GET \/collections/].map(server.asked);
  server.gone = /^PATCH|^GET \/collections/;
  tap(open, '#detail .seg', '완료');
  await syncNow(open, 15);
  assert.deepEqual(asked(), [1, 1]);
  await use(OTHERS);
  assert.deepEqual([asked(), server.cut.length, shownTitles(open)], [[1, 1], 2, ['A paper of the other']]);
  await pastPatience();
  assert.deepEqual(asked(), [1, 1]);
});

test('a library that is to be taken in anew stays as it is until there is a signal for that', async () => {
  const {open, server, to} = await changedSince(), pass = goingBy(), here = open.window.indexedDB._stores.get('items');
  server.gone = QUESTIONS.collections;
  await syncNow(open, 10);
  await press(open, '#btn-settings-main', 10);
  const go = label => [...open.document.querySelectorAll('#settings-body .set-go')].find(b => b.textContent === label).dispatchEvent(new open.window.Event('click'));
  go('라이브러리 다시 받기');
  go('처음부터 다시 받을까요? · 확인');
  pass(20); await open.settle(5); pass(20); await open.settle(20);
  assert.deepEqual([here.size, syncing(open), syncSays(open)], [3, false, '오프라인']);
  assert.equal(server.asked(/^GET \/collections\?limit/), 0, 'it is not begun without one');
  server.gone = null;
  await syncNow(open);
  await until(open, () => !syncing(open), 5);
  assert.deepEqual([shownTitles(open).sort(), here.size, open.storage.get('np.version')], [to, 3, String(server.version)]);
});

test('a change that nobody answers does not keep the others, nor the sync, and is there once', async () => {
  for (const there of [false, true]) {
    const server = swallowing(badDay(livingServer(3))), open = await boot({server});
    await open.settle();
    server.busy = true;
    for (const [key, text] of [['P1', '완료'], ['P2', '읽는 중']]) {
      await press(open, `#list .row[data-key="${key}"]`, 20);
      tap(open, '#detail .seg', text);
      await open.settle(20);
    }
    assert.equal(waits(open), 2);
    server.busy = false;
    const pass = goingBy();
    server.mac.add('N1', 'Added on the Mac');
    Object.assign(server, {gone: /^PATCH \/items\/P1/, there});
    server.out.length = 0;
    await syncNow(open, 25);
    assert.deepEqual([server.asked(/^PATCH/), chip(open), syncing(open)], [1, '보내는 중…', true]);
    pass(20);
    await open.settle(5);
    assert.deepEqual([server.asked(/^PATCH/), chip(open)], [1, '보내는 중…'], 'a change is not asked for twice at once');
    pass(20);
    await open.settle(20);
    assert.deepEqual([waits(open), on(open, 'held').disabled, syncing(open), server.cut.length], [2, false, false, 1]);
    assert.ok(shownTitles(open).includes('Added on the Mac'), 'the sync itself is done');
    await pastPatience();
    assert.equal(server.asked(/^PATCH/), 1, 'and what was let go of is not sent once more by itself');
    server.gone = null;
    await sendNow(open, 40);
    assert.deepEqual([statusTags(server.row('P1')), statusTags(server.row('P2')), waiting(open), chip(open)], [['/done'], ['/reading'], 0, '']);
  }
});

test('a note that nobody answers is kept and said to be, wherever the reader is by then, and is there once', async () => {
  for (const there of [false, true]) for (const moved of [false, true]) {
    const {open, zotero} = await papersPage(), well = zotero.fetchImpl, server = swallowing(zotero);
    let posted = null;
    open.window.fetch = globalThis.fetch = (...asked) => { if ((asked[1] || {}).method === 'POST') posted ||= asked; return server.fetchImpl(...asked); };
    const pass = goingBy();
    Object.assign(server, {gone: /^POST/, there});
    jot('a thought')(open);
    await open.settle(15);
    assert.deepEqual([server.asked(/^POST/), chip(open)], [1, ''], 'it is on its way');
    if (moved) { await press(open, '#back', 8); await press(open, '#list .row[data-key="P2"]', 20); }
    pass(20); await open.settle(5);
    assert.deepEqual([server.asked(/^POST/), chip(open)], [1, '']);
    pass(20); await open.settle(15);
    assert.equal(chip(open), '보낼 변경 1건', `${there} ${moved}`);
    assert.equal(say(open), '신호가 없어 메모를 저장해 두었습니다. 연결되면 보냅니다');
    if (moved) assert.doesNotMatch(on(open, 'detail').textContent, /a thought/, 'and it is not put with the notes of the other paper');
    server.gone = null;
    if (moved && !there) await well(...posted);        // what gets to Zotero only now is not there twice either
    await open.settle(10);
    await sendNow(open, 40);
    assert.deepEqual([notesIn(zotero), waiting(open), chip(open)], [['old words', 'a thought'], 0, ''], `${there} ${moved}`);
  }
});

test('what the Mac has said while nobody answered here is the last word, where this had got there', async () => {
  for (const there of [true, false]) {
    const {open, zotero} = await papersPage(), server = swallowing(zotero);
    open.window.fetch = globalThis.fetch = server.fetchImpl;
    const pass = goingBy();
    Object.assign(server, {gone: /^PATCH/, there});
    tap(open, '#detail .seg', '완료');
    await open.settle(15);
    pass(20); await open.settle(5); pass(20); await open.settle(15);
    assert.equal(chip(open), '보낼 변경 1건');
    server.mac.edit('P1', {tags: [{tag: '/reading', type: 1}], ...macsAt(there ? 1 : -1)});
    server.gone = null;
    await sendNow(open, 40);
    assert.deepEqual([statusTags(server.row('P1')), waiting(open)], [[there ? '/reading' : '/done'], 0]);
    assert.equal(say(open), there ? '다른 곳에서 나중에 바꾼 것을 그대로 두었습니다' : '다른 곳에서 바꾼 것을 여기서 고른 것으로 바꿨습니다');
  }
});

test('a long note is given the longer to go up, and is let go of all the same when nobody answers', async () => {
  for (const comes of [true, false]) {
    const {open, zotero} = await papersPage(), server = swallowing(zotero), words = 'word '.repeat(9000).trim();
    open.window.fetch = globalThis.fetch = server.fetchImpl;
    const pass = goingBy();
    server.gone = /^POST/;
    jot(words)(open);
    await open.settle(15);
    for (let i = 0; i < 3; i++) { pass(20); await open.settle(5); }
    assert.deepEqual([server.asked(/^POST/), server.cut.length, chip(open)], [1, 0, ''], 'after a minute it is still on its way');
    if (comes) server.come(); else pass(20);
    await open.settle(20);
    assert.deepEqual([server.cut.length, chip(open)], comes ? [0, ''] : [1, '보낼 변경 1건']);
    server.gone = null;
    if (!comes) await sendNow(open, 40);
    assert.deepEqual([notesIn(zotero), waiting(open)], [['old words', words], 0]);
  }
});

test('what a reader has opened is not given up with the rest, and is there whenever it comes', async () => {
  for (const [what, slow, button, there] of [
    ['its words', /PDFA\/fulltext/, '.listen-start', open => said(open).some(line => /Retrons guard the cell/.test(line))],
    ['its file', /PDFA\/file/, '.paper-start', open => sheetsShown(open) === 3],
    ['its file, to be kept', /PDFA\/file/, '.pdf-offline-btn', open => keptFiles(open).includes('PDFA')],
    ['which files it has', /AAA\/children/, '.paper-start', open => sheetsShown(open) === 3]
  ]) {
    const {open, server} = await tunnel({slow: url => slow.test(url)}), pass = goingBy();
    await take(open, 'AAA', {button, rounds: 15});
    const asked = server.waiting.length;
    assert.ok(asked, what);
    for (let i = 0; i < 5; i++) { pass(20); await open.settle(3); }
    assert.equal(server.waiting.length, asked, `${what}: it is not asked for again by itself`);
    server.come();
    await until(open, () => there(open), 5);
    assert.ok(there(open), what);
  }
});

test('a server that asks to be left alone is left alone, and is not asked once more meanwhile', async () => {
  const {open, server, to} = await changedSince(), pass = goingBy(), well = server.fetchImpl;
  let busy = true;
  server.fetchImpl = async (input, init) => {
    const answer = await well(input, init);
    return busy && /\/collections/.test(String(input)) ? new Response('', {status: 503, headers: {'Retry-After': '20'}}) : answer;
  };
  open.window.fetch = globalThis.fetch = server.fetchImpl;
  await syncNow(open, 15);
  assert.match(syncSays(open), /서버가 바빠 20초 기다립니다/);
  assert.equal(server.asked(/collections/), 1);
  busy = false;
  pass(20);
  await open.settle(40);
  assert.equal(server.asked(/collections/), 2, 'once, when the time it asked for was over');
  assert.deepEqual([shownTitles(open).sort(), syncing(open)], [to, false]);
});

/* ---- what was left over: a voice that cannot be followed, a paper that would not open, what is hidden, and what is said of no signal ---- */
/* The Mac's voice kept on this phone without the times beside it, and nothing here of the paper's words. */
async function voiceAlone() {
  const {open, server} = await heardFor(61);
  for (const store of ['files', 'file_meta']) open.window.indexedDB._stores.get(store).delete(TIMES);
  open.window.indexedDB._stores.get('text').clear();
  return {open, server};
}
/* The times asked of a cloud that swallows the question until `come`, or has none to give. */
function timesOf(server, how) {
  let come = null;
  const wait = new Promise(resolve => { come = resolve; });
  return {...server, comeTimes: come, fetchImpl: async (input, init = {}) => {
    const arg = init.headers && init.headers['Dropbox-API-Arg'];
    if (!arg || JSON.parse(arg).path !== TIMES) return server.fetchImpl(input, init);
    if (how === 'none') return new Response(JSON.stringify({error_summary: 'path/not_found/'}), {status: 409});
    await wait;
    return server.fetchImpl(input, init);
  }};
}

test('a voice kept without its times cannot be followed: the words are waited for, and the phone’s own voice reads them', async () => {
  const {open: before, server} = await voiceAlone();
  for (const [stored, cloud] of [[{'np.db.refresh': ''}, 'none'], [{}, 'none'], [{}, 'slow']]) {
    const slow = slowly(timesOf(server, cloud), url => /\/fulltext/.test(url)), open = await again(before, slow, {stored});
    await press(open, '#detail .listen-start', 5);
    await pastPatience();
    await open.settle(20);
    assert.match(on(open, 'listen').textContent, /본문을 가져오는 중/, 'they are only late');
    assert.equal(open.document.querySelector('#listen .card'), null);
    slow.come();
    await until(open, () => said(open).length);
    assert.ok(said(open).some(line => /Microbial decomposers/.test(line)), `the words are read (${cloud})`);
    assert.equal(on(open, 'listen-bar').hidden, false);
    await press(open, '#listen-play', 10);
    assert.ok(open.speech.queue.length, 'by the phone’s own voice');
    open.window.indexedDB._stores.get('text').clear();
  }
});

test('of the times and the words, whichever comes first is what a kept voice’s paper is read by', async () => {
  const {open: before, server} = await voiceAlone();
  const slow = slowly(timesOf(server, 'slow'), url => /\/fulltext/.test(url)), open = await again(before, slow);
  await press(open, '#detail .listen-start', 5);
  await pastPatience();
  slow.comeTimes();
  await until(open, () => voices(open).length);
  assert.deepEqual(voices(open), ['맥 음성*'], 'the Mac’s voice, as soon as it can be followed');
  assert.deepEqual(said(open), LONG_MARKS.marks.map(mark => mark.text));
  slow.come();
  await until(open, () => voices(open).length > 1);
  assert.deepEqual(voices(open), ['맥 음성*', '폰 음성', '번역'].slice(0, voices(open).length), 'and the phone’s own when the words are here');
});

test('words that come after their paper has been left are not read under the next one', async () => {
  const {open: before, server} = await voiceAlone();
  const slow = slowly(timesOf(server, 'none'), url => /PDF1\/fulltext/.test(url)), open = await again(before, slow);
  await press(open, '#detail .listen-start', 5);
  await pastPatience();
  await open.settle(20);
  on(open, 'listen-back').dispatchEvent(new open.window.Event('click'));
  await open.settle(10);
  slow.come();
  await open.settle(40);
  assert.equal(on(open, 'listen').hidden, true, 'a screen that was closed stays closed');
  assert.equal(said(open).length, 0);
  assert.equal(open.speech.queue.length, 0);
});

test('a kept voice that cannot be followed, and words that cannot be had, say that it is the signal', async () => {
  const {open: before, server} = await voiceAlone();
  server.signal.on = false;
  const open = await again(before, server, {nav: {onLine: false}});
  await press(open, '#detail .listen-start', 40);
  const card = open.document.querySelector('#listen .card');
  assert.ok(card, 'nothing is left hanging');
  assert.match(card.textContent, /신호가 없습니다/);
});

test('that only the abstract is read is said of a kept voice that cannot be followed too', async () => {
  const papers = ITEMS.map(row => (row.data.itemType === 'journalArticle' ? {...row, data: {...row.data, abstractNote: ABSTRACT}} : row));
  const {open: before, server} = await heardFor(61, {papers});
  before.window.indexedDB._stores.get('text').clear();
  server.signal.on = false;
  // Followed, it reads the whole of the paper, and there is nothing to say about the abstract.
  let open = await again(before, server, {nav: {onLine: false}});
  await press(open, '#detail .listen-start', 40);
  assert.deepEqual(voices(open)[0], '맥 음성*');
  assert.doesNotMatch(on(open, 'toast').textContent, /초록/);
  for (const store of ['files', 'file_meta']) before.window.indexedDB._stores.get(store).delete(TIMES);
  open = await again(before, server, {nav: {onLine: false}});
  await press(open, '#detail .listen-start', 40);
  assert.ok(said(open).some(line => /abort infection/.test(line)), 'the phone reads what it has');
  assert.match(on(open, 'toast').textContent, /신호가 없어 초록만/);
});

/* A phone that loses its signal with `out`, for whatever `far` names, and has it again with `back`. It knows that
   it has none, unless `knows` is false: then it asks four times over before it believes it. */
async function tunnel(options = {}, far = /./) {
  const signal = {on: true};
  const {open, server} = await shelf({...options, answer: (url, init) => {
    if (!signal.on && far.test(url)) throw new TypeError('Load failed');
    return options.answer ? options.answer(url, init) : null;
  }});
  const is = (on, knows) => { signal.on = on; globalThis.navigator = {userAgent: 'test', onLine: on || !knows}; };
  return {open, server, out: ({knows = true} = {}) => is(false, knows), back: (type = 'online') => {
    is(true);
    if (type) (type === 'online' ? open.window : open.document).dispatchEvent(new open.window.Event(type));
  }};
}
/* On the phone that is open, the twenty seconds something is given before it is said to be slow (GONE) go by as the test
   says: by so many of them, or by all. */
function goingBy() {
  const {setTimeout: after, clearTimeout: stop} = globalThis, held = new Map();
  globalThis.setTimeout = (fn, ms, ...rest) => { const id = after(ms === 20_000 ? () => {} : fn, ms, ...rest); if (ms === 20_000) held.set(id, {fn, left: 20}); return id; };
  globalThis.clearTimeout = id => { held.delete(id); stop(id); };
  return seconds => { for (const [id, one] of [...held]) if ((one.left -= seconds) <= 0) { held.delete(id); one.fn(); } };
}
const twenty = () => { const pass = goingBy(); return () => pass(20); };
const trouble = open => (on(open, 'paper-msg').hidden ? '' : on(open, 'paper-msg').querySelector('.card')?.textContent || '');
const oncemore = (open, screen = 'paper-msg') => [...on(open, screen).querySelectorAll('button')].find(b => b.textContent === '다시 시도');
const given = async (open, so) => { await until(open, () => trouble(open)); assert.match(trouble(open), so); };
const NO_PDF = /PDF를 열지 못했습니다.*신호가 없습니다/;

test('a paper that would not open for want of a signal opens by itself when there is one, and at a press', async () => {
  for (const how of ['online', 'visibilitychange', 'press']) {
    const {open, server, out, back} = await tunnel();
    out({knows: how !== 'press'});
    await take(open, 'AAA', {rounds: 5});
    await given(open, NO_PDF);
    assert.ok(oncemore(open), 'there is something to press');
    if (how === 'online') {
      // Pressed with no signal it says the same again, and can be pressed again. Come back to without one, it does not even try.
      await press(open, '#paper-msg button', 5);
      await given(open, NO_PDF);
      assert.ok(oncemore(open));
      open.document.dispatchEvent(new open.window.Event('visibilitychange'));
      assert.match(trouble(open), NO_PDF);
    }
    back(how === 'press' ? '' : how);
    if (how === 'press') oncemore(open).dispatchEvent(new open.window.Event('click', {bubbles: true}));
    // The words are asked for beside the pages, and may be here after them.
    await until(open, () => sheetsShown(open) && marksShown(open).length && /^1 \/ /.test(on(open, 'paper-where').textContent));
    await open.settle(20);
    assert.equal(sheetsShown(open), 3, `${how}: its pages are there`);
    assert.equal(on(open, 'paper-msg').hidden, true);
    assert.deepEqual(marksShown(open), ['marked in AAA'], 'with the marks on them');
    assert.match(on(open, 'paper-where').textContent, /^1 \/ \d+ · 1쪽/, 'and its words to be read out');
    assert.equal(on(open, 'paper-play').hidden, false);
    assert.equal(server.sent.filter(r => r.method !== 'GET').length, 0);
  }
});

test('asked for again with no signal, that is what is said, and the key stays on the button', async () => {
  for (const [button, screen] of [['.paper-start', 'paper-msg'], ['.listen-start', 'listen']]) {
    const {open, out} = await tunnel();
    out();
    await take(open, 'AAA', {button, rounds: 5});
    await until(open, () => oncemore(open, screen));
    // What has the keys, as in a browser: a button that is taken away has them no longer.
    const first = oncemore(open, screen), {focus} = open.window.HTMLElement.prototype;
    let held = first;
    Object.defineProperty(open.document, 'activeElement', {configurable: true, get: () => (held.isConnected ? held : open.document.body)});
    open.window.HTMLElement.prototype.focus = function () { held = this; };
    first.dispatchEvent(new open.window.Event('click', {bubbles: true}));
    await until(open, () => oncemore(open, screen) && oncemore(open, screen) !== first);
    assert.equal(say(open), '신호가 없습니다. 신호가 있을 때 다시 눌러 주세요.', screen);
    open.window.HTMLElement.prototype.focus = focus;
    assert.ok(held === oncemore(open, screen), `${screen}: it can be pressed again with the same key`);
  }
});

test('the bar over a paper says that it goes on, and begins at its beginning whatever was done to it before', async () => {
  const {open} = await shelf(), bar = on(open, 'paper-sub');
  let at = 0;
  // What cannot be seen does not move.
  Object.defineProperty(bar, 'scrollLeft', {configurable: true, get: () => at, set: to => { if (!on(open, 'paper').hidden) at = to; }});
  Object.defineProperty(bar, 'scrollWidth', {configurable: true, get: () => 520});
  Object.defineProperty(bar, 'clientWidth', {configurable: true, get: () => 390});
  const moved = to => { bar.scrollLeft = to; bar.dispatchEvent(new open.window.Event('scroll')); return bar.classList.contains('sub-goes-on'); };
  await take(open, 'AAA');
  assert.equal(moved(0), true);
  assert.equal(moved(130), false, 'there is no more of it');
  await putBack(open);
  await take(open, 'BBB');
  assert.equal(at, 0);
});

test('the bar over a translation says that it goes on when it does, and not when all of it is there', async () => {
  const {open} = await shelf({mode: 'read'}), bar = open.document.querySelector('.tr-head');
  await take(open, 'AAA', {rounds: 40});
  await press(open, '#paper-tr', 20);
  const room = {wide: 304, all: 420};
  Object.defineProperty(bar, 'scrollWidth', {configurable: true, get: () => room.all});
  Object.defineProperty(bar, 'clientWidth', {configurable: true, get: () => room.wide});
  const moved = to => { bar.scrollLeft = to; bar.dispatchEvent(new open.window.Event('scroll')); return bar.classList.contains('head-goes-on'); };
  assert.equal(moved(0), true);
  assert.equal(moved(116), false, 'at the end of it there is no more');
  room.all = 304;
  assert.equal(moved(0), false);
});

test('a paper whose file never comes says after a while that it is still waited for, and what can be done meanwhile', async () => {
  const slow = {on: true}, {open, server, back} = await tunnel({mode: 'read', slow: url => slow.on && /PDFA\/file/.test(url)});
  const over = twenty();
  await take(open, 'AAA', {rounds: 20});
  assert.match(on(open, 'paper-msg').textContent, /^내려받는 중…$/);
  over();
  assert.match(trouble(open), /PDF를 찾는 중.*신호가 느려.*계속 기다리는 중/);
  assert.doesNotMatch(trouble(open), /열지 못했습니다/, 'it has not been given up on');
  // Come back to, it is left to come: what has arrived of it is not thrown away.
  back('visibilitychange');
  await open.settle(5);
  assert.equal(server.waiting.length, 1);
  // Its words are here, and can be read while it does.
  await press(open, '#paper-msg [data-open-article]', 10);
  assert.ok(open.document.querySelectorAll('#paper-article .art-p').length);
  server.come();
  await until(open, () => on(open, 'paper-count').textContent === '1 / 3');
  assert.equal(on(open, 'paper-msg').hidden, true);
  assert.equal(on(open, 'paper-article').hidden, false, 'when it comes the reader is where they were');

  // Swallowed by a tunnel it will not come at all: out of the tunnel it is asked for anew, by itself or at a press.
  for (const how of ['online', 'press']) {
    const lost = {on: true}, phone = await tunnel({slow: url => lost.on && /PDFA\/file/.test(url)});
    const over = twenty();
    await take(phone.open, 'AAA', {rounds: 20});
    over();
    lost.on = false;
    if (how === 'online') phone.back();
    else oncemore(phone.open).dispatchEvent(new phone.open.window.Event('click', {bubbles: true}));
    await until(phone.open, () => sheetsShown(phone.open));
    assert.equal(sheetsShown(phone.open), 3, how);
    // And the first answer, if it does come after all, changes nothing.
    phone.server.come();
    await phone.open.settle(20);
    assert.equal(sheetsShown(phone.open), 3);
    assert.equal(on(phone.open, 'paper-msg').hidden, true);
  }
});

test('asked for again, a paper is waited for however slow the signal is, and only once', async () => {
  const slow = {on: false};
  const {open, server, out, back} = await tunnel({slow: url => slow.on && /PDFA\/file/.test(url)});
  out();
  await take(open, 'AAA', {rounds: 5});
  await given(open, NO_PDF);
  slow.on = true;
  back(); await open.settle(5);
  back(); back('visibilitychange');
  await pastPatience();
  assert.match(on(open, 'paper-msg').textContent, /내려받는 중/, 'slow is not none');
  assert.equal(server.waiting.length, 1, 'and it is not asked for a second time beside the first');
  server.come();
  await until(open, () => sheetsShown(open));
  assert.equal(sheetsShown(open), 3);
});

test('a paper asked for again and left meanwhile does not open under the next one', async () => {
  const slow = {on: false};
  const {open, server, out, back} = await tunnel({slow: url => slow.on && /PDFA\/file/.test(url)});
  out();
  await take(open, 'AAA', {rounds: 5});
  await given(open, NO_PDF);
  slow.on = true;
  back();
  await open.settle(10);
  await putBack(open);
  await take(open, 'BBB');
  assert.equal(sheetsShown(open), 2);
  server.come();
  back();
  await open.settle(25);
  assert.equal(sheetsShown(open), 2, 'the one that is open stays');
  assert.deepEqual(marksShown(open), ['marked in BBB']);
  // And one that was given up on and left is not opened by a signal that comes back after that.
  await putBack(open);
  out();
  open.window.indexedDB._stores.get('files').clear(); open.window.indexedDB._stores.get('file_meta').clear();
  await take(open, 'AAA', {rounds: 5});
  await given(open, NO_PDF);
  await putBack(open);
  back();
  await open.settle(25);
  assert.equal(on(open, 'paper').hidden, true);
  assert.equal(sheetsShown(open), 0);
});

test('the voice reading a paper whose page would not come is not stopped when the page does', async () => {
  const {open, out, back} = await tunnel({}, /PDFA\/file/);
  out();
  await take(open, 'AAA', {rounds: 5});
  await given(open, NO_PDF);
  await firstPlay(open);
  const [reading] = open.speech.queue, where = on(open, 'paper-where').textContent;
  assert.match(reading.text, /Retrons guard the cell|Introduction/);
  back();
  await until(open, () => sheetsShown(open));
  await open.settle(20);
  assert.equal(sheetsShown(open), 3);
  assert.equal(open.speech.queue[0], reading, 'the same breath');
  assert.equal(on(open, 'paper-where').textContent, where);
});

test('a paper being read from its words is not taken from under the reader, and its page can still be had', async () => {
  const {open, out, back} = await tunnel({mode: 'read'}, /PDFA\/file/);
  out();
  await take(open, 'AAA', {rounds: 5});
  await given(open, NO_PDF);
  await press(open, '#paper-msg [data-open-article]', 20);
  const lines = () => [...open.document.querySelectorAll('#paper-article .art-p')].map(p => p.textContent);
  const read = lines();
  assert.ok(read.length, 'the words are there without the page');
  // Asked for the page itself: with none to show, why there is none, and not an empty sheet.
  const mode = label => { [...open.document.querySelectorAll('#paper-mode button')].find(b => b.textContent === label).dispatchEvent(new open.window.Event('click', {bubbles: true})); };
  mode('PDF');
  await open.settle(2);
  assert.equal(on(open, 'paper-msg').hidden, false);
  await given(open, NO_PDF);
  mode('읽기');
  await open.settle(5);
  assert.deepEqual(lines(), read, 'and back to the words');
  assert.equal(on(open, 'paper-msg').hidden, true);
  back();
  await open.settle(25);
  assert.equal(on(open, 'paper-article').hidden, false, 'the signal does not close what is being read');
  assert.equal(on(open, 'paper-msg').hidden, true);
  mode('PDF');
  await until(open, () => sheetsShown(open));
  assert.equal(sheetsShown(open), 3, 'and now there is a page to turn to');
  assert.equal(on(open, 'paper-view').hidden, false);
});

test('a page that is here is given the words that were missing, once there is a signal to ask with', async () => {
  const {open, out, back} = await tunnel({}, /fulltext/);
  out();
  await take(open, 'AAA', {rounds: 25});
  await until(open, () => /신호가 없어/.test(on(open, 'paper-where').textContent));
  assert.equal(sheetsShown(open), 3);
  assert.match(on(open, 'paper-where').textContent, /신호가 없어 본문을 가져오지 못했습니다/);
  back();
  await until(open, () => /^1 \/ \d/.test(on(open, 'paper-where').textContent));
  assert.match(on(open, 'paper-where').textContent, /^1 \/ \d+ · 1쪽/);
  assert.equal(on(open, 'paper-play').hidden, false);
  assert.equal(sheetsShown(open), 3, 'the page is left as it is');
});

test('what Zotero or the cloud itself says no to can be asked again at a press, and is not asked over and over', async () => {
  const no = {on: true};
  const {open, back} = await tunnel({answer: url => (no.on && /PDFA\/file/.test(url) ? new Response('', {status: 404}) : null)});
  await take(open, 'AAA', {rounds: 25});
  await until(open, () => trouble(open));
  assert.match(trouble(open), /PDF를 열지 못했습니다/);
  no.on = false;
  back();
  await open.settle(15);
  assert.equal(sheetsShown(open), 0, 'the signal has nothing to do with it');
  oncemore(open).dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await until(open, () => sheetsShown(open));
  assert.equal(sheetsShown(open), 3);
});

test('a paper that could not be read aloud for want of a signal is read when there is one', async () => {
  for (const how of ['online', 'press']) {
    const {open, out, back} = await tunnel();
    out();
    await take(open, 'AAA', {button: '.listen-start', rounds: 5});
    await until(open, () => on(open, 'listen').querySelector('.card'));
    const card = on(open, 'listen').querySelector('.card').textContent;
    assert.match(card, /본문을 가져오지 못했습니다.*신호가 없습니다/, 'which is not that there is nothing to read');
    assert.ok(oncemore(open, 'listen'));
    if (how === 'press') { back(''); oncemore(open, 'listen').dispatchEvent(new open.window.Event('click', {bubbles: true})); }
    else back();
    await until(open, () => said(open).length);
    assert.ok(said(open).some(line => /Retrons guard the cell/.test(line)));
    assert.equal(on(open, 'listen-bar').hidden, false);
    assert.equal(open.speech.queue.length, 0, 'it waits to be started, as when it was opened');
  }
});

test('words that never come are still waited for, with a way to ask again, and are read when they do', async () => {
  for (const how of ['late', 'online', 'press']) {
    const slow = {on: true}, {open, server, back} = await tunnel({slow: url => slow.on && /PDFA\/fulltext/.test(url)});
    const over = twenty();
    await take(open, 'AAA', {button: '.listen-start', rounds: 10});
    assert.equal(on(open, 'listen').querySelector('.card'), null);
    over();
    const card = on(open, 'listen').querySelector('.card').textContent;
    assert.match(card, /본문을 가져오는 중.*신호가 느려.*계속 기다리는 중/);
    assert.ok(oncemore(open, 'listen'));
    if (how === 'late') server.come();
    else {
      slow.on = false;
      if (how === 'online') back();
      else oncemore(open, 'listen').dispatchEvent(new open.window.Event('click', {bubbles: true}));
    }
    await until(open, () => said(open).length);
    const lines = said(open);
    assert.ok(lines.some(line => /Retrons guard the cell/.test(line)), how);
    assert.equal(on(open, 'listen').querySelector('.card'), null);
    // Nor does a signal that comes and goes afterwards start it over.
    await press(open, '#listen-play', 5);
    open.speech.start();
    const [reading] = open.speech.queue;
    server.come(); back(); over();
    await open.settle(20);
    assert.deepEqual(said(open), lines);
    assert.equal(open.speech.queue[0], reading, 'what is being read reads on');
  }
});

test('a number of the references in the text opens its window, and the touch that opens it does not close it', async () => {
  const cited = {...LEAVES, PDFA: LEAVES.PDFA.map((page, i) => (i ? page : page.map(line => line.replace(/\.$/, ' [1].'))))};
  const {open} = await shelf({mode: 'read', leaves: cited});
  await take(open, 'AAA', {rounds: 40});
  const number = open.document.querySelector('#paper-article .art-cite, #paper-article .art-sup'), pop = on(open, 'paper-cite'), body = on(open, 'paper-cite-body');
  assert.ok(number, 'there is one to press');
  // What cannot be seen does not move, and is where it was when it is seen again.
  let at = 0;
  Object.defineProperty(body, 'scrollTop', {configurable: true, get: () => at, set: to => { if (!pop.hidden) at = to; }});
  const touch = where => { for (const type of ['pointerdown', 'click']) where.dispatchEvent(new open.window.Event(type, {bubbles: true})); };
  touch(number);
  await open.settle(3);
  assert.equal(pop.hidden, false);
  assert.ok(body.querySelectorAll('.ref-card').length);
  body.scrollTop = 900;
  touch(on(open, 'paper-cite-close'));
  await open.settle(3);
  assert.equal(pop.hidden, true);
  touch(number);
  await open.settle(3);
  assert.equal(body.scrollTop, 0, 'opened again it begins at the top');
  // Anywhere else in the text puts it away, as does the number itself.
  touch(open.document.querySelector('#paper-article .art-p'));
  await open.settle(3);
  assert.equal(pop.hidden, true);
  // That there is more below is a class of its own: a bare one has a rule of its own, and made the window a line high.
  body.scrollTop = 0;
  Object.defineProperty(body, 'scrollHeight', {configurable: true, get: () => 900});
  Object.defineProperty(body, 'clientHeight', {configurable: true, get: () => 300});
  touch(number);
  await open.settle(3);
  const css = read('app.css');
  for (const name of [...body.classList].filter(name => name !== 'cite-body')) assert.doesNotMatch(css, new RegExp(`(^|[},])\\s*\\.${name}\\s*[{,]`, 'm'), `.${name} by itself is something else`);
  assert.ok(body.classList.length > 1, 'and it is said that there is more');
});

/* A file or an answer that comes in parts: `more` brings the next of them, `rest` all that is left. */
function inParts(bytes, parts = 3) {
  let to = null, at = 0;
  const step = Math.ceil(bytes.length / parts), give = n => { const next = bytes.slice(at, at + n); at += next.length; if (next.length) to.enqueue(next); if (at >= bytes.length) to.close(); };
  return {answer: () => new Response(new ReadableStream({start(c) { to = c; }})), more: () => give(step), rest: () => give(bytes.length)};
}

test('what is on its way is not said to be slow while it comes, and asked for again it goes on coming', async () => {
  const words = new TextEncoder().encode(JSON.stringify({content: LEAVES.PDFA.map(lines => lines.join('\n\n')).join('\f')}));
  for (const [what, button, screen, bytes, here] of [
    [/PDFA\/file/, '.paper-start', 'paper-msg', new Uint8Array(900).fill(65), open => sheetsShown(open) === 3],
    [/PDFA\/fulltext/, '.listen-start', 'listen', words, open => said(open).some(line => /Retrons guard the cell/.test(line))]]) {
    const asked = [], {open} = await shelf({answer: url => {
      if (!what.test(url)) return null;
      asked.push(inParts(bytes));
      return asked.at(-1).answer();
    }});
    const pass = goingBy(), card = () => on(open, screen).querySelector('.card');
    await take(open, 'AAA', {button, rounds: 15});
    assert.equal(asked.length, 1);
    for (let part = 0; part < 2; part++) {
      pass(15);
      assert.equal(card(), null, `${what}: fifteen seconds after the last of it it is still coming`);
      asked[0].more();
      await open.settle(5);
    }
    // Nothing for twenty seconds, and it is said to be slow. Pressed, what has come is kept, and nobody is asked twice.
    pass(20);
    assert.match(card().textContent, /신호가 느려.*계속 기다리는 중/, `${what}`);
    await press(open, `#${screen} .card button`, 5);
    // The words of a paper are asked for by its page as well: whoever asks waits for the same answer.
    assert.ok(asked.length <= 2, 'one beside it at the most');
    asked[0].rest();
    await until(open, () => here(open));
    assert.ok(here(open), `${what}: it is there when the rest of it is`);
    assert.equal(on(open, screen).querySelector('.card'), null);
  }
});

test('for as long as something of it comes, a file is asked for once, however often its paper is opened', async () => {
  for (const [what, bytes, here] of [
    [/PDFA\/file/, new Uint8Array(900).fill(65), open => sheetsShown(open) === 3],
    [/PDFA\/fulltext/, new TextEncoder().encode(JSON.stringify({content: LEAVES.PDFA.map(lines => lines.join('\n\n')).join('\f')})), open => /^1 \/ \d+/.test(on(open, 'paper-where').textContent)]]) {
    const asked = [], {open} = await shelf({answer: url => {
      if (!what.test(url)) return null;
      asked.push(inParts(bytes, 5));
      return asked.at(-1).answer();
    }});
    const pass = goingBy();
    for (let times = 0; times < 3; times++) {
      await take(open, 'AAA', {rounds: 15});
      assert.equal(asked.length, 1, `${what}: opened ${times + 1} times`);
      pass(15);
      asked[0].more();
      await open.settle(5);
      if (times < 2) await putBack(open);
    }
    asked[0].rest();
    await until(open, () => here(open));
    assert.ok(here(open), `${what}: and it is that one that it is opened from`);
    assert.equal(asked.length, 1);
  }
});

test('a paper being read in the Mac’s voice can be stopped from its page, though its words cannot be had', async () => {
  for (const how of ['no index', 'no answer']) {
    const {open} = await openListening({dropbox: bakedDropbox({marks: LONG_MARKS}), ...(how === 'no index' ? {fulltext: null} : {})});
    await until(open, () => voices(open).includes('맥 음성*'));
    if (how === 'no answer') { open.window.indexedDB._stores.get('text').clear(); globalThis.navigator = {userAgent: 'test', onLine: false}; }
    await press(open, '#listen-play', 10);
    const sounds = () => !open.audios.at(-1).paused;
    assert.equal(sounds(), true, 'it is being read');
    await press(open, '#listen-pdf', 40);
    assert.equal(on(open, 'paper-bar').hidden, false);
    assert.doesNotMatch(on(open, 'paper-bar').textContent, /읽어 줄 수 없습니다/, how);
    assert.equal(on(open, 'paper-play').hidden, false);
    assert.equal(on(open, 'paper-bar').classList.contains('voiceless'), false, 'with its buttons');
    assert.equal(sounds(), true, 'it was not stopped by the page');
    await press(open, '#paper-play', 5);
    assert.equal(sounds(), false, 'and here it is');
  }
});

test('a drive that stops at a paper with nothing to read is not said to be reading on the lock screen', async () => {
  const car = dashboard(), {open} = await shelf({nav: car.nav, stored: {'np.chain': '1'}, answer: url => (/PDFB\/fulltext/.test(url) ? lost() : null)}), hum = car.silence(open);
  await take(open, 'AAA', {button: '.listen-start'});
  [...open.document.querySelectorAll('#listen .sent')].at(-1).dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await press(open, '#listen-play', 5);
  open.speech.start();
  await open.settle(5);
  assert.deepEqual([car.says()[0], hum.paused], ['playing', false]);
  open.speech.finish();
  await until(open, () => on(open, 'listen').querySelector('.card'));
  await open.settle(10);
  assert.equal(on(open, 'listen-title').textContent, 'PET depolymerase landscape');
  assert.match(on(open, 'listen').querySelector('.card').textContent, /읽을 본문이 없습니다/);
  assert.notEqual(car.says()[0], 'playing');
  assert.equal(hum.paused, true, 'nor is the silence played on');
});

/* On the phone that is open, the seconds between one try and the next are tenths. */
function soon() {
  const after = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...rest) => after(fn, ms > 600 && ms < 10_000 ? ms / 10 : ms, ...rest);
}
const foot = open => on(open, 'sync-state').textContent;
test('with no signal it is not the server that is busy, and what is said about waiting is taken back', async () => {
  // A phone that has not noticed that it has none; and a server that asks to be left alone.
  for (const [language, busy, waits] of [['ko', false, /^신호를 기다리는 중/], ['en', false, /^Waiting for a signal/], ['en', true, /^The server is busy; waiting \d+ s/]]) {
    const no = {on: false};
    const {open} = await shelf({stored: {'np.lang': language}, answer: url => {
      if (!no.on || !/PDFA\/fulltext/.test(url)) return null;
      if (busy) return new Response('', {status: 503, headers: {'Retry-After': '2'}});
      throw new TypeError('Load failed');
    }});
    const rested = () => /마지막 업데이트|^Updated/.test(foot(open)), heard = new Set();
    await until(open, rested);
    soon();
    no.on = true;
    await take(open, 'AAA', {rounds: 1});
    await until(open, () => { heard.add(foot(open)); return waits.test(foot(open)); });
    assert.match(foot(open), waits, `${language}, ${busy ? 'busy' : 'no signal'}: heard ${[...heard].join(' / ')}`);
    no.on = false;
    await until(open, rested);
    assert.ok(rested(), `and not left standing: ${foot(open)}`);
  }
});

test('a phone set to English is not spoken to in Korean when there is no signal', async () => {
  // But for the name of a language, which is written in that language.
  const korean = node => [...node.querySelectorAll('*')].filter(n => !n.children.length && n.id !== 'paper-tr-lang').map(n => n.textContent).filter(text => /[가-힣]/.test(text));
  const {open, out} = await tunnel({stored: {'np.lang': 'en'}}, /PDFA|AAA\/children|\/items\?|\/deleted|\/collections/);
  out();
  soon();
  await press(open, '#btn-sync', 5);
  await until(open, () => foot(open) === 'Offline');
  assert.equal(foot(open), 'Offline');
  await take(open, 'AAA', {rounds: 30});
  await until(open, () => trouble(open));
  assert.match(trouble(open), /The PDF would not open.*Retry/);
  assert.deepEqual(korean(on(open, 'paper')), [], 'the page');
  await putBack(open);
  await take(open, 'AAA', {button: '.listen-start', rounds: 30});
  assert.match(on(open, 'listen').querySelector('.card').textContent, /The text could not be fetched.*Retry/);
  assert.deepEqual(korean(on(open, 'listen')), [], 'and where it is listened to');
});

test('what is put on the screen is asked for in the reader’s language', () => {
  const raw = [];
  for (const file of ['app.js', 'pdfview.js', 'play.js', 'list.js', 'files.js', 'translate.js']) {
    const source = read(file), line = i => source.slice(0, i).split('\n').length;
    for (const m of source.matchAll(/\.(?:textContent|innerText|placeholder|title)\s*=(?!=)\s*|setAttribute\('(?:aria-label|title|placeholder|aria-valuetext)',\s*/g)) {
      const from = m.index + m[0].length;                     // the statement, as far as it goes
      const said = source.slice(from, from + 420).split(/;[ \t]*(?:\n|\}|\/\/|[$a-z])/)[0].replace(/\/\/[^\n]*/g, '');
      const left = said.replace(/\b[tT]\('(?:[^'\\\n]|\\.)*'/g, '').replace(/\bt\([^()]*\)|\[가-힣\]/g, '').match(/[가-힣][^'`$\n]*/);
      if (left) raw.push(`${file}:${line(m.index)} ${left[0]}`);
    }
  }
  assert.deepEqual(raw, [], 'these are said in Korean whatever the phone is set to');
});

test('the list of changes is opened from the settings with a key as well as a finger', async () => {
  const {open} = await shelf();
  hold(open, {kind: 'rating', key: 'AAA', value: 4}, {kind: 'note', key: 'AAA', value: 'too long a note', refused: 413, why: 'it is too long'});
  await press(open, '#btn-settings-main', 20);
  const rows = [...open.document.querySelectorAll('#settings .set-row')].filter(row => /건 · 보기$/.test(row.textContent) && !row.hidden);
  assert.deepEqual(rows.map(row => row.textContent), ['보낼 변경 대기열1건 · 보기', '못 보낸 변경1건 · 보기']);
  for (const row of rows) {
    assert.equal(row.tagName, 'BUTTON', 'what can be pressed can be reached');
    row.dispatchEvent(new open.window.Event('click', {bubbles: true}));
    await open.settle(10);
    assert.match(open.document.querySelector('.menu.float').textContent, /못 보낸 변경.*모두 지금 보내기/);
  }
});

test('every change that waits is in the list, and a list that goes on below says so', async () => {
  const {open} = await shelf();
  hold(open, ...Array.from({length: 12}, (_, i) => ({kind: 'status', key: `P${i}`, name: `Paper ${i}`, value: 'done'})));
  // Four rows taller than the room there is for it, and scrolled as far as the test says.
  let top = 0;
  const float = node => node.classList?.contains('float');
  Object.defineProperties(open.window.HTMLElement.prototype, Object.fromEntries(Object.entries({scrollHeight: () => 616, clientHeight: () => 440, scrollTop: () => top})
    .map(([name, get]) => [name, {configurable: true, get() { return float(this) ? get() : 0; }, set() {}}])));
  await press(open, '#btn-settings-main', 20);
  [...open.document.querySelectorAll('#settings .set-row')].find(row => /12건 · 보기$/.test(row.textContent)).dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle(20);
  const menu = open.document.querySelector('.menu.float');
  assert.deepEqual([...menu.querySelectorAll('.menu-row')].map(row => (/Paper \d+/.exec(row.textContent) || [''])[0]).filter(Boolean), Array.from({length: 12}, (_, i) => `Paper ${i}`));
  assert.equal(menu.classList.contains('goes-on'), true, 'there is more of it below');
  top = 176;
  menu.dispatchEvent(new open.window.Event('scroll'));
  assert.equal(menu.classList.contains('goes-on'), false, 'and at the end there is not');
  // And the name says nothing else of what bears it: one that was taken already laid the whole list flat.
  assert.deepEqual([...read('app.css').matchAll(/^[^{}\n]*\.goes-on\b[^{}\n]*(?=\{)/gm)].map(found => found[0].trim()), ['.menu.float.goes-on::after']);
  assert.match(read('app.css'), /\.menu\.float\.goes-on::after \{[^}]*linear-gradient/);
});

test('what the app puts away is away, whatever its style says of how it is laid out', () => {
  const css = read('app.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /(^|\n)\[hidden\] \{ display:none !important; \}/);
  // And nothing outranks it.
  assert.deepEqual([...css.matchAll(/([^{}]+)\{[^{}]*display:[^;{}]*!important/g)].map(m => m[1].trim()).filter(what => what !== '[hidden]'), []);
});

test('a bar that is longer than a narrow phone is wide moves under a finger, and the way out of it stays in sight', () => {
  const css = read('app.css').replace(/\/\*[\s\S]*?\*\//g, ''), rule = what => new RegExp(`(?:^|\\n)${what.replace(/[.]/g, '\\.')} \\{([^}]*)\\}`).exec(css)?.[1] || '';
  for (const bar of ['.tr-head', '.paper-sub']) assert.match(rule(bar), /overflow-x:auto/, bar);
  assert.match(rule('.tr-head .icon-btn'), /position:sticky; inset-inline-end:0;/);
  assert.match(rule('.tr-head .icon-btn::after'), /inset:0 calc\(-1 \* var\(--right\)\)[^}]*background:/, 'and what moves goes under it, up to the edge');
  // With nothing to go under it, nothing is painted over the end of the button before it.
  assert.match(rule('.tr-head .icon-btn::after'), /opacity:0/);
  assert.match(rule('.tr-head.head-goes-on .icon-btn::after'), /opacity:1/);
  // And of the bar over a paper the buttons are what is seen first.
  assert.match(css, /@media \(max-width:619px\) \{\s*\.paper-sub \{[^}]*\}\s*\.paper-eta \{ order:1; \}/);
});

/* The Mac bakes the body alone, but a reference list that ran on without a heading is read as
   body and ends up in the file. Nothing on the phone could skip it: the file is the file. */
const REF_ENTRY = 'Doi K, Mori K, Martono H, Nagayoshi Y, Fujino Y, Tashiro K (2013) Draft genome sequence of Geobacillus kaustophilus.';
const BAKED_WITH_REFS = {...BAKED_MARKS, seconds: 13.6,
  marks: [...BAKED_MARKS.marks, {at: 9.6, seconds: 4, chapter: 0, text: REF_ENTRY}]};

test('레퍼런스는 안 읽는다 — 구운 파일에 들어있어도, 불러오면 그 자리로 간다', async () => {
  const {open} = await openListening({dropbox: bakedDropbox({marks: BAKED_WITH_REFS})});
  await open.settle();
  const lines = () => [...open.document.querySelectorAll('#listen .sent')].map(n => n.textContent);
  assert.equal(lines().length, 3, 'the three sentences of the paper');
  assert.ok(!lines().some(line => /Draft genome sequence/.test(line)), 'and not the reference list');

  // The choice is there, and it is the one a file can answer: there are no captions in a bake.
  const scope = [...open.document.querySelectorAll('#listen-what button')];
  assert.deepEqual(scope.map(b => b.textContent), ['본문만', '참고문헌까지']);
  assert.equal(scope[0].getAttribute('aria-pressed'), 'true');

  scope[1].dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.ok(lines().some(line => /Draft genome sequence/.test(line)), 'asked for, it is read');
  // And the file still lands on the right second: the sentences and the marks stayed in step.
  [...open.document.querySelectorAll('#listen .sent')].at(-1).dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle();
  assert.equal(open.audios.at(-1).currentTime, 9.6);
});

test('돌아오면 읽던 자리에서 다시 읽는다 — 파일은 건드리지 않고', async () => {
  // The phone's own voice: iOS stopped it when the app went away and said nothing about it.
  const {open} = await openListening();
  open.document.getElementById('listen-play').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  open.speech.start();
  const said = open.speech.spoken.length;
  open.speech.queue.length = 0;                     // what iOS does to a page it puts away
  open.document.dispatchEvent(new open.window.Event('visibilitychange'));
  await open.settle();
  assert.ok(open.speech.queue.length > 0, 'it is reading again rather than sitting silent');
  open.speech.start();
  assert.equal(open.speech.spoken.at(-1), open.speech.spoken[said - 1], 'and from the sentence it stopped on');

  // The file, which never stopped, is not disturbed by coming back.
  const baked = await openListening({dropbox: bakedDropbox()});
  await baked.open.settle();
  baked.open.document.getElementById('listen-play').dispatchEvent(new baked.open.window.Event('click'));
  await baked.open.settle();
  const audio = baked.open.audios.at(-1);
  audio.to(3.2);
  await baked.open.settle();
  baked.open.document.dispatchEvent(new baked.open.window.Event('visibilitychange'));
  await baked.open.settle();
  assert.equal(audio.paused, false, 'still playing');
  assert.equal(audio.currentTime, 3.2, 'and not sent back to the start of the sentence');
});

test('목소리 메뉴는 화면 밖으로 잘려 보이지 않는다', async () => {
  const open = await boot();
  await open.settle();
  const {floatPlace} = await import(new URL(`../app.js?boot=${boots}`, here));
  const view = {width: 390, height: 844};
  /* 목소리 sits at the left of its row: hanging a 196px menu off its right edge put the menu's own
     left edge 76px off the side of the phone, and the menu was cut down its side. */
  const left = floatPlace({box: {top: 600, bottom: 630, right: 120, width: 90}, wide: 196, tall: 240, view});
  assert.equal(left.left, 8);
  assert.equal(left.top, 354, 'and from that far down the screen it opens upwards, as it did before');
  // Higher up it hangs under the button it was opened from.
  const under = floatPlace({box: {top: 200, bottom: 230, right: 120, width: 90}, wide: 196, tall: 240, view});
  assert.equal(under.top, 236);
  // A button at the right edge still keeps its menu's right edge against it.
  const right = floatPlace({box: {top: 100, bottom: 130, right: 382, width: 44}, wide: 196, tall: 240, view});
  assert.equal(right.left, 186);
  // Near the foot of the screen the menu opens upwards rather than off the bottom.
  const up = floatPlace({box: {top: 700, bottom: 740, right: 382, width: 44}, wide: 196, tall: 300, view});
  assert.equal(up.top, 394);
  // And a menu wider than the phone starts on the screen instead of to the left of it.
  const huge = floatPlace({box: {top: 10, bottom: 40, right: 300, width: 60}, wide: 500, tall: 100, view});
  assert.equal(huge.left, 8);
});

test('구운 파일은 다 내려오기 전에 재생된다 — 20MB를 기다리다 목소리가 안 나오던 자리', async () => {
  const dropbox = bakedDropbox();
  const {open} = await openListening({dropbox});
  await open.settle();
  const audio = open.audios.at(-1);
  assert.ok(audio, 'there is something to play');
  assert.ok(dropbox.paths.includes('link:/논문 음성/Retron Septu defence.m4b'),
    'a link was asked for, which Dropbox serves with byte ranges');
  assert.ok(!dropbox.paths.includes('/논문 음성/Retron Septu defence.m4b'),
    'and the file itself was not fetched whole before the voice was offered');
  // The sidecar is small and still read: without it the file cannot be followed along.
  assert.ok(dropbox.paths.includes('/논문 음성/Retron Septu defence.json'));
});

test('링크를 못 받으면 예전처럼 파일을 받아서 읽는다', async () => {
  const dropbox = bakedDropbox({links: false});
  const {open} = await openListening({dropbox});
  await open.settle();
  assert.ok(dropbox.paths.includes('/논문 음성/Retron Septu defence.m4b'), 'the bytes were fetched instead');
  const row = open.document.getElementById('listen-saying');
  assert.equal(row.hidden, false, 'and the Mac’s voice is offered all the same');
});

test('맥이 읽어둔 논문은 목록에서 바로 알아볼 수 있다', async () => {
  const zotero = fakeServer();
  /* The same one listing answers for the facts and for the audio, so this costs no request of
     its own. */
  const dropbox = {handle: async (url, init = {}) => {
    if (/oauth2\/token/.test(url)) return new Response(JSON.stringify({access_token: 'AT', expires_in: 14400}), {status: 200});
    if (/files\/list_folder/.test(url)) return new Response(JSON.stringify({entries: [
      {'.tag': 'file', name: 'library.json', path_display: '/논문 음성/library.json', size: 99},
      {'.tag': 'file', name: 'Retron Septu defence.m4b', path_display: '/논문 음성/Retron Septu defence.m4b', size: 24}
    ]}), {status: 200});
    const arg = init.headers && init.headers['Dropbox-API-Arg'];
    const path = arg ? JSON.parse(arg).path : '';
    if (path.endsWith('library.json')) return new Response(JSON.stringify(FACTS), {status: 200});
    return new Response(JSON.stringify({error_summary: 'path/not_found/'}), {status: 409});
  }};
  const server = {sent: zotero.sent, fetchImpl: async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    return /dropboxapi\.com|dropbox\.com/.test(url) ? dropbox.handle(url, init) : zotero.fetchImpl(input, init);
  }};
  const open = await boot({server, stored: {'np.user': '90000001', 'np.key': 'k'.repeat(24), ...DROPBOX_LINKED}});
  await open.settle();
  await open.settle();

  const voiced = open.document.querySelector('#list .row.paper[data-key="AAA"] .voiced');
  assert.ok(voiced, 'the paper the Mac has read aloud says so');
  assert.equal(voiced.getAttribute('title'), '맥 음성 있음');
  assert.equal(open.document.querySelector('#list .row.paper[data-key="BBB"] .voiced'), null,
    'and one it has not read does not');
});

test('PDF 화면은 화면 안에 들어온다 — 바가 페이지 위를 덮지 않는다', () => {
  const css = read('app.css');
  /* A centred flex item that overflows puts its left edge out of the container's reach, so a
     zoomed page could not be panned back to its own margin. */
  assert.match(css, /\.pdf \{[^}]*align-items:flex-start/, 'the pages are laid from the start of the line');
  assert.match(css, /\.pdf \{[^}]*overflow:auto/, 'and both ways scroll');
  assert.ok(!/\.pdf \{[^}]*align-items:center/.test(css), 'nothing centres them back');
  // The player on this screen stands under the pages; on the listening screen it still floats.
  assert.match(css, /#paper-bar\.player \{[^}]*position:static/);
  assert.match(css, /\.player \{[^}]*position:absolute/, 'the transcript’s player is unchanged');
  // Where you are is shown where the folded-away bar was, not on top of the player.
  assert.match(css, /\.page-now \{[^}]*top:calc\(var\(--top\)/);
});

/* ---- what the Mac knows and Zotero does not ---- */
const FACTS = {v: 2, made: '2026-10-14T00:00:00Z',
  papers: {
    AAA: {jif: 35.11, cited: 1240, venue: 'Nature Reviews Microbiology', year: 2026, from: ['KR', 'US'], lead: 'KR',
          read: 67, page: 12, pages: 18, seconds: 3120, at: '2026-10-13', mark: 'teal'},
    BBB: {jif: 6.4, cited: 3, from: ['JP']},
    CCC: {jif: 35.11, venue: 'Nature Reviews Microbiology'}
  },
  journals: {'Nature Reviews Microbiology': {country: 'GB', h: 1845, ink: '#c6004f', inkDark: '#ff6ba6'},
             Science: {ink: '#ca2015', inkDark: '#f07b73'}}};

function factsDropbox(facts = FACTS) {
  return {handle: async (url, init = {}) => {
    if (/oauth2\/token/.test(url)) return new Response(JSON.stringify({access_token: 'AT', expires_in: 14400}), {status: 200});
    if (/files\/list_folder/.test(url)) return new Response(JSON.stringify({entries: [{'.tag': 'file', name: 'library.json', path_display: '/논문 음성/library.json', size: 99}]}), {status: 200});
    const arg = init.headers && init.headers['Dropbox-API-Arg'];
    const path = arg ? JSON.parse(arg).path : '';
    if (path.endsWith('library.json')) return new Response(JSON.stringify(facts), {status: 200});
    return new Response(JSON.stringify({error_summary: 'path/not_found/'}), {status: 409});
  }};
}

test('임팩트 팩터·인용 수·저자 국적이 라이브러리 목록에 함께 나온다', async () => {
  const zotero = fakeServer();
  const dropbox = factsDropbox();
  const server = {sent: zotero.sent, fetchImpl: async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    return /dropboxapi\.com|dropbox\.com/.test(url) ? dropbox.handle(url, init) : zotero.fetchImpl(input, init);
  }};
  const open = await boot({server, stored: {'np.user': '90000001', 'np.key': 'k'.repeat(24), ...DROPBOX_LINKED}});
  await open.settle();
  await open.settle();

  const row = open.document.querySelector('#list .row.paper[data-key="AAA"]');
  assert.ok(row, 'the paper is in the list');
  const jif = row.querySelector('.jif');
  assert.ok(jif, 'the journal figure is shown');
  assert.equal(jif.textContent, '35', 'a big figure is shown whole, not to two places');
  assert.equal(jif.getAttribute('data-band'), 'top');
  assert.match(jif.getAttribute('title'), /Nature Reviews Microbiology/);
  assert.match(row.textContent, /1,240/, 'the citation count, grouped');
  assert.equal(row.querySelector('.from').textContent, '🇰🇷🇺🇸', 'the corresponding author’s country first');
  assert.equal(row.querySelector('.from').getAttribute('title'), 'KR · US');

  // A smaller figure keeps its decimal and lands in its own band.
  const other = open.document.querySelector('#list .row.paper[data-key="BBB"]');
  assert.equal(other.querySelector('.jif').textContent, '6.4');
  assert.equal(other.querySelector('.jif').getAttribute('data-band'), 'mid');
  assert.equal(other.querySelector('.from').textContent, '🇯🇵');
});

test('그 파일이 없으면 목록은 Zotero가 준 것만 그대로 보여준다', async () => {
  const open = await boot();                       // no Dropbox at all
  await open.settle();
  const row = open.document.querySelector('#list .row.paper');
  assert.ok(row, 'the library is still drawn');
  assert.equal(row.querySelector('.jif'), null, 'nothing is invented');
  assert.equal(row.querySelector('.from'), null);
});

test('논문 시그니처 컬러와 맥에서 읽은 분량이 목록에 함께 나온다', async () => {
  const zotero = fakeServer();
  const dropbox = factsDropbox();
  const server = {sent: zotero.sent, fetchImpl: async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    return /dropboxapi\.com|dropbox\.com/.test(url) ? dropbox.handle(url, init) : zotero.fetchImpl(input, init);
  }};
  const open = await boot({server, stored: {'np.user': '90000001', 'np.key': 'k'.repeat(24), ...DROPBOX_LINKED}});
  await open.settle();
  await open.settle();

  const row = open.document.querySelector('#list .row.paper[data-key="AAA"]');
  // The journal's name wears the Mac's own ink for it, both themes' at once, and the name is still
  // the name: a search mark inside it has to survive being painted.
  const venue = row.querySelector('.meta .venue');
  assert.ok(venue, 'the journal has an element of its own now');
  // The name is the one Zotero holds; the colour is the one the Mac paints that journal in.
  assert.equal(venue.textContent, 'Science');
  assert.ok(venue.classList.contains('ink'));
  assert.equal(venue.style.getPropertyValue('--j-ink').trim(), '#ca2015');
  assert.equal(venue.style.getPropertyValue('--j-ink-d').trim(), '#f07b73');
  assert.match(row.querySelector('.meta').textContent, /^Seo · Kim · 2025 · Science$/, 'and it reads as one line');

  // How far the Mac got through it, as the same bar the voice fills.
  const bar = row.querySelector('.heard');
  assert.ok(bar, 'the share is drawn');
  assert.equal(bar.getAttribute('aria-label'), '67% 읽음', 'pages read, not sentences heard');
  assert.equal(bar.querySelector('i').style.width, '67%');
  assert.match(row.textContent, /67%/);
  assert.match(row.querySelector('.foot .muted:last-of-type').getAttribute('title'),
               /18쪽 중 12쪽까지/, 'the pages behind the figure are a press away');

  // The colour it was marked with by hand, as a dot and not a bar down the edge.
  const mark = row.querySelector('.mark');
  assert.equal(mark.getAttribute('data-mark'), 'teal');
  assert.equal(mark.getAttribute('aria-label'), '청록 표시');

  /* Zotero holds "Nat Rev Microbiol" for the third paper while the Mac's file is keyed by the full
     name: the row keeps this library's spelling and still wears that journal's colour. */
  const abbreviated = open.document.querySelector('#list .row.paper[data-key="CCC"] .meta .venue');
  assert.equal(abbreviated.textContent, 'Nat Rev Microbiol');
  assert.equal(abbreviated.style.getPropertyValue('--j-ink').trim(), '#c6004f');

  // A paper the Mac has no colour and no record for is left plain.
  const other = open.document.querySelector('#list .row.paper[data-key="BBB"]');
  assert.equal(other.querySelector('.meta .venue').textContent, 'Nature', 'the journal is still named');
  assert.equal(other.querySelector('.meta .venue.ink'), null, 'no ink is invented');
  assert.equal(other.querySelector('.mark'), null);
  assert.equal(other.querySelector('.heard'), null);
});

test('맥이 읽은 기록은 한 줄로, 이 폰이 읽은 기록 아래에 적는다', async () => {
  const i18n = await import('../i18n.js');
  const {default: EN} = await import('../en.js');
  const {macRead, dayAgo} = await import('../app.js');
  const now = new Date('2026-10-15T09:00:00');
  i18n.set(EN); i18n.use('ko');
  assert.equal(macRead({read: 67, page: 12, pages: 18, seconds: 3120, at: '2026-10-13'}, {now}),
               '맥에서 18쪽 중 12쪽까지 · 52분 읽음 · 2일 전');
  // What is not known is left out rather than guessed at.
  assert.equal(macRead({page: 4}, {now}), '맥에서 4쪽까지');
  assert.equal(macRead({read: 30}, {now}), '맥에서 30%');
  assert.equal(macRead({seconds: 30}, {now}), '', 'half a minute is not a reading record');
  assert.equal(macRead(null), '');
  assert.equal(macRead({}), '');
  assert.equal(dayAgo('2026-10-15', now), '오늘');
  assert.equal(dayAgo('2026-10-14', now), '어제');
  assert.equal(dayAgo('2026-07-01', now), '7월 1일', 'far enough back that counting days says nothing');
  assert.equal(dayAgo('not a day', now), '');
  i18n.use('en');
  assert.equal(macRead({page: 12, pages: 18, seconds: 3120, at: '2026-10-13'}, {now}),
               'On the Mac · p. 12 of 18 · read for 52 minutes · 2 days ago');
  assert.equal(dayAgo('2026-10-14', now), 'yesterday');
  i18n.use('ko');
});

test('맥이 읽은 분량도 이어서 볼 것을 고르는 데 들어간다', async () => {
  const {shareOf} = await import('../app.js');
  // Whichever road got furthest: the voice, this phone's pages, or the Mac's reader.
  assert.equal(shareOf({heard: 20, page: 3, pages: 10, read: 67}), 67);
  assert.equal(shareOf({heard: 80, read: 67}), 80);
  assert.equal(shareOf({read: 0}), 0);
  assert.equal(shareOf({read: 140}), 100, 'a figure out of range is brought back into it');
  assert.equal(shareOf({}), 0);
});

/* ---- 설정 · 앱 · 화면 ---- */
test('두 가지 다크는 같은 색을 말한다', () => {
  const css = read('app.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const auto = /@media \(prefers-color-scheme: dark\) \{\n  :root:not\(\[data-theme="light"\]\) \{([\s\S]*?)\n  \}/.exec(css)[1];
  const asked = /\n:root\[data-theme="dark"\] \{([\s\S]*?)\n\}/.exec(css)[1];
  const tokens = block => Object.fromEntries([...block.matchAll(/(--[a-z-]+):([^;]+)/g)].map(m => [m[1], m[2].trim()]));
  // Two copies of one scheme: a phone that is dark, and a reader who asked for dark. They drift
  // silently otherwise — one of the two darks would keep an old colour nobody looks at twice.
  assert.deepEqual(tokens(asked), tokens(auto));
  assert.ok(Object.keys(tokens(asked)).length > 10, 'and it is the whole scheme, not a token or two');
  // Asked for either one, the native parts are told as well.
  assert.match(css, /:root\[data-theme="light"\] \{ color-scheme: light; \}/);
  assert.match(css, /:root\[data-theme="dark"\] \{ color-scheme: dark; \}/);
  // Every rule that answers to the phone's own dark answers to the asked-for dark too.
  const autoRules = [...css.matchAll(/@media \(prefers-color-scheme: dark\) \{ :root:not\(\[data-theme="light"\]\) ([^{]+)\{/g)].map(m => m[1].trim());
  assert.ok(autoRules.length >= 3, 'the rules outside the token block are checked too');
  for (const selector of autoRules) {
    assert.match(css, new RegExp(`:root\\[data-theme="dark"\\] ${selector.replace(/[.[\]()*+?^$|\\]/g, '\\$&')}\\s*\\{`),
      `${selector} is dark when asked for, not only when the phone is`);
  }
});

test('화면을 고르면 그 자리에서 바뀌고, 기억된다', async () => {
  const open = await boot({stored: {'np.user': '90000001', 'np.key': 'k'.repeat(24)}});
  await open.settle();
  const {themeWanted, darkWanted} = await import('../app.js');
  assert.equal(themeWanted(null), 'auto');
  assert.equal(themeWanted('nonsense'), 'auto');
  assert.equal(themeWanted('dark'), 'dark');
  // 자동 is the phone's own; the other two are the reader's, whichever phone they are on.
  assert.equal(darkWanted(null, true), true);
  assert.equal(darkWanted(null, false), false);
  assert.equal(darkWanted('light', true), false, 'a dark phone, a reader who wants light');
  assert.equal(darkWanted('dark', false), true);

  const root = open.document.documentElement;
  const bar = () => [...open.document.querySelectorAll('meta[name="theme-color"]')].map(m => m.getAttribute('content'));
  assert.equal(root.getAttribute('data-theme'), null, 'it starts out following the phone');
  assert.deepEqual(bar(), ['#f1f1f5', '#000000'], 'and each bar colour keeps its own media');

  open.document.getElementById('btn-settings-main').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  const buttons = [...open.document.querySelectorAll('#settings-body .set-row')]
    .find(row => /화면/.test(row.textContent)).querySelectorAll('button');
  assert.deepEqual([...buttons].map(b => b.textContent), ['자동', '라이트', '다크']);
  assert.equal(buttons[0].getAttribute('aria-pressed'), 'true');

  buttons[2].dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(root.getAttribute('data-theme'), 'dark', 'the whole app turns on the attribute');
  assert.equal(open.storage.get('np.theme'), 'dark');
  assert.deepEqual(bar(), ['#000000', '#000000'], 'and the strip above it goes with it');
  assert.equal(buttons[2].getAttribute('aria-pressed'), 'true');
  assert.equal(buttons[0].getAttribute('aria-pressed'), 'false');

  // Back to 자동: nothing is remembered, so the phone answers again.
  buttons[0].dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(root.getAttribute('data-theme'), null);
  assert.ok(!open.storage.get('np.theme'), 'nothing is kept for the phone’s own answer');
  assert.deepEqual(bar(), ['#f1f1f5', '#000000']);

  // The page itself settles the choice before app.js runs, or a phone in the other scheme flashes.
  const html = read('index.html');
  assert.match(html, /np\.theme/);
  assert.ok(html.indexOf('np.theme') < html.indexOf('src="app.js"'), 'and it runs before the app does');
});

test('고른 화면은 PDF 페이지까지 따라간다', async () => {
  const open = await boot();
  await open.settle();
  const {darkWanted, nightWanted} = await import('../app.js');
  // 자동 is unchanged; asked for dark on a light phone, the page opens dark too.
  assert.equal(nightWanted(null, darkWanted(null, false)), false);
  assert.equal(nightWanted(null, darkWanted('dark', false)), true);
  assert.equal(nightWanted(null, darkWanted('light', true)), false);
  // What the reader said about this one page still wins over both.
  assert.equal(nightWanted('off', darkWanted('dark', false)), false);
  assert.equal(nightWanted('on', darkWanted('light', true)), true);
});

test('the bar says when the voice is one the screen can stop, and which papers do not stop', async () => {
  // iOS stops a page's own voice when the screen locks and says nothing; a baked file plays on.
  // The line belongs on the bar before the car, not in the car.
  const {screenWarning} = await import('../app.js');
  // Another test leaves the app in English; this one is about the Korean the bar shows here.
  const i18n = await import('../i18n.js');
  i18n.use('ko', {language: 'ko-KR'});
  assert.equal(screenWarning('mac', true), '', 'the Mac reading from a file needs no warning');
  assert.match(screenWarning('raw', true), /화면을 끄면 멈춥니다/);
  assert.match(screenWarning('raw', true), /맥 음성은 안 멈춥니다/, 'and says what to switch to');
  assert.match(screenWarning('raw', false), /맥이 아직 이 논문을 굽지 않았습니다/, 'with no file there is nothing to switch to');
  assert.match(screenWarning('tr', false), /화면을 끄면 멈춥니다/, 'a translation is read by the phone too');
});

test('맥이 굽는 동안 폰 목소리로 읽다가, 파일이 생기면 그 자리에서 맥 음성이 이어받는다', async () => {
  /* The Mac bakes the papers that have been read first, so a paper opened before its file existed
     usually has one minutes later. Reading the rest of it in the stand-in voice -- which iOS stops at
     the lock screen -- is the thing to avoid. */
  const has = [];
  const dropbox = bakedDropbox({has});
  const {open} = await openListening({dropbox});
  await open.settle();
  assert.equal(open.document.getElementById('listen-saying').hidden, true, 'nothing baked yet, so no choice to offer');
  open.document.getElementById('listen-play').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.ok(open.speech.queue.length > 0, 'the phone is reading it meanwhile');
  assert.match(open.document.getElementById('listen-warn').textContent, /화면을 끄면 멈춥니다/);

  // The Mac finishes it while the paper is being read, and the reader comes back to the app.
  has.push('/논문 음성/Retron Septu defence.m4b');
  open.document.dispatchEvent(new open.window.Event('visibilitychange'));
  await open.settle();

  const buttons = [...open.document.querySelectorAll('#listen-saying button')];
  assert.deepEqual(buttons.map(b => b.textContent), ['맥 음성', '폰 음성']);
  assert.equal(buttons[0].getAttribute('aria-pressed'), 'true', 'the Mac’s voice took over');
  const audio = open.audios.at(-1);
  assert.ok(audio && !audio.paused, 'and it is the file playing');
  assert.match(open.document.getElementById('toast').textContent, /맥 음성/);
  assert.equal(open.document.getElementById('listen-warn').hidden, true, 'the warning goes with it');
});

test('폰 음성을 직접 고른 논문은 파일이 생겨도 그대로 둔다', async () => {
  const has = ['/논문 음성/Retron Septu defence.m4b'];
  const dropbox = bakedDropbox({has});
  const {open} = await openListening({dropbox});
  await open.settle();
  // The reader asks for the phone's voice on this paper, by hand.
  [...open.document.querySelectorAll('#listen-saying button')][1].dispatchEvent(new open.window.Event('click'));
  await open.settle();
  open.document.getElementById('listen-play').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.ok(open.speech.queue.length > 0, 'the phone is reading');
  open.document.dispatchEvent(new open.window.Event('visibilitychange'));
  await open.settle();
  const buttons = [...open.document.querySelectorAll('#listen-saying button')];
  assert.equal(buttons[1].getAttribute('aria-pressed'), 'true', 'still the phone’s voice, as asked');
  assert.ok(open.speech.queue.length > 0);
});

test('파일을 다시 찾아보는 때: 읽는 중에 25문장마다, 이미 파일이 있거나 사람이 골랐으면 안 본다', async () => {
  const {lookDue, LOOK_EVERY} = await import('../app.js');
  const playing = {status: 'playing', index: 0};
  assert.equal(lookDue(playing, {saying: 'raw'}), true, 'nothing looked at yet');
  assert.equal(lookDue(playing, {saying: 'raw', baked: {}}), false, 'a file is already in hand');
  assert.equal(lookDue(playing, {saying: 'mac'}), false, 'the Mac is already reading');
  assert.equal(lookDue(playing, {saying: 'raw', asked: true}), false, 'the reader chose this voice');
  assert.equal(lookDue({status: 'paused', index: 0}, {saying: 'raw'}), false, 'a paper nobody is listening to can wait');
  assert.equal(lookDue({status: 'playing', index: 10}, {saying: 'raw', lookAt: 0}), false, 'ten sentences on is too soon');
  assert.equal(lookDue({status: 'playing', index: LOOK_EVERY}, {saying: 'raw', lookAt: 0}), true);
});

test('폰·iPad PDF 화면에서 그림·참고문헌·목차 내비게이터와 반응형 분할 레이아웃이 동작한다', async () => {
  const open = await boot();
  await open.settle();
  const doc = open.document;
  const guideBtn = doc.getElementById('paper-guide');
  const nav = doc.getElementById('paper-nav');
  assert.ok(guideBtn && nav, 'navigator button and panel exist in the PDF screen');
  assert.equal(nav.hidden, true);
  guideBtn.dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(nav.hidden, false, 'pressing the guide button opens the navigator');
  assert.equal(guideBtn.getAttribute('aria-expanded'), 'true');
  const tabs = [...doc.querySelectorAll('#paper-nav-tabs button')];
  assert.deepEqual(tabs.map(b => b.textContent), ['그림·표', '참고문헌', '목차']);
  assert.equal(tabs[0].getAttribute('aria-selected'), 'true');
  // Switching tabs updates aria-selected cleanly
  tabs[1].dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(tabs[1].getAttribute('aria-selected'), 'true');
  tabs[2].dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(tabs[2].getAttribute('aria-selected'), 'true');
  // Escape closes the navigator
  open.window.dispatchEvent(Object.assign(new open.window.Event('keydown'), {key: 'Escape'}));
  await open.settle();
  assert.equal(nav.hidden, true);
  assert.equal(guideBtn.getAttribute('aria-expanded'), 'false');

  // Wide screen (iPad / landscape) switches stage to horizontal split and centres PDF pages inside remaining room
  const css = read('app.css');
  assert.match(css, /@media \(min-width:860px\) \{[\s\S]*\.paper-stage \{ flex-direction:row; \}/);
  assert.match(css, /\.pdf-page \{[^}]*margin-inline:auto/);
});

test('폰에서 논문을 열면 자동으로 읽기 모드가 기본으로 켜지고, 읽기↔PDF 전환과 글자 크기 조절이 동작한다', async () => {
  const {open} = await openPdf();
  const {paperViewMode} = await import(new URL(`../app.js?boot=${boots}`, here));
  assert.equal(paperViewMode(null), 'read', 'reader mode is the default on open');
  assert.equal(paperViewMode('read'), 'read');
  assert.equal(paperViewMode('pdf'), 'pdf');

  const doc = open.document;
  const modeBtns = [...doc.querySelectorAll('#paper-mode button')];
  assert.deepEqual(modeBtns.map(b => b.textContent), ['읽기', 'PDF']);
  assert.equal(modeBtns[0].getAttribute('aria-pressed'), 'true', 'starts on 읽기 by default');
  assert.equal(doc.getElementById('paper-size').hidden, false, 'font stepper is visible in reader mode');

  // Even when the PDF file could not be fetched (no Dropbox), Zotero fulltext offers one-tap reader mode
  const fallback = doc.querySelector('#paper-msg [data-open-article]');
  assert.ok(fallback, 'offers 읽기 모드로 보기 when indexed fulltext is present');
  fallback.dispatchEvent(new open.window.Event('click'));
  await open.settle();
  const article = doc.getElementById('paper-article');
  assert.equal(article.hidden, false, 'article reader is displayed');
  assert.equal(doc.getElementById('paper-view').hidden, true, 'raw PDF view stays hidden in reader mode');
  assert.ok(article.querySelector('.art-title'), 'article header rendered');
  assert.ok(article.querySelectorAll('.art-p').length >= 1, 'reflowed readable paragraphs rendered');

  // Font size stepper updates --read and persists
  doc.getElementById('paper-font-up').dispatchEvent(new open.window.Event('click'));
  assert.equal(open.storage.get('np.read'), '1.15');
  doc.getElementById('paper-font-down').dispatchEvent(new open.window.Event('click'));
  assert.equal(open.storage.get('np.read'), '1');

  // Switching to PDF mode hides the article & font controls and remembers the choice
  modeBtns[1].dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(article.hidden, true);
  assert.equal(doc.getElementById('paper-view').hidden, false);
  assert.equal(doc.getElementById('paper-size').hidden, true);
  assert.equal(open.storage.get('np.paper.mode'), 'pdf');

  // Switching back to 읽기 restores the mobile article view
  modeBtns[0].dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(article.hidden, false);
  assert.equal(doc.getElementById('paper-view').hidden, true);
  assert.equal(open.storage.get('np.paper.mode'), 'read');

  // Escape dismisses #paper-lb -> #paper-cite -> #paper-pin -> #paper-finder one layer at a time
  const lb = doc.getElementById('paper-lb');
  const cite = doc.getElementById('paper-cite');
  const pin = doc.getElementById('paper-pin');
  const finder = doc.getElementById('paper-finder');
  lb.hidden = false; cite.hidden = false; pin.hidden = false; finder.hidden = false;
  const esc = () => open.window.dispatchEvent(Object.assign(new open.window.Event('keydown'), {key: 'Escape'}));
  esc(); assert.equal(lb.hidden, true, '1st Esc closes lightbox'); assert.equal(cite.hidden, false);
  esc(); assert.equal(cite.hidden, true, '2nd Esc closes citation popover'); assert.equal(pin.hidden, false);
  esc(); assert.equal(pin.hidden, true, '3rd Esc closes pinned figure drawer'); assert.equal(finder.hidden, false);
  esc(); assert.equal(finder.hidden, true, '4th Esc closes finder');

  // Lightbox caption tap toggles compact class for taller figure display
  const lbCap = doc.getElementById('paper-lb-cap');
  lbCap.dispatchEvent(new open.window.Event('click'));
  assert.equal(lbCap.classList.contains('lb-cap-compact'), true);
  lbCap.dispatchEvent(new open.window.Event('click'));
  assert.equal(lbCap.classList.contains('lb-cap-compact'), false);

  // Quick figure strip & responsive tap-to-open / tap-to-close figure popup
  const strip = doc.getElementById('paper-strip');
  assert.ok(strip, 'quick figure strip exists in the paper header');
  const stripFigs = [...strip.querySelectorAll('.strip-fig')];
  assert.ok(stripFigs.length >= 1, 'extracted figure appears in the quick figure strip');
  // Tapping a figure chip on phone opens the floating figure popup (lightbox)
  open.window.innerWidth = 390;
  stripFigs[0].dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(lb.hidden, false, 'tapping a figure chip pops up the figure modal');
  assert.equal(stripFigs[0].classList.contains('on'), true, 'active figure chip highlights');
  // Tapping the same figure chip again closes it cleanly
  stripFigs[0].dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(lb.hidden, true, 'tapping the same figure chip again toggles the modal closed');
  assert.equal(stripFigs[0].classList.contains('on'), false);
  // Opening and tapping the grabber or backdrop dismisses immediately
  stripFigs[0].dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(lb.hidden, false);
  doc.getElementById('paper-lb-grab').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(lb.hidden, true, 'grabber tap dismisses figure popup');
  // Pin button inside the popup switches smoothly to pinned split drawer, and pin grabber closes it
  stripFigs[0].dispatchEvent(new open.window.Event('click'));
  await open.settle();
  doc.getElementById('paper-lb-pin').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(lb.hidden, true, 'popup closes when switching to split pin');
  assert.equal(pin.hidden, false, 'split pin drawer opens');
  doc.getElementById('paper-pin-grab').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(pin.hidden, true, 'pin grabber tap closes split drawer');

  // Always-reachable bare-mode exit button closes the paper sheet cleanly
  doc.getElementById('paper').classList.add('bare');
  doc.getElementById('paper-bare-back').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(doc.getElementById('paper').hidden, true, 'bare-mode back button exits the paper');
});

test('논문 상세 화면의 연구팀 소속 확장란을 누르면 소속 기관과 국기가 바로 펼쳐진다', async () => {
  const zotero = fakeServer();
  const factsWithAffs = {
    ...FACTS,
    papers: {
      ...FACTS.papers,
      AAA: {...FACTS.papers.AAA, affs: [{n: 'University of Bristol', c: 'GB', l: 1}, {n: 'Durham University', c: 'GB'}]}
    }
  };
  const dropbox = factsDropbox(factsWithAffs);
  const server = {sent: zotero.sent, fetchImpl: async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    return /dropboxapi\.com|dropbox\.com/.test(url) ? dropbox.handle(url, init) : zotero.fetchImpl(input, init);
  }};
  const open = await boot({server, stored: {'np.user': '90000001', 'np.key': 'k'.repeat(24), ...DROPBOX_LINKED}});
  await open.settle();
  await open.settle();

  open.document.querySelector('#list .row.paper[data-key="AAA"]').dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle();
  const toggle = open.document.querySelector('#detail .aff-toggle');
  const panel = open.document.querySelector('#detail .aff-panel');
  assert.ok(toggle && panel, 'expandable affiliations section exists in detail card');
  assert.equal(panel.hidden, true, 'starts folded until tapped');
  assert.match(toggle.textContent, /University of Bristol/, 'preview names the lead institution');
  toggle.dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(panel.hidden, false, 'expands on tap');
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  const rows = [...panel.querySelectorAll('.aff-row')];
  assert.equal(rows.length, 2, 'shows every institution');
  assert.match(rows[0].textContent, /🇬🇧/);
  assert.match(rows[0].textContent, /University of Bristol/);
  assert.match(rows[0].textContent, /교신/);
  // Tapping again collapses cleanly
  toggle.dispatchEvent(new open.window.Event('click'));
  assert.equal(panel.hidden, true);
});

test('R1-R20 편의성 개선: 구역 퀵버튼 점프·이전 위치 복귀·구역 접기·세피아·미니 오디오바·확대 리셋이 동작한다', async () => {
  const {open} = await openPdf();
  const doc = open.document;
  const fallback = doc.querySelector('#paper-msg [data-open-article]');
  fallback.dispatchEvent(new open.window.Event('click'));
  await open.settle();

  // R1-R4: Major section quick-jump pills appear in #paper-strip and jumping reveals "이전 위치로"
  const jumpBtns = [...doc.querySelectorAll('#paper-strip .strip-jump')];
  assert.ok(jumpBtns.length >= 1, 'major section quick-jump buttons rendered');
  assert.ok(jumpBtns.some(b => /서론|초록|참고문헌/.test(b.textContent)), 'localized major section label shown');
  const backJump = doc.getElementById('paper-back-jump');
  assert.equal(backJump.hidden, true);
  jumpBtns[0].dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(backJump.hidden, false, 'jumping offers one-tap 이전 위치로 return pill');
  backJump.dispatchEvent(new open.window.Event('click'));
  assert.equal(backJump.hidden, true, 'tapping 이전 위치로 returns and hides pill');

  // R7: Level-1 section header folds and unfolds cleanly
  const secToggle = doc.querySelector('#paper-article .art-sec-toggle');
  assert.ok(secToggle, 'section collapse toggle exists');
  const secWrap = secToggle.closest('.art-sec');
  const secBody = secWrap.querySelector('.art-sec-body');
  secToggle.dispatchEvent(new open.window.Event('click'));
  assert.equal(secWrap.classList.contains('art-collapsed'), true);
  assert.equal(secBody.hidden, true);
  secToggle.dispatchEvent(new open.window.Event('click'));
  assert.equal(secWrap.classList.contains('art-collapsed'), false);
  assert.equal(secBody.hidden, false);

  // R8: Sepia mode toggles on #paper-article and persists
  const sepiaBtn = doc.getElementById('paper-sepia');
  sepiaBtn.dispatchEvent(new open.window.Event('click'));
  assert.equal(doc.getElementById('paper-article').classList.contains('sepia'), true);
  assert.equal(open.storage.get('np.pdf.sepia'), 'on');
  sepiaBtn.dispatchEvent(new open.window.Event('click'));
  assert.equal(doc.getElementById('paper-article').classList.contains('sepia'), false);

  // R12: Lightbox zoom shows live reset pill and resets to 1x on tap
  const stripFigs = [...doc.querySelectorAll('#paper-strip .strip-fig')];
  if (stripFigs.length) {
    open.window.innerWidth = 390;
    stripFigs[0].dispatchEvent(new open.window.Event('click'));
    await open.settle();
    const reset = doc.getElementById('paper-lb-reset');
    assert.equal(reset.hidden, true, 'reset pill stays hidden at 1x');
    doc.getElementById('paper-lb-in').dispatchEvent(new open.window.Event('click'));
    assert.equal(reset.hidden, false, 'zooming in reveals zoom readout & reset pill');
    assert.match(reset.textContent, /1\.5×/);
    reset.dispatchEvent(new open.window.Event('click'));
    assert.equal(reset.hidden, true, 'tapping reset pill returns to 1x');
    doc.getElementById('paper-lb-close').dispatchEvent(new open.window.Event('click'));
  }

  // R17: Audio bar fold toggles compact mode and persists
  const barFold = doc.getElementById('paper-bar-fold');
  const bar = doc.getElementById('paper-bar');
  barFold.dispatchEvent(new open.window.Event('click'));
  assert.equal(bar.classList.contains('compact'), true);
  assert.equal(open.storage.get('np.paper.barfold'), 'on');
  barFold.dispatchEvent(new open.window.Event('click'));
  assert.equal(bar.classList.contains('compact'), false);
});

test('polluted line-numbered titles are cleaned, confirmed via Crossref/fulltext, and DOI copy buttons sit below pills', async () => {
  const polluted = {
    key: 'MANTIS1', version: 1,
    data: {
      key: 'MANTIS1', version: 1, itemType: 'journalArticle',
      title: '1 Dual ATPase-activated DNA hemimethylation and cleavage by 2 the MANTIS defence system',
      creators: [{creatorType: 'author', firstName: 'Steven J', lastName: 'Shaw'}],
      date: '2026', DOI: '', url: '', tags: [], collections: []
    }
  };
  const base = fakeServer({
    items: [polluted],
    children: [{key: 'ATT_M1', data: {itemType: 'attachment', contentType: 'application/pdf', filename: 'shaw.pdf'}}],
    fulltext: 'bioRxiv preprint doi: https://doi.org/10.64898/2026.09.23.753747; not certified.\nAbstract\nMANTIS defends bacteria.'
  });
  const server = {
    sent: base.sent,
    async fetchImpl(url, opts) {
      if (String(url).startsWith('https://api.crossref.org/works/10.64898')) {
        return new Response(JSON.stringify({
          status: 'ok',
          message: {
            DOI: '10.64898/2026.09.23.753747',
            title: ['Dual ATPase-activated DNA hemimethylation and cleavage by the MANTIS defence system'],
            author: [{family: 'Shaw', given: 'Steven J.'}]
          }
        }), {status: 200, headers: {'Content-Type': 'application/json'}});
      }
      return base.fetchImpl(url, opts);
    }
  };
  const copied = [];
  const open = await boot({server, nav: {clipboard: {writeText: async txt => { copied.push(txt); }}}});
  await open.settle();
  const doc = open.document;

  // List row already renders the cleaned title without margin line numbers 1 and 2
  const rowTitle = doc.querySelector('#list .row h2').textContent;
  assert.equal(rowTitle, 'Dual ATPase-activated DNA hemimethylation and cleavage by the MANTIS defence system');

  // Opening detail resolves & confirms DOI from fulltext/Crossref and paints .doi-bar below .pills
  doc.querySelector('#list .row').dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle();
  await open.settle();

  const hero = doc.querySelector('#detail-body .hero');
  assert.equal(hero.querySelector('.name').textContent, 'Dual ATPase-activated DNA hemimethylation and cleavage by the MANTIS defence system');
  assert.equal(hero.querySelector('.doi').textContent, 'doi:10.64898/2026.09.23.753747');
  assert.deepEqual([...hero.querySelectorAll('.pills > *')].map(c => c.textContent), ['DOI 열기', '링크 복사', '인용 복사', 'BibTeX', 'Markdown', 'RIS']);
  const doiBar = hero.querySelector('.doi-bar');
  assert.equal(doiBar.hidden, false);
  assert.equal(doiBar.querySelector('.doi-code').textContent, '10.64898/2026.09.23.753747');
  const doiBtns = [...doiBar.querySelectorAll('.doi-btn')];
  assert.deepEqual(doiBtns.map(b => b.textContent), ['DOI 복사', 'DOI 링크 복사']);

  doiBtns[0].dispatchEvent(new open.window.Event('click'));
  doiBtns[1].dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.deepEqual(copied, [
    '10.64898/2026.09.23.753747',
    'https://doi.org/10.64898/2026.09.23.753747'
  ]);
});

test('구운 오디오북을 중간에 나갔다 다시 들어와도 초반부로 돌아가지 않고 정확히 듣던 문장부터 이어진다', async () => {
  const sixMarks = {
    title: 'Retron Septu defence', seconds: 30, audio: 'Retron Septu defence.m4b',
    chapters: [{chapter: 0, at: 0, title: 'Introduction'}],
    marks: [
      {at: 0, seconds: 4, chapter: 0, text: 'First baked sentence.'},
      {at: 4.2, seconds: 4, chapter: 0, text: 'Second baked sentence.'},
      {at: 8.4, seconds: 4, chapter: 0, text: 'Third baked sentence.'},
      {at: 12.6, seconds: 4, chapter: 0, text: 'Fourth baked sentence.'},
      {at: 16.8, seconds: 4, chapter: 0, text: 'Fifth baked sentence.'},
      {at: 21.0, seconds: 4, chapter: 0, text: 'Sixth baked sentence.'}
    ]
  };
  // Deliberately give Zotero fulltext a DIFFERENT sentence count (18 sentences vs 6 baked marks!)
  // Previously, reopening loaded raw 18 sentences at index 4 (22%) and placeAcross shrank it to 1 -> 0!
  const longFulltext = 'Introduction\n\n' + Array.from({length: 18}, (_, i) => `Long raw Zotero sentence number ${i + 1} with enough words to be read.`).join(' ');
  const {open} = await openListening({dropbox: bakedDropbox({marks: sixMarks}), fulltext: longFulltext});
  await open.settle();
  const itemKey = open.storage.get('np.last');

  // Jump to mark 4 (Fifth baked sentence, at=16.8s) and play it
  const sents = () => [...open.document.querySelectorAll('#listen .sent')];
  sents()[4].dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle();
  assert.equal(open.document.querySelector('#listen .sent[aria-current="true"]').textContent, 'Fifth baked sentence.');

  // Leave the listening screen and reopen it 3 times in a row — must stay pinned to mark 4 every time!
  for (let round = 0; round < 3; round++) {
    open.document.getElementById('listen-back').dispatchEvent(new open.window.Event('click'));
    await open.settle();
    open.document.querySelector('#detail .listen-start').dispatchEvent(new open.window.Event('click'));
    await open.settle();
    await open.settle();
    assert.equal(
      open.document.querySelector('#listen .sent[aria-current="true"]').textContent,
      'Fifth baked sentence.',
      `reopen #${round + 1} must resume exact baked mark 4 instead of shrinking toward start`
    );
  }
  // Pressing play resumes directly at 16.8s, not 0s
  open.document.getElementById('listen-play').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(open.audios.at(-1).currentTime, 16.8);

  // Also test v38 migration: only np.at + np.pct stored (no np.baked.at yet) — still lands on mark 4!
  const storedV38 = {};
  storedV38['np.at.' + itemKey] = '4';
  storedV38['np.pct.' + itemKey] = '80';
  const migrated = await openListening({dropbox: bakedDropbox({marks: sixMarks}), fulltext: longFulltext, stored: storedV38});
  await migrated.open.settle();
  assert.equal(
    migrated.open.document.querySelector('#listen .sent[aria-current="true"]').textContent,
    'Fifth baked sentence.',
    'v38 np.at+np.pct migrates directly to mark 4 without shrinking through raw fulltext'
  );
});

test('구운 파일 중간의 Nature 레퍼런스 숫자 열(1. 2. 3...)과 참고문헌 블록은 건너뛰고 Methods부터 이어 읽는다', async () => {
  const {bakedParts} = await import('../app.js');
  const natureBaked = {
    chapters: [{chapter: 0, at: 0, title: ''}, {chapter: 1, at: 5, title: '본문'}],
    marks: [
      {at: 0, seconds: 4, chapter: 0, text: 'Selective TnsC recruitment.'},
      {at: 5, seconds: 6, chapter: 1, text: 'Rational engineering of CRISPR-Cas9 enabled high-fidelity genome editors.'},
      {at: 12, seconds: 8, chapter: 1, text: 'Online content Any methods, additional references and reporting summaries are available at a DOI.'},
      {at: 21, seconds: 0.7, chapter: 1, text: '1.'},
      {at: 22, seconds: 0.7, chapter: 1, text: '2.'},
      {at: 23, seconds: 0.7, chapter: 1, text: '3.'},
      {at: 24, seconds: 10, chapter: 1, text: 'Bainton, R. J., Kubo, K. M., Feng, J. & Craig, N. L. Tn7 transposition.'},
      {at: 35, seconds: 3, chapter: 1, text: 'Cell 72, 931 to 943.'},
      {at: 39, seconds: 6, chapter: 1, text: 'Strecker, J. et al RNA-guided DNA insertion with CRISPR-associated transposases.'},
      {at: 46, seconds: 0.6, chapter: 1, text: 'Nat.'},
      {at: 47, seconds: 0.6, chapter: 1, text: 'Rev.'},
      {at: 48, seconds: 2.5, chapter: 1, text: '13, 722 to 736.'},
      {at: 52, seconds: 8, chapter: 1, text: 'Methods Plasmid construction All V. cholerae constructs were subcloned.'},
      {at: 61, seconds: 5, chapter: 1, text: '8.'},
      {at: 67, seconds: 8, chapter: 1, text: 'When two REase genes are present, enzymes are designated Type IA, Type IB, Type IC, and Type ID.'}
    ]
  };
  const body = bakedParts(natureBaked, null, {references: false});
  const texts = body.units.map(u => u.text);
  assert.ok(texts.includes('Rational engineering of CRISPR-Cas9 enabled high-fidelity genome editors.'));
  assert.ok(texts.includes('Methods Plasmid construction All V. cholerae constructs were subcloned.'), 'Methods restarts cleanly');
  assert.ok(texts.includes('When two REase genes are present, enzymes are designated Type IA, Type IB, Type IC, and Type ID.'), 'Type IA..ID body sentence is not falsely flagged');
  assert.ok(!texts.includes('1.') && !texts.includes('2.') && !texts.includes('3.'), 'bare reference-number run skipped');
  assert.ok(!texts.some(t => /Bainton|Strecker|Cell 72|Online content|Nat\.|13, 722/.test(t)), 'split Nature references skipped');

  // Garbled custom-encoded figure-axis marks are also filtered out
  const garbled = bakedParts({
    chapters: [{chapter: 0, at: 0, title: ''}],
    marks: [
      {at: 0, seconds: 3, chapter: 0, text: 'Valid sentence here.'},
      {at: 3.2, seconds: 0.4, chapter: 0, text: '.'},
      {at: 3.8, seconds: 2.0, chapter: 0, text: ", (, 7, ' / ((0 9 & < + 6 / 7:."},
      {at: 6.0, seconds: 3, chapter: 0, text: 'Next valid sentence.'}
    ]
  });
  assert.deepEqual(garbled.units.map(u => u.text), ['Valid sentence here.', 'Next valid sentence.']);
});

test('Zotero 본문 색인이 없어도 Dropbox에 구운 파일이 있으면 바로 열리고 이전 위치에서 이어진다', async () => {
  const fourMarks = {
    title: 'Retron Septu defence', seconds: 20, audio: 'Retron Septu defence.m4b',
    chapters: [{chapter: 0, at: 0, title: 'Introduction'}],
    marks: [
      {at: 0, seconds: 4, chapter: 0, text: 'Mark zero.'},
      {at: 4.2, seconds: 4, chapter: 0, text: 'Mark one.'},
      {at: 8.4, seconds: 4, chapter: 0, text: 'Mark two.'},
      {at: 12.6, seconds: 4, chapter: 0, text: 'Mark three.'}
    ]
  };
  const dropbox = bakedDropbox({marks: fourMarks});
  const stored = {'np.baked.at.AAA': JSON.stringify({i: 2, t: 8.4, n: 4})};
  const {open} = await openListening({dropbox, fulltext: null, abstract: '', stored});
  await open.settle();
  await open.settle();
  const sents = [...open.document.querySelectorAll('#listen .sent')].map(n => n.textContent);
  assert.deepEqual(sents, ['Mark zero.', 'Mark one.', 'Mark two.', 'Mark three.']);
  assert.equal(open.document.querySelector('#listen .sent[aria-current="true"]').textContent, 'Mark two.');
});

test('R1-R5: 맥 음성 필터, 정렬 방향 전환 필, 2슬롯 이어보기·닫기, 범위 선택', async () => {
  const dropbox = bakedDropbox({has: ['/논문 음성/Retron Septu defence.m4b']});
  const base = fakeServer();
  const server = {
    ...base,
    fetchImpl: (url, init) => /dropboxapi\.com/.test(String(url)) ? dropbox.handle(String(url), init) : base.fetchImpl(url, init)
  };
  const open = await boot({
    server,
    stored: {
      'np.user': '90000001', 'np.key': 'k'.repeat(24),
      ...DROPBOX_LINKED,
      'np.last': 'AAA', 'np.lastkind': 'listen', 'np.last.listen': 'AAA', 'np.last.listen.at': '2000', 'np.pct.AAA': '40',
      'np.last.read': 'BBB', 'np.last.read.at': '1000', 'np.page.BBB': '5', 'np.of.BBB': '12'
    }
  });
  await open.settle();
  const doc = open.document;
  // R3: dual-slot resume card shows primary + secondary row and dismisses cleanly
  const card = doc.querySelector('#list .resume');
  assert.ok(card, 'resume card renders');
  assert.ok(card.querySelector('.resume-sub'), 'secondary resume row renders for 2nd paper');
  card.querySelector('.resume-x').dispatchEvent(new open.window.Event('click'));
  assert.equal(doc.querySelector('#list .resume'), null, 'dismiss removes resume card for session');

  // R1: compound baked filter narrows to baked paper and shows count label
  const bakedBtn = doc.getElementById('btn-baked');
  assert.equal(bakedBtn.hidden, false);
  bakedBtn.dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(bakedBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(doc.querySelectorAll('#list .row.paper').length, 1);
  assert.match(doc.getElementById('count').textContent, /1편 · 맥 음성/);
  bakedBtn.dispatchEvent(new open.window.Event('click'));
  await open.settle();

  // R2: non-default sort shows active pill and tapping active sort flips direction
  const sortBtn = doc.getElementById('btn-sort');
  sortBtn.dispatchEvent(new open.window.Event('click'));
  [...doc.querySelectorAll('.menu.float .menu-row')].find(r => r.textContent.trim() === '별점').dispatchEvent(new open.window.Event('click'));
  assert.equal(sortBtn.classList.contains('sort-pill'), true);
  assert.match(sortBtn.textContent, /별점.*↓/);
  sortBtn.dispatchEvent(new open.window.Event('click'));
  [...doc.querySelectorAll('.menu.float .menu-row')].find(r => r.textContent.trim() === '별점').dispatchEvent(new open.window.Event('click'));
  assert.match(sortBtn.textContent, /별점.*↑/);
});

test('R6-R10: 메모 저장 시 주석 카드가 중복되지 않고 초안 복원·긴 저자 접기가 동작한다', async () => {
  const manyAuthors = {
    ...ITEMS[0],
    data: {
      ...ITEMS[0].data,
      creators: [1, 2, 3, 4, 5].map(n => ({creatorType: 'author', lastName: `Author${n}`, firstName: 'A'}))
    }
  };
  const server = fakeServer({
    items: [manyAuthors],
    children: [
      {key: 'N1', data: {itemType: 'note', note: '<p>Saved memo</p>'}},
      {key: 'A1', data: {itemType: 'annotation', annotationText: 'Key quote', annotationComment: 'My remark', annotationColor: '#ffd400', annotationPageLabel: '2', annotationSortIndex: '00002|00001'}}
    ]
  });
  const open = await boot({server, stored: {'np.user': '90000001', 'np.key': 'k'.repeat(24), 'np.draft.AAA': 'unfinished draft'}});
  await open.settle();
  const doc = open.document;
  doc.querySelector('#list .row.paper').dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle(12);
  // R7: >3 authors collapses with 외 N명 toggle
  const byMore = doc.querySelector('#detail .by-more');
  assert.ok(byMore && byMore.textContent === '외 2명');
  byMore.dispatchEvent(new open.window.Event('click'));
  assert.equal(doc.querySelector('#detail .by-more').textContent, '접기');
  // R6: annotation comment renders beside quote
  assert.equal(doc.querySelector('#detail .mark-comment').textContent, 'My remark');
  // R10: draft restored from localStorage and cleared on save; R6: saving note does not duplicate 주석 card
  const box = doc.querySelector('#detail textarea');
  assert.equal(box.value, 'unfinished draft');
  [...doc.querySelectorAll('#detail button')].find(b => b.textContent === '메모 저장').dispatchEvent(new open.window.Event('click'));
  await open.settle(12);
  assert.equal(open.storage.get('np.draft.AAA'), undefined, 'draft cleared after save');
  const markHeadings = [...doc.querySelectorAll('#detail h3')].filter(h => /주석/.test(h.textContent));
  assert.equal(markHeadings.length, 1, '주석 card is updated in place, never duplicated');
});

test('R11-R15: skipTargetBy 클램프, 맥 음성 시 폰 목소리 숨김, 구간 퀵 스트립', async () => {
  const {open} = await openListening({dropbox: bakedDropbox()});
  await open.settle();
  const {skipTargetBy} = await import(new URL(`../app.js?boot=${boots}`, here));
  const units = [0, 1, 2, 3].map(i => ({text: `Sentence ${i}.`}));
  const marks = [{at: 0}, {at: 10}, {at: 20}, {at: 30}];
  assert.equal(skipTargetBy(units, 0, 15, {rate: 1, marks}), 2, 'baked marks jump by exact seconds');
  assert.equal(skipTargetBy(units, 3, 15, {rate: 1, marks}), 3, '+15s at end clamps cleanly');
  assert.equal(skipTargetBy(units, 0, -15, {rate: 1, marks}), 0, '-15s at start clamps cleanly');
  assert.equal(open.document.getElementById('listen-voice').hidden, true, 'phone voice picker hidden while Mac baked voice plays');
  assert.equal(open.document.getElementById('listen-voice-row').hidden, true, 'and its name with it');
  assert.equal(open.document.getElementById('listen-source').textContent, '맥 음성');
});

test('R26-R30: 컬렉션 전체 초기화·스코프 점 표시·설정 파괴적 동작 2단계 확인', async () => {
  const open = await boot();
  await open.settle();
  const doc = open.document;
  const colBtn = doc.getElementById('btn-collections');
  assert.equal(colBtn.getAttribute('data-scoped'), null);
  // Pick a tag -> data-scoped="on", then pick 전체 -> resets tag cleanly
  colBtn.dispatchEvent(new open.window.Event('click'));
  await open.settle();
  [...doc.querySelectorAll('#collections .pick-chip')].find(c => /phage/.test(c.textContent)).dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(colBtn.getAttribute('data-scoped'), 'on');
  colBtn.dispatchEvent(new open.window.Event('click'));
  await open.settle();
  doc.querySelector('#collections .row.nav').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  assert.equal(colBtn.getAttribute('data-scoped'), null, '전체 resets active tag filter too');

  // R28: destructive PDF 비우기 requires 2-step confirmation
  doc.getElementById('btn-settings-main').dispatchEvent(new open.window.Event('click'));
  await open.settle();
  const clearBtn = [...doc.querySelectorAll('#settings-body .set-go')].find(b => b.textContent === 'PDF 비우기');
  clearBtn.dispatchEvent(new open.window.Event('click'));
  const confirmBtn = doc.querySelector('#settings-body .set-confirm-row .set-go.bad');
  assert.ok(confirmBtn, 'first tap arms inline confirmation instead of immediately wiping');
  assert.match(confirmBtn.textContent, /확인/);
  const cancelBtn = doc.querySelector('#settings-body .set-cancel');
  cancelBtn.dispatchEvent(new open.window.Event('click'));
  assert.equal(doc.querySelector('#settings-body .set-confirm-row'), null, 'cancel disarms confirmation');
});

test('읽기 모드에서 기존 Zotero 하이라이트·밑줄이 본문에 표시되고, 누르면 색 변경·메모·지우기가 동작한다', async () => {
  const fulltext = [
    'Introduction\n\n',
    'The defense system provided effective protection against a broad range of phages (Fig. 1A) in bacterial hosts.\n\n',
    'Figure 1. Defense activity across diverse phages.\n\n',
    'Results\n\n',
    'Expression of the operon abolished plaque formation across all tested isolates.\n'
  ].join('');
  const children = [
    ...PDF_CHILD,
    {
      key: 'M_HL', version: 4,
      data: {
        itemType: 'annotation', parentItem: 'PDF1', annotationType: 'highlight',
        annotationColor: '#ffd400',
        annotationText: 'provided effective protection against a broad range',
        annotationComment: '핵심 결과',
        annotationPageLabel: '1', annotationSortIndex: '00000|000020|00100',
        annotationPosition: JSON.stringify({pageIndex: 0, rects: [[80, 680, 280, 692]]})
      }
    },
    {
      key: 'M_UL', version: 5,
      data: {
        itemType: 'annotation', parentItem: 'PDF1', annotationType: 'underline',
        annotationColor: '#2ea8e5',
        annotationText: 'abolished plaque formation',
        annotationComment: '',
        annotationPageLabel: '1', annotationSortIndex: '00000|000180|00200',
        annotationPosition: JSON.stringify({pageIndex: 0, rects: [[80, 580, 240, 592]]})
      }
    }
  ];
  const server = fakeServer({children, fulltext});
  const open = await boot({server});
  await open.settle();
  const doc = open.document;
  // Open paper detail -> PDF 보기 -> 읽기 모드로 보기 (fallback without Dropbox PDF)
  doc.querySelector('#list .row.paper').dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle(20);
  doc.querySelector('#detail .paper-start').dispatchEvent(new open.window.Event('click'));
  await open.settle(20);
  const fallback = doc.querySelector('#paper-msg [data-open-article]');
  assert.ok(fallback, 'article fallback opens');
  fallback.dispatchEvent(new open.window.Event('click'));
  await open.settle(20);

  const artMarks = [...doc.querySelectorAll('#paper-article mark.art-mark')];
  assert.equal(artMarks.length, 2, 'both Zotero highlight and underline render directly inside Mobile Article mode');
  const hl = artMarks.find(m => m.dataset.markKey === 'M_HL');
  const ul = artMarks.find(m => m.dataset.markKey === 'M_UL');
  assert.ok(hl && !hl.classList.contains('underline') && hl.classList.contains('has-note'), 'highlight with comment wears .has-note');
  assert.ok(ul && ul.classList.contains('underline'), 'underline wears .underline');
  assert.ok(doc.querySelector('#paper-article .art-fig-link'), 'inline Fig. 1A button stays intact beside highlights');

  // Tap the highlight mark -> opens #paper-mark in 'made' mode with memo preview, 8 colour dots, 복사/메모/지우기
  hl.dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle(10);
  const bar = doc.getElementById('paper-mark');
  assert.equal(bar.hidden, false, 'tapping an article mark opens the mark bar');
  assert.equal(bar.querySelector('.mark-memo')?.textContent, '핵심 결과', 'existing memo preview shown on tap');
  assert.equal(bar.querySelectorAll('.mark-colours .dot').length, 8, 'all 8 Zotero colours offered for recolouring');
  assert.deepEqual([...bar.querySelectorAll('.mark-tools button')].map(b => b.textContent), ['복사', '메모', '지우기']);

  // Recolour to green (#5fb236) -> PATCHes Zotero and updates the rendered <mark>
  const greenDot = [...bar.querySelectorAll('.mark-colours .dot')].find(d => d.getAttribute('aria-label') === '녹색');
  greenDot.dispatchEvent(new open.window.Event('click'));
  await open.settle(20);
  const patch = server.sent.find(r => r.method === 'PATCH' && r.path === '/users/90000001/items/M_HL');
  assert.ok(patch && patch.body.annotationColor === '#5fb236', 'recolouring in article mode PATCHes Zotero');

  // Tap underline mark -> 지우기 removes it from DOM and DELETEs on Zotero
  doc.querySelector('#paper-article mark.art-mark[data-mark-key="M_UL"]').dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle(10);
  const delBtn = [...doc.querySelectorAll('#paper-mark .mark-tools button')].find(b => b.textContent === '지우기');
  delBtn.dispatchEvent(new open.window.Event('click'));
  await open.settle(20);
  assert.ok(server.sent.some(r => r.method === 'DELETE' && r.path === '/users/90000001/items/M_UL'), 'deleting in article mode DELETEs on Zotero');
  assert.equal(doc.querySelector('#paper-article mark.art-mark[data-mark-key="M_UL"]'), null, 'deleted mark unwrapped cleanly');
});

test('설정에서 Zotero 키의 쓰기 권한을 확인하고 새 키로 교체할 수 있으며, 쓰기 403은 원인을 분명히 알린다', async () => {
  const base = fakeServer({children: PDF_CHILD});
  const keys = {
    ['k'.repeat(24)]: {userID: 90000001, access: {user: {library: true, notes: true, write: false}}},
    ['w'.repeat(24)]: {userID: 90000001, access: {user: {library: true, notes: true, write: true}}}
  };
  const server = {
    sent: base.sent,
    fetchImpl: async (input, init = {}) => {
      const url = new URL(typeof input === 'string' ? input : input.url);
      const apiKey = (init.headers && init.headers['Zotero-API-Key']) || '';
      if (url.pathname === '/keys/current') {
        const info = keys[apiKey];
        if (!info) return new Response('Invalid key', {status: 403});
        return new Response(JSON.stringify(info), {status: 200, headers: {'Content-Type': 'application/json'}});
      }
      if ((init.method || 'GET') !== 'GET' && !(keys[apiKey] && keys[apiKey].access.user.write)) {
        return new Response('Write access denied', {status: 403});
      }
      return base.fetchImpl(input, init);
    }
  };
  const open = await boot({server});
  await open.settle();
  const doc = open.document;
  const {sendMark} = await import(new URL(`../app.js?boot=${boots}`, here));

  // Read-only key gets a clear write-permission 403 error on POST /items
  await assert.rejects(
    () => sendMark({attachment: 'PDF1', picked: PICKED, kind: 'highlight', colour: '#ffd400'}),
    /쓰기 권한이 없는 키/
  );

  // Open Settings -> shows '읽기 전용 (쓰기 꺼짐)' for the read-only key
  doc.getElementById('btn-settings-main').dispatchEvent(new open.window.Event('click'));
  await open.settle(20);
  assert.match(doc.getElementById('settings-body').textContent, /읽기 전용 \(쓰기 꺼짐\)/);

  // Invalid key is refused without overwriting the stored key
  const keyField = doc.querySelector('#settings-body input[type="password"]');
  const saveBtn = [...doc.querySelectorAll('#settings-body .set-go')].find(b => b.textContent === 'API 키 저장');
  keyField.value = 'bad'.repeat(8);
  saveBtn.dispatchEvent(new open.window.Event('click'));
  await open.settle(20);
  assert.equal(open.storage.get('np.key'), 'k'.repeat(24), 'invalid key never overwrites stored key');

  // Valid read+write key saves cleanly and updates status to '읽기·쓰기'
  keyField.value = 'w'.repeat(24);
  saveBtn.dispatchEvent(new open.window.Event('click'));
  await open.settle(20);
  assert.equal(open.storage.get('np.key'), 'w'.repeat(24));
  assert.match(doc.getElementById('settings-body').textContent, /읽기·쓰기/);

  // Highlight POST now succeeds with the read+write key!
  const ok = await sendMark({attachment: 'PDF1', picked: PICKED, kind: 'highlight', colour: '#ffd400'});
  assert.equal(ok.held, false);
  assert.equal(ok.saved.key, 'NNN');
});

test('번역 스플릿 뷰: 위·아래 / 나란히 / 문단별 전환, Zotero 저장 번역 재사용, 무료 자동 번역 및 설정 AI 키 저장', async () => {
  const fulltext = [
    'Introduction\n\n',
    'Bacteria have evolved diverse immune pathways to counter viral predation across natural environments.\n\n',
    'Results\n\n',
    'Expression of the operon abolished viral plaque formation across all tested clinical strains.\n'
  ].join('');
  const savedTrNote = {
    key: 'TR1',
    data: {
      itemType: 'note',
      note: '<h1>Defense Islands (KO)</h1><h2>Introduction (p. 1)</h2>'
        + '<p>Bacteria have evolved diverse immune pathways to counter viral predation across natural environments.</p>'
        + '<blockquote><p>박테리아는 자연 환경에서 바이러스 포식에 맞서 다양한 면역 경로를 진화시켰다.</p></blockquote>'
    }
  };
  const base = fakeServer({children: [...PDF_CHILD, savedTrNote], fulltext});
  let liveTrCalls = 0;
  const server = {
    sent: base.sent,
    fetchImpl: async (input, init = {}) => {
      const url = String(typeof input === 'string' ? input : input.url);
      if (url.includes('translate.googleapis.com')) {
        liveTrCalls++;
        return new Response(JSON.stringify([[['오페론 발현은 모든 시험 균주에서 바이러스 플라크 형성을 차단했다.', 'src']]]), {
          status: 200, headers: {'Content-Type': 'application/json'}
        });
      }
      if (url.includes('api.mymemory.translated.net')) {
        liveTrCalls++;
        return new Response(JSON.stringify({
          responseStatus: 200, quotaFinished: false,
          responseData: {translatedText: '오페론 발현은 모든 시험 균주에서 바이러스 플라크 형성을 차단했다.'}
        }), {status: 200, headers: {'Content-Type': 'application/json'}});
      }
      return base.fetchImpl(input, init);
    }
  };
  const open = await boot({server});
  await open.settle();
  const doc = open.document;
  open.window.innerWidth = 390;

  // Open paper -> fallback article mode
  doc.querySelector('#list .row.paper').dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle(20);
  doc.querySelector('#detail .paper-start').dispatchEvent(new open.window.Event('click'));
  await open.settle(20);
  doc.querySelector('#paper-msg [data-open-article]').dispatchEvent(new open.window.Event('click'));
  await open.settle(20);

  // Tap 번역 button -> opens Top/Bottom (위·아래) split view on phone
  const trBtn = doc.getElementById('paper-tr');
  trBtn.dispatchEvent(new open.window.Event('click'));
  await open.settle(30);
  const stage = doc.getElementById('paper-stage');
  const pane = doc.getElementById('paper-tr-pane');
  assert.equal(pane.hidden, false, 'translation split pane opens');
  assert.equal(stage.classList.contains('tr-stack'), true, 'phone defaults to Top/Bottom (위·아래) split');
  assert.equal(doc.getElementById('paper-tr-layout').textContent, '위·아래');
  const cards = [...doc.querySelectorAll('#paper-tr-body .tr-block')];
  assert.equal(cards.length, 2, 'both article paragraphs rendered in split translation pane');
  assert.match(cards[0].textContent, /박테리아는 자연 환경에서/, 'saved Zotero translation note reused immediately');
  assert.match(cards[1].textContent, /오페론 발현은/, 'untranslated second paragraph translated live');
  assert.ok(liveTrCalls >= 1, 'live translation ran only for paragraphs missing from saved Zotero note');

  // Cycle layout: 위·아래 -> 나란히 -> 문단별 -> 위·아래
  const layoutBtn = doc.getElementById('paper-tr-layout');
  layoutBtn.dispatchEvent(new open.window.Event('click'));
  await open.settle(15);
  assert.equal(stage.classList.contains('tr-side'), true, 'switched to Side-by-Side (나란히) split');
  assert.equal(layoutBtn.textContent, '나란히');

  layoutBtn.dispatchEvent(new open.window.Event('click'));
  await open.settle(15);
  assert.equal(pane.classList.contains('inline-bar'), true, 'switched to Interleaved (문단별) bilingual mode');
  assert.equal(layoutBtn.textContent, '문단별');
  const inlineCards = [...doc.querySelectorAll('#paper-article .art-tr')];
  assert.equal(inlineCards.length, 2, 'interleaved Korean cards sit directly below each English paragraph');
  assert.match(inlineCards[0].textContent, /박테리아는 자연 환경에서/);

  // Close translation split cleanly
  doc.getElementById('paper-tr-close').dispatchEvent(new open.window.Event('click'));
  await open.settle(10);
  assert.equal(pane.hidden, true);
  assert.equal(doc.querySelectorAll('#paper-article .art-tr').length, 0, 'inline translations cleared on close');

  // Settings optional AI translation key
  doc.getElementById('paper-back').dispatchEvent(new open.window.Event('click'));
  await open.settle(10);
  doc.getElementById('back').dispatchEvent(new open.window.Event('click'));
  await open.settle(10);
  doc.getElementById('btn-settings-main').dispatchEvent(new open.window.Event('click'));
  await open.settle(15);
  assert.match(doc.getElementById('settings-body').textContent, /무료 자동 번역/);
  const trKeyRow = [...doc.querySelectorAll('#settings-body .set-field')]
    .find(r => r.querySelector('.what')?.textContent === 'AI 키 (선택)');
  const trKeyField = trKeyRow.querySelector('input');
  const trSaveBtn = [...doc.querySelectorAll('#settings-body .set-go')].find(b => b.textContent === '번역 키 저장');
  trKeyField.value = 'AIza' + 'g'.repeat(30);
  trSaveBtn.dispatchEvent(new open.window.Event('click'));
  await open.settle(15);
  assert.equal(open.storage.get('np.tr.key'), 'AIza' + 'g'.repeat(30));
  assert.match(doc.getElementById('settings-body').textContent, /Gemini/);
});

test('다중 사용자 Zotero 키 단독 자동 연결 및 Google Drive OAuth·PDF 열람·홈 화면 전달이 동작한다', async () => {
  // 1) New user leaves user ID blank and pastes only Zotero API key -> auto-resolves userID via /keys/current
  const zotero = fakeServer({children: LINKED_CHILD, fulltext: FULLTEXT});
  const baseServer = {
    sent: zotero.sent,
    async fetchImpl(input, init = {}) {
      const u = typeof input === 'string' ? input : input.url;
      if (u.endsWith('/keys/current')) {
        const key = (init.headers || {})['Zotero-API-Key'] || '';
        if (key === 'z'.repeat(24)) {
          return new Response(JSON.stringify({userID: 90000001, access: {user: {library: true, notes: true, write: true}}}), {status: 200});
        }
        return new Response('Forbidden', {status: 403});
      }
      return zotero.fetchImpl(input, init);
    }
  };
  const fresh = await boot({server: baseServer, stored: {}});
  await fresh.settle();
  fresh.document.getElementById('setup-user').value = '';
  fresh.document.getElementById('setup-key').value = 'z'.repeat(24);
  fresh.document.getElementById('setup-go').dispatchEvent(new fresh.window.Event('click'));
  await fresh.settle(15);
  assert.equal(fresh.storage.get('np.user'), '90000001', 'resolved user ID automatically from Zotero API key');
  assert.equal(fresh.document.getElementById('main').hidden, false, 'opened library without manually typing user ID');

  // 2) Google Drive OAuth token return (#access_token=...&state=gdrive:...) + opening linked PDF from Google Drive
  const gdriveHits = [];
  const gdServer = {
    sent: zotero.sent,
    async fetchImpl(input, init = {}) {
      const u = typeof input === 'string' ? input : input.url;
      if (u.startsWith('https://www.googleapis.com/drive/v3/about')) {
        return new Response(JSON.stringify({user: {emailAddress: 'researcher@lab.org'}}), {status: 200});
      }
      if (u.startsWith('https://www.googleapis.com/drive/v3/files/GD_PDF_1')) {
        gdriveHits.push('download:GD_PDF_1');
        return new Response(new Uint8Array(4096).fill(1), {status: 200});
      }
      if (u.startsWith('https://www.googleapis.com/drive/v3/files')) {
        const q = new URL(u).searchParams.get('q') || '';
        gdriveHits.push(q);
        if (/mimeType = 'application\/vnd\.google-apps\.folder'/.test(q) && /name = 'Zotero'/.test(q)) {
          return new Response(JSON.stringify({files: [{id: 'GD_DIR_ZOT', name: 'Zotero'}]}), {status: 200});
        }
        if (/mimeType = 'application\/vnd\.google-apps\.folder'/.test(q) && /Defense system/.test(q)) {
          return new Response(JSON.stringify({files: [{id: 'GD_DIR_SUB', name: 'Defense system'}]}), {status: 200});
        }
        if (/'GD_DIR_SUB' in parents/.test(q) && /seo\.pdf/.test(q)) {
          return new Response(JSON.stringify({files: [{id: 'GD_PDF_1', name: 'seo.pdf', size: '4096'}]}), {status: 200});
        }
        return new Response(JSON.stringify({files: []}), {status: 200});
      }
      return baseServer.fetchImpl(input, init);
    }
  };
  const open = await boot({
    server: gdServer,
    stored: {
      'np.user': '90000001', 'np.key': 'k'.repeat(24),
      'np.gd.client': 'CID.apps.googleusercontent.com',
      'np.gd.state': 'gdrive:teststate',
      'np.gd.base': '/Zotero'
    },
    hash: '#state=gdrive%3Ateststate&access_token=GD_ACCESS_TOK&token_type=Bearer&expires_in=3600'
  });
  await open.settle(20);
  assert.equal(open.storage.get('np.gd.access'), 'GD_ACCESS_TOK', 'saved Google Drive access token from OAuth hash');
  assert.equal(open.storage.get('np.gd.hint'), 'researcher@lab.org', 'remembered Google account email for re-auth');
  assert.ok(!String(open.location.hash || '').includes('access_token'), 'wiped Google Drive token from URL hash');

  // Settings reflects Google Drive linked status with email
  open.document.getElementById('btn-settings-main').dispatchEvent(new open.window.Event('click'));
  await open.settle(10);
  assert.match(open.document.getElementById('settings-body').textContent, /연결됨 · researcher@lab\.org/);
  // Home Screen key carrying includes Google Drive client/base/nonce but omits ephemeral 1-hour access token
  const carryBtn = [...open.document.querySelectorAll('#settings-body .set-go')].find(b => b.textContent === '키까지 함께 담기');
  carryBtn.dispatchEvent(new open.window.Event('click'));
  await open.settle(5);
  assert.match(open.location.hash, /gc=CID\.apps\.googleusercontent\.com/, 'carryKeys includes Google Drive Client ID');
  assert.match(open.location.hash, /&n=[0-9a-f]+/, 'carryKeys embeds one-time pairing nonce');
  assert.ok(!/ga=/.test(open.location.hash), 'carryKeys does not bake short-lived access tokens into Home Screen URL');
  const carriedHash = open.location.hash;

  // Close settings and open paper PDF -> fetched from Google Drive API v3!
  open.document.getElementById('settings-back').dispatchEvent(new open.window.Event('click'));
  await open.settle(10);
  open.document.querySelector('#list .row').dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle(15);
  open.document.querySelector('#detail .paper-start').dispatchEvent(new open.window.Event('click'));
  await open.settle(25);
  assert.ok(gdriveHits.includes('download:GD_PDF_1'), 'linked PDF was downloaded from Google Drive');

  // Home Screen app restores Google Drive connection from carried hash (first launch only)
  const home = await boot({server: gdServer, stored: {}, hash: carriedHash});
  await home.settle(10);
  assert.equal(home.storage.get('np.gd.client'), 'CID.apps.googleusercontent.com');
  assert.equal(home.storage.get('np.gd.base'), '/Zotero');
  assert.equal(home.storage.get('np.gd.hint'), 'researcher@lab.org');

  // Crafted #k= link or Home Screen cold relaunch must NEVER overwrite an already-configured account or accept XSS keys
  const kept = await boot({
    server: gdServer,
    stored: {'np.user': '90000001', 'np.key': 'newkey123456789012345678'},
    hash: '#k=oldkey123456789012345678&u=99999999'
  });
  await kept.settle(10);
  assert.equal(kept.storage.get('np.user'), '90000001', 'existing user is not overwritten by link hash');
  assert.equal(kept.storage.get('np.key'), 'newkey123456789012345678', 'existing key is preserved across relaunch');

  const xss = await boot({stored: {}, hash: '#k=%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E&u=90000001&d=SECRET_DB&gr=SECRET_GD'});
  await xss.settle(5);
  assert.equal(xss.storage.has('np.key'), false, 'malformed/XSS key in link hash is rejected');
  assert.equal(xss.location.hash, '', 'P2-5: malformed #k= link still wipes secrets from address bar');
});

test('v49 queue stability: stable Zotero-Write-Token replay, 412 dedup, refused POST set aside, 403 hold, and online write superseding queue', async () => {
  const signal = {on: true};
  const postTokens = [];
  let postMode = 'ok';
  const base = fakeServer({signal});
  const server = {
    sent: base.sent,
    fetchImpl: async (input, init = {}) => {
      const url = new URL(typeof input === 'string' ? input : input.url);
      if ((init.method || 'GET') === 'POST' && url.pathname === '/users/90000001/items') {
        const tok = (init.headers && (init.headers['Zotero-Write-Token'] || init.headers['zotero-write-token'])) || '';
        postTokens.push(tok);
        if (!signal.on) throw new TypeError('Load failed');
        if (postMode === '412') return new Response('', {status: 412});
        if (postMode === 'failed_400') {
          postMode = 'ok';
          return new Response(JSON.stringify({successful: {}, failed: {'0': {code: 400, message: 'parent deleted'}}}), {status: 200});
        }
        if (postMode === '403') return new Response('Forbidden', {status: 403});
      }
      return base.fetchImpl(input, init);
    }
  };
  const open = await boot({server});
  await open.settle(12);
  const {sendMark} = await import(new URL(`../app.js?boot=${boots}`, here));

  // P1-1: Offline highlight records stable Zotero-Write-Token and reuses exact token on replay; 412 counts as already sent
  signal.on = false;
  const PICK = {text: 'retron defence', pageIndex: 0, pageLabel: '1', pageHeight: 800, offset: 5, rects: [[10, 700, 120, 712]]};
  const held1 = await sendMark({attachment: 'PDF1', picked: PICK});
  assert.equal(held1.held, true);
  assert.ok(held1.queueId, 'P2-13: sendMark returns queueId for offline highlight');
  const q1 = [...open.window.indexedDB._stores.get('queue').values()];
  assert.equal(q1.length, 1);
  assert.match(q1[0].token, /^[0-9a-f]{32}$/, 'stores 32-hex write token on queue row');
  assert.equal(postTokens[0], q1[0].token, 'initial POST attempt used the exact same token stored in queue');

  signal.on = true;
  postMode = '412';
  open.document.getElementById('held').dispatchEvent(new open.window.Event('click'));
  await open.settle(15);
  assert.equal(postTokens[1], q1[0].token, 'replay reused identical Zotero-Write-Token');
  assert.equal(open.window.indexedDB._stores.get('queue').size, 0, '412 on POST treated as already accepted and removed from queue');

  // P1-2: Refused POST (HTTP 200 with failed.0) is set aside and the next queued write flushed instead of wedging
  signal.on = false;
  await sendMark({attachment: 'GONE_PDF', picked: PICK});
  await sendMark({attachment: 'GOOD_PDF', picked: {...PICK, offset: 40, rects: [[10, 650, 120, 662]]}});
  assert.equal(open.window.indexedDB._stores.get('queue').size, 2);
  signal.on = true;
  postMode = 'failed_400';
  open.document.getElementById('held').dispatchEvent(new open.window.Event('click'));
  await open.settle(20);
  assert.deepEqual(queued(open).map(row => [row.value.parentItem, row.refused]), [['GONE_PDF', 400]],
    'bad refused POST was set aside and subsequent write succeeded');
  open.window.indexedDB._stores.get('queue').clear();

  // 403 still pauses flush and preserves offline work
  signal.on = false;
  await sendMark({attachment: 'PDF1', picked: {...PICK, offset: 80, rects: [[10, 600, 120, 612]]}});
  signal.on = true;
  postMode = '403';
  open.document.getElementById('held').dispatchEvent(new open.window.Event('click'));
  await open.settle(15);
  assert.equal(open.window.indexedDB._stores.get('queue').size, 1, '403 keeps queued write until write access is enabled');
  open.window.indexedDB._stores.get('queue').clear();

  // P2-14: Direct online status change drops older superseded queued status write of same queueKey
  open.document.querySelector('#list .row').dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle(10);
  signal.on = false;
  const doneBtn = [...open.document.querySelectorAll('#detail .status-bar button, #detail .seg button')].find(b => b.textContent === '완료');
  const readBtn = [...open.document.querySelectorAll('#detail .status-bar button, #detail .seg button')].find(b => b.textContent === '읽는 중');
  assert.ok(doneBtn && readBtn, 'detail sheet exposes status buttons');
  doneBtn.dispatchEvent(new open.window.Event('click'));
  // PATCH retries once after 700-950ms backoff before queuing offline.
  for (let i = 0; i < 30 && !/저장해 두었습니다/.test(say(open)); i++) {
    await new Promise(r => realAfter(r, 60));
  }
  assert.equal(open.window.indexedDB._stores.get('queue').size, 1, 'offline status change queued');
  signal.on = true;
  readBtn.dispatchEvent(new open.window.Event('click'));
  await open.settle(15);
  assert.equal(open.window.indexedDB._stores.get('queue').size, 0, 'superseded queued status write removed after direct online PATCH');
});

test('v49 structural improvements: file_meta mirror, O(log N) scroll binary search, offline memo & reload restore, dual-cloud audio, carryKeys cleanup, account switch', async () => {
  const signal = {on: true};
  let dropboxAudioHits = 0, gdriveAudioHits = 0;
  const markRow = {
    key: 'M1', version: 5,
    data: {
      key: 'M1', version: 5, itemType: 'annotation', parentItem: 'PDF1',
      annotationType: 'highlight', annotationColor: '#ffd400',
      annotationText: 'retron defence', annotationComment: 'initial',
      annotationSortIndex: '00000|000010|00000',
      annotationPosition: JSON.stringify({pageIndex: 0, rects: [[10, 700, 120, 712]]})
    }
  };
  const attRow = {
    key: 'PDF1', version: 2,
    data: {key: 'PDF1', itemType: 'attachment', parentItem: 'AAA', linkMode: 'imported_file', contentType: 'application/pdf', filename: 'paper.pdf'}
  };
  let releaseOldSync = null;
  let holdOldSync = false;
  const base = fakeServer({signal, children: k => (k === 'AAA' ? [attRow, markRow] : [])});
  const server = {
    sent: base.sent,
    fetchImpl: async (input, init = {}) => {
      const url = new URL(typeof input === 'string' ? input : input.url);
      if (url.pathname === '/keys/current') {
        const k = (init.headers && init.headers['Zotero-API-Key']) || '';
        const uid = k.startsWith('acct2') ? 99999999 : 90000001;
        return new Response(JSON.stringify({userID: uid, access: {user: {library: true, write: true, notes: true}}}), {status: 200});
      }
      if (url.hostname === 'api.dropboxapi.com') {
        if (url.pathname.includes('list_folder')) dropboxAudioHits++;
        return new Response(JSON.stringify({entries: [], has_more: false}), {status: 200});
      }
      if (url.hostname === 'www.googleapis.com') {
        if (url.pathname.includes('/drive/v3/files')) gdriveAudioHits++;
        return new Response(JSON.stringify({files: []}), {status: 200});
      }
      if (url.pathname.startsWith('/users/99999999/collections')) {
        return new Response(JSON.stringify([]), {status: 200, headers: {'Total-Results': '0', 'Last-Modified-Version': '7'}});
      }
      if (url.pathname.startsWith('/users/99999999/items')) {
        const row2 = {key: 'NEW1', version: 7, data: {key: 'NEW1', version: 7, itemType: 'journalArticle', title: 'Second Account Paper', date: '2026', creators: [], tags: [], collections: [], extra: ''}};
        return new Response(JSON.stringify([row2]), {status: 200, headers: {'Total-Results': '1', 'Last-Modified-Version': '7'}});
      }
      if (holdOldSync && url.pathname === '/users/90000001/items') {
        await new Promise(resolve => { releaseOldSync = resolve; });
      }
      return base.fetchImpl(input, init);
    }
  };
  const open = await boot({
    server,
    stored: {
      'np.user': '90000001', 'np.key': 'k'.repeat(24),
      'np.db.app': 'DBAPP', 'np.db.refresh': 'DBREF', 'np.db.access': 'DBACC', 'np.db.until': String(Date.now() + 1e7),
      'np.gd.client': 'GDCLI', 'np.gd.access': 'GDACC', 'np.gd.until': String(Date.now() + 1e7),
      'np.at.AAA': '12', 'np.page.AAA': '3', 'np.art.at.AAA': '{"page":3}', 'np.recent': '["retron"]'
    }
  });
  await open.settle(20);
  const {lastTopAtOrAbove, firstBottomAtOrBelow, saveMarkComment, applyPendingMarks, sendMark} =
    await import(new URL(`../app.js?boot=${boots}`, here));

  // #24: O(log N) binary search measures far fewer than N bounding rects on 1024 nodes
  let reads = 0;
  const nodes = Array.from({length: 1024}, (_, i) => ({
    id: i,
    getBoundingClientRect() { reads++; return {top: i * 40, bottom: i * 40 + 32}; }
  }));
  assert.equal(lastTopAtOrAbove(nodes, 40 * 733 + 5).id, 733);
  assert.ok(reads <= 12, `expected <= 12 layout reads on 1024 nodes, got ${reads}`);
  reads = 0;
  assert.equal(firstBottomAtOrBelow(nodes, 40 * 512 + 10).id, 512);
  assert.ok(reads <= 12, `expected <= 12 layout reads on 1024 nodes, got ${reads}`);

  // #29: Offline annotation memo edit queues without reverting & flushes PATCH when online
  open.document.querySelector('#list .row').dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle(15);
  signal.on = false;
  await saveMarkComment('M1', 'offline insight');
  const qComment = [...open.window.indexedDB._stores.get('queue').values()];
  assert.equal(qComment.length, 1);
  assert.equal(qComment[0].kind, 'comment');
  assert.equal(qComment[0].value.comment, 'offline insight');
  // Also queue an offline highlight and verify applyPendingMarks restores it without crashing
  const PICK = {text: 'queued highlight', pageIndex: 0, pageLabel: '1', pageHeight: 800, offset: 22, rects: [[10, 680, 120, 692]]};
  await sendMark({attachment: 'PDF1', picked: PICK});
  await applyPendingMarks('PDF1');

  signal.on = true;
  open.document.getElementById('held').dispatchEvent(new open.window.Event('click'));
  await open.settle(20);
  assert.equal(open.window.indexedDB._stores.get('queue').size, 0, 'queued comment + mark flushed when online');
  const commentPatch = base.sent.find(r => r.method === 'PATCH' && r.path === '/users/90000001/items/M1');
  assert.ok(commentPatch && commentPatch.body.annotationComment === 'offline insight', 'flushed annotationComment PATCH');

  // #17: Opening PDF populates lightweight file_meta (without blob bytes) and PDF 비우기 clears both
  open.document.querySelector('#detail .paper-start').dispatchEvent(new open.window.Event('click'));
  await open.settle(20);
  const metaRows = [...open.window.indexedDB._stores.get('file_meta').values()];
  assert.equal(metaRows.length, 1, 'file_meta mirrored cached PDF');
  assert.equal(metaRows[0].bytes, undefined, 'file_meta stores size/at without PDF blob bytes');
  assert.equal(metaRows[0].size, 900);

  // Settings: #27 dual-cloud audio switch, P2-6 cloudTag omits implicit Drive, P2-4 pagehide clears #k= & updates message
  open.document.getElementById('paper-back').dispatchEvent(new open.window.Event('click'));
  await open.settle(8);
  open.document.querySelector('#detail button[aria-label="뒤로"]').dispatchEvent(new open.window.Event('click'));
  await open.settle(8);
  open.document.getElementById('btn-settings-main').dispatchEvent(new open.window.Event('click'));
  await open.settle(12);
  const settingsText = open.document.getElementById('settings-body').textContent;
  assert.match(settingsText, /음성 클라우드/, '#27: dual-cloud audio selector shown when both clouds linked');

  const beforeGd = gdriveAudioHits;
  const gdAudioBtn = [...open.document.querySelectorAll('#settings-body nav[aria-label="음성 클라우드"] button')].find(b => b.textContent === 'Google Drive');
  gdAudioBtn.dispatchEvent(new open.window.Event('click'));
  await open.settle(12);
  assert.equal(open.storage.get('np.cloud.audio'), 'gdrive');
  assert.ok(gdriveAudioHits > beforeGd, 'switching audio cloud queries Google Drive');

  const carryBtn = [...open.document.querySelectorAll('#settings-body .set-go')].find(b => b.textContent === '키까지 함께 담기');
  carryBtn.dispatchEvent(new open.window.Event('click'));
  await open.settle(5);
  const saidMsg = open.document.querySelector('#settings-body .msg');
  assert.ok(!/Google Drive 연결까지/.test(saidMsg.textContent), 'P2-6: implicit-only Drive token is not advertised as carried');
  assert.match(open.location.hash, /k=/);
  open.window.dispatchEvent(new open.window.Event('pagehide'));
  await open.settle(5);
  assert.equal(open.location.hash, '', 'P2-4: pagehide clears #k= secrets from address bar');
  assert.match(saidMsg.textContent, /다시 눌러 주세요/, 'P2-4: status text informs user key was cleared');

  // Clear PDFs empties both files and file_meta
  const clearBtn = [...open.document.querySelectorAll('#settings-body .set-go')].find(b => b.textContent === 'PDF 비우기');
  clearBtn.dispatchEvent(new open.window.Event('click'));
  await open.settle(5);
  const confirmClear = [...open.document.querySelectorAll('#settings-body .set-confirm-row .set-go')][0];
  confirmClear.dispatchEvent(new open.window.Event('click'));
  await open.settle(12);
  assert.equal(open.window.indexedDB._stores.get('files').size, 0);
  assert.equal(open.window.indexedDB._stores.get('file_meta').size, 0, '#17: PDF 비우기 also clears file_meta');

  // P1-3 & P2-9: Switching accounts mid-sync drops stale sync, wipes per-paper storage, and fetches full new library
  open.window.indexedDB._stores.get('files').set('OLD_F', {key: 'OLD_F', bytes: new Uint8Array(10), size: 10, at: 1});
  // One change of the old account's still waiting, and one the database would not take, noted beside the key.
  hold(open, {kind: 'status', key: 'AAA', value: 'done'});
  open.storage.set('np.held', JSON.stringify({'rating:BBB': {id: 'rating:BBB', kind: 'rating', key: 'BBB', value: 5, at: 2}}));
  holdOldSync = true;
  open.document.getElementById('btn-sync').dispatchEvent(new open.window.Event('click'));
  await open.settle(8);
  const keyBox = [...open.document.querySelectorAll('#settings-body input[type="password"]')][0];
  keyBox.value = 'acct2key1234567890123456';
  const saveKey = [...open.document.querySelectorAll('#settings-body .set-go')].find(b => b.textContent === 'API 키 저장');
  saveKey.dispatchEvent(new open.window.Event('click'));
  await open.settle(10);
  holdOldSync = false;
  if (releaseOldSync) releaseOldSync();
  await open.settle(25);
  assert.equal(open.storage.get('np.user'), '99999999');
  assert.equal(open.storage.has('np.at.AAA'), false, 'P2-9: cleared old per-paper listen progress');
  assert.equal(open.storage.has('np.page.AAA'), false, 'P2-9: cleared old per-paper page number');
  assert.equal(open.storage.has('np.art.at.AAA'), false, 'and the words it was left at');
  assert.equal(open.storage.has('np.recent'), false, 'P2-9: cleared old recent searches');
  assert.equal(open.window.indexedDB._stores.get('files').size, 0, 'P2-9: cleared old cached PDFs');
  assert.deepEqual([waiting(open), open.storage.has('np.held'), base.sent.filter(r => r.path.startsWith('/users/99999999') && r.method !== 'GET')],
    [0, false, []], 'and nothing that was meant for the old library is sent to the new one');
  const syncedKeys = [...open.window.indexedDB._stores.get('items').keys()];
  assert.deepEqual(syncedKeys, ['NEW1'], 'P1-3: stale sync dropped and new account full sync populated clean library');
  assert.equal(open.storage.get('np.version'), '7', 'P1-3: version reflects new account, not old in-flight sync');
});

test('v50 auth durability: IndexedDB backup/restore, storage.persist, Keychain form attributes, standalone key copy, and non-premature carryKeys wipe', async () => {
  let persistCalls = 0;
  let copied = '';
  const open = await boot({
    stored: {
      'np.user': '90000001',
      'np.key': 'zotkey123456789012345678',
      'np.db.app': 'DBAPP',
      'np.db.refresh': 'DBREF',
      'np.db.base': '/Zotero'
    },
    nav: {
      standalone: true,
      storage: {persist: async () => { persistCalls++; return true; }},
      clipboard: {writeText: async text => { copied = text; }}
    }
  });
  await open.settle(15);
  assert.ok(persistCalls >= 1, 'requests navigator.storage.persist() when signed in');
  const authRow = open.window.indexedDB._stores.get('auth').get('session');
  assert.equal(authRow.data['np.user'], '90000001');
  assert.equal(authRow.data['np.key'], 'zotkey123456789012345678');
  assert.equal(authRow.data['np.db.refresh'], 'DBREF');

  // If iOS clears localStorage while IndexedDB survives, restoreAuth recovers session transparently
  open.storage.clear();
  const {restoreAuth} = await import(new URL(`../app.js?boot=${boots}`, here));
  assert.equal(await restoreAuth(), true);
  assert.equal(open.storage.get('np.user'), '90000001');
  assert.equal(open.storage.get('np.key'), 'zotkey123456789012345678');
  assert.equal(open.storage.get('np.db.refresh'), 'DBREF');

  // Standalone Home Screen app exposes 키 복사 so keys can always be backed up
  open.document.getElementById('btn-settings-main').dispatchEvent(new open.window.Event('click'));
  await open.settle(10);
  const copyBtn = [...open.document.querySelectorAll('#settings-body .set-go')].find(b => b.textContent === '키 복사');
  assert.ok(copyBtn, 'standalone Home Screen settings provides Copy key button');
  copyBtn.dispatchEvent(new open.window.Event('click'));
  await open.settle(5);
  assert.equal(copied, '90000001:zotkey123456789012345678');

  // Setup screen exposes standard password-manager / iCloud Keychain form fields
  const form = open.document.getElementById('setup-form');
  assert.equal(form.tagName, 'FORM');
  assert.equal(open.document.getElementById('setup-user').getAttribute('autocomplete'), 'username');
  assert.equal(open.document.getElementById('setup-key').getAttribute('autocomplete'), 'current-password');

  // Safari carryKeys keeps #k= across visibilitychange and wipes via manual button
  const safari = await boot({stored: {'np.user': '90000001', 'np.key': 'zotkey123456789012345678'}});
  await safari.settle(10);
  safari.document.getElementById('btn-settings-main').dispatchEvent(new safari.window.Event('click'));
  await safari.settle(10);
  const carryBtn = [...safari.document.querySelectorAll('#settings-body .set-go')].find(b => b.textContent === '키까지 함께 담기');
  carryBtn.dispatchEvent(new safari.window.Event('click'));
  await safari.settle(5);
  assert.match(safari.location.hash, /k=zotkey123456789012345678/);
  Object.defineProperty(safari.document, 'visibilityState', {value: 'visible', configurable: true});
  safari.document.dispatchEvent(new safari.window.Event('visibilitychange'));
  await safari.settle(5);
  assert.match(safari.location.hash, /k=zotkey123456789012345678/, 'does not wipe carried key prematurely on visibilitychange');
  const wipeBtn = [...safari.document.querySelectorAll('#settings-body button')].find(b => b.textContent === '주소에서 키 지우기');
  assert.ok(wipeBtn, 'provides explicit Clear key from address button');
  wipeBtn.dispatchEvent(new safari.window.Event('click'));
  await safari.settle(5);
  assert.equal(safari.location.hash, '', 'manual button clears #k= immediately');

  // Saved Home Screen icon with same nonce can still self-heal when np.key was wiped
  const healed = await boot({
    stored: {'np.paired.n': 'abcdef123456'},
    hash: '#k=zotkey123456789012345678&u=90000001&n=abcdef123456'
  });
  await healed.settle(10);
  assert.equal(healed.storage.get('np.key'), 'zotkey123456789012345678', 'self-heals when localStorage lost np.key');
});

test('v51 guards: backup JSON export/parse, OPFS fallback restore, manifest stability, and zero Zotero key deletion in source', async () => {
  // 1) Static invariant: nothing in the phone app may wipe np.user, np.key, localStorage, or IDB auth store
  for (const name of ['app.js', 'files.js', 'sw.js', 'translate.js']) {
    const src = read(name);
    assert.ok(!/localStorage\.clear\s*\(/.test(src), `${name} must never call localStorage.clear()`);
    assert.ok(!/removeItem\s*\(\s*(?:KEYS\.(?:user|key)|['"]np\.(?:user|key)['"])/.test(src), `${name} must never delete Zotero user/key`);
    assert.ok(!/DB\.clear\s*\(\s*['"]auth['"]\s*\)/.test(src), `${name} must never clear IndexedDB auth mirror`);
  }

  // 2) Static invariant: freeze manifest identity fields so future changes do not trigger iOS PWA storage resets
  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.equal(manifest.name, 'Zotero Link');
  assert.equal(manifest.short_name, 'Zotero Link');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.lang, 'en');

  // 3) Full backup JSON export & parse (also accepts carried #k= URLs and rejects invalid payloads)
  const opfsFiles = new Map();
  const fakeDir = {
    async getFileHandle(name, opts = {}) {
      if (!opfsFiles.has(name) && !opts.create) throw new Error('NotFound');
      return {
        async createWritable() {
          let buf = '';
          return {async write(s) { buf += s; }, async close() { opfsFiles.set(name, buf); }};
        },
        async getFile() { return {async text() { return opfsFiles.get(name) || ''; }}; }
      };
    }
  };
  const open = await boot({
    stored: {
      'np.user': '90000001',
      'np.key': 'zotkey123456789012345678',
      'np.db.app': 'DBAPP',
      'np.db.refresh': 'DBREF',
      'np.gd.client': 'GDC',
      'np.gd.refresh': 'GDR',
      'np.tr.key': 'AIza' + 'a'.repeat(35)
    },
    nav: {storage: {persist: async () => true, getDirectory: async () => fakeDir}}
  });
  await open.settle(15);
  const {exportAuthBackup, parseAuthBackup, restoreAuth} = await import(new URL(`../app.js?boot=${boots}`, here));
  const json = exportAuthBackup();
  const parsed = parseAuthBackup(json);
  assert.equal(parsed['np.user'], '90000001');
  assert.equal(parsed['np.key'], 'zotkey123456789012345678');
  assert.equal(parsed['np.db.refresh'], 'DBREF');
  assert.equal(parsed['np.gd.refresh'], 'GDR');
  assert.equal(parsed['np.tr.key'], 'AIza' + 'a'.repeat(35));

  const fromUrl = parseAuthBackup('https://jaeyoonsung.github.io/zotero-plugins/phone/#k=zotkey123456789012345678&u=90000001&d=DBREF2');
  assert.equal(fromUrl['np.db.refresh'], 'DBREF2');
  assert.equal(parseAuthBackup('not-a-backup'), null);
  assert.equal(parseAuthBackup('{"data":{"np.user":"abc","np.key":"short"}}'), null);

  // 4) Even if BOTH localStorage AND IndexedDB auth are wiped, OPFS mirror restores session
  assert.ok(opfsFiles.has('zoterolink-auth.json'), 'wrote OPFS auth mirror');
  open.storage.clear();
  open.window.indexedDB._stores.get('auth').clear();
  assert.equal(await restoreAuth(), true, 'recovered session from OPFS when localStorage + IDB were empty');
  assert.equal(open.storage.get('np.key'), 'zotkey123456789012345678');
  assert.equal(open.storage.get('np.db.refresh'), 'DBREF');

  // 5) Pasting backup JSON into #setup restores Zotero + Dropbox + Google Drive on connect
  const base = fakeServer();
  const setup = await boot({
    stored: {},
    server: {
      sent: base.sent,
      fetchImpl: async (input, init = {}) => {
        const u = new URL(typeof input === 'string' ? input : input.url);
        if (u.pathname === '/keys/current') {
          return new Response(JSON.stringify({userID: 90000001, access: {user: {library: true, write: true, notes: true}}}), {status: 200});
        }
        return base.fetchImpl(input, init);
      }
    },
    nav: {clipboard: {readText: async () => json}}
  });
  await setup.settle(10);
  setup.document.getElementById('setup-paste').dispatchEvent(new setup.window.Event('click'));
  await setup.settle(8);
  assert.equal(setup.document.getElementById('setup-user').value, '90000001');
  assert.equal(setup.document.getElementById('setup-key').value, 'zotkey123456789012345678');
  setup.document.getElementById('setup-go').dispatchEvent(new setup.window.Event('click'));
  await setup.settle(15);
  assert.equal(setup.storage.get('np.db.refresh'), 'DBREF', 'restored Dropbox refresh token from backup JSON');
  assert.equal(setup.storage.get('np.gd.refresh'), 'GDR', 'restored Google Drive refresh token from backup JSON');
  assert.equal(setup.storage.get('np.tr.key'), 'AIza' + 'a'.repeat(35), 'restored AI translation key from backup JSON');
  assert.equal(setup.document.getElementById('setup').hidden, true);
  assert.equal(setup.document.getElementById('main').hidden, false);
});

test('v53 Settings diagnostics: shows live audio, library.json metadata, missing folder status, and 1-tap suggested folder fix', async () => {
  const base = fakeServer();
  const server = {
    sent: base.sent,
    fetchImpl: async (input, init = {}) => {
      const url = new URL(typeof input === 'string' ? input : input.url);
      if (url.hostname === 'api.dropboxapi.com') {
        if (url.pathname.endsWith('/files/list_folder')) {
          const req = JSON.parse(init.body || '{}');
          if (req.path === '/논문 음성') {
            return new Response(JSON.stringify({
              entries: [
                {'.tag': 'file', name: 'A.m4b', path_display: '/논문 음성/A.m4b', size: 100},
                {'.tag': 'file', name: 'B.m4b', path_display: '/논문 음성/B.m4b', size: 100},
                {'.tag': 'file', name: 'library.json', path_display: '/논문 음성/library.json', size: 80}
              ],
              has_more: false
            }), {status: 200});
          }
          if (req.path === '/Zotero') {
            return new Response('{"error_summary":"path/not_found/"}', {status: 409});
          }
          if (req.path === '/0.Personal folder/0. Zotero') {
            return new Response(JSON.stringify({
              entries: [{'.tag': 'file', name: 'p1.pdf'}, {'.tag': 'file', name: 'p2.pdf'}],
              has_more: true
            }), {status: 200});
          }
        }
        if (url.pathname.endsWith('/files/search_v2')) {
          return new Response(JSON.stringify({
            matches: [{metadata: {metadata: {'.tag': 'folder', name: '0. Zotero', path_display: '/0.Personal folder/0. Zotero'}}}]
          }), {status: 200});
        }
      }
      if (url.hostname === 'content.dropboxapi.com') {
        return new Response(JSON.stringify({papers: {AAA: {if: 45}, BBB: {if: 60}, CCC: {if: 20}}, journals: {}}), {status: 200});
      }
      return base.fetchImpl(input, init);
    }
  };
  const open = await boot({
    server,
    stored: {
      'np.user': '90000001', 'np.key': 'k'.repeat(24),
      'np.db.app': 'APP1', 'np.db.refresh': 'RT', 'np.db.access': 'AT',
      'np.db.until': String(Date.now() + 1e7),
      'np.db.base': '/Zotero'
    }
  });
  await open.settle(20);
  const {probeSummary} = await import(new URL(`../app.js?boot=${boots}`, here));
  assert.equal(probeSummary({state: 'missing'}).dot, 'off');
  assert.equal(probeSummary({state: 'empty'}).dot, 'warn');
  assert.match(probeSummary({state: 'ok', pdfs: 12, hasMore: true}).text, /PDF 12\+개/);

  open.document.getElementById('btn-settings-main').dispatchEvent(new open.window.Event('click'));
  await open.settle(20);
  const body = open.document.getElementById('settings-body');
  assert.match(body.textContent, /맥 음성\s*2편/, 'shows loaded audio file count');
  assert.match(body.textContent, /메타 정보\s*3편 반영/, 'shows loaded library.json count');
  assert.match(body.textContent, /폴더 상태\s*폴더 없음 · 경로 확인/, 'flags nonexistent /Zotero folder clearly');

  // One-tap suggested folder button fixes dropbox.base and re-probes to green OK!
  const pickBtn = [...body.querySelectorAll('.set-picks button')].find(b => b.textContent === '/0.Personal folder/0. Zotero');
  assert.ok(pickBtn, 'offers 1-tap suggested folder pill');
  pickBtn.dispatchEvent(new open.window.Event('click'));
  await open.settle(20);
  assert.equal(open.storage.get('np.db.base'), '/0.Personal folder/0. Zotero');
  assert.match(body.textContent, /폴더 상태\s*정상 · PDF 2\+개/, 're-probes immediately and turns OK');
});

test('v54 iPad: Master-Detail split view, native Zotero ink posting & offline queue, and unified keyboard shortcuts', async () => {
  const base = fakeServer();
  const open = await boot({
    server: base,
    stored: {'np.user': '90000001', 'np.key': 'k'.repeat(24)}
  });
  await open.settle(20);
  const {isMasterDetail, routeShortcut, sendInk} = await import(new URL(`../app.js?boot=${boots}`, here));

  // 1) Pure routeShortcut covers every iPad Magic Keyboard & Mac Safari context cleanly (including Korean IME)
  assert.equal(routeShortcut({key: 'f', metaKey: true}, {top: 'paper', inInput: true}), 'find');
  assert.equal(routeShortcut({key: 'ㄹ', code: 'KeyF', metaKey: true}, {top: 'paper', inInput: true}), 'find');
  assert.equal(routeShortcut({key: 'k', metaKey: true}, {top: 'main'}), 'search');
  assert.equal(routeShortcut({key: 'k', metaKey: true}, {top: 'detail', splitDetail: true}), 'search');
  assert.equal(routeShortcut({key: 'k', metaKey: true}, {top: 'detail', splitDetail: false}), '');
  assert.equal(routeShortcut({key: 'z', metaKey: true}, {top: 'paper', inkOn: true}), 'undo-ink');
  assert.equal(routeShortcut({key: 'ㅋ', code: 'KeyZ', metaKey: true}, {top: 'paper', inkOn: true}), 'undo-ink');
  assert.equal(routeShortcut({key: 'z', metaKey: true}, {top: 'paper', inkOn: true, inInput: true}), '', 'Cmd+Z in text input never undoes ink');
  assert.equal(routeShortcut({key: 'z', metaKey: true}, {top: 'paper', inkOn: false}), '');
  assert.equal(routeShortcut({key: 'p'}, {top: 'paper', paperMode: 'pdf'}), 'toggle-ink');
  assert.equal(routeShortcut({key: 'ㅔ', code: 'KeyP'}, {top: 'paper', paperMode: 'pdf'}), 'toggle-ink');
  assert.equal(routeShortcut({key: 'p'}, {top: 'paper', paperMode: 'read'}), '');
  assert.equal(routeShortcut({key: 't'}, {top: 'paper'}), 'toggle-tr');
  assert.equal(routeShortcut({key: 'ㅅ', code: 'KeyT'}, {top: 'paper'}), 'toggle-tr');
  assert.equal(routeShortcut({key: 'g'}, {top: 'paper'}), 'toggle-guide');
  assert.equal(routeShortcut({key: 'm'}, {top: 'paper'}), 'toggle-mode');
  assert.equal(routeShortcut({key: '+'}, {top: 'paper'}), 'zoom-in');
  assert.equal(routeShortcut({key: '-'}, {top: 'paper'}), 'zoom-out');
  assert.equal(routeShortcut({key: '0'}, {top: 'paper'}), 'zoom-reset');
  assert.equal(routeShortcut({key: 'ArrowRight'}, {top: 'paper', paperMode: 'pdf', readingAudio: false}), 'page-next');
  assert.equal(routeShortcut({key: 'ArrowRight'}, {top: 'paper', paperMode: 'pdf', readingAudio: true}), 'audio-next');
  assert.equal(routeShortcut({key: ' '}, {top: 'paper', paperMode: 'pdf', readingAudio: false}), 'scroll-down');
  assert.equal(routeShortcut({key: ' ', shiftKey: true}, {top: 'paper', paperMode: 'pdf', readingAudio: false}), 'scroll-up');
  assert.equal(routeShortcut({key: 'PageDown'}, {top: 'paper', paperMode: 'read'}), 'scroll-down');
  assert.equal(routeShortcut({key: 'PageUp'}, {top: 'paper', paperMode: 'read'}), 'scroll-up');
  assert.equal(routeShortcut({key: ' '}, {top: 'paper', paperMode: 'pdf', readingAudio: true}), 'play-toggle');
  assert.equal(routeShortcut({key: 'ArrowDown'}, {top: 'main', canSplit: true}), 'list-next');
  assert.equal(routeShortcut({key: 'ArrowDown'}, {top: 'main', canSplit: false}), '', 'narrow screens keep native arrow scroll');
  assert.equal(routeShortcut({key: 'j'}, {top: 'detail', splitDetail: true}), 'list-next');
  assert.equal(routeShortcut({key: 'ㅓ', code: 'KeyJ'}, {top: 'detail', splitDetail: true}), 'list-next');
  assert.equal(routeShortcut({key: 'k'}, {top: 'detail', splitDetail: true}), 'list-prev');
  assert.equal(routeShortcut({key: 'r'}, {top: 'main'}), 'sync');
  assert.equal(routeShortcut({key: '/'}, {top: 'main'}), 'search');
  assert.equal(routeShortcut({key: '/'}, {top: 'main', inInput: true}), '');
  assert.equal(routeShortcut({key: 'Escape'}, {top: 'paper', inInput: true}), 'escape');

  // 2) Master-Detail split view activates at >= 900px: #main stays interactive (!inert), switching papers updates in place
  open.window.innerWidth = 1180;
  const rows = [...open.document.querySelectorAll('#list .row.paper')];
  assert.ok(rows.length >= 2, 'at least two papers rendered in list');
  rows[0].dispatchEvent(new open.window.Event('click', {bubbles: true}));
  await open.settle(15);
  assert.equal(isMasterDetail(), true, 'Master-Detail active at 1180px');
  assert.equal(open.document.body.classList.contains('split-detail'), true);
  assert.equal(open.document.getElementById('main').hasAttribute('inert'), false, '#main stays interactive in split mode');
  assert.equal(open.document.getElementById('detail').getAttribute('aria-modal'), 'false');
  assert.equal(rows[0].classList.contains('current'), true, 'active row highlighted');

  // ArrowDown steps to the next paper in place without leaving Master-Detail
  const firstKey = open.document.getElementById('detail-body').dataset.key;
  open.window.dispatchEvent(Object.assign(new open.window.Event('keydown'), {key: 'ArrowDown', preventDefault() {}}));
  await open.settle(15);
  const secondKey = open.document.getElementById('detail-body').dataset.key;
  assert.notEqual(secondKey, firstKey, 'ArrowDown switched to next paper');
  assert.equal(isMasterDetail(), true);

  // Opening a full-screen sheet (Settings) over split detail keeps body.split-detail intact (no #main reflow) while making #main inert
  open.document.getElementById('btn-settings-main').dispatchEvent(new open.window.Event('click'));
  await open.settle(12);
  assert.equal(open.document.body.classList.contains('split-detail'), true, 'keeps split-detail layout under full-screen sheet to avoid list reflow');
  assert.equal(isMasterDetail(), false, 'active top sheet is settings, not detail');
  assert.equal(open.document.getElementById('main').hasAttribute('inert'), true, '#main is inert behind settings');
  open.document.getElementById('settings-back').dispatchEvent(new open.window.Event('click'));
  await open.settle(12);
  assert.equal(isMasterDetail(), true, 'closing settings returns cleanly to split detail');
  assert.equal(open.document.getElementById('main').hasAttribute('inert'), false);

  // Rotating down to iPhone/iPad Portrait (< 900px) cleanly exits split mode and makes #main inert
  open.window.innerWidth = 390;
  open.window.dispatchEvent(new open.window.Event('resize'));
  await open.settle(8);
  assert.equal(isMasterDetail(), false);
  assert.equal(open.document.body.classList.contains('split-detail'), false);
  assert.equal(open.document.getElementById('main').hasAttribute('inert'), true, 'below 900px #main is modal-inert behind #detail');

  // 3) sendInk posts native Zotero annotationType:'ink' payload with Zotero-Write-Token
  const sent = await sendInk({
    attachment: 'ATT1', colour: '#ff6666', width: 2.5,
    pageIndex: 0, pageLabel: '1', paths: [[72, 700, 180, 680, 260, 710]], pageHeight: 792
  });
  assert.equal(sent.held, false);
  assert.equal(sent.body.annotationType, 'ink');
  assert.equal(sent.body.parentItem, 'ATT1');
  const pos = JSON.parse(sent.body.annotationPosition);
  assert.equal(pos.pageIndex, 0);
  assert.equal(pos.width, 2.5);
  assert.deepEqual(pos.paths, [[72, 700, 180, 680, 260, 710]]);
  const postCall = base.sent.find(s => s.method === 'POST' && /\/items$/.test(s.path) && Array.isArray(s.body) && s.body[0]?.annotationType === 'ink');
  assert.ok(postCall, 'posted ink annotation to Zotero /items');
  assert.ok(postCall.headers['Zotero-Write-Token'], 'carried Zotero-Write-Token for idempotency');

  // 4) Offline ink queues cleanly instead of throwing
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
  try {
    const offline = await sendInk({
      attachment: 'ATT1', colour: '#2ea8e5', width: 4.5,
      pageIndex: 1, pageLabel: '2', paths: [[50, 500, 120, 520]], pageHeight: 792
    });
    assert.equal(offline.held, true, 'queued ink write when offline');
    assert.ok(offline.queueId, 'assigned IndexedDB queueId for undo/sync');
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('a silent question about a queued translation releases sync and the writes behind it after forty seconds', async () => {
  const {open, zotero} = await translatedAs([]);
  await translateAll(open);
  await withoutSignal(zotero, () => saveTranslation(open));
  hold(open, {kind: 'status', key: 'BBB', value: 'done', at: Date.now() + 1000});
  const pass = goingBy();
  let asked = 0;
  zotero.how = ({method, path}) => method === 'GET' && /AAA\/children/.test(path) ? (asked++, new Promise(() => {})) : null;
  await syncNow(open, 50);
  pass(20);
  await open.settle(10);
  pass(20);
  await open.settle(40);
  assert.deepEqual([asked, syncing(open), waiting(open)], [2, false, 2]);
  zotero.how = null;
  await sendNow(open, 60);
  assert.deepEqual([waiting(open), statusTags(zotero.row('BBB'))], [0, ['/done']]);
});

test('a refused memo survives both another memo and removal of its mark', async () => {
  const made = await living(), words = 'on the train';
  const open = await bothAt(WAYS[1], made, memo(words), mac => mac.edit('MARKAAA', {annotationComment: 'Mac', ...macsAt(5)}),
    next => /못 보낸/.test(chip(next)));
  const left = () => queued(open).filter(row => row.refused).map(row => row.value.comment);
  await memo('more')(open);
  await until(open, () => made.mark().annotationComment === 'more', 5);
  assert.deepEqual(left(), [words]);
  await touch(open);
  tap(open, '#paper-mark', '지우기');
  await until(open, () => !made.zotero.row('MARKAAA'), 8);
  await open.settle(20);
  assert.deepEqual(left(), [words]);
});

test('a multiline draft stays over the article and PDF, survives Escape and a restart, and goes with the mark', async () => {
  for (const view of ['read', 'pdf']) {
    const first = await opening(), words = 'Part one\n\nsecond-\npart';
    const edit = async ({open, come}) => {
      lettered();
      if (view === 'pdf') { come(); await open.settle(30); await turnTo(open, 'pdf'); }
      await (view === 'pdf' ? holdOnPage : holdWords)(open, PIECE);
      tap(open, '#paper-mark', '메모');
      return open.document.querySelector('.mark-note-input');
    };
    const input = await edit(first), {open, zotero} = first;
    assert.equal(input.tagName, 'TEXTAREA');
    input.value = words;
    input.dispatchEvent(new open.window.Event('input'));
    on(open, view === 'pdf' ? 'paper-view' : 'paper-article').dispatchEvent(new open.window.Event('click'));
    first.come();
    await open.settle(30);
    assert.equal(open.document.querySelector('.mark-note-input')?.value, words);
    input.dispatchEvent(Object.assign(new open.window.Event('keydown', {bubbles: true}), {key: 'Escape'}));
    assert.ok(on(open, 'paper-mark').hidden && !on(open, 'paper').hidden);
    const other = await opening({start: ({zotero, ...args}) => shelf({...args,
      stored: {'np.user': OTHERS.user, 'np.key': OTHERS.key,
        ...Object.fromEntries([...open.storage].filter(([key]) => key.startsWith('np.markDraft.')))},
      zotero: {sent: zotero.sent, fetchImpl: (url, options) =>
        zotero.fetchImpl(String(url).replace(OTHERS.user, '90000001'), options)}
    })});
    assert.equal((await edit(other)).value, '', 'another account cannot read this draft');
    other.come();
    const back = await opening({zotero, start: anew(open)});
    const restored = await edit(back);
    assert.equal(restored.value, words);
    restored.value = '';
    restored.dispatchEvent(new back.open.window.Event('input'));
    assert.ok(![...back.open.storage.values()].includes(words));
    restored.value = words;
    restored.dispatchEvent(new back.open.window.Event('input'));
    tap(back.open, '#paper-mark', '메모 저장');
    back.come();
    await until(back.open, () => lineIn(zotero).length, 8);
    await back.open.settle(20);
    assert.equal(lineIn(zotero)[0][1], words);
    assert.ok(![...back.open.storage.values()].includes(words));
  }
});

test('editing a multiline Mac memo preserves its blank lines', async () => {
  const words = 'first\n\nsecond', {open, mark} = await living({before: z => z.mac.edit('MARKAAA', {annotationComment: words})});
  await touch(open);
  tap(open, '#paper-mark', '메모');
  const input = open.document.querySelector('.mark-note-input');
  assert.equal(input.value, words);
  input.value += '.';
  tap(open, '#paper-mark', '메모 저장');
  await open.settle(40);
  assert.equal(mark().annotationComment, words + '.');
});

test('a v58 colour change need not make the memo on the same mark a conflict', async () => {
  for (const changed of [false, true]) {
    const {open, mark, zotero} = await living({before: z => z.mac.edit('MARKAAA', {annotationComment: 'old memo'})});
    const version = zotero.row('MARKAAA').version, key = 'MARKAAA';
    hold(open, {kind: 'recolour', key, value: {key, version, colour: '#2ea8e5'}},
      {kind: 'comment', key, value: {key, version, comment: 'corrected'}});
    if (changed) zotero.mac.edit(key, {annotationComment: 'Mac'});
    await sendNow(open, 60);
    assert.deepEqual([mark().annotationColor, mark().annotationComment, waiting(open)], ['#2ea8e5', changed ? 'Mac' : 'corrected', Number(changed)]);
  }
});

test('sync leaves the pieces of a Mac voice that is still coming in', async () => {
  const {open, idb, big} = await longVoice(11, {stops: 9, how: 'hangs'});
  await until(open, () => piecesOf(idb).length === 2, 10);
  await syncNow(open, 60);
  assert.equal(piecesOf(idb).length, 2);
  big.stops = Infinity;
  big.go();
  await until(open, () => isKept(idb), 10);
  assert.deepEqual([piecesOf(idb).length, big.asked], [3, 1]);
});

async function lostMarkWithMemo() {
  const {open, zotero} = await living({mode: 'read'});
  lose(zotero, 'POST');
  await asksFor(open, PIECE, 'check this');
  await until(open, () => waits(open), 6);
  assert.equal(marksIn(zotero, 'highlight').length, 1);
  tap(open, '#paper-mode', 'PDF');
  await open.settle(20);
  open.document.querySelector('#paper-view .pdf-page').getBoundingClientRect = () => ({left: 0, top: 0, right: 612, bottom: 792, width: 612, height: 792});
  const [[l, b, r, t]] = JSON.parse(queued(open)[0].value.annotationPosition).rects;
  on(open, 'paper-view').dispatchEvent(Object.assign(new open.window.Event('click', {bubbles: true}), {clientX: (l + r) / 2, clientY: 792 - (b + t) / 2}));
  await open.settle(5);
  return {open, zotero};
}

test('rubbing out a mark offline after a lost answer carries its memo through the next flush', async () => {
  const {open, zotero} = await lostMarkWithMemo();
  await withoutSignal(zotero, async () => {
    tap(open, '#paper-mark', '지우기');
    await until(open, () => queued(open).some(row => row.kind === 'unmark') && waits(open), 10);
  });
  assert.deepEqual(queued(open).find(row => row.kind === 'unmark').known, ['check this']);
  await sendNow(open, 60);
  assert.deepEqual([waiting(open), marksIn(zotero, 'highlight')], [0, []]);
});

test('a mark rubbed out after a lost answer knows its own memo', async () => {
  const {open, zotero} = await lostMarkWithMemo();
  tap(open, '#paper-mark', '지우기');
  await until(open, () => !waiting(open), 6);
  await open.settle(20);
  assert.deepEqual(marksIn(zotero, 'highlight'), []);
});

test('a refused comment explains what Send again does, including a refusal from an older build', async () => {
  const {open} = await living();
  hold(open, {kind: 'comment', key: 'MARKAAA', value: {comment: 'here'}, refused: 412, why: 'Refresh'});
  await listOf(open);
  await choose(open, menuSays(open).find(row => /^주석 메모/.test(row)));
  assert.match(menuSays(open)[0], /다시 보내기.*아래에 이어/);
});

test('a read-only switch reports unsent changes and lets the reader clear only those after confirmation', async () => {
  const {open, use} = await twoAccounts({write: false});
  hold(open, {kind: 'note', key: 'P1', value: 'private words', refused: 413});
  await use(OTHERS);
  assert.match(say(open), /쓰기 권한.*앞 계정/);
  const row = () => open.document.querySelector('#settings .previous-writes');
  assert.match(row().textContent, /앞 계정.*1건.*지우기/);
  assert.ok(!row().textContent.includes('private words'));
  hold(open, {kind: 'note', key: 'Q1', value: 'still here', refused: 413});
  row().click();
  tap(open, '#settings .set-confirm-row', '취소');
  assert.equal(parked(open).length, 1);
  row().click();
  tap(open, '#settings .set-confirm-row', '앞 계정 변경 지우기');
  await open.settle(30);
  assert.deepEqual([parked(open), queued(open).map(r => r.value), !!row()], [[], ['still here'], false]);
});

test('each English phone voice warning fits the short landscape strip', async () => {
  const {default: en} = await import('../en.js');
  const warnings = Object.entries(en).filter(([key]) => key.startsWith('폰 음성 ·'));
  assert.equal(warnings.length, 4);
  for (const [, message] of warnings) assert.ok(message.length <= 78, message);
});

test('online and foreground events do not storm the Mac folder between retries', async () => {
  const cloud = voicesIn(), open = await boot({server: train({dropbox: cloud}), stored: CONNECTED});
  await until(open, () => voiced(open).length);
  const clock = skipping(), lists = () => cloud.asked.filter(what => /list_folder/.test(what)).length;
  cloud.wrong = /list_folder/;
  await syncNow(open);
  const was = lists();
  for (let i = 0; i < 8; i++) {
    open.window.dispatchEvent(new open.window.Event('online'));
    open.document.dispatchEvent(new open.window.Event('visibilitychange'));
    await open.settle(5);
  }
  assert.ok(lists() <= was + 1);
  const next = lists();
  clock.pass(clock.next());
  await open.settle(20);
  assert.equal(lists(), next + 1);
});

test('an older refused note deletion can be queued again offline', async () => {
  const {open, server} = await papersPage();
  if (!open.document.querySelector('#detail .note-item')) await press(open, '#list .row[data-key="P1"]', 20);
  hold(open, {kind: 'noteDelete', key: 'NOTE', value: {key: 'NOTE', version: server.row('NOTE').version}, refused: 403});
  await withoutSignal(server, async () => {
    tap(open, '#detail .note-item', '삭제');
    await open.settle(3);
    tap(open, '#detail .note-item', '정말 삭제');
    await open.settle(70);
  });
  assert.deepEqual(queued(open).map(row => [row.kind, !!row.refused]), [['noteDelete', false]]);
  assert.doesNotMatch(say(open), /저장 공간/);
});

test('the English badge and notifications name the same refused list', async () => {
  const {default: en} = await import('../en.js');
  const labels = Object.entries(en).filter(([k]) => /못 보낸 변경|못 보낸 \{1\}건|Zotero가 받지 않은 변경|따로 두었습니다$/.test(k) && !/새 메모/.test(k));
  assert.ok(labels.length >= 6);
  for (const [, message] of labels) assert.ok(message.includes('Not taken by Zotero'), message);
});

test('pausing after tapping a sentence while the Mac voice is returning stays paused', async () => {
  const cloud = voicesIn(), {open} = await heardWith(cloud, {played: true}), audio = open.audios.at(-1);
  audio.to(41);
  await open.settle(5);
  Object.assign(cloud, {wrong: /./, how: 'late'});
  audio.fire('error');
  await open.settle(5);
  assert.match(on(open, 'listen-where').textContent, /다시 받는 중/);
  await press(open, '#listen .sent', 3);
  await press(open, '#listen-play', 3);
  assert.ok(!goingOn(open));
  cloud.wrong = null;
  cloud.come();
  await until(open, () => open.audios.at(-1) !== audio, 5);
  await open.settle(10);
  assert.deepEqual([goingOn(open), plays(open), speaks(open)], [false, false, false]);
});

test('opening a different PDF leaves the other file’s pick untouched', async () => {
  const {open, zotero, come} = await opening();
  hold(open, {kind: 'pick', key: 'PDFB', value: {parentItem: 'PDFB', annotationType: 'highlight', annotationText: PIECE,
    annotationColor: '#ffd400', annotationComment: 'mine', find: {pageHint: 1}}});
  come();
  await open.settle(60);
  assert.deepEqual(queued(open).map(r => [r.kind, r.value.parentItem, !!r.refused]), [['pick', 'PDFB', false]]);
  assert.deepEqual(zotero.tried, []);
});

test('driving releases the screen after five unanswered requests for the next paper', async () => {
  const lock = screenLock(), {open, ends, sees, clock} = await onTheRoad(['words', 'far'], {nav: lock.nav});
  await ends();
  await until(open, sees, 5);
  for (const seconds of [5, 15, 45, 120, 300]) {
    assert.equal(lock.out.size, 1);
    clock.pass(seconds);
    await open.settle(15);
  }
  assert.equal(lock.out.size, 0);
});

test('a Mac memo matching a refused edit still belongs to the Mac', async () => {
  for (const refused of [412, 0]) {
    const {open, zotero, mark} = await living();
    hold(open, {kind: 'comment', key: 'MARKAAA', value: {comment: 'shared words'}, refused});
    if (!refused) {
      zotero.how = onWrites(() => no(400));
      await sendNow(open, 40);
      assert.equal(queued(open)[0].refused, 400);
      zotero.how = null;
    }
    zotero.mac.edit('MARKAAA', {annotationComment: 'shared words'});
    await memo('new edit')(open);
    await open.settle(40);
    assert.equal(mark().annotationComment, 'shared words');
    assert.equal(queued(open).filter(row => row.refused).length, 2);
  }
});

test('tapping a figure leaves a memo in progress alone but still opens the figure for a blank field', async () => {
  const {open, art} = await atlas();
  await opened(open, art);
  await holdWords(open, art.host.querySelector('.art-p').textContent.slice(0, 30));
  tap(open, '#paper-mark', '메모');
  const input = open.document.querySelector('.mark-note-input');
  input.value = 'work in progress';
  art.figures()[0].click();
  assert.ok(on(open, 'paper-lb').hidden);
  assert.equal(open.document.querySelector('.mark-note-input').value, 'work in progress');
  input.value = '';
  art.figures()[0].click();
  assert.ok(!on(open, 'paper-lb').hidden);
});

test('a pick owns its draft before the PDF opens and gives it back if saving fails', async () => {
  const words = 'check this\n\nsecond line';
  for (const status of [200, 400, 403, 'full']) {
    const {open, zotero, come} = await opening();
    const drafts = () => [...open.storage].filter(([k]) => k.startsWith('np.markDraft.')).map(([,v]) => v);
    if (status === 'full') {
      open.window.indexedDB.full = true;
      const {localStorage} = open.window, {setItem} = localStorage;
      localStorage.setItem = (k, v) => { if (k === 'np.held') throw new Error('full'); setItem(k, v); };
    }
    if (status !== 200) zotero.how = onWrites(() => no(status === 'full' ? 400 : status));
    await asksFor(open, PIECE, words);
    await open.settle(20);
    const before = [queued(open).map(row => row.kind), drafts()];
    come();
    await open.settle(60);
    assert.deepEqual(before, status === 'full' ? [[], [words]] : [['pick'], []], String(status));
    assert.deepEqual([waiting(open), drafts()], [0, status === 200 ? [] : [words]], String(status));
  }
});
