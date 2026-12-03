/* Paper translation helpers: term protection, sentence chunking, saved Zotero note-pair matching,
   CORS provider routing (Gemini -> OpenAI -> Google -> MyMemory fallback), and split-layout cycle. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectTargetLang, detectSourceLang, providerOfKey, hashBlockText,
  protectTerms, restoreTerms, chunkForTranslate,
  parseNotePairs, matchSavedTranslation, translateText,
  nextSplitLayout, normalizeSplitLayout, resetTranslatorCooldown
} from '../translate.js';

test('detectTargetLang picks Korean for English papers and English for Korean papers', () => {
  assert.equal(detectTargetLang('The defense system provided protection against phages.'), 'ko');
  assert.equal(detectTargetLang('박테리아 방어 시스템은 광범위한 파지 감염을 효과적으로 차단하였다.'), 'en');
  assert.equal(detectSourceLang('Hello world', 'ko'), 'en');
  assert.equal(detectSourceLang('안녕하세요 연구 결과입니다', 'en'), 'ko');
});

test('protectTerms shields Fig., Table, Extended Data, and bracket citations from literal translation', () => {
  const src = 'Defense activity (Extended Data Fig. 2A and Table S1) matched prior work [1–5].';
  const {masked, tokens} = protectTerms(src);
  assert.ok(!masked.includes('Fig. 2A'), 'figure label masked before translation');
  assert.ok(!masked.includes('Table S1'), 'table label masked before translation');
  assert.ok(!masked.includes('[1–5]'), 'citation run masked before translation');
  // Machine translators sometimes insert spaces inside placeholders ("[[ T 0 ]]").
  const mangled = masked.replace('[[T0]]', '[[ T 0 ]]').replace('[[T1]]', '[[t1]]');
  assert.equal(restoreTerms(mangled, tokens), src);

  // Must NOT eat following English prose after a comma ("Fig. 2, and", "Fig. 2, a method", "Table 1, see")
  const prose = 'Shown in Fig. 2, and Fig. 2, a new method in Table 1, see Fig. 2A, B and Fig. 2a–d.';
  const p2 = protectTerms(prose);
  assert.ok(p2.masked.includes(', and '), 'leaves "and" intact after Fig. 2,');
  assert.ok(p2.masked.includes(', a new method'), 'leaves lowercase "a" intact after Fig. 2,');
  assert.ok(p2.masked.includes(', see '), 'leaves "see" intact after Table 1,');
  assert.equal(p2.tokens.includes('Fig. 2A, B'), true, 'keeps uppercase panel list');
  assert.equal(p2.tokens.includes('Fig. 2a–d'), true, 'keeps panel range');
  assert.equal(restoreTerms(p2.masked, p2.tokens), prose);
});

test('chunkForTranslate splits long paragraphs along sentence boundaries without breaking abbreviations', () => {
  const para = [
    'Microbial defense systems (e.g. CRISPR-Cas and BREX) protect hosts against phages (Fig. 1A).',
    'In addition, Smith et al. showed that operons cluster inside genomic islands across species.',
    'Here we demonstrate broad anti-phage immunity across twenty diverse virulent isolates in vivo.'
  ].join(' ');
  const chunks = chunkForTranslate(para, 140);
  assert.ok(chunks.length >= 2, 'split into multiple safe chunks');
  for (const c of chunks) assert.ok(c.length <= 140, `chunk fits within cap (${c.length})`);
  assert.equal(chunks.join(' '), para, 'nothing lost when re-joined');
  assert.ok(chunks[0].includes('e.g. CRISPR-Cas'), 'never broke inside e.g.');
});

test('parseNotePairs and matchSavedTranslation align Zotero desktop translation notes to article blocks', () => {
  const noteHtml = `
    <h1>Defense Islands (KO)</h1>
    <h2>Introduction (p. 1)</h2>
    <p>Bacteria have evolved diverse immune pathways to counter viral predation.</p>
    <blockquote><p>박테리아는 바이러스 포식에 맞서 다양한 면역 경로를 진화시켰다.</p><p class="by">DeepL</p></blockquote>
    <h2>Results (p. 2)</h2>
    <p>Expression of the operon abolished viral plaque formation across all tested strains.</p>
    <blockquote><p>오페론 발현은 모든 시험 균주에서 바이러스 플라크 형성을 완전히 차단했다.</p></blockquote>
  `;
  const parsed = parseNotePairs(noteHtml);
  assert.equal(parsed.target, 'ko');
  assert.equal(parsed.pairs.length, 2);
  assert.equal(parsed.pairs[1].page, 2);

  const blocks = [
    {id: 'b1', page: 1, text: 'Bacteria have evolved diverse immune pathways to counter viral predation.'},
    {id: 'b2', page: 2, text: 'Expression of the operon abolished viral plaque formation across all tested strains.'},
    {id: 'b3', page: 3, text: 'Unrelated concluding paragraph not present in the saved note.'}
  ];
  const matched = matchSavedTranslation(blocks, parsed.pairs);
  assert.equal(matched.get('b1'), '박테리아는 바이러스 포식에 맞서 다양한 면역 경로를 진화시켰다.');
  assert.equal(matched.get('b2'), '오페론 발현은 모든 시험 균주에서 바이러스 플라크 형성을 완전히 차단했다.');
  assert.equal(matched.has('b3'), false);
});

test('translateText routes Gemini/OpenAI keys and falls back from rate-limited Google to MyMemory with term protection', async () => {
  resetTranslatorCooldown();
  assert.equal(providerOfKey('AIza' + 'a'.repeat(30)), 'gemini');
  assert.equal(providerOfKey('sk-' + 'b'.repeat(30)), 'openai');
  assert.equal(providerOfKey('not-a-key'), '');
  assert.equal(hashBlockText('Hello   world'), hashBlockText('Hello world'));

  // 1) Free mode: Google 429 -> cools down and seamlessly falls back to MyMemory with Fig. 2A preserved
  const calls = [];
  const freeFetch = async url => {
    calls.push(String(url));
    if (String(url).includes('translate.googleapis.com')) return new Response('rate limited', {status: 429});
    const q = new URL(url).searchParams.get('q') || '';
    return new Response(JSON.stringify({
      responseStatus: 200, quotaFinished: false,
      responseData: {translatedText: `번역됨: ${q}`}
    }), {status: 200, headers: {'Content-Type': 'application/json'}});
  };
  const r1 = await translateText('Protection was clear (Fig. 2A).', {target: 'ko', fetchImpl: freeFetch});
  assert.equal(r1.provider, 'mymemory');
  assert.match(r1.text, /Fig\. 2A/, 'protected figure reference restored');
  assert.equal(calls.filter(u => u.includes('translate.googleapis.com')).length, 1);

  // Subsequent call during cooldown skips Google and goes straight to MyMemory
  const r2 = await translateText('Second paragraph tested.', {target: 'ko', fetchImpl: freeFetch});
  assert.equal(r2.provider, 'mymemory');
  assert.equal(calls.filter(u => u.includes('translate.googleapis.com')).length, 1, 'Google stayed on cooldown');

  // 2) Gemini BYO key takes precedence and travels in x-goog-api-key header (never URL query)
  const gemFetch = async (url, init) => {
    assert.match(String(url), /generativelanguage\.googleapis\.com/);
    assert.ok(!String(url).includes('key='), 'Gemini API key must not travel in URL query string');
    assert.equal(init.headers['x-goog-api-key'], 'AIza' + 'x'.repeat(30));
    assert.equal(init.method, 'POST');
    return new Response(JSON.stringify({
      candidates: [{content: {parts: [{text: '제미나이 번역 결과'}]}}]
    }), {status: 200, headers: {'Content-Type': 'application/json'}});
  };
  const r3 = await translateText('Viral capsid protein.', {target: 'ko', apiKey: 'AIza' + 'x'.repeat(30), fetchImpl: gemFetch});
  assert.equal(r3.provider, 'gemini');
  assert.equal(r3.text, '제미나이 번역 결과');

  // 2b) Refused AI key surfaces keyAuthError while gracefully falling back
  const badKeyFetch = async url => {
    if (String(url).includes('generativelanguage.googleapis.com')) return new Response('Forbidden', {status: 403});
    return new Response(JSON.stringify({responseStatus: 200, responseData: {translatedText: '폴백 번역'}}), {status: 200});
  };
  const r3b = await translateText('Test sentence.', {target: 'ko', apiKey: 'AIza' + 'z'.repeat(30), fetchImpl: badKeyFetch});
  assert.equal(r3b.keyAuthError, 'gemini');
  assert.equal(r3b.text, '폴백 번역');

  // 2c) Korean -> English chunks stay under MyMemory 500 UTF-8 byte cap
  const koBytes = [];
  const longKo = '단백질 구조 예측은 생물학에서 매우 중요한 핵심 연구 분야입니다. '.repeat(12);
  await translateText(longKo, {
    target: 'en',
    fetchImpl: async url => {
      const q = new URL(String(url)).searchParams.get('q') || '';
      koBytes.push(new TextEncoder().encode(q).length);
      return new Response(JSON.stringify({responseStatus: 200, responseData: {translatedText: 'ok'}}), {status: 200});
    }
  });
  assert.ok(koBytes.length >= 2, 'long Korean paragraph split into multiple byte-safe chunks');
  assert.ok(koBytes.every(n => n <= 460), `every MyMemory chunk <= 460 UTF-8 bytes (got ${koBytes.join(',')})`);

  // 3) OpenAI BYO key
  const oaiFetch = async (url, init) => {
    assert.match(String(url), /api\.openai\.com/);
    assert.match(init.headers.Authorization, /^Bearer sk-/);
    return new Response(JSON.stringify({
      choices: [{message: {content: '오픈AI 번역 결과'}}]
    }), {status: 200, headers: {'Content-Type': 'application/json'}});
  };
  const r4 = await translateText('Viral capsid protein.', {target: 'ko', apiKey: 'sk-' + 'y'.repeat(30), fetchImpl: oaiFetch});
  assert.equal(r4.provider, 'openai');
  assert.equal(r4.text, '오픈AI 번역 결과');
});

test('split view layouts cycle cleanly across Top/Bottom, Side-by-Side, and Interleaved modes', () => {
  assert.equal(nextSplitLayout('stack', {allowInline: true}), 'side');
  assert.equal(nextSplitLayout('side', {allowInline: true}), 'inline');
  assert.equal(nextSplitLayout('inline', {allowInline: true}), 'stack');
  // PDF mode omits inline and toggles Top/Bottom <-> Side-by-Side
  assert.equal(nextSplitLayout('stack', {allowInline: false}), 'side');
  assert.equal(nextSplitLayout('side', {allowInline: false}), 'stack');
  assert.equal(normalizeSplitLayout('', {wide: false}), 'stack', 'phone portrait defaults to Top/Bottom');
  assert.equal(normalizeSplitLayout('', {wide: true}), 'side', 'wide screen defaults to Side-by-Side');
  assert.equal(normalizeSplitLayout('inline', {wide: false, allowInline: false}), 'stack');
});

test('v49 critique regressions: uppercase PROTECT_RE labels, em-dash prose, Gemini 400 API_KEY_INVALID, Korean sentence chunking', async () => {
  // P2-12: Uppercase labels are protected; "Fig. 2 — a striking result" leaves " — a" untouched.
  const upper = 'See FIG. 1, FIGURE 3, TABLE 2, EXTENDED DATA FIG. 4B, and Fig. 2a–d (Fig. 2A–D).';
  const rUp = protectTerms(upper);
  assert.ok(!rUp.masked.includes('FIG. 1'), 'FIG. 1 protected');
  assert.ok(!rUp.masked.includes('FIGURE 3'), 'FIGURE 3 protected');
  assert.ok(!rUp.masked.includes('TABLE 2'), 'TABLE 2 protected');
  assert.ok(!rUp.masked.includes('EXTENDED DATA FIG. 4B'), 'EXTENDED DATA FIG. 4B protected');
  assert.ok(!rUp.masked.includes('Fig. 2a–d'), 'Fig. 2a–d kept whole');
  assert.ok(!rUp.masked.includes('Fig. 2A–D'), 'Fig. 2A–D kept whole');
  assert.equal(restoreTerms(rUp.masked, rUp.tokens), upper);

  const dash = 'Shown in Fig. 2 — a striking result for phage immunity.';
  const rDash = protectTerms(dash);
  assert.ok(rDash.masked.includes('— a striking result'), `must not swallow "— a" (got: ${rDash.masked})`);
  assert.equal(restoreTerms(rDash.masked, rDash.tokens), dash);

  // P2-8: Gemini HTTP 400 API_KEY_INVALID sets keyAuthError = 'gemini' and falls back cleanly.
  resetTranslatorCooldown();
  const gemBadFetch = async url => {
    const u = String(url);
    if (u.includes('generativelanguage.googleapis.com')) {
      return new Response(JSON.stringify({
        error: {code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT',
                details: [{reason: 'API_KEY_INVALID'}]}
      }), {status: 400, headers: {'Content-Type': 'application/json'}});
    }
    return new Response(JSON.stringify([[['무료 번역 결과', 'Test text.']]]), {status: 200});
  };
  const rGem = await translateText('Test text.', {target: 'ko', apiKey: 'AIza' + 'z'.repeat(35), fetchImpl: gemBadFetch});
  assert.equal(rGem.keyAuthError, 'gemini', 'flags Gemini HTTP 400 API_KEY_INVALID');
  assert.equal(rGem.provider, 'google');
  assert.equal(rGem.text, '무료 번역 결과');

  // P2-11: Korean multi-sentence paragraph splits along sentence boundaries inside byte budget.
  resetTranslatorCooldown();
  const s1 = '박테리아의 방어 시스템은 파지 감염을 효과적으로 막는다.';
  const s2 = '이 연구에서는 새로운 면역 경로의 분자 구조를 규명하였다.';
  const s3 = '추가 실험을 통해 다양한 숙주 균주에서 동일한 활성이 확인되었다.';
  const s4 = '결론적으로 이 메커니즘은 항균 내성 제어의 표적이 될 수 있다.';
  const koPara = [s1, s2, s3, s4, s1, s2].join(' ');
  const seenChunks = [];
  const mmOnlyFetch = async url => {
    const u = String(url);
    if (u.includes('translate.googleapis.com')) return new Response('rate limit', {status: 429});
    const q = new URL(u).searchParams.get('q') || '';
    seenChunks.push(q);
    return new Response(JSON.stringify({responseStatus: 200, responseData: {translatedText: 'EN.'}}), {status: 200});
  };
  await translateText(koPara, {target: 'en', fetchImpl: mmOnlyFetch});
  assert.ok(seenChunks.length >= 2, 'split into multiple byte-safe chunks');
  assert.ok(seenChunks.every(c => new TextEncoder().encode(c).length <= 460), 'every chunk fits <= 460 UTF-8 bytes');
  assert.ok(seenChunks.every(c => c.trim().endsWith('.')), `every chunk ends cleanly at a sentence boundary (got: ${JSON.stringify(seenChunks)})`);
});
