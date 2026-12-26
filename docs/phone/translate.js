/* nonmun-v59 */
/* Paper translation for the phone: zero-setup free translation, optional Gemini/OpenAI key,
   and instant reuse of saved Zotero translation notes.

   Pure ESM with no DOM, so chunking, term protection, note-pair matching, and provider fallback
   are all tested in Node without a browser. Every external endpoint used here supports browser
   CORS directly from iPhone Safari without a proxy server. */

const GOOGLE_URL = 'https://translate.googleapis.com/translate_a/single';
const MYMEMORY_URL = 'https://api.mymemory.translated.net/get';
const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent';
const OPENAI_URL = 'https://api.openai.com/v1/chat/completions';

const TAG_RE = /<[^>]+>/g;
const ENTITY = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'"};
const plainHtml = html => String(html || '')
  .replace(/<br\s*\/?>/gi, '\n')
  .replace(TAG_RE, '')
  .replace(/&(#\d+|[a-z]+);/gi, (whole, name) => {
    if (name[0] === '#') {
      const code = Number(name.slice(1));
      return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : whole;
    }
    const known = ENTITY[name.toLowerCase()];
    return known === undefined ? whole : known;
  })
  .replace(/[ \t]+/g, ' ')
  .trim();

export const SPLIT_LAYOUTS = ['stack', 'side', 'inline'];

/* Cycle split view layouts cleanly: Top/Bottom (위·아래) -> Side-by-Side (나란히) -> Interleaved (문단별).
   PDF mode has no interleaved DOM paragraphs, so it toggles between Top/Bottom and Side-by-Side. */
export function nextSplitLayout(current, {allowInline = true} = {}) {
  const order = allowInline ? ['stack', 'side', 'inline'] : ['stack', 'side'];
  const at = order.indexOf(current);
  return order[(at + 1) % order.length];
}

export function normalizeSplitLayout(saved, {wide = false, allowInline = true} = {}) {
  if (saved === 'inline' && !allowInline) return wide ? 'side' : 'stack';
  if (SPLIT_LAYOUTS.includes(saved)) return saved;
  return wide ? 'side' : 'stack';
}

/* Decide translation target language from sample text: English/foreign paper -> Korean ('ko'),
   Korean paper -> English ('en'). */
export function detectTargetLang(sample) {
  const s = String(sample || '');
  const ko = (s.match(/[\uac00-\ud7a3]/g) || []).length;
  const lat = (s.match(/[A-Za-z]/g) || []).length;
  return ko >= 8 && ko >= lat * 0.35 ? 'en' : 'ko';
}

export const detectSourceLang = (sample, target = 'ko') =>
  (target === 'en' ? 'ko' : (detectTargetLang(sample) === 'en' ? 'ko' : 'en'));

/* Detect BYO AI translation provider from key prefix; empty string means free zero-setup mode. */
export function providerOfKey(rawKey) {
  const key = String(rawKey || '').trim();
  if (/^AIza[A-Za-z0-9_-]{20,}$/.test(key)) return 'gemini';
  if (/^sk-[A-Za-z0-9_-]{20,}$/.test(key)) return 'openai';
  return '';
}

/* Deterministic FNV-1a 32-bit hex key for paragraph-level persistent translation caching. */
export function hashBlockText(text) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/* Protect scientific figure/table labels ("Fig. 2A", "FIG. 1", "Extended Data Fig. 1", "Table S2")
   and bracketed citation runs ("[1–5]") from literal machine translation (e.g. "Fig." -> "무화과").
   Case-sensitive on continuation panel letters so "Fig. 2, and", "Fig. 2, a method", and
   "Fig. 2 — a striking result" leave prose intact. */
const PROTECT_RE = /\b(?:(?:Extended\s+Data|EXTENDED\s+DATA|extended\s+data|Supplementary|SUPPLEMENTARY|supplementary|Supplemental|SUPPLEMENTAL|supplemental|Suppl?\.?|SUPPL?\.?|suppl?\.?)\s+)?(?:Figs?\.|FIGS?\.|figs?\.|Figures?|FIGURES?|figures?|Tables?|TABLES?|tables?)\s*S?\d{1,3}[A-Za-z]?(?:\s*[-\u2013\u2014]\s*(?:S?\d{1,3}[A-Za-z]?|[A-Z]\b)|[-\u2013\u2014][a-z]\b|\s*,\s*(?:S?\d{1,3}[A-Za-z]?|[A-Z]\b))*|\[\s*\d{1,3}(?:\s*[-\u2013\u2014,]\s*\d{1,3})*\s*\]/g;

export function protectTerms(text) {
  const tokens = [];
  const masked = String(text || '').replace(PROTECT_RE, match => {
    const id = tokens.length;
    tokens.push(match);
    return `[[T${id}]]`;
  });
  return {masked, tokens};
}

export function restoreTerms(text, tokens) {
  if (!tokens || !tokens.length) return String(text || '');
  return String(text || '').replace(/\[\[\s*T\s*(\d+)\s*\]\]/gi, (whole, idx) => {
    const n = Number(idx);
    return Number.isInteger(n) && n >= 0 && n < tokens.length ? tokens[n] : whole;
  });
}

/* Split long paragraphs into translation-safe chunks along sentence boundaries (for GET length
   and MyMemory's 500-character limit) without splitting inside abbreviations like "Fig." or "et al.". */
const ABBR_END = /(?:^|[\s(])(?:e\.g|i\.e|et al|fig|figs|eq|eqs|ref|refs|vs|cf|approx|dr|prof|no|vol|sec|tab|sp|spp|subsp)\.$/i;

export function chunkForTranslate(text, maxChars = 440) {
  const source = String(text || '').replace(/\s+/g, ' ').trim();
  if (!source) return [];
  if (source.length <= maxChars) return [source];

  const sentences = [];
  let start = 0;
  const re = /[.!?。？！]+["'”’)\]]*(?=\s)/g;
  let m;
  while ((m = re.exec(source))) {
    const end = m.index + m[0].length;
    const head = source.slice(start, end);
    if (ABBR_END.test(head)) continue;
    sentences.push(head.trim());
    start = end;
  }
  const rest = source.slice(start).trim();
  if (rest) sentences.push(rest);

  const chunks = [];
  const pushPiece = piece => {
    if (piece.length <= maxChars) {
      const last = chunks[chunks.length - 1];
      if (last && last.length + 1 + piece.length <= maxChars) chunks[chunks.length - 1] = `${last} ${piece}`;
      else chunks.push(piece);
      return;
    }
    // Single sentence exceeds maxChars: split cleanly on whitespace boundaries.
    const words = piece.split(' ');
    let cur = '';
    for (const w of words) {
      if (!cur) cur = w;
      else if (cur.length + 1 + w.length <= maxChars) cur += ` ${w}`;
      else { chunks.push(cur); cur = w; }
    }
    if (cur) chunks.push(cur);
  };
  for (const s of sentences) pushPiece(s);
  return chunks;
}

/* Which of the app's two languages something is written in, by its letters: 'other' when it is neither, '' when there
   is too little to tell by. A Korean paragraph about strains and genes is half of it in Latin letters. */
export function languageOf(text) {
  const s = String(text || ''), count = letters => (s.match(letters) || []).length;
  const korean = count(/[\uac00-\ud7a3]/g), latin = count(/[A-Za-z]/g), other = count(/[\u3040-\u30ff\u3400-\u9fff]/g);
  if (korean + latin + other < 8) return '';
  if (other > korean && other >= latin * 0.35) return 'other';
  return korean >= latin * 0.35 ? 'ko' : 'en';
}

/* Of these translations, the ones that may be shown as this language. Korean under English is told one by one. A list of
   names stays in Latin letters in a Korean translation as well, so English under Korean is told by all of it together. */
export function ofLanguage(rows, lang, words = row => row.translation) {
  if (lang === 'en') return rows.filter(row => languageOf(words(row)) !== 'ko');
  return languageOf(rows.map(words).join(' ')) === 'en' ? [] : rows;
}

/* Parse paired original + translated paragraphs from a Zotero translation note written by the
   desktop plugin (<h1>Title (KO)</h1>, <h2>Heading (p. N)</h2>, <p>original</p>, <blockquote><p>tr</p></blockquote>).
   A pair also knows where it is in the note, for what is put into it later (addToNote): `said` is every paragraph since
   the pair before it, the last of them the original unless something was written in between; `opens` the first heading
   since then, or -1; `head` the heading it is under; `inside` the words of the translation itself. */
export function parseNotePairs(html) {
  const source = String(html || '');
  const headMatch = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(source);
  const langMatch = headMatch ? /\(([A-Za-z-]{2,7})\)\s*$/.exec(plainHtml(headMatch[1])) : null;
  const target = langMatch ? langMatch[1].toLowerCase() : 'ko';

  const pairs = [];
  let heading = '', page = 1, head = '', opens = -1, said = [];
  const inner = (whole, from) => from + whole.indexOf('>') + 1;
  // Scan top-level h2, blockquote, or p outside blockquotes.
  const tokenRe = /<h2[^>]*>([\s\S]*?)<\/h2>|<blockquote[^>]*>([\s\S]*?)<\/blockquote>|<p(?:\s[^>]*)?>([\s\S]*?)<\/p>/gi;
  for (const m of source.matchAll(tokenRe)) {
    if (m[1] !== undefined) {
      const text = plainHtml(m[1]);
      const pMatch = /\(\s*p\.\s*(\d+)\s*\)\s*$/i.exec(text);
      if (pMatch) page = Number(pMatch[1]) || page;
      heading = text.replace(/\s*\(\s*p\.\s*\d+\s*\)\s*$/i, '').trim();
      head = m[0];
      if (opens < 0) opens = m.index;
      said = [];
    } else if (m[2] !== undefined) {
      const at = inner(m[0], m.index);
      const first = [...m[2].matchAll(/<p(?:\s[^>]*)?>([\s\S]*?)<\/p>/gi)].find(x => plainHtml(x[1]));
      const from = first ? inner(first[0], at + first.index) : at, words = first ? first[1] : m[2];
      const translation = plainHtml(words);
      if (translation) {
        pairs.push({heading, page, original: said.length ? said[said.length - 1].text : '', translation,
          index: pairs.length, said, head, opens, from: m.index, inside: [from, from + words.length]});
      }
      said = [];
      opens = -1;
    } else if (m[3] !== undefined) {
      const text = plainHtml(m[3]);
      if (text && text.length >= 6) said.push({text, at: m.index});
    }
  }
  return {target, pairs};
}

const normWords = s => new Set(
  String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\uac00-\ud7a3]+/g, ' ').trim().split(/\s+/).filter(w => w.length >= 3)
);

/* Which pair of a saved note each article block ({id, page, text}) is: Map(block id → {pair, at}), `at` being where its
   original is in the note. The same words are the same paragraph on whatever page: the Mac heads a section with the
   page it begins on, however long it is. Those are found first, so that a paragraph only somewhat like one of them
   does not take the translation of the one it was made from; after that likeness has to do, near where it is.
   What is in the note twice is found among these ones `rather` than among the others. */
export function pairsOfBlocks(blocks, pairs, rather = pairs) {
  const own = new Map(), used = new Set();
  if (!Array.isArray(blocks) || !Array.isArray(pairs)) return own;
  const flat = text => String(text || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const wanted = blocks.filter(block => block && block.id && block.text)
    .map(({id, page, text}) => ({id, page: Number(page) || 1, norm: flat(text), words: normWords(text)}));
  const there = pairs.flatMap(pair => (pair.said || [{text: pair.original, at: -1}]).filter(({text}) => text)
    .map(({text, at}) => ({pair, at, page: Number(pair.page) || 1, norm: flat(text), words: normWords(text)})));
  const alike = (a, b) => {
    let common = 0;
    for (const word of a) if (b.has(word)) common++;
    return a.size && b.size ? (2 * common) / (a.size + b.size) : 0;
  };
  const turns = [true, false].flatMap(same => [true, false].map(first => [same, there.filter(({pair}) => rather.includes(pair) === first)]));
  for (const [same, among] of turns) {
    for (const block of among.length ? wanted : []) {
      if (own.has(block.id)) continue;
      let best = null, bestScore = 0;
      for (const one of among) {
        if (used.has(one.pair)) continue;
        const away = Math.abs(one.page - block.page);
        if (!same && away > 2) continue;
        const begins = !same && block.norm.length >= 24 && one.norm.length >= 24
          && (block.norm.startsWith(one.norm.slice(0, 32)) || one.norm.startsWith(block.norm.slice(0, 32)));
        let score = block.norm === one.norm ? 1 : begins ? 0.92 : alike(block.words, one.words);
        if (same && score < 0.8) continue;
        if (away === 0) score += 0.05;
        if (score > bestScore && score >= 0.45) {
          bestScore = score;
          best = one;
        }
      }
      if (best) {
        used.add(best.pair);
        own.set(block.id, best);
      }
    }
  }
  return own;
}

/* Align article blocks ({id, page, text}) with saved Zotero translation note pairs. */
export function matchSavedTranslation(blocks, pairs) {
  return new Map([...pairsOfBlocks(blocks, pairs)].map(([id, {pair}]) => [id, pair.translation]));
}

const escapeHtml = s => String(s ?? '').replace(/[&<>]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;'})[c]);
const inOneLine = s => String(s || '').replace(/\s+/g, ' ').trim();
const sameWords = (a, b) => inOneLine(a) === inOneLine(b);
const letters = s => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const sameHeading = (a, b) => letters(a) === letters(b);

/* A note with the paragraphs translated here put into it (`map`: a block's hash → its translation), and nothing taken
   out: what the Mac cut differently, what somebody wrote between two paragraphs and how it all is set stay as they are.
   A paragraph made again here takes the place of its old translation: of the one that was on the screen, which of a
   paragraph that is in the paper twice is the last (applySavedPairsToBlocks). One the note has not got goes in after the
   one it is read after, under its own heading, and what comes next is put back under the heading it had. What was not
   shown as this language (ofLanguage) is there all the same and stays as it is; only where it is in the other one does
   this one go in, after it. */
export function addToNote(html, blocks, map, lang) {
  const source = String(html || ''), {pairs} = parseNotePairs(source), seen = new Set(ofLanguage(pairs, lang));
  const other = words => (lang === 'en' ? languageOf(words) === 'ko' : !/[\uac00-\ud7a3]/.test(words));
  const own = pairsOfBlocks(blocks, pairs, pairs.filter(pair => !other(pair.translation)));
  const hashOf = new Map((blocks || []).map(block => [block.id, block.hash]));
  const shown = new Map([...own].filter(([, {pair}]) => seen.has(pair)).map(([id, {pair}]) => [hashOf.get(id), pair.translation]));
  const has = ({text}, words) => pairs.some(pair => sameWords(pair.translation, words) && sameWords(pair.original, text));
  const at = new Map([...own.values()].map(one => [one.pair, one.at]));
  const original = pair => at.get(pair) ?? (pair.said.length ? pair.said[pair.said.length - 1].at : pair.from);
  const put = [], after = new Map();
  let last = null, heading = '', first = [];
  for (const block of blocks || []) {
    if (block.heading) heading = block.heading;
    const words = map && map.get(block.hash), {pair} = own.get(block.id) || {};
    let goesIn = !!words && !pair;
    if (pair) {
      if (!seen.has(pair)) goesIn = !!words && other(pair.translation) && !other(words) && !has(block, words);
      else if (words && !sameWords(words, pair.translation) && pair.translation === shown.get(block.hash)) put.push([...pair.inside, escapeHtml(words)]);
      if (!last && first.length) after.set(pair.index - 1, first);
      last = pair;
    }
    if (goesIn) {
      const made = {heading, page: block.page || 1, text: block.text, words};
      if (!last) first.push(made);
      else after.set(last.index, [...(after.get(last.index) || []), made]);
    }
  }
  if (!last && first.length) after.set(pairs.length - 1, first);

  const lines = ({text, words}) => [`<p>${escapeHtml(text)}</p>`, `<blockquote><p>${escapeHtml(words)}</p></blockquote>`];
  let end = source.length;             // before the blanks and the closing tags it ends with
  for (let on = true; on;) {
    on = false;
    while (end && /\s/.test(source[end - 1])) { end--; on = true; }
    if (end >= 6 && source.slice(end - 6, end).toLowerCase() === '</div>') { end -= 6; on = true; }
  }
  for (const [index, run] of after) {
    const next = pairs[index + 1], amid = !!next && next.opens < 0;       // in the middle of a section
    let rest = run.length, now = pairs[index] || {heading: '', page: 0}, moved = false;
    // The last of them may be the beginning of the section that comes next: then its heading is theirs as well.
    while (next && !amid && rest && sameHeading(run[rest - 1].heading, next.heading) && run[rest - 1].page === next.page) rest--;
    const out = [];
    for (const made of run.slice(0, rest)) {
      const elsewhere = made.heading && !sameHeading(made.heading, now.heading);
      if (amid ? elsewhere && next.head : elsewhere || made.page !== now.page) {
        out.push(`<h2>${made.heading ? `${escapeHtml(made.heading)} ` : ''}(p. ${made.page})</h2>`);
        now = made;
        moved = true;
      }
      out.push(...lines(made));
    }
    if (moved && amid) out.push(next.head);
    const here = !next ? end : amid ? original(next) : next.opens;
    if (out.length) put.push([here, here, next ? `${out.join('\n')}\n` : `\n${out.join('\n')}`]);
    if (rest < run.length) put.push([original(next), original(next), `${run.slice(rest).flatMap(lines).join('\n')}\n`]);
  }
  let out = '', from = 0;
  for (const [start, stop, text] of put.sort((a, b) => a[0] - b[0])) {
    out += source.slice(from, start) + text;
    from = stop;
  }
  return out + source.slice(from);
}

/* Of how many of these paragraphs the note does not have the translation made here: it keeps the one it had. */
export function keptOther(html, blocks, map) {
  const has = new Set(parseNotePairs(html).pairs.map(pair => inOneLine(pair.translation)));
  return blocks.filter(({hash}) => map.get(hash) && !has.has(inOneLine(map.get(hash)))).length;
}

/* The note for a paper that has none in this language yet; '' while nothing is translated. */
export function buildTranslationNoteHtml(title, lang, blocks, map) {
  const bare = `<h1>${escapeHtml(title || 'Paper')} (${String(lang || 'ko').toUpperCase()})</h1>`;
  const html = addToNote(bare, blocks, map, lang);
  return html === bare ? '' : html;
}

/* ---- Live CORS-enabled translation providers ---- */
let googleCoolUntil = 0;
export function resetTranslatorCooldown() { googleCoolUntil = 0; }

const utf8Bytes = s => (typeof TextEncoder === 'function' ? new TextEncoder().encode(s).length : encodeURIComponent(s).replace(/%[0-9A-F]{2}/gi, 'x').length);
function chunkByBytes(text, maxBytes = 460) {
  const source = String(text || '').replace(/\s+/g, ' ').trim();
  if (!source) return [];
  const totalBytes = utf8Bytes(source);
  if (totalBytes <= maxBytes) return [source];
  // Scale char budget by UTF-8 density so Korean/CJK text splits at sentence boundaries first.
  const estChars = /[^\x00-\x7f]/.test(source)
    ? Math.max(40, Math.floor(maxBytes * (source.length / totalBytes) * 0.92))
    : maxBytes;
  const initial = chunkForTranslate(source, estChars);
  const out = [];
  for (const piece of initial) {
    if (utf8Bytes(piece) <= maxBytes) { out.push(piece); continue; }
    let cur = '';
    for (const word of piece.split(/\s+/)) {
      const next = cur ? `${cur} ${word}` : word;
      if (utf8Bytes(next) <= maxBytes) { cur = next; continue; }
      if (cur) out.push(cur);
      if (utf8Bytes(word) <= maxBytes) { cur = word; continue; }
      cur = '';
      for (const ch of word) {
        if (utf8Bytes(cur + ch) > maxBytes) { if (cur) out.push(cur); cur = ch; }
        else cur += ch;
      }
    }
    if (cur) out.push(cur);
  }
  return out;
}

async function viaGemini(text, {target, apiKey, fetchImpl, signal}) {
  const langName = target === 'en' ? 'English' : 'Korean';
  const prompt = `Translate the following scientific paper text into natural, accurate academic ${langName}. Preserve gene/protein names, species names, chemical formulas, units, abbreviations, and figure/table references (e.g. Fig. 2A). Output ONLY the translation without notes or markdown.\n\n${text}`;
  const res = await fetchImpl(GEMINI_URL, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', 'x-goog-api-key': apiKey},
    body: JSON.stringify({
      contents: [{parts: [{text: prompt}]}],
      generationConfig: {temperature: 0.15}
    }),
    signal
  });
  if (!res.ok) {
    const bodyText = await res.text().catch(() => '');
    const authError = res.status === 401 || res.status === 403
      || (res.status === 400 && /API_KEY_INVALID|API key not valid/i.test(bodyText));
    throw Object.assign(new Error(`Gemini 오류 (${res.status})`), {status: res.status, provider: 'gemini', authError});
  }
  const json = await res.json();
  const parts = json?.candidates?.[0]?.content?.parts || [];
  const out = parts.map(p => p.text || '').join('').trim();
  if (!out) throw new Error('Gemini 번역 결과가 비어 있습니다');
  return out;
}

async function viaOpenAI(text, {target, apiKey, fetchImpl, signal}) {
  const langName = target === 'en' ? 'English' : 'Korean';
  const res = await fetchImpl(OPENAI_URL, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}`},
    body: JSON.stringify({
      model: 'gpt-4o-mini',
      temperature: 0.15,
      messages: [
        {role: 'system', content: `You translate scientific papers into natural, accurate academic ${langName}. Preserve gene/protein names, species names, units, abbreviations, and figure/table labels. Output ONLY the translation.`},
        {role: 'user', content: text}
      ]
    }),
    signal
  });
  if (!res.ok) throw Object.assign(new Error(`OpenAI 오류 (${res.status})`), {status: res.status, provider: 'openai'});
  const json = await res.json();
  const out = String(json?.choices?.[0]?.message?.content || '').trim();
  if (!out) throw new Error('OpenAI 번역 결과가 비어 있습니다');
  return out;
}

async function viaGoogle(text, {target, fetchImpl, signal}) {
  const chunks = chunkByBytes(text, 1400);
  const out = [];
  for (const chunk of chunks) {
    const url = `${GOOGLE_URL}?client=gtx&sl=auto&tl=${encodeURIComponent(target)}&dt=t&q=${encodeURIComponent(chunk)}`;
    const res = await fetchImpl(url, {signal});
    if (res.status === 429 || res.status === 403) {
      googleCoolUntil = Date.now() + 10 * 60 * 1000;
      throw Object.assign(new Error('Google 번역 한도'), {status: res.status, provider: 'google'});
    }
    if (!res.ok) throw Object.assign(new Error(`Google 오류 (${res.status})`), {status: res.status, provider: 'google'});
    const data = await res.json();
    const joined = Array.isArray(data && data[0]) ? data[0].map(row => (Array.isArray(row) ? row[0] || '' : '')).join('') : '';
    if (!joined.trim()) throw new Error('Google 번역 결과가 비어 있습니다');
    out.push(joined.trim());
  }
  return out.join(' ');
}

async function viaMyMemory(text, {source, target, fetchImpl, signal}) {
  const chunks = chunkByBytes(text, 460);
  const out = [];
  for (const chunk of chunks) {
    const url = `${MYMEMORY_URL}?q=${encodeURIComponent(chunk)}&langpair=${encodeURIComponent(`${source}|${target}`)}`;
    const res = await fetchImpl(url, {signal});
    if (!res.ok) throw Object.assign(new Error(`MyMemory 오류 (${res.status})`), {status: res.status, provider: 'mymemory'});
    const data = await res.json();
    const status = Number(data && data.responseStatus) || 200;
    const translated = String(data?.responseData?.translatedText || '').trim();
    if (status !== 200 || data?.quotaFinished || !translated || /^MYMEMORY WARNING/i.test(translated)) {
      throw Object.assign(new Error('무료 번역 한도에 도달했습니다'), {status: 429, provider: 'mymemory'});
    }
    out.push(translated);
  }
  return out.join(' ');
}

/* Translate a single paragraph or selection using the best available CORS-safe provider. */
export async function translateText(rawText, {target = '', apiKey = '', fetchImpl = fetch, signal = undefined} = {}) {
  const cleanText = String(rawText || '').replace(/\s+/g, ' ').trim();
  if (!cleanText) return {text: '', provider: 'none'};
  const tl = target || detectTargetLang(cleanText);
  const sl = detectSourceLang(cleanText, tl);
  const keyProvider = providerOfKey(apiKey);
  let keyAuthError = '';

  if (keyProvider === 'gemini') {
    try {
      return {text: await viaGemini(cleanText, {target: tl, apiKey: apiKey.trim(), fetchImpl, signal}), provider: 'gemini'};
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
      if (err && (err.authError || err.status === 401 || err.status === 403)) keyAuthError = 'gemini';
    }
  } else if (keyProvider === 'openai') {
    try {
      return {text: await viaOpenAI(cleanText, {target: tl, apiKey: apiKey.trim(), fetchImpl, signal}), provider: 'openai'};
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
      if (err && (err.status === 401 || err.status === 403)) keyAuthError = 'openai';
    }
  }

  const {masked, tokens} = protectTerms(cleanText);
  if (Date.now() >= googleCoolUntil) {
    try {
      const tr = await viaGoogle(masked, {target: tl, fetchImpl, signal});
      return {text: restoreTerms(tr, tokens), provider: 'google', ...(keyAuthError ? {keyAuthError} : {})};
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
    }
  }

  const tr = await viaMyMemory(masked, {source: sl, target: tl, fetchImpl, signal});
  return {text: restoreTerms(tr, tokens), provider: 'mymemory', ...(keyAuthError ? {keyAuthError} : {})};
}
