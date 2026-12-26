/* nonmun-v59 */
/* Reading the paper out loud on the phone.

   The player is a small state machine over the sentences read.js prepared. It never touches the
   DOM or the network: it is given an engine and tells the caller what changed, so the whole of
   it is tested without a phone.

     engine.speak({text, unit, at, lang, voiceURI, rate, onstart, onend, onerror})
     engine.cancel()            drop everything queued or speaking
     engine.pause() / resume()  when engine.supportsPause

   iOS Safari's speechSynthesis is the engine in the app (speechEngine below). Two things about
   it shape this file:
   - The first speak() must happen inside the tap that asked for it, so play() speaks at once
     rather than after an await.
   - The queue is global and an utterance nobody holds a reference to can be collected before it
     ends, so the engine keeps its own set of live utterances.

   One sentence is queued while the one before it is still speaking, so there is no gap between
   them; a pause or a jump cancels the queue and starts again from where the reader is. */

const RATE_MIN = 0.5, RATE_MAX = 2;
const clamp = (value, low, high, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(high, Math.max(low, n)) : fallback;
};

/* ---- the engine on this phone ---- */
export function speechEngine(win = globalThis) {
  const synth = win.speechSynthesis, Utterance = win.SpeechSynthesisUtterance;
  const live = new Set();
  let epoch = 0;
  const voices = () => { try { return Array.from(synth.getVoices() || []); } catch (_) { return []; } };
  return {
    name: 'speechSynthesis',
    supportsPause: true,
    available() { return !!synth && typeof Utterance === 'function'; },
    voices() { return voices().map(v => ({voiceURI: v.voiceURI, name: v.name, lang: v.lang, localService: !!v.localService, default: !!v.default})); },
    speak({text, lang, voiceURI, rate, volume, onstart, onend, onerror}) {
      const utterance = new Utterance(text);
      utterance.lang = lang || '';
      utterance.rate = rate || 1;
      /* The loudest the web can ask for is 1, which is the phone's own volume: a voice cannot be
         pushed past it from here. It is set anyway so that a quieter one can be asked for. */
      if (volume !== undefined) utterance.volume = Math.min(1, Math.max(0, Number(volume) || 0));
      if (voiceURI) { const voice = voices().find(v => v.voiceURI === voiceURI); if (voice) utterance.voice = voice; }
      const mine = epoch;
      live.add(utterance);
      utterance.onstart = () => { if (mine === epoch && onstart) onstart(); };
      utterance.onend = () => { live.delete(utterance); if (mine === epoch && onend) onend(); };
      utterance.onerror = event => {
        live.delete(utterance);
        if (mine !== epoch) return;
        const reason = String(event && event.error || 'error');
        if (reason === 'canceled' || reason === 'interrupted') return;
        if (onerror) onerror(reason);
      };
      synth.speak(utterance);
    },
    cancel() { epoch++; live.clear(); try { synth.cancel(); } catch (_) {} },
    speaking() { try { return !!(synth.speaking || synth.pending); } catch (_) { return false; } },
    pause() { try { synth.pause(); } catch (_) {} },
    resume() { try { synth.resume(); } catch (_) {} }
  };
}

/* The voice to read a paper with: one that speaks the paper's language, the better-sounding ones
   first. iOS names its best ones "Siri" or marks them enhanced/premium; the novelty voices are
   the ones that made the desktop read-aloud sound like a toy. */
const NOVELTY = /\b(?:albert|bad ?news|bahh|bells|boing|bubbles|cellos|deranged|wobble|fred|good ?news|hysterical|jester|junior|organ|princess|superstar|ralph|trinoids|whisper|zarvox)\b/i;
const FAVOURITE = {en: /^(?:samantha|alex|ava|zoe|siri)\b/i, ko: /^(?:yuna|sora|siri)\b|유나/i};

/* How good a voice sounds, which is the one thing a listener is choosing between. iOS ships a
   compact voice for every language and downloads the better ones on demand, so the same list can
   hold a tinny 1990s voice and a Siri one, and the names are the only way to tell them apart. */
export const TIERS = [['siri', 'Siri'], ['premium', '프리미엄'], ['enhanced', '고품질'], ['plain', '기본'], ['novelty', '장난감']];
export function voiceTier(voice) {
  const name = String(voice && voice.name || '');
  const both = `${name} ${voice && voice.voiceURI || ''}`;
  if (NOVELTY.test(name)) return 'novelty';
  if (/siri/i.test(both)) return 'siri';
  if (/premium/i.test(both)) return 'premium';
  if (/enhanced|neural/i.test(both)) return 'enhanced';
  return 'plain';
}
const TIER_RANK = {siri: 4, premium: 3, enhanced: 2, plain: 1, novelty: -100};

export function pickVoice(list, lang = 'en', savedURI = '') {
  const voices = Array.isArray(list) ? list : [];
  if (savedURI) { const kept = voices.find(v => v.voiceURI === savedURI); if (kept) return kept; }
  const code = baseLang(lang);
  const same = voices.filter(v => baseLang(v.lang) === code);
  if (!same.length) return null;
  return same.map((v, i) => ({v, i, s: voiceScore(v, code)})).sort((a, b) => b.s - a.s || a.i - b.i)[0].v;
}
function voiceScore(v, code) {
  const tier = TIER_RANK[voiceTier(v)] || 1;
  if (tier < 0) return -100;
  return tier * 10 + (FAVOURITE[code] && FAVOURITE[code].test(v.name || '') ? 3 : 0) + (v.default ? 1 : 0) + (v.localService ? 0.5 : 0);
}
export const baseLang = lang => String(lang || '').toLowerCase().replace('_', '-').split('-')[0];

/* The languages this app has anything to say about, in the reader's own words. Anything else is
   shown by its code rather than left blank: a voice nobody can name is still a voice. */
const LANGS = {ko: '한국어', en: '영어', ja: '일본어', zh: '중국어', de: '독일어', fr: '프랑스어',
               es: '스페인어', it: '이탈리아어', pt: '포르투갈어', ru: '러시아어', nl: '네덜란드어',
               sv: '스웨덴어', da: '덴마크어', no: '노르웨이어', fi: '핀란드어', pl: '폴란드어',
               tr: '터키어', ar: '아랍어', hi: '힌디어', th: '태국어', vi: '베트남어', id: '인도네시아어',
               he: '히브리어', cs: '체코어', el: '그리스어', hu: '헝가리어', ro: '루마니아어', uk: '우크라이나어'};
const REGIONS = {'en-gb': '영국', 'en-au': '호주', 'en-in': '인도', 'en-ie': '아일랜드', 'en-za': '남아공',
                 'zh-tw': '대만', 'zh-hk': '홍콩', 'pt-br': '브라질', 'fr-ca': '캐나다', 'es-mx': '멕시코'};
export function langName(code) {
  const full = String(code || '').toLowerCase().replace('_', '-');
  const base = baseLang(full);
  if (!base) return '';
  const name = LANGS[base] || base.toUpperCase();
  const region = REGIONS[full];
  return region ? `${name} (${region})` : name;
}

/* The voices this phone has, as a menu: the paper's own language first and whole, then every other
   language it can speak, each one headed by its name and cut to the few best in it. The point of
   showing the others at all is that papers quote, and that a reader may simply prefer a voice. */
export function voiceMenu(list, lang = 'en', {others = 6, each = 6} = {}) {
  const voices = (Array.isArray(list) ? list : []).filter(v => v && v.voiceURI);
  const code = baseLang(lang);
  const by = new Map();
  for (const voice of voices) {
    const key = baseLang(voice.lang) || '?';
    if (!by.has(key)) by.set(key, []);
    by.get(key).push(voice);
  }
  const order = (group, who) => group
    .map((v, i) => ({v, i, s: voiceScore(v, who)}))
    .sort((a, b) => b.s - a.s || a.i - b.i).map(x => x.v);
  const groups = [];
  if (by.has(code)) groups.push({lang: code, name: langName(code), voices: order(by.get(code), code)});
  const rest = [...by.keys()].filter(key => key !== code)
    .sort((a, b) => by.get(b).length - by.get(a).length || a.localeCompare(b))
    .slice(0, Math.max(0, others));
  for (const key of rest) groups.push({lang: key, name: langName(key), voices: order(by.get(key), key).slice(0, Math.max(1, each))});
  return groups;
}

/* A line to hear a voice say before it is chosen, in the language it speaks. */
const SAMPLES = {
  ko: '안녕하세요. 이 목소리로 논문을 읽어 드립니다.',
  en: 'Hello. This is the voice that will read your paper.',
  ja: 'こんにちは。この声で論文を読み上げます。',
  zh: '你好，我将用这个声音为你朗读论文。'
};
export const sampleFor = lang => SAMPLES[baseLang(lang)] || SAMPLES.en;

/* The language a paper is in, from the sentences themselves. Hangul first: a Korean paper quotes
   enough English, and borrows enough Chinese characters, to be mistaken for either. */
export function paperLanguage(units) {
  const sample = (Array.isArray(units) ? units : []).slice(0, 400).map(u => u.spoken || u.text || '').join(' ');
  const latin = (sample.match(/[A-Za-z]/g) || []).length;
  const hangul = (sample.match(/[가-힣]/g) || []).length;
  if (hangul > latin * 0.2) return 'ko';
  const kana = (sample.match(/[\u3040-\u30ff]/g) || []).length;
  if (kana > latin * 0.2) return 'ja';
  const han = (sample.match(/[\u4e00-\u9fff]/g) || []).length;
  if (han > latin * 0.2) return 'zh';
  return 'en';
}

/* ---- the player ---- */
/* How long a sentence should take, so a voice that has gone quiet can be told from a slow one. */
export function spokenSeconds(text, rate = 1) {
  const body = String(text || '');
  const words = body.trim().split(/\s+/).filter(Boolean).length;
  const hangul = (body.match(/[가-힣]/g) || []).length;
  return Math.max(1.2, (words / 2.7) + (hangul / 5.5)) / Math.max(0.5, rate);
}

/* ---- how much a voice is given at once ----
   iOS stops speaking part way through a long utterance, fires neither `end` nor `error`, and
   leaves `speaking` saying whatever it likes. The sentence then never finishes, the watchdog
   starts it again, it stops in the same place, and the reader hears the same sentence for ever.
   About one sentence in eighty in these papers is long enough for that (1.2% are over 400
   characters, a few per paper), which is exactly how often the reader met it.

   So nothing longer than VOICE_MAX is ever handed over whole. The sentence is unchanged on
   screen and is still one sentence to the player — only what the voice is given is cut, at the
   pause nearest the middle that a reader would take, outside any bracket. The desktop plugin
   has done this since it was written (CHUNK_MAX there); the phone never did. */
export const VOICE_MAX = 300, LEAST_PIECE = 60;
const CUTS = [/[.;:?!]\s/g, /,\s/g, /\s(?:and|but|or|which|that|while|whereas|because|although|however|therefore|thus)\s/gi, /\s/g];
export function splitForVoice(text, max = VOICE_MAX) {
  const body = String(text || '').trim();
  if (!body) return [];
  if (!max || body.length <= max) return [body];
  // Where the brackets are, so a list of genes is not cut in half.
  const depth = [];
  let open = 0;
  for (const ch of body) { if (ch === '(' || ch === '[') open++; depth.push(open); if ((ch === ')' || ch === ']') && open > 0) open--; }
  const middle = body.length / 2, least = Math.min(LEAST_PIECE, Math.floor(body.length / 4));
  let cut = -1;
  for (const rule of CUTS) {
    for (const outside of [true, false]) {
      rule.lastIndex = 0;
      let found, best = -1, nearest = Infinity;
      while ((found = rule.exec(body))) {
        const at = found.index + found[0].length;
        if (at < least || body.length - at < least) continue;
        if (outside && depth[found.index] > 0) continue;
        const off = Math.abs(at - middle);
        if (off < nearest) { nearest = off; best = at; }
      }
      if (best > 0) { cut = best; break; }
    }
    if (cut > 0) break;
  }
  if (cut < 0) cut = max;
  return [...splitForVoice(body.slice(0, cut), max), ...splitForVoice(body.slice(cut), max)];
}

export const WATCH_EVERY = 2500;
/* How many sentences' worth of silence a queue that claims to be speaking is given, and how
   many times one sentence may be started again before the paper goes on without it. */
export const STUCK = 3, GIVE_UP = 2;
/* How long a file may say that it is playing with its clock standing still. A signal comes and goes; this long is silence. */
export const DRY = 7_500;

export function createPlayer({
  engine, onChange = () => {}, rate = 1, lang = 'en', voiceURI = '', volume = 1,
  now = () => Date.now(),
  every = (fn, ms) => setInterval(fn, ms),
  stopEvery = id => clearInterval(id)
} = {}) {
  if (!engine) throw new Error('an engine is required');
  let list = [], index = 0, status = 'idle', generation = 0, queuedTo = -1, entered = -1, error = '';
  let heard = 0, watch = null, revivals = 0, stuckAt = -1, tries = 0;
  let speakRate = clamp(rate, RATE_MIN, RATE_MAX, 1), speakLang = lang || 'en', speakVoice = voiceURI || '';
  let speakVolume = clamp(volume, 0, 1, 1);
  const state = () => ({status, index, total: list.length, unit: list[index] || null,
                       rate: speakRate, lang: speakLang, voiceURI: speakVoice, volume: speakVolume,
                       error, revivals});
  const emit = type => { try { onChange({type, state: state()}); } catch (_) {} };
  const alive = () => { heard = now(); };
  const sayable = unit => {
    const spoken = String(unit && unit.spoken || unit && unit.text || '').trim();
    const lead = unit && unit.lead ? String(unit.lead).replace(/[.。]?\s*$/, '. ') : '';
    return (lead + spoken).trim();
  };

  /* iOS drops the speech queue now and then — the screen dims, a notification arrives, the app
     goes to the background — and says nothing about it, leaving the reader looking at a sentence
     that never finishes. So while it is meant to be playing, a sentence that has had long enough
     to be spoken and has made no sound is started again.

     `speaking()` is not proof of life: the queue iOS abandoned when the app went away still says
     it is speaking when the app comes back, and a watchdog that believed it would wait for ever.
     So it buys time (STUCK sentences' worth) and no more. A file is the exception — an audio
     element that says it is playing is playing, and interrupting it would be the only thing in
     this function a listener could hear. Unless its clock stands still: then it has run dry on its
     way here, and that is told ('dry') to whoever may have another voice. */
  function watchdog() {
    if (status !== 'playing') return;
    if (engine.still && engine.still(now()) >= DRY) { emit('dry'); return; }
    const due = spokenSeconds(sayable(list[index]), speakRate) * 1000 + 6000;
    const quiet = now() - heard;
    if (quiet < due) return;
    if (engine.speaking && engine.speaking() && (engine.baked || quiet < due * STUCK)) return;
    revive();
  }

  /* A sentence the voice will not say is left behind rather than read for ever. Starting it
     again is right the first time — the queue was dropped and the words were never heard — but
     a sentence that has now failed GIVE_UP times will fail the next time too, and a reader
     listening to the same words for the fourth time has lost the paper, not one sentence. */
  function revive() {
    if (stuckAt !== index) { stuckAt = index; tries = 0; }
    tries++;
    revivals++;
    emit('stalled');
    if (tries <= GIVE_UP) { startAt(index); return; }
    stuckAt = -1; tries = 0;
    if (index + 1 >= list.length) { status = 'done'; watching(false); emit('done'); return; }
    emit('skipped');
    startAt(index + 1);
  }
  function watching(on) {
    if (on && !watch) watch = every(watchdog, WATCH_EVERY);
    if (!on && watch) { stopEvery(watch); watch = null; }
  }

  function enqueue(at, mine, {continues = false} = {}) {
    const unit = list[at];
    if (!unit) return;
    queuedTo = at;
    /* A file is not cut up: there, `at` is a place in the recording, and asking for it twice
       would play the same seconds twice. Only a voice synthesising the words is given pieces. */
    const pieces = engine.baked ? [sayable(unit)] : splitForVoice(sayable(unit));
    const last = pieces.length - 1;
    pieces.forEach((text, part) => {
      engine.speak({
        text, unit, at, part, parts: pieces.length, continues,
        lang: speakLang, voiceURI: speakVoice, rate: speakRate, volume: speakVolume,
        // Every piece spoken is a sign of life, so a long sentence is never mistaken for a dead one.
        onstart: () => { alive(); if (part === 0) onStart(mine, at); },
        onend: () => { alive(); if (part === last) onEnd(mine, at); },
        onerror: reason => fail(mine, reason)
      });
    });
  }
  function onStart(mine, at) {
    // A start for a sentence already passed is iOS repeating itself, not the reader going back.
    if (mine !== generation || at <= entered) return;
    alive();
    entered = at; index = at; status = 'playing'; error = '';
    // The next sentence is queued as this one starts, so the engine runs them together.
    if (at + 1 < list.length && queuedTo < at + 1) enqueue(at + 1, mine, {continues: true});
    emit('sentence');
  }
  function onEnd(mine, at) {
    if (mine !== generation) return;
    alive();
    if (at === stuckAt) { stuckAt = -1; tries = 0; }      // it was said in the end
    if (at + 1 >= list.length) { status = 'done'; watching(false); emit('done'); return; }
    // A sentence that ended without ever starting (iOS drops one now and then): move on.
    if (entered < at + 1 && queuedTo < at + 1) enqueue(at + 1, mine, {continues: true});
  }
  function fail(mine, reason) {
    if (mine !== generation) return;
    generation++; try { engine.cancel(); } catch (_) {}
    watching(false);
    status = 'error'; error = String(reason || 'error'); emit('error');
  }
  function startAt(at) {
    generation++;
    const mine = generation;
    try { engine.cancel(); } catch (_) {}
    // Only speechSynthesis stays paused across cancel(); calling resume() on a baked <audio>
    // element before enqueue() seeks would briefly play audio at the old timestamp.
    if (engine.supportsPause !== false && !engine.baked) try { engine.resume(); } catch (_) {}
    index = Math.max(0, Math.min(list.length - 1, at));
    entered = -1; queuedTo = index - 1; status = 'playing'; error = '';
    alive();
    watching(true);
    emit('status');
    enqueue(index, mine);
  }

  const api = {
    load(units, {at = 0} = {}) {
      api.stop();
      list = Array.isArray(units) ? units : [];
      index = Math.max(0, Math.min(list.length ? list.length - 1 : 0, Number(at) || 0));
      status = 'idle'; entered = -1; queuedTo = -1;
      emit('status');
      return state();
    },
    state, units: () => list,
    play(from) { if (!list.length) return state(); startAt(from === undefined ? (status === 'done' ? 0 : index) : from); return state(); },
    pause() {
      if (status !== 'playing') return state();
      if (engine.supportsPause === false) { generation++; try { engine.cancel(); } catch (_) {} queuedTo = index - 1; entered = -1; }
      else try { engine.pause(); } catch (_) {}
      watching(false);
      status = 'paused'; emit('status');
      return state();
    },
    resume() {
      if (status !== 'paused') return state();
      // Safari forgets a paused queue when the screen locks; starting the sentence again is the one reliable way back.
      if (engine.supportsPause === false || entered < 0) { startAt(index); return state(); }
      status = 'playing'; try { engine.resume(); } catch (_) {}
      emit('status');
      return state();
    },
    toggle() { return status === 'playing' ? api.pause() : status === 'paused' ? api.resume() : api.play(); },
    stop() {
      generation++; try { engine.cancel(); } catch (_) {}
      watching(false);
      queuedTo = -1; entered = -1;
      if (status !== 'idle') { status = 'idle'; emit('status'); }
      return state();
    },
    seek(to) {
      if (!list.length) return state();
      const target = Math.max(0, Math.min(list.length - 1, Math.round(Number(to) || 0)));
      if (status === 'playing') { startAt(target); return state(); }
      generation++; try { engine.cancel(); } catch (_) {}
      index = target; entered = -1; queuedTo = -1;
      emit('sentence');
      return state();
    },
    /* Back from somewhere else — another app, a locked screen, a phone call. iOS stops a page's
       own voice when the page goes away and tells it nothing when it returns, so the sentence
       that was being read is started again rather than left hanging. Something that is still
       making a sound is left alone: a baked file plays through all of this, which is what it is
       for. */
    wake() {
      if (status !== 'playing') return state();
      if (engine.speaking && engine.speaking()) { alive(); return state(); }
      revivals++;
      emit('stalled');
      startAt(index);
      return state();
    },
    next() { return api.seek(index + 1); },
    prev() { return api.seek(index - 1); },
    setRate(value) {
      speakRate = clamp(value, RATE_MIN, RATE_MAX, speakRate);
      if (status === 'playing') {
        if (typeof engine.setRate === 'function') { try { engine.setRate(speakRate); } catch (_) {} emit('settings'); }
        else startAt(index);
      } else emit('settings');
      return speakRate;
    },
    /* Changed while a sentence is being spoken, the sentence starts again: the engine fixed the
       loudness when it took the words, and there is no way to turn one that is already speaking. */
    setVolume(value) {
      const was = speakVolume;
      speakVolume = clamp(value, 0, 1, speakVolume);
      if (speakVolume !== was && status === 'playing') startAt(index); else emit('settings');
      return speakVolume;
    },
    setVoice(uri, language) {
      speakVoice = uri || '';
      if (language) speakLang = language;
      if (status === 'playing') startAt(index); else emit('settings');
      return speakVoice;
    }
  };
  return api;
}

/* The speeds offered. 2× is the top because that is where the engine stops; it is there for a
   second listen and for the parts of a paper nobody needs every word of. */
export const RATES = [0.8, 1, 1.2, 1.5, 1.8, 2];

/* The sections of a paper and where each one starts, for jumping about in a long one. */
export function sectionsOf(units) {
  const out = [];
  (units || []).forEach((unit, index) => {
    const name = unit && unit.section;
    if (name && (!out.length || out[out.length - 1].name !== name)) out.push({name, index});
  });
  return out;
}

/* ---------- a voice that was made earlier ----------
   The Mac reads a paper with Supertonic ahead of time and leaves one audiobook file. That file is
   the same engine contract as speechSynthesis — speak a sentence, say when it starts and when it
   ends — except that nothing is synthesised: the element is moved to where the sentence begins and
   played until it ends. The player above cannot tell the difference, so everything built on it
   (next, previous, the transcript, sleep, carrying on to the next paper) works unchanged.

   iOS keeps an audio element playing with the screen off, which is the whole reason for this.

   `audio` is an HTMLAudioElement (or anything with currentTime, play, pause and timeupdate), and
   `marks` is [{at, seconds}] in the order the units are in. */
export function bakedVoice({audio, marks = [], name = 'baked'} = {}) {
  const list = Array.isArray(marks) ? marks : [];
  /* The queue is what makes this a voice rather than a seek: speechSynthesis takes a sentence and
     says it when the one before it is done, and the player above queues the next sentence the
     moment the current one starts. Without a queue here, each of those would move the element and
     the file would jump to the end. */
  let queue = [], playing = null, epoch = 0, watching = false, mutedForSeek = false, pumping = false;
  let stood = {};
  const listeners = [];
  const history = [];
  const note = (ev, extra = {}) => {
    try {
      history.push({
        t: Date.now(), ev,
        at: playing ? playing.at : -1,
        begin: playing ? Number(playing.begin.toFixed(2)) : -1,
        until: playing ? Number(playing.until.toFixed(2)) : -1,
        ct: Number((Number(audio.currentTime) || 0).toFixed(2)),
        dur: Number.isFinite(Number(audio.duration)) ? Number(Number(audio.duration).toFixed(2)) : null,
        paused: !!audio.paused, seeking: !!audio.seeking, rate: Number(audio.playbackRate) || 1,
        ...extra
      });
      if (history.length > 40) history.shift();
    } catch (_) {}
  };
  const applyMix = item => {
    const wantRate = (item && item.rate) || 1;
    const wantVol = Math.min(1, Math.max(0, Number(item && item.volume) || 0));
    try {
      if (Math.abs((Number(audio.defaultPlaybackRate) || 1) - wantRate) > 0.001) audio.defaultPlaybackRate = wantRate;
      if (Math.abs((Number(audio.playbackRate) || 1) - wantRate) > 0.001) audio.playbackRate = wantRate;
      if (item && item.volume !== undefined && Math.abs((Number(audio.volume) ?? 1) - wantVol) > 0.001) audio.volume = wantVol;
    } catch (_) {}
  };

  const muteSeek = on => {
    try {
      if (on && !mutedForSeek && !audio.muted) { audio.muted = true; mutedForSeek = true; }
      else if (!on && mutedForSeek) {
        audio.muted = false; mutedForSeek = false;
        // Defensive: if iOS paused the element on unmute while a mark is actively playing, resume it.
        if (playing && audio.paused && !audio.ended) {
          const p = audio.play();
          if (p && p.catch) p.catch(() => {});
        }
      }
    } catch (_) {}
  };
  const endOf = i => {
    const mark = list[i];
    if (!mark) return Infinity;
    const ownEnd = Number(mark.at) + Number(mark.seconds || 0);
    const next = list[i + 1];
    const nextAt = Number(next && next.at);
    // Up to the next sentence when it follows straight on, so the pause after this one belongs to it
    // and nothing is clipped. If marks in between were filtered out (e.g. a reference block), stop at
    // this mark's own end so the player jumps across the skipped stretch instead of playing it.
    if (Number.isFinite(nextAt) && nextAt >= ownEnd - 0.05 && nextAt <= ownEnd + 1.5) return nextAt;
    return ownEnd;
  };
  function finish(how, reason) {
    note('finish', {how, reason: reason || ''});
    const done = playing;
    playing = null;
    muteSeek(false);
    if (!done) return;
    if (how === 'end') done.onend && done.onend();
    else done.onerror && done.onerror(reason || 'audio-failed');
    pump();
  }
  function pump() {
    if (pumping || playing || !queue.length) return;
    pumping = true;
    try {
      while (!playing && queue.length) {
        const item = queue.shift();
        const mark = list[item.at];
        if (!mark) { item.onerror && item.onerror('no-such-sentence'); continue; }
        const begin = Number(mark.at) || 0, until = endOf(item.at);
        const now = Number(audio.currentTime) || 0;
        /* Continuous playback when iOS throttled timeupdate (screen locked, or 1.5x-2x over a short
           sentence/heading): the recording has ALREADY played past this mark. Never yank currentTime
           backwards and replay already-heard words — fast-forward the state machine cleanly to the
           mark the audio is actually inside. Manual taps / 이전 / 다음 have continues=false and still seek. */
        if (item.continues && !audio.paused && !audio.seeking && now >= begin - 0.08 && now >= until - 0.05) {
          note('catchup', {at: item.at, begin: Number(begin.toFixed(2)), until: Number(until.toFixed(2))});
          const mine = epoch;
          item.onstart && item.onstart();
          if (mine !== epoch) return;
          item.onend && item.onend();
          continue;
        }
        let settling = false, seekFrom = 0, needPlay = !!audio.paused;
        applyMix(item);
        try {
          /* Carried on from the sentence before, and the file is already inside this one: leave it alone.
             A boundary is noticed late whenever the file stalls or the link is slow, and moving it back to
             the mark then says the words it has just said a second time. A sentence asked for by hand --
             a tap on the list, 이전, 다음 -- always goes to its mark. */
          const inside = item.continues && now >= begin - 0.08 && now < until - 0.05;
          // A seek of less than a frame is no seek: it would restart the sentence being played.
          if (!inside && Math.abs(now - begin) > 0.08) {
            seekFrom = now;
            audio.currentTime = begin;
            settling = true;
            needPlay = true;
            // On iOS Safari, a streamed element often ignores currentTime before play() or metadata,
            // and would audibly read the opening seconds of the paper while settling. Keep it muted
            // until the clock actually lands inside the target sentence.
            if (begin > 0.5 && Math.abs((Number(audio.currentTime) || 0) - begin) > 0.5) muteSeek(true);
          } else if (!inside) {
            needPlay = true;
          }
        } catch (_) {}
        playing = {...item, begin, until, settling, seekFrom, waited: 0, tries: 0, endRetries: 0};
        note('start', {settling, needPlay});
        const mine = epoch;
        // When already playing seamlessly across a sentence boundary (continues && inside && !paused),
        // do NOT call audio.play() again — calling play() on a locked screen can stutter or reject.
        if (needPlay) {
          const started = audio.play();
          if (started && typeof started.then === 'function') {
            started.then(() => {
              if (mine !== epoch || !playing) return;
              applyMix(playing);
              if (!playing.settling) return;
              const cur = Number(audio.currentTime) || 0;
              if (!audio.seeking && !landed(cur)) {
                try { audio.currentTime = playing.begin; } catch (_) {}
              }
            }).catch(error => {
              // Paused before it had begun to sound: that is what was asked for.
              if (mine === epoch && !(error && error.name === 'AbortError')) finish('error', String(error && error.name || 'audio-failed'));
            });
          }
        }
        item.onstart && item.onstart();
        return;
      }
    } finally {
      pumping = false;
    }
  }
  /* How many times the clock may say the file is somewhere else before the seek is asked for again:
     about five seconds of an element that reports four times a second. */
  const SETTLE_TICKS = 20;
  /* A backward seek leaves the clock ahead of `until` until it lands, so it must enter [begin, until).
     A forward seek starts behind `begin`, so landing just past a very short mark (<= 1s overshoot)
     proves the seek landed and must not hang — while a bogus clock jump far past `until` is rejected. */
  const landed = now => !!playing && now >= playing.begin - 0.25
    && (now < playing.until || (playing.seekFrom <= playing.begin && now < playing.until + 1.0));
  function nudgeSeek(evName) {
    if (evName === 'playing' && playing) applyMix(playing);
    if (!playing || !playing.settling) return;
    const cur = Number(audio.currentTime) || 0;
    if (!audio.seeking && landed(cur)) {
      playing.settling = false; playing.waited = 0; muteSeek(false);
      if (cur >= playing.until - 0.02) finish('end');
      return;
    }
    if (audio.seeking) return;
    try { audio.currentTime = playing.begin; } catch (_) {}
  }
  function on(ev, fn) {
    if (!audio || typeof audio.addEventListener !== 'function') return;
    audio.addEventListener(ev, fn);
    listeners.push([ev, fn]);
  }
  function watch() {
    if (watching) return;
    watching = true;
    /* An element that does not yet know its duration — or iOS WebKit resetting currentTime to 0
       until canplay/playing — drops an early seek. Re-apply the target the moment seeking is ready. */
    for (const ev of ['loadedmetadata', 'loadeddata', 'canplay', 'playing']) {
      on(ev, () => nudgeSeek(ev));
    }
    on('timeupdate', () => {
      if (!playing || audio.paused) return;
      const now = Number(audio.currentTime) || 0;
      /* Until the file has actually arrived inside this sentence, where it says it is means nothing.
         A seek backwards leaves the clock ahead for a moment, and believing it ended this sentence
         the instant it began -- and the next, and the next -- is how one tap on 이전 ran away through
         the paper. */
      if (playing.settling) {
        // Counted even while the element says it is still seeking: a seek that never lands must not
        // leave the paper silent for ever.
        if (!audio.seeking && landed(now)) {
          playing.settling = false; playing.waited = 0; muteSeek(false);
          if (now >= playing.until - 0.02) finish('end');
          return;
        }
        playing.waited++;
        // If iOS dropped the seek and is actively advancing near 0:00 (not seeking!), re-seek right away
        // instead of letting the beginning of the paper play for 5 seconds.
        const ready = audio.readyState === undefined || audio.readyState >= 1;
        if (!audio.seeking && ready && now < playing.begin - 0.5 && (playing.waited === 1 || playing.waited === 3 || playing.waited === 6 || playing.waited === 12)) {
          muteSeek(true);
          try { audio.currentTime = playing.begin; } catch (_) {}
          return;
        }
        if (playing.waited <= SETTLE_TICKS) return;
        playing.waited = 0;
        if (playing.tries++) { muteSeek(false); finish('error', 'seek-failed'); return; }
        try { audio.currentTime = playing.begin; } catch (_) {}
        return;
      }
      if (audio.seeking) return;                     // sent somewhere and not there yet
      // iOS Safari can silently reset a streamed audio element's clock back to 0 after backgrounding
      // or a dropped connection. Catch it immediately rather than replaying the paper from the start.
      if (playing.begin > 1.5 && now < playing.begin - 1.5) {
        note('reset0');
        playing.settling = true; playing.seekFrom = now; playing.waited = 0; playing.tries = 0;
        muteSeek(true);
        try { audio.currentTime = playing.begin; } catch (_) {}
        return;
      }
      if (now >= playing.until - 0.02) finish('end');
    });
    // The element says when it has arrived; only believe it if it arrived where it was sent.
    on('seeked', () => {
      if (!playing || !playing.settling) return;
      const cur = Number(audio.currentTime) || 0;
      if (landed(cur)) {
        playing.settling = false; playing.waited = 0; muteSeek(false);
        if (cur >= playing.until - 0.02) finish('end');
      }
    });
    on('ended', () => {
      if (!playing) return;
      const cur = Number(audio.currentTime) || 0;
      const dur = Number(audio.duration);
      const atLast = playing.at >= list.length - 1;
      const nearUntil = cur >= playing.until - 0.35;
      const hasDur = Number.isFinite(dur) && dur > 0;
      const nearEof = hasDur && cur >= dur - 1.5;
      // On iOS Safari, a streamed HTTP 206 range dropout or Blob chunk stall can fire 'ended'
      // prematurely mid-sentence while plenty of audio remains. Never skip the remaining 80% of
      // the sentence and jump to the next one — recover in place instead.
      if (hasDur && !atLast && !nearUntil && !nearEof) {
        note('ended-early');
        if (playing.endRetries < 2) {
          playing.endRetries++;
          const resumeAt = (cur >= playing.begin && cur < playing.until - 0.1) ? cur : playing.begin;
          playing.settling = true; playing.seekFrom = 0; playing.waited = 0; playing.tries = 0;
          try { audio.currentTime = resumeAt; } catch (_) {}
          try {
            const p = audio.play();
            if (p && p.catch) p.catch(() => {});
          } catch (_) {}
          return;
        }
        finish('error', 'audio-ended-early');
        return;
      }
      finish('end');
    });
    on('error', () => finish('error'));
  }

  return {
    name,
    supportsPause: true,
    baked: true,
    available() { return !!audio; },
    voices() { return []; },          // there is one voice in this file and it is already chosen
    speak({at = 0, rate = 1, volume = 1, continues = false, onstart, onend, onerror}) {
      watch();
      queue.push({at, rate, volume, continues, onstart, onend, onerror});
      pump();
    },
    setRate(rate) {
      const want = Number(rate) || 1;
      if (playing) playing.rate = want;
      for (const item of queue) item.rate = want;
      applyMix({rate: want});
    },
    /* Whether a sound is actually coming out, which is what the player's watchdog is really
       asking. An element that iOS paused while the app was away says so here, and the sentence
       is started again from its mark. */
    speaking() { try { return !!playing && !audio.paused && !audio.ended; } catch (_) { return false; } },
    /* For how long its clock has stood still while it says that it plays. It is asked every few seconds, and a page that was put
       away asks nothing meanwhile: what it finds when it is back is looked at from then on. */
    still(now) {
      const at = Number(audio.currentTime) || 0;
      if (!this.speaking() || at !== stood.at || now - stood.seen > DRY) stood = {at, since: now};
      stood.seen = now;
      return now - stood.since;
    },
    cancel() { epoch++; queue = []; playing = null; muteSeek(false); try { audio.pause(); } catch (_) {} },
    pause() { muteSeek(false); try { audio.pause(); } catch (_) {} },
    dispose() {
      epoch++; queue = []; playing = null; muteSeek(false);
      if (audio && typeof audio.removeEventListener === 'function') {
        for (const [ev, fn] of listeners) { try { audio.removeEventListener(ev, fn); } catch (_) {} }
      }
      listeners.length = 0;
      watching = false;
    },
    trace() { return history.slice(); },
    resume() {
      try {
        const mine = epoch;
        if (playing) {
          applyMix(playing);
          const now = Number(audio.currentTime) || 0;
          if (playing.begin > 0.5 && (now < playing.begin - 0.5 || now >= playing.until)) {
            audio.currentTime = playing.begin;
            const after = Number(audio.currentTime) || 0;
            if (audio.seeking || Math.abs(after - playing.begin) > 0.25) {
              playing.settling = true; playing.seekFrom = now; playing.waited = 0; playing.tries = 0;
              muteSeek(true);
            } else {
              playing.settling = false; playing.waited = 0; muteSeek(false);
            }
          }
        }
        const p = audio.play();
        if (p && typeof p.then === 'function') {
          p.then(() => {
            if (mine !== epoch || !playing) return;
            applyMix(playing);
            if (playing.begin <= 0.5) return;
            const cur = Number(audio.currentTime) || 0;
            if (!audio.seeking && cur < playing.begin - 0.5) {
              playing.settling = true; playing.seekFrom = cur; playing.waited = 0; playing.tries = 0;
              muteSeek(true);
              try { audio.currentTime = playing.begin; } catch (_) {}
            }
          }).catch(() => {});
        }
      } catch (_) {}
    }
  };
}
