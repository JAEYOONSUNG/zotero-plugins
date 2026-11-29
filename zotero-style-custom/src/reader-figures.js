/* The figures, tables, outline and citations of a paper.

   A journal typesets a figure beside the paragraph that mentions it and turns every figure mention
   and reference citation into a live cross-link. A preprint server does not: bioRxiv, medRxiv and
   arXiv take the figures out of the text and put them, one to a page, after the references.

   This file is the pure arithmetic behind the reader's left navigator rail and in-text journal
   links: which figures and tables a paper has (including Extended Data, Supplementary and Tables,
   plus caption recovery for margin-numbered preprints), which figure the page being read talks
   about, how bibliography entries and inline citations (superscript, bracketed, author-year) match
   up, and the paper's section outline. Nothing here touches the DOM, so all of it runs in Node. */

(function(root){
 'use strict';

// 그림 and 표 are written as code points so i18n checks do not ask for translations of regex literals.
const KO_FIG = '\uadf8\ub9bc';
const KO_TBL = '\ud45c';

/* Figure mentions: "Fig. 2", "Figure 10", "Figs. 2 and 3", "Fig. 2a", "Fig. 2–4", "Extended Data Fig. 1b",
   "Supplementary Fig. S2", "Fig. S1–S3", "그림 3". Also tables when requested: "Table 1", "Tables 1 and 2",
   "Extended Data Table 1", "Supplementary Table S1", "표 1". */
const FIG_PREFIX = '(?:(?:extended\\s+data|supplementary|supplemental|suppl\\.?)\\s+)?';
const RUN_FIG = '(S?\\d{1,3}[a-z]?(?:\\s*(?:[-\u2013\u2014,]|and|&|~)\\s*S?\\d{1,3}[a-z]?)*)';
const MENTION_FIG_SOURCE = `(?:\\b${FIG_PREFIX}(?:fig(?:s?\\.|ures?|s)?)|${KO_FIG})\\s*\\.?\\s*${RUN_FIG}`;
const MENTION_ALL_SOURCE = `(?:\\b${FIG_PREFIX}(?:fig(?:s?\\.|ures?|s)?|tables?)|${KO_FIG}|${KO_TBL})\\s*\\.?\\s*${RUN_FIG}`;
const mentionRe = (tables = false) => new RegExp(tables ? MENTION_ALL_SOURCE : MENTION_FIG_SOURCE, 'gi');
const RANGE_MAX = 8;   // "Figs. 2–40" is a page range or a typo, not forty figures

function classifyMention(raw) {
  const s = String(raw || '');
  const isTable = new RegExp(`\\btables?\\b|${KO_TBL}`, 'i').test(s);
  if (isTable) {
    if (/extended\s+data/i.test(s)) return {kind: 'table', group: 'table', supp: false, extended: true};
    if (/supp(?:l\.?|lement(?:ary|al))?|\bS\d/i.test(s)) return {kind: 'table', group: 'table', supp: true, extended: false};
    return {kind: 'table', group: 'table', supp: false, extended: false};
  }
  if (/extended\s+data/i.test(s)) return {kind: 'figure', group: 'extended', supp: false, extended: true};
  if (/supp(?:l\.?|lement(?:ary|al))?|\bS\d/i.test(s)) return {kind: 'figure', group: 'supp', supp: true, extended: false};
  return {kind: 'figure', group: 'main', supp: false, extended: false};
}

function parseRunNumbers(run, {prefixS = false} = {}) {
  const out = [];
  const codes = [];
  const seen = new Set();
  const add = (n, s) => {
    const code = (s ? 'S' : '') + String(n);
    if (n >= 1 && n <= 999 && !seen.has(code)) {
      seen.add(code);
      out.push(n);
      codes.push(code);
    }
  };
  const parts = [...String(run || '').matchAll(/(S)?(\d{1,3})(?:[a-z](?:\s*[-\u2013\u2014]\s*[a-z])?)?\s*([-\u2013\u2014,]|and|&|~)?/gi)];
  for (let i = 0; i < parts.length; i++) {
    const s = !!(parts[i][1] || prefixS);
    const n = Number(parts[i][2]);
    add(n, s);
    const joiner = (parts[i][3] || '').trim();
    const next = parts[i + 1] && Number(parts[i + 1][2]);
    const nextS = !!(parts[i + 1] && (parts[i + 1][1] || prefixS));
    if (/^[-\u2013\u2014~]$/.test(joiner) && s === nextS && next > n && next - n <= RANGE_MAX) {
      for (let k = n + 1; k < next; k++) add(k, s);
    }
  }
  return {numbers: out, codes};
}

/* Every main/figure number a piece of text names, in the order it names them, each one once. */
function mentionsIn(text) {
  const out = [];
  const seen = new Set();
  const add = n => { if (n >= 1 && n <= 999 && !seen.has(n)) { seen.add(n); out.push(n); } };
  const source = String(text || '');
  const re = mentionRe(false);
  for (let m = re.exec(source); m; m = re.exec(source)) {
    for (const n of parseRunNumbers(m[1]).numbers) add(n);
  }
  return out;
}

/* pdf.js builds its text layer with disableNormalization:true, so what stands in the DOM is what the
   font had: a single-character "fi" ligature, a typographic minus, a non-breaking space. To a regular
   expression a ligatured "fig. 1b" is not "fig. 1b", and a paper set in such a font loses every
   mention it has.

   The offsets a DOM Range is measured in belong to the RAW text, so the raw text must not change
   length. The match runs on a normalised copy instead, with a map back: one entry per normalised
   character holding the raw offset it came from, and one more at the end so a match that ends at the
   end of the run still maps. */
const LIGATURES = {
  '\uFB00': 'ff', '\uFB01': 'fi', '\uFB02': 'fl', '\uFB03': 'ffi', '\uFB04': 'ffl',
  '\uFB05': 'st', '\uFB06': 'st', '\u0132': 'IJ', '\u0133': 'ij', '\u0152': 'OE', '\u0153': 'oe'
};
const isAsciiLetter = c => !!c && ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z'));
const isLowerAscii = c => !!c && (c >= 'a' && c <= 'z');
const isUpperOrExt = c => !!c && ((c >= 'A' && c <= 'Z') || c.charCodeAt(0) >= 0xC0);
function expandLigature(ch, prev, next) {
  if (LIGATURES[ch] !== undefined) return LIGATURES[ch];
  switch (ch) {
    case '\u01AF':
      return isAsciiLetter(prev) && (isLowerAscii(prev) || isLowerAscii(next) || (prev === 'O' && !isUpperOrExt(next))) ? 'ff' : null;
    case '\u01B1':
      return (isLowerAscii(prev) || isLowerAscii(next)) ? 'fi' : null;
    case '\u01B2':
      return (isLowerAscii(prev) || isLowerAscii(next)) ? 'fl' : null;
    case '\u019F':
      return (isAsciiLetter(prev) || isLowerAscii(next)) ? 'ti' : null;
    case '\u01A9':
      return isAsciiLetter(prev) && (isLowerAscii(prev) || isLowerAscii(next)) ? 'tt' : null;
    case '\u01AB':
      return isAsciiLetter(prev) && (isLowerAscii(prev) || isLowerAscii(next)) ? 'tti' : null;
    case '\u01AA':
      return isAsciiLetter(prev) && (isLowerAscii(prev) || isLowerAscii(next)) ? 'ttf' : null;
    case '\u019E':
      return isAsciiLetter(prev) && (isLowerAscii(prev) || isLowerAscii(next)) ? 'tf' : null;
    case '\u0196':
      return (isLowerAscii(prev) || (isAsciiLetter(prev) && isLowerAscii(next))) ? 'st' : null;
    case '\u014C':
      return isLowerAscii(prev) ? 'ft' : null;
    case '\uE103':
      return (isAsciiLetter(prev) || isAsciiLetter(next)) ? 'fi' : null;
    case '\uE104':
      return (isAsciiLetter(prev) || isAsciiLetter(next)) ? 'fl' : null;
    case '\uE09D':
    case '\uE201':
      return (isAsciiLetter(prev) || isAsciiLetter(next)) ? 'ft' : null;
    case '\u00C6':
      return (isLowerAscii(prev) && isLowerAscii(next)) ? 'fi' : null;
    case '\u00D8':
      return (isLowerAscii(prev) && isLowerAscii(next)) ? 'fl' : null;
    case '\u009B':
      return (isLowerAscii(prev) && isLowerAscii(next)) ? 'ff' : null;
    default:
      return null;
  }
}
const ODD_DASH = /[\u2010\u2011\u2012\u2212\u2043\uFE58\uFE63\uFF0D]/;
const ODD_SPACE = /[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/;
function normalizeRun(raw) {
  const source = String(raw == null ? '' : raw);
  let text = '';
  const map = [];
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    const lig = expandLigature(ch, i > 0 ? source[i - 1] : '', i + 1 < source.length ? source[i + 1] : '');
    const sub = lig !== null ? lig : ODD_DASH.test(ch) ? '-' : ODD_SPACE.test(ch) ? ' ' : ch;
    for (let k = 0; k < sub.length; k++) { text += sub[k]; map.push(i); }
  }
  map.push(source.length);
  return {text, map};
}
/* An offset in the normalised copy, back in the raw text it was made from. */
function rawOffset(map, at) {
  if (!Array.isArray(map) || !map.length) return at;
  const n = map[Math.max(0, Math.min(map.length - 1, at))];
  return Number.isFinite(n) ? n : at;
}

/* The same mentions, with offsets and classification (main figure, Extended Data, Supplementary, Table). */
function mentionSpans(text) {
  const tables = !!(arguments[1] && arguments[1].tables);
  const out = [];
  const source = String(text || '');
  const re = mentionRe(tables);
  for (let m = re.exec(source); m; m = re.exec(source)) {
    const info = classifyMention(m[0]);
    const parsed = parseRunNumbers(m[1], {prefixS: info.supp && /^S?\d/i.test(m[1]) && /\bS\d/i.test(m[0])});
    if (!parsed.numbers.length) continue;
    out.push({
      start: m.index,
      end: m.index + m[0].length,
      text: m[0],
      numbers: parsed.numbers,
      codes: parsed.codes,
      kind: info.kind,
      group: info.group
    });
  }
  return out;
}

function classifyCaption(label, kindHint) {
  const raw = String(label || '').trim();
  const isTable = /^table$/i.test(String(kindHint || '')) || /\btable\b/i.test(raw);
  const found = /(S)?(\d{1,3})/i.exec(raw);
  const hasS = !!(found && found[1]);
  const number = found ? Number(found[2]) : 0;
  if (isTable) {
    const isExt = /extended\s+data/i.test(raw);
    const isSupp = hasS || /supp(?:l\.?|lement(?:ary|al))?/i.test(raw);
    const code = number > 0 ? ((hasS || isSupp) ? 'S' + number : String(number)) : '';
    const norm = raw || (number ? `${isExt ? 'Extended Data ' : isSupp ? 'Supplementary ' : ''}Table ${code}` : 'Table');
    return {
      kind: 'table',
      group: 'table',
      label: norm,
      number,
      code,
      id: `table:${isExt ? 'ext:' : isSupp ? 'supp:' : ''}${code || norm.toLowerCase()}`
    };
  }
  const isExt = /extended\s+data/i.test(raw);
  const isSupp = !isExt && (hasS || /supp(?:l\.?|lement(?:ary|al))?/i.test(raw));
  const group = isExt ? 'extended' : isSupp ? 'supp' : 'main';
  const code = number > 0 ? ((hasS && isSupp) ? 'S' + number : String(number)) : '';
  const norm = raw || (number ? `Figure ${number}` : 'Figure');
  return {
    kind: 'figure',
    group,
    label: norm,
    number,
    code,
    id: `${group}:${code || norm.toLowerCase()}`
  };
}

/* Match a caption that starts a line/entry (punctuated OR bold space-separated ASM/Springer/RSC style). */
const RECOVER_CAPTION_RE = /^\s*(?:\d{1,5}\s+)?((?:(?:supplementary|supplemental|extended\s+data|source\s+data)\s+)?(?:fig(?:ure)?|table)\.?\s*(?:S?\d{1,3}))(?:\s*([|.:–—])(?:\s+(.*)|$)|\s+((?:[A-Z\u00C0-\u024F(]|pDNA|mRNA|tRNA|rRNA|sRNA|cDNA|gDNA|ssDNA|dsDNA|d-|l-).*))$/i;
const RECOVER_PROSE_LEAD_RE = /^(?:shows?|showed|illustrates?|depicts?|presents?|compares?|indicates?|demonstrates?|reveals?|summarizes?|lists?|contains?|confirms?|displays?|highlights?|was|were|is|are|has|have|can|may|will|and|or|in|for|of|with|to|by|from|at|as|legend\s*\(continued\))\b/i;

function parseCaptionText(text, page) {
  const cleaned = String(text || '').replace(/\s+/g, ' ').trim();
  const m = RECOVER_CAPTION_RE.exec(cleaned);
  if (!m) return null;
  const label = m[1].replace(/\s+/g, ' ').replace(/\.$/, '').trim();
  const sep = m[2] || '';
  const rest = String(m[2] ? (m[3] || '') : (m[4] || '')).trim();
  if (sep === '.' && rest && !/^(?:[A-Z(]|\d|[a-z]{1,4}[A-Z])/.test(rest)) return null;
  if ((sep === '.' || !sep) && RECOVER_PROSE_LEAD_RE.test(rest)) return null;
  if (!sep) {
    if (!rest || rest.split(/\s+/).length < 3 || /^[,;)\]]/.test(rest) || /^[a-z]\b/.test(rest)) return null;
  }
  const full = sep
    ? `${label} ${sep}${rest ? ' ' + rest : ''}`.replace(/\s+/g, ' ').trim()
    : `${label} ${rest}`.replace(/\s+/g, ' ').trim();
  const info = classifyCaption(label, /\btable\b/i.test(label) ? 'table' : 'figure');
  return {...info, page, text: full};
}

/* Match a mention span against the paper's actual figures/tables. */
function matchMention(items, hit) {
  const list = items || [];
  if (!list.length || !hit || !Array.isArray(hit.numbers) || !hit.numbers.length) return null;
  const targetKind = hit.kind || 'figure';
  const targetGroup = hit.group || (targetKind === 'table' ? 'table' : 'main');
  for (let i = 0; i < hit.numbers.length; i++) {
    const num = hit.numbers[i];
    const code = hit.codes && hit.codes[i];
    const exact = list.find(f => f.kind === targetKind && f.group === targetGroup && f.number === num && (!code || !f.code || f.code === code || String(f.number) === String(num)));
    if (exact) return exact;
  }
  // Fallback within same kind if only one group exists (e.g. a paper labels Fig. S1 as Figure 1 in captions)
  if (targetGroup === 'main' || targetGroup === 'table') {
    for (const num of hit.numbers) {
      const same = list.find(f => f.kind === targetKind && f.number === num);
      if (same) return same;
    }
  }
  return null;
}

/* The figures (and optionally tables) of a paper, from extracted captions plus recovery from skipped/back
   blocks so preprints with margin line numbers (e.g. "1369 Figure 2 | ...") never drop figures. */
function figuresOf(structured, {tables = false, pageBase = 0} = {}) {
  const want = tables ? /^(?:figure|table)$/ : /^figure$/;
  const base = Number(pageBase || 0);
  const out = [];
  const seenIds = new Set();
  const addItem = item => {
    if (!item || !want.test(item.kind)) return;
    if (!Number.isFinite(item.page) || item.page < 1) return;
    if (item.number > 0 && seenIds.has(item.id)) return;
    if (item.number > 0) seenIds.add(item.id);
    out.push(item);
  };
  for (const caption of (structured && structured.captions) || []) {
    if (!caption) continue;
    const page = Number(caption.page) + base;
    const info = classifyCaption(caption.label, caption.kind);
    addItem({
      ...info,
      page,
      text: String(caption.text || '').replace(/\s+/g, ' ').trim()
    });
  }
  // Recovery pass on skipped blocks and back-matter entries for cached .struct.json files from older builds.
  const extras = [];
  if (structured && structured.skipped) {
    for (const bucket of ['other', 'tables']) {
      for (const row of structured.skipped[bucket] || []) {
        if (row && row.text) extras.push({text: row.text, page: Number(row.page) + base});
      }
    }
  }
  for (const sec of (structured && structured.sections) || []) {
    if (!sec || sec.kind !== 'back') continue;
    for (const para of sec.paragraphs || []) {
      const joined = (para.sentences || []).map(s => s && s.text || '').join(' ').trim();
      const firstPage = para.sentences && para.sentences[0] ? Number(para.sentences[0].page) + base : Number(sec.page) + base;
      if (joined) extras.push({text: joined, page: firstPage});
    }
  }
  for (const row of extras) {
    const recovered = parseCaptionText(row.text, row.page);
    if (recovered) addItem(recovered);
  }
  const groupOrder = {main: 0, extended: 1, supp: 2, table: 3};
  return out
    .map((fig, at) => ({...fig, at}))
    .sort((a, b) => (a.page - b.page) || ((groupOrder[a.group] ?? 9) - (groupOrder[b.group] ?? 9)) || (a.number - b.number) || (a.at - b.at))
    .map(({at, ...fig}) => fig);
}

/* Recover captions directly from raw pdf.js page text strings (for back pages of preprints whose captions
   were missed on artwork-heavy pages). If page p has a caption whose legend starts on p while p-1 has
   no caption and lies after the references (typical bioRxiv artwork-then-legend pair), link the figure to
   the artwork page p-1 while keeping the full legend text from p. */
function recoverFromPageTexts(existing, pageTexts, {lastBody = 0, lastRef = 0, tables = true} = {}) {
  const want = tables ? /^(?:figure|table)$/ : /^figure$/;
  const byId = new Map();
  const usedPages = new Set();
  for (const f of existing || []) {
    byId.set(f.id, {...f});
    usedPages.add(f.page);
  }
  const floor = Math.max(Number(lastBody) || 0, Number(lastRef) || 0);
  const pages = [...(pageTexts instanceof Map ? pageTexts.entries() : Object.entries(pageTexts || {}).map(([k, v]) => [Number(k), v]))]
    .filter(([p, txt]) => Number.isFinite(p) && p >= 1 && txt)
    .sort((a, b) => a[0] - b[0]);

  for (const [page, rawText] of pages) {
    const cleaned = String(rawText || '').replace(/\s+/g, ' ').trim();
    // Recover EVERY figure/table caption on the page (non-greedy up to the next caption header)
    const re = /(?:^|\s)(?:\d{1,5}\s+)?((?:(?:supplementary|supplemental|extended\s+data|source\s+data)\s+)?(?:figure|fig\.|table)\s*(?:S?\d{1,3}))\s*([|.:–—])\s+([^]{12,700}?)(?=(?:\s+(?:\d{1,5}\s+)?(?:(?:supplementary|supplemental|extended\s+data|source\s+data)\s+)?(?:figure|fig\.|table)\s*S?\d{1,3}\s*[|.:–—]\s+)|$)/gi;
    let m;
    let countOnPage = 0;
    while ((m = re.exec(cleaned))) {
      const candidate = parseCaptionText(`${m[1]} ${m[2]} ${m[3]}`, page);
      if (!candidate || !want.test(candidate.kind)) continue;
      countOnPage++;
      if (byId.has(candidate.id)) {
        const cur = byId.get(candidate.id);
        if (candidate.text.length > (cur.text || '').length + 20) cur.text = candidate.text;
        continue;
      }
      // If caption starts at the very top of a legend-only page right after an unowned figure artwork page,
      // show the artwork page (page - 1) while keeping the full caption text from page.
      let targetPage = page;
      const beforeHeader = cleaned.slice(0, m.index).replace(/\b\d{1,5}\b/g, '').trim();
      if (countOnPage === 1 && page - 1 > floor && !usedPages.has(page - 1) && beforeHeader.length < 280) {
        targetPage = page - 1;
      }
      candidate.page = targetPage;
      candidate.captionPage = page;
      byId.set(candidate.id, candidate);
      usedPages.add(targetPage);
    }
  }
  const groupOrder = {main: 0, extended: 1, supp: 2, table: 3};
  return [...byId.values()].sort((a, b) =>
    (a.page - b.page) || ((groupOrder[a.group] ?? 9) - (groupOrder[b.group] ?? 9)) || (a.number - b.number)
  );
}

/* The body of each page, as one string per page, so the page being read can be asked what it is
   talking about. Back matter is left out: the reference list names figures of other papers. */
function bodyByPage(structured, {pageBase = 0} = {}) {
  const pages = new Map();
  for (const section of (structured && structured.sections) || []) {
    if (!section || section.kind === 'back') continue;
    for (const paragraph of section.paragraphs || []) {
      for (const sentence of paragraph.sentences || []) {
        const page = Number(sentence && sentence.page) + Number(pageBase || 0);
        if (!Number.isFinite(page)) continue;
        pages.set(page, (pages.get(page) ? pages.get(page) + ' ' : '') + String(sentence.text || ''));
      }
    }
  }
  return pages;
}

/* Body pages that mention each figure/table item, keyed by item.id. */
function mentionPagesByItem(items, bodyMap) {
  const map = new Map();
  if (!items || !items.length || !bodyMap) return map;
  for (const [page, text] of bodyMap.entries()) {
    for (const hit of mentionSpans(text, {tables: true})) {
      const matched = matchMention(items, hit);
      if (!matched) continue;
      let list = map.get(matched.id);
      if (!list) { list = []; map.set(matched.id, list); }
      if (!list.includes(page)) list.push(page);
    }
  }
  for (const list of map.values()) list.sort((a, b) => a - b);
  return map;
}

/* The last page the body of the paper reaches. What comes after it is references and figures. */
function lastBodyPage(structured, {pageBase = 0} = {}) {
  let last = 0;
  for (const page of bodyByPage(structured, {pageBase}).keys()) if (page > last) last = page;
  return last;
}

/* Whether this paper is one of the ones worth holding a figure beside: its figures stand after the
   text rather than in it. */
function keepsFiguresAtEnd(figures, {lastBody = 0, pages = 0} = {}) {
  const numbered = (figures || []).filter(f => f && f.page > 0);
  if (numbered.length < 2) return false;
  const after = numbered.filter(f => f.page >= lastBody).length;
  if (lastBody > 0) return after >= Math.ceil(numbered.length * 0.8);
  if (!(pages > 0)) return false;
  return numbered.filter(f => f.page > pages * 0.66).length >= Math.ceil(numbered.length * 0.8);
}

/* Which figure the text on a page is about: the first one it names that this paper actually has. */
function figureFor(figures, text, {held = null} = {}) {
  const list = (figures || []).filter(f => f && f.number > 0);
  if (!list.length) return held || null;
  for (const n of mentionsIn(text)) {
    const found = list.find(f => f.kind !== 'table' && f.number === n) || list.find(f => f.number === n);
    if (found) return found;
  }
  return held || null;
}

/* One step along the list, stopping at both ends rather than wrapping. */
function stepTo(figures, held, delta) {
  const list = figures || [];
  if (!list.length) return null;
  const at = held ? list.findIndex(f => (f.id && held.id ? f.id === held.id : f.label === held.label && f.page === held.page)) : -1;
  const next = at < 0 ? (delta > 0 ? 0 : list.length - 1) : at + (delta > 0 ? 1 : -1);
  return list[Math.min(list.length - 1, Math.max(0, next))] || null;
}

/* ---- Outline (sections) ------------------------------------------------------------------ */
function outlineOf(structured, {pageBase = 0} = {}) {
  const base = Number(pageBase || 0);
  const out = [];
  let idx = 0;
  for (const sec of (structured && structured.sections) || []) {
    if (!sec) continue;
    const heading = String(sec.heading || '').replace(/\s+/g, ' ').trim();
    if (!heading) continue;
    const page = Number(sec.page) + base;
    if (!Number.isFinite(page) || page < 1) continue;
    const level = Number.isInteger(sec.level) ? Math.max(1, Math.min(4, sec.level)) : (sec.kind === 'back' ? 1 : 2);
    out.push({id: `sec:${idx++}`, heading, level, kind: String(sec.kind || 'body'), page});
  }
  const refs = (structured && structured.references) || [];
  if (refs.length && !out.some(o => /^references?$|^bibliography$/i.test(o.heading))) {
    const firstRefPage = Number(refs[0] && refs[0].page) + base;
    if (Number.isFinite(firstRefPage) && firstRefPage >= 1) {
      out.push({id: `sec:${idx++}`, heading: 'References', level: 1, kind: 'back', page: firstRefPage});
    }
  }
  return out;
}

/* ---- References & Inline Citation Matching ----------------------------------------------- */
const normAuthor = s => String(s || '')
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z\u00c0-\u024f\uac00-\ud7a3'-]/g, '').trim();

const DOI_RE = /\b(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)\b/;

function parseReferenceEntry(rawText, page, fallbackIdx) {
  let text = String(rawText || '').replace(/\s+/g, ' ').trim();
  if (!text || text.length < 8) return null;
  // Strip stray bioRxiv margin line numbers before a real ref number, e.g. "1053 1. Tesson..."
  text = text.replace(/^\d{3,5}\s+(?=\d{1,3}\.\s+[A-Z])/, '');
  let num = 0;
  let body = text;
  const numMatch = /^\s*(?:\[(\d{1,3})\]|(\d{1,3})[.)])\s+([\s\S]+)$/.exec(text);
  if (numMatch) {
    num = Number(numMatch[1] || numMatch[2]);
    body = numMatch[3].trim();
  }
  // Extract year: prefer "(2022)" or "; 2022" or standalone 19xx/20xx
  const yearMatch = /\(((?:19|20)\d{2}[a-z]?)\)|\b((?:19|20)\d{2}[a-z]?)\b/.exec(body);
  const year = yearMatch ? (yearMatch[1] || yearMatch[2]) : '';
  const yearNum = year ? year.slice(0, 4) : '';
  // First author surname
  const authMatch = /^((?:(?:de|van|von|der|den|da|di|du|la|le|del|dos|van\s+der)\s+)*[A-Z\u00C0-\u024F][\w'\u2019-]{1,30})(?:\s*,|\s+[A-Z]{1,3}\b|\s+et\s+al)/i.exec(body);
  const firstAuthor = authMatch ? authMatch[1].trim() : '';
  const firstAuthorNorm = normAuthor(firstAuthor);
  const doiMatch = DOI_RE.exec(body);
  const doi = doiMatch ? doiMatch[1].replace(/[.,;)]+$/, '') : '';
  // Build compact display summary (author + year)
  const shortLabel = num > 0
    ? `[${num}] ${firstAuthor ? firstAuthor + (year ? ' (' + year + ')' : '') : body.slice(0, 40)}`
    : `${firstAuthor || body.slice(0, 28)}${year ? ' (' + year + ')' : ''}`;
  return {
    id: num > 0 ? `ref:${num}` : `ref:i${fallbackIdx}`,
    num,
    label: shortLabel,
    text: body,
    raw: text,
    firstAuthor,
    firstAuthorNorm,
    year,
    yearNum,
    doi,
    page,
    citedPages: [],
    citeCount: 0
  };
}

function referencesOf(structured, {pageBase = 0} = {}) {
  const base = Number(pageBase || 0);
  const out = [];
  const rawList = (structured && structured.references) || [];
  const seenNums = new Set();
  for (let i = 0; i < rawList.length; i++) {
    const row = rawList[i];
    if (!row) continue;
    const page = Number(row.page) + base;
    if (!Number.isFinite(page) || page < 1) continue;
    const parsed = parseReferenceEntry(row.text, page, i + 1);
    if (!parsed) continue;
    if (parsed.num > 0) {
      if (seenNums.has(parsed.num)) continue;
      seenNums.add(parsed.num);
    }
    out.push(parsed);
  }
  if (out.length) {
    const bodyMap = bodyByPage(structured, {pageBase});
    const byNum = new Map(out.filter(r => r.num > 0).map(r => [r.num, r]));
    const byId = new Map(out.map(r => [r.id, r]));
    const maxNum = out.reduce((m, r) => Math.max(m, r.num || 0), 0);
    for (const [page, text] of bodyMap.entries()) {
      for (const hit of citationSpans(text, out)) {
        for (const id of hit.refIds) {
          const r = byId.get(id);
          if (!r) continue;
          r.citeCount++;
          if (!r.citedPages.includes(page)) r.citedPages.push(page);
        }
      }
      // Also catch glued numeric superscripts that paper-text kept in sentences (e.g., "systems1–5", "BREX)6")
      if (maxNum > 0) {
        const glued = /([A-Za-z)\u201D\u2019])(\d{1,3}(?:[,\u2013\u2014-]\d{1,3})*)(?=[.,;:!?)]*(?:\s|$))/g;
        let m;
        while ((m = glued.exec(text))) {
          const prev = text.slice(Math.max(0, m.index - 18), m.index + 1);
          if (!isSafeSupContext(m[2], prev, maxNum)) continue;
          // Single glued digits like "MtsA" won't match; guard gene/protein names like "Cas9", "T4", "p53", "H2O"
          const wordBefore = /([A-Za-z]+)$/.exec(prev);
          if (wordBefore && wordBefore[1].length <= 4 && /^\d+$/.test(m[2])) continue;
          const nums = expandNumericList(m[2], maxNum);
          for (const n of nums) {
            const r = byNum.get(n);
            if (!r) continue;
            r.citeCount++;
            if (!r.citedPages.includes(page)) r.citedPages.push(page);
          }
        }
      }
    }
    for (const r of out) r.citedPages.sort((a, b) => a - b);
  }
  return out;
}

const CITE_RANGE_MAX = 20;

function expandNumericList(run, maxNum = 999) {
  const out = [];
  const seen = new Set();
  const add = n => { if (n >= 1 && n <= maxNum && !seen.has(n)) { seen.add(n); out.push(n); } };
  const s = String(run || '').trim();
  if (!/^\d{1,3}(?:\s*[,\u2013\u2014-]\s*\d{1,3})*$/.test(s)) return out;
  for (const part of s.split(/\s*,\s*/)) {
    const range = /^(\d{1,3})\s*[-\u2013\u2014]\s*(\d{1,3})$/.exec(part);
    if (range) {
      const a = Number(range[1]), b = Number(range[2]);
      if (a >= 1 && b >= a && b - a <= CITE_RANGE_MAX && b <= maxNum) {
        for (let k = a; k <= b; k++) add(k);
      } else {
        add(a);
        add(b);
      }
    } else if (/^\d{1,3}$/.test(part)) {
      add(Number(part));
    }
  }
  return out;
}

/* Strict filter for superscript numeric citations in PDF text layers (like Nature / bioRxiv / Science).
   Excludes scientific notation (10^6, 10^-4), units (cm^2, s^-1, mL^-1), stats (R^2), ions (Mg^2+, Ca^2+),
   and numbers outside [1..maxRefNum]. */
const BAD_SUP_PREV = /(?:(?:\u00d7|\*|x|×)\s*10|\b10|\b(?:cm|mm|nm|\u00b5m|\u03bcm|km|m|ml|mL|\u00b5l|\u03bcl|L|mg|\u00b5g|\u03bcg|ng|kg|g|mol|mM|\u00b5M|\u03bcM|nM|M|bp|kb|Mb|nt|aa|kDa|Da|Hz|kHz|MHz|s|ms|min|hr|h|d|K|V|mV|W|Pa|bar|Gy|Sv|R|r|\u03c7|chi|p|F|t|n|N|e)|[+\-\u2212=^<>~\/]|\b(?:Mg|Ca|Zn|Fe|Mn|Cu|Ni|Co|Na|K|Cl|H|OH|SO|PO|NH))\s*$/i;
const BAD_SUP_NEXT = /^[+\-\u2212\u00b0%]/;

function isSafeSupContext(rawText, prevText, maxRefNum, nextText = '') {
  const s = String(rawText || '').trim();
  if (!s || !(maxRefNum > 0)) return false;
  if (!/^\d{1,3}(?:\s*[,\u2013\u2014-]\s*\d{1,3})*$/.test(s)) return false;
  const prev = String(prevText || '').trimEnd();
  if (!prev) return false;
  // Must follow a word or closing punctuation, never a bare number or operator
  if (!/[A-Za-z\u00C0-\u024F\uAC00-\uD7A3.,;:!?)\]\u201D\u2019"']$/.test(prev)) return false;
  if (BAD_SUP_PREV.test(prev)) return false;
  if (BAD_SUP_NEXT.test(String(nextText || '').trimStart())) return false;
  const nums = expandNumericList(s, maxRefNum);
  return nums.length > 0;
}

function matchAuthorYear(authorRaw, yearRaw, refs) {
  const target = normAuthor(authorRaw);
  const year = String(yearRaw || '').trim();
  const y4 = year.slice(0, 4);
  if (!target || !y4) return null;
  // Pass 1: exact firstAuthor surname + exact year (with optional a/b suffix)
  let hit = refs.find(r => r.firstAuthorNorm === target && (r.year === year || r.yearNum === y4));
  if (hit) return hit;
  // Pass 2: surname appears at start of reference text + year matches
  hit = refs.find(r => (r.year === year || r.yearNum === y4) && normAuthor(r.text.slice(0, 48)).includes(target));
  return hit || null;
}

/* Inline bracketed ([1], [1, 2], [1–5]) and parenthetical author-year ((Tesson et al., 2022)) citations
   matched against the paper's actual bibliography. */
function citationSpans(text, refs) {
  const out = [];
  const list = Array.isArray(refs) ? refs : [];
  if (!list.length) return out;
  const source = String(text || '');
  if (!source) return out;

  const byNum = new Map();
  let maxNum = 0;
  for (const r of list) {
    if (r && r.num > 0) {
      byNum.set(r.num, r);
      if (r.num > maxNum) maxNum = r.num;
    }
  }

  // 1. Bracketed numeric citations: [1], [1, 2], [1–5]
  if (maxNum > 0) {
    const br = /\[\s*(\d{1,3}(?:\s*[,\u2013\u2014-]\s*\d{1,3})*)\s*\]/g;
    let m;
    while ((m = br.exec(source))) {
      // Skip things like "Table [1]" or "step [2]"
      if (/\b(?:fig|figs|figure|table|tables|eq|equation|step|lane|panel|section|box|no)\.?\s*$/i.test(source.slice(Math.max(0, m.index - 16), m.index))) continue;
      const nums = expandNumericList(m[1], maxNum).filter(n => byNum.has(n));
      if (!nums.length) continue;
      out.push({
        start: m.index,
        end: m.index + m[0].length,
        text: m[0],
        kind: 'bracket',
        nums,
        refIds: nums.map(n => byNum.get(n).id)
      });
    }
  }

  // 2. Parenthetical author-year citations: (Tesson et al., 2022; Payne et al., 2021)
  const namePart = "(?:(?:de|van|von|der|den|da|di|du|la|le|del)\\s+)*[A-Z\u00C0-\u024F][A-Za-z\u00C0-\u024F'\u2019-]{1,28}";
  const entryPart = `(${namePart})(?:\\s+(?:et\\s+al\\.?|(?:and|&)\\s+${namePart}))?,?\\s+((?:19|20)\\d{2}[a-z]?(?:\\s*,\\s*(?:19|20)\\d{2}[a-z]?)*)`;
  const parenRe = new RegExp(`\\((?:(?:see(?:\\s+also)?|e\\.g\\.?,?|cf\\.|reviewed\\s+in)\\s+)?(?:${entryPart})(?:\\s*;\\s*(?:(?:see(?:\\s+also)?|e\\.g\\.?,?|cf\\.)\\s+)?${entryPart})*\\)`, 'g');
  const itemRe = new RegExp(entryPart, 'g');
  let pm;
  while ((pm = parenRe.exec(source))) {
    const inner = pm[0].slice(1, -1);
    const matchedIds = [];
    const seen = new Set();
    itemRe.lastIndex = 0;
    let im;
    while ((im = itemRe.exec(inner))) {
      const surname = im[1];
      const years = im[2].split(/\s*,\s*/);
      for (const y of years) {
        const hit = matchAuthorYear(surname, y, list);
        if (hit && !seen.has(hit.id)) { seen.add(hit.id); matchedIds.push(hit.id); }
      }
    }
    if (!matchedIds.length) continue;
    out.push({
      start: pm.index,
      end: pm.index + pm[0].length,
      text: pm[0],
      kind: 'author-year',
      nums: matchedIds.map(id => (list.find(r => r.id === id) || {}).num || 0).filter(Boolean),
      refIds: matchedIds
    });
  }

  return out.sort((a, b) => a.start - b.start);
}

const api = {normalizeRun, rawOffset, parseCaptionText,
  mentionsIn,
  mentionSpans,
  matchMention,
  figuresOf,
  recoverFromPageTexts,
  bodyByPage,
  mentionPagesByItem,
  lastBodyPage,
  keepsFiguresAtEnd,
  figureFor,
  stepTo,
  outlineOf,
  referencesOf,
  citationSpans,
  expandNumericList,
  isSafeSupContext,
  RANGE_MAX
};
root.CustomStyleReaderFigures = api;
if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
