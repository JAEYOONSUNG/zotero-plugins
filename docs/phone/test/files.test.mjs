/* Where a paper's PDF is, and how it is fetched. Nothing here touches a network or a phone: the
   Dropbox client is given its own fetch and its own storage. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {dropboxPath, fileSource, headerArg, createDropbox, returningCode, paperFile, DROPBOX, DEFAULT_BASE} from '../files.js';
import * as F from '../files.js';

const BASE = '/0.Personal folder/0. Zotero';
const linked = (path, extra = {}) => ({key: 'ATT1', data: {key: 'ATT1', itemType: 'attachment', linkMode: 'linked_file', contentType: 'application/pdf', path, ...extra}});
const stored = () => ({key: 'ATT2', data: {key: 'ATT2', itemType: 'attachment', linkMode: 'imported_file', contentType: 'application/pdf', filename: 'a.pdf'}});

/* localStorage, as a Map. */
function fakeStore(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {getItem: k => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, v), removeItem: k => map.delete(k), map};
}
const bytes = n => new Uint8Array(n).fill(7).buffer;

test('a Zotero linked path becomes the path Dropbox knows the file by', () => {
  assert.equal(dropboxPath('attachments:Defense system/s41564.pdf', BASE), `${BASE}/Defense system/s41564.pdf`);
  assert.equal(dropboxPath('attachments:a.pdf', '0.Personal folder'), '/0.Personal folder/a.pdf', 'a folder without its slash still works');
  assert.equal(dropboxPath('attachments://odd//slashes.pdf', BASE), `${BASE}/odd/slashes.pdf`);
  assert.equal(dropboxPath('', BASE), '');
});

test('a file written as a full path is cut at the Dropbox folder itself', () => {
  assert.equal(dropboxPath('/Users/JaeYoon/Dropbox/0.Personal folder/0. Zotero/x.pdf'), '/0.Personal folder/0. Zotero/x.pdf');
  assert.equal(dropboxPath('/Users/JaeYoon/Dropbox (Personal)/Papers/x.pdf'), '/Papers/x.pdf');
  assert.equal(dropboxPath('/Users/JaeYoon/Documents/x.pdf'), '', 'a file outside Dropbox cannot be reached');
});

test('a Korean name is composed, because that is how Dropbox holds it', () => {
  const decomposed = '내 라이브러리'.normalize('NFD');
  const path = dropboxPath(`attachments:${decomposed}/a.pdf`, BASE);
  assert.equal(path, `${BASE}/내 라이브러리/a.pdf`.normalize('NFC'));
  assert.equal(path.normalize('NFC'), path);
});

test('each kind of attachment is sent to the service that actually holds it', () => {
  assert.deepEqual(fileSource(stored(), BASE), {kind: 'zotero', key: 'ATT2'});
  assert.equal(fileSource(linked('attachments:A/b.pdf'), BASE).kind, 'dropbox');
  assert.equal(fileSource(linked('attachments:A/b.pdf'), BASE).path, `${BASE}/A/b.pdf`);
  assert.equal(fileSource({data: {linkMode: 'linked_url', url: 'https://x'}}, BASE).kind, 'none');
  assert.equal(fileSource({data: {linkMode: 'linked_url'}}, BASE).why, 'link');
  assert.equal(fileSource(linked('/Users/J/Documents/x.pdf'), BASE).kind, 'none', 'a file outside the folder is not pretended to be there');
});

test('a Korean path survives the trip through an HTTP header', () => {
  const arg = headerArg({path: '/내 라이브러리/a.pdf'});
  assert.ok(/^[\x20-\x7e]*$/.test(arg), 'the header is plain ASCII');
  assert.deepEqual(JSON.parse(arg), {path: '/내 라이브러리/a.pdf'});
});

test('the Dropbox trip out keeps the verifier here and sends only its hash', async () => {
  const store = fakeStore({'np.db.app': 'APPKEY'});
  const db = createDropbox({store, randomBytes: n => new Uint8Array(n).fill(3), digest: async () => new Uint8Array(32).fill(9)});
  const url = new URL(await db.begin('https://x.test/phone/'));
  assert.equal(url.origin + url.pathname, DROPBOX.authorize);
  assert.equal(url.searchParams.get('client_id'), 'APPKEY');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('token_access_type'), 'offline', 'offline is what gives a token that lasts');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://x.test/phone/');
  assert.ok(store.map.get('np.db.pkce'), 'the verifier stayed on the phone');
  assert.ok(!String(url).includes(store.map.get('np.db.pkce')), 'and was not sent');
});

test('the code that comes back is traded for a token that lasts, and the verifier is spent', async () => {
  const store = fakeStore({'np.db.app': 'APPKEY', 'np.db.pkce': 'VERIFIER'});
  const sent = [];
  const db = createDropbox({store, fetchImpl: async (url, init) => {
    sent.push({url, body: String(init.body)});
    return new Response(JSON.stringify({access_token: 'AT', refresh_token: 'RT', expires_in: 14400}), {status: 200});
  }});
  await db.finish('CODE', 'https://x.test/phone/');
  assert.equal(sent[0].url, DROPBOX.token);
  assert.match(sent[0].body, /code_verifier=VERIFIER/);
  assert.match(sent[0].body, /grant_type=authorization_code/);
  assert.equal(store.map.get('np.db.refresh'), 'RT');
  assert.ok(!store.map.get('np.db.pkce'), 'the verifier is used once');
  assert.equal(db.linked, true);
});

test('a token near its end is renewed before it is used, and a good one is not', async () => {
  let calls = 0;
  const store = fakeStore({'np.db.app': 'A', 'np.db.refresh': 'RT', 'np.db.access': 'OLD', 'np.db.until': '1000'});
  const db = createDropbox({store, now: () => 2000, fetchImpl: async () => {
    calls++;
    return new Response(JSON.stringify({access_token: 'NEW', expires_in: 14400}), {status: 200});
  }});
  assert.equal(await db.access(), 'NEW');
  assert.equal(calls, 1);
  assert.equal(await db.access(), 'NEW', 'the second ask is answered from here');
  assert.equal(calls, 1);
});

test('a refusal that cannot be retried forgets the connection instead of asking forever', async () => {
  const store = fakeStore({'np.db.app': 'A', 'np.db.refresh': 'RT'});
  const db = createDropbox({store, fetchImpl: async () => new Response(JSON.stringify({error: 'invalid_grant'}), {status: 400})});
  await assert.rejects(() => db.access(), /만료|오류/);
  assert.equal(db.linked, false, 'the dead token is dropped');
});

test('the file is asked for by path, and a moved file is found by name instead', async () => {
  const asked = [];
  const store = fakeStore({'np.db.app': 'A', 'np.db.refresh': 'RT', 'np.db.access': 'AT', 'np.db.until': String(Date.now() + 1e7)});
  const db = createDropbox({store, fetchImpl: async (url, init) => {
    asked.push({url, arg: init.headers['Dropbox-API-Arg'], body: init.body});
    if (url === DROPBOX.download) {
      const path = JSON.parse(init.headers['Dropbox-API-Arg']).path;
      if (path === '/moved/a.pdf') return new Response(bytes(2048), {status: 200});
      return new Response('{"error_summary":"path/not_found/"}', {status: 409});
    }
    return new Response(JSON.stringify({matches: [{metadata: {metadata: {name: 'a.pdf', path_display: '/moved/a.pdf'}}}]}), {status: 200});
  }});
  const got = await db.download('/gone/a.pdf');
  assert.equal(got.byteLength, 2048);
  assert.equal(asked[0].url, DROPBOX.download);
  assert.deepEqual(JSON.parse(asked[0].arg), {path: '/gone/a.pdf'});
  assert.equal(asked[1].url, DROPBOX.search, 'then it looked for the name');
  assert.equal(asked[0].body, undefined, 'the download carries no body, as Dropbox requires');
});

test('a file that is nowhere says so plainly rather than looking broken', async () => {
  const store = fakeStore({'np.db.app': 'A', 'np.db.refresh': 'RT', 'np.db.access': 'AT', 'np.db.until': String(Date.now() + 1e7)});
  const db = createDropbox({store, fetchImpl: async url =>
    (url === DROPBOX.download ? new Response('{"error_summary":"path/not_found/"}', {status: 409})
                              : new Response(JSON.stringify({matches: []}), {status: 200}))});
  await assert.rejects(() => db.download('/gone/a.pdf'), error => error.missing === true && /Dropbox/.test(error.message));
});

test('the phone asks itself first, then Zotero, then Dropbox', async () => {
  const held = new Map();
  const cache = {get: async key => held.get(key) || null, put: async (key, value) => held.set(key, value)};
  const calls = {zotero: 0, dropbox: 0};
  const dropbox = {linked: true, download: async () => { calls.dropbox++; return bytes(900); }};
  const zoteroFile = async () => { calls.zotero++; return bytes(800); };

  const one = await paperFile({attachment: stored(), base: BASE, cache, zoteroFile, dropbox});
  assert.equal(one.byteLength, 800);
  assert.deepEqual(calls, {zotero: 1, dropbox: 0}, 'a file Zotero holds comes from Zotero');

  const two = await paperFile({attachment: linked('attachments:A/b.pdf'), base: BASE, cache, zoteroFile, dropbox});
  assert.equal(two.byteLength, 900);
  assert.equal(calls.dropbox, 1, 'a linked file comes from Dropbox');

  await paperFile({attachment: linked('attachments:A/b.pdf'), base: BASE, cache, zoteroFile, dropbox});
  assert.equal(calls.dropbox, 1, 'the second time it comes from this phone');
});

test('with no Dropbox the error says what to do, and names it as the thing to connect', async () => {
  await assert.rejects(
    () => paperFile({attachment: linked('attachments:A/b.pdf'), base: BASE, dropbox: {linked: false}}),
    error => error.need === 'dropbox' && /Dropbox/.test(error.message));
});

test('a truncated download is refused rather than handed to the viewer', async () => {
  await assert.rejects(() => paperFile({attachment: stored(), zoteroFile: async () => bytes(2)}), /비어/);
});

test('the address Dropbox sends the phone back to is read, refusal and all', () => {
  assert.deepEqual(returningCode('?code=ABC'), {code: 'ABC'});
  assert.deepEqual(returningCode(''), {});
  assert.equal(returningCode('?error=access_denied&error_description=no').error, 'no');
  assert.equal(DEFAULT_BASE, '/Zotero');
});

/* ---- the audio this Mac baked ---- */

test('the phone looks for a baked paper under the name the baker gave it, newest copy first', () => {
  assert.deepEqual(F.bakedPaths('A paper: part 1'), [
    '/논문 음성/A paper- part 1 (4).m4b',
    '/논문 음성/A paper- part 1 (3).m4b',
    '/논문 음성/A paper- part 1 (2).m4b',
    '/논문 음성/A paper- part 1.m4b'
  ]);
  assert.deepEqual(F.bakedPaths('x', '/elsewhere/', 2), ['/elsewhere/x (2).m4b', '/elsewhere/x.m4b']);
  assert.equal(F.bakedPaths('')[0].startsWith('/논문 음성/논문'), true);
});

test('the phone names a file exactly as the Mac that baked it does', async () => {
  // Two copies of one rule is two chances to drift, and the drift would be silent: the phone would
  // simply never find the file. They are checked against each other instead.
  const baker = await import('../../../zotero-style-custom/bridge/tts/book.mjs');
  for (const title of ['A paper: part 1', 'a/b:c', '', '  ..hidden  ', '형광펜이 글자에 앉는다',
                       'word '.repeat(40), 'Ends with a dot.', 'Q? A! * " < > |']) {
    assert.equal(F.safeName(title), baker.safeName(title), JSON.stringify(title));
  }
});

test('a baked paper is fetched once and then comes from the phone', async () => {
  const asked = [];
  const store = new Map();
  const cache = {get: async p => store.get(p) || null, put: async (p, b) => { store.set(p, b); }};
  const bytes = new Uint8Array([1, 2, 3]).buffer;
  const dropbox = {
    linked: true,
    async download(path) {
      asked.push(path);
      if (path.endsWith('A paper.m4b')) return bytes;
      throw Object.assign(new Error('gone'), {missing: true});
    }
  };
  const steps = [];
  const first = await F.bakedAudio({title: 'A paper', dropbox, cache, onStep: s => steps.push(s)});
  assert.equal(first.path, '/논문 음성/A paper.m4b');
  assert.equal(first.bytes, bytes);
  assert.equal(first.fromCache, false);
  assert.deepEqual(steps, ['찾는 중']);
  assert.equal(asked.length, 4, 'the later copies are tried first, then the plain name');

  const again = await F.bakedAudio({title: 'A paper', dropbox, cache});
  assert.equal(again.fromCache, true);
  assert.equal(asked.length, 4, 'nothing was asked for a second time');
});

test('no baked paper, no Dropbox, and a Dropbox that is not well are each their own answer', async () => {
  const missing = {linked: true, async download() { throw Object.assign(new Error('gone'), {missing: true}); }};
  assert.equal(await F.bakedAudio({title: 'Nothing', dropbox: missing}), null);
  assert.equal(await F.bakedAudio({title: 'Nothing', dropbox: null}), null);
  assert.equal(await F.bakedAudio({title: 'Nothing', dropbox: {linked: false}}), null);
  // A real failure is not "there is no file": it is passed on, so the reader is told.
  const broken = {linked: true, async download() { throw Object.assign(new Error('Dropbox 연결이 만료되었습니다. 다시 연결해 주세요.'), {need: 'dropbox'}); }};
  await assert.rejects(() => F.bakedAudio({title: 'Nothing', dropbox: broken}), /만료/);
});

test('the times beside the audio are read when they are there, and missed quietly when not', async () => {
  const marks = {title: 'A paper', seconds: 100, chapters: [{at: 0, title: 'Abstract'}], marks: [{at: 0, text: 'One.'}]};
  const dropbox = {
    linked: true,
    async download(path) {
      assert.equal(path, '/논문 음성/A paper.json');
      return new TextEncoder().encode(JSON.stringify(marks)).buffer;
    }
  };
  assert.deepEqual(await F.bakedMarks({path: '/논문 음성/A paper.m4b', dropbox}), marks);
  const none = {linked: true, async download() { throw new Error('nope'); }};
  assert.equal(await F.bakedMarks({path: '/논문 음성/A paper.m4b', dropbox: none}), null);
  assert.equal(await F.bakedMarks({path: '', dropbox}), null);
});

test('the folder is read once for the whole session, not once for every paper', async () => {
  let lists = 0, downloads = 0;
  const dropbox = {
    linked: true,
    async list(folder) {
      lists++;
      assert.equal(folder, '/논문 음성');
      return [{name: 'A paper.m4b', path: '/논문 음성/A paper.m4b', size: 10}];
    },
    async download(path) { downloads++; if (path.endsWith('A paper.m4b')) return new Uint8Array([1]).buffer; throw Object.assign(new Error('gone'), {missing: true}); }
  };
  const index = F.bakedIndex({dropbox});
  const baked = await F.bakedAudio({title: 'A paper', dropbox, index});
  assert.equal(baked.path, '/논문 음성/A paper.m4b');
  assert.equal(downloads, 1, 'only the name that is actually there was fetched');

  // A paper nobody baked costs nothing at all: no download, and no second listing.
  assert.equal(await F.bakedAudio({title: 'Never baked', dropbox, index}), null);
  assert.equal(downloads, 1);
  assert.equal(await F.bakedAudio({title: 'Nor this', dropbox, index}), null);
  assert.equal(lists, 1, 'one listing answered for all three papers');

  // Without an index it still works, the old way, by asking for each name.
  downloads = 0;
  assert.ok(await F.bakedAudio({title: 'A paper', dropbox}));
  assert.ok(downloads > 1, 'and that is exactly why the index is worth having');
});

test('a sync folder that does not exist yet means nothing is baked, not a failure', async () => {
  const dropbox = {linked: true, async list() { throw new Error('409'); }, async download() { throw new Error('never asked'); }};
  const index = F.bakedIndex({dropbox});
  assert.deepEqual(await index.names(), []);
  assert.equal(await F.bakedAudio({title: 'A paper', dropbox, index}), null);
  // And with no Dropbox at all it does not even ask.
  assert.deepEqual(await F.bakedIndex({dropbox: {linked: false}}).names(), []);
});

test('the facts the Mac leaves beside the audio are read, and a missing file is not a failure', async () => {
  const facts = {v: 1, made: '2026-10-14T00:00:00Z',
    papers: {AAA: {jif: 35.11, cited: 12, from: ['KR', 'US'], lead: 'KR'}},
    journals: {Nature: {country: 'GB', h: 1845}}};
  const asked = [];
  const dropbox = {
    linked: true,
    async list() { return [{name: 'library.json', path: '/논문 음성/library.json', size: 10}]; },
    async download(path) { asked.push(path); return new TextEncoder().encode(JSON.stringify(facts)).buffer; }
  };
  const got = await F.libraryFacts({dropbox});
  assert.deepEqual(asked, ['/논문 음성/library.json']);
  assert.equal(got.papers.AAA.jif, 35.11);
  assert.equal(got.journals.Nature.country, 'GB');

  // The listing says whether it is worth asking at all.
  const empty = {linked: true, async list() { return []; }, async download() { throw new Error('should not be asked'); }};
  assert.equal(await F.libraryFacts({dropbox: empty, index: F.bakedIndex({dropbox: empty})}), null);
  // A file that is not there, a file that is not JSON, and no Dropbox: all of them are simply nothing.
  const missing = {linked: true, async download() { throw Object.assign(new Error('gone'), {missing: true}); }};
  assert.equal(await F.libraryFacts({dropbox: missing}), null);
  const rubbish = {linked: true, async download() { return new TextEncoder().encode('not json at all').buffer; }};
  assert.equal(await F.libraryFacts({dropbox: rubbish}), null);
  const wrong = {linked: true, async download() { return new TextEncoder().encode('{"hello":true}').buffer; }};
  assert.equal(await F.libraryFacts({dropbox: wrong}), null);
  assert.equal(await F.libraryFacts({dropbox: null}), null);
});

test('a country becomes the flag a phone draws, and a journal figure its band', () => {
  assert.equal(F.flagOf('KR'), '🇰🇷');
  assert.equal(F.flagOf('us'), '🇺🇸');
  for (const nonsense of ['Korea', '', null, 'K', 'KOR', 123]) assert.equal(F.flagOf(nonsense), '', String(nonsense));
  assert.equal(F.bandOf(35.1), 'top');
  assert.equal(F.bandOf(10), 'high');
  assert.equal(F.bandOf(5), 'mid');
  assert.equal(F.bandOf(4.9), 'low');
  for (const nothing of [0, -1, null, 'Nature', NaN]) assert.equal(F.bandOf(nothing), '');
});

test('a journal comes with the ink the Mac paints it in, or with none at all', () => {
  const facts = {journals: {'Nature Reviews Microbiology': {ink: '#c6004f', inkDark: '#ff6ba6'},
                            Nature: {country: 'GB'}}};
  assert.deepEqual(F.inkFor(facts, 'Nature Reviews Microbiology'), {ink: '#c6004f', dark: '#ff6ba6'});
  assert.deepEqual(F.inkFor(facts, '  Nature Reviews Microbiology  '), {ink: '#c6004f', dark: '#ff6ba6'});
  // Nature's masthead is black, so the Mac sends no colour and the name stays in the plain ink.
  assert.equal(F.inkFor(facts, 'Nature'), null);
  assert.equal(F.inkFor(facts, 'Journal of Nothing'), null);
  assert.equal(F.inkFor(null, 'Nature Reviews Microbiology'), null);
  assert.equal(F.inkFor({journals: {X: {ink: '#fff'}}}, 'X'), null, 'one half of a colour is no colour');
  // A mark is one of the seven the Mac offers, and nothing else gets drawn.
  assert.equal(F.markOf({mark: 'teal'}), 'teal');
  assert.equal(F.markOf({mark: 'chartreuse'}), '');
  assert.equal(F.markOf({}), '');
  assert.equal(F.markOf(null), '');
});

test('the phone and the Mac offer the same seven colours', async () => {
  const plugin = (await import('../../../zotero-style-custom/src/library-facts.js')).default;
  assert.deepEqual(F.MARKS, plugin.MARKS, 'two copies of one list, checked rather than left to drift');
});

test('the phone and the Mac put a paper in the same band', async () => {
  // Two copies of one rule again; they are checked against each other rather than left to drift.
  const plugin = (await import('../../../zotero-style-custom/src/library-facts.js')).default;
  for (const jif of [0, 0.1, 4.9, 5, 9.99, 10, 29.9, 30, 35.11, 120]) {
    assert.equal(F.bandOf(jif), plugin.bandOf(jif), String(jif));
  }
});

/* ---- a folder of 240 baked papers ---- */
test('한 번에 다 주지 않는 폴더는 끝까지 읽는다 — 안 그러면 나중에 구운 논문이 없는 것이 된다', async () => {
  const names = Array.from({length: 1200}, (_, i) => `Paper ${i + 1}.m4b`);
  const asked = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    asked.push(url);
    if (/oauth2\/token/.test(url)) return new Response(JSON.stringify({access_token: 'AT', expires_in: 14400}), {status: 200});
    const from = Number(body.cursor || 0);
    const page = names.slice(from, from + 500);
    return new Response(JSON.stringify({
      entries: page.map(name => ({'.tag': 'file', name, path_display: `/논문 음성/${name}`, size: 9})),
      has_more: from + 500 < names.length, cursor: String(from + 500)
    }), {status: 200});
  };
  const db = createDropbox({store: fakeStore({'np.db.app': 'APPKEY', 'np.db.refresh': 'RT', 'np.db.access': 'AT', 'np.db.until': String(Date.now() + 3600000)}), fetchImpl});
  const list = await db.list('/논문 음성');
  assert.equal(list.length, 1200, 'every file, not only the first page');
  assert.equal(list.at(-1).name, 'Paper 1200.m4b');
  assert.equal(asked.filter(u => /list_folder\/continue/.test(u)).length, 2, 'the rest was asked for, twice');
  // And the paper baked last is findable, which is the whole point.
  const index = F.bakedIndex({dropbox: db});
  assert.equal(await index.has('Paper 1200.m4b'), true);
});

test('구운 파일은 링크로 바로 재생하고, 링크가 없으면 받아서 재생한다', async () => {
  const asked = [];
  const dropbox = {
    linked: true,
    async list() { return [{name: 'A paper.m4b', path: '/논문 음성/A paper.m4b', size: 10}]; },
    async link(path) { asked.push(`link:${path}`); return `https://dl.dropboxusercontent.com${path}`; },
    async download(path) { asked.push(path); return new Uint8Array([1]).buffer; }
  };
  const index = F.bakedIndex({dropbox});
  const streamed = await F.bakedAudio({title: 'A paper', dropbox, index});
  assert.equal(streamed.url, 'https://dl.dropboxusercontent.com/논문 음성/A paper.m4b');
  assert.equal(streamed.bytes, undefined, 'nothing was waited for');
  assert.deepEqual(asked, ['link:/논문 음성/A paper.m4b']);

  // A link that cannot be had is not the end of it: the file is fetched as before.
  const noLink = {...dropbox, async link() { return ''; }};
  const got = await F.bakedAudio({title: 'A paper', dropbox: noLink, index: F.bakedIndex({dropbox: noLink})});
  assert.ok(got.bytes, 'the bytes arrived instead');

  // What the phone already holds is played from the phone, link or no link.
  const held = new Uint8Array([2]).buffer;
  const cache = {async get(key) { return key === '/논문 음성/A paper.m4b' ? held : null; }, async put() {}};
  const mine = await F.bakedAudio({title: 'A paper', dropbox, index, cache});
  assert.equal(mine.bytes, held);
  assert.equal(mine.fromCache, true);
});

test('목록은 몇 분 지나면 다시 읽는다 — 맥은 폰이 열려 있는 동안에도 계속 굽는다', async () => {
  let lists = 0, clock = 0;
  const dropbox = {linked: true, async list() { lists++; return [{name: `${lists}.m4b`, path: `/논문 음성/${lists}.m4b`}]; }};
  const index = F.bakedIndex({dropbox, fresh: 1000, now: () => clock});
  assert.equal((await index.names())[0].name, '1.m4b');
  await index.names();
  assert.equal(lists, 1, 'twice in a row costs one listing');
  clock = 1500;
  assert.equal((await index.names())[0].name, '2.m4b', 'a listing older than that is taken again');
  index.forget();
  await index.names();
  assert.equal(lists, 3, 'and a refresh takes it again at once');
  // Two papers opened at the same moment ask one question between them.
  clock = 9000;
  const [a, b] = await Promise.all([index.names(), index.names()]);
  assert.equal(lists, 4);
  assert.equal(a, b);
});

const VOICE = '/논문 음성/A paper.m4b', TIMES = '/논문 음성/A paper.json';
const phoneCache = (seed = {}) => {
  const held = new Map(Object.entries(seed));
  return {held, async get(key) { return held.get(key) || null; }, async put(key, value) { held.set(key, value); }};
};
const asBytes = value => new TextEncoder().encode(JSON.stringify(value));

test('한참 들은 논문은 신호 없는 길을 위해 폰에 넣어 둔다', async () => {
  const put = [];
  const dropbox = {linked: true, async download(path) { put.push(`get:${path}`); return new Uint8Array([3]).buffer; }};
  const cache = {held: new Map(), async get(key) { return this.held.get(key) || null; }, async put(key, value) { this.held.set(key, value); put.push(`put:${key}`); }};
  assert.equal(await F.keepBaked({path: VOICE, dropbox, cache}), true);
  // The times beside the voice go with it, and first: a voice with none is never offered.
  assert.deepEqual(put, [`get:${TIMES}`, `put:${TIMES}`, `get:${VOICE}`, `put:${VOICE}`]);
  // Already there: nothing is fetched twice.
  assert.equal(await F.keepBaked({path: VOICE, dropbox, cache}), true);
  assert.equal(put.length, 4);
  // And a download that fails is simply no file put away, not an error thrown at the reader.
  const broken = {linked: true, async download() { throw new Error('no signal'); }};
  assert.equal(await F.keepBaked({path: '/x.m4b', dropbox: broken, cache}), false);
  // Nor is a phone with no room left told that it has the file.
  assert.equal(await F.keepBaked({path: VOICE, dropbox, cache: {async get() { return null; }, async put() { return false; }}}), false);
});

test('the times being followed are the ones kept, and a voice kept without any is given them', async () => {
  const asked = [], marks = {title: 'A paper', marks: [{at: 0, seconds: 2, text: 'One.'}]};
  const dropbox = {linked: true, async download(path) { asked.push(path); return path === TIMES ? asBytes(marks).buffer : new Uint8Array([3]).buffer; }};
  const cache = phoneCache();
  assert.equal(await F.keepBaked({path: VOICE, dropbox, cache, marks}), true);
  assert.deepEqual(asked, [VOICE], 'they are in hand already, so only the voice is fetched');
  assert.deepEqual(await F.bakedMarks({path: VOICE, cache, kept: true}), marks, 'and they are read back with no cloud at all');

  // What an earlier version of the app put away: the voice, and nothing beside it.
  const old = phoneCache({[VOICE]: new Uint8Array([3]).buffer});
  assert.equal(await F.bakedMarks({path: VOICE, cache: old, kept: true}), null, 'with no signal there is nothing to follow');
  assert.deepEqual(await F.bakedMarks({path: VOICE, dropbox, cache: old, kept: true}), marks);
  assert.deepEqual(await F.bakedMarks({path: VOICE, cache: old, kept: true}), marks, 'asked for once, they are here from then on');
});

test('a voice kept here is followed by its own times, not by those of a later baking', async () => {
  const mine = {marks: [{at: 0, text: 'As it was read to this phone.'}]}, later = {marks: [{at: 0, text: 'Read again since.'}]};
  const dropbox = {linked: true, async download() { return asBytes(later).buffer; }};
  const cache = phoneCache({[VOICE]: new Uint8Array([3]).buffer, [TIMES]: asBytes(mine)});
  assert.deepEqual(await F.bakedMarks({path: VOICE, dropbox, cache, kept: true}), mine);
  assert.deepEqual(await F.bakedMarks({path: VOICE, dropbox, cache}), later, 'one played from the cloud goes by the cloud');
  // Put away again after that, the new voice does not end up beside the old times.
  cache.held.delete(VOICE);
  assert.equal(await F.keepBaked({path: VOICE, dropbox, cache, marks: later}), true);
  assert.deepEqual(await F.bakedMarks({path: VOICE, cache, kept: true}), later);
  // Times that cannot be read are asked for again rather than taken for none.
  cache.held.set(TIMES, new TextEncoder().encode('<html>sign in to the wifi</html>'));
  assert.deepEqual(await F.bakedMarks({path: VOICE, dropbox, cache, kept: true}), later);
});

test('a voice on this phone is played whether or not its cloud is still connected', async () => {
  const held = new Uint8Array([2]).buffer, touched = [];
  const cache = {async get(key) { return key === VOICE ? held : null; }, async put() {}, touch: key => touched.push(key)};
  for (const dropbox of [null, {linked: false}]) {
    const found = await F.bakedAudio({title: 'A paper', dropbox, cache});
    assert.equal(found.bytes, held);
    assert.equal(found.fromCache, true);
  }
  assert.deepEqual(touched, [VOICE, VOICE], 'and playing it counts as using it, when room has to be made');
});

/* ---- Google Drive ---- */

test('Google Drive 경로 정규화: 상대 경로, macOS CloudStorage(영/한), Windows, Shared drives를 모두 처리한다', () => {
  assert.equal(F.gdrivePath('attachments:Lab/paper.pdf', '/Zotero'), '/Zotero/Lab/paper.pdf');
  assert.equal(F.gdrivePath('attachments:paper.pdf', '/My Drive/Zotero'), '/Zotero/paper.pdf');
  assert.equal(F.gdrivePath('attachments:paper.pdf', '/내 드라이브/Zotero'), '/Zotero/paper.pdf');
  assert.equal(F.gdrivePath('attachments:paper.pdf', '/'), '/paper.pdf');
  assert.equal(
    F.gdrivePath('/Users/alice/Library/CloudStorage/GoogleDrive-alice@gmail.com/My Drive/Zotero/s41564.pdf'),
    '/Zotero/s41564.pdf'
  );
  assert.equal(
    F.gdrivePath('/Users/alice/Library/CloudStorage/GoogleDrive-alice@gmail.com/내 드라이브/논문/a.pdf'),
    '/논문/a.pdf'
  );
  assert.equal(F.gdrivePath('G:\\My Drive\\Papers\\x.pdf'), '/Papers/x.pdf');
  assert.equal(F.gdrivePath('/Users/alice/Google Drive/My Drive/Papers/y.pdf'), '/Papers/y.pdf');
  assert.equal(F.gdrivePath('/Users/alice/Google Drive/Papers/z.pdf'), '/Papers/z.pdf');
  assert.equal(
    F.gdrivePath('/Users/alice/Library/CloudStorage/GoogleDrive-alice@gmail.com/Shared drives/BioLab/p.pdf'),
    '/Shared drives/BioLab/p.pdf'
  );
  assert.equal(F.gdrivePath('/Users/alice/Dropbox/Zotero/x.pdf'), '', 'Dropbox paths do not match Google Drive');
  assert.equal(F.gdrivePath('/Users/alice/Documents/x.pdf'), '', 'local paths outside Drive return empty');

  // fileSource routes explicit Google Drive paths to gdrive, and relative paths according to prefer
  const gdFull = linked('/Users/alice/Library/CloudStorage/GoogleDrive-a@b.com/My Drive/Zotero/a.pdf');
  assert.deepEqual(fileSource(gdFull, BASE, {gdriveBase: '/Zotero'}), {kind: 'gdrive', path: '/Zotero/a.pdf', name: ''});
  const rel = linked('attachments:Sub/b.pdf');
  assert.equal(fileSource(rel, BASE, {gdriveBase: '/Zotero', prefer: 'gdrive'}).kind, 'gdrive');
  assert.equal(fileSource(rel, BASE, {gdriveBase: '/Zotero', prefer: 'gdrive'}).path, '/Zotero/Sub/b.pdf');
});

test('returningGoogle은 #access_token·?code&state=gdrive:를 읽고 Dropbox ?code=는 가로채지 않는다', () => {
  const tok = F.returningGoogle('', '#state=gdrive%3Aabc&access_token=AT123&token_type=Bearer&expires_in=3600');
  assert.equal(tok.provider, 'gdrive');
  assert.equal(tok.accessToken, 'AT123');
  assert.equal(tok.expiresIn, 3600);
  assert.equal(tok.state, 'gdrive:abc');

  const code = F.returningGoogle('?state=gdrive%3Axyz&code=CODE456', '');
  assert.equal(code.provider, 'gdrive');
  assert.equal(code.code, 'CODE456');
  assert.equal(code.state, 'gdrive:xyz');

  const denied = F.returningGoogle('?state=gdrive%3Axyz&error=access_denied', '');
  assert.equal(denied.error, 'access_denied');

  // Must NEVER steal Dropbox's OAuth return (?code=... without gdrive: state)
  assert.deepEqual(F.returningGoogle('?code=DROPBOX_CODE', ''), {});
  assert.deepEqual(F.returningGoogle('', '#k=123456789012&u=12345'), {});
});

test('Google Drive OAuth: Client ID 단독(토큰)과 Client Secret 포함(PKCE 리프레시) 모두 동작한다', async () => {
  // 1) Zero-secret token flow
  const store1 = fakeStore({'np.gd.client': 'CID.apps.googleusercontent.com'});
  const gd1 = F.createGoogleDrive({
    store: store1,
    randomBytes: n => new Uint8Array(n).fill(5),
    now: () => 10000,
    fetchImpl: async url => {
      if (String(url).startsWith(F.GDRIVE.about)) {
        return new Response(JSON.stringify({user: {emailAddress: 'alice@gmail.com'}}), {status: 200});
      }
      return new Response('{}', {status: 404});
    }
  });
  const authUrl1 = new URL(await gd1.begin('https://x.test/phone/'));
  assert.equal(authUrl1.origin + authUrl1.pathname, F.GDRIVE.authorize);
  assert.equal(authUrl1.searchParams.get('response_type'), 'token');
  assert.equal(authUrl1.searchParams.get('scope'), F.GDRIVE.scope);
  assert.ok(authUrl1.searchParams.get('state').startsWith('gdrive:'));

  await gd1.finish({accessToken: 'TOK1', expiresIn: 3600, state: authUrl1.searchParams.get('state')}, 'https://x.test/phone/');
  assert.equal(gd1.linked, true);
  assert.equal(gd1.hasRefresh, false);
  assert.equal(gd1.hint, 'alice@gmail.com');
  assert.equal(await gd1.access(), 'TOK1');

  // 2) Optional Client Secret -> PKCE offline refresh token flow
  let clock = 10000;
  const store2 = fakeStore({'np.gd.client': 'CID2', 'np.gd.secret': 'GOCSPX-SECRET'});
  const sent = [];
  const gd2 = F.createGoogleDrive({
    store: store2,
    randomBytes: n => new Uint8Array(n).fill(4),
    digest: async () => new Uint8Array(32).fill(8),
    now: () => clock,
    fetchImpl: async (url, init) => {
      sent.push({url: String(url), body: String(init?.body || '')});
      if (String(url) === F.GDRIVE.token && /authorization_code/.test(String(init.body))) {
        return new Response(JSON.stringify({access_token: 'AT_INIT', refresh_token: 'RT_PERM', expires_in: 3600}), {status: 200});
      }
      if (String(url) === F.GDRIVE.token && /refresh_token/.test(String(init.body))) {
        return new Response(JSON.stringify({access_token: 'AT_FRESH', expires_in: 3600}), {status: 200});
      }
      return new Response(JSON.stringify({user: {emailAddress: 'bob@gmail.com'}}), {status: 200});
    }
  });
  const authUrl2 = new URL(await gd2.begin('https://x.test/phone/'));
  assert.equal(authUrl2.searchParams.get('response_type'), 'code');
  assert.equal(authUrl2.searchParams.get('access_type'), 'offline');
  assert.equal(authUrl2.searchParams.get('code_challenge_method'), 'S256');
  await gd2.finish({code: 'GCODE', state: authUrl2.searchParams.get('state')}, 'https://x.test/phone/');
  assert.equal(gd2.linked, true);
  assert.equal(gd2.hasRefresh, true);
  assert.equal(store2.map.get('np.gd.refresh'), 'RT_PERM');

  // Advance past expiry -> auto-refreshes transparently
  clock += 3600 * 1000;
  assert.equal(await gd2.access(), 'AT_FRESH');
  assert.ok(sent.some(s => s.url === F.GDRIVE.token && /grant_type=refresh_token/.test(s.body)));
});

test('Google Drive 파일 다운로드(폴더 탐색·이름 폴백), 폴더 목록, paperFile 및 bakedAudio가 동작한다', async () => {
  const store = fakeStore({
    'np.gd.client': 'CID',
    'np.gd.access': 'AT',
    'np.gd.until': String(Date.now() + 1e7),
    'np.gd.base': '/My Drive/Zotero'
  });
  const calls = [];
  const gd = F.createGoogleDrive({
    store,
    fetchImpl: async url => {
      const u = new URL(String(url));
      calls.push(u.pathname + u.search);
      if (u.pathname.endsWith('/files/F_PDF') && u.searchParams.get('alt') === 'media') {
        return new Response(bytes(1500), {status: 200});
      }
      if (u.pathname.endsWith('/files/F_MOVED') && u.searchParams.get('alt') === 'media') {
        return new Response(bytes(1700), {status: 200});
      }
      if (u.pathname.endsWith('/files/F_M4B') && u.searchParams.get('alt') === 'media') {
        return new Response(bytes(2400), {status: 200});
      }
      const q = u.searchParams.get('q') || '';
      if (/mimeType = 'application\/vnd\.google-apps\.folder'/.test(q)) {
        if (/name = 'Zotero'/.test(q) && /'root' in parents/.test(q)) {
          return new Response(JSON.stringify({files: [{id: 'DIR_ZOT', name: 'Zotero'}]}), {status: 200});
        }
        if (/논문 음성/.test(q) && /'root' in parents/.test(q)) {
          return new Response(JSON.stringify({files: [{id: 'DIR_AUD', name: '논문 음성'}]}), {status: 200});
        }
        return new Response(JSON.stringify({files: []}), {status: 200});
      }
      if (/'DIR_ZOT' in parents/.test(q) && /parkinson\\'s\.pdf/i.test(q)) {
        return new Response(JSON.stringify({files: [{id: 'F_PDF', name: "parkinson's.pdf", size: '1500'}]}), {status: 200});
      }
      if (/moved\.pdf/.test(q) && !/'DIR_ZOT' in parents/.test(q)) {
        return new Response(JSON.stringify({files: [{id: 'F_MOVED', name: 'moved.pdf', size: '1700'}]}), {status: 200});
      }
      if (/'DIR_AUD' in parents/.test(q) && /A paper\.m4b/.test(q)) {
        return new Response(JSON.stringify({files: [{id: 'F_M4B', name: 'A paper.m4b', size: '2400'}]}), {status: 200});
      }
      if (/'DIR_AUD' in parents/.test(q)) {
        return new Response(JSON.stringify({files: [{id: 'F_M4B', name: 'A paper.m4b', size: '2400'}]}), {status: 200});
      }
      return new Response(JSON.stringify({files: []}), {status: 200});
    }
  });
  assert.equal(gd.base, '/Zotero', 'strips optional /My Drive prefix');

  // 1) paperFile routes linked attachment to Google Drive when Dropbox is not linked
  const got1 = await paperFile({
    attachment: linked("attachments:parkinson's.pdf"),
    base: BASE,
    gdriveBase: gd.base,
    dropbox: {linked: false},
    gdrive: gd
  });
  assert.equal(got1.byteLength, 1500, 'downloads file with single quote in filename via folder resolution');

  // 2) Moved file falls back to filename search across Drive
  const got2 = await gd.download('/Zotero/Sub/moved.pdf');
  assert.equal(got2.byteLength, 1700, 'finds moved file by name');

  // 3) Folder listing + bakedAudio work through Google Drive too (link() returns '' -> download fallback)
  const index = F.bakedIndex({dropbox: gd});
  const baked = await F.bakedAudio({title: 'A paper', dropbox: gd, index});
  assert.equal(baked.path, '/논문 음성/A paper.m4b');
  assert.equal(baked.bytes.byteLength, 2400);
});

test('Google Drive 보안·엣지케이스: state 없는 토큰 주입 거부, 중복 파일명 차단, Shared drives 탐색, 401 만료 유지', async () => {
  // 1) Bare #access_token without gdrive: state is ignored
  assert.deepEqual(F.returningGoogle('', '#access_token=ATTACKER_TOK&expires_in=3600'), {});
  const noStateGd = F.createGoogleDrive({store: fakeStore({'np.gd.client': 'CID'})});
  await assert.rejects(
    () => noStateGd.finish({accessToken: 'ATTACKER_TOK', expiresIn: 3600, state: 'gdrive:fake'}, 'https://x.test/phone/'),
    /이 폰에서 시작한/
  );

  // 2) Ambiguous duplicate filenames outside base folder return missing instead of wrong PDF
  const dupStore = fakeStore({'np.gd.client': 'CID', 'np.gd.access': 'AT', 'np.gd.until': String(Date.now() + 1e7), 'np.gd.base': '/Zotero'});
  const dupGd = F.createGoogleDrive({
    store: dupStore,
    fetchImpl: async url => {
      const q = new URL(String(url)).searchParams.get('q') || '';
      if (/mimeType = 'application\/vnd\.google-apps\.folder'/.test(q)) {
        return new Response(JSON.stringify({files: [{id: 'DIR_Z', name: 'Zotero'}]}), {status: 200});
      }
      if (/'DIR_Z' in parents/.test(q)) return new Response(JSON.stringify({files: []}), {status: 200});
      return new Response(JSON.stringify({files: [
        {id: 'F1', name: 'Smith 2020.pdf', parents: ['OTHER_A']},
        {id: 'F2', name: 'Smith 2020.pdf', parents: ['OTHER_B']}
      ]}), {status: 200});
    }
  });
  await assert.rejects(() => dupGd.download('/Zotero/Smith 2020.pdf'), err => err.missing === true && !err.need);

  // 3) Shared drives path resolves via /drive/v3/drives with corpora=drive
  let hitDrivesApi = false;
  const sdGd = F.createGoogleDrive({
    store: fakeStore({'np.gd.client': 'CID', 'np.gd.access': 'AT', 'np.gd.until': String(Date.now() + 1e7)}),
    fetchImpl: async url => {
      const u = new URL(String(url));
      if (u.pathname.endsWith('/drives')) {
        hitDrivesApi = true;
        return new Response(JSON.stringify({drives: [{id: 'SD_BIO', name: 'BioLab'}]}), {status: 200});
      }
      if (u.pathname.endsWith('/files/SD_FILE')) return new Response(bytes(900), {status: 200});
      assert.equal(u.searchParams.get('corpora'), 'drive');
      assert.equal(u.searchParams.get('driveId'), 'SD_BIO');
      return new Response(JSON.stringify({files: [{id: 'SD_FILE', name: 'p.pdf', size: '900'}]}), {status: 200});
    }
  });
  const sdBytes = await sdGd.download('/Shared drives/BioLab/p.pdf');
  assert.equal(hitDrivesApi, true);
  assert.equal(sdBytes.byteLength, 900);

  // 4) 401 on implicit token preserves expired=true even after access token is cleared
  const expStore = fakeStore({'np.gd.client': 'CID', 'np.gd.access': 'REVOKED', 'np.gd.until': String(Date.now() + 1e7)});
  const expGd = F.createGoogleDrive({store: expStore, fetchImpl: async () => new Response('Unauthorized', {status: 401})});
  await assert.rejects(() => expGd.list('/Zotero'), err => err.need === 'gdrive' && err.expired === true);
  assert.equal(expGd.linked, false);
  assert.equal(expGd.expired, true, 'remains marked expired so UI offers 1-tap reconnect');

  // 5) Google Drive path containing a subfolder named "Dropbox" routes to gdrive, not dropbox
  const nested = linked('/Users/alice/Library/CloudStorage/GoogleDrive-a@b.com/My Drive/Dropbox backup/x.pdf');
  assert.equal(fileSource(nested, BASE).kind, 'gdrive');

  // 6) Mirror case (P2-7): Dropbox path containing "Google Drive" / "My Drive" subfolder routes to dropbox
  const dbWithGd = linked('/Users/alice/Dropbox/Google Drive backup/My Drive/a.pdf');
  assert.equal(fileSource(dbWithGd, BASE).kind, 'dropbox');
  const dbCloud = linked('/Users/alice/Library/CloudStorage/Dropbox/My Drive archive/b.pdf');
  assert.equal(fileSource(dbCloud, BASE).kind, 'dropbox');

  // 7) Refresh-token 400 invalid_grant marks Drive expired instead of silently forgetting (P2-6)
  const rfStore = fakeStore({
    'np.gd.client': 'CID',
    'np.gd.secret': 'CSEC',
    'np.gd.refresh': 'DEAD_REFRESH',
    'np.gd.access': 'OLD_ACCESS',
    'np.gd.until': '0'
  });
  const rfGd = F.createGoogleDrive({
    store: rfStore,
    fetchImpl: async url => {
      assert.match(String(url), /oauth2\.googleapis\.com\/token/);
      return new Response(JSON.stringify({error: 'invalid_grant'}), {status: 400});
    }
  });
  await assert.rejects(() => rfGd.list('/Zotero'), err => err.need === 'gdrive' && err.expired === true);
  assert.equal(rfGd.linked, false);
  assert.equal(rfGd.hasRefresh, false);
  assert.equal(rfGd.expired, true, 'revoked refresh token preserves expired=true for reconnect CTA');
});

test('v51 token resilience: Dropbox retries 401 via refresh without forgetting, coalesces concurrent refreshes, and ignores non-revocation 400', async () => {
  // 1) Dropbox download/list/link getting 401 due to clock skew refreshes access_token once instead of wiping refresh_token
  let tokenPosts = 0, dlCalls = 0, listCalls = 0, linkCalls = 0;
  const dbStore = fakeStore({
    'np.db.app': 'APP1',
    'np.db.refresh': 'PERM_REFRESH',
    'np.db.access': 'STALE_ACCESS',
    'np.db.until': String(Date.now() + 1e7)
  });
  const db = createDropbox({
    store: dbStore,
    fetchImpl: async (url, init) => {
      if (url === 'https://api.dropboxapi.com/oauth2/token') {
        tokenPosts++;
        return new Response(JSON.stringify({access_token: `FRESH_${tokenPosts}`, expires_in: 14400}), {status: 200});
      }
      const auth = init.headers.Authorization;
      if (url === 'https://content.dropboxapi.com/2/files/download') {
        dlCalls++;
        if (auth === 'Bearer STALE_ACCESS') return new Response('expired_access_token', {status: 401});
        return new Response(bytes(512), {status: 200});
      }
      if (url === 'https://api.dropboxapi.com/2/files/list_folder') {
        listCalls++;
        if (listCalls === 1) return new Response('expired_access_token', {status: 401});
        return new Response(JSON.stringify({entries: [{'.tag': 'file', name: 'a.m4b', path_display: '/a.m4b', size: 10}], has_more: false}), {status: 200});
      }
      if (url === 'https://api.dropboxapi.com/2/files/get_temporary_link') {
        linkCalls++;
        if (linkCalls === 1) return new Response('expired_access_token', {status: 401});
        return new Response(JSON.stringify({link: 'https://dl.test/a.m4b'}), {status: 200});
      }
      return new Response('', {status: 404});
    }
  });
  const pdf = await db.download('/Zotero/a.pdf');
  assert.equal(pdf.byteLength, 512);
  assert.equal(dlCalls, 2, 'retried download after 401');
  assert.equal(db.linked, true, 'kept permanent refresh_token after 401 recovery');
  assert.equal(dbStore.getItem('np.db.refresh'), 'PERM_REFRESH');

  const files = await db.list('/논문 음성');
  assert.equal(files.length, 1);
  assert.equal(listCalls, 2, 'retried list_folder after 401');

  const tmp = await db.link('/논문 음성/a.m4b');
  assert.equal(tmp, 'https://dl.test/a.m4b');
  assert.equal(linkCalls, 2, 'retried temporary link after 401');

  // 2) Concurrent access() calls coalesce into ONE token POST (Dropbox + Google Drive)
  let dbConc = 0;
  const db2 = createDropbox({
    store: fakeStore({'np.db.app': 'APP1', 'np.db.refresh': 'RT'}),
    fetchImpl: async () => {
      dbConc++;
      await new Promise(r => setTimeout(r, 15));
      return new Response(JSON.stringify({access_token: 'SHARED_AT', expires_in: 14400}), {status: 200});
    }
  });
  const [a1, a2, a3] = await Promise.all([db2.access(), db2.access(), db2.access()]);
  assert.equal(dbConc, 1, 'Dropbox coalesces concurrent refresh calls');
  assert.deepEqual([a1, a2, a3], ['SHARED_AT', 'SHARED_AT', 'SHARED_AT']);

  let gdConc = 0;
  const gd2 = F.createGoogleDrive({
    store: fakeStore({'np.gd.client': 'CID', 'np.gd.secret': 'SEC', 'np.gd.refresh': 'GRT'}),
    fetchImpl: async () => {
      gdConc++;
      await new Promise(r => setTimeout(r, 15));
      return new Response(JSON.stringify({access_token: 'GD_SHARED', expires_in: 3600}), {status: 200});
    }
  });
  const [g1, g2] = await Promise.all([gd2.access(), gd2.access()]);
  assert.equal(gdConc, 1, 'Google Drive coalesces concurrent refresh calls');
  assert.deepEqual([g1, g2], ['GD_SHARED', 'GD_SHARED']);

  // 3) Non-revocation HTTP 400 (e.g. transient client mismatch) does NOT destroy stored refresh_token
  const dbKeep = fakeStore({'np.db.app': 'TYPO', 'np.db.refresh': 'KEEP_RT'});
  const db3 = createDropbox({
    store: dbKeep,
    fetchImpl: async () => new Response(JSON.stringify({error: 'invalid_client'}), {status: 400})
  });
  await assert.rejects(() => db3.access());
  assert.equal(dbKeep.getItem('np.db.refresh'), 'KEEP_RT', 'keeps Dropbox refresh_token on non-revocation 400');

  const gdKeep = fakeStore({'np.gd.client': 'TYPO', 'np.gd.refresh': 'KEEP_GRT'});
  const gd3 = F.createGoogleDrive({
    store: gdKeep,
    fetchImpl: async () => new Response(JSON.stringify({error: 'invalid_client'}), {status: 400})
  });
  await assert.rejects(() => gd3.access());
  assert.equal(gdKeep.getItem('np.gd.refresh'), 'KEEP_GRT', 'keeps Google Drive refresh_token on non-revocation 400');

  // 4) v52: Dropbox find() falls back to root search when configured base (/Zotero) returns 409/empty,
  //    accepting unique exact filename match and rejecting ambiguous duplicates.
  const rootDb = createDropbox({
    store: fakeStore({'np.db.app': 'A', 'np.db.refresh': 'RT', 'np.db.access': 'AT', 'np.db.until': String(Date.now() + 1e7), 'np.db.base': '/Zotero'}),
    fetchImpl: async (url, init) => {
      if (url === DROPBOX.download) {
        const arg = JSON.parse(init.headers['Dropbox-API-Arg']);
        if (arg.path === '/0.Personal folder/0. Zotero/unique.pdf') return new Response(bytes(777), {status: 200});
        return new Response('{"error_summary":"path/not_found/"}', {status: 409});
      }
      if (url === DROPBOX.search) {
        const req = JSON.parse(init.body);
        if (req.options.path === '/Zotero') return new Response('{"error_summary":"path/not_found/"}', {status: 409});
        if (req.query === 'unique.pdf') {
          return new Response(JSON.stringify({matches: [{metadata: {metadata: {name: 'unique.pdf', path_display: '/0.Personal folder/0. Zotero/unique.pdf'}}}]}), {status: 200});
        }
        return new Response(JSON.stringify({matches: [
          {metadata: {metadata: {name: 'dup.pdf', path_display: '/A/dup.pdf'}}},
          {metadata: {metadata: {name: 'dup.pdf', path_display: '/B/dup.pdf'}}}
        ]}), {status: 200});
      }
      return new Response('', {status: 404});
    }
  });
  assert.equal((await rootDb.download('/Zotero/unique.pdf')).byteLength, 777, 'resolves unique PDF outside default /Zotero base');
  await assert.rejects(() => rootDb.download('/Zotero/dup.pdf'), err => err.missing === true, 'refuses ambiguous duplicate in root fallback');
});

test('v53 cloud probe(): reports ok, empty, missing (+ suggestions), scope, auth, and offline for Dropbox & Google Drive', async () => {
  // 1) Dropbox ok, empty, missing with candidate folder suggestion, scope, offline, unlinked
  const unlinked = createDropbox({store: fakeStore({})});
  assert.equal((await unlinked.probe('/Zotero')).state, 'unlinked');

  let mode = 'ok';
  const dbStore = fakeStore({'np.db.app': 'A', 'np.db.refresh': 'RT', 'np.db.access': 'AT', 'np.db.until': String(Date.now() + 1e7)});
  const db = createDropbox({
    store: dbStore,
    fetchImpl: async (url, init) => {
      if (mode === 'offline') throw new TypeError('Load failed');
      if (url === DROPBOX.list) {
        if (mode === 'ok') {
          return new Response(JSON.stringify({
            entries: [
              {'.tag': 'file', name: 'paper1.pdf'},
              {'.tag': 'file', name: 'paper2.pdf'},
              {'.tag': 'folder', name: 'Sub'}
            ],
            has_more: true
          }), {status: 200});
        }
        if (mode === 'empty') return new Response(JSON.stringify({entries: [], has_more: false}), {status: 200});
        if (mode === 'missing') return new Response('{"error_summary":"path/not_found/"}', {status: 409});
        if (mode === 'scope') return new Response('{"error_summary":"missing_scope/files.metadata.read"}', {status: 400});
        if (mode === 'auth') return new Response('expired', {status: 401});
      }
      if (url === DROPBOX.search) {
        const req = JSON.parse(init.body);
        assert.equal(req.query, 'Zotero');
        return new Response(JSON.stringify({
          matches: [
            {metadata: {metadata: {'.tag': 'folder', name: '0. Zotero', path_display: '/0.Personal folder/0. Zotero'}}},
            {metadata: {metadata: {'.tag': 'file', name: 'Zotero.pdf', path_display: '/Zotero.pdf'}}}
          ]
        }), {status: 200});
      }
      if (url === DROPBOX.token) return new Response(JSON.stringify({error: 'invalid_grant'}), {status: 400});
      return new Response('', {status: 500});
    }
  });
  const ok = await db.probe('/0.Personal folder/0. Zotero');
  assert.equal(ok.state, 'ok');
  assert.equal(ok.pdfs, 2);
  assert.equal(ok.folders, 1);
  assert.equal(ok.hasMore, true);

  mode = 'empty';
  assert.equal((await db.probe('/Empty')).state, 'empty');

  mode = 'missing';
  const miss = await db.probe('/Zotero');
  assert.equal(miss.state, 'missing');
  assert.deepEqual(miss.suggestions, ['/0.Personal folder/0. Zotero'], 'suggests matching folder only, ignoring files');

  mode = 'scope';
  assert.equal((await db.probe('/Zotero')).state, 'scope');

  mode = 'offline';
  assert.equal((await db.probe('/Zotero')).state, 'offline');

  mode = 'auth';
  assert.equal((await db.probe('/Zotero')).state, 'auth');

  // 2) Google Drive probe(): ok and missing with top-level suggestion
  const gd = F.createGoogleDrive({
    store: fakeStore({'np.gd.client': 'C', 'np.gd.access': 'AT', 'np.gd.until': String(Date.now() + 1e7)}),
    fetchImpl: async url => {
      const q = new URL(String(url)).searchParams.get('q') || '';
      if (q.includes("name = 'Good'") || q.includes("name contains 'Good'")) {
        return new Response(JSON.stringify({files: [{id: 'D1', name: 'Good'}]}), {status: 200});
      }
      if (q.includes("'D1' in parents")) {
        return new Response(JSON.stringify({files: [{id: 'F1', name: 'x.pdf', mimeType: 'application/pdf'}]}), {status: 200});
      }
      if (q.includes("name contains 'Zotero'")) {
        return new Response(JSON.stringify({files: [{id: 'D2', name: 'My Zotero'}]}), {status: 200});
      }
      return new Response(JSON.stringify({files: []}), {status: 200});
    }
  });
  const gdOk = await gd.probe('/Good');
  assert.equal(gdOk.state, 'ok');
  assert.equal(gdOk.pdfs, 1);
  const gdMiss = await gd.probe('/Zotero');
  assert.equal(gdMiss.state, 'missing');
  assert.deepEqual(gdMiss.suggestions, ['/My Zotero']);

  // 3) bakedIndex surfaces last error without breaking empty-array fallback
  const badIdx = F.bakedIndex({dropbox: {linked: true, async list() { throw Object.assign(new Error('expired'), {need: 'dropbox'}); }}});
  assert.deepEqual(await badIdx.names(), []);
  assert.equal(badIdx.error.need, 'dropbox');
});

/* ---- this paper's own file and no other, and what is there is not said to be missing ---- */
const CLOUD = {'np.db.app': 'A', 'np.db.refresh': 'RT', 'np.db.access': 'AT', 'np.db.until': String(Date.now() + 1e7), 'np.db.base': '/Zotero'};
/* A Dropbox that holds `files`, each of which gives its own path as its bytes. It is searched the way Dropbox does it: by the
   words of a name, so that a search for one paper finds the others by the same author too. `search` answers instead. */
function dropboxOf(files, {search = null} = {}) {
  const fetched = [], words = text => text.normalize('NFC').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const db = createDropbox({store: fakeStore(CLOUD), fetchImpl: async (url, init) => {
    if (url === DROPBOX.download) {
      const {path} = JSON.parse(init.headers['Dropbox-API-Arg']);
      fetched.push(path);
      return files.includes(path) ? new Response(path) : new Response('{"error_summary":"path/not_found/"}', {status: 409});
    }
    const {query, options} = JSON.parse(init.body), other = search && search(options);
    if (other) return other;
    const hits = files.filter(path => path.startsWith(options.path || '') && words(query).some(word => words(path).includes(word)));
    return new Response(JSON.stringify({matches: hits.map(path => ({metadata: {metadata: {'.tag': 'file', name: path.split('/').pop(), path_display: path}}}))}));
  }});
  return {db, fetched, read: async path => new TextDecoder().decode(await db.download(path))};
}

test('a file that was moved is the one of exactly that name, and never another that is like it', async () => {
  const mine = '/Zotero/A/Kim 2020 - Phage.pdf', other = '/Zotero/B/Kim 2021 - Phage.pdf';
  const gone = dropboxOf([other]);
  await assert.rejects(() => gone.read(mine), error => error.missing === true && /없습니다/.test(error.message));
  assert.deepEqual(gone.fetched, [mine], 'another paper’s file is not even fetched');
  assert.equal(await dropboxOf([other, '/Zotero/C/Kim 2020 - Phage.pdf']).read(mine), '/Zotero/C/Kim 2020 - Phage.pdf');
  // Taken out of the folder, with another like it left in there.
  assert.equal(await dropboxOf([other, '/Old/Kim 2020 - Phage.pdf']).read(mine), '/Old/Kim 2020 - Phage.pdf');
  // A Mac spells a Korean name out in its parts, and Dropbox gives it either way.
  const korean = '/Zotero/파지/박테리아 방어.pdf';
  for (const [there, said] of [['NFC', 'NFD'], ['NFD', 'NFC']]) {
    assert.equal(await dropboxOf([korean.normalize(there)]).read('/Zotero/박테리아 방어.pdf'.normalize(said)), korean.normalize(there), there);
  }
});

test('of two files of one name nobody can say which is this paper’s, and that is what is said', async () => {
  for (const files of [['/Zotero/B/a.pdf', '/Zotero/C/a.pdf'], ['/Old/a.pdf', '/Older/a.pdf']]) {
    const two = dropboxOf(files);
    await assert.rejects(() => two.read('/Zotero/A/a.pdf'), error => error.missing === true && /이름이 같은 파일이 여러 개/.test(error.message));
    assert.deepEqual(two.fetched, ['/Zotero/A/a.pdf']);
  }
  // One of them in the folder of the papers is the one.
  assert.equal(await dropboxOf(['/Zotero/B/a.pdf', '/Old/a.pdf']).read('/Zotero/A/a.pdf'), '/Zotero/B/a.pdf');
});

test('a search that failed does not say that the file is missing', async () => {
  for (const [search, so] of [[() => new Response('', {status: 503}), /503/], [() => new Response('', {status: 429}), /429/], [() => { throw new TypeError('Load failed'); }, /Load failed/]]) {
    await assert.rejects(() => dropboxOf([], {search}).read('/Zotero/A/a.pdf'), error => !error.missing && so.test(error.message));
  }
  // A folder that is not there is no failure: the file is looked for everywhere then.
  const nowhere = ({path}) => (path ? new Response('{"error_summary":"path/not_found/"}', {status: 409}) : null);
  assert.equal(await dropboxOf(['/Old/a.pdf'], {search: nowhere}).read('/Zotero/A/a.pdf'), '/Old/a.pdf');
});

/* The two clouds, each connected for good, with what the token is asked of answered by `token` and everything else by `rest`. */
const connected = (token, rest = async () => new Response(JSON.stringify({entries: [], files: []}))) => [
  ['dropbox', createDropbox, {'np.db.app': 'A', 'np.db.refresh': 'RT'}, 'np.db.refresh'],
  ['gdrive', F.createGoogleDrive, {'np.gd.client': 'C', 'np.gd.secret': 'S', 'np.gd.refresh': 'RT'}, 'np.gd.refresh']
].map(([name, make, seed, refresh]) => {
  const store = fakeStore(seed), ask = {token};
  return {name, store, ask, held: () => store.getItem(refresh), cloud: make({store, fetchImpl: (url, init) => (/token$/.test(String(url)) ? ask.token(url, init) : rest(url, init))})};
});
const GOOD_TOKEN = async () => new Response(JSON.stringify({access_token: 'AT', expires_in: 14400}));

test('a key typed wrongly, and a cloud that is not well for a moment, leave the connection where it is', async () => {
  const no = (status, error) => async () => new Response(JSON.stringify(error ? {error} : {}), {status});
  // Whose it is to put right is said as well: a key is the reader's, a cloud that is not well is nobody's here.
  for (const [token, theirs] of [[no(401, 'invalid_client'), true], [no(400, 'invalid_client'), true], [no(401), true], [no(503), false], [no(429), false], [no(500, 'server_error'), false]]) {
    for (const {name, cloud, ask, held} of connected(token)) {
      await assert.rejects(() => cloud.access(), error => (error.need === name) === theirs && !error.expired);
      assert.equal(held(), 'RT', name);
      assert.equal(cloud.linked, true);
      ask.token = GOOD_TOKEN;
      assert.equal(await cloud.access(), 'AT', 'and it is good again as soon as that is over');
    }
  }
  // One that was taken back is of no use to anybody, whatever number that is said with.
  for (const status of [400, 401]) for (const {name, cloud, held} of connected(no(status, 'invalid_grant'))) {
    await assert.rejects(() => cloud.access(), error => error.need === name);
    assert.equal(held(), null, name);
  }
});

test('one refusal of a Google token that is still good does not end the connection', async () => {
  let asked = 0;
  const store = fakeStore({'np.gd.client': 'C', 'np.gd.access': 'AT', 'np.gd.until': String(Date.now() + 1e7)});
  const gd = F.createGoogleDrive({store, fetchImpl: async () => (++asked === 1 ? new Response('', {status: 401}) : new Response(JSON.stringify({files: [{id: 'D', name: 'x.m4b'}]})))});
  assert.deepEqual((await gd.list('/')).map(entry => entry.name), ['x.m4b']);
  assert.equal(gd.linked, true);
});

/* Everything that was asked for has had its turn. */
const turns = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve)); };

test('a token that never comes is given up, and whoever asks next asks anew', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  for (const {name, cloud, ask, held} of connected(() => new Promise(() => {}))) {
    let end = '';
    cloud.access().then(() => { end = 'came'; }, error => { end = error.offline ? 'no signal' : 'other'; });
    await turns();
    t.mock.timers.tick(19_000);
    await turns();
    assert.equal(end, '', 'a slow one is waited for');
    t.mock.timers.tick(1_000);
    await turns();
    assert.equal(end, 'no signal', name);
    assert.equal(held(), 'RT');
    ask.token = GOOD_TOKEN;
    assert.equal(await cloud.access(), 'AT', name);
  }
});

test('a list of voices that cannot be had again is not an empty one', async () => {
  let fails = false, lists = 0, clock = 0;
  const dropbox = {linked: true, async list() { lists++; if (fails) throw new TypeError('Load failed'); return [{name: 'A paper.m4b', path: '/논문 음성/A paper.m4b'}]; }};
  const index = F.bakedIndex({dropbox, now: () => clock}), names = async how => (await index.names(how)).map(entry => entry.name);
  assert.deepEqual(await names(), ['A paper.m4b']);
  fails = true;
  assert.deepEqual(await names({refresh: true}), ['A paper.m4b'], 'what is known of it stays');
  assert.match(index.error.message, /Load failed/, 'and that it could not be asked is known too');
  fails = false;
  clock = 1000;
  assert.deepEqual(await names(), ['A paper.m4b']);
  assert.equal(lists, 3, 'so the next one to look asks again, though the list is not old');
  assert.equal(index.error, null);
  await names();
  assert.equal(lists, 3);
});

test('a list that never comes is not waited for for ever, and one that comes late is taken all the same', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const waiting = [];
  const index = F.bakedIndex({dropbox: {linked: true, list: () => new Promise((come, fail) => waiting.push({come, fail}))}, now: () => 0});
  const told = [], look = () => { index.names().then(list => told.push(list.map(entry => entry.name).join())); };
  look();
  look();
  await turns();
  assert.equal(waiting.length, 1, 'two papers opened at once ask one question between them');
  t.mock.timers.tick(20_000);
  await turns();
  assert.deepEqual(told, ['', '']);
  assert.ok(index.error, 'which is not to say that there are none');
  // Asked again beside the one that did not come: the first of them to be here is the list.
  look();
  await turns();
  assert.equal(waiting.length, 2);
  waiting[0].come([{name: 'A paper.m4b'}]);
  await turns();
  assert.equal(told.at(-1), 'A paper.m4b');
  assert.equal(index.error, null);
  // And what becomes of the other changes nothing any more.
  waiting[1].fail(new TypeError('Load failed'));
  await turns();
  assert.equal(index.error, null);
  look();
  await turns();
  assert.deepEqual([told.at(-1), told.length, waiting.length], ['A paper.m4b', 4, 2]);
});

test('the folder of voices is the one meant, however it was written, and a list broken off is not the whole of it', async () => {
  const asked = [], store = fakeStore(CLOUD), entry = name => ({'.tag': 'file', name, path_display: `/논문 음성/${name}`});
  const db = createDropbox({store, fetchImpl: async (url, init) => {
    const {path, cursor} = init.body ? JSON.parse(init.body) : JSON.parse(init.headers['Dropbox-API-Arg']);
    asked.push(path);
    if (cursor === 'gone') return new Response('{"error_summary":"reset/"}', {status: 409});
    if (path === '/dead') return new Response('{"entries": [{".tag": "file", ');
    if (path === '/half') return new Response(JSON.stringify({entries: [entry('A.m4b')], has_more: true, cursor: 'gone'}));
    if (path && !/^\/.*[^/]$/.test(path)) return new Response('did not match pattern', {status: 400});
    if (url === DROPBOX.link) return new Response(JSON.stringify({link: `https://dl.test${path}`}));
    return url === DROPBOX.download ? new Response(path) : new Response(JSON.stringify({entries: path === '/논문 음성' ? [entry('A.m4b')] : []}));
  }});
  for (const folder of ['/논문 음성', '논문 음성', '/논문 음성/', '논문 음성//']) assert.deepEqual((await db.list(folder)).map(e => e.path), ['/논문 음성/A.m4b'], folder);
  assert.equal(await db.link('논문 음성/A.m4b'), 'https://dl.test/논문 음성/A.m4b');
  assert.equal(new TextDecoder().decode(await db.download('논문 음성/A.json')), '/논문 음성/A.json');
  await db.list('/');
  assert.equal(asked.at(-1), '', 'the whole of a Dropbox has no name');
  await assert.rejects(() => db.list('/half'), /409/, 'half of it would say of the rest that it was never baked');
  await assert.rejects(() => db.list('/dead'), 'and one that died on its way, of all of them');
});

/* ---- a voice that is too long to be held in hand ---- */
const MB = 1024 * 1024;
/* An answer of these megabytes, each filled with its own number, that come one at a time as they are asked for. `dies` after so many. */
function streamed(size, {dies = Infinity} = {}) {
  const road = {given: 0, let: false};
  road.answer = new Response(new ReadableStream({
    pull: to => { if (road.given === dies) to.error(new TypeError('Load failed')); else if (road.given === size) to.close(); else to.enqueue(new Uint8Array(MB).fill(++road.given)); },
    cancel: () => { road.let = true; }
  }, {highWaterMark: 0}));
  return road;
}
const firsts = buffer => { const all = new Uint8Array(buffer); return Array.from({length: Math.ceil(all.length / MB)}, (_, i) => all[i * MB]); };

test('what is too long to be held is handed on a piece at a time, and no more of it is taken before that is put away', async () => {
  const road = streamed(10), pieces = [], heard = [];
  let put = null;
  const whole = F.wholeOf(road.answer, size => heard.push(size / MB), bytes => { pieces.push(bytes); return new Promise(go => { put = go; }); });
  for (let i = 0; i < 30; i++) await turns();
  assert.deepEqual([pieces.length, road.given], [1, 4], 'the phone is not done with the first of it');
  put();
  for (let i = 0; i < 30; i++) await turns();
  assert.deepEqual([pieces.length, road.given], [2, 8]);
  put();
  const rest = await whole;
  assert.deepEqual([...pieces, rest].map(firsts), [[1, 2, 3, 4], [5, 6, 7, 8], [9, 10]]);
  assert.deepEqual(heard, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 'and that it is coming is heard all the way');
  // Whoever has no pieces put away is given all of it, as ever.
  assert.deepEqual(firsts(await F.wholeOf(streamed(6).answer, () => {})), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(firsts(await F.wholeOf(streamed(6).answer)), [1, 2, 3, 4, 5, 6]);
});

test('one that cannot be put away, dies, or is wanted no more is let go of', async () => {
  const full = streamed(10), left = streamed(10), dead = streamed(10, {dies: 5}), pieces = [];
  await assert.rejects(() => F.wholeOf(full.answer, null, async () => { throw new Error('no room'); }), /no room/);
  assert.deepEqual([full.let, full.given], [true, 4], 'nor does the rest of it go on coming');
  await assert.rejects(() => F.wholeOf(left.answer, size => size < 2 * MB, async () => {}));
  assert.deepEqual([left.let, left.given], [true, 2]);
  await assert.rejects(() => F.wholeOf(dead.answer, null, async bytes => { pieces.push(firsts(bytes)); }), /Load failed/);
  assert.deepEqual(pieces, [[1, 2, 3, 4]], 'half of it is not called the whole');
});

test('either cloud hands a voice on in pieces, asked a second time or found under another folder as well', async () => {
  const signed = {'np.gd.client': 'C', 'np.gd.secret': 'S', 'np.gd.refresh': 'RT', 'np.gd.access': 'AT', 'np.gd.until': String(Date.now() + 1e7)};
  let refused = 0;
  const clouds = {
    dropbox: createDropbox({store: fakeStore(CLOUD), fetchImpl: async (url, init) => {
      if (url !== DROPBOX.download) return new Response(JSON.stringify({matches: [{metadata: {metadata: {'.tag': 'file', name: 'A paper.m4b', path_display: '/옮긴 곳/A paper.m4b'}}}]}));
      return JSON.parse(init.headers['Dropbox-API-Arg']).path === VOICE ? new Response('{"error_summary":"path/not_found/"}', {status: 409}) : streamed(6).answer;
    }}),
    gdrive: F.createGoogleDrive({store: fakeStore(signed), fetchImpl: async url => {
      if (/token$/.test(String(url))) return GOOD_TOKEN();
      if (/alt=media/.test(String(url))) return ++refused === 1 ? new Response('', {status: 401}) : streamed(6).answer;
      return new Response(JSON.stringify({files: [{id: 'D', name: 'A paper.m4b'}]}));
    }})
  };
  for (const [name, cloud] of Object.entries(clouds)) {
    const pieces = [], heard = [];
    const rest = await cloud.download(VOICE, size => heard.push(size / MB), async bytes => { pieces.push(firsts(bytes)); });
    assert.deepEqual([pieces, firsts(rest), heard.length], [[[1, 2, 3, 4]], [5, 6], 6], name);
  }
  assert.equal(refused, 2);
});

/* A phone that puts a voice away as it comes (`fill`): `room` for it or not. And a cloud that has it on its list, and with it what it `has`,
   with an address to play it from or not. */
function filling({room = true, link = true, has = [VOICE, TIMES], dies = false} = {}) {
  const did = [], cache = phoneCache();
  const dropbox = {linked: true, list: async () => [{name: 'A paper.m4b', path: VOICE}], async link(path) { did.push('link'); return link && has.includes(path) ? 'https://dl.test/voice' : ''; },
    async download(path, onPart, onPiece) {
      did.push(`${path === TIMES ? 'times' : 'voice'}${onPiece ? ' in pieces' : ''}`);
      if (!has.includes(path)) throw Object.assign(new Error('not there'), {missing: true});
      if (dies) throw new TypeError('Load failed');
      return path === TIMES ? asBytes({marks: [{at: 0, text: 'One.'}]}) : new Uint8Array([3]).buffer;
    }};
  const put = cache.put;
  Object.assign(cache, {
    async put(key, value) { did.push(`put ${key === TIMES ? 'times' : 'voice'}`); return put(key, value); },
    async fill(key, download) { const bytes = await download(() => true, async () => {}); if (room) cache.held.set(key, bytes); return room; }});
  return {did, cache, dropbox, had: how => F.bakedAudio({title: 'A paper', dropbox, cache, index: F.bakedIndex({dropbox}), ...how})};
}

test('a voice is played from an address where there is one, and else from this phone, where it is put away as it comes', async () => {
  const far = filling(), near = filling({link: false}), full = filling({link: false, room: false});
  assert.deepEqual(await far.had(), {path: VOICE, url: 'https://dl.test/voice', fromCache: false});
  assert.deepEqual(far.did, ['link']);
  const kept = await near.had();
  assert.deepEqual([kept.kept, kept.fromCache, new Uint8Array(kept.bytes)[0], near.did], [true, false, 3, ['link', 'voice in pieces']]);
  assert.deepEqual([(await near.had()).fromCache, near.did.length], [true, 2], 'it is here from then on');
  // There is no room for it here: it is held in hand, for want of anything better, and nobody is told that it is kept.
  const held = await full.had();
  assert.deepEqual([held.kept, new Uint8Array(held.bytes)[0], full.did, full.cache.held.size], [undefined, 3, ['link', 'voice in pieces', 'voice'], 0]);
});

test('one that has broken off on its way is brought here whole, and only without room for it played from afar again', async () => {
  const near = filling(), full = filling({room: false}), none = filling({has: []}), dead = filling({dies: true});
  assert.equal((await near.had({whole: true})).kept, true);
  assert.deepEqual(near.did, ['voice in pieces'], 'nobody asks for an address');
  assert.deepEqual([(await full.had({whole: true})).url, full.did], ['https://dl.test/voice', ['voice in pieces', 'link']]);
  assert.equal(await none.had({whole: true}), null);
  await assert.rejects(() => dead.had({whole: true}), /Load failed/, 'which is not to say that there is none');
  assert.equal(dead.cache.held.size, 0);
});

test('a voice listened to for long is kept the same way, its times with it', async () => {
  const near = filling(), full = filling({room: false}), dead = filling({dies: true});
  const keep = one => F.keepBaked({path: VOICE, dropbox: one.dropbox, cache: one.cache});
  assert.deepEqual([await keep(near), near.did], [true, ['times', 'put times', 'voice in pieces']]);
  assert.deepEqual([await keep(near), near.did.length], [true, 3]);
  assert.deepEqual([await keep(full), await keep(dead)], [false, false]);
  // One brought here whole by another way has its times kept beside it as well, or it could not be followed with no signal.
  const other = filling();
  await other.had({whole: true});
  await F.bakedMarks({path: VOICE, dropbox: other.dropbox, cache: other.cache, keep: true});
  assert.equal((await F.bakedMarks({path: VOICE, cache: other.cache, kept: true})).marks[0].text, 'One.');
  const passing = filling();
  await F.bakedMarks({path: VOICE, dropbox: passing.dropbox, cache: passing.cache});
  assert.equal(passing.cache.held.size, 0, 'and one that is only played from afar leaves nothing here');
});

test('Dropbox recognises a moved filename regardless of case and still rejects ambiguity', async () => {
  const file = '/Zotero/A/Kim Phage.pdf', other = '/Zotero/B/kim phage.PDF';
  assert.equal(await dropboxOf([other]).read(file), other);
  await assert.rejects(() => dropboxOf([other, '/Zotero/C/Kim Phage.pdf']).read(file), /이름이 같은 파일이 여러 개/);
});
