/* 논문 — a Zotero library on the phone.

   What it talks to
   - api.zotero.org, with the user's own key kept in this phone's localStorage. The API allows
     cross-origin requests with the Zotero-API-Key header, so no server of ours stands between.
   - Nothing else. No analytics, no backend; the library is cached in IndexedDB on the phone.

   The data contract is the one the desktop plugin (zotero-style-custom) uses, so a change made
   here shows up there after a sync, and the other way round:
     status  the tags /unread, /reading, /done   (at most one of them)
     rating  a "Rating: N" line in the item's Extra field (0-5)

   Writes go through PATCH with If-Unmodified-Since-Version, so an item changed elsewhere since
   this phone last saw it is refused rather than overwritten. */

import {readable, units as readingUnits, remainingSeconds, fromNote, isTranslation, noteTarget} from './read.js';
import {t, T, set as setStrings, use as useLanguage, using} from './i18n.js';
import EN from './en.js';
import {createPlayer, speechEngine, bakedVoice, pickVoice, paperLanguage, sectionsOf, RATES,
        voiceMenu, voiceTier, TIERS, langName, sampleFor, DRY} from './play.js';
import {fileSource, createDropbox, createGoogleDrive, returningCode, returningGoogle, paperFile,
        DEFAULT_BASE, DEFAULT_GDRIVE_BASE,
        bakedAudio, bakedMarks, bakedIndex, bakedPaths, keepBaked, libraryFacts, flagOf, bandOf,
        inkFor, markOf, MARKS, AUDIO_BASE, AUDIO_KEY, wholeOf} from './files.js';
import {createViewer, markPlace, fingerGap, isDoubleTap} from './pdfview.js';
import {COLOURS, DEFAULT_COLOUR, KINDS, INK_WIDTHS, DEFAULT_INK_WIDTH, isColour,
        annotationBody, inkAnnotationBody, asItem, markText} from './marks.js';
import {extractPaperGuide, buildArticle, tokenizeParagraph, stepTo, shortFigLabel, normalizeRun, parseCaptionRuns, placeWords, findPlace,
        extractAffiliationsFromText, parseOpenAlexAffiliations, parseCrossrefAffiliations, majorSectionsOf, repairLigatures,
        cleanPaperTitle, titleLooksPolluted, normalizeDoi, extractDoiFromText, confirmRemoteMetadata} from './figures.js';
import {filterRows, sortRows, usefulTags, familyOf, SORTS, defaultSortDir, groupOf, railLabel, fold, words, highlightWords} from './list.js';
import {withRetry, isOffline, mergeQueue, queueKey, setAside, EACH_ITS_OWN, undoes,
        isRefused, needsKey, shouldHold, noSignal, wasNotMade} from './net.js';
import {detectTargetLang, hashBlockText, parseNotePairs, matchSavedTranslation, translateText, languageOf, ofLanguage,
        addToNote, keptOther, buildTranslationNoteHtml, providerOfKey, nextSplitLayout, normalizeSplitLayout} from './translate.js';

const API = 'https://api.zotero.org';
/* Which build of the app this is. It is the name the service worker keeps its copy of the shell
   under, so the two cannot drift: a test holds them to each other. */
export const BUILD = 'nonmun-v59';
const KEYS = {user: 'np.user', key: 'np.key', ver: 'np.version', scope: 'np.scope',
              rate: 'np.rate', voice: 'np.voice.', at: 'np.at.', bakedAt: 'np.baked.at.', sort: 'np.sort', sortDir: 'np.sort.dir',
              bakedOnly: 'np.baked.only', bakedKeys: 'np.baked.keys', page: 'np.page.',
              pct: 'np.pct.', seen: 'np.seen.', synced: 'np.synced', checked: 'np.checked', last: 'np.last', tip: 'np.tip',
              lastListen: 'np.last.listen', lastListenAt: 'np.last.listen.at',
              lastRead: 'np.last.read', lastReadAt: 'np.last.read.at', draft: 'np.draft.',
              read: 'np.read', recent: 'np.recent', kind: 'np.lastkind', of: 'np.of.', meta: 'np.meta.',
              drive: 'np.drive', chain: 'np.chain', vol: 'np.vol', reads: 'np.reads', lang: 'np.lang', said: 'np.said', theme: 'np.theme',
              paperMode: 'np.paper.mode', artScroll: 'np.art.scroll.', artAt: 'np.art.at.', sepia: 'np.pdf.sepia', barFold: 'np.paper.barfold', pinRatio: 'np.pin.ratio', colOpen: 'np.col.open',
              trLayout: 'np.tr.layout', trRatio: 'np.tr.ratio', trKey: 'np.tr.key', audioCloud: 'np.cloud.audio',
              held: 'np.held',        // changes waiting to be sent that the database would not take
              build: 'np.build',      // the build that last came up here, so that a new one can say so
              // Which mark the reader last made, and in which colour: the next one is made the same way.
              markKind: 'np.mark.kind', markColour: 'np.mark.colour', markTip: 'np.mark.tip',
              inkColour: 'np.ink.colour', inkWidth: 'np.ink.width',
              // v55 convenience preferences & lightweight local indices
              offlineOnly: 'np.offline.only', cachedPapers: 'np.cached.papers',
              bookmarks: 'np.bm.', pdfCrop: 'np.pdf.crop', pdfLineNums: 'np.pdf.linenums', readFont: 'np.read.font', readLead: 'np.read.lead',
              trLang: 'np.tr.lang.', inkPos: 'np.ink.pos', recentViewed: 'np.recent.viewed'};
const STATUSES = [['', '전체'], ['reading', '읽는 중'], ['unread', '안 읽음'], ['done', '완료']];
const STATUS_TAG = {unread: '/unread', reading: '/reading', done: '/done'};
const TAG_STATUS = {'/unread': 'unread', '/reading': 'reading', '/done': 'done'};

/* The script at the top of index.html: what stands between a build that does not start and a blank page. */
const gate = window.gate || {};
const $ = id => document.getElementById(id);
const SAYS = new Set(['text', 'title', 'aria-label', 'placeholder', 'aria-valuetext']);
const el = (tag, attrs = {}, parent) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'text') node.textContent = SAYS.has(k) ? t(v) : v;
    else if (k === 'html') node.innerHTML = typeof v === 'string' && /[가-힣]/.test(v) ? t(v) : v;
    else node.setAttribute(k, v === true ? '' : SAYS.has(k) ? t(String(v)) : String(v));
  }
  if (parent) parent.appendChild(node);
  return node;
};
const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim();

let toastTimer = null;
/* A line about what just happened, and — where what happened can be taken back — the way to take
   it back, for as long as the line is up. A shelf of papers marked by one tap is exactly the
   thing worth being able to undo. */
export const TOAST = 2600, TOAST_UNDO = 6000;
/* A long one stays for as long as it takes to read: about ten Korean letters a second, or sixteen others. */
export const toastFor = text => Math.min(12_000, Math.max(TOAST, String(text).length * (/[가-힣]/.test(text) ? 100 : 60)));
function haptic(ms = 10) {
  try { if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') navigator.vibrate(ms); } catch (_) {}
}
function toast(text, {undo = null, brief = false} = {}) {
  const node = $('toast');
  node.textContent = '';
  node.classList.toggle('brief', brief);          // the name of a paper, which is on the screen as well: two lines of it are enough
  el('span', {text}, node);
  if (undo) {
    haptic(10);
    const back = el('button', {class: 'undo', type: 'button', text: '되돌리기'}, node);
    back.addEventListener('click', () => {
      node.hidden = true;
      clearTimeout(toastTimer);
      Promise.resolve().then(undo).catch(error => toast(error.message));
    });
  }
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { node.hidden = true; }, Math.max(undo ? TOAST_UNDO : TOAST, toastFor(node.textContent)));
}

/* ---------- the phone's own copy ---------- */
/* How long the database may take to open. It takes a moment; one that has taken this long is not going to. */
export const OPENING = 4000;
/* What is said when it lets the app down. A browser's own words for it are about servers and quotas; the
   last of them are kept for whoever copies the diagnostics. */
let storageSaid = '';
function storageTrouble(error) {
  storageSaid = `${(error && error.name) || 'Error'}: ${(error && error.message) || error}`;
  return Object.assign(new Error(error && error.name === 'QuotaExceededError'
    ? t('저장 공간이 부족합니다') : t('이 폰의 저장소를 쓸 수 없습니다. 앱을 닫았다가 다시 여세요.')), {cause: error});
}

/* One store for items, one for collections, one for the sync version. IndexedDB so a library of
   a few thousand papers opens instantly and works with no signal.

   iOS takes the connection away from an app it has put in the background, and may cut off what was being
   written just then. So a connection that has gone is opened again and what was asked is asked once more:
   there is nothing here that comes out differently for having been done twice. And a write that is turned
   down for want of room ends in an abort and nothing else, so that is listened for like any other failure,
   or whoever asked would wait for good, and everything behind them. */
const DB = (() => {
  let open = null, link = null;            // the connection: asked for, and then had
  const letGo = db => { if (link === db) open = link = null; };
  const ready = () => open || (open = new Promise((resolve, reject) => {
    const req = indexedDB.open('nonmun', 7);
    let late = false;
    // An older page that stands in the way (blocked) is waited for as well, and for as long.
    const clock = setTimeout(() => { late = true; open = null; reject(new Error('IndexedDB did not open')); }, OPENING);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('items')) db.createObjectStore('items', {keyPath: 'key'});
      if (!db.objectStoreNames.contains('collections')) db.createObjectStore('collections', {keyPath: 'key'});
      // The text Zotero indexed, kept so a paper opened once can be listened to with no signal.
      if (!db.objectStoreNames.contains('text')) db.createObjectStore('text', {keyPath: 'key'});
      // The PDFs themselves, so a paper opened once opens again with no signal.
      if (!db.objectStoreNames.contains('files')) db.createObjectStore('files', {keyPath: 'key'});
      // Lightweight {key, size, at} mirror so totals & LRU never read 250 MB of PDF blobs into RAM.
      if (!db.objectStoreNames.contains('file_meta')) db.createObjectStore('file_meta', {keyPath: 'key'});
      // Changes made with no signal, waiting for some.
      if (!db.objectStoreNames.contains('queue')) db.createObjectStore('queue', {keyPath: 'id'});
      // Paragraph translations cached per paper so reopening works offline with zero extra calls.
      if (!db.objectStoreNames.contains('translations')) db.createObjectStore('translations', {keyPath: 'key'});
      // Redundant credential mirror so localStorage-only eviction on iOS silently recovers the session.
      if (!db.objectStoreNames.contains('auth')) db.createObjectStore('auth', {keyPath: 'key'});
    };
    req.onsuccess = () => {
      clearTimeout(clock);
      const db = req.result;
      if (late) { db.close(); return; }
      link = db;
      db.onclose = () => letGo(db);
      // A newer build that has to change the database could not while this page held on to it.
      db.onversionchange = () => { letGo(db); db.close(); };
      resolve(db);
    };
    req.onerror = () => { clearTimeout(clock); open = null; reject(req.error); };
  }));
  const run = async (store, mode, fn, again = true) => {
    let db = null;
    try {
      db = await ready();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(store, mode);
        tx.onerror = tx.onabort = event => reject(tx.error || event?.target?.error || new Error('IndexedDB gave no reason'));
        const out = fn(tx.objectStore(store));
        tx.oncomplete = () => resolve(out && out.result !== undefined ? out.result : out);
      });
    } catch (error) {
      // No room for it, or no way of storing it: the second time would be the same.
      if (!again || /^(?:QuotaExceeded|Data|DataClone)Error$/.test(error && error.name)) throw storageTrouble(error);
      if (db && link === db) { letGo(db); db.close(); }
      return run(store, mode, fn, false);
    }
  };
  return {
    all: store => run(store, 'readonly', s => s.getAll()),
    keys: store => run(store, 'readonly', s => s.getAllKeys()),
    get: (store, key) => run(store, 'readonly', s => s.get(key)),
    /* Several rows by name, in one go. A name that is not here is simply not among them. */
    some: async (store, keys) => (await run(store, 'readonly', s => keys.map(key => s.get(key))))
      .map(req => req.result).filter(Boolean),
    put: (store, rows) => run(store, 'readwrite', s => { for (const row of rows) s.put(row); }),
    /* What Zotero sent, except where this phone already holds something newer: a page that set out
       before a change made here had arrived must not put the older copy back over it. */
    merge: (store, rows) => run(store, 'readwrite', s => {
      for (const row of rows) {
        const held = s.get(row.key);
        held.onsuccess = () => { if (!(held.result && held.result.version > row.version)) s.put(row); };
      }
    }),
    remove: (store, keys) => run(store, 'readwrite', s => { for (const key of keys) s.delete(key); }),
    /* Some in and some out: both, or neither. */
    swap: (store, rows, keys) => run(store, 'readwrite', s => { for (const row of rows) s.put(row); for (const key of keys) s.delete(key); }),
    clear: store => run(store, 'readwrite', s => s.clear())
  };
})();

/* ---------- the account ---------- */
/* iOS gives a home-screen web app its own storage: the key typed in Safari is not there when the
   icon is opened. So the key can travel in the link itself — "키까지 함께 담기" puts it in the
   address, the icon is added from that address, and the app saves it on its first launch and
   takes it straight back out of the address. */
const standalone = () => {
  try { return window.navigator.standalone === true || matchMedia('(display-mode: standalone)').matches; }
  catch (_) { return false; }
};
const VALID_ZOTERO_KEY = /^[A-Za-z0-9_-]{12,64}$/;
function takeKeyFromLink() {
  const hash = String(location.hash || '');
  if (!/(?:^|[#&])k=/.test(hash) || hash.includes('access_token=')) return false;
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  const user = clean(params.get('u')), key = clean(params.get('k'));
  const nonce = clean(params.get('n'));
  const wipe = () => {
    try { history.replaceState(null, '', location.pathname + location.search); } catch (_) { location.hash = ''; }
  };
  if (!/^\d+$/.test(user) || !VALID_ZOTERO_KEY.test(key)) { wipe(); return false; }
  // Never silently overwrite an already-configured account; if localStorage was wiped, allow the saved Home Screen icon to self-heal.
  if (localStorage.getItem(KEYS.user) && localStorage.getItem(KEYS.key)) { wipe(); return false; }
  localStorage.setItem(KEYS.user, user);
  localStorage.setItem(KEYS.key, key);
  if (nonce) localStorage.setItem('np.paired.n', nonce);
  // The cloud connections (Dropbox / Google Drive) travel the same way; skip short-lived implicit Drive access tokens.
  for (const [from, to] of [
    ['a', 'np.db.app'], ['d', 'np.db.refresh'], ['b', 'np.db.base'],
    ['gc', 'np.gd.client'], ['gs', 'np.gd.secret'], ['gr', 'np.gd.refresh'],
    ['gb', 'np.gd.base'], ['gh', 'np.gd.hint']
  ]) {
    const value = clean(params.get(from));
    if (value) localStorage.setItem(to, value);
  }
  backupAuth();
  wipe();
  return true;
}

const AUTH_BACKUP_KEYS = [
  KEYS.user, KEYS.key, KEYS.trKey, KEYS.audioCloud,
  'np.db.app', 'np.db.refresh', 'np.db.base',
  'np.gd.client', 'np.gd.secret', 'np.gd.refresh', 'np.gd.base', 'np.gd.hint'
];
const AUTH_BACKUP_SET = new Set(AUTH_BACKUP_KEYS);
const OPFS_AUTH_FILE = 'zoterolink-auth.json';
function collectAuthSnapshot() {
  const user = localStorage.getItem(KEYS.user) || '';
  const key = localStorage.getItem(KEYS.key) || '';
  if (!user || !key) return null;
  const data = {};
  for (const name of AUTH_BACKUP_KEYS) {
    const value = localStorage.getItem(name);
    if (value) data[name] = value;
  }
  return data;
}
export function exportAuthBackup() {
  const data = collectAuthSnapshot();
  if (!data) return '';
  return JSON.stringify({app: 'Zotero Link', v: 1, savedAt: new Date().toISOString(), data}, null, 2);
}
export function parseAuthBackup(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  // 1) JSON backup file exported from Settings -> 백업 파일 저장
  if (text.startsWith('{')) {
    try {
      const obj = JSON.parse(text);
      const src = (obj && typeof obj.data === 'object' && obj.data) || obj;
      const user = clean(src && (src[KEYS.user] || src.user));
      const key = clean(src && (src[KEYS.key] || src.key));
      if (!/^\d+$/.test(user) || !VALID_ZOTERO_KEY.test(key)) return null;
      const data = {[KEYS.user]: user, [KEYS.key]: key};
      for (const [k, v] of Object.entries(src)) {
        if (AUTH_BACKUP_SET.has(k) && typeof v === 'string' && v.trim()) data[k] = v.trim();
      }
      return data;
    } catch (_) { return null; }
  }
  // 2) Carried Home Screen URL or fragment (#k=...&u=...)
  const hashAt = text.indexOf('#');
  const frag = hashAt >= 0 ? text.slice(hashAt + 1) : (/(?:^|&)k=/.test(text) ? text : '');
  if (frag && /(?:^|&)k=/.test(frag) && !frag.includes('access_token=')) {
    const params = new URLSearchParams(frag);
    const user = clean(params.get('u')), key = clean(params.get('k'));
    if (/^\d+$/.test(user) && VALID_ZOTERO_KEY.test(key)) {
      const data = {[KEYS.user]: user, [KEYS.key]: key};
      for (const [from, to] of [
        ['a', 'np.db.app'], ['d', 'np.db.refresh'], ['b', 'np.db.base'],
        ['gc', 'np.gd.client'], ['gs', 'np.gd.secret'], ['gr', 'np.gd.refresh'],
        ['gb', 'np.gd.base'], ['gh', 'np.gd.hint']
      ]) {
        const value = clean(params.get(from));
        if (value) data[to] = value;
      }
      return data;
    }
  }
  return null;
}
function applyAuthSnapshot(data, {overwrite = false} = {}) {
  if (!data || !/^\d+$/.test(String(data[KEYS.user] || '')) || !VALID_ZOTERO_KEY.test(String(data[KEYS.key] || ''))) {
    return false;
  }
  for (const name of AUTH_BACKUP_KEYS) {
    if (data[name] && (overwrite || !localStorage.getItem(name))) localStorage.setItem(name, String(data[name]));
  }
  return !!(localStorage.getItem(KEYS.user) && localStorage.getItem(KEYS.key));
}
async function writeOpfsAuth(payload) {
  try {
    if (!navigator.storage || typeof navigator.storage.getDirectory !== 'function') return;
    const dir = await navigator.storage.getDirectory();
    const fh = await dir.getFileHandle(OPFS_AUTH_FILE, {create: true});
    if (typeof fh.createWritable !== 'function') return;
    const writable = await fh.createWritable();
    await writable.write(JSON.stringify(payload));
    await writable.close();
  } catch (_) {}
}
async function readOpfsAuth() {
  try {
    if (!navigator.storage || typeof navigator.storage.getDirectory !== 'function') return null;
    const dir = await navigator.storage.getDirectory();
    const fh = await dir.getFileHandle(OPFS_AUTH_FILE);
    const file = await fh.getFile();
    return JSON.parse(await file.text());
  } catch (_) { return null; }
}
function backupAuth() {
  try {
    const data = collectAuthSnapshot();
    if (!data) return Promise.resolve();
    const record = {key: 'session', data, at: Date.now()};
    return Promise.all([
      DB.put('auth', [record]).catch(() => {}),
      writeOpfsAuth(record)
    ]).then(() => {});
  } catch (_) { return Promise.resolve(); }
}
export async function restoreAuth() {
  try {
    let guard = null;
    const timeout = new Promise(resolve => {
      guard = setTimeout(() => resolve(null), 1200);
      if (guard && typeof guard.unref === 'function') guard.unref();
    });
    const load = (async () => {
      const idbRow = await DB.get('auth', 'session').catch(() => null);
      if (idbRow && idbRow.data && idbRow.data[KEYS.key]) return idbRow.data;
      const opfsRow = await readOpfsAuth();
      return (opfsRow && opfsRow.data) || null;
    })();
    const data = await Promise.race([load, timeout]);
    if (guard) clearTimeout(guard);
    return applyAuthSnapshot(data, {overwrite: false});
  } catch (_) { return false; }
}
function requestPersistentStorage() {
  try {
    if (navigator.storage && typeof navigator.storage.persist === 'function') {
      navigator.storage.persist().catch(() => {});
    }
  } catch (_) {}
}

const account = {
  get user() { return localStorage.getItem(KEYS.user) || ''; },
  get key() { return localStorage.getItem(KEYS.key) || ''; },
  get version() { return Number(localStorage.getItem(KEYS.ver) || 0); },
  set version(v) { localStorage.setItem(KEYS.ver, String(v)); },
  save(user, key) {
    localStorage.setItem(KEYS.user, user);
    localStorage.setItem(KEYS.key, key);
    backupAuth();
    requestPersistentStorage();
  },
  get ready() { return !!(this.user && this.key); }
};

/* How many changes are on their way to Zotero this moment. The page is not loaded again under one. */
let writesOut = 0;
/* And how many files are on their way here: a paper of thirty megabytes would start again from nothing. */
let filesIn = 0;
async function comingIn(file) {
  filesIn++;
  try { return await file; } finally { filesIn--; }
}
/* Calls `late` when nothing has been heard for so long (GONE): `heard` is for each time something is, `stop` for the
   end of it. */
function patience(late) {
  let clock = 0;
  const wait = () => { clock = setTimeout(() => { clock = 0; late(); }, GONE); };
  wait();
  return {heard: () => { if (clock) { clearTimeout(clock); wait(); } }, stop: () => { clearTimeout(clock); clock = 0; }};
}
/* A tunnel swallows a request: there is no answer and no end of it, and whatever waits for that would wait for good — the
   sync, and with it every change that is to go out. So when nothing has come for so long (GONE) a question is asked once more
   beside the first, and whichever is answered first will do: slow is not lost. The other is let go of then (`letGo`). Chrome
   holds a question back while the same one is out, unless its answer is not to be kept: so that is said of the second, and the
   first would be in the way of the next sync. A change is not asked for twice, it might be made twice; but nothing is heard of
   a long one while it goes up, and it is given more `turns`. When nothing has come for one more there is no signal (`giveUp`). */
function unlessSilent(ask, {again, turns, onSilence, letGo, giveUp}) {
  return new Promise((done, failed) => {
    let out = 0, clock = null;
    const over = end => what => { clock.stop(); letGo(); end(what); };
    const go = more => { out++; ask(() => clock.heard(), more).then(over(done), error => { if (!--out) over(failed)(error); }); };
    const wait = () => { clock = patience(() => { if (!turns--) { out = Infinity; giveUp(); return; } onSilence(); wait(); if (again) go({cache: 'no-store'}); }); };
    wait();
    go({});
  });
}
/* What is on its way to this phone, by its name. Asked for again, at a press or by another screen, it is not begun again
   from nothing: who asks is given the one that is coming. Only when no more of it has come for so long, or the signal
   it was coming on is gone (`afresh`), is it asked for once more beside that one, and whichever is here first will do. */
const comingHere = new Map();
function whatComes(name, ask, {onStep = () => {}, onPart = () => {}, afresh = false} = {}) {
  let one = comingHere.get(name);
  if (!one) {
    one = {asked: 0, quiet: true, here: false, step: '', told: new Set()};
    one.whole = new Promise((done, failed) => Object.assign(one, {done, failed}));
    comingHere.set(name, one);
  }
  one.told.add({onStep, onPart});
  if (one.step) onStep(one.step);
  if (!one.quiet && !afresh) return one.whole;
  const moves = () => { one.quiet = false; clearTimeout(one.clock); one.clock = setTimeout(() => { one.quiet = true; }, GONE); };
  const over = () => { one.here = true; clearTimeout(one.clock); comingHere.delete(name); };
  one.asked++;
  moves();
  ask({
    onStep: step => { one.step = step; for (const who of one.told) who.onStep(step); },
    onPart: () => { if (one.here) return false; moves(); for (const who of one.told) who.onPart(); return true; }
  }).then(what => { if (!one.here) { over(); one.done(what); } },
          error => { one.asked--; if (!one.here && !one.asked) { over(); one.failed(error); } });
  return one.whole;
}
/* What is asked of Zotero goes to the account that is here. While that is being changed (`moving`) nothing is asked, and what is
   out can be given up, an answer that has begun to come as well. To give up what is over does nothing, so the last ones will do. */
const asking = new Set();
let moving = false;
function askedFor(send) {
  return new Promise((resolve, reject) => {
    const lost = () => Object.assign(new Error(t('신호가 없습니다.')), {offline: true});
    if (moving) { reject(lost()); return; }
    const out = new Set(), letGo = () => { for (const one of out) one.abort(); out.clear(); };
    let over = false;
    const giveUp = () => { over = true; reject(lost()); letGo(); };
    asking.add(giveUp);
    if (asking.size > 64) asking.delete(asking.values().next().value);
    send(() => {
      if (over) throw lost();
      if (typeof AbortController !== 'function') return {};
      const one = new AbortController();
      out.add(one);
      return {signal: one.signal};
    }, {giveUp, letGo}).then(resolve, reject);
  });
}
async function api(path, options = {}) {
  if ((options.method || 'GET') === 'GET') return askZotero(path, options);
  writesOut++;
  try { return await askZotero(path, options); } finally { writesOut--; }
}
/* A read is tried again when the server is busy or the request dies on the way out. A change is
   tried again only for the answers that mean it was not taken (429, 503); anything that may have
   been applied is left to the caller, which knows whether sending it twice would be harmless.
   The whole of an answer is waited for here, and not for good, except by who sees to that itself (`patient`). */
async function askZotero(path, {method = 'GET', body = null, headers = {}, tries = null, auth = null, patient = false} = {}) {
  const user = auth ? auth.user : account.user;
  const key = auth ? auth.key : account.key;
  const url = `${API}/users/${user}${path}`;
  const send = {
    method,
    headers: {
      'Zotero-API-Version': '3',
      'Zotero-API-Key': key,
      ...(body ? {'Content-Type': 'application/json'} : {}),
      ...headers
    },
    body: body ? JSON.stringify(body) : undefined
  };
  let waited = false;
  const says = words => { waited = true; $('sync-state').textContent = words; };
  const response = await askedFor((still, ends) => withRetry(async () => (patient ? fetch(url, {...send, ...still()}) : unlessSilent(async (heard, more) => {
    const answer = await fetch(url, {...send, ...still(), ...more});
    heard();
    if (!answer.ok || !answer.body) return answer;
    const whole = await wholeOf(answer, heard);
    return new Response(whole.byteLength ? whole : null, answer);      // to one with nothing in it (204) even no bytes are too many
  }, {again: method === 'GET', turns: 1 + Math.floor((send.body || '').length / 20_000), onSilence: () => says(t('신호를 기다리는 중…')), ...ends})), {
    tries: tries === null ? (method === 'GET' ? 4 : method === 'POST' ? 1 : 2) : tries,
    onWait: (ms, _, answer) => {      // with no answer to go by it is the signal, and not the server
      if (ms > 1200) says(answer ? T('서버가 바빠 {0}초 기다립니다…', Math.round(ms / 1000)) : t('신호를 기다리는 중…'));
    }
  })).catch(error => {
    if (isOffline(error)) throw Object.assign(new Error(t('신호가 없습니다.')), {offline: true});
    throw error;
  }).finally(() => { if (waited) restState(); });
  if (response.status === 403) {
    const write = method !== 'GET';
    const msg = write
      ? t('쓰기 권한이 없는 키입니다. 설정에서 키 권한을 확인하세요.')
      : t('키가 거부되었습니다. 읽기·쓰기 권한을 확인하세요.');
    throw Object.assign(new Error(msg), {status: 403, write});
  }
  if (response.status === 412) throw Object.assign(new Error(t('다른 곳에서 먼저 바뀌었습니다. 새로 고침하고 다시 시도하세요.')), {status: 412});
  if (response.status === 429 || response.status === 503) {
    throw Object.assign(new Error('Zotero 서버가 계속 바쁩니다. 조금 뒤에 다시 시도하세요.'), {status: response.status, busy: true});
  }
  if (!response.ok) throw Object.assign(new Error(T('Zotero 서버 오류 ({0})', String(response.status))), {status: response.status});
  if (method !== 'GET' && user === account.user) keepTaken(method, path, body, response.clone()).catch(() => {});
  return response;
}

/* What Zotero has just taken from this phone goes into the phone's own copy too: the notes and the
   marks that hang off a paper. The next sync would bring them back, but a sync comes when the app is
   opened, and until then this copy is what a paper is opened from in a tunnel — where a highlight
   made this morning must not look lost, nor one that was rubbed out look as if it had come back. */
async function keepTaken(method, path, body, response) {
  const version = Number(response.headers.get('Last-Modified-Version')) || 0;
  const key = (/^\/items\/(\w+)$/.exec(path) || [])[1];
  if (key && method === 'DELETE') return DB.remove('items', [key]);
  if (key && method === 'PATCH') {
    const row = await DB.get('items', key);
    // A paper's own row is seen to where its change is sent.
    if (!row || !row.data || !row.data.parentItem || !version) return;
    return DB.merge('items', [{...row, version, data: {...row.data, ...body, version}}]);
  }
  if (path !== '/items' || !Array.isArray(body)) return;
  const made = Object.entries((await response.json()).successful || {})
    .map(([at, row]) => ({...row, version, data: {...body[at], ...row.data, key: row.key, version}}))
    .filter(row => row.key && row.data.parentItem);
  made.forEach(rememberChild);
  await DB.merge('items', made);
}

/* A tunnel does not refuse a request, it swallows it, and the phone may go on saying it has signal
   all the while. So where this phone can answer for itself, the network is given this long to know
   better and no longer: its answer if that comes in time, "no signal" if it does not. */
export const PATIENCE = 1500;
export function inTime(asked, ms = PATIENCE) {
  let clock = null;
  const late = new Promise((_, giveUp) => {
    clock = setTimeout(() => giveUp(Object.assign(new Error(t('신호가 없습니다.')), {offline: true})), ms);
  });
  return Promise.race([asked, late]).finally(() => clearTimeout(clock));
}
/* And where the phone knows it has none, once is enough: four tries over five seconds are for a
   signal that comes and goes. For what a reader has opened, whose screen says when it is slow and is there when it comes. */
const patiently = () => ({patient: true, tries: navigator.onLine === false ? 1 : null});

/* Every page of a listing, following Total-Results rather than guessing. What comes back is the
   OLDEST library version any page was read at, or 0 when that is not known. Whatever changed while
   the rest was still arriving is newer than that, so a sync that starts from there asks for it. */
async function fetchAll(path, onPage, {auth = null, isStale = null} = {}) {
  const limit = 100;
  let start = 0, total = Infinity, version = Infinity;
  while (start < total) {
    if (isStale && isStale()) return 0;
    const sep = path.includes('?') ? '&' : '?';
    const response = await api(`${path}${sep}limit=${limit}&start=${start}`, {auth});
    total = Number(response.headers.get('Total-Results') || 0);
    version = Math.min(version, Number(response.headers.get('Last-Modified-Version') || 0));
    const rows = await response.json();
    if (isStale && isStale()) return 0;
    if (onPage) await onPage(rows, start + rows.length, total);
    start += rows.length;
    if (!rows.length) break;
  }
  return version;
}

/* ---------- what a row means ---------- */
const statusOf = item => {
  for (const tag of item.data?.tags || []) {
    const name = TAG_STATUS[tag.tag];
    if (name) return name;
  }
  return '';
};
const ratingOf = item => {
  const m = /^\s*Rating:\s*([0-5])\s*$/mi.exec(item.data?.extra || '');
  return m ? Number(m[1]) : 0;
};
const yearOf = item => (String(item.data?.date || '').match(/\b(1[6-9]\d\d|20\d\d|21\d\d)\b/) || [])[1] || '';
const authorsOf = item => {
  const list = (item.data?.creators || []).filter(c => c.creatorType === 'author');
  if (!list.length) return '';
  const name = c => clean(c.lastName || c.name || '');
  return list.length === 1 ? name(list[0]) : list.length === 2 ? `${name(list[0])} · ${name(list[1])}` : T('{0} 외 {1}', name(list[0]), list.length - 1);
};
const venueOf = item => clean(item.data?.publicationTitle || item.data?.bookTitle || item.data?.repository || item.data?.publisher || '');
const REGULAR = /^(?:journalArticle|preprint|conferencePaper|bookSection|book|thesis|report|manuscript|magazineArticle|newspaperArticle|patent|dataset|webpage|document)$/;
const isPaper = item => REGULAR.test(item.data?.itemType || '') && !item.data?.parentItem && !item.data?.deleted;

/* ---------- state ---------- */
/* `shown` is how far down the list has been drawn: a library of a few thousand is put on screen
   a screenful at a time, so opening it is instant and scrolling to the end still reaches the end. */
const state = {items: [], collections: [], status: '', collection: '', tag: '', q: '',
               sort: localStorage.getItem('np.sort') || 'added',
               sortDir: localStorage.getItem('np.sort.dir') || '',
               bakedOnly: localStorage.getItem('np.baked.only') === 'on',
               offlineOnly: localStorage.getItem('np.offline.only') === 'on',
               minRating: 0, resumeDismissed: false,
               shown: 0, busy: false, at: 0,
               picking: false, picked: new Set()};
const PAGE = 60;

/* Track paper keys that have an offline cached PDF on this device for O(1) filtering & row badges. */
const cachedPapers = new Set();
function loadCachedPapers() {
  cachedPapers.clear();
  try {
    const raw = JSON.parse(localStorage.getItem(KEYS.cachedPapers) || '[]');
    if (Array.isArray(raw)) for (const k of raw) if (typeof k === 'string' && k) cachedPapers.add(k);
  } catch (_) {}
}
function saveCachedPapers() {
  try { localStorage.setItem(KEYS.cachedPapers, JSON.stringify([...cachedPapers].slice(0, 2000))); } catch (_) {}
}
function noteCachedPaper(paperKey) {
  if (!paperKey) return;
  if (!cachedPapers.has(paperKey)) { cachedPapers.add(paperKey); saveCachedPapers(); }
}
function dropCachedPaper(paperKey) {
  if (!paperKey) return;
  if (cachedPapers.delete(paperKey)) saveCachedPapers();
}
const isOfflinePaper = item => !!(item && item.key && cachedPapers.has(item.key));
loadCachedPapers();

/* ---------- sync ---------- */
function pruneStaleScope() {
  if (!account.version || !state.items.length) return;
  if (state.collection && state.collection !== '__unfiled__' && !state.collections.some(c => c.key === state.collection)) {
    state.collection = '';
  }
  if (state.tag && !state.items.some(i => (i.data?.tags || []).some(t => t.tag === state.tag))) {
    state.tag = '';
  }
}

/* What hangs off what, by name: a paper's files and notes, and a file's marks. The list has no use for
   them, so only the names stay in memory and the rows are read when a paper is opened. A name that
   has gone from the library since is no harm: there is no row behind it. */
const childKeys = new Map();
function rememberChild(row) {
  const parent = row && row.data && row.data.parentItem;
  if (!parent) return;
  if (!childKeys.has(parent)) childKeys.set(parent, new Set());
  childKeys.get(parent).add(row.key);
}

/* A paper's children out of this phone's own copy of the library: its files and notes, the one changed
   last first, as Zotero lists them, and then the marks, which hang off the file and not the paper. */
async function heldChildren(itemKey, {marks = true} = {}) {
  const under = async parents => (await DB.some('items', parents.flatMap(parent => [...(childKeys.get(parent) || [])])))
    .filter(row => row.data && !row.data.deleted && parents.includes(row.data.parentItem));
  const changed = row => String(row.data.dateModified || '');
  const own = (await under([itemKey])).sort((a, b) => changed(b).localeCompare(changed(a)));
  return marks ? [...own, ...await under(own.map(row => row.key))] : own;
}

async function loadCache() {
  loadCachedPapers();
  const [items, collections] = await Promise.all([DB.all('items'), DB.all('collections')]);
  unkept.clear();
  items.forEach(row => rememberChild(row));
  state.items = items.filter(isPaper);
  state.collections = collections.filter(c => !c.data?.deleted);
  const liveKeys = new Set(state.items.map(i => i.key));
  allFileMeta().then(meta => {
    const fresh = new Set();
    for (const m of meta) {
      if (m && m.paperKey && (!liveKeys.size || liveKeys.has(m.paperKey))) fresh.add(m.paperKey);
    }
    let changed = fresh.size !== cachedPapers.size || [...fresh].some(k => !cachedPapers.has(k));
    if (changed) {
      cachedPapers.clear();
      for (const k of fresh) cachedPapers.add(k);
      saveCachedPapers();
      if (state.offlineOnly) render({keep: true});
    }
  }).catch(() => {});
}

/* The phone's copy with what is still waiting to be sent put back on top of it: a row that has just
   come from Zotero knows nothing of a change made here that has not gone yet, and the screen must
   not take back what was pressed. */
async function loadSynced({opening = false} = {}) {
  if (opening) sweepPieces().catch(() => {});
  await loadCache();
  for (const write of await heldWrites()) {
    /* What the version before left waiting may be in that copy already. It is looked for as soon as the app is opened,
       while each change is still the one that was put there: later another may have taken its place in the queue. */
    if (opening && INTENT[write.kind]) await isWithout(write);
    // Closed while a note was on its way: it is not in the box any more, or it would be saved a second time.
    if (opening && write.kind === 'note' && localStorage.getItem(KEYS.draft + write.key) === write.value) localStorage.removeItem(KEYS.draft + write.key);
    applyLocally(write);
  }
}

/* The button says, by turning, that the library is being fetched — the one place the app has to
   show that it is doing something and not simply stuck. */
function spinSync(on) {
  const button = $('btn-sync');
  if (!button) return;
  button.classList.toggle('spinning', !!on);
  button.setAttribute('aria-busy', String(!!on));
}

/* A sync asks only for what came after the version it last stopped at, so a paper that version once
   jumped over is never asked for again — and up to v55 it did jump: a change made here moved it past
   whatever the Mac had changed in between. So the phone also holds itself against the library: every
   key Zotero has and the version it is at, in one answer with no pages to slip between. What is
   missing here, or older than it says, is fetched by name; what is here and no longer there goes. */
const CHECK_EVERY = 7 * 24 * 3600_000;
const checkedLately = () => {
  const age = Date.now() - (Number(localStorage.getItem(KEYS.checked)) || 0);
  return age >= 0 && age < CHECK_EVERY;
};
async function checkWhole({auth, isStale}) {
  let found = 0, sure = true;
  for (const [store, path, byName] of [
    ['collections', '/collections?', 'collectionKey'], ['items', '/items?includeTrashed=1&', 'itemKey']]) {
    // Counted before the question goes out: what is made here while it is out is not in the answer, and not gone.
    const here = new Map((await DB.all(store)).map(row => [row.key, Number(row.version) || 0]));
    const live = await (await api(`${path}format=versions`, {auth})).json();
    /* Nothing listed while this phone holds something is not taken at its word, or it would clear the
       phone: a library that really was emptied says so through /deleted. The check stays due. */
    if (!live || Array.isArray(live) || !Object.keys(live).length) {
      if (here.size) sure = false;
      continue;
    }
    const want = Object.keys(live).filter(key => !(here.get(key) >= live[key]));
    for (let i = 0; i < want.length; i += 50) {
      const rows = await (await api(`${path}${byName}=${want.slice(i, i + 50).join(',')}&limit=50`, {auth})).json();
      if (isStale()) return 0;
      await DB.merge(store, rows);
      found += rows.length;
      $('sync-state').textContent = `${Math.min(i + 50, want.length).toLocaleString()} / ${want.length.toLocaleString()}`;
      showSyncBar(i + 50, want.length);
    }
    const gone = [...here.keys()].filter(key => !(key in live));
    if (isStale()) return 0;
    if (gone.length) await DB.remove(store, gone);
    found += gone.length;
  }
  if (sure) localStorage.setItem(KEYS.checked, String(Date.now()));
  return found;
}

let syncGen = 0;
let pendingFullSync = false;
async function sync({full = false} = {}) {
  if (state.busy) {
    if (full) pendingFullSync = true;
    return;
  }
  state.busy = true;
  spinSync(true);
  const gen = syncGen;
  const auth = {user: account.user, key: account.key};
  const stale = () => gen !== syncGen || account.user !== auth.user || account.key !== auth.key;
  const since = full ? 0 : account.version;
  let offline = false;
  $('sync-state').textContent = since ? t('확인 중…') : t('처음 받는 중…');
  if (!state.items.length) render();
  try {
    // Keep the last known text before sync replaces the old version of the mark.
    await rememberMemos(await heldWrites());
    if (stale()) return;
    if (full) {
      await DB.clear('items'); await DB.clear('collections');
      if (stale()) return;
      account.version = 0;
    }

    // Collections first: the list can group by them as soon as the items land.
    const colls = [];
    const collsAt = await fetchAll(`/collections${since ? `?since=${since}` : ''}`, rows => colls.push(...rows), {auth, isStale: stale});
    if (stale()) return;
    if (colls.length) await DB.put('collections', colls);
    if (stale()) return;

    /* Items. Without a version this is the whole library; with one, only what changed. The trash is
       asked for too: a paper put there on the Mac is neither listed nor among the deleted until the
       trash is emptied, and would stay on this phone until then. */
    let seen = 0;
    const itemsAt = await fetchAll(`/items?${since ? `since=${since}&` : ''}includeTrashed=1`, async (rows, done, total) => {
      if (stale()) return;
      seen = done;
      await DB.merge('items', rows);
      if (stale()) return;
      $('sync-state').textContent = `${done.toLocaleString()} / ${total.toLocaleString()}`;
      showSyncBar(done, total);
    }, {auth, isStale: stale});
    if (stale()) return;

    // What was deleted elsewhere goes too, so the phone does not keep ghosts.
    if (since) {
      const response = await api(`/deleted?since=${since}`, {auth});
      const gone = await response.json();
      if (stale()) return;
      const keys = [...(gone.items || []), ...(gone.collections || [])];
      if (gone.items?.length) await DB.remove('items', gone.items);
      if (gone.collections?.length) await DB.remove('collections', gone.collections);
      if (keys.length) toast(T('{0}건이 삭제되어 함께 지웠습니다', keys.length));
    }

    if (stale()) return;
    // The one place this moves, and only as far as the oldest answer: never past what is held here.
    const version = Math.min(collsAt, itemsAt);
    if (version) account.version = version;
    await loadSynced();
    if (stale()) return;
    pruneStaleScope();
    render();
    await flushWrites();
    if (stale()) return;
    localStorage.setItem(KEYS.synced, String(Date.now()));
    $('sync-state').textContent = seen ? T('{0}건 갱신', seen.toLocaleString()) : t('최신');
    // The Mac bakes while the phone is in a pocket: a refresh asks the folder again, not just Zotero.
    loadBaked({refresh: true}).catch(() => {});

    /* Checked whole when it was just taken in whole, once a week after that, and whenever the phone
       holds no papers at all. The sync itself is done by now, so a check that fails says nothing and
       is simply still due next time. */
    if (since && state.items.length && checkedLately()) return;
    const found = await checkWhole({auth, isStale: stale}).catch(() => 0);
    if (!found || stale()) return;
    await loadSynced();
    if (stale()) return;
    render({keep: true});
    $('sync-state').textContent = T('{0}건 갱신', (seen + found).toLocaleString());
  } catch (error) {
    if (stale()) return;
    if (error.status === 403) { $('sync-state').textContent = ''; showKeyTrouble(); }
    else if (error.offline) { offline = true; $('sync-state').textContent = t('오프라인'); }   // the usual state on a phone, not news
    else { $('sync-state').textContent = ''; toast(error.message || '가져오지 못했습니다'); }
  } finally {
    state.busy = false;
    spinSync(false);
    showSyncBar(0, 0);
    if (!state.items.length) render();        // or it would go on saying that the papers are on their way
    // The library is only begun anew on a signal: what is here goes before anything comes.
    if (pendingFullSync && account.ready && !offline) {
      pendingFullSync = false;
      sync({full: true});
    } else {
      const restTimer = setTimeout(restState, 4000);
      if (restTimer && typeof restTimer.unref === 'function') restTimer.unref();
    }
  }
}

/* A few thousand papers take a moment the first time, and a spinning button says only that
   something is happening. This says how much of it has arrived, along the foot of the bar, and
   only while there is more than one page of it to wait for. */
export function showSyncBar(done, total) {
  const bar = $('syncbar');
  if (!bar) return;
  if (!total || total <= PAGE || done >= total) { bar.hidden = true; return; }
  bar.hidden = false;
  bar.style.setProperty('--done', String(Math.max(0.02, Math.min(1, done / total))));
}

/* ---------- writing back ---------- */
/* A change is kept as an INTENTION — "mark it done", "give it four" — not as the fields to send.
   That is what makes the two hard cases work: a paper changed on the Mac since this phone last
   saw it is fetched afresh and the intention applied to that (rather than overwriting someone
   else's tags), and a change made with no signal is held until there is some, by which time the
   paper may have moved on and "mark it done" still means the same thing.

   One PATCH per change, guarded by the version this phone holds, so a paper that moved under us
   is refused rather than overwritten. */

const INTENT = {
  status: (item, value) => {
    const kept = (item.data.tags || []).filter(t => !TAG_STATUS[t.tag]);
    return {tags: value ? [...kept, {tag: STATUS_TAG[value], type: 1}] : kept};
  },
  rating: (item, value) => {
    const lines = String(item.data.extra || '').split('\n').filter(line => !/^\s*Rating:\s*[0-5]\s*$/i.test(line));
    if (value > 0) lines.unshift(`Rating: ${value}`);
    return {extra: lines.join('\n').replace(/^\n+|\n+$/g, '')};
  },
  tagAdd: (item, tag) => {
    const cleanTag = clean(tag);
    const prev = (item.data.tags || []).slice();
    if (!cleanTag || prev.some(x => x.tag.toLowerCase() === cleanTag.toLowerCase())) return {tags: prev};
    return {tags: [...prev, {tag: cleanTag}]};
  },
  tagRemove: (item, tag, had) => ({tags: without(item.data.tags, x => x.tag, tag, had)}),
  colAdd: (item, colKey) => {
    const prev = (item.data.collections || []).slice();
    if (!colKey || prev.includes(colKey)) return {collections: prev};
    return {collections: [...prev, colKey]};
  },
  colRemove: (item, colKey, had) => ({collections: without(item.data.collections, c => c, colKey, had)})
};
/* Put on here and taken off again before Zotero was heard of, it may be there and has to go (`had`: what else there was
   by then). But with something beside it that is new as well it is the Mac that has put it on, and there it stays. */
function without(list, nameOf, one, had) {
  const rest = (list || []).filter(x => nameOf(x) !== one);
  return had && rest.some(x => !had.includes(nameOf(x))) ? list : rest;
}
const namesOn = ({data}, kind) => (kind === 'tagRemove' ? (data.tags || []).map(x => x.tag) : data.collections || []);

async function patchItem(item, data) {
  const response = await api(`/items/${item.key}`, {
    method: 'PATCH', body: data,
    headers: {'If-Unmodified-Since-Version': String(item.version)}
  });
  const version = Number(response.headers.get('Last-Modified-Version') || item.version + 1);
  const next = {...item, version, data: {...item.data, ...data, version}};
  // Zotero has it now. This phone failing to write down its own copy does not make the change unsent.
  await keepCopy(next);
  const at = state.items.findIndex(x => x.key === item.key);
  if (at >= 0) state.items[at] = next;
  /* The version the library was last synced to is left alone. This write may have come back as 104
     to a phone that stopped at 100, and only a sync can find out what the Mac did at 101 to 103. */
  return next;
}

const liveItem = key => state.items.find(x => x.key === key) || null;

/* The paper as the server has it now, for when this phone's copy was refused as out of date. */
async function freshItem(key) {
  const response = await api(`/items/${key}`);
  const row = await response.json();
  await keepCopy(row);
  const at = state.items.findIndex(x => x.key === key);
  // Put in the trash on the Mac meanwhile: the change still goes to it, but the list does not show it.
  if (!isPaper(row)) state.items = state.items.filter(x => x.key !== key);
  else if (at >= 0) state.items[at] = row; else state.items.push(row);
  return row;
}

/* The same for a note or a mark: this phone's own copy has it as well then. */
async function freshChild(key) {
  const row = await (await api(`/items/${key}`)).json();
  await DB.merge('items', [row]).catch(() => {});
  return row;
}

/* A change that waits is on the screen from the moment it is kept, and not before: one that could be
   neither sent nor kept must not look as if it had been made. The phone's own copy stays the paper as Zotero
   has it. Up to v56 it was changed as well, and then nobody knew what to go back to when a change was taken
   back: it stayed on the paper, and went out after all with the next one that was made to it. */
function applyLocally(write) {
  const at = state.items.findIndex(x => x.key === write.key);
  if (at >= 0 && INTENT[write.kind]) state.items[at] = changed(state.items[at], write);
}
const changed = (item, {kind, value, had}) => ({...item, data: {...item.data, ...INTENT[kind](item, value, had)}});
/* The paper as Zotero has it: this phone's own copy, or what a phone with no room left could not write into that. */
const unkept = new Map();
const keepCopy = row => DB.put('items', [row]).then(() => { unkept.delete(row.key); }, () => { unkept.set(row.key, row); });
const ownCopy = async key => unkept.get(key) || (await DB.some('items', [key]).catch(() => []))[0] || null;
/* The paper on the screen, made again of what Zotero has and what still waits for it. */
async function asItStands(key) {
  const row = await ownCopy(key) || liveItem(key);
  const waits = (await heldWrites()).filter(write => write.key === key && INTENT[write.kind]);
  const at = state.items.findIndex(x => x.key === key);
  if (at >= 0) state.items[at] = waits.reduce(changed, row);
}
/* Whether that copy is one to go back to. It is not when it has the change in it already, which v57 may have put there.
   Then it is version 0 from now on: Zotero refuses what is made to that, which has the paper asked for first, and so
   does the next sync. */
const flat = list => [...(list || [])].map(one => JSON.stringify(one)).sort().join();
async function isWithout({key, kind, value, had}) {
  const item = await ownCopy(key);
  if (!item || !item.version) return false;
  if (Object.entries(INTENT[kind](item, value, had)).some(([name, next]) => flat(next) !== flat(item.data[name]))) return true;
  await keepCopy({...item, version: 0});
  state.items = state.items.map(row => (row.key === key ? {...row, version: 0} : row));
  localStorage.removeItem(KEYS.checked);
  return false;
}

const itemWriteLock = new Map();
let lastWriteOfflineAt = 0;
function serializeItemWrite(key, fn) {
  const prev = itemWriteLock.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  const tail = next.catch(() => {}).finally(() => { if (itemWriteLock.get(key) === tail) itemWriteLock.delete(key); });
  itemWriteLock.set(key, tail);
  return next;
}

/* A status, the stars, the colour of a mark and the memo on it are one word at a time. What was there when this was pressed is
   kept with it (`before`): what is there now, and is neither that nor what was to be said here, was said somewhere else. */
const SAID = {status: statusOf, rating: ratingOf,
  comment: ({data}) => clean(data.annotationComment), recolour: ({data}) => clean(data.annotationColor)};
const saidElsewhere = (item, {kind, value, before}) =>
  !!(SAID[kind] && before) && ![...before, ...WROTE[kind](value)].includes(SAID[kind](item));
/* Made to the paper as it is known here, and when that is out of date to the paper as Zotero has it now. A status or stars that
   were chosen somewhere else meanwhile give way to these, except where these were sent and not heard of (`out`): they may have
   got there, and the others are the last word then if the paper was changed after this was pressed. `told` hears which it was. */
async function intendTo(item, write, told = () => {}) {
  const {key, kind, value, had, at, out} = write;
  const made = async row => {
    const theirs = saidElsewhere(row, write), last = theirs && out && Date.parse(row.data.dateModified) > at;
    const went = last ? row : await patchItem(row, INTENT[kind](row, value, had));
    told(last ? 'stands' : theirs ? 'gave way' : '');
    return went;
  };
  try { return await made(item); }
  catch (error) {
    if (error.status !== 412) throw error;
    return made(await freshItem(key));
  }
}

/* `change` is given when it has been written down already, with others. */
async function writeIntent(key, kind, value, {quiet = false, queueDirect = false, change = putDown([{kind, key, value}])[0]} = {}) {
  return serializeItemWrite(key, async () => {
    const {write} = change;
    if (!liveItem(key)) {
      await takeUp([change]);
      throw new Error('이 논문을 찾을 수 없습니다.');
    }
    const waits = offline => {
      if (offline) lastWriteOfflineAt = Date.now();
      applyLocally(write);
      if (!quiet) toast(heldSaid(offline));
      return {item: liveItem(key), held: true, offline};
    };
    await atMost(change.down, DOWN_BY);
    // What it takes back was on its way when this was pressed, and is known by now to be there: then there is no question whose it is.
    if (write.had && change.undone.every(one => one.heard)) {
      write.had = undefined;
      await Waiting.amend(change.id, row => ({...row, had: undefined})).catch(() => {});
    }
    if (queueDirect) {
      await letWait([change]);
      return waits(true);
    }
    // If other queued writes already exist for this item, append in order so older intents cannot overwrite newer ones.
    const pendingOther = (await atMost(heldWrites(), DOWN_BY) || []).some(row => row.key === key && (EACH_ITS_OWN.has(kind) || queueKey(row) !== queueKey(write)));
    if (pendingOther) {
      await letWait([change]);
      applyLocally(write);
      if (!flushWrites.busy && navigator.onLine !== false && (Date.now() - lastWriteOfflineAt > 5000)) {
        void flushWrites({quiet: true});
      }
      return {item: liveItem(key), held: true, offline: false};
    }
    const {answer, held, offline} = await seeIn(change, () => intendTo(liveItem(key), write));
    return held ? waits(offline) : {item: answer, held: false};
  });
}

const setStatus = (item, status, opts) => writeIntent(item.key, 'status', status, opts);
const setRating = (item, rating, opts) => writeIntent(item.key, 'rating', rating, opts);
const addTagToItem = (item, tag, opts) => writeIntent(item.key, 'tagAdd', tag, opts);
const removeTagFromItem = (item, tag, opts) => writeIntent(item.key, 'tagRemove', tag, opts);
const addColToItem = (item, colKey, opts) => writeIntent(item.key, 'colAdd', colKey, opts);
const removeColFromItem = (item, colKey, opts) => writeIntent(item.key, 'colRemove', colKey, opts);

/* ---------- changes waiting for signal ---------- */
/* Where they wait. The database is the place for them, but it does not always take one: the phone may be
   full, or its storage not answering. What it does not take is noted beside the key instead, which is a
   store of its own — by its name, the row as it should be or null for one that is to go — and is moved
   into the database as soon as that takes things again. Only when neither will have it is a change not
   kept, and then whoever made it is told so.

   One thing at a time, or a change could be moved from the one to the other while it was being taken out. */
const SPARE = 1e6;             // characters at most: the key and the settings live there too, and need room
const Waiting = (() => {
  let known = [];              // what the database held when it last answered
  let turn = Promise.resolve();
  const inTurn = job => { const next = turn.then(job); turn = next.catch(() => {}); return next; };
  const noted = () => { try { return Object(JSON.parse(localStorage.getItem(KEYS.held))); } catch (_) { return {}; } };
  const note = changes => {
    const text = JSON.stringify(changes);
    if (text === '{}') localStorage.removeItem(KEYS.held);
    else if (text.length > SPARE) throw new Error('no room');
    else localStorage.setItem(KEYS.held, text);
  };
  const over = (rows, changes) => [...rows.filter(row => !(row.id in changes)), ...Object.values(changes).filter(Boolean)];
  const write = async changes => {
    const all = {...noted(), ...changes};
    try { await DB.swap('queue', Object.values(all).filter(Boolean), Object.keys(all).filter(id => !all[id])); }
    catch (trouble) {
      try { note({...noted(), ...changes}); } catch (_) { throw trouble; }
      return;
    }
    known = over(known, all);
    note(Object.fromEntries(Object.entries(noted()).filter(([id]) => !(id in all))));
  };
  const rows = async () => {
    if (localStorage.getItem(KEYS.held)) await write({}).catch(() => {});
    try { known = await DB.all('queue'); } catch (_) {}
    return over(known, noted());
  };
  const named = async id => (await rows()).find(row => row.id === id) || null;
  const gone = ids => Object.fromEntries(ids.map(id => [id, null]));
  return {
    all: () => inTurn(rows),
    get: id => inTurn(() => named(id)),
    /* These in, and out with the ones they take the place of. */
    put: (these, inPlaceOf = []) => inTurn(() => write({...gone(inPlaceOf), ...Object.fromEntries(these.map(row => [row.id, row]))})),
    remove: ids => inTurn(() => write(gone(ids))),
    /* One row changed where it lies, and only if it still lies there: what was taken back in the
       meantime does not come back because something was written down about it. */
    amend: (id, change) => inTurn(async () => { const row = await named(id); if (row) await write({[id]: change(row)}); }),
    // Keep clearing old accounts in turn with a switch. Never clear the active account.
    previous: () => inTurn(async () => (await DB.all('auth'))
      .filter(row => row.key.startsWith('waiting:') && row.key !== 'waiting:' + account.user && row.rows?.length)
      .map(row => ({key: row.key, count: row.rows.length}))),
    clearPrevious: (user, saved) => inTurn(async () => {
      if (moving || user !== account.user) return;
      await DB.remove('auth', saved.map(row => row.key).filter(key => key !== 'waiting:' + user));
    }),
    /* What waits is somebody's, and goes to nobody else. What another account than `user` left is put by under its number,
       where no version of this app looks for something to send, and is back among these as soon as that account is. What has
       no number on it was written down by an earlier version, and is of the account that is here. The answer is how many were
       put by. */
    own: user => inTurn(async () => {
      const whose = row => row.user || account.user || user, putBy = who => `waiting:${who}`, change = {};
      const all = await rows();
      for (const who of new Set(all.map(whose).filter(who => who !== user))) {
        const its = all.filter(row => whose(row) === who).map(row => ({...row, user: who}));
        const there = ((await DB.get('auth', putBy(who))) || {}).rows || [];
        await DB.put('auth', [{key: putBy(who), rows: [...there.filter(row => !its.some(one => one.id === row.id)), ...its]}]);
        for (const {id} of its) change[id] = null;
      }
      const left = Object.keys(change).length, back = await DB.get('auth', putBy(user));
      for (const row of (back && back.rows) || []) if (!all.some(one => one.id === row.id)) change[row.id] = row;
      if (left || back) await write(change);
      if (back) await DB.remove('auth', [putBy(user)]);
      return left;
    })
  };
})();
/* Everything changed here that Zotero does not have, oldest first. Most of it is waiting to go. What
   Zotero will never take as it is (`refused`; net.js says when) lies among it, out of the way of the
   rest, until the reader has dealt with it: it is their change, and not this app's to throw away. */
const allWrites = async () => (await Waiting.all()).filter(row => !row.user || row.user === account.user)
  .sort((a, b) => (a.at || 0) - (b.at || 0));
/* Those the reader is told of, and of them the ones that are to be sent. What is being sent just now is not among them. */
const leftHere = async () => (await allWrites()).filter(row => !underway.has(row.id));
const heldWrites = async ({includeSending = false} = {}) => (await (includeSending ? allWrites() : leftHere())).filter(row => !row.refused);
/* Of these, what can go as it is: a `pick` waits for its PDF to be open, and not for Zotero. */
const readyToGo = async () => (await heldWrites()).filter(row => row.kind !== 'pick');
/* What is said of a change that stays on this phone for now. */
const heldSaid = offline => (offline
  ? t('신호가 없어 저장해 두었습니다. 연결되면 보냅니다') : t('서버가 바빠 저장해 두었습니다'));
/* A change is merged into the queue as it stands, so the merges are taken in turn: two changes made at
   once would otherwise each be merged into a queue that knows nothing of the other. */
let onItsWay = {id: '', back: null};       // the one of them that is being sent just now, and when that will have been heard of
let writeSeq = 0;
const newWriteId = (kind, key) => {
  const rand = (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${(++writeSeq).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return `${kind}:${key}:${rand}`;
};
const writeTokenFor = () => {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
  }
  return (Date.now().toString(16) + Math.random().toString(16).slice(2)).padEnd(32, '0').slice(0, 32);
};
function fallbackWriteToken(id) {
  const s = String(id || 'w');
  let h1 = 0x811c9dc5, h2 = 0x9e3779b9, h3 = 0x85ebca6b, h4 = 0xc2b2ae35;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
    h3 = Math.imul(h3 ^ (c * 31), 0xc2b2ae35) >>> 0;
    h4 = Math.imul(h4 ^ (c + i * 17), 0x27d4eb2f) >>> 0;
  }
  return [h1, h2, h3, h4].map(n => n.toString(16).padStart(8, '0')).join('');
}
/* The token the next try of a post goes out under: the same one when nobody knows what became of the
   last, a new one when Zotero has said that it made nothing of it. */
const tokenAfter = (error, token) => (wasNotMade(error) ? writeTokenFor() : token);
let holding = Promise.resolve();
/* Resolves once the changes are really kept, all of them together. When they cannot be, this rejects, and the reader is
   told: up to v55 it answered as if they had been, and a change that was nowhere was said to be saved. */
function holdWrites(changes) {
  const next = holding.then(async () => {
    const near = new Map(), out = [];
    for (const row of await allWrites()) near.set(row.key, [...(near.get(row.key) || []), row]);
    for (const change of changes) {
      const {write} = change, there = near.get(write.key) || [], about = await paperOf(write);
      const queue = mergeQueue(there, write), instead = there.filter(row => !queue.includes(row));
      // The paper's name goes with it: should Zotero refuse this because the paper is gone, it is gone from here too.
      write.name = about ? displayTitleOf(about) : '';
      await tookPlaceOf(change, instead);
      near.set(write.key, queue);
      out.push(...instead.map(row => row.id));
    }
    /* The new rows, and out with the ones they take the place of — never clear the entire store. The others
       are left as they lie: written back as they were a moment ago, one that went out meanwhile would
       be waiting again. */
    await Waiting.put(changes.map(({write, out: unheard}) => (unheard ? {...write, out: true} : write)), out);
    paintHeld([...near.values()].flat());
  });
  holding = next.catch(() => {});
  return next.catch(error => {
    throw Object.assign(new Error(t('보내지도, 이 폰에 저장하지도 못했습니다. 저장 공간을 확인하고 다시 시도하세요.')), {cause: error});
  });
}
/* What waited in the same place, or is on its way there, may have been taken by Zotero without a word: with the new one goes
   what may be found there that is still nobody else's doing. */
async function tookPlaceOf(change, instead) {
  const {write} = change, {kind, key} = write, item = liveItem(key);
  change.instead = instead.map(row => ({row, change: underway.get(row.id)}));
  change.undone = change.instead.filter(({row}) => undoes(write, row)).map(one => one.change || {heard: false});
  if (kind === 'mark' && change.undone.length) write.look = true;            // one just like it may be there, and is this one then
  if (/Remove$/.test(kind) && change.undone.length && item) {
    write.had = [...new Set([item, await ownCopy(key) || item].flatMap(one => namesOn(one, kind)))];
  }
  if (write.before) write.before = [...new Set(instead.flatMap(row => [...(row.before || []), ...WROTE[kind](row.value)]).concat(write.before))];
  if (kind === 'noteEdit') {
    write.value = {...write.value, sent: [...new Set([...instead, write].flatMap(row => WROTE[row.kind](row.value))
      .concat(writtenIn(queueKey(write)).filter(one => !one.there).map(one => one.what)))]};
  }
  if (kind === 'noteDelete' && write.known) write.known = [...write.known, ...instead.flatMap(row => row.known || WROTE[row.kind]?.(row.value) || [])];
}
function takeOut(predicate) {
  const next = holding.then(async () => {
    const before = await allWrites();
    const drop = before.filter(predicate);
    if (!drop.length) return drop;
    await Waiting.remove(drop.map(row => row.id));
    paintHeld(before.filter(row => !drop.includes(row)));
    return drop;
  });
  holding = next.catch(() => {});
  return next;
}
const dropQueued = predicate => takeOut(row => !setAside(row) && predicate(row)).catch(() => []);

/* ---------- a change on its way ---------- */
/* Every change goes the one way. It is written down, then it is sent, and it is struck off when Zotero is known to have it.
   The app may be closed between any two of these, or put out of the phone's memory: then the change is found among the ones
   that wait when the app is opened again, and goes as they do.

   Those that this page is sending by itself are here meanwhile, by the row each is in. They are not among the ones that wait:
   they are neither counted nor listed, and nothing else sends them. `write` is the row; `out`, that it may be there without
   anybody here having heard of it; `heard`, that it is; `instead`, what it took the place of, which is back when Zotero will
   not have this one. */
const underway = new Map();
let pressedAt = 0;                         // no two at the same moment, or nobody could say which was the later
function putDown(writes) {
  const changes = writes.map(({mine = null, ...write}) => {
    const id = newWriteId(write.kind, write.key), token = POSTS.has(write.kind) ? {token: writeTokenFor()} : {};
    const paper = INTENT[write.kind] && SAID[write.kind] && liveItem(write.key), before = paper ? {before: [SAID[write.kind](paper)]} : {};
    pressedAt = Math.max(Date.now(), pressedAt + 1);
    if (mine) mine.row = id;
    return {id, write: {...before, ...write, id, at: pressedAt, user: account.user, ...token}, out: true, heard: false, over: false, instead: [], undone: []};
  });
  for (const change of changes) underway.set(change.id, change);
  const down = holdWrites(changes);
  down.catch(() => {});                    // it is sent all the same, and whether it was kept is asked when that fails
  for (const change of changes) change.down = down;
  return changes;
}
/* A database that does not answer must not keep a change from going out: it is given this long to have it written down. */
const DOWN_BY = 1000;
const atMost = (job, ms) => new Promise(resolve => {
  const clock = setTimeout(resolve, ms);
  job.catch(() => {}).then(what => { clearTimeout(clock); resolve(what); });
});
/* Whether something may be there although it was not heard of: only what set out on a signal, and was not answered at all. */
const mayBeThere = (error, signal) => signal && !error.busy && !wasNotMade(error);
/* Sent, by `send`, and what came of it: `answer`; or `held`, and then it waits like any other. What Zotero will not have at all is
   thrown to whoever asked. `keeps` says which of the failures are not the last word, and `aside` which of the others leave
   something here that somebody wrote: that is put among the changes not taken, and then the failure says so (`aside`). */
function seeIn(change, send, {keeps = shouldHold, aside = () => false} = {}) {
  const {id, write} = change;
  return change.back = (async () => {
    try {
      await atMost(change.down, DOWN_BY);
      const signal = navigator.onLine !== false;
      let answer = null;
      try { answer = await send(write); }
      catch (error) {
        if (!keeps(error)) {
          if (aside(error)) error.aside = await putAside(write, error); else await takeUp([change]);
          throw error;
        }
        change.out = mayBeThere(error, signal);
        await letWait([change], error);
        return {answer: null, held: true, offline: noSignal(error), id};
      }
      change.heard = true;
      overWith(change);
      // And out with whatever older one this made pointless, where it could not take its place in time.
      await dropQueued(row => row.id === id || (row.at <= write.at && takesPlaceOf(write, row)));
      return {answer, held: false, offline: false, id};
    } finally { underway.delete(id); }
  })();
}
const takesPlaceOf = (write, row) => row !== write && !mergeQueue([row], write).includes(row);
/* That one is there, so whatever it took the place of is over as well, even if it is only now said not to have got there. */
function overWith(change) {
  if (change.over) return;
  change.over = true;
  for (const one of change.instead) if (one.change) overWith(one.change);
}
/* These did not get there, or were not tried, and are of the ones that wait from now on. Not where something else has taken
   the place meanwhile, nor what was rubbed out; but where that something was taken back again, this is written down once more. */
async function letWait(changes, error = null) {
  const next = holding.then(async () => {
    const rows = await allWrites(), kept = new Map(), again = [];
    for (const change of changes) {
      const {id, write} = change, {value} = write, row = rows.find(one => one.id === id);
      const heardOf = writtenIn(queueKey(write)).filter(one => one.there).map(one => one.what);
      if (!error) change.out = false;
      if (error && write.token) write.token = tokenAfter(error, write.token);
      if (value && value.sent) write.value = {...value, sent: value.sent.filter(what => !heardOf.includes(what))};
      if (row) kept.set(id, {...row, ...write, out: change.out});
      else if (!change.over && !rubbedOut.has(id) && !rows.some(one => one.at > write.at && takesPlaceOf(one, write))) again.push(change);
    }
    if (kept.size) await Waiting.put([...kept.values()]).catch(() => {});
    if (!again.length) for (const {id} of changes) underway.delete(id);
    paintHeld(rows.map(row => kept.get(row.id) || row));
    return again;
  });
  holding = next.catch(() => {});
  try { const again = await next; if (again.length) { await holdWrites(again); for (const {id} of changes) underway.delete(id); paintHeld(await allWrites()); } }
  finally { for (const {id} of changes) underway.delete(id); }
}
/* These are not to be sent after all: out again, and what they took the place of is back, as far as it is not over itself. */
function takeUp(changes) {
  for (const change of changes) { change.over = true; underway.delete(change.id); }
  const next = holding.then(async () => {
    const rows = await allWrites(), out = changes.filter(({id}) => rows.some(row => row.id === id));
    const back = out.flatMap(({instead}) => instead).filter(({change}) => !(change && change.over)).map(({row}) => row);
    if (out.length) await Waiting.put(back, out.map(({id}) => id));
    paintHeld([...rows.filter(row => !out.some(({id}) => id === row.id)), ...back]);
  });
  return holding = next.catch(() => {});
}
/* How much of what was changed here Zotero does not have yet, and how much of it it will not have. */
function paintHeld(all, {sending = false, retry = false} = {}) {
  const mark = $('held'), rows = all.filter(row => !underway.has(row.id));
  if (!mark) return;
  const refused = rows.filter(row => row.refused).length, waiting = rows.length - refused;
  mark.hidden = !rows.length && !sending;
  mark.disabled = !!sending;
  mark.classList.toggle('flushing', !!sending);
  mark.setAttribute('aria-busy', String(!!sending));
  if (sending) mark.textContent = t('보내는 중…');
  else if (waiting && refused) {
    const [pending, ...aside] = T('보낼 변경 {0}건 · 못 보낸 {1}건', waiting, refused).split(' · ');
    mark.textContent = pending;
    el('span', {class: 'held-divider', text: ' · '}, mark);
    el('span', {text: aside.join(' · ')}, mark);
  } else if (refused) mark.textContent = T('못 보낸 변경 {0}건', refused);
  else if (waiting) mark.textContent = retry && rows.some(row => !row.refused && row.kind !== 'pick') ? `${T('보낼 변경 {0}건', waiting)} · ${t('다시 시도')}` : T('보낼 변경 {0}건', waiting);
  else mark.textContent = '';
}

/* What has been written from here in one place: the words of a note, the memo on a mark, its colour. The place
   goes by the name its change has in the queue, and what is last in it was written last. While an answer is
   still to come, or when it was lost, Zotero may have any of them, and then nobody else has changed anything.
   Of one that is heard of (`there`: what Zotero had then, and at which version) that can no longer be said: found
   there again later, it is the Mac that has gone back to it. */
const written = new Map();
const writtenIn = place => written.get(place) || written.set(place, []).get(place);
function wrote(place, what) {
  const mine = {what, row: '', there: null};                    // and the row it waits in, once it has to
  writtenIn(place).push(mine);
  return mine;
}
const heard = (mine, version, is) => { mine.there = {version, is}; };
const versionIn = (response, before = 0) => Number(response.headers.get('Last-Modified-Version')) || Number(before) + 1;
/* What the next one there sets out from: what the reader had before them, or what has gone in from here since that was read. */
const setsOutFrom = (place, version, is) => writtenIn(place)
  .reduce((from, {there}) => (there && there.version && there.version >= from.version ? there : from), {version: version || 0, is});
/* One that waits is the one it was when it was kept, or older than all that was written since the app was opened. */
function wroteBefore(place, what, row) {
  const mine = writtenIn(place).find(one => one.row === row) || {what, row, there: null};
  if (!writtenIn(place).includes(mine)) writtenIn(place).unshift(mine);
  return mine;
}
const writtenAfter = (place, mine) => writtenIn(place).slice(writtenIn(place).indexOf(mine) + 1).filter(one => !one.back);
/* What waited and was taken back is not what was written last there, unless it is put back. */
const takenBack = (rows, back) => rows.forEach(row => writtenIn(queueKey(row)).forEach(one => { if (one.row === row.id) one.back = back; }));
const unwrite = (place, mine) => written.set(place, writtenIn(place).filter(one => one !== mine));
/* All of it that nobody has heard of, with what the app was closed on. */
const WROTE = {
  status: value => [value],
  rating: value => [value],
  noteEdit: ({text, sent = []}) => [...sent, wordsOf(noteTextToHtml(text))],
  comment: ({comment}) => [clean(comment)],
  recolour: ({colour}) => [clean(colour)]
};
// A note on its way also carries the words it replaced (sent), even if their answer just came in.
const unheard = async place => [...(await heldWrites({includeSending: true})).filter(row => queueKey(row) === place).flatMap(row => WROTE[row.kind](row.value)),
  ...writtenIn(place).filter(one => !one.there).map(one => one.what)];
/* Zotero has something else there than this phone thought. 'done' when it is what was to be written, or was written
   from here after that; 'ours' when it was written from here before, and nobody has heard of it; and '' when it is
   somebody else's. */
async function whose(place, there, mine) {
  if (there === mine.what || writtenAfter(place, mine).some(one => one.what === there)) return 'done';
  return (await unheard(place)).includes(there) ? 'ours' : '';
}

/* What goes out as a post, and so under a token: a note, a mark, and an edit to a note, which is posted
   beside the old one when the Mac has written in that meanwhile; and a translation where there is no note of it yet. */
const POSTS = new Set(['note', 'mark', 'pick', 'noteEdit', 'translation']);
/* This many in a row that could not be taken, and it is the server rather than the changes. */
const NOES = 3;
/* Zotero replies 412 when a POST carries a Zotero-Write-Token it already accepted: it went up before,
   and only the answer to it was lost. (Said of one thing by name, a 412 is a no like any other.) */
const takenBefore = error => { if (error.status !== 412 || error.notMade) throw error; return null; };

/* But it remembers a token for twelve hours only. What has waited longer than that is looked for before it is
   sent: it may have gone in at the time, and would be made a second time now. */
const TOKEN_LASTS = 11 * 3600_000;
const forgotten = at => Date.now() - (at || 0) > TOKEN_LASTS;
const newestUnder = async (key, type) =>
  (await api(`/items/${key}/children?itemType=${type}&sort=dateAdded&direction=desc&limit=100`)).json();
const sameMark = mark => ({data}) => ['annotationType', 'annotationSortIndex', 'annotationPosition'].every(name => data[name] === mark[name]);
/* One that has no name here is known by its looks. In another colour it has been changed on the Mac since, and is not it any more. */
const looksLike = mark => row => sameMark(mark)(row) && row.data.annotationColor === mark.annotationColor;
const likeIt = async mark => (await newestUnder(mark.parentItem, 'annotation')).find(looksLike(mark));
/* The words alone may have been written on that paper before, so the note is from then as well, give or take a clock. */
async function postNoteOnce(key, text, {token, at = Date.now()}) {
  const html = noteTextToHtml(text), then = at - 3600_000;
  if (forgotten(at) && (await newestUnder(key, 'note'))
    .some(({data}) => wordsOf(data.note) === wordsOf(html) && Date.parse(data.dateAdded) > then)) return null;
  return postNote(key, text, {token}).catch(takenBefore);
}

/* One change sent, each kind in its own way. What a failure means is not decided here. The answer is what is to be said of it:
   nothing where it went as it was asked, and a line where the same thing had been changed somewhere else as well. */
async function deliver(write, token) {
  const {id, kind, key, value, at, look, known} = write;
  if (kind === 'note') {
    // Words put under a paper that is in the trash by now would go with it, and nobody have seen them.
    if ((await freshChild(key)).data.deleted) throw Object.assign(new Error(t('Zotero에서 지워진 항목입니다')), {status: 404});
    await postNoteOnce(key, value, {token, at});
    return '';
  }
  /* The marks a reader drew with no signal. A mark is posted as it was drawn; one taken off
     is taken off by its key — and one the server no longer has (404, or a version that has
     moved on) is already gone, which is what was wanted. */
  if (kind === 'mark') {
    const saved = (look ? await likeIt(value) : forgotten(at) && (await newestUnder(value.parentItem, 'annotation')).find(sameMark(value)))
      || await postMark(value, {token}).catch(error => takenBefore(error) || nameOfMark(value));
    if (!saved || rubbedOut.has(id)) return '';                      // rubbed out while it was on its way: it is seen to there
    paper.localMarks = paper.localMarks.filter(row => row._queueId !== id);
    const undoEntry = (paper.inkUndo || []).find(e => e.tempItem && e.tempItem._queueId === id);
    if (undoEntry) { undoEntry.key = saved.key || ''; undoEntry.version = saved.version || 0; }
    // It goes with the marks at hand only when they are those of its own paper: that may be closed by now, and the page of another be open.
    const about = paper.attachment && paper.attachment.key === value.parentItem ? paper.item : await paperOf({kind, value});
    if (about && about.key === paper.marksOf) keepMark(saved);
    return '';
  }
  if (kind === 'unmark') return forgetMark(value, known);
  if (kind === 'recolour' || kind === 'comment') return patchMark(write);
  if (kind === 'noteEdit') return patchNoteItem({...value, token, at}, wroteBefore(queueKey({kind, key}), wordsOf(noteTextToHtml(value.text)), id));
  if (kind === 'noteDelete') return deleteNoteItem(value, known);
  if (kind === 'translation') return deliverTranslation(value, token);
  if (!INTENT[kind]) throw Object.assign(new Error(String(kind || 'unknown')), {status: 400});
  // Made to the paper as Zotero has it, and not as it is on the screen: what else waits for it goes by itself.
  let theirs = '';
  await intendTo(await ownCopy(key) || liveItem(key) || await freshItem(key), write, how => { theirs = how; });
  return theirs === 'stands' ? t('다른 곳에서 나중에 바꾼 것을 그대로 두었습니다')
    : theirs ? t('다른 곳에서 바꾼 것을 여기서 고른 것으로 바꿨습니다') : '';
}

/* A mark that went up before, and whose answer was lost, has a name there that this phone never heard.
   While its paper is open the name is asked for: a mark without one could not be taken off again. */
async function nameOfMark(mark) {
  if (!paper.attachment || paper.attachment.key !== mark.parentItem) return null;
  try { return (await newestUnder(mark.parentItem, 'annotation')).find(sameMark(mark)) || null; } catch (_) { return null; }
}

/* The paper a change is about: the one it names, or the one that what it names hangs off. */
async function paperOf({kind, key, value}) {
  let at = kind === 'mark' ? value && value.parentItem : kind === 'translation' ? value.item : key;
  for (let up = 0; at && up < 3; up++) {
    const item = liveItem(at);
    if (item) return item;
    const row = await DB.get('items', at).catch(() => null);
    at = row && row.data && row.data.parentItem;
  }
  return null;
}

/* Zotero will not have this one as it is. It is kept by itself, with what was said of it, and the paper
   goes back to being what Zotero says it is. True when it is kept. */
async function putAside(write, error) {
  const status = Number(error.status) || 400;
  await Waiting.amend(write.id, row => ({...row, refused: status, why: String(error.says || error.message || '')})).catch(() => {});
  if (!INTENT[write.kind]) return Boolean(((await Waiting.get(write.id).catch(() => null)) || {}).refused);
  if (status === 404) {
    state.items = state.items.filter(x => x.key !== write.key);
    await DB.remove('items', [write.key]).catch(() => {});
  } else {
    await freshItem(write.key).catch(() => {});
  }
  return true;
}

/* One waiting change sent, and what came of it: 'sent'; 'gone', taken back meanwhile; 'refused', for
   good; 'later', when this one could not be taken but the next may be; 'stop', when none would be. `say` hears what is to be
   said of it, and of one that is refused the number Zotero gave. */
async function sendHeld(id, say) {
  // Read at its turn: what was undone, or set to something else, while others went out is not sent.
  const write = await Waiting.get(id);
  if (!write || write.refused || (write.user && write.user !== account.user)) return 'gone';
  const token = POSTS.has(write.kind) ? write.token || fallbackWriteToken(id) : '', signal = navigator.onLine !== false;
  if (signal && !write.out) await Waiting.amend(id, row => ({...row, out: true})).catch(() => {});
  try { say(await deliver(write, token)); }
  catch (error) {
    if (signal && !write.out && !mayBeThere(error, signal)) await Waiting.amend(id, row => ({...row, out: false})).catch(() => {});
    if (error.offline || error.busy) return 'stop';
    if (needsKey(error)) { showKeyTrouble(); return 'stop'; }     // keep offline work until write access is enabled
    if (isRefused(error)) {
      if (await putAside(write, error)) {
        // A refused edit is no longer an unanswered write, even in this session.
        const place = queueKey(write), mine = written.get(place)?.find(one => one.row === id);
        if (mine) unwrite(place, mine);
      }
      say(error.status);
      return 'refused';
    }
    const said = {tried: (write.tried || 0) + 1, why: String(error.message || '')};
    if (token) said.token = tokenAfter(error, token);
    await Waiting.amend(id, row => ({...row, ...said})).catch(() => {});
    return 'later';
  }
  for (const change of underway.values()) change.instead = change.instead.filter(({row}) => row.id !== id);     // nothing to go back to
  await Waiting.remove([id]).catch(() => {});
  return 'sent';
}

/* Everything that is waiting, sent: the oldest first, except that what Zotero has already said no to goes
   last, so that nothing stands in the way of what has not been tried. A change is only ever taken out of
   the queue by having gone, by the reader taking it back, or by a newer one taking its place. */
async function flushWrites({quiet = true} = {}) {
  // Claimed before the first await, or two of these would read the same queue and send it twice.
  if (!account.ready || moving || flushWrites.busy) return 0;
  flushWrites.busy = true;
  let sent = 0, refused = 0, later = 0, inRow = 0;
  const seen = new Set(), said = [], why = [];
  try {
    let queue = await readyToGo();
    await rememberMemos(queue);
    if (queue.length) paintHeld(queue, {sending: true});
    rounds: while (queue.length) {
      for (const {id, kind, key} of queue.sort((a, b) => (a.tried || 0) - (b.tried || 0))) {
        seen.add(id);
        // In turn with what is being pressed on the same paper now, so that the newer of the two lands last.
        const send = () => {
          const back = sendHeld(id, what => { if (what) (typeof what === 'string' ? said : why).push(what); })
            .finally(() => { onItsWay = {id: '', back: null}; });
          onItsWay = {id, back};
          return back;
        };
        const went = await (INTENT[kind] ? serializeItemWrite(key, send) : send());
        // The paper may have been fetched afresh on the way: what has not gone yet is put back on top of it.
        if (INTENT[kind]) await asItStands(key);
        if (went === 'stop') break rounds;
        if (went === 'gone') continue;
        if (went === 'later') { later++; if (++inRow === NOES) break rounds; continue; }
        inRow = 0;
        if (went === 'sent') sent++; else refused++;
      }
      queue = (await readyToGo()).filter(row => !seen.has(row.id));   // changed while these were going out
    }
  } finally {
    flushWrites.busy = false;
    const left = await allWrites();
    paintHeld(left, {retry: !quiet});
    if (sent || refused || later) render({keep: true});
    if (said.length || refused) {
      await showLeftAlone().catch(() => {});
      if (openDetail.again) openDetail.again({typing: true});
    }
    // Said even when nobody asked for these to be sent: what was changed on both sides is not as either of them left it.
    const lines = [];
    if (refused) lines.push(why.length === refused && why.every(status => status === 412)
      ? T('다른 곳에서 먼저 바뀐 메모 {0}건은 덮지 않고 따로 두었습니다', refused) : T('Zotero가 받지 않은 변경 {0}건을 따로 두었습니다', refused));
    if (new Set(said).size === 1) lines.push(said[0]);
    else if (said.length) lines.push(T('다른 곳에서도 바뀐 것이 {0}건 있어 맞췄습니다. 쓴 글은 모두 남아 있습니다', said.length));
    if (lines.length) toast(lines.join('. '));
    else if (sent && !quiet) toast(T('{0}건을 보냈습니다', sent));
  }
  return sent;
}

/* What has gone in from here is what this phone's own copy of a note or a mark says from then on. Or the next thing done to it
   with no signal would set out from what was there before, and this be taken for somebody else's doing. */
async function nowSays(key, data, version) {
  const row = (await DB.some('items', [key]).catch(() => []))[0];
  if (row) await DB.merge('items', [{...row, version, data: {...row.data, ...data, version}}]).catch(() => {});
}
/* Marks that are not as they were asked to be here, because the Mac had been at them first: they are put on the page as they are,
   once nothing waits any more to make them otherwise. */
const leftAlone = [];
async function showLeftAlone() {
  for (const row of leftAlone.splice(0)) {
    const about = await paperOf({key: row.key});
    if (about && about.key === paper.marksOf) keepMark(row);
  }
  await applyPendingMarks();
}

/* A mark taken off while there was no signal. By the time there is, the version this phone knew
   may have moved on — Zotero itself refuses that — so it is looked up once and taken off at
   whatever version it is now. One that is no longer there is not an error. And one on which somebody has written since is
   left: nothing brings back what is taken off, and those words were not on this page when it was asked for (`known`: what was). */
async function forgetMark({key, version, mark = null} = {}, known = []) {
  const has = row => { const memo = clean(row.data.annotationComment); return !!memo && !known.includes(memo); };
  const leave = row => { leftAlone.push(row); return t('다른 곳에서 메모를 적은 표시라 지우지 않았습니다'); };
  if (!key && mark) {
    const row = await likeIt(mark);                                          // rubbed out before it had a name here
    if (row && has(row)) return leave(row);
    ({key, version} = row || {});
  }
  if (!key) return '';
  try {
    try { await deleteMark(key, version); }
    catch (error) {
      if (error.status !== 412) throw error;
      const row = await freshChild(key);
      if (has(row)) return leave(row);
      await deleteMark(key, row.version);
    }
  } catch (error) { if (error.status !== 404) throw error; }
  return '';
}

/* Older phones queued the mark's version but not its text. Only a copy at that exact
   version can tell us what the reader saw before a queued recolour advanced the version. */
async function rememberMemos(queue) {
  for (const write of queue) {
    if (write.kind !== 'comment' || write.before || !write.value?.version) continue;
    const copy = await ownCopy(write.key);
    if (copy?.version !== write.value.version) continue;
    await Waiting.amend(write.id, row => ({...row, before: [SAID.comment(copy)]})).catch(() => {});
  }
}

/* The colour of a mark, or the memo on it, made what was asked for here when Zotero could not be told. Where something else was
   made of it on the Mac first, that is not written over. A colour is left. So is a memo, and these words are set aside: sent
   again by somebody who has been told so (`told`), they go below it. */
async function patchMark(write) {
  const {id, kind, key, value, told} = write, memo = kind === 'comment', name = memo ? 'annotationComment' : 'annotationColor';
  const ours = String((memo ? value.comment : value.colour) ?? ''), mine = wroteBefore(queueKey(write), clean(ours), id);
  if (!key || !(memo || ours)) return '';
  const put = async (version, to = ours) => {
    const now = versionIn(await api(`/items/${key}`, {
      method: 'PATCH', body: {[name]: to}, headers: {'If-Unmodified-Since-Version': String(Number(version) || 0)}
    }), version);
    heard(mine, now, to);
    await nowSays(key, {[name]: to}, now);
    return '';
  };
  try { return await put(value.version); }
  catch (error) {
    // Unlike a colour, words written on a mark that is gone are still somebody's words: whoever asked is told.
    if (error.status === 404 && !memo) return '';
    if (error.status !== 412) throw error;
    const row = await freshChild(key), there = clean(row.data[name]);
    // An earlier version of this app did not keep what was there before: a memo it does not know is somebody's, too.
    const theirs = memo ? !!there && (write.before ? saidElsewhere(row, write) : there !== clean(ours)) : saidElsewhere(row, write);
    if (!theirs) return put(row.version);
    if (memo && clean(ours) && ` ${there}`.endsWith(` ${clean(ours)}`)) return '';       // these went in below them before
    if (told) {
      const both = `${row.data[name]}\n\n${ours}`;
      await put(row.version, both);
      leftAlone.push({...row, data: {...row.data, [name]: both}});
      return t('다른 곳에서 쓴 메모 아래에 이어 적었습니다');
    }
    leftAlone.push(row);
    if (memo && clean(ours)) throw Object.assign(error, {refused: true});
    return memo ? t('다른 곳에서 고친 메모라 지우지 않았습니다') : t('다른 곳에서 먼저 바꾼 색을 그대로 두었습니다');
  }
}

const HTML_ENTITIES = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' '};
function decodeHtmlEntities(s) {
  return String(s ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, ent) => {
    const low = ent.toLowerCase();
    if (HTML_ENTITIES[low] !== undefined) return HTML_ENTITIES[low];
    if (low.startsWith('#x')) {
      const cp = parseInt(low.slice(2), 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    }
    if (low.startsWith('#')) {
      const cp = parseInt(low.slice(1), 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    }
    return m;
  });
}

function htmlToNoteText(rawHtml) {
  const withBreaks = String(rawHtml ?? '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|h[1-6]|blockquote|tr)>/gi, '\n\n')
    .replace(/<[^>]+>/g, '');
  return decodeHtmlEntities(withBreaks)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function isSimpleNoteHtml(rawHtml) {
  const s = String(rawHtml ?? '');
  if (/<(?!\/?(?:p|br|div)\b)[a-z]/i.test(s)) return false;
  if (/data-(?:citation|annotation|schema)/i.test(s)) return false;
  return true;
}

function noteTextToHtml(text) {
  const body = String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n').map(line => line.replace(/[ \t]+$/g, '')).join('\n')
    .trim();
  if (!body) return '';
  return body.split(/\n{2,}/).map(p => `<p>${p.replace(/[&<>]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;'})[c]).replace(/\n/g, '<br>')}</p>`).join('');
}

/* One thing refused by name, in an answer that took the request, is refused for what it is. So a 409
   here is not a locked library — that would have refused the request whole — and waiting will not help.
   Only a fault of the server's own may be over by the next time. */
function refusedByName(failed, message) {
  const status = Number(failed.code) || 400;
  return Object.assign(new Error(message),
    {status, refused: status < 500, notMade: true, says: String(failed.message || '')});
}

async function postNote(key, text, {token = ''} = {}) {
  // Trimmed, but the line breaks are the writer's: clean() would run the paragraphs together.
  const html = noteTextToHtml(text);
  if (!html) return null;
  const response = await api('/items', {
    method: 'POST',
    headers: {'Zotero-Write-Token': token || writeTokenFor()},
    body: [{itemType: 'note', parentItem: key, note: html, tags: []}]
  });
  const result = await response.json();
  const failed = result.failed && Object.values(result.failed)[0];
  if (failed) throw refusedByName(failed, t('메모를 저장하지 못했습니다'));
  return result;
}

/* A note by its words and where its lines end, however its HTML has been put since. */
const wordsOf = html => hashBlockText(htmlToNoteText(html).replace(/\n/g, ' \u00b6 '));
/* Whether there is nothing in it but words and lines, as this phone writes a note, with or without the wrapper that Zotero
   puts round one. A picture, a citation, a bold word or an indent is somebody's work, though the words are the same. */
const wordsAlone = html => !/<[a-z!/]/i.test(String(html || '').replace(/<\/?(?:p|div)>|<br\s*\/?>|<div class="zotero-note[^"]*">/gi, ''));
const sameNote = (a, b) => a === b || (wordsAlone(a) && wordsAlone(b) && wordsOf(a) === wordsOf(b));

/* The guard always goes, even when this phone does not know the version: Zotero answers a write that has
   none with 428 however often it is sent, and one that says 0 with 412, which is looked into below.

   A note that is gone (404) is not an edit made: the words are the reader's, and whoever asked is told. */
async function patchNoteItem({key, version = 0, text = '', baseHtml = '', parentKey = '', token = '', at} = {}, mine) {
  const html = noteTextToHtml(text);
  if (!key || !html) return '';
  const put = async held => {
    const now = versionIn(await api(`/items/${key}`, {
      method: 'PATCH', body: {note: html}, headers: {'If-Unmodified-Since-Version': String(held || 0)}
    }), held);
    heard(mine, now, html);
    await nowSays(key, {note: html}, now);
    return '';
  };
  try { return await put(version); }
  catch (error) {
    if (error.status !== 412) throw error;
    const fresh = await freshChild(key);
    const remoteHtml = String(fresh.data?.note || '');
    // It may be this very change that is in the way: it went in, and only the answer to it was lost.
    const from = await whose(queueKey({kind: 'noteEdit', key}), wordsOf(remoteHtml), mine);
    if (from === 'done') { heard(mine, fresh.version, remoteHtml); return ''; }
    /* What the Mac has made of the note since this edit began is kept, and these words are put beside it as a note of
       their own. It is the Mac's as soon as there is more to it than words, whoever wrote those. And in the trash, where the
       Mac has put the note, nobody would see them. */
    const parent = parentKey || (fresh.data || {}).parentItem, binned = !!(fresh.data || {}).deleted;
    if (parent && (binned || (remoteHtml && !(from && wordsAlone(remoteHtml)) && !sameNote(remoteHtml, baseHtml)))) {
      await postNoteOnce(parent, text, {token, at});
      heard(mine, 0, '');
      return binned ? t('다른 곳에서 지운 메모라, 여기서 쓴 글은 새 메모로 넣었습니다')
        : t('다른 곳에서도 고친 메모라, 여기서 쓴 글은 새 메모로 따로 두었습니다');
    }
    return put(fresh.version);
  }
}

/* `known` is what the note said, as far as anybody here knew, when it was thrown away. Where the Mac has written something else
   in it since, it is not: the reader has not seen that. */
async function deleteNoteItem({key, version = 0} = {}, known = null) {
  if (!key) return '';
  const bin = held => api(`/items/${key}`, {
    method: 'PATCH', body: {deleted: 1},
    headers: {'If-Unmodified-Since-Version': String(held || 0)}
  });
  try {
    try { await bin(version); }
    catch (error) {
      if (error.status !== 412) throw error;
      const {version: now, data = {}} = await freshChild(key), there = wordsOf(data.note);
      const here = known && [...known, ...writtenIn(queueKey({kind: 'noteEdit', key})).map(one => one.what)];
      if (data.deleted) return '';
      if (here && !here.includes(there)) return t('다른 곳에서 고친 메모라 지우지 않았습니다');
      await bin(now);
    }
  } catch (error) { if (error.status !== 404) throw error; }
  return '';
}

/* Null when it could not go and other words have been written since: those are the ones that count. */
async function saveEditedNote(note, text, {parentKey = ''} = {}) {
  const {key} = note, place = queueKey({kind: 'noteEdit', key});
  const from = setsOutFrom(place, note.version, String(note.data?.note || '')), mine = wrote(place, wordsOf(noteTextToHtml(text)));
  const [change] = putDown([{kind: 'noteEdit', key, value: {key, version: from.version, text, baseHtml: from.is, parentKey}, mine}]);
  try {
    const {answer, held, offline} = await seeIn(change, ({value, token}) => patchNoteItem({...value, token}, mine));
    return held && writtenAfter(place, mine).length ? null : {held, offline, said: answer};
  } catch (error) { unwrite(place, mine); throw error; }
}

async function removeNote({key, version = 0, data = {}}) {
  const [change] = putDown([{kind: 'noteDelete', key, value: {key, version}, known: [wordsOf(data.note)]}]);
  return seeIn(change, ({value, known}) => deleteNoteItem(value, known));
}

/* The same words for the same paper, asked for again while they are on their way, are the one note. */
const notesOut = new Map();
const noteOut = (key, text) => notesOut.get(`${key} ${text}`);
function addNote(item, text) {
  const name = `${item.key} ${text}`;
  if (!notesOut.has(name)) notesOut.set(name, sendNote(item, text).finally(() => notesOut.delete(name)));
  return notesOut.get(name);
}
async function sendNote({key}, text) {
  const [change] = putDown([{kind: 'note', key, value: text}]);
  const {answer, held, offline} = await seeIn(change, ({token}) => postNote(key, text, {token}));
  if (held) toast(offline ? t('신호가 없어 메모를 저장해 두었습니다. 연결되면 보냅니다') : heldSaid(false));
  return answer;
}

/* The one card above the library, used for the two things worth interrupting for. It has a
   single owner: every showing replaces what the buttons do, so two of them cannot both fire. */
function showCard({html, label, run, dismiss = '나중에'}) {
  const card = $('pair');
  if (!card) return;
  // The sentence carries a <b> in it, so it is looked up whole and then written as markup.
  $('pair-text').innerHTML = t(html);
  const go = $('pair-go'), hide = $('pair-hide');
  go.textContent = t(label);
  go.hidden = !label;
  go.onclick = run || null;
  hide.textContent = t(dismiss);
  hide.onclick = () => { card.hidden = true; };
  card.hidden = false;
}

/* A key the server refuses is not a passing failure: nothing will work until it is replaced,
   so it is said once, where it can be put right. */
function showKeyTrouble() {
  showCard({
    html: 'Zotero가 이 키를 거부했습니다. <b>Allow library access</b>와 <b>Allow write access</b>를 켜고 저장하면 새로 발급받지 않아도 바로 쓸 수 있습니다.',
    label: '설정 열기',
    run: () => { $('pair').hidden = true; openSettings(); },
    dismiss: '닫기'
  });
}

/* The big title gives way to the small one as the library is scrolled, and the bar grows its
   hairline only once there is something underneath it — what every list on this phone does. The
   two thresholds are apart so a title cannot flicker on a finger held still. */
const followed = new WeakMap();
export function followScroll(list, top, {after = 14} = {}) {
  if (!list || !top) return null;
  if (followed.has(list)) { const paint = followed.get(list); paint(); return paint; }
  let small = false;
  /* How far down the list the big thing has to go before the small one takes its place: a
     screenful of chrome needs fourteen pixels, a paper's own name needs the whole title block,
     or it would be said twice over at once. */
  const back = Math.max(1, after - 10);
  const paint = () => {
    const at = list.scrollTop || 0;
    if (at > after) small = true; else if (at < back) small = false;
    top.classList.toggle('shrunk', small);
    top.classList.toggle('lifted', at > 1);
  };
  list.addEventListener('scroll', paint, {passive: true});
  followed.set(list, paint);
  paint();
  return paint;
}

/* Dragging a list that is already at the top, far enough, asks for the library again — the
   gesture every other list on this phone has. The ring fills as it is pulled and keeps turning
   where it is until the library has actually arrived: one that vanished the moment the finger
   left would be saying the work was done. */
export const PULL = 62;
function pullToRefresh(list, run) {
  let from = null, pulled = 0, busy = false;
  const mark = el('div', {class: 'pull', 'aria-hidden': 'true'});
  list.parentNode.insertBefore(mark, list);   // above the list, so it pushes rather than covers
  const show = distance => {
    pulled = distance;
    mark.style.setProperty('--pull', `${Math.min(70, distance)}px`);
    mark.style.setProperty('--turn', `${Math.round(Math.min(1, distance / PULL) * 290)}deg`);
    mark.classList.toggle('ready', distance > PULL);
    mark.classList.toggle('on', distance > 4);
  };
  let fromX = 0;
  list.addEventListener('touchstart', event => {
    if (busy) { from = null; return; }
    from = list.scrollTop <= 0 && event.touches.length === 1 ? event.touches[0].clientY : null;
    fromX = event.touches[0] ? event.touches[0].clientX : 0;
    if (from !== null) mark.classList.add('pulling');     // following a finger, so no easing
    show(0);
  }, {passive: true});
  list.addEventListener('touchmove', event => {
    if (from === null || list.scrollTop > 0) { if (!busy) show(0); return; }
    const moved = event.touches[0].clientY - from;
    // A finger going sideways is pushing a paper aside, not asking for the library again.
    if (Math.abs(event.touches[0].clientX - fromX) > Math.abs(moved)) { show(0); return; }
    if (moved > 0) show(moved * 0.5);
  }, {passive: true});
  list.addEventListener('touchend', () => {
    const go = pulled > PULL;
    from = null;
    mark.classList.remove('pulling');
    if (!go) { show(0); return; }
    busy = true;
    mark.classList.add('busy');
    show(44);
    Promise.resolve().then(run).catch(() => {}).then(() => {
      busy = false;
      mark.classList.remove('busy');
      show(0);
    });
  }, {passive: true});
}

/* ---------- the phone's own keyboard ---------- */
/* How much of the screen the keyboard has taken. iOS does not shrink a layout pinned to the
   screen; it reports the smaller visible viewport instead, and anything below that line is
   simply under the keys. */
export const keyboardGap = (height, view) =>
  Math.max(0, Math.round((height || 0) - ((view?.height || height || 0) + (view?.offsetTop || 0))));

/* And it lifts the whole page to put the field it is about to fill above the keys — which in a
   layout pinned to the screen leaves the app sitting half off the top with a strip of nothing
   under it. The page is put back where it belongs, and what the keyboard covers is published so
   the end of a list stays reachable while it is up. */
function steadyKeyboard() {
  const put = () => { try { if (window.scrollY || window.pageYOffset) window.scrollTo(0, 0); } catch (_) {} };
  try {
    window.addEventListener('scroll', put, {passive: true});
    window.addEventListener('focusout', () => setTimeout(put, 0), true);
  } catch (_) {}
  const view = window.visualViewport;
  if (!view || !document.documentElement) return;
  const measure = () => {
    document.documentElement.style.setProperty('--kb', `${keyboardGap(window.innerHeight, view)}px`);
    put();
  };
  try { view.addEventListener('resize', measure); view.addEventListener('scroll', measure); } catch (_) {}
  measure();
}

/* ---------- the screens on top of the list ---------- */
/* Each sheet puts an entry in the history, so the phone's own back — the swipe from the edge in
   the home-screen app, the back button in Safari — closes it instead of leaving the app. A sheet
   is never hidden directly: it is hidden because the history went back past it, which is the only
   way the stack and the screen cannot drift apart. */
const sheets = [];
const SHEET_IDS = ['detail', 'listen', 'paper', 'collections', 'settings'];
export const MASTER_DETAIL_MIN = 900;
let activeDetailKey = '';

/* Wide iPad landscape / desktop: library list and paper detail stay side-by-side so switching papers
   needs one tap without losing scroll position or closing the list. Keeping split-detail on while
   a full-screen sheet (reader/settings) covers detail avoids reflowing #main underneath. */
function hasSplitDetail() {
  return (window.innerWidth || 0) >= MASTER_DETAIL_MIN
    && sheets.some(s => s.id === 'detail')
    && !!($('detail') && !$('detail').hidden);
}
export function isMasterDetail() {
  return hasSplitDetail() && !sheets.some(s => s.id !== 'detail');
}
function paintCurrentRow() {
  const list = $('list');
  if (!list) return;
  const want = hasSplitDetail() ? activeDetailKey : '';
  for (const row of list.querySelectorAll('.row[data-key]')) {
    const on = !!want && row.dataset.key === want;
    row.classList.toggle('current', on);
    if (on) row.setAttribute('aria-current', 'true');
    else row.removeAttribute('aria-current');
  }
}
function syncMasterDetail() {
  const layoutSplit = hasSplitDetail();
  const activeSplit = isMasterDetail();
  if (document.body && document.body.classList) {
    const was = document.body.classList.contains('split-detail');
    document.body.classList.toggle('split-detail', layoutSplit);
    if (was !== layoutSplit && $('filters')) slide($('filters'));     // beside a paper the library is another width
  }
  paintCurrentRow();
  return activeSplit;
}

/* What is underneath a sheet is not reachable while it is open — not by a swipe of VoiceOver and
   not by a tab — and the eye is put at the top of what just opened. */
function layerUp() {
  const top = sheets.length ? sheets[sheets.length - 1].id : '';
  const split = syncMasterDetail();
  for (const id of ['main', ...SHEET_IDS]) {
    const node = $(id);
    if (!node) continue;
    const below = !!top && id !== top && !(split && top === 'detail' && id === 'main');
    node.toggleAttribute('inert', below);
    if (SHEET_IDS.includes(id)) node.setAttribute('aria-hidden', String(below && node.hidden));
  }
  const detailNode = $('detail');
  if (detailNode && !detailNode.hidden) {
    detailNode.setAttribute('aria-modal', String(!split));
  }
}

function openSheet(id, leave = () => {}) {
  closeFloat();              // a menu belongs to the screen it was opened on
  const node = $(id);
  if (!node || sheets.some(sheet => sheet.id === id)) return false;
  const from = document.activeElement;
  sheets.push({id, leave, from});
  try { history.pushState({depth: sheets.length}, ''); } catch (_) {}
  node.hidden = false;
  node.setAttribute('role', 'dialog');
  node.setAttribute('aria-modal', 'true');
  const heading = node.querySelector('.detail-title');
  if (heading) {
    if (!heading.id) heading.id = `${id}-heading`;
    node.setAttribute('aria-labelledby', heading.id);
  }
  layerUp();
  // The way back out is where the eye and the keyboard should land first.
  const first = node.querySelector('.icon-btn, button, [href]');
  requestAnimationFrame(() => { try { first && first.focus({preventScroll: true}); } catch (_) {} });
  return true;
}
function closeSheet(id) {
  const at = sheets.findIndex(sheet => sheet.id === id);
  if (at < 0) { const node = $(id); if (node) node.hidden = true; return; }
  // Going back is what closes it; popped() below does the hiding.
  try { history.go(-(sheets.length - at)); } catch (_) { while (sheets.length > at) popped(); }
}
function popped() {
  const sheet = sheets.pop();
  if (!sheet) return;
  // In split view the library list stayed live and scrollable, so keep its current offset instead of a stale click offset.
  if (sheet.id === 'detail' && document.body && document.body.classList && document.body.classList.contains('split-detail') && $('list')) {
    state.at = $('list').scrollTop || 0;
  }
  const node = $(sheet.id);
  if (node) node.hidden = true;
  layerUp();
  try { sheet.from && sheet.from.focus && sheet.from.focus({preventScroll: true}); } catch (_) {}
  try { sheet.leave(); } catch (_) {}
}
function onPopState() {
  const depth = Number(history.state && history.state.depth) || 0;
  while (sheets.length > depth) popped();
}

/* The home-screen app has no back gesture of its own — iOS keeps that for Safari — so the sheets
   carry one: a finger from the left edge pulls the screen off to the right and what is under it
   comes back. Let go past a third of the way, or with a flick, and it goes; short of that it
   springs shut again, so a gesture started by accident costs nothing. */
export const BACK_EDGE = 32, BACK_FAR = 0.3, BACK_FLICK = 0.5, BACK_OUT = 200;
function dragBack(id) {
  const screen = $(id);
  if (!screen) return;
  let from = null, axis = '', at = 0, began = 0;
  const onTop = () => sheets.length > 0 && sheets[sheets.length - 1].id === id;
  const move = x => { at = x; screen.style.transform = x ? `translateX(${Math.round(x)}px)` : ''; };
  screen.addEventListener('touchstart', event => {
    from = null; axis = ''; at = 0;
    if (id === 'detail' && document.body && document.body.classList && document.body.classList.contains('split-detail')) return;
    if (!onTop() || !event.touches || event.touches.length !== 1) return;
    const touch = event.touches[0];
    if (touch.clientX > BACK_EDGE) return;
    // A page pushed sideways is being read, not dismissed: a zoomed PDF keeps its own gesture.
    for (const box of screen.querySelectorAll('.list, .pdf')) if ((box.scrollLeft || 0) > 0) return;
    from = {x: touch.clientX, y: touch.clientY};
    began = Date.now();
  }, {passive: true});
  screen.addEventListener('touchmove', event => {
    const touch = event.touches && event.touches[0];
    if (!from || !touch) return;
    const dx = touch.clientX - from.x, dy = touch.clientY - from.y;
    if (!axis) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      if (Math.abs(dy) >= Math.abs(dx)) { from = null; return; }   // a scroll, and it stays one
      axis = 'x';
      screen.classList.add('dragging');
      closeFloat();
    }
    move(Math.max(0, dx));
  }, {passive: true});
  const end = () => {
    const moved = at;
    /* Either taken far enough to mean it, or thrown off fast enough: a flick that covers only a
       third of the screen is still unmistakably a flick. */
    const quick = moved > 40 && moved / Math.max(16, Date.now() - began) > BACK_FLICK;
    const far = Math.max(70, (window.innerWidth || 390) * BACK_FAR);
    const go = axis === 'x' && (moved > far || quick);
    from = null; axis = ''; at = 0;
    screen.classList.remove('dragging');
    if (!go) { screen.style.transform = ''; return; }
    // Off the edge first, and only then is the history walked back: a screen that vanished
    // mid-gesture would look like a crash rather than a way out.
    screen.style.transform = 'translateX(100%)';
    setTimeout(() => { screen.style.transform = ''; closeSheet(id); }, BACK_OUT);
  };
  screen.addEventListener('touchend', end, {passive: true});
  screen.addEventListener('touchcancel', () => { from = null; axis = ''; at = 0; screen.classList.remove('dragging'); screen.style.transform = ''; }, {passive: true});
}

/* ---------- the sliding pill ---------- */
function slide(track) {
  const chosen = track.querySelector('[aria-pressed="true"]');
  let pill = track.querySelector(':scope > .ind');
  if (!pill) { pill = el('span', {class: 'ind', 'aria-hidden': 'true'}); track.insertBefore(pill, track.firstChild); }
  const box = track.getBoundingClientRect(), mark = chosen?.getBoundingClientRect();
  if (!chosen || !mark?.width || !box.width) { track.removeAttribute('data-ind'); pill.hidden = true; return; }
  pill.hidden = false;
  track.style.setProperty('--ind-w', `${Math.round(mark.width)}px`);
  track.style.setProperty('--ind-x', `${Math.round(mark.left - box.left)}px`);
  track.setAttribute('data-ind', 'on');
}

function buildFilters() {
  const track = $('filters');
  track.textContent = '';
  el('span', {class: 'ind', 'aria-hidden': 'true'}, track);
  for (const [id, label] of STATUSES) {
    const button = el('button', {type: 'button', 'aria-pressed': String(state.status === id), text: label}, track);
    button.addEventListener('click', () => {
      state.status = id;
      for (const other of track.querySelectorAll('button')) other.setAttribute('aria-pressed', String(other === button));
      slide(track);
      showing();
    });
  }
  requestAnimationFrame(() => slide(track));
}

/* ---------- the list ---------- */
const seenAt = key => Number(localStorage.getItem(KEYS.seen + key)) || 0;
const visible = () => sortRows(filterRows(state.items, {
  collection: state.collection,
  collections: state.collection && state.collection !== '__unfiled__' ? familyOf(state.collections, state.collection) : null,
  unfiledOnly: state.collection === '__unfiled__',
  status: state.status, tag: state.tag, q: state.q, statusOf,
  minRating: state.minRating,
  bakedOnly: state.bakedOnly && !!bakedNames,
  isBaked: paperHasBaked,
  offlineOnly: state.offlineOnly,
  isOffline: isOfflinePaper
}), state.sort, {seenAt, factsFor, dir: state.sortDir});

function paintBakedBtn() {
  const btn = $('btn-baked');
  if (!btn) return;
  const show = cloudLinked() || state.bakedOnly;
  btn.hidden = !show;
  btn.setAttribute('aria-pressed', String(state.bakedOnly));
  const loading = firstLook();
  btn.disabled = loading;
  btn.classList.toggle('loading', loading);
  btn.setAttribute('aria-busy', String(loading));
  if (loading) btn.setAttribute('title', t('맥 음성 목록 확인 중…'));
  else if (bakedState === 'auth') btn.setAttribute('title', t('클라우드 인증 만료 · 설정에서 다시 연결'));
  else if (bakedState === 'error') btn.setAttribute('title', t('클라우드 목록 오류 · 설정에서 확인'));
  else btn.removeAttribute('title');
}

const SORT_ICON_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 20V5M4 8l3-3 3 3"/><path d="M17 4v15M14 16l3 3 3-3"/></svg>';
function paintSortBtn() {
  const btn = $('btn-sort');
  if (!btn) return;
  const dir = state.sortDir || defaultSortDir(state.sort);
  const isDefault = state.sort === 'added' && dir === 'desc';
  btn.classList.toggle('sort-pill', !isDefault);
  if (isDefault) {
    btn.innerHTML = SORT_ICON_SVG;
    btn.setAttribute('aria-label', t('정렬'));
    return;
  }
  const found = SORTS.find(([id]) => id === state.sort);
  const label = found ? t(found[1]) : t('정렬');
  const arrow = dir === 'asc' ? '↑' : '↓';
  btn.textContent = '';
  el('span', {text: label}, btn);
  el('span', {class: 'sort-dir', text: arrow, 'aria-hidden': 'true'}, btn);
  btn.setAttribute('aria-label', `${t('정렬')}: ${label} ${arrow}`);
}

function stars(n) { return n ? '★'.repeat(n) + '☆'.repeat(5 - n) : ''; }
const STATUS_WORD = {unread: '안 읽음', reading: '읽는 중', done: '완료'};
/* The seven colours a paper can be marked with on the Mac, named for the reader. Green is 녹색
   rather than the plugin's 초록, because 초록 is already the word this app uses for an abstract. */
const MARK_WORD = {
  red: () => t('빨강'), orange: () => t('주황'), gold: () => t('노랑'), green: () => t('녹색'),
  teal: () => t('청록'), blue: () => t('파랑'), purple: () => t('보라')
};

/* What is being looked at, and the order it is in — always on screen, so a library that seems
   to be missing papers says why. */
function paintScope(total) {
  const bar = $('scope');
  bar.textContent = '';
  let activeCount = 0;
  if (state.collection) {
    activeCount++;
    const name = state.collection === '__unfiled__'
      ? t('미분류')
      : (state.collections.find(c => c.key === state.collection)?.data?.name || t('컬렉션'));
    const chip = el('button', {class: 'scope-chip', type: 'button', 'aria-label': T('{0} 해제', name)}, bar);
    el('span', {text: name}, chip);
    el('span', {class: 'x', text: '×', 'aria-hidden': 'true'}, chip);
    chip.addEventListener('click', () => { state.collection = ''; showing(); });
  }
  if (state.tag) {
    activeCount++;
    const chip = el('button', {class: 'scope-chip', type: 'button', 'aria-label': T('{0} 해제', state.tag)}, bar);
    el('span', {text: '#' + state.tag}, chip);
    el('span', {class: 'x', text: '×', 'aria-hidden': 'true'}, chip);
    chip.addEventListener('click', () => { state.tag = ''; showing(); });
  }
  if (state.minRating > 0) {
    activeCount++;
    const label = T('별점 {0}+', state.minRating);
    const chip = el('button', {class: 'scope-chip', type: 'button', 'aria-label': T('{0} 해제', label)}, bar);
    el('span', {text: label}, chip);
    el('span', {class: 'x', text: '×', 'aria-hidden': 'true'}, chip);
    chip.addEventListener('click', () => { state.minRating = 0; showing(); });
  }
  if (state.offlineOnly) {
    activeCount++;
    const label = t('오프라인 PDF');
    const chip = el('button', {class: 'scope-chip', type: 'button', 'aria-label': T('{0} 해제', label)}, bar);
    el('span', {text: label}, chip);
    el('span', {class: 'x', text: '×', 'aria-hidden': 'true'}, chip);
    chip.addEventListener('click', () => {
      state.offlineOnly = false;
      localStorage.setItem(KEYS.offlineOnly, 'off');
      showing();
    });
  }
  if (activeCount + (state.bakedOnly ? 1 : 0) + (state.status ? 1 : 0) >= 2 && activeCount >= 1) {
    const reset = el('button', {class: 'scope-chip scope-reset', type: 'button', text: '초기화'}, bar);
    reset.addEventListener('click', () => {
      state.collection = ''; state.tag = ''; state.minRating = 0;
      state.bakedOnly = false; state.offlineOnly = false;
      localStorage.setItem(KEYS.bakedOnly, 'off');
      localStorage.setItem(KEYS.offlineOnly, 'off');
      paintBakedBtn();
      showing();
    });
  }
  // Nothing to say about what is being looked at is itself worth a row of the screen.
  bar.hidden = !bar.firstChild;
  const colBtn = $('btn-collections');
  if (colBtn) {
    const scoped = !!(state.collection || state.tag || state.minRating > 0 || state.bakedOnly || state.offlineOnly);
    if (scoped) colBtn.setAttribute('data-scoped', 'on'); else colBtn.removeAttribute('data-scoped');
    colBtn.setAttribute('aria-label', scoped ? t('컬렉션 · 필터 적용 중') : t('컬렉션'));
  }
  void total;
}

/* The order the library is in: a menu under the button that opens it, with a tick against the one
   it is in now, rather than a row of its own taken up for ever by a thing changed once a week.
   Tapping the active sort row flips direction rather than doing nothing. */
function openSortMenu() {
  const curDir = state.sortDir || defaultSortDir(state.sort);
  floatMenu($('btn-sort'), SORTS.map(([id, label]) => ({
    id,
    label,
    dir: id === state.sort ? curDir : '',
    run: () => {
      if (state.sort === id) {
        state.sortDir = curDir === 'desc' ? 'asc' : 'desc';
      } else {
        state.sort = id;
        state.sortDir = defaultSortDir(id);
      }
      localStorage.setItem(KEYS.sort, state.sort);
      localStorage.setItem(KEYS.sortDir, state.sortDir);
      paintSortBtn();
      showing();
    }
  })), {chosen: state.sort});
}

/* Holding a finger on a row is how this phone asks for the things that are not worth a screen of
   their own, and the press is given up the moment the finger moves, so a scroll is never a hold.
   Both of the library's row gestures are listened for in wireRows below. */
export const HOLD = 480;

/* Pushed aside, a paper is marked: left is 완료, right is 안 읽음, and a paper already marked that
   way is cleared, so the same swipe undoes itself. What the release will do is drawn behind the
   row while the finger is still on it, because a gesture that commits something unseen is one
   nobody dares use twice. */
export const SWIPE = 72;
const SWIPE_PLAN = (status, way) => way === 'left'
  ? (status === 'done' ? {id: '', label: '표시 없음', tone: 'clear'} : {id: 'done', label: '완료', tone: 'done'})
  : (status === 'unread' ? {id: '', label: '표시 없음', tone: 'clear'} : {id: 'unread', label: '안 읽음', tone: 'unread'});
const SWIPE_MARK = {
  done: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 13 4 4 10-10"/></svg>',
  unread: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="5" fill="currentColor" stroke="none"/></svg>',
  clear: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>'
};
/* Past the threshold the row stops following the finger one pixel for one, so the end of the
   gesture is felt rather than guessed at. */
const resist = moved => Math.sign(moved) * (Math.abs(moved) <= SWIPE ? Math.abs(moved) : SWIPE + (Math.abs(moved) - SWIPE) * 0.35);

/* A held finger, on a list that has no swiping to share the touch stream with. The library's own
   rows are in wireRows below, where the same press has to be told apart from a push aside. */
function holdWithin(node, find, run) {
  let timer = null, from = null, on = null, answered = 0;
  const give = () => { if (timer) clearTimeout(timer); timer = null; };
  node.addEventListener('touchstart', event => {
    give();
    const touch = event.touches && event.touches[0];
    on = find(event);
    if (!touch || event.touches.length !== 1 || !on) { on = null; return; }
    from = {x: touch.clientX, y: touch.clientY};
    timer = setTimeout(() => { timer = null; answered = Date.now(); run(on); }, HOLD);
  }, {passive: true});
  node.addEventListener('touchmove', event => {
    const touch = event.touches && event.touches[0];
    if (!from || !touch) return;
    if (Math.abs(touch.clientX - from.x) > 10 || Math.abs(touch.clientY - from.y) > 10) give();
  }, {passive: true});
  node.addEventListener('touchend', give, {passive: true});
  node.addEventListener('touchcancel', give, {passive: true});
  node.addEventListener('contextmenu', event => {
    const found = find(event);
    if (!found) return;
    event.preventDefault();
    answered = Date.now();
    run(found);
  });
  return () => Date.now() - answered < 700;
}

/* ---------- picking several papers at once ---------- */
/* One paper at a time is a swipe; a shelf of them is this. Begun from a paper's own menu, as it
   is on this phone — the bar at the top counts what has been picked and holds the way out, and
   the bar at the bottom holds what can be done to them. */
const PICK_MARK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 13l4 4L19 7"/></svg>';
function setPicking(on, first = '') {
  state.picking = !!on;
  state.picked = new Set(on && first ? [first] : []);
  const main = $('main');
  if (main) main.classList.toggle('picking', state.picking);
  render({keep: true});
  paintPicked();
}
export const PICK_CAP = 200;
function paintPicked() {
  const on = state.picking, n = state.picked.size;
  const total = (render.rows || []).length;
  for (const id of ['btn-sort', 'btn-sync']) { const node = $(id); if (node) node.hidden = on; }
  const done = $('btn-picked');
  if (done) done.hidden = !on;
  const bar = $('pickbar');
  if (bar) bar.hidden = !on;
  const tabs = $('statusbar');
  if (tabs) tabs.hidden = on;
  const all = $('pick-all');
  const visibleRows = render.rows || [];
  const allVisiblePicked = visibleRows.length > 0 && visibleRows.every(r => state.picked.has(r.key));
  if (all) {
    if (allVisiblePicked) all.textContent = t('해제');
    else if (total > PICK_CAP && n >= PICK_CAP) all.textContent = T('모두 {0} 선택', total.toLocaleString());
    else all.textContent = total ? T('모두 ({0})', total.toLocaleString()) : t('모두');
  }
  for (const id of ['pick-col', 'pick-tag', 'pick-cite', 'pick-mark', 'pick-rate']) { const node = $(id); if (node) node.disabled = !n || batchApplying; }
  paintTopBtn();
  if (!on) return;
  const count = $('count');
  if (count && !batchApplying) count.textContent = n ? T('{0}편 선택', n.toLocaleString()) : t('선택');
}
/* Marked one after another rather than all at once: each write is its own intention against the
   paper as it stands on the server, which is what keeps a change made on the Mac meanwhile. */
let batchApplying = false;
async function applyPicked(what, value, said) {
  if (batchApplying) return;
  const keys = [...state.picked];
  if (!keys.length) return;
  // Record exact prior state / eligible keys so Undo never strips pre-existing tags or collections.
  const was = new Map();
  const targetKeys = [];
  for (const key of keys) {
    const item = liveItem(key);
    if (!item) continue;
    if (what === 'status' || what === 'rating') {
      was.set(key, what === 'status' ? statusOf(item) : ratingOf(item));
      targetKeys.push(key);
    } else if (what === 'colAdd') {
      if (!(item.data?.collections || []).includes(value)) targetKeys.push(key);
    } else if (what === 'tagAdd') {
      const cleanTag = clean(value);
      if (cleanTag && !(item.data?.tags || []).some(x => x.tag === cleanTag)) targetKeys.push(key);
    } else {
      targetKeys.push(key);
    }
  }
  if (!targetKeys.length) {
    setPicking(false);
    toast('이미 모두 반영되어 있습니다');
    return;
  }
  batchApplying = true;
  paintPicked();
  let result;
  try {
    result = await applyMany(what, () => value, targetKeys, {
      onProgress: (done, total) => {
        const count = $('count');
        if (count) count.textContent = `${done} / ${total}`;
      }
    });
  } finally {
    batchApplying = false;
  }
  if (result.error) {
    state.picked = new Set(result.remaining);
    render({keep: true});
    paintPicked();
    toast(result.done
      ? `${result.done}/${targetKeys.length} · ${result.error.message || t('일부 항목을 저장하지 못했습니다')}`
      : (result.error.message || t('저장하지 못했습니다')));
    return;
  }
  setPicking(false);
  const doneKeys = result.applied;
  const undoFn = (what === 'status' || what === 'rating')
    ? async () => {
        const r = await applyMany(what, key => was.get(key), doneKeys);
        toast(T('{0}편을 되돌렸습니다', r.done.toLocaleString()));
      }
    : (what === 'colAdd' || what === 'tagAdd')
      ? async () => {
          const rev = what === 'colAdd' ? 'colRemove' : 'tagRemove';
          const r = await applyMany(rev, () => value, doneKeys);
          toast(T('{0}편을 되돌렸습니다', r.done.toLocaleString()));
        }
      : null;
  toast(result.held
    ? T('{0}편을 저장해 두었습니다. 연결되면 보냅니다', result.done.toLocaleString())
    : T('{0}편을 {1}', result.done.toLocaleString(), said), {undo: undoFn});
}
async function applyMany(what, valueOf, keys, {onProgress = null} = {}) {
  let done = 0, held = 0, wentOffline = false, err = null;
  const applied = [], remaining = [];
  // All of it is written down before the first one goes: the app may be closed half way through.
  const changes = putDown(keys.filter(liveItem).map(key => ({kind: what, key, value: valueOf(key)})));
  for (const [i, change] of changes.entries()) {
    const {key, value} = change.write;
    if (!liveItem(key)) { await takeUp([change]); continue; }          // gone meanwhile
    try {
      const res = await writeIntent(key, what, value, {quiet: true, queueDirect: wentOffline, change});
      if (res && res.held) { held++; if (res.offline) wentOffline = true; }
      done++;
      applied.push(key);
      if (onProgress) onProgress(done, keys.length);
    } catch (error) {
      err = error;
      remaining.push(...changes.slice(i).map(one => one.write.key));
      await takeUp(changes.slice(i + 1));
      break;
    }
  }
  if (done) render({keep: true});
  return {done, held, applied, remaining, error: err};
}
function pickColMenu() {
  const byKey = new Map(state.collections.map(c => [c.key, c]));
  const labelOf = c => {
    const p = c.data?.parentCollection ? byKey.get(c.data.parentCollection) : null;
    const name = clean(c.data?.name);
    return p ? `${clean(p.data?.name)} / ${name}` : name;
  };
  const cols = state.collections.slice().sort((a, b) => labelOf(a).localeCompare(labelOf(b), 'ko'));
  if (!cols.length) { toast('컬렉션이 없습니다'); return; }
  floatMenu($('pick-col'), cols.map(c => ({
    id: `pc-${c.key}`, label: labelOf(c),
    run: () => applyPicked('colAdd', c.key, T('{0} 컬렉션에 넣었습니다', clean(c.data?.name)))
  })));
}
function pickTagMenu() {
  const top = usefulTags(state.items, {limit: 16});
  const items = [
    ...top.map(({tag}) => ({
      id: `pt-${tag}`, label: `#${tag}`,
      run: () => applyPicked('tagAdd', tag, T('#{0} 태그를 달았습니다', tag))
    })),
    ...(top.length ? [{sep: true}] : []),
    {id: 'pt-new', label: '새 태그 입력…', run: () => {
      const val = typeof prompt === 'function' ? clean(prompt(t('추가할 태그 이름')) || '') : '';
      if (val) applyPicked('tagAdd', val, T('#{0} 태그를 달았습니다', val));
    }}
  ];
  floatMenu($('pick-tag'), items);
}
async function copyPickedCitations() {
  const order = new Map((render.rows || []).map((r, i) => [r.key, i]));
  const keys = [...state.picked].sort((a, b) => (order.has(a) ? order.get(a) : 1e9) - (order.has(b) ? order.get(b) : 1e9));
  const rows = keys.map(liveItem).filter(Boolean);
  if (!rows.length) return;
  const text = rows.map(citationOf).join('\n');
  try {
    await navigator.clipboard.writeText(text);
    setPicking(false);
    toast(T('인용 {0}편을 복사했습니다', rows.length.toLocaleString()));
  } catch (_) { toast('복사하지 못했습니다'); }
}
function pickMarkMenu() {
  floatMenu($('pick-mark'), [
    {id: 'x-unread', label: '안 읽음', run: () => applyPicked('status', 'unread', '안 읽음으로 표시했습니다')},
    {id: 'x-reading', label: '읽는 중', run: () => applyPicked('status', 'reading', '읽는 중으로 표시했습니다')},
    {id: 'x-done', label: '완료', run: () => applyPicked('status', 'done', '완료로 표시했습니다')},
    {id: 'x-none', label: '표시 없음', run: () => applyPicked('status', '', '표시를 지웠습니다')}
  ]);
}
function pickRateMenu() {
  floatMenu($('pick-rate'), [5, 4, 3, 2, 1].map(n => ({
    id: `x-${n}`, label: '★'.repeat(n), run: () => applyPicked('rating', n, `${n}점을 주었습니다`)
  })).concat([{id: 'x-0', label: '별점 없음', run: () => applyPicked('rating', 0, '별점을 지웠습니다')}]));
}

/* ---------- what a row answers to ---------- */
/* Every paper answers to the same two gestures, so the library listens for them once, on itself,
   rather than seven times over on every row. A library scrolled to the end of a few thousand
   papers would otherwise be carrying tens of thousands of listeners, and each row would cost
   more to draw than it costs to show. */
function wireRows(list) {
  let row = null, key = '', from = null, axis = '', at = 0, plan = null, timer = null;
  /* When a gesture last answered for a row. The tap that ends a hold or a swipe must not also
     open the paper, and a moment rather than a flag is what says so: a right-click on a desktop
     ends in no tap at all, and a flag left standing would swallow the next real one. */
  let answered = 0;
  const RECENT = 700;
  const paper = () => liveItem(key);
  const liveRow = () => {
    if (row && row.isConnected) return row;
    if (key) row = list.querySelector(`.row.paper[data-key="${key}"]`);
    return row;
  };
  const slide = x => {
    at = x;
    const cur = liveRow();
    const face = cur && cur.querySelector('.face');
    if (face) face.style.transform = x ? `translateX(${Math.round(x)}px)` : '';
  };
  const paint = way => {
    const cur = liveRow();
    const act = cur && cur.querySelector('.act');
    plan = way && cur ? SWIPE_PLAN(statusOf(paper() || {data: {}}), way) : null;
    if (!act) return;
    act.className = plan ? `act on ${plan.tone} ${way}` : 'act';
    act.textContent = '';
    if (!plan) return;
    el('span', {class: 'mark', html: SWIPE_MARK[plan.tone]}, act);
    el('span', {text: plan.label}, act);
  };
  const give = () => { if (timer) clearTimeout(timer); timer = null; };
  const rowAt = event => {
    const on = event.target;
    return on && typeof on.closest === 'function' ? on.closest('.row.paper') : null;
  };
  /* Held down: everything a paper can be done to from here, without opening it and coming back
     out of it — the two screens it leads to, the two things worth copying, and the marks. */
  const askStatus = () => {
    const item = paper();
    const cur = liveRow();
    if (!cur || !item || state.picking) return;
    answered = Date.now();
    learned();
    const marks = [
      {id: 'unread', label: '안 읽음'}, {id: 'reading', label: '읽는 중'},
      {id: 'done', label: '완료'}, {id: '', label: '표시 없음'}
    ].map(choice => ({...choice, run: async () => {
      try { await mark(paper() || item, choice.id, choice.label); }
      catch (error) { toast(error.message); }
    }}));
    floatMenu(cur, [
      {label: '본문 듣기', icon: ICON.listen, run: () => openListen(paper() || item)},
      {label: 'PDF 보기', icon: ICON.pdf, run: () => openPaper(paper() || item)},
      {label: '인용 복사', icon: ICON.cite, run: () => copyCitation(paper() || item)},
      {label: '공유', icon: ICON.share, run: () => shareItem(paper() || item)},
      {sep: true},
      ...marks,
      {sep: true},
      {label: '여러 개 선택', icon: ICON.pick, run: () => setPicking(true, item.key)}
    ], {chosen: statusOf(item), lift: cur});
  };
  const mark = async (item, id, label) => {
    const was = statusOf(item);
    await setStatus(item, id);
    render({keep: true});
    toast(id ? `${label}으로 표시` : '표시를 지웠습니다', was === id ? {} : {undo: async () => {
      const live = liveItem(item.key) || item;
      await setStatus(live, was);
      render({keep: true});
      toast(was ? `${STATUS_WORD[was]}으로 되돌렸습니다` : '표시를 지운 것을 되돌렸습니다');
    }});
  };

  list.addEventListener('touchstart', event => {
    give();
    if (row) { slide(0); paint(''); row.classList.remove('swiping'); }
    row = null; key = ''; from = null; axis = ''; at = 0; plan = null;
    const touch = event.touches && event.touches[0];
    const on = rowAt(event);
    if (!touch || event.touches.length !== 1 || !on) return;
    row = on;
    key = on.getAttribute('data-key') || '';
    if (!paper()) { row = null; return; }
    from = {x: touch.clientX, y: touch.clientY};
    if (!state.picking) timer = setTimeout(() => { timer = null; askStatus(); }, HOLD);
  }, {passive: true});

  list.addEventListener('touchmove', event => {
    const touch = event.touches && event.touches[0];
    if (!row || !from || !touch) return;
    const dx = touch.clientX - from.x, dy = touch.clientY - from.y;
    /* The first ten pixels decide what the gesture is. A scroll must never drag a row sideways,
       a swipe must never be read as a scroll halfway through, and a finger that has moved at all
       is no longer a finger held still. */
    if (!axis) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      give();
      // While a shelf is being picked, a finger across a row is not a mark: the taps mean
      // something else entirely, and marking one of them under the others would be a surprise.
      axis = !state.picking && Math.abs(dx) > Math.abs(dy) * 1.3 ? 'x' : 'y';
      if (axis === 'x') { row.classList.add('swiping'); closeFloat(); }
    }
    if (axis !== 'x') return;
    slide(resist(dx));
    paint(dx < -10 ? 'left' : dx > 10 ? 'right' : '');
  }, {passive: true});

  const end = async () => {
    give();
    if (!row) return;
    const go = axis === 'x' && plan && Math.abs(at) > SWIPE;
    const what = plan, item = paper();
    row.classList.remove('swiping');
    slide(0);
    paint('');
    from = null; axis = '';
    if (!go || !item) return;
    answered = Date.now();         // the finger lifting off is not a tap on the paper
    learned();
    try { await mark(item, what.id, what.label); }
    catch (error) { toast(error.message); }
  };
  list.addEventListener('touchend', end, {passive: true});
  list.addEventListener('touchcancel', () => {
    give();
    if (!row) return;
    row.classList.remove('swiping');
    slide(0); paint('');
    from = null; axis = '';
  }, {passive: true});
  // A mouse has its own way of asking the same question.
  list.addEventListener('contextmenu', event => {
    const on = rowAt(event);
    if (!on) return;
    event.preventDefault();
    row = on; key = on.getAttribute('data-key') || '';
    answered = Date.now();
    askStatus();
  });

  const toggle = on => {
    const id = on.getAttribute('data-key') || '';
    if (state.picked.has(id)) state.picked.delete(id); else state.picked.add(id);
    const chosen = state.picked.has(id);
    on.setAttribute('aria-pressed', String(chosen));
    const spot = on.querySelector('.pick-mark');
    if (spot) { spot.className = `pick-mark${chosen ? ' on' : ''}`; spot.innerHTML = chosen ? PICK_MARK : ''; }
    paintPicked();
  };
  list.addEventListener('click', event => {
    const on = rowAt(event);
    if (!on) return;
    if (Date.now() - answered < RECENT) { answered = 0; return; }
    // While several are being picked, a tap picks rather than opens.
    if (state.picking) { toggle(on); return; }
    // Remembered so going back lands on the same row, not at the top of a freshly drawn list.
    state.at = list.scrollTop;
    state.drawn = state.shown;
    openDetail(on.getAttribute('data-key') || '');
  });
}

/* What was searched for, shown where it was found. The folding is done one character at a time,
   so an index into the folded text still points at a character of the original: an accent folds
   away to nothing and the Turkish dotted I folds into two, so one-for-one cannot be assumed. */
export function markTerms(parent, text, terms) {
  const whole = String(text ?? '').normalize('NFC');
  const plain = () => { parent.appendChild(document.createTextNode(whole)); return parent; };
  if (!terms || !terms.length || !whole) return plain();
  let folded = '';
  const at = [];
  for (let i = 0; i < whole.length; i++) {
    const piece = fold(whole[i]);
    for (let n = 0; n < piece.length; n++) at.push(i);
    folded += piece;
  }
  at.push(whole.length);
  const hits = [];
  for (const term of terms) {
    let from = 0, found;
    while (hits.length < 40 && (found = folded.indexOf(term, from)) >= 0) {
      hits.push([at[found], at[found + term.length]]);
      from = found + term.length;
    }
  }
  if (!hits.length) return plain();
  hits.sort((a, b) => a[0] - b[0]);
  // Two words that overlap in the text are one mark, not two nested ones.
  const runs = [];
  for (const [start, end] of hits) {
    const last = runs[runs.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else runs.push([start, end]);
  }
  let cut = 0;
  for (const [start, end] of runs) {
    if (start > cut) parent.appendChild(document.createTextNode(whole.slice(cut, start)));
    el('b', {text: whole.slice(start, end)}, parent);
    cut = end;
  }
  if (cut < whole.length) parent.appendChild(document.createTextNode(whole.slice(cut)));
  return parent;
}

/* One row. Kept apart so more of them can be added as the list is scrolled without redrawing
   what is already there. It carries no listeners of its own: the library above answers for it. */
function drawRow(item, list) {
  const row = el('button', {class: 'row paper', type: 'button', 'data-key': item.key}, list);
  // Behind the row: what pushing it aside would do. Drawn first so the face covers it.
  el('span', {class: 'act', 'aria-hidden': 'true'}, row);
  const face = el('span', {class: 'face'}, row);
  // The status is a mark in the margin beside the title: a labelled chip for it cost every row a
  // line of its own, and most of a library has no status at all.
  const status = statusOf(item);
  if (status) el('span', {class: `flag ${status}`, 'aria-label': STATUS_WORD[status]}, face);
  if (state.picking) {
    const chosen = state.picked.has(item.key);
    row.setAttribute('aria-pressed', String(chosen));
    el('span', {class: `pick-mark${chosen ? ' on' : ''}`, html: chosen ? PICK_MARK : ''}, face);
  }
  const terms = render.terms || [];
  const fact = factsFor(item.key);
  markTerms(el('h2', {}, face), displayTitleOf(item) || '(제목 없음)', terms);
  const meta = el('p', {class: 'meta'}, face);
  const who = [authorsOf(item), yearOf(item)].filter(Boolean).join(' · ');
  if (who) markTerms(el('span', {}, meta), who, terms);
  /* The journal's name in the ink the Mac paints it in — the one treatment the library cards there
     and these rows now share, so a paper is recognised by its journal before it is read. A journal
     whose masthead has no colour of its own keeps the plain meta ink rather than a meaningless grey. */
  const venue = venueOf(item) || (fact && fact.venue) || '';
  if (venue) {
    if (who) meta.appendChild(document.createTextNode(' · '));
    /* Zotero may hold the journal's abbreviated name ("Nat Rev Microbiol") where the Mac's file is
       keyed by the full one, so the colour is looked up under both. The name on the row stays the
       one this library keeps; only the ink comes from the other spelling. */
    const ink = inkFor(facts, venue) || (fact && fact.venue !== venue ? inkFor(facts, fact.venue) : null);
    const named = el('span', {class: 'venue'}, meta);
    if (ink) {
      named.classList.add('ink');
      named.style.setProperty('--j-ink', ink.ink);
      named.style.setProperty('--j-ink-d', ink.dark);
    }
    markTerms(named, venue, terms);
  }
  const rating = ratingOf(item);
  const tag = (item.data.tags || []).find(t => !TAG_STATUS[t.tag] && !/^style-custom:/.test(t.tag));
  // How far it got, by either road: the voice through the sentences or a finger through the pages.
  const heard = progressOf(item.key);
  const part = heard > 1 && heard < 99;
  const mark = markOf(fact);
  /* Whether the Mac has already read this one aloud. It is the thing a reader picks a paper by
     when the next hour is spent driving, and it was invisible until the paper was opened. */
  const voiced = paperHasBaked(item);
  const offline = isOfflinePaper(item);
  // The third line is only drawn for a paper that has something to say on it.
  if (rating || tag || part || fact || voiced || offline) {
    const foot = el('div', {class: 'foot'}, face);
    /* A paper marked by hand on the Mac wears that colour here as a dot — never as a bar down the
       edge of the row, which on a rounded card reads as a painted fingernail. */
    if (mark) {
      const colour = T('{0} 표시', MARK_WORD[mark]());
      el('span', {class: 'mark', 'data-mark': mark, title: colour, 'aria-label': colour}, foot);
    }
    if (fact && fact.jif) {
      const band = bandOf(fact.jif);
      el('span', {class: 'jif', 'data-band': band, text: fact.jif >= 10 ? String(Math.round(fact.jif)) : fact.jif.toFixed(1),
                  title: T('{0}의 임팩트 팩터', fact.venue || venueOf(item) || '')}, foot);
    }
    if (voiced) el('span', {class: 'voiced', title: '맥 음성 있음', 'aria-label': '맥 음성 있음',
                            html: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 14v-2a8 8 0 0 1 16 0v2"/><path d="M4 14h2.5v5H5.5A1.5 1.5 0 0 1 4 17.5zM20 14h-2.5v5h1A1.5 1.5 0 0 0 20 17.5z"/></svg>'}, foot);
    if (offline) el('span', {class: 'offline-tag', title: '이 폰에 저장됨', text: 'PDF'}, foot);
    if (fact && fact.cited) el('span', {class: 'muted small', text: T('인용 {0}', fact.cited.toLocaleString())}, foot);
    if (fact && fact.from && fact.from.length) {
      const flags = fact.from.map(flagOf).filter(Boolean).join('');
      if (flags) el('span', {class: 'from', text: flags, title: fact.from.join(' · ')}, foot);
    }
    if (rating) el('span', {class: 'stars', text: stars(rating)}, foot);
    if (tag) el('span', {class: 'chip', text: clean(tag.tag).slice(0, 18)}, foot);
    if (part) {
      /* The share is whichever road got furthest, so what it is called follows: the voice through
         the sentences says 들음, a finger or the Mac's reader through the pages says 읽음. */
      const voice = Number(localStorage.getItem(KEYS.pct + item.key)) || 0;
      const said = voice >= heard ? T('{0}% 들음', heard) : T('{0}% 읽음', heard);
      const bar = el('span', {class: 'heard', 'aria-label': said}, foot);
      el('i', {style: `width:${Math.min(100, heard)}%`}, bar);
      el('span', {class: 'muted', text: `${heard}%`, title: macRead(fact) || said}, foot);
    }
  }
  return row;
}

/* A gesture nobody knows about is a gesture nobody has. The two the library answers to are said
   once, at the top of it, and the line takes itself off for good the moment either one is used —
   so it is a thing you are told until you know it, not a thing you have to dismiss. */
const taught = () => localStorage.getItem(KEYS.tip) === 'off';
function learned() {
  if (taught()) return;
  localStorage.setItem(KEYS.tip, 'off');
  const line = $('list').querySelector('.tip');
  if (line) line.remove();
}
function drawTip(list) {
  if (taught() || state.items.length < 5 || state.q || state.picking) return null;
  const line = el('div', {class: 'tip'}, list);
  el('span', {text: '옆으로 밀면 완료 · 안 읽음, 꾹 누르면 듣기 · 보기 · 선택'}, line);
  const off = el('button', {class: 'x', type: 'button', 'aria-label': '안내 닫기', text: '×'}, line);
  off.addEventListener('click', () => { localStorage.setItem(KEYS.tip, 'off'); line.remove(); });
  return line;
}

/* A paper left half heard is the thing most likely to be wanted next, so the library offers it
   back rather than making it be found again. Only on the library itself: under a search or a
   filter, a paper that is not in what is being looked at has no business at the top of it. */
/* How far through a paper someone got, whichever road they took: the share of the sentences the
   voice has said, or the share of the pages a finger has turned, whichever is further on. */
export function shareOf({heard = 0, page = 0, pages = 0, read = 0} = {}) {
  const turned = page > 1 && pages > 1 ? Math.round(page / pages * 100) : 0;
  // What the Mac's own reader got through, which for most of a library is the only record there is.
  const mac = read > 0 ? Math.min(100, Math.round(read)) : 0;
  return Math.max(heard, turned, mac);
}
const progressOf = key => shareOf({
  heard: Number(localStorage.getItem(KEYS.pct + key)) || 0,
  page: Number(localStorage.getItem(KEYS.page + key)) || 0,
  pages: Number(localStorage.getItem(KEYS.of + key)) || 0,
  read: Number((factsFor(key) || {}).read) || 0
});

/* What the Mac recorded, as one line: how far through it got, how long it was read for, and when
   that was. Said as the Mac's own record, because this phone did not measure any of it. */
export function macRead(fact, {now = new Date()} = {}) {
  if (!fact) return '';
  const parts = [];
  if (fact.page > 0 && fact.pages > 0) parts.push(T('{1}쪽 중 {0}쪽까지', fact.page, fact.pages));
  else if (fact.page > 0) parts.push(T('{0}쪽까지', fact.page));
  else if (fact.read > 0) parts.push(`${Math.round(fact.read)}%`);
  if (fact.seconds >= 60) parts.push(T('{0}분 읽음', Math.round(fact.seconds / 60)));
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(fact.at || ''))) parts.push(dayAgo(fact.at, now));
  return parts.length ? T('맥에서 {0}', parts.join(' · ')) : '';
}

/* A date as a reader thinks of it: today, yesterday, so many days ago, and a plain date once it is
   far enough back that counting the days says nothing. */
export function dayAgo(day, now = new Date()) {
  const then = new Date(`${day}T00:00:00`);
  if (Number.isNaN(then.getTime())) return '';
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.round((today - then) / 86400000);
  if (days <= 0) return T('오늘');
  if (days === 1) return T('어제');
  if (days < 30) return T('{0}일 전', days);
  return T('{0}월 {1}일', then.getMonth() + 1, then.getDate());
}

/* Whichever of the two a paper was last left in the middle of — the voice or the page — because
   a reader coming back to a library wants the thing they were doing, not a choice about it. */
export function resumeOf({key, kind, heard, page, pages}) {
  if (!key) return null;
  if (kind === 'read') {
    if (!(page > 1)) return null;
    const pct = pages > 1 ? Math.round(page / pages * 100) : 0;
    if (pct > 98) return null;
    return {kind: 'read', said: T('이어 읽기 · {0}쪽', page), label: '이어 읽기', pct};
  }
  if (!(heard >= 1 && heard <= 98)) return null;
  return {kind: 'listen', said: T('이어 듣기 · {0}%', heard), label: '이어 듣기', pct: heard};
}
const RESUME_MARK = {
  listen: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5l11 7-11 7z"/></svg>',
  read: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3h7l5 5v13H7z" fill="none" stroke="currentColor"/><path d="M14 3v5h5" fill="none" stroke="currentColor"/></svg>'
};
function resumeSlots() {
  const legacyKey = localStorage.getItem(KEYS.last) || '';
  const legacyKind = localStorage.getItem(KEYS.kind) || 'listen';
  const listenKey = localStorage.getItem(KEYS.lastListen) || (legacyKind === 'listen' ? legacyKey : '');
  const readKey = localStorage.getItem(KEYS.lastRead) || (legacyKind === 'read' ? legacyKey : '');
  const listenAt = Number(localStorage.getItem(KEYS.lastListenAt)) || (legacyKind === 'listen' && listenKey ? 1 : 0);
  const readAt = Number(localStorage.getItem(KEYS.lastReadAt)) || (legacyKind === 'read' && readKey ? 1 : 0);
  const build = (key, kind, at) => {
    if (!key) return null;
    const item = state.items.find(paper => paper.key === key);
    if (!item) return null;
    const on = resumeOf({
      key, kind,
      heard: Number(localStorage.getItem(KEYS.pct + key)) || 0,
      page: Number(localStorage.getItem(KEYS.page + key)) || 0,
      pages: Number(localStorage.getItem(KEYS.of + key)) || 0
    });
    return on ? {...on, key, item, at} : null;
  };
  const slots = [build(listenKey, 'listen', listenAt), build(readKey, 'read', readAt)].filter(Boolean);
  slots.sort((a, b) => (b.at - a.at) || (a.kind === legacyKind ? -1 : 1));
  return slots;
}
function drawResume(list) {
  if (state.resumeDismissed || state.q || state.collection || state.tag || state.minRating || state.status || state.bakedOnly || state.offlineOnly || state.picking) return null;
  const slots = resumeSlots();
  if (!slots.length) return null;
  const primary = slots[0];
  const secondary = slots[1] || null;
  const samePaper = !!(secondary && secondary.key === primary.key);
  const card = el('section', {class: 'resume'}, list);
  const dismiss = () => {
    state.resumeDismissed = true;
    card.remove();
    const nextFocus = ($('list') && $('list').querySelector('.row .face')) || $('list');
    if (nextFocus && typeof nextFocus.focus === 'function') try { nextFocus.focus(); } catch (_) {}
  };
  // Swipe left on the resume card dismisses it for this session.
  let sx = 0, sy = 0, sAxis = '', sDx = 0;
  card.addEventListener('touchstart', event => {
    if (event.target && typeof event.target.closest === 'function' && event.target.closest('.resume-hist')) return;
    const touch = event.touches && event.touches[0];
    if (!touch || event.touches.length !== 1) return;
    sx = touch.clientX; sy = touch.clientY; sAxis = ''; sDx = 0;
  }, {passive: true});
  card.addEventListener('touchmove', event => {
    const touch = event.touches && event.touches[0];
    if (!touch || !sx) return;
    const dx = touch.clientX - sx, dy = touch.clientY - sy;
    if (!sAxis) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      sAxis = dx < 0 && Math.abs(dx) > Math.abs(dy) * 1.3 ? 'x' : 'y';
      if (sAxis === 'x') card.classList.add('swiping');
    }
    if (sAxis !== 'x') return;
    sDx = Math.min(0, dx);
    card.style.transform = `translateX(${Math.round(sDx)}px)`;
    card.style.opacity = String(Math.max(0.25, 1 + sDx / 220));
  }, {passive: true});
  const endSwipe = () => {
    card.classList.remove('swiping');
    if (sAxis === 'x' && sDx < -SWIPE) {
      card.style.transform = 'translateX(-110%)';
      card.style.opacity = '0';
      setTimeout(dismiss, 180);
    } else {
      card.style.transform = '';
      card.style.opacity = '';
    }
    sx = 0; sAxis = ''; sDx = 0;
  };
  card.addEventListener('touchend', endSwipe, {passive: true});
  card.addEventListener('touchcancel', endSwipe, {passive: true});

  const openSlot = slot => {
    const live = liveItem(slot.key) || slot.item;
    if (slot.kind === 'read') openPaper(live); else openListen(live);
  };
  const subtitleFor = slot => {
    if (slot.kind === 'listen' && cloudLinked() && bakedNames && !paperHasBaked(slot.item)) {
      return `${slot.said} · ${t('폰 음성')}`;
    }
    return slot.said;
  };

  const mainRow = el('div', {class: 'resume-main'}, card);
  const title = displayTitleOf(primary.item);
  const go = el('button', {class: 'resume-go', type: 'button', 'aria-label': `${title} ${primary.label}`}, mainRow);
  el('span', {class: `go ${primary.kind}`, html: RESUME_MARK[primary.kind]}, go);
  const what = el('span', {class: 'what'}, go);
  el('b', {text: title || '(제목 없음)'}, what);
  el('span', {text: subtitleFor(primary)}, what);
  if (primary.pct) {
    const bar = el('span', {class: 'heard'}, go);
    el('i', {style: `width:${Math.min(100, primary.pct)}%`}, bar);
  }
  go.addEventListener('click', () => openSlot(primary));

  if (samePaper) {
    const alt = el('button', {
      class: 'resume-alt', type: 'button',
      text: secondary.kind === 'read' ? '읽기' : '본문 듣기',
      'aria-label': `${title} ${secondary.label}`
    }, mainRow);
    alt.addEventListener('click', () => openSlot(secondary));
  }
  const off = el('button', {class: 'resume-x', type: 'button', 'aria-label': '안내 닫기', text: '×'}, mainRow);
  off.addEventListener('click', dismiss);

  if (secondary && !samePaper) {
    const subTitle = displayTitleOf(secondary.item) || t('(제목 없음)');
    const sub = el('button', {class: 'resume-sub', type: 'button', 'aria-label': `${subTitle} ${secondary.label}`}, card);
    el('span', {class: 'sub-tag', text: secondary.label}, sub);
    el('span', {class: 'sub-title', text: subTitle}, sub);
    el('span', {class: 'sub-at', text: subtitleFor(secondary).replace(/^[^·]+·\s*/, '')}, sub);
    sub.addEventListener('click', () => openSlot(secondary));
  }
  const histItems = recentViewedKeys()
    .filter(k => k !== primary.key && (!secondary || k !== secondary.key))
    .map(k => liveItem(k)).filter(Boolean).slice(0, 3);
  if (histItems.length) {
    const hist = el('div', {class: 'resume-hist', role: 'group', 'aria-label': t('최근 본 논문')}, card);
    for (const hItem of histItems) {
      const hTitle = displayTitleOf(hItem) || t('(제목 없음)');
      const hBtn = el('button', {class: 'pill', type: 'button', 'aria-label': hTitle}, hist);
      el('span', {class: 'chip-text', text: hTitle}, hBtn);
      hBtn.addEventListener('click', () => openDetail(hItem.key));
    }
  }
  return card;
}

/* ---------- what has been searched for before ---------- */
/* A box that remembers is the difference between searching twice and searching once. Kept short,
   newest first, and only what was typed with intent — two letters is a keystroke, not a search. */
export const RECENTS = 6;
function recentList() {
  try {
    const held = JSON.parse(localStorage.getItem(KEYS.recent) || '[]');
    return Array.isArray(held) ? held.filter(text => typeof text === 'string').slice(0, RECENTS) : [];
  } catch (_) { return []; }
}
function remember(text) {
  const word = clean(text);
  if (word.length < 2) return;
  const kept = [word, ...recentList().filter(other => other !== word)].slice(0, RECENTS);
  try { localStorage.setItem(KEYS.recent, JSON.stringify(kept)); } catch (_) {}
}
function forget(text) {
  const kept = recentList().filter(other => other !== text);
  try { localStorage.setItem(KEYS.recent, JSON.stringify(kept)); } catch (_) {}
  drawRecent();
}
function forgetAllRecent() {
  try { localStorage.removeItem(KEYS.recent); } catch (_) {}
  drawRecent();
}
/* Shown over the library while the box is open and empty, as this phone's own search does. */
function drawRecent() {
  const panel = $('recent');
  if (!panel) return;
  const words = recentList();
  const open = document.activeElement === $('q') && !clean(state.q) && words.length > 0;
  panel.hidden = !open;
  const list = $('list');
  if (list) list.hidden = open;
  paintTopBtn();
  if (!open) { panel.textContent = ''; return; }
  panel.textContent = '';

  const chips = el('div', {class: 'recent-chips'}, panel);
  if (cloudLinked()) {
    const bakedChip = el('button', {
      class: 'recent-chip', type: 'button', 'aria-pressed': String(state.bakedOnly)
    }, chips);
    el('span', {html: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 14v-2a8 8 0 0 1 16 0v2"/><path d="M4 14h2.5v5H5.5A1.5 1.5 0 0 1 4 17.5zM20 14h-2.5v5h1A1.5 1.5 0 0 0 20 17.5z"/></svg>'}, bakedChip);
    el('span', {text: '맥 음성'}, bakedChip);
    bakedChip.addEventListener('click', () => {
      toggleBakedOnly();
      $('q').blur();
      $('q-cancel').hidden = !clean(state.q);
      drawRecent();
    });
  }
  const starChip = el('button', {
    class: 'recent-chip', type: 'button', 'aria-pressed': String(state.minRating >= 4),
    text: T('별점 {0}+', 4)
  }, chips);
  starChip.addEventListener('click', () => {
    state.minRating = state.minRating >= 4 ? 0 : 4;
    $('q').blur();
    $('q-cancel').hidden = !clean(state.q);
    drawRecent();
    showing();
  });
  if (cachedPapers.size > 0 || state.offlineOnly) {
    const offChip = el('button', {
      class: 'recent-chip', type: 'button', 'aria-pressed': String(state.offlineOnly),
      text: '오프라인 PDF'
    }, chips);
    offChip.addEventListener('click', () => {
      state.offlineOnly = !state.offlineOnly;
      localStorage.setItem(KEYS.offlineOnly, state.offlineOnly ? 'on' : 'off');
      $('q').blur();
      $('q-cancel').hidden = !clean(state.q);
      drawRecent();
      showing();
    });
  }
  const thisYear = new Date().getFullYear();
  const yearChip = el('button', {
    class: 'recent-chip', type: 'button', text: T('{0}년 논문', thisYear)
  }, chips);
  yearChip.addEventListener('click', () => {
    const expr = `year:${thisYear}`;
    $('q').value = expr;
    state.q = expr;
    $('q').blur();
    $('q-cancel').hidden = false;
    drawRecent();
    showing();
  });

  const head = el('div', {class: 'group recent-head'}, panel);
  el('span', {text: '최근 검색'}, head);
  const clearAll = el('button', {class: 'recent-clear', type: 'button', text: '모두 지우기'}, head);
  clearAll.addEventListener('click', forgetAllRecent);

  for (const word of words) {
    const row = el('div', {class: 'row paper recent-row'}, panel);
    const face = el('button', {class: 'face', type: 'button'}, row);
    el('span', {class: 'ago', html: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>'}, face);
    el('h2', {text: word}, face);
    face.addEventListener('click', () => {
      $('q').value = word;
      state.q = word;
      $('q').blur();
      $('q-cancel').hidden = false;
      drawRecent();
      showing();
    });
    const off = el('button', {class: 'x', type: 'button', 'aria-label': `${word} 지우기`, text: '×'}, row);
    off.addEventListener('click', () => forget(word));
  }
}

/* How many papers are being looked at, said out loud once the drawing has settled. A live region
   over the list itself would read a thousand papers out every time one of them was marked; what a
   reader who cannot see the list needs is the number. */
let sayTimer = null, saidLast = -1;
function sayCount(n) {
  const node = $('said');
  if (!node) return;
  clearTimeout(sayTimer);
  sayTimer = setTimeout(() => {
    if (n === saidLast) return;
    saidLast = n;
    node.textContent = n ? T('{0}편', n.toLocaleString()) : t('해당하는 논문이 없습니다');
  }, 400);
}

/* What is being looked at has changed, so the list starts again from the top: three hundred
   papers down one list is nowhere in particular in another. */
function showing() {
  state.shown = 0;
  const list = $('list');
  if (list) list.scrollTop = 0;
  render();
}

function toggleBakedOnly() {
  if (firstLook()) return;
  state.bakedOnly = !state.bakedOnly;
  localStorage.setItem(KEYS.bakedOnly, state.bakedOnly ? 'on' : 'off');
  paintBakedBtn();
  showing();
}

function paintTopBtn() {
  const btn = $('btn-top');
  const list = $('list');
  const recent = $('recent');
  if (!btn || !list) return;
  const threshold = 2 * (window.innerHeight || 800);
  const show = !state.picking && (!recent || recent.hidden) && (list.scrollTop || 0) > threshold;
  btn.hidden = !show;
}

/* Whatever narrowed the library down to nothing is also the way back out of it. */
function clearNarrowing() {
  state.q = ''; state.collection = ''; state.tag = ''; state.status = ''; state.minRating = 0;
  state.bakedOnly = false; state.offlineOnly = false;
  localStorage.setItem(KEYS.bakedOnly, 'off');
  localStorage.setItem(KEYS.offlineOnly, 'off');
  const box = $('q');
  if (box) box.value = '';
  const cancel = $('q-cancel');
  if (cancel) cancel.hidden = true;
  drawRecent();
  buildFilters();
  paintBakedBtn();
  showing();
}

/* The list is drawn a screenful at a time. Everything that matches is counted and reachable; what
   is on screen is only what has been scrolled to, so a library of thousands opens at once. */
let more = null;
function drawMore() {
  const list = $('list');
  const rows = render.rows || [];
  const from = state.shown, to = Math.min(rows.length, from + PAGE);
  if (from >= to) return;
  const batch = document.createDocumentFragment();
  for (let i = from; i < to; i++) {
    // The heading is drawn where the list changes, whichever order it is in, and says how many
    // are under it — which is the one thing a heading can say that the rows cannot.
    const under = groupOf(rows[i], state.sort, {seenAt, factsFor});
    if (under && under !== render.group) {
      render.group = under;
      const head = el('h3', {class: 'group'}, batch);
      el('span', {text: displayGroup(under)}, head);
      const n = render.sizes ? render.sizes.get(under) : 0;
      if (n > 1) el('span', {class: 'n', text: T('{0}편', n.toLocaleString())}, head);
    }
    drawRow(rows[i], batch);
  }
  list.insertBefore(batch, more || null);
  state.shown = to;
  if (more && state.shown >= rows.length) { more.remove(); more = null; }
  paintCurrentRow();
}

const EN_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
                   'July', 'August', 'September', 'October', 'November', 'December'];
function displayGroup(name) {
  const s = String(name || '');
  if (!s || using() !== 'en') return s;
  const ym = /^(\d{4})년 (\d{1,2})월$/.exec(s);
  if (ym) return `${EN_MONTHS[Number(ym[2]) - 1] || ym[2]} ${ym[1]}`;
  const m = /^(\d{1,2})월$/.exec(s);
  if (m) return EN_MONTHS[Number(m[1]) - 1] || s;
  const y = /^(\d{4})년$/.exec(s);
  if (y) return y[1];
  if (s === '이번 주') return 'This week';
  if (s === '이번 달') return 'This month';
  if (s === '별점 없음') return 'Unrated';
  if (s === 'JIF 없음') return 'No JIF';
  if (s === '인용 없음') return 'No citations';
  if (s.startsWith('인용 ')) return 'Cited ' + s.slice(3);
  return t(s);
}

/* How many papers fall under each heading, counted once for the whole list rather than guessed
   at as the rows are drawn — the rows arrive a screenful at a time and a heading is drawn before
   the ones under it exist. */
function countGroups(rows) {
  const sizes = new Map();
  for (const item of rows) {
    const name = groupOf(item, state.sort, {seenAt, factsFor});
    if (name) sizes.set(name, (sizes.get(name) || 0) + 1);
  }
  return sizes;
}

/* ---------- the landmarks down the right edge ---------- */
export const RAIL_MIN = 40, RAIL_MARKS = 6, RAIL_MAX = 24;
/* Where each heading begins, and the one or two characters that stand for it. An order whose
   headings have no short form, a list too short to get lost in, or too few landmarks to aim a
   finger at, gets no rail at all. */
function railMarks(rows) {
  const marks = [];
  let last = '';
  for (let i = 0; i < rows.length; i++) {
    const name = groupOf(rows[i], state.sort, {seenAt, factsFor});
    if (!name || name === last) continue;
    last = name;
    const short = railLabel(name);
    if (!short) return [];
    marks.push({at: i, name, short});
  }
  if (rows.length < RAIL_MIN || marks.length < RAIL_MARKS) return [];
  /* More landmarks than there is room for: every nth one is drawn and the finger lands on the
     nearest of those, which is what a phone does with an alphabet too long for its screen. */
  const stride = Math.ceil(marks.length / RAIL_MAX);
  return stride < 2 ? marks : marks.filter((_, i) => i % stride === 0 || i === marks.length - 1);
}

function paintRail(marks) {
  const rail = $('rail');
  if (!rail) return;
  rail.textContent = '';
  rail.classList.remove('held');
  rail.hidden = !marks.length;
  railAt = marks;
  if (!marks.length) return;
  el('span', {class: 'now'}, rail);                 // what the finger is over, said in full
  for (const mark of marks) el('span', {class: 'step', text: mark.short}, rail);
}

/* Enough of the list is drawn to reach the landmark, and then the library is put at its heading. */
function jumpToRow(at) {
  const list = $('list');
  while (state.shown <= at + 2) { const before = state.shown; drawMore(); if (state.shown === before) break; }
  const row = list.querySelectorAll('.row.paper')[at];
  if (!row) return;
  const above = row.previousElementSibling;
  const mark = above && above.classList && above.classList.contains('group') ? above : row;
  try {
    const delta = mark.getBoundingClientRect().top - list.getBoundingClientRect().top;
    list.scrollTop = Math.max(0, (list.scrollTop || 0) + delta);
  } catch (_) {}
}

let railAt = [];
/* A finger laid on the rail is followed: the library goes to whatever landmark it is over, and
   nothing is committed, so sliding off it costs nothing. The place is taken from the rail's own
   height rather than each label's, so a rail that has been squeezed still aims true. */
function wireRail() {
  const rail = $('rail');
  if (!rail) return;
  let chosen = -1;
  const aim = y => {
    const steps = [...rail.querySelectorAll('.step')];
    if (!steps.length || !railAt.length) return;
    const box = rail.getBoundingClientRect();
    const part = box.height ? (y - box.top) / box.height : 0;
    const best = Math.max(0, Math.min(steps.length - 1, Math.floor(part * steps.length)));
    const now = rail.querySelector('.now');
    if (now && railAt[best]) {
      now.textContent = railAt[best].name;
      now.style.setProperty('--now', `${Math.round((best + 0.5) / steps.length * (box.height || 0))}px`);
    }
    steps.forEach((step, i) => step.classList.toggle('on', i === best));
    if (best === chosen) return;
    chosen = best;
    if (railAt[best]) jumpToRow(railAt[best].at);
  };
  const take = event => {
    const touch = event.touches && event.touches[0];
    if (rail.hidden) return;
    rail.classList.add('held');
    closeFloat();
    aim(touch ? touch.clientY : event.clientY || 0);
  };
  rail.addEventListener('touchstart', take, {passive: true});
  rail.addEventListener('touchmove', take, {passive: true});
  rail.addEventListener('click', take);
  const drop = () => {
    rail.classList.remove('held');
    chosen = -1;
    for (const step of rail.querySelectorAll('.step')) step.classList.remove('on');
  };
  rail.addEventListener('touchend', drop, {passive: true});
  rail.addEventListener('touchcancel', drop, {passive: true});
}

function render({keep = false} = {}) {
  const list = $('list');
  /* Emptying the list puts the scroll back at the top, so a change made from a row three hundred
     papers down would throw the reader back to the first one. */
  const was = keep ? list.scrollTop || 0 : 0;
  const rows = visible();
  render.rows = rows;
  render.group = '';
  render.sizes = countGroups(rows);
  render.terms = highlightWords(state.q);        // so every row can show what matched
  list.textContent = '';
  more = null;
  const waitingBaked = state.bakedOnly && firstLook();
  const bakedApplied = state.bakedOnly && !!bakedNames;
  if (!state.picking) {
    if (waitingBaked) $('count').textContent = t('맥 음성 확인 중…');
    else if (!rows.length) $('count').textContent = '';
    else $('count').textContent = bakedApplied
      ? T('{0}편 · 맥 음성', rows.length.toLocaleString())
      : T('{0}편', rows.length.toLocaleString());
  }
  sayCount(rows.length);
  paintScope(rows.length);
  paintBakedBtn();

  drawTip(list);
  drawResume(list);

  if (waitingBaked) {
    for (let i = 0; i < 4; i++) {
      const ghost = el('div', {class: 'row ghost', 'aria-hidden': 'true'}, list);
      el('span', {class: 'line wide'}, ghost);
      el('span', {class: 'line'}, ghost);
    }
    el('p', {class: 'empty', text: '맥 음성 확인 중…'}, list);
    state.shown = 0;
    paintRail([]);
    paintTopBtn();
    return;
  }

  if (!rows.length) {
    if (!state.items.length && state.busy) {
      // The first sync of a few thousand papers takes a moment; an empty screen would look broken.
      for (let i = 0; i < 6; i++) {
        const ghost = el('div', {class: 'row ghost', 'aria-hidden': 'true'}, list);
        el('span', {class: 'line wide'}, ghost);
        el('span', {class: 'line'}, ghost);
      }
      el('p', {class: 'empty', text: '라이브러리를 처음 받는 중입니다…'}, list);
    } else {
      /* A dead end is a screen with nothing on it and nothing to press: whatever emptied the
         list is also the way out of it, so the way out is put here. */
      const hasScope = !!(state.collection || state.tag || state.status || state.minRating || state.bakedOnly || state.offlineOnly);
      const narrowed = !!(state.q || hasScope);
      const empty = el('div', {class: 'empty'}, list);
      el('span', {class: 'empty-mark', 'aria-hidden': 'true', html: narrowed
        ? '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>'
        : '<svg viewBox="0 0 24 24"><path d="M4 7.5A1.5 1.5 0 0 1 5.5 6h4l1.8 2H19a1.5 1.5 0 0 1 1.5 1.5v7A1.5 1.5 0 0 1 19 18H5.5A1.5 1.5 0 0 1 4 16.5z"/></svg>'}, empty);
      el('p', {text: narrowed
        ? (state.items.length ? '찾는 논문이 없습니다.' : '논문이 없습니다.')
        : '아직 받은 논문이 없습니다.'}, empty);
      if (narrowed) {
        const acts = el('div', {class: 'empty-actions'}, empty);
        const out = el('button', {class: 'pill', type: 'button', text: '검색과 필터 지우기'}, acts);
        out.addEventListener('click', clearNarrowing);
        if (state.q && hasScope) {
          const wide = el('button', {class: 'pill', type: 'button', text: '전체에서 검색'}, acts);
          wide.addEventListener('click', () => {
            state.collection = ''; state.tag = ''; state.status = ''; state.minRating = 0;
            state.bakedOnly = false; state.offlineOnly = false;
            localStorage.setItem(KEYS.bakedOnly, 'off');
            localStorage.setItem(KEYS.offlineOnly, 'off');
            buildFilters(); paintBakedBtn(); showing();
          });
        }
      } else {
        const again = el('button', {class: 'pill', type: 'button', text: '새로 고침'}, empty);
        again.addEventListener('click', () => sync());
      }
    }
    state.shown = 0;
    paintRail([]);
    paintTopBtn();
    return;
  }
  const want = keep ? Math.min(rows.length, Math.max(PAGE, state.shown)) : PAGE;
  state.shown = 0;
  // A sentinel at the end: when it comes into view there is more to draw.
  more = el('div', {class: 'more', 'aria-hidden': 'true'}, list);
  while (state.shown < want) { const before = state.shown; drawMore(); if (state.shown === before) break; }
  paintCurrentRow();
  if (activeDetailKey && $('detail') && !$('detail').hidden) paintDetailNav(activeDetailKey);
  paintRail(railMarks(rows));
  if (was) { list.scrollTop = was; requestAnimationFrame(() => { list.scrollTop = was; }); }
  watchEnd();
  paintTopBtn();
}

let endWatch = null;
let listening = false;
function watchEnd() {
  if (!more) return;
  if (!endWatch && typeof IntersectionObserver === 'function') {
    endWatch = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) drawMore();
    }, {root: $('list'), rootMargin: '600px'});
  }
  if (endWatch) { try { endWatch.disconnect(); endWatch.observe(more); } catch (_) {} }
  else if (!listening) { listening = true; $('list').addEventListener('scroll', onListScroll, {passive: true}); }
}
/* Without an IntersectionObserver (and in the fake phone), the scroll position does the same job. */
function onListScroll() {
  const list = $('list');
  if (list.scrollTop + list.clientHeight > list.scrollHeight - 600) drawMore();
}

/* The reader's own marks, as something that can be pasted into what they are writing: the paper
   it came from at the top, then each mark with the page it is on. */
export function marksAsText(item, placed) {
  const lines = placed.map(({mark, place}) => {
    const page = place ? place.page : Number(mark.data.annotationPageLabel) || 0;
    const text = clean(mark.data.annotationText || '');
    const note = clean(mark.data.annotationComment || '');
    const body = [text && `“${text}”`, note && `— ${note}`].filter(Boolean).join(' ');
    return `${page ? `p.${page} ` : ''}${body || '(그림 주석)'}`;
  });
  return [citationOf(item), '', ...lines].join('\n');
}
const mdEscLabel = s => String(s ?? '').replace(/([\\[\]])/g, '\\$1');
const mdEscText = s => String(s ?? '').replace(/([\\`*_<>#[\]])/g, '\\$1');
const mdWrapHref = u => /[\s()]/.test(u) ? `<${u}>` : u;

export function marksAsMarkdown(item, placed) {
  const title = displayTitleOf(item) || 'Paper';
  const href = linkOf(item);
  const head = href ? `# [${mdEscLabel(title)}](${mdWrapHref(href)})` : `# ${mdEscText(title)}`;
  const lines = placed.map(({mark, place}) => {
    const page = place ? place.page : Number(mark.data.annotationPageLabel) || 0;
    const text = mdEscText(clean(mark.data.annotationText || ''));
    const note = mdEscText(clean(mark.data.annotationComment || ''));
    const tag = page ? ` (p.${page})` : '';
    if (text && note) return `> ${text}${tag}\n- ${note}`;
    if (text) return `> ${text}${tag}`;
    if (note) return `- ${note}${tag}`;
    return `- ${mark.data.annotationType === 'ink' ? '(ink)' : '(image)'}${tag}`;
  });
  return [head, citationOf(item), ...lines].join('\n\n');
}
async function copyMarks(item, placed) {
  try { await navigator.clipboard.writeText(marksAsText(item, placed)); toast(T('주석 {0}개를 복사했습니다', placed.length)); }
  catch (_) { toast('복사하지 못했습니다'); }
}
async function copyMarksMarkdown(item, placed) {
  try { await navigator.clipboard.writeText(marksAsMarkdown(item, placed)); toast(T('주석 {0}개를 Markdown으로 복사했습니다', placed.length)); }
  catch (_) { toast('복사하지 못했습니다'); }
}

/* The two things worth taking out of a paper without opening it: the line that finds it again,
   and the link itself, through the phone's own share sheet where there is one. */
async function copyCitation(item) {
  try { await navigator.clipboard.writeText(citationOf(item)); toast('인용을 복사했습니다'); }
  catch (_) { toast('복사하지 못했습니다'); }
}
export function linkOf(item) {
  const doi = doiOf(item);
  return doi ? `https://doi.org/${encodeURI(doi)}` : clean(item.data?.url);
}
async function shareItem(item) {
  const url = linkOf(item), title = displayTitleOf(item) || '논문';
  try {
    if (navigator.share) { await navigator.share(url ? {title, url} : {title, text: citationOf(item)}); return; }
  } catch (error) { if (error && error.name === 'AbortError') return; }
  // No share sheet: the line itself is the next best thing to hand over.
  try { await navigator.clipboard.writeText(url || citationOf(item)); toast('복사했습니다'); }
  catch (_) { toast('이 폰에서는 공유할 수 없습니다'); }
}

/* A line to paste into a mail or under a slide. Not a style anyone has standardised, just the
   five things a reader needs to find the paper again. */
/* The same paper as a reference manager wants it. Not a full BibTeX writer — a key, the fields
   Zotero actually holds, and braces around the title so a journal's capitals survive. */
const BIB_TYPE = {journalArticle: 'article', book: 'book', bookSection: 'incollection',
                  conferencePaper: 'inproceedings', thesis: 'phdthesis', report: 'techreport',
                  preprint: 'misc', webpage: 'misc'};
const bibSafe = text => clean(text).replace(/[{}\\]/g, '').replace(/[&%$#_]/g, '\\$&');
export function bibtexOf(item) {
  const data = item.data || {};
  const title = displayTitleOf(item);
  const doi = doiOf(item);
  const authors = (data.creators || []).filter(c => c.creatorType === 'author');
  const editors = (data.creators || []).filter(c => c.creatorType === 'editor');
  const fmtCreator = c => c.lastName ? `${bibSafe(c.lastName)}, ${bibSafe(c.firstName || '')}`.replace(/, $/, '') : bibSafe(c.name || '');
  const authorNames = authors.map(fmtCreator).filter(Boolean);
  const editorNames = editors.map(fmtCreator).filter(Boolean);
  const lead = authors[0] || editors[0] || null;
  const year = yearOf(item);
  const first = clean(lead ? lead.lastName || lead.name || '' : '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z]/g, '');
  const word = (title.toLowerCase().match(/[a-z]{4,}/) || [''])[0];
  const key = [first || 'paper', year || '', word].filter(Boolean).join('');
  const fields = [
    ['author', authorNames.join(' and ')],
    ['editor', editorNames.join(' and ')],
    ['title', title ? `{${bibSafe(title)}}` : ''],
    ['journal', bibSafe(data.publicationTitle || '')],
    ['booktitle', bibSafe(data.bookTitle || data.proceedingsTitle || '')],
    ['publisher', bibSafe(data.publisher || '')],
    ['volume', bibSafe(data.volume || '')],
    ['number', bibSafe(data.issue || '')],
    ['pages', bibSafe(data.pages || '').replace(/\s*[-–—]+\s*/, '--')],
    ['year', year ? String(year) : ''],
    ['doi', clean(doi).replace(/[{}]/g, '')],
    ['url', doi ? '' : clean(data.url).replace(/[{}]/g, '')]
  ].filter(([, value]) => value);
  const lines = fields.map(([name, value]) => `  ${name} = {${value.replace(/^\{(.*)\}$/, '$1')}}`);
  const body = lines.length ? `,\n${lines.join(',\n')}` : '';
  return `@${BIB_TYPE[data.itemType] || 'misc'}{${key}${body}\n}`;
}

export function markdownLinkOf(item) {
  const title = displayTitleOf(item) || 'Paper';
  const href = linkOf(item);
  const by = authorsOf(item), yr = yearOf(item);
  const who = [by, yr].filter(Boolean).join(', ');
  const label = who ? `${title} (${who})` : title;
  return href ? `[${mdEscLabel(label)}](${mdWrapHref(href)})` : label;
}

const RIS_TYPE = {journalArticle: 'JOUR', book: 'BOOK', bookSection: 'CHAP',
                  conferencePaper: 'CONF', thesis: 'THES', report: 'RPRT',
                  preprint: 'UNPB', webpage: 'ELEC'};
export function risOf(item) {
  const data = item.data || {};
  const lines = [`TY  - ${RIS_TYPE[data.itemType] || 'GEN'}`];
  const title = displayTitleOf(item);
  if (title) lines.push(`TI  - ${title}`);
  for (const c of (data.creators || [])) {
    if (c.creatorType !== 'author' && c.creatorType !== 'editor') continue;
    const nm = c.lastName ? `${clean(c.lastName)}, ${clean(c.firstName || '')}`.replace(/, $/, '') : clean(c.name || '');
    if (nm) lines.push(`${c.creatorType === 'editor' ? 'A2' : 'AU'}  - ${nm}`);
  }
  const yr = yearOf(item);
  if (yr) lines.push(`PY  - ${yr}`);
  if (clean(data.publicationTitle)) lines.push(`JO  - ${clean(data.publicationTitle)}`);
  else if (clean(data.bookTitle || data.proceedingsTitle)) lines.push(`T2  - ${clean(data.bookTitle || data.proceedingsTitle)}`);
  if (clean(data.publisher)) lines.push(`PB  - ${clean(data.publisher)}`);
  if (clean(data.volume)) lines.push(`VL  - ${clean(data.volume)}`);
  if (clean(data.issue)) lines.push(`IS  - ${clean(data.issue)}`);
  const pg = clean(data.pages);
  if (pg) {
    const parts = pg.split(/\s*[-–—]+\s*/);
    if (parts[0]) lines.push(`SP  - ${parts[0]}`);
    if (parts[1]) lines.push(`EP  - ${parts[1]}`);
  }
  const doi = doiOf(item);
  if (doi) lines.push(`DO  - ${doi}`);
  if (clean(data.url)) lines.push(`UR  - ${clean(data.url)}`);
  lines.push('ER  - ');
  return lines.join('\r\n');
}

export function citationOf(item) {
  const data = item.data || {};
  const doi = doiOf(item);
  const people = (data.creators || []).filter(c => c.creatorType === 'author');
  const names = people.map(c => clean(c.lastName || c.name || '')).filter(Boolean);
  const who = !names.length ? ''
    : names.length === 1 ? names[0]
    : names.length === 2 ? `${names[0]} & ${names[1]}`
    : `${names[0]} et al.`;
  const year = yearOf(item);
  const bits = [
    who && year ? `${who} (${year})` : who || (year ? `(${year})` : ''),
    displayTitleOf(item),
    venueOf(item),
    doi ? `https://doi.org/${doi}` : clean(data.url)
  ].filter(Boolean);
  return bits.join('. ').replace(/\.\.$/, '.') + (bits.length ? '' : '');
}

/* ---------- confirmed title & DOI resolution ---------- */
const metaCache = new Map();
const metaInFlight = new Map();

function readCachedMeta(key) {
  if (!key) return null;
  if (metaCache.has(key)) return metaCache.get(key);
  try {
    const raw = localStorage.getItem(KEYS.meta + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      const rec = {title: clean(parsed.title || ''), doi: normalizeDoi(parsed.doi || '')};
      if (rec.title || rec.doi) { metaCache.set(key, rec); return rec; }
    }
  } catch (_) {}
  return null;
}

function saveCachedMeta(key, rec) {
  if (!key || !rec) return;
  const prev = readCachedMeta(key) || {title: '', doi: ''};
  const next = {
    title: clean(rec.title || prev.title || ''),
    doi: normalizeDoi(rec.doi || prev.doi || '')
  };
  if (!next.title && !next.doi) return;
  metaCache.set(key, next);
  try { localStorage.setItem(KEYS.meta + key, JSON.stringify(next)); } catch (_) {}
}

export function displayTitleOf(item) {
  const data = (item && item.data) || {};
  const raw = clean(data.title);
  const cleaned = cleanPaperTitle(raw);
  const cached = item && item.key ? readCachedMeta(item.key) : null;
  if (cached && cached.title && (titleLooksPolluted(raw) || titleLooksPolluted(cleaned) || cached.title.toLowerCase() === cleaned.toLowerCase())) {
    return cached.title;
  }
  return cleaned;
}

export function doiOf(item) {
  const data = (item && item.data) || {};
  const direct = normalizeDoi(data.DOI) || extractDoiFromText(data.url) || extractDoiFromText(data.extra);
  if (direct) return direct;
  const cached = item && item.key ? readCachedMeta(item.key) : null;
  return (cached && cached.doi) || '';
}

async function resolvePaperMeta(item) {
  if (!item || !item.key) return {title: displayTitleOf(item), doi: doiOf(item)};
  const existing = readCachedMeta(item.key);
  const rawTitle = clean(item.data && item.data.title);
  const polluted = titleLooksPolluted(rawTitle);
  let doi = doiOf(item);
  let title = displayTitleOf(item);
  if (doi && (!polluted || (existing && existing.title))) return {title, doi};
  if (metaInFlight.has(item.key)) return metaInFlight.get(item.key);

  const task = (async () => {
    const authors = (item.data && item.data.creators) || [];
    let doiFromText = false;
    let doiConfirmed = !!doi;
    // Step 1: check page 1 of Zotero fulltext for an explicit preprint/publisher DOI stamp.
    if (!doi) {
      try {
        const {text} = await bodyToRead(item);
        if (text) {
          const foundDoi = extractDoiFromText(text);
          if (foundDoi) { doi = foundDoi; doiFromText = true; }
        }
      } catch (_) {}
    }

    // Step 2: cross-confirm authoritative title & DOI against Crossref (primary) / OpenAlex (fallback).
    const tryCandidate = (cand, fromExactDoi) => {
      if (!cand) return false;
      const check = confirmRemoteMetadata({localTitle: rawTitle, authors, doi}, cand, {fromExactDoi});
      if (!check.confirmed) return false;
      if (check.title) title = check.title;
      if (check.doi) { doi = check.doi; doiConfirmed = true; }
      if (cand.affs && cand.affs.length && !affCache.has(item.key)) affCache.set(item.key, cand.affs);
      return true;
    };

    if (typeof fetch === 'function') {
      if (doi) {
        let confirmed = false;
        try {
          const res = await fetch(`https://api.crossref.org/works/${encodeURIComponent(doi)}`, {headers: {Accept: 'application/json'}});
          if (res && res.ok) {
            const msg = (await res.json().catch(() => null))?.message;
            if (msg) confirmed = tryCandidate({title: msg.title, doi: msg.DOI || doi, authors: msg.author, affs: parseCrossrefAffiliations(msg)}, true);
          }
        } catch (_) {}
        if (!confirmed) {
          try {
            const res = await fetch(`https://api.openalex.org/works/https://doi.org/${encodeURIComponent(doi)}?select=doi,title,authorships`, {headers: {Accept: 'application/json'}});
            if (res && res.ok) {
              const work = await res.json().catch(() => null);
              if (work) tryCandidate({
                title: work.title, doi: work.doi || doi,
                authors: (work.authorships || []).map(a => ({name: a?.author?.display_name || a?.raw_author_name || ''})),
                affs: parseOpenAlexAffiliations(work)
              }, true);
            }
          } catch (_) {}
        }
      } else if (title.length >= 16) {
        let confirmed = false;
        try {
          const res = await fetch(`https://api.crossref.org/works?query.title=${encodeURIComponent(title)}&rows=3&select=DOI,title,author`, {headers: {Accept: 'application/json'}});
          if (res && res.ok) {
            const list = (await res.json().catch(() => null))?.message?.items || [];
            for (const msg of list) {
              if (tryCandidate({title: msg.title, doi: msg.DOI, authors: msg.author, affs: parseCrossrefAffiliations(msg)}, false)) { confirmed = true; break; }
            }
          }
        } catch (_) {}
        if (!confirmed) {
          try {
            const res = await fetch(`https://api.openalex.org/works?search=${encodeURIComponent(title)}&per-page=3&select=doi,title,authorships`, {headers: {Accept: 'application/json'}});
            if (res && res.ok) {
              const list = (await res.json().catch(() => null))?.results || [];
              for (const work of list) {
                if (tryCandidate({
                  title: work.title, doi: work.doi,
                  authors: (work.authorships || []).map(a => ({name: a?.author?.display_name || a?.raw_author_name || ''})),
                  affs: parseOpenAlexAffiliations(work)
                }, false)) break;
              }
            }
          } catch (_) {}
        }
      }
    }

    const finalDoi = doiFromText && !doiConfirmed ? '' : doi;
    if (finalDoi || (title && title !== rawTitle)) saveCachedMeta(item.key, {title, doi: finalDoi});
    return {title: title || displayTitleOf(item), doi: finalDoi || doiOf(item)};
  })().finally(() => { metaInFlight.delete(item.key); });

  metaInFlight.set(item.key, task);
  return task;
}

/* ---------- one paper ---------- */
/* Going back puts the list where it was left, with as much of it drawn as there was. */
function leftDetail() {
  activeDetailKey = '';
  syncMasterDetail();
  state.shown = Math.max(state.shown, state.drawn || 0);
  render({keep: true});
  requestAnimationFrame(() => { $('list').scrollTop = state.at || 0; });
}

const affCache = new Map();
async function resolveAffiliations(item) {
  if (!item) return [];
  if (affCache.has(item.key)) return affCache.get(item.key);
  const fact = factsFor(item.key);
  if (fact && Array.isArray(fact.affs) && fact.affs.length) {
    affCache.set(item.key, fact.affs);
    return fact.affs;
  }
  let found = [];
  let doi = doiOf(item);
  if (!doi) {
    try {
      const meta = await resolvePaperMeta(item);
      if (affCache.has(item.key)) return affCache.get(item.key);
      if (meta && meta.doi) doi = meta.doi;
    } catch (_) {}
  }
  if (doi && typeof fetch === 'function') {
    try {
      const url = `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(doi)}?select=authorships`;
      const res = await fetch(url, {headers: {Accept: 'application/json'}});
      if (res && res.ok) {
        const json = await res.json().catch(() => null);
        found = parseOpenAlexAffiliations(json);
      }
    } catch (_) {}
  }
  if (!found.length) {
    try {
      const {text} = await bodyToRead(item);
      if (text) found = extractAffiliationsFromText(text);
    } catch (_) {}
  }
  if (found.length) affCache.set(item.key, found);
  return found;
}

function renderAffiliationRows(list, panel) {
  panel.textContent = '';
  if (!list || !list.length) {
    el('p', {class: 'muted small', text: '소속 정보를 찾지 못했습니다'}, panel);
    return;
  }
  for (const a of list) {
    const row = el('div', {class: 'aff-row'}, panel);
    const flag = flagOf(a.c);
    if (flag) el('span', {class: 'aff-flag', text: flag, 'aria-hidden': 'true'}, row);
    const col = el('div', {class: 'aff-body'}, row);
    const top = el('div', {class: 'aff-name'}, col);
    el('span', {text: a.n}, top);
    if (a.l) el('span', {class: 'aff-lead', text: '교신'}, top);
    if (Array.isArray(a.who) && a.who.length) el('p', {class: 'aff-who', text: a.who.join(' · ')}, col);
  }
}

function recentViewedKeys() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEYS.recentViewed) || '[]');
    return Array.isArray(raw) ? raw.filter(k => typeof k === 'string' && k) : [];
  } catch (_) { return []; }
}
function recordRecentViewed(key) {
  if (!key) return;
  const next = [key, ...recentViewedKeys().filter(k => k !== key)].slice(0, 6);
  try { localStorage.setItem(KEYS.recentViewed, JSON.stringify(next)); } catch (_) {}
}
function paintDetailNav(key) {
  const prevBtn = $('detail-prev'), nextBtn = $('detail-next');
  if (!prevBtn || !nextBtn) return;
  const rows = render.rows || [];
  const idx = rows.findIndex(r => r.key === key);
  const show = rows.length > 1 && idx >= 0;
  prevBtn.hidden = !show;
  nextBtn.hidden = !show;
  prevBtn.disabled = idx <= 0;
  nextBtn.disabled = idx < 0 || idx >= rows.length - 1;
}

async function openDetail(key) {
  const item = state.items.find(x => x.key === key);
  if (!item) return;
  activeDetailKey = key;
  localStorage.setItem(KEYS.seen + key, String(Date.now()));
  recordRecentViewed(key);
  const initTitle = displayTitleOf(item);
  $('detail-title').textContent = initTitle || t('논문');
  paintDetailNav(key);
  const body = $('detail-body');
  body.textContent = '';
  body.dataset.key = key;
  openSheet('detail', leftDetail);
  syncMasterDetail();
  body.scrollTop = 0;
  followScroll(body, $('detail').querySelector('.top'), {after: 112});

  const filterByQuery = expr => {
    state.q = expr;
    state.at = 0; state.drawn = 0;
    if ($('q')) $('q').value = expr;
    if ($('q-cancel')) $('q-cancel').hidden = !expr;
    if (!isMasterDetail()) closeSheet('detail');
    showing();
  };

  /* The top of a paper is read like a title page — the name, who wrote it, where it came out —
     rather than as a form with a label against every line. */
  const head = el('section', {class: 'card hero'}, body);
  const nameEl = el('h2', {class: 'name', text: initTitle || '(제목 없음)'}, head);
  const authorRows = (item.data.creators || []).filter(c => c.creatorType === 'author')
    .map(c => ({
      label: clean(`${c.lastName || c.name || ''}${c.firstName ? `, ${c.firstName}` : ''}`),
      search: clean(c.lastName || c.name || '')
    })).filter(a => a.label);
  if (authorRows.length) {
    const byLine = el('p', {class: 'by'}, head);
    let expanded = authorRows.length <= 3;
    const paintAuthors = () => {
      byLine.textContent = '';
      const shown = expanded ? authorRows : authorRows.slice(0, 3);
      shown.forEach((a, i) => {
        if (i > 0) byLine.appendChild(document.createTextNode(' · '));
        const btn = el('button', {class: 'meta-link', type: 'button', text: a.label}, byLine);
        btn.addEventListener('click', () => {
          const safe = a.search.replace(/["“”„‟＂]/g, '');
          const q = /\s/.test(safe) ? `author:"${safe}"` : `author:${safe}`;
          filterByQuery(q);
        });
      });
      if (authorRows.length > 3) {
        const more = el('button', {
          class: 'by-more', type: 'button', 'aria-expanded': String(expanded),
          text: expanded ? '접기' : T('외 {0}명', authorRows.length - 3)
        }, byLine);
        more.addEventListener('click', () => { expanded = !expanded; paintAuthors(); });
      }
    };
    paintAuthors();
  }
  const venueStr = venueOf(item), yearNum = yearOf(item);
  if (venueStr || yearNum) {
    const wLine = el('p', {class: 'where'}, head);
    if (venueStr) {
      const vb = el('button', {class: 'meta-link', type: 'button', text: venueStr}, wLine);
      const safeVenue = venueStr.replace(/["“”„‟＂]/g, '');
      vb.addEventListener('click', () => filterByQuery(/\s/.test(safeVenue) ? `journal:"${safeVenue}"` : `journal:${safeVenue}`));
    }
    if (venueStr && yearNum) wLine.appendChild(document.createTextNode(' · '));
    if (yearNum) {
      const yb = el('button', {class: 'meta-link', type: 'button', text: String(yearNum)}, wLine);
      yb.addEventListener('click', () => filterByQuery(`year:${yearNum}`));
    }
  }
  const link = clean(item.data.url);
  let curDoi = doiOf(item);
  const doiLine = el('p', {class: 'doi', text: curDoi ? `doi:${curDoi}` : '', hidden: !curDoi}, head);
  const filed = el('div', {class: 'tags'}, head);
  const paintCollectionsRow = () => {
    const live = liveItem(key) || item;
    filed.textContent = '';
    const inside = (live.data.collections || [])
      .map(c => ({key: c, name: state.collections.find(x => x.key === c)?.data?.name || ''}))
      .filter(c => c.name);
    for (const col of inside) {
      const btn = el('button', {class: 'chip chip-btn', type: 'button', text: col.name}, filed);
      btn.addEventListener('click', () => {
        state.collection = col.key;
        state.at = 0; state.drawn = 0;
        if (!isMasterDetail()) closeSheet('detail');
        showing();
      });
    }
    if (state.collections.length) {
      const addColBtn = el('button', {class: 'chip chip-btn chip-add', type: 'button', text: '+ 컬렉션'}, filed);
      addColBtn.addEventListener('click', () => {
        const curLive = liveItem(key) || item;
        const curSet = new Set(curLive.data.collections || []);
        const byKey = new Map(state.collections.map(c => [c.key, c]));
        const labelOf = c => {
          const p = c.data?.parentCollection ? byKey.get(c.data.parentCollection) : null;
          const nm = clean(c.data?.name);
          return p ? `${clean(p.data?.name)} / ${nm}` : nm;
        };
        const sorted = state.collections.slice().sort((a, b) => labelOf(a).localeCompare(labelOf(b), 'ko'));
        floatMenu(addColBtn, sorted.map(c => {
          const has = curSet.has(c.key);
          const cname = clean(c.data?.name);
          const disp = labelOf(c);
          return {
            id: `dc-${c.key}`, label: has ? `✓ ${disp}` : disp,
            run: async () => {
              try {
                if (has) { await removeColFromItem(curLive, c.key); toast(T('{0}에서 뺐습니다', cname)); }
                else { await addColToItem(curLive, c.key); toast(T('{0}에 넣었습니다', cname)); }
                paintCollectionsRow(); render({keep: true});
              } catch (error) { toast(error.message); }
            }
          };
        }));
      });
    }
    filed.hidden = !filed.firstChild;
  };
  paintCollectionsRow();
  // Out to the publisher, for the things only the real page has, and the multi-format exports.
  const out = el('div', {class: 'pills'}, head);
  const doiBar = el('div', {class: 'doi-bar', hidden: true}, head);
  const copyText = async (value, okMsg) => {
    try { await navigator.clipboard.writeText(value); toast(okMsg); }
    catch (_) { toast('복사하지 못했습니다'); }
  };
  const paintLinks = (doiVal, {checking = false} = {}) => {
    curDoi = doiVal || '';
    const href = curDoi ? `https://doi.org/${encodeURI(curDoi)}` : link;
    doiLine.textContent = curDoi ? `doi:${curDoi}` : '';
    doiLine.hidden = !curDoi;

    out.textContent = '';
    if (href) {
      el('a', {class: 'pill out', href, target: '_blank', rel: 'noopener', text: curDoi ? 'DOI 열기' : '원문 열기'}, out);
      const copy = el('button', {class: 'pill', type: 'button', text: '링크 복사'}, out);
      copy.addEventListener('click', () => copyText(href, '복사했습니다'));
    }
    const cite = el('button', {class: 'pill', type: 'button', text: '인용 복사'}, out);
    cite.addEventListener('click', () => copyCitation(item));
    // The same paper as a reference manager wants it, for the half of writing that is not reading.
    const bib = el('button', {class: 'pill', type: 'button', text: 'BibTeX'}, out);
    bib.addEventListener('click', () => copyText(bibtexOf(item), t('BibTeX를 복사했습니다')));
    const md = el('button', {class: 'pill', type: 'button', text: 'Markdown'}, out);
    md.addEventListener('click', () => copyText(markdownLinkOf(item), t('Markdown 링크를 복사했습니다')));
    const ris = el('button', {class: 'pill', type: 'button', text: 'RIS'}, out);
    ris.addEventListener('click', () => copyText(risOf(item), t('RIS를 복사했습니다')));

    doiBar.textContent = '';
    if (curDoi) {
      doiBar.hidden = false;
      el('span', {class: 'doi-code', text: curDoi}, doiBar);
      const row = el('div', {class: 'doi-actions'}, doiBar);
      const copyDoi = el('button', {class: 'doi-btn', type: 'button', text: 'DOI 복사'}, row);
      copyDoi.addEventListener('click', () => copyText(curDoi, t('DOI를 복사했습니다')));
      const copyDoiLink = el('button', {class: 'doi-btn', type: 'button', text: 'DOI 링크 복사'}, row);
      copyDoiLink.addEventListener('click', () => copyText(href, t('DOI 링크를 복사했습니다')));
    } else if (link) {
      doiBar.hidden = false;
      el('span', {class: 'doi-code', text: link}, doiBar);
      const row = el('div', {class: 'doi-actions'}, doiBar);
      const copyUrl = el('button', {class: 'doi-btn', type: 'button', text: '링크 복사'}, row);
      copyUrl.addEventListener('click', () => copyText(link, '복사했습니다'));
    } else if (checking) {
      doiBar.hidden = false;
      el('span', {class: 'doi-code', text: 'DOI 확인 중…'}, doiBar);
    } else {
      doiBar.hidden = true;
    }
  };
  const needsConfirm = !curDoi || titleLooksPolluted(item.data.title);
  paintLinks(curDoi, {checking: needsConfirm && !curDoi && !link});
  // Expandable research team affiliations right inside the title card.
  const knownAffs = (factsFor(key) && Array.isArray(factsFor(key).affs) && factsFor(key).affs.length)
    ? factsFor(key).affs : (affCache.get(key) || []);
  const affBox = el('div', {class: 'aff-box'}, head);
  const affBtn = el('button', {class: 'aff-toggle', type: 'button', 'aria-expanded': 'false'}, affBox);
  el('span', {class: 'aff-label', text: '연구팀 소속'}, affBtn);
  const affPrev = el('span', {class: 'aff-preview'}, affBtn);
  const paintAffPreview = list => {
    if (!list || !list.length) { affPrev.textContent = ''; return; }
    const first = `${flagOf(list[0].c) ? flagOf(list[0].c) + ' ' : ''}${list[0].n}`;
    affPrev.textContent = list.length > 1 ? `${first} ${T('외 {0}', list.length - 1)}` : first;
  };
  paintAffPreview(knownAffs);
  el('span', {class: 'aff-chev', html: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>'}, affBtn);
  const affPanel = el('div', {class: 'aff-panel', hidden: true}, affBox);
  let affLoaded = false;
  affBtn.addEventListener('click', async () => {
    const open = affPanel.hidden;
    affPanel.hidden = !open;
    affBtn.setAttribute('aria-expanded', String(open));
    if (!open || affLoaded) return;
    affLoaded = true;
    const liveAffs = knownAffs.length ? knownAffs : (affCache.get(key) || []);
    if (liveAffs.length) {
      paintAffPreview(liveAffs);
      renderAffiliationRows(liveAffs, affPanel);
      return;
    }
    affPanel.textContent = '';
    el('p', {class: 'muted small', text: '소속 불러오는 중…'}, affPanel);
    const list = await resolveAffiliations(item);
    paintAffPreview(list);
    renderAffiliationRows(list, affPanel);
  });

  if (needsConfirm) {
    resolvePaperMeta(item).then(meta => {
      if (!meta || $('detail').hidden || body.dataset.key !== key) return;
      if (meta.title && meta.title !== nameEl.textContent) {
        nameEl.textContent = meta.title;
        $('detail-title').textContent = meta.title;
        render({keep: true});
      }
      paintLinks(meta.doi || curDoi, {checking: false});
      const freshAffs = affCache.get(key);
      if (freshAffs && freshAffs.length) {
        if (!affPrev.textContent) paintAffPreview(freshAffs);
        if (!affPanel.hidden && !affPanel.querySelector('.aff-row')) renderAffiliationRows(freshAffs, affPanel);
      }
    }).catch(() => {
      if (!$('detail').hidden && body.dataset.key === key) paintLinks(curDoi, {checking: false});
    });
  }

  // Listening to the paper: the text Zotero indexed, body only.
  const wasHeard = Number(localStorage.getItem(KEYS.pct + key)) || 0;
  const onPage = Number(localStorage.getItem(KEYS.page + key)) || 0;
  const ofPages = Number(localStorage.getItem(KEYS.of + key)) || 0;
  const listenCard = el('section', {class: 'card'}, body);
  const listenButton = el('button', {type: 'button', class: 'listen-start'}, listenCard);
  el('span', {class: 'play-mark', html: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5l11 7-11 7z"/></svg>'}, listenButton);
  const hadListen = Number(localStorage.getItem(KEYS.at + key)) > 0 || !!(readBakedPlace(key)?.i > 0);
  const listenText = el('span', {class: 'cta-text'}, listenButton);
  el('span', {text: hadListen ? '본문 이어 듣기' : '본문 듣기'}, listenText);
  const voiceHint = (!cloudLinked() || bakedNames)
    ? (paperHasBaked(item) ? t('맥 음성') : t('폰 음성')) : '';
  const listenBits = [voiceHint, wasHeard > 1 && wasHeard < 99 ? T('{0}% 들음', wasHeard) : ''].filter(Boolean);
  el('span', {class: 'cta-sub', text: listenBits.join(' · ')}, listenText);
  listenButton.addEventListener('click', () => openListen(state.items.find(x => x.key === key) || item));

  const paperButton = el('button', {type: 'button', class: 'paper-start'}, listenCard);
  el('span', {class: 'play-mark', html: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/><path d="M10 13h6M10 17h4"/></svg>'}, paperButton);
  const paperText = el('span', {class: 'cta-text'}, paperButton);
  el('span', {text: 'PDF 보기'}, paperText);
  const pageHint = onPage > 1
    ? (ofPages > 1 ? T('{1}쪽 중 {0}쪽까지', onPage, ofPages) : T('{0}쪽까지', onPage)) : '';
  const paperSub = el('span', {class: 'cta-sub', text: pageHint}, paperText);
  paperButton.addEventListener('click', () => openPaper(state.items.find(x => x.key === key) || item));
  const pdfOfflineBtn = el('button', {class: 'pill pdf-offline-btn', type: 'button', hidden: true}, listenCard);

  // Status and rating: the same three tags and the same Rating line the desktop plugin reads.
  const statusCard = el('section', {class: 'card'}, body);
  el('h3', {text: '읽기'}, statusCard);
  const track = el('nav', {class: 'seg', role: 'group', 'aria-label': '상태'}, statusCard);
  el('span', {class: 'ind', 'aria-hidden': 'true'}, track);
  const current = () => statusOf(state.items.find(x => x.key === key) || item);
  const paintStatus = () => {
    for (const button of track.querySelectorAll('button')) button.setAttribute('aria-pressed', String(button.dataset.id === current()));
    slide(track);
  };
  for (const [id, label] of [['', '없음'], ['unread', '안 읽음'], ['reading', '읽는 중'], ['done', '완료']]) {
    const button = el('button', {type: 'button', 'aria-pressed': String(current() === id), 'data-id': id, text: label}, track);
    button.addEventListener('click', async () => {
      const live = state.items.find(x => x.key === key) || item;
      try {
        await setStatus(live, id);
        paintStatus(); render({keep: true}); toast('상태를 바꿨습니다');
      } catch (error) { toast(error.message); }
    });
  }
  requestAnimationFrame(() => slide(track));

  const rateRow = el('div', {class: 'rate-row'}, statusCard);
  el('span', {class: 'muted small', text: '별점'}, rateRow);
  const rate = el('div', {class: 'rate'}, rateRow);
  const paint = value => [...rate.children].forEach((b, i) => b.classList.toggle('on', i < value));
  for (let n = 1; n <= 5; n++) {
    const button = el('button', {type: 'button', 'aria-label': T('{0}점', n), text: '★'}, rate);
    button.addEventListener('click', async () => {
      const live = state.items.find(x => x.key === key) || item;
      const next = ratingOf(live) === n ? 0 : n;
      try { await setRating(live, next); paint(next); render({keep: true}); toast(next ? T('{0}점', next) : t('별점을 지웠습니다')); }
      catch (error) { toast(error.message); }
    });
  }
  paint(ratingOf(item));

  /* And how far it actually got, which is the other half of what "읽기" means. */
  const sofar = [
    wasHeard > 1 ? `${wasHeard}% 들음` : '',
    onPage > 1 ? `${onPage}쪽까지 봄${ofPages > 1 ? ` (${ofPages}쪽 중)` : ''}` : ''
  ].filter(Boolean).join(' · ');
  if (sofar) el('p', {class: 'muted small', text: sofar}, statusCard);
  // And what the Mac's reader got through, which is the record for most of a library.
  const macSoFar = macRead(factsFor(key));
  if (macSoFar) el('p', {class: 'muted small', text: macSoFar}, statusCard);

  const abstract = clean(item.data.abstractNote);
  if (abstract) {
    const card = el('section', {class: 'card'}, body);
    el('h3', {text: '초록'}, card);
    const text = el('p', {class: 'note clipped', text: abstract}, card);
    const absTr = el('p', {class: 'note abs-tr', hidden: true}, card);
    const absActs = el('div', {class: 'abs-actions'}, card);
    // Long abstracts are folded away, so the things below them are reachable without a long scroll.
    if (abstract.length > 320) {
      const more = el('button', {class: 'link-btn', type: 'button', 'aria-expanded': 'false', text: '더 보기'}, absActs);
      more.addEventListener('click', () => {
        const open = text.classList.toggle('clipped');
        more.setAttribute('aria-expanded', String(!open));
        more.textContent = open ? t('더 보기') : t('접기');
      });
    } else text.classList.remove('clipped');
    let absTranslated = '';
    const trBtn = el('button', {class: 'pill', type: 'button', text: '초록 번역'}, absActs);
    trBtn.addEventListener('click', async () => {
      if (absTranslated) {
        absTr.hidden = !absTr.hidden;
        trBtn.textContent = absTr.hidden ? t('초록 번역') : t('번역 숨기기');
        return;
      }
      trBtn.disabled = true;
      trBtn.textContent = t('번역 중…');
      try {
        const target = detectTargetLang(abstract);
        const apiKey = localStorage.getItem(KEYS.trKey) || '';
        const res = await translateText(abstract, {target, apiKey});
        if ($('detail').hidden || body.dataset.key !== key) return;
        absTranslated = clean(res && res.text);
        if (absTranslated) {
          absTr.lang = target;
          absTr.textContent = absTranslated;
          absTr.hidden = false;
          trBtn.textContent = t('번역 숨기기');
        } else {
          trBtn.textContent = t('초록 번역');
          toast('초록을 번역하지 못했습니다');
        }
      } catch (error) {
        if ($('detail').hidden || body.dataset.key !== key) return;
        trBtn.textContent = t('초록 번역');
        toast(error && error.message && /[가-힣]/.test(error.message) ? error.message : '초록을 번역하지 못했습니다');
      } finally { trBtn.disabled = false; }
    });
    const cpAbs = el('button', {class: 'pill', type: 'button', text: '초록 복사'}, absActs);
    cpAbs.addEventListener('click', () => copyText(absTr.hidden ? abstract : `${abstract}\n\n${absTranslated}`, t('복사했습니다')));
  }

  const tagCard = el('section', {class: 'card'}, body);
  el('h3', {text: '태그'}, tagCard);
  const tagWrap = el('div', {class: 'tags'}, tagCard);
  const tagAddRow = el('div', {class: 'tag-add-row', hidden: true}, tagCard);
  const tagInp = el('input', {
    class: 'tag-input', type: 'text', placeholder: '새 태그 입력', 'aria-label': t('새 태그 입력'),
    autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false'
  }, tagAddRow);
  const tagSaveBtn = el('button', {class: 'pill', type: 'button', text: '추가'}, tagAddRow);
  let tagBusy = false;
  const commitTag = async rawVal => {
    const val = clean(rawVal);
    if (!val || tagBusy) return;
    if (TAG_STATUS[val] || /^style-custom:/i.test(val)) { toast('예약된 시스템 태그는 추가할 수 없습니다'); return; }
    const curLive = liveItem(key) || item;
    if ((curLive.data.tags || []).some(x => x.tag.toLowerCase() === val.toLowerCase())) {
      toast('이미 등록된 태그입니다');
      tagInp.value = '';
      return;
    }
    tagBusy = true;
    tagSaveBtn.disabled = true;
    tagInp.disabled = true;
    try {
      await addTagToItem(curLive, val);
      tagInp.value = '';
      tagAddRow.hidden = true;
      paintTagsCard();
      render({keep: true});
      toast(T('#{0} 태그를 달았습니다', val));
    } catch (error) { toast(error.message); }
    finally { tagBusy = false; tagSaveBtn.disabled = false; tagInp.disabled = false; }
  };
  tagSaveBtn.addEventListener('click', () => commitTag(tagInp.value));
  tagInp.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); commitTag(tagInp.value); }
  });
  const paintTagsCard = () => {
    const curLive = liveItem(key) || item;
    const tags = (curLive.data.tags || []).filter(tag => !TAG_STATUS[tag.tag] && !/^style-custom:/.test(tag.tag));
    tagWrap.textContent = '';
    for (const tag of tags) {
      const label = clean(tag.tag);
      const pill = el('span', {class: 'chip-wrap'}, tagWrap);
      const btn = el('button', {class: 'chip chip-btn', type: 'button', text: label}, pill);
      btn.addEventListener('click', () => {
        state.tag = tag.tag;
        state.at = 0; state.drawn = 0;
        if (!isMasterDetail()) closeSheet('detail');
        showing();
      });
      const del = el('button', {class: 'chip-x', type: 'button', 'aria-label': T('{0} 해제', label), text: '×'}, pill);
      del.addEventListener('click', async () => {
        if (del.disabled) return;
        del.disabled = true;
        try {
          await removeTagFromItem(liveItem(key) || item, tag.tag);
          paintTagsCard(); render({keep: true});
          toast(T('#{0} 태그를 지웠습니다', label), {undo: async () => {
            await addTagToItem(liveItem(key) || item, tag.tag);
            if (!$('detail').hidden && body.dataset.key === key) paintTagsCard();
            render({keep: true});
          }});
        } catch (error) { del.disabled = false; toast(error.message); }
      });
    }
    const addBtn = el('button', {
      class: 'chip chip-btn chip-add', type: 'button', 'aria-expanded': String(!tagAddRow.hidden), text: '+ 태그'
    }, tagWrap);
    addBtn.addEventListener('click', () => {
      tagAddRow.hidden = !tagAddRow.hidden;
      addBtn.setAttribute('aria-expanded', String(!tagAddRow.hidden));
      if (!tagAddRow.hidden) tagInp.focus();
    });
  };
  paintTagsCard();

  // Notes and annotations live as child items; they are fetched only when a paper is opened.
  const childCard = el('section', {class: 'card'}, body);
  el('h3', {text: '메모'}, childCard);
  const childBody = el('div', {class: 'notes'}, childCard);
  el('p', {class: 'muted small', text: '불러오는 중…'}, childBody);
  const draftKey = KEYS.draft + key;
  const noteBox = el('textarea', {class: 'note-box', rows: '3', placeholder: '새 메모'}, childCard);
  const syncNoteBox = () => {
    const val = noteBox.value || '';
    const lines = val.split('\n').reduce((acc, line) => acc + Math.max(1, Math.ceil(line.length / 34)), 0);
    noteBox.rows = Math.min(10, Math.max(3, lines));
    saveRow.classList.toggle('idle', !clean(val));
    save.disabled = !!noteOut(key, val);
  };
  const saveRow = el('div', {class: 'actions'}, childCard);
  const save = el('button', {class: 'secondary', type: 'button', text: '메모 저장'}, saveRow);
  const savedDraft = localStorage.getItem(draftKey) || '';
  if (savedDraft) noteBox.value = savedDraft;
  syncNoteBox();
  noteBox.addEventListener('input', () => {
    const val = noteBox.value || '';
    if (clean(val)) localStorage.setItem(draftKey, val);
    else localStorage.removeItem(draftKey);
    syncNoteBox();
  });
  noteBox.addEventListener('keydown', e => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && clean(noteBox.value)) {
      e.preventDefault();
      save.click();
    }
  });
  const saveNote = async () => {
    const text = noteBox.value;
    if (!clean(text)) return;
    const going = addNote(item, text);
    syncNoteBox();
    try {
      const saved = await going;
      // Something else may have been written in the meantime, and that is not saved yet.
      if (noteBox.value === text) noteBox.value = '';
      if (localStorage.getItem(draftKey) === text) localStorage.removeItem(draftKey);
      if (saved) { toast('메모를 저장했습니다'); loadChildren(); }
    }
    catch (error) { toast(error.message); }
    syncNoteBox();
  };
  save.addEventListener('click', saveNote);
  // Left while it was being saved, and opened again before that was heard of: it is still being saved.
  if (noteOut(key, savedDraft)) saveNote();

  // Created once so saving a note refreshes annotations in place rather than stacking duplicate cards.
  const markCard = el('section', {class: 'card', hidden: true}, body);

  const safeMarkColor = c => (/^#[0-9a-f]{3,8}$/i.test(String(c || '').trim()) ? String(c).trim() : 'var(--warm)');
  const colourLabel = hex => ({
    '#ffd400': '노랑', '#ff6666': '빨강', '#5fb236': '녹색', '#2ea8e5': '파랑',
    '#a28ae5': '보라', '#e56eee': '분홍', '#f19837': '주황', '#aaaaaa': '회색'
  }[hex] || hex);

  const wireOfflineBtn = (att, initialCached) => {
    const attKey = typeof att === 'string' ? att : (att && att.key);
    const attObj = typeof att === 'object' ? att : null;
    if (!attKey) return;
    const paintOfflineBtn = held => {
      if ($('detail').hidden || body.dataset.key !== key) return;
      const cached = !!(held && (held === true || held.byteLength));
      if (cached) noteCachedPaper(key);
      const bits = [pageHint, cached ? t('이 폰에 저장됨') : ''].filter(Boolean);
      paperSub.textContent = bits.join(' · ');
      pdfOfflineBtn.hidden = !cached && !attObj;
      pdfOfflineBtn.disabled = false;
      pdfOfflineBtn.textContent = cached ? t('저장된 PDF 삭제') : t('PDF 오프라인 저장');
      pdfOfflineBtn.onclick = async () => {
        pdfOfflineBtn.disabled = true;
        if (cached) {
          try {
            await DB.remove('files', [attKey]);
            await DB.remove('file_meta', [attKey]).catch(() => {});
            dropCachedPaper(key);
            paintOfflineBtn(null);
            render({keep: true});
            toast('저장된 PDF를 지웠습니다');
          } catch (_) {
            pdfOfflineBtn.disabled = false;
            toast('저장하지 못했습니다');
          }
        } else if (attObj) {
          pdfOfflineBtn.textContent = t('받는 중…');
          try {
            let storedOk = false;
            const pinnedCache = {
              get: fileCache.get,
              touch: fileCache.touch,
              put: async (k, b) => { storedOk = await keepFile(k, b, key, {pinned: true}); return storedOk; }
            };
            const bytes = await comingIn(paperFile({
              attachment: attObj, base: dropbox.base, gdriveBase: gdrive.base, cache: pinnedCache, dropbox, gdrive,
              onStep: step => { pdfOfflineBtn.textContent = step; },
              zoteroFile: async k => (await api(`/items/${k}/file`, {patient: true})).arrayBuffer()
            })).catch(notHere);
            if (bytes && bytes.byteLength) {
              if (!storedOk) storedOk = await keepFile(attKey, bytes, key, {pinned: true});
              if (!storedOk) {
                paintOfflineBtn(null);
                toast('저장 공간이 부족합니다');
                return;
              }
              paintOfflineBtn(bytes);
              render({keep: true});
              toast('PDF를 오프라인 저장했습니다');
            }
          } catch (err) {
            paintOfflineBtn(null);
            toast(err.message || 'PDF를 받지 못했습니다');
          }
        }
      };
    };
    paintOfflineBtn(initialCached);
  };

  // Pre-check local cache so offline PDF removal is available even without network access.
  allFileMeta().then(meta => {
    if ($('detail').hidden || body.dataset.key !== key) return;
    const hit = meta.find(m => m && m.paperKey === key);
    if (hit) wireOfflineBtn(hit.key, true);
  }).catch(() => {});

  let overdue = false;
  async function loadChildren() {
    try {
      const rows = (await childrenOf(key)).filter(r => !r.data?.deleted);
      if ($('detail').hidden || body.dataset.key !== key) return;
      // Pick the same ranked attachment that openPaper uses, and offer 1-tap offline save/remove.
      const pdfAtt = pickAttachment(rows);
      if (pdfAtt && pdfAtt.key) {
        fileCache.get(pdfAtt.key).then(held => {
          if ($('detail').hidden || body.dataset.key !== key) return;
          if (held && held.byteLength) {
            DB.get('file_meta', pdfAtt.key).then(m => {
              if (m && !m.paperKey) DB.put('file_meta', [{...m, paperKey: key}]).catch(() => {});
            }).catch(() => {});
          }
          wireOfflineBtn(pdfAtt, held);
        }).catch(() => {});
      }

      const queued = await heldWrites().catch(() => []);
      const queuedEdits = new Map();
      const queuedDeletes = new Set();
      for (const q of queued) {
        if (q.kind === 'noteEdit' && q.value && q.value.key) queuedEdits.set(q.value.key, q.value);
        if (q.kind === 'noteDelete' && q.value && q.value.key) queuedDeletes.add(q.value.key);
      }

      // Somebody is writing in there: it is drawn once they have done with that.
      if (childBody.querySelector('.note-edit-box')) { overdue = true; return; }
      overdue = false;
      childBody.textContent = '';
      const notes = rows.filter(r => r.data.itemType === 'note' && !queuedDeletes.has(r.key));
      const marks = rows.filter(r => r.data.itemType === 'annotation');
      const userNotes = notes.filter(r => !isTranslation(r.data.note));
      const trNotes = notes.filter(r => isTranslation(r.data.note));
      const ensureEmptyNoteMsg = () => {
        if (!childBody.querySelector('.note-item, .tr-note-row')) {
          el('p', {class: 'muted small', text: '메모가 없습니다.'}, childBody);
        }
      };
      if (!userNotes.length && !trNotes.length) ensureEmptyNoteMsg();
      for (const note of userNotes) {
        const rawHtml = String(note.data.note || '');
        const hasImg = /<img\b/i.test(rawHtml);
        const canEdit = Boolean(note.key && !hasImg && isSimpleNoteHtml(rawHtml));
        const waits = queuedEdits.get(note.key);
        let text = waits ? String(waits.text) : htmlToNoteText(rawHtml);
        /* What is on the screen then is not the note as Zotero has it, but one that was made out of an older one. Changed
           again it is still that, or what the Mac has written since would be written over by somebody who never saw it. */
        const shown = waits ? {...note, version: waits.version, data: {...note.data, note: waits.baseHtml}} : note;
        let noteExpanded = text.length <= 420;
        const wrap = el('div', {class: 'note-item'}, childBody);
        const noteP = el('p', {class: 'note'}, wrap);
        const acts = el('div', {class: 'note-acts'}, wrap);
        const paintNoteView = () => {
          const isLong = text.length > 420;
          noteP.textContent = text ? (!noteExpanded && isLong ? `${text.slice(0, 420)}…` : text) : (hasImg ? t('(그림 메모)') : t('(빈 메모)'));
          if (toggleBtn) {
            toggleBtn.hidden = !isLong;
            toggleBtn.setAttribute('aria-expanded', String(noteExpanded));
            toggleBtn.textContent = noteExpanded ? t('접기') : t('전체 보기');
          }
        };
        const toggleBtn = el('button', {class: 'note-copy', type: 'button', 'aria-expanded': String(noteExpanded), hidden: text.length <= 420, text: '전체 보기'}, acts);
        toggleBtn.addEventListener('click', () => { noteExpanded = !noteExpanded; paintNoteView(); });
        paintNoteView();
        if (text) {
          const cp = el('button', {class: 'note-copy', type: 'button', text: '복사'}, acts);
          cp.addEventListener('click', () => copyText(text, t('복사했습니다')));
        }
        if (canEdit) {
          const editBtn = el('button', {class: 'note-copy', type: 'button', text: '수정'}, acts);
          editBtn.addEventListener('click', () => {
            if (wrap.querySelector('.note-edit-box')) return;
            noteP.hidden = true; acts.hidden = true;
            const ed = el('textarea', {class: 'note-box note-edit-box', rows: '4', 'aria-label': t('메모 수정')}, wrap);
            ed.value = text;
            const edRow = el('div', {class: 'actions'}, wrap);
            const ok = el('button', {class: 'secondary', type: 'button', text: '저장'}, edRow);
            const no = el('button', {class: 'pill quiet', type: 'button', text: '취소'}, edRow);
            const closeEdit = () => {
              ed.remove(); edRow.remove(); noteP.hidden = false; acts.hidden = false;
              try { editBtn.focus(); } catch (_) {}
              if (overdue) loadChildren();
            };
            no.addEventListener('click', closeEdit);
            ok.addEventListener('click', async () => {
              const nextText = ed.value;
              if (!clean(nextText)) return;
              ok.disabled = true;
              try {
                const went = await saveEditedNote(shown, nextText, {parentKey: key});
                if (!went) return;
                text = nextText;
                closeEdit();
                paintNoteView();
                if (went.held) toast(heldSaid(went.offline));
                else {
                  if (went.said) toast(went.said); else toast('메모를 수정했습니다');
                  loadChildren();
                }
              } catch (err) { ok.disabled = false; toast(err.message); }
            });
            ed.addEventListener('keydown', e => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); ok.click(); } });
            ed.focus();
          });
        }
        if (note.key) {
          let delArmed = false;
          const delBtn = el('button', {class: 'note-copy bad', type: 'button', text: '삭제'}, acts);
          delBtn.addEventListener('click', async () => {
            if (!delArmed) {
              delArmed = true;
              delBtn.textContent = t('정말 삭제');
              setTimeout(() => { if (delArmed) { delArmed = false; delBtn.textContent = t('삭제'); } }, 6000);
              return;
            }
            delBtn.disabled = true;
            try {
              const {answer, held, offline} = await removeNote(note);
              if (answer) { toast(answer); loadChildren(); return; }
              wrap.remove();
              ensureEmptyNoteMsg();
              if (held) toast(heldSaid(offline));
              else toast('메모를 지웠습니다');
            } catch (err) { delBtn.disabled = false; delArmed = false; delBtn.textContent = t('삭제'); toast(err.message); }
          });
        }
      }
      for (const tr of trNotes) {
        const parsed = fromNote(tr.data.note, {title: displayTitleOf(item)});
        const count = readingUnits(parsed, {captions: false, references: false}).length;
        const row = el('button', {class: 'tr-note-row', type: 'button'}, childBody);
        el('span', {text: count ? T('번역본 · {0}문장', count.toLocaleString()) : t('번역본')}, row);
        el('span', {class: 'tr-sub', text: '본문 듣기'}, row);
        row.addEventListener('click', () => {
          localStorage.setItem(KEYS.said, 'tr');
          openListen(liveItem(key) || item);
        });
      }
      // The reader's own marks: in the order they appear in the paper, each one a way into it. One that is
      // open has asked for its own.
      if ($('paper').hidden) { paper.marks = marks; paper.marksOf = key; }
      markCard.textContent = '';
      markCard.hidden = !marks.length;
      if (marks.length) {
        const markHead = el('h3', {text: T('주석 {0}개', marks.length)}, markCard);
        const placed = marks
          .map(mark => ({mark, place: markPlace(mark)}))
          .sort((a, b) => String(a.mark.data.annotationSortIndex || '').localeCompare(String(b.mark.data.annotationSortIndex || '')));
        let filterColour = '';
        let filterKind = '';
        const filteredPlaced = () => placed.filter(({mark}) => {
          if (filterColour && String(mark.data.annotationColor || '').toLowerCase() !== filterColour) return false;
          if (filterKind === 'ink' && mark.data.annotationType !== 'ink') return false;
          if (filterKind === 'text' && mark.data.annotationType === 'ink') return false;
          return true;
        });
        /* The marks are the part of a paper that gets written about, so they come out of it in
           one tap — in the order they appear, each with the page it is on. */
        const out = el('div', {class: 'pills'}, markCard);
        const all = el('button', {class: 'pill', type: 'button', text: '주석 모두 복사'}, out);
        all.addEventListener('click', () => copyMarks(item, filteredPlaced()));
        const mdAll = el('button', {class: 'pill', type: 'button', text: 'Markdown 복사'}, out);
        mdAll.addEventListener('click', () => copyMarksMarkdown(item, filteredPlaced()));
        const distinctColours = [...new Set(placed.map(({mark}) => String(mark.data.annotationColor || '').toLowerCase()).filter(c => /^#[0-9a-f]{3,8}$/i.test(c)))];
        const hasInk = placed.some(({mark}) => mark.data.annotationType === 'ink');
        const hasText = placed.some(({mark}) => mark.data.annotationType !== 'ink');
        const filterHost = el('div', {class: 'mark-filters', hidden: !(distinctColours.length > 1 || (hasInk && hasText))}, markCard);
        const listHost = el('div', {class: 'mark-list'}, markCard);
        const paintMarkList = () => {
          filterHost.textContent = '';
          if (distinctColours.length > 1 || (hasInk && hasText)) {
            const allBtn = el('button', {
              class: `pill${!filterColour && !filterKind ? ' on' : ''}`, type: 'button',
              'aria-pressed': String(!filterColour && !filterKind), text: '전체'
            }, filterHost);
            allBtn.addEventListener('click', () => { filterColour = ''; filterKind = ''; paintMarkList(); });
            if (hasInk && hasText) {
              const tBtn = el('button', {
                class: `pill${filterKind === 'text' ? ' on' : ''}`, type: 'button',
                'aria-pressed': String(filterKind === 'text'), text: '형광펜'
              }, filterHost);
              tBtn.addEventListener('click', () => { filterKind = filterKind === 'text' ? '' : 'text'; paintMarkList(); });
              const iBtn = el('button', {
                class: `pill${filterKind === 'ink' ? ' on' : ''}`, type: 'button',
                'aria-pressed': String(filterKind === 'ink'), text: '필기'
              }, filterHost);
              iBtn.addEventListener('click', () => { filterKind = filterKind === 'ink' ? '' : 'ink'; paintMarkList(); });
            }
            for (const hex of distinctColours) {
              const d = el('button', {
                class: `mark-filter-dot${filterColour === hex ? ' on' : ''}`, type: 'button',
                style: `--mark:${safeMarkColor(hex)}`, 'aria-pressed': String(filterColour === hex), 'aria-label': t(colourLabel(hex))
              }, filterHost);
              d.addEventListener('click', () => { filterColour = filterColour === hex ? '' : hex; paintMarkList(); });
            }
          }
          const shownMarks = filteredPlaced();
          all.disabled = !shownMarks.length;
          mdAll.disabled = !shownMarks.length;
          markHead.textContent = (filterColour || filterKind)
            ? `${T('주석 {0}개', shownMarks.length)} / ${marks.length}`
            : T('주석 {0}개', marks.length);
          listHost.textContent = '';
          if (!shownMarks.length) {
            el('p', {class: 'muted small', text: '해당 주석이 없습니다.'}, listHost);
            return;
          }
          for (const {mark, place} of shownMarks.slice(0, 200)) {
            const line = el('button', {class: 'mark-row', type: 'button'}, listHost);
            el('span', {class: 'swatch', style: `background:${safeMarkColor(mark.data.annotationColor)}`}, line);
            const text = el('span', {class: 'mark-text'}, line);
            const quote = clean(mark.data.annotationText || '');
            const comment = clean(mark.data.annotationComment || '');
            const fallbackLabel = mark.data.annotationType === 'ink' ? t('(필기 주석)') : t('(그림 주석)');
            el('span', {text: quote || comment || fallbackLabel}, text);
            if (quote && comment) el('span', {class: 'mark-comment', text: comment}, text);
            const page = place ? place.page : Number(mark.data.annotationPageLabel) || 0;
            if (page) el('span', {class: 'muted small', text: T('{0}쪽', page)}, line);
            line.addEventListener('click', () => openPaper(liveItem(key) || item, {at: page || 0}));
          }
        };
        paintMarkList();
      }
    } catch (error) {
      if ($('detail').hidden || body.dataset.key !== key) return;
      childBody.textContent = '';
      el('p', {class: 'muted small', text: '메모를 가져오지 못했습니다. ' + error.message}, childBody);
    }
  }
  loadChildren();
  // Beside the list this page stays open while a change to it is taken back there.
  openDetail.again = ({typing = false} = {}) => {
    if ($('detail').hidden || body.dataset.key !== key) return;
    paintStatus(); paint(ratingOf(liveItem(key) || item)); paintCollectionsRow(); loadChildren();
    if (!typing || !body.querySelector('.tag-input')) paintTagsCard();                // where somebody may be writing just then
  };
}

/* ---------- listening ---------- */
/* The phone has no PDF. What it reads is the text Zotero already indexed for the attachment
   (GET /items/<attachment>/fulltext), cleaned by read.js down to the body, and spoken by the
   phone's own voices. The text is kept so a paper opened once can be listened to with no signal. */
const PDF_TYPES = /pdf|epub/i;
function pickAttachment(rows) {
  const files = (rows || []).filter(r => r && r.data && !r.data.deleted && r.data.itemType === 'attachment' &&
    (PDF_TYPES.test(r.data.contentType || '') || PDF_TYPES.test(r.data.filename || '') || PDF_TYPES.test(r.data.path || '')));
  // A PDF before anything else, and among PDFs the one whose bytes this phone can actually reach.
  const prefer = gdrive.linked && !dropbox.linked ? 'gdrive' : 'dropbox';
  const rank = row => (/pdf/i.test(row.data.contentType || row.data.filename || '') ? 0 : 1)
    + (fileSource(row, dropbox.base, {gdriveBase: gdrive.base, prefer}).kind === 'none' ? 2 : 0);
  return files.sort((a, b) => rank(a) - rank(b))[0] || null;
}
const askChildren = async (itemKey, options) => (await api(`/items/${itemKey}/children?limit=100`, options)).json();

/* For a screen that shows what there is: Zotero's answer, or this phone's own copy when there is
   nobody to ask. "No such paper" is an answer. Until the library has been taken in whole once, the
   copy here is part of one and says nothing about what is missing from it. */
async function childrenOf(itemKey) {
  const isMark = row => row.data && row.data.itemType === 'annotation';
  let rows = null;
  try { rows = await askChildren(itemKey, patiently()); }
  catch (error) {
    if (error.status === 404 || !account.version) throw error;
    return heldChildren(itemKey).catch(() => { throw error; });
  }
  // A mark is the file's child and not the paper's, so an answer about the paper may leave them out.
  return rows.some(isMark) ? rows : [...rows, ...(await heldChildren(itemKey).catch(() => [])).filter(isMark)];
}

/* The file a paper is read from. When the one it would be is already here — `wanted` names the store
   that is asked: 'file_meta' for the pages, 'text' for the words — it is opened from here, and no
   request is made. Asking first, and only then looking, is what kept a saved paper shut in a tunnel.

   When it is not here Zotero is asked, as ever, and a slow answer is waited for: another file is not the
   paper. If Zotero cannot be asked, a file that is here does instead — `instead` is its name, for the
   screen to say so — and failing that whatever the last sync knew of: it may be in a cloud that is well. */
export const GONE = 20_000;    // a signal this slow is none
async function attachmentOf(itemKey, wanted) {
  const mine = await heldChildren(itemKey, {marks: false}).catch(() => []);
  const kept = new Set((await DB.some(wanted, mine.map(row => row.key)).catch(() => [])).map(row => row.key));
  const here = pickAttachment(mine);
  if (here && kept.has(here.key)) return here;
  const spare = pickAttachment(mine.filter(row => kept.has(row.key)));
  try { return pickAttachment(await (spare ? inTime(askChildren(itemKey, patiently()), GONE) : askChildren(itemKey, patiently()))); }
  catch (error) {
    if (error.status === 404 || !(spare || here)) throw error;
    return spare ? {...spare, instead: spare.data.filename || spare.data.title || spare.key} : here;
  }
}
const otherFile = name => (name ? T('본 논문 파일을 받지 못해 이 폰에 있는 다른 파일을 열었습니다 · {0}', name) : '');
const otherWords = name => (name ? T('본 논문의 본문을 받지 못해 이 폰에 있는 다른 파일의 본문을 읽습니다 · {0}', name) : '');
const TEXT_KEEP = 300;   // papers whose indexed text is kept; each is tens of kilobytes

async function fulltextOf(attachmentKey, told) {
  const saved = await DB.get('text', attachmentKey).catch(() => null);
  if (saved && saved.content) {
    DB.put('text', [{...saved, at: Date.now()}]).catch(() => {});
    return saved.content;
  }
  const body = await whatComes(`text ${attachmentKey}`, async ({onPart}) => {
    const response = await api(`/items/${attachmentKey}/fulltext`, patiently());
    return response.body ? JSON.parse(new TextDecoder().decode(await wholeOf(response, onPart))) : response.json();
  }, told);
  const content = String(body.content || '');
  if (!content) return content;
  await DB.put('text', [{key: attachmentKey, content, at: Date.now()}]).catch(() => {});
  try {
    const rows = await DB.all('text');
    if (rows.length > TEXT_KEEP) {
      const old = rows.sort((a, b) => (a.at || 0) - (b.at || 0)).slice(0, rows.length - TEXT_KEEP);
      await DB.remove('text', old.map(row => row.key));
    }
  } catch (_) {}
  return content;
}

const SCANT = 20_000;      // letters: what is longer has something in it to read, and is not looked through twice
/* What there is to read aloud: the body Zotero indexed, or failing that the abstract, which is
   the paper's own summary and better than silence. Shared by the transcript and the PDF screen so
   they never disagree about what a paper offers. `offline` says which kind of failing it was: a body
   that could not be fetched is not one that was never indexed. Only of `none` is it known that there is nothing. */
async function bodyToRead(item, told) {
  let text = '', why = null, instead = '';
  try {
    const attachment = await attachmentOf(item.key, 'text');
    if (!attachment) throw Object.assign(new Error('이 문헌에는 PDF 첨부가 없습니다.'), {none: true});
    instead = attachment.instead || '';
    text = await fulltextOf(attachment.key, told);
    // Of a scan there is sometimes no more than the line that stands on every page of it.
    if (!clean(text) || (text.length < SCANT && !readable(text, {title: displayTitleOf(item)}).sections.length)) {
      throw Object.assign(new Error('색인된 본문이 비어 있습니다.'), {status: 404});
    }
  } catch (error) { why = error; }
  if (!why) return {text, onlyAbstract: false, instead};

  const abstract = clean(item.data.abstractNote), offline = !!why.offline;
  if (abstract.length > 120) return {text: `Abstract\n\n${abstract}`, onlyAbstract: true, offline};
  throw Object.assign(new Error(why.status === 404
    ? 'Zotero가 이 PDF의 본문을 아직 색인하지 않았습니다. 맥에서 PDF를 한 번 열고 동기화한 뒤 다시 시도하세요.'
    : why.message), {offline, none: !!why.none || why.status === 404});
}

const listen = {player: null, list: [], item: null, nodes: [], paper: null, wake: null, voices: [],
                sleep: null, sleepAt: 0, sleepSection: '', scrolledAt: 0, chasing: false, chased: null, away: false,
                goal: 0, near: Infinity, placed: false,
                index: 0, saidTo: 0, hum: null, chaining: null, ahead: '', toldCar: '', undoLead: null, leadAt: -1,
                readOn: false,    // whether it is to be read, for as long as the voice itself cannot say: see brokenOff
                sleepFor: '0', awake: false, waking: false,
                bakedMarks: [], standin: false, standinAt: -1, savedAt: 0, savedPct: 0,
                missing: '',      // why there are no words on the screen: 'signal', 'slow', 'other'
                sought: '', looking: null, broke: 0};

/* The reader's exact place inside a baked audiobook, kept separately from the phone voice's own
   sentence count so reopening a paper never clamps or scales a baked index through Zotero's
   fulltext (or abstract-only) sentence list. Storing both the mark index and its audio timestamp
   also lets a scope change or newly-filtered reference block land on the exact same moment. */
export function readBakedPlace(key) {
  if (!key) return null;
  try {
    const raw = localStorage.getItem(KEYS.bakedAt + key);
    if (!raw) return null;
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== 'object') return null;
    const i = Number(obj.i), t = Number(obj.t), n = Number(obj.n);
    if (!Number.isFinite(i) && !Number.isFinite(t)) return null;
    return {i: Number.isFinite(i) ? Math.max(0, Math.round(i)) : 0,
            t: Number.isFinite(t) ? Math.max(0, t) : 0,
            n: Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0};
  } catch (_) { return null; }
}
function writeBakedPlace(key, {index = 0, at = 0, total = 0} = {}) {
  if (!key) return;
  try {
    localStorage.setItem(KEYS.bakedAt + key, JSON.stringify({
      i: Math.max(0, Math.round(Number(index) || 0)),
      t: Math.max(0, Math.round((Number(at) || 0) * 100) / 100),
      n: Math.max(0, Math.round(Number(total) || 0))
    }));
  } catch (_) {}
}
function clearBakedPlace(key) {
  if (!key) return;
  try { localStorage.removeItem(KEYS.bakedAt + key); } catch (_) {}
}
export function restoreBakedIndex(saved, marks) {
  const list = Array.isArray(marks) ? marks : [];
  if (!list.length || !saved) return 0;
  const idx = Number(saved.i), sec = Number(saved.t), count = Number(saved.n);
  // Same mark list length and matching timestamp: return the exact saved index.
  if (Number.isInteger(idx) && idx >= 0 && idx < list.length && count === list.length) {
    const mAt = Number(list[idx] && list[idx].at) || 0;
    if (!(sec > 0) || Math.abs(mAt - sec) <= 1.2) return idx;
  }
  // Timestamp match: finds the exact moment even if filtered marks shifted indices.
  if (Number.isFinite(sec) && sec > 0) {
    let best = 0;
    for (let k = 0; k < list.length; k++) {
      const mAt = Number(list[k] && list[k].at) || 0;
      const mEnd = mAt + (Number(list[k] && list[k].seconds) || 0);
      if (sec >= mAt - 0.35 && sec <= mEnd + 0.35) return k;
      if (mAt <= sec + 0.35) best = k;
      else return Math.abs(mAt - sec) < Math.abs((Number(list[best] && list[best].at) || 0) - sec) ? k : best;
    }
    return best;
  }
  if (Number.isInteger(idx) && idx >= 0) {
    return count > 1 && count !== list.length ? placeAcross(idx, count, list.length) : Math.min(list.length - 1, idx);
  }
  return 0;
}
function standinStart(key, rawTotal) {
  const savedBaked = wantsMac() ? readBakedPlace(key) : null;
  const savedAt = Math.max(0, Number(localStorage.getItem(KEYS.at + key)) || 0);
  const savedPct = Math.min(100, Math.max(0, Number(localStorage.getItem(KEYS.pct + key)) || 0));
  let at = 0;
  if (rawTotal > 0) {
    // How far in it was is written down beside the sentence, for that may have been counted among others: the Mac's, or
    // with the captions. Where the two agree it was among these, and it is that one: a hundredth of a long paper is ten.
    const among = savedAt < rawTotal && Math.round(savedAt / Math.max(1, rawTotal - 1) * 100) === savedPct;
    if (savedBaked && savedBaked.n > 1) at = placeAcross(savedBaked.i, savedBaked.n, rawTotal);
    else if (wantsMac() && savedPct > 0 && !among) at = Math.min(rawTotal - 1, Math.round((savedPct / 100) * (rawTotal - 1)));
    else at = Math.min(rawTotal - 1, savedAt);
  }
  return {at, savedBaked, savedAt, savedPct};
}
/* The voice, its file and its sentences are one paper's. Before another is taken up they are let go of, while
   they still go by their own paper's name: kept, they read on under the next title, and had their place
   written down as its place and their references listed as its own. */
function listenTo(item) {
  if (listen.chaining && listen.chaining.key !== item.key) endWay();
  if (listen.item?.key !== item.key) {
    if (!listen.chaining) setSleep('0');         // it goes along to one gone on to, and no further than that
    if (listen.player) { listen.player.stop(); listen.player = null; }
    if (listen.baked) { listen.baked.release(); listen.baked = null; }
    Object.assign(listen, {saying: 'raw', bakedMarks: [], list: [], nodes: [], paper: null, original: null,
      translation: null, looking: null, sought: ''});
    carNowPlaying(listen.chaining ? item : null);   // one gone on to is named while it is on its way
  }
  listen.item = item;
}
function saveListenPlace() {
  const item = listen.item;
  if (!item || !listen.player) return;
  const st = listen.player.state();
  if (!st || !st.total) return;
  if (listen.saying === 'mac') {
    const mark = listen.bakedMarks && listen.bakedMarks[st.index];
    let sec = Number(mark && mark.at) || 0;
    const audio = listen.baked && listen.baked.audio;
    if (audio && mark) {
      const cur = Number(audio.currentTime) || 0;
      const mEnd = sec + (Number(mark.seconds) || 0);
      if (cur >= sec - 0.25 && cur <= mEnd + 0.5) sec = cur;
    }
    writeBakedPlace(item.key, {index: st.index, at: sec, total: st.total});
    localStorage.setItem(KEYS.at + item.key, String(st.index));
    if (st.total > 1) localStorage.setItem(KEYS.pct + item.key, String(Math.round(st.index / (st.total - 1) * 100)));
    return;
  }
  if (listen.standin && st.status === 'idle') return;
  localStorage.setItem(KEYS.at + item.key, String(st.index));
  if (st.total > 1) localStorage.setItem(KEYS.pct + item.key, String(Math.round(st.index / (st.total - 1) * 100)));
}

/* Stops reading after a while, or at the end of the part being read, so a paper can be put on at
   night without talking until morning. It is the listener's and not the paper's: it goes along from one paper to the next,
   and is over when it has come, when the screen is closed, or when another paper is put on by hand. */
function setSleep(choice) {
  clearTimeout(listen.sleep);
  Object.assign(listen, {sleep: null, sleepAt: 0, sleepSection: '', sleepFor: '0'});
  const minutes = Number(choice) || 0;
  if (choice === 'section') {
    listen.sleepSection = partRead();
    // Without named parts there is nothing to stop at, and saying so beats stopping at nothing.
    if (!listen.sleepSection) toast('이 논문에는 구간 제목이 없습니다');
    else { listen.sleepFor = choice; toast(T('{0}이(가) 끝나면 멈춥니다', listen.sleepSection)); }
  } else if (minutes) {
    listen.sleepFor = choice;
    listen.sleepAt = Date.now() + minutes * 60000;
    listen.sleep = setTimeout(() => asleep(t('잠들기 시간이 되어 멈췄습니다')), minutes * 60000);
    toast(T('{0}분 뒤에 멈춥니다', minutes));
  }
  paintSleep();
}
const partRead = () => (listen.player && listen.player.state().unit?.section) || '';
function paintSleep() {
  const chosen = [...$('listen-sleep').querySelectorAll('option')].find(option => option.value === listen.sleepFor);
  if (chosen) chosen.selected = true;
}
/* It has come. Whatever was to be read after this is not. */
function asleep(said) {
  setSleep('0');
  endWay();
  listen.readOn = false;
  if (listen.player) { listen.player.pause(); paintReading(listen.player.state()); }
  holdScreen(false);
  toast(said);
}

/* Keep the screen on while the paper is being read; the lock screen stops Safari's speech.
   iOS takes the lock back the moment the app goes away and does not hand it back on return, so a
   lock that has been released is no lock: it is asked for again rather than counted. It takes a moment to be had, and is
   asked for once meanwhile and not at every sentence: one had twice was let go of once, and the screen never went off. */
async function holdScreen(on) {
  listen.awake = !!on;
  if (listen.waking || !('wakeLock' in navigator)) return;
  listen.waking = true;
  try {
    for (;;) {
      if (listen.wake && listen.wake.released) listen.wake = null;
      if (listen.awake === !!listen.wake) break;
      if (!listen.awake) { const held = listen.wake; listen.wake = null; await held.release(); continue; }
      listen.wake = await navigator.wakeLock.request('screen');
      if (listen.wake.released) break;           // a phone that is low takes it back at once: it is asked for at the next sentence
    }
  } catch (_) {} finally { listen.waking = false; }
}

/* Coming back to the app. Everything iOS does to a page it has put away it does silently: the
   page's own voice stops mid-sentence, the screen lock is taken back, and nothing is said about
   either. So on the way back the sentence is started again if it went quiet and the lock is
   asked for again. A file that is still playing is left alone, which is the whole reason a
   paper is baked. */
export function cameBack() {
  if (!listen.player || listen.player.state().status !== 'playing') return false;
  holdScreen(true);
  // A baked file already owns the audio session on iOS; playing a second silent WAV over it can fight WebKit.
  if (listen.hum && listen.saying !== 'mac') { try { const p = listen.hum.play(); if (p && p.catch) p.catch(() => {}); } catch (_) {} }
  listen.player.wake();
  void takeBakedOver();        // away for a while is long enough for the Mac to have finished one
  return true;
}

/* Whether the paper that is read out is still in front of anybody, on either of its screens. What comes for its
   voice after that starts nothing: the next opening looks for it anew. */
const openedNow = () => listen.visit || paper.visit;
const beingRead = () => !!openedNow();
function leftListen() {
  listen.visit = null; endWay();
  saveListenPlace();
  if (listen.player && $('paper').hidden) listen.player.stop();
  if ($('paper').hidden) { setSleep('0'); carControls(false); }
  holdScreen(false);
}

function playMark(button, playing) {
  if (!button) return;
  button.setAttribute('aria-label', playing ? t('일시정지') : t('재생'));
  button.innerHTML = playing
    ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5h3v14H8zM13 5h3v14h-3z"/></svg>'
    : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5l11 7-11 7z"/></svg>';
}

/* One player, two screens: the transcript marks the sentence, the PDF turns to its page. What
   they share — the place in the paper, the screen staying awake, the line underneath — is done
   once here. */
function paintReading(state, eventType = '') {
  /* The Mac's voice has stopped by itself. One that has run dry in a pocket is left to come back: the phone's own cannot be
     heard there. While it is being had again, what is said here is what is to become of it, and not how it stands. */
  if (listen.saying === 'mac' && !havingAgain() && (state.status === 'error' || (eventType === 'dry' && document.visibilityState !== 'hidden'))) {
    void brokenOff(listen.baked, {dry: eventType === 'dry', refused: state.error === 'NotAllowedError'});
    return;
  }
  const again = havingAgain(), playing = again ? listen.readOn : state.status === 'playing', stopped = again || state.status === 'error';
  if (!stopped) listen.readOn = playing;
  /* The paper this is about, held before anything below can change it: carrying on to the next
     paper swaps listen.item halfway down this function, and the place reached in this one was
     then written against the next one's key — which opened it at the end of the paper. */
  const item = listen.item;
  // The part being read has finished and that is where the reader asked to stop.
  if (listen.sleepSection && state.unit && state.unit.section && state.unit.section !== listen.sleepSection) {
    asleep(t('구간이 끝나 멈췄습니다'));
    return;
  }
  if (listen.undoLead && state.index !== listen.leadAt) listen.undoLead();
  readAhead(state);
  carNowPlaying(item, playing);
  const left = remainingSeconds(listen.list, state.index, state.rate);
  const unit = state.unit;
  /* Where in the paper on one side, how much of it is left on the other — which is where a player
     puts them, and what a glance is looking for. */
  const line = again ? t('맥 음성이 끊겨 다시 받는 중…')
    : stopped ? t('이 폰의 목소리가 멈췄습니다. 다시 눌러 주세요.')
    : `${state.index + 1} / ${state.total}${unit && unit.page ? ` · ${T('{0}쪽', unit.page)}` : ''}`;
  const sleepIn = listen.sleepAt ? Math.max(1, Math.round((listen.sleepAt - Date.now()) / 60000)) : 0;
  const rest = stopped ? ''
    : sleepIn ? T('잠들기 {0}분', sleepIn)
    : listen.sleepSection ? T('{0}까지', listen.sleepSection)
    : T('남은 {0}분', Math.max(1, Math.round(left / 60)));
  if (item) {
    if (listen.saying === 'mac') {
      listen.standin = false;
      const mark = listen.bakedMarks && listen.bakedMarks[state.index];
      const markAt = Number(mark && mark.at) || 0;
      writeBakedPlace(item.key, {index: state.index, at: markAt, total: state.total});
      localStorage.setItem(KEYS.at + item.key, String(state.index));
      if (state.total > 1) localStorage.setItem(KEYS.pct + item.key, String(Math.round(state.index / (state.total - 1) * 100)));
    } else if (listen.standin && state.status === 'idle' && eventType !== 'sentence') {
      // Passive stand-in load while waiting for Dropbox findBaked(), its voice and its speed with it: do not
      // overwrite the saved baked position or scale-clobber KEYS.at / KEYS.pct.
    } else if (listen.standin && playing && state.index === listen.standinAt) {
      // User tapped Play within the brief window before findBaked() finished: keep saved baked place
      // intact so useBaked() can snap straight to the exact saved baked mark moments later.
    } else {
      listen.standin = false;
      localStorage.setItem(KEYS.at + item.key, String(state.index));
      if (state.total > 1) localStorage.setItem(KEYS.pct + item.key, String(Math.round(state.index / (state.total - 1) * 100)));
      if (playing || eventType === 'sentence') clearBakedPlace(item.key);
    }
  }
  holdScreen(playing);
  /* While a paper is being read the page holds an audio session open, not only while driving:
     that session is what puts the paper on the lock screen and answers the buttons on a steering
     wheel, and it is what iOS looks at when it decides whether a page it has put away may go on
     making a sound. */
  if (playing) carControls(true);
  lookAgainForBaked(state);
  if (!$('listen').hidden) {
    if (!listen.scrubbing) {
      $('listen-where').textContent = line;
      $('listen-where').parentElement.classList.toggle('tells', stopped);
      $('listen-left').textContent = rest;
      const seek = $('listen-seek');
      seek.max = String(Math.max(0, state.total - 1));
      seek.value = String(state.index);
    }
    paintVoicePicker();
    paintWarning();
    playMark($('listen-play'), playing);
    const section = $('listen-section');
    const here = state.unit && state.unit.section;
    if (here) {
      for (const option of section.querySelectorAll('option')) option.selected = option.dataset.name === here;
      const strip = $('listen-sections');
      if (strip && !strip.hidden) {
        for (const btn of strip.querySelectorAll('button')) {
          const on = btn.dataset.name === here;
          if (on) {
            if (btn.getAttribute('aria-current') !== 'true') {
              btn.setAttribute('aria-current', 'true');
              try { btn.scrollIntoView?.({inline: 'nearest', block: 'nearest'}); } catch (_) {}
            }
          } else {
            btn.removeAttribute('aria-current');
          }
        }
      }
    }
    paintListen(state);
  }
  if (!$('paper').hidden) {
    $('paper-where').textContent = line;
    $('paper-where').parentElement.classList.toggle('tells', stopped);
    $('paper-left').textContent = rest;
    playMark($('paper-play'), playing);
    // The page is turned only while it is being read, so a reader who scrolled away is left alone.
    if (playing && unit && unit.page && paper.viewer && paper.following !== unit.page) {
      paper.following = unit.page;
      try { paper.viewer.goto(unit.page); } catch (_) {}
    }
  }
  // The paper has ended, and where it got to is written down: now the next one may begin, rather
  // than leaving a car silent.
  if (eventType === 'done') playOn();
}

/* iOS stops a page's own voice the moment the page stops being the page in front: the screen locks,
   or another app comes up, and the reading stops with nothing said. A file does not stop -- that is
   the whole reason papers are baked on the Mac. So when the phone's own voice is the one reading,
   the bar says so, rather than letting the car be the place where it is discovered. */
export const screenWarning = (saying, baked, sought = '') =>
  saying === 'mac' ? '' : baked ? t('폰 음성 · 화면을 끄면 멈춥니다. 맥 음성은 안 멈춥니다.')
    : sought === 'there' ? t('폰 음성 · 화면을 끄면 멈춥니다. 맥 음성을 아직 받지 못해 계속 다시 받아 봅니다.')
    : sought ? t('폰 음성 · 화면을 끄면 멈춥니다. 맥 음성이 있는지 아직 알아보는 중입니다.')
    : t('폰 음성 · 화면을 끄면 멈춥니다. 맥이 아직 이 논문을 굽지 않았습니다.');
function paintWarning() {
  const note = $('listen-warn');
  if (!note) return;
  const words = listen.saying === 'raw' ? otherWords(listen.instead) : '';
  const text = listen.player ? [words, screenWarning(listen.saying, !!listen.baked, listen.sought)].filter(Boolean).join('\n') : '';
  note.textContent = text;
  note.hidden = !text;
}

/* The sentence being read is kept in the middle of the screen rather than merely on it: a glance
   from a cradle, or over a cup of coffee, lands on the same place every time instead of hunting
   down the page for a highlight. A little above the middle, because what is coming is worth more
   room than what is past. */
const MIDDLE = 0.38, LEFT_ALONE = 6000;
/* Where a sentence stands in the transcript, and how much of the transcript there is to see: the bar at the foot stands
   over the end of it, and the one at the top (`over`) does not. To a part of a pixel, for a line may fit by no more. */
function spotOf(node) {
  const body = $('listen-body'), page = body.getBoundingClientRect(), at = node.getBoundingClientRect(), height = body.clientHeight || 0;
  return {top: at.top - page.top + (body.scrollTop || 0), tall: at.height, over: page.top, height,
          seen: Math.max(0, height - $('listen-bar').getBoundingClientRect().height)};
}
/* How far down the transcript is for that sentence to be read. One that there is room for is moved as little from the
   middle as it takes to be all of it between the two bars: it is the letters that have to be, and what is blank over and
   under them may be cut (by half a pixel nothing is lost of a letter either). One that there is no room for begins at the
   top, with nothing over its first line where that is all there is room for; and with no room for a line either, what is
   seen is the space between two sentences. */
function placeOf(node) {
  const {top, tall, over, height, seen} = spotOf(node), look = typeof getComputedStyle === 'function' ? getComputedStyle(node) : {};
  const px = name => parseFloat(look[name]) || 0, letters = px('fontSize') * 1.15;
  const blank = px('paddingTop') + Math.max(0, px('lineHeight') - letters) / 2;
  if (tall - 2 * blank > seen + .5) return seen < letters ? top - 8 : Math.max(top - 8, top + blank - (seen - letters) / 2);
  const middle = top + over - height * MIDDLE + tall / 2, edge = Math.min(8, (seen - tall) / 2);
  return Math.min(Math.max(middle, top + tall + edge - seen), top - edge);
}
function centerOn(node, {soft = true, slip = 0} = {}) {
  const body = $('listen-body');
  if (!body || !node || !body.clientHeight) return;
  const want = listen.goal = Math.max(0, Math.round(placeOf(node)));
  if (!slip && Math.abs((body.scrollTop || 0) - want) < 2) return;
  chase();
  if (slip) body.scrollTop += slip;
  if (typeof body.scrollTo === 'function') {
    try { body.scrollTo({top: want, behavior: soft ? 'smooth' : 'auto'}); } catch (_) { body.scrollTop = want; }
  } else body.scrollTop = want;
}
/* For as long as the app moves the page itself, that is not the reader looking for something else in it. On its way a page
   comes nearer to where it was sent, and a long way takes a while: it has all of the time that it goes on for, and so has
   a move that comes on top of another. One that is taken away from there, by more than a line or two, is in a hand. */
function chase() {
  listen.chasing = true; listen.near = Infinity;
  nearly();
}
function nearly() {
  clearTimeout(listen.chased);
  listen.chased = setTimeout(() => { listen.chasing = false; offerHere(); }, 700);
}
function pageMoved() {
  const far = Math.abs(($('listen-body').scrollTop || 0) - listen.goal);
  if (listen.chasing && far < listen.near + 60) { listen.near = Math.min(listen.near, far); nearly(); }
  else { listen.chasing = false; listen.scrolledAt = Date.now(); }
  offerHere();
}

function paintListen(state) {
  const node = listen.nodes[state.index], was = node ? spotOf(node).top : 0;
  listen.index = state.index;
  paintHeard(state.index);
  for (const other of listen.nodes) if (other && other.getAttribute('aria-current')) other.removeAttribute('aria-current');
  if (!node) return;
  node.setAttribute('aria-current', 'true');
  // A reader who scrolled off to look at something is left there for a while; a driver never is.
  // Words that were not there a moment ago are shown at their place, and not on the way to it. In others the sentence that
  // was read until now is set smaller again, and this one, which is under it, sets out from where it was seen to be.
  if (driving() || Date.now() - listen.scrolledAt >= LEFT_ALONE) {
    centerOn(node, listen.placed ? {slip: Math.round(spotOf(node).top - was)} : {soft: false});
  }
  listen.placed = true;
  offerHere();
}

/* A long paper is a couple of thousand sentences. They are built in one fragment and share a
   single listener, rather than carrying a closure each. */
/* Everything one paper put on the screen, but not the way back to the voice: that belongs to the
   screen itself, and a screen that threw it away would never offer it again. */
function clearTranscript() {
  const body = $('listen-body'), here = $('listen-here');
  for (const node of [...body.children]) if (node !== here) node.remove();
  listen.away = false; listen.placed = false;
  listen.goal = 0; chase();                // a page with nothing on it goes to its top by itself: no hand did that
  if (here) here.hidden = true;
  return body;
}

function renderTranscript(list) {
  const body = clearTranscript();
  const here = $('listen-here');
  listen.nodes = [];
  listen.saidTo = 0;
  const batch = document.createDocumentFragment();
  let section = null;
  list.forEach((unit, index) => {
    if (unit.section && unit.section !== section) {
      section = unit.section;
      el('button', {type: 'button', class: 'sec', 'data-at': String(index), text: section}, batch);
    }
    const node = el('button', {type: 'button', class: `sent${unit.kind === 'caption' ? ' caption' : ''}`,
                               'data-at': String(index), text: unit.text}, batch);
    listen.nodes[index] = node;
  });
  if (here) { here.hidden = true; body.insertBefore(batch, here); }   // last, so it sticks to the bottom
  else body.appendChild(batch);
}

/* What has already been heard is set back a little, so how far through a paper the voice is can
   be seen rather than counted. Only the sentences between where it was and where it is now are
   touched: a paper is thousands of lines and this runs on every one of them. */
function paintHeard(index) {
  const nodes = listen.nodes, was = listen.saidTo || 0;
  if (index > was) for (let i = was; i < index && i < nodes.length; i++) nodes[i]?.classList.add('past');
  else if (index < was) for (let i = index; i < was && i < nodes.length; i++) nodes[i]?.classList.remove('past');
  listen.saidTo = index;
}

/* A reader who scrolled back to look at something has lost the voice. The way back is offered
   only while it is somewhere they are not looking. */
function offerHere() {
  const button = $('listen-here'), body = $('listen-body');
  if (!button) return;
  const node = listen.nodes[listen.index];
  if (!node || $('listen').hidden || !body.clientHeight) { listen.away = false; button.hidden = true; return; }
  const {top, tall, seen} = spotOf(node), at = body.scrollTop || 0;
  // Nobody is looking away while the page is on its way there, nor when the settings leave no room for a line of it.
  if (seen >= 40) listen.away = !listen.chasing && Math.min(top + tall, at + seen) - Math.max(top, at) < Math.min(tall, 20);
  button.hidden = !listen.away || seen < 40;
}

/* ---- the bar under the transcript, when it is another height ----
   It grows with its settings, in driving mode and with what it has to say. What stands over it is told how high it is, and
   the sentence being read is brought back to where it can be read, unless the reader was looking at something else. */
function barMoved(bring = !listen.away && (driving() || Date.now() - listen.scrolledAt >= LEFT_ALONE)) {
  const high = $('listen-bar').offsetHeight || 0;
  $('listen').style.setProperty('--bar', `${high}px`);
  $('listen').style.setProperty('--seen', `${Math.max(0, ($('listen-body').clientHeight || 0) - high)}px`);
  markRows();
  const node = listen.nodes[listen.index];
  if (bring && node) centerOn(node, {soft: false}); else offerHere();
}
/* The settings are longer than what a small phone has left for them, and it draws no bar beside what can be scrolled. */
function markRows() {
  const rows = $('listen-rows'), bar = $('listen-bar'), at = rows.scrollTop || 0;
  bar.classList.toggle('rows-gone-by', at > 4);
  bar.classList.toggle('rows-go-on', at + (rows.clientHeight || 0) < (rows.scrollHeight || 0) - 4);
}
/* What is chosen stands where it is, and is not seen on its way there: the rows have only now come up, or are another size. */
function rowsAsTheyAre() {
  for (const track of $('listen-rows').querySelectorAll('.seg')) {
    track.classList.add('still');
    slide(track);
    void track.offsetWidth;
    track.classList.remove('still');
  }
}
/* From their beginning, whatever was done with them the last time. What is not on the screen can be neither scrolled nor
   measured, so this is after they are. */
function openRows() {
  $('listen-rows').scrollTop = 0;
  rowsAsTheyAre();
}
function showBar() {
  $('listen-bar').hidden = false;
  openRows();
  barMoved();
}
/* Until there is something to read. Nothing stands over the transcript then, however high it was for the last paper. */
function hideBar() {
  $('listen-bar').hidden = true;
  barMoved(false);
}

/* ---- the voices this phone has ----
   iOS ships one plain voice per language and downloads the good ones only when somebody goes to
   Settings and asks for them, so no two phones have the same list and most of it is invisible.
   The menu shows the paper's own language whole, every other language the phone can speak under
   its own name, says which voices are the good ones, and ends with where to get more. Choosing
   one speaks a line in it, because nobody can tell a voice from its name. */
const TIER_NAME = Object.fromEntries(TIERS);
const shortVoice = name => String(name || '').replace(/\s*\((?:enhanced|premium|고품질|프리미엄)\)/i, '').trim() || '목소리';
const voiceLabel = voice => {
  const tier = voiceTier(voice);
  return tier === 'plain' || tier === 'novelty' ? shortVoice(voice.name) : `${shortVoice(voice.name)} · ${t(TIER_NAME[tier])}`;
};
/* A language by its name on this screen: play.js has the Korean ones, and a phone knows them in English by itself. */
function langOnScreen({lang, name}) {
  if (using() !== 'en') return name;
  try { return new Intl.DisplayNames('en', {type: 'language'}).of(lang) || name; } catch (_) { return name; }
}

function paintVoice(lang) {
  const now = $('listen-voice-now');
  if (!now) return;
  const saved = localStorage.getItem(KEYS.voice + lang) || '';
  const chosen = listen.voices.find(v => v.voiceURI === saved);
  const auto = chosen ? null : pickVoice(listen.voices, lang, '');
  now.textContent = chosen ? shortVoice(chosen.name) : auto ? `${t('자동')} · ${shortVoice(auto.name)}` : t('자동');
  paintVoicePicker();
}

function paintVoicePicker() {
  const mac = listen.saying === 'mac';
  $('listen-voice').hidden = $('listen-voice-row').hidden = mac;
  const badge = $('listen-source');
  if (!badge) return;
  if (!listen.player) { badge.hidden = true; return; }
  badge.hidden = false;
  badge.classList.toggle('mac', mac);
  badge.textContent = mac ? t('맥 음성') : listen.saying === 'tr' ? t('번역') : t('폰 음성');
}

function openVoiceMenu() {
  const lang = paperLanguage(listen.list);
  const groups = voiceMenu(listen.voices, lang);
  const saved = localStorage.getItem(KEYS.voice + lang) || '';
  const items = [{id: '', label: '자동 (가장 좋은 목소리)', icon: ICON.voice, run: () => chooseVoice('', lang)}];
  for (const group of groups) {
    items.push({sep: true}, {head: `${langOnScreen(group)} · ${group.voices.length}`});
    for (const voice of group.voices) {
      items.push({id: voice.voiceURI, label: voiceLabel(voice), run: () => chooseVoice(voice.voiceURI, lang)});
    }
  }
  items.push({sep: true},
    {label: '목소리 더 받기', icon: ICON.down, run: () => toast('설정 → 손쉬운 사용 → 콘텐츠 말하기 → 음성')});
  floatMenu($('listen-voice'), items, {chosen: saved});
}

function chooseVoice(uri, lang) {
  if (uri) localStorage.setItem(KEYS.voice + lang, uri);
  else localStorage.removeItem(KEYS.voice + lang);
  const voice = listen.voices.find(v => v.voiceURI === uri) || pickVoice(listen.voices, lang, '');
  if (listen.player) listen.player.setVoice(voice ? voice.voiceURI : '', voice ? voice.lang : lang);
  paintVoice(lang);
  // Playing, the sentence starts again in the new voice and that is the demonstration. Stopped,
  // the voice says a line of its own rather than leaving the reader to imagine it.
  const playing = listen.player && listen.player.state().status === 'playing';
  if (!playing) sayVoice(voice, lang);
}

function sayVoice(voice, lang) {
  const engine = speechEngine(window);
  if (!engine.available()) return;
  try { engine.cancel(); } catch (_) {}
  engine.speak({text: sampleFor((voice && voice.lang) || lang), lang: (voice && voice.lang) || lang,
                voiceURI: voice ? voice.voiceURI : '', rate: readRate(), volume: readVolume()});
}

/* How loud and how fast, as the reader last left them. The loudest a page may ask for is the
   phone's own volume: there is no way to push a voice past it from in here, which is why the
   slider says so when it is already at the top. */
const readRate = () => Number(localStorage.getItem(KEYS.rate)) || 1;
export const readVolume = () => {
  // Nothing stored is as loud as the phone goes, not silence: Number(null) is 0, and a 0 here
  // would have handed the player a voice nobody could hear.
  const held = localStorage.getItem(KEYS.vol), n = Number(held);
  return held !== null && Number.isFinite(n) && n >= 0.1 && n <= 1 ? n : 1;
};
function setVolume(value) {
  const volume = Math.min(1, Math.max(0.1, Math.round(value * 20) / 20));
  localStorage.setItem(KEYS.vol, String(volume));
  if (listen.player) listen.player.setVolume(volume);
  paintVolume();
  return volume;
}
function paintVolume() {
  const slider = $('listen-vol'), said = $('listen-vol-now');
  const volume = readVolume();
  if (slider) slider.value = String(Math.round(volume * 100));
  if (said) said.textContent = volume >= 1 ? t('최대') : `${Math.round(volume * 100)}%`;
}

/* ---- driving ----
   The phone is in a cradle and is looked at for a second at a time, if at all. So: the sentence
   being read is as big as the screen will take and stays in the middle of it, the buttons that
   matter are thumb-sized, a tap anywhere on the page stops and starts the voice rather than
   jumping to a sentence, and the end of a paper is the start of the next one instead of silence
   at seventy miles an hour. */
export const driving = () => localStorage.getItem(KEYS.drive) === '1';
export const chaining = () => localStorage.getItem(KEYS.chain) === '1';

const nowPlaying = () => !!listen.player && (havingAgain() ? listen.readOn : listen.player.state().status === 'playing');
/* The one button that does both. A voice that is just being had again is told what is wanted of it when it is here. */
function playOrPause() {
  if (!listen.player) return;
  if (havingAgain()) toRead(!listen.readOn); else listen.player.toggle();
}
function toRead(on) {
  listen.readOn = on;
  if (!on) listen.player.pause();       // a sentence may have been tapped while the replacement was on its way
  paintReading(listen.player.state());
}

/* Time-based jump across sentences (used for 15s skip in driving mode & car seek buttons).
   Uses exact baked mark timestamps when available, or spoken-duration estimates otherwise,
   and clamps inside [0, list.length - 1] so +15s never fires `done` prematurely. */
export function skipTargetBy(list, index, seconds, {rate = 1, marks = null} = {}) {
  const n = Array.isArray(list) ? list.length : 0;
  if (!n) return 0;
  const cur = Math.max(0, Math.min(n - 1, Math.round(Number(index) || 0)));
  const delta = Number(seconds) || 0;
  if (!delta) return cur;
  const r = Math.max(0.5, Number(rate) || 1);
  if (Array.isArray(marks) && marks.length === n && Number.isFinite(Number(marks[cur]?.at))) {
    const startAt = Number(marks[cur].at);
    const targetAt = startAt + delta * r;
    if (delta > 0) {
      let best = Math.min(n - 1, cur + 1);
      for (let i = cur + 1; i < n; i++) {
        best = i;
        if (Number(marks[i]?.at) >= targetAt) break;
      }
      return best;
    }
    let best = Math.max(0, cur - 1);
    for (let i = cur - 1; i >= 0; i--) {
      best = i;
      if (Number(marks[i]?.at) <= targetAt) break;
    }
    return best;
  }
  const budget = Math.abs(delta);
  const step = delta > 0 ? 1 : -1;
  let spent = 0, at = cur;
  while (at + step >= 0 && at + step < n) {
    at += step;
    const text = String(list[at]?.text || '');
    spent += Math.max(1.2, text.length / (15 * r));
    if (spent >= budget) break;
  }
  return at;
}

function jumpListenTo(target) {
  if (!listen.player || !listen.list.length) return;
  const clamped = Math.max(0, Math.min(listen.list.length - 1, target));
  const playing = listen.player.state().status === 'playing';
  if (playing) listen.player.play(clamped); else listen.player.seek(clamped);
}

function skipBy(seconds) {
  if (!listen.player || !listen.list.length) return;
  const st = listen.player.state();
  const marks = listen.saying === 'mac' ? listen.bakedMarks : null;
  const target = skipTargetBy(listen.list, st.index, seconds, {rate: st.rate || readRate(), marks});
  jumpListenTo(target);
}

function skipSection(dir) {
  if (!listen.player || !listen.list.length) return;
  const cur = listen.player.state().index;
  const secs = sectionsOf(listen.list);
  if (dir > 0) {
    const next = secs.find(s => s.index > cur);
    if (next) { jumpListenTo(next.index); return; }
  } else {
    const prev = [...secs].reverse().find(s => s.index < cur);
    if (prev) { jumpListenTo(prev.index); return; }
  }
  skipBy(dir > 0 ? 15 : -15);
}

let flashTimer = null;
function flashDrive(playing) {
  const hud = $('listen-flash');
  const playBtn = $('listen-play');
  if (playBtn) {
    playBtn.classList.add('pulse');
    setTimeout(() => playBtn.classList.remove('pulse'), 180);
  }
  if (!hud) return;
  hud.innerHTML = playing
    ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5l11 7-11 7z"/></svg>'
    : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5h3v14H8zM13 5h3v14h-3z"/></svg>';
  hud.hidden = false;
  hud.classList.add('on');
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => {
    hud.classList.remove('on');
    setTimeout(() => { if (!hud.classList.contains('on')) hud.hidden = true; }, 190);
  }, 420);
}

function paintDrivingControls() {
  const on = driving();
  const prev = $('listen-prev'), next = $('listen-next');
  if (prev) prev.setAttribute('aria-label', t(on ? '15초 뒤로' : '이전 문장'));
  if (next) next.setAttribute('aria-label', t(on ? '15초 앞으로' : '다음 문장'));
  const nextPaper = nextAfter(render.rows || [], listen.item?.key);
  const skipBtn = $('listen-skip-paper');
  if (skipBtn) {
    const show = on && chaining();
    skipBtn.hidden = !show;
    if (show) skipBtn.disabled = !nextPaper;
  }
  const upnext = $('listen-upnext');
  if (upnext) {
    if (on && chaining() && nextPaper) {
      upnext.textContent = T('다음 논문: {0}', displayTitleOf(nextPaper) || t('(제목 없음)'));
      upnext.hidden = false;
    } else {
      upnext.hidden = true;
    }
  }
}

function stepListenRate(delta) {
  if (!listen.player) return;
  const cur = readRate();
  let idx = RATES.findIndex(r => Math.abs(r - cur) < 0.01);
  if (idx < 0) idx = RATES.indexOf(1);
  const nextIdx = Math.max(0, Math.min(RATES.length - 1, idx + delta));
  const rate = RATES[nextIdx];
  listen.player.setRate(rate);
  localStorage.setItem(KEYS.rate, String(rate));
  buildRates(rate);
  toast(T('재생 속도 {0}×', rate));
}

async function saveSentenceNote(unit) {
  if (!listen.item || !unit) { toast('저장할 문장이 없습니다'); return; }
  const text = clean(unit.text || '');
  if (!text) { toast('저장할 문장이 없습니다'); return; }
  const line = unit.page ? `“${text}” (p. ${unit.page})` : `“${text}”`;
  haptic(10);
  try {
    const saved = await addNote(listen.item, line);
    if (saved) toast('현재 문장을 메모에 저장했습니다');
  } catch (err) {
    toast(err && err.message ? err.message : '메모를 저장하지 못했습니다');
  }
}

function skipToNextPaper() {
  // One that is on its way is let come, and one whose words cannot be had is gone on from.
  if (!listen.item || (listen.chaining && !listen.chaining.clock)) return false;
  saveListenPlace();
  return goOn();
}

function setDriving(on) {
  localStorage.setItem(KEYS.drive, on ? '1' : '0');
  $('listen').classList.toggle('driving', !!on);
  const button = $('listen-drive');
  if (button) button.setAttribute('aria-pressed', String(!!on));
  if (on && !chaining()) localStorage.setItem(KEYS.chain, '1');
  buildChain();
  paintDrivingControls();
  // Turning driving off does not take the lock screen away from a paper that is still being read.
  carControls(on || nowPlaying());
  toast(on ? '운전 모드 · 화면 아무 데나 눌러 멈춤, 끝나면 다음 논문' : t('운전 모드를 껐습니다'));
  rowsAsTheyAre();
  barMoved(true);
}

/* The next paper in the library as it is on screen, so "what comes next" is what the reader can
   see coming, not an order only the app knows. */
export function nextAfter(rows, key) {
  const at = (rows || []).findIndex(row => row && row.key === key);
  return at >= 0 ? (rows[at + 1] || null) : null;
}

/* Most of the way through a paper, the next one is quietly fetched and kept, so that the moment it
   is wanted there is nothing to wait for: a drive goes through tunnels, and the end of a paper is
   the worst time to find out there is no signal. */
const AHEAD_AT = 0.6;
let bare = new Set();        // the papers ahead that were found to have nothing to read
async function readAhead(state) {
  if (!chaining() || !listen.item || listen.ahead === listen.item.key) return;
  if (!(state.total > 1 && state.index / (state.total - 1) >= AHEAD_AT)) return;
  listen.ahead = listen.item.key;
  const none = bare = new Set();
  for (let next = nextAfter(render.rows || [], listen.item.key); next && none.size < PASS - 1; next = nextAfter(render.rows || [], next.key)) {
    // Nothing to say about it: it is only a head start. On the road one with nothing to read is no place to stop, so it is one more.
    try { await bodyToRead(next); return; } catch (error) { if (!error.none || !driving() || paperHasBaked(next)) return; }
    none.add(next.key);
  }
}

/* ---- on to the next paper ----
   At the end of one, or at a press. `listen.chaining` is the way there: which paper (`key`), how many with nothing to read
   were `passed` on it, and how often its words have been `asked` for since they could not be had. It lasts until that paper is
   read, whoever has opened it in the end, and is over when the screen is closed, another paper is put on by hand, or it is time to
   sleep. Behind a wheel nobody can see to one with nothing to read, so it is passed over, but not without end (PASS). */
const PASS = 10;
function endWay() {
  if (listen.chaining) clearTimeout(listen.chaining.clock);
  listen.chaining = null;
}
function goOn(passed = 0) {
  let next = nextAfter(render.rows || [], listen.item.key);
  for (; next && driving() && bare.has(next.key); passed++) next = nextAfter(render.rows || [], next.key);
  endWay();
  if (!next) {
    toast(passed ? T('읽을 본문이 없는 논문 {0}편을 건너뛰고 목록이 끝났습니다', passed) : t('목록의 마지막 논문까지 다 읽었습니다'));
    return false;
  }
  listen.sleepSection = '';
  const way = listen.chaining = {key: next.key, passed, asked: 0, clock: null};
  if (!passed) toast(T('다음 논문 · {0}', displayTitleOf(next) || '제목 없음'), {brief: true});
  openListen(next).catch(() => { if (listen.chaining === way) endWay(); });
  return true;
}
function playOn() {
  if (listen.sleepFor === 'section') { asleep(t('구간이 끝나 멈췄습니다')); return false; }
  // Not while the PDF of this paper is open over it: that is reading, not a drive, and the page
  // left on screen would no longer be the paper being read.
  if (listen.chaining || !chaining() || !listen.item || $('listen').hidden || !$('paper').hidden) return false;
  return goOn();
}
/* The paper gone on to is here: it is read. */
function arrived() {
  const way = listen.chaining;
  if (!way) return;
  endWay();
  if (way.passed) toast(T('읽을 본문이 없는 논문 {0}편을 건너뛰었습니다', way.passed));
  if (listen.sleepFor === 'section') listen.sleepSection = partRead();
  announce(displayTitleOf(listen.item) || '제목 없음', way.passed);
  listen.player.play();
}
/* There is nothing in it to read. Whether that is a paper like any other on the road, which is gone past. */
function goneBy(way) {
  if (!driving()) { endWay(); return false; }
  if (way.passed + 1 < PASS) return goOn(way.passed + 1);
  toast(T('읽을 본문이 없는 논문이 {0}편 이어져 멈췄습니다', PASS));
  endWay();
  return false;
}
/* Its words cannot be had for the moment, which is another thing. They are asked for behind what the screen says of it, less and
   less often, and it is read as soon as they are here. On the road the screen stays on for that: a phone asleep asks nothing. */
function askForWords(way) {
  const item = listen.item;
  clearTimeout(way.clock);
  holdScreen(driving() && way.asked < ASK_AGAIN.length);
  way.clock = setTimeout(async () => {
    askForWords(way);
    const known = await bodyToRead(item, {afresh: true}).then(() => true, error => !!error.none);
    if (known && listen.chaining === way) openListen(item).catch(() => {});
  }, ASK_AGAIN[Math.min(way.asked++, ASK_AGAIN.length - 1)] * 1000);
}

/* Driving, the screen is not where you find out what started playing: the paper says its own name
   before its first sentence, once, and the sentence goes back to being itself afterwards. */
function announce(title, passed = 0) {
  const at = listen.player.state().index, unit = listen.list[at];
  if (!unit) return;
  const was = unit.lead || '', by = passed ? `${T('읽을 본문이 없는 논문 {0}편을 건너뛰었습니다', passed)}. ` : '';
  unit.lead = was ? `${by}다음 논문. ${title}. ${was}` : `${by}다음 논문. ${title}`;
  listen.leadAt = at;
  listen.undoLead = () => { unit.lead = was; listen.undoLead = null; };
}

/* The car's own controls: the steering wheel, the dashboard and the lock screen all talk to a web
   page through mediaSession, and iOS only offers them while the page is making a sound — so a
   silent loop plays under the voice to hold the session open. Everything here is asked for
   politely: a phone without any of it loses nothing but the buttons. */
function silentLoop() {
  if (listen.hum) return listen.hum;
  const audio = document.createElement('audio');
  if (typeof audio.play !== 'function' || typeof Blob !== 'function' || !URL.createObjectURL) return null;
  const rate = 8000, samples = rate / 2;
  const bytes = new Uint8Array(44 + samples);
  const view = new DataView(bytes.buffer);
  const ascii = (at, text) => { for (let i = 0; i < text.length; i++) bytes[at + i] = text.charCodeAt(i); };
  ascii(0, 'RIFF'); view.setUint32(4, 36 + samples, true); ascii(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate, true); view.setUint16(32, 1, true); view.setUint16(34, 8, true);
  ascii(36, 'data'); view.setUint32(40, samples, true);
  bytes.fill(128, 44);                       // 8-bit silence is the middle of the range, not zero
  try { audio.src = URL.createObjectURL(new Blob([bytes], {type: 'audio/wav'})); } catch (_) { return null; }
  audio.loop = true; audio.volume = 0.01;
  listen.hum = audio;
  return audio;
}
function carControls(on) {
  const session = navigator.mediaSession;
  // Only run the silent WAV loop when speechSynthesis needs an audio session; a baked <audio>
  // file holds its own session on iOS and a competing <audio> element can interrupt it.
  const needHum = on && listen.saying !== 'mac';
  const hum = needHum ? silentLoop() : listen.hum;
  // Left before it had begun to sound, it says that it was interrupted: that is what was asked for.
  if (hum && (needHum || !hum.paused)) {
    try { const begun = needHum ? hum.play() : hum.pause(); if (begun && begun.catch) begun.catch(() => {}); } catch (_) {}
  }
  if (!on) carNowPlaying(null);
  if (!session || typeof session.setActionHandler !== 'function') return;
  const act = (on, fn) => () => { if (listen.player) { if (havingAgain()) toRead(on); else fn(listen.player); } };
  const handlers = on ? {play: act(true, p => p.play()), pause: act(false, p => p.pause()),
                         previoustrack: () => skipSection(-1), nexttrack: () => skipSection(1),
                         seekbackward: () => skipBy(-15), seekforward: () => skipBy(15)}
                      : {play: null, pause: null, previoustrack: null, nexttrack: null,
                         seekbackward: null, seekforward: null};
  for (const [name, handler] of Object.entries(handlers)) {
    try { session.setActionHandler(name, handler); } catch (_) {}
  }
}
/* The paper being read, or none: one that has been left is not still paused there under its name. */
function carNowPlaying(item, playing = false) {
  const session = navigator.mediaSession;
  if (!session) return;
  try {
    // Named once per paper and per stop or start, not once per sentence.
    const said = `${item ? item.key : ''}:${playing}`;
    if (listen.toldCar !== said) {
      session.metadata = item && typeof MediaMetadata === 'function'
        ? new MediaMetadata({title: displayTitleOf(item) || '논문', artist: authorsOf(item) || '논문', album: venueOf(item) || ''}) : null;
      listen.toldCar = said;
    }
    /* Whether it is being read is said every time. Safari writes that there by itself whenever a sound is started or told
       to stop, even one that had stopped already, and goes by the last of them. */
    session.playbackState = !item ? 'none' : playing ? 'playing' : 'paused';
  } catch (_) {}
}

/* The reader panel in Zotero can save a whole-paper translation as a child note. If this paper has
   one, it can be heard in place of the original: the same player, the same sections, the same
   everything — the words are just in the reader's own language. Asked for once per paper and then
   kept, because it is one more request over a phone's signal. */
const TRANSLATIONS = new Map();      // a paper → {notes: the newest first, all: Zotero itself was asked}
/* A translation note: `target` is the language its title says it is in — "(KO)", or the Mac's "(EN-US)" — and `lang` the one
   it is in, which for Korean and English its letters tell: a phone before this could save Korean as "(EN)". */
function translationNote(key, html) {
  const said = noteTarget(html).split('-')[0], target = /^(ko|en|ja|zh|de|fr|es)$/.test(said) ? said : '';
  const words = languageOf(parseNotePairs(html).pairs.map(pair => pair.translation).join(' '));
  return {key, html, target, lang: /^(ko|en)?$/.test(target) ? words || target : target};
}
// The most recent one comes first: a paper translated twice is a paper translated better.
const translationsIn = rows => rows
  .filter(row => row.data && row.data.itemType === 'note' && isTranslation(row.data.note))
  .sort((a, b) => String(b.data.dateModified || '').localeCompare(String(a.data.dateModified || '')))
  .map(row => translationNote(row.key, row.data.note));
/* The one in this language: to be shown it is enough that it is, and to be added to (`own`) it has to say so as well. To be
   heard no language is asked for, and it is the newest that is not in the paper's own. */
function translationFrom(item, lang, own) {
  const {notes} = TRANSLATIONS.get(item.key);
  if (!lang) return notes.find(note => note.lang !== languageOf(displayTitleOf(item))) || notes[0] || null;
  const its = notes.filter(note => (own ? note.target === lang && !(lang === 'en' && note.lang === 'ko') : (note.lang || lang) === lang));
  return its.find(note => note.target === lang) || its[0] || null;
}
/* Out of this phone's own copy, or from Zotero if it was made since the last sync; null when there is
   none. With nobody to ask it fails rather than say so: "no signal" kept as "none" hid the translation
   until the app was next started, and had a second note saved beside the first. */
async function askTranslation(item, lang = '', own = false) {
  if (!TRANSLATIONS.has(item.key)) {
    const held = translationsIn(await heldChildren(item.key, {marks: false}).catch(() => []));
    if (!TRANSLATIONS.has(item.key)) TRANSLATIONS.set(item.key, {notes: held, all: false});
  }
  const found = translationFrom(item, lang, own);
  if (found || TRANSLATIONS.get(item.key).all) return found;
  const told = translationsIn(await askChildren(item.key, patiently()));
  // One saved from this phone while the question was out is the newer.
  const ours = (TRANSLATIONS.get(item.key)?.notes || []).filter(note => note.ours);
  TRANSLATIONS.set(item.key, {notes: [...ours, ...told.filter(note => !ours.some(one => one.key === note.key))], all: true});
  return translationFrom(item, lang, own);
}
/* The one to save to, as Zotero has it now (`row`). Where the one known here is in the trash by now, or gone for good (`binned`),
   nobody would see what is put into it: then it is whatever other there is, or none. */
async function noteToAddTo(item, target) {
  for (let binned = false; ;) {
    const note = await inTime(askTranslation(item, target, true), GONE);
    if (!note) return {note, binned};
    const row = await freshChild(note.key).catch(error => { if (error.status !== 404) throw error; return null; });
    if (row && !row.data.deleted) return {note, row, binned};
    const {notes = [], all = false} = TRANSLATIONS.get(item.key) || {};
    TRANSLATIONS.set(item.key, {notes: notes.filter(one => one.key !== note.key), all});
    binned = true;
  }
}
/* What was saved from here, or has just been read from Zotero, is the newest there is of it. */
function nowTranslated(itemKey, key, html) {
  const {notes = [], all = false} = TRANSLATIONS.get(itemKey) || {};
  TRANSLATIONS.set(itemKey, {notes: [{...translationNote(key, html), ours: true}, ...notes.filter(note => note.key !== key)], all});
}
/* The same for something that has to know before it goes on, and so does not wait long. */
const translationFor = item => inTime(askTranslation(item)).catch(() => null);

/* The words of a paper whose voice did not wait for them. The phone's own voice reads them, so that is
   offered from here on, and so is the translation, as when they come at once. */
function wordsAfterAll(item, {text, instead = ''}) {
  if (listen.item !== item || listen.paper || !listen.baked || !listen.engine.available()) return;
  listen.paper = listen.original = readable(text, {title: displayTitleOf(item)});
  listen.instead = instead;
  listen.voices = listen.engine.voices();
  buildSaying();
  askTranslation(item).then(found => {
    if (!found || listen.item !== item || listen.translation) return;
    listen.translation = found;
    buildSaying();
  }).catch(() => {});
}

/* In place of the words: why they are not here, and what there is to do about it. */
function nothingToRead(error, pressed) {
  const way = listen.chaining, none = error.none && listen.sought !== 'there';
  listen.missing = wantOf(error);
  if (way && none && goneBy(way)) return;
  const card = el('section', {class: 'card'}, clearTranscript());
  el('h3', {text: error.slow ? t('본문을 가져오는 중…')
    : listen.missing === 'signal' ? t('본문을 가져오지 못했습니다') : t('읽을 본문이 없습니다')}, card);
  el('p', {class: 'muted small', text: error.message}, card);
  if (listen.sought === 'there') el('p', {class: 'muted small', text: '맥 음성은 있지만 아직 받지 못했습니다. 계속 다시 받아 봅니다.'}, card);
  if (way && !none) {
    el('p', {class: 'muted small', text: '받는 대로 이어서 읽습니다.'}, card);
    askForWords(way);
  } else holdScreen(false);
  onceMore(card, how => openListen(listen.item, how), error, pressed);
  // What came here by going on can be gone on from: the button for that is in the bar, and there is none without words.
  if (way && nextAfter(render.rows || [], listen.item.key)) {
    el('button', {class: 'secondary', type: 'button', text: '다음 논문'}, card.querySelector('.actions')).addEventListener('click', skipToNextPaper);
  }
  if (error.slow) return;
  if (listen.player) { listen.player.stop(); listen.player = null; }
  if (listen.baked) { listen.baked.release(); listen.baked = null; }
  listen.list = []; listen.nodes = [];
  hideBar();
  carControls(false);      // nor is anything read on the lock screen, where one gone on to is named already
}
/* True once the paper is there to be read. What it waits for may come when the screen has been closed or has
   gone on to another paper: then it is nobody's, and nothing is done with it. */
async function openListen(item, {pressed = null, afresh = false} = {}) {
  listenTo(item);
  const visit = listen.visit = {}, left = () => listen.visit !== visit;
  listen.instead = ''; listen.missing = '';
  listen.lookAt = null; listen.ownVoiceAsked = false;
  startSeeking();
  state.resumeDismissed = false;
  localStorage.setItem(KEYS.last, item.key);   // so the library can offer to carry on
  localStorage.setItem(KEYS.kind, 'listen');
  localStorage.setItem(KEYS.lastListen, item.key);
  localStorage.setItem(KEYS.lastListenAt, String(Date.now()));
  $('listen-title').textContent = displayTitleOf(item) || t('논문');
  const body = clearTranscript();
  listen.scrolledAt = 0;                   // whoever looked for something did so in what was there before
  hideBar();
  openSheet('listen', leftListen);
  el('p', {class: 'muted small', text: '본문을 가져오는 중…'}, body);

  // A voice kept on this phone does not wait on words that would have to be fetched: it has its own.
  const kept = wantsMac() && await voiceKept(item);
  const slow = patience(() => { if (!left()) nothingToRead(stillWaiting(), pressed); });
  const words = bodyToRead(item, {onPart: slow.heard, afresh});
  words.then(slow.stop, slow.stop);
  let said = await (kept ? inTime(words) : words).catch(() => null);
  if (left()) return false;
  const late = !said;
  if (late && wantsMac()) {
    // Even if Zotero Cloud hasn't indexed fulltext yet (and there's no abstract), a paper the Mac
    // already baked on Dropbox can still be played directly at its exact saved position.
    // One kept without its times has to send for them, and the words may well be here before they are.
    const voice = inTime(lookForBaked(item), GONE).catch(() => null);
    const bakedOnly = await Promise.race([voice, words.then(() => null, () => voice)]);
    if (left()) return false;
    if (bakedOnly) {
      const made = bakedEngine(bakedOnly, bakedOnly.marks);
      if (made.marks.length) {
        if (listen.baked) listen.baked.release();
        listen.baked = made;
        listen.paper = null; listen.original = null; listen.translation = null;
        listen.engine = speechEngine(window);
        listen.saying = 'mac';
        const start = standinStart(item.key, 0);
        listen.savedAt = start.savedAt; listen.savedPct = start.savedPct;
        listen.standin = true; listen.standinAt = 0;
        const rate = readRate();
        if (useBaked({resumeSaved: true})) {
          slow.stop(); listen.missing = ''; listen.sought = '';
          askAgainLater();
          words.then(came => wordsAfterAll(item, came)).catch(() => {});
          buildRates(rate); buildSizes(); buildScope(); buildChain(); paintVolume(); buildSections();
          $('listen').classList.toggle('driving', driving());
          $('listen-drive').setAttribute('aria-pressed', String(driving()));
          paintDrivingControls();
          carControls(driving());
          paintSleep();
          showBar();
          arrived();
          return true;
        }
      }
      made.release();
    }
  }
  // No voice that can be followed: the words were only late, and they are waited for after all.
  if (late) try { said = await words; } catch (error) {
    if (!left()) nothingToRead(error, pressed);
    return false;
  }
  if (left()) return false;
  const {text, onlyAbstract} = said;
  listen.instead = said.instead || ''; listen.missing = '';

  const paper = readable(text, {title: displayTitleOf(item)});
  listen.paper = paper;
  // Said when it is the phone's own voice that reads: the Mac's has the whole of the paper.
  const onlySo = () => {
    if (!onlyAbstract) return;
    if (said.offline) toast('신호가 없어 초록만 읽습니다');
    else toast('본문 색인이 없어 초록을 읽습니다');
  };
  if (late || !kept) onlySo();
  const engine = speechEngine(window);
  if (!engine.available()) {
    body.textContent = '';
    el('p', {class: 'muted small', text: '이 폰에서 음성을 쓸 수 없습니다.'}, body);
    endWay();
    return false;
  }

  listen.original = paper;
  /* A translation is one more choice on this screen, so the paper does not wait to hear whether there
     is one, unless that is what was being listened to. Heard of later, it is offered then. */
  const translation = wantsMac() ? null : await translationFor(item);
  if (left()) return false;
  listen.translation = translation;
  askTranslation(item).then(found => {
    if (!found || listen.item !== item || listen.translation) return;
    listen.translation = found;
    buildSaying();
  }).catch(() => {});
  // Whatever was playing from a file is let go of here, or the paper before it would read on
  // underneath this one: the PDF screen makes one of these too.
  if (listen.baked) { listen.baked.release(); listen.baked = null; }
  listen.bakedMarks = [];
  seekBaked({said: ''}).then(had => { if (!had && !left() && kept && !late) onlySo(); }).catch(() => {});
  listen.saying = listen.translation && localStorage.getItem(KEYS.said) === 'tr' ? 'tr' : 'raw';
  if (listen.saying === 'tr') listen.paper = fromNote(listen.translation.html, {title: displayTitleOf(item)});
  buildSaying();

  const withCaptions = reading();
  listen.list = readingUnits(listen.paper, unitsFor(withCaptions));
  renderTranscript(listen.list);

  const lang = paperLanguage(listen.list);
  listen.engine = engine;
  listen.voices = engine.voices();
  paintVoice(lang);
  const chosen = pickVoice(listen.voices, lang, localStorage.getItem(KEYS.voice + lang) || '');
  const rate = readRate();
  const start = standinStart(item.key, listen.list.length);
  listen.savedAt = start.savedAt;
  listen.savedPct = start.savedPct;
  listen.standin = (kept || cloudLinked()) && wantsMac() && listen.saying !== 'tr' && (!!start.savedBaked || start.savedPct > 0);
  listen.standinAt = start.at;

  if (listen.player) listen.player.stop();
  listen.player = createPlayer({engine, rate, volume: readVolume(),
    lang: chosen ? chosen.lang : lang, voiceURI: chosen ? chosen.voiceURI : '',
    onChange: event => paintReading(event.state, event.type)});
  listen.player.load(listen.list, {at: start.at});

  // The voices arrive late on iOS; refill the menu when they do.
  try {
    speechSynthesis.addEventListener('voiceschanged', () => {
      if (left()) return;
      listen.voices = engine.voices();
      paintVoice(lang);
      if (!localStorage.getItem(KEYS.voice + lang)) {
        const better = pickVoice(listen.voices, lang, '');
        if (better) listen.player.setVoice(better.voiceURI, better.lang);
      }
    }, {once: true});
  } catch (_) {}

  buildRates(rate);
  buildSizes();
  buildScope();
  buildChain();
  paintVolume();
  buildSections();
  // Driving is a mode the phone stays in: the cradle it was turned on in is the next drive too.
  $('listen').classList.toggle('driving', driving());
  $('listen-drive').setAttribute('aria-pressed', String(driving()));
  paintDrivingControls();
  paintVoicePicker();
  carControls(driving());
  paintSleep();
  showBar();
  paintReading(listen.player.state());
  arrived();
  return true;
}

/* The parts of a paper, so a reader who wants the Results can have them. */
function buildSections() {
  const select = $('listen-section');
  select.textContent = '';
  const found = sectionsOf(listen.list);
  const first = el('option', {value: '', text: found.length ? '처음부터' : t('구간 없음')}, select);
  first.selected = true;
  const ticks = $('listen-ticks');
  if (ticks) ticks.textContent = '';
  const strip = $('listen-sections');
  if (strip) {
    strip.textContent = '';
    strip.hidden = !found.length;
  }
  for (const {name, index} of found) {
    const short = name.length > 24 ? name.slice(0, 23) + '…' : name;
    const option = el('option', {value: String(index), text: short}, select);
    option.dataset.name = name;
    if (ticks) el('option', {value: String(index)}, ticks);
    if (strip) {
      const btn = el('button', {type: 'button', text: short}, strip);
      btn.dataset.name = name;
      btn.addEventListener('click', () => jumpListenTo(index));
    }
  }
  select.disabled = !found.length;
}

/* How big the words are while a paper is being read. A reader's own choice, kept for next time,
   and it moves the transcript and a paper's own text — not the chrome, which is not what anyone
   is reading. */
export const SIZES = [['0.88', '작게'], ['1', '보통'], ['1.15', '크게'], ['1.32', '더 크게']];
export const readSize = () => {
  const held = localStorage.getItem(KEYS.read) || '1';
  return SIZES.some(([value]) => value === held) ? held : '1';
};
function setReadSize(value) {
  localStorage.setItem(KEYS.read, value);
  if (document.documentElement) document.documentElement.style.setProperty('--read', value);
}
function buildSizes() {
  const track = $('listen-size');
  if (!track) return;
  track.textContent = '';
  el('span', {class: 'ind', 'aria-hidden': 'true'}, track);
  const now = readSize();
  for (const [value, label] of SIZES) {
    const button = el('button', {type: 'button', 'aria-pressed': String(value === now), text: label}, track);
    button.addEventListener('click', () => {
      const bring = !listen.away;
      setReadSize(value);
      for (const other of track.querySelectorAll('button')) other.setAttribute('aria-pressed', String(other === button));
      slide(track);
      barMoved(bring);          // every sentence over the one being read is another height as well
    });
  }
  requestAnimationFrame(() => slide(track));
}

function buildRates(current, track = $('listen-rate')) {
  track.textContent = '';
  el('span', {class: 'ind', 'aria-hidden': 'true'}, track);
  for (const rate of RATES) {
    const button = el('button', {type: 'button', 'aria-pressed': String(Math.abs(rate - current) < 0.01), text: `${rate}×`}, track);
    button.addEventListener('click', () => {
      if (listen.player) listen.player.setRate(rate);
      localStorage.setItem(KEYS.rate, String(rate));
      for (const other of track.querySelectorAll('button')) other.setAttribute('aria-pressed', String(other === button));
      slide(track);
    });
  }
  requestAnimationFrame(() => slide(track));
}

/* What happens when a paper ends: nothing, or the next one in the library. It is a choice rather
   than a setting because it is the difference between a phone in a pocket and a phone in a car. */
function buildChain() {
  const track = $('listen-chain');
  if (!track) return;
  track.textContent = '';
  el('span', {class: 'ind', 'aria-hidden': 'true'}, track);
  for (const [id, label] of [['one', '한 편만'], ['on', '이어서 계속']]) {
    const button = el('button', {type: 'button', 'aria-pressed': String((id === 'on') === chaining()), text: label}, track);
    button.addEventListener('click', () => {
      localStorage.setItem(KEYS.chain, id === 'on' ? '1' : '0');
      for (const other of track.querySelectorAll('button')) other.setAttribute('aria-pressed', String(other === button));
      slide(track);
      paintDrivingControls();
    });
  }
  requestAnimationFrame(() => slide(track));
}

/* ---------- the voice this Mac baked ----------
   Supertonic cannot run on a phone: the model is 383 MB and slower than real time there. It runs on
   the Mac, which leaves one m4b in a sync folder, and Dropbox is already connected here for the
   PDFs — so that file is reachable. Playing it is not a nicety: a real audio file keeps playing
   with the screen off and answers the car's buttons, and a web page's own speech does neither.

   The file is found by the name the baker gave it, kept on the phone once fetched, and played by an
   audio element. The sidecar beside it says where every sentence starts, so the list still follows
   along and a tap on a sentence still moves the voice. */
export const audioFolder = () => localStorage.getItem(AUDIO_KEY) || AUDIO_BASE;

/* The folder is read once, not once per paper: a phone on a slow signal should not spend a round
   trip finding out that a paper was never baked. */
let bakedList = null;
/* What the Mac knows and Zotero does not: the impact factor, the citation count and where the work
   was done. One file, read once, and the list shows it from then on. Absent is not an error — it
   means the plugin has not written it, and the rows simply carry what Zotero gave them. */
let facts = null;
let factsState = 'idle';   // 'idle' | 'loading' | 'ready' | 'missing' | 'auth' | 'offline' | 'error'
const cloudErrorState = err => {
  if (!err) return 'error';
  if (err.need || err.expired) return 'auth';
  if (noSignal(err)) return 'offline';
  return 'error';
};
const notHad = how => ['auth', 'offline', 'error'].includes(how);
let paintClouds = () => {};      // what the settings say of both, while they are open
let factsAsked = 0, factsHeard = 0;
async function loadFacts({refresh = false, quiet = false} = {}) {
  const cloud = activeCloud();
  if (!cloud) { factsState = 'idle'; return null; }
  if (facts && !refresh && !notHad(factsState)) { factsState = 'ready'; return facts; }
  if (!bakedList) bakedList = bakedIndex({dropbox: cloud, folder: audioFolder()});
  const from = bakedList, mine = ++factsAsked;
  const now = how => { factsState = how; restState(); paintClouds(); askAgainLater(); };
  // What was known stays when nobody could say whether it still is so.
  const failed = error => { if (from === bakedList && mine === factsAsked && mine > factsHeard) now(cloudErrorState(error)); };
  const slow = patience(() => failed({offline: true}));
  if (!quiet) { factsState = 'loading'; restState(); }
  try {
    const had = await libraryFacts({folder: audioFolder(), dropbox: cloud, index: from, refresh});
    if (!had && from.error) throw from.error;
    if (from !== bakedList || mine < factsHeard) return facts;       // it is another folder's by now, or older than what is here
    facts = had; factsHeard = factsAsked;
    now(had ? 'ready' : 'missing');
    if (had) render({keep: true});
  } catch (error) { failed(error); } finally { slow.stop(); }
  return facts;
}

/* What could not be had of the Mac's folder is asked for again by itself: the list of its voices, what it knows of the papers,
   and the voice of the paper that is open. After a pause, and each is longer than the one before (ASK_AGAIN, in seconds); at
   once when there may be a signal again. An app that is put away asks nothing. */
const ASK_AGAIN = [5, 15, 45, 120, 300];
let asksAgain = 0, againClock = null, lastAskedAgain = 0;
const soughtStill = () => !!(listen.sought && !listen.baked && !listen.looking && openedNow());
// Called after every answer: with nothing lacking any more, the next pause is the first again.
function askAgainLater() {
  if (!notHad(bakedState) && !notHad(factsState) && !soughtStill()) { clearTimeout(againClock); againClock = null; asksAgain = 0; }
  else if (!againClock) {
    againClock = setTimeout(() => {
      againClock = null;
      lastAskedAgain = 0;              // even the shortest scheduled pause is long enough
      askAgain();
    }, ASK_AGAIN[Math.min(asksAgain++, ASK_AGAIN.length - 1)] * 1000);
    if (againClock && typeof againClock.unref === 'function') againClock.unref();
  }
}
async function askAgain() {
  if (!cloudLinked() || document.visibilityState === 'hidden' || navigator.onLine === false) return;
  if (!notHad(bakedState) && !notHad(factsState) && !soughtStill()) return;
  // Coming online and returning to the foreground often come together. Keep the original clock.
  if (Date.now() - lastAskedAgain < ASK_AGAIN[0] * 1000) return askAgainLater();
  lastAskedAgain = Date.now();
  clearTimeout(againClock); againClock = null;
  if (notHad(bakedState)) await loadBaked({quiet: true}).catch(() => {});
  if (notHad(factsState)) loadFacts({quiet: true}).catch(() => {});
  if (soughtStill()) seekBaked().catch(() => {});
}
export const factsFor = key => (facts && facts.papers && facts.papers[key]) || null;

/* Pure status formatter for Dropbox / Google Drive folder health probes (used in Settings). */
export function probeSummary(res, {kind = 'pdf'} = {}) {
  if (!res || res.state === 'checking') return {dot: '', text: t('확인 중…')};
  if (res.state === 'unlinked') return {dot: 'off', text: t('안 됨')};
  if (res.state === 'auth') return {dot: 'off', text: t('인증 만료 · 다시 연결')};
  if (res.state === 'scope') return {dot: 'off', text: t('권한 부족 (metadata.read)')};
  if (res.state === 'offline') return {dot: '', text: t('오프라인 · 확인 보류')};
  if (res.state === 'missing') return {dot: 'off', text: t('폴더 없음 · 경로 확인')};
  if (res.state === 'empty') return {dot: 'warn', text: t('비어 있음')};
  if (res.state === 'ok') {
    const plus = res.hasMore ? '+' : '';
    if (kind === 'audio') {
      if (res.audio > 0) return {dot: 'on', text: T('정상 · 음성 {0}편', `${res.audio}${plus}`)};
      return {dot: 'warn', text: t('폴더 있음 · 음성 없음')};
    }
    if (res.pdfs > 0) return {dot: 'on', text: T('정상 · PDF {0}개', `${res.pdfs}${plus}`)};
    if (res.folders > 0) return {dot: 'on', text: T('정상 · 하위 폴더 {0}개', `${res.folders}${plus}`)};
    return {dot: 'on', text: T('정상 · 항목 {0}개', `${res.items || 0}${plus}`)};
  }
  return {dot: 'off', text: res.status ? T('목록 오류 ({0})', res.status) : t('목록 오류')};
}

/* Which papers the Mac has a voice for, so the library can say so before one is opened. The same
   listing the facts came from, so this costs no request of its own, and it is taken again whenever
   the library is refreshed — the Mac bakes all day and a paper finished at noon should not have to
   wait for the app to be restarted. */
let bakedNames = null;
let bakedState = 'idle';   // 'idle' | 'loading' | 'ready' | 'auth' | 'offline' | 'error'
const firstLook = () => cloudLinked() && bakedState === 'loading' && !bakedNames;     // and nothing is known until it is over
const bakedKeys = (() => {
  try {
    const held = JSON.parse(localStorage.getItem(KEYS.bakedKeys) || '[]');
    return new Set(Array.isArray(held) ? held.filter(k => typeof k === 'string') : []);
  } catch (_) { return new Set(); }
})();
function rememberBakedKey(key) {
  if (!key || bakedKeys.has(key)) return;
  bakedKeys.add(key);
  try { localStorage.setItem(KEYS.bakedKeys, JSON.stringify([...bakedKeys].slice(-1000))); } catch (_) {}
}
/* `bakedNames` is what is known, and `bakedState` how it went when it was asked for last. Asked for again and not had, what
   is known stays: taken for an empty list, it made every paper one the Mac had never read. `quiet`: nobody is waiting for it. */
async function loadBaked({refresh = false, quiet = false} = {}) {
  const cloud = activeCloud();
  if (!cloud) { bakedState = 'idle'; paintBakedBtn(); restState(); return null; }
  if (!bakedList) bakedList = bakedIndex({dropbox: cloud, folder: audioFolder()});
  const asked = bakedList, was = bakedNames ? bakedNames.size : -1;
  const now = how => { bakedState = how; paintBakedBtn(); restState(); paintClouds(); askAgainLater(); };
  if (!bakedNames && !quiet) {
    now('loading');
    if (state.bakedOnly) render({keep: true});
  }
  const list = await asked.names({refresh});
  if (asked !== bakedList) return bakedNames;       // it is another folder's by now
  if (asked.error) now(cloudErrorState(asked.error));
  else {
    bakedNames = new Set(list.filter(entry => /\.m4b$/i.test(entry.name)).map(entry => String(entry.name).normalize('NFC')));
    now('ready');
  }
  if (state.bakedOnly || (bakedNames && bakedNames.size !== was)) render({keep: true});
  return bakedNames;
}
/* Is this paper one of them? The name is worked out exactly as the baker worked it out, copies
   included, which is the same arithmetic that finds the file to play. Item-key matching is checked
   too so a paper baked under an earlier title still surfaces. */
export const bakedCount = () => (bakedNames ? bakedNames.size : 0);
export function hasBaked(title, names = bakedNames) {
  if (!names || !names.size) return false;
  return bakedPaths(clean(title) || '논문', audioFolder()).some(path => names.has(path.split('/').pop().normalize('NFC')));
}
function paperHasBaked(item) {
  if (!item) return false;
  const fact = factsFor(item.key);
  if (fact && fact.baked) return true;
  if (hasBaked(item.data?.title) || hasBaked(displayTitleOf(item))) return true;
  if (bakedNames && bakedNames.size && bakedKeys.has(item.key)) return true;
  return false;
}

/* The names a paper may have been baked under: the title as Zotero has it, and as this app tidies it. */
function bakedTitles(item) {
  const raw = clean(item.data.title) || '논문';
  return [...new Set([raw, displayTitleOf(item) || raw])];
}
/* Whether the Mac's reading of this paper is on this phone, by name alone: the voice is twenty
   megabytes, and the question is asked before anybody is ready to play it. */
const voiceKept = async item => (await DB.some('file_meta',
  bakedTitles(item).flatMap(title => bakedPaths(title, audioFolder()))).catch(() => [])).length > 0;

/* The Mac's reading of this paper with the times to follow it by, or null when it has not read it. Where nobody can say
   that, for the list could not be had, it fails; and also when it is on the list (`there`) and cannot be had itself, or
   not its times, without which it cannot be followed. */
async function findBaked(item, {refresh = false, whole = false} = {}) {
  const cloud = activeCloud(), there = {there: true};
  if (cloud && !bakedList) bakedList = bakedIndex({dropbox: cloud, folder: audioFolder()});
  const look = async from => {
    for (const title of bakedTitles(item)) {
      const found = await bakedAudio({title, folder: audioFolder(), dropbox: from, cache: fileCache, index: from && bakedList, refresh, whole});
      if (found) return found;
    }
    return null;
  };
  // On this phone under either name, before a cloud is asked for one of them — or there is no cloud.
  const found = await look(null) || (cloud && await look(cloud).catch(() => { throw there; }));
  if (!found) {
    if (cloud && bakedList && bakedList.error) throw bakedList.error;
    return null;
  }
  rememberBakedKey(item.key);
  const marks = await bakedMarks({path: found.path, dropbox: cloud, cache: fileCache, kept: !!found.fromCache, keep: !!found.kept});
  if (!marks || !Array.isArray(marks.marks) || !marks.marks.length) throw there;
  return {...found, marks};
}

/* The baked file, as something the player can be given in place of a voice: an audio element with
   the same few things createPlayer asks of an engine. */
function bakedEngine(found, marks) {
  const bytes = found && found.bytes;
  const mine = bytes ? URL.createObjectURL(new Blob([bytes], {type: 'audio/mp4'})) : '';
  const url = mine || (found && found.url) || '';
  const audio = new Audio(url);
  // Streamed from Dropbox: enough of it to start, not all of it before anything can start.
  audio.preload = bytes ? 'auto' : 'metadata';
  const at = Array.isArray(marks && marks.marks) ? marks.marks : [];
  const named = chapterNames(marks);
  /* One file, and a voice over whichever of its sentences are being read: leaving the reference
     list out changes which sentences those are, and the voice has to be told, because what the
     player calls sentence n is a place in this file. */
  let active = null;
  const makeVoice = (list = at) => {
    if (active && active.dispose) active.dispose();
    active = bakedVoice({audio, marks: list});
    return active;
  };
  return {url, audio, path: (found && found.path) || '', streamed: !bytes, createdAt: Date.now(),
          times: marks || null, marks: at, names: named,
          voice: makeVoice,
          trace() { return active && active.trace ? active.trace() : []; },
          release() { if (active && active.dispose) active.dispose(); active = null; try { audio.pause(); } catch (_) {} if (mine) { try { URL.revokeObjectURL(mine); } catch (_) {} } }};
}
/* The names the baker gave the chapters, by number, so the transcript can say which part of the
   paper a sentence is in. The sidecar numbers each sentence's chapter rather than naming it. */
export function chapterNames(marks) {
  const out = new Map();
  for (const chapter of (marks && marks.chapters) || []) {
    if (chapter && Number.isFinite(Number(chapter.chapter))) out.set(Number(chapter.chapter), String(chapter.title || ''));
  }
  return out;
}
/* The sentences the Mac spoke, in the order it spoke them, as units the player and the transcript
   understand. Without the sidecar there is nothing to follow, and the file is not offered.

   The marks and the units are made together and have to stay in step: the player asks the file
   for sentence n, and n is a place in the file, so a sentence left out of the one must be left
   out of the other. */
const REF_CHAPTER = /\ucc38\uace0\s*\ubb38\ud5cc|references?|bibliography|literature cited|works cited|additional references/i;
/* A bare reference number from a numbered bibliography column ("1.", "14.", "[12]", "Online content 14.")
   that PDF extraction pulled out as a run of consecutive standalone numbers. */
const BARE_REF_NUM = /^(?:online\s+content\s+)?(?:\[\s*\d{1,3}\s*\]|\d{1,3}[.)]?)$/i;
const ONLINE_CONTENT_NOTE = /^(?:online\s+content\b|and\s+competing\s+interests[;,]?\s+and\s+statements\s+of\s+data\s+and\s+code\s+availability\b)/i;
const REF_NON_SURNAME = /^(?:however|thus|moreover|notably|interestingly|similarly|conversely|indeed|therefore|finally|importantly|remarkably|surprisingly|collectively|specifically|additionally|alternatively|furthermore|nevertheless|meanwhile|here|next|first|second|third|then|note|together|overall|instead|although|whereas|while|when|because|since|after|before|during|given|using|unlike|hence|accordingly|consequently|particularly|strikingly|unexpectedly|intriguingly|consistent|previously|recently|currently|traditionally|classically|typically|generally|usually|often|sometimes|rarely|never|always|both|either|neither|each|every|some|many|most|several|other|another|these|those|this|that|such|fig|figure|table|panel|supplementary|extended|methods|results|discussion|introduction|abstract|conclusion|conclusions|limitations|acknowledgements|reporting|statistics|data|code|software)$/i;
const REF_TAIL_JOURNAL = /(?:^|\b)(?:Nature|Science|Cell|PNAS|eLife|PLoS|bioRxiv|medRxiv|Methods|USA|Biol\.|Microbiol\.|Chem\.|Genet\.|Immunol\.|Med\.|Res\.|Rev\.|Acad\.|Sci\.|Soc\.|Biochem\.|Spectr\.|Commun\.|Rep\.|Lett\.|J\.|Gene|B|A)\s+\d{1,4}(?:\s*\([^)]+\))?\s*[,:]\s*(?:\d{1,6}(?:\s*(?:to|[\-\u2013\u2014])\s*\d{1,6}(?:\.e\d+)?)?|[a-z]{1,6}\d{3,8}|[A-Z]{2,6}\d?-\d{3,6}-\d{4})\.?\s*$/;
const REF_TAIL_PURE = /^(?:[A-Z]\s+)?\d{1,4}\s*,\s*(?:\d{1,6}\s*(?:to|[\-\u2013\u2014])\s*\d{1,6}(?:\.e\d+)?|\d{5,8}|[a-z]{1,6}\d{3,8}|[A-Z]{2,6}\d?-\d{3,6}-\d{4}|\d{2,4})\.?\s*$/;
const REF_JOURNAL_FRAG = /^(?:Nat|Proc|Natl|Acad|Sci|Rev|Microbiol|Mol|Biol|Spectr|Philos|Trans|R\.?\s*Soc|Biochem|J|Curr|Opin|Front|Int|Med|FEMS|Cell|Host|Microbe|Nucleic|Acids|Res|Chem|Genet|Immunol|PLoS|Commun|Rep|Lett|Struct|Bacteriol|Virol|Biotechnol|Comput|Syst|Appl|Environ|Clin|Exp|Eur|Am|Br|Ann|Annu|Trends|Genome|Genes|Dev|EMBO|FEBS|IEEE|ACM|BMC|PNAS|USA|Methods|Evol|Ecol|Pathog|Infect|Dis|Hum|Plant|Anim|Neurosci|Pharmacol|Physiol|Biophys|B)(?:\.|\s+(?:Acad|Med|Mol|Biol|Microbiol|Soc|Host|Microbe|Acids|Res|Rev|Sci|Lett|Rep|Commun|Genet|Chem|Immunol|Biotechnol|Struct|Bacteriol|Virol|USA|Evol|Ecol|Pathog|Dis|Natl|Trans|Opin|Cell)\.?){0,3}\.?$/;
const REF_RESTART = /^(?:Methods|Online\s+Methods|Materials\s+and\s+Methods|Experimental\s+(?:Procedures|Methods)|Reporting\s+Summary|Extended\s+Data|Supplementary\s+(?:Information|Methods|Note|Text|Discussion)|Statistics\s+and\s+reproducibility|Data\s+availability|Code\s+availability|Acknowledgements?|Funding|Author\s+contributions?)\b/i;

const REF_UN_DOTTED_AUTHORS = /(?:\b(?!(?:Type|Class|Group|Phase|Stage|Part|Fig|Table|Panel|Lane|Line|Step|Band|Peak|Site|Gene|Strain|Phage|Model|State|Chain|Factor|Subunit|Domain|Region|Module|System|Complex|Enzyme|Protein|Helix|Strand|Loop|Alpha|Beta|Gamma|Delta|Sigma|Omega)\b)\p{Lu}\p{Ll}{1,20}\s+\p{Lu}{1,2}(?:\s*,\s*|\s+(?:&|and)\s+)){3,}/u;
function looksRefAuthor(text) {
  const body = clean(text);
  if (body.length < 15) return false;
  const m = /^(?:\[\d{1,3}\]\s*|\d{1,3}[.)]\s+)?(?:(?:van|von|de|del|der|den|da|di|du|la|le|el)\s+)?(\p{Lu}[\p{L}\u2019'-]{1,25}),\s+\p{Lu}\.(?:\s*[\p{Lu}-]\.)*(?:\s*(?:,|&|and\b|et\s+al\b)|\s+\p{Lu}[\p{L}\d])/u.exec(body);
  if (m && !REF_NON_SURNAME.test(m[1])) return true;
  // Consecutive un-dotted author list, e.g. "Doi K, Mori K, Martono H, Nagayoshi Y, Fujino Y"
  // (works even when speechText stripped "(2013)" before baking; never trips on "Type IA, Type IB").
  if (REF_UN_DOTTED_AUTHORS.test(body) && !/^(?:The|This|These|Those|Here|In|We|Our|For|To|By|An|A)\s/i.test(body)) return true;
  return false;
}
function looksRefTail(text) {
  const body = clean(text);
  if (!body || body.length > 90) return false;
  return REF_TAIL_JOURNAL.test(body) || REF_TAIL_PURE.test(body);
}
/* A bibliography entry, once it has become a sentence: a run of surnames and bare initials, a
   year (or author-initials / volume-page citation tail even when the year was stripped before baking),
   and nothing anybody would say out loud. */
export function looksReference(text) {
  const body = clean(text);
  if (body.length < 40) return false;
  if (looksRefAuthor(body)) return true;
  if (!/\b(?:19|20)\d\d[a-z]?\b/.test(body)) return false;
  // Surname + 1-2 letter initial pairs (avoids mistaking DNA/ATP/III/Type IA in prose for initials).
  const pairs = body.match(/\b\p{Lu}\p{Ll}{1,20},?\s+\p{Lu}\.?(?:\s*\p{Lu}\.?)?(?=[,;.]|\s+(?:&|and|et\s+al)\b)/gu) || [];
  return pairs.length >= 3 && (body.match(/,/g) || []).length >= 3 && !/^(?:The|This|These|Those|Here|We|Our|To|In|For|However|Thus|Moreover)\s/i.test(body);
}
export const isReferenceMark = (mark, titles) =>
  REF_CHAPTER.test(String((mark && mark.chapterTitle) || (titles && titles.get(Number(mark && mark.chapter))) || ''))
  || looksReference(mark && mark.text);

/* Sequence-aware reference detector for already-baked audiobooks.
   Nature/Science/Cell PDFs often put an un-headed reference list right before Methods — split across
   dozens of tiny marks ("1.", "2.", "3.", ..., "Bainton, R. J. ...", "Proc.", "Natl Acad.", "Sci.",
   "USA 36, 344 to 355."). Detecting them in sequence skips both the vertical number runs and the split
   journal/title fragments while leaving isolated numbered rules inside body prose untouched. */
export function referenceMask(marks, titles = null) {
  const all = Array.isArray(marks) ? marks : [];
  const n = all.length;
  const mask = new Array(n).fill(false);
  if (!n) return mask;
  const chapRef = new Array(n).fill(false);
  const bareNum = new Array(n).fill(false);
  const strong = new Array(n).fill(false);
  const frag = new Array(n).fill(false);
  const online = new Array(n).fill(false);
  const restart = new Array(n).fill(false);
  const chName = new Array(n).fill('');

  for (let i = 0; i < n; i++) {
    const m = all[i];
    const t = clean(m && m.text);
    const ch = String((m && m.chapterTitle) || (titles && titles.get(Number(m && m.chapter))) || '');
    chName[i] = ch;
    chapRef[i] = REF_CHAPTER.test(ch);
    bareNum[i] = BARE_REF_NUM.test(t);
    online[i] = ONLINE_CONTENT_NOTE.test(t);
    strong[i] = looksReference(t) || looksRefAuthor(t) || looksRefTail(t);
    frag[i] = REF_JOURNAL_FRAG.test(t);
    restart[i] = REF_RESTART.test(t) && !/^Methods\s+(?:Mol|Enzymol|Biol|Cell|Microbiol|in)\b/i.test(t) && !looksRefTail(t);
  }

  // Consecutive bare-number runs ("1.", "2.", "3.", ...): never body prose, always a reference column.
  const numRun = new Array(n).fill(false);
  for (let i = 0; i < n; ) {
    if (!bareNum[i]) { i++; continue; }
    let j = i;
    while (j < n && (bareNum[j] || (online[j] && j + 1 < n && bareNum[j + 1]))) j++;
    let numCount = 0;
    for (let k = i; k < j; k++) if (bareNum[k]) numCount++;
    if (numCount >= 2) {
      for (let k = i; k < j; k++) numRun[k] = true;
    }
    i = j;
  }

  const isAnchor = i => strong[i] || numRun[i];
  const hasNearbyAnchor = (from, span = 8) => {
    for (let k = from + 1; k < Math.min(n, from + 1 + span); k++) {
      if (restart[k]) return false;
      if (isAnchor(k)) return true;
    }
    return false;
  };
  const looksBodyProse = i => {
    const t = clean(all[i] && all[i].text);
    return t.length >= 50 && !strong[i] && !frag[i] && !bareNum[i] && !numRun[i] && !online[i] && !chapRef[i];
  };

  let inRefs = false;
  for (let i = 0; i < n; i++) {
    if (chapRef[i]) { mask[i] = true; continue; }
    if (inRefs) {
      if (restart[i]) { inRefs = false; continue; }
      if (i > 0 && chName[i] && chName[i] !== chName[i - 1] && !chapRef[i]) { inRefs = false; continue; }
      // Check if references genuinely ended and body prose resumed (3 consecutive body prose sentences
      // with no reference anchors/fragments anywhere in the next 6 marks).
      let refAhead = false;
      for (let k = i; k < Math.min(n, i + 6); k++) {
        if (restart[k]) break;
        if (isAnchor(k) || frag[k] || bareNum[k] || online[k]) { refAhead = true; break; }
      }
      if (!refAhead && looksBodyProse(i) && (i + 1 >= n || looksBodyProse(i + 1))) {
        inRefs = false;
        continue;
      }
      mask[i] = true;
      continue;
    }
    // Opening a reference block: an Online content header leading into refs, a consecutive number run,
    // or a cluster of >= 2 bibliographic anchors within a short window.
    if (online[i] && hasNearbyAnchor(i, 4)) {
      inRefs = true; mask[i] = true; continue;
    }
    if (numRun[i]) {
      mask[i] = true;
      if (hasNearbyAnchor(i, 6)) inRefs = true;
      continue;
    }
    if (strong[i] && hasNearbyAnchor(i, 8)) {
      inRefs = true; mask[i] = true; continue;
    }
    if (looksReference(all[i] && all[i].text)) {
      mask[i] = true;
    }
  }

  // Catch any single bare number ("45.") sitting immediately before a masked reference mark.
  for (let i = n - 2; i >= 0; i--) {
    if (!mask[i] && bareNum[i] && mask[i + 1]) mask[i] = true;
  }
  return mask;
}

/* Garbled custom-encoded figure-axis marks from older PDF extractions (e.g. ".", ", (, 7, ' / ((0 9 & < + 6 / 7:.")
   carry no pronounceable words and only stall or confuse a listener. */
function looksGarbledMark(text) {
  const s = clean(text);
  if (!s) return true;
  if (/[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(s)) return false;
  if (!/\p{L}/u.test(s)) return !/^\d{1,3}\.$/.test(s); // "." or ", ( 7 / 9" with no letters at all
  const nonSpace = s.replace(/\s+/g, '');
  const letters = (nonSpace.match(/\p{L}/gu) || []).length;
  const words = (s.match(/[A-Za-z]{3,}/g) || []).length;
  return nonSpace.length >= 12 && words < 2 && letters / nonSpace.length < 0.25;
}

export function bakedParts(marks, names = null, want = {}) {
  const all = Array.isArray(marks) ? marks : marks && Array.isArray(marks.marks) ? marks.marks : [];
  const titles = names || chapterNames(marks);
  const refMask = want.references ? null : referenceMask(all, titles);
  const kept = all.filter((mark, i) => mark && mark.text && !looksGarbledMark(mark.text) && (want.references || !refMask[i]));
  const units = kept.map((mark, index) => ({
    text: mark.text, spoken: mark.text, page: 0, index,
    section: mark.chapterTitle || titles.get(Number(mark.chapter)) || '', lead: ''
  }));
  if (kept.length || !all.length) return {marks: kept, units};
  return bakedParts(all, titles, {references: true});   // everything the Mac said beats nothing said
}
export const bakedUnits = (marks, names = null, want = {}) => bakedParts(marks, names, want).units;

/* A baked paper is read in the Mac's voice, full stop. The phone's own is a stand-in for the
   papers the Mac has not read yet — it is not a choice to be remembered over a real voice, so a
   tap on 폰 음성 lasts for that paper and no longer. The translation is different: that is a
   choice about which words are read, and the Mac has only ever said the original. */
export const wantsMac = (said = localStorage.getItem(KEYS.said)) => said !== 'tr';

/* Hand the player the baked file in place of the phone's voice, wherever it is being read from.
   The sentences become the ones the Mac actually spoke, so the list still follows along and a tap
   on a sentence still moves the voice. */
/* The same place in a paper, counted in somebody else's sentences. The Mac broke the paper up
   where its own voice breathed and the phone breaks it where the writer put the full stops, so
   there is no sentence that is the same sentence — but a reader who is a third of the way
   through is a third of the way through either way, and the alternative is starting again. */
export const placeAcross = (at, from, to) =>
  from > 1 && to > 0 ? Math.min(to - 1, Math.max(0, Math.round((at / (from - 1)) * (to - 1)))) : 0;

function useBaked({play = false, keep = '', keepAt = -1, resumeSaved = false} = {}) {
  if (!listen.baked) return false;
  const was = listen.player ? listen.player.state() : null;
  const playing = play || (was ? was.status === 'playing' : false);
  const made = bakedParts(listen.baked.marks, listen.baked.names, unitsFor(reading()));
  if (!made.units.length) return false;
  const wasStandin = listen.standin;
  listen.saying = 'mac';
  listen.standin = false;
  listen.list = made.units;
  listen.bakedMarks = made.marks;
  // A scope changed in the middle of a paper comes back to the sentence it was changed on (or its
  // timestamp if that mark was filtered); reopening a baked paper resumes its own exact saved mark
  // instead of drifting through the phone voice's different sentence count.
  let at = 0;
  if (keep) {
    const foundIdx = made.units.findIndex(unit => unit.text === keep);
    at = foundIdx >= 0 ? foundIdx : (keepAt > 0 ? restoreBakedIndex({t: keepAt}, made.marks) : 0);
  } else if (resumeSaved && wasStandin && (!playing || (was && was.index === listen.standinAt)) && listen.item) {
    const saved = readBakedPlace(listen.item.key);
    if (saved) {
      at = restoreBakedIndex(saved, made.marks);
    } else if (listen.savedPct > 0) {
      const pctOfAt = made.units.length > 1 ? Math.round((listen.savedAt / (made.units.length - 1)) * 100) : 0;
      at = listen.savedAt > 0 && listen.savedAt < made.units.length && Math.abs(pctOfAt - listen.savedPct) <= 2
        ? listen.savedAt
        : Math.min(made.units.length - 1, Math.round((listen.savedPct / 100) * (made.units.length - 1)));
    } else {
      at = was ? placeAcross(was.index, was.total, made.units.length) : 0;
    }
  } else {
    at = was ? placeAcross(was.index, was.total, made.units.length) : 0;
  }
  if (!$('listen').hidden) renderTranscript(listen.list);
  if (listen.player) listen.player.stop();
  listen.player = createPlayer({engine: listen.baked.voice(made.marks), rate: readRate(), volume: readVolume(),
    onChange: event => paintReading(event.state, event.type)});
  listen.player.load(listen.list, {at});
  keepAfterListening(listen.baked);
  watchBaked(listen.baked);
  if (!$('listen').hidden) { buildSaying(); buildScope(); buildSections(); paintVoice(listen.lang || 'en'); paintVoicePicker(); }
  if (playing) listen.player.play(at); else paintReading(listen.player.state());
  return true;
}

/* The Mac bakes while the phone reads, and it bakes the papers that have been read first — so a paper
   opened before its file existed often has one a few minutes later. The phone's own voice stops at the
   lock screen, so it is worth looking again rather than reading the whole paper in the stand-in: every
   LOOK_EVERY sentences and whenever the app comes back, and the file takes over from the place the
   phone had reached. A reader who asked for 폰 음성 on this paper is left alone. */
export const LOOK_EVERY = 25;
export const lookDue = (state, {baked, saying, asked, lookAt} = {}) =>
  !baked && !asked && saying !== 'mac' && !!state && state.status === 'playing'
  && (!Number.isInteger(lookAt) || state.index - lookAt >= LOOK_EVERY);
function lookAgainForBaked(state) {
  if (!listen.item || !lookDue(state, {baked: listen.baked, saying: listen.saying, asked: listen.ownVoiceAsked, lookAt: listen.lookAt})) return;
  listen.lookAt = state.index;
  void takeBakedOver();
}
async function takeBakedOver() {
  if (!listen.item || listen.baked || listen.saying === 'mac' || listen.ownVoiceAsked || !wantsMac() || listen.looking) return false;
  return seekBaked({refresh: true, ...(listen.sought ? {} : {said: t('맥이 다 구웠습니다 · 맥 음성으로 이어서 읽습니다')})});
}

/* The Mac's voice for the paper that is open. `listen.sought` is what is known of it until it is here: '' that there is none,
   'asked' that nobody can say yet, and 'there' that there is one and it cannot be had for the moment. `listen.looking` is who
   looks for it just now, and to begin with that is the opening itself. */
function startSeeking() {
  Object.assign(listen, {sought: activeCloud() ? 'asked' : '', looking: {}, broke: 0});
  clearTimeout(againClock); againClock = null; asksAgain = 0;
  askAgainLater();
}
/* Looks for it once. Not had, that is said, for it is not that the Mac has not read the paper, and it is looked for again.
   One that is slow is not given up: it is asked for once more beside the first, and whichever comes is the one. */
async function lookForBaked(item, {refresh = false, whole = false} = {}) {
  const visit = openedNow(), look = listen.looking = {};
  const here = () => listen.item === item && openedNow() === visit && !listen.baked;
  const notYet = error => {
    if (!here() || listen.looking !== look) return;
    listen.looking = null;
    if (!activeCloud()) { listen.sought = ''; listen.standin = false; }
    else if (error.there) listen.sought = 'there';
    paintWarning();
    askAgainLater();
  };
  const slow = patience(() => notYet(stillWaiting()));
  try {
    const found = await findBaked(item, {refresh, whole});
    if (notHad(bakedState) && bakedList && !bakedList.error) loadBaked({quiet: true}).catch(() => {});     // it is here for the library too
    if (!here()) return null;
    if (!found) { listen.sought = ''; listen.standin = false; paintWarning(); askAgainLater(); }
    return found;
  } catch (error) {
    notYet(error);
    return null;
  } finally {
    slow.stop();
    if (listen.looking === look) listen.looking = null;
  }
}
/* Whether a voice can be played: true as soon as there is something of it, false when it says that it cannot be, and null when
   it has said neither in that time. One that loads only once it is played is idle until then, and is not to be waited for. */
const canBePlayed = ({audio}, ms) => inTime(new Promise(say => {
  const look = () => { if (audio.readyState !== 0 || audio.networkState === 1) say(true); };
  for (const sign of ['loadedmetadata', 'suspend']) audio.addEventListener(sign, look);
  audio.addEventListener('error', () => say(false));
  look();
}), ms).catch(() => null);
/* And has it take over from the phone's own, which stands in until then, where that has got to. The Mac's voice is the whole
   reason the paper was baked, so it is what reads, unless the other words or the other voice were chosen by hand: then it is
   one more to choose from. One that has broken off on its way here is brought here whole first, and the phone's own reads on
   until it can be played: what is damaged would break into the sentence only to give it back. One that does not say is tried
   once, and after that it has to. */
async function seekBaked({refresh = false, said = t('맥에서 구운 음성으로 읽습니다')} = {}) {
  const item = listen.item, visit = openedNow(), here = () => listen.item === item && openedNow() === visit && !listen.baked;
  const found = await lookForBaked(item, {refresh, whole: listen.broke > 0});
  if (!found || !here()) return false;
  // With no words there is nothing on the screen that could give way to it: the paper is opened anew.
  if (!listen.player) { if ($('paper').hidden) openListen(item).catch(() => {}); return false; }
  const made = bakedEngine(found, found.marks);
  if (listen.broke > 0 && wantsMac() && !listen.ownVoiceAsked) {
    const look = listen.looking = {}, can = await canBePlayed(made, DRY);
    if (listen.looking === look) listen.looking = null;
    if (!here() || !(can ?? listen.broke < 2)) {
      made.release();
      if (here()) triedAgain(listen.broke + 1);
      return false;
    }
  }
  listen.sought = '';
  listen.baked = made;
  askAgainLater();
  buildSaying();
  if (!wantsMac() || listen.ownVoiceAsked) { listen.standin = false; return true; }
  if (useBaked({resumeSaved: true}) && said) toast(said);
  return true;
}

/* Back to the phone's own voice: either asked for, or because the file could not be played — a
   signal that dies mid-journey must not leave a silent car. Then it stands in (`standsIn`), and the place in the file is kept
   until it has read on from there. */
function useOwnVoice({play = false, standsIn = false} = {}) {
  if (!listen.engine || !listen.paper) return false;
  const was = listen.player ? listen.player.state() : null;
  const playing = play || (was ? was.status === 'playing' : false);
  listen.saying = listen.saying === 'tr' ? 'tr' : 'raw';
  listen.standin = standsIn;
  listen.bakedMarks = [];
  listen.list = readingUnits(listen.paper, unitsFor(reading()));
  if (!$('listen').hidden) renderTranscript(listen.list);
  if (listen.player) listen.player.stop();
  const lang = paperLanguage(listen.list);
  const voice = pickVoice(listen.voices || [], lang, localStorage.getItem(KEYS.voice + lang) || '');
  listen.player = createPlayer({engine: listen.engine, rate: readRate(), volume: readVolume(),
    ...(voice ? {voiceURI: voice.voiceURI, lang: voice.lang || lang} : {}),
    onChange: event => paintReading(event.state, event.type)});
  // A translation is a different paper's worth of sentences; either way, the place is kept.
  const at = was ? placeAcross(was.index, was.total, listen.list.length) : 0;
  if (standsIn) listen.standinAt = listen.lookAt = at;
  listen.player.load(listen.list, {at});
  if (!$('listen').hidden) { buildSaying(); buildScope(); buildSections(); paintVoice(lang); paintVoicePicker(); }
  if (playing) listen.player.play(at); else paintReading(listen.player.state());
  return true;
}

/* The Mac's voice has broken off: the signal it was coming over has gone, or its address is good no longer (`dry`: it does not say
   so, but nothing more of it comes), or this phone will not play it (`refused`). The same voice goes on from the same sentence
   where there is another way to it: off this phone, if it was put away while it played, or at another address, if that can be had
   within a few seconds. If not, the phone's own does, and the Mac's is brought here by itself before it reads again. Between the
   one and the other it is being had again (`broken`), and what was being read is to be read on. */
const AGAIN_BY = 4000, AT_ONCE = 60_000, LONG_AGO = 600_000;
/* So many times it has come to nothing, and it is looked for again, later each time. One that has broken off however often it
   was had does not take over any more. It is there to be put on by hand. */
function triedAgain(times) {
  listen.broke = times;
  if (times > ASK_AGAIN.length) listen.ownVoiceAsked = true;
  asksAgain = Math.max(asksAgain, times - 1);
  askAgainLater();
}
const havingAgain = () => listen.saying === 'mac' && !!listen.baked && !!listen.baked.broken;
async function brokenOff(baked, {dry = false, refused = false} = {}) {
  if (!baked || baked.broken || listen.baked !== baked || listen.saying !== 'mac') return;
  const item = listen.item, age = Date.now() - baked.createdAt, letGo = () => { baked.release(); listen.baked = null; };
  // Left already: nothing starts then, nor is anything said of it.
  const nobody = () => { if (beingRead()) return false; letGo(); listen.saying = 'raw'; carNowPlaying(null); return true; };
  if (nobody()) return;
  baked.broken = true;
  listen.player.pause();                        // nor does it begin again by itself while another is sought
  paintReading(listen.player.state());
  // With nothing coming there is nothing to be had but what is here; and one that has just been had again is not had a third time.
  const again = !refused && (baked.kept || !(dry || (baked.again && age < AT_ONCE)));
  const found = again ? await inTime(findBaked(item), AGAIN_BY).catch(() => null) : null;
  if (listen.baked !== baked || nobody()) return;
  const mine = listen.saying === 'mac', on = listen.readOn;
  if (found && mine) {
    baked.release();
    listen.baked = Object.assign(bakedEngine(found, found.marks), {again: true});
    Object.assign(listen, {standin: true, standinAt: listen.player.state().index});
    useBaked({play: on, resumeSaved: true});
    return;
  }
  if (refused) baked.broken = false;            // it is here, and may be put on by hand
  else {
    letGo();
    listen.sought = activeCloud() ? 'there' : '';
    triedAgain(age > LONG_AGO ? 1 : listen.broke + 1);
  }
  if (!mine) { buildSaying(); return; }         // another voice has been chosen by hand meanwhile
  if (!listen.paper) listen.paper = listen.original = asRead(listen.list);
  if (useOwnVoice({play: on, standsIn: true})) {
    toast(refused ? t('맥 음성을 저절로 켜지 못해 폰 목소리로 읽습니다. ‘맥 음성’을 누르면 그것으로 읽습니다.') : t('맥 음성을 받지 못해 폰 목소리로 읽습니다'));
  }
}
/* A paper whose words nobody has but the Mac, in the shape that the phone's own voice reads from. */
function asRead(units) {
  const sections = [];
  for (const {section, text, spoken, page} of units) {
    if (!sections.length || sections.at(-1).heading !== section) sections.push({heading: section, page, sentences: []});
    sections.at(-1).sentences.push({text, spoken, page});
  }
  return {sections, captions: [], references: []};
}
/* Whatever else becomes of its player, the file itself says when it cannot go on, one that has not been put on yet as well. */
function watchBaked(baked) {
  if (!baked || !baked.audio || baked.watchingError) return;
  baked.watchingError = true;
  baked.audio.addEventListener('error', () => { void brokenOff(baked); });
}

/* A paper streamed once is put away on the phone after a minute of real listening — long enough to
   mean it, so a journey with no signal has the file and a paper merely glanced at costs nothing. */
export const KEEP_AFTER = 60;
function keepAfterListening(baked) {
  if (!baked || !baked.streamed || !baked.path || baked.keeping || baked.watching || !baked.audio) return;
  const audio = baked.audio;
  baked.watching = true;
  const watch = () => {
    if ((audio.currentTime || 0) < KEEP_AFTER) return;
    audio.removeEventListener('timeupdate', watch);
    baked.keeping = true;
    const cloud = activeCloud();
    if (cloud) comingIn(keepBaked({path: baked.path, dropbox: cloud, cache: fileCache, marks: baked.times}))
      .then(kept => { baked.kept = kept; }).catch(() => {});
  };
  audio.addEventListener('timeupdate', watch);
}

/* Which voice, and which words. Shown only when there is more than one of either to offer, because
   a row of choices where one can never be picked is worse than no row.

   The Mac's voice comes first and is what reads: the phone's own is named as what it is, a
   stand-in, rather than standing as an equal under the name of the paper itself. */
function buildSaying() {
  const row = $('listen-saying');
  row.hidden = !listen.translation && !listen.baked;
  row.textContent = '';
  if (!listen.translation && !listen.baked) return;
  const track = el('nav', {class: 'seg small-seg', role: 'group', 'aria-label': t('읽을 말')}, row);
  el('span', {class: 'ind', 'aria-hidden': 'true'}, track);
  const choices = listen.baked ? (listen.paper ? [['mac', '맥 음성'], ['raw', '폰 음성']] : [['mac', '맥 음성']]) : [['raw', '원문']];
  if (listen.translation) choices.push(['tr', '번역']);
  for (const [id, label] of choices) {
    const button = el('button', {type: 'button', 'aria-pressed': String(id === listen.saying), text: label}, track);
    button.addEventListener('click', () => {
      if (id === listen.saying || !listen.player) return;
      const play = nowPlaying();
      listen.saying = id;
      localStorage.setItem(KEYS.said, id);
      if (id === 'mac') { listen.ownVoiceAsked = false; useBaked(); return; }
      // Asked for by hand on this paper: a file finishing later does not take it back.
      listen.ownVoiceAsked = true;
      // Which words: the paper itself, or the translation beside it. A translation is a different
      // language, so useOwnVoice chooses the voice again for it.
      listen.paper = id === 'tr'
        ? fromNote(listen.translation.html, {title: $('listen-title').textContent})
        : (listen.original || listen.paper);
      listen.voices = listen.engine ? listen.engine.voices() : listen.voices;
      useOwnVoice({play});
    });
  }
  requestAnimationFrame(() => slide(track));
  paintVoicePicker();
  paintWarning();
}

/* What is read: the body alone, the figure captions with it, or the reference list as well.
   Three steps, the same three the reader panel in Zotero offers, and the choice is remembered. */
export const SCOPES = [['body', '본문만'], ['captions', '캡션까지'], ['references', '참고문헌까지']];
export const scopeOf = value => SCOPES.some(([id]) => id === value) ? value : 'body';
export const unitsFor = scope => ({captions: scope !== 'body', references: scope === 'references'});
export const reading = () => scopeOf(localStorage.getItem(KEYS.reads));

/* The Mac bakes the body alone, so there are no captions in the file to offer; what is left to
   choose there is whether the reference list it swept up with the body is read. */
export const MAC_SCOPES = [['body', '\ubcf8\ubb38\ub9cc'], ['references', '\ucc38\uace0\ubb38\ud5cc\uae4c\uc9c0']];
function buildScope() {
  const track = $('listen-what');
  track.textContent = '';
  el('span', {class: 'ind', 'aria-hidden': 'true'}, track);
  const mac = listen.saying === 'mac';
  const now = scopeOf(reading());
  const here = mac && now === 'captions' ? 'body' : now;
  for (const [id, label] of (mac ? MAC_SCOPES : SCOPES)) {
    const button = el('button', {type: 'button', 'aria-pressed': String(id === here), text: label}, track);
    button.addEventListener('click', () => {
      if (!listen.player) return;
      const unit = listen.list[listen.player.state().index];
      localStorage.setItem(KEYS.reads, id);
      for (const other of track.querySelectorAll('button')) other.setAttribute('aria-pressed', String(other === button));
      slide(track);
      // The Mac's voice is a file: leaving the references out of it leaves out the sentences
      // themselves, which is the whole list the player is reading and the voice is speaking.
      if (listen.saying === 'mac') {
        const curMark = listen.bakedMarks && listen.bakedMarks[listen.player.state().index];
        useBaked({keep: unit ? unit.text : '', keepAt: Number(curMark && curMark.at) || -1});
        return;
      }
      listen.list = readingUnits(listen.paper, unitsFor(id));
      renderTranscript(listen.list);
      buildSections();
      // Where the reader was stays where the reader was, even though the list around it changed.
      const back = unit ? Math.max(0, listen.list.findIndex(u => u.text === unit.text)) : 0;
      const playing = listen.player.state().status === 'playing';
      listen.player.load(listen.list, {at: back});
      if (playing) listen.player.play(back); else paintReading(listen.player.state());
    });
  }
  requestAnimationFrame(() => slide(track));
}

/* ---------- the PDF itself ---------- */
/* Zotero's API serves the bytes of an attachment only when Zotero stores it. This library keeps
   its files as linked files in a Dropbox folder, so for almost every paper the bytes come from
   Dropbox instead (files.js works out which). What is fetched once is kept in IndexedDB, so a
   paper opened on the train opens again in a tunnel. */

const FILE_CAP = 250 * 1024 * 1024;   // what this phone keeps of other people's PDFs

const dropbox = createDropbox({store: localStorage});
const gdrive = createGoogleDrive({store: localStorage});
const activeCloud = () => {
  if (dropbox.linked && gdrive.linked) {
    return localStorage.getItem(KEYS.audioCloud) === 'gdrive' ? gdrive : dropbox;
  }
  return dropbox.linked ? dropbox : gdrive.linked ? gdrive : null;
};
const cloudLinked = () => !!(dropbox.linked || gdrive.linked);
const redirectUri = () => location.origin + location.pathname;

const FILE_META_FLAG = 'np.files.meta.v1';
async function allFileMeta() {
  const meta = await DB.all('file_meta').catch(() => []);
  if (meta.length || localStorage.getItem(FILE_META_FLAG) === '1') return meta;
  // One-time migration from DB v5 ('files' without 'file_meta').
  const legacy = await DB.all('files').catch(() => []);
  const rows = legacy.map(r => ({key: r.key, size: r.size || (r.bytes && r.bytes.byteLength) || 0, at: r.at || 0}));
  if (rows.length) await DB.put('file_meta', rows).catch(() => {});
  try { localStorage.setItem(FILE_META_FLAG, '1'); } catch (_) {}
  return rows;
}

/* How many there are, as a reader would count them: the times kept beside a voice are part of it. */
const countFiles = rows => rows.filter(row => !/\.json$/.test(row.key)).length;

let pdfjsPromise = null;
function loadPdfjs() {
  if (!pdfjsPromise) pdfjsPromise = import('./vendor/pdf.min.js').then(pdfjs => {
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('vendor/pdf.worker.min.js', import.meta.url).href;
    return pdfjs;
  }).catch(error => { pdfjsPromise = null; throw error; });   // a failed load must be allowed to try again
  return pdfjsPromise;
}
const PDF_ASSETS = {
  cMapUrl: new URL('vendor/cmaps/', import.meta.url).href, cMapPacked: true,
  standardFontDataUrl: new URL('vendor/standard_fonts/', import.meta.url).href
};

/* `pieces`: it is here already, under the names of its parts. They come and go with it. */
async function keepFile(key, bytes, paperKey = '', {pinned = false, pieces = null, size = bytes.byteLength} = {}) {
  try {
    const now = Date.now(), parts = pieces ? {pieces} : {};
    const before = await allFileMeta();
    const prev = before.find(row => row.key === key);
    const pKey = paperKey || (prev && prev.paperKey) || '';
    const isPinned = Boolean(pinned || (prev && prev.pinned));
    const entry = {key, size, at: now, ...parts, ...(pKey ? {paperKey: pKey} : {}), ...(isPinned ? {pinned: true} : {})};
    await DB.put('files', [{key, ...(pieces ? parts : {bytes}), size, at: now}]);
    await DB.put('file_meta', [entry]);
    if (pKey) noteCachedPaper(pKey);
    const rows = [...before.filter(row => row.key !== key), entry];
    let total = rows.reduce((sum, row) => sum + (row.size || 0), 0);
    if (total <= FILE_CAP) return true;
    // Evict unpinned incidental files first, then oldest pinned files; never drop the one just stored.
    const drop = [];
    const droppedRows = [];
    const order = rows.sort((a, b) => (Number(!!a.pinned) - Number(!!b.pinned)) || ((a.at || 0) - (b.at || 0)));
    /* A baked voice and the times beside it leave together or not at all: without the times the voice
       is not offered, and it would sit here, twenty megabytes of it, unheard. */
    const names = new Set(rows.map(row => row.key));
    const voiceFor = name => String(name).replace(/\.json$/, '.m4b');
    const besideVoice = name => voiceFor(name) !== name && names.has(voiceFor(name));
    for (const row of order) {
      if (total <= FILE_CAP || row.key === key || row.key === voiceFor(key) || besideVoice(row.key)) continue;
      for (const gone of rows.filter(other => other === row || voiceFor(other.key) === row.key)) {
        drop.push(gone.key);
        droppedRows.push(gone);
        total -= gone.size || 0;
      }
    }
    if (drop.length) {
      await DB.remove('files', [...drop, ...droppedRows.flatMap(row => row.pieces || [])]);
      await DB.remove('file_meta', drop).catch(() => {});
      const keptPapers = new Set(rows.filter(r => !drop.includes(r.key) && r.paperKey).map(r => r.paperKey));
      let droppedAny = false;
      for (const r of droppedRows) if (r.paperKey && !keptPapers.has(r.paperKey)) { dropCachedPaper(r.paperKey); droppedAny = true; }
      if (droppedAny) render({keep: true});
    }
    return true;
  } catch (_) {
    return false;
  }
}

/* ---- a file that is too long to be held in hand ----
   The Mac's reading of a paper is up to eighty megabytes. It is put away as it comes, in pieces, each a row of its own among
   the files; the row of its name, which says what they are, comes last of all. So until all of it is here it is not here. */
const filling = new Map();       // the files that are on their way: whoever wants one that is waits for it with the others
const inPieces = (key, download) => {
  if (!filling.has(key)) filling.set(key, comingIn(takeIn(key, download)).finally(() => filling.delete(key)));
  return filling.get(key);
};
/* Whether it is here then: there may be no room for it. When it stops on its way it fails, and what came of it is let go. */
async function takeIn(key, download) {
  const names = [], mark = `${key}#${Date.now().toString(36)}-`, stopped = () => Object.assign(new Error(t('신호가 없습니다.')), {offline: true});
  let size = 0, full = false, over = false, still = 0, giveUp = null;
  const keep = async bytes => {
    if (over) throw stopped();
    size += bytes.byteLength;
    names.push(`${mark}${names.length}`);
    try { await DB.put('files', [{key: names.at(-1), bytes}]); } catch (error) { full = true; throw error; }
  };
  // One of which nothing more comes is given up, and may be asked for again. Counted by the clock of a page that is awake.
  const stands = new Promise((_, no) => { giveUp = no; }), clock = setInterval(() => { if (++still > 3) giveUp(stopped()); }, 10_000);
  try {
    const rest = await Promise.race([download(() => { still = 0; return !over; }, keep), stands]);
    if (!names.length) return !!rest.byteLength && await keepFile(key, rest);
    if (rest.byteLength) await keep(rest);
    const here = new Set(await DB.keys('files'));                     // they may have been cleared away meanwhile
    if (names.every(name => here.has(name)) && await keepFile(key, null, '', {pieces: [...names], size})) { names.length = 0; return true; }
    return false;
  } catch (error) {
    if (full) return false;
    throw error;
  } finally {
    over = true;
    clearInterval(clock);
    if (names.length) await DB.remove('files', names).catch(() => {});
  }
}
/* The pieces that no file is made of: an app that is closed while one is coming in leaves them behind. */
async function sweepPieces() {
  const keys = await DB.keys('files'), named = new Set((await DB.all('file_meta')).flatMap(row => row.pieces || []));
  const left = keys.filter(key => /#[0-9a-z]+-\d+$/.test(key) && !named.has(key));
  if (left.length) await DB.remove('files', left);
}
/* As one again, for whoever plays it: read one after the other, no more of it is ever in this page's hands than a piece. */
async function asOne({key, pieces}) {
  const parts = [];
  for (const name of pieces) {
    const row = await DB.get('files', name);
    if (!(row && row.bytes)) {
      await Promise.all([DB.remove('files', [key, ...pieces]), DB.remove('file_meta', [key])]).catch(() => {});
      return null;
    }
    parts.push(new Blob([row.bytes]));
  }
  return new Blob(parts);
}

/* The file for a paper: from this phone, from Zotero, or from cloud storage — in that order. */
const fileCache = {
  async get(key) {
    const held = await DB.get('files', key);
    if (held && held.pieces) return asOne(held);
    return held && held.bytes && held.bytes.byteLength ? held.bytes : null;
  },
  fill: inPieces,
  touch(key) {
    DB.get('file_meta', key).then(m => {
      if (m) return DB.put('file_meta', [{...m, at: Date.now()}]);
    }).catch(() => {});
  },
  put: keepFile
};
/* "Load failed" is what a phone's own fetch has to say about a tunnel. The reader is told what it
   means for this paper instead; anything a service did answer is passed on as it came. */
function notHere(error) {
  if (!error.offline && !isOffline(error)) throw error;
  throw Object.assign(new Error(t('신호가 없습니다. 이 PDF는 아직 이 폰에 저장되지 않았습니다.')), {offline: true});
}
const fileBytes = (attachment, told) => whatComes(`file ${attachment.key}`, ({onStep, onPart}) => comingIn(paperFile({
  attachment, base: dropbox.base, gdriveBase: gdrive.base, cache: fileCache, dropbox, gdrive, onStep, onPart,
  zoteroFile: async key => wholeOf(await api(`/items/${key}/file`, patiently()), onPart)
})), told).catch(notHere);

function offerArticleFallback() {
  const msg = $('paper-msg');
  if (!msg || !paper.pdfError || !paper.article || !paper.article.hasBody) return;
  const card = msg.querySelector('.card');
  if (!card || card.querySelector('[data-open-article]')) return;
  const row = card.querySelector('.actions') || el('div', {class: 'actions'}, card);
  const btn = el('button', {class: 'secondary', type: 'button', 'data-open-article': '1', text: '읽기 모드로 보기'}, row);
  btn.addEventListener('click', () => applyPaperViewMode('read', {save: false, syncPage: false}));
}

/* Not an answer, and not the want of one: it is still waited for, and meanwhile there is something else to do. */
const stillWaiting = () => Object.assign(new Error(t('신호가 느려 아직 받지 못했습니다. 계속 기다리는 중입니다.')), {slow: true});
/* What a screen is without: only for want of a signal, which it is asked for again as soon as there is one; still on
   its way; or refused, which is for the reader to ask again. */
const wantOf = error => (error.slow ? 'slow' : noSignal(error) ? 'signal' : 'other');

function paperTrouble(error, pressed) {
  const reading = paper.pdfError && !$('paper-stage').hidden;     // its words, which this is not put in front of
  paper.pdfError = true;
  paper.missing = wantOf(error);
  if (paper.viewer) { paper.viewer.destroy(); paper.viewer = null; }
  const msg = $('paper-msg');
  if (!reading) showPaperMessage(true);
  msg.textContent = '';
  const card = el('section', {class: 'card'}, msg);
  el('h3', {text: error.slow ? t('PDF를 찾는 중…') : t('PDF를 열지 못했습니다')}, card);
  el('p', {class: 'muted small', text: error.message}, card);
  if (error.missing) {
    const checkedPath = (error.source && error.source.path)
      || (dropbox.linked ? dropbox.base : gdrive.linked ? gdrive.base : '');
    if (checkedPath) {
      el('p', {class: 'muted small', text: T('확인한 경로: {0}', checkedPath)}, card);
    }
  }
  if (error.need === 'gdrive' || (error.source && error.source.kind === 'gdrive')) {
    const row = el('div', {class: 'actions'}, card);
    if (error.missing && gdrive.linked) {
      const go = el('button', {class: 'primary', type: 'button', text: t('폴더 경로 확인')}, row);
      go.addEventListener('click', () => openSettings());
    } else if (gdrive.clientId) {
      const quick = el('button', {class: 'primary', type: 'button', text: t('Google Drive 다시 연결')}, row);
      quick.addEventListener('click', async () => {
        try { location.assign(await gdrive.begin(redirectUri())); }
        catch (err) { toast(err.message); }
      });
      const openSet = el('button', {class: 'secondary', type: 'button', text: t('설정 열기')}, row);
      openSet.addEventListener('click', () => openSettings());
    } else {
      const go = el('button', {class: 'primary', type: 'button', text: t('Google Drive 연결')}, row);
      go.addEventListener('click', () => openSettings());
    }
  } else if (error.need === 'dropbox' || (error.source && error.source.kind === 'dropbox') || error.missing) {
    const row = el('div', {class: 'actions'}, card);
    const label = (error.missing && cloudLinked()) ? t('폴더 경로 확인')
      : dropbox.linked ? t('Dropbox 다시 연결')
      : gdrive.linked ? t('클라우드 설정')
      : t('Dropbox · Google Drive 연결');
    const go = el('button', {class: 'primary', type: 'button', text: label}, row);
    go.addEventListener('click', () => openSettings());
  }
  onceMore(card, how => fetchPaper(how), error, pressed);
  offerArticleFallback();
}
/* After whatever else there is to do about it. `pressed`: this card is what came of having asked again. It is gone and
   back before it can be seen to have been, so that is said, and whoever pressed with a key is left on the button. */
function onceMore(card, run, error, pressed) {
  const row = card.querySelector('.actions') || el('div', {class: 'actions'}, card);
  const button = el('button', {class: row.children.length ? 'secondary' : 'primary', type: 'button', text: '다시 시도'}, row);
  button.addEventListener('click', () => run({pressed: {held: document.activeElement === button}}));
  if (!pressed) return;
  if (!error.slow) toast(noSignal(error) ? '신호가 없습니다. 신호가 있을 때 다시 눌러 주세요.' : card.querySelector('h3').textContent);
  if (pressed.held && (!document.activeElement || document.activeElement === document.body)) button.focus();
}

/* The phone says it has a signal again, or the app has been come back to, which is when it may have one: what the
   screen on top is without for want of it is asked for again. A reader who has turned to the words meanwhile is
   left with them, and one the phone is still waiting for is left to come — unless there was no signal in between
   (`cut`), which it will not have lived through. */
function signalBack({cut = false} = {}) {
  if (navigator.onLine === false) return;
  if (paper.visit) {
    if (!$('paper-msg').hidden && (paper.missing === 'signal' || (cut && paper.missing === 'slow'))) fetchPaper({afresh: cut});
    else if (paper.unheard) readAlong(paper.item, paper.attachment).catch(() => {});
  } else if (listen.visit && (listen.missing === 'signal' || (cut && listen.missing === 'slow'))) openListen(listen.item, {afresh: cut});
}

/* `visit` is this opening of a paper, and nothing once it has been closed: whatever was waited for looks here
   before it is put on the screen, for the paper may have been left meanwhile, or the next one opened, or the
   same one again. `marksOf`: the paper whose `marks` those are, which may outlast the visit. */
const paper = {viewer: null, item: null, visit: null, attachment: null, following: 0, pages: 0, marks: [], marksOf: '', localMarks: [], markHints: new Map(), text: [],
               // What the mark bar is showing, if anything: words held ('picked') or a mark tapped ('made').
               picked: null, tapped: null, mode: '',
               // Apple Pencil / freehand ink drawing mode in PDF view.
               inkOn: false, inkUndo: [], inkRedo: [], lastZoom: 1, finishDismissed: false,
               // Auto-converted mobile article reader ('read') vs original PDF ('pdf').
               viewMode: 'read', article: null, articlePages: null, pageSizes: null, articlePage: 1,
               artObserver: null, renderedFigs: new Set(), figQueue: [], figBusy: false, pdfError: false,
               // Why its page is not here ('signal', 'slow', 'other'), and whether its words are not for want of a signal.
               missing: '', ask: null, unheard: false, askWords: null,
               // Figures/tables, references and outline extracted from the open PDF.
               guide: null, guideLoading: false, navTab: 'figs', navQuery: '', refSort: 'num',
               navObserver: null, navQueue: [], navBusy: false, thumbCache: new Map(),
               pins: [], activePin: null, lbFig: null, lbZoom: 1, lbCapExpanded: false, lbRenderToken: 0, thumbRendered: new Set(),
               lbOpenedAt: 0, pinOpenedAt: 0, activeCiteKey: '', activeSection: '', artLastTop: 0,
               jumpOrigin: null, jumpTimer: null, activeJumpId: '', scrollSaveTimer: null,
               // Where in the article the reader is, in its words, and how far down that was; when it last moved, and the page the PDF was left on for it.
               place: null, placeTop: 0, movedAt: 0, pdfAt: 0,
               // Split-view & interleaved translation state.
               trOpen: false, trLayout: 'stack', trTarget: 'ko', trBlocks: [], trMap: new Map(),
               trPending: new Set(), trFailed: new Set(), trSource: '', trActiveId: '',
               trAllBusy: false, trAllAbort: null, trObserver: null, trSyncLock: 0, trSaveTimer: null,
               trLoadedKey: '', trSeen: '', trSavedFrom: ''};

export function paperViewMode(held) {
  return held === 'pdf' ? 'pdf' : 'read';
}
const NIGHT = 'np.pdf.night';
/* A paper read in a dark room should not open as a white rectangle. Until a reader says
   otherwise, the page follows the phone itself; once they have said, that is what it does. */
export function nightWanted(held, dark) {
  if (held === 'on') return true;
  if (held === 'off') return false;
  return !!dark;
}
const nightOn = () => nightWanted(localStorage.getItem(NIGHT), darkWanted(localStorage.getItem(KEYS.theme), phoneIsDark()));
const sepiaOn = () => localStorage.getItem(KEYS.sepia) === 'on' && !nightOn();
const pdfCropOn = () => localStorage.getItem(KEYS.pdfCrop) === 'on';
const lineNumsHidden = () => localStorage.getItem(KEYS.pdfLineNums) === 'hide';
const readFont = () => (localStorage.getItem(KEYS.readFont) === 'serif' ? 'serif' : 'sans');
const READ_LEADS = [['tight', '좁게', '1.52'], ['normal', '보통', '1.72'], ['wide', '넓게', '1.96']];
const readLead = () => {
  const v = localStorage.getItem(KEYS.readLead) || 'normal';
  return READ_LEADS.find(([id]) => id === v) || READ_LEADS[1];
};
function applyPaperPrefs() {
  const serif = readFont() === 'serif';
  const [, leadName, leadVal] = readLead();
  const crop = pdfCropOn();
  const art = $('paper-article'), view = $('paper-view'), trPane = $('paper-tr-pane');
  if (art) {
    art.classList.toggle('serif', serif);
    art.style.setProperty('--art-lead', leadVal);
  }
  if (trPane) {
    trPane.classList.toggle('serif', serif);
    trPane.style.setProperty('--art-lead', leadVal);
  }
  if (view) view.classList.toggle('crop', crop);
  if ($('paper-font')) $('paper-font').setAttribute('aria-pressed', String(serif));
  if ($('paper-lead-label')) $('paper-lead-label').textContent = `${t('줄간격')} · ${t(leadName)}`;
  if ($('paper-crop')) $('paper-crop').setAttribute('aria-pressed', String(crop));
  if ($('paper-linenums')) $('paper-linenums').setAttribute('aria-pressed', String(lineNumsHidden()));
  if (paper.viewer && typeof paper.viewer.setHideLineNumbers === 'function') paper.viewer.setHideLineNumbers(lineNumsHidden());
}
function bookmarksOf(key) {
  if (!key) return [];
  try {
    const raw = JSON.parse(localStorage.getItem(KEYS.bookmarks + key) || '[]');
    return Array.isArray(raw) ? raw.map(Number).filter(n => n >= 1).sort((a, b) => a - b) : [];
  } catch (_) { return []; }
}
function saveBookmarks(key, list) {
  if (!key) return false;
  const cleanList = [...new Set(list.map(Number).filter(n => n >= 1))].sort((a, b) => a - b);
  try {
    if (cleanList.length) localStorage.setItem(KEYS.bookmarks + key, JSON.stringify(cleanList));
    else localStorage.removeItem(KEYS.bookmarks + key);
    return true;
  } catch (_) { return false; }
}
function currentPaperPage() {
  return paper.viewMode === 'pdf' && paper.viewer ? paper.viewer.page() : (paper.articlePage || 1);
}
function paintBookmarkUI({force = false} = {}) {
  const btn = $('paper-bookmark');
  const key = paper.item ? paper.item.key : '';
  const bms = key ? bookmarksOf(key) : [];
  const cur = currentPaperPage();
  const on = bms.includes(cur);
  if (btn) {
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', String(on));
  }
  const host = $('paper-jump-bms');
  if (!host) return;
  const sig = `${key}:${bms.join(',')}`;
  host.hidden = !bms.length;
  if (force || paper.bmSig !== sig) {
    paper.bmSig = sig;
    host.textContent = '';
    for (const p of bms) {
      const chip = el('button', {
        class: `pill${p === cur ? ' on' : ''}`, type: 'button', 'data-page': String(p),
        'aria-current': p === cur ? 'page' : null, text: T('{0}쪽', p)
      }, host);
      chip.addEventListener('click', () => gotoPaperPage(p, {preferPdf: paper.viewMode === 'pdf'}));
    }
    return;
  }
  for (const chip of host.querySelectorAll('button[data-page]')) {
    const isCur = Number(chip.dataset.page) === cur;
    chip.classList.toggle('on', isCur);
    if (isCur) chip.setAttribute('aria-current', 'page');
    else chip.removeAttribute('aria-current');
  }
}
function toggleBookmark() {
  if (!paper.item) return;
  const cur = currentPaperPage();
  const list = bookmarksOf(paper.item.key);
  const had = list.includes(cur);
  const ok = saveBookmarks(paper.item.key, had ? list.filter(n => n !== cur) : [...list, cur]);
  if (!ok) { toast('저장하지 못했습니다'); return; }
  haptic(8);
  paintBookmarkUI({force: true});
  toast(had ? T('{0}쪽 책갈피를 지웠습니다', cur) : T('{0}쪽을 책갈피했습니다', cur));
}
function updatePaperEta(page, pages) {
  const eta = $('paper-eta');
  if (!eta) return;
  if (!(pages > 1)) { eta.hidden = true; return; }
  const leftRatio = Math.max(0, (pages - page + 0.5) / pages);
  const wordCount = (!paper.textPartial && paper.wordCount > 0) ? paper.wordCount : pages * 420;
  const mins = Math.max(1, Math.round((wordCount * leftRatio) / 220));
  eta.textContent = page >= pages ? t('마지막 쪽') : T('약 {0}분 남음', mins);
  eta.hidden = false;
}
function maybeShowFinishBanner(page, pages, {fromScroll = false} = {}) {
  const bar = $('paper-finish');
  if (!bar) return;
  if (!paper.item || paper.finishDismissed || paper.inkOn || !(pages >= 2) || page < pages) {
    bar.hidden = true;
    return;
  }
  if (!fromScroll) return;
  const live = liveItem(paper.item.key) || paper.item;
  bar.hidden = statusOf(live) === 'done';
}
function syncDetailIfOpen(paperKey) {
  if (!paperKey || $('detail').hidden || $('detail-body')?.dataset?.key !== paperKey) return;
  openDetail(paperKey);
}
function paintPaperMenuStatus() {
  applyPaperPrefs();
  const live = paper.item ? (liveItem(paper.item.key) || paper.item) : null;
  const doneBtn = $('paper-done');
  if (doneBtn) {
    const isDone = !!(live && statusOf(live) === 'done');
    doneBtn.setAttribute('aria-pressed', String(isDone));
    doneBtn.classList.toggle('on', isDone);
  }
  const rateRow = $('paper-rate-row');
  if (rateRow) {
    const curRate = live ? ratingOf(live) : 0;
    let btns = [...rateRow.querySelectorAll('.menu-star')];
    if (btns.length !== 5) {
      rateRow.textContent = '';
      btns = [];
      for (let n = 1; n <= 5; n++) {
        const b = el('button', {
          class: 'menu-star', type: 'button', 'aria-label': T('{0}점', n),
          'aria-pressed': 'false', text: '★'
        }, rateRow);
        b.addEventListener('click', async () => {
          if (!paper.item || b.disabled) return;
          const pKey = paper.item.key;
          const cur = liveItem(pKey) || paper.item;
          const next = ratingOf(cur) === n ? 0 : n;
          b.disabled = true;
          try {
            const res = await setRating(cur, next);
            if (paper.item && paper.item.key === pKey) paintPaperMenuStatus();
            render({keep: true});
            syncDetailIfOpen(pKey);
            if (!res || !res.held) toast(next ? T('{0}점', next) : '별점을 지웠습니다');
          } catch (err) { toast(err.message); }
          finally { b.disabled = false; }
        });
        btns.push(b);
      }
    }
    btns.forEach((b, i) => {
      const lit = (i + 1) <= curRate;
      b.classList.toggle('on', lit);
      b.setAttribute('aria-pressed', String(curRate === i + 1));
    });
  }
}

/* While there is something to say, it stands where the page would be. */
/* The page number, shown while the pages are moving and for a moment after, so a reader with the
   bar out of the way still knows where they are. */
let pageNowTimer = null;
function showPageNow(on) {
  const now = $('paper-now');
  if (!now) return;
  clearTimeout(pageNowTimer);
  const pageLabel = $('paper-count') ? $('paper-count').textContent : '';
  if (pageLabel) {
    now.textContent = paper.activeSection && paper.viewMode === 'read'
      ? `${pageLabel} · ${paper.activeSection}` : pageLabel;
  }
  if (!on || !now.textContent) { now.hidden = true; return; }
  now.hidden = false;
  now.classList.add('on');
  pageNowTimer = setTimeout(() => { now.classList.remove('on'); }, 2200);
}

function showPaperMessage(on) {
  $('paper-msg').hidden = !on;
  $('paper-stage').hidden = on;
  $('paper-view').hidden = paper.viewMode === 'read';      // a message is put in front of it; what was chosen stays chosen
  if (on) {
    $('paper-article').hidden = true;
    $('paper-progress').hidden = true;
    $('paper-strip').hidden = true;
  } else {
    $('paper-article').hidden = paper.viewMode !== 'read';
    $('paper-progress').hidden = paper.viewMode !== 'read';
    renderPaperStrip();
  }
}

function disconnectNavObserver() {
  if (paper.navObserver) { try { paper.navObserver.disconnect(); } catch (_) {} paper.navObserver = null; }
  paper.navQueue.length = 0;
  paper.navBusy = false;
}

function disconnectArticleObserver() {
  if (paper.artObserver) { try { paper.artObserver.disconnect(); } catch (_) {} paper.artObserver = null; }
  paper.renderedFigs.clear();
  paper.figQueue.length = 0;
  paper.figBusy = false;
}

function leftPaper() {
  if (paper.scrollSaveTimer) keepPlace();      // moved a moment ago
  paper.place = null;
  paper.visit = null;
  $('paper').classList.remove('bare');
  showPageNow(false);
  showMenu(false);
  setPaperInk(false);
  paper.inkUndo = [];
  paper.inkRedo = [];
  paper.lastZoom = 1;
  paper.pages = 0;
  paper.wordCount = 0;
  paper.textPartial = false;
  paper.prevStatus = '';
  paper.bmSig = '';
  paper.hasScrolled = false;
  paper.initialReported = false;
  paper.lastReportedPage = 0;
  paper.finishDismissed = false;
  if ($('paper-finish')) $('paper-finish').hidden = true;
  if ($('paper-eta')) $('paper-eta').hidden = true;
  hideMarkBar({keep: false});
  closePaperOverlays();
  disconnectArticleObserver();
  disconnectNavObserver();
  paper.thumbCache.clear();
  paper.refSort = 'num';
  if (paper.viewer) { paper.viewer.destroy(); paper.viewer = null; }
  paper.bytes = null;   // it is in IndexedDB; holding it in memory too is just weight
  paper.article = null; paper.articlePages = null; paper.pageSizes = null; paper.articlePage = 1; paper.pdfError = false;
  paper.guide = null; paper.guideLoading = false; paper.pins = []; paper.activePin = null; paper.lbFig = null;
  paper.lbOpenedAt = 0; paper.pinOpenedAt = 0; paper.activeCiteKey = ''; paper.activeSection = ''; paper.artLastTop = 0;
  paper.jumpOrigin = null; clearTimeout(paper.jumpTimer); paper.jumpTimer = null; paper.activeJumpId = '';
  paper.jumpSettling = false; paper.jumpLandedTop = 0; paper.jumpLandedPage = 0;
  paper.finds = []; paper.findAt = -1; paper.findNeedle = '';
  paper.localMarks = []; paper.markHints.clear();
  clearArticleHits();
  unwrapArticleMarks();
  resetPaperTranslation();
  const finder = $('paper-finder');
  if (finder) { finder.hidden = true; finder.classList.remove('stepping'); }
  for (const id of ['paper-find-prev', 'paper-find-next']) { const b = $(id); if (b) b.hidden = true; }
  $('paper-back-jump').hidden = true;
  paper.thumbRendered.clear();
  $('paper-view').classList.remove('with-player');
  $('paper-article').classList.remove('with-player');
  $('paper-article').textContent = '';
  $('paper-strip').hidden = true;
  $('paper-strip').textContent = '';
  saveListenPlace();
  if ($('listen').hidden) { if (listen.player) listen.player.stop(); carControls(false); }
  holdScreen(false);
}

/* How far the page is enlarged. As it is, or with no page at all, there is nothing to make smaller. */
function paintZoom(value) {
  paper.lastZoom = value || 1;
  for (const id of ['paper-out', 'paper-zoom-fit']) if ($(id)) $(id).disabled = paper.lastZoom <= 1.001;
}

async function openPaper(item, {at = 0} = {}) {
  setPaperInk(false);
  paper.inkUndo = [];
  paper.inkRedo = [];
  paintZoom(1);
  paper.pages = 0;
  paper.wordCount = 0;
  paper.textPartial = false;
  paper.prevStatus = '';
  paper.bmSig = '';
  paper.hasScrolled = false;
  paper.initialReported = false;
  paper.lastReportedPage = 0;
  paper.finishDismissed = false;
  if ($('paper-finish')) $('paper-finish').hidden = true;
  if ($('paper-eta')) $('paper-eta').hidden = true;
  $('paper-instead').hidden = true;
  if (paper.viewer) { paper.viewer.destroy(); paper.viewer = null; }
  if ($('paper-ink')) $('paper-ink').disabled = true;
  disconnectArticleObserver();
  paper.following = 0;
  paper.bytes = null;
  paper.attachment = null;
  paper.article = null; paper.articlePages = null; paper.pageSizes = null; paper.pdfError = false; paper.unheard = false;
  paper.guide = null; paper.guideLoading = false; paper.pins = []; paper.activePin = null; paper.lbFig = null;
  paper.lbOpenedAt = 0; paper.pinOpenedAt = 0; paper.activeCiteKey = ''; paper.activeSection = ''; paper.artLastTop = 0;
  paper.jumpOrigin = null; clearTimeout(paper.jumpTimer); paper.jumpTimer = null; paper.activeJumpId = '';
  paper.jumpSettling = false; paper.jumpLandedTop = 0; paper.jumpLandedPage = 0;
  paper.finds = []; paper.findAt = -1; paper.findNeedle = '';
  paper.localMarks = []; paper.markHints.clear();
  clearArticleHits();
  unwrapArticleMarks();
  resetPaperTranslation();
  const finder = $('paper-finder');
  if (finder) { finder.hidden = true; finder.classList.remove('stepping'); }
  for (const id of ['paper-find-prev', 'paper-find-next']) { const b = $(id); if (b) b.hidden = true; }
  clearTimeout(paper.scrollSaveTimer); paper.scrollSaveTimer = null;
  $('paper-back-jump').hidden = true;
  paper.navQuery = ''; paper.thumbRendered.clear();
  paper.viewMode = paperViewMode(localStorage.getItem(KEYS.paperMode));
  paper.place = at > 0 ? {page: at} : placeKept(item.key); paper.placeTop = 0;
  paper.articlePage = paper.pdfAt = paper.place.page;
  hideMarkBar({keep: false});
  closePaperOverlays();
  if (paper.marksOf !== item.key) paper.marks = [];
  paper.marksOf = item.key;
  $('paper-jump').hidden = true;
  $('paper-finder').hidden = true;
  showMenu(false);
  $('paper-q').value = '';
  if ($('paper-q-clear')) $('paper-q-clear').hidden = true;
  $('paper-found').textContent = '';
  $('paper-nav-q').value = '';
  paper.text = [];
  const night = nightOn(), sepia = sepiaOn();
  $('paper-view').classList.toggle('night', night);
  $('paper-article').classList.toggle('night', night);
  $('paper-article').classList.toggle('sepia', sepia);
  const trPane = $('paper-tr-pane');
  if (trPane) { trPane.classList.toggle('night', night); trPane.classList.toggle('sepia', sepia); }
  $('paper-night').setAttribute('aria-pressed', String(night));
  $('paper-sepia').setAttribute('aria-pressed', String(sepia));
  applyPaperPrefs();
  const foldedBar = localStorage.getItem(KEYS.barFold) === 'on';
  $('paper-bar').classList.toggle('compact', foldedBar);
  $('paper-bar-fold').setAttribute('aria-expanded', String(!foldedBar));
  paper.item = item;
  listenTo(item);
  // Pressed in the paper before and not answered yet: that is no reason for a dead button in this one.
  for (const id of ['paper-done', 'paper-finish-done']) if ($(id)) $(id).disabled = false;
  if ($('paper-tr-save')) $('paper-tr-save').disabled = trOut.has(item.key);
  // The library offers back whichever of the two a paper was last left in the middle of.
  state.resumeDismissed = false;
  localStorage.setItem(KEYS.last, item.key);
  localStorage.setItem(KEYS.kind, 'read');
  localStorage.setItem(KEYS.lastRead, item.key);
  localStorage.setItem(KEYS.lastReadAt, String(Date.now()));
  $('paper-title').textContent = displayTitleOf(item) || t('논문');
  $('paper-view').textContent = '';
  $('paper-article').textContent = '';
  $('paper-strip').hidden = true;
  $('paper-strip').textContent = '';
  $('paper-view').classList.remove('with-player');
  $('paper-article').classList.remove('with-player');
  $('paper-count').textContent = '';
  $('paper-bar').hidden = true;
  buildPaperModeToggle();
  updateArticleFontButtons();
  $('paper-size').hidden = paper.viewMode !== 'read';
  if ($('paper-ink')) $('paper-ink').hidden = paper.viewMode !== 'pdf';
  setPaperInk(false);
  paper.inkUndo = [];
  paper.inkRedo = [];
  paper.lastZoom = 1;
  paper.pages = 0;
  paper.wordCount = 0;
  paper.textPartial = false;
  paper.prevStatus = '';
  paper.bmSig = '';
  paper.hasScrolled = false;
  paper.initialReported = false;
  paper.lastReportedPage = 0;
  paper.finishDismissed = false;
  if ($('paper-finish')) $('paper-finish').hidden = true;
  if ($('paper-eta')) $('paper-eta').hidden = true;
  openSheet('paper', leftPaper);
  $('paper-sub').scrollLeft = 0;      // from where the paper before had it moved to, now that it can be seen: what is hidden stays put
  paper.visit = {};
  await fetchPaper();
}

/* The file of the paper on the screen, and its words and its marks. When the file would not come it is asked for
   again from here, without closing the paper: what is here of it stays, and a voice that is reading reads on. */
async function fetchPaper({pressed = null, afresh = false} = {}) {
  const {item, visit} = paper, ask = paper.ask = {}, left = () => paper.visit !== visit || paper.ask !== ask;
  paper.missing = '';
  const msg = $('paper-msg');
  showPaperMessage(true);
  msg.textContent = '';
  const waiting = el('p', {class: 'muted small', text: 'PDF를 찾는 중…'}, msg);
  const slow = patience(() => { if (!left()) paperTrouble(stillWaiting(), pressed); });

  let attachment = null;
  try {
    attachment = await attachmentOf(item.key, 'file_meta');
    if (left()) return;
    if (!attachment) throw new Error('이 문헌에는 PDF 첨부가 없습니다.');
    // A mark hangs off the FILE, not off the paper: one hung off the paper is refused.
    paper.attachment = attachment;
    paintInstead(otherFile(attachment.instead));
    /* The voice and the marks do not wait for the page to be drawn, and they are wanted even when
       it cannot be: a paper whose file is out of reach can still be listened to and searched. */
    if (!paper.text.length || (paper.textPartial && !nowPlaying())) readAlong(item, attachment, {afresh}).catch(() => {});
    loadMarks(item).catch(() => {});
    const bytes = await fileBytes(attachment, {onStep: step => { waiting.textContent = t(step); }, onPart: slow.heard, afresh});
    slow.stop();
    if (bytes && bytes.byteLength && item && item.key) {
      noteCachedPaper(item.key);
      DB.get('file_meta', attachment.key).then(m => {
        if (m && !m.paperKey) return DB.put('file_meta', [{...m, paperKey: item.key}]);
      }).catch(() => {});
    }
    waiting.textContent = t('여는 중…');
    const pdfjs = await loadPdfjs();
    if (left()) return;      // the file it waited for is on this phone now, for the next time
    paper.pdfError = false; paper.missing = '';
    showPaperMessage(false);
    if (paper.viewMode === 'read') renderPaperArticle();
    paper.viewer = createViewer({
      root: $('paper-view'), pdfjs,
      onPage: (n, total) => {
        paper.pages = total;
        if (paper.initialReported && n !== paper.lastReportedPage) paper.hasScrolled = true;
        paper.initialReported = true;
        paper.lastReportedPage = n;
        // While the article is read the PDF is on its first page, and nobody is reading that.
        if (paper.viewMode === 'pdf' || !$('paper-count').textContent) reportPaperPage(paper.viewMode === 'pdf' ? n : paper.articlePage, total);
      },
      onZoom: paintZoom,
      /* Words held: the bar comes up under them. Nothing held: it goes away again. */
      onSelect: picked => { if (picked) drawMarkBar('picked', picked); else if (paper.mode === 'picked') hideMarkBar(); },
      /* A tap on a mark already made is about that mark. */
      onMarkTap: (mark, hit) => {
        markTapped = Date.now();
        const localRow = !mark.key ? paper.localMarks.find(r => {
          const p = markPlace(r);
          return p && p.page === mark.page && p.text === mark.text && JSON.stringify(p.rects) === JSON.stringify(mark.rects);
        }) : null;
        drawMarkBar('made', {...hit, mark: localRow ? {...mark, localRow} : mark});
      },
      /* A tap on an in-text Fig. / Table / Reference citation link opens the pinned figure or citation popover. */
      onLinkTap: (link) => { markTapped = Date.now(); handlePaperLinkTap(link); },
      /* Apple Pencil / pen freehand stroke completed in PDF view -> native Zotero ink annotation. */
      onInk: stroke => { makeInk(stroke); }
    });
    const deferredOpen = paper.viewMode === 'read';
    if (typeof paper.viewer.setHideLineNumbers === 'function') paper.viewer.setHideLineNumbers(lineNumsHidden());
    await paper.viewer.open(bytes.slice(0), {...PDF_ASSETS, deferDraw: deferredOpen});   // pdf.js takes the buffer over; the kept copy must survive
    if (left()) return;
    paper.bytes = bytes;
    if ($('paper-ink')) $('paper-ink').disabled = false;
    // If the reader switched from Read -> PDF while pdf.js was opening, render the visible pages now.
    if (deferredOpen && paper.viewMode === 'pdf') paper.viewer.resize();
    // The marks go on after the pages exist to put them on; they may have arrived while it loaded.
    if (paper.marks.length || paper.localMarks.length) syncPaperMarks();
    placeHeld().catch(() => {});
    const back = paper.articlePage;      // where it was left, or where its words have been read to since
    paper.pdfAt = paper.viewMode === 'pdf' && back > 1 ? paper.viewer.goto(back, {smooth: false}) : back;
    // Extract figures, tables, references, outline & mobile-readable article asynchronously.
    buildPaperGuide(item).catch(() => {});
    /* A gesture nobody knows about is a gesture nobody has, and a long press on a PDF has never
       done anything on this phone before. Said once, the first time a page is drawn, and never
       again — the library's own tip is written the same way. */
    if (paper.viewMode === 'pdf' && !localStorage.getItem(KEYS.markTip)) {
      localStorage.setItem(KEYS.markTip, 'off');
      toast('글자를 길게 누르면 줄을 그을 수 있습니다');
    }
  } catch (error) {
    if (!left()) paperTrouble(error, pressed);
  } finally { slow.stop(); }
}

function reportPaperPage(n, total) {
  const page = Math.max(1, Math.round(Number(n) || 1));
  const known = Math.round(Number(total) || paper.pages || 0);
  const pages = known > 0 ? Math.max(page, known) : 0;
  if (pages) paper.pages = pages;
  const label = pages ? `${page} / ${pages}` : `${page}`;
  $('paper-count').textContent = label;
  $('paper-now').textContent = label;
  if ($('paper').classList.contains('bare')) showPageNow(true);
  const slider = $('paper-slider');
  if (pages) slider.max = String(pages);
  slider.value = String(page);
  const jumpNum = $('paper-jump-num');
  if (jumpNum) {
    if (pages) jumpNum.max = String(pages);
    if (document.activeElement !== jumpNum) jumpNum.value = String(page);
  }
  $('paper-jump-at').textContent = label;
  paintBookmarkUI();
  updatePaperEta(page, pages);
  maybeShowFinishBanner(page, pages, {fromScroll: !!(paper.hasScrolled && !paper.jumpOrigin && !paper.jumpSettling)});
  if (paper.item) {
    localStorage.setItem(KEYS.page + paper.item.key, String(page));
    if (pages) localStorage.setItem(KEYS.of + paper.item.key, String(pages));
  }
  highlightNearStripFigures();
  if (paper.viewMode === 'pdf') {
    syncActiveJumpUI();
    if (paper.trOpen && Date.now() > paper.trSyncLock) syncTrToPage(page);
    if (paper.jumpOrigin && !paper.jumpSettling && paper.jumpLandedPage && Math.abs(page - paper.jumpLandedPage) > 1) {
      paper.jumpOrigin = null;
      $('paper-back-jump').hidden = true;
    }
  }
}

/* Said for as long as the paper is open: what is on the screen, or read aloud, is not the paper's own file. */
function paintInstead(said) {
  if (!said) return;
  $('paper-instead').textContent = said;
  $('paper-instead').hidden = false;
}
/* The player on the PDF screen: the same one the transcript uses, so a paper carries on from
   where it was left whichever screen it is read on. */
async function readAlong(item, attachment, told) {
  const visit = paper.visit, ask = paper.askWords = {}, left = () => paper.visit !== visit || paper.askWords !== ask;
  paper.unheard = false;
  /* Being read already in the Mac's voice (its PDF was opened from the listening screen), it is read on as it is, and
     that voice has the whole of the paper: it can be stopped from here at once, whether the words come or not. */
  const macReads = () => {
    if (listen.saying !== 'mac' || !listen.baked || !listen.player) return false;
    startVoiceBar(readRate());
    return true;
  };
  macReads();
  const engine = speechEngine(window);
  if (!engine.available() || !attachment) return;
  let text = '', onlyAbstract = false, instead = '';
  try { ({text, onlyAbstract, instead = ''} = await bodyToRead(item, told)); } catch (error) {
    if (left()) return;
    paper.unheard = !!error.offline;
    if (!macReads()) sayNoVoice(true);
    return;
  }
  if (left()) return;
  listen.instead = instead;
  if (!attachment.instead) paintInstead(otherWords(instead));

  listen.paper = readable(text, {title: displayTitleOf(item)});
  listen.list = readingUnits(listen.paper, {captions: false});
  paper.text = readingUnits(listen.paper, {captions: true});   // captions included: a figure is worth finding
  paper.textPartial = !!onlyAbstract;
  paper.wordCount = paper.text.reduce((acc, u) => acc + String(u.text || '').split(/\s+/).filter(Boolean).length, 0);
  if (paper.pages > 1) updatePaperEta(currentPaperPage(), paper.pages);
  if ($('paper-finder') && !$('paper-finder').hidden && $('paper-q').value) findInPaper($('paper-q').value);
  if (!paper.articlePages) {
    if (!paper.guide) paper.guide = extractPaperGuide([], {readablePaper: listen.paper});
    paper.article = buildArticle([], {
      title: displayTitleOf(item), authors: authorsOf(item), venue: venueOf(item),
      year: yearOf(item), abstract: clean(item.data.abstractNote),
      guide: paper.guide, readablePaper: listen.paper
    });
    if (paper.pdfError) offerArticleFallback();
    else if (!$('paper-stage').hidden && paper.viewMode === 'read') renderPaperArticle();
  }
  if (!listen.list.length) return;
  const rate = Number(localStorage.getItem(KEYS.rate)) || 1;
  if (macReads()) return;
  const lang = paperLanguage(listen.list);
  listen.engine = engine;
  listen.voices = engine.voices();
  const chosen = pickVoice(listen.voices, lang, localStorage.getItem(KEYS.voice + lang) || '');
  listen.saying = 'raw';
  listen.bakedMarks = [];
  const start = standinStart(item.key, listen.list.length);
  listen.savedAt = start.savedAt;
  listen.savedPct = start.savedPct;
  listen.standin = wantsMac() && (!!start.savedBaked || start.savedPct > 0);   // until findBaked() has looked
  listen.standinAt = start.at;
  if (listen.player) listen.player.stop();
  listen.player = createPlayer({engine, rate, volume: readVolume(), lang: chosen ? chosen.lang : lang,
    voiceURI: chosen ? chosen.voiceURI : '', onChange: event => paintReading(event.state, event.type)});
  listen.player.load(listen.list, {at: start.at});
  startVoiceBar(rate);
  /* And the Mac's own voice if this paper has been baked. The phone's voice is the stand-in that
     can start at once; the file is what the papers were baked for, and it was reachable from the
     listening screen alone — which is not where this library is read. */
  if (listen.baked) { listen.baked.release(); listen.baked = null; }
  if (!wantsMac()) return;
  startSeeking();
  seekBaked().catch(() => {});
}

function clearArticleHits() {
  const host = $('paper-article');
  if (!host) return;
  for (const mark of [...host.querySelectorAll('mark.art-hit')]) {
    const parent = mark.parentNode;
    if (!parent) continue;
    parent.replaceChild(document.createTextNode(mark.textContent || ''), mark);
    try { parent.normalize(); } catch (_) {}
  }
}

function highlightArticleHit(block, needle) {
  clearArticleHits();
  if (!block || !needle) return;
  const low = needle.toLowerCase();
  const walker = document.createTreeWalker(block, 4 /* SHOW_TEXT */);
  const nodes = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    // Walk prose text nodes only — never split inside clickable figure or citation buttons.
    if (node.parentElement && node.parentElement.closest('button, a')) continue;
    nodes.push(node);
  }
  for (const node of nodes) {
    const raw = node.nodeValue || '';
    const idx = raw.toLowerCase().indexOf(low);
    if (idx < 0) continue;
    const before = raw.slice(0, idx);
    const match = raw.slice(idx, idx + needle.length);
    const after = raw.slice(idx + needle.length);
    const frag = document.createDocumentFragment();
    if (before) frag.appendChild(document.createTextNode(before));
    el('mark', {class: 'art-hit', text: match}, frag);
    if (after) frag.appendChild(document.createTextNode(after));
    node.parentNode.replaceChild(frag, node);
    break;
  }
}

function closeFinder() {
  clearArticleHits();
  paper.finds = [];
  paper.findAt = -1;
  paper.findNeedle = '';
  const pq = $('paper-q');
  if (pq && document.activeElement === pq && typeof pq.blur === 'function') pq.blur();
  const box = $('paper-finder');
  if (box) { box.hidden = true; box.classList.remove('stepping'); }
  for (const id of ['paper-find-prev', 'paper-find-next']) { const b = $(id); if (b) b.hidden = true; }
}

function jumpToFindHit(index) {
  const hits = paper.finds || [];
  if (!hits.length) return;
  const at = ((index % hits.length) + hits.length) % hits.length;
  paper.findAt = at;
  const hit = hits[at];
  const box = $('paper-finder');
  if (box) box.classList.add('stepping');
  $('paper-hits').textContent = `${at + 1} / ${hits.length}`;
  for (const id of ['paper-find-prev', 'paper-find-next']) { const b = $(id); if (b) b.hidden = hits.length <= 1; }
  rememberJumpOrigin();
  if (paper.viewMode === 'read' && hit.blockId && !$('paper-article').hidden) {
    const target = $('paper-article').querySelector(`[data-block-id="${hit.blockId}"]`);
    if (target) {
      scrollArticleToElement(target);
      highlightArticleHit(target, paper.findNeedle);
      return;
    }
  }
  gotoPaperPage(hit.page);
}

/* Finding a word in the paper without a text layer: the sentences Zotero indexed each know which
   page they came from, so a match is a page to turn to. */
const findNeedleOf = q => repairLigatures(String(q || '')).trim().toLowerCase();
function findInPaper(query) {
  const list = $('paper-found');
  list.textContent = '';
  clearArticleHits();
  const box = $('paper-finder');
  if (box) box.classList.remove('stepping');
  for (const id of ['paper-find-prev', 'paper-find-next']) { const b = $(id); if (b) b.hidden = true; }
  paper.finds = [];
  paper.findAt = -1;
  const needle = findNeedleOf(query);
  paper.findNeedle = needle;
  const artBlocks = [];
  if (paper.article) {
    if (paper.article.abstract) artBlocks.push({page: 1, text: paper.article.abstract, blockId: 'art-abs'});
    for (const sec of paper.article.sections || []) {
      for (const b of sec.blocks || []) artBlocks.push({page: b.page || sec.page || 1, text: b.text, blockId: b.id});
    }
  }
  const source = (paper.viewMode === 'read' && artBlocks.length)
    ? artBlocks : (paper.text.length ? paper.text : artBlocks);
  if (!source.length) { $('paper-hits').textContent = t('본문 색인이 없습니다'); return; }
  if (needle.length < 2) { $('paper-hits').textContent = ''; return; }
  const hits = [];
  for (const unit of source) {
    const at = unit.text.toLowerCase().indexOf(needle);
    if (at < 0) continue;
    hits.push({page: unit.page, at, text: unit.text, blockId: unit.blockId || ''});
    if (hits.length >= 80) break;
  }
  paper.finds = hits;
  $('paper-hits').textContent = hits.length ? T('{0}곳', `${hits.length}${hits.length >= 80 ? '+' : ''}`) : t('없음');
  hits.forEach((hit, idx) => {
    const row = el('button', {class: 'found', type: 'button'}, list);
    el('span', {class: 'muted small page', text: T('{0}쪽', hit.page)}, row);
    const line = el('span', {class: 'found-text'}, row);
    const from = Math.max(0, hit.at - 40);
    el('span', {text: (from ? '…' : '') + hit.text.slice(from, hit.at)}, line);
    el('b', {text: hit.text.slice(hit.at, hit.at + needle.length)}, line);
    el('span', {text: hit.text.slice(hit.at + needle.length, hit.at + needle.length + 70) + '…'}, line);
    row.addEventListener('click', () => jumpToFindHit(idx));
  });
}

/* The bar under the page, with a voice or without: then it has nothing to start, no speed, and no time left either,
   which would be that of the paper before. */
function showVoiceBar(voice) {
  for (const id of ['paper-left', 'paper-prev', 'paper-play', 'paper-next', 'paper-rate']) $(id).hidden = !voice;
  $('paper-bar').classList.toggle('voiceless', !voice);
  $('paper-where').parentElement.classList.toggle('tells', !voice);
  $('paper-bar').hidden = false;
}
/* With the voice that `listen.player` has. */
function startVoiceBar(rate) {
  buildRates(rate, $('paper-rate'));
  showVoiceBar(true);
  $('paper-view').classList.add('with-player');
  $('paper-article').classList.add('with-player');
  paintReading(listen.player.state());
}
/* Silence with no explanation reads as a broken button, so the PDF screen says why there is no
   voice on this paper. */
function sayNoVoice(unindexed) {
  showVoiceBar(false);
  $('paper-where').textContent = paper.unheard ? t('신호가 없어 본문을 가져오지 못했습니다')
    : unindexed
    ? t('본문 색인이 없어 읽어 줄 수 없습니다. 맥에서 PDF를 한 번 열고 동기화하세요.')
    : t('이 논문은 읽어 줄 수 없습니다.');
}

/* Drawn, and on their way to Zotero: the paper may be left, and opened again, before that is heard of. And those that
   waited, by the row they waited in, and were rubbed out here: one of them may just have been on its way. */
const marksOut = new Set(), rubbedOut = new Set();
/* One that waits and never got away is out of the queue, and that is that. But one that has set out may be there, or get there
   yet: what is written down then is that it is to go, and as nobody here has heard its name, how it looks. It is asked for once
   the other has been heard of, or when the app is opened the next time. */
async function rubOut(id) {
  const change = underway.get(id), back = change ? change.back : onItsWay.id === id ? onItsWay.back : null;
  rubbedOut.add(id);
  const drawn = change ? change.write : await Waiting.get(id);
  if (drawn && drawn.kind !== 'pick' && (back || drawn.out || drawn.look)) {
    const known = [clean(drawn.value.annotationComment)];
    const [off] = putDown([{kind: 'unmark', key: drawn.key, known, value: {key: '', version: 0, mark: drawn.value}}]);
    seeIn(off, async ({value}) => {
      const it = await Promise.resolve(back).then(got => (got && got.answer) || value, () => null);     // refused: there is none
      return it && forgetMark(it, known);
    }).then(({answer}) => { if (answer) { toast(answer); return showLeftAlone(); } }).catch(() => {});
    await atMost(off.down, DOWN_BY);
  }
  return dropQueued(row => row.id === id);
}

/* Overlay unsent offline annotation writes (adds, deletes, recolours, memo edits) so reloading a
   paper while still offline preserves every pending change. */
export async function applyPendingMarks(attachmentKey = (paper.attachment && paper.attachment.key) || '') {
  const going = [...marksOut].filter(mark => mark.data.parentItem === attachmentKey
    && !paper.localMarks.includes(mark) && !paper.marks.some(sameMark(mark.data)));
  if (going.length) { paper.localMarks = [...paper.localMarks, ...going]; syncPaperMarks(); }
  const visit = paper.visit, queue = await heldWrites().catch(() => []);
  if (!queue.length || paper.visit !== visit) return;
  const unmarks = new Set(), nameless = [];
  const recolours = new Map();
  const comments = new Map();
  const queuedMarks = [];
  for (const row of queue) {
    if (row.kind === 'unmark' && row.value && row.value.key) unmarks.add(row.value.key);
    else if (row.kind === 'unmark' && row.value && row.value.mark) nameless.push(looksLike(row.value.mark));
    else if (row.kind === 'recolour' && row.value && row.value.key && row.value.colour) recolours.set(row.value.key, row.value.colour);
    else if (row.kind === 'comment' && row.value && row.value.key) comments.set(row.value.key, String(row.value.comment ?? ''));
    else if ((row.kind === 'mark' || row.kind === 'pick') && row.value && attachmentKey && row.value.parentItem === attachmentKey) queuedMarks.push(row);
  }
  let changed = false;
  if (paper.marks.length && (unmarks.size || nameless.length || recolours.size || comments.size)) {
    const nextMarks = [];
    for (const m of paper.marks) {
      if (unmarks.has(m.key) || nameless.some(like => like(m))) { changed = true; continue; }
      let cur = m;
      if (recolours.has(m.key) && cur.data?.annotationColor !== recolours.get(m.key)) {
        cur = {...cur, data: {...cur.data, annotationColor: recolours.get(m.key)}};
        changed = true;
      }
      if (comments.has(m.key) && (cur.data?.annotationComment ?? '') !== comments.get(m.key)) {
        cur = {...cur, data: {...cur.data, annotationComment: comments.get(m.key)}};
        changed = true;
      }
      nextMarks.push(cur);
    }
    paper.marks = nextMarks;
  }
  if (attachmentKey && queuedMarks.length) {
    const haveIds = new Set(paper.localMarks.map(m => m._queueId).filter(Boolean));
    const haveSorts = new Set([
      ...paper.marks.map(m => m.data && m.data.annotationSortIndex),
      ...paper.localMarks.map(m => m.data && m.data.annotationSortIndex)
    ].filter(Boolean));
    const added = [];
    for (const row of queuedMarks) {
      if (row.id && haveIds.has(row.id)) continue;
      const si = row.value.annotationSortIndex;
      if (si && haveSorts.has(si)) continue;
      added.push(Object.assign(asItem(row.value), {_queueId: row.id}));
      if (row.id) haveIds.add(row.id);
      if (si) haveSorts.add(si);
    }
    if (added.length) {
      paper.localMarks = [...paper.localMarks, ...added];
      changed = true;
    }
  }
  if (changed) syncPaperMarks();
}

/* The marks made in Zotero, laid over the page. Fetched only when the PDF screen did not come
   from the paper's own screen, which has them already. */
async function loadMarks(item) {
  const attKey = (paper.attachment && paper.attachment.key) || '';
  if (paper.marks.length) {
    await applyPendingMarks(attKey);
    return;
  }
  /* What this phone knew of goes on at once, with what is still waiting to be sent on top of it, so a
     paper opened in a tunnel has its marks. Zotero's answer takes its place when it comes — unless a
     mark has been made or rubbed out here meanwhile, which that answer set out too early to know of. */
  const visit = paper.visit, left = () => paper.visit !== visit;
  let shown = paper.marks;
  const show = rows => {
    const marks = rows.filter(row => row.data.itemType === 'annotation');
    if (left() || paper.marks !== shown || !marks.length) return;
    paper.marks = marks;
    syncPaperMarks();
  };
  show(await heldChildren(item.key).catch(() => []));
  if (left()) return;
  if (paper.marks.length) await applyPendingMarks(attKey);
  shown = paper.marks;
  try {
    show(await askChildren(item.key, patiently()));
  } finally {
    if (!left()) await applyPendingMarks(attKey);
  }
}


/* ---------- 줄 긋기 ---------- */
/* A mark made here is the same object Zotero would have made, so the Mac shows it in the sidebar,
   exports it with the paper and reads it back in the reader: a child item of the PDF, its place in
   the page's own coordinates, its colour one of Zotero's eight. It goes to api.zotero.org, and the
   Mac is told by the streaming API that the library moved — which is why a highlight made on a
   train is on the desk a few seconds later rather than at the next sync.

   The words are the phone's own selection. A long press puts the handles on the page, and this bar
   stands under them: under rather than over, because iOS puts its own 복사 bar above a selection
   and two bars in one place is one too many. */
/* When a mark was last tapped, so the tap that opened the bar is not also read as a tap on the
   page. The two listeners are far apart — one is the viewer's, one is the screen's — and a click
   follows a touch by a few milliseconds. */
let markTapped = 0;
const MARK_NAMES = [['yellow', '노랑'], ['red', '빨강'], ['green', '녹색'], ['blue', '파랑'],
                    ['purple', '보라'], ['magenta', '자홍'], ['orange', '주황'], ['gray', '회색']];
const markKind = () => (KINDS.includes(localStorage.getItem(KEYS.markKind)) ? localStorage.getItem(KEYS.markKind) : 'highlight');
const markColour = () => (isColour(localStorage.getItem(KEYS.markColour)) ? localStorage.getItem(KEYS.markColour) : DEFAULT_COLOUR);

/* Of the marks at hand, those of the file that is open: a line is drawn on nothing else, and rubbed out of nothing else. */
const marksHere = () => paper.marks.filter(row => paper.attachment && row.data && row.data.parentItem === paper.attachment.key);
/* Merge server-persisted marks with optimistic / offline marks drawn in this session so both
   PDF view and Mobile Article view always reflect the exact same set of highlights and underlines. */
function allPaperMarks() {
  const live = marksHere();
  const liveKeys = new Set(live.map(m => m.key).filter(Boolean));
  const liveSorts = new Set(live
    .filter(m => m.data && m.data.annotationType !== 'ink')
    .map(m => m.data.annotationSortIndex).filter(Boolean));
  const liveInkPos = new Set(live
    .filter(m => m.data && m.data.annotationType === 'ink')
    .map(m => m.data.annotationPosition).filter(Boolean));
  const locals = (paper.localMarks || []).filter(m => {
    if (m.key && liveKeys.has(m.key)) return false;
    // Ink strokes on the same horizontal line share an annotationSortIndex, so dedupe ink by exact path payload.
    if (m.data && m.data.annotationType === 'ink') {
      const pos = m.data.annotationPosition;
      return !(pos && liveInkPos.has(pos));
    }
    const si = m.data && m.data.annotationSortIndex;
    if (si && liveSorts.has(si)) return false;
    return true;
  });
  return [
    ...live.map(row => ({row, localIdx: -1})),
    ...locals.map((row, idx) => ({row, localIdx: idx}))
  ];
}

function syncPaperMarks() {
  const combined = allPaperMarks().map(x => x.row);
  if (paper.viewer) paper.viewer.setMarks(combined);
  paintArticleMarks();
}

const normArtStr = s => normalizeRun(markText(s)).text
  .replace(/\u00ad/g, '')
  .replace(/[\u2018\u2019\u2032]/g, "'")
  .replace(/[\u201C\u201D\u2033]/g, '"')
  .replace(/\s+/g, ' ')
  .trim()
  .toLowerCase();

function compactArtStr(low) {
  const chars = [];
  const map = [];
  for (let i = 0; i < low.length; i++) {
    const folded = low[i].normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    for (let j = 0; j < folded.length; j++) {
      const ch = folded[j];
      if (/[\p{L}\p{N}]/u.test(ch)) { chars.push(ch); map.push(i); }
    }
  }
  return {text: chars.join(''), map};
}

function collectBlockTextNodes(root) {
  const out = [];
  const walk = (node, inInteractive) => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 3) {
        if (child.nodeValue) out.push({node: child, inInteractive});
      } else if (child.nodeType === 1) {
        const tag = String(child.tagName || '').toUpperCase();
        walk(child, inInteractive || tag === 'BUTTON' || tag === 'A');
      }
    }
  };
  walk(root, false);
  return out;
}

function unwrapArticleMarks(host = $('paper-article')) {
  if (!host) return;
  let guard = 0;
  while (guard++ < 400) {
    const marks = [...host.querySelectorAll('mark.art-mark')];
    if (!marks.length) break;
    const leaves = marks.filter(m => !m.querySelector('mark.art-mark'));
    for (const mark of (leaves.length ? leaves : marks)) {
      const parent = mark.parentNode;
      if (!parent) continue;
      while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
      parent.removeChild(mark);
      try { parent.normalize(); } catch (_) {}
    }
  }
}

function wrapArticleMarkInBlock(block, text, meta, {contextBefore = '', contextAfter = ''} = {}) {
  const needle = normArtStr(text);
  if (!needle) return false;
  const entries = collectBlockTextNodes(block);
  if (!entries.length) return false;

  const chars = [];
  const refs = [];
  for (const entry of entries) {
    const norm = normalizeRun(entry.node.nodeValue || '');
    for (let k = 0; k < norm.text.length; k++) {
      let ch = norm.text[k];
      if (ch === '\u00ad') continue;
      if (/[\u2018\u2019\u2032]/.test(ch)) ch = "'";
      else if (/[\u201C\u201D\u2033]/.test(ch)) ch = '"';
      else if (/\s/.test(ch)) ch = ' ';
      if (ch === ' ' && (!chars.length || chars[chars.length - 1] === ' ')) continue;
      const rawIdx = norm.map[k];
      chars.push(ch);
      refs.push({node: entry.node, inInteractive: entry.inInteractive, rawStart: rawIdx, rawEnd: rawIdx + 1});
    }
  }
  while (chars.length && chars[chars.length - 1] === ' ') { chars.pop(); refs.pop(); }
  const low = chars.join('').toLowerCase();
  if (!low) return false;

  const allMatches = (hay, want) => {
    const hits = [];
    let pos = 0;
    while (hits.length < 32) {
      const at = hay.indexOf(want, pos);
      if (at < 0) break;
      hits.push({start: at, end: at + want.length});
      pos = at + 1;
    }
    return hits;
  };
  const beforeC = contextBefore ? compactArtStr(normArtStr(contextBefore)).text : '';
  const afterC = contextAfter ? compactArtStr(normArtStr(contextAfter)).text : '';
  const pickBest = hits => {
    if (!hits.length) return null;
    if (hits.length === 1 || (!beforeC && !afterC)) return hits[0];
    let best = hits[0], bestScore = -1;
    for (const h of hits) {
      let score = 0;
      if (beforeC) {
        const left = compactArtStr(low.slice(Math.max(0, h.start - 64), h.start)).text;
        for (let i = 1; i <= Math.min(left.length, beforeC.length); i++) {
          if (left[left.length - i] === beforeC[beforeC.length - i]) score += 2;
          else break;
        }
      }
      if (afterC) {
        const right = compactArtStr(low.slice(h.end, h.end + 64)).text;
        for (let i = 0; i < Math.min(right.length, afterC.length); i++) {
          if (right[i] === afterC[i]) score += 2;
          else break;
        }
      }
      if (score > bestScore) { bestScore = score; best = h; }
    }
    return best;
  };

  let chosen = pickBest(allMatches(low, needle));
  if (!chosen) {
    const cNeedle = compactArtStr(needle).text;
    if (cNeedle.length >= 2) {
      const cHay = compactArtStr(low);
      const hits = allMatches(cHay.text, cNeedle).map(h => ({
        start: cHay.map[h.start],
        end: cHay.map[h.end - 1] + 1
      }));
      chosen = pickBest(hits);
    }
  }
  if (!chosen) return false;

  const byNode = new Map();
  for (let i = chosen.start; i < chosen.end; i++) {
    const ref = refs[i];
    if (!ref || ref.inInteractive) continue;
    const prev = byNode.get(ref.node);
    if (prev) {
      if (ref.rawStart < prev.rawStart) prev.rawStart = ref.rawStart;
      if (ref.rawEnd > prev.rawEnd) prev.rawEnd = ref.rawEnd;
    } else {
      byNode.set(ref.node, {node: ref.node, rawStart: ref.rawStart, rawEnd: ref.rawEnd});
    }
  }
  const slices = [...byNode.values()];
  if (!slices.length) return false;

  for (let i = slices.length - 1; i >= 0; i--) {
    const {node, rawStart, rawEnd} = slices[i];
    const parent = node.parentNode;
    if (!parent) continue;
    const raw = String(node.nodeValue || '');
    const s = Math.max(0, Math.min(raw.length, rawStart));
    const e = Math.max(s, Math.min(raw.length, rawEnd));
    if (e <= s) continue;
    const before = raw.slice(0, s);
    const mid = raw.slice(s, e);
    const after = raw.slice(e);
    const frag = document.createDocumentFragment();
    if (before) frag.appendChild(document.createTextNode(before));
    const mark = document.createElement('mark');
    mark.className = meta.kind === 'underline' ? 'art-mark underline' : 'art-mark';
    if (meta.hasNote) mark.classList.add('has-note');
    mark.style.setProperty('--mark', meta.colour);
    if (meta.key) mark.dataset.markKey = meta.key;
    else if (meta.localIdx >= 0) mark.dataset.localIdx = String(meta.localIdx);
    if (meta.title) mark.title = meta.title;
    mark.textContent = mid;
    frag.appendChild(mark);
    if (after) frag.appendChild(document.createTextNode(after));
    parent.replaceChild(frag, node);
  }
  return true;
}

function paintArticleMarks() {
  const host = $('paper-article');
  if (!host || !host.querySelector('.art-inner')) return;
  unwrapArticleMarks(host);
  const items = allPaperMarks();
  if (!items.length) return;
  const blocks = [...host.querySelectorAll('.art-p, .art-title, .art-h2, .art-h3')];
  if (!blocks.length) return;

  for (const {row, localIdx} of items) {
    const place = markPlace(row);
    if (!place) continue;
    const text = markText(place.text || (row.data && row.data.annotationText) || '');
    if (!text || text.length < 2) continue;
    const kind = place.kind === 'underline' ? 'underline' : 'highlight';
    const colour = isColour(place.colour) ? place.colour.toLowerCase() : DEFAULT_COLOUR;
    const comment = clean((row.data && row.data.annotationComment) || '');
    const sortIdx = String((row.data && row.data.annotationSortIndex) || '');
    const hint = (place.key && paper.markHints.get(place.key))
      || (sortIdx && paper.markHints.get(sortIdx)) || (row.data && row.data.find) || null;
    const meta = {
      key: place.key || '',
      localIdx,
      kind,
      colour,
      hasNote: !!comment,
      title: comment || text.slice(0, 120)
    };
    const tried = new Set();
    const tryList = list => {
      for (const b of list) {
        if (!b || tried.has(b)) continue;
        tried.add(b);
        if (wrapArticleMarkInBlock(b, text, meta, hint || {})) return true;
      }
      return false;
    };
    if (hint && hint.blockId) {
      const exact = blocks.find(b => b.dataset && b.dataset.blockId === hint.blockId);
      if (exact && tryList([exact])) continue;
    }
    const samePage = blocks.filter(b => Number(b.dataset && b.dataset.page) === place.page);
    if (samePage.length && tryList(samePage)) continue;
    const nearPage = blocks.filter(b => {
      const p = Number(b.dataset && b.dataset.page) || 0;
      return p === place.page - 1 || p === place.page + 1;
    });
    if (nearPage.length && tryList(nearPage)) continue;
    tryList(blocks);
  }
}

function findMarkForElement(markEl) {
  if (!markEl || !markEl.dataset) return null;
  const key = markEl.dataset.markKey || '';
  if (key) {
    const row = paper.marks.find(r => r.key === key);
    const place = row ? markPlace(row) : null;
    return place ? {...place, comment: clean((row.data && row.data.annotationComment) || '')} : null;
  }
  const lIdx = Number(markEl.dataset.localIdx);
  if (Number.isInteger(lIdx) && lIdx >= 0) {
    const found = allPaperMarks().find(x => x.localIdx === lIdx);
    const row = found && found.row;
    const place = row ? markPlace(row) : null;
    return place ? {...place, localRow: row, comment: clean((row.data && row.data.annotationComment) || '')} : null;
  }
  return null;
}

function readArticleSelection() {
  const host = $('paper-article');
  if (!host || host.hidden) return null;
  const sel = window.getSelection && window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const text = markText(String(sel));
  if (!text) return null;
  let range = null;
  try { range = sel.getRangeAt(0); } catch (_) { return null; }
  if (!range) return null;
  const common = range.commonAncestorContainer;
  const commonEl = common && common.nodeType === 1 ? common : (common && common.parentNode);
  if (!commonEl || !host.contains(commonEl)) return null;
  const rect = range.getBoundingClientRect ? range.getBoundingClientRect() : null;
  if (!rect || (!rect.width && !rect.height)) return null;

  const startEl = range.startContainer && range.startContainer.nodeType === 1
    ? range.startContainer : (range.startContainer && range.startContainer.parentElement);
  const pageNode = (startEl && typeof startEl.closest === 'function' && startEl.closest('[data-page]'))
    || (commonEl && typeof commonEl.closest === 'function' && commonEl.closest('[data-page]'));
  const blockNode = (startEl && typeof startEl.closest === 'function' && startEl.closest('.art-p, .art-title, .art-h2, .art-h3'))
    || (commonEl && typeof commonEl.closest === 'function' && commonEl.closest('.art-p, .art-title, .art-h2, .art-h3'));
  const page = Number(pageNode && pageNode.dataset && pageNode.dataset.page) || paper.articlePage || 1;
  const blockId = (blockNode && blockNode.dataset && blockNode.dataset.blockId) || '';

  let contextBefore = '', contextAfter = '';
  if (blockNode && typeof document.createRange === 'function') {
    try {
      if (blockNode.contains(range.startContainer)) {
        const beforeR = document.createRange();
        beforeR.setStart(blockNode, 0);
        beforeR.setEnd(range.startContainer, range.startOffset);
        contextBefore = markText(String(beforeR)).slice(-48);
      }
    } catch (_) {}
    try {
      if (blockNode.contains(range.endContainer)) {
        const afterR = document.createRange();
        afterR.setStart(range.endContainer, range.endOffset);
        afterR.setEnd(blockNode, blockNode.childNodes.length);
        contextAfter = markText(String(afterR)).slice(0, 48);
      }
    } catch (_) {}
  }

  const canAnnotate = !!(paper.attachment && paper.viewer && !paper.pdfError);
  return {
    text, page, blockId, contextBefore, contextAfter, at: rect, rects: [],
    fromArticle: true, articleOnly: !canAnnotate
  };
}

/* The bar goes, and what it was about is KEPT. Pressing one of its buttons is a tap outside the
   selection, which is also the gesture that collapses one: iOS may report the selection gone
   before the button's click has been delivered. Holding what was selected means the press does
   what it looks like it does either way. It is forgotten when the screen or the paper changes. */
let markTrAbort = null, markEditor = null;
function hideMarkBar({keep = true, saving = false} = {}) {
  if (markEditor) {
    if (keep && clean(markEditor.input.value)) return;
    markEditor.close(saving);
    markEditor = null;
  }
  if (markTrAbort) { try { markTrAbort.abort(); } catch (_) {} markTrAbort = null; }
  paper.mode = '';
  if (!keep) { paper.picked = null; paper.tapped = null; }
  const bar = $('paper-mark');
  if (!bar) return;
  if (floating && floating.anchor && bar.contains(floating.anchor)) closeFloat();
  delete bar.dataset.tr;
  if (bar.hidden) return;
  bar.hidden = true;
  bar.textContent = '';
}

/* Where the bar goes: centred under what it is about, brought inside the screen at both edges, and
   put above instead when there is no room below — the foot of the screen is where the player is. */
export function barPlace({at = {}, bar = {}, room = {}} = {}) {
  const width = Number(bar.width) || 240, height = Number(bar.height) || 44;
  const across = Number(room.width) || 390, down = Number(room.height) || 700;
  const edge = 8;
  const middle = (Number(at.left) + Number(at.right)) / 2;
  const left = Number.isFinite(middle) ? middle - width / 2 : (across - width) / 2;
  let top = (Number(at.bottom) || 0) + 12;
  if (top + height > down - 12) top = (Number(at.top) || 0) - height - 12;
  return {
    left: Math.round(Math.min(Math.max(edge, left), Math.max(edge, across - width - edge))),
    top: Math.round(Math.min(Math.max(edge, top), Math.max(edge, down - height - edge)))
  };
}

function listenFromParagraph(page, text) {
  if (!listen.player || !listen.list.length) return;
  const p = Number(page) || 0;
  const head = clean(text).slice(0, 48).toLowerCase();
  let idx = listen.list.findIndex(u => (!p || u.page === p) && head.includes(clean(u.text).slice(0, 24).toLowerCase()));
  if (idx < 0 && p) idx = listen.list.findIndex(u => u.page === p);
  if (idx < 0) idx = 0;
  listen.player.play(idx);
}

/* What is written on a mark, or its colour, made another. It is on the page at once, and true once Zotero has it. One changed
   on the Mac first (412) is not kept: what was written there is not written over without the reader knowing. Words written here
   are set aside then, and those from there are on the page. */
async function changeMark({kind, key, value}) {
  const [name, to] = kind === 'comment' ? ['annotationComment', value.comment] : ['annotationColor', value.colour];
  const held = paper.marks.find(row => row.key === key);
  if (!held) return false;
  const paint = (data, more = {}) => {
    paper.marks = paper.marks.map(row => (row.key === key ? {...row, ...more, data: {...row.data, ...data}} : row));
  };
  const place = queueKey({kind, key}), from = setsOutFrom(place, held.version, held.data[name]), mine = wrote(place, clean(to));
  const send = async version => Number((await api(`/items/${key}`, {
    method: 'PATCH', body: {[name]: to}, headers: {'If-Unmodified-Since-Version': String(version || 0)}
  })).headers.get('Last-Modified-Version') || version || 0);
  const [change] = putDown([{kind, key, value: {...value, version: from.version}, before: [clean(held.data[name])], mine}]);
  paint({[name]: to});
  syncPaperMarks();
  try {
    const {held: waits, offline} = await seeIn(change, async () => {
      const version = await send(from.version).catch(async error => {
        if (error.status !== 412) throw error;
        const now = await freshChild(key).catch(() => { throw error; });
        const there = clean(now.data && now.data[name]), theirs = await whose(place, there, mine);
        // Somebody else's is not written over. No words at all are nobody's.
        if (!theirs && there !== clean(from.is) && (there || kind !== 'comment')) throw Object.assign(error, {there: now});
        return theirs === 'done' ? now.version : send(now.version);
      });
      heard(mine, version, to);
      paint({version}, {version});
      await nowSays(key, {[name]: to}, version);
    }, {keeps: error => error.status !== 412 && shouldHold(error),
      aside: error => kind === 'comment' && !!error.there && !!clean(to) && !writtenAfter(place, mine).length});
    if (waits && !writtenAfter(place, mine).length) toast(heldSaid(offline));
    return waits ? 'held' : true;
  } catch (error) {
    if (writtenAfter(place, mine).length) return false;
    unwrite(place, mine);
    if (error.aside) paint({[name]: error.there.data[name] || ''}, {version: error.there.version}); else paint({[name]: held.data[name]});
    syncPaperMarks();
    if (error.aside) {
      toast('다른 곳에서 먼저 바뀌었습니다. 여기서 쓴 글은 ‘못 보낸 변경’에 두었습니다');
      paintHeld(await allWrites());
    } else toast(error.message);
    return error.aside ? 'held' : false;
  }
}
export async function saveMarkComment(key, comment) {
  const saved = await changeMark({kind: 'comment', key, value: {key, comment}});
  if (saved === true) toast('메모를 저장했습니다');
  return !!saved;
}

/* Keep the selection itself, not a live range: tapping into the field takes the selection away.
   A mark has a stable key. For a new mark the same words on that page identify the draft. */
const markDraftKey = target => 'np.markDraft.' + JSON.stringify([account.user, paper.item.key, target]);
function editMarkMemo(bar, info, initial, onSave) {
  const quote = pickedText(), page = info.page || (info.pageIndex || 0) + 1;
  const key = markDraftKey(info.mark?.key || [page, quote]);
  const view = window.visualViewport, openedWidth = window.innerWidth;
  paper.mode = 'note';
  if (markTrAbort) markTrAbort.abort();
  delete bar.dataset.tr;
  bar.textContent = '';
  bar.classList.add('editing');
  el('div', {class: 'mark-quote'}, bar).textContent = quote || T('{0}쪽', page);
  const input = el('textarea', {class: 'note-box mark-note-input', rows: '3', placeholder: '새 메모', 'aria-label': '메모'}, bar);
  const tools = el('div', {class: 'mark-tools'}, bar);
  const cancel = el('button', {class: 'pill quiet', type: 'button', text: '닫기'}, tools);
  const ok = el('button', {class: 'pill on', type: 'button', text: '메모 저장'}, tools);
  const restored = localStorage.getItem(key);
  input.value = restored ?? initial;
  const remember = () => {
    const draft = clean(input.value) && input.value !== initial;
    try {
      if (draft) localStorage.setItem(key, input.value);
      else localStorage.removeItem(key);
      return !!draft;
    } catch (_) { toast('메모 초안을 저장하지 못했습니다. 저장 공간을 확인하세요'); return false; }
  };
  const place = () => {
    const width = view?.width || window.innerWidth, height = view?.height || window.innerHeight;
    const x = view?.offsetLeft || 0, y = view?.offsetTop || 0;
    const w = Math.min(420, width - 32), at = info.at || {};
    bar.style.width = w + 'px';
    bar.style.maxHeight = Math.max(0, height - 16) + 'px';
    input.style.height = 'auto';
    input.style.height = Math.max(90, input.scrollHeight + 2) + 'px';
    // A rotation changes the layout width. The keyboard only changes the visible room.
    const scale = window.innerWidth / openedWidth || 1;
    const pos = barPlace({at: {left: at.left * scale - x, right: at.right * scale - x, top: at.top - y, bottom: at.bottom - y},
      room: {width, height}, bar: {width: w, height: bar.offsetHeight}});
    bar.style.left = (x + Math.max(16, Math.min(width - 16 - w, pos.left))) + 'px';
    bar.style.top = (y + pos.top) + 'px';
  };
  const close = saving => {
    window.removeEventListener('resize', place);
    view?.removeEventListener('resize', place);
    view?.removeEventListener('scroll', place);
    bar.classList.remove('editing');
    bar.style.width = bar.style.maxHeight = '';
    if (remember() && !saving) toast('메모 초안을 이 폰에 저장했습니다');
  };
  markEditor = {input, close};
  const submit = async () => {
    const val = input.value;
    hideMarkBar({keep: false, saving: true});
    if (await onSave(val) && localStorage.getItem(key) === val) localStorage.removeItem(key);
  };
  ok.addEventListener('click', submit);
  cancel.addEventListener('click', () => hideMarkBar({keep: false}));
  input.addEventListener('input', () => { remember(); place(); });
  input.addEventListener('keydown', e => {
    if (e.isComposing) return;
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); hideMarkBar({keep: false}); }
  });
  window.addEventListener('resize', place);
  view?.addEventListener('resize', place);
  view?.addEventListener('scroll', place);
  place();
  input.focus({preventScroll: true});
  if (restored) toast('이 폰에 저장한 메모 초안을 불러왔습니다');
}

function drawMarkBar(mode, info) {
  const bar = $('paper-mark');
  if (!bar) return;
  // The same words told of again, while they are being translated or a memo on them is being written.
  if (markEditor) {
    if (clean(markEditor.input.value) || (mode === 'picked' && clean(info.text) === clean(paper.picked?.text))) return;
    hideMarkBar();
  }
  if (mode === 'picked' && !bar.hidden && paper.picked && paper.mode === 'picked' && bar.dataset.tr
      && clean(info && info.text) === clean(paper.picked.text)) {
    return;
  }
  if (markTrAbort) { try { markTrAbort.abort(); } catch (_) {} markTrAbort = null; }
  if (floating && floating.anchor && bar.contains(floating.anchor)) closeFloat();
  delete bar.dataset.tr;
  paper.mode = mode;
  paper.picked = (mode === 'picked' || mode === 'para') ? info : null;
  paper.tapped = mode === 'made' ? info : null;
  bar.textContent = '';
  bar.hidden = false;
  if (mode === 'made') {
    const held = info.mark.key ? paper.marks.find(row => row.key === info.mark.key) : null;
    const notePreview = clean((held && held.data && held.data.annotationComment) || info.mark.comment || '');
    if (notePreview) {
      const preview = document.createElement('p');
      preview.className = 'mark-memo';
      preview.textContent = notePreview;
      bar.appendChild(preview);
    }
  }
  const tools = el('div', {class: 'mark-tools'}, bar);
  const openInlineNote = (initial, onSave) => editMarkMemo(bar, info, initial, onSave);
  if (mode === 'para') {
    if (listen.player && listen.list.length) {
      const hear = el('button', {class: 'pill on', type: 'button', text: '여기서부터 듣기'}, tools);
      hear.addEventListener('click', () => {
        hideMarkBar({keep: false});
        listenFromParagraph(info.page, info.text);
      });
    }
    const trBtn = el('button', {class: 'pill quiet', type: 'button', text: '이 문단 번역'}, tools);
    trBtn.addEventListener('click', () => {
      hideMarkBar({keep: false});
      openPaperTranslation({focusId: info.trId || ''});
    });
    const copy = el('button', {class: 'pill quiet', type: 'button', text: '복사'}, tools);
    copy.addEventListener('click', () => copyPicked());
  } else if (mode === 'picked' && info.articleOnly) {
    const copy = el('button', {class: 'pill on', type: 'button', text: '복사'}, tools);
    copy.addEventListener('click', () => copyPicked());
    if (paper.item) {
      const memo = el('button', {class: 'pill quiet', type: 'button', text: '메모'}, tools);
      memo.addEventListener('click', () => {
        const quote = clean(info.text);
        openInlineNote('', async noteText => {
          const full = noteText ? `“${quote}”\n\n${noteText}` : `“${quote}”`;
          try {
            const saved = await addNote(paper.item, full);
            if (saved) toast('메모를 저장했습니다');
            return true;
          } catch (error) { toast(error.message); }
        });
      });
    }
  } else if (mode === 'picked') {
    const kind = markKind();
    for (const [name, label] of [['highlight', '하이라이트'], ['underline', '밑줄']]) {
      const button = el('button', {class: `pill${kind === name ? ' on' : ''}`, type: 'button', text: label}, tools);
      button.addEventListener('click', () => makeMark(name));
    }
    const copy = el('button', {class: 'pill quiet', type: 'button', text: '복사'}, tools);
    copy.addEventListener('click', () => copyPicked());
    const placeBar = () => {
      const nextPut = barPlace({
        at: info.at || {},
        bar: {width: bar.offsetWidth, height: bar.offsetHeight},
        room: {width: window.innerWidth, height: window.innerHeight}
      });
      bar.style.left = `${nextPut.left}px`;
      bar.style.top = `${nextPut.top}px`;
    };
    const trPick = el('button', {class: 'pill quiet', type: 'button', text: '번역'}, tools);
    trPick.addEventListener('click', async () => {
      const snip = Array.from(clean(info.text)).slice(0, 1500).join('');
      if (!snip) return;
      if (markTrAbort) { try { markTrAbort.abort(); } catch (_) {} }
      const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      markTrAbort = ctrl;
      bar.dataset.tr = '1';
      let outBox = bar.querySelector('.mark-tr-out');
      if (!outBox) {
        outBox = el('p', {class: 'mark-tr-out', role: 'status', 'aria-live': 'polite', text: '번역 중…'});
        bar.insertBefore(outBox, tools);
      } else {
        outBox.textContent = t('번역 중…');
      }
      placeBar();
      trPick.disabled = true;
      try {
        const target = detectTargetLang(snip);
        const apiKey = localStorage.getItem(KEYS.trKey) || '';
        const res = await translateText(snip, {target, apiKey, signal: ctrl ? ctrl.signal : undefined});
        if (!outBox.isConnected || paper.picked !== info) return;
        outBox.textContent = clean(res && res.text) || t('번역하지 못했습니다');
      } catch (err) {
        if ((err && err.name === 'AbortError') || !outBox.isConnected || paper.picked !== info) return;
        outBox.textContent = (err && err.message && /[가-힣]/.test(err.message)) ? err.message : t('번역하지 못했습니다');
      } finally {
        if (markTrAbort === ctrl) markTrAbort = null;
        if (outBox.isConnected && paper.picked === info && !bar.hidden) {
          trPick.disabled = false;
          placeBar();
        }
      }
    });
    const lookup = el('button', {class: 'pill quiet', type: 'button', text: '검색'}, tools);
    lookup.addEventListener('click', () => {
      const q = Array.from(clean(info.text)).slice(0, 120).join('');
      if (!q) return;
      floatMenu(lookup, [
        {id: 'lk-scholar', label: 'Google Scholar', run: () => window.open(`https://scholar.google.com/scholar?q=${encodeURIComponent(q)}`, '_blank', 'noopener')},
        {id: 'lk-pubmed', label: 'PubMed', run: () => window.open(`https://pubmed.ncbi.nlm.nih.gov/?term=${encodeURIComponent(q)}`, '_blank', 'noopener')},
        {id: 'lk-wiki', label: 'Wikipedia', run: () => window.open(`https://en.wikipedia.org/w/index.php?search=${encodeURIComponent(q)}`, '_blank', 'noopener')}
      ]);
    });
    const memo = el('button', {class: 'pill quiet', type: 'button', text: '메모'}, tools);
    memo.addEventListener('click', () => {
      const snap = (paper.viewMode === 'pdf' && paper.viewer && paper.viewer.selection()) || {...info};
      openInlineNote('', async noteText => {
        return makeMark(markKind(), markColour(), {comment: noteText, picked: snap});
      });
    });
  } else {
    if (info.mark.kind !== 'ink') {
      const copy = el('button', {class: 'pill quiet', type: 'button', text: '복사'}, tools);
      copy.addEventListener('click', () => copyPicked());
    }
    if (info.mark.key) {
      const memo = el('button', {class: 'pill quiet', type: 'button', text: '메모'}, tools);
      memo.addEventListener('click', () => {
        const held = paper.marks.find(row => row.key === info.mark.key);
        const existing = (held && held.data && held.data.annotationComment) || '';
        openInlineNote(existing, noteText => saveMarkComment(info.mark.key, noteText));
      });
      const gone = el('button', {class: 'pill quiet bad', type: 'button', text: '지우기'}, tools);
      gone.addEventListener('click', () => dropMark());
    } else if (info.mark.localRow && info.mark.localRow._queueId) {
      const gone = el('button', {class: 'pill quiet bad', type: 'button', text: '지우기'}, tools);
      gone.addEventListener('click', () => dropMark());
    }
  }
  /* The eight colours as dots, and a tap on one is the mark itself: on a phone, choosing a colour
     and then choosing to use it is two taps for one intention. The chosen one wears the pill rather
     than being filled in black, which is the rule this app is drawn under.

     A mark that is still waiting for signal has no key yet, so there is nothing to recolour and
     nothing to take off: that one is offered its words and no buttons that would do nothing. */
  if ((mode === 'picked' && !info.articleOnly) || (mode === 'made' && info.mark.key)) {
    const row = el('div', {class: 'mark-colours', role: 'group', 'aria-label': '색'}, bar);
    const now = mode === 'made' ? String(info.mark.colour || '').toLowerCase() : markColour();
    for (const {id, hex} of COLOURS) {
      const named = MARK_NAMES.find(([name]) => name === id);
      const dot = el('button', {class: `dot${hex === now ? ' on' : ''}`, type: 'button',
                                style: `--mark:${hex}`, 'aria-pressed': String(hex === now),
                                'aria-label': named ? named[1] : id}, row);
      dot.addEventListener('click', () => (mode === 'made' ? recolourMark(hex) : makeMark(markKind(), hex)));
    }
  }
  const put = barPlace({
    at: info.at || {},
    bar: {width: bar.offsetWidth, height: bar.offsetHeight},
    room: {width: window.innerWidth, height: window.innerHeight}
  });
  bar.style.left = `${put.left}px`;
  bar.style.top = `${put.top}px`;
}

/* The words the bar is about, whichever of the two it is showing. */
const pickedText = () => markText(paper.picked ? paper.picked.text
  : paper.tapped ? paper.tapped.mark.text : '');

async function copyPicked() {
  const text = pickedText();
  if (!text) { toast('복사할 글이 없습니다'); return; }
  try { await navigator.clipboard.writeText(text); toast('복사했습니다'); }
  catch (_) { toast('복사하지 못했습니다'); }
  hideMarkBar();
  if (paper.viewer) paper.viewer.clearSelection();
  else { try { const sel = window.getSelection && window.getSelection(); if (sel) sel.removeAllRanges(); } catch (_) {} }
}

/* What actually goes to Zotero, kept apart from the bar that presses it: built, sent, and — with
   no signal — kept for when there is some. A fake phone never gets as far as drawing a page, so
   this is the seam the whole of it is checked at. `drawn` is what is on the page meanwhile: it goes by the row the mark is in. */
export async function sendMark({attachment, picked, kind = 'highlight', colour = DEFAULT_COLOUR, comment = '', drawn = {}} = {}) {
  // Said through t() because the line travels as an error and is shown as it is: the table has to
  // have been asked for it, or an English phone would be told this one thing in Korean.
  if (!attachment) throw new Error(t('이 논문에는 PDF 첨부가 없어 표시할 수 없습니다'));
  if (!picked || !Array.isArray(picked.rects) || !picked.rects.length) throw new Error(t('표시할 글을 먼저 선택하세요'));
  const body = annotationBody({
    attachment, kind, colour, comment,
    text: picked.text, pageIndex: picked.pageIndex, pageLabel: picked.pageLabel,
    rects: picked.rects, pageHeight: picked.pageHeight, offset: picked.offset
  });
  return postDrawn(body, drawn);
}
/* Under its own name: two highlights on one paper are two highlights, and one must not write over the other while they wait. */
async function postDrawn(body, drawn) {
  const [change] = putDown([{kind: 'mark', key: rowName(body), value: body}]);
  drawn._queueId = change.id;
  return {body, ...await sendDrawn(change)};
}
const rowName = body => `${body.parentItem}:${body.annotationSortIndex}`;
/* `found`: where its words stand, for one that is still to be placed. */
async function sendDrawn(change, found = null) {
  const {write} = change;
  const {answer, held, offline} = await seeIn(change, async () => {
    if (write.kind === 'pick') await placeIt(change, found);
    // One like it has been rubbed out here, and nobody knows yet whether that is there: this is not sent before that is over.
    for (const one of change.instead) if (one.change) await one.change.back.catch(() => {});
    return (write.look && await likeIt(write.value)) || postMark(write.value, {token: write.token});
  }, {aside: error => !!error.nowhere && !!write.value.annotationComment});
  return {saved: answer, held, offline, queueId: held ? change.id : null};
}
/* Once the pick is safely on this phone it owns the words, even before the PDF opens.
   If sending later fails without keeping the row, give them back unless a newer draft is there. */
async function sendPick(change, found) {
  const {annotationText, annotationComment: memo, find} = change.write.value;
  if (!memo || !find) return sendDrawn(change, found);
  const key = markDraftKey([find.pageHint, annotationText]);
  change.down.then(() => {
    if (!change.over && localStorage.getItem(key) === memo) localStorage.removeItem(key);
  }).catch(() => {}); // a failed queue write leaves the draft alone
  try { return await sendDrawn(change, found); }
  catch (error) {
    if (!error.aside && !rubbedOut.has(change.id) && localStorage.getItem(key) === null) localStorage.setItem(key, memo);
    throw error;
  }
}
/* Words of the article, marked. Where they stand in the file can be asked only of a PDF that is open, and until then this is
   what is written down: the words, and what was to be done to them (`pick`). Then it is a mark like any other, and in the same
   row: there is never one of each, whenever the app is closed. */
const noPlaceYet = () => t('저장해 두었습니다. PDF가 열리면 보냅니다');
/* Looked for from the moment this is called, and the PDF is held open for it though the paper be left; the answer is awaited later. */
function lookFor(viewer, {annotationText, find}) {
  if (!viewer) return () => Promise.reject(new Error(noPlaceYet()));
  const found = viewer.findTextRects(annotationText, find);
  found.catch(() => {});
  return () => inTime(viewer.opened, GONE).then(() => found);
}
async function placeIt(change, found) {
  const {id, write} = change, {find, ...body} = write.value;
  const at = await askedFor(found).catch(() => { throw Object.assign(new Error(noPlaceYet()), {notMade: true}); });
  let mark = null;
  try { mark = at && annotationBody({...at, attachment: body.parentItem, kind: body.annotationType, colour: body.annotationColor, comment: body.annotationComment}); } catch (_) {}
  if (!mark) throw Object.assign(new Error(t('원본 PDF에서 선택한 위치를 찾지 못했습니다')), {refused: true, notMade: true, nowhere: true});
  Object.assign(write, {kind: 'mark', key: rowName(mark), value: mark});
  await atMost(holdWrites([change]), DOWN_BY);
  if (rubbedOut.has(id)) throw Object.assign(new Error(''), {refused: true, notMade: true});
  const drawn = [...paper.localMarks, ...marksOut].find(row => row._queueId === id);
  if (drawn) drawn.data = asItem(mark).data;
  if (paper.attachment && paper.attachment.key === mark.parentItem) paper.markHints.set(mark.annotationSortIndex, find);
  syncPaperMarks();
  if (at.spans) toast('이 쪽에 걸친 부분만 표시했습니다');
}
/* The PDF is open now: the marks that were left waiting for that go out. */
async function placeHeld() {
  const {viewer, attachment} = paper;
  if (!viewer || !attachment) return;
  const rows = (await heldWrites()).filter(row => row.kind === 'pick' && row.value.parentItem === attachment.key);
  if (paper.viewer !== viewer) return;
  for (const write of rows) {
    const change = {id: write.id, write, down: Promise.resolve(), out: false, heard: false, over: false, instead: [], undone: []};
    underway.set(write.id, change);
    let drawn = paper.localMarks.find(row => row._queueId === write.id);
    if (!drawn) { drawn = Object.assign(asItem(write.value), {_queueId: write.id}); paper.localMarks = [...paper.localMarks, drawn]; }
    seeMark(drawn, () => sendPick(change, lookFor(viewer, write.value)));
  }
}

export async function sendInk({attachment, paths = [], colour = DEFAULT_COLOUR, width = DEFAULT_INK_WIDTH,
                               pageIndex = 0, pageLabel = '', pageHeight = 0, comment = '', drawn = {}} = {}) {
  if (!attachment) throw new Error(t('필기를 저장할 PDF 첨부가 없습니다'));
  return postDrawn(inkAnnotationBody({attachment, colour, width, pageIndex, pageLabel, paths, pageHeight, comment}), drawn);
}

const INK_HILITE_WIDTH = 10;
const inkColour = () => {
  const held = localStorage.getItem(KEYS.inkColour);
  return isColour(held) ? held : '#ff6666';
};
const inkWidth = () => {
  const held = Number(localStorage.getItem(KEYS.inkWidth));
  if (held === INK_HILITE_WIDTH) return INK_HILITE_WIDTH;
  return INK_WIDTHS.includes(held) ? held : DEFAULT_INK_WIDTH;
};
const inkTopPos = () => localStorage.getItem(KEYS.inkPos) === 'top';

function paintInkBar() {
  const bar = $('paper-ink-bar');
  if (!bar) return;
  bar.textContent = '';
  bar.hidden = !paper.inkOn;
  bar.classList.toggle('top-pos', inkTopPos());
  if (!paper.inkOn) return;
  const nowColour = inkColour();
  const nowWidth = inkWidth();
  const row = el('div', {class: 'mark-colours', role: 'group', 'aria-label': '색'}, bar);
  for (const {id, hex} of COLOURS) {
    const named = MARK_NAMES.find(([name]) => name === id);
    const dot = el('button', {
      class: `dot${hex === nowColour ? ' on' : ''}`, type: 'button',
      style: `--mark:${hex}`, 'aria-pressed': String(hex === nowColour),
      'aria-label': named ? named[1] : id
    }, row);
    dot.addEventListener('click', () => {
      localStorage.setItem(KEYS.inkColour, hex);
      if (paper.viewer) paper.viewer.setDrawMode({on: true, colour: hex, width: inkWidth()});
      paintInkBar();
    });
  }
  const widths = el('div', {class: 'ink-widths', role: 'group', 'aria-label': t('펜 굵기')}, bar);
  const wLabels = [t('가는 펜'), t('보통 펜'), t('굵은 펜'), t('형광펜 브러시')];
  [...INK_WIDTHS, INK_HILITE_WIDTH].forEach((w, idx) => {
    const on = Math.abs(w - nowWidth) < 0.05;
    const btn = el('button', {
      class: `ink-w${on ? ' on' : ''}`, type: 'button',
      'aria-pressed': String(on), 'aria-label': wLabels[idx] || String(w)
    }, widths);
    el('i', {style: `--w:${Math.min(18, Math.round(w * 2 + 2))}px`, 'aria-hidden': 'true'}, btn);
    btn.addEventListener('click', () => {
      localStorage.setItem(KEYS.inkWidth, String(w));
      if (paper.viewer) paper.viewer.setDrawMode({on: true, colour: inkColour(), width: w});
      paintInkBar();
    });
  });
  const undo = el('button', {class: 'pill quiet', type: 'button', text: '실행 취소'}, bar);
  undo.disabled = !paper.inkUndo.length;
  undo.addEventListener('click', () => { undoLastInk(); });
  const redo = el('button', {class: 'pill quiet', type: 'button', text: '다시 실행'}, bar);
  redo.disabled = !(paper.inkRedo && paper.inkRedo.length);
  redo.addEventListener('click', () => { redoLastInk(); });
  const posBtn = el('button', {
    class: 'pill quiet', type: 'button', 'data-ink-pos': '1',
    'aria-label': inkTopPos() ? t('도구 막대 아래로') : t('도구 막대 위로'),
    text: inkTopPos() ? t('아래로') : t('위로')
  }, bar);
  posBtn.addEventListener('click', () => {
    localStorage.setItem(KEYS.inkPos, inkTopPos() ? 'bottom' : 'top');
    paintInkBar();
    const rebuilt = bar.querySelector('[data-ink-pos]');
    if (rebuilt && typeof rebuilt.focus === 'function') try { rebuilt.focus(); } catch (_) {}
  });
  const done = el('button', {class: 'pill on', type: 'button', text: '완료'}, bar);
  done.addEventListener('click', () => setPaperInk(false));
}

function setPaperInk(on) {
  const next = !!on && paper.viewMode === 'pdf' && !!paper.viewer;
  paper.inkOn = next;
  const btn = $('paper-ink');
  if (btn) {
    btn.classList.toggle('on', next);
    btn.setAttribute('aria-pressed', String(next));
  }
  if (next) {
    $('paper').classList.remove('bare');
    if ($('paper-finish')) $('paper-finish').hidden = true;
    hideMarkBar({keep: false});
    if (paper.viewer) paper.viewer.clearSelection();
  }
  if (paper.viewer && typeof paper.viewer.setDrawMode === 'function') {
    paper.viewer.setDrawMode({on: next, colour: inkColour(), width: inkWidth()});
  }
  paintInkBar();
}

async function makeInk(stroke) {
  if (!stroke || !paper.attachment) return false;
  const attKey = paper.attachment.key, owner = paper.marksOf;
  const colour = stroke.colour || inkColour();
  const width = stroke.width || inkWidth();
  let body;
  try {
    body = inkAnnotationBody({
      attachment: attKey, colour, width,
      pageIndex: stroke.pageIndex, pageLabel: stroke.pageLabel,
      paths: stroke.paths, pageHeight: stroke.pageHeight
    });
  } catch (_) { return false; }
  const tempItem = asItem(body);
  paper.localMarks = [...paper.localMarks, tempItem];
  const entry = {key: '', tempItem, version: 0, cancelled: false, stroke: {...stroke, colour, width}};
  paper.inkUndo.push(entry);
  if (!stroke._fromRedo) paper.inkRedo = [];
  syncPaperMarks();
  paintInkBar();
  marksOut.add(tempItem);
  try {
    const {saved} = await sendInk({
      attachment: attKey, colour, width,
      pageIndex: stroke.pageIndex, pageLabel: stroke.pageLabel,
      paths: stroke.paths, pageHeight: stroke.pageHeight, drawn: tempItem
    });
    if (entry.cancelled || paper.marksOf !== owner) return true;
    if (saved) {
      paper.localMarks = paper.localMarks.filter(row => row !== tempItem);
      entry.key = saved.key || '';
      entry.version = saved.version || 0;
      keepMark(saved);
    }
    return true;
  } catch (error) {
    if (entry.cancelled) return false;
    paper.localMarks = paper.localMarks.filter(row => row !== tempItem);
    paper.inkUndo = paper.inkUndo.filter(e => e !== entry);
    unpaintMark();
    paintInkBar();
    if (error.status === 403) showKeyTrouble();
    toast(error.message);
    return false;
  } finally { marksOut.delete(tempItem); }
}

async function undoLastInk() {
  const entry = paper.inkUndo.pop();
  if (!entry) return;
  const visit = paper.visit, owner = paper.marksOf;
  entry.cancelled = true;
  if (entry.stroke) paper.inkRedo.push(entry.stroke);
  paintInkBar();
  if (entry.key) {
    const held = paper.marks.find(row => row.key === entry.key);
    paper.marks = paper.marks.filter(row => row.key !== entry.key);
    syncPaperMarks();
    try {
      const {held: kept, offline} = await clearMark(held || {key: entry.key, version: entry.version});
      toast(kept ? heldSaid(offline) : '필기를 지웠습니다');
    } catch (error) {
      if (held && paper.marksOf === owner) { paper.marks = [...paper.marks, held]; syncPaperMarks(); }
      if (paper.visit === visit) {
        entry.cancelled = false;
        paper.inkRedo = paper.inkRedo.filter(s => s !== entry.stroke);
        paper.inkUndo.push(entry);
        paintInkBar();
      }
      toast(error.message);
    }
    return;
  }
  paper.localMarks = paper.localMarks.filter(row => row !== entry.tempItem);
  marksOut.delete(entry.tempItem);                  // or it would be put back by whatever comes in before it is heard of
  await rubOut(entry.tempItem._queueId);
  unpaintMark();
  toast('필기를 지웠습니다');
}

async function redoLastInk() {
  const stroke = (paper.inkRedo || []).pop(), visit = paper.visit;
  if (!stroke) return;
  paintInkBar();
  const ok = await makeInk({...stroke, _fromRedo: true});
  if (!ok && paper.visit === visit) {
    paper.inkRedo.push(stroke);
    paintInkBar();
  }
}

/* A mark made. It is drawn before the server has answered — a highlight that appears a second
   after the finger lifts does not feel like a highlight — and the drawn one is replaced by the
   item the server gives back, so it carries a key and can be taken off again. */
async function makeMark(kind, colour = markColour(), {comment = '', picked: override = null} = {}) {
  const {viewer} = paper, file = (paper.attachment || {}).key;
  const picked = override || (paper.viewMode === 'pdf' && viewer && viewer.selection()) || paper.picked;
  if (!picked) { toast('표시할 글을 먼저 선택하세요'); return; }
  const cleanKind = KINDS.includes(kind) ? kind : 'highlight';
  const cleanColour = isColour(colour) ? colour : DEFAULT_COLOUR;
  localStorage.setItem(KEYS.markKind, cleanKind);
  localStorage.setItem(KEYS.markColour, cleanColour);
  hideMarkBar({keep: false});

  // Of words in the article it is still to be found where they stand in the file.
  const sought = picked.fromArticle && (!Array.isArray(picked.rects) || !picked.rects.length);
  if (sought && !file) { toast('이 논문에는 PDF 첨부가 없어 표시할 수 없습니다'); return; }
  let drawn = null;
  try {
    const {page = paper.articlePage || 1, blockId = '', contextBefore = '', contextAfter = ''} = picked;
    drawn = asItem(sought ? {
      itemType: 'annotation', parentItem: file, annotationType: cleanKind, annotationText: markText(picked.text),
      annotationComment: comment, annotationColor: cleanColour, annotationPosition: JSON.stringify({pageIndex: page - 1, rects: []}),
      find: {pageHint: page, blockId, contextBefore, contextAfter}
    } : annotationBody({
      attachment: file,
      kind: cleanKind,
      colour: cleanColour,
      text: picked.text,
      comment,
      pageIndex: picked.pageIndex,
      pageLabel: picked.pageLabel,
      rects: picked.rects,
      pageHeight: picked.pageHeight,
      offset: picked.offset
    }));
  } catch (error) { toast(error.message); return; }
  paper.localMarks = [...paper.localMarks, drawn];
  if (viewer) viewer.clearSelection();
  else { try { const sel = window.getSelection && window.getSelection(); if (sel) sel.removeAllRanges(); } catch (_) {} }
  syncPaperMarks();
  return seeMark(drawn, () => {
    if (!sought) return sendMark({attachment: file, picked, kind: cleanKind, colour: cleanColour, comment, drawn});
    const {key, version, ...value} = drawn.data, found = lookFor(viewer, value), [change] = putDown([{kind: 'pick', key: file, value}]);
    drawn._queueId = change.id;
    return sendPick(change, found);
  });
}
/* A mark that is on the page, sent, and what comes of that. It is this paper's from the moment it was asked for: the reader may
   be in the next one before Zotero has answered. It is sent all the same, and drawn on nothing but its own. */
async function seeMark(drawn, send) {
  const owner = paper.marksOf, gone = () => { paper.localMarks = paper.localMarks.filter(row => row !== drawn); };
  marksOut.add(drawn);
  try {
    const {saved, held, offline} = await send();
    if (rubbedOut.has(drawn._queueId)) return;
    if (saved) {
      gone();
      const {annotationSortIndex: place, annotationComment: memo} = drawn.data;
      if (saved.key && paper.markHints.has(place)) paper.markHints.set(saved.key, paper.markHints.get(place));
      if (paper.marksOf === owner) keepMark(saved);
      if (clean(memo)) toast('메모를 저장했습니다');
    }
    if (held) toast(drawn.data.find ? noPlaceYet() : heldSaid(offline));
    return true;
  } catch (error) {
    if (rubbedOut.has(drawn._queueId)) return;
    gone();
    unpaintMark();
    if (error.status === 403) showKeyTrouble();
    if (error.aside) {
      toast('원본 PDF에서 선택한 위치를 찾지 못했습니다. 여기서 쓴 글은 ‘못 보낸 변경’에 두었습니다');
      paintHeld(await allWrites());
    } else toast(error.message);
    return !!error.aside;
  } finally { marksOut.delete(drawn); }
}

/* Posted, and the item the server made out of it. A post is never sent twice: the server may have
   taken it even though the answer never arrived, and a second one would be a second highlight. */
async function postMark(body, {token = ''} = {}) {
  const response = await api('/items', {method: 'POST', headers: {'Zotero-Write-Token': token || writeTokenFor()}, body: [body]});
  const result = await response.json();
  const failed = result.failed && Object.values(result.failed)[0];
  if (failed) throw refusedByName(failed, T('표시를 저장하지 못했습니다 — {0}', failed.message || ''));
  const made = result.successful && Object.values(result.successful)[0];
  if (!made) return null;
  const version = Number(response.headers.get('Last-Modified-Version') || 0);
  return made.data ? made : asItem(body, {key: made.key, version});
}

/* The one the server gave a key to, in the place of the one drawn under the finger. */
function keepMark(saved) {
  paper.marks = [...paper.marks.filter(row => row.key !== saved.key), saved];
  syncPaperMarks();
}
function unpaintMark() {
  syncPaperMarks();
}

/* ---------- 자동 모바일 읽기 모드 & 그림·표, 참고문헌, 목차 ---------- */
const PAPER_MODES = [['read', '읽기'], ['pdf', 'PDF']];
const NAV_TABS = [['figs', '그림·표'], ['refs', '참고문헌'], ['outline', '목차']];
const FIG_GROUPS = [['main', '본문 그림'], ['extended', '확장 데이터'], ['supp', '보충 그림'], ['table', '표']];
const MAJOR_LABELS = [
  ['abstract', '초록'], ['intro', '서론'], ['background', '배경'],
  ['results', '결과'], ['results-disc', '결과·논의'], ['discussion', '논의'],
  ['conclusion', '결론'], ['methods', '방법'], ['limitations', '한계'], ['refs', '참고문헌']
];
const MAJOR_LABEL_MAP = new Map(MAJOR_LABELS);
const majorLabelOf = sec => (sec && sec.kind !== 'custom' && MAJOR_LABEL_MAP.has(sec.kind)
  ? t(MAJOR_LABEL_MAP.get(sec.kind)) : String((sec && sec.label) || ''));

function buildPaperModeToggle() {
  const track = $('paper-mode');
  if (!track) return;
  track.textContent = '';
  el('span', {class: 'ind', 'aria-hidden': 'true'}, track);
  for (const [id, label] of PAPER_MODES) {
    const btn = el('button', {type: 'button', 'aria-pressed': String(paper.viewMode === id), text: label}, track);
    btn.addEventListener('click', () => {
      applyPaperViewMode(id, {save: true, syncPage: true});
    });
  }
  requestAnimationFrame(() => slide(track));
}

function updateArticleFontButtons() {
  const down = $('paper-font-down'), up = $('paper-font-up');
  if (!down || !up) return;
  const idx = SIZES.findIndex(([v]) => v === readSize());
  down.disabled = idx <= 0;
  up.disabled = idx < 0 || idx >= SIZES.length - 1;
}

function stepArticleFont(delta) {
  const idx = SIZES.findIndex(([v]) => v === readSize());
  const next = SIZES[Math.max(0, Math.min(SIZES.length - 1, (idx < 0 ? 1 : idx) + delta))];
  if (!next) return;
  setReadSize(next[0]);
  updateArticleFontButtons();
}

function applyPaperViewMode(nextMode, {save = true, syncPage = true} = {}) {
  const target = nextMode === 'pdf' ? 'pdf' : 'read', turned = target !== paper.viewMode && syncPage;
  paper.viewMode = target;
  if (save) localStorage.setItem(KEYS.paperMode, target);
  const track = $('paper-mode');
  if (track) {
    const btns = [...track.querySelectorAll('button')];
    btns.forEach((b, i) => b.setAttribute('aria-pressed', String(PAPER_MODES[i][0] === target)));
    requestAnimationFrame(() => slide(track));
  }
  $('paper-size').hidden = target !== 'read';
  if ($('paper-ink')) {
    $('paper-ink').hidden = target !== 'pdf';
    $('paper-ink').disabled = !paper.viewer;
  }
  if (target !== 'pdf') setPaperInk(false);
  if (paper.pdfError) {
    // There is no page to turn to: why not is what stands in its place, and it is asked for again. The words may be here.
    showPaperMessage(target === 'pdf' || !(paper.article && paper.article.hasBody));
    if (target === 'pdf' && paper.missing && paper.missing !== 'slow') fetchPaper();
  }
  if ($('paper-stage').hidden) return;
  if (target === 'read') {
    if (!markEditor) hideMarkBar({keep: false});
    $('paper-view').hidden = true;
    $('paper-article').hidden = false;
    $('paper-progress').hidden = false;
    // Back at the very line, unless the PDF has been turned to another page since.
    const at = turned && paper.viewer && paper.bytes ? paper.viewer.page() : paper.pdfAt;
    if (at !== paper.pdfAt) { paper.place = {page: at}; paper.articlePage = at; }
    renderPaperArticle();
  } else {
    $('paper-article').hidden = true;
    $('paper-progress').hidden = true;
    $('paper-view').hidden = false;
    if (paper.viewer) {
      if (turned) paper.pdfAt = paper.viewer.page() === paper.articlePage ? paper.articlePage : paper.viewer.goto(paper.articlePage, {smooth: false});
      resizeViewerSoon();
    }
    if (!localStorage.getItem(KEYS.markTip)) {
      localStorage.setItem(KEYS.markTip, 'off');
      toast('글자를 길게 누르면 줄을 그을 수 있습니다');
    }
  }
  if ($('paper-finder') && !$('paper-finder').hidden && $('paper-q').value) {
    findInPaper($('paper-q').value);
  }
  if (paper.trOpen) {
    paper.trLayout = normalizeSplitLayout(paper.trLayout, {wide: (window.innerWidth || 0) >= 720, allowInline: target === 'read'});
    applyTrLayout();
    renderPaperTranslation();
  }
}

function scrollArticleToPage(n, {smooth = true} = {}) {
  const host = $('paper-article');
  if (!host || host.hidden) return false;
  const targetPage = Math.max(1, Math.round(Number(n) || 1));
  // A figure stands where it is first spoken of and has the number of its own page, which is often a later one: a page begins with its words.
  const nodes = [...host.querySelectorAll('[data-page]:not(.art-fig)')], last = nodes[nodes.length - 1];
  // Words that came without their pages are all on the first: no other can be gone to, and least of all to their end.
  const hit = nodes.find(elNode => Number(elNode.dataset.page) >= targetPage) || (last && Number(last.dataset.page) > 1 ? last : null);
  if (!hit) return false;
  paper.articlePage = Number(hit.dataset.page) || targetPage;
  reportPaperPage(paper.articlePage, paper.pages || (paper.article && paper.article.meta.pages) || 0);
  try { hit.scrollIntoView({block: 'start', behavior: smooth ? 'smooth' : 'auto'}); }
  catch (_) { host.scrollTop = hit.offsetTop || 0; }
  return true;
}

function gotoPaperPage(n, {preferPdf = false} = {}) {
  const page = Math.max(1, Math.round(Number(n) || 1));
  if (preferPdf && paper.viewer) {
    const from = paper.viewMode;
    if (from !== 'pdf') applyPaperViewMode('pdf', {save: false, syncPage: false});
    const at = paper.viewer.goto(page, {smooth: from === 'pdf'});
    if (from !== 'pdf') paper.pdfAt = at;
    return;
  }
  if (paper.viewMode === 'read' && !$('paper-article').hidden) {
    if (scrollArticleToPage(page)) return;
  }
  if (paper.viewer) paper.viewer.goto(page);
}

let artScrollWait = false;
function rememberJumpOrigin() {
  const host = $('paper-article');
  paper.jumpOrigin = {
    mode: paper.viewMode,
    scrollTop: host ? (host.scrollTop || 0) : 0,
    page: paper.viewMode === 'read' ? paper.articlePage : (paper.viewer ? paper.viewer.page() : 1)
  };
  paper.jumpSettling = true;
  const btn = $('paper-back-jump');
  if (!btn) return;
  btn.hidden = false;
  clearTimeout(paper.jumpTimer);
  paper.jumpTimer = setTimeout(() => {
    paper.jumpSettling = false;
    paper.jumpLandedTop = host ? (host.scrollTop || 0) : 0;
    paper.jumpLandedPage = paper.viewMode === 'read' ? paper.articlePage : (paper.viewer ? paper.viewer.page() : 1);
  }, 650);
}

function restoreJumpOrigin() {
  const origin = paper.jumpOrigin;
  clearTimeout(paper.jumpTimer);
  paper.jumpTimer = null;
  paper.jumpOrigin = null;
  paper.jumpSettling = true;
  setTimeout(() => { paper.jumpSettling = false; }, 650);
  $('paper-back-jump').hidden = true;
  if (!origin) return;
  if (origin.mode === 'read' && !$('paper-article').hidden) {
    const host = $('paper-article');
    if (typeof host.scrollTo === 'function') host.scrollTo({top: origin.scrollTop, behavior: 'smooth'});
    else host.scrollTop = origin.scrollTop;
  } else {
    gotoPaperPage(origin.page, {preferPdf: origin.mode === 'pdf'});
  }
}

function flashLanded(node) {
  if (!node || !node.classList) return;
  node.classList.remove('art-landed');
  void node.offsetWidth;
  node.classList.add('art-landed');
  setTimeout(() => { try { node.classList.remove('art-landed'); } catch (_) {} }, 950);
}

function setSectionFolded(secEl, collapsed) {
  if (!secEl) return;
  secEl.classList.toggle('art-collapsed', collapsed);
  const body = secEl.querySelector('.art-sec-body');
  if (body) body.hidden = collapsed;
  const toggle = secEl.querySelector('.art-sec-toggle');
  if (toggle) {
    toggle.setAttribute('aria-expanded', String(!collapsed));
    toggle.setAttribute('aria-label', collapsed ? t('구역 펼치기') : t('구역 접기'));
  }
  // If this is a level-1 section, fold/unfold all child level-2/3 subsections up to the next level-1 heading.
  if (Number(secEl.dataset && secEl.dataset.secLevel) <= 1) {
    let sib = secEl.nextElementSibling;
    while (sib && sib.classList && sib.classList.contains('art-sec') && Number(sib.dataset && sib.dataset.secLevel) > 1) {
      sib.hidden = collapsed;
      sib = sib.nextElementSibling;
    }
  }
}

function scrollArticleToElement(node) {
  const host = $('paper-article');
  if (!host || !node) return false;
  // Unfold any collapsed parent section (or collapsed level-1 owner of a hidden level-2 subsection).
  const sec = typeof node.closest === 'function' ? node.closest('.art-sec') : null;
  if (sec) {
    if (sec.hidden) {
      let prev = sec.previousElementSibling;
      while (prev && prev.classList && prev.classList.contains('art-sec')) {
        if (Number(prev.dataset && prev.dataset.secLevel) <= 1) { setSectionFolded(prev, false); break; }
        prev = prev.previousElementSibling;
      }
    }
    if (sec.classList.contains('art-collapsed')) setSectionFolded(sec, false);
  }
  const pg = Number(node.dataset && node.dataset.page) || (sec && Number(sec.dataset && sec.dataset.page)) || 0;
  if (pg > 0) {
    paper.articlePage = pg;
    reportPaperPage(pg, paper.pages || (paper.article && paper.article.meta.pages) || 0);
  }
  try { node.scrollIntoView({block: 'start', behavior: 'smooth'}); }
  catch (_) { host.scrollTop = node.offsetTop || 0; }
  flashLanded(node);
  return true;
}

function jumpToMajorSection(sec) {
  if (!sec) return;
  if (sec.kind === 'refs') {
    if (paper.viewMode === 'read') {
      paper.navTab = 'refs';
      togglePaperNav(true);
    } else {
      rememberJumpOrigin();
      gotoPaperPage(sec.page || 1);
    }
    return;
  }
  rememberJumpOrigin();
  paper.activeJumpId = sec.id;
  if (paper.viewMode === 'read' && !$('paper-article').hidden) {
    const host = $('paper-article');
    const target = sec.targetId
      ? host.querySelector(`[data-sec-id="${sec.targetId}"]`)
      : host.querySelector(`[data-jump-anchor="${sec.id}"]`);
    if (target) {
      scrollArticleToElement(target);
      syncActiveJumpUI();
      return;
    }
    scrollArticleToPage(sec.page || 1);
    syncActiveJumpUI();
    return;
  }
  gotoPaperPage(sec.page || 1);
  syncActiveJumpUI();
}

function syncActiveJumpUI() {
  const strip = $('paper-strip');
  if (!strip || strip.hidden) return;
  const btns = [...strip.querySelectorAll('.strip-jump')];
  if (!btns.length) return;
  let activeId = paper.activeJumpId;
  if (paper.viewMode === 'pdf') {
    const page = paper.viewer ? paper.viewer.page() : paper.articlePage;
    let best = '';
    for (const b of btns) {
      const p = Number(b.dataset.jumpPage) || 1;
      if (p <= page) best = b.dataset.jumpId || best;
    }
    if (best) activeId = best;
  }
  for (const b of btns) {
    const on = !!activeId && b.dataset.jumpId === activeId;
    b.classList.toggle('on', on);
    if (on) {
      b.setAttribute('aria-current', 'true');
      try { if (typeof b.scrollIntoView === 'function') b.scrollIntoView({inline: 'nearest', block: 'nearest'}); } catch (_) {}
    } else {
      b.removeAttribute('aria-current');
    }
  }
}

const roomBelow = host => Math.max(1, (host.scrollHeight || 0) - (host.clientHeight || 0));
const shareDown = host => Math.max(0, Math.min(1, (host.scrollTop || 0) / roomBelow(host)));
function updateArticleProgress(host) {
  const bar = $('paper-progress');
  if (!bar || !host) return;
  const max = roomBelow(host), pct = shareDown(host);
  if (pct > 0.04) paper.hasScrolled = true;
  bar.style.setProperty('--art-pct', pct.toFixed(4));
  const mins = paper.article && paper.article.meta && paper.article.meta.minutes;
  if (mins > 1 && pct > 0.04 && pct < 0.98) {
    const leftMin = Math.max(1, Math.round(mins * (1 - pct)));
    const pageLabel = $('paper-count') ? $('paper-count').textContent : '';
    if ($('paper-now') && pageLabel) $('paper-now').textContent = `${pageLabel} · ${T('약 {0}분 남음', leftMin)}`;
  }
  if (pct >= 0.98 && max > 120) {
    const knownPages = paper.pages || (paper.article && paper.article.meta && paper.article.meta.pages) || 0;
    if (knownPages >= 2) maybeShowFinishBanner(knownPages, knownPages, {fromScroll: true});
  }
}
/* ---- where in the article the reader is ---- */
const boxOf = node => (node && node.getBoundingClientRect ? node.getBoundingClientRect() : null) || {top: 0, bottom: 0, height: 0};
/* What is at its top edge: the words there, or a figure (with the words after it, for as long as there are no figures), and how far down that is. */
function placeNow(host) {
  const edge = boxOf(host).top, nodes = [...visibleArticleNodes(host.querySelectorAll('.art-p, .art-fig'), !!host.querySelector('.art-collapsed'))];
  const first = firstBottomAtOrBelow(nodes, edge + 1);
  if (!first) return null;
  const rest = nodes.slice(nodes.indexOf(first)).filter(node => node.classList.contains('art-p')), text = rest.shift(), box = boxOf(text);
  return {pct: Number(shareDown(host).toFixed(4)),
    ...(first.classList.contains('art-fig') && {fig: first.dataset.figId, off: Math.round(boxOf(first).top - edge)}),
    ...(text && placeWords(text.textContent, (edge - box.top) / (box.height || 1), () => { const next = rest.shift(); return next ? next.textContent : ''; })),
    ...(text && box.top > edge && {below: Math.round(box.top - edge)})};
}
/* Written down with the page, and the share there has been from the beginning, for the versions that know only those. If either is another when
   it is read again, something that does not know of the words has written since, and it is the one to go by. */
function keepPlace() {
  clearTimeout(paper.scrollSaveTimer); paper.scrollSaveTimer = null;
  if (!paper.item || !paper.place) return;
  try {
    if (paper.place.pct !== undefined) localStorage.setItem(KEYS.artScroll + paper.item.key, paper.place.pct.toFixed(4));
    localStorage.setItem(KEYS.artAt + paper.item.key, JSON.stringify({...paper.place, page: paper.articlePage}));
  } catch (_) {}      // no room left: that is no reason to leave the paper half closed
}
function placeKept(key) {
  const page = Number(localStorage.getItem(KEYS.page + key)) || 1, pct = Number(localStorage.getItem(KEYS.artScroll + key)) || 0;
  let kept = null;
  try { kept = JSON.parse(localStorage.getItem(KEYS.artAt + key) || 'null'); } catch (_) {}
  return kept && kept.page === page && (kept.pct || 0) === pct ? kept : {page, pct};
}
/* The reader is put where they were: at the figure or the words; or where those are not in it, as far down as they were, if that is on the
   page they were on; or else at the beginning of that page. */
function showPlace() {
  const host = $('paper-article'), place = paper.place;
  if (!place || host.hidden) return;
  const edge = boxOf(host).top, by = px => { if (Math.abs(px) >= 1) host.scrollTop = (host.scrollTop || 0) + px; return true; };
  const card = place.fig && [...host.querySelectorAll('.art-fig')].find(node => node.dataset.figId === place.fig);
  const byWords = () => {
    const nodes = place.words ? [...host.querySelectorAll('.art-p')] : [];
    const at = findPlace(nodes.map(node => ({text: node.textContent, page: node.dataset.page})), place);
    if (!at) return false;
    const box = boxOf(nodes[at.at]);
    return by(box.top - edge + at.share * box.height - (place.below || 0));
  };
  const byShare = () => {
    const max = roomBelow(host);
    if (!(place.pct > 0.02) || max <= 120) return false;
    host.scrollTop = Math.round(place.pct * max);
    return pageInView(host) === place.page;
  };
  if (!(card ? by(boxOf(card).top - edge - place.off) : byWords() || byShare()) && (place.page > 1 || host.scrollTop > 0)) {
    scrollArticleToPage(place.page, {smooth: false});
    if (place.words) keepPlace();      // that page may have another number here, and the words are still where they are
  }
  paper.placeTop = paper.artLastTop = host.scrollTop || 0;
}
/* O(log N) binary search over vertically ordered article DOM nodes to avoid O(N) layout reads per frame. */
export function lastTopAtOrAbove(nodes, eye) {
  const n = nodes ? nodes.length : 0;
  if (!n) return null;
  let lo = 0, hi = n - 1, best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const node = nodes[mid];
    const r = node && node.getBoundingClientRect ? node.getBoundingClientRect() : null;
    if (!r || !Number.isFinite(r.top)) return null;
    if (r.top <= eye) { best = mid; lo = mid + 1; }
    else hi = mid - 1;
  }
  return best >= 0 ? nodes[best] : null;
}
export function firstBottomAtOrBelow(nodes, edge) {
  const n = nodes ? nodes.length : 0;
  if (!n) return null;
  let lo = 0, hi = n - 1, best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const node = nodes[mid];
    const r = node && node.getBoundingClientRect ? node.getBoundingClientRect() : null;
    if (!r || !Number.isFinite(r.bottom)) return null;
    if (r.bottom >= edge) { best = mid; hi = mid - 1; }
    else lo = mid + 1;
  }
  return best >= 0 ? nodes[best] : null;
}
function visibleArticleNodes(nodes, hasCollapsed) {
  if (!hasCollapsed) return nodes;
  const out = [];
  for (const node of nodes) {
    const parent = node.parentElement;
    const sec = parent && parent.classList && parent.classList.contains('art-sec-body') ? parent.parentElement : null;
    if (node.hidden || (sec && (sec.hidden || (sec.classList && sec.classList.contains('art-collapsed'))))) continue;
    out.push(node);
  }
  return out;
}
/* The page of what is a quarter of the way down the window. */
function pageInView(host) {
  const eye = boxOf(host).top + (host.clientHeight || 600) * 0.25;
  const hit = lastTopAtOrAbove(visibleArticleNodes(host.querySelectorAll('[data-page]'), !!host.querySelector('.art-collapsed')), eye);
  return (hit && Number(hit.dataset.page)) || 1;
}
function updateArticlePageFromScroll() {
  paper.movedAt = Date.now();
  if (artScrollWait || paper.viewMode !== 'read') return;
  artScrollWait = true;
  requestAnimationFrame(() => {
    artScrollWait = false;
    const host = $('paper-article');
    if (!host || host.hidden || !paper.article) return;
    const nowTop = host.scrollTop || 0;
    const prevTop = paper.artLastTop || 0;
    paper.artLastTop = nowTop;
    // Scrolling back to the top or upward deliberately restores the paper bar out of bare mode.
    if ($('paper').classList.contains('bare') && (nowTop <= 20 || (prevTop - nowTop) > 72)) {
      $('paper').classList.remove('bare');
      showPageNow(false);
    } else if ($('paper').classList.contains('bare') && Math.abs(nowTop - prevTop) > 4) {
      showPageNow(true);
    }
    if (paper.jumpOrigin && !paper.jumpSettling && Math.abs(nowTop - (paper.jumpLandedTop || 0)) > (host.clientHeight || 600)) {
      paper.jumpOrigin = null;
      $('paper-back-jump').hidden = true;
    }
    updateArticleProgress(host);
    const topEdge = host.getBoundingClientRect ? host.getBoundingClientRect().top : 0;
    const eye = topEdge + (host.clientHeight || 600) * 0.25;
    const hasCollapsed = !!host.querySelector('.art-collapsed');
    /* Moved by the reader, and not by the app that put them where they were: then that is where they are, and it is written down as soon as
       they rest. The page is written at once, and what goes with it. */
    if (Math.abs(nowTop - paper.placeTop) > 2) {
      paper.place = placeNow(host) || paper.place; paper.placeTop = nowTop;
      clearTimeout(paper.scrollSaveTimer);
      paper.scrollSaveTimer = setTimeout(keepPlace, 350);
    }
    const found = pageInView(host);
    if (found !== paper.articlePage) {
      paper.articlePage = found;
      reportPaperPage(found, paper.pages || (paper.article && paper.article.meta.pages) || 0);
      keepPlace();
      highlightNearStripFigures();
    }
    const secHit = lastTopAtOrAbove(host.querySelectorAll('.art-sec[data-sec-title]'), eye);
    const curSec = (secHit && secHit.dataset.secTitle) || '';
    if (curSec !== paper.activeSection) {
      paper.activeSection = curSec;
      const secBtn = $('paper-strip') && $('paper-strip').querySelector('.strip-sec');
      if (secBtn) secBtn.textContent = curSec || t('목차');
      syncOutlineCurrent();
    }
    const jumpHit = lastTopAtOrAbove(host.querySelectorAll('[data-jump-anchor]'), eye);
    const curJump = (jumpHit && jumpHit.dataset.jumpAnchor) || '';
    if (curJump !== paper.activeJumpId) {
      paper.activeJumpId = curJump;
      syncActiveJumpUI();
    }
    if (paper.trOpen && Date.now() > paper.trSyncLock) {
      const trHit = firstBottomAtOrBelow(visibleArticleNodes(host.querySelectorAll('.art-p[data-tr-id]'), hasCollapsed), topEdge + 12);
      const curTr = (trHit && trHit.dataset.trId) || '';
      if (curTr) {
        if (paper.trLayout === 'inline') translateAround(curTr, 3);
        else syncTrToBlock(curTr, {scrollPane: true});
      }
    }
  });
}

function appendRichParagraph(text, parent, page, blockId = '', trId = '') {
  const attrs = {class: 'art-p', 'data-page': String(page || 1)};
  if (blockId) attrs['data-block-id'] = blockId;
  if (trId) attrs['data-tr-id'] = trId;
  const p = el('p', attrs, parent);
  const tokens = tokenizeParagraph(text, paper.guide, page);
  for (const tok of tokens) {
    if (tok.type === 'fig') {
      const btn = el('button', {class: 'art-fig-link', type: 'button', 'data-fig-id': tok.id, text: tok.text}, p);
      btn.addEventListener('click', () => handlePaperLinkTap({kind: 'figure', id: tok.id, label: tok.label}));
    } else if (tok.type === 'cite') {
      const btn = tok.sup
        ? el('button', {class: 'art-sup', type: 'button', text: tok.text}, p)
        : el('button', {class: 'art-cite', type: 'button', text: tok.text}, p);
      btn.addEventListener('click', () => handlePaperLinkTap({kind: 'ref', ids: tok.refIds, label: tok.text}));
    } else {
      p.appendChild(document.createTextNode(tok.text));
    }
  }
  return p;
}

function renderCaption(node, text, label = '') {
  if (!node) return;
  const s = String(text || '');
  if (!s) { node.textContent = ''; return; }
  const runs = parseCaptionRuns(s, {label});
  if (!runs.length || runs.every(r => r.kind === 'text')) { node.textContent = s; return; }
  const frag = document.createDocumentFragment();
  for (const r of runs) {
    if (!r || !r.text) continue;
    if (r.kind === 'title' || r.kind === 'panel') {
      const strong = document.createElement('strong');
      if (r.kind === 'title') strong.className = 'cap-title';
      else strong.className = 'cap-panel';
      strong.textContent = r.text;
      frag.appendChild(strong);
    } else {
      frag.appendChild(document.createTextNode(r.text));
    }
  }
  if (typeof node.replaceChildren === 'function') node.replaceChildren(frag);
  else { node.textContent = ''; node.appendChild(frag); }
}

function renderInlineFigureCard(fig, parent) {
  const card = el('figure', {class: 'art-fig', 'data-page': String(fig.page || 1), 'data-fig-id': fig.id}, parent);
  const head = el('div', {class: 'art-fig-head'}, card);
  const titleBtn = el('button', {class: 'art-fig-title', type: 'button', text: fig.label}, head);
  titleBtn.addEventListener('click', () => openLightbox(fig));
  el('span', {class: 'muted small grow', text: T('{0}쪽', fig.page)}, head);
  const pinBtn = el('button', {class: 'pill', type: 'button', text: '고정'}, head);
  pinBtn.addEventListener('click', () => pinFigure(fig, {toggle: true}));
  const lbBtn = el('button', {class: 'pill', type: 'button', text: '전체 화면'}, head);
  lbBtn.addEventListener('click', () => openLightbox(fig));
  const pdfBtn = el('button', {class: 'pill', type: 'button', text: 'PDF로 보기'}, head);
  pdfBtn.addEventListener('click', () => gotoPaperPage(fig.page, {preferPdf: true}));

  if (paper.viewer) {
    const canvas = el('canvas', {class: 'art-fig-canvas art-fig-loading', 'data-fig-page': String(fig.page), 'data-fig-id': fig.id}, card);
    const sz = paper.pageSizes && paper.pageSizes.get(fig.page);
    if (sz && sz.width > 0 && sz.height > 0) canvas.style.aspectRatio = `${sz.width} / ${sz.height}`;
    canvas.addEventListener('click', () => {
      if (!markEditor || !clean(markEditor.input.value)) openLightbox(fig);
    });
  }
  if (fig.text) {
    const cap = el('figcaption', {class: 'art-fig-cap'}, card);
    renderCaption(cap, fig.text, fig.label || '');
    const toggleCap = () => {
      const open = cap.classList.toggle('art-cap-open');
      if (moreBtn) moreBtn.textContent = open ? t('접기') : t('더 보기');
    };
    cap.addEventListener('click', toggleCap);
    let moreBtn = null;
    if (fig.text.length > 160) {
      moreBtn = el('button', {class: 'art-fig-more', type: 'button', text: '더 보기'}, card);
      moreBtn.addEventListener('click', toggleCap);
    }
  }
  return card;
}

/* A figure is as high as its page until it is drawn and cut down to what is on it. Over the head of the reader that would pull up what they
   are reading: they are put back at their line. And it waits while the page is moving, which being put back would bring to a stand; it is out
   of sight. */
function fitFigure(canvas) {
  if (!canvas.isConnected || !(canvas.width > 0 && canvas.height > 0)) return;
  const over = boxOf(canvas).top < boxOf($('paper-article')).top;
  if (over && Date.now() - paper.movedAt < 250) { setTimeout(() => fitFigure(canvas), 120); return; }
  canvas.style.aspectRatio = `${canvas.width} / ${canvas.height}`;
  if (over) showPlace();
}
async function drainArticleFigQueue() {
  if (paper.figBusy || !paper.viewer) return;
  paper.figBusy = true;
  try {
    while (paper.figQueue.length && paper.viewer && !$('paper').hidden) {
      const canvas = paper.figQueue.shift();
      if (!canvas || !canvas.isConnected) continue;
      const ok = await paper.viewer.renderPageTo(Number(canvas.dataset.figPage) || 1, canvas, {maxWidth: 960, maxPixels: 2.6e6, trim: true}).catch(() => false);
      if (canvas.isConnected) {
        if (ok) fitFigure(canvas);
        canvas.classList.remove('art-fig-loading');
        if (ok) canvas.classList.add('art-fig-ready');
      }
    }
  } finally {
    paper.figBusy = false;
  }
}

function observeArticleFigures() {
  disconnectArticleObserver();
  const host = $('paper-article');
  if (!host || !paper.viewer) return;
  const canvases = [...host.querySelectorAll('.art-fig-canvas')];
  if (!canvases.length) return;
  const queueOne = canvas => {
    const key = canvas.dataset.figId || canvas.dataset.figPage;
    if (!key || paper.renderedFigs.has(key) || !paper.viewer) return;
    paper.renderedFigs.add(key);
    paper.figQueue.push(canvas);
    drainArticleFigQueue();
  };
  // Eagerly draw the first two figures immediately so they never wait for IntersectionObserver timing on iOS.
  for (const c of canvases.slice(0, 2)) queueOne(c);
  const rest = canvases.slice(2);
  if (!rest.length) return;
  if (typeof IntersectionObserver === 'function') {
    paper.artObserver = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        queueOne(entry.target);
        if (paper.artObserver) paper.artObserver.unobserve(entry.target);
      }
    }, {root: host, rootMargin: '600px 0px'});
    for (const c of rest) paper.artObserver.observe(c);
  } else {
    for (const c of rest.slice(0, 2)) queueOne(c);
  }
}

function renderPaperArticle() {
  const host = $('paper-article');
  if (!host) return;
  disconnectArticleObserver();
  host.textContent = '';
  const art = paper.article;
  if (!art) {
    el('p', {class: 'art-status', text: '읽기 좋게 정리하는 중…'}, host);
    return;
  }
  const inner = el('div', {class: 'art-inner'}, host);
  const head = el('header', {class: 'art-head', 'data-page': '1'}, inner);
  const kickerBits = [art.meta.venue, art.meta.year, art.meta.words ? T('약 {0}분', art.meta.minutes) : ''].filter(Boolean);
  if (kickerBits.length) el('p', {class: 'art-kicker', text: kickerBits.join(' · ')}, head);
  el('h1', {class: 'art-title', text: art.meta.title || '(제목 없음)'}, head);
  if (art.meta.authors) el('p', {class: 'art-authors', text: art.meta.authors}, head);

  const majors = majorSectionsOf(art, paper.guide);
  const majorByTarget = new Map(majors.filter(m => m.targetId).map(m => [m.targetId, m.id]));

  if (art.abstract) {
    const abs = el('section', {
      class: 'art-abs', 'data-page': '1', 'data-sec-id': 'art-abs', 'data-block-id': 'art-abs',
      'data-jump-anchor': majorByTarget.get('art-abs') || 'jump-abstract'
    }, inner);
    el('p', {class: 'art-abs-label', text: '초록'}, abs);
    let absIdx = 0;
    for (const para of art.abstract.split(/\n\s*\n/)) {
      if (!clean(para)) continue;
      appendRichParagraph(para, abs, 1, '', `tr-abs-${absIdx++}`);
    }
  }

  let bodyIdx = 0;
  for (const sec of art.sections || []) {
    const secAttrs = {
      class: 'art-sec', 'data-page': String(sec.page || 1),
      'data-sec-id': sec.id || '', 'data-sec-title': sec.heading || '',
      'data-sec-level': String(sec.level || 1)
    };
    if (majorByTarget.has(sec.id)) secAttrs['data-jump-anchor'] = majorByTarget.get(sec.id);
    const wrap = el('section', secAttrs, inner);
    const bodyWrap = el('div', {class: 'art-sec-body'}, wrap);
    if (sec.heading) {
      const row = el('div', {class: 'art-sec-head'}, wrap);
      wrap.insertBefore(row, bodyWrap);
      if (sec.level > 1) el('h3', {class: 'art-h3', text: sec.heading}, row);
      else el('h2', {class: 'art-h2', text: sec.heading}, row);
      if (sec.page) {
        const pg = el('button', {class: 'art-page-tag', type: 'button', text: T('{0}쪽', sec.page)}, row);
        pg.addEventListener('click', () => gotoPaperPage(sec.page, {preferPdf: true}));
      }
      if (sec.level <= 1) {
        const foldBtn = el('button', {
          class: 'art-sec-toggle', type: 'button', 'aria-expanded': 'true', 'aria-label': t('구역 접기'),
          html: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>'
        }, row);
        foldBtn.addEventListener('click', () => setSectionFolded(wrap, !wrap.classList.contains('art-collapsed')));
      }
    }
    for (const block of sec.blocks || []) {
      const trId = block.id || `tr-b-${bodyIdx++}`;
      appendRichParagraph(block.text, bodyWrap, block.page, block.id, trId);
      for (const fig of block.figuresAfter || []) renderInlineFigureCard(fig, bodyWrap);
    }
  }

  if (art.trailingFigures && art.trailingFigures.length) {
    const tail = el('section', {class: 'art-sec'}, inner);
    const row = el('div', {class: 'art-sec-head'}, tail);
    el('h2', {class: 'art-h2', text: '본문에서 직접 언급되지 않은 그림'}, row);
    for (const fig of art.trailingFigures) renderInlineFigureCard(fig, tail);
  }

  observeArticleFigures();
  paintArticleMarks();
  renderPaperStrip();
  syncActiveFigureUI();
  if (paper.trOpen) refreshPaperTranslation();
  showPlace();       // where it was left, or where they have read to since the words came without the figures
  updateArticleProgress(host);
}

function renderPaperStrip() {
  const strip = $('paper-strip');
  if (!strip) return;
  if ($('paper-stage').hidden) { strip.hidden = true; return; }
  const majors = majorSectionsOf(paper.article, paper.guide);
  const figs = (paper.guide && paper.guide.figures) || [];
  const outline = (paper.guide && paper.guide.outline) || [];
  strip.textContent = '';
  if (!majors.length && !figs.length && !outline.length) {
    if (paper.guideLoading) {
      el('span', {class: 'strip-note', text: '그림·참고문헌 정리 중…'}, strip);
      strip.hidden = false;
    } else {
      strip.hidden = true;
    }
    return;
  }
  for (const sec of majors) {
    const btn = el('button', {
      class: 'strip-jump', type: 'button', 'data-jump-id': sec.id, 'data-jump-page': String(sec.page || 1),
      text: majorLabelOf(sec)
    }, strip);
    btn.addEventListener('click', () => jumpToMajorSection(sec));
  }
  if (majors.length && figs.length) el('span', {class: 'strip-sep', 'aria-hidden': 'true'}, strip);
  for (const fig of figs) {
    const chip = el('button', {
      class: 'strip-fig', type: 'button', 'data-fig-id': fig.id,
      title: fig.label, text: shortFigLabel(fig)
    }, strip);
    chip.addEventListener('click', () => openFigureSmart(fig));
  }
  if (outline.length) {
    if (majors.length || figs.length) el('span', {class: 'strip-sep', 'aria-hidden': 'true'}, strip);
    const secBtn = el('button', {class: 'strip-sec', type: 'button', text: paper.activeSection || t('목차')}, strip);
    secBtn.addEventListener('click', () => {
      paper.navTab = 'outline';
      togglePaperNav(true);
    });
  }
  strip.hidden = false;
  if (!paper.activeJumpId && majors.length) paper.activeJumpId = majors[0].id;
  syncActiveJumpUI();
  syncActiveFigureUI();
  highlightNearStripFigures();
}

function highlightNearStripFigures() {
  const strip = $('paper-strip');
  if (!strip || strip.hidden || !paper.guide) return;
  const page = paper.viewMode === 'read' ? paper.articlePage : (paper.viewer ? paper.viewer.page() : 1);
  const figs = paper.guide.figures || [];
  const nearIds = new Set(figs.filter(f => f.page === page || (f.mentionPages || []).includes(page)).map(f => f.id));
  for (const btn of strip.querySelectorAll('.strip-fig')) {
    btn.classList.toggle('near', nearIds.has(btn.dataset.figId));
  }
}

function syncActiveFigureUI() {
  const lb = $('paper-lb');
  const pin = $('paper-pin');
  const openId = (lb && !lb.hidden && paper.lbFig) ? paper.lbFig.id
    : (pin && !pin.hidden && paper.activePin) ? paper.activePin.id : '';
  const strip = $('paper-strip');
  if (strip) {
    for (const btn of strip.querySelectorAll('.strip-fig')) {
      const on = !!openId && btn.dataset.figId === openId;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', String(on));
    }
  }
  const host = $('paper-article');
  if (host) {
    for (const btn of host.querySelectorAll('.art-fig-link')) {
      btn.classList.toggle('on', !!openId && btn.dataset.figId === openId);
    }
  }
}

function closePaperOverlays() {
  const nav = $('paper-nav'), pin = $('paper-pin'), cite = $('paper-cite'), lb = $('paper-lb');
  if (nav) nav.hidden = true;
  if (pin) pin.hidden = true;
  if (cite) cite.hidden = true;
  if (lb) {
    lb.hidden = true;
    lb.classList.remove('lb-dragging');
    lb.style.opacity = '';
  }
  const card = $('paper-lb-card');
  if (card) card.style.transform = '';
  paper.activeCiteKey = '';
  const btn = $('paper-guide');
  if (btn) btn.setAttribute('aria-expanded', 'false');
  syncActiveFigureUI();
}

function resizeViewerSoon() {
  if (!paper.viewer) return;
  requestAnimationFrame(() => { if (paper.viewer) paper.viewer.resize(); });
}

async function buildPaperGuide(item) {
  const {viewer} = paper;
  if (!viewer) return;
  paper.guideLoading = true;
  renderPaperStrip();
  if (!$('paper-nav').hidden) renderPaperNav();
  const {pages, pageSizes, bookmarks} = await viewer.extractTexts();
  if (paper.viewer !== viewer) return;       // closed, and what it gave up then is only part of the paper
  paper.articlePages = pages;
  paper.pageSizes = pageSizes || null;
  const readablePaper = listen.item && listen.item.key === item.key ? listen.paper : null;
  paper.guide = extractPaperGuide(pages, {readablePaper, bookmarks});
  if (!doiOf(item) && pages && pages.size) {
    const foundDoi = extractDoiFromText(pages.get(1) || '')
      || (pages.size > 1 ? extractDoiFromText(pages.get(pages.size) || '') : '');
    if (foundDoi) saveCachedMeta(item.key, {title: displayTitleOf(item), doi: foundDoi});
  }
  paper.article = buildArticle(pages, {
    title: displayTitleOf(item),
    authors: authorsOf(item),
    venue: venueOf(item),
    year: yearOf(item),
    abstract: clean(item.data.abstractNote),
    guide: paper.guide,
    readablePaper
  });
  paper.guideLoading = false;
  paper.viewer.setGuide(paper.guide);
  if (!$('paper-nav').hidden) renderPaperNav();
  if (paper.viewMode === 'read') {
    if (!paper.article.hasBody) {
      applyPaperViewMode('pdf', {save: false});
      toast('이 PDF는 텍스트가 없어 원본 PDF로 보여 줍니다');
    } else {
      renderPaperArticle();
      reportPaperPage(paper.articlePage, paper.pages || paper.article.meta.pages);
    }
  } else {
    renderPaperStrip();
    if (paper.trOpen) refreshPaperTranslation();
  }
}

/* ---------- Mobile Split-View & Bilingual Paper Translation ---------- */
const trLayoutLabel = layout => (layout === 'side' ? t('나란히') : layout === 'inline' ? t('문단별') : t('위·아래'));
const TR_DETENTS = [0.32, 0.48, 0.66];
const TR_CACHE_KEEP = 150;

function disconnectTrObserver() {
  if (paper.trObserver) { try { paper.trObserver.disconnect(); } catch (_) {} paper.trObserver = null; }
}

function clearInlineTranslations() {
  const host = $('paper-article');
  if (!host) return;
  for (const node of [...host.querySelectorAll('.art-tr')]) node.remove();
}

function resetPaperTranslation() {
  if (paper.trSaveTimer && paper.item && paper.trMap.size) {
    clearTimeout(paper.trSaveTimer); paper.trSaveTimer = null;
    flushTrCacheNow(paper.item.key, paper.trTarget, paper.trMap);
  }
  if (paper.trAllAbort) { try { paper.trAllAbort.abort(); } catch (_) {} paper.trAllAbort = null; }
  paper.trAllBusy = false;
  paper.trOpen = false;
  paper.trBlocks = [];
  paper.trMap = new Map();
  paper.trPending = new Set();
  paper.trFailed = new Set();
  paper.trSavedPairs = null;
  paper.trSavedFrom = paper.trSeen = '';
  paper.trKeyWarned = false;
  paper.trSource = '';
  paper.trActiveId = '';
  paper.trLoadedKey = '';
  clearTimeout(paper.trSaveTimer); paper.trSaveTimer = null;
  disconnectTrObserver();
  clearInlineTranslations();
  const pane = $('paper-tr-pane'), stage = $('paper-stage'), btn = $('paper-tr');
  if (pane) { pane.hidden = true; pane.classList.remove('inline-bar'); pane.style.height = ''; }
  if (stage) stage.classList.remove('tr-stack', 'tr-side');
  if (btn) { btn.classList.remove('on'); btn.setAttribute('aria-pressed', 'false'); }
  const body = $('paper-tr-body');
  if (body) body.textContent = '';
}

function collectTrBlocks() {
  const blocks = [];
  const art = paper.article;
  if (art) {
    if (art.abstract) {
      let absIdx = 0;
      for (const para of art.abstract.split(/\n\s*\n/)) {
        const text = clean(para);
        if (!text) continue;
        blocks.push({
          id: `tr-abs-${absIdx}`, blockId: 'art-abs', page: 1,
          heading: absIdx === 0 ? t('초록') : '', text, hash: hashBlockText(text)
        });
        absIdx++;
      }
    }
    let bodyIdx = 0;
    for (const sec of art.sections || []) {
      let firstInSec = true;
      for (const b of sec.blocks || []) {
        const text = clean(b.text);
        if (!text) continue;
        const id = b.id || `tr-b-${bodyIdx++}`;
        blocks.push({
          id, blockId: b.id || '', page: b.page || sec.page || 1,
          heading: firstInSec ? (sec.heading || '') : '', text, hash: hashBlockText(text)
        });
        firstInSec = false;
      }
    }
  } else if (paper.articlePages && paper.articlePages.size) {
    let idx = 0;
    for (const [pageNum, pageText] of [...paper.articlePages.entries()].sort((a, b) => a[0] - b[0])) {
      for (const para of String(pageText || '').split(/\n\s*\n/)) {
        const text = clean(para);
        if (text.length < 24) continue;
        blocks.push({id: `tr-pg-${idx++}`, blockId: '', page: pageNum, heading: '', text, hash: hashBlockText(text)});
      }
    }
  }
  return blocks;
}

function applyTrRatio() {
  const pane = $('paper-tr-pane'), stage = $('paper-stage');
  if (!pane) return;
  if (paper.trLayout !== 'stack') { pane.style.height = ''; return; }
  const saved = Number(localStorage.getItem(KEYS.trRatio));
  const ratio = Number.isFinite(saved) && saved >= 0.24 && saved <= 0.76 ? saved : 0.48;
  const stageH = stage ? stage.clientHeight : 0;
  if (stageH > 260) pane.style.height = `${Math.max(148, Math.round(stageH * ratio))}px`;
  else pane.style.height = `${Math.round(ratio * 100)}%`;
}

function applyTrLayout() {
  const stage = $('paper-stage'), pane = $('paper-tr-pane'), layoutBtn = $('paper-tr-layout'), btn = $('paper-tr');
  const open = paper.trOpen;
  if (btn) { btn.classList.toggle('on', open); btn.setAttribute('aria-pressed', String(open)); }
  if (!pane || !stage) return;
  if (!open) {
    pane.hidden = true;
    pane.classList.remove('inline-bar');
    pane.style.height = '';
    stage.classList.remove('tr-stack', 'tr-side');
    clearInlineTranslations();
    resizeViewerSoon();
    return;
  }
  const allowInline = paper.viewMode === 'read';
  paper.trLayout = normalizeSplitLayout(paper.trLayout, {wide: (window.innerWidth || 0) >= 720, allowInline});
  pane.hidden = false;
  stage.classList.toggle('tr-stack', paper.trLayout === 'stack' || paper.trLayout === 'inline');
  stage.classList.toggle('tr-side', paper.trLayout === 'side');
  pane.classList.toggle('inline-bar', paper.trLayout === 'inline');
  if (layoutBtn) layoutBtn.textContent = trLayoutLabel(paper.trLayout);
  applyTrRatio();
  resizeViewerSoon();
}

/* The words of a translation note, however its HTML has been put since. */
const savedWords = html => parseNotePairs(html || '').pairs.map(pair => clean(pair.translation)).join('\n');

/* A note that is about to be saved to has been on this screen first. One that has not — the answer was
   slow, or it was changed on the Mac since the last sync — is put there instead of being written over;
   where nothing of it fits this text, it is said that there is one. Pressing again then goes ahead. */
function showBeforeOver(item, key, html) {
  nowTranslated(item.key, key, html);
  paper.trSeen = '';
  paper.trSource = '';
  const shown = takeSavedNote({key, html});
  paper.trSeen = key;
  toast(shown ? t('Zotero에 저장된 번역이 있어 덮어쓰지 않고 불러왔습니다')
              : t('Zotero에 다른 번역 노트가 있습니다. 한 번 더 누르면 그 노트에 지금 번역을 더합니다'));
}

/* The papers whose translation is on its way there: it is not sent twice, whichever screen it is asked for on. */
const trOut = new Set();
async function saveTranslationToZotero() {
  const item = paper.item;
  if (!item || trOut.has(item.key)) return;
  // As it is now: the reader may go on, or go to the other language, while this is on its way.
  const target = paper.trTarget, seen = paper.trSeen, blocks = paper.trBlocks, map = new Map(paper.trMap), title = displayTitleOf(item);
  if (!buildTranslationNoteHtml(title, target, blocks, map)) { toast('저장할 번역이 없습니다'); return; }
  const btn = $('paper-tr-save');
  trOut.add(item.key);
  if (btn) btn.disabled = true;
  const shown = ((TRANSLATIONS.get(item.key) || {}).notes || []).find(note => note.key === seen);
  const [change] = putDown([{kind: 'translation', key: `${item.key}:${target}`, value: {
    item: item.key, target, title, blocks: blocks.map(({id, page, heading, text, hash}) => ({id, page, heading, text, hash})),
    map: Object.fromEntries(map), seen: {key: shown ? seen : '', words: shown ? savedWords(shown.html) : ''}
  }}]);
  try {
    const {answer, held, offline} = await seeIn(change, async ({value, token}) => {
      // Not known is not "none", which saved a second one; and a signal that never answers is said to be none.
      const {note, row, binned} = await noteToAddTo(item, target);
      if (!note) return putTranslation(value, {token, binned});
      const now = row.data.note || note.html, html = addToNote(now, blocks, map, target);
      // With nothing to add to it, it went in before, and only the answer to that was lost.
      if ((seen !== note.key || savedWords(now) !== savedWords(note.html)) && savedWords(now) !== savedWords(html)) {
        throw Object.assign(new Error('Zotero에 다른 번역 노트가 있어 저장하지 않았습니다'), {refused: true, there: {key: note.key, html: now}});
      }
      const kept = keptOther(html, blocks, map);
      return putTranslation(value, {key: note.key, version: row.version, html, kept, idle: !!kept && html === now});
    }, {keeps: error => error.status !== 412 && shouldHold(error)});
    if (held) TRANSLATIONS.delete(item.key);           // it may be there all the same, so the next time Zotero is asked again
    toast(held ? heldSaid(offline) : answer || t('Zotero 번역 노트로 저장했습니다'));
  } catch (err) {
    if (err.there) {
      if (paper.item === item && paper.trTarget === target) showBeforeOver(item, err.there.key, err.there.html);
      else toast(err.message);
      return;
    }
    TRANSLATIONS.delete(item.key);
    toast((err && err.message && /[가-힣]/.test(err.message)) ? err.message : '번역 노트를 저장하지 못했습니다');
  } finally {
    trOut.delete(item.key);
    if (btn && !(paper.item && trOut.has(paper.item.key))) btn.disabled = false;
  }
}
/* Into the note there is (`key`), or as a new one; and what is known here of the paper's translations goes by that. The answer is
   what is to be said where it is not simply all in there: a note keeps the other translation it may have had of a paragraph
   (`kept`: of how many), and there may be nothing to be written into it then (`idle`). */
async function putTranslation({item, target, title, blocks, map}, {key = '', version = 0, html = '', kept = 0, idle = false, token = '', whole = true, binned = false}) {
  const words = new Map(Object.entries(map));
  if (key && !idle) await api(`/items/${key}`, {method: 'PATCH', body: {note: html}, headers: {'If-Unmodified-Since-Version': String(version || 0)}});
  if (!key) {
    html = buildTranslationNoteHtml(title, target, blocks, words);
    const response = await api('/items', {method: 'POST', headers: {'Zotero-Write-Token': token},
      body: [{itemType: 'note', parentItem: item, note: html, tags: []}]});
    const result = await response.json(), failed = result.failed && Object.values(result.failed)[0];
    if (failed) throw refusedByName(failed, t('번역 노트를 저장하지 못했습니다'));
    key = ((result.successful && Object.values(result.successful)[0]) || {}).key || '';
  }
  nowTranslated(item, key, html);
  const said = binned ? t('다른 곳에서 지운 번역 노트라 새 노트로 저장했습니다') : !kept ? '' : idle ? t('노트에 이미 다른 번역이 있어 그대로 두었습니다')
    : T('Zotero 번역 노트로 저장했습니다. 노트에 다른 번역이 있던 문단 {0}개는 그대로 두었습니다', kept);
  if (!whole || !paper.item || paper.item.key !== item || paper.trTarget !== target) return said;
  paper.trSeen = paper.trSavedFrom = key;
  paper.trSavedPairs = ofLanguage(parseNotePairs(html).pairs, target);
  paper.trSource = 'zotero';
  paper.trSavedCount = blocks.reduce((n, block) => n + (words.has(block.hash) ? 1 : 0), 0);
  updateTrStatus();
  return said;
}
/* One that waited. Zotero is asked what there is by now: into a note that is still as it was on the screen then goes all of it,
   and into any other only what that has no translation of. */
async function deliverTranslation(value, token) {
  const {item, target, blocks, map, seen} = value, rows = await askChildren(item);
  TRANSLATIONS.set(item, {notes: translationsIn(rows), all: true});
  const note = translationFrom({key: item}, target, true);
  if (!note) return putTranslation(value, {token, binned: !!seen.key}).catch(takenBefore);
  const pairs = ofLanguage(parseNotePairs(note.html).pairs, target), there = matchSavedTranslation(blocks, pairs);
  const whole = note.key === seen.key && savedWords(note.html) === seen.words;
  const has = new Set(whole ? [] : blocks.filter(block => there.has(block.id)).map(block => block.hash));
  const html = addToNote(note.html, blocks, new Map(Object.entries(map).filter(([hash]) => !has.has(hash))), target);
  return putTranslation(value, {key: note.key, version: rows.find(row => row.key === note.key).version, html,
    kept: keptOther(html, blocks, new Map(Object.entries(map))), idle: html === note.html, whole});
}

function updateTrStatus() {
  const statusEl = $('paper-tr-status'), allBtn = $('paper-tr-all');
  const langBtn = $('paper-tr-lang'), saveBtn = $('paper-tr-save'), prog = $('paper-tr-progress');
  const total = paper.trBlocks.length;
  const done = paper.trBlocks.reduce((n, b) => n + (paper.trMap.has(b.hash) ? 1 : 0), 0);
  if (statusEl) {
    if (!total) statusEl.textContent = t('번역');
    else if (paper.trAllBusy) statusEl.textContent = T('번역 중 {0}/{1}', done, total);
    else if (done >= total) statusEl.textContent = paper.trSource === 'zotero' ? t('Zotero 번역본') : t('번역 완료');
    else if (done > 0) statusEl.textContent = T('번역 · {0}/{1}', done, total);
    else statusEl.textContent = t('번역');
  }
  if (allBtn) {
    allBtn.hidden = total === 0 || (done >= total && !paper.trAllBusy);
    allBtn.textContent = paper.trAllBusy ? t('중지') : t('전체 번역');
  }
  if (langBtn) {
    const lbl = paper.trTarget === 'en' ? 'EN' : '한국어';
    langBtn.textContent = lbl;
    langBtn.setAttribute('aria-label', `${t('번역 언어')}: ${lbl}`);
  }
  if (saveBtn) {
    const hasUnsaved = paper.trSource !== 'zotero' || done > (paper.trSavedCount || 0);
    saveBtn.hidden = !(done > 0 && paper.item && hasUnsaved && !paper.trAllBusy);
  }
  if (prog) {
    const showProg = total > 0 && (paper.trAllBusy || (done > 0 && done < total));
    prog.hidden = !showProg;
    if (showProg) prog.style.setProperty('--tr-pct', String(Math.max(0.03, Math.min(1, done / total))));
  }
}

async function flushTrCacheNow(itemKey, target, map) {
  if (!itemKey || !map || !map.size) return;
  const cacheKey = `${itemKey}:${target}`;
  const snapshot = Object.fromEntries(map.entries());
  try {
    await DB.put('translations', [{key: cacheKey, target, map: snapshot, at: Date.now()}]);
    const rows = await DB.all('translations');
    if (rows.length > TR_CACHE_KEEP) {
      const old = rows.sort((a, b) => (a.at || 0) - (b.at || 0)).slice(0, rows.length - TR_CACHE_KEEP);
      await DB.remove('translations', old.map(r => r.key));
    }
  } catch (_) {}
}

function scheduleSaveTrCache() {
  if (!paper.item || !paper.trMap.size) return;
  const itemKey = paper.item.key, target = paper.trTarget;
  clearTimeout(paper.trSaveTimer);
  paper.trSaveTimer = setTimeout(() => {
    paper.trSaveTimer = null;
    flushTrCacheNow(itemKey, target, paper.trMap);
  }, 450);
}

function paintTrNodeState(node, block) {
  if (!node || !block) return;
  const translated = paper.trMap.get(block.hash);
  node.classList.remove('pending', 'failed');
  if (translated) {
    node.textContent = translated;
  } else if (paper.trPending.has(block.hash)) {
    node.classList.add('pending');
    node.textContent = t('번역 중…');
  } else if (paper.trFailed.has(block.hash)) {
    node.classList.add('failed');
    node.textContent = t('번역 실패 · 다시 시도');
  } else {
    node.classList.add('pending');
    node.textContent = t('눌러서 번역');
  }
}

function updateTrBlockUI(block) {
  if (!block) return;
  const body = $('paper-tr-body');
  if (body) {
    const card = body.querySelector(`.tr-block[data-tr-id="${block.id}"]`);
    if (card) paintTrNodeState(card, block);
  }
  const art = $('paper-article');
  if (art) {
    const inlineNode = art.querySelector(`.art-tr[data-tr-for="${block.id}"]`);
    if (inlineNode) paintTrNodeState(inlineNode, block);
  }
  updateTrStatus();
}

async function translateBlockById(id, {force = false, replace = false, signal = undefined} = {}) {
  const block = paper.trBlocks.find(b => b.id === id);
  if (!block) return 'skipped';
  if (!force && !replace && paper.trMap.has(block.hash)) { updateTrBlockUI(block); return 'skipped'; }
  if (paper.trPending.has(block.hash)) return 'skipped';
  const ownerKey = paper.item && paper.item.key;
  const target = paper.trTarget;
  const prevText = replace ? paper.trMap.get(block.hash) : '';
  paper.trPending.add(block.hash);
  paper.trFailed.delete(block.hash);
  if (!replace) updateTrBlockUI(block);
  try {
    const res = await translateText(block.text, {
      target,
      apiKey: localStorage.getItem(KEYS.trKey) || '',
      signal
    });
    if (!paper.item || paper.item.key !== ownerKey || paper.trTarget !== target) return 'skipped';
    paper.trPending.delete(block.hash);
    if (res && res.keyAuthError && !paper.trKeyWarned) {
      paper.trKeyWarned = true;
      toast('AI 번역 키가 거부되어 무료 자동 번역으로 전환했습니다');
    }
    if (res && res.text) {
      // The saved translation came while this one was being made, and it is the one that is kept.
      if (!replace && paper.trMap.has(block.hash)) { updateTrBlockUI(block); return 'skipped'; }
      paper.trMap.set(block.hash, res.text);
      if (paper.trSource !== 'zotero') paper.trSource = res.provider || '';
      updateTrBlockUI(block);
      scheduleSaveTrCache();
      return true;
    }
    if (!prevText) paper.trFailed.add(block.hash);
    else toast('번역하지 못했습니다');
    updateTrBlockUI(block);
    return false;
  } catch (err) {
    paper.trPending.delete(block.hash);
    if (err && err.name === 'AbortError') { updateTrBlockUI(block); return 'skipped'; }
    if (!paper.item || paper.item.key !== ownerKey || paper.trTarget !== target) return 'skipped';
    if (!prevText) paper.trFailed.add(block.hash);
    else toast('번역하지 못했습니다');
    updateTrBlockUI(block);
    if (err && err.status === 429) return 'rate_limited';
    return false;
  }
}

function translateAround(id, ahead = 3) {
  if (!paper.trOpen || !paper.trBlocks.length) return;
  const idx = id ? paper.trBlocks.findIndex(b => b.id === id) : 0;
  const start = idx >= 0 ? idx : 0;
  const slice = paper.trBlocks.slice(start, start + ahead + 1);
  for (const b of slice) {
    if (!paper.trMap.has(b.hash) && !paper.trPending.has(b.hash) && !paper.trFailed.has(b.hash)) {
      translateBlockById(b.id).catch(() => {});
    }
  }
}

async function translateAllBlocks() {
  if (paper.trAllBusy) {
    if (paper.trAllAbort) { try { paper.trAllAbort.abort(); } catch (_) {} }
    paper.trAllAbort = null;
    paper.trAllBusy = false;
    updateTrStatus();
    return;
  }
  const todo = paper.trBlocks.filter(b => !paper.trMap.has(b.hash));
  if (!todo.length) { updateTrStatus(); return; }
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  paper.trAllAbort = ctrl;
  paper.trAllBusy = true;
  updateTrStatus();
  let cursor = 0, hitLimit = false, failStreak = 0;
  const pace = ms => new Promise(resolve => setTimeout(resolve, ms));
  const worker = async () => {
    while (paper.trAllBusy && !hitLimit && (!ctrl || !ctrl.signal.aborted)) {
      const idx = cursor++;
      if (idx >= todo.length) break;
      const outcome = await translateBlockById(todo[idx].id, {force: true, signal: ctrl ? ctrl.signal : undefined});
      if (outcome === 'rate_limited') {
        hitLimit = true;
        if (ctrl) { try { ctrl.abort(); } catch (_) {} }
        break;
      }
      if (outcome === 'skipped') continue;
      failStreak = outcome === true ? 0 : failStreak + 1;
      if (failStreak >= 4) { hitLimit = true; break; }
      if (cursor < todo.length && paper.trAllBusy && (!ctrl || !ctrl.signal.aborted)) await pace(240);
    }
  };
  try {
    await Promise.all([worker(), worker()]);
    if (hitLimit) toast('번역 요청 한도에 도달해 전체 번역을 잠시 멈췄습니다');
  } finally {
    if (paper.trAllAbort === ctrl) {
      paper.trAllAbort = null;
      paper.trAllBusy = false;
      updateTrStatus();
    }
  }
}

function syncTrToBlock(id, {scrollPane = true} = {}) {
  if (!id || !paper.trOpen || paper.trLayout === 'inline') return;
  const body = $('paper-tr-body');
  if (!body) return;
  if (paper.trActiveId !== id) {
    paper.trActiveId = id;
    for (const elNode of body.querySelectorAll('.tr-block.active')) elNode.classList.remove('active');
    const target = body.querySelector(`.tr-block[data-tr-id="${id}"]`);
    if (target) {
      target.classList.add('active');
      if (scrollPane) {
        const want = Math.max(0, (target.offsetTop || 0) - 12);
        if (typeof body.scrollTo === 'function') {
          try { body.scrollTo({top: want, behavior: 'smooth'}); } catch (_) { body.scrollTop = want; }
        } else {
          body.scrollTop = want;
        }
      }
    }
  }
  translateAround(id, 3);
}

function syncTrToPage(page) {
  if (!paper.trOpen || !paper.trBlocks.length) return;
  const hit = paper.trBlocks.find(b => b.page >= page) || paper.trBlocks[paper.trBlocks.length - 1];
  if (hit) syncTrToBlock(hit.id, {scrollPane: true});
}

function observeTrBlocks(container, selector) {
  disconnectTrObserver();
  if (!container || !paper.trOpen) return;
  const nodes = [...container.querySelectorAll(selector)];
  if (!nodes.length) return;
  if (typeof IntersectionObserver === 'function') {
    paper.trObserver = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const id = entry.target.dataset.trId || entry.target.dataset.trFor;
        if (id) translateAround(id, 2);
      }
    }, {root: container, rootMargin: '220px 0px'});
    for (const n of nodes) paper.trObserver.observe(n);
  } else {
    translateAround(nodes[0].dataset.trId || nodes[0].dataset.trFor, 3);
  }
}

function paintInlineTranslations() {
  clearInlineTranslations();
  if (!paper.trOpen || paper.trLayout !== 'inline') return;
  const host = $('paper-article');
  if (!host) return;
  for (const block of paper.trBlocks) {
    const pNode = host.querySelector(`.art-p[data-tr-id="${block.id}"]`);
    if (!pNode || !pNode.parentNode) continue;
    const box = document.createElement('div');
    box.className = 'art-tr';
    box.dataset.trFor = block.id;
    paintTrNodeState(box, block);
    box.addEventListener('click', event => {
      event.stopPropagation();
      if (!paper.trMap.has(block.hash)) translateBlockById(block.id, {force: true});
    });
    pNode.parentNode.insertBefore(box, pNode.nextSibling);
  }
  observeTrBlocks(host, '.art-tr');
  updateTrStatus();
}

let heldTrBlock = () => false;
function renderPaperTranslation({focusId = ''} = {}) {
  const body = $('paper-tr-body');
  if (!body || !paper.trOpen) return;
  disconnectTrObserver();
  if (paper.trLayout === 'inline') {
    body.textContent = '';
    paintInlineTranslations();
    if (focusId) translateAround(focusId, 2);
    else if (paper.trBlocks.length) translateAround(paper.trBlocks[0].id, 3);
    return;
  }
  clearInlineTranslations();
  body.textContent = '';
  if (!paper.trBlocks.length) {
    el('p', {class: 'muted small', text: '번역할 본문이 없습니다'}, body);
    updateTrStatus();
    return;
  }
  const frag = document.createDocumentFragment();
  for (const block of paper.trBlocks) {
    if (block.heading) el('h4', {class: 'tr-sec-h', text: block.heading}, frag);
    const card = document.createElement('p');
    card.className = 'tr-block';
    card.dataset.trId = block.id;
    card.dataset.page = String(block.page || 1);
    if (paper.trActiveId === block.id) card.classList.add('active');
    paintTrNodeState(card, block);
    card.addEventListener('click', () => {
      if (heldTrBlock()) return;
      paper.trSyncLock = Date.now() + 550;
      if (!paper.trMap.has(block.hash)) translateBlockById(block.id, {force: true});
      syncTrToBlock(block.id, {scrollPane: false});
      if (paper.viewMode === 'read' && !$('paper-article').hidden) {
        const orig = $('paper-article').querySelector(`.art-p[data-tr-id="${block.id}"]`);
        if (orig) scrollArticleToElement(orig);
      } else {
        gotoPaperPage(block.page);
      }
    });
    frag.appendChild(card);
  }
  body.appendChild(frag);
  observeTrBlocks(body, '.tr-block');
  updateTrStatus();
  const initialId = focusId || paper.trActiveId
    || (paper.viewMode === 'pdf' && paper.viewer
        ? (paper.trBlocks.find(b => b.page >= paper.viewer.page())?.id || paper.trBlocks[0].id)
        : (paper.trBlocks.find(b => b.page >= paper.articlePage)?.id || paper.trBlocks[0].id));
  if (initialId) syncTrToBlock(initialId, {scrollPane: true});
}

/* A saved translation, put on the screen in place of whatever a machine has made of the same paragraphs.
   Whether any of it was: only a note that has been seen may be written over. */
function takeSavedNote(note) {
  const pairs = ofLanguage(parseNotePairs(note.html).pairs, paper.trTarget);
  paper.trSavedPairs = pairs;
  paper.trSavedFrom = note.key;
  const fits = applySavedPairsToBlocks(pairs);
  if (fits) paper.trSeen = note.key;
  for (const block of paper.trBlocks) updateTrBlockUI(block);
  return fits;
}

function applySavedPairsToBlocks(pairs) {
  if (!pairs || !pairs.length || !paper.trBlocks.length) return false;
  const matched = matchSavedTranslation(paper.trBlocks, pairs);
  if (matched.size) {
    paper.trSource = 'zotero';
    paper.trSavedCount = matched.size;
    for (const [blockId, txt] of matched) {
      const blk = paper.trBlocks.find(b => b.id === blockId);
      if (blk && txt) paper.trMap.set(blk.hash, txt);
    }
  }
  return matched.size > 0;
}

async function loadSavedTranslationsForPaper() {
  if (!paper.item || !paper.trBlocks.length) return;
  // Sample across start, middle, and end so a Korean paper with an English abstract picks 'en', not 'ko'.
  const total = paper.trBlocks.length;
  const picks = total <= 6
    ? paper.trBlocks
    : [0, 1, Math.floor(total * 0.35), Math.floor(total * 0.55), Math.floor(total * 0.75), total - 1].map(i => paper.trBlocks[i]);
  const manualLang = paper.item ? localStorage.getItem(KEYS.trLang + paper.item.key) : '';
  paper.trTarget = (manualLang === 'ko' || manualLang === 'en')
    ? manualLang : detectTargetLang(picks.map(b => b.text).join(' '));
  const cacheKey = `${paper.item.key}:${paper.trTarget}`;
  if (paper.trLoadedKey === cacheKey) {
    // Re-match stored Zotero translation pairs if blocks rebuilt (e.g. raw PDF pages -> mobile article).
    if (paper.trSavedPairs && applySavedPairsToBlocks(paper.trSavedPairs)) paper.trSeen = paper.trSavedFrom;
    return;
  }
  const item = paper.item, lang = paper.trTarget, stillOn = () => paper.item === item && paper.trTarget === lang;
  try {
    const cached = await DB.get('translations', cacheKey);
    if (!stillOn()) return;
    if (cached && cached.map && typeof cached.map === 'object') {
      const kept = Object.entries(cached.map).filter(([, txt]) => txt);
      for (const [h, txt] of ofLanguage(kept, lang, ([, words]) => words)) if (!paper.trMap.has(h)) paper.trMap.set(h, txt);
    }
  } catch (_) {}
  try {
    /* A slow answer is not waited for before anything is shown, but it is shown when it comes. Without one
       the paper is asked about again next time, not put down as having none. */
    const settled = note => {
      paper.trLoadedKey = cacheKey;
      if (note && note.html) takeSavedNote(note); else paper.trSavedPairs = [];
    };
    const asked = askTranslation(item, lang);
    paper.trSavedPairs = [];
    await inTime(asked).then(note => { if (stillOn()) settled(note); }, () => {
      asked.then(note => { if (stillOn() && paper.trLoadedKey !== cacheKey) settled(note); }).catch(() => {});
    });
  } catch (_) {}
}

async function refreshPaperTranslation({focusId = ''} = {}) {
  const visit = paper.visit;
  paper.trBlocks = collectTrBlocks();
  await loadSavedTranslationsForPaper();
  if (!paper.trOpen || paper.visit !== visit) return;
  renderPaperTranslation({focusId});
}

async function openPaperTranslation({focusId = ''} = {}) {
  if (!paper.item) return;
  if (!paper.trOpen && (window.innerWidth || 0) < 860 && !$('paper-pin').hidden) closePinnedFigures();
  paper.trOpen = true;
  const savedLayout = localStorage.getItem(KEYS.trLayout) || '';
  paper.trLayout = normalizeSplitLayout(savedLayout, {
    wide: (window.innerWidth || 0) >= 720,
    allowInline: paper.viewMode === 'read'
  });
  applyTrLayout();
  await refreshPaperTranslation({focusId});
}

function closePaperTranslation() {
  if (paper.trAllAbort) { try { paper.trAllAbort.abort(); } catch (_) {} paper.trAllAbort = null; }
  paper.trAllBusy = false;
  paper.trOpen = false;
  disconnectTrObserver();
  applyTrLayout();
}

function togglePaperNav(force) {
  const nav = $('paper-nav');
  if (!nav) return;
  const open = force !== undefined ? !!force : nav.hidden;
  nav.hidden = !open;
  $('paper-guide').setAttribute('aria-expanded', String(open));
  if (open) {
    $('paper-cite').hidden = true;
    closeFinder();
    $('paper-jump').hidden = true;
    showMenu(false);
    buildNavTabs();
    renderPaperNav();
  }
  resizeViewerSoon();
}

function currentOutlineIndex(secs) {
  if (!secs || !secs.length) return -1;
  const page = paper.viewMode === 'read' ? (paper.articlePage || 1) : (paper.viewer ? paper.viewer.page() : 1);
  if (paper.viewMode === 'read' && paper.activeSection) {
    const target = clean(paper.activeSection).toLowerCase();
    const matches = secs.map((s, i) => ({s, i})).filter(({s}) => clean(s.heading).toLowerCase() === target);
    if (matches.length === 1) return matches[0].i;
    if (matches.length > 1) {
      // Disambiguate duplicate headings (e.g. Methods vs Extended Data Methods) by nearest page <= currentPage.
      const below = matches.filter(({s}) => (s.page || 1) <= page);
      return (below.length ? below[below.length - 1] : matches[0]).i;
    }
  }
  let best = -1;
  for (let i = 0; i < secs.length; i++) if ((secs[i].page || 1) <= page) best = i;
  return best;
}

function syncOutlineCurrent() {
  const nav = $('paper-nav'), body = $('paper-nav-body');
  if (!nav || nav.hidden || paper.navTab !== 'outline' || !body) return;
  const rows = [...body.querySelectorAll('.out-row')];
  if (!rows.length) return;
  const secs = rows.map(r => ({heading: r.dataset.secHeading || '', page: Number(r.dataset.secPage) || 1}));
  const active = currentOutlineIndex(secs);
  rows.forEach((row, i) => {
    const on = i === active;
    row.classList.toggle('on', on);
    if (on) row.setAttribute('aria-current', 'true'); else row.removeAttribute('aria-current');
  });
}

async function drainNavThumbQueue() {
  if (paper.navBusy || !paper.viewer) return;
  paper.navBusy = true;
  try {
    while (paper.navQueue.length && paper.viewer && !$('paper').hidden) {
      const canvas = paper.navQueue.shift();
      if (!canvas || !canvas.isConnected) continue;
      const figId = canvas.dataset.figId || '';
      const figPage = Number(canvas.dataset.figPage) || 1;
      const cached = figId && paper.thumbCache.get(figId);
      if (cached && cached.width > 0 && cached.height > 0) {
        canvas.width = cached.width;
        canvas.height = cached.height;
        try { canvas.getContext('2d').drawImage(cached, 0, 0); } catch (_) {}
        canvas.classList.remove('art-fig-loading');
        canvas.classList.add('art-fig-ready');
        continue;
      }
      const ok = await paper.viewer.renderPageTo(figPage, canvas, {maxWidth: 600, maxPixels: 1.2e6, trim: true}).catch(() => false);
      if (!canvas.isConnected) continue;
      canvas.classList.remove('art-fig-loading');
      if (ok && canvas.width > 0 && canvas.height > 0) {
        canvas.style.aspectRatio = `${canvas.width} / ${canvas.height}`;
        canvas.classList.add('art-fig-ready');
        if (figId) {
          try {
            const copy = document.createElement('canvas');
            copy.width = canvas.width; copy.height = canvas.height;
            copy.getContext('2d').drawImage(canvas, 0, 0);
            paper.thumbCache.set(figId, copy);
          } catch (_) {}
        }
      }
    }
  } finally {
    paper.navBusy = false;
  }
}

function observeNavThumbs(body) {
  disconnectNavObserver();
  if (!body || !paper.viewer) return;
  const canvases = [...body.querySelectorAll('.nav-thumb')];
  if (!canvases.length) return;
  const queued = new Set();
  const queueOne = canvas => {
    if (!canvas || queued.has(canvas)) return;
    queued.add(canvas);
    paper.navQueue.push(canvas);
    drainNavThumbQueue();
  };
  for (const c of canvases.slice(0, 3)) queueOne(c);
  const rest = canvases.slice(3);
  if (!rest.length) return;
  if (typeof IntersectionObserver === 'function') {
    paper.navObserver = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        queueOne(entry.target);
        if (paper.navObserver) paper.navObserver.unobserve(entry.target);
      }
    }, {root: body, rootMargin: '400px 0px'});
    for (const c of rest) paper.navObserver.observe(c);
  } else {
    for (const c of rest.slice(0, 3)) queueOne(c);
  }
}

function buildNavTabs(filteredCounts = null) {
  const bar = $('paper-nav-tabs');
  if (!bar) return;
  const g = paper.guide || {};
  const markCount = allPaperMarks().length;
  const tabsList = markCount > 0 ? [...NAV_TABS, ['marks', '주석']] : NAV_TABS;
  if (paper.navTab === 'marks' && markCount === 0) paper.navTab = 'figs';
  const counts = {
    figs: (g.figures || []).length,
    refs: (g.references || []).length,
    outline: (g.outline || []).length,
    marks: markCount
  };
  const labelFor = (id, label) => {
    const total = counts[id];
    const shownCount = filteredCounts && id === paper.navTab && clean(paper.navQuery) ? `${filteredCounts.shown}/${total}` : String(total);
    return total > 0 ? `${t(label)} (${shownCount})` : t(label);
  };
  const existing = [...bar.querySelectorAll('button[role="tab"]')];
  if (existing.length === tabsList.length) {
    tabsList.forEach(([id, label], idx) => {
      existing[idx].textContent = labelFor(id, label);
      existing[idx].setAttribute('aria-selected', String(paper.navTab === id));
    });
    slide(bar);
    return;
  }
  bar.textContent = '';
  for (const [id, label] of tabsList) {
    const btn = el('button', {type: 'button', role: 'tab', 'aria-selected': String(paper.navTab === id), text: labelFor(id, label)}, bar);
    btn.addEventListener('click', () => {
      if (paper.navTab !== id) {
        paper.navTab = id;
        paper.navQuery = '';
        const qBox = $('paper-nav-q');
        if (qBox) qBox.value = '';
        const qClear = $('paper-nav-clear');
        if (qClear) qClear.hidden = true;
      }
      buildNavTabs();
      renderPaperNav();
    });
  }
  slide(bar);
}

function renderPaperNav() {
  const body = $('paper-nav-body');
  if (!body) return;
  disconnectNavObserver();
  body.textContent = '';
  const qClear = $('paper-nav-clear');
  if (qClear) qClear.hidden = !clean(paper.navQuery);
  if (paper.guideLoading && !paper.guide) {
    el('p', {class: 'muted small', text: 'PDF 분석 중…'}, body);
    return;
  }
  const guide = paper.guide || {figures: [], references: [], outline: []};
  const q = clean(paper.navQuery).toLowerCase();

  if (paper.navTab === 'figs') {
    const all = guide.figures || [];
    if (!all.length) { el('p', {class: 'muted small', text: '이 논문에서 그림이나 표를 찾지 못했습니다'}, body); return; }
    const shown = q ? all.filter(f => `${f.label} ${f.text}`.toLowerCase().includes(q)) : all;
    if (q) buildNavTabs({shown: shown.length});
    if (!shown.length) { el('p', {class: 'muted small', text: '일치하는 항목이 없습니다'}, body); return; }
    for (const [groupId, groupLabel] of FIG_GROUPS) {
      const items = shown.filter(f => f.group === groupId);
      if (!items.length) continue;
      el('div', {class: 'nav-group', text: groupLabel}, body);
      for (const fig of items) {
        const card = el('div', {class: 'nav-card'}, body);
        const thumb = el('canvas', {
          class: 'nav-thumb art-fig-loading', 'data-fig-page': String(fig.page), 'data-fig-id': fig.id
        }, card);
        const sz = paper.pageSizes && paper.pageSizes.get(fig.page);
        if (sz && sz.width > 0 && sz.height > 0) thumb.style.aspectRatio = `${sz.width} / ${sz.height}`;
        thumb.addEventListener('click', () => {
          openFigureSmart(fig);
          if (window.innerWidth < 860) togglePaperNav(false);
        });
        const meta = el('div', {class: 'nav-meta'}, card);
        el('span', {class: 'nav-label', text: fig.label}, meta);
        el('span', {class: 'muted small', text: T('{0}쪽', fig.page)}, meta);
        if (fig.mentionPages && fig.mentionPages.length) {
          el('span', {class: 'muted small', text: T('언급 {0}쪽', fig.mentionPages[0])}, meta);
        }
        if (fig.text) {
          const cap = el('p', {class: 'nav-cap'}, card);
          renderCaption(cap, fig.text, fig.label || '');
        }
        const acts = el('div', {class: 'nav-acts'}, card);
        const isPinned = paper.pins.some(p => p.id === fig.id);
        const pinLabel = isPinned ? '고정 해제' : '고정';
        const pinBtn = el('button', {class: `pill${isPinned ? ' on' : ''}`, type: 'button', text: pinLabel}, acts);
        pinBtn.addEventListener('click', () => {
          if (paper.pins.some(p => p.id === fig.id)) unpinFigure(fig.id);
          else { pinFigure(fig); if (window.innerWidth < 860) togglePaperNav(false); }
        });
        const lbBtn = el('button', {class: 'pill', type: 'button', text: '전체 화면'}, acts);
        lbBtn.addEventListener('click', () => openLightbox(fig));
        const goBtn = el('button', {class: 'pill', type: 'button', text: '쪽 이동'}, acts);
        goBtn.addEventListener('click', () => {
          gotoPaperPage(fig.page, {preferPdf: true});
          if (window.innerWidth < 860) togglePaperNav(false);
        });
      }
    }
    observeNavThumbs(body);
    return;
  }

  if (paper.navTab === 'refs') {
    const all = guide.references || [];
    if (!all.length) { el('p', {class: 'muted small', text: '이 논문에서 참고문헌을 찾지 못했습니다'}, body); return; }
    const citedRatio = all.filter(r => (r.citeCount || 0) > 0).length / all.length;
    if (all.length >= 3 && citedRatio >= 0.3) {
      const sortBar = el('nav', {class: 'seg small-seg nav-sort', role: 'group', 'aria-label': '정렬'}, body);
      el('span', {class: 'ind', 'aria-hidden': 'true'}, sortBar);
      for (const [id, label] of [['num', '번호순'], ['cited', '인용순']]) {
        const b = el('button', {type: 'button', 'aria-pressed': String(paper.refSort === id), text: label}, sortBar);
        b.addEventListener('click', () => {
          if (paper.refSort === id) return;
          paper.refSort = id;
          renderPaperNav();
        });
      }
      requestAnimationFrame(() => slide(sortBar));
    }
    let shown = q ? all.filter(r => `${r.num || ''} ${r.firstAuthor} ${r.year} ${r.text}`.toLowerCase().includes(q)) : all.slice();
    if (q) buildNavTabs({shown: shown.length});
    if (paper.refSort === 'cited') {
      shown = shown.slice().sort((a, b) => ((b.citeCount || 0) - (a.citeCount || 0)) || ((a.num || 9999) - (b.num || 9999)));
    }
    if (!shown.length) { el('p', {class: 'muted small', text: '일치하는 항목이 없습니다'}, body); return; }
    for (const ref of shown) renderRefCard(ref, body, {inNav: true});
    return;
  }

  if (paper.navTab === 'marks') {
    const placed = allPaperMarks().map(({row: mark}) => ({mark, place: markPlace(mark)}))
      .sort((a, b) => String(a.mark.data.annotationSortIndex || '').localeCompare(String(b.mark.data.annotationSortIndex || '')));
    const shown = q ? placed.filter(({mark}) => `${mark.data.annotationText || ''} ${mark.data.annotationComment || ''}`.toLowerCase().includes(q)) : placed;
    if (q) buildNavTabs({shown: shown.length});
    if (!shown.length) { el('p', {class: 'muted small', text: '일치하는 항목이 없습니다'}, body); return; }
    for (const {mark, place} of shown.slice(0, 200)) {
      const line = el('button', {class: 'mark-row', type: 'button'}, body);
      el('span', {class: 'swatch', style: `background:${mark.data.annotationColor || 'var(--warm)'}`}, line);
      const text = el('span', {class: 'mark-text'}, line);
      const quote = clean(mark.data.annotationText || '');
      const comment = clean(mark.data.annotationComment || '');
      const fallback = mark.data.annotationType === 'ink' ? t('(필기 주석)') : t('(그림 주석)');
      el('span', {text: quote || comment || fallback}, text);
      if (quote && comment) el('span', {class: 'mark-comment', text: comment}, text);
      const pg = place ? place.page : Number(mark.data.annotationPageLabel) || 1;
      el('span', {class: 'muted small', text: T('{0}쪽', pg)}, line);
      line.addEventListener('click', () => {
        gotoPaperPage(pg, {preferPdf: mark.data.annotationType === 'ink'});
        if (window.innerWidth < 860) togglePaperNav(false);
      });
    }
    return;
  }

  const secs = guide.outline || [];
  if (!secs.length) { el('p', {class: 'muted small', text: '이 논문에서 목차를 찾지 못했습니다'}, body); return; }
  const shown = q ? secs.filter(s => s.heading.toLowerCase().includes(q)) : secs;
  if (q) buildNavTabs({shown: shown.length});
  if (!shown.length) { el('p', {class: 'muted small', text: '일치하는 항목이 없습니다'}, body); return; }
  const activeIdx = currentOutlineIndex(shown);
  let activeRow = null;
  shown.forEach((sec, idx) => {
    const on = idx === activeIdx;
    const row = el('button', {
      class: `out-row${sec.level > 1 ? ' out-sub' : ''}${on ? ' on' : ''}`, type: 'button',
      'aria-current': on ? 'true' : null,
      'data-sec-heading': sec.heading || '', 'data-sec-page': String(sec.page || 1)
    }, body);
    if (on) activeRow = row;
    el('span', {class: 'grow', text: sec.heading}, row);
    el('span', {class: 'muted small', text: T('{0}쪽', sec.page)}, row);
    row.addEventListener('click', () => {
      rememberJumpOrigin();
      if (paper.viewMode === 'read' && !$('paper-article').hidden) {
        const keyHeading = String(sec.heading || '').trim().toLowerCase();
        const match = [...$('paper-article').querySelectorAll('.art-sec[data-sec-title]')]
          .find(n => String(n.dataset.secTitle || '').trim().toLowerCase() === keyHeading);
        if (match) {
          scrollArticleToElement(match);
          if (window.innerWidth < 860) togglePaperNav(false);
          return;
        }
      }
      gotoPaperPage(sec.page);
      if (window.innerWidth < 860) togglePaperNav(false);
    });
  });
  if (activeRow) requestAnimationFrame(() => { try { activeRow.scrollIntoView?.({block: 'center'}); } catch (_) {} });
}

function renderRefCard(ref, parent, {inNav = false} = {}) {
  const card = el('div', {class: 'ref-card', 'data-ref-id': ref.id}, parent);
  const head = el('div', {class: 'ref-head'}, card);
  if (ref.num > 0) el('span', {class: 'ref-num', text: `[${ref.num}]`}, head);
  const who = [ref.firstAuthor, ref.year].filter(Boolean).join(' · ');
  if (who) el('span', {class: 'nav-label grow', text: who}, head);
  if (ref.citeCount > 0) el('span', {class: 'muted small', text: T('인용 {0}회', ref.citeCount)}, head);
  el('p', {class: 'ref-text', text: ref.text}, card);
  const acts = el('div', {class: 'nav-acts'}, card);
  if (ref.doi) {
    el('a', {class: 'pill out', href: `https://doi.org/${encodeURI(ref.doi)}`, target: '_blank', rel: 'noopener', text: 'DOI 열기'}, acts);
  }
  const cpBtn = el('button', {class: 'pill quiet', type: 'button', text: '복사'}, acts);
  cpBtn.addEventListener('click', () => {
    try { navigator.clipboard.writeText(ref.text).then(() => toast('복사했습니다'), () => toast('복사하지 못했습니다')); }
    catch (_) { toast('복사하지 못했습니다'); }
  });
  if (!inNav) {
    const listBtn = el('button', {class: 'pill', type: 'button', text: '목록에서 보기'}, acts);
    listBtn.addEventListener('click', () => {
      $('paper-cite').hidden = true;
      paper.navTab = 'refs';
      paper.navQuery = ref.num > 0 ? String(ref.num) : ref.firstAuthor;
      $('paper-nav-q').value = paper.navQuery;
      togglePaperNav(true);
    });
  }
  const bibBtn = el('button', {class: 'pill', type: 'button', text: '서지로 이동'}, acts);
  bibBtn.addEventListener('click', () => {
    $('paper-cite').hidden = true;
    gotoPaperPage(ref.page, {preferPdf: true});
    if (inNav && window.innerWidth < 860) togglePaperNav(false);
  });
}

function openFigureSmart(fig) {
  if (!fig) return;
  $('paper-cite').hidden = true;
  paper.activeCiteKey = '';
  const wide = typeof window !== 'undefined' && (window.innerWidth || 0) >= 860;
  if (wide) {
    pinFigure(fig, {toggle: true});
    return;
  }
  // On phone portrait, tapping a figure toggles a crisp floating popup (or dismisses an already-pinned same figure).
  if (!$('paper-pin').hidden && paper.activePin && paper.activePin.id === fig.id) {
    closePinnedFigures();
    return;
  }
  openLightbox(fig);
}

function handlePaperLinkTap(link) {
  if (!link || !paper.guide) return;
  if (link.kind === 'figure') {
    const fig = (paper.guide.figures || []).find(f => f.id === link.id);
    if (fig) openFigureSmart(fig);
    return;
  }
  if (link.kind === 'ref') {
    const ids = link.ids || [];
    const key = ids.join(',');
    if (!$('paper-cite').hidden && paper.activeCiteKey === key) {
      $('paper-cite').hidden = true;
      paper.activeCiteKey = '';
      return;
    }
    const idSet = new Set(ids);
    const refs = (paper.guide.references || []).filter(r => idSet.has(r.id));
    if (refs.length) openCitationPopover(link.label || '', refs, key);
  }
}

const PIN_DETENTS = [0.30, 0.46, 0.65];
function applyPinRatio() {
  const pane = $('paper-pin'), stage = $('paper-stage');
  if (!pane) return;
  if ((window.innerWidth || 0) >= 860) {
    pane.style.height = '';
    pane.style.maxHeight = '';
    return;
  }
  const saved = Number(localStorage.getItem(KEYS.pinRatio));
  const ratio = Number.isFinite(saved) && saved >= 0.25 && saved <= 0.78 ? saved : 0.46;
  const stageH = stage ? stage.clientHeight : 0;
  if (stageH > 260) {
    pane.style.height = `${Math.max(180, Math.round(stageH * ratio))}px`;
    pane.style.maxHeight = 'none';
  } else {
    pane.style.height = `${Math.round(ratio * 100)}%`;
    pane.style.maxHeight = 'none';
  }
}

function closePinnedFigures() {
  paper.pins = [];
  paper.activePin = null;
  const pane = $('paper-pin');
  if (pane) {
    pane.hidden = true;
    pane.style.height = '';
    pane.style.maxHeight = '';
  }
  if (!$('paper-nav').hidden) renderPaperNav();
  syncActiveFigureUI();
  resizeViewerSoon();
}

function pinFigure(fig, {toggle = false} = {}) {
  if (!fig) return;
  if ((window.innerWidth || 0) < 860 && paper.trOpen) closePaperTranslation();
  const pane = $('paper-pin');
  if (toggle && !pane.hidden && paper.activePin && paper.activePin.id === fig.id) {
    closePinnedFigures();
    return;
  }
  if (!paper.pins.some(p => p.id === fig.id)) paper.pins = [...paper.pins, fig].slice(-6);
  paper.activePin = fig;
  paper.pinOpenedAt = Date.now();
  const wasHidden = pane.hidden;
  pane.hidden = false;
  if (wasHidden) applyPinRatio();
  renderPinnedFigure();
  if (!$('paper-nav').hidden) renderPaperNav();
  syncActiveFigureUI();
  if (wasHidden) resizeViewerSoon();
}

function unpinFigure(id) {
  paper.pins = paper.pins.filter(p => p.id !== id);
  if (!paper.pins.length) {
    closePinnedFigures();
    return;
  } else if (paper.activePin && paper.activePin.id === id) {
    paper.activePin = paper.pins[paper.pins.length - 1];
    renderPinnedFigure();
  } else {
    renderPinnedFigure();
  }
  if (!$('paper-nav').hidden) renderPaperNav();
  syncActiveFigureUI();
}

function renderPinnedFigure() {
  const fig = paper.activePin;
  if (!fig) return;
  $('paper-pin-label').textContent = fig.label;
  $('paper-pin-page').textContent = T('{0}쪽', fig.page);
  const cap = $('paper-pin-cap');
  renderCaption(cap, fig.text || '', fig.label || '');
  cap.hidden = !fig.text;
  const tabs = $('paper-pin-tabs');
  tabs.textContent = '';
  tabs.hidden = paper.pins.length <= 1;
  const closeBtn = $('paper-pin-close');
  if (closeBtn) closeBtn.setAttribute('aria-label', paper.pins.length > 1 ? t('이 그림 닫기') : t('닫기'));
  if (paper.pins.length > 1) {
    for (const item of paper.pins) {
      const chip = el('button', {class: `pin-chip${item.id === fig.id ? ' on' : ''}`, type: 'button', text: item.label}, tabs);
      chip.addEventListener('click', () => { paper.activePin = item; renderPinnedFigure(); syncActiveFigureUI(); });
    }
    const clearAll = el('button', {class: 'pin-clear-all', type: 'button', text: '모두 닫기'}, tabs);
    clearAll.addEventListener('click', closePinnedFigures);
  }
  const all = (paper.guide && paper.guide.figures) || [];
  const idx = all.findIndex(f => f.id === fig.id);
  $('paper-pin-prev').disabled = idx <= 0;
  $('paper-pin-next').disabled = idx < 0 || idx >= all.length - 1;
  const canvas = $('paper-pin-canvas');
  if (paper.viewer && canvas) paper.viewer.renderPageTo(fig.page, canvas, {maxWidth: 1080, maxPixels: 2.8e6, trim: true}).catch(() => {});
}

function syncCiteMore() {
  const body = $('paper-cite-body');
  if (!body) return;
  const hasMore = body.scrollHeight > body.clientHeight + 6 && (body.scrollTop + body.clientHeight) < body.scrollHeight - 6;
  body.classList.toggle('cite-goes-on', hasMore);
}

function openCitationPopover(label, refs, key = '') {
  const pop = $('paper-cite');
  if (!pop) return;
  paper.activeCiteKey = key;
  const base = label || t('참고문헌');
  $('paper-cite-title').textContent = refs.length > 1 ? `${base} · ${T('{0}편', refs.length)}` : base;
  const copyAll = $('paper-cite-copy');
  if (copyAll) {
    copyAll.hidden = refs.length <= 1;
    copyAll.onclick = () => {
      const joined = refs.map(r => r.text).filter(Boolean).join('\n\n');
      try { navigator.clipboard.writeText(joined).then(() => toast('복사했습니다'), () => toast('복사하지 못했습니다')); }
      catch (_) { toast('복사하지 못했습니다'); }
    };
  }
  const body = $('paper-cite-body');
  body.textContent = '';
  for (const ref of refs) renderRefCard(ref, body, {inNav: false});
  pop.hidden = false;
  body.scrollTop = 0;      // once it can be seen: what is hidden is not moved, and stands where it was left when it is shown
  requestAnimationFrame(syncCiteMore);
}

function closeLightbox() {
  const lb = $('paper-lb');
  const card = $('paper-lb-card');
  if (lb) {
    lb.hidden = true;
    lb.classList.remove('lb-dragging');
    lb.style.opacity = '';
  }
  if (card) card.style.transform = '';
  paper.lbFig = null;
  paper.lbZoom = 1;
  paper.lbReady = false;
  syncActiveFigureUI();
  const ret = paper.lbReturnFocus;
  paper.lbReturnFocus = null;
  if (ret && ret.isConnected && typeof ret.focus === 'function') try { ret.focus(); } catch (_) {}
}

function setLightboxFigure(fig) {
  if (!fig) return;
  paper.lbFig = fig;
  paper.lbZoom = 1;
  paper.lbCapExpanded = false;
  renderLightbox();
  syncActiveFigureUI();
}

function openLightbox(fig) {
  if (!fig) return;
  const lb = $('paper-lb');
  if (!lb.hidden && paper.lbFig && paper.lbFig.id === fig.id) {
    closeLightbox();
    return;
  }
  paper.lbReturnFocus = document.activeElement || null;
  paper.lbFig = fig;
  paper.lbZoom = 1;
  paper.lbCapExpanded = false;
  paper.lbOpenedAt = Date.now();
  const card = $('paper-lb-card');
  if (card) card.style.transform = '';
  lb.classList.remove('lb-dragging');
  lb.style.opacity = '';
  lb.hidden = false;
  renderLightbox();
  syncActiveFigureUI();
  const closeBtn = $('paper-lb-close');
  if (closeBtn && typeof closeBtn.focus === 'function') try { closeBtn.focus(); } catch (_) {}
}

function syncLightboxCaption() {
  const fig = paper.lbFig;
  const cap = $('paper-lb-cap');
  const more = $('paper-lb-cap-more');
  const copyBtn = $('paper-lb-copy');
  if (!cap) return;
  const text = (fig && fig.text) || '';
  renderCaption(cap, text, (fig && fig.label) || '');
  cap.hidden = !text;
  if (copyBtn) copyBtn.hidden = !text;
  const zoomed = (paper.lbZoom || 1) > 1.05;
  const longCap = text.length > 140;
  const compact = zoomed || (longCap && !paper.lbCapExpanded);
  cap.classList.toggle('lb-cap-compact', compact);
  if (more) {
    more.hidden = !text || !longCap || zoomed;
    more.textContent = paper.lbCapExpanded ? t('접기') : t('더 보기');
  }
}

function renderLightbox() {
  const fig = paper.lbFig;
  if (!fig) return;
  const all = (paper.guide && paper.guide.figures) || [];
  const idx = all.findIndex(f => f.id === fig.id);
  const counter = idx >= 0 && all.length > 1 ? ` · ${idx + 1}/${all.length}` : '';
  $('paper-lb-title').textContent = `${fig.label} · ${T('{0}쪽', fig.page)}${counter}`;
  syncLightboxCaption();
  $('paper-lb-prev').disabled = idx <= 0;
  $('paper-lb-next').disabled = idx < 0 || idx >= all.length - 1;
  const mentionBtn = $('paper-lb-mention');
  if (mentionBtn) mentionBtn.hidden = !(fig.mentionPages && fig.mentionPages.length);
  const figsBar = $('paper-lb-figs');
  if (figsBar) {
    figsBar.textContent = '';
    figsBar.hidden = all.length <= 1;
    if (all.length > 1) {
      for (const item of all) {
        const chip = el('button', {
          class: `lb-fig-chip${item.id === fig.id ? ' on' : ''}`, type: 'button',
          text: shortFigLabel(item)
        }, figsBar);
        chip.addEventListener('click', () => setLightboxFigure(item));
      }
    }
  }
  const canvas = $('paper-lb-canvas');
  const stage = $('paper-lb-stage');
  const zoomed = (paper.lbZoom || 1) > 1.01;
  if (stage) stage.classList.toggle('lb-zoomed', zoomed);
  const resetBtn = $('paper-lb-reset');
  if (resetBtn) {
    resetBtn.hidden = !zoomed;
    if (zoomed) resetBtn.textContent = `${paper.lbZoom.toFixed(1).replace(/\.0$/, '')}×`;
  }
  canvas.style.width = `${Math.round(paper.lbZoom * 100)}%`;
  $('paper-lb-out').disabled = !zoomed;
  const shareBtn = $('paper-lb-share');
  const canShareFiles = !!(typeof navigator !== 'undefined' && typeof navigator.canShare === 'function' && typeof File === 'function');
  if (shareBtn) {
    shareBtn.hidden = !canShareFiles;
    shareBtn.disabled = true;
  }
  const saveBtn = $('paper-lb-save');
  if (saveBtn) saveBtn.disabled = true;
  paper.lbReady = false;
  const token = ++paper.lbRenderToken;
  if (paper.viewer) {
    paper.viewer.renderPageTo(fig.page, canvas, {maxWidth: Math.round(1400 * paper.lbZoom), maxPixels: 3.8e6, trim: true})
      .then(ok => {
        if (token !== paper.lbRenderToken) return;
        paper.lbReady = !!ok;
        if (shareBtn) shareBtn.disabled = !ok;
        if (saveBtn) saveBtn.disabled = !ok;
      }).catch(() => {});
  }
}

/* Taken off, and kept for later if there is no signal to take it off with. */
export async function clearMark({key, version = 0, data = null} = {}) {
  if (!key) return {held: false, gone: false};
  const [change] = putDown([{kind: 'unmark', key, value: {key, version}, ...(data ? {known: [clean(data.annotationComment)]} : {})}]);
  const off = at => deleteMark(key, at).catch(error => {
    // A memo or a colour from here may have gone in while this was being asked: that is nobody else's doing.
    const own = ['comment', 'recolour'].reduce((held, kind) => setsOutFrom(queueKey({kind, key}), held).version, at);
    if (error.status === 412 && own > at) return off(own);
    // Not there (404): it was rubbed out before, by the same asking even, and only the answer to that was lost.
    if (error.status !== 404) throw error;
  });
  const {held, offline} = await seeIn(change, () => off(version),
    // Changed on the Mac first (412): what was done there is not thrown away without the reader knowing.
    {keeps: error => error.status !== 412 && shouldHold(error)});
  if (!held) await dropQueued(row => (row.kind === 'recolour' || row.kind === 'comment') && row.key === key);
  return {held, gone: !held, offline};
}

/* A mark this phone drew and has not heard of yet has no key; it goes by the row it is in. */
async function dropMark() {
  const hit = paper.tapped, owner = paper.marksOf;
  if (!hit) return;
  const key = String(hit.mark.key || '');
  hideMarkBar();
  if (!key) {
    const local = hit.mark.localRow;
    if (local) {
      paper.localMarks = paper.localMarks.filter(row => row !== local);
      paper.inkUndo = (paper.inkUndo || []).filter(e => e.tempItem !== local);
      if (paper.inkOn) paintInkBar();
      marksOut.delete(local);
      if (local._queueId) {
        await rubOut(local._queueId);
        toast('표시를 지웠습니다');
      }
    }
    unpaintMark();
    return;
  }
  const held = marksHere().find(row => row.key === key);
  if (!held) return;
  paper.marks = paper.marks.filter(row => row.key !== key);
  paper.inkUndo = (paper.inkUndo || []).filter(e => e.key !== key);
  if (paper.inkOn) paintInkBar();
  syncPaperMarks();
  try {
    const {held: kept, offline} = await clearMark(held);
    if (kept) toast(heldSaid(offline));
    else toast('표시를 지웠습니다');
  } catch (error) {
    if (paper.marksOf === owner) { paper.marks = [...paper.marks, held]; syncPaperMarks(); }
    toast(error.message);
  }
}

async function deleteMark(key, version) {
  await api(`/items/${key}`, {method: 'DELETE', headers: {'If-Unmodified-Since-Version': String(Number(version) || 0)}});
  return true;
}

/* A mark already made, in another colour. Only the colour changes: where it is and what it says
   are the page's, not a choice. */
async function recolourMark(hex) {
  const hit = paper.tapped;
  if (!hit || !isColour(hex)) return;
  const key = String(hit.mark.key || '');
  hideMarkBar();
  if (key) await changeMark({kind: 'recolour', key, value: {key, colour: hex}});
}

/* The PDF handed to whatever else the phone can open it with — a reader, mail, Files. */
async function sharePaper() {
  if (!paper.bytes || !paper.item) { toast('아직 PDF가 열리지 않았습니다'); return; }
  const name = `${displayTitleOf(paper.item) || 'paper'}`.replace(/[\\/:*?"<>|]/g, ' ').slice(0, 80) + '.pdf';
  try {
    const file = new File([paper.bytes], name, {type: 'application/pdf'});
    if (navigator.canShare && navigator.canShare({files: [file]})) {
      await navigator.share({files: [file], title: name});
      return;
    }
  } catch (error) { if (error && error.name === 'AbortError') return; }
  // No share sheet for files: fall back to saving it.
  try {
    const url = URL.createObjectURL(new Blob([paper.bytes], {type: 'application/pdf'}));
    const link = el('a', {href: url, download: name});
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  } catch (_) { toast('이 폰에서는 공유할 수 없습니다'); }
}

/* A menu that belongs to a button rather than to a screen: it is put where the button is, it takes
   the next tap anywhere else as a way of saying no, and it never leaves two of itself about. */
const TICK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 13l4 4L19 7"/></svg>';
const ICON = {
  listen: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5l11 7-11 7z" fill="currentColor" stroke="none"/></svg>',
  pdf: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/></svg>',
  cite: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 3h9a2 2 0 0 1 2 2v12"/><path d="M4 7h9a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/></svg>',
  share: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V4"/><path d="M8.5 7.5 12 4l3.5 3.5"/><path d="M5 13v6h14v-6"/></svg>',
  pick: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="m8 12 3 3 5-5"/></svg>',
  voice: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V7a3 3 0 0 1 3-3z"/><path d="M5 11a7 7 0 0 0 14 0"/><path d="M12 18v3"/></svg>',
  down: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11"/><path d="m8 11 4 4 4-4"/><path d="M5 19h14"/></svg>'
};
/* Where a menu that hangs off a button goes. It hangs under the button and from its right edge,
   but it is kept on the screen before anything else: the 목소리 menu hangs off a button at the left
   of its row, and aligning the menu's right edge with that button's put its own left edge 76px off
   the side of the phone — the menu was simply cut down its side.

   Pure, so the arithmetic is checked for every corner of the screen without a phone. */
export const FLOAT_EDGE = 8, FLOAT_GAP = 6;
export function floatPlace({box, wide = 196, tall = 0, view = {}} = {}) {
  const width = view.width || 0, height = view.height || 0;
  // A row near the bottom of the screen gets its menu above it rather than off the edge.
  const under = (box.bottom || 0) + FLOAT_GAP;
  const room = height - FLOAT_EDGE;
  const top = tall && under + tall > room
    ? Math.max(FLOAT_EDGE, (box.top || 0) - tall - FLOAT_GAP)
    : under;
  const last = Math.max(FLOAT_EDGE, width - wide - FLOAT_EDGE);
  const left = Math.max(FLOAT_EDGE, Math.min((box.right || 0) - wide, last));
  return {top: Math.round(top), left: Math.round(left)};
}

let floating = null;
export function closeFloat() {
  if (!floating) return;
  const {menu, anchor, away, scrim, lift} = floating;
  floating = null;
  menu.remove();
  if (scrim) scrim.remove();
  if (lift) lift.classList.remove('lifted-row');
  if (anchor) anchor.setAttribute('aria-expanded', 'false');
  document.removeEventListener('click', away, true);
  document.removeEventListener('touchstart', away, true);
}
/* A menu is a question, and everything else has to wait for the answer: what is behind it is
   dimmed, and the row the question is about stays lit and lifted above the dimming — which is
   what this phone does when a finger is held on something. */
function floatMenu(anchor, items, {chosen = '', lift = null} = {}) {
  const was = floating && floating.anchor === anchor;
  closeFloat();
  if (was) return null;                       // the same button again means put it away
  const scrim = el('div', {class: 'scrim', 'aria-hidden': 'true'}, document.body);
  if (lift) lift.classList.add('lifted-row');
  const menu = el('div', {class: 'menu float'}, document.body);
  for (const item of items) {
    // A line between what a paper can be done to and what it can be marked as.
    if (item.sep) { el('span', {class: 'menu-line', 'aria-hidden': 'true'}, menu); continue; }
    // A long menu is read by its headings: the languages this phone can speak, one above each group.
    if (item.head) { el('span', {class: 'menu-head', text: item.head}, menu); continue; }
    const row = el('button', {class: `menu-row${item.bad ? ' bad' : ''}`, type: 'button',
      'data-dir': item.dir || null,
      'aria-pressed': item.id === undefined ? null : String(item.id === chosen)}, menu);
    // One slot at the front, holding either the tick or what the row would do.
    el('span', {class: 'tick', html: item.id !== undefined && item.id === chosen ? TICK : (item.icon || '')}, row);
    el('span', {text: item.label}, row);
    row.addEventListener('click', () => { closeFloat(); item.run(); });
  }
  const box = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : null;
  if (box && box.width) {
    const place = floatPlace({
      box, wide: menu.offsetWidth || 196, tall: menu.offsetHeight || 0,
      view: {width: window.innerWidth || 0, height: window.innerHeight || 0}
    });
    menu.style.top = `${place.top}px`;
    menu.style.left = `${place.left}px`;
    menu.style.right = 'auto';
  }
  // The phone draws no bar beside a list that can be scrolled, so one that goes on below says so itself.
  const goesOn = () => { menu.classList.toggle('goes-on', menu.scrollTop + menu.clientHeight < menu.scrollHeight - 6); };
  menu.addEventListener('scroll', goesOn, {passive: true});
  goesOn();
  /* The tap that lands on the button itself is left to the button, which closes the menu by being
     pressed again; anything else is a way of saying no. iOS does not always let a tap on a plain
     div reach the document as a click, so the touch is listened for as well. */
  const away = event => { if (!menu.contains(event.target) && !anchor.contains(event.target)) closeFloat(); };
  document.addEventListener('click', away, true);
  document.addEventListener('touchstart', away, true);
  anchor.setAttribute('aria-expanded', 'true');
  floating = {menu, anchor, away, scrim, lift};
  return menu;
}

/* The menu over a paper: shown, put away, and never left open behind a screen that closed. */
function showMenu(on) {
  const menu = $('paper-menu');
  if (!menu) return;
  menu.hidden = !on;
  $('paper-more').setAttribute('aria-expanded', String(!!on));
  if (on) paintPaperMenuStatus();
}

/* ---------- settings ---------- */
let confirmCleaners = [];
function resetSettingsConfirms() {
  for (const fn of confirmCleaners) { try { fn(); } catch (_) {} }
  confirmCleaners = [];
}

function openSettings() {
  openSheet('settings', resetSettingsConfirms);
  paintSettings();
}

/* Drawn afresh whenever something in it changes, without stacking another way back. */
/* ---------- the settings screen ---------- */
/* A settings screen on this phone is groups of rows: a quiet label above the group, what each
   row is on the left, what it says on the right, and the rows that do something standing in the
   tint that says they can be pressed. The explaining goes underneath in small print, not in the
   middle of the list. */
function setGroup(body, title) {
  const group = el('section', {class: 'set-group'}, body);
  if (title) el('h3', {class: 'set-head', text: title}, group);
  const card = el('div', {class: 'card rows'}, group);
  return {group, card};
}
function setRow(card, what, value, run = null) {
  const row = run ? el('button', {class: 'set-row', type: 'button'}, card) : el('div', {class: 'set-row'}, card);
  if (run) row.addEventListener('click', run);
  el('span', {class: 'what', text: what}, row);
  const said = el('span', {class: 'val', text: typeof value === 'string' ? value : ''}, row);
  return {row, said};
}
function setField(card, what, value, placeholder) {
  const row = el('label', {class: 'set-row set-field'}, card);
  el('span', {class: 'what', text: what}, row);
  const box = el('input', {type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder}, row);
  box.value = value || '';
  return box;
}
function setGo(card, label, run, {bad = false} = {}) {
  const row = el('button', {class: `set-row set-go${bad ? ' bad' : ''}`, type: 'button', text: label}, card);
  row.addEventListener('click', run);
  return row;
}
/* Two-step inline confirmation for destructive actions: first tap arms a 4s confirm + cancel control,
   keeping the normal .set-go label untouched until armed and clearing on sheet close or backgrounding. */
function setConfirmGo(card, label, confirmLabel, run, {bad = false} = {}) {
  let armed = false, timer = null;
  let wrap = null;
  const row = el('button', {class: `set-row set-go${bad ? ' bad' : ''}`, type: 'button', text: label}, card);
  const disarm = () => {
    clearTimeout(timer); timer = null;
    if (!armed) return;
    armed = false;
    if (wrap && wrap.parentNode) wrap.parentNode.replaceChild(row, wrap);
    wrap = null;
  };
  confirmCleaners.push(disarm);
  row.addEventListener('click', () => {
    if (armed) return;
    armed = true;
    wrap = el('div', {class: 'set-confirm-row'});
    const yes = el('button', {class: 'set-go bad', type: 'button', text: confirmLabel}, wrap);
    const no = el('button', {class: 'set-cancel', type: 'button', text: '취소'}, wrap);
    yes.addEventListener('click', () => { disarm(); run(); });
    no.addEventListener('click', disarm);
    if (row.parentNode) row.parentNode.replaceChild(wrap, row);
    timer = setTimeout(disarm, 4000);
  });
  return row;
}
const setNote = (group, text) => el('p', {class: 'set-note', text}, group);

/* The key of another account. What is on its way for the one that is here is given a moment to be heard of, and then given up;
   and what of it is not known to be there stays on this phone under that account's number, until that account is back. None of
   it goes out for the new one. The answer is how many changes were left like that. */
const HEARD_BY = 3000;
async function changeAccount(user, key) {
  const over = async ms => { for (const by = Date.now() + ms; (underway.size || flushWrites.busy) && Date.now() < by;) await new Promise(again => setTimeout(again, 40)); };
  if (underway.size || flushWrites.busy) toast('보내는 중…');
  moving = true;
  syncGen++;                                    // the sync that is running is of the library that is left
  try {
    await over(HEARD_BY);
    for (const giveUp of asking) giveUp();
    asking.clear();
    await over(HEARD_BY);
    const left = await Waiting.own(user);
    account.save(user, key);
    return left;
  } finally { moving = false; }
}

async function checkKeyAccess(key = account.key) {
  if (!key) return null;
  try {
    const res = await fetch(`${API}/keys/current`, {
      headers: {'Zotero-API-Version': '3', 'Zotero-API-Key': key}
    });
    if (res.status === 403) return {valid: false, library: false, write: false, notes: false};
    if (!res.ok) return null;
    const info = await res.json();
    const u = (info && info.access && info.access.user) || {};
    return {
      valid: true,
      userID: info && info.userID ? String(info.userID) : '',
      library: !!u.library,
      write: !!u.write,
      notes: !!u.notes
    };
  } catch (_) { return null; }
}

const SHORTCUT_GROUPS = [
  ['라이브러리', [
    ['/', '검색창 열기'],
    ['⌘K', '검색창 열기'],
    ['↑ / ↓ · j / k', '이전 · 다음 논문 (iPad 분할)'],
    ['Enter', '선택 논문 열기'],
    ['r', '라이브러리 동기화'],
    ['?', '단축키 보기']
  ]],
  ['논문 읽기', [
    ['← / →', '이전 · 다음 페이지'],
    ['Space / ⇧Space', '아래 · 위로 스크롤'],
    ['⌘F', '논문 내 검색'],
    ['+ / - / 0', '확대 · 축소 · 원래 크기'],
    ['m', '읽기 · PDF 보기 전환'],
    ['t', '번역 나란히 보기'],
    ['g', '안내 패널 (그림·참고문헌·목차·주석)'],
    ['b', '현재 페이지 책갈피'],
    ['h / u', '선택 텍스트 형광펜 · 밑줄'],
    ['Esc', '팝업 · 패널 · 화면 닫기']
  ]],
  ['Apple Pencil · 필기', [
    ['p', '펜 필기 켜기 · 끄기 (PDF)'],
    ['⌘Z / ⇧⌘Z', '필기 실행 취소 · 다시 실행']
  ]],
  ['본문 듣기', [
    ['Space', '재생 · 일시 정지'],
    ['← / →', '이전 · 다음 문장'],
    ['⇧← / ⇧→', '15초 뒤로 · 15초 앞으로'],
    ['[ / ]', '재생 속도 느리게 · 빠르게']
  ]]
];

function openShortcutsModal() {
  const modal = $('shortcuts-modal'), body = $('shortcuts-body');
  if (!modal || !body) return;
  body.textContent = '';
  for (const [heading, rows] of SHORTCUT_GROUPS) {
    const grp = el('section', {class: 'sc-group'}, body);
    el('h3', {text: heading}, grp);
    for (const [keys, desc] of rows) {
      const row = el('div', {class: 'sc-row'}, grp);
      el('span', {text: desc}, row);
      el('kbd', {class: 'sc-key', text: keys}, row);
    }
  }
  modal.hidden = false;
  const closeBtn = $('shortcuts-close');
  if (closeBtn) try { closeBtn.focus(); } catch (_) {}
}

function closeShortcutsModal() {
  const modal = $('shortcuts-modal');
  if (modal) modal.hidden = true;
}

const writeWord = kind => ({
  status: t('읽기 상태'), rating: t('별점'), note: t('메모 추가'), noteEdit: t('메모 수정'), noteDelete: t('메모 삭제'),
  tagAdd: t('태그 추가'), tagRemove: t('태그 삭제'), colAdd: t('컬렉션 추가'), colRemove: t('컬렉션 제거'),
  mark: t('주석 추가'), pick: t('주석 추가'), unmark: t('주석 삭제'), recolour: t('주석 색 변경'), comment: t('주석 메모'), translation: t('번역 노트')
})[kind] || String(kind || '');
/* The words in a change, when there are any: the one part of it that pressing the same button again
   would not bring back. */
const wordsIn = ({kind, value}) => {
  const {text, comment, annotationText, annotationComment} = value || {};
  const marked = [annotationText, annotationComment].filter(Boolean).join('\n\n');
  const words = {note: value, noteEdit: text, comment, mark: marked, pick: marked};
  return String(words[kind] || '').trim();
};

/* Put back among the ones waiting and sent with them, as they are: for a paper that has come back since,
   or a day when Zotero was refusing everybody. It said that it made nothing of them the last time, so
   what is posted goes under a new token. */
async function sendAgain(rows) {
  for (const row of rows) {
    // It is said now, and by somebody who has been told: what else has been said there meanwhile does not stand in its way.
    const {id, kind} = row, again = {refused: 0, tried: 0, why: '', out: false, at: pressedAt = Math.max(Date.now(), pressedAt + 1)};
    if (POSTS.has(kind)) again.token = writeTokenFor();
    if (row.refused === 412) again.told = true;
    await Waiting.amend(id, row => ({...row, ...again})).catch(() => {});
    applyLocally(row);
  }
  await flushWrites({quiet: false});
  placeHeld().catch(() => {});
  if (!$('settings').hidden) paintSettings();
}
/* Taken out for good, unless the reader says otherwise while the line about it is up. Then they are put back as
   they were, token and all: one of them may have gone in and only the answer been lost.
   A list of them may be older than the last press on it. What is being taken out already, or has been, was not sent for
   all that nothing of it is found the second time, and the line with the way back in it is left standing. */
const throwing = new Set(), thrown = new Set();
async function throwAway(rows, said = '') {
  const again = rows.filter(row => throwing.has(row.id));
  if (again.length === rows.length) { if ($('toast').hidden && again.some(row => row.id === onItsWay.id)) toast('보내는 중…'); return; }
  rows = rows.filter(row => !again.includes(row));
  const ids = new Set(rows.map(row => row.id)), papers = new Set(rows.filter(row => INTENT[row.kind]).map(row => row.key));
  const shown = async () => {
    for (const key of papers) await asItStands(key);
    render({keep: true});
    if (openDetail.again) openDetail.again();
    if (!$('settings').hidden) paintSettings();
  };
  let out = [];
  const putBack = async () => {
    try { await Waiting.put(out); }
    catch (error) { toast(error.message, {undo: putBack}); return; }        // what was written is nowhere but here now
    for (const {id} of out) thrown.delete(id);
    takenBack(out, false);
    paintHeld(await allWrites());
    await shown();
  };
  const ask = new Set();
  for (const id of ids) throwing.add(id);
  try {
    // One that has set out can still be taken back when it does not get there, and that is known only then.
    if (ids.has(onItsWay.id)) { toast('보내는 중…'); await onItsWay.back.catch(() => {}); }
    for (const row of rows) if (INTENT[row.kind] && !row.refused && !await isWithout(row)) ask.add(row.key);
    out = await takeOut(row => ids.has(row.id) && row.id !== onItsWay.id);
  } catch (error) { toast(error.message); return; }
  finally { for (const id of ids) throwing.delete(id); }
  if (!out.length) { if (![...ids].every(id => thrown.has(id))) toast('이미 보낸 변경입니다'); return; }
  for (const {id} of out) thrown.add(id);
  takenBack(out, true);
  toast(said || T('변경 {0}건을 버렸습니다', out.length), {undo: putBack});
  await shown();
  for (const key of ask) freshItem(key).then(shown).catch(() => {});
}

/* One change Zotero would not have: why, in its own words where it gave any, and what can be done. */
function askRefused(anchor, row) {
  const words = wordsIn(row);
  const why = row.kind === 'comment' && row.refused === 412
    ? t('다른 곳에서 먼저 바뀌었습니다. ‘다시 보내기’를 누르면 맥의 메모 아래에 이어 적습니다')
    : row.refused === 404 ? t('Zotero에서 지워진 항목입니다')
    : row.refused === 413 ? t('Zotero가 받기에 너무 깁니다') : row.why;
  const copy = async () => {
    try { await navigator.clipboard.writeText(words); toast('복사했습니다'); }
    catch (_) { toast('복사하지 못했습니다'); }
  };
  floatMenu(anchor, [
    why && {head: why},
    {label: '다시 보내기', run: () => sendAgain([row])},
    words && {label: '내용 복사', run: copy},
    {sep: true},
    {label: '버리기', bad: true, run: () => throwAway([row])}
  ].filter(Boolean));
}

async function openQueueInspector(anchor) {
  const rows = await leftHere();
  if (!rows.length) { toast('보낼 변경이 없습니다'); return; }
  const refused = rows.filter(row => row.refused), waiting = rows.filter(row => !row.refused);
  const nameOf = async row => {
    const about = row.name ? null : await paperOf(row);
    return (row.name || (about ? displayTitleOf(about) : '')).slice(0, 22);
  };
  const items = [];
  if (refused.length) {
    items.push({head: t('못 보낸 변경')});
    for (const row of refused) {
      items.push({label: [writeWord(row.kind), await nameOf(row)].filter(Boolean).join(' · '), run: () => askRefused(anchor, row)});
    }
    if (refused.length > 1) {
      items.push({label: '모두 다시 보내기', run: () => sendAgain(refused)});
      items.push({label: '모두 버리기', bad: true, run: () => throwAway(refused)});
    }
  }
  if (waiting.length) {
    if (refused.length) items.push({sep: true});
    // What Zotero said the last time, when it said anything but yes: otherwise this only says that it waits.
    const told = waiting.find(row => row.why);
    if (told) items.push({head: told.why});
    if (waiting.some(row => row.kind === 'pick')) items.push({head: noPlaceYet()});
    if (waiting.some(row => row.kind !== 'pick')) items.push({label: t('모두 지금 보내기'), run: () => { if (!flushWrites.busy) flushWrites({quiet: false}); }});
    for (const row of waiting) {
      const label = writeWord(row.kind), name = await nameOf(row);
      items.push({
        label: name ? T('{0} 취소 · {1}', label, name) : T('{0} 취소', label),
        bad: true,
        run: () => throwAway([row], t('대기 중인 변경을 취소했습니다'))
      });
    }
  }
  floatMenu(anchor, items, {lift: null});
}

async function copyDiagnostics() {
  const metaRows = await allFileMeta().catch(() => []);
  const queued = await leftHere();
  const refused = queued.filter(row => row.refused);
  const totalMb = (metaRows.reduce((s, r) => s + (r.size || 0), 0) / 1048576).toFixed(1);
  const lines = [
    `Zotero Link ${buildName(BUILD)}${appCopy.failed ? ` (${buildName(appCopy.failed)} did not open: ${appCopy.why})` : ''}`,
    `Online: ${typeof navigator !== 'undefined' && navigator.onLine === false ? 'no' : 'yes'}`,
    `Library: ${state.items.length} items, ${state.collections.length} collections`,
    `Offline PDFs: ${countFiles(metaRows)} (${totalMb} MB)`,
    `Pending writes: ${queued.length - refused.length}`,
    `Refused writes: ${refused.length}${refused.length ? ` (${[...new Set(refused.map(row => row.refused))].join(', ')})` : ''}`,
    `Storage: ${storageSaid || 'ok'}${localStorage.getItem(KEYS.held) ? ' · writes held beside it' : ''}`,
    `Dropbox: ${dropbox.linked ? `linked (${dropbox.base})` : 'not linked'}`,
    `Google Drive: ${gdrive.linked ? `linked (${gdrive.base})` : gdrive.expired ? 'expired' : 'not linked'}`,
    `Audio folder: ${audioFolder()}`,
    `Baked audio: ${bakedState} (${bakedCount()})`,
    `Meta facts: ${factsState}`,
    `Last sync: ${whenSynced()}`
  ];
  try {
    await navigator.clipboard.writeText(lines.join('\n'));
    toast('진단 정보를 복사했습니다');
  } catch (_) {
    toast('복사하지 못했습니다');
  }
}

function paintSettings() {
  resetSettingsConfirms();
  const body = $('settings-body');
  body.textContent = '';

  /* Who this phone is, first: it is the one thing a reader might be asked for. */
  const who = setGroup(body, 'Zotero');
  const userRow = setRow(who.card, '사용자 번호', String(account.user || ''));
  const keyStatus = setRow(who.card, t('권한'), account.key ? t('확인 중…') : t('없음'));
  const keyDot = el('span', {class: `dot ${account.key ? 'on' : 'off'}`, 'aria-hidden': 'true'});
  keyStatus.row.insertBefore(keyDot, keyStatus.said);
  if (account.key) {
    checkKeyAccess(account.key).then(perm => {
      if ($('settings').hidden || !keyStatus.row.isConnected) return;
      if (!perm) { keyStatus.said.textContent = t('이 폰에 저장됨'); return; }
      if (!perm.valid) {
        keyDot.className = 'dot off';
        keyStatus.said.textContent = t('키가 거부됨');
      } else if (!perm.write) {
        keyDot.className = 'dot off';
        keyStatus.said.textContent = t('읽기 전용 (쓰기 꺼짐)');
      } else {
        keyDot.className = 'dot on';
        keyStatus.said.textContent = t('읽기·쓰기');
      }
    });
  }
  const keyInput = setField(who.card, 'API 키', '', t('새 키 또는 번호:키'));
  keyInput.type = 'password';
  const saveKeyBtn = setGo(who.card, t('API 키 저장'), async () => {
    const raw = clean(keyInput.value);
    if (!raw) { toast('새 API 키를 넣어 주세요'); return; }
    let nextUser = account.user, nextKey = raw;
    const both = /^(\d{3,})\s*[:|,\s]\s*(\S{12,})$/.exec(raw);
    if (both) { nextUser = both[1]; nextKey = both[2]; }
    if (!VALID_ZOTERO_KEY.test(nextKey)) { toast('API 키가 너무 짧습니다'); return; }
    saveKeyBtn.disabled = true;
    try {
      const perm = await checkKeyAccess(nextKey);
      if (perm && !perm.valid) { toast('유효하지 않은 키입니다'); return; }
      if (perm && perm.userID) nextUser = perm.userID;
      const switched = account.user && String(nextUser) !== String(account.user);
      let left = 0;
      if (switched) left = await changeAccount(String(nextUser), nextKey); else account.save(nextUser, nextKey);
      keyInput.value = '';
      userRow.said.textContent = nextUser;
      if (switched) {
        if (listen.player) { try { listen.player.stop(); } catch (_) {} }
        for (const sid of ['paper', 'listen', 'detail']) {
          const sheet = $(sid);
          if (sheet && !sheet.hidden) closeSheet(sid);
        }
        account.version = 0;
        state.items = []; state.collections = [];
        state.collection = ''; state.tag = ''; state.minRating = 0; state.bakedOnly = false; state.offlineOnly = false;
        cachedPapers.clear(); saveCachedPapers();
        state.q = ''; state.picking = false; state.picked = new Set();
        bakedList = null; bakedNames = null; facts = null;
        paper.marks = []; paper.localMarks = []; paper.item = null; paper.attachment = null;
        listen.item = null;
        const prefixes = [
          KEYS.at, KEYS.bakedAt, KEYS.page, KEYS.of, KEYS.pct,
          KEYS.seen, KEYS.draft, KEYS.meta, KEYS.artScroll, KEYS.artAt, KEYS.bookmarks
        ];
        const exactKeys = new Set([
          KEYS.bakedKeys, KEYS.bakedOnly, KEYS.offlineOnly, KEYS.cachedPapers, KEYS.recentViewed,
          KEYS.synced, KEYS.checked, KEYS.recent,
          KEYS.last, KEYS.kind, KEYS.lastRead, KEYS.lastReadAt,
          KEYS.lastListen, KEYS.lastListenAt, KEYS.colOpen, FILE_META_FLAG
        ]);
        try {
          const lsKeys = typeof localStorage.length === 'number' && typeof localStorage.key === 'function'
            ? Array.from({length: localStorage.length}, (_, i) => localStorage.key(i)).filter(Boolean)
            : Object.keys(localStorage);
          for (const k of lsKeys) {
            if (exactKeys.has(k) || prefixes.some(p => k.startsWith(p))) localStorage.removeItem(k);
          }
        } catch (_) {}
        await Promise.all([
          DB.clear('items').catch(() => {}),
          DB.clear('collections').catch(() => {}),
          DB.clear('translations').catch(() => {}),
          DB.clear('files').catch(() => {}),
          DB.clear('file_meta').catch(() => {}),
          DB.clear('text').catch(() => {})
        ]);
        try { localStorage.setItem(FILE_META_FLAG, '1'); } catch (_) {}
        paintHeld(await allWrites().catch(() => []));
        paintBakedBtn();
        render();
        sync({full: true});
      }
      const saved = [];
      if (perm && !perm.write) saved.push(t('저장했지만 쓰기 권한이 꺼져 있습니다'));
      if (left) saved.push(T('앞 계정에서 보내지 못한 변경 {0}건은 이 폰에 두었습니다. 그 계정으로 돌아가면 확인할 수 있습니다', left));
      toast(saved.join('. ') || t('API 키를 저장했습니다'));
      paintSettings();
    } catch (error) { toast(error.message);
    } finally {
      saveKeyBtn.disabled = false;
    }
  });
  const keyNote = el('p', {class: 'set-note'}, who.group);
  keyNote.innerHTML = t('줄 긋기·메모에는 쓰기 권한이 필요합니다. <a href="https://www.zotero.org/settings/keys" target="_blank" rel="noopener">zotero.org/settings/keys</a>에서 기존 키의 <b>Allow write access</b>를 켜고 저장하거나 새 키를 붙여넣으세요.');

  /* Optional AI translation key: free auto-translation & saved Zotero translations work with zero setup. */
  const trGroup = setGroup(body, t('번역'));
  const savedTrKey = localStorage.getItem(KEYS.trKey) || '';
  const trProv = providerOfKey(savedTrKey);
  const trModeLabel = trProv === 'gemini' ? 'Gemini' : trProv === 'openai' ? 'OpenAI' : t('무료 자동 번역');
  const trRow = setRow(trGroup.card, t('번역기'), trModeLabel);
  const trDot = el('span', {class: `dot ${trProv ? 'on' : 'off'}`, 'aria-hidden': 'true'});
  trRow.row.insertBefore(trDot, trRow.said);
  const trInput = setField(trGroup.card, t('AI 키 (선택)'), savedTrKey, t('Gemini 또는 OpenAI 키'));
  trInput.type = 'password';
  setGo(trGroup.card, t('번역 키 저장'), () => {
    const val = clean(trInput.value);
    if (!val) {
      localStorage.removeItem(KEYS.trKey);
      backupAuth();
      toast('번역 키를 비웠습니다');
      paintSettings();
      return;
    }
    if (!providerOfKey(val)) {
      toast('Gemini(AIza…) 또는 OpenAI(sk-…) 키를 넣어 주세요');
      return;
    }
    localStorage.setItem(KEYS.trKey, val);
    backupAuth();
    toast('번역 키를 저장했습니다');
    paintSettings();
  });
  setNote(trGroup.group, t('키를 넣지 않아도 무료 자동 번역과 Zotero 번역본을 바로 쓸 수 있습니다. Gemini(AIza…) 또는 OpenAI(sk-…) 키를 넣으면 논문 전문 용어를 더 자연스럽게 번역합니다.'));

  /* Which build this is, and the way to ask for a newer one — because the usual answer to "is it
     the new version?" should not be "close the app completely and open it again". */
  const about = setGroup(body, t('앱'));
  /* Korean, English, or whatever the phone itself is set to. Everything on screen is drawn from the
     Korean text, so switching is a reload rather than a thousand repaints. */
  const pick = setRow(about.card, '언어', '').row;
  const tongue = el('nav', {class: 'seg small-seg', role: 'group', 'aria-label': t('언어')}, pick);
  el('span', {class: 'ind', 'aria-hidden': 'true'}, tongue);
  for (const [id, label] of [['auto', '자동'], ['ko', '한국어'], ['en', 'English']]) {
    const button = el('button', {type: 'button', 'aria-pressed': String(id === language()), text: label}, tongue);
    button.addEventListener('click', () => {
      if (id === language()) return;
      localStorage.setItem(KEYS.lang, id);
      location.reload();
    });
  }
  requestAnimationFrame(() => slide(tongue));
  /* Light or dark. It takes effect under the finger — no reload — because the whole look hangs off
     tokens on the root element. */
  const look = setRow(about.card, '화면', '').row;
  const scheme = el('nav', {class: 'seg small-seg', role: 'group', 'aria-label': t('화면')}, look);
  el('span', {class: 'ind', 'aria-hidden': 'true'}, scheme);
  for (const [id, label] of [['auto', '자동'], ['light', '라이트'], ['dark', '다크']]) {
    const button = el('button', {type: 'button', 'aria-pressed': String(id === theme()), text: label}, scheme);
    button.addEventListener('click', () => {
      if (id === theme()) return;
      if (id === 'auto') localStorage.removeItem(KEYS.theme); else localStorage.setItem(KEYS.theme, id);
      applyTheme(id);
      for (const other of scheme.querySelectorAll('button')) other.setAttribute('aria-pressed', String(other === button));
      slide(scheme);
    });
  }
  requestAnimationFrame(() => slide(scheme));
  setRow(about.card, t('버전'), buildName(BUILD) + (appCopy.failed ? ` · ${T('{0} 열리지 않음', buildName(appCopy.failed))}` : ''));
  /* The worker answers once the build is here, whole, or says that it is not. One that would not open on this phone
     is fetched once more: being asked by hand is reason enough to give it another try. */
  const check = setGo(about.card, t('업데이트 확인'), async () => {
    check.disabled = true;
    // Said on the button, for as long as it goes on: a build may take a minute to come down.
    check.textContent = t('새 버전을 확인하고 받는 중…');
    try {
      const reg = navigator.serviceWorker && await navigator.serviceWorker.getRegistration();
      if (!reg) { toast('이 브라우저에는 설치되어 있지 않습니다'); return; }
      const [news, asked] = await Promise.all([askWorker({ask: 'look', again: true}), reg.update().then(() => true, () => false)]);
      if (news ? news.error : !asked) toast('확인하지 못했습니다');
      else if (news && news.build && news.build !== BUILD) { toast('새 버전을 받았습니다. 다시 엽니다'); setTimeout(() => location.reload(), 900); }
      else toast('최신입니다');
    } catch (_) { toast('확인하지 못했습니다'); }
    finally { check.disabled = false; check.textContent = t('업데이트 확인'); }
  });
  /* When a phone holds on to an old copy anyway — iOS can keep a home-screen app on its own shell for
     days — this throws the shell away and fetches it again (afresh, in index.html). The library is in IndexedDB and
     is not touched; only the cached files are. With no answer from the site it would leave nothing to open, so then
     nothing is thrown away. */
  const again = setGo(about.card, t('앱 새로 받기'), async () => {
    if (navigator.onLine === false) { toast('신호가 있을 때 눌러 주세요'); return; }
    again.disabled = true;
    toast('다시 받는 중…');
    try { await gate.afresh(); location.reload(); }
    catch (error) { again.disabled = false; toast('다시 받지 못했습니다'); }
  });
  setGo(about.card, t('단축키 보기'), openShortcutsModal);
  setNote(about.group, t('설정을 바꾸려면 듣는 화면 아래 ☰ 를 누르세요. 목소리, 소리 크기, 본문만 읽을지 캡션까지 읽을지가 그 안에 있습니다.'));

  /* Default reading preferences: persisted across sessions and applied immediately to open papers. */
  const readSet = setGroup(body, t('읽기 설정'));
  const defModeRow = setRow(readSet.card, t('기본 보기'), '').row;
  const defModeSeg = el('nav', {class: 'seg small-seg', role: 'group', 'aria-label': t('기본 보기')}, defModeRow);
  el('span', {class: 'ind', 'aria-hidden': 'true'}, defModeSeg);
  const curMode = paperViewMode(localStorage.getItem(KEYS.paperMode));
  for (const [id, label] of [['read', '읽기'], ['pdf', 'PDF']]) {
    const btn = el('button', {type: 'button', 'aria-pressed': String(id === curMode), text: label}, defModeSeg);
    btn.addEventListener('click', () => {
      localStorage.setItem(KEYS.paperMode, id);
      for (const other of defModeSeg.querySelectorAll('button')) other.setAttribute('aria-pressed', String(other === btn));
      slide(defModeSeg);
    });
  }
  requestAnimationFrame(() => slide(defModeSeg));

  const defFontRow = setRow(readSet.card, t('읽기 글꼴'), '').row;
  const defFontSeg = el('nav', {class: 'seg small-seg', role: 'group', 'aria-label': t('읽기 글꼴')}, defFontRow);
  el('span', {class: 'ind', 'aria-hidden': 'true'}, defFontSeg);
  for (const [id, label] of [['sans', '고딕'], ['serif', '명조']]) {
    const btn = el('button', {type: 'button', 'aria-pressed': String(id === readFont()), text: label}, defFontSeg);
    btn.addEventListener('click', () => {
      localStorage.setItem(KEYS.readFont, id);
      applyPaperPrefs();
      for (const other of defFontSeg.querySelectorAll('button')) other.setAttribute('aria-pressed', String(other === btn));
      slide(defFontSeg);
    });
  }
  requestAnimationFrame(() => slide(defFontSeg));

  const defCropRow = setRow(readSet.card, t('PDF 여백 줄이기'), '').row;
  const defCropSeg = el('nav', {class: 'seg small-seg', role: 'group', 'aria-label': t('PDF 여백 줄이기')}, defCropRow);
  el('span', {class: 'ind', 'aria-hidden': 'true'}, defCropSeg);
  for (const [id, label] of [['off', '끄기'], ['on', '켜기']]) {
    const btn = el('button', {type: 'button', 'aria-pressed': String((id === 'on') === pdfCropOn()), text: label}, defCropSeg);
    btn.addEventListener('click', () => {
      localStorage.setItem(KEYS.pdfCrop, id);
      applyPaperPrefs();
      if (paper.viewer) paper.viewer.resize();
      for (const other of defCropSeg.querySelectorAll('button')) other.setAttribute('aria-pressed', String(other === btn));
      slide(defCropSeg);
    });
  }
  requestAnimationFrame(() => slide(defCropSeg));

  /* Reading statistics summary across the cached library. */
  const stats = setGroup(body, t('독서 현황'));
  let nDone = 0, nReading = 0, nUnread = 0, nRated = 0, sumRate = 0;
  for (const it of state.items) {
    const st = statusOf(it);
    if (st === 'done') nDone++;
    else if (st === 'reading') nReading++;
    else if (st === 'unread') nUnread++;
    const r = ratingOf(it);
    if (r > 0) { nRated++; sumRate += r; }
  }
  if (nDone + nReading + nUnread > 0) {
    const bar = el('div', {class: 'stat-bar', role: 'img', 'aria-label': T('읽음 {0} · 읽는 중 {1} · 안 읽음 {2}', nDone, nReading, nUnread)}, stats.card);
    if (nDone > 0) el('span', {class: 'stat-seg done', style: `flex:${nDone}`}, bar);
    if (nReading > 0) el('span', {class: 'stat-seg reading', style: `flex:${nReading}`}, bar);
    if (nUnread > 0) el('span', {class: 'stat-seg unread', style: `flex:${nUnread}`}, bar);
  }
  setRow(stats.card, t('읽기 상태'), T('읽음 {0} · 읽는 중 {1} · 안 읽음 {2}', nDone, nReading, nUnread));
  setRow(stats.card, t('평균 별점'), nRated ? `★ ${(sumRate / nRated).toFixed(1)} (${T('{0}편', nRated)})` : t('없음'));

  // What this phone is holding, and the two ways of asking for it again.
  const store = setGroup(body, t('라이브러리'));
  setRow(store.card, '논문', T('{0}편', state_items()));
  setRow(store.card, '컬렉션', T('{0}개', state.collections.length));
  const files = setRow(store.card, t('받아 둔 PDF'), t('세는 중…'));
  const queueRow = setRow(store.card, t('보낼 변경 대기열'), t('없음'), () => openQueueInspector(queueRow.row));
  const refusedRow = setRow(store.card, t('못 보낸 변경'), t('없음'), () => openQueueInspector(refusedRow.row));
  queueRow.row.hidden = refusedRow.row.hidden = true;
  leftHere().then(rows => {
    if ($('settings').hidden || !queueRow.row.isConnected) return;
    const refused = rows.filter(row => row.refused).length;
    for (const [{row, said}, n] of [[queueRow, rows.length - refused], [refusedRow, refused]]) {
      if (!n) continue;
      row.hidden = false;
      said.textContent = T('{0}건 · 보기', n);
    }
  }).catch(() => {});
  const user = account.user;
  Waiting.previous().then(saved => {
    if (!saved.length || !store.card.isConnected || user !== account.user) return;
    const count = saved.reduce((sum, row) => sum + row.count, 0);
    const row = setConfirmGo(store.card, '', t('앞 계정 변경 지우기'), async () => {
      try {
        await Waiting.clearPrevious(user, saved);
        paintSettings();
      } catch (_) { toast('이 폰의 저장소를 쓸 수 없습니다. 앱을 닫았다가 다시 여세요.'); }
    });
    row.classList.add('previous-writes');
    el('span', {text: T('앞 계정의 보내지 못한 변경 {0}건', count)}, row);
    el('span', {text: '지우기'}, row);
    store.card.insertBefore(row, refusedRow.row.nextSibling);
  }).catch(() => {});
  if (cloudLinked()) {
    const bakedRow = setRow(store.card, '맥 음성', t('확인 중…'));
    const bakedDot = el('span', {class: 'dot', 'aria-hidden': 'true'});
    bakedRow.row.insertBefore(bakedDot, bakedRow.said);
    const metaRow = setRow(store.card, t('메타 정보'), t('확인 중…'));
    const metaDot = el('span', {class: 'dot', 'aria-hidden': 'true'});
    metaRow.row.insertBefore(metaDot, metaRow.said);
    const paintCloudRows = () => {
      if ($('settings').hidden || !bakedRow.row.isConnected) return;
      if (bakedState === 'loading' || bakedState === 'idle') {
        bakedDot.className = 'dot warn';
        bakedRow.said.textContent = t('동기화 중…');
      } else if (bakedState === 'auth') {
        bakedDot.className = 'dot off';
        bakedRow.said.textContent = t('인증 만료 · 다시 연결');
      } else if (bakedState === 'offline') {
        bakedDot.className = 'dot';
        bakedRow.said.textContent = t('오프라인');
      } else if (bakedState === 'error') {
        bakedDot.className = 'dot off';
        bakedRow.said.textContent = t('목록 오류');
      } else if (bakedNames && bakedNames.size > 0) {
        bakedDot.className = 'dot on';
        bakedRow.said.textContent = T('{0}편', bakedCount().toLocaleString());
      } else {
        bakedDot.className = 'dot warn';
        bakedRow.said.textContent = T('{0}편', '0');
        const cloud = activeCloud();
        if (cloud && typeof cloud.probe === 'function') {
          cloud.probe(audioFolder()).then(res => {
            if ($('settings').hidden || !bakedRow.row.isConnected) return;
            if (res.state === 'missing') {
              bakedDot.className = 'dot off';
              bakedRow.said.textContent = t('폴더 없음 · 경로 확인');
            } else if (res.state === 'auth') {
              bakedDot.className = 'dot off';
              bakedRow.said.textContent = t('인증 만료 · 다시 연결');
            } else if (res.state === 'empty' || res.state === 'ok') {
              bakedDot.className = 'dot warn';
              bakedRow.said.textContent = t('0편 (비어 있음)');
            }
          }).catch(() => {});
        }
      }
      if (factsState === 'loading' || factsState === 'idle') {
        metaDot.className = 'dot warn';
        metaRow.said.textContent = t('동기화 중…');
      } else if (factsState === 'ready' && facts && facts.papers) {
        const n = Object.keys(facts.papers).length;
        metaDot.className = 'dot on';
        metaRow.said.textContent = T('{0}편 반영', n.toLocaleString());
      } else if (factsState === 'missing') {
        metaDot.className = 'dot warn';
        metaRow.said.textContent = t('library.json 없음');
      } else if (factsState === 'auth') {
        metaDot.className = 'dot off';
        metaRow.said.textContent = t('인증 만료 · 다시 연결');
      } else if (factsState === 'offline') {
        metaDot.className = 'dot';
        metaRow.said.textContent = t('오프라인');
      } else {
        metaDot.className = 'dot off';
        metaRow.said.textContent = t('목록 오류');
      }
    };
    const refreshCloudRows = ({force = false} = {}) => {
      if (force) bakedState = factsState = 'loading';
      paintCloudRows();
      loadBaked({refresh: force}).catch(() => {});
      loadFacts({refresh: force}).catch(() => {});
    };
    paintClouds = paintCloudRows;
    paintCloudRows();
    if (!bakedNames || factsState === 'idle' || factsState === 'loading' || notHad(bakedState) || notHad(factsState)) {
      refreshCloudRows({force: false});
    }
    bakedRow.row.addEventListener('click', () => refreshCloudRows({force: true}));
    metaRow.row.addEventListener('click', () => refreshCloudRows({force: true}));
    if (dropbox.linked && gdrive.linked) {
      const curCloud = localStorage.getItem(KEYS.audioCloud) === 'gdrive' ? 'gdrive' : 'dropbox';
      const acRow = setRow(store.card, t('음성 클라우드'), '').row;
      const acSeg = el('nav', {class: 'seg small-seg', role: 'group', 'aria-label': t('음성 클라우드')}, acRow);
      el('span', {class: 'ind', 'aria-hidden': 'true'}, acSeg);
      for (const [id, label] of [['dropbox', 'Dropbox'], ['gdrive', 'Google Drive']]) {
        const btn = el('button', {type: 'button', 'aria-pressed': String(id === curCloud), text: label}, acSeg);
        btn.addEventListener('click', () => {
          const now = localStorage.getItem(KEYS.audioCloud) === 'gdrive' ? 'gdrive' : 'dropbox';
          if (id === now) return;
          localStorage.setItem(KEYS.audioCloud, id);
          for (const other of acSeg.querySelectorAll('button')) other.setAttribute('aria-pressed', String(other === btn));
          slide(acSeg);
          bakedList = null; bakedNames = null; facts = null;
          paintBakedBtn();
          toast('저장했습니다');
          refreshCloudRows({force: true});
        });
      }
      requestAnimationFrame(() => slide(acSeg));
    }
    const folderRow = setRow(store.card, t('음성 폴더'), audioFolder());
    folderRow.row.addEventListener('click', () => {
      if (folderRow.row.querySelector('input')) return;
      const edit = el('div', {class: 'set-edit'});
      const inp = el('input', {type: 'text', value: audioFolder(), placeholder: AUDIO_BASE}, edit);
      const saveBtn = el('button', {class: 'pill on', type: 'button', text: '저장'}, edit);
      const commit = () => {
        const val = clean(inp.value) || AUDIO_BASE;
        localStorage.setItem(AUDIO_KEY, val);
        bakedList = null; bakedNames = null; facts = null;
        folderRow.said.textContent = val;
        folderRow.said.hidden = false;
        edit.remove();
        toast('저장했습니다');
        refreshCloudRows({force: true});
      };
      saveBtn.addEventListener('click', e => { e.stopPropagation(); commit(); });
      inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); commit(); } });
      folderRow.said.hidden = true;
      folderRow.row.appendChild(edit);
      try { inp.focus(); } catch (_) {}
    });
    setGo(store.card, t('클라우드 연결 테스트'), () => {
      toast('연결 상태를 확인하는 중…');
      refreshCloudRows({force: true});
    });
  }
  setRow(store.card, t('마지막 동기화'), whenSynced());
  setGo(store.card, t('진단 정보 복사'), copyDiagnostics);
  setConfirmGo(store.card, t('PDF 비우기'), t('정말 비울까요? · 확인'), async () => {
    await Promise.all([DB.clear('files').catch(() => {}), DB.clear('file_meta').catch(() => {})]);
    cachedPapers.clear(); saveCachedPapers();
    if (state.offlineOnly) {
      state.offlineOnly = false;
      localStorage.setItem(KEYS.offlineOnly, 'off');
    }
    try { localStorage.setItem(FILE_META_FLAG, '1'); } catch (_) {}
    toast('받아 둔 PDF를 지웠습니다');
    render({keep: true});
    paintSettings();
  });
  setConfirmGo(store.card, t('라이브러리 다시 받기'), t('처음부터 다시 받을까요? · 확인'), async () => {
    account.version = 0;
    closeSheet('settings');
    await sync({full: true});
  });
  allFileMeta().then(rows => {
    const size = rows.reduce((sum, row) => sum + (row.size || 0), 0);
    files.said.textContent = `${T('{0}개', countFiles(rows))} · ${(size / 1048576).toFixed(1)} MB`;
  }).catch(() => { files.said.textContent = t('알 수 없음'); });

  /* Live PDF folder diagnostic row shared by Dropbox & Google Drive cards: checks whether the
     configured path actually exists and offers 1-tap candidate folder pills when missing. */
  const attachFolderProbe = ({card, group, cloud, baseInput, defaultBase, onSave}) => {
    if (!cloud.linked || typeof cloud.probe !== 'function') return () => {};
    const statusRow = setRow(card, t('폴더 상태'), t('확인 중…'));
    const statusDot = el('span', {class: 'dot warn', 'aria-hidden': 'true'});
    statusRow.row.insertBefore(statusDot, statusRow.said);
    const picks = el('div', {class: 'set-picks', hidden: true}, group);
    let seq = 0;
    const runProbe = async () => {
      const id = ++seq;
      const target = clean(baseInput.value) || cloud.base || defaultBase;
      statusDot.className = 'dot warn';
      statusRow.said.textContent = t('확인 중…');
      picks.hidden = true;
      picks.textContent = '';
      const res = await cloud.probe(target).catch(() => ({state: 'error', path: target}));
      if (id !== seq || $('settings').hidden || !statusRow.row.isConnected) return;
      const sum = probeSummary(res, {kind: 'pdf'});
      statusDot.className = sum.dot ? `dot ${sum.dot}` : 'dot';
      statusRow.said.textContent = sum.text;
      if (res.state === 'missing' && Array.isArray(res.suggestions) && res.suggestions.length) {
        picks.hidden = false;
        el('span', {text: t('찾은 폴더:')}, picks);
        for (const cand of res.suggestions) {
          const btn = el('button', {class: 'pill quiet', type: 'button'}, picks);
          btn.textContent = cand;
          btn.addEventListener('click', () => {
            baseInput.value = cand;
            onSave(cand);
            toast('저장했습니다');
            runProbe();
          });
        }
      }
    };
    statusRow.row.addEventListener('click', () => { runProbe(); });
    runProbe();
    return runProbe;
  };

  // Dropbox: where the PDFs actually are.
  const drop = setGroup(body, t('Dropbox — PDF 원본'));
  const linked = setRow(drop.card, '연결', dropbox.linked ? '연결됨' : '안 됨');
  // A light beside the word, because "연결됨" and "안 됨" are read at a glance and a colour faster.
  const dot = el('span', {class: `dot ${dropbox.linked ? 'on' : 'off'}`, 'aria-hidden': 'true'});
  linked.row.insertBefore(dot, linked.said);
  const appInput = setField(drop.card, t('앱 키'), dropbox.appKey, 'App key');
  const baseInput = setField(drop.card, t('폴더'), dropbox.base, DEFAULT_BASE);
  const probeDropbox = attachFolderProbe({
    card: drop.card, group: drop.group, cloud: dropbox, baseInput, defaultBase: DEFAULT_BASE,
    onSave: cand => { dropbox.base = cand || DEFAULT_BASE; backupAuth(); }
  });
  setGo(drop.card, dropbox.linked ? '다시 연결' : '연결', async () => {
    dropbox.appKey = appInput.value;
    dropbox.base = baseInput.value || DEFAULT_BASE;
    if (!dropbox.appKey) { toast('앱 키를 넣어 주세요'); return; }
    try { location.assign(await dropbox.begin(redirectUri())); }
    catch (error) { toast(error.message); }
  });
  setGo(drop.card, t('폴더만 저장'), () => {
    dropbox.base = baseInput.value || DEFAULT_BASE;
    backupAuth();
    toast('저장했습니다');
    probeDropbox();
  });
  if (dropbox.linked) setConfirmGo(drop.card, t('연결 끊기'), t('Dropbox 연결을 끊을까요? · 확인'), () => {
    dropbox.forget();
    backupAuth();
    bakedList = null; bakedNames = null; facts = null; factsState = 'idle'; bakedState = 'idle';
    paintBakedBtn();
    toast('Dropbox 연결을 끊었습니다');
    paintSettings();
    if (cloudLinked()) { loadFacts().catch(() => {}); loadBaked({refresh: true}).catch(() => {}); }
  }, {bad: true});
  setNote(drop.group, t('이 라이브러리의 PDF는 Zotero 서버가 아니라 Dropbox 폴더에 있습니다. 그래서 Zotero 키만으로는 원본을 열 수 없고, 폰이 Dropbox에 직접 물어봐야 합니다. 아래 앱은 이 폰과 내 Dropbox 사이에만 쓰이고, 토큰은 이 폰에만 저장됩니다.'));
  const steps = el('ol', {class: 'steps'}, drop.group);
  el('li', {html: '<a href="https://www.dropbox.com/developers/apps" target="_blank" rel="noopener">dropbox.com/developers/apps</a>에서 <b>Create app</b> → Scoped access → <b>Full Dropbox</b>.'}, steps);
  el('li', {html: 'Permissions 탭에서 <b>files.metadata.read</b>와 <b>files.content.read</b>를 켜고 Submit.'}, steps);
  el('li', {html: T('Settings 탭의 <b>Redirect URIs</b>에 <code>{0}</code>를 넣고 Add.', redirectUri())}, steps);
  el('li', {html: '같은 탭의 <b>App key</b>를 위에 붙여넣고 연결을 누릅니다.'}, steps);

  // Google Drive: alternative cloud for linked PDFs (ZotMoov / Attanger / ZotFile on Google Drive).
  const gd = setGroup(body, t('Google Drive — PDF 원본'));
  const gdStateText = gdrive.linked
    ? (gdrive.hasRefresh ? t('연결됨 (자동 갱신)') : t('연결됨')) + (gdrive.hint ? ` · ${gdrive.hint}` : '')
    : gdrive.expired ? t('만료됨') : t('안 됨');
  const gdLinked = setRow(gd.card, '연결', gdStateText);
  const gdDot = el('span', {class: `dot ${gdrive.linked ? 'on' : 'off'}`, 'aria-hidden': 'true'});
  gdLinked.row.insertBefore(gdDot, gdLinked.said);
  const gdClientInput = setField(gd.card, 'Client ID', gdrive.clientId, '….apps.googleusercontent.com');
  const gdSecretInput = setField(gd.card, t('Client Secret (선택)'), gdrive.clientSecret, t('자동 갱신용 · 비워도 됨'));
  gdSecretInput.type = 'password';
  const gdBaseInput = setField(gd.card, t('폴더'), gdrive.base, DEFAULT_GDRIVE_BASE);
  const probeGdrive = attachFolderProbe({
    card: gd.card, group: gd.group, cloud: gdrive, baseInput: gdBaseInput, defaultBase: DEFAULT_GDRIVE_BASE,
    onSave: cand => { gdrive.base = cand || DEFAULT_GDRIVE_BASE; backupAuth(); }
  });
  setGo(gd.card, gdrive.linked || gdrive.expired ? t('Google Drive 다시 연결') : t('Google Drive 연결'), async () => {
    gdrive.clientId = gdClientInput.value;
    gdrive.clientSecret = gdSecretInput.value;
    gdrive.base = gdBaseInput.value || DEFAULT_GDRIVE_BASE;
    if (!gdrive.clientId) { toast('Client ID를 넣어 주세요'); return; }
    try { location.assign(await gdrive.begin(redirectUri())); }
    catch (error) { toast(error.message); }
  });
  setGo(gd.card, t('Google Drive 폴더 저장'), () => {
    gdrive.base = gdBaseInput.value || DEFAULT_GDRIVE_BASE;
    backupAuth();
    toast('저장했습니다');
    probeGdrive();
  });
  if (gdrive.linked || gdrive.expired) setConfirmGo(gd.card, t('Google Drive 연결 끊기'), t('Google Drive 연결을 끊을까요? · 확인'), () => {
    gdrive.forget();
    backupAuth();
    bakedList = null; bakedNames = null; facts = null; factsState = 'idle'; bakedState = 'idle';
    paintBakedBtn();
    toast('Google Drive 연결을 끊었습니다');
    paintSettings();
    if (cloudLinked()) { loadFacts().catch(() => {}); loadBaked({refresh: true}).catch(() => {}); }
  }, {bad: true});
  setNote(gd.group, t('Google Drive(내 드라이브)에 Zotero PDF를 연동해 둔 경우 연결합니다. Client ID만 넣어도 바로 쓸 수 있으며(1시간마다 원탭 재연결), Client Secret까지 넣으면 자동으로 계속 유지됩니다.'));
  const gdSteps = el('ol', {class: 'steps'}, gd.group);
  el('li', {html: '<a href="https://console.cloud.google.com/apis/library/drive.googleapis.com" target="_blank" rel="noopener">Google Cloud Console</a>에서 프로젝트 생성 후 <b>Google Drive API</b> 사용 설정.'}, gdSteps);
  el('li', {html: '<b>OAuth 동의 화면</b>(외부)에서 본인 Google 계정을 테스트 사용자로 추가.'}, gdSteps);
  el('li', {html: T('<b>OAuth 클라이언트 ID → 웹 애플리케이션</b> 생성 시 승인된 리디렉션 URI에 <code>{0}</code> 추가.', redirectUri())}, gdSteps);
  el('li', {html: '생성된 <b>Client ID</b>(선택: Client Secret)를 위에 붙여넣고 연결을 누릅니다.'}, gdSteps);

  /* The home-screen app has its own storage, and deleting the icon empties it. This puts the
     keys back into the address so adding the icon again carries them, however often that happens. */
  const carry = setGroup(body, t('홈 화면 앱'));
  const shown = el('p', {class: 'set-note', hidden: true});
  const addCopyKey = () => setGo(carry.card, t('키 복사'), async () => {
    const both = `${account.user}:${account.key}`;
    try {
      await navigator.clipboard.writeText(both);
      toast('복사했습니다. 홈 화면 앱 첫 화면에서 붙여넣기를 누르세요');
    } catch (_) {
      shown.hidden = false;
      shown.textContent = '';
      shown.appendChild(document.createTextNode(t('길게 눌러 복사하세요: ')));
      el('code', {text: both}, shown);
    }
  });
  const addBackupFile = () => setGo(carry.card, t('백업 파일 저장'), async () => {
    const json = exportAuthBackup();
    if (!json) { toast('저장할 키가 없습니다'); return; }
    const name = 'zoterolink-backup.json';
    try {
      const file = new File([json], name, {type: 'application/json'});
      if (navigator.canShare && navigator.canShare({files: [file]})) {
        await navigator.share({files: [file], title: name});
        return;
      }
    } catch (error) { if (error && error.name === 'AbortError') return; }
    try {
      const url = URL.createObjectURL(new Blob([json], {type: 'application/json'}));
      const link = el('a', {href: url, download: name});
      document.body.appendChild(link);
      link.click();
      link.remove();
      const revokeTimer = setTimeout(() => URL.revokeObjectURL(url), 10000);
      if (revokeTimer && typeof revokeTimer.unref === 'function') revokeTimer.unref();
      toast('백업 파일을 저장했습니다. 안전한 곳(iCloud 파일 등)에 보관하세요');
    } catch (_) {
      try {
        await navigator.clipboard.writeText(json);
        toast('백업 내용을 복사했습니다. 메모나 암호 앱에 보관하세요');
      } catch (__) {
        shown.hidden = false;
        shown.textContent = '';
        shown.appendChild(document.createTextNode(t('길게 눌러 복사하세요: ')));
        el('code', {text: `${account.user}:${account.key}`}, shown);
      }
    }
  });
  if (standalone()) {
    setRow(carry.card, t('지금'), t('홈 화면 앱'));
    addCopyKey();
    addBackupFile();
    carry.group.appendChild(shown);
    setNote(carry.group, t('백업 파일을 iCloud 파일에 한 번 보관해 두면 iOS가 저장소를 지워도 키를 다시 발급받지 않고 바로 복구할 수 있습니다.'));
  } else {
    setRow(carry.card, t('지금'), 'Safari');
    const said = el('p', {class: 'msg', hidden: true}, carry.group);
    carry.group.appendChild(shown);
    setGo(carry.card, '키까지 함께 담기', () => {
      carryKeys({
        onCleared: () => {
          if (!said.isConnected || said.hidden) return;
          said.className = 'msg';
          said.textContent = t('보안을 위해 주소에서 키를 지웠습니다. 아직 추가하지 않았다면 다시 눌러 주세요.');
        }
      });
      localStorage.setItem(KEYS.scope, 'paired');
      said.hidden = false;
      said.className = 'msg good';
      const gdCarried = gdrive.hasRefresh;
      const cloudTag = dropbox.linked && gdCarried ? t(' (Dropbox·Google Drive 연결까지)')
        : dropbox.linked ? t(' (Dropbox 연결까지)')
        : gdCarried ? t(' (Google Drive 연결까지)') : '';
      said.innerHTML = T('주소에 담았습니다{0}. 이제 아래 <b>공유 버튼 → 홈 화면에 추가</b>를 누르세요. 먼저 홈 화면의 옛 아이콘은 지워 주세요.', cloudTag);
      said.appendChild(document.createTextNode(' '));
      const wipeBtn = el('button', {class: 'pill quiet', type: 'button', text: '주소에서 키 지우기'}, said);
      wipeBtn.addEventListener('click', () => { if (clearCarriedNow) clearCarriedNow(); });
    });
    // If the address will not carry it, one string will: copied here, pasted on the other side.
    addCopyKey();
    addBackupFile();
    setNote(carry.group, t('홈 화면 앱은 Safari와 저장 공간이 따로입니다. 키까지 함께 담으면 Zotero 키와 클라우드 연결이 주소에 담기고, 그 상태로 공유 → 홈 화면에 추가를 하면 새 아이콘이 열릴 때 전부 자동으로 들어갑니다.'));
  }
}
const state_items = () => state.items.length.toLocaleString();

/* What the bar along the bottom says when nothing is happening. A blank strip says nothing; this
   says the two things a reader of a library kept on a phone wants to know — whether it is current
   and whether this phone can reach anything at all. */
function restState() {
  const node = $('sync-state');
  if (!node || state.busy) return;
  const off = typeof navigator !== 'undefined' && navigator.onLine === false;
  if (off) { node.textContent = t('오프라인'); return; }
  if (cloudLinked() && (bakedState === 'loading' || factsState === 'loading')) {
    node.textContent = t('클라우드 확인 중…');
    return;
  }
  if (cloudLinked() && bakedState === 'auth') {
    node.textContent = t('클라우드 인증 만료');
    return;
  }
  node.textContent = T('마지막 업데이트 {0}', whenSynced());
}

function whenSynced() {
  const at = Number(localStorage.getItem(KEYS.synced)) || 0;
  if (!at) return t('아직 없음');
  const minutes = Math.round((Date.now() - at) / 60000);
  if (minutes < 1) return t('방금');
  if (minutes < 60) return T('{0}분 전', minutes);
  const hours = Math.round(minutes / 60);
  if (hours < 24) return T('{0}시간 전', hours);
  return new Date(at).toLocaleDateString(using() === 'en' ? 'en-US' : 'ko-KR');
}

/* ---------- collections ---------- */
function readOpenCols() {
  try {
    const held = JSON.parse(localStorage.getItem(KEYS.colOpen) || '[]');
    return new Set(Array.isArray(held) ? held.filter(k => typeof k === 'string') : []);
  } catch (_) { return new Set(); }
}
function saveOpenCols(set) {
  try { localStorage.setItem(KEYS.colOpen, JSON.stringify([...set].slice(0, 500))); } catch (_) {}
}

function openCollections() {
  const body = $('collections-body');
  body.textContent = '';
  openSheet('collections');
  const byParent = new Map();
  const byKey = new Map();
  for (const c of state.collections) byKey.set(c.key, c);
  for (const c of state.collections) {
    const rawParent = c.data.parentCollection || '';
    const parent = rawParent && byKey.has(rawParent) ? rawParent : '';
    if (!byParent.has(parent)) byParent.set(parent, []);
    byParent.get(parent).push(c);
  }
  // Counted the way picking one counts: a collection and everything filed under it.
  const direct = new Map();
  for (const item of state.items) for (const key of item.data.collections || []) {
    if (!direct.has(key)) direct.set(key, new Set());
    direct.get(key).add(item.key);
  }
  const counts = new Map();
  for (const c of state.collections) {
    const seen = new Set();
    for (const key of familyOf(state.collections, c.key)) for (const paper of direct.get(key) || []) seen.add(paper);
    counts.set(c.key, seen.size);
  }
  // Always expand ancestor chain of the currently selected collection so it is visible on open.
  const openSet = readOpenCols();
  const forceOpen = new Set();
  for (let cur = state.collection; cur; ) {
    const parent = byKey.get(cur)?.data?.parentCollection || '';
    if (!parent || forceOpen.has(parent)) break;
    forceOpen.add(parent);
    cur = parent;
  }

  const allTags = usefulTags(state.items, {limit: 400});
  const topTags = allTags.slice(0, 40);
  let colQuery = '';
  const scopeCount = (state.collection ? 1 : 0) + (state.tag ? 1 : 0) + (state.minRating > 0 ? 1 : 0) + (state.bakedOnly ? 1 : 0) + (state.offlineOnly ? 1 : 0);
  const unfiledCount = state.items.filter(i => !(i.data?.collections && i.data.collections.length)).length;

  if (state.collections.length + allTags.length >= 6) {
    const searchWrap = el('div', {class: 'col-search'}, body);
    const box = el('div', {class: 'search'}, searchWrap);
    el('span', {html: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>'}, box);
    const inp = el('input', {type: 'search', placeholder: '컬렉션·태그 찾기', 'aria-label': t('컬렉션·태그 찾기'), autocomplete: 'off'}, box);
    const clr = el('button', {class: 'q-clear', type: 'button', 'aria-label': '검색어 지우기', text: '×'}, box);
    inp.addEventListener('input', () => { colQuery = clean(inp.value).toLowerCase(); paintTree(); });
    clr.addEventListener('click', () => { inp.value = ''; colQuery = ''; paintTree(); inp.focus(); });
  }
  const treeHost = el('div', {class: 'col-tree'}, body);

  /* One row the way this phone draws a row that leads somewhere: the name, how many are in it,
     and the mark that says it opens. */
  const CHEVRON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>';
  const navRow = (parentNode, name, n, depth = 0, here = false) => {
    const row = el('button', {class: `row nav${here ? ' here' : ''}`, type: 'button',
      'aria-current': here ? 'true' : null,
      style: depth ? `padding-inline-start:${18 + depth * 16}px` : null}, parentNode);
    el('h2', {text: name}, row);
    el('span', {class: 'n', text: T('{0}편', n.toLocaleString())}, row);
    // The one being looked at is ticked rather than chevroned: it does not lead anywhere new.
    el('span', {class: 'chev', html: here ? TICK : CHEVRON}, row);
    return row;
  };

  let scrollTarget = null;
  function paintTree() {
    treeHost.textContent = '';
    scrollTarget = null;
    const libHead = el('h3', {class: 'group'}, treeHost);
    el('span', {text: '라이브러리'}, libHead);
    if (scopeCount > 0) el('span', {class: 'n', text: T('필터 {0}개', scopeCount)}, libHead);
    const all = navRow(treeHost, '전체', state.items.length, 0, scopeCount === 0);
    all.addEventListener('click', () => {
      state.collection = ''; state.tag = ''; state.minRating = 0; state.bakedOnly = false; state.offlineOnly = false;
      localStorage.setItem(KEYS.bakedOnly, 'off');
      localStorage.setItem(KEYS.offlineOnly, 'off');
      paintBakedBtn();
      closeSheet('collections');
      showing();
    });
    if (!colQuery) {
      const quickCard = el('section', {class: 'card'}, treeHost);
      const wrap = el('div', {class: 'tags'}, quickCard);
      if (unfiledCount > 0 || state.collection === '__unfiled__') {
        const uChip = el('button', {
          class: `chip pick-chip${state.collection === '__unfiled__' ? ' on' : ''}`, type: 'button',
          'aria-pressed': String(state.collection === '__unfiled__')
        }, wrap);
        el('span', {class: 'chip-text', text: '미분류'}, uChip);
        el('span', {class: 'n', text: String(unfiledCount)}, uChip);
        uChip.addEventListener('click', () => {
          state.collection = state.collection === '__unfiled__' ? '' : '__unfiled__';
          closeSheet('collections');
          showing();
        });
      }
      if (cloudLinked()) {
        const chip = el('button', {
          class: `chip pick-chip${state.bakedOnly ? ' on' : ''}`, type: 'button',
          'aria-pressed': String(state.bakedOnly)
        }, wrap);
        el('span', {class: 'chip-text', text: '맥 음성'}, chip);
        if (bakedNames) el('span', {class: 'n', text: String(bakedCount())}, chip);
        chip.addEventListener('click', () => {
          toggleBakedOnly();
          closeSheet('collections');
        });
      }
      const liveOfflineCount = state.items.filter(isOfflinePaper).length;
      if (liveOfflineCount > 0 || state.offlineOnly) {
        const offChip = el('button', {
          class: `chip pick-chip${state.offlineOnly ? ' on' : ''}`, type: 'button',
          'aria-pressed': String(state.offlineOnly)
        }, wrap);
        el('span', {class: 'chip-text', text: '오프라인 PDF'}, offChip);
        el('span', {class: 'n', text: String(liveOfflineCount)}, offChip);
        offChip.addEventListener('click', () => {
          state.offlineOnly = !state.offlineOnly;
          localStorage.setItem(KEYS.offlineOnly, state.offlineOnly ? 'on' : 'off');
          closeSheet('collections');
          showing();
        });
      }
      for (const starsMin of [5, 4, 3]) {
        const label = starsMin === 5 ? '★5' : `★${starsMin}+`;
        const on = state.minRating === starsMin;
        const rChip = el('button', {
          class: `chip pick-chip${on ? ' on' : ''}`, type: 'button', 'aria-pressed': String(on)
        }, wrap);
        el('span', {class: 'chip-text', text: label}, rChip);
        rChip.addEventListener('click', () => {
          state.minRating = on ? 0 : starsMin;
          closeSheet('collections');
          showing();
        });
      }
    }

    let tags = colQuery
      ? allTags.filter(item => item.tag.toLowerCase().includes(colQuery)).slice(0, 60)
      : topTags.slice();
    if (!colQuery && state.tag && !tags.some(item => item.tag === state.tag)) {
      const foundTag = allTags.find(item => item.tag === state.tag);
      if (foundTag) tags.unshift(foundTag);
    }
    if (tags.length) {
      el('h3', {class: 'group', text: '태그'}, treeHost);
      const card = el('section', {class: 'card'}, treeHost);
      const wrap = el('div', {class: 'tags'}, card);
      for (const {tag, n} of tags) {
        const chip = el('button', {
          class: `chip pick-chip${state.tag === tag ? ' on' : ''}`, type: 'button',
          title: tag, 'aria-pressed': String(state.tag === tag)
        }, wrap);
        el('span', {class: 'chip-text', text: tag}, chip);
        el('span', {class: 'n', text: String(n)}, chip);
        chip.addEventListener('click', () => {
          state.tag = state.tag === tag ? '' : tag;
          closeSheet('collections');
          showing();
        });
      }
    }

    // Determine which collections match the search (and keep matching descendants' ancestors visible).
    const matchKeys = new Set();
    const matchAncestors = new Set();
    if (colQuery) {
      for (const c of state.collections) {
        if (clean(c.data.name).toLowerCase().includes(colQuery)) {
          matchKeys.add(c.key);
          for (let cur = c.data.parentCollection || ''; cur; ) {
            if (matchAncestors.has(cur)) break;
            matchAncestors.add(cur);
            cur = byKey.get(cur)?.data?.parentCollection || '';
          }
        }
      }
    }
    const visibleCols = colQuery ? (matchKeys.size > 0) : (state.collections.length > 0);
    if (visibleCols) el('h3', {class: 'group', text: '컬렉션'}, treeHost);
    const draw = (parent, depth) => {
      for (const c of (byParent.get(parent) || []).sort((a, b) => a.data.name.localeCompare(b.data.name, 'ko'))) {
        if (colQuery && !matchKeys.has(c.key) && !matchAncestors.has(c.key)) continue;
        const kids = (byParent.get(c.key) || []).filter(k => !colQuery || matchKeys.has(k.key) || matchAncestors.has(k.key));
        const hasKids = kids.length > 0;
        const here = state.collection === c.key;
        const expanded = colQuery ? true : (forceOpen.has(c.key) || (depth < 1 && !openSet.has(`!${c.key}`)) || openSet.has(c.key));
        let row;
        if (hasKids && !colQuery) {
          const branch = el('div', {class: 'col-branch'}, treeHost);
          row = navRow(branch, clean(c.data.name), counts.get(c.key) || 0, depth, here);
          const twist = el('button', {
            class: 'col-twist', type: 'button', 'aria-expanded': String(expanded),
            'data-col': c.key,
            'aria-label': `${clean(c.data.name)} ${expanded ? t('구역 접기') : t('구역 펼치기')}`, html: CHEVRON
          }, branch);
          twist.addEventListener('click', () => {
            if (expanded) { openSet.delete(c.key); if (depth < 1) openSet.add(`!${c.key}`); forceOpen.delete(c.key); }
            else { openSet.add(c.key); openSet.delete(`!${c.key}`); }
            saveOpenCols(openSet);
            paintTree();
            const rebuilt = treeHost.querySelector(`.col-twist[data-col="${c.key}"]`);
            if (rebuilt && typeof rebuilt.focus === 'function') try { rebuilt.focus(); } catch (_) {}
          });
        } else {
          row = navRow(treeHost, clean(c.data.name), counts.get(c.key) || 0, depth, here);
        }
        if (here) scrollTarget = row;
        row.addEventListener('click', () => { state.collection = c.key; closeSheet('collections'); showing(); });
        if (hasKids && expanded) draw(c.key, depth + 1);
      }
    };
    draw('', 0);
    if (colQuery && !tags.length && !matchKeys.size) {
      el('p', {class: 'empty', text: '일치하는 항목이 없습니다.'}, treeHost);
    }
  }
  paintTree();
  if (scrollTarget) requestAnimationFrame(() => { try { scrollTarget.scrollIntoView?.({block: 'center'}); } catch (_) {} });
}

/* ---------- start ---------- */
/* Everything the home-screen app cannot see for itself, put into the address so that adding the
   icon from here carries it: iOS gives that app its own storage, and deleting the icon empties
   it. The Dropbox connection travels the same way. */
let stopCarryCleanup = null;
let clearCarriedNow = null;
const CARRY_TTL_MS = 600000;
function carryKeys({onCleared = null} = {}) {
  /* iOS opens a home-screen icon at the manifest's start_url when there is one, which would
     throw away everything the address is carrying. Dropping the manifest leaves the old iOS
     way — apple-touch-icon and apple-mobile-web-app-capable — which uses the address as it is. */
  try { document.querySelector('link[rel="manifest"]')?.remove(); } catch (_) {}
  if (stopCarryCleanup) { stopCarryCleanup(); stopCarryCleanup = null; }
  const nonce = writeTokenFor().slice(0, 12);
  const dbExtra = dropbox.linked
    ? `&a=${encodeURIComponent(dropbox.appKey)}&d=${encodeURIComponent(localStorage.getItem('np.db.refresh') || '')}&b=${encodeURIComponent(dropbox.base)}`
    : '';
  let gdExtra = '';
  if (gdrive.clientId && (gdrive.linked || gdrive.hasRefresh || gdrive.expired)) {
    const parts = [
      `gc=${encodeURIComponent(gdrive.clientId)}`,
      `gb=${encodeURIComponent(gdrive.base)}`
    ];
    if (gdrive.clientSecret) parts.push(`gs=${encodeURIComponent(gdrive.clientSecret)}`);
    const gr = localStorage.getItem('np.gd.refresh') || '';
    if (gr) parts.push(`gr=${encodeURIComponent(gr)}`);
    if (gdrive.hint) parts.push(`gh=${encodeURIComponent(gdrive.hint)}`);
    gdExtra = '&' + parts.join('&');
  }
  const payload = `k=${encodeURIComponent(account.key)}&u=${encodeURIComponent(account.user)}&n=${nonce}${dbExtra}${gdExtra}`;
  try {
    history.replaceState(null, '', `${location.pathname}${location.search}#${payload}`);
    if (!String(location.hash || '').includes('k=')) location.hash = payload;
  } catch (_) { location.hash = payload; }
  // Avoid wiping on visibilitychange (briefly switching apps or locking screen mid-share strips #k= too early).
  // Wipe on explicit button press, pagehide, or after 10 minutes.
  let timer = null;
  const disarm = () => {
    if (timer) { clearTimeout(timer); timer = null; }
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') window.removeEventListener('pagehide', clearNow);
    if (clearCarriedNow === clearNow) clearCarriedNow = null;
  };
  const clearNow = () => {
    disarm();
    stopCarryCleanup = null;
    const had = String(location.hash || '').includes('k=');
    if (had) {
      try { history.replaceState(null, '', location.pathname + location.search); } catch (_) { location.hash = ''; }
      if (typeof onCleared === 'function') { try { onCleared(); } catch (_) {} }
    }
  };
  clearCarriedNow = clearNow;
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') window.addEventListener('pagehide', clearNow);
  timer = setTimeout(clearNow, CARRY_TTL_MS);
  if (timer && typeof timer.unref === 'function') timer.unref();
  stopCarryCleanup = disarm;
  return location.hash || `#${payload}`;
}

/* The card that offers to carry the key: only in Safari, only once the library is there. */
function offerPairing() {
  if (!$('pair') || standalone() || !account.ready || localStorage.getItem(KEYS.scope) === 'paired') return;
  const startCarry = () => {
    carryKeys({
      onCleared: () => {
        const card = $('pair');
        if (!card || card.hidden) return;
        showCard({
          html: '보안을 위해 주소에서 키를 지웠습니다. 아직 추가하지 않았다면 다시 눌러 주세요.',
          label: '키까지 함께 담기',
          run: startCarry,
          dismiss: '닫기'
        });
      }
    });
    localStorage.setItem(KEYS.scope, 'paired');
    showCard({
      html: '주소에 키를 담았습니다. 이제 아래 <b>공유 버튼 → 홈 화면에 추가</b>를 누르세요. 홈 화면 앱이 열릴 때 키가 자동으로 들어갑니다.',
      label: '', run: null, dismiss: '닫기'
    });
  };
  showCard({
    html: '홈 화면에 추가하면 키를 다시 넣어야 합니다. <b>키까지 함께 담기</b>를 누른 뒤 공유 → 홈 화면에 추가를 하세요.',
    label: '키까지 함께 담기',
    run: startCarry
  });
}

/* One pasted string: full JSON backup, carried #k= link, "number:key", or a bare API key. */
let pendingSetupBackup = null;
function takePasted(text) {
  const backup = parseAuthBackup(text);
  if (backup) {
    pendingSetupBackup = backup;
    $('setup-user').value = backup[KEYS.user] || '';
    $('setup-key').value = backup[KEYS.key] || '';
    return true;
  }
  pendingSetupBackup = null;
  const both = /^(\d{3,})\s*[:|,\s]\s*(\S{12,})$/.exec(clean(text));
  if (both) { $('setup-user').value = both[1]; $('setup-key').value = both[2]; return true; }
  const bare = clean(text);
  $('setup-key').value = bare;
  // Pre-fill user ID before form submit so iOS Passwords / iCloud Keychain sees both username & password.
  if (!$('setup-user').value && VALID_ZOTERO_KEY.test(bare)) {
    checkKeyAccess(bare).then(perm => {
      if (perm && perm.valid && perm.userID && !$('setup-user').value && clean($('setup-key').value) === bare) {
        $('setup-user').value = perm.userID;
      }
    }).catch(() => {});
  }
  return false;
}

/* Pure keyboard shortcut router for iPad Magic Keyboard & Mac Safari (including Korean IME via event.code). */
export function routeShortcut(event, {top = '', inInput = false, paperMode = 'read', inkOn = false, splitDetail = false, canSplit = splitDetail, readingAudio = false} = {}) {
  const key = String((event && event.key) || '');
  const code = String((event && event.code) || '');
  if (!key && !code) return '';
  const isLetter = ch => key.toLowerCase() === ch || code === `Key${ch.toUpperCase()}`;
  const mod = !!(event.metaKey || event.ctrlKey);
  const inLibrary = !top || top === 'main' || (top === 'detail' && splitDetail);
  if (key === 'Escape') return 'escape';
  if (mod && !event.altKey) {
    if (isLetter('f') && top === 'paper') return 'find';
    if (isLetter('k') && inLibrary) return 'search';
    if (isLetter('z') && event.shiftKey && !inInput && top === 'paper' && inkOn) return 'redo-ink';
    if (isLetter('z') && !event.shiftKey && !inInput && top === 'paper' && inkOn) return 'undo-ink';
    if (top === 'paper' && (key === '+' || key === '=')) return 'zoom-in';
    if (top === 'paper' && (key === '-' || key === '_')) return 'zoom-out';
    if (top === 'paper' && key === '0') return 'zoom-reset';
    return '';
  }
  if (inInput || event.altKey) return '';
  if (key === '?') return 'shortcuts';
  if (readingAudio && (top === 'listen' || top === 'paper')) {
    if (key === ' ' || key === 'Spacebar') return 'play-toggle';
    if (event.shiftKey && key === 'ArrowLeft') return 'skip-back15';
    if (event.shiftKey && key === 'ArrowRight') return 'skip-fwd15';
    if (key === 'ArrowLeft') return 'audio-prev';
    if (key === 'ArrowRight') return 'audio-next';
    if (key === '[') return 'rate-down';
    if (key === ']') return 'rate-up';
  }
  if (top === 'paper') {
    if (key === 'PageDown' || (!readingAudio && (key === ' ' || key === 'Spacebar') && !event.shiftKey)) return 'scroll-down';
    if (key === 'PageUp' || (!readingAudio && (key === ' ' || key === 'Spacebar') && event.shiftKey)) return 'scroll-up';
    if (!readingAudio && key === 'ArrowRight') return 'page-next';
    if (!readingAudio && key === 'ArrowLeft') return 'page-prev';
    if (key === '+' || key === '=') return 'zoom-in';
    if (key === '-' || key === '_') return 'zoom-out';
    if (key === '0') return 'zoom-reset';
    if (isLetter('t')) return 'toggle-tr';
    if (isLetter('g')) return 'toggle-guide';
    if (isLetter('m')) return 'toggle-mode';
    if (isLetter('b')) return 'toggle-bookmark';
    if (isLetter('h')) return 'mark-highlight';
    if (isLetter('u')) return 'mark-underline';
    if (isLetter('p') && paperMode === 'pdf') return 'toggle-ink';
    return '';
  }
  if (inLibrary) {
    if (key === '/' || isLetter('f')) return 'search';
    if (canSplit && (key === 'ArrowDown' || isLetter('j'))) return 'list-next';
    if (canSplit && (key === 'ArrowUp' || isLetter('k'))) return 'list-prev';
    if (isLetter('r')) return 'sync';
    if (key === 'Enter') return 'list-enter';
  }
  return '';
}

function stepLibrarySelection(delta) {
  const rows = render.rows || [];
  if (!rows.length) return;
  const idx = activeDetailKey ? rows.findIndex(r => r.key === activeDetailKey) : -1;
  const nextIdx = idx < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, idx + delta));
  const picked = rows[nextIdx];
  if (!picked) return;
  while (state.shown <= nextIdx && state.shown < rows.length) {
    const before = state.shown;
    drawMore();
    if (state.shown === before) break;
  }
  openDetail(picked.key);
  const rowEl = $('list') && $('list').querySelector(`.row[data-key="${picked.key}"]`);
  if (rowEl && typeof rowEl.scrollIntoView === 'function') {
    try { rowEl.scrollIntoView({block: 'nearest'}); } catch (_) {}
  }
}

function wire() {
  $('btn-picked').addEventListener('click', () => setPicking(false));
  if ($('pick-col')) $('pick-col').addEventListener('click', pickColMenu);
  if ($('pick-tag')) $('pick-tag').addEventListener('click', pickTagMenu);
  if ($('pick-cite')) $('pick-cite').addEventListener('click', copyPickedCitations);
  $('pick-mark').addEventListener('click', pickMarkMenu);
  $('pick-rate').addEventListener('click', pickRateMenu);
  $('pick-all').addEventListener('click', () => {
    if (batchApplying) return;
    const rows = render.rows || [];
    const allVisiblePicked = rows.length > 0 && rows.every(r => state.picked.has(r.key));
    const n = state.picked.size;
    if (allVisiblePicked) {
      state.picked = new Set();
    } else if (rows.length > PICK_CAP && n < PICK_CAP) {
      state.picked = new Set(rows.slice(0, PICK_CAP).map(item => item.key));
      toast(T('먼저 {0}편을 선택했습니다. 한 번 더 누르면 전체 선택', PICK_CAP));
    } else {
      state.picked = new Set(rows.map(item => item.key));
    }
    render({keep: true});
    paintPicked();
  });
  const bakedBtn = $('btn-baked');
  if (bakedBtn) bakedBtn.addEventListener('click', toggleBakedOnly);
  const topBtn = $('btn-top');
  if (topBtn) {
    for (const type of ['pointerdown', 'mousedown']) {
      topBtn.addEventListener(type, event => event.preventDefault());
    }
    topBtn.addEventListener('click', () => {
      const list = $('list');
      if (typeof list.scrollTo === 'function') list.scrollTo({top: 0, behavior: 'smooth'});
      else list.scrollTop = 0;
    });
  }
  $('list').addEventListener('scroll', paintTopBtn, {passive: true});
  steadyKeyboard();
  wireRail();
  wireRows($('list'));
  for (const id of SHEET_IDS) dragBack(id);
  const paste = $('setup-paste');
  if (paste) paste.addEventListener('click', async () => {
    try {
      const text = clean(await navigator.clipboard.readText());
      if (text) { takePasted(text); toast('붙여넣었습니다'); }
      else toast('클립보드가 비어 있습니다');
    } catch (_) { toast('길게 눌러 붙여넣기를 쓰세요'); }
  });
  // 설정's 키 복사 puts the number and the key in one string, so one paste fills both boxes.
  $('setup-key').addEventListener('paste', () => setTimeout(() => takePasted($('setup-key').value), 0));
  const restoreBtn = $('setup-restore'), restoreFile = $('setup-file');
  if (restoreBtn && restoreFile) {
    restoreBtn.addEventListener('click', () => { restoreFile.value = ''; restoreFile.click(); });
    restoreFile.addEventListener('change', async () => {
      const file = restoreFile.files && restoreFile.files[0];
      if (!file) return;
      try {
        const raw = await file.text();
        const backup = parseAuthBackup(raw);
        if (!backup) { toast('올바른 Zotero Link 백업 파일이 아닙니다'); return; }
        pendingSetupBackup = backup;
        $('setup-user').value = backup[KEYS.user] || '';
        $('setup-key').value = backup[KEYS.key] || '';
        toast('백업을 불러왔습니다. 연결을 확인하는 중…');
        $('setup-go').click();
      } catch (_) { toast('백업 파일을 읽지 못했습니다'); }
    });
  }
  let typing = null;
  $('q').addEventListener('input', event => {
    state.q = event.target.value;
    clearTimeout(typing);
    drawRecent();
    // A fast typist would otherwise filter the whole library between every two letters.
    typing = setTimeout(showing, 80);
  });
  $('q').addEventListener('search', () => { state.q = $('q').value; render(); });
  /* The box, open: what was searched for before, and the way out of searching altogether. */
  $('q').addEventListener('focus', () => { $('q-cancel').hidden = false; drawRecent(); });
  $('q').addEventListener('blur', () => {
    remember(state.q);
    setTimeout(() => {
      if (document.activeElement === $('q')) return;
      $('q-cancel').hidden = !clean(state.q);
      drawRecent();
    }, 180);
  });
  // A tap inside the panel must not take the keyboard away before the tap lands.
  for (const type of ['pointerdown', 'mousedown']) {
    $('recent').addEventListener(type, event => { if (event.target !== $('q')) event.preventDefault(); });
  }
  $('q-cancel').addEventListener('click', () => {
    remember(state.q);
    $('q').value = ''; state.q = '';
    $('q-cancel').hidden = true;
    $('q').blur();
    drawRecent();
    showing();
  });
  $('btn-sync').addEventListener('click', () => sync());
  $('btn-collections').addEventListener('click', openCollections);
  $('back').addEventListener('click', () => closeSheet('detail'));
  if ($('detail-prev')) $('detail-prev').addEventListener('click', () => stepLibrarySelection(-1));
  if ($('detail-next')) $('detail-next').addEventListener('click', () => stepLibrarySelection(1));
  const detailShare = $('detail-share');
  if (detailShare) detailShare.addEventListener('click', () => {
    const key = $('detail-body')?.dataset?.key || '';
    const live = liveItem(key);
    if (live) shareItem(live);
  });
  $('listen-back').addEventListener('click', () => closeSheet('listen'));
  $('listen-body').addEventListener('scroll', pageMoved, {passive: true});
  $('listen-here').addEventListener('click', () => {
    const node = listen.nodes[listen.index];
    if (!node) return;
    listen.scrolledAt = 0;                 // the reader asked to follow again
    centerOn(node);
    listen.away = false; $('listen-here').hidden = true;
  });
  $('listen-rows').addEventListener('scroll', markRows, {passive: true});
  if (typeof ResizeObserver === 'function') {
    const sizes = new ResizeObserver(() => { if (!$('listen-bar').hidden) barMoved(); });
    for (const part of ['listen-bar', 'listen-rows', 'listen-extra']) sizes.observe($(part));
  }
  /* Held on a sentence: the two things worth doing with one that are not starting the voice
     there, which is what a tap already does. */
  const heldSentence = holdWithin($('listen-body'),
    event => (event.target && event.target.closest ? event.target.closest('.sent') : null),
    node => {
      const at = Number(node.getAttribute('data-at')) || 0;
      const unit = (listen.list || [])[at] || {};
      floatMenu(node, [
        {label: '문장 복사', icon: ICON.cite, run: async () => {
          try { await navigator.clipboard.writeText(clean(unit.text || node.textContent)); toast('복사했습니다'); }
          catch (_) { toast('복사하지 못했습니다'); }
        }},
        {label: '메모에 저장', icon: ICON.pick, run: () => saveSentenceNote(unit)},
        {label: '여기서부터 듣기', icon: ICON.listen, run: () => { if (listen.player) listen.player.play(at); }},
        ...(unit.page ? [{label: T('{0}쪽 보기', unit.page), icon: ICON.pdf, run: () => {
          if (listen.item) openPaper(liveItem(listen.item.key) || listen.item, {at: unit.page});
        }}] : [])
      ], {lift: null});
    });
  const saveSentBtn = $('listen-save-sent');
  if (saveSentBtn) saveSentBtn.addEventListener('click', () => {
    const unit = (listen.player && listen.player.state().unit) || (listen.list || [])[listen.index] || null;
    saveSentenceNote(unit);
  });
  const back15 = $('listen-back15'), fwd15 = $('listen-fwd15');
  if (back15) back15.addEventListener('click', () => { if (listen.player) skipBy(-15); });
  if (fwd15) fwd15.addEventListener('click', () => { if (listen.player) skipBy(15); });
  $('listen-body').addEventListener('click', event => {
    if (!listen.player) return;
    if (heldSentence()) return;        // the tap that ended the hold is not a tap on the sentence
    // Driving, the whole page is the pause button: nobody aims at a sentence at seventy.
    if (driving()) {
      // Whatever stands on it is a button of its own: the way back to the voice is not a press on the voice as well.
      const button = event.target?.closest?.('button');
      if (listen.chaining || (button && !button.matches('.sent, .sec'))) return;
      const willPlay = !nowPlaying();
      playOrPause();
      flashDrive(willPlay);
      return;
    }
    const secNode = event.target && event.target.closest && event.target.closest('.sec');
    if (secNode) {
      jumpListenTo(Number(secNode.getAttribute('data-at')) || 0);
      return;
    }
    const node = event.target && event.target.closest && event.target.closest('.sent');
    if (!node) return;
    listen.player.play(Number(node.getAttribute('data-at')) || 0);
  });
  $('listen-play').addEventListener('click', playOrPause);
  const heldPrev = holdWithin($('listen-prev'), () => $('listen-prev'), () => skipSection(-1));
  const heldNext = holdWithin($('listen-next'), () => $('listen-next'), () => skipSection(1));
  $('listen-prev').addEventListener('click', () => {
    if (!listen.player || heldPrev()) return;
    if (driving()) skipBy(-15); else listen.player.prev();
  });
  $('listen-next').addEventListener('click', () => {
    if (!listen.player || heldNext()) return;
    if (driving()) skipBy(15); else listen.player.next();
  });
  const skipPaperBtn = $('listen-skip-paper');
  if (skipPaperBtn) skipPaperBtn.addEventListener('click', () => { skipToNextPaper(); });
  const seekEl = $('listen-seek');
  const finishScrub = ({commit = false} = {}) => {
    if (!listen.scrubbing && !commit) return;
    listen.scrubbing = false;
    if (commit && listen.player) {
      listen.player.seek(Number(seekEl.value) || 0);
    } else if (listen.player) {
      paintReading(listen.player.state());
    }
  };
  seekEl.addEventListener('input', event => {
    if (!listen.player || !listen.list.length) return;
    listen.scrubbing = true;
    const i = Math.max(0, Math.min(listen.list.length - 1, Math.round(Number(event.target.value) || 0)));
    const u = listen.list[i];
    $('listen-where').textContent = `${i + 1} / ${listen.list.length}${u && u.page ? ` · ${T('{0}쪽', u.page)}` : ''}`;
    $('listen-left').textContent = (u && u.section) || '';
    const node = listen.nodes[i];
    if (node) centerOn(node, {soft: false});
  });
  seekEl.addEventListener('change', () => finishScrub({commit: true}));
  seekEl.addEventListener('pointercancel', () => finishScrub({commit: false}));
  seekEl.addEventListener('blur', () => finishScrub({commit: false}));
  $('listen-section').addEventListener('change', event => {
    if (!listen.player) return;
    const at = Number(event.target.value) || 0;
    const playing = listen.player.state().status === 'playing';
    if (playing) listen.player.play(at); else listen.player.seek(at);
  });
  $('listen-sleep').addEventListener('change', event => setSleep(event.target.value));
  $('listen-voice').addEventListener('click', openVoiceMenu);
  $('listen-drive').addEventListener('click', () => setDriving(!driving()));
  for (const type of ['input', 'change']) {
    $('listen-vol').addEventListener(type, event => setVolume((Number(event.target.value) || 0) / 100));
  }
  // The screen going away saves the exact place first, then stops the voice rather than leaving it talking to nobody.
  addEventListener('pagehide', () => { if (paper.scrollSaveTimer) keepPlace(); saveListenPlace(); if (listen.player) listen.player.stop(); });
  $('collections-back').addEventListener('click', () => closeSheet('collections'));
  $('btn-settings').addEventListener('click', () => openSettings());
  $('btn-settings-main').addEventListener('click', () => openSettings());
  $('settings-back').addEventListener('click', () => closeSheet('settings'));
  const scModal = $('shortcuts-modal'), scClose = $('shortcuts-close');
  if (scClose) scClose.addEventListener('click', closeShortcutsModal);
  if (scModal) scModal.addEventListener('click', event => { if (event.target === scModal) closeShortcutsModal(); });
  const wireScrollTop = (trigger, host) => {
    if (!trigger || !host) return;
    trigger.addEventListener('click', () => {
      if (typeof host.scrollTo === 'function') host.scrollTo({top: 0, behavior: 'smooth'});
      else host.scrollTop = 0;
    });
  };
  wireScrollTop($('detail-title'), $('detail-body'));
  wireScrollTop($('listen-title'), $('listen-body'));
  wireScrollTop($('settings')?.querySelector('.detail-title'), $('settings-body'));
  wireScrollTop($('collections')?.querySelector('.detail-title'), $('collections-body'));
  addEventListener('popstate', onPopState);
  /* A keyboard, for the iPad with one attached and for Safari on a Mac: the keys the phone's own
     apps answer to. Nothing fires while something is being typed into (except Escape & Cmd shortcuts). */
  addEventListener('keydown', event => {
    const split = isMasterDetail();
    const top = sheets.length ? sheets[sheets.length - 1].id : 'main';
    // Keep Tab cycling inside the topmost modal overlay (skipping split Master-Detail so #main <-> #detail stays natural).
    const scOpen = !!($('shortcuts-modal') && !$('shortcuts-modal').hidden);
    if (event.key === 'Tab' && (scOpen || !$('paper-lb').hidden || (sheets.length && !(split && top === 'detail')))) {
      const topNode = scOpen ? $('shortcuts-modal') : !$('paper-lb').hidden ? $('paper-lb') : $(sheets[sheets.length - 1].id);
      if (topNode && !topNode.hidden) {
        const focusable = [...topNode.querySelectorAll('button:not([disabled]):not([hidden]), a[href], input:not([disabled]):not([hidden]), select:not([disabled]), textarea:not([disabled])')]
          .filter(elNode => !elNode.closest('[hidden]'));
        if (focusable.length) {
          const first = focusable[0], last = focusable[focusable.length - 1];
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); return; }
          if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); return; }
        }
      }
    }
    const into = document.activeElement;
    const hiddenFocus = !!(into && typeof into.closest === 'function' && into.closest('[hidden]'));
    const typing = !!(into && !hiddenFocus && (into.tagName === 'INPUT' || into.tagName === 'TEXTAREA' || into.tagName === 'SELECT' || into.isContentEditable));
    if (event.key === 'Escape') {
      if (scOpen) { closeShortcutsModal(); return; }
      if (!$('paper-lb').hidden) { closeLightbox(); return; }
      if (!$('paper-cite').hidden) { $('paper-cite').hidden = true; paper.activeCiteKey = ''; return; }
      if (!$('paper-menu').hidden) { showMenu(false); return; }
      if (paper.inkOn) { setPaperInk(false); return; }
      if (!$('paper-mark').hidden) { hideMarkBar({keep: false}); return; }
      if (!$('paper-pin').hidden) { closePinnedFigures(); return; }
      if (paper.trOpen) { closePaperTranslation(); return; }
      if (!$('paper-nav').hidden) { togglePaperNav(false); return; }
      if (!$('paper-finder').hidden || !$('paper-jump').hidden) {
        closeFinder(); $('paper-jump').hidden = true; return;
      }
      if (floating) { closeFloat(); return; }
      if (typing && into.blur) { into.blur(); return; }
      if (sheets.length) { closeSheet(sheets[sheets.length - 1].id); return; }
      if (state.picking) setPicking(false);
      return;
    }
    if (!$('paper-lb').hidden) {
      if (typing || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === 'ArrowLeft' || event.key === '[') {
        event.preventDefault();
        const next = stepTo((paper.guide && paper.guide.figures) || [], paper.lbFig, -1);
        if (next) setLightboxFigure(next);
        return;
      }
      if (event.key === 'ArrowRight' || event.key === ']') {
        event.preventDefault();
        const next = stepTo((paper.guide && paper.guide.figures) || [], paper.lbFig, 1);
        if (next) setLightboxFigure(next);
        return;
      }
      if (event.key === '+' || event.key === '=') {
        event.preventDefault();
        paper.lbZoom = Math.min(3.5, Math.round((paper.lbZoom + 0.5) * 10) / 10);
        renderLightbox();
        return;
      }
      if (event.key === '-' || event.key === '_') {
        event.preventDefault();
        paper.lbZoom = Math.max(1, Math.round((paper.lbZoom - 0.5) * 10) / 10);
        renderLightbox();
        return;
      }
      if (event.key === '0') {
        event.preventDefault();
        paper.lbZoom = 1;
        renderLightbox();
        return;
      }
      if (event.key === 'p' || event.key === 'P' || event.code === 'KeyP') {
        event.preventDefault();
        const fig = paper.lbFig;
        closeLightbox();
        if (fig) pinFigure(fig);
        return;
      }
      if (/^[1-9]$/.test(event.key)) {
        const list = (paper.guide && paper.guide.figures) || [];
        const target = list[Number(event.key) - 1];
        if (target) {
          event.preventDefault();
          paper.lbFig = target; paper.lbZoom = 1; renderLightbox(); syncActiveFigureUI();
        }
        return;
      }
      return;
    }
    const audioPlaying = !!(listen.player && typeof listen.player.state === 'function' && listen.player.state().status === 'playing');
    const readingAudio = !!(listen.player && (top === 'listen' || (top === 'paper' && audioPlaying)));
    const canSplit = split || (window.innerWidth || 0) >= MASTER_DETAIL_MIN;
    const action = routeShortcut(event, {
      top, inInput: typing, paperMode: paper.viewMode, inkOn: paper.inkOn, splitDetail: split, canSplit, readingAudio
    });
    if (!action) return;
    if (action === 'list-enter') {
      if (state.picking) { event.preventDefault(); setPicking(false); }
      return;
    }
    if (action === 'mark-highlight' || action === 'mark-underline') {
      const hasSel = (paper.viewMode === 'pdf' && paper.viewer && paper.viewer.selection()) || paper.picked || readArticleSelection();
      if (!hasSel) return;
      event.preventDefault();
      makeMark(action === 'mark-highlight' ? 'highlight' : 'underline');
      return;
    }
    event.preventDefault();
    if (action === 'shortcuts') {
      if ($('shortcuts-modal') && !$('shortcuts-modal').hidden) closeShortcutsModal();
      else openShortcutsModal();
      return;
    }
    if (action === 'search') {
      const q = $('q');
      if (q) { q.focus(); if (typeof q.select === 'function') q.select(); }
      return;
    }
    if (action === 'find') {
      const box = $('paper-finder');
      if (box && box.hidden) {
        box.hidden = false;
        $('paper-jump').hidden = true;
        findInPaper($('paper-q').value);
      }
      const pq = $('paper-q');
      if (pq) { pq.focus(); if (typeof pq.select === 'function') pq.select(); }
      return;
    }
    if (action === 'undo-ink') { undoLastInk(); return; }
    if (action === 'redo-ink') { redoLastInk(); return; }
    if (action === 'toggle-guide') { togglePaperNav(); return; }
    if (action === 'toggle-bookmark') { toggleBookmark(); return; }
    if (action === 'toggle-mode') {
      applyPaperViewMode(paper.viewMode === 'read' ? 'pdf' : 'read', {save: true, syncPage: true});
      return;
    }
    if (action === 'toggle-tr') {
      if (paper.trOpen) closePaperTranslation();
      else openPaperTranslation();
      return;
    }
    if (action === 'toggle-ink') { setPaperInk(!paper.inkOn); return; }
    if (action === 'play-toggle' && listen.player) {
      if (havingAgain()) playOrPause();
      else if (nowPlaying()) listen.player.pause(); else listen.player.play();
      return;
    }
    if (action === 'skip-back15' && listen.player) { skipBy(-15); return; }
    if (action === 'skip-fwd15' && listen.player) { skipBy(15); return; }
    if (action === 'rate-down' && listen.player) { stepListenRate(-1); return; }
    if (action === 'rate-up' && listen.player) { stepListenRate(1); return; }
    if (action === 'audio-prev' && listen.player) { listen.player.prev(); return; }
    if (action === 'audio-next' && listen.player) { listen.player.next(); return; }
    if (action === 'scroll-down' || action === 'scroll-up') {
      const scroller = paper.viewMode === 'pdf' ? $('paper-view') : $('paper-article');
      if (scroller) {
        const step = Math.max(120, Math.round((scroller.clientHeight || 500) * 0.9)) * (action === 'scroll-down' ? 1 : -1);
        if (typeof scroller.scrollBy === 'function') scroller.scrollBy({top: step, behavior: 'smooth'});
        else scroller.scrollTop = (scroller.scrollTop || 0) + step;
      }
      return;
    }
    if (action === 'page-next' || action === 'page-prev') {
      const delta = action === 'page-next' ? 1 : -1;
      const total = paper.pages || (paper.article && paper.article.meta && paper.article.meta.pages) || 0;
      const cur = paper.viewMode === 'pdf' && paper.viewer ? paper.viewer.page() : (paper.articlePage || 1);
      const next = Math.max(1, total ? Math.min(total, cur + delta) : cur + delta);
      if (next !== cur) gotoPaperPage(next, {preferPdf: paper.viewMode === 'pdf'});
      return;
    }
    if (action === 'zoom-in') {
      if (paper.viewMode === 'pdf' && paper.viewer) paper.viewer.zoomBy(1);
      else stepArticleFont(1);
      return;
    }
    if (action === 'zoom-out') {
      if (paper.viewMode === 'pdf' && paper.viewer) paper.viewer.zoomBy(-1);
      else stepArticleFont(-1);
      return;
    }
    if (action === 'zoom-reset') {
      if (paper.viewMode === 'pdf' && paper.viewer) paper.viewer.setZoom(1);
      else { setReadSize('1'); updateArticleFontButtons(); }
      return;
    }
    if (action === 'list-next') { stepLibrarySelection(1); return; }
    if (action === 'list-prev') { stepLibrarySelection(-1); return; }
    if (action === 'sync') { sync(); }
  });
  pullToRefresh($('list'), () => sync());
  followScroll($('list'), $('main').querySelector('.top'));
  // Scrolling the library puts the keyboard away, as every other list on the phone does.
  $('list').addEventListener('touchmove', () => {
    const box = $('q');
    if (box && document.activeElement === box) box.blur();
  }, {passive: true});
  // The search key on the keyboard means "that is the whole word": the keyboard goes away; on wide iPad split view, open the first match.
  $('q').addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      clearTimeout(typing);
      $('q').blur();
      showing();
      if ((window.innerWidth || 0) >= MASTER_DETAIL_MIN && (render.rows || []).length) {
        openDetail(render.rows[0].key);
      }
    }
  });
  $('q-clear').addEventListener('click', () => {
    remember(state.q);
    $('q').value = ''; state.q = '';
    showing();
    $('q').focus();
    drawRecent();
  });
  // Going away saves the exact mark & timestamp; coming back picks up where we left off.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      listen.scrubbing = false;
      if (paper.scrollSaveTimer) keepPlace();
      saveListenPlace();
      resetSettingsConfirms();
    } else {
      cameBack();
      restState();
      signalBack();
      askAgain();
      askForNews();
    }
  });
  for (const type of ['pointerdown', 'touchstart', 'wheel', 'keydown', 'click']) {
    addEventListener(type, () => { appCopy.untouched = false; }, {capture: true, passive: true});
  }
  addEventListener('pageshow', () => { listen.scrubbing = false; restState(); });
  // Whatever was changed with no signal goes out the moment there is some.
  addEventListener('online', () => { restState(); if (!flushWrites.busy) flushWrites({quiet: false}); signalBack({cut: true}); askAgain(); });
  addEventListener('offline', restState);
  const heldQueue = holdWithin($('held'), () => $('held'), () => openQueueInspector($('held')));
  $('held').addEventListener('click', async () => {
    if (heldQueue() || flushWrites.busy) return;
    const rows = await leftHere();
    // With nothing left that can be sent, what a tap is for is seeing what could not be.
    if (rows.length && rows.every(row => row.refused || row.kind === 'pick')) openQueueInspector($('held'));
    else flushWrites({quiet: false});
  });
  // The PDF opens on top of the transcript, so going back lands on the transcript again.
  $('listen-pdf').addEventListener('click', () => {
    if (!listen.item) return;
    const unit = listen.player ? listen.player.state().unit : null;
    openPaper(listen.item, {at: unit && unit.page ? unit.page : 0});
  });
  $('paper-back').addEventListener('click', () => closeSheet('paper'));
  const heldBareBack = holdWithin($('paper-bare-back'), () => $('paper-bare-back'), () => {
    $('paper').classList.remove('bare');
    showPageNow(false);
  });
  $('paper-bare-back').addEventListener('click', () => {
    if (heldBareBack()) return;
    closeSheet('paper');
  });
  // Capture-phase dismissal for citation popover anywhere on #paper outside #paper-cite & inline citation links.
  $('paper').addEventListener('pointerdown', event => {
    const pop = $('paper-cite');
    if (!pop || pop.hidden) return;
    const target = event.target;
    if (target && typeof target.closest === 'function') {
      if (target.closest('#paper-cite') || target.closest('.art-cite, .art-sup')) return;
    }
    pop.hidden = true;
    paper.activeCiteKey = '';
  }, true);
  $('paper-cite-body').addEventListener('scroll', syncCiteMore, {passive: true});
  /* The line over a paper and the one over its translation are longer than a narrow phone is wide, and say so where they
     go on beyond the edge. What is on them comes and goes with the paper, the language and the way it is read. */
  const goesOn = (line, say) => {
    const look = () => say(line.scrollLeft + line.clientWidth < line.scrollWidth - 6);
    line.addEventListener('scroll', look, {passive: true});
    if (typeof ResizeObserver !== 'function') return;
    const sizes = new ResizeObserver(look);
    for (const part of [line, ...line.children]) sizes.observe(part);
  };
  goesOn($('paper-sub'), more => $('paper-sub').classList.toggle('sub-goes-on', more));
  goesOn($('paper-tr-head'), more => $('paper-tr-head').classList.toggle('head-goes-on', more));
  $('paper-back-jump').addEventListener('click', restoreJumpOrigin);
  $('paper-title').addEventListener('click', () => {
    if (paper.viewMode === 'read' && !$('paper-article').hidden) {
      const host = $('paper-article');
      if ((host.scrollTop || 0) > 120) rememberJumpOrigin();
      if (typeof host.scrollTo === 'function') host.scrollTo({top: 0, behavior: 'smooth'});
      else host.scrollTop = 0;
    } else if (paper.viewer) {
      if (paper.viewer.page() > 1) rememberJumpOrigin();
      paper.viewer.goto(1);
    }
  });
  $('paper-bar-fold').addEventListener('click', () => {
    const compact = $('paper-bar').classList.toggle('compact');
    localStorage.setItem(KEYS.barFold, compact ? 'on' : 'off');
    $('paper-bar-fold').setAttribute('aria-expanded', String(!compact));
  });
  $('paper-in').addEventListener('click', () => { if (paper.viewer) paper.viewer.zoomBy(1); });
  $('paper-out').addEventListener('click', () => { if (paper.viewer) paper.viewer.zoomBy(-1); });
  if ($('paper-zoom-fit')) $('paper-zoom-fit').addEventListener('click', () => {
    if (paper.viewer) paper.viewer.setZoom(1);
    showMenu(false);
  });
  if ($('paper-font')) $('paper-font').addEventListener('click', () => {
    const next = readFont() === 'serif' ? 'sans' : 'serif';
    localStorage.setItem(KEYS.readFont, next);
    applyPaperPrefs();
  });
  if ($('paper-lead')) $('paper-lead').addEventListener('click', () => {
    const cur = readLead()[0];
    const idx = READ_LEADS.findIndex(([id]) => id === cur);
    const next = READ_LEADS[(idx + 1) % READ_LEADS.length];
    localStorage.setItem(KEYS.readLead, next[0]);
    applyPaperPrefs();
  });
  if ($('paper-crop')) $('paper-crop').addEventListener('click', () => {
    const next = !pdfCropOn();
    localStorage.setItem(KEYS.pdfCrop, next ? 'on' : 'off');
    applyPaperPrefs();
    if (paper.viewer) paper.viewer.resize();
    showMenu(false);
  });
  if ($('paper-linenums')) $('paper-linenums').addEventListener('click', () => {
    const hide = !lineNumsHidden();
    localStorage.setItem(KEYS.pdfLineNums, hide ? 'hide' : 'show');
    applyPaperPrefs();
    // Figure thumbnails, the pinned figure and the lightbox are drawn again without (or with) them.
    if (!$('paper-nav').hidden) renderPaperNav();
    if (paper.activePin && !$('paper-pin').hidden) renderPinnedFigure();
    if (hide) toast('줄번호를 숨겼습니다');
    else toast('줄번호를 다시 보입니다');
    showMenu(false);
  });
  if ($('paper-done')) $('paper-done').addEventListener('click', async () => {
    const doneBtn = $('paper-done');
    if (!paper.item || doneBtn.disabled) return;
    const pKey = paper.item.key;
    const live = liveItem(pKey) || paper.item;
    const was = statusOf(live);
    const next = was === 'done' ? (paper.prevStatus && paper.prevStatus !== 'done' ? paper.prevStatus : '') : 'done';
    if (was !== 'done') paper.prevStatus = was;
    doneBtn.disabled = true;
    try {
      const res = await setStatus(live, next);
      if (paper.item && paper.item.key === pKey) {
        paintPaperMenuStatus();
        if (next === 'done' && $('paper-finish')) $('paper-finish').hidden = true;
        showMenu(false);
      }
      render({keep: true});
      syncDetailIfOpen(pKey);
      if (!res || !res.held) toast(next === 'done' ? t('완료로 표시했습니다') : t('완료 표시를 지웠습니다'));
    } catch (err) { toast(err.message); }
    finally { doneBtn.disabled = false; }
  });
  if ($('paper-bookmark')) $('paper-bookmark').addEventListener('click', toggleBookmark);
  if ($('paper-finish-done')) $('paper-finish-done').addEventListener('click', async () => {
    const btn = $('paper-finish-done');
    if (!paper.item || btn.disabled) return;
    const pKey = paper.item.key;
    const live = liveItem(pKey) || paper.item;
    btn.disabled = true;
    try {
      const res = await setStatus(live, 'done');
      if (paper.item && paper.item.key === pKey) {
        paper.finishDismissed = true;
        if ($('paper-finish')) $('paper-finish').hidden = true;
      }
      render({keep: true});
      syncDetailIfOpen(pKey);
      if (!res || !res.held) toast('완료로 표시했습니다');
    } catch (err) { toast(err.message); }
    finally { btn.disabled = false; }
  });
  if ($('paper-finish-close')) $('paper-finish-close').addEventListener('click', () => {
    paper.finishDismissed = true;
    if ($('paper-finish')) $('paper-finish').hidden = true;
  });
  // A long paper is walked with the slider, direct page number, or bookmarks.
  $('paper-count').addEventListener('click', () => {
    const jump = $('paper-jump');
    jump.hidden = !jump.hidden || !paper.pages;
    if (!jump.hidden) { closeFinder(); paintBookmarkUI(); }
  });
  $('paper-slider').addEventListener('input', event => {
    const n = Number(event.target.value) || 1;
    $('paper-jump-at').textContent = `${n} / ${paper.pages}`;
    if ($('paper-jump-num')) $('paper-jump-num').value = String(n);
    gotoPaperPage(n);
  });
  if ($('paper-jump-num')) {
    const commitJumpNum = () => {
      const raw = Math.round(Number($('paper-jump-num').value) || 0);
      if (!(raw >= 1)) { $('paper-jump-num').value = String(currentPaperPage()); return; }
      const clamped = paper.pages ? Math.min(paper.pages, raw) : raw;
      $('paper-jump-num').value = String(clamped);
      gotoPaperPage(clamped, {preferPdf: paper.viewMode === 'pdf'});
    };
    $('paper-jump-num').addEventListener('change', commitJumpNum);
    $('paper-jump-num').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); commitJumpNum(); $('paper-jump-num').blur(); } });
  }
  $('paper-night').addEventListener('click', () => {
    const on = !nightOn();
    localStorage.setItem(NIGHT, on ? 'on' : 'off');
    $('paper-view').classList.toggle('night', on);
    $('paper-article').classList.toggle('night', on);
    $('paper-tr-pane').classList.toggle('night', on);
    if (on) {
      $('paper-article').classList.remove('sepia');
      $('paper-tr-pane').classList.remove('sepia');
      $('paper-sepia').setAttribute('aria-pressed', 'false');
    } else {
      const sep = sepiaOn();
      $('paper-article').classList.toggle('sepia', sep);
      $('paper-tr-pane').classList.toggle('sepia', sep);
      $('paper-sepia').setAttribute('aria-pressed', String(sep));
    }
    $('paper-night').setAttribute('aria-pressed', String(on));
    showMenu(false);
  });
  $('paper-sepia').addEventListener('click', () => {
    const on = !sepiaOn();
    localStorage.setItem(KEYS.sepia, on ? 'on' : 'off');
    if (on && nightOn()) {
      localStorage.setItem(NIGHT, 'off');
      $('paper-view').classList.remove('night');
      $('paper-article').classList.remove('night');
      $('paper-tr-pane').classList.remove('night');
      $('paper-night').setAttribute('aria-pressed', 'false');
    }
    $('paper-article').classList.toggle('sepia', on);
    $('paper-tr-pane').classList.toggle('sepia', on);
    $('paper-sepia').setAttribute('aria-pressed', String(on));
    showMenu(false);
  });
  $('paper-tr').addEventListener('click', () => {
    if (paper.trOpen) closePaperTranslation();
    else openPaperTranslation();
  });
  $('paper-tr-close').addEventListener('click', closePaperTranslation);
  $('paper-tr-all').addEventListener('click', () => translateAllBlocks());
  if ($('paper-tr-save')) $('paper-tr-save').addEventListener('click', () => saveTranslationToZotero());
  if ($('paper-tr-lang')) $('paper-tr-lang').addEventListener('click', async () => {
    if (!paper.item) return;
    if (paper.trAllAbort) { try { paper.trAllAbort.abort(); } catch (_) {} paper.trAllAbort = null; }
    paper.trAllBusy = false;
    if (paper.trSaveTimer) { clearTimeout(paper.trSaveTimer); paper.trSaveTimer = null; }
    if (paper.trMap.size) flushTrCacheNow(paper.item.key, paper.trTarget, paper.trMap);   // not waited for: the paper may be left meanwhile
    const next = paper.trTarget === 'en' ? 'ko' : 'en';
    localStorage.setItem(KEYS.trLang + paper.item.key, next);
    paper.trTarget = next;
    paper.trLoadedKey = '';
    paper.trMap.clear();
    paper.trFailed.clear();
    paper.trPending.clear();
    paper.trSource = '';
    paper.trSavedCount = 0;
    for (const block of paper.trBlocks) updateTrBlockUI(block);        // the other language goes at once, however slow the answer
    await loadSavedTranslationsForPaper();
    renderPaperTranslation();
  });
  heldTrBlock = holdWithin($('paper-tr-body'),
    event => (event.target && event.target.closest ? event.target.closest('.tr-block') : null),
    node => {
      const id = node.dataset.trId || '';
      const blk = paper.trBlocks.find(b => b.id === id);
      if (!blk) return;
      const trVal = paper.trMap.get(blk.hash) || '';
      floatMenu(node, [
        ...(trVal ? [{id: 'tr-cp', label: '번역 복사', run: () => navigator.clipboard.writeText(trVal).then(() => toast('복사했습니다'), () => toast('복사하지 못했습니다'))}] : []),
        ...(trVal ? [{id: 'tr-both', label: '원문·번역 복사', run: () => navigator.clipboard.writeText(`${blk.text}\n\n${trVal}`).then(() => toast('복사했습니다'), () => toast('복사하지 못했습니다'))}] : []),
        {id: 'tr-redo', label: '다시 번역', run: () => {
          paper.trFailed.delete(blk.hash);
          translateBlockById(blk.id, {force: true, replace: true});
        }}
      ], {lift: null});
    });
  $('paper-tr-layout').addEventListener('click', () => {
    const next = nextSplitLayout(paper.trLayout, {allowInline: paper.viewMode === 'read'});
    paper.trLayout = next;
    localStorage.setItem(KEYS.trLayout, next);
    applyTrLayout();
    renderPaperTranslation();
  });
  let trResize = null, trResizedAt = 0;
  $('paper-tr-grab').addEventListener('click', () => {
    if (Date.now() - trResizedAt < 400) return;
    const saved = Number(localStorage.getItem(KEYS.trRatio)) || 0.48;
    const next = TR_DETENTS[(TR_DETENTS.findIndex(d => Math.abs(d - saved) < 0.08) + 1) % TR_DETENTS.length];
    localStorage.setItem(KEYS.trRatio, String(next));
    applyTrRatio();
    resizeViewerSoon();
  });
  $('paper-tr-grab').addEventListener('touchstart', event => {
    if (paper.trLayout !== 'stack') return;
    const t0 = event.touches && event.touches[0];
    if (!t0) return;
    const pane = $('paper-tr-pane'), stage = $('paper-stage');
    const stageH = stage ? stage.clientHeight : (window.innerHeight || 700);
    const startH = pane ? (pane.getBoundingClientRect().height || stageH * 0.48) : stageH * 0.48;
    trResize = {startY: t0.clientY, startH, stageH, lastH: startH, moved: false};
  }, {passive: true});
  $('paper-tr-grab').addEventListener('touchmove', event => {
    if (!trResize || paper.trLayout !== 'stack') return;
    const t0 = event.touches && event.touches[0];
    if (!t0) return;
    if (Math.abs(t0.clientY - trResize.startY) >= 6) trResize.moved = true;
    event.preventDefault();
    const maxH = Math.round(trResize.stageH * 0.76);
    const nextH = Math.max(96, Math.min(maxH, Math.round(trResize.startH - (t0.clientY - trResize.startY))));
    trResize.lastH = nextH;
    const pane = $('paper-tr-pane');
    if (pane) pane.style.height = `${nextH}px`;
  }, {passive: false});
  const endTrResize = () => {
    if (!trResize) return;
    const {lastH, stageH, moved} = trResize;
    trResize = null;
    if (!moved) return;
    trResizedAt = Date.now();
    if (lastH < 120) { closePaperTranslation(); return; }
    const ratio = lastH / Math.max(200, stageH);
    const best = TR_DETENTS.reduce((a, b) => (Math.abs(b - ratio) < Math.abs(a - ratio) ? b : a), TR_DETENTS[1]);
    localStorage.setItem(KEYS.trRatio, String(best));
    applyTrRatio();
    resizeViewerSoon();
  };
  $('paper-tr-grab').addEventListener('touchend', endTrResize, {passive: true});
  $('paper-tr-grab').addEventListener('touchcancel', endTrResize, {passive: true});
  // Mouse / iPad trackpad dragging support for the split-view divider.
  $('paper-tr-grab').addEventListener('mousedown', event => {
    if (paper.trLayout !== 'stack' || event.button !== 0) return;
    event.preventDefault();
    const pane = $('paper-tr-pane'), stage = $('paper-stage');
    const stageH = stage ? stage.clientHeight : (window.innerHeight || 700);
    const startH = pane ? (pane.getBoundingClientRect().height || stageH * 0.48) : stageH * 0.48;
    trResize = {startY: event.clientY, startH, stageH, lastH: startH, moved: false};
    const onMove = mv => {
      if (!trResize || paper.trLayout !== 'stack') return;
      if (Math.abs(mv.clientY - trResize.startY) >= 4) trResize.moved = true;
      const maxH = Math.round(trResize.stageH * 0.76);
      const nextH = Math.max(96, Math.min(maxH, Math.round(trResize.startH - (mv.clientY - trResize.startY))));
      trResize.lastH = nextH;
      if (pane) pane.style.height = `${nextH}px`;
    };
    const onUp = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      endTrResize();
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  });
  $('paper-font-down').addEventListener('click', () => stepArticleFont(-1));
  $('paper-font-up').addEventListener('click', () => stepArticleFont(1));
  $('paper-article').addEventListener('scroll', updateArticlePageFromScroll, {passive: true});
  // Keep active text selection intact when tapping highlight/underline/colour buttons in #paper-mark.
  for (const type of ['pointerdown', 'mousedown']) {
    $('paper-mark').addEventListener(type, event => {
      const target = event.target;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      event.preventDefault();
    });
  }
  let artTouch = null, artHoldTimer = null, artHeld = 0;
  const cancelArtHold = () => { if (artHoldTimer) { clearTimeout(artHoldTimer); artHoldTimer = null; } };
  $('paper-article').addEventListener('touchstart', event => {
    cancelArtHold();
    const t0 = event.touches && event.touches[0];
    artTouch = t0 ? {x: t0.clientX, y: t0.clientY, moved: false} : null;
    if (!t0 || event.touches.length !== 1) return;
    const pNode = event.target && typeof event.target.closest === 'function' ? event.target.closest('.art-p') : null;
    if (!pNode || (event.target.closest && event.target.closest('button, a, mark.art-mark'))) return;
    try { if (window.getSelection && String(window.getSelection() || '').trim()) return; } catch (_) {}
    artHoldTimer = setTimeout(() => {
      artHoldTimer = null;
      if (!artTouch || artTouch.moved) return;
      try { if (window.getSelection && String(window.getSelection() || '').trim()) return; } catch (_) {}
      artHeld = Date.now();
      const rect = pNode.getBoundingClientRect ? pNode.getBoundingClientRect() : {left: 20, right: 300, top: t0.clientY, bottom: t0.clientY + 20};
      drawMarkBar('para', {text: pNode.textContent || '', page: Number(pNode.dataset.page) || paper.articlePage || 1, trId: pNode.dataset.trId || '', at: {left: rect.left, right: rect.right, top: t0.clientY - 12, bottom: t0.clientY + 12}});
    }, 620);
  }, {passive: true});
  $('paper-article').addEventListener('touchmove', event => {
    const t0 = event.touches && event.touches[0];
    if (artTouch && t0 && Math.hypot(t0.clientX - artTouch.x, t0.clientY - artTouch.y) >= 8) {
      artTouch.moved = true;
      cancelArtHold();
    }
  }, {passive: true});
  $('paper-article').addEventListener('touchend', cancelArtHold, {passive: true});
  $('paper-article').addEventListener('touchcancel', cancelArtHold, {passive: true});
  // Mobile Article mode text selection reveals the full highlight, underline, colour & memo bar.
  let selDebounce = null;
  document.addEventListener('selectionchange', () => {
    cancelArtHold();
    if ($('paper').hidden || paper.viewMode !== 'read' || $('paper-article').hidden) return;
    clearTimeout(selDebounce);
    selDebounce = setTimeout(() => {
      if ($('paper').hidden || paper.viewMode !== 'read' || $('paper-article').hidden) return;
      const picked = readArticleSelection();
      if (!picked) {
        if (paper.mode === 'picked' && paper.picked && paper.picked.fromArticle && !$('paper-mark')?.dataset?.tr) hideMarkBar();
        return;
      }
      drawMarkBar('picked', picked);
    }, 160);
  });
  $('paper-article').addEventListener('click', event => {
    const on = event.target;
    if (on && typeof on.closest === 'function' && on.closest('#paper-mark')) return;
    showMenu(false);
    if (Date.now() - artHeld < 650) { artHeld = 0; return; }
    const markEl = on && typeof on.closest === 'function' ? on.closest('mark.art-mark') : null;
    if (markEl) {
      let hasSel = false;
      try { hasSel = !!(window.getSelection && String(window.getSelection() || '').trim()); } catch (_) {}
      if (!hasSel) {
        const markObj = findMarkForElement(markEl);
        if (markObj) {
          const sameOpen = !$('paper-mark').hidden && paper.mode === 'made' && paper.tapped
            && ((markObj.key && paper.tapped.mark.key === markObj.key)
                || (!markObj.key && paper.tapped.mark.localRow && paper.tapped.mark.localRow === markObj.localRow));
          if (sameOpen) { hideMarkBar({keep: false}); return; }
          markTapped = Date.now();
          const rect = markEl.getBoundingClientRect ? markEl.getBoundingClientRect() : {left: 20, right: 220, top: 200, bottom: 224};
          drawMarkBar('made', {mark: markObj, page: markObj.page, at: rect});
          return;
        }
      }
    }
    if (!$('paper-mark').hidden) { hideMarkBar(); return; }
    // The same tap that has just opened what a number in the text stands for: it has seen to itself, open or shut.
    if (on && typeof on.closest === 'function' && on.closest('.art-cite, .art-sup')) return;
    if (!$('paper-cite').hidden) { $('paper-cite').hidden = true; paper.activeCiteKey = ''; return; }
    const finder = $('paper-finder');
    if ((finder && !finder.hidden && !finder.classList.contains('stepping')) || !$('paper-jump').hidden) {
      if (finder && !finder.classList.contains('stepping')) closeFinder();
      $('paper-jump').hidden = true;
      return;
    }
    const dragged = artTouch && artTouch.moved;
    artTouch = null;
    if (dragged) return;
    try {
      const sel = window.getSelection && String(window.getSelection() || '').trim();
      if (sel) return;
    } catch (_) {}
    if (on && typeof on.closest === 'function' && on.closest('button, a, canvas, figcaption, .art-tr')) return;
    const bare = !$('paper').classList.contains('bare');
    $('paper').classList.toggle('bare', bare);
    showPageNow(bare);
  });
  $('paper-share').addEventListener('click', () => { showMenu(false); sharePaper(); });
  /* Everything that is not reading itself is behind one button, so the bar over a paper is the
     paper's name and the page it is on. */
  $('btn-sort').addEventListener('click', openSortMenu);
  /* The bar at the top is the way back to the top of the library, as a title bar is on this
     phone — all of it but the two buttons standing in it, so it is a target a thumb can hit.
     Which matters: the search folds away as the library is scrolled, and this is what unfolds it. */
  document.querySelector('#main .title-row').addEventListener('click', event => {
    const on = event.target;
    if (on && typeof on.closest === 'function' && on.closest('button')) return;
    const list = $('list');
    if (typeof list.scrollTo === 'function') list.scrollTo({top: 0, behavior: 'smooth'});
    else list.scrollTop = 0;
  });
  $('paper-more').addEventListener('click', () => showMenu($('paper-menu').hidden));
  /* A tap on the page puts the bar away and gives the whole screen to the paper, as this phone's
     own reader does; another brings it back. A double tap is pdf.js's own way of zooming, so the
     first tap waits to see whether a second one is coming. */
  let bareWait = null;
  $('paper-view').addEventListener('click', event => {
    const on = event.target;
    if (paper.inkOn) return;
    if (on && typeof on.closest === 'function' && (on.closest('#paper-mark') || on.closest('#paper-ink-bar'))) return;
    showMenu(false);
    /* A tap that was about a mark, or that put the mark bar away, is not also a tap about the
       chrome: the bar stands over the page, and the tap that dismisses it would otherwise take
       the toolbar with it. */
    if (Date.now() - markTapped < 500) return;
    if (!$('paper-cite').hidden) { $('paper-cite').hidden = true; paper.activeCiteKey = ''; return; }
    if (!$('paper-mark').hidden) { hideMarkBar(); return; }
    const finder = $('paper-finder');
    if ((finder && !finder.hidden && !finder.classList.contains('stepping')) || !$('paper-jump').hidden) {
      if (finder && !finder.classList.contains('stepping')) closeFinder();
      $('paper-jump').hidden = true;
      return;
    }
    if (bareWait) { clearTimeout(bareWait); bareWait = null; return; }   // the second of a double tap
    bareWait = setTimeout(() => {
      bareWait = null;
      const bare = !$('paper').classList.contains('bare');
      $('paper').classList.toggle('bare', bare);
      showPageNow(bare);
    }, 300);
  });
  $('paper-guide').addEventListener('click', () => togglePaperNav());
  $('paper-nav-close').addEventListener('click', () => togglePaperNav(false));
  let navFinding = null;
  $('paper-nav-q').addEventListener('input', event => {
    const val = event.target.value;
    paper.navQuery = val;
    const clr = $('paper-nav-clear');
    if (clr) clr.hidden = !clean(val);
    clearTimeout(navFinding);
    navFinding = setTimeout(() => { buildNavTabs(); renderPaperNav(); }, 120);
  });
  const navClear = $('paper-nav-clear');
  if (navClear) navClear.addEventListener('click', () => {
    paper.navQuery = '';
    $('paper-nav-q').value = '';
    navClear.hidden = true;
    buildNavTabs();
    renderPaperNav();
    $('paper-nav-q').focus();
  });
  $('paper-pin-close').addEventListener('click', () => {
    if (paper.activePin) unpinFigure(paper.activePin.id);
    else closePinnedFigures();
  });
  let pinResize = null, pinResizedAt = 0;
  $('paper-pin-grab').addEventListener('click', () => {
    if (Date.now() - pinResizedAt < 400) return;
    closePinnedFigures();
  });
  $('paper-pin-grab').addEventListener('touchstart', event => {
    if ((window.innerWidth || 0) >= 860) return;
    const t0 = event.touches && event.touches[0];
    if (!t0) return;
    const pane = $('paper-pin'), stage = $('paper-stage');
    const stageH = stage ? stage.clientHeight : (window.innerHeight || 700);
    const startH = pane ? (pane.getBoundingClientRect().height || stageH * 0.46) : stageH * 0.46;
    pinResize = {startY: t0.clientY, startH, stageH, lastH: startH, moved: false};
  }, {passive: true});
  $('paper-pin-grab').addEventListener('touchmove', event => {
    if (!pinResize || (window.innerWidth || 0) >= 860) return;
    const t0 = event.touches && event.touches[0];
    if (!t0) return;
    if (Math.abs(t0.clientY - pinResize.startY) >= 6) pinResize.moved = true;
    event.preventDefault();
    const maxH = Math.round(pinResize.stageH * 0.78);
    const nextH = Math.max(120, Math.min(maxH, Math.round(pinResize.startH + (t0.clientY - pinResize.startY))));
    pinResize.lastH = nextH;
    const pane = $('paper-pin');
    if (pane) {
      pane.style.height = `${nextH}px`;
      pane.style.maxHeight = 'none';
    }
  }, {passive: false});
  const endPinResize = () => {
    if (!pinResize) return;
    const {lastH, stageH, moved} = pinResize;
    pinResize = null;
    if (!moved) return;
    pinResizedAt = Date.now();
    if (lastH < 180) { closePinnedFigures(); return; }
    const ratio = lastH / Math.max(200, stageH);
    const best = PIN_DETENTS.reduce((a, b) => (Math.abs(b - ratio) < Math.abs(a - ratio) ? b : a), PIN_DETENTS[1]);
    localStorage.setItem(KEYS.pinRatio, String(best));
    applyPinRatio();
    resizeViewerSoon();
  };
  $('paper-pin-grab').addEventListener('touchend', endPinResize, {passive: true});
  $('paper-pin-grab').addEventListener('touchcancel', endPinResize, {passive: true});
  let pinDrag = null;
  $('paper-pin').addEventListener('touchstart', event => {
    const t0 = event.touches && event.touches[0];
    if (!t0) return;
    const on = event.target;
    if (on && typeof on.closest === 'function' && on.closest('.pin-head, .pin-tabs')) {
      pinDrag = {x: t0.clientX, y: t0.clientY, at: Date.now()};
    } else {
      pinDrag = null;
    }
  }, {passive: true});
  $('paper-pin').addEventListener('touchend', event => {
    const t0 = event.changedTouches && event.changedTouches[0];
    if (!t0 || !pinDrag) return;
    const dx = t0.clientX - pinDrag.x, dy = t0.clientY - pinDrag.y, dt = Date.now() - pinDrag.at;
    pinDrag = null;
    if (dy < -42 && Math.abs(dy) > Math.abs(dx) * 1.3 && dt < 480) closePinnedFigures();
  }, {passive: true});
  $('paper-pin-prev').addEventListener('click', () => {
    const next = stepTo((paper.guide && paper.guide.figures) || [], paper.activePin, -1);
    if (next) pinFigure(next);
  });
  $('paper-pin-next').addEventListener('click', () => {
    const next = stepTo((paper.guide && paper.guide.figures) || [], paper.activePin, 1);
    if (next) pinFigure(next);
  });
  $('paper-pin-zoom').addEventListener('click', () => { if (paper.activePin) openLightbox(paper.activePin); });
  $('paper-pin-canvas').addEventListener('click', () => { if (paper.activePin) openLightbox(paper.activePin); });
  $('paper-pin-go').addEventListener('click', () => { if (paper.activePin) gotoPaperPage(paper.activePin.page, {preferPdf: true}); });
  $('paper-cite-close').addEventListener('click', () => { $('paper-cite').hidden = true; paper.activeCiteKey = ''; });
  $('paper-lb-close').addEventListener('click', closeLightbox);
  $('paper-lb-grab').addEventListener('click', closeLightbox);
  $('paper-lb').addEventListener('click', event => {
    if (event.target === $('paper-lb') && Date.now() - paper.lbOpenedAt > 360) closeLightbox();
  });
  $('paper-lb-pin').addEventListener('click', () => {
    const fig = paper.lbFig;
    closeLightbox();
    if (fig) pinFigure(fig);
  });
  $('paper-lb-go').addEventListener('click', () => {
    const fig = paper.lbFig;
    closeLightbox();
    if (fig) gotoPaperPage(fig.page, {preferPdf: true});
  });
  $('paper-lb-mention').addEventListener('click', () => {
    const fig = paper.lbFig;
    closeLightbox();
    if (!fig) return;
    rememberJumpOrigin();
    if (paper.viewMode === 'read' && !$('paper-article').hidden) {
      const hit = $('paper-article').querySelector(`.art-fig-link[data-fig-id="${fig.id}"]`);
      if (hit) {
        scrollArticleToElement(typeof hit.closest === 'function' ? (hit.closest('.art-p') || hit) : hit);
        return;
      }
    }
    if (fig.mentionPages && fig.mentionPages.length) gotoPaperPage(fig.mentionPages[0]);
  });
  $('paper-lb-reset').addEventListener('click', () => { paper.lbZoom = 1; renderLightbox(); });
  const lbCapMore = $('paper-lb-cap-more');
  if (lbCapMore) lbCapMore.addEventListener('click', () => {
    paper.lbCapExpanded = !paper.lbCapExpanded;
    syncLightboxCaption();
  });
  $('paper-lb-cap').addEventListener('click', () => {
    const cap = $('paper-lb-cap');
    const compact = cap.classList.toggle('lb-cap-compact');
    paper.lbCapExpanded = !compact;
    if (lbCapMore && !lbCapMore.hidden) lbCapMore.textContent = compact ? t('더 보기') : t('접기');
  });
  const lbCopy = $('paper-lb-copy');
  if (lbCopy) lbCopy.addEventListener('click', () => {
    const text = (paper.lbFig && paper.lbFig.text) || '';
    if (!text) return;
    try { navigator.clipboard.writeText(text).then(() => toast('복사했습니다'), () => toast('복사하지 못했습니다')); }
    catch (_) { toast('복사하지 못했습니다'); }
  });
  const lbShare = $('paper-lb-share');
  if (lbShare) lbShare.addEventListener('click', () => {
    const fig = paper.lbFig;
    const canvas = $('paper-lb-canvas');
    if (!fig || !canvas || typeof canvas.toBlob !== 'function') return;
    const token = paper.lbRenderToken;
    canvas.toBlob(async blob => {
      if (!blob || token !== paper.lbRenderToken) return;
      const name = `${fig.label || 'figure'}.png`.replace(/[\\/:*?"<>|]/g, '_');
      try {
        const file = new File([blob], name, {type: 'image/png'});
        if (navigator.canShare && navigator.canShare({files: [file]})) {
          await navigator.share({files: [file], title: fig.label || name});
        } else {
          toast('이 폰에서는 공유할 수 없습니다');
        }
      } catch (error) { if (!error || error.name !== 'AbortError') toast('이 폰에서는 공유할 수 없습니다'); }
    }, 'image/png');
  });
  /* Lightbox touch & click ergonomics:
     - Tap backdrop or figure at 1x -> dismisses cleanly ("누르면 떳다가 꺼지고")
     - Swipe down at 1x -> live drag-follow and dismiss
     - Swipe left/right at 1x -> step previous/next figure
     - Double-tap / pinch -> smooth zoom (1x <-> 2.2x / 1x-3.5x) */
  let lbPinch = null, lbSwipe = null, lbLastTap = null, lbTapTimer = null, lbSettle = null, lbLastTouchEnd = 0;
  $('paper-lb-stage').addEventListener('click', event => {
    if (Date.now() - lbLastTouchEnd < 600) return;
    if (Date.now() - paper.lbOpenedAt < 360) return;
    if (event.target === $('paper-lb-stage')) {
      clearTimeout(lbTapTimer);
      closeLightbox();
      return;
    }
    if (event.target === $('paper-lb-canvas') && (paper.lbZoom || 1) <= 1.05) {
      clearTimeout(lbTapTimer);
      lbTapTimer = setTimeout(() => { if (!$('paper-lb').hidden && (paper.lbZoom || 1) <= 1.05) closeLightbox(); }, 260);
    }
  });
  $('paper-lb-stage').addEventListener('dblclick', () => {
    if (Date.now() - lbLastTouchEnd < 600) return;
    clearTimeout(lbTapTimer);
    lbLastTap = null;
    paper.lbZoom = (paper.lbZoom || 1) > 1.05 ? 1 : 2.2;
    renderLightbox();
  });
  $('paper-lb-stage').addEventListener('touchstart', event => {
    if (event.touches && event.touches.length === 2) {
      lbPinch = {gap: fingerGap(event.touches), zoom: paper.lbZoom || 1};
      lbSwipe = null;
      clearTimeout(lbSettle);
    } else if (event.touches && event.touches.length === 1) {
      const stage = $('paper-lb-stage');
      lbSwipe = {x: event.touches[0].clientX, y: event.touches[0].clientY, at: Date.now(), drag: false, topAtStart: (stage && stage.scrollTop) || 0};
    }
  }, {passive: true});
  $('paper-lb-stage').addEventListener('touchmove', event => {
    if (lbPinch && event.touches && event.touches.length === 2) {
      event.preventDefault();
      const g = fingerGap(event.touches);
      if (!lbPinch.gap || !g) return;
      paper.lbZoom = Math.max(1, Math.min(3.5, Math.round(lbPinch.zoom * (g / lbPinch.gap) * 20) / 20));
      const zoomed = paper.lbZoom > 1.01;
      $('paper-lb-stage').classList.toggle('lb-zoomed', zoomed);
      $('paper-lb-canvas').style.width = `${Math.round(paper.lbZoom * 100)}%`;
      $('paper-lb-out').disabled = !zoomed;
      const resetBtn = $('paper-lb-reset');
      if (resetBtn) {
        resetBtn.hidden = !zoomed;
        if (zoomed) resetBtn.textContent = `${paper.lbZoom.toFixed(1).replace(/\.0$/, '')}×`;
      }
      syncLightboxCaption();
      return;
    }
    if (!lbSwipe || !event.touches || event.touches.length !== 1 || (paper.lbZoom || 1) > 1.05 || lbSwipe.topAtStart > 2) return;
    const dx = event.touches[0].clientX - lbSwipe.x;
    const dy = event.touches[0].clientY - lbSwipe.y;
    if (!lbSwipe.drag && dy > 12 && dy > Math.abs(dx) * 1.2) lbSwipe.drag = true;
    if (lbSwipe.drag) {
      event.preventDefault();
      const pull = Math.max(0, dy);
      const lb = $('paper-lb'), card = $('paper-lb-card');
      lb.classList.add('lb-dragging');
      if (card) card.style.transform = `translateY(${Math.round(pull)}px)`;
      lb.style.opacity = String(Math.max(0.28, 1 - pull / 340));
    }
  }, {passive: false});
  $('paper-lb-stage').addEventListener('touchend', event => {
    lbLastTouchEnd = Date.now();
    if (lbPinch && (!event.touches || event.touches.length < 2)) {
      lbPinch = null;
      clearTimeout(lbSettle);
      lbSettle = setTimeout(() => { if (!$('paper-lb').hidden) renderLightbox(); }, 120);
      return;
    }
    const touch = event.changedTouches && event.changedTouches[0];
    if (!touch || !lbSwipe || (event.touches && event.touches.length)) return;
    const dx = touch.clientX - lbSwipe.x, dy = touch.clientY - lbSwipe.y;
    const elapsed = Date.now() - lbSwipe.at;
    const wasDrag = lbSwipe.drag;
    lbSwipe = null;
    if (wasDrag) {
      const lb = $('paper-lb'), card = $('paper-lb-card');
      lb.classList.remove('lb-dragging');
      if (dy > 68 || (dy > 36 && elapsed < 240)) {
        closeLightbox();
      } else {
        if (card) card.style.transform = '';
        lb.style.opacity = '';
      }
      lbLastTap = null;
      return;
    }
    if ((paper.lbZoom || 1) <= 1.05 && elapsed < 500 && Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      const next = stepTo((paper.guide && paper.guide.figures) || [], paper.lbFig, dx < 0 ? 1 : -1);
      if (next) { paper.lbFig = next; paper.lbZoom = 1; renderLightbox(); syncActiveFigureUI(); }
      lbLastTap = null;
      return;
    }
    if (Math.hypot(dx, dy) < 14 && elapsed < 360) {
      const tap = {at: Date.now(), x: touch.clientX, y: touch.clientY};
      if (isDoubleTap(lbLastTap, tap)) {
        clearTimeout(lbTapTimer);
        paper.lbZoom = (paper.lbZoom || 1) > 1.05 ? 1 : 2.2;
        renderLightbox();
        lbLastTap = null;
      } else {
        lbLastTap = tap;
        if ((paper.lbZoom || 1) <= 1.05 && Date.now() - paper.lbOpenedAt > 360) {
          clearTimeout(lbTapTimer);
          lbTapTimer = setTimeout(() => { lbLastTap = null; if (!$('paper-lb').hidden && (paper.lbZoom || 1) <= 1.05) closeLightbox(); }, 230);
        }
      }
    }
  }, {passive: true});
  $('paper-lb-prev').addEventListener('click', () => {
    const next = stepTo((paper.guide && paper.guide.figures) || [], paper.lbFig, -1);
    if (next) setLightboxFigure(next);
  });
  $('paper-lb-next').addEventListener('click', () => {
    const next = stepTo((paper.guide && paper.guide.figures) || [], paper.lbFig, 1);
    if (next) setLightboxFigure(next);
  });
  if ($('paper-lb-save')) $('paper-lb-save').addEventListener('click', () => {
    const canvas = $('paper-lb-canvas');
    if (!paper.lbReady || !canvas || !canvas.width || !canvas.height) return;
    const fig = paper.lbFig;
    const token = paper.lbRenderToken;
    const prefix = paper.item ? clean(displayTitleOf(paper.item)).slice(0, 28).replace(/[\\/:*?"<>|]/g, '_') : '';
    const figPart = clean((fig && fig.label) || 'figure').replace(/[\\/:*?"<>|]/g, '_');
    const name = `${prefix ? `${prefix}_` : ''}${figPart}.png`;
    if (typeof canvas.toBlob === 'function') {
      canvas.toBlob(async blob => {
        if (!blob || token !== paper.lbRenderToken) return;
        try {
          if (standalone() && typeof navigator.canShare === 'function' && typeof File === 'function') {
            const file = new File([blob], name, {type: 'image/png'});
            if (navigator.canShare({files: [file]})) { await navigator.share({files: [file], title: figPart}); return; }
          }
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url; a.download = name;
          document.body.appendChild(a); a.click(); a.remove();
          const tmr = setTimeout(() => { try { URL.revokeObjectURL(url); } catch (_) {} }, 10000);
          if (tmr && typeof tmr.unref === 'function') tmr.unref();
          toast('PNG로 저장했습니다');
        } catch (err) { if (!err || err.name !== 'AbortError') toast('저장하지 못했습니다'); }
      }, 'image/png');
      return;
    }
    try {
      const url = canvas.toDataURL('image/png');
      const a = document.createElement('a');
      a.href = url; a.download = name;
      document.body.appendChild(a); a.click(); a.remove();
      toast('PNG로 저장했습니다');
    } catch (_) { toast('저장하지 못했습니다'); }
  });
  $('paper-lb-in').addEventListener('click', () => { paper.lbZoom = Math.min(3.5, Math.round((paper.lbZoom + 0.5) * 10) / 10); renderLightbox(); });
  $('paper-lb-out').addEventListener('click', () => { paper.lbZoom = Math.max(1, Math.round((paper.lbZoom - 0.5) * 10) / 10); renderLightbox(); });
  // Zooming is the one thing worth pressing twice, so the menu stays up for it.
  $('listen-more').addEventListener('click', () => {
    const extra = $('listen-extra'), bring = !listen.away;
    extra.hidden = !extra.hidden;
    $('listen-more').setAttribute('aria-expanded', String(!extra.hidden));
    // Driving strips the bar down to what a thumb needs; the settings carry their own size while open.
    $('listen').classList.toggle('settings', !extra.hidden);
    openRows();
    barMoved(bring);
  });
  $('paper-find').addEventListener('click', () => {
    const box = $('paper-finder');
    if (!box.hidden) { closeFinder(); return; }
    box.hidden = false;
    $('paper-jump').hidden = true;
    $('paper-q').focus();
    findInPaper($('paper-q').value);
  });
  $('paper-find-close').addEventListener('click', closeFinder);
  const findPrev = $('paper-find-prev'), findNext = $('paper-find-next');
  if (findPrev) findPrev.addEventListener('click', () => jumpToFindHit((paper.findAt || 0) - 1));
  if (findNext) findNext.addEventListener('click', () => jumpToFindHit((paper.findAt || 0) + 1));
  $('paper-hits').addEventListener('click', () => {
    const box = $('paper-finder');
    if (!box || !box.classList.contains('stepping')) return;
    box.classList.remove('stepping');
    const hits = paper.finds || [];
    $('paper-hits').textContent = hits.length ? T('{0}곳', `${hits.length}${hits.length >= 80 ? '+' : ''}`) : '';
  });
  let finding = null;
  const syncFindClear = () => { if ($('paper-q-clear')) $('paper-q-clear').hidden = !$('paper-q').value; };
  $('paper-q').addEventListener('input', event => {
    clearTimeout(finding);
    const value = event.target.value;
    syncFindClear();
    finding = setTimeout(() => findInPaper(value), 140);
  });
  $('paper-q').addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    clearTimeout(finding);
    const val = $('paper-q').value;
    if (findNeedleOf(val) !== paper.findNeedle) findInPaper(val);
    if ((paper.finds || []).length) {
      const nextIdx = paper.findAt < 0 ? 0 : paper.findAt + (event.shiftKey ? -1 : 1);
      jumpToFindHit(nextIdx);
    }
  });
  if ($('paper-q-clear')) $('paper-q-clear').addEventListener('click', () => {
    $('paper-q').value = '';
    syncFindClear();
    findInPaper('');
    $('paper-q').focus();
  });
  $('paper-play').addEventListener('click', playOrPause);
  $('paper-prev').addEventListener('click', () => { if (listen.player) listen.player.prev(); });
  $('paper-next').addEventListener('click', () => { if (listen.player) listen.player.next(); });
  if ($('paper-ink')) $('paper-ink').addEventListener('click', () => setPaperInk(!paper.inkOn));
  addEventListener('resize', () => {
    layerUp();
    for (const track of document.querySelectorAll('.seg')) slide(track);
    if (!$('paper-pin').hidden) applyPinRatio();
    if (paper.trOpen) applyTrLayout();
    if (paper.viewer) paper.viewer.resize();
    if (!$('listen-bar').hidden) barMoved();
    syncActiveJumpUI();
  });
  let setupBusy = false;
  const runSetup = async event => {
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    if (setupBusy) return;
    setupBusy = true;
    try {
      let user = clean($('setup-user').value), key = clean($('setup-key').value);
      const msg = $('setup-msg');
      msg.hidden = false; msg.className = 'msg'; msg.textContent = t('확인 중…');
      if (!VALID_ZOTERO_KEY.test(key)) { msg.className = 'msg bad'; msg.textContent = t('사용자 번호와 키를 확인하세요.'); return; }
      const perm = await checkKeyAccess(key);
      if (perm && !perm.valid) { msg.className = 'msg bad'; msg.textContent = t('유효하지 않은 키입니다.'); return; }
      if (perm && perm.userID) { user = perm.userID; $('setup-user').value = user; }
      if (!/^\d+$/.test(user)) { msg.className = 'msg bad'; msg.textContent = t('사용자 번호와 키를 확인하세요.'); return; }
      const checkRes = await fetch(`${API}/users/${user}/items?limit=1`, {
        headers: {'Zotero-API-Version': '3', 'Zotero-API-Key': key}
      });
      if (checkRes.status === 403) throw new Error(t('키가 거부되었습니다. 읽기·쓰기 권한을 확인하세요.'));
      if (!checkRes.ok) throw new Error(`Zotero (${checkRes.status})`);
      await checkRes.json();
      if (pendingSetupBackup && pendingSetupBackup[KEYS.key] === key) {
        applyAuthSnapshot(pendingSetupBackup, {overwrite: true});
        pendingSetupBackup = null;
      }
      await Waiting.own(user).catch(() => {});
      account.save(user, key);
      msg.className = 'msg good'; msg.textContent = t('연결되었습니다.');
      $('setup').hidden = true; $('main').hidden = false;
      buildFilters(); paintSortBtn(); paintBakedBtn();
      await loadCache().catch(() => {}); render();
      loadFacts().catch(() => {});
      loadBaked().catch(() => {});
      sync({full: true});
      offerPairing();
    } catch (error) {
      const msg = $('setup-msg');
      msg.className = 'msg bad'; msg.textContent = error.message;
    } finally {
      setupBusy = false;
    }
  };
  const setupForm = $('setup-form');
  if (setupForm) setupForm.addEventListener('submit', runSetup);
  $('setup-go').addEventListener('click', runSetup);
}

/* Cloud OAuth sends the phone back here (Google Drive with state=gdrive:... or #access_token,
   or Dropbox with ?code=...). The token/code is consumed and wiped from the address immediately. */
async function takeCloudReturn() {
  const gd = returningGoogle(location.search, location.hash);
  if (gd.accessToken || gd.code || gd.error) {
    try { history.replaceState(null, '', location.pathname); } catch (_) { location.hash = ''; }
    if (gd.error) return `${t('Google Drive 연결이 취소되었습니다')} (${gd.error})`;
    try { await gdrive.finish(gd, redirectUri()); return t('Google Drive에 연결되었습니다'); }
    catch (error) { return error.message; }
  }
  const back = returningCode(location.search);
  if (!back.code && !back.error) return '';
  try { history.replaceState(null, '', location.pathname); } catch (_) {}
  if (back.error) return `${t('Dropbox 연결이 취소되었습니다')} (${back.error})`;
  try { await dropbox.finish(back.code, redirectUri()); return t('Dropbox에 연결되었습니다'); }
  catch (error) { return error.message; }
}

/* Which language this phone reads in: 자동 follows the phone itself, and the choice is settled
   before a single word is drawn. */
export const language = () => localStorage.getItem(KEYS.lang) || 'auto';

/* Light or dark. 자동 follows the phone, which is what it has always done; the other two are for
   the reader whose phone is in one and whose eyes want the other — a bright train at night, a dark
   phone in a lit room. Nothing here reloads: the tokens hang off the root, so the whole app turns
   between one frame and the next. */
export const themeWanted = held => (held === 'light' || held === 'dark' ? held : 'auto');
export const darkWanted = (held, phoneIsDark) => {
  const want = themeWanted(held);
  return want === 'auto' ? !!phoneIsDark : want === 'dark';
};
export const theme = () => themeWanted(localStorage.getItem(KEYS.theme));
const phoneIsDark = () => {
  try { return !!(matchMedia && matchMedia('(prefers-color-scheme: dark)').matches); } catch (_) { return false; }
};
/* The bar at the top of the phone is painted by the page, not by the app, so it has to be told
   too — otherwise a dark app keeps a white strip above it. In 자동 each of the two metas keeps its
   own colour and its own media; asked for one, both carry that one. */
const BAR = {light: '#f1f1f5', dark: '#000000'};
export function applyTheme(choice, {root = document.documentElement, page = document} = {}) {
  const want = themeWanted(choice);
  if (want === 'auto') root.removeAttribute('data-theme'); else root.setAttribute('data-theme', want);
  for (const meta of page.querySelectorAll('meta[name="theme-color"]')) {
    const own = /dark/.test(meta.getAttribute('media') || '') ? 'dark' : 'light';
    meta.setAttribute('content', BAR[want === 'auto' ? own : want]);
  }
  return want;
}
function speakLanguage() {
  setStrings(EN);
  return useLanguage(language(), {language: (navigator.languages && navigator.languages[0]) || navigator.language || ''});
}
/* The page's own markup is written in Korean. Rather than make every label an id, the whole of it is
   walked once at start and each exact Korean string is swapped for its English. It runs before the
   app draws anything, and it only ever replaces a string the table knows. */
function translatePage(root = document) {
  if (using() === 'ko') return 0;
  let done = 0;
  const walker = document.createTreeWalker(root.body || root, 4 /* SHOW_TEXT */);
  const texts = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) texts.push(node);
  for (const node of texts) {
    const was = node.nodeValue, trimmed = was.trim();
    if (!trimmed || !/[가-힣]/.test(trimmed)) continue;
    const en = t(trimmed);
    if (en !== trimmed) { node.nodeValue = was.replace(trimmed, en); done++; }
  }
  for (const node of (root.body || root).querySelectorAll('[aria-label],[placeholder],[title],[aria-valuetext]')) {
    for (const name of ['aria-label', 'placeholder', 'title', 'aria-valuetext']) {
      const was = node.getAttribute(name);
      if (!was || !/[가-힣]/.test(was)) continue;
      const en = t(was.trim());
      if (en !== was.trim()) { node.setAttribute(name, en); done++; }
    }
  }
  return done;
}

/* ---------- the app's own copy on this phone ---------- */
/* sw.js keeps it, a whole build at a time, and an opening is given the newest there is. But on a home screen the app
   is seldom opened: it is brought back the way it was left, for days on end. So being brought back asks for news as
   well, and a build that has come in takes this one's place by the page being loaded again — while nobody has
   touched it yet and there is nothing on it to lose. Failing that it waits: the next opening is given it anyway. */
const NEWS_EVERY = 10 * 60_000;     // the site's servers may hold on to an old file for as long as that
export const SWAP_AFTER = 1500;
const appCopy = {build: '', failed: '', why: '', looked: Date.now(), untouched: true};
const buildName = build => String(build || '').replace(/^nonmun-/, '');

/* A question to the worker, and its answer; null when there is none to be had. A build may take a minute to come
   down, but nobody waits for a worker that another has taken the place of. */
function askWorker(message, ms = 90_000) {
  const workers = navigator.serviceWorker, worker = workers && workers.controller;
  if (!worker) return Promise.resolve(null);
  return new Promise(resolve => {
    const {port1, port2} = new MessageChannel();
    const answered = said => { clearTimeout(clock); port1.onmessage = null; port1.close(); resolve(said || null); };
    const clock = setTimeout(() => answered(null), ms);
    port1.onmessage = event => answered(event.data);
    for (const kept of [clock, port1]) if (kept && typeof kept.unref === 'function') kept.unref();
    workers.addEventListener('controllerchange', () => answered(null), {once: true});
    try { worker.postMessage(message, [port2]); } catch (_) { answered(null); }
  });
}
/* What the worker says of the copies it has: the build it would give out now, and one that would not open here. */
function heardOf(news) {
  if (!news || news.error || !('build' in news)) return;
  Object.assign(appCopy, {failed: news.failed || '', why: news.why || '', build: news.build && news.build !== BUILD ? news.build : ''});
  if (appCopy.build) swapSoon();
}
/* The list as it is when the app is opened: no paper, menu or search over it, not scrolled down or narrowed, nothing on
   its way to Zotero, no file on its way here, no first sync half way — and no key in the address, waiting to be put on a home
   screen. */
export const nothingToLose = () => document.visibilityState !== 'hidden' && appCopy.untouched && account.ready && account.version > 0
  && !sheets.length && !floating && !state.picking && !writesOut && !underway.size && !filesIn && !location.hash && !(($('list').scrollTop || 0) > 40)
  && ![state.q, state.status, state.collection, state.tag, state.minRating].some(Boolean);
/* Once for each build. Should the page come back as this one all the same, that is left at that. */
function onlyOnce(build) {
  try {
    if (sessionStorage.getItem('np.swap') === build) return false;
    sessionStorage.setItem('np.swap', build);
    return true;
  } catch (_) { return false; }
}
function swapSoon() {
  const clock = setTimeout(async () => {
    if (!appCopy.build || !nothingToLose()) return;
    await holding;                    // a change being put by on this phone is seen in first
    if (nothingToLose() && onlyOnce(appCopy.build)) location.reload();
  }, SWAP_AFTER);
  if (clock && typeof clock.unref === 'function') clock.unref();
}
function askForNews() {
  appCopy.untouched = true;
  if (appCopy.build) { swapSoon(); return; }
  if (Date.now() - appCopy.looked < NEWS_EVERY) return;
  askWorker({ask: 'look'}).then(news => { if (news && !news.error) appCopy.looked = Date.now(); heardOf(news); });
}
/* The app is on the screen. The worker is told, so that this is a build it can go back to; and the one that goes
   with a newer build, which waits so that no page gets half its files from each, is let in now. */
function cameUp() {
  if (gate.open) gate.open();
  const was = localStorage.getItem(KEYS.build);
  if (was !== BUILD) try { localStorage.setItem(KEYS.build, BUILD); } catch (_) {}
  if (was && was !== BUILD) toast(T('업데이트했습니다 · {0}', buildName(BUILD)));
  const workers = navigator.serviceWorker;
  if (!workers || !workers.register) return;
  const tell = () => { askWorker({ask: 'opened', build: BUILD}).then(heardOf); };
  workers.addEventListener('message', event => heardOf(event.data));
  workers.addEventListener('controllerchange', tell);
  tell();
  const letIn = worker => { if (worker) worker.postMessage({ask: 'take over'}); };
  const register = () => workers.register('sw.js').then(reg => {
    letIn(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const next = reg.installing;
      if (next) next.addEventListener('statechange', () => { if (next.state === 'installed') letIn(next); });
    });
  }).catch(() => {});
  // Not before the page has everything it needs itself.
  if (document.readyState === 'complete') register(); else addEventListener('load', register);
}

async function start() {
  speakLanguage();
  try { document.documentElement.lang = using() === 'en' ? 'en' : 'ko'; } catch (_) {}
  applyTheme(localStorage.getItem(KEYS.theme));   // before anything is drawn, as the language is
  translatePage();
  setReadSize(readSize());            // the size chosen last time, before anything is drawn
  try { history.replaceState({depth: 0}, ''); } catch (_) {}
  const paired = takeKeyFromLink();
  const fromCloud = await takeCloudReturn();
  if (fromCloud) backupAuth();
  if (!account.ready) await restoreAuth();
  wire();
  if (fromCloud) setTimeout(() => toast(fromCloud), 300);
  if (!account.ready) {
    $('setup-user').value = '';
    $('setup-why').hidden = !standalone();
    $('setup').hidden = false;
    cameUp();
    return;
  }
  backupAuth();
  requestPersistentStorage();
  $('main').hidden = false;
  buildFilters();
  paintSortBtn();
  paintBakedBtn();
  /* With what is waiting on top of it: the database may not have taken that either. And one that will not
     answer is no reason not to open, or there would be a blank page and nobody to say why. */
  await loadSynced({opening: true}).catch(() => {});
  render();
  cameUp();
  restState();
  const syncClock = setInterval(restState, 60000);
  if (syncClock && typeof syncClock.unref === 'function') syncClock.unref();
  // Closed while the account was being changed, what it had put by already is taken back first.
  await atMost(Waiting.own(account.user), DOWN_BY);
  allWrites().then(rows => paintHeld(rows)).catch(() => {});
  loadFacts().catch(() => {});
  loadBaked().catch(() => {});
  sync();
  if (paired) toast('키가 함께 들어왔습니다');
  else offerPairing();
}

/* This file has been read to its end, and so has every one it asks for. Should the app not get as far as the screen
   from here, that is said to the script at the top of index.html, which has something else to open. */
gate.running = true;
start().catch(error => {
  if (!gate.fail) throw error;
  console.error(error);
  gate.fail(error);
});
