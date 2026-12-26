/* The player, with a fake voice: what it says, in what order, and what it does when the phone
   interrupts it. No DOM, no phone. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {createPlayer, pickVoice, paperLanguage, speechEngine, spokenSeconds, sectionsOf, WATCH_EVERY,
        voiceTier, voiceMenu, langName, sampleFor, RATES, bakedVoice, splitForVoice, VOICE_MAX, GIVE_UP, DRY} from '../play.js';

/* A voice that speaks when told to: queue(), then finish() ends the oldest utterance. */
function fakeEngine({supportsPause = true} = {}) {
  const spoken = [], queue = [];
  let cancels = 0, paused = false;
  return {
    name: 'fake', supportsPause,
    spoken, get cancels() { return cancels; }, get paused() { return paused; }, get pending() { return queue.length; },
    available: () => true,
    voices: () => [],
    speak(utterance) { queue.push(utterance); },
    cancel() { cancels++; queue.length = 0; },
    pause() { paused = true; },
    resume() { paused = false; },
    /* The phone starts the oldest queued utterance and then finishes it. */
    start() { const u = queue[0]; if (u) { spoken.push(u.text); u.onstart && u.onstart(); } return u; },
    finish() { const u = queue.shift(); if (u) u.onend && u.onend(); return u; },
    step() { this.start(); return this.finish(); },
    fail(reason) { const u = queue.shift(); if (u) u.onerror && u.onerror(reason); }
  };
}

const units = (...texts) => texts.map((text, index) => ({text, spoken: text, index, page: 1}));

/* A clock the test turns by hand, so the watchdog can be made to fire without waiting for it and
   no test leaves a timer running behind it. */
function handClock() {
  let at = 0;
  const ticks = [];
  return {
    now: () => at,
    every: (fn, ms) => { ticks.push({fn, ms}); return ticks.length; },
    stopEvery: id => { if (ticks[id - 1]) ticks[id - 1].fn = null; },
    pass(ms) { at += ms; for (const tick of ticks) if (tick.fn) tick.fn(); },
    get running() { return ticks.filter(t => t.fn).length; }
  };
}
/* Every player here runs on a hand clock, so none of them leaves a timer behind. */
const makePlayer = options => {
  const clock = handClock();
  return createPlayer({now: clock.now, every: clock.every, stopEvery: clock.stopEvery, ...options});
};

test('playing reads the sentences in order and queues the next one as each starts', () => {
  const engine = fakeEngine();
  const seen = [];
  const player = makePlayer({engine, onChange: event => seen.push(event.type)});
  player.load(units('One.', 'Two.', 'Three.'));
  player.play();

  engine.start();
  assert.equal(engine.pending, 2, 'the second sentence is queued while the first speaks');
  engine.finish();
  engine.start();
  engine.finish();
  engine.start();
  engine.finish();

  assert.deepEqual(engine.spoken, ['One.', 'Two.', 'Three.']);
  assert.equal(player.state().status, 'done');
  assert.ok(seen.includes('done'));
});

test('the section name is said once, before the first sentence under it', () => {
  const engine = fakeEngine();
  const player = makePlayer({engine});
  player.load([{text: 'We did it.', spoken: 'We did it.', lead: 'Results'}, {text: 'And more.', spoken: 'And more.'}]);
  player.play();
  engine.step(); engine.step();
  assert.deepEqual(engine.spoken, ['Results. We did it.', 'And more.']);
});

test('pause stops where it is and resume carries on without repeating', () => {
  const engine = fakeEngine();
  const player = makePlayer({engine});
  player.load(units('One.', 'Two.'));
  player.play();
  engine.start();
  player.pause();
  assert.equal(player.state().status, 'paused');
  assert.equal(engine.paused, true);
  player.resume();
  assert.equal(player.state().status, 'playing');
  assert.equal(engine.paused, false);
  assert.deepEqual(engine.spoken, ['One.'], 'resuming does not say the sentence again');
});

test('a voice that cannot pause is stopped and starts the same sentence again', () => {
  const engine = fakeEngine({supportsPause: false});
  const player = makePlayer({engine});
  player.load(units('One.', 'Two.'));
  player.play();
  engine.start();
  player.pause();
  assert.equal(engine.cancels > 0, true);
  player.resume();
  engine.start();
  assert.deepEqual(engine.spoken, ['One.', 'One.']);
});

test('jumping while playing starts there and drops what was queued', () => {
  const engine = fakeEngine();
  const player = makePlayer({engine});
  player.load(units('One.', 'Two.', 'Three.'));
  player.play();
  engine.start();
  player.seek(2);
  engine.start();
  assert.deepEqual(engine.spoken, ['One.', 'Three.']);
  assert.equal(player.state().index, 2);
});

test('jumping while paused moves the place without speaking', () => {
  const engine = fakeEngine();
  const player = makePlayer({engine});
  player.load(units('One.', 'Two.', 'Three.'));
  player.next();
  assert.equal(player.state().index, 1);
  assert.deepEqual(engine.spoken, []);
  player.prev(); player.prev();
  assert.equal(player.state().index, 0, 'it stops at the first sentence');
});

test('a sentence the phone drops without starting does not stall the rest', () => {
  const engine = fakeEngine();
  const player = makePlayer({engine});
  player.load(units('One.', 'Two.', 'Three.'));
  player.play();
  engine.start();            // One. speaks, Two. is queued
  engine.finish();           // One. ends
  engine.finish();           // Two. ends without ever starting
  engine.start();
  assert.deepEqual(engine.spoken, ['One.', 'Three.']);
});

test('a real failure stops and is reported once', () => {
  const engine = fakeEngine();
  const seen = [];
  const player = makePlayer({engine, onChange: event => seen.push(event.type)});
  player.load(units('One.', 'Two.'));
  player.play();
  engine.fail('synthesis-failed');
  assert.equal(player.state().status, 'error');
  assert.equal(player.state().error, 'synthesis-failed');
  assert.equal(seen.filter(t => t === 'error').length, 1);
});

test('changing speed while playing keeps the place and speaks it at the new rate', () => {
  const engine = fakeEngine();
  const player = makePlayer({engine});
  player.load(units('One.', 'Two.', 'Three.'));
  player.play();
  engine.start(); engine.finish();
  engine.start();                       // on Two.
  player.setRate(1.5);
  const next = engine.start();
  assert.equal(player.state().index, 1);
  assert.equal(next.rate, 1.5);
  assert.equal(player.state().rate, 1.5);
});

test('the rate stays within what a voice can do', () => {
  const player = makePlayer({engine: fakeEngine()});
  assert.equal(player.setRate(9), 2);
  assert.equal(player.setRate(0.1), 0.5);
  assert.equal(player.setRate('fast'), 0.5, 'nonsense leaves the rate alone');
});

test('how loud is asked for with the words, and changing it says the sentence again', () => {
  const engine = fakeEngine();
  const player = makePlayer({engine, volume: 0.6});
  player.load(units('One.', 'Two.'));
  player.play();
  const first = engine.start();
  assert.equal(first.volume, 0.6, 'the loudness travels with the sentence');
  assert.equal(player.state().volume, 0.6);
  player.setVolume(1);
  const again = engine.start();
  assert.equal(again.volume, 1, 'and the sentence is said again at the new one');
  assert.equal(player.setVolume(4), 1, 'louder than the phone can go is the phone');
  assert.equal(player.setVolume(-1), 0);
  assert.equal(player.setVolume('loud'), 0, 'nonsense leaves it alone');
});

test('the voice is chosen for the language, the better ones first, and a saved one wins', () => {
  const voices = [
    {voiceURI: 'u-fred', name: 'Fred', lang: 'en-US'},
    {voiceURI: 'u-sam', name: 'Samantha', lang: 'en-US', localService: true},
    {voiceURI: 'u-siri', name: 'Siri Voice 4', lang: 'en-US'},
    {voiceURI: 'u-yuna', name: 'Yuna', lang: 'ko-KR'}
  ];
  assert.equal(pickVoice(voices, 'en').voiceURI, 'u-siri');
  assert.equal(pickVoice(voices, 'ko').voiceURI, 'u-yuna');
  assert.equal(pickVoice(voices, 'en', 'u-sam').voiceURI, 'u-sam');
  assert.equal(pickVoice(voices, 'fr'), null);
});

test('the paper language comes from the body, not from one English line', () => {
  assert.equal(paperLanguage(units('We show that the enzyme degrades PET.')), 'en');
  assert.equal(paperLanguage(units('Abstract', '이 논문은 효소가 플라스틱을 분해함을 보인다.', '방법은 다음과 같다.')), 'ko');
  assert.equal(paperLanguage(units('本研究では酵素がプラスチックを分解することを示す。')), 'ja');
  assert.equal(paperLanguage(units('本文研究了酶对塑料的降解作用。')), 'zh');
  // A Korean paper quotes English and borrows Chinese characters; neither takes it away from Korean.
  assert.equal(paperLanguage(units('이 논문은 PET depolymerase (分解酵素) 의 활성을 보인다.')), 'ko');
});

/* iOS ships one tinny voice per language and downloads the good ones on demand, so the only way to
   tell a 1990s voice from a Siri one is the name it arrives under. */
test('a voice is sorted by how good it sounds, and a toy voice is never offered as the best', () => {
  assert.equal(voiceTier({name: 'Siri Voice 4', lang: 'en-US'}), 'siri');
  assert.equal(voiceTier({name: 'Yuna (Premium)', lang: 'ko-KR'}), 'premium');
  assert.equal(voiceTier({name: 'Samantha (Enhanced)', lang: 'en-US'}), 'enhanced');
  assert.equal(voiceTier({name: 'Samantha', lang: 'en-US'}), 'plain');
  assert.equal(voiceTier({name: 'Zarvox', lang: 'en-US'}), 'novelty');
  assert.equal(voiceTier({name: '', voiceURI: 'com.apple.voice.premium.ko-KR.Yuna'}), 'premium');
});

test('a language is named in the reader\'s own words, and an unknown one is still named', () => {
  assert.equal(langName('ko-KR'), '한국어');
  assert.equal(langName('en-US'), '영어');
  assert.equal(langName('en-GB'), '영어 (영국)');
  assert.equal(langName('pt-BR'), '포르투갈어 (브라질)');
  assert.equal(langName('fa-IR'), 'FA');
  assert.equal(langName(''), '');
  assert.match(sampleFor('ko'), /목소리/);
  assert.match(sampleFor('de'), /Hello/, 'a language with no line of its own is heard in English');
});

test('the voices on this phone become a menu: the paper\'s language whole, the others in short', () => {
  const voices = [
    {voiceURI: 'u-fred', name: 'Fred', lang: 'en-US'},
    {voiceURI: 'u-sam', name: 'Samantha', lang: 'en-US', localService: true},
    {voiceURI: 'u-siri', name: 'Siri Voice 4', lang: 'en-US'},
    {voiceURI: 'u-ava', name: 'Ava (Premium)', lang: 'en-US'},
    {voiceURI: 'u-yuna', name: 'Yuna', lang: 'ko-KR'},
    {voiceURI: 'u-sora', name: 'Sora (Enhanced)', lang: 'ko-KR'},
    {voiceURI: 'u-kyoko', name: 'Kyoko', lang: 'ja-JP'}
  ];
  const menu = voiceMenu(voices, 'ko');
  assert.equal(menu[0].lang, 'ko', "the paper's own language comes first");
  assert.equal(menu[0].name, '한국어');
  assert.deepEqual(menu[0].voices.map(v => v.voiceURI), ['u-sora', 'u-yuna'], 'the better one first');
  assert.deepEqual(menu.map(g => g.lang), ['ko', 'en', 'ja'], 'then the languages with the most voices');
  assert.equal(menu[1].voices[0].voiceURI, 'u-siri', 'each language leads with its best');
  assert.equal(menu[1].voices[menu[1].voices.length - 1].voiceURI, 'u-fred', 'and the toy voice is last');

  // A phone with thirty languages on it is still a menu a thumb can get to the bottom of.
  const many = [];
  for (let i = 0; i < 20; i++) for (let j = 0; j < 9; j++) many.push({voiceURI: `v${i}-${j}`, name: `V${j}`, lang: `l${i}-X`});
  const big = voiceMenu(many, 'l0');
  assert.equal(big.length, 7, 'the paper\'s language and six others');
  assert.equal(big[0].voices.length, 9, 'the paper\'s own language is offered whole');
  assert.ok(big.slice(1).every(g => g.voices.length <= 6), 'the others are cut to the best few');
  assert.deepEqual(voiceMenu([], 'ko'), [], 'a phone with no voices offers no menu');
});

test('the speeds go up to what the engine can actually do', () => {
  assert.equal(RATES[RATES.length - 1], 2);
  assert.ok(RATES.every(r => r >= 0.5 && r <= 2), 'nothing offered that the player would clamp');
});

test('the phone engine reports itself unavailable when the phone has no speech', () => {
  assert.equal(speechEngine({}).available(), false);
});

/* iOS stops speaking now and then and reports nothing: the reader is left looking at a sentence
   that never finishes. The watchdog is what notices. */
test('a voice that goes quiet without a word is started again where it stopped', () => {
  const engine = fakeEngine();
  engine.speaking = () => false;
  const clock = handClock();
  const seen = [];
  const player = createPlayer({engine, ...clock, onChange: event => seen.push(event.type)});
  player.load(units('One sentence here.', 'Two.', 'Three.'));
  player.play();
  engine.start();
  assert.deepEqual(engine.spoken, ['One sentence here.']);

  clock.pass(3000);                       // still well within the time this sentence should take
  assert.equal(engine.spoken.length, 1, 'a sentence being read is left alone');

  clock.pass(20000);                      // long past it, and the engine says it is not speaking
  assert.equal(engine.spoken.length, 1, 'the sentence is queued again, not spoken twice over');
  engine.start();
  assert.deepEqual(engine.spoken, ['One sentence here.', 'One sentence here.'], 'the same sentence, again');
  assert.ok(seen.includes('stalled'), 'and it is reported');
  assert.equal(player.state().revivals, 1);
  player.stop();
  assert.equal(clock.running, 0, 'nothing is left ticking');
});

test('a voice that is simply slow is not interrupted', () => {
  const engine = fakeEngine();
  engine.speaking = () => true;           // still talking, just taking its time
  const clock = handClock();
  const player = createPlayer({engine, ...clock});
  player.load(units('A very long sentence indeed.', 'Two.'));
  player.play();
  engine.start();
  clock.pass(15000);
  assert.deepEqual(engine.spoken, ['A very long sentence indeed.'], 'it was left to finish');
  assert.equal(player.state().revivals, 0, 'and nothing was started again');
  player.stop();
});

/* Coming back from another app is the case the reader actually hits: the voice stopped the
   moment the app went away and iOS said nothing about it, and the queue it abandoned still
   claims to be speaking. A watchdog that believed that waited for ever. */
test('a queue that claims to be speaking but has said nothing for minutes is started again', () => {
  const engine = fakeEngine();
  engine.speaking = () => true;           // what iOS says about a queue it has already dropped
  const clock = handClock();
  const player = createPlayer({engine, ...clock});
  player.load(units('One sentence here.', 'Two.'));
  player.play();
  engine.start();
  clock.pass(120000);                     // two minutes in another app
  engine.start();
  assert.deepEqual(engine.spoken, ['One sentence here.', 'One sentence here.'], 'the sentence is read again');
  assert.equal(player.state().revivals, 1);
  player.stop();
});

test('a file that is still playing is never interrupted, however long the sentence', () => {
  const engine = fakeEngine();
  engine.speaking = () => true;
  engine.baked = true;                    // an audio element: if it says it is playing, it is
  const clock = handClock();
  const player = createPlayer({engine, ...clock});
  player.load(units('One sentence here.', 'Two.'));
  player.play();
  engine.start();
  clock.pass(600000);
  assert.deepEqual(engine.spoken, ['One sentence here.'], 'ten minutes of chapter, uninterrupted');
  assert.equal(player.state().revivals, 0);
  player.stop();
});

test('back from another app: a voice that went quiet starts again, one that is still reading is left alone', () => {
  const quiet = fakeEngine();
  quiet.speaking = () => false;
  const clock = handClock();
  const player = createPlayer({engine: quiet, ...clock});
  player.load(units('One sentence here.', 'Two.'));
  player.play();
  quiet.start();
  player.wake();
  quiet.start();
  assert.deepEqual(quiet.spoken, ['One sentence here.', 'One sentence here.'], 'picked up where it stopped');
  player.stop();

  const sounding = fakeEngine();
  sounding.speaking = () => true;
  const second = createPlayer({engine: sounding, ...handClock()});
  second.load(units('One sentence here.', 'Two.'));
  second.play();
  sounding.start();
  second.wake();
  assert.deepEqual(sounding.spoken, ['One sentence here.'], 'nothing was disturbed');
  assert.equal(second.state().status, 'playing');
  second.stop();
});

test('a paused paper is not woken by coming back to the app', () => {
  const engine = fakeEngine();
  engine.speaking = () => false;
  const player = createPlayer({engine, ...handClock()});
  player.load(units('One.', 'Two.'));
  player.play();
  engine.start();
  player.pause();
  player.wake();
  assert.deepEqual(engine.spoken, ['One.']);
  assert.equal(player.state().status, 'paused');
  player.stop();
});

/* ---- the sentence that was read over and over ----
   iOS stops part way through a long utterance and fires neither end nor error. The sentence
   never finishes, the watchdog starts it again, it stops in the same place: the reader hears one
   sentence for ever. Two things are done about it — nothing long is handed over whole, and a
   sentence that has failed twice is left behind rather than tried a third time. */
const LONG_ONE = 'The enzyme, which was purified from a thermophilic strain isolated in 2019, degrades the polymer at fifty degrees; the reaction was followed by chromatography, and the products were identified by mass spectrometry, which showed that the ester bonds are cleaved in a processive manner, whereas the amide bonds, as reported before, remain intact throughout the whole experiment.';

test('a long sentence is given to the voice in pieces, at the pauses, with nothing lost', () => {
  const pieces = splitForVoice(LONG_ONE);
  assert.ok(pieces.length > 1, 'it was cut');
  assert.ok(pieces.every(piece => piece.length <= VOICE_MAX), 'no piece is longer than a voice will take');
  assert.equal(pieces.join(' ').replace(/\s+/g, ' '), LONG_ONE.replace(/\s+/g, ' '), 'and every word is still there');
  assert.ok(pieces.every(piece => /[;,.]$|\b(and|but|which|that|whereas)$/.test(piece.trim()) || piece === pieces.at(-1)),
    'the cuts fall where a reader would pause');
  assert.deepEqual(splitForVoice('A short one.'), ['A short one.'], 'a short sentence is left alone');
  assert.deepEqual(splitForVoice(''), []);
});

test('the pieces are still one sentence: one place in the paper, and the next sentence follows the last piece', () => {
  const engine = fakeEngine();
  const seen = [];
  const player = createPlayer({engine, ...handClock(), onChange: event => seen.push(event.type)});
  player.load([{text: LONG_ONE, spoken: LONG_ONE, index: 0, page: 1}, {text: 'The next one.', spoken: 'The next one.', index: 1, page: 1}]);
  player.play();
  const parts = splitForVoice(LONG_ONE).length;
  assert.ok(parts > 1);
  engine.start();
  assert.equal(player.state().index, 0, 'the first piece is the sentence starting');
  assert.equal(seen.filter(type => type === 'sentence').length, 1, 'one sentence, not one per piece');
  for (let i = 0; i < parts - 1; i++) { engine.finish(); engine.start(); }
  assert.equal(player.state().index, 0, 'still the same sentence while its pieces are read');
  engine.finish();                                  // the last piece ends
  engine.start();
  assert.equal(player.state().index, 1, 'and the paper moves on');
  assert.equal(engine.spoken.at(-1), 'The next one.');
  player.stop();
});

test('a sentence the voice will not say is left behind, not read for ever', () => {
  // A voice that takes the words, begins, and then dies without a word about it: the iOS failure.
  const engine = fakeEngine();
  engine.speaking = () => false;
  const clock = handClock();
  const seen = [];
  const player = createPlayer({engine, ...clock, onChange: event => seen.push(event.type)});
  player.load(units('The sentence it chokes on.', 'The one after it.'));
  player.play();
  for (let i = 0; i <= GIVE_UP; i++) { engine.start(); clock.pass(30000); }
  assert.equal(engine.spoken.filter(text => text === 'The sentence it chokes on.').length, GIVE_UP + 1,
    'it was tried, and tried again, and then let go');
  assert.equal(player.state().index, 1, 'the paper went on');
  assert.ok(seen.includes('skipped'), 'and said so');
  engine.start();
  assert.equal(engine.spoken.at(-1), 'The one after it.');
  player.stop();
});

test('a sentence that comes good after one stall is not held against it', () => {
  const engine = fakeEngine();
  engine.speaking = () => false;
  const clock = handClock();
  const player = createPlayer({engine, ...clock});
  player.load(units('One.', 'Two.', 'Three.'));
  player.play();
  clock.pass(30000);                      // the first try is dropped
  engine.start(); engine.finish();        // the second is heard
  engine.start();                         // "Two." begins
  clock.pass(30000);                      // and it stalls once too
  engine.start(); engine.finish();
  engine.start();                         // "Three." begins
  assert.equal(player.state().index, 2, 'every sentence was read, none skipped');
  assert.equal(player.state().status, 'playing');
  player.stop();
});

test('a file is never cut into pieces: its sentences are places in a recording', () => {
  const audio = fakeAudio();
  const voice = bakedVoice({audio, marks: [{at: 0, seconds: 40}, {at: 40, seconds: 5}]});
  const asked = [];
  const spy = {...voice, baked: true, speak(item) { asked.push(item); voice.speak(item); }};
  const player = createPlayer({engine: spy, ...handClock()});
  player.load([{text: LONG_ONE, spoken: LONG_ONE, index: 0, page: 0}, {text: 'Next.', spoken: 'Next.', index: 1, page: 0}]);
  player.play();
  assert.ok(splitForVoice(LONG_ONE).length > 1, 'the phone would have cut this one up');
  assert.deepEqual(asked.map(item => item.at), [0, 1], 'the file was asked for two sentences, not six pieces');
  assert.ok(asked.every(item => item.parts === 1));
  player.stop();
});

test('a baked file says whether a sound is actually coming out of it', () => {
  const audio = fakeAudio();
  const voice = bakedVoice({audio, marks: [{at: 0, seconds: 3}, {at: 3, seconds: 3}]});
  assert.equal(voice.speaking(), false, 'nothing has been asked of it yet');
  voice.speak({at: 0});
  assert.equal(voice.speaking(), true);
  audio.pause();
  assert.equal(voice.speaking(), false, 'iOS paused it while the app was away');
});

test('nothing is watched while it is paused, stopped or finished', () => {
  const engine = fakeEngine();
  engine.speaking = () => false;
  const clock = handClock();
  const player = createPlayer({engine, ...clock});
  player.load(units('One.', 'Two.'));
  player.play();
  engine.start();
  player.pause();
  clock.pass(60000);
  assert.deepEqual(engine.spoken, ['One.'], 'a paused paper is not revived');
  player.stop();
  assert.equal(clock.running, 0);
  assert.ok(WATCH_EVERY > 0);
});

test('how long a sentence should take is guessed from its words, and its Hangul', () => {
  assert.ok(spokenSeconds('one two three four five six', 1) > 1.5);
  assert.ok(spokenSeconds('one two three four five six', 2) < spokenSeconds('one two three four five six', 1));
  assert.ok(spokenSeconds('이 효소는 플라스틱을 분해한다', 1) > 1.2);
  assert.equal(spokenSeconds('', 1), 1.2, 'nothing still takes a moment');
});

test('the sections of a paper are listed with where each one starts', () => {
  const list = [
    {text: 'a', section: 'Introduction'}, {text: 'b', section: 'Introduction'},
    {text: 'c', section: 'Results'}, {text: 'd'}, {text: 'e', section: 'Discussion'}
  ];
  assert.deepEqual(sectionsOf(list), [
    {name: 'Introduction', index: 0}, {name: 'Results', index: 2}, {name: 'Discussion', index: 4}
  ]);
  assert.deepEqual(sectionsOf([]), []);
  assert.deepEqual(sectionsOf(null), []);
});

/* ---- the voice the Mac made earlier ---- */
function fakeAudio() {
  const handlers = {};
  return {
    currentTime: 0, playbackRate: 1, volume: 1, paused: true, played: 0,
    addEventListener(name, fn) { (handlers[name] ||= []).push(fn); },
    play() { this.paused = false; this.played++; return Promise.resolve(); },
    pause() { this.paused = true; },
    fire(name) { for (const fn of handlers[name] || []) fn(); },
    /* The element reaching a moment, the way a real one does: time moves, then it says so. */
    to(seconds) { this.currentTime = seconds; this.fire('timeupdate'); }
  };
}
const MARKS = [{at: 0, seconds: 2}, {at: 2.2, seconds: 3}, {at: 5.5, seconds: 1}];

test('a baked file is a voice: it starts where the sentence starts and ends where the next one does', () => {
  const audio = fakeAudio();
  const voice = bakedVoice({audio, marks: MARKS});
  assert.equal(voice.available(), true);
  assert.equal(voice.supportsPause, true);
  assert.deepEqual(voice.voices(), [], 'the voice in a file is already chosen');

  const said = [];
  voice.speak({at: 1, rate: 1.2, volume: 0.5, onstart: () => said.push('start'), onend: () => said.push('end')});
  assert.equal(audio.currentTime, 2.2, 'it moved to where that sentence begins');
  assert.equal(audio.playbackRate, 1.2);
  assert.equal(audio.volume, 0.5);
  assert.equal(audio.paused, false);
  assert.deepEqual(said, ['start']);

  audio.to(4);
  assert.deepEqual(said, ['start'], 'still inside the sentence');
  audio.to(5.5);
  assert.deepEqual(said, ['start', 'end'], 'the next sentence begins, so this one is over');
  audio.to(6);
  assert.deepEqual(said, ['start', 'end'], 'and it is only over once');
});

test('the last sentence ends at its own end, and a file that stops ends it too', () => {
  const audio = fakeAudio();
  const voice = bakedVoice({audio, marks: MARKS});
  const said = [];
  voice.speak({at: 2, onend: () => said.push('end')});
  audio.to(6.2);
  assert.deepEqual(said, []);
  audio.to(6.5);
  assert.deepEqual(said, ['end'], 'at + seconds, because there is nothing after it');

  const other = fakeAudio(), second = bakedVoice({audio: other, marks: MARKS});
  const over = [];
  second.speak({at: 0, onend: () => over.push('end')});
  other.fire('ended');
  assert.deepEqual(over, ['end']);
});

test('a cancelled sentence is silent afterwards, whatever the element says next', () => {
  const audio = fakeAudio();
  const voice = bakedVoice({audio, marks: MARKS});
  const said = [];
  voice.speak({at: 0, onend: () => said.push('end'), onerror: () => said.push('error')});
  voice.cancel();
  assert.equal(audio.paused, true);
  audio.to(2.2);
  audio.fire('ended');
  audio.fire('error');
  assert.deepEqual(said, [], 'nothing from the sentence that was dropped');
  // And it can speak again after a cancel.
  voice.speak({at: 0, onstart: () => said.push('start')});
  assert.deepEqual(said, ['start']);
});

test('a sentence the file has no time for is an error, not silence', () => {
  const audio = fakeAudio();
  const voice = bakedVoice({audio, marks: MARKS});
  let why = '';
  voice.speak({at: 9, onerror: reason => { why = reason; }});
  assert.equal(why, 'no-such-sentence');
  assert.equal(audio.played, 0);
});

test('playing a whole paper from a baked file runs through the player unchanged', () => {
  const audio = fakeAudio();
  const voice = bakedVoice({audio, marks: MARKS});
  const player = makePlayer({engine: voice, rate: 1});
  player.load(units('One.', 'Two.', 'Three.'));
  player.play();
  assert.equal(player.state().status, 'playing');
  assert.equal(player.state().index, 0);
  audio.to(2.2);
  assert.equal(player.state().index, 1, 'the player moved on by itself');
  audio.to(5.5);
  assert.equal(player.state().index, 2);
  // Next and previous are seeks, and they land on the sentence asked for.
  player.prev();
  assert.equal(audio.currentTime, 2.2);
  assert.equal(player.state().index, 1);
  player.pause();
  assert.equal(audio.paused, true);
});

/* ---------- a file that does not arrive the instant it is asked to ----------
   On the phone the paper is streamed from Dropbox: setting currentTime starts a range request, and
   until it lands the element keeps reporting where it was. Reported as "처음에 블록 넘어갈 때 로딩
   래그 때문인지 두 번 읽는 경우가 종종 있어" and "전 블럭으로 한 번 넘어가면 중간에 끊기고 다음
   블럭으로 계속 넘어간다". */
function slowAudio({lag = 0} = {}) {
  const handlers = {};
  return {
    currentTime: 0, playbackRate: 1, volume: 1, paused: true, played: 0, seeking: false, want: null,
    addEventListener(name, fn) { (handlers[name] ||= []).push(fn); },
    play() { this.paused = false; this.played++; return Promise.resolve(); },
    pause() { this.paused = true; },
    fire(name) { for (const fn of handlers[name] || []) fn(); },
    // Where the element is sent: with lag it does not move yet, as a streamed file does not.
    set time(seconds) { if (lag) { this.seeking = true; this.want = seconds; } else { this.currentTime = seconds; } },
    to(seconds) { this.currentTime = seconds; this.fire('timeupdate'); },
    tick() { this.fire('timeupdate'); },                       // the clock reports, unmoved
    land() { this.seeking = false; if (this.want !== null) this.currentTime = this.want; this.want = null; this.fire('seeked'); }
  };
}
/* currentTime is a plain property on the fake, so a seek by the voice is caught by defining it. */
function laggy() {
  const audio = slowAudio({lag: 1});
  let held = 0;
  Object.defineProperty(audio, 'currentTime', {
    get() { return held; },
    set(seconds) { audio.seeking = true; audio.want = seconds; },
    configurable: true
  });
  audio.land = () => { audio.seeking = false; if (audio.want !== null) held = audio.want; audio.want = null; audio.fire('seeked'); };
  audio.to = seconds => { held = seconds; audio.fire('timeupdate'); };
  audio.tick = () => audio.fire('timeupdate');
  return audio;
}

test('a boundary noticed late does not send the file back: the words are not said twice', () => {
  const audio = fakeAudio();
  const voice = bakedVoice({audio, marks: MARKS});
  const said = [];
  voice.speak({at: 0, onstart: () => said.push('start 0'), onend: () => said.push('end 0')});
  assert.equal(audio.currentTime, 0);
  // The player queues the next sentence as this one starts, as it does with every engine.
  voice.speak({at: 1, continues: true, onstart: () => said.push('start 1'), onend: () => said.push('end 1')});
  /* The file stalls and the clock only reports again well inside sentence 1 — the end of 0 and the
     start of 1 arrive at once. Sentence 1 must carry on from here, not jump back to 2.2. */
  audio.to(3.1);
  assert.deepEqual(said, ['start 0', 'end 0', 'start 1']);
  assert.equal(audio.currentTime, 3.1, 'the file was left where it is: no word is said twice');
  audio.to(5.6);
  assert.deepEqual(said, ['start 0', 'end 0', 'start 1', 'end 1']);
});

test('a sentence asked for by hand always goes to its mark, even one already playing', () => {
  const audio = fakeAudio();
  const voice = bakedVoice({audio, marks: MARKS});
  voice.speak({at: 1, onstart() {}, onend() {}});
  audio.to(3.4);
  voice.cancel();
  voice.speak({at: 1, onstart() {}, onend() {}});     // a tap on the sentence being read: from its start
  assert.equal(audio.currentTime, 2.2);
});

test('going back a sentence does not run away forward while the file is still seeking', () => {
  const audio = laggy();
  const voice = bakedVoice({audio, marks: MARKS});
  const said = [];
  voice.speak({at: 2, onstart: () => said.push('start 2'), onend: () => said.push('end 2')});
  audio.land();                                   // it arrives at 5.5 and plays
  audio.to(5.8);
  assert.deepEqual(said, ['start 2']);

  // 이전: the player cancels and asks for sentence 1, whose seek has not landed yet.
  voice.cancel();
  voice.speak({at: 1, onstart: () => said.push('start 1'), onend: () => said.push('end 1')});
  assert.deepEqual(said, ['start 2', 'start 1']);
  // The clock still says 5.8 — past the end of sentence 1. Nothing may be concluded from that.
  audio.tick(); audio.tick(); audio.tick();
  assert.deepEqual(said, ['start 2', 'start 1'], 'no end, so no running away through the paper');
  // It lands, and the sentence is read from its own beginning.
  audio.land();
  audio.to(3.0);
  assert.deepEqual(said, ['start 2', 'start 1']);
  audio.to(5.6);
  assert.deepEqual(said, ['start 2', 'start 1', 'end 1']);
});

test('a seek that never lands is reported rather than leaving the paper silent', () => {
  const audio = laggy();
  const voice = bakedVoice({audio, marks: MARKS});
  const said = [];
  voice.speak({at: 1, onstart: () => said.push('start'), onend: () => said.push('end'), onerror: why => said.push('error:' + why)});
  audio.paused = false;
  for (let i = 0; i < 20 + 1; i++) audio.tick();      // five seconds of the clock saying 0
  assert.equal(audio.want, 2.2, 'it is asked for once more');
  for (let i = 0; i < 20 + 1; i++) audio.tick();
  assert.deepEqual(said, ['start', 'error:seek-failed'], 'and then the player is told, so it can try again');
});

test('a file asked for a sentence before it knows its own length is asked again when it does', () => {
  /* A streamed element with no metadata yet ignores currentTime, and the paper would start from its
     first words instead of the sentence the reader came back to. */
  const audio = fakeAudio();
  audio.readyState = 0;
  let held = 0;
  Object.defineProperty(audio, 'currentTime', {
    get() { return held; },
    set(seconds) { if (audio.readyState) held = seconds; },      // ignored until the metadata is in
    configurable: true
  });
  const voice = bakedVoice({audio, marks: MARKS});
  const said = [];
  voice.speak({at: 2, onstart: () => said.push('start'), onend: () => said.push('end')});
  assert.equal(audio.currentTime, 0, 'the element ignored it, as a real one does');
  audio.readyState = 1;
  audio.fire('loadedmetadata');
  assert.equal(audio.currentTime, 5.5, 'and it is sent there again the moment it can go');
  audio.to(5.9);
  assert.deepEqual(said, ['start'], 'reading the sentence that was asked for, not the first one');
});

test('iOS dropping a mid-file seek stays muted while settling and recovers on canplay/playing or reset-to-zero', async () => {
  // Simulate iOS Safari ignoring pre-play currentTime even when readyState is 1, then allowing seek on canplay.
  const audio = fakeAudio();
  audio.readyState = 1;
  audio.muted = false;
  let allowSeek = false;
  let held = 0;
  Object.defineProperty(audio, 'currentTime', {
    get() { return held; },
    set(seconds) { if (allowSeek) held = seconds; },
    configurable: true
  });
  const marks = [{at: 0, seconds: 5}, {at: 100, seconds: 6}, {at: 250, seconds: 4}];
  const voice = bakedVoice({audio, marks});
  const said = [];
  voice.speak({at: 1, onstart: () => said.push('start'), onend: () => said.push('end')});
  assert.equal(audio.muted, true, 'muted while settling so 0:00 is never heard aloud');
  assert.equal(audio.currentTime, 0);
  // First tick still near 0:00 while iOS ignores seeks — remains muted and re-seeks aggressively.
  audio.to(0.25);
  assert.equal(audio.muted, true);
  // canplay fires once the stream is seekable: currentTime lands on 100 and unmutes.
  allowSeek = true;
  audio.fire('canplay');
  assert.equal(audio.currentTime, 100, 're-applied target on canplay');
  audio.to(100.3);
  assert.equal(audio.muted, false, 'unmuted once arrived inside the target sentence');

  // If iOS silently resets currentTime back to 0 mid-sentence (after background/reconnect), recover immediately.
  held = 0.2;
  audio.fire('timeupdate');
  assert.equal(audio.currentTime, 100, 'reset to 0:00 was caught and re-seeked back to 100');
  audio.to(101.0);
  assert.equal(audio.muted, false);

  // Resume after pause when iOS reset currentTime to 0: re-seeks before playing.
  voice.pause();
  held = 0;
  voice.resume();
  assert.equal(audio.currentTime, 100, 'resume re-seeks if iOS wiped currentTime while paused');

  // Skipped gap between mark 1 (100..106) and mark 2 (250..254): mark 1 ends at 106, NOT 250!
  audio.to(106.0);
  assert.deepEqual(said, ['start', 'end'], 'stops at mark own end so filtered references in 106..250 are skipped');

  // Forward seek onto a very short sentence (0.5s) where the first timeupdate already passed `until`:
  // must unmute and finish cleanly instead of hanging in settling forever!
  const shortMarks = [{at: 0, seconds: 2}, {at: 300, seconds: 0.5}, {at: 300.7, seconds: 3}];
  const a2 = fakeAudio();
  a2.readyState = 1; a2.muted = false;
  let h2 = 0, allow2 = false;
  Object.defineProperty(a2, 'currentTime', { get() { return h2; }, set(s) { if (allow2) h2 = s; }, configurable: true });
  const v2 = bakedVoice({audio: a2, marks: shortMarks});
  const s2 = [];
  v2.speak({at: 1, onstart: () => s2.push('start1'), onend: () => s2.push('end1')});
  allow2 = true;
  a2.to(300.75); // jumped past until (300.7) on first tick!
  assert.equal(a2.muted, false, 'short-mark forward seek unmuted cleanly');
  assert.deepEqual(s2, ['start1', 'end1'], 'short-mark forward seek advances instead of hanging');
});

test('gapless playback: no extra audio.play() across boundaries, no pre-seek double-play, and lock-screen catch-up never yanks backwards', () => {
  const audio = fakeAudio();
  const seeks = [];
  let held = 0;
  Object.defineProperty(audio, 'currentTime', {
    get() { return held; },
    set(s) { seeks.push(s); held = s; },
    configurable: true
  });
  audio.to = s => { held = s; audio.fire('timeupdate'); };

  const marks = [
    {at: 0, seconds: 5},
    {at: 5.2, seconds: 0.7},   // short heading ("Abstract")
    {at: 6.1, seconds: 0.8},   // short sentence
    {at: 7.1, seconds: 6},
    {at: 13.3, seconds: 5}
  ];
  const voice = bakedVoice({audio, marks});
  const player = makePlayer({engine: voice, rate: 1.5});
  player.load(units('Title.', 'Abstract.', 'Short.', 'Body one.', 'Body two.'));
  player.play(0);
  assert.equal(audio.played, 1, 'initial play() called once (no pre-seek resume() double-play)');
  assert.deepEqual(seeks, [], 'no seek needed at 0');

  // Lock screen / 1.5x speed: timeupdate arrives late at 9.5s (already past marks 1 and 2, inside mark 3!)
  audio.to(9.5);
  assert.equal(player.state().index, 3, 'caught up straight to mark 3 where the audio actually is');
  assert.equal(audio.currentTime, 9.5, 'never yanked currentTime backwards to replay Abstract/Short');
  assert.deepEqual(seeks, [], 'zero seeks triggered during continuous playback');
  assert.equal(audio.played, 1, 'zero extra audio.play() calls across sentence boundaries');

  // Normal boundary transition into mark 4: also zero seeks and zero extra play() calls
  audio.to(13.4);
  assert.equal(player.state().index, 4);
  assert.equal(audio.played, 1, 'still 1 play() call across the entire continuous listen');
  assert.deepEqual(seeks, []);

  // Manual prev() still seeks cleanly with a single play() (no double-play at old position!)
  player.prev();
  assert.equal(player.state().index, 3);
  assert.deepEqual(seeks, [7.1]);
  assert.equal(audio.played, 2, 'exactly one play() after seeking to mark 3, never pre-seek resume()');
});

test('premature mid-sentence ended recovers in place instead of skipping the rest of the sentence', () => {
  const audio = fakeAudio();
  audio.duration = 5622;
  const marks = [{at: 0, seconds: 10}, {at: 10.2, seconds: 12}, {at: 22.4, seconds: 8}];
  const voice = bakedVoice({audio, marks});
  const player = makePlayer({engine: voice, rate: 1});
  player.load(units('Sentence zero.', 'Sentence one.', 'Sentence two.'));
  player.play(0);
  // Advance only 20% into sentence 0 (2.0s of 10.2s), then iOS fires a premature 'ended'!
  audio.to(2.0);
  audio.fire('ended');
  assert.equal(player.state().index, 0, 'did NOT skip to sentence 1 at 20%');
  assert.equal(player.state().status, 'playing');
  assert.equal(audio.currentTime, 2.0, 'resumed from where the drop happened');
  // Now finish sentence 0 normally -> advances cleanly to sentence 1.
  audio.to(10.2);
  assert.equal(player.state().index, 1, 'advanced only after 100% of sentence 0 finished');
  // True end-of-file on the last sentence still finishes the paper.
  player.seek(2);
  audio.to(30.0);
  audio.fire('ended');
  assert.equal(player.state().status, 'done');
});

test('bounded landed() rejects bogus clock jumps far past until, live setRate never restarts, and dispose detaches listeners', () => {
  const audio = fakeAudio();
  const listeners = new Map();
  audio.addEventListener = (ev, fn) => {
    if (!listeners.has(ev)) listeners.set(ev, new Set());
    listeners.get(ev).add(fn);
  };
  audio.removeEventListener = (ev, fn) => { listeners.get(ev)?.delete(fn); };
  audio.fire = ev => { for (const fn of [...(listeners.get(ev) || [])]) fn(); };
  let rateWrites = 0, heldRate = 1;
  Object.defineProperty(audio, 'playbackRate', {
    get() { return heldRate; },
    set(v) { rateWrites++; heldRate = v; },
    configurable: true
  });

  const marks = [{at: 0, seconds: 5}, {at: 100, seconds: 10}, {at: 110.2, seconds: 8}];
  const voice = bakedVoice({audio, marks});
  const player = makePlayer({engine: voice, rate: 1});
  player.load(units('Intro.', 'Mid.', 'Next.'));

  // Forward seek from 0 to 100, but a wild bogus clock spike reports 500 before landing at 100:
  let heldTime = 0, allowSeek = false;
  Object.defineProperty(audio, 'currentTime', {
    get() { return heldTime; },
    set(v) { if (allowSeek) heldTime = v; },
    configurable: true
  });
  audio.to = s => { heldTime = s; audio.fire('timeupdate'); };
  player.play(1);
  audio.to(500); // way past until (110.2) — must NOT pass landed() and skip to index 2!
  assert.equal(player.state().index, 1, 'bogus forward clock spike did not skip sentence 1');
  allowSeek = true;
  audio.to(100.1);
  assert.equal(player.state().index, 1);

  // Live setRate on bakedVoice changes speed without restarting/re-seeking or dropping queued speed:
  const playedBefore = audio.played;
  player.setRate(1.5);
  assert.equal(audio.playbackRate, 1.5);
  assert.equal(audio.defaultPlaybackRate, 1.5);
  assert.equal(audio.played, playedBefore, 'setRate did not restart the sentence');
  const writesAt15 = rateWrites;
  audio.to(110.2);
  assert.equal(player.state().index, 2, 'crossed cleanly to sentence 2');
  assert.equal(audio.playbackRate, 1.5, 'queued sentence kept the live 1.5x speed');
  assert.equal(rateWrites, writesAt15, 'no redundant playbackRate write across sentence boundary');

  // dispose() removes every listener from the audio element:
  voice.dispose();
  const remaining = [...listeners.values()].reduce((n, set) => n + set.size, 0);
  assert.equal(remaining, 0, 'all audio listeners detached cleanly on dispose');
});

test('a file that says it plays while its clock stands still has run dry, and that is told', () => {
  const audio = fakeAudio(), clock = handClock(), seen = [];
  const player = createPlayer({engine: bakedVoice({audio, marks: [{at: 0, seconds: 600}, {at: 600, seconds: 5}]}), ...clock, onChange: event => seen.push(event.type)});
  const dry = () => seen.filter(type => type === 'dry').length;
  const stands = ms => { for (let gone = 0; gone < ms; gone += WATCH_EVERY) clock.pass(WATCH_EVERY); };
  player.load(units('A long one.', 'Two.'));
  player.play();
  // It plays: its clock goes, however slowly, and now and then not at all for a while.
  for (let i = 1; i <= 20; i++) { audio.to(i); stands(DRY); }
  assert.equal(dry(), 0, 'a signal comes and goes');
  stands(WATCH_EVERY);
  assert.equal(dry(), 1);
  assert.deepEqual([player.state().status, player.state().index, player.state().revivals], ['playing', 0, 0], 'what is to be done about it is for others to say');
  audio.to(25);
  stands(DRY);
  assert.equal(dry(), 1, 'and when it goes on, it goes on');
  // Paused it may stand for as long as it likes, and is not at once dry when it is put on again.
  player.pause();
  stands(20 * DRY);
  player.play();
  stands(DRY);
  assert.equal(dry(), 1);
  // Nor is it when the app comes back after a while in which nobody looked.
  audio.to(30);
  clock.pass(WATCH_EVERY);
  clock.pass(60 * DRY);
  stands(DRY - WATCH_EVERY);
  assert.equal(dry(), 1);
  stands(WATCH_EVERY);
  assert.equal(dry(), 2);
  player.stop();
  // One that the phone itself has paused, for a call say, is not dry: it is to be put on again, and is.
  const held = fakeAudio(), long = units(Array(400).fill('word').join(' '));
  const other = createPlayer({engine: bakedVoice({audio: held, marks: [{at: 0, seconds: 600}]}), ...clock, onChange: event => seen.push(event.type)});
  other.load(long);
  other.play();
  held.to(5);
  stands(DRY);
  held.paused = true;
  stands(3 * DRY);
  assert.equal(dry(), 2);
  other.stop();
});

test('a voice that has no clock of its own does not run dry', () => {
  const engine = fakeEngine(), clock = handClock(), seen = [];
  engine.speaking = () => true;
  const player = createPlayer({engine, ...clock, onChange: event => seen.push(event.type)});
  player.load(units('One sentence here.', 'Two.'));
  player.play();
  engine.start();
  for (let i = 0; i < 3; i++) clock.pass(WATCH_EVERY);
  assert.ok(!seen.includes('dry'));
  player.stop();
});

test('a file paused before it has begun to sound is paused, and one the phone will not play says why', async () => {
  for (const [name, end, error] of [['AbortError', 'paused', ''], ['NotAllowedError', 'error', 'NotAllowedError'], ['NotSupportedError', 'error', 'NotSupportedError']]) {
    const audio = fakeAudio(), player = makePlayer({engine: bakedVoice({audio, marks: MARKS})});
    let no = null;
    audio.play = function () { this.paused = false; return new Promise((_, fail) => { no = fail; }); };
    player.load(units('One.', 'Two.', 'Three.'));
    player.play();
    if (name === 'AbortError') player.pause();
    no(Object.assign(new Error('no'), {name}));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual([player.state().status, player.state().error || ''], [end, error], name);
    player.stop();
  }
});
