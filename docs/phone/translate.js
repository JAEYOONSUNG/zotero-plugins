/* nonmun-v55 */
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

/* Parse paired original + translated paragraphs from a Zotero translation note written by the
   desktop plugin (<h1>Title (KO)</h1>, <h2>Heading (p. N)</h2>, <p>original</p>, <blockquote><p>tr</p></blockquote>). */
export function parseNotePairs(html) {
  const source = String(html || '');
  const headMatch = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(source);
  const langMatch = headMatch ? /\(([A-Za-z-]{2,7})\)\s*$/.exec(plainHtml(headMatch[1])) : null;
  const target = langMatch ? langMatch[1].toLowerCase() : 'ko';

  const pairs = [];
  let heading = '', page = 1, pendingOriginal = '';
  // Scan top-level h2, blockquote, or p outside blockquotes.
  const tokenRe = /<h2[^>]*>([\s\S]*?)<\/h2>|<blockquote[^>]*>([\s\S]*?)<\/blockquote>|<p[^>]*>([\s\S]*?)<\/p>/gi;
  for (const m of source.matchAll(tokenRe)) {
    if (m[1] !== undefined) {
      const said = plainHtml(m[1]);
      const pMatch = /\(\s*p\.\s*(\d+)\s*\)\s*$/i.exec(said);
      if (pMatch) page = Number(pMatch[1]) || page;
      heading = said.replace(/\s*\(\s*p\.\s*\d+\s*\)\s*$/i, '').trim();
      pendingOriginal = '';
    } else if (m[2] !== undefined) {
      const inside = [...String(m[2]).matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)].map(x => plainHtml(x[1])).filter(Boolean);
      const tr = inside.length ? inside[0] : plainHtml(m[2]);
      if (tr) pairs.push({heading, page, original: pendingOriginal, translation: tr});
      pendingOriginal = '';
    } else if (m[3] !== undefined) {
      const txt = plainHtml(m[3]);
      if (txt && txt.length >= 6) pendingOriginal = txt;
    }
  }
  return {target, pairs};
}

const normWords = s => new Set(
  String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\uac00-\ud7a3]+/g, ' ').trim().split(/\s+/).filter(w => w.length >= 3)
);

/* Align article blocks ({id, page, text}) with saved Zotero translation note pairs. */
export function matchSavedTranslation(blocks, pairs) {
  const matched = new Map();
  if (!Array.isArray(blocks) || !blocks.length || !Array.isArray(pairs) || !pairs.length) return matched;
  const pairMeta = pairs.map((p, idx) => ({
    ...p,
    idx,
    norm: String(p.original || '').toLowerCase().replace(/\s+/g, ' ').trim(),
    words: normWords(p.original)
  }));
  const used = new Set();

  for (const block of blocks) {
    if (!block || !block.id || !block.text) continue;
    const bNorm = String(block.text).toLowerCase().replace(/\s+/g, ' ').trim();
    const bWords = normWords(block.text);
    const bPage = Number(block.page) || 1;
    let best = null, bestScore = 0;

    for (const p of pairMeta) {
      if (used.has(p.idx) || !p.original) continue;
      const pageDist = Math.abs((Number(p.page) || 1) - bPage);
      if (pageDist > 2) continue;
      let score = 0;
      if (bNorm.length >= 24 && p.norm.length >= 24 && (bNorm.startsWith(p.norm.slice(0, 32)) || p.norm.startsWith(bNorm.slice(0, 32)))) {
        score = 0.92;
      } else if (bWords.size && p.words.size) {
        let common = 0;
        for (const w of bWords) if (p.words.has(w)) common++;
        score = (2 * common) / (bWords.size + p.words.size);
      }
      if (pageDist === 0) score += 0.05;
      if (score > bestScore && score >= 0.45) {
        bestScore = score;
        best = p;
      }
    }
    if (best) {
      used.add(best.idx);
      matched.set(block.id, best.translation);
    }
  }
  return matched;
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
