/* The app itself, kept on this phone so that 논문 opens with no signal — and opens whole. The library lives in
   IndexedDB, and every request to api.zotero.org goes to the network: a cached answer would show a stale library.

   What is kept is a BUILD: every file of one release, taken in together or not at all, in a cache under its name,
   and a page is given all of its files out of one of them. Up to v55 each file was asked for by itself and answered
   by whichever came first, the site or this phone, so a release that was just arriving, or a signal that lasted for
   half of it, could put a new app.js beside an old files.js. One name the old file does not have is enough for no
   part of the app to start: a blank page, on a home screen that has no button to load it again. */
const CACHE = 'nonmun-v59';
const SHELL = ['index.html', 'app.css', 'app.js',
               'read.js', 'play.js', 'files.js', 'pdfview.js', 'marks.js', 'figures.js', 'list.js', 'net.js', 'translate.js', 'i18n.js', 'en.js',
               'manifest.webmanifest', 'icon-192.png?v=4', 'icon-512.png?v=4', 'icon-180.png?v=4'];
/* pdf.js and its fonts, apart from the builds: four megabytes that are the same from one to the next, and without
   which no saved PDF opens. They never change under this name, so another pdf.js needs another (a test sees to it).
   The viewer is brought in with the app; a font or a character map is kept from the first PDF that wanted it. */
const VENDOR = 'nonmun-pdfjs-4.10.38';
const VENDORED = /\/vendor\//;
const VIEWER = ['vendor/pdf.min.js', 'vendor/pdf.worker.min.js'];
/* How long an opening waits: to hear whether there is a newer build, and for that build to come down. */
const ASK = 1000, SLOW = 2500;
/* And how long before a request is given up on. A tunnel does not refuse one, it swallows it. */
const LOST = 10_000, LOST_ALL = 60_000;

const at = name => new URL(name, location.href).href;
const after = (ms, value) => new Promise(resolve => setTimeout(resolve, ms, value));
const isBuild = name => /^nonmun-v\d/.test(name);

/* ---------- what is here ---------- */
/* Written down beside the files of a build: when it was `taken` in, and only once all of it was; that it has
   `opened` on this phone; or that it has `failed` to, and why. */
const mark = what => at(`sw.js?${what}`);
const note = (cache, what, text) => cache.put(mark(what), new Response(String(text)));

/* The builds that are here whole, the one last taken in first. */
async function builds() {
  const held = await Promise.all((await caches.keys()).filter(isBuild).map(async name => {
    const cache = await caches.open(name);
    const [taken, opened, failed] = await Promise.all(['taken', 'opened', 'failed'].map(what => cache.match(mark(what))));
    return taken && {name, at: Number(await taken.text()), opened: !!opened, failed: failed ? await failed.text() || 'failed' : ''};
  }));
  return held.filter(Boolean).sort((a, b) => b.at - a.at);
}
/* The one a page is given: the newest that has not failed here. If all of them have, the newest. */
async function best() {
  const held = await builds();
  return (held.find(build => !build.failed) || held[0] || {name: ''}).name;
}
/* The newest from now on, whatever the clock of this phone has been doing. */
const newest = async cache => note(cache, 'taken', Math.max(Date.now(), ((await builds())[0] || {at: 0}).at + 1));
/* Two are kept: the newest, and one to go back to — the last that is known to open, if there is one. Seen to only
   when a page is up, because one that is still being given out may be of any of them. */
async function tidy() {
  const [, ...older] = await builds();
  const spare = older.find(build => build.opened && !build.failed) || older.find(build => !build.failed);
  await Promise.all(older.filter(build => build !== spare).map(build => caches.delete(build.name)));
}

/* ---------- a build taken in ---------- */
/* Whether the files are of a piece: what each module asks of another is there to be had, and every one of them says
   that it is of this build. A release caught half way through being published is not one. It might not start; and an
   old page or an old look among new files would start, and stay on this phone until the next release. */
function ofAPiece(name, texts) {
  if (!(texts.get('app.js') || '').includes(`BUILD = '${name}'`)) throw new Error(`app.js is not of ${name}`);
  const offered = new Map([...texts].map(([file, text]) => [file, new Set((text.match(/^export .*$/gm) || []).join(' ').match(/[\w$]+/g))]));
  for (const [file, text] of texts) {
    for (const [, asked, from] of text.matchAll(/^import ([^;]*?) from '\.\/([^']+)'/gm)) {
      const names = asked.startsWith('{') ? [...asked.matchAll(/[{,]\s*([\w$]+)/g)].map(m => m[1]) : ['default'];
      const missing = names.filter(wanted => !(offered.get(from) || new Set()).has(wanted));
      if (missing.length) throw new Error(`${file} asks ${from} for ${missing.join(', ')}`);
    }
  }
  for (const [file, text] of texts) if (!new RegExp(`${name}(?![\\w.])`).test(text)) throw new Error(`${file} is not of ${name}`);
}
/* Every file is asked for under the build's own name, so that this phone has no copy of it from before. The site's
   servers do not go by that: for ten minutes they may still hand out an old file, whatever is asked, and that is
   what ofAPiece is for. Nothing is put away until all of it is here. Another worker may be at the same build: what the two of them write is the same, so nothing is taken
   out first, and each says that it is whole only of what it has written itself. */
async function takeIn(name, files, {afresh = false} = {}) {
  const got = await Promise.race([after(LOST_ALL), Promise.all(files.map(async file => {
    const url = new URL(at(file)), asked = new URL(url);
    asked.searchParams.set('build', name);
    const answer = await fetch(asked.href, {cache: 'no-store'});
    const type = answer.headers.get('Content-Type') || '';
    if (!answer.ok || (/\.js$/.test(url.pathname) && !/javascript/.test(type))) throw new Error(`${file}: ${answer.status} ${type}`);
    return {file, url: url.href, body: await answer.arrayBuffer(), type};
  }))]);
  if (!got) throw new Error(`${name}: no answer`);
  ofAPiece(name, new Map(got.filter(({file}) => /\.(js|css|html)$/.test(file)).map(({file, body}) => [file, new TextDecoder().decode(body)])));
  const whole = async () => (await builds()).some(build => build.name === name);
  if (!afresh && await whole()) return name;
  const cache = await caches.open(name);
  try {
    await Promise.all(got.map(({url, body, type}) => cache.put(url, new Response(body, {headers: {'Content-Type': type}}))));
    await newest(cache);
    await cache.delete(mark('failed'));
  } catch (error) {
    if (afresh || !(await whole())) await caches.delete(name);          // no room for all of it, so none of it
    throw error;
  }
  return name;
}

/* What is out there: the name of the build and the files it is made of, out of the site's own copy of this file. */
async function released() {
  const text = await Promise.race([after(LOST, ''),
    fetch(at(`sw.js?at=${Date.now()}`), {cache: 'no-store'}).then(answer => (answer.ok ? answer.text() : ''))]);
  const [, name] = /const CACHE = '([^']+)'/.exec(text) || [], [, files] = /const SHELL = \[([^\]]*)\]/.exec(text) || [];
  if (!name || !files) throw new Error('the site did not say which build is out');
  return {name, files: files.match(/'[^']+'/g).map(file => file.slice(1, -1))};
}

/* One look at a time. `heard` is the build that is out, if this phone does not have it; `done` is when it does. */
let looking = null;
function look() {
  if (looking) return looking;
  const heard = released().then(async out => {
    const held = await builds(), here = held.find(build => build.name === out.name);
    if (!here) return out;
    // The site has gone back to an earlier one: whatever its number, it is the newest now.
    if (here !== held[0]) await newest(await caches.open(out.name));
    return null;
  });
  const done = heard.then(out => out && takeIn(out.name, out.files));
  const over = () => { looking = null; };
  done.then(over, over);
  looking = {heard, done};
  return looking;
}
/* What a page is told: the build it would be given now, and which one is out but would not open here. */
async function report() {
  const [last] = await builds();
  return {build: await best(), failed: last && last.failed ? last.name : '', why: last ? last.failed : ''};
}

/* ---------- giving it out ---------- */
/* The build the page being opened is made of. Settled once for each page, or the second half of one could come from
   a build that arrived while the first half was on its way. A worker started afresh does not know: null. */
let using = null;
const fromHere = async (name, file) => (name ? (await caches.open(name)).match(file) : undefined);
/* With no build here to give — the first visit, or a phone that has lost its copy — the site gives it, and is made
   to look: a copy kept by something on the way may be of any build. */
const fromSite = file => fetch(file, {cache: 'no-cache'});

/* An opening: the newest build there is, if the site says that there is one and it comes down while a reader would
   still wait; otherwise the newest there is here. All of it either way, and the rest goes on behind the page. */
async function page({heard, done}) {
  if (navigator.onLine !== false && await Promise.race([heard.catch(() => null), after(ASK)])) {
    await Promise.race([done.catch(() => null), after(SLOW)]);
  }
  using = await best();
  return await fromHere(using, at('index.html')) || fromSite(at('index.html'));
}
async function part(request) {
  if (using === null) using = await best();
  return await fromHere(using, request) || fromSite(request);
}
async function vendored(request) {
  const cache = await caches.open(VENDOR), held = await cache.match(request, {ignoreVary: true});
  if (held) return {answer: held};
  const answer = await fetch(request);
  return {answer, kept: answer.ok ? cache.put(request, answer.clone()) : null};
}
async function viewerToo() {
  const cache = await caches.open(VENDOR);
  for (const file of VIEWER.map(at)) {
    if (await cache.match(file, {ignoreVary: true})) continue;
    const answer = await fetch(file);
    if (answer.ok) await cache.put(file, answer);
  }
}

const HOME = [at('./'), at('index.html')].map(url => new URL(url).pathname);
/* Should the phone's own storage fail any of these, the site is still there. */
self.addEventListener('fetch', event => {
  const {request} = event, url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin || !url.href.startsWith(at('./'))) return;
  if (request.mode === 'navigate') {
    if (!HOME.includes(url.pathname)) return;
    const coming = look();
    event.waitUntil(coming.done.then(async name => {
      if (name) for (const client of await self.clients.matchAll({type: 'window'})) client.postMessage(await report());
    }).catch(() => {}).then(viewerToo).catch(() => {}));
    event.respondWith(page(coming).catch(() => fromSite(at('index.html'))));
  } else if (VENDORED.test(url.pathname)) {
    const got = vendored(request);
    event.waitUntil(got.then(({kept}) => kept).catch(() => {}));
    event.respondWith(got.then(({answer}) => answer, () => fetch(request)));
  } else {
    event.respondWith(part(request).catch(() => fromSite(request)));
  }
});

/* ---------- what a page asks ---------- */
/* The page did not come up. The build before it is given instead, and this one not again; if there is none, every
   file of what is out now is fetched afresh. Either way there is something to be opened again. */
async function setBack({why, build}) {
  /* The page says which build it is of: a worker started again since does not know, and by now there may be a newer
     one here that nobody has opened. One that is not here any more has nothing to be written beside. */
  const name = !build ? using || await best() : (await builds()).some(held => held.name === build) ? build : '';
  if (name) await note(await caches.open(name), 'failed', why || 'failed');
  using = null;
  if ((await builds()).every(build => build.failed)) {
    const out = await released();
    await takeIn(out.name, out.files, {afresh: true});
  }
  return {again: true};
}
async function cameUp({build}) {
  if (build && await caches.has(build)) {
    const cache = await caches.open(build);
    await note(cache, 'opened', Date.now());
    await cache.delete(mark('failed'));
  }
  await tidy();
  return report();
}
/* Asked for by hand (`again`), a build that would not open is fetched once more and given another chance. */
async function lookNow({again}) {
  await look().done;
  const [last] = await builds();
  if (again && last && last.failed) {
    const out = await released();
    await takeIn(out.name, out.files, {afresh: true});
  }
  return report();
}
const ASKED = {'take over': () => self.skipWaiting(), opened: cameUp, failed: setBack, look: lookNow};
self.addEventListener('message', event => {
  const asked = Object(event.data), answer = ASKED[asked.ask];
  if (!answer) return;
  const say = said => { if (event.ports && event.ports[0]) event.ports[0].postMessage(said); };
  event.waitUntil(Promise.resolve(asked).then(answer)
    .then(said => say(said || {}), error => say({error: String((error && error.message) || error)})));
});

/* ---------- one worker after another ---------- */
/* pdf.js used to lie in the cache of whichever build had fetched it, and went when that did. */
async function rescue() {
  const kept = await caches.open(VENDOR);
  for (const name of (await caches.keys()).filter(isBuild)) {
    const cache = await caches.open(name);
    for (const request of await cache.keys()) {
      if (VENDORED.test(request.url) && !(await kept.match(request))) await kept.put(request, await cache.match(request));
    }
  }
}
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    await rescue().catch(() => {});
    const held = await builds();
    if (!held.some(build => build.name === CACHE)) await takeIn(CACHE, SHELL);
    /* This one waits until a page is up and lets it in, or it could take over in the middle of one being given out.
       But where no build was here whole, there is none before it, or one that gives them out a file at a time. */
    if (!held.length) await self.skipWaiting();
  })());
});
/* What an earlier worker left that is not a whole build goes. Only what this app has put here: other pages of the
   same site keep things here too. */
self.addEventListener('activate', event => {
  event.waitUntil(Promise.all([self.clients.claim(), (async () => {
    const whole = (await builds()).map(build => build.name);
    const left = (await caches.keys()).filter(name => /^nonmun-/.test(name) && name !== VENDOR && !whole.includes(name));
    await Promise.all(left.map(name => caches.delete(name)));
  })()]).catch(() => {}));
});
