import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import {parseHTML} from 'linkedom';
import I18N from '../src/i18n.js';
import Strings from '../src/strings.js';
import ReaderAssist from '../src/reader-assist.js';
import SelfCheck from '../src/selfcheck.js';
import Live from '../src/selfcheck-reader.js';
import Assist from '../src/assist.js';
import PC from '../src/paper-chat.js';
const require = createRequire(import.meta.url);
const PT = require('../src/paper-text.js');
I18N.load(Strings.en); I18N.use('en-US');

const R = (left, top, width, height) => Live.toRect({left, top, width, height});
const fast = () => Promise.resolve();
const never = () => new Promise(() => {});
const realSetTimeout = globalThis.setTimeout.bind(globalThis), realClearTimeout = globalThis.clearTimeout.bind(globalThis);
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };

/* ---- the pure measuring helpers ---------------------------------------- */

test('contrast: black on white is 21:1, translucent text is judged over what is behind it', () => {
  assert.equal(Math.round(Live.contrastRatio([0, 0, 0], [255, 255, 255])), 21);
  assert.deepEqual(Live.parseColor('rgba(10, 20, 30, 50%)'), [10, 20, 30, 0.5]);
  const grey = Live.textContrast([0, 0, 0, 0.3], [255, 255, 255]);
  assert.ok(grey < 4.5, 'black at 30% on white is too light');
  assert.ok(Live.textContrast([0, 0, 0, 1], [255, 255, 255]) > 20);
  // a translucent dark card over white composes to a mid grey; the nearest opaque layer stops the walk
  assert.deepEqual(Live.backdrop([[0, 0, 0, 0.5], [255, 255, 255, 1], [255, 0, 0, 1]]), [127.5, 127.5, 127.5]);
  assert.deepEqual(Live.backdrop([], [30, 30, 30]), [30, 30, 30]);
});

test('rectangles: overlap, beside-not-under, one row and overflow are measured, not guessed', () => {
  const view = R(0, 0, 800, 600), panel = R(800, 0, 372, 600), under = R(0, 0, 1172, 600);
  assert.equal(Live.besideNotUnder(view, panel), true);
  assert.equal(Live.besideNotUnder(under, panel), false);
  assert.equal(Live.overlapRatio(panel, under), 1, 'the whole panel lies over a PDF view that was not narrowed');
  assert.equal(Live.overlapRatio(panel, view), 0);
  assert.equal(Live.oneRow([R(0, 10, 20, 20), R(30, 11, 20, 18)]), true);
  assert.equal(Live.oneRow([R(0, 10, 20, 20), R(0, 40, 20, 20)]), false, 'a second line is a wrap');
  assert.deepEqual(Live.overflowing([{label: 'a', rect: R(10, 0, 50, 10)}, {label: 'b', rect: R(90, 0, 30, 10)}], R(0, 0, 100, 10)), ['b by 20px']);
  assert.equal(Live.within(R(10, 10, 5, 5), R(0, 0, 100, 100)), true);
  assert.equal(Live.within(R(98, 10, 5, 5), R(0, 0, 100, 100)), false);
});

test('the follow-along mark agrees with the text layer only when it sits on that sentence', () => {
  const page = R(100, 50, 600, 800);
  const spans = [
    {text: 'Thermal stability limits', rect: R(172, 150, 200, 12)},
    {text: 'cycling speed in PCR.', rect: R(372, 150, 160, 12)},
    {text: 'Libraries were screened next.', rect: R(172, 166, 300, 12)}];
  const sentence = 'Thermal stability limits cycling speed in PCR.';
  // boxes in percent of the page, as overlayBoxes() returns them
  const on = Live.percentToPx([{left: 12, top: 12.5, width: 60, height: 1.5}], page);
  assert.ok(Live.within(on[0], page));
  const good = Live.overlayAgreement(on, spans, sentence);
  assert.ok(good.coverage >= 0.5 && good.recall >= 0.5, JSON.stringify(good));
  // one line too low: still on text, but not on this sentence's words
  const low = Live.percentToPx([{left: 12, top: 14.5, width: 50, height: 1.5}], page);
  const shifted = Live.overlayAgreement(low, spans, sentence);
  assert.ok(shifted.coverage >= 0.5 && shifted.recall < 0.5, JSON.stringify(shifted));
  // in the margin: on nothing
  const off = Live.overlayAgreement(Live.percentToPx([{left: 80, top: 90, width: 10, height: 1}], page), spans, sentence);
  assert.equal(off.coverage, 0); assert.equal(off.recall, 0);
});

/* A tiny styled DOM: each element's box and colours come from data attributes. */
function styledDOM(html) {
  const {document: doc, window: win} = parseHTML(`<html><body>${html}</body></html>`);
  const num = (el, k, d) => el.getAttribute && el.getAttribute(k) !== null ? Number(el.getAttribute(k)) : d;
  win.Element.prototype.getBoundingClientRect = function () { return {left: num(this, 'x', 0), top: num(this, 'y', 0), width: num(this, 'w', 10), height: num(this, 'h', 10)}; };
  const style = el => ({fontSize: (el.getAttribute && el.getAttribute('fs')) || '13px', color: (el.getAttribute && el.getAttribute('fg')) || 'rgb(20,20,20)',
    backgroundColor: (el.getAttribute && el.getAttribute('bg')) || 'rgba(0,0,0,0)', display: 'block', visibility: 'visible', overflowX: 'visible', colorScheme: ''});
  Object.defineProperty(win, 'getComputedStyle', {value: style, configurable: true});
  return {doc, win};
}

test('the panel walk reports small text, low contrast, a weak icon and anything poking out', () => {
  const ok = styledDOM(`<aside id="p" x="800" w="372" h="600" bg="rgb(255,255,255)"><p x="810" w="300" h="16">Readable</p><button x="810" y="40" w="28" h="28" aria-label="Play" fg="rgb(255,255,255)" bg="rgb(17,24,39)"><svg x="816" y="46" w="16" h="16"></svg></button></aside>`);
  const good = Live.measurePanel(ok.win, ok.doc.getElementById('p'));
  assert.deepEqual(good.problems, []); assert.equal(good.texts, 1); assert.equal(good.smallestFont, 13);
  const bad = styledDOM(`<aside id="p" x="800" w="372" h="600" bg="rgb(255,255,255)"><p x="810" w="300" h="16" fs="10px">Tiny</p><p x="810" y="20" w="300" h="16" fg="rgb(190,190,190)">Faint</p>`
    + `<span x="900" y="40" w="400" h="16">Too wide</span><button x="810" y="60" w="28" h="28" aria-label="Ghost" fg="rgb(235,235,235)"><svg x="816" y="66" w="16" h="16"></svg></button><p hidden x="1500" w="10" fs="8px">hidden is ignored</p></aside>`);
  const out = Live.measurePanel(bad.win, bad.doc.getElementById('p'));
  const all = out.problems.join(' | ');
  assert.match(all, /Tiny.*10px text under 11px/);
  assert.match(all, /Faint.*contrast/);
  assert.match(all, /pokes out of the panel by 128px/);
  assert.match(all, /icon button "Ghost": contrast/);
  assert.doesNotMatch(all, /hidden is ignored/);
});

test('a row of controls must stay on one line inside its card', () => {
  const {doc} = styledDOM(`<section id="card" x="0" w="300" h="80"><div id="row" x="10" y="10" w="280" h="30"><button x="10" y="10" w="80" h="28">One</button><button x="95" y="10" w="80" h="28">Two</button><button x="10" y="42" w="80" h="28">Three</button><button x="180" y="10" w="130" h="28">Four</button></div></section>`);
  const r = Live.rowFits(doc.getElementById('row'), {name: 'filter', card: doc.getElementById('card')});
  const all = r.problems.join(' | ');
  assert.match(all, /wraps onto more than one row/);
  assert.match(all, /"Four" by 20px out of the row/);
  assert.match(all, /"Four" by 10px out of its card/);
  assert.deepEqual(Live.rowFits(null, {name: 'tabs'}).problems, ['tabs: not found']);
});

/* ---- the test PDF --------------------------------------------------------- */

test('the test PDF is chosen deterministically: DOI and >= 6 pages first, lowest itemID, never a file that is missing or an unloaded tab', () => {
  const rows = [
    {id: 50, doi: '10.1/a', pages: 12, exists: true, tab: 'none'},
    {id: 20, doi: '10.1/b', pages: 3, exists: true, tab: 'none'},
    {id: 30, doi: '10.1/c', pages: 9, exists: false, tab: 'none'},
    {id: 40, doi: '10.1/d', pages: 9, exists: true, tab: 'unloaded'},
    {id: 10, doi: '', pages: 40, exists: true, tab: 'none'},
    {id: 60, doi: '10.1/e', pages: 7, exists: true, tab: 'loaded'}];
  assert.equal(Live.chooseAttachment(rows).id, 50);
  assert.equal(Live.chooseAttachment(rows.slice().reverse()).id, 50, 'order of input does not matter');
  assert.equal(Live.chooseAttachment(rows.filter(r => r.id !== 50)).id, 60, 'a loaded tab of the user is reused, an unloaded one is not');
  assert.equal(Live.chooseAttachment([{id: 5, doi: '', pages: 0, exists: true}, {id: 4, doi: '10.1/x', pages: 0, exists: true}]).id, 4, 'a DOI with an unknown page count beats no DOI');
  assert.equal(Live.chooseAttachment([{id: 1, exists: false}]), null);
});

function libraryFake({files = new Set(['/s/A.pdf', '/s/B.pdf', '/s/C.pdf']), tabs = {}} = {}) {
  const mk = (id, parentID, path, extra = {}) => ({id, key: 'K' + id, libraryID: 1, parentID, deleted: false, isAttachment: () => true, isPDFAttachment: () => true,
    isLinkedFileAttachment: () => false, getFilePathAsync: async () => path, ...extra});
  const parent = (id, doi, title) => ({id, key: 'P' + id, isRegularItem: () => true, deleted: false, getField: k => ({DOI: doi, title, extra: ''}[k] || '')});
  const parents = new Map([[1, parent(1, '10.5/one', 'Short paper')], [2, parent(2, '10.5/two', 'Long paper')], [3, parent(3, '', 'No DOI')], [4, parent(4, '10.5/four', 'Gone file')]]);
  const items = [mk(103, 3, '/s/C.pdf'), mk(102, 2, '/s/B.pdf'), mk(101, 1, '/s/A.pdf'), mk(104, 4, '/s/missing.pdf'),
    {id: 105, isAttachment: () => true, isPDFAttachment: () => false, parentID: 2}, {id: 2, isAttachment: () => false, isPDFAttachment: () => false}];
  const Z = {Libraries: {userLibraryID: 1}, Items: {getAll: async () => items, get: id => parents.get(id) || items.find(i => i.id === id) || null},
    DB: {queryAsync: async () => [{itemID: 101, totalPages: 4}, {itemID: 102, totalPages: 14}, {itemID: 103, totalPages: 20}, {itemID: 104, totalPages: 30}]},
    Reader: {_readers: []}};
  const win = {Zotero_Tabs: {getTabIDByItemID: id => tabs[id] || null}};
  const io = {exists: async p => files.has(p)};
  return {Z, win, io};
}

test('the library scan reads page counts from the full-text index and skips missing files', async () => {
  const {Z, win, io} = libraryFake();
  const got = await Live.pickAttachment(Z, {io, win});
  assert.equal(got.id, 102, 'DOI and 14 pages; 104 has more pages but no file');
  assert.equal(got.rank, 0); assert.equal(got.file, 'B.pdf'); assert.equal(got.doi, '10.5/two'); assert.equal(got.scanned, 4);
  const unloaded = libraryFake({tabs: {102: 'reader-unloaded-1'}});
  assert.equal((await Live.pickAttachment(unloaded.Z, {io: unloaded.io, win: unloaded.win})).id, 101, 'the PDF whose tab would be selected is skipped');
});

/* ---- the guards ------------------------------------------------------------ */

test('Translate for Zotero\'s api.translate is blocked when the reader modules call it, left alone for anyone else, and put back', async () => {
  let stack = 'at x (file:///p/src/workbench.js:1:1)';
  const spies = Live.createSpies({stack: () => stack});
  const calls = [];
  const api = {translate: async raw => { calls.push(raw); return {status: 'success', result: 'ok'}; }};
  const original = api.translate;
  const Z = {HTTP: {request: async () => ({status: 200})}, PDFTranslate: {api}, Items: {}};
  const installed = Live.guards(spies, {Zotero: Z, runtime: {}, service: null});
  assert.ok(installed.includes('pdftranslate'));
  await api.translate('someone else');
  stack = 'at viaPdfTranslate (jar:file:///x.xpi!/src/paper-translate.js:300:5)';
  await assert.rejects(api.translate('from the panel'), /blocked by the reader self-check/);
  assert.deepEqual(calls, ['someone else']);
  assert.deepEqual(spies.violations.map(v => v.call), ['PDFTranslate.api.translate']);
  spies.restore(); assert.equal(api.translate, original);
});

test('a spied call from the reader modules is recorded and swallowed; anyone else\'s goes through', async () => {
  let stack = 'at x (file:///p/src/workbench.js:1:1)';
  const spies = Live.createSpies({stack: () => stack});
  const real = [];
  const http = {request: async (method, url) => { real.push(url); return {status: 200}; }};
  const runtime = {flush: async () => real.push('flush'), io: {writeUTF8: async p => real.push('write ' + p), exists: async () => true}, assist: {chat: async () => 'answer'}};
  const Z = {HTTP: http, Item: {prototype: {saveTx: async () => real.push('saveTx')}}, Items: {}};
  const service = {setGuard(fn) { this.guard = fn; }};
  const installed = Live.guards(spies, {Zotero: Z, runtime, service});
  assert.ok(installed.includes('network') && installed.includes('files') && installed.includes('process') && installed.includes('assist.chat'));
  // the rest of the plugin is left alone
  await http.request('GET', 'https://api.openalex.org/works');
  await runtime.flush(); await runtime.io.writeUTF8('/data/style-custom.json', '{}');
  assert.deepEqual(real, ['https://api.openalex.org/works', 'flush', 'write /data/style-custom.json']);
  assert.equal(spies.violations.length, 0);
  // the reader panel may read its own stylesheet, and nothing else
  stack = 'at translate (jar:file:///x.xpi!/src/reader-assist.js:640:5)';
  await http.request('GET', 'jar:file:///x.xpi!/content/reader-assist.css');
  await http.request('GET', 'http://localhost:11434/api/tags');
  await assert.rejects(http.request('POST', 'https://api-free.deepl.com/v2/translate'), /blocked by the reader self-check/);
  await runtime.flush(); await runtime.io.writeUTF8('/data/style-custom-reader/1-K.struct.json', '{}'); await Z.Item.prototype.saveTx();
  await assert.rejects(runtime.assist.chat([]), /blocked/);
  assert.equal(service.guard('nsIProcess /usr/bin/say'), true, 'a process launch is refused');
  assert.equal(real.length, 5, 'only the two local requests went through');
  assert.deepEqual(spies.violations.map(v => v.call), ['Zotero.HTTP.request', 'runtime.flush', 'io.writeUTF8', 'Zotero.Item.saveTx', 'assist.chat', 'nsIProcess /usr/bin/say']);
  // and everything is put back
  const proxy = runtime.io;
  spies.restore();
  assert.notEqual(runtime.io, proxy); assert.equal(typeof runtime.io.writeUTF8, 'function');
  stack = 'at translate (jar:file:///x.xpi!/src/reader-assist.js:640:5)';
  await http.request('POST', 'https://api-free.deepl.com/v2/translate');
  assert.equal(real.at(-1), 'https://api-free.deepl.com/v2/translate');
  assert.equal(Live.READER_MODULES.test('at run (file:///p/src/selfcheck-reader.js:1:1)'), false, 'the check itself is not the reader panel');
  const synth = {speak: () => real.push('spoke')};
  const s2 = Live.createSpies();
  assert.equal(Live.guardSpeech(s2, [{speechSynthesis: synth}, null]), 1);
  synth.speak({text: 'hello'});
  assert.equal(real.at(-1), 'https://api-free.deepl.com/v2/translate', 'nothing was spoken');
  assert.deepEqual(s2.violations, [{call: 'speechSynthesis.speak', detail: 'hello'}]);
  s2.restore();
});

/* ---- the run, against a fake Zotero ---------------------------------------- */

function liveFake({speakDuringCheck = false, existingReader = false, focused = true} = {}) {
  const {Z, win, io} = libraryFake();
  const calls = {open: [], reserve: [], closed: 0, guard: [], writes: [], selected: []};
  const {document: vdoc} = parseHTML('<html><body><div id="viewerContainer"></div><div class="page" data-page-number="1"><div class="textLayer"><span>Hello world text.</span></div></div></body></html>');
  const synth = {speak: () => calls.spoke = true, getVoices: () => [{}, {}], speaking: false, pending: false};
  const reader = {itemID: 102, type: 'pdf', tabID: 'tab-check', _initPromise: Promise.resolve(), _iframeWindow: {speechSynthesis: synth},
    _internalReader: {_state: {readAloudState: {active: false, paused: false, popupOpen: false}},
      _primaryView: {_iframeWindow: {document: vdoc, PDFViewerApplication: {pdfDocument: {numPages: 8}, pdfViewer: {currentScaleValue: '1.5', currentScale: 1.5, getPageView: () => ({renderingState: 3})}}}}},
    close() { calls.closed++; Z.Reader._readers.splice(Z.Reader._readers.indexOf(reader), 1); }};
  Z.Reader.open = async (...args) => { calls.open.push(args); Z.Reader._readers.push(reader); return reader; };
  Z.Reader._registeredListeners = [{type: 'renderTextSelectionPopup', handler() {}}];
  if (existingReader) Z.Reader._readers.push(reader);
  Z.getMainWindow = () => ({...win, document: {hasFocus: () => focused}, Zotero_Tabs: {...win.Zotero_Tabs, selectedID: 'zotero-pane', select(id) { calls.selected.push(id); this.selectedID = id; }, _history: [[{data: {itemID: 102}}]]}});
  Z.HTTP = {request: async () => ({})};
  Z.DataDirectory = {dir: '/data'};
  const handle = {
    baseline: {doc: 0, view: 0}, session: {open: false}, doc: vdoc, win: {getComputedStyle: () => ({})},
    async ready() { return true; },
    async readPages() { if (speakDuringCheck) synth.speak({text: 'oops'}); throw new Error('no pdf.js in this fake'); },
    layout: () => [{id: '#split-view', value: '', priority: ''}], viewContainers: () => [], panel: () => vdoc.body, viewerDoc: () => vdoc,
    open() {}, collapse() {}, close() {}, showTab() {}, overlay: () => ({page: 1, boxes: []}), pageNumberOf: () => 1,
    selectionPopup(params, append) { const b = vdoc.createElement('button'); b.className = 'sc-ra-selection-listen'; b.setAttribute('data-opens', 'audio'); b.textContent = 'Listen from here'; append(b); },
    readAloudState: () => reader._internalReader._state.readAloudState, speech: () => ({present: true, voices: 2, speaking: false, pending: false}),
    player: () => null, handlers: () => ({doc: [], view: [], win: []}), targets: () => ({}), count: () => ({doc: 0, view: 0}), alive: () => false, release() { calls.released = true; }};
  const service = {diagnose: (r, o) => { calls.diagnose = o; return handle; }, reserve: (r, on) => calls.reserve.push(on), setGuard: fn => calls.guard.push(fn), sessions: () => []};
  const runtime = {version: 'test', readerAssist: service, assist: {chat: async () => ''}, io: {writeUTF8: async () => {}}};
  const fileIO = {exists: io.exists, writeUTF8: async (p, text) => calls.writes.push({p, report: JSON.parse(text)})};
  return {Z, runtime, calls, reader, fileIO};
}

test('the live run opens its own background tab, measures, closes it and writes the report', async () => {
  const f = liveFake();
  const report = await Live.run(f.Z, f.runtime, {io: f.fileIO, paths: {join: (...p) => p.join('/')}, els: null, sleep: fast, after: never, paperText: PT});
  assert.deepEqual(f.calls.open, [[102, {pageIndex: 0}, {openInBackground: true, allowDuplicate: false}]]);
  assert.deepEqual(f.calls.diagnose, {fresh: true});
  assert.deepEqual(f.calls.reserve, [true, false], 'kept out of sync() while open, let go after');
  assert.equal(f.calls.closed, 1); assert.equal(f.calls.released, true);
  assert.equal(f.Z.Reader._readers.length, 0);
  assert.equal(typeof f.reader._setState, 'function', 'Zotero\'s view-state write for the tab is suppressed');
  assert.equal(f.calls.guard.at(-1), null, 'the process guard is lifted');
  assert.equal(f.calls.writes.length, 1); assert.equal(f.calls.writes[0].p, '/data/style-custom-reader-check.json');
  const steps = Object.fromEntries(report.steps.map(s => [s.name, s]));
  assert.equal(steps['a test PDF with a local file is found'].pass, true);
  assert.equal(steps['the reader opens and pdf.js renders page 1'].pass, true);
  assert.equal(steps['extraction: body found with positions, no fallback'].pass, false, 'a failure is reported, not hidden');
  assert.match(steps['re-fit: page 1 fits the viewer narrowed by the panel'].detail, /zoom is fixed at 1.5/);
  assert.equal(steps['selection popup: the listen-from-here button is offered'].pass, true);
  assert.equal(steps['Zotero Read Aloud: its state is readable'].pass, true);
  assert.equal(steps['speech: a voice is available without speaking'].pass, true);
  assert.equal(steps['cleanup: the check\'s tab is closed and forgotten'].pass, true, steps['cleanup: the check\'s tab is closed and forgotten'].detail);
  assert.equal(steps['nothing was spoken, launched, sent or written'].pass, true);
  assert.ok(report.timings.total >= 0 && 'pick' in report.timings);
  assert.ok(report.lines.every(line => /^(PASS|FAIL) /.test(line)));
});

test('any blocked call during the run fails the step that says nothing was spoken, launched, sent or written', async () => {
  const f = liveFake({speakDuringCheck: true});
  const report = await Live.run(f.Z, f.runtime, {io: f.fileIO, paths: {join: (...p) => p.join('/')}, els: null, sleep: fast, after: never, paperText: PT});
  const step = report.steps.find(s => s.name === 'nothing was spoken, launched, sent or written');
  assert.equal(step.pass, false); assert.match(step.detail, /speechSynthesis\.speak \(oops\)/);
  assert.equal(f.calls.spoke, undefined, 'the real speak was never called');
  assert.deepEqual(report.blocked, [{call: 'speechSynthesis.speak', detail: 'oops'}]);
});

test('a reader the user already has open is reused read only and never closed', async () => {
  const f = liveFake({existingReader: true});
  const report = await Live.run(f.Z, f.runtime, {io: f.fileIO, paths: {join: (...p) => p.join('/')}, els: null, sleep: fast, after: never, paperText: PT});
  assert.deepEqual(f.calls.open, []); assert.equal(f.calls.closed, 0); assert.deepEqual(f.calls.diagnose, {fresh: false});
  assert.equal(f.Z.Reader._readers.length, 1);
  assert.match(report.mode, /reused/);
  assert.equal(report.steps.some(s => /tab is closed/.test(s.name)), false);
});

test('the default self-check never opens a reader; only the flag does', async () => {
  const f = liveFake();
  assert.equal(await SelfCheck.readerCheck(f.Z, f.runtime, {}), null);
  assert.equal(await SelfCheck.readerCheck(f.Z, f.runtime, {reader: 'yes'}), null, 'only true turns it on');
  assert.deepEqual(f.calls.open, []);
  // The whole default run, against a Zotero where every reader entry point is a tripwire.
  const tripwire = new Proxy({}, {get: (t, k) => k === 'then' ? undefined : () => { throw new Error('touched ' + String(k)); }});
  const opened = [];
  const Z = {Libraries: {userLibraryID: 1}, Items: {getAll: async () => []}, getMainWindow: () => null, Prefs: tripwire, HTTP: tripwire,
    Reader: {_readers: [], open: async (...a) => { opened.push(a); }}};
  const runtime = new Proxy({version: 't', active: true, cache: {items: {}}, readerAssist: {probeAll: async () => []}}, {get: (t, k) => k in t ? t[k] : (k === 'then' ? undefined : () => { throw new Error('runtime.' + String(k)); })});
  const out = await SelfCheck.run(Z, runtime, {network: false});
  assert.deepEqual(opened, [], 'Zotero.Reader.open was never called');
  assert.equal(out.results.some(r => /real reader/.test(r.name)), false);
  // and with the flag, the same function goes to the live check
  const g = liveFake();
  const step = await SelfCheck.readerCheck(g.Z, g.runtime, {reader: true});
  assert.equal(g.calls.open.length, 1);
  assert.equal(step.name, 'the reader features work in a real reader');
  assert.equal(step.pass, false, 'the fake has no pdf.js, so extraction fails and the step says so');
  assert.match(step.detail, /reader steps failed: .*extraction/);
});

test('bootstrap reads the reader flag with the others, clears it before running, and the build packs the module', () => {
  const boot = fs.readFileSync(new URL('../bootstrap.js', import.meta.url), 'utf8');
  assert.match(boot, /reader: Zotero\.Prefs\.get\("extensions\.style-custom\.selfCheckReader", true\) === true/);
  assert.match(boot, /for \(const flag of \[[^\]]*"selfCheckReader"[^\]]*\]\) Zotero\.Prefs\.set/);
  assert.match(boot, /"selfcheck", "selfcheck-reader"/);
  assert.match(fs.readFileSync(new URL('../scripts/build.py', import.meta.url), 'utf8'), /"src\/selfcheck-reader\.js"/);
});

/* ---- reader-assist's diagnose() handle, on the real module ---------------- */

/* The account bridge, as Zotero.HTTP.request meets it: an OpenAI-shaped answer with x-bridge-provider, SSE through
   the transport's own requestObserver when stream:true, the canceller aborting it, and one log line per request in
   the bridge's own format (status 200, or 499 when the client closed). */
const BRIDGE_JSON = JSON.stringify({port: 47823, token: 'a'.repeat(40)});
const SUMMARY = '## 요약\nThe paper evolves a polymerase.\n## 핵심 결과\n- It survives 95 C (Results, p. 1)\n## 방법\nScreening.\n## 한계\n- One enzyme.\n## 다음에 읽을 것\n- Fig. 1 first.';
// The summary as the bridge streams it: a few pieces cut anywhere.
const pieces = (text, n = 6) => Array.from({length: n}, (_, i) => text.slice(Math.floor(i * text.length / n), Math.floor((i + 1) * text.length / n)));
function fakeBridge({chunks = ['Step 1: libraries were screened ', '(Methods, p. 1). ', 'Step 2: kinetics ', 'were measured.'], chunkMs = 25, summary = SUMMARY} = {}) {
  const requests = [], log = [];
  const line = (body, status) => log.push(`${new Date().toISOString()} method=POST path=/v1/chat/completions origin=none inChars=${JSON.stringify(body.messages).length} stream=${!!body.stream} provider=claude status=${status} ms=7`);
  function request(method, url, options = {}) {
    const body = JSON.parse(options.body);
    const req = {body, aborted: false};requests.push(req);
    const isSummary = /decide how to read one paper/.test(String(body.messages[0] && body.messages[0].content));
    const streamed = isSummary ? pieces(summary) : chunks;
    const listeners = {};
    const xhr = {readyState: 1, responseText: '', headers: {'x-bridge-provider': 'claude', 'content-type': body.stream ? 'text/event-stream' : 'application/json'},
      getResponseHeader(k) { return this.headers[String(k).toLowerCase()] || null; }, addEventListener(t, fn) { (listeners[t] || (listeners[t] = [])).push(fn); }};
    const fire = t => (listeners[t] || []).forEach(fn => fn());
    if (options.requestObserver) options.requestObserver(xhr);
    return new Promise((resolve, reject) => {
      let timer = null;
      if (options.cancellerReceiver) options.cancellerReceiver(() => { if (req.aborted) return; req.aborted = true; realClearTimeout(timer); line(body, 499); reject(new Error('aborted')); });
      const answer = () => ({status: 200, response: body.stream ? null : {choices: [{message: {content: summary}}]}, responseText: xhr.responseText, getResponseHeader: k => xhr.getResponseHeader(k)});
      if (!body.stream) { timer = realSetTimeout(() => { xhr.readyState = 4; fire('readystatechange'); line(body, 200); resolve(answer()); }, chunkMs); return; }
      xhr.readyState = 2; fire('readystatechange');
      let i = 0;
      const step = () => {
        if (req.aborted) return;
        if (i < streamed.length) { xhr.readyState = 3; xhr.responseText += `data: ${JSON.stringify({choices: [{delta: {content: streamed[i++]}}]})}\n\n`; fire('progress'); timer = realSetTimeout(step, chunkMs); }
        else { xhr.responseText += 'data: [DONE]\n\n'; xhr.readyState = 4; fire('readystatechange'); line(body, 200); resolve(answer()); }
      };
      timer = realSetTimeout(step, chunkMs);
    });
  }
  return {requests, log, request};
}

function readerFixture({bridge = null} = {}) {
  const {document: doc, window: win} = parseHTML('<html><head></head><body><div id="split-view"></div></body></html>');
  Object.defineProperty(win, 'setTimeout', {value: (fn, ms) => realSetTimeout(fn, ms), configurable: true, writable: true});
  Object.defineProperty(win, 'clearTimeout', {value: id => realClearTimeout(id), configurable: true, writable: true});
  Object.defineProperty(win, 'getComputedStyle', {value: () => ({fontSize: '13px', color: 'rgb(30,30,30)', backgroundColor: 'rgb(255,255,255)', display: 'block', visibility: 'visible', overflowX: 'visible', colorScheme: ''}), configurable: true});
  if (doc.defaultView !== win) Object.defineProperty(doc, 'defaultView', {configurable: true, get: () => win});
  const viewDoc = parseHTML('<html><body><div class="page" data-page-number="1"></div></body></html>').document;
  const page = {view: [0, 0, 612, 792], rotate: 0, async getTextContent() { return {items: [{str: 'We study polymerases. They are useful.', transform: [10, 0, 0, 10, 72, 680], width: 200, height: 10, fontName: 'f2'}], styles: {f2: {fontFamily: 'serif'}, f3: {fontFamily: 'sans'}}}; },
    async getOperatorList() { return {}; }, commonObjs: {has: id => id === 'f2', get: () => ({name: 'Serif'})}};
  const core = {_state: {primaryViewStats: {pageIndex: 0, pagesCount: 1}, readAloudState: {active: false, paused: false}},
    _primaryView: {_iframeWindow: {document: viewDoc, PDFViewerApplication: {pdfDocument: {numPages: 1, getPage: async () => page}}}}};
  const reader = {type: 'pdf', itemID: 11, tabID: 't1', _window: win, _iframeWindow: {document: doc, closed: false, speechSynthesis: {getVoices: () => [1, 2, 3]}}, _internalReader: core};
  const attachment = {id: 11, key: 'ATT', libraryID: 1, parentID: 10, getFilePathAsync: async () => '/lib/ATT.pdf'};
  const parent = {id: 10, getField: k => ({title: 'A paper', abstractNote: 'An abstract.'}[k] || '')};
  const touched = [], writes = [];
  const io = {exists: async () => true, stat: async () => ({size: 1000, lastModified: 5}),
    readUTF8: async p => /StyleCustomBridge\/bridge\.json$/.test(p) ? (bridge ? BRIDGE_JSON : '{}') : JSON.stringify({v: 1, summary: {}, chat: [], tr: {}}),
    writeUTF8: async p => writes.push(p), setModificationTime: async p => touched.push(p), makeDirectory: async () => {}, remove: async () => {}};
  const css = fs.readFileSync(new URL('../content/reader-assist.css', import.meta.url), 'utf8');
  const Z = {Items: {get: id => id === 11 ? attachment : id === 10 ? parent : null}, DataDirectory: {dir: '/data'}, logError() {}, Reader: {_readers: [reader]}, isMac: true,
    HTTP: {request: async (method, url, options) => /chat\/completions/.test(url) && bridge ? bridge.request(method, url, options) : ({response: css, status: 200})},
    File: {getResourceAsync: async () => css}};
  const runtime = {cache: {readerAssist: {open: true, tab: 'translate'}}, dirty: false, rootURI: 'file:///plugin/', io, paths: {join: (...p) => p.join('/'), homeDir: '/home'}, i18n: {isKorean: () => false}, t: I18N.t,
    pref: (k, d) => d, getSetting: k => k === 'aiLanguage' ? 'Korean' : undefined, setSetting: async () => {}, scheduleFlush() {}, assist: {available: () => false}};
  if (bridge) runtime.assist = Assist.create({Zotero: Z, runtime});
  const service = ReaderAssist.create({Zotero: Z, runtime});
  return {doc, win, viewDoc, reader, runtime, service, touched, writes, Z};
}

test('diagnose() on the check\'s own reader: a probe session that saves nothing, sync() keeps out, release() leaves nothing behind', async () => {
  const f = readerFixture();
  f.service.reserve(f.reader);
  f.service.sync(f.win, [f.reader], 't1'); await settle();
  assert.equal(f.service.sessions().length, 0, 'a reserved reader gets no ordinary session');
  const h = f.service.diagnose(f.reader, {fresh: true});
  assert.deepEqual(h.baseline, {doc: 0, view: 0});
  assert.equal(await h.ready(), true, 'stylesheet in');
  assert.equal(h.session.probing, true);
  assert.equal(h.panel().hidden, true, 'the remembered open state does not open a probe panel by itself');
  h.open();
  assert.equal(h.panel().hidden, false);
  // (linkedom keeps no !important priority; the value is what is compared here, Gecko's report has both)
  assert.equal(h.layout()[0].id, '#split-view'); assert.equal(h.layout()[0].value, '372px');
  h.collapse(true); assert.equal(h.layout()[0].value, '52px');
  h.collapse(false); h.showTab('listen'); h.close();
  assert.equal(h.layout()[0].value, '', 'the inset is given back');
  const pages = await h.readPages([1, 2]);
  assert.equal(pages.numPages, 1); assert.equal(pages.pages.length, 1, 'page 2 does not exist and is not read');
  assert.deepEqual(pages.fonts, {fonts: 2, named: 1, pages: 1}, 'f2 resolved to a name, f3 never reached commonObjs');
  const s = h.structure(pages.pages);
  const units = PT.readingOrder(s);
  assert.ok(units.length >= 1);
  const o = h.overlay(units[0], pages.sizes);
  assert.equal(o.page, 1); assert.ok(o.boxes.length >= 1 && o.boxes.every(b => b.left >= 0 && b.left + b.width <= 100.5));
  const made = []; h.selectionPopup({annotation: {position: {pageIndex: 0, rects: [[72, 600, 300, 612]]}}}, (...n) => made.push(...n));
  assert.equal(made[0].getAttribute('data-opens'), 'audio');
  assert.deepEqual(h.speech(), {present: true, voices: 3, speaking: false, pending: false});
  assert.equal(h.readAloudState().active, false);
  assert.ok(h.count().doc >= 2, 'panel and style are in the reader');
  h.release();
  assert.deepEqual(h.count(), {doc: 0, view: 0}, 'nothing of ours left');
  assert.equal(h.alive(), false); assert.equal(f.service.sessions().length, 0);
  f.service.sync(f.win, [f.reader], 't1'); await settle();
  assert.equal(f.service.sessions().length, 0, 'still reserved: sync does not bring a session back');
  assert.deepEqual(f.writes, [], 'no .state or .struct file written, not even on release');
  assert.deepEqual(f.touched, [], 'the cache file\'s time was not touched by the probe');
  assert.equal(f.runtime.cache.readerAssist.tab, 'translate', 'the remembered tab is unchanged');
  f.service.reserve(f.reader, false);
  f.service.sync(f.win, [f.reader], 't1'); await settle();
  assert.equal(f.service.sessions().length, 1, 'let go, the reader is an ordinary one again');
  f.service.stop();
});

test('diagnose() on the user\'s own reader puts the panel back the way it was and keeps their session', async () => {
  const f = readerFixture();
  f.service.sync(f.win, [f.reader], 't1'); await settle(20);
  const mine = f.service.sessions()[0];
  assert.ok(mine && mine.open, 'their panel was open');
  const h = f.service.diagnose(f.reader, {fresh: false});
  assert.equal(h.session, mine);
  await h.ready(); h.collapse(true); h.close();
  h.release();
  assert.equal(f.service.sessions()[0], mine); assert.equal(mine.open, true); assert.equal(mine.collapsed, false); assert.equal(mine.probing, false);
  f.service.stop();
});

test('the say fallback asks the self-check\'s guard first', () => {
  const src = fs.readFileSync(new URL('../src/reader-assist.js', import.meta.url), 'utf8');
  assert.match(src, /function spawnSay\(args,onexit\)\{\n\s*\/\/[^\n]*\n\s*if\(guard&&guard\('nsIProcess \/usr\/bin\/say'\)\)return \{kill\(\)\{\}\};/);
});

/* ---- the AI round trip (selfCheckReaderAI) -------------------------------- */

test('the bridge log is read as the bridge writes it, and a summary is judged by the sections its prompt asks for', () => {
  const text = ['2026-10-05T13:23:53.093Z method=POST path=/v1/chat/completions origin=none inChars=20 stream=true provider=claude status=200 outChars=15 ms=3866',
    '2026-10-05T13:23:53.200Z method=GET path=/health origin=none status=403 ms=2', 'garbage line',
    '2026-10-05T13:24:00.000Z method=POST path=/v1/chat/completions origin=null status=499 ms=40'].join('\n');
  const all = Live.parseBridgeLog(text);
  assert.deepEqual(all.map(e => [e.origin, e.status]), [['none', '200'], ['null', '499']], 'health probes and noise are left out');
  assert.equal(Live.parseBridgeLog(text, {since: Date.parse('2026-10-05T13:23:55Z')}).length, 1);
  const heads = Live.headingsOf(PC.summaryPrompt('Korean'));
  assert.deepEqual(heads, ['요약', '핵심 결과', '방법', '한계', '내 연구와의 관계', '다음에 읽을 것']);
  assert.deepEqual(Live.summaryShape(SUMMARY, heads, {PC, pages: 3}), {found: heads.filter(h => h !== '내 연구와의 관계'), missing: [], findingCitations: 1, ok: true}, 'the library section is optional');
  const uncited = Live.summaryShape(SUMMARY.replace(' (Results, p. 1)', ''), heads, {PC, pages: 3});
  assert.equal(uncited.ok, false); assert.equal(uncited.findingCitations, 0);
  assert.deepEqual(Live.summaryShape('## 요약\nx', heads, {PC}).missing, ['핵심 결과', '방법', '한계']);
});

test('one allowance lets exactly one AI call through; the next is blocked and counted', async () => {
  const spies = Live.createSpies();
  const assist = {paperSummary: async () => 'ok', chat: async () => 'ok'};
  Live.guards(spies, {Zotero: {HTTP: {request: async () => ({})}}, runtime: {assist}, service: null});
  await assert.rejects(assist.paperSummary({}), /blocked/);
  spies.allow('assist.paperSummary', 1);
  assert.equal(await assist.paperSummary({}), 'ok');
  await assert.rejects(assist.paperSummary({}), /blocked/, 'the allowance was for one call');
  await assert.rejects(assist.chat([]), /blocked/, 'and for that entry point only');
  assert.deepEqual(spies.passed.map(p => p.call), ['assist.paperSummary']);
  assert.deepEqual(spies.violations.map(v => v.call), ['assist.paperSummary', 'assist.paperSummary', 'assist.chat']);
  spies.allow('assist.chat', 2); assert.equal(spies.revoke('assist.chat'), 2, 'an allowance not used is taken back');
  spies.restore();
});

test('the AI probe uses the panel\'s own summary and chat, saves nothing, and Stop ends the request with nothing after it', async () => {
  const bridge = fakeBridge({chunks: Array.from({length: 30}, (_, i) => i === 1 ? '(Methods, p. 1) ' : `piece ${i} `)});
  const f = readerFixture({bridge});
  await settle(10);
  const h = f.service.diagnose(f.reader, {fresh: true});
  await h.ready();
  assert.deepEqual(h.ai.status(), {available: true, source: 'bridge', provider: 'claude', label: Assist.BRIDGE_LABEL.claude});
  const s = await h.ai.summary();
  assert.equal(s.state, 'done'); assert.equal(s.text, SUMMARY);
  assert.equal(bridge.requests.length, 1); assert.equal(bridge.requests[0].body.stream, true, 'the summary streams');
  assert.ok(s.firstMs !== null && s.firstMs < s.ms, 'the first text shows before the whole summary: ' + JSON.stringify({firstMs: s.firstMs, ms: s.ms}));
  assert.match(bridge.requests[0].body.messages[0].content, /## 핵심 결과/, 'the panel\'s own summary prompt');
  const a = await h.ai.ask('methods');
  assert.equal(bridge.requests.length, 2); assert.equal(bridge.requests[1].body.stream, true);
  assert.equal(bridge.requests[1].body.messages.at(-1).content, PC.quickPrompt('methods', I18N.t).question, 'the quick prompt\'s own question');
  assert.ok(a.firstMs !== null && a.firstMs < a.ms, JSON.stringify(a));
  assert.equal(Live.citationsIn(a.content, PC, h.ai.pages()), 1);
  const stop = await h.ai.ask('methods', {stopAfterFirst: true, settleMs: 300});
  assert.equal(stop.stopped, true); assert.equal(bridge.requests[2].aborted, true, 'the canceller reached the transport');
  assert.ok(stop.endAfterStopMs < 2000); assert.equal(stop.lengthAfter, stop.lengthAtStop, 'nothing arrived after Stop');
  assert.equal(stop.busy, false);
  assert.deepEqual(bridge.log.map(l => /status=(\d+)/.exec(l)[1]), ['200', '200', '499']);
  assert.ok(h.session.data.chat.length >= 2, 'the conversation is in the session meanwhile');
  h.ai.restore();
  assert.deepEqual(h.session.data.chat, []); assert.deepEqual(h.session.data.summary, {});
  assert.deepEqual(f.writes, [], 'no summary, chat or structure written to the cache');
  assert.deepEqual(f.touched, []);
  h.release(); f.service.stop();
});

/* The whole live run with the AI step: the check's Zotero (liveFake) around the real panel and the real assist. */
function aiRun({ai = true, bridgeOptions = {}, deaf = false} = {}) {
  const bridge = fakeBridge(bridgeOptions);
  if (deaf) { const real = bridge.request; bridge.request = (m, u, o) => real(m, u, {...o, cancellerReceiver: null}); }
  const f = readerFixture({bridge});
  const g = liveFake();
  g.Z.HTTP = f.Z.HTTP;   // one transport: the guard and the bridge watch sit on what assist.js calls
  const service = {diagnose: (r, o) => f.service.diagnose(f.reader, o), reserve: () => {}, setGuard: fn => f.service.setGuard(fn), sessions: () => f.service.sessions()};
  f.runtime.readerAssist = service; f.runtime.version = 'test';
  const reports = [];
  const fileIO = {exists: async () => true, readUTF8: async p => p === '/logs/bridge.log' ? bridge.log.join('\n') : '', writeUTF8: async (p, text) => reports.push(JSON.parse(text))};
  const run = () => Live.run(g.Z, f.runtime, {io: fileIO, paths: {join: (...p) => p.join('/')}, els: null, sleep: fast, after: never, paperText: PT, ai, bridgeLog: '/logs/bridge.log'});
  return {bridge, f, g, run, reports};
}

test('with the AI flag the live run makes exactly three AI calls, each its own line, and writes nothing', async () => {
  const t = aiRun({bridgeOptions: {chunks: Array.from({length: 120}, (_, i) => i === 1 ? '(Methods, p. 1) ' : `piece ${i} `)}});
  await settle(10);
  const report = await t.run();
  const steps = Object.fromEntries(report.steps.map(s => [s.name, s]));
  for (const name of ['AI status: the account connection is available', 'AI summary: one request through the panel\'s summary path', 'AI chat: one methods question with page citations',
    'bridge log: both requests arrived with status 200', 'AI stop: Stop ends the request within 2 s and nothing more arrives', 'AI accounting: three calls, nothing else'])
    assert.equal(steps[name] && steps[name].pass, true, name + ': ' + (steps[name] && steps[name].detail));
  assert.equal(t.bridge.requests.length, 3);
  assert.deepEqual(report.ai.calls, ['assist.paperSummary', 'assist.chat', 'assist.chat']);
  assert.deepEqual(report.ai.origins, ['none'], 'the origin type Zotero sends is recorded');
  assert.equal(report.ai.summary.provider, 'claude'); assert.equal(report.ai.summary.sections.length, 5); assert.equal(report.ai.summary.head, SUMMARY.slice(0, 300));
  assert.equal(report.ai.summary.stream, true); assert.ok(report.ai.summary.firstTextMs !== null);
  assert.match(steps['AI summary: one request through the panel\'s summary path'].detail, /first text in the panel \d+ ms \(streamed\)/);
  assert.equal(report.ai.chat.stream, true); assert.ok(report.ai.chat.firstTextMs !== null); assert.equal(report.ai.chat.citations, 1);
  assert.equal(report.ai.stop.log.status, '499'); assert.ok(report.ai.stop.httpEndAfterStopMs <= 2000);
  assert.match(steps['AI accounting: three calls, nothing else'].detail, /3 AI call\(s\) let through \(paperSummary, chat, chat\), 3 request\(s\) to the bridge, 0 blocked/);
  assert.equal(steps['nothing was spoken, launched, sent or written'].pass, true, steps['nothing was spoken, launched, sent or written'].detail);
  assert.deepEqual(t.f.writes, [], 'summary, chat and structure caches untouched');
  assert.deepEqual(t.f.touched, []);
  assert.equal(t.reports.length, 1, 'only the report file was written');
  // and the guards are back: a further AI call is not made (the assist entry points are the real ones again)
  assert.equal(typeof t.f.runtime.assist.chat, 'function');
  t.f.service.stop();
});

test('without the AI flag, or without the reader flag, no AI call is made', async () => {
  const t = aiRun({ai: false});
  await settle(10);
  const report = await t.run();
  assert.equal(t.bridge.requests.length, 0);
  assert.equal(report.steps.some(s => /^AI |bridge log/.test(s.name)), false);
  assert.deepEqual(report.ai, {asked: false});
  t.f.service.stop();
  // through the self-check's own gate
  const u = aiRun();
  await settle(10);
  assert.equal(await SelfCheck.readerCheck(u.g.Z, u.f.runtime, {reader: false, readerAI: true}), null, 'the AI flag alone opens nothing');
  await SelfCheck.readerCheck(u.g.Z, u.f.runtime, {reader: true});
  assert.equal(u.bridge.requests.length, 0, 'the reader flag alone makes no AI call');
  assert.equal(u.g.calls.open.length, 1);
  u.f.service.stop();
  const boot = fs.readFileSync(new URL('../bootstrap.js', import.meta.url), 'utf8');
  assert.match(boot, /readerAI: Zotero\.Prefs\.get\("extensions\.style-custom\.selfCheckReader", true\) === true\s*&& Zotero\.Prefs\.get\("extensions\.style-custom\.selfCheckReaderAI", true\) === true/);
  assert.match(boot, /"selfCheckReader", "selfCheckReaderAI"\]\) Zotero\.Prefs\.set/);
});

test('a Stop the bridge never hears fails the stop line (no 499), and the panel still shows nothing after Stop', async () => {
  // The bridge ignores the canceller: the request runs on to its end and is logged 200, not 499.
  const t = aiRun({deaf: true, bridgeOptions: {chunks: Array.from({length: 20}, (_, i) => i === 1 ? '(Methods, p. 1) ' : `piece ${i} `), chunkMs: 20}});
  await settle(10);
  const report = await t.run();
  const stop = report.steps.find(s => s.name === 'AI stop: Stop ends the request within 2 s and nothing more arrives');
  assert.equal(stop.pass, false);
  assert.match(stop.detail, /did not log a 499/);
  assert.equal(t.bridge.requests[2].aborted, false);
  assert.equal(report.ai.stop.lengthAfter2s, report.ai.stop.lengthAtStop, 'the panel itself shows nothing after Stop');
  t.f.service.stop();
});

test('a report with a value JSON.stringify refuses is still written, and a write that fails is said out loud', () => {
  /* The run of 2026-11-28 ended with "→ /Users/.../style-custom-reader-check.json" and no such file:
     one live object in a step's data defeated JSON.stringify, the throw was caught, and the only
     record of it was a field nobody printed. The numbers are the point of the check. */
  const node = {nodeType: 1, nodeName: 'DIV'};
  const report = {steps: [{name: 'one', pass: true}], data: {el: node, later: Promise.resolve(1), how: () => 1}};
  report.data.self = report;
  assert.throws(() => JSON.stringify(report), /circular|Converting/i);
  const written = Live.safeJSON(report);
  const back = JSON.parse(written);
  assert.equal(back.steps[0].name, 'one');
  assert.equal(back.data.el, '[node DIV]');
  assert.equal(back.data.later, '[promise]');
  assert.equal(back.data.self, '[circular]');
  assert.match(back.data.how, /^\[function/);
  // And selfcheck.js says so when the write itself fails, rather than naming a path that is not there.
  const source = fs.readFileSync(new URL('../src/selfcheck.js', import.meta.url), 'utf8');
  assert.match(source, /report\.writeError \? ' \(NOT WRITTEN: ' \+ report\.writeError \+ '\)' : ''/);
});

test('a hidden window is waited for, and if it stays hidden the check says pdf.js painted nothing instead of blaming the panel', async () => {
  /* The house rule starts Zotero with `open -gj`, hidden. A hidden window runs no refresh driver, so
     pdf.js never gets the animation frame it asks for to finish a page (pdf.mjs
     InternalRenderTask._scheduleNext) and #renderTextLayer() — which only runs once the canvas is
     done — never runs. Three steps read that text layer. They used to read "the panel drew no link";
     now the check waits for the window, and says which it was. */
  let reads = 0;
  const shown = f => {
    const vdoc = f.reader._internalReader._primaryView._iframeWindow.document;
    Object.defineProperty(vdoc, 'hidden', {configurable: true, get() { reads++; return reads <= 4; }});
    return vdoc;
  };
  const f = liveFake();
  shown(f);
  const report = await Live.run(f.Z, f.runtime, {io: f.fileIO, paths: {join: (...p) => p.join('/')}, els: null, sleep: fast, after: never, paperText: PT});
  assert.ok(reads > 4, `the window was polled until it was shown (${reads} reads)`);
  assert.equal(typeof report.waitedForWindow, 'number', 'and how long it waited is in the report');
  const step = report.steps.find(s => /^render:/.test(s.name));
  assert.ok(step, 'the run has a step for what pdf.js laid out');
  // linkedom gives every box no size, so no span counts here; what is checked is that the check
  // stopped waiting once the window was shown and measured it rather than excusing itself.
  assert.match(step.detail, /document\.hidden false/, 'it measured a shown window');
  assert.doesNotMatch(step.detail, /bring Zotero to the front/, 'and did not blame a hidden window for it');

  // A window that never comes back: the step fails, and names the reason and what to do about it.
  const g = liveFake();
  const vdoc = g.reader._internalReader._primaryView._iframeWindow.document;
  Object.defineProperty(vdoc, 'hidden', {configurable: true, get: () => true});
  for (const el of vdoc.querySelectorAll('.textLayer')) el.remove();
  const stuck = await Live.run(g.Z, g.runtime, {io: g.fileIO, paths: {join: (...p) => p.join('/')}, els: null, sleep: fast, after: never, paperText: PT, windowWaitMs: 1000});
  const blocked = stuck.steps.find(s => /^render:/.test(s.name));
  assert.equal(blocked.pass, false, 'nothing laid out is not a pass');
  assert.match(blocked.detail, /requestAnimationFrame/, 'the detail names the mechanism');
  assert.match(blocked.detail, /bring Zotero to the front/, 'and the one thing that would fix the measurement');
  assert.ok(stuck.notes.some(n => /window was hidden/.test(n)), 'and the report carries the note');
});

test('safeJSON survives Gecko DeadObject proxies that throw on every trap including toJSON', () => {
  /* After cleanup() closes the check's reader tab, any cross-compartment object still held inside
     report becomes a Gecko DeadObject proxy that throws TypeError("can't access dead object") on
     EVERY operation — including JSON.stringify's own pre-replacer `toJSON` lookup. */
  const die = () => { throw new TypeError("can't access dead object"); };
  const dead = new Proxy({}, {
    get: die, ownKeys: die, getOwnPropertyDescriptor: die, getPrototypeOf: die, has: die
  });
  assert.throws(() => JSON.stringify({dead}), /can't access dead object/);
  const report = {
    version: '0.59.64',
    steps: [{name: 'fit', pass: true, data: {rect: dead, list: [1, dead, {nested: dead}], ok: 42}}],
    topDead: dead
  };
  const text = Live.safeJSON(report);
  const parsed = JSON.parse(text);
  assert.equal(parsed.version, '0.59.64');
  assert.equal(parsed.topDead, '[dead object]');
  assert.equal(parsed.steps[0].data.rect, '[dead object]');
  assert.deepEqual(parsed.steps[0].data.list, [1, '[dead object]', {nested: '[dead object]'}]);
  assert.equal(parsed.steps[0].data.ok, 42);
});

test('the page whose text the links are drawn on is the one pdf.js is left looking at', async () => {
  /* Two live runs in a row said "0 page(s) with text laid out" on a document whose page 1 had just
     been laid out with 45 spans. The helper asked for three pages, scrolling to each in turn, and
     pdf.js lets go of the layers of a page it is no longer looking at — so the links were drawn over
     a page whose text layer had been thrown away a moment earlier. The mentions are in the body, so
     one page is asked for: the body page, and the viewer is left on it. */
  const f = liveFake();
  const handle = f.runtime.readerAssist.diagnose(f.reader, {});
  handle.figures = async () => ({list: [{label: 'Fig. 1', number: 1, page: 3}, {label: 'Fig. 2', number: 2, page: 4}, {label: 'Fig. 3', number: 3, page: 6}], atEnd: true});
  handle.drawLinks = async () => 0;
  handle.linkSample = () => [];
  const view = f.reader._internalReader._primaryView._iframeWindow;
  for (const el of view.document.querySelectorAll('.textLayer')) el.remove();
  const asked = [], wentTo = [];
  const states = new Map();
  view.PDFViewerApplication.pdfDocument.getPage = async n => ({n});
  const pdfViewer = {
    currentScaleValue: '1.5', currentScale: 1.5, pagesCount: 8, _page: 1,
    get currentPageNumber() { return this._page; },
    set currentPageNumber(n) { this._page = n; wentTo.push(n); },
    getPageView: i => { const n = i + 1; if (!states.has(n)) states.set(n, {renderingState: 0, pdfPage: null, setPdfPage(p) { this.pdfPage = p; }}); return states.get(n); },
    renderingQueue: {renderView(pv) { asked.push([...states].find(([, v]) => v === pv)[0]); pv.renderingState = 1; }},
    forceRendering() {}
  };
  view.PDFViewerApplication.pdfViewer = pdfViewer;
  await Live.run(f.Z, f.runtime, {io: f.fileIO, paths: {join: (...p) => p.join('/')}, els: null, sleep: fast, after: never, paperText: PT, windowWaitMs: 0});
  assert.ok(asked.length, 'pdf.js was asked for a page');
  assert.deepEqual([...new Set(asked)], [1], `only the body page is asked for (asked ${asked.join(', ')})`);
  assert.deepEqual([...new Set(wentTo)].filter(n => n !== 1), [], `and the viewer is never scrolled off it (went to ${wentTo.join(', ') || 'nowhere'})`);
  assert.equal(pdfViewer.currentPageNumber, 1, 'it is left looking at the page the links were drawn on');
});

test('three links that are all reference citations is not a figure link: the step says so instead of passing on the count', async () => {
  /* The live run of 2026-11-28 15:33 passed this step on "3 link(s) on the pages laid out" while not
     one of the three was a figure link — drawFigureLinks counts the citation links it draws in the
     same total, and the page it had laid out (the title page) names no figure at all. Figure links
     are counted on their own now, and the page asked for is the one the extracted text says names a
     figure first. */
  const f = liveFake();
  const handle = f.runtime.readerAssist.diagnose(f.reader, {});
  handle.figures = async () => ({list: [{label: 'Fig. 1', number: 1, page: 3}], atEnd: true});
  handle.drawLinks = async () => 3;      // three links drawn — all of them reference citations
  handle.linkSample = () => [];          // and not one figure link among them
  const report = await Live.run(f.Z, f.runtime, {io: f.fileIO, paths: {join: (...p) => p.join('/')}, els: null, sleep: fast, after: never, paperText: PT, windowWaitMs: 0});
  const step = report.steps.find(s => s.name.startsWith('figures: the paper'));
  assert.ok(step, 'the step ran');
  assert.equal(step.pass, false, 'a count of three citation links is not a figure link');
  assert.match(step.detail, /0 figure link\(s\) of 3 link\(s\) in all/, 'the figure links are counted on their own');

  // One real figure link passes, and its size is reported.
  const g = liveFake();
  const h2 = g.runtime.readerAssist.diagnose(g.reader, {});
  h2.figures = async () => ({list: [{label: 'Fig. 2', number: 2, page: 4}], atEnd: true});
  h2.drawLinks = async () => 3;
  h2.linkSample = () => [{figure: '2', w: 44, h: 11}];
  const ok = await Live.run(g.Z, g.runtime, {io: g.fileIO, paths: {join: (...p) => p.join('/')}, els: null, sleep: fast, after: never, paperText: PT, windowWaitMs: 0});
  const good = ok.steps.find(s => s.name.startsWith('figures: the paper'));
  assert.match(good.detail, /1 figure link\(s\) of 3 link\(s\) in all/);
  assert.match(good.detail, /fig 2 44x11/);
});

test('a page never laid out, a page with no figure link, and a link with no size are three different answers', () => {
  /* The run of 2026-11-28 15:48 said "page 2 names a figure and got no figure link" when page 2 had
     never been laid out at all — it asked whether ANY page had text rather than the page it had
     asked for. Reading that as a broken feature is exactly the mistake the numbers are there to
     prevent. */
  const P = Live.figureLinkProblems;
  assert.deepEqual(P({names: 2, laid: 45, figureLinks: [{figure: '1', w: 44, h: 11}], drawn: 4}), [],
    'a figure link with a size on the page that names it is the whole feature working');

  const nothingNamed = P({names: null, laid: 0, figureLinks: [], drawn: 3});
  assert.match(nothingNamed[0], /never names a figure/);

  const notLaidOut = P({names: 2, laid: 0, figureLinks: [], drawn: 3, hidden: true});
  assert.match(notLaidOut[0], /p\. 2 .*never finished laying it out/);
  assert.match(notLaidOut[0], /window is hidden/, 'and why, when that is the reason');
  assert.doesNotMatch(notLaidOut[0], /got no figure link/, 'not reported as the feature failing');
  assert.doesNotMatch(P({names: 2, laid: 0, figureLinks: [], drawn: 3, hidden: false})[0], /window is hidden/);

  const broken = P({names: 2, laid: 45, figureLinks: [], drawn: 3});
  assert.match(broken[0], /page 2 is laid out \(45 spans\) and got no figure link \(3 link\(s\) of any kind\)/,
    'a laid-out page with citation links but no figure link is the feature failing');

  const flat = P({names: 2, laid: 45, figureLinks: [{figure: '1', w: 44, h: 0}], drawn: 1});
  assert.match(flat[0], /has no size \(44x0\)/);
});

test('a page the links are read from needs the tab selected, and only while Zotero has no focus', async () => {
  /* Zotero deactivates a reader tab nobody is looking at, so pdf.js has no visible page to render and
     forceRendering() finds nothing to do. Page 1 is laid out when the document loads; every page
     asked for afterwards — p. 2, where this paper first says "Fig. 1" — needs the tab to be the
     selected one. Under the same guard the step above already uses: never while the reader is in it. */
  const away = liveFake({focused: false});
  const h1 = away.runtime.readerAssist.diagnose(away.reader, {});
  h1.figures = async () => ({list: [{label: 'Fig. 1', number: 1, page: 3}], atEnd: true});
  h1.drawLinks = async () => 0;
  h1.linkSample = () => [];
  const left = await Live.run(away.Z, away.runtime, {io: away.fileIO, paths: {join: (...p) => p.join('/')}, els: null, sleep: fast, after: never, paperText: PT, windowWaitMs: 0});
  assert.ok(away.calls.selected.includes('tab-check'), `the check's own tab was given the stage (selected ${away.calls.selected.join(', ') || 'nothing'})`);
  assert.ok(left.notes.some(n => /tab was selected while Zotero had no focus/.test(n)), 'and the report says so');
  assert.equal(away.calls.selected.at(-1), 'zotero-pane', 'the tab that was there is put back');

  // The reader is in Zotero: nothing is selected, whatever it costs the measurement.
  const here = liveFake({focused: true});
  const h2 = here.runtime.readerAssist.diagnose(here.reader, {});
  h2.figures = async () => ({list: [{label: 'Fig. 1', number: 1, page: 3}], atEnd: true});
  h2.drawLinks = async () => 0;
  h2.linkSample = () => [];
  await Live.run(here.Z, here.runtime, {io: here.fileIO, paths: {join: (...p) => p.join('/')}, els: null, sleep: fast, after: never, paperText: PT, windowWaitMs: 0});
  assert.ok(!here.calls.selected.includes('tab-check'), `nothing was selected under the reader's hands (selected ${here.calls.selected.join(', ') || 'nothing'})`);
});

/* A page 1 of made-up text: pieces side by side on lines, a number small and raised. A number with * has a link,
   and ~ is a space of no width. */
const pageOne = lines => {
  const spans = [], links = [];
  lines.forEach((texts, row) => { let left = 40; for (const raw of texts) {
    if (raw === '~') { spans.push({text: ' ', rect: {left, top: 20 + row * 20, right: left, bottom: 32 + row * 20, width: 0, height: 12}}); continue; }
    const text = raw.replace(/\*$/, ''), small = /^\s*\d/.test(text), top = 20 + row * 20 - (small ? 2 : 0), width = Math.max(3, text.length * 5), height = small ? 7 : 12;
    const rect = {left, top, right: left + width, bottom: top + height, width, height};
    const from = left + (text.length - text.trimStart().length) * 5, to = left + text.trimEnd().length * 5;
    spans.push({text, rect, ink: text.trim() ? {...rect, left: from, right: Math.max(from + 3, to), width: Math.max(3, to - from)} : rect}); if (text !== raw) links.push(rect); left += width;
  } });
  return [spans, links, [1, 2, 3, 4, 5, 6, 7, 8, 9]];
};
test('the raised numbers of page 1 are read from its shapes: which stand in the text, which beside an author or before an address', () => {
  const read = lines => Live.raisedNumbers(...pageOne(lines));
  assert.deepEqual(read([['Moss grows on stone', '1*', '. It drinks the rain', '2,3', ' and keeps it']]), {cited: 2, missed: ['2,3'], named: []});
  // Authors, with a hyphen or a small word in the name, in one piece or in many.
  assert.deepEqual(read([['Mira Fenwick', '1', ', Gu-rong Bax', '2*', ' & Ina', ' ', 'della Fonte', '3*']]).named, ['2', '3']);
  assert.deepEqual(read([['Mira Fenwick', '1', ', Sol p', 'ark', '2', ', Otto Brandel', '3']]), {cited: 0, missed: [], named: []}, 'a name cut in pieces is not a word of the text');
  // An address has its number in front; a citation after "ref." or a full stop is no address.
  assert.deepEqual(read([['Institute of Moss, Norland. ', '2*', 'School of Ferns', ' ', '3*', 'Fern College']]).named, ['2', '3']);
  assert.deepEqual(read([['by hand (ref. ', '4*', '). In the Northern Hills.', '5*', ' The moss']]).named, []);
  assert.deepEqual(read([['found in the Northern States.', '6 *', 'Moss grows']]).named, [], 'nor is one that stands right after the word before it');
  assert.deepEqual(read([['It was seen by Mira Fenwick', '4*', ', then by Otto Brandel', '5*', '.']]).named, [], 'people named in a sentence');
  assert.deepEqual(read([['(Moss–Fern)', '4*'], ['(Fern–Moss)', '5*']]).named, [], 'short names in brackets');
  assert.deepEqual(read([['P=0.04; I', '2*', '=0%, CI 0.5; P=0.06; I', '2*', '=0%']]).named, [], 'nor are the letters of a formula');
  assert.deepEqual(read([['Mosses hold water', '4*'], ['Mosses hold water', '4']]).missed, ['4'], 'a link is the one of its own line');
  // A program named in the text can look like a name, but it stands alone.
  assert.deepEqual(read([['tools such as mossfinder', '4*', ', ', 'Moss Prospector', '5*', ' and leafcount', '6*']]).named, []);
  // A space of no width says nothing: what is seen does. The number stands at the word before it, or at the one after.
  assert.deepEqual(read([['Mosses', '~', 'sleep.', '~', '4', '~', ' Rain', '~', 'wakes', '~', 'them,', '~', '5*', '~', ' and']]), {cited: 2, missed: ['4'], named: []});
  assert.deepEqual(read([['Moss Hall, Norland.', '~', ' 2*', '~', 'School of Ferns']]).named, ['2']);
  assert.deepEqual(read([['the work was paid by the state.'], ['1', 'Present address of the moss']]).missed, [], 'a footnote begins its line');
  assert.deepEqual(read([['kept for many weeks.', '1', '-', '3', ' The moss']]).missed, [], 'a range in pieces has never had a link');
  assert.deepEqual(read([['Mosses hold water ', '4', ' Moss Hall is old']]), {cited: 1, missed: ['4'], named: []}, 'as far from the one as from the other');
  const near = pageOne([['Mosses hold water', '4', 'Moss']]); near[0][0].ink.right -= 1;
  assert.deepEqual(Live.raisedNumbers(...near).missed, ['4'], 'a hair is no gap');
  // Where the letters of a piece are, without the spaces in it.
  const {document} = parseHTML('<span> moss </span>'), node = document.querySelector('span');
  node.getBoundingClientRect = () => ({left: 40, top: 20, width: 60, height: 12});
  document.createRange = () => { let from, to; return {setStart(n, at) { from = at; }, setEnd(n, at) { to = at; }, getBoundingClientRect: () => ({left: 40 + from * 10, top: 20, width: (to - from) * 10, height: 12})}; };
  const {rect, ink} = Live.pieceOf(node);
  assert.deepEqual([rect.left, rect.right, ink.left, ink.right], [40, 100, 50, 90]);
  // Small capitals: the first letter of a name is a piece of its own.
  assert.deepEqual(read([['m', 'ira ', 'f', 'enwick', '1*', ', Otto ', 'b', 'randel', '2', ' and', ' Ina ', 'c', 'alloway', '3*']]), {cited: 0, missed: [], named: ['1', '3']});
  // Korean has no capitals: a sentence ends in "다.", and an ending can follow the number.
  assert.deepEqual(read([['이끼는 자란다.', '4', ' 새로운 안내서', '5', '는 두껍다. 홍이끼', '6', ', 솔이끼', '7', ',']]).missed, ['4', '5']);
  // Numbers beyond the reference list, and numbers of the size of the text, name nothing in it.
  assert.equal(read([['pages of moss', '44', 'more moss', '45']]).cited, 0);
  const [spans, links] = pageOne([['pages of moss', '4']]); spans[1].rect.height = 12;
  assert.equal(Live.raisedNumbers(spans, links, [4]).cited, 0);
});

test('the raised reference numbers of page 1 are counted on their own and one is pressed; a page without any says so', async () => {
  /* 0.59.79 took these links away on page 1 of many papers and every step still passed. */
  const NAME = 'references: a raised number in the text of page 1';
  const bracket = {label: '[1]', numbers: [1], node: 'bracket'};
  const GOOD = [['Moss grows on stone', '5–7*', '. It drinks the rain', '2*']];
  const go = async ({lines = GOOD, other = [bracket], opens = [5, 6, 7], closes = true, selected = '', already = false} = {}) => {
    const f = liveFake(), handle = f.runtime.readerAssist.diagnose(f.reader, {});
    handle.session = {...handle.session, refs: Array.from({length: 9}, (_, i) => ({num: i + 1}))};
    const vdoc = f.reader._internalReader._primaryView._iframeWindow.document, layer = vdoc.querySelector('.textLayer');
    let open = already, drawn = false; const pressed = [];
    const place = (node, rect) => { node.getBoundingClientRect = () => rect; return node; };
    place(layer.querySelector('span'), {left: 0, top: 0, right: 90, bottom: 12, width: 90, height: 12});
    const [spans, rects] = pageOne(lines || []);
    if (!lines) layer.textContent = '';
    for (const s of spans) { const span = vdoc.createElement('span'); span.textContent = s.text; layer.appendChild(place(span, s.rect)); }
    const raised = rects.map(rect => { const label = spans.find(s => s.rect === rect).text.trim(); return {label, numbers: label === '5–7' ? [5, 6, 7] : label.split(',').map(Number), node: place(vdoc.createElement('div'), rect)}; });
    vdoc.defaultView.getSelection = () => ({toString: () => selected});
    handle.figures = async () => ({list: [], atEnd: false});
    handle.drawLinks = async () => 0;
    handle.redrawLinks = async () => { drawn = true; return raised.length; };
    handle.citationLinks = page => page === 1 && drawn ? [...other, ...raised] : [];
    handle.pressLink = (number, node) => { pressed.push(raised.findIndex(link => link.node === node)); open = opens.length > 0; return {pressed: true}; };
    handle.citationState = () => ({open, numbers: open ? opens : []});
    handle.closeCitation = () => { if (closes) open = false; };
    const report = await Live.run(f.Z, f.runtime, {io: f.fileIO, paths: {join: (...p) => p.join('/')}, els: null, sleep: fast, after: never, paperText: PT, windowWaitMs: 0});
    return {step: report.steps.find(s => s.name.startsWith(NAME)), pressed, open};
  };
  const good = await go();
  assert.equal(good.step.pass, true, good.step.detail);
  assert.match(good.step.detail, /2 raised reference number\(s\) linked \(5–7 · 2\), 1 other reference link\(s\), 2 small number\(s\)/);
  assert.match(good.step.detail, /pressed 5–7: reference 5, 6, 7 opened and closed/);
  assert.deepEqual(good.pressed, [0], 'one raised number is pressed, once');
  assert.equal(good.open, false, 'nothing is left open');
  assert.match((await go({opens: [9]})).step.detail, /pressing 5–7 opened reference 9/);
  assert.equal((await go({opens: [9]})).step.pass, false);
  assert.match((await go({opens: []})).step.detail, /pressing 5–7 opened nothing/);
  assert.equal((await go({closes: false})).step.pass, false, 'a popover that stays is a failure');
  const none = await go({lines: []});
  assert.equal(none.step.pass, true);
  assert.match(none.step.detail, /no raised reference number in the text of page 1/);
  assert.deepEqual(none.pressed, []);
  // What 0.59.79 did, and what the first 0.59.80 did to some papers: numbers of the text without a link, all of them or a part.
  const TEXT = ['Moss grows on stone', '1', '. It drinks the rain', '2,3', ' and keeps it for weeks', '4–6'];
  const lost = await go({lines: [TEXT]});
  assert.equal(lost.step.pass, false);
  assert.match(lost.step.detail, /3 raised numbers in the text of page 1 have no link \(1 · 2,3 · 4–6\)/);
  const partly = await go({lines: [TEXT, ['while ferns stand above', '5–7*', ' and look on']]});
  assert.equal(partly.step.pass, false, 'one link does not speak for the others');
  assert.match(partly.step.detail, /3 raised numbers .* have no link .* pressed 5–7/);
  const marks = await go({lines: [[...TEXT.slice(0, 4), ' while ferns stand above', '5–7*']]});
  assert.equal(marks.step.pass, true, 'two can be footnote marks: ' + marks.step.detail);
  // An author with a link, though the text has all of its own.
  const author = await go({lines: [['Mira Fenwick', '1', ', Gu-rong Bax', '2*'], ...GOOD]});
  assert.equal(author.step.pass, false);
  assert.match(author.step.detail, /the number of an author or an address has a link \(2\)/);
  // The owner's own paper: with text selected or a reference open, nothing is pressed or closed.
  const reading = await go({selected: 'moss'});
  assert.equal(reading.step.pass, true, reading.step.detail);
  assert.match(reading.step.detail, /not pressed: text is selected in the paper/);
  assert.deepEqual(reading.pressed, []);
  const open = await go({already: true});
  assert.equal(open.step.pass, true, open.step.detail);
  assert.match(open.step.detail, /not pressed: a reference is already open/);
  assert.deepEqual([open.pressed, open.open], [[], true], 'the reference the owner has open stays open');
  // Names and addresses are not words of the text.
  const cover = await go({lines: [['Mira Fenwick', '1,2', ', Otto Brandel', '2', ', Ines Calloway', '3'], ['Institute of Moss, Norland. ', '2', 'School of Ferns ', '3', 'Fern College']]});
  assert.equal(cover.step.pass, true, cover.step.detail);
  // No text laid out says nothing about the links, so it is not a pass.
  const blank = await go({lines: null});
  assert.equal(blank.step.pass, false);
  assert.match(blank.step.detail, /laid out no text on page 1/);
});
