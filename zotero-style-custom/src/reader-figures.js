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
function repairLigatures(raw) {
  const source = String(raw == null ? '' : raw);
  if (!source) return '';
  let out = '';
  let changed = false;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    const rep = expandLigature(ch, i > 0 ? source[i - 1] : '', i + 1 < source.length ? source[i + 1] : '');
    if (rep !== null) { out += rep; changed = true; }
    else out += ch;
  }
  return changed ? out : source;
}

/* ---- Geometry-aware PDF page text assembly, caption sanitizer & multi-page continuation ----
   Pure, zero-DOM, no regex lookbehind (compatible with Gecko and Safari/iOS < 16.4). */
const CAP_LIG = /^(?:ff[il]?|fi|fl|[\uFB00-\uFB06\u01AF\u01B1\u01B2])$/;
const CAP_BANNER = /(?:bio|med)Rxiv|CC[- ]BY|doi(?:\.org|:)|peer review|copyright holder|this version posted|arXiv:\d/i;
const CAP_TAIL = /^(?:fic(?!tion|us\b)|fie[ds]\b|fiers?\b|fiab|flict|flect|floxac|flamma[st])/;
const CAP_STEM = /^(?:un|re|mis|pre|non)?(?:re|de|con|pro|pre|un|bene|ful|[ae]f|[ds][iu]f|bio|micro|nano|neuro|myo|auto|immuno)$/i;
const CAP_IN = /^(?:fluen|flux|flam|flat[ei]|flores|filtrat|finit)/;
const CAP_WORD = /^(?:the|and|of|to|in|is|was|by|for|from|with|per|a|an|at|are|as|on|or)$/;
const CAP_UNIT = /^\s*(?:[\u00B0%\u00D7\u00B5\u03BC\u03A9]|(?:[kM]?bp?|nt|aa|mer|k?Da|[ncm]?m|[mnk]?[gLlM]|rpm|min|h|hr|s|ms|K|V|Hz|fold|x)\b)/;
const CAP_CUE = /\b(?:with|from|than|about|over|under|nearly|total|approximately|strain|isolate|clone|residue|position|sample|patient|compound|mutant|phage|plasmid|genome|number|line|site|grant)s?\s+$/i;
const CAP_PLURAL = /(?:s|ae|ia|ei|oci|axa|men|mice|people|children|phage|data)(?= |$)/;
const CAP_BOILER = /a?CC[- ]BY(?:[- ]N[CD])*(?: \d\.\d)?(?: International)?(?: licen[cs]e)?|(?:bio|med)Rxiv preprint(?: doi:?)?|perpetuity|It is made available under an?\b|(?:preprint )?\(which was not certified by peer review\)|is the author\/funder|who has granted (?:bio|med)Rxiv a licen[cs]e to display the preprint in|The copyright holder for this(?: preprint)?|this version posted \w+ \d{1,2}, \d{4}|All rights reserved|No reuse allowed without permission|(?:doi: ?)?https?:\/\/doi\.org\/10\.(?:1101|64898)\/\S+|arXiv:\d{4}\.\d{4,5}(?:v\d+)?(?: \[[\w.-]+\])?(?: \d{1,2} \w{3} \d{4})?/gi;
const CAP_SURE = /peer review|has granted|copyright holder|version posted|made available under|No reuse|arXiv:\S+ \[/i;
const CAP_DONE = /[.!?)\]]["'\u201D\u2019]?$/;
const CAP_DANGLE = /(?:[,;:(\u2013-]|\b(?:a|an|the|of|in|on|at|by|to|for|from|with|and|or|as|is|are|was|were|that|which|than|between|\w+ing))$/i;
const CAP_HEAD = /^(?:(?:Extended Data|Supplementa(?:ry|l)|SUPPLEMENTARY)\s+)?(?:Fig(?:ure|\.)?|FIG(?:URE|\.)?|Table|TABLE|Scheme|Box|Movie|Video)\s*S?\d+[A-Za-z]?\s*(?:[|.:]|$|\s[A-Z(])/;
const CAP_SECTION = /^(?:\d+\.?\s+)?(?:abstract|introduction|results(?: and discussion)?|discussion|conclusions?|(?:materials? and )?methods|references|bibliography|acknowledge?ments?|author contributions?|(?:data|code)(?: and code)? availability|competing interests|declaration of interests|funding|supplement\w+(?: \w+)?)\s*:?$/i;

function capJoin(items) {
  let out = '', prev = null;
  for (const it of items) {
    if (prev && !/\s$/.test(out) && !/^\s/.test(it.s)) {
      const slack = CAP_LIG.test(prev.s.trim()) || CAP_LIG.test(it.s.trim()) ? 0.18 : 0.12;
      if (it.x - prev.x - prev.w > slack * Math.max(prev.fs, it.fs)) out += ' ';
    }
    out += it.s;
    prev = it;
  }
  return out.replace(/\s+/g, ' ').trim();
}

function capOrder(lines, x0, x1) {
  const cut = (l, g) => {
    const L = l.items.filter(i => i.x < g), R = l.items.filter(i => i.x >= g);
    const end = Math.max(0, ...L.map(i => i.x + i.w));
    if (end > g) return null;
    if (L.length && R.length && R[0].x - end < 0.9 * Math.min(R[0].fs, L[L.length - 1].fs)) return null;
    return [L, R];
  };
  let gutter = 0, best = 3;
  for (let g = x0 + 0.3 * (x1 - x0); g <= x0 + 0.7 * (x1 - x0); g += 3) {
    const n = lines.filter(l => { const c = cut(l, g); return c && c[0].length && c[1].length; }).length;
    if (n > best) { best = n; gutter = g; }
  }
  if (!gutter) return lines;
  const out = [];
  let sides = [[], []];
  const flush = () => {
    out.push(...capOrder(sides[0], x0, gutter), ...capOrder(sides[1], gutter, x1));
    sides = [[], []];
  };
  for (const l of lines) {
    const c = cut(l, gutter);
    if (!c) { flush(); out.push(l); continue; }
    c.forEach((items, k) => {
      if (!items.length) return;
      const big = items.reduce((p, q) => (q.fs > p.fs ? q : p));
      sides[k].push({items, y: big.y, fs: big.fs});
    });
  }
  flush();
  return out;
}

function assemblePdfPageText(items, {pageWidth: W = 612, pageHeight: H = 792} = {}) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return '';
  let its = [];
  for (const it of list) {
    const s = String(it && it.str || '');
    const t = it && it.transform;
    if (!s.trim()) continue;
    if (!t || t.length < 6) continue;
    const [a, b, c, d, x, y] = t;
    if (!Number.isFinite(x + y)) continue;
    its.push({
      s, x, y, w: Number.isFinite(it.width) ? it.width : 0,
      fs: Math.hypot(c, d) || Number(it.height) || 10,
      rot: Math.abs(b) > Math.abs(a) ? Math.sign(b) : 0
    });
  }
  if (!its.length) {
    // Fallback for synthetic/coordinate-less items
    return list.map(it => String(it && it.str || '')).join(' ').replace(/\s+/g, ' ').trim();
  }
  const mass = r => its.reduce((n, i) => n + (i.rot === r ? i.s.length : 0), 0);
  const rot = [0, 1, -1].sort((p, q) => mass(q) - mass(p))[0];
  its = its.filter(i => i.rot === rot);
  if (rot) {
    for (const i of its) [i.x, i.y] = rot > 0 ? [i.y, W - i.x] : [H - i.y, i.x];
    [W, H] = [H, W];
  }
  its.sort((p, q) => q.y - p.y || p.x - q.x);
  let lines = [];
  for (const it of its) {
    const l = lines[lines.length - 1];
    const fits = l && l.y - it.y <= Math.min(7, 0.5 * Math.max(l.fs, it.fs))
      && !l.items.some(o => Math.abs(o.y - it.y) > 0.25 * it.fs && it.x < o.x + o.w - 1 && o.x < it.x + it.w - 1);
    if (!fits) { lines.push({items: [it], y: it.y, fs: it.fs}); continue; }
    l.items.push(it);
    if (it.fs > l.fs) { l.y = it.y; l.fs = it.fs; }
  }
  for (const l of lines) l.items.sort((p, q) => p.x - q.x);

  const hits = lines.filter(l => CAP_BANNER.test(capJoin(l.items))).map(l => l.y);
  const topHits = hits.filter(y => y > 0.9 * H);
  const footHits = hits.filter(y => y < 0.1 * H);
  const top = topHits.length ? Math.min(...topHits) : Infinity;
  const foot = footHits.length ? Math.max(...footHits) : -Infinity;
  lines = lines.filter(l => l.y < top - 2 && l.y > foot + 2
    && !((l.y < 0.08 * H || l.y > 0.92 * H) && /^(?:page )?\d{1,4}$/i.test(capJoin(l.items))));

  const num = lines.filter(l => l.items.length && /^\s*\d{1,5}\s*$/.test(l.items[0].s) && l.items[0].x < 0.14 * W);
  const bodyStarts = lines.map(l => (num.includes(l) ? l.items.slice(1) : l.items))
    .filter(r => r.length && capJoin(r).length > 25).map(r => r[0].x);
  const left = bodyStarts.length ? Math.min(...bodyStarts) : Infinity;
  const follows = (p, q) => p && q && Number(q.items[0].s) - Number(p.items[0].s) > 0 && Number(q.items[0].s) - Number(p.items[0].s) <= 5;
  const run = num.filter((l, i) => follows(num[i - 1], l) || follows(l, num[i + 1]));
  for (const l of num) {
    const n = l.items[0];
    if ((left < W && n.x + n.w < left - 0.4 * n.fs) || (run.length > 2 && run.includes(l))) l.items.shift();
  }
  lines = capOrder(lines.filter(l => l.items.length), 0, W);

  const dy = i => (lines[i] && lines[i - 1] && lines[i - 1].y > lines[i].y ? lines[i - 1].y - lines[i].y : Infinity);
  const text = lines.map((l, i) => {
    const gap = i && dy(i) < Infinity && dy(i) > 1.4 * Math.min(dy(i - 1), dy(i + 1)) ? '\n\n' : i ? '\n' : '';
    return gap + capJoin(l.items);
  }).join('');
  const words = new Set(text.toLowerCase().match(/\p{L}+/gu) || []);
  return text.replace(/\u00AD\n*/g, '').replace(/(\p{L}+)[-\u2010]\n(\p{Ll}+)/gu,
    (m, p, q) => p + (words.has((p + q).toLowerCase()) ? '' : '-') + q);
}

function capLigature(m, pre, left = '', lig, right = '') {
  const whole = CAP_WORD.test(right) && !(lig === 'fl' && /^a(?:t|re)$/.test(right));
  const word = lig + (whole ? '' : right);
  const glue = left && (lig[1] === 'f' || CAP_TAIL.test(word) || CAP_STEM.test(left)
    || (/^in$/i.test(left) && CAP_IN.test(word)));
  if (!glue && word === lig) return m;
  return pre + left + (left && !glue ? ' ' : '') + word + (whole ? ' ' + right : '');
}

function capNumbers(s) {
  const hits = [];
  for (const m of s.matchAll(/(^|\s)(\d{3,5})(?=\s|$)/g)) {
    const at = m.index + m[1].length, end = at + m[2].length, n = +m[2];
    const before = s.slice(Math.max(0, at - 30), at), after = s.slice(end, end + 60);
    if ((n > 1899 && n < 2101) || /[=<>≤≥~≈±×\/\u2013-]\s*$/.test(before) || CAP_CUE.test(before) || CAP_UNIT.test(after)) continue;
    const w = /^\s+(\p{Ll}[\p{L}-]{4,}(?: \p{L}[\p{L}-]*){0,2})/u.exec(after);
    hits.push({at, end, n, lone: /\p{Ll}{4,}\s+$/u.test(before) && w && !CAP_PLURAL.test(w[1])});
  }
  const paired = h => hits.some(o => {
    const gap = (o.at - h.at) * (o.n - h.n);
    return Math.abs(o.n - h.n) === 1 && gap > 30 && gap < 260;
  });
  for (const h of hits.slice().reverse()) {
    if (h.lone || paired(h)) s = s.slice(0, h.at) + s.slice(h.end).trimStart();
  }
  return s;
}

function capBoilerplate(s) {
  const runs = [];
  for (const m of s.matchAll(CAP_BOILER)) {
    const last = runs[runs.length - 1], end = m.index + m[0].length, sure = CAP_SURE.test(m[0]);
    if (last && m.index - last.end <= 40) { last.end = end; last.sure = last.sure || sure; }
    else runs.push({at: m.index, end, sure});
  }
  for (const r of runs.reverse()) {
    if (!r.sure) continue;
    const head = s.slice(0, r.at).replace(/(?: [.;,:])* ?$/, '');
    const tail = s.slice(r.end).replace(/^[\s.;:,]*(?:https?:\/\/\S*|doi:?\s*)*[\s.;:,]*/i, '');
    s = tail ? head + ' ' + tail : head;
  }
  return s;
}

function cleanRecoveredCaption(raw, repairLigaturesFn, {geometry = false} = {}) {
  let s = String(raw || '').replace(/[\uFB00-\uFB06]/g, c => c.normalize('NFKC'))
    .replace(/[\u00AD\u200B]/g, '').replace(/\s+/g, ' ')
    .replace(/(\p{L})\u01AF(?=\p{Ll})|(\p{Ll})\u01AF/gu, '$1$2ff')
    .replace(/ \u01AF(?= )/g, ' ff')
    .replace(/ \u01B1(?= )/g, ' fi')
    .replace(/ \u01B2(?= )/g, ' fl');
  const repair = typeof repairLigaturesFn === 'function' ? repairLigaturesFn : repairLigatures;
  s = String(repair(s));
  s = s.replace(/(^|[^\p{L}\d])(?:(\p{L}+) )?(ff[il]?|fi|fl)(?: ([a-z]+))?(?!\p{L})/gu, capLigature);
  if (!geometry) s = capNumbers(s);
  return capBoilerplate(s).replace(/ ([,;)\]])/g, '$1').replace(/ \.(?=\s|$)/g, '.').replace(/\s+/g, ' ').trim();
}

function continueCaption(caption, pageTexts, p, {cap = 2200} = {}) {
  const base = String(caption || '').trim();
  const getPage = k => (pageTexts instanceof Map ? pageTexts.get(k) : pageTexts && pageTexts[k]) || '';
  const bare = t => String(t || '').replace(/\s+/g, '');
  const head = k => String(getPage(k)).split('\n')[0].replace(/\d+/g, '#').trim();
  const page = bare(getPage(p)), tail = bare(base).slice(-40), at = page.lastIndexOf(tail);
  const lines = String(getPage(p + 1)).split('\n').map(l => l.trim());
  if (!base || base.length >= cap || !tail || at < 0 || page.length - at - tail.length > 3) return base;
  if ([p - 1, p, p + 2, p + 3].some(k => head(k) && head(k) === head(p + 1))) lines.shift();
  while (lines.length && (!lines[0] || /^Fig\S*\s+S?\d+\W*cont/i.test(lines[0]))) lines.shift();

  const lead = lines[0] || '';
  const label = (base.match(/\([A-Za-z]\)/g) || []).pop();
  const open = (base.match(/\(/g) || []).length > (base.match(/\)/g) || []).length
    || CAP_DANGLE.test(base)
    || (label && lead.startsWith('(' + String.fromCharCode(label.charCodeAt(1) + 1) + ')'))
    || (!CAP_DONE.test(base) && /^[\p{Ll}\d(]/u.test(lead));
  const prose = (lead.match(/\p{L}{2,}/gu) || []).length > 3 || /^[\p{Ll}(].*[.)]$/u.test(lead);
  if (!open || !prose) return base;

  let add = '';
  for (const line of lines) {
    if (CAP_HEAD.test(line) || CAP_SECTION.test(line) || CAP_SURE.test(line)) break;
    if (!line) { if (CAP_DONE.test(add)) break; continue; }
    add += (add && !/\p{L}[-\u2010]$/u.test(add) ? ' ' : '') + line;
    if (base.length + add.length >= cap) break;
  }
  const room = cap - base.length - 1;
  if (add.length > room) {
    add = add.slice(0, room);
    const stop = add.lastIndexOf('. ');
    add = add.slice(0, stop > 0 ? stop + 1 : Math.max(0, add.lastIndexOf(' ')));
  }
  return add ? base + (/\p{L}[-\u2010]$/u.test(base) ? '' : ' ') + add : base;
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
      text: cleanRecoveredCaption(caption.text || '', repairLigatures, {geometry: false})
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
function recoverFromPageTexts(existing, pageTexts, {lastBody = 0, lastRef = 0, tables = true, geometry = false} = {}) {
  const want = tables ? /^(?:figure|table)$/ : /^figure$/;
  const byId = new Map();
  const usedPages = new Set();
  for (const f of existing || []) {
    byId.set(f.id, {...f, text: cleanRecoveredCaption(f.text || '', repairLigatures, {geometry: false})});
    usedPages.add(f.page);
  }
  const floor = Math.max(Number(lastBody) || 0, Number(lastRef) || 0);
  const pages = [...(pageTexts instanceof Map ? pageTexts.entries() : Object.entries(pageTexts || {}).map(([k, v]) => [Number(k), v]))]
    .filter(([p, txt]) => Number.isFinite(p) && p >= 1 && txt)
    .sort((a, b) => a[0] - b[0]);
  const linedMap = new Map(pages);

  for (const [page, rawText] of pages) {
    const cleaned = String(rawText || '').replace(/\s+/g, ' ').trim();
    // Recover EVERY figure/table caption on the page (non-greedy up to the next caption header)
    const re = /(?:^|\s)(?:\d{1,5}\s+)?((?:(?:supplementary|supplemental|extended\s+data|source\s+data)\s+)?(?:figure|fig\.|table)\s*(?:S?\d{1,3}))\s*([|.:–—])\s+([^]{12,2200}?)(?=(?:\s+(?:\d{1,5}\s+)?(?:(?:supplementary|supplemental|extended\s+data|source\s+data)\s+)?(?:figure|fig\.|table)\s*S?\d{1,3}\s*[|.:–—]\s+)|$)/gi;
    let m;
    let countOnPage = 0;
    while ((m = re.exec(cleaned))) {
      const stitched = continueCaption(`${m[1]} ${m[2]} ${m[3]}`, linedMap, page, {cap: 2200});
      const sanitized = cleanRecoveredCaption(stitched, repairLigatures, {geometry});
      const candidate = parseCaptionText(sanitized, page);
      if (!candidate || !want.test(candidate.kind)) continue;
      countOnPage++;
      if (byId.has(candidate.id)) {
        const cur = byId.get(candidate.id);
        if (candidate.text.length > (cur.text || '').length + 12 || (geometry && candidate.text.length >= (cur.text || '').length - 12 && candidate.text !== cur.text)) {
          cur.text = candidate.text;
        }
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
    const heading = cleanOutlineHeading(sec.heading);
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

/* ---- Zero-False-Positive Legend Title & Panel Label Parser ----------------------------------
   Splits a figure/table legend into lossless runs: Array<{kind: 'title' | 'panel' | 'text', text}>.
   Invariant: runs.map(r => r.text).join('') === String(text || '').
   No regex lookbehind (compatible with Gecko and Safari/iOS < 16.4). */
const CAP_RUN_PREFIX_RE = /^\s*(?:(?:(?:Extended\s+Data|Supplementa(?:ry|l)|Suppl\.?|Source\s+Data|Supporting)\s+)?(?:Fig(?:ure|\.)?|Table|Scheme|Box|Chart|Plate)\s*\.?\s*(?:(?:EV|[A-Z])?\d{1,3}(?:[.-]\d{1,2})?[A-Za-z]?|[IVX]{1,5})(?:\s*[\u2013\u2014-]\s*(?:figure\s+supplement|source\s+data|video)\s+\d{1,3})?|[<\[\u3008]?(?:\uadf8\ub9bc|\ud45c)\s*S?\d{1,3}[A-Za-z]?[>\]\u3009]?)(?:\s*([|:\u2013\u2014.])(?:\s+|$)|\s+)/i;
const CAP_NEVER_END_ABBREV = /^(?:[Ff]igs?|[Tt]ab|[Ee]qs?|[Rr]efs?|[Nn]os?|[Vv]ols?|Ch|Sect?|App|[Ss]uppl|[Ee]xt|vs|cf|ca|approx|Dr|Prof|Mrs?|Ms|St|Mt|e\.g|i\.e|viz|cv|str|i\.[cdmnpv]|s\.c|p\.o)$/;
const CAP_SOFT_END_ABBREV = /^(?:al|etc|sp|spp|subsp|ssp|var|ser|gen|nov|resp|inc|ltd|corp|s\.d|s\.e\.m|s\.e|n\.s|a\.u|r\.m\.s\.d|u\.s|u\.k)$/i;
const CAP_BOUNDARY_ABBREV_RE = /(?:^|[\s(\[])(?:e\.g|i\.e|vs|cf|ca|approx|[Ff]igs?|[Tt]ab|[Rr]efs?|[Ee]qs?|[Nn]os?|[Vv]ols?|Dr|Prof|Mrs?|Ms|St|Mt)\.$/;
const CAP_BIO_LOWER_LEAD = /^(?:[a-z]{1,4}[A-Z]|p\d{2}|[np]\s*[=<>])/;
const CAP_NATURE_PANEL_LEAD = /^(?:a\s*(?:[\u2013-]\s*[b-i]|(?:,\s*[b-i])+(?:\s*,?\s*(?:and|&)\s*[c-i])?|\s+(?:and|&)\s+b)?\s*[,):.]|\([aA](?:\s*(?:[\u2013,-]|and|to|&)\s*[b-iB-I])*\)|A\s*(?:[\u2013-]\s*[B-I]|(?:,\s*[B-I])+(?:\s*,?\s*(?:and|&)\s*[C-I])?|\s+(?:and|&)\s+B)?\s*[,):]|\(\uac00\))(?=\s)/;
const CAP_BODY_ONLY_CUE = /\b(?:n\s*=\s*\d|p\s*[<>=]\s*0?\.\d|error bars|data are|data represent|scale bars?|cells were|mice were|samples were|shown are|representative of|statistical significance|mean\s*(?:\u00b1|\+\/-))/i;
const CAP_TITLE_STATS_LEAD = /^(?:data|values|error bars|scale bars?)\s+(?:are|represent|show|indicate)\b/i;
const CAP_XREF_BEFORE_RE = /\b(?:in|of|from|see|to|and|or|vs\.?|versus|panel|panels|fig\.?|figs\.?|figure|figures|compare|comparing|between|shown|as|than|with|for|by|at|into|on|under|over|like|including)\s*$/i;
const CAP_AFTER_CONJ_RE = /^(?:and|or|&|to|through|thru|vs\.?|versus)\s+(?:\(?[A-Za-z]\)?(?:[,.)]|\s|$)|\d)/i;
const CAP_AFTER_ADVERB_VERB_RE = /^(?:however|therefore|thus|moreover|furthermore|nevertheless|meanwhile|instead|indeed|was|were|is|are|has|have|had|can|could|may|might|will|would|shall|should)\b/;
const CAP_BARE_B_NOUN_RE = /^(?:cell|cells|lymphocyte|lymphocytes|antigen|antigens|virus|viruses|chain|chains|subunit|subunits|site|sites|factor|factors|domain|domains|isoform|isoforms|type|group|class|phase|strain|buffer|lane|box|clade)\b/i;
const KO_PANELS = [0xac00,0xb098,0xb2e4,0xb77c,0xb9c8,0xbc14,0xc0ac,0xc544,0xc790,0xcc28,0xce74,0xd0c0,0xd30c,0xd558].map(c => String.fromCharCode(c)).join('');

function capPanelLetterIdx(ch, wantCase) {
  if (!ch || ch.length !== 1) return -1;
  if (wantCase === 'ko') return KO_PANELS.indexOf(ch);
  const code = ch.charCodeAt(0);
  if (wantCase === 'upper') return code >= 65 && code <= 90 ? code - 65 : -1;
  if (wantCase === 'lower') return code >= 97 && code <= 122 ? code - 97 : -1;
  return -1;
}

function parsePanelGroup(inner, wantCase, allowSub) {
  const s = String(inner || '').trim().replace(/\s+to\s+/gi, '\u2013');
  if (!s) return null;
  if (wantCase === 'ko') {
    const mKo = /^([\uac00-\ud7a3])(?:\s*[\u2013\u2014-]\s*([\uac00-\ud7a3]))?$/.exec(s);
    if (!mKo) return null;
    const a = capPanelLetterIdx(mKo[1], 'ko');
    if (a < 0) return null;
    if (!mKo[2]) return {letters: [a], startIdx: a, endIdx: a, multi: false, sub: false};
    const b = capPanelLetterIdx(mKo[2], 'ko');
    if (b <= a || b - a > 10) return null;
    const letters = [];
    for (let k = a; k <= b; k++) letters.push(k);
    return {letters, startIdx: a, endIdx: b, multi: true, sub: false};
  }
  const subM = /^([A-Za-z])(['\u2032\u2019]|[1-9])?$/.exec(s);
  if (subM) {
    const idx = capPanelLetterIdx(subM[1], wantCase);
    if (idx < 0) return null;
    if (subM[2] && !allowSub) return null;
    return {letters: [idx], startIdx: idx, endIdx: idx, multi: false, sub: !!subM[2]};
  }
  const parts = s.split(/(?:\s*,\s*(?:and|&)\s*|\s+(?:and|&)\s+|\s*,\s*)/i).filter(Boolean);
  if (!parts.length || parts.length > 8) return null;
  const letters = [];
  let prevEnd = -1;
  for (const part of parts) {
    const rm = /^([A-Za-z])(?:\s*[\u2013\u2014-]\s*([A-Za-z]))?$/.exec(part.trim());
    if (!rm) return null;
    const a = capPanelLetterIdx(rm[1], wantCase);
    if (a < 0 || a <= prevEnd) return null;
    if (rm[2]) {
      const b = capPanelLetterIdx(rm[2], wantCase);
      if (b <= a || b - a > 15) return null;
      for (let k = a; k <= b; k++) letters.push(k);
      prevEnd = b;
    } else {
      letters.push(a);
      prevEnd = a;
    }
  }
  if (letters.length < 2) return null;
  const startIdx = letters[0], endIdx = letters[letters.length - 1];
  if (endIdx - startIdx > 15 || letters.length > 15) return null;
  return {letters, startIdx, endIdx, multi: true, sub: false};
}

function isValidPanelBoundary(body, pos, family, chainedPrev) {
  if (pos === 0) return true;
  if (!/\s/.test(body[pos - 1])) return false;
  const rawBefore = body.slice(0, pos);
  const before = rawBefore.trimEnd();
  if (!before) return true;
  if (family.startsWith('paren') && /\n\s*$/.test(rawBefore) && !CAP_XREF_BEFORE_RE.test(before)) return true;
  if (CAP_BOUNDARY_ABBREV_RE.test(before)) return false;
  const last = before[before.length - 1];
  if (last === '.' || last === '!' || last === '?' || last === ';' || last === '\u2014' || last === '|' || last === '\n') return true;
  if ((last === '"' || last === "'" || last === '\u201D' || last === '\u2019') && before.length >= 2) {
    const p2 = before[before.length - 2];
    if (p2 === '.' || p2 === '!' || p2 === '?' || p2 === ';') return true;
  }
  if (last === ':' && /\b(?:lanes?|groups?|strains?|treatments?|conditions?|samples?|genotypes?|peaks?|bars?|key)\s*:$/i.test(before)) return false;
  if (last === ':' && !family.startsWith('bare') && family !== 'dotUpper' && family !== 'dotLower') return true;
  if (last === ')' && (family === 'parenUpper' || family === 'parenLower') && chainedPrev) {
    if (!/\((?:see|e\.g\.?|i\.e\.?|cf\.?|fig\.?|figs\.?|figure)\b[^()]*\)$/i.test(before)) return true;
  }
  // Inline comma/and-separated parenthesized items: "(a) XRD patterns, (b) Raman spectra, and (c) SEM images."
  if (chainedPrev && family.startsWith('paren') && /[^),\s]\s*(?:,|,?\s+(?:and|&))$/.test(before)) return true;
  return false;
}

function isValidPanelLookahead(body, end, family, group) {
  if (end >= body.length || !/\s/.test(body[end])) return false;
  const after = body.slice(end).trimStart();
  const minLen = family.startsWith('paren') ? 2 : 3;
  if (after.length < minLen || !/[A-Za-z\u00C0-\u024F\uAC00-\uD7A3\u0391-\u03C90-9]/.test(after)) return false;
  if (/^[=<>≤≥≈±+\-\u2212*/^÷×]/.test(after)) return false;
  if (CAP_AFTER_CONJ_RE.test(after)) return false;
  if (!family.startsWith('paren')) {
    // Reject statistical superscript footnotes ("a, P < 0.05; b, P < 0.01") and table letter keys
    if (/^(?:p\s*[<>=\u2264\u2265]|different (?:letters|superscripts)\b)/i.test(after)) return false;
    // Reject nucleotide / sequence keys ("A, C, G, T denote nucleotides", "a, b, c Means within a row")
    const keyM = group.multi && family.startsWith('comma') && /^([A-Za-z])\s+(?:denote|indicate|represent|are|were|means|values)\b/i.exec(after);
    if (keyM && (keyM[1] < 'a') === (family === 'commaUpper')) return false;
    // Reject adjacent same-case bare single-letter lists ("A, B, and C were...") while allowing "H&E" / "T and B cells" after lowercase a,
    const adj = /^(?!H\s*(?:&|and)\s*E\b)([A-Za-z])\s*(?:,|and\b|or\b|&)/.exec(after);
    if (adj && (adj[1] < 'a') === family.endsWith('Upper')) return false;
    if (CAP_AFTER_ADVERB_VERB_RE.test(after)) return false;
  }
  if (family === 'dotUpper') {
    if (/^[a-z]/.test(after) && !CAP_BIO_LOWER_LEAD.test(after)) return false;
    if (/^[A-Z]\.(?:\s|$)/.test(after)) return false;
  }
  if (family === 'bareLower') {
    if (!/^[A-Z\u00C0-\u024F\uAC00-\uD7A3\u0391-\u03C90-9]/.test(after)) return false;
    if (/^[a-z](?:\s|$|\.)/.test(after)) return false;
  }
  if (family === 'bareUpper') {
    if (!/^[A-Z\u00C0-\u024F\uAC00-\uD7A3\u0391-\u03C90-9]/.test(after)) return false;
    if (/^[A-Z](?:\s|$|\.)/.test(after)) return false;
    if (group.startIdx === 1 && !group.multi && CAP_BARE_B_NOUN_RE.test(after)) return false;
  }
  return true;
}

const PANEL_FAMILIES = [
  {name: 'parenUpper', wantCase: 'upper', allowSub: true, allowSingle: true, specBonus: 4,
    re: /\(([A-Z](?:['\u2032\u2019]|[1-9]|(?:\s*(?:,\s*(?:and|&)|[\u2013\u2014,-]|and|to|&)\s*[A-Z])+)?)\)[:.]?/g},
  {name: 'parenLower', wantCase: 'lower', allowSub: true, allowSingle: true, specBonus: 4,
    re: /\(([a-z](?:['\u2032\u2019]|[1-9]|(?:\s*(?:,\s*(?:and|&)|[\u2013\u2014,-]|and|to|&)\s*[a-z])+)?)\)[:.]?/g},
  {name: 'commaLower', wantCase: 'lower', allowSub: true, allowSingle: true, specBonus: 3,
    re: /([a-z](?:['\u2032\u2019]|(?:\s*(?:,\s*(?:and|&)|[\u2013\u2014,-]|and|to|&)\s*[a-z])+)?),/g},
  {name: 'commaUpper', wantCase: 'upper', allowSub: true, allowSingle: true, specBonus: 3,
    re: /([A-Z](?:['\u2032\u2019]|(?:\s*(?:,\s*(?:and|&)|[\u2013\u2014,-]|and|to|&)\s*[A-Z])+)?),/g},
  {name: 'rparenLower', wantCase: 'lower', allowSub: true, allowSingle: true, specBonus: 3,
    re: /([a-z](?:['\u2032\u2019]|(?:\s*(?:,\s*(?:and|&)|[\u2013\u2014,-]|and|to|&)\s*[a-z])+)?)\)/g},
  {name: 'rparenUpper', wantCase: 'upper', allowSub: true, allowSingle: true, specBonus: 3,
    re: /([A-Z](?:['\u2032\u2019]|(?:\s*(?:,\s*(?:and|&)|[\u2013\u2014,-]|and|to|&)\s*[A-Z])+)?)\)/g},
  {name: 'colonUpper', wantCase: 'upper', allowSub: true, allowSingle: true, specBonus: 3,
    re: /([A-Z](?:['\u2032\u2019]|(?:\s*(?:,\s*(?:and|&)|[\u2013\u2014,-]|and|to|&)\s*[A-Z])+)?):/g},
  {name: 'colonLower', wantCase: 'lower', allowSub: true, allowSingle: true, specBonus: 3,
    re: /([a-z](?:['\u2032\u2019]|(?:\s*(?:,\s*(?:and|&)|[\u2013\u2014,-]|and|to|&)\s*[a-z])+)?):/g},
  {name: 'dotUpper', wantCase: 'upper', allowSub: false, allowSingle: false, specBonus: 1,
    re: /([A-Z](?:\s*(?:,\s*(?:and|&)|[\u2013\u2014,-]|and|to|&)\s*[A-Z])*)\./g},
  {name: 'dotLower', wantCase: 'lower', allowSub: false, allowSingle: false, specBonus: 1,
    re: /([a-z](?:\s*(?:,\s*(?:and|&)|[\u2013\u2014,-]|and|to|&)\s*[a-z])*)\./g},
  {name: 'parenKo', wantCase: 'ko', allowSub: false, allowSingle: true, specBonus: 4,
    re: /\(([\uac00-\ud7a3](?:\s*[\u2013\u2014-]\s*[\uac00-\ud7a3])?)\)[:.]?/g},
  {name: 'bareLower', wantCase: 'lower', allowSub: false, allowSingle: false, specBonus: 0,
    re: /([a-z](?:\s*[\u2013\u2014,-]\s*[a-z])*)(?=\s)/g},
  {name: 'bareUpper', wantCase: 'upper', allowSub: false, allowSingle: false, specBonus: 0,
    re: /([A-Z](?:\s*[\u2013\u2014,-]\s*[A-Z])*)(?=\s)/g}
];

function extractFamilyChain(body, fam) {
  if (fam.wantCase === 'ko' && !/[\uAC00-\uD7A3]/.test(body)) return null;
  const cands = [];
  const re = new RegExp(fam.re.source, 'g');
  let m;
  while ((m = re.exec(body))) {
    const start = m.index, end = start + m[0].length;
    if (start > 0 && !/\s/.test(body[start - 1])) continue;
    const group = parsePanelGroup(m[1], fam.wantCase, fam.allowSub);
    if (!group) continue;
    if (!isValidPanelLookahead(body, end, fam.name, group)) continue;
    cands.push({start, end, group, text: m[0]});
  }
  if (!cands.length) return null;

  const isParen = fam.name.startsWith('paren');
  const minGap = isParen ? 3 : 6;
  let bestChain = null;
  let bestScore = -1;
  for (let i = 0; i < cands.length; i++) {
    const first = cands[i];
    if (first.group.startIdx !== 0) continue;
    if (!isValidPanelBoundary(body, first.start, fam.name, false)) continue;
    const chain = [first];
    const seen = new Set(first.group.letters);
    let curMax = first.group.endIdx;
    for (let j = i + 1; j < cands.length; j++) {
      const cand = cands[j];
      const prev = chain[chain.length - 1];
      if (cand.start - prev.end < minGap) continue;
      if (!isParen && !/[A-Za-z\u00C0-\u024F\uAC00-\uD7A3]{2,}/.test(body.slice(prev.end, cand.start))) continue;
      if (!isValidPanelBoundary(body, cand.start, fam.name, true)) continue;
      const g = cand.group;
      let lo = 0;
      while (seen.has(lo)) lo++;
      if ((g.startIdx === curMax + 1 || g.startIdx === lo) && !g.letters.some(k => seen.has(k))) {
        chain.push(cand);
        g.letters.forEach(k => seen.add(k));
        curMax = Math.max(curMax, g.endIdx);
      } else if (g.sub && g.startIdx === curMax) {
        chain.push(cand);
      } else if (g.startIdx === curMax + 2 && curMax >= 0 && !g.letters.some(k => seen.has(k))) {
        const hasNextAfter = cands.slice(j + 1).some(x => x.group.startIdx === g.endIdx + 1 && isValidPanelBoundary(body, x.start, fam.name, true));
        const skipLetter = fam.wantCase === 'ko'
          ? KO_PANELS[curMax + 1]
          : String.fromCharCode((fam.wantCase === 'upper' ? 65 : 97) + curMax + 1);
        const between = body.slice(prev.end, cand.start);
        const mentionedSkip = skipLetter && new RegExp(`(?:\\(${skipLetter}\\)|\\bpanel\\s+${skipLetter}\\b)`, 'i').test(between);
        if (hasNextAfter || mentionedSkip) {
          chain.push(cand);
          g.letters.forEach(k => seen.add(k));
          curMax = Math.max(curMax, g.endIdx);
        }
      }
    }

    const totalLetters = chain.reduce((n, c) => n + c.group.letters.length, 0);
    if (chain.length === 1) {
      if (!fam.allowSingle) continue;
      if (first.start !== 0 && !first.group.multi) continue;
      // Guard against abbreviation keys like "A, anterior; P, posterior." where a non-sequential sibling follows at a clause boundary
      if (cands.length > 1 && !first.group.multi && /^(?:comma|colon)/.test(fam.name) && /^\s*[a-z]/.test(body.slice(first.end))) {
        if (cands.some(c => c !== first && isValidPanelBoundary(body, c.start, fam.name, true))) continue;
      }
    }
    if (fam.name === 'bareUpper') {
      if (chain.length < 2) continue;
      if (chain.length === 2) {
        const afterA = body.slice(chain[0].end).trimStart();
        if (!/^[A-Z][a-z]{2,}/.test(afterA)) continue;
      }
    }
    const score = totalLetters * 20 + chain.length * 10 + (first.start === 0 ? 5 : 0) + fam.specBonus;
    if (score > bestScore) { bestScore = score; bestChain = {chain, score, family: fam.name}; }
  }
  return bestChain;
}

function findPanels(body) {
  if (!body || body.length < 4) return [];
  const lead = h => h.chain[0].start === 0;
  let best = null;
  for (const fam of PANEL_FAMILIES) {
    if (fam.name.startsWith('bare') && best) break;
    const hit = extractFamilyChain(body, fam);
    if (hit && (!best || (lead(hit) !== lead(best) ? lead(hit) : hit.score > best.score))) best = hit;
  }
  return best ? best.chain : [];
}

function findTitleSentenceEnd(text, startIdx) {
  let depth = 0;
  for (let i = startIdx; i < text.length; i++) {
    const ch = text[i];
    if (ch === '(' || ch === '[') { depth++; continue; }
    if ((ch === ')' || ch === ']') && depth > 0) { depth--; continue; }
    if (depth > 0) continue;
    if (ch !== '.' && ch !== '?' && ch !== '!') continue;
    let end = i + 1;
    while (end < text.length && /["'\u201D\u2019)\]]/.test(text[end])) end++;
    if (end < text.length && !/\s/.test(text[end])) continue;
    if (ch === '.') {
      const prevSlice = text.slice(startIdx, i);
      const nextSlice = text.slice(end).trimStart();
      const bareA = /^a(?:\s*[\u2013,-]\s*[b-i])*\s+[A-Z\d]/.test(nextSlice);
      const nextIsPanel = bareA || CAP_NATURE_PANEL_LEAD.test(nextSlice);
      const tokM = /([A-Za-z](?:\.[A-Za-z])+|[A-Za-z]+)$/.exec(prevSlice);
      const tok = tokM ? tokM[1] : '';
      if (tok) {
        if (CAP_NEVER_END_ABBREV.test(tok) && (!nextIsPanel || bareA)) continue;
        if (/^(?:spp?|s(?:ub)?sp|al)$/.test(tok) && /^(?:[A-Z]{1,4}[\s-]?\d|[(\[]\d|(?:19|20)\d\d)/.test(nextSlice)) continue;
        if (tok === 'S' && /^(?:Typhi|Paratyphi|Enteritidis|Newport|Dublin)/.test(nextSlice)) continue;
        if (CAP_SOFT_END_ABBREV.test(tok)) {
          if (nextSlice && /^[a-z]/.test(nextSlice) && !nextIsPanel && !CAP_BIO_LOWER_LEAD.test(nextSlice)) continue;
        }
        if (tok.length === 1) {
          if (nextSlice && /^[a-z]/.test(nextSlice) && !nextIsPanel && !CAP_BIO_LOWER_LEAD.test(nextSlice)) continue;
          if (/^[A-Z]\./.test(nextSlice)) continue;
          const beforeTok = prevSlice.slice(0, prevSlice.length - 1);
          if (/(?:^|[\s(\[])[A-Z]\.\s+$/.test(beforeTok) && /^[A-Z][a-z]/.test(nextSlice)) continue;
        }
      }
      if (nextSlice && /^[a-z]/.test(nextSlice) && !nextIsPanel && !CAP_BIO_LOWER_LEAD.test(nextSlice)) continue;
    }
    return end;
  }
  return text.length;
}

function parseCaptionRuns(rawText, opts) {
  const label = (opts && opts.label) || '';
  const text = String(rawText == null ? '' : rawText);
  if (!text) return [];
  const marks = [];

  const pref = CAP_RUN_PREFIX_RE.exec(text);
  // Reject prose sentences like "Figure 2 shows that uptake was saturable." (no sep + lowercase verb/word)
  if (pref && !pref[1]) {
    const afterPref = text.slice(pref[0].length);
    if (/^[a-z]{2,}\b/.test(afterPref) && !CAP_BIO_LOWER_LEAD.test(afterPref)) {
      return [{kind: 'text', text}];
    }
  }
  let bodyStart = 0;

  if (pref || label) {
    const head = pref ? pref[0] : '';
    const afterPrefix = head.length;
    const prefixCoreEnd = head.trimEnd().length;
    const rest = text.slice(afterPrefix);

    if (!rest.trim()) {
      if (prefixCoreEnd > 0) marks.push({start: 0, end: prefixCoreEnd, kind: 'title'});
      bodyStart = text.length;
    } else {
      const directPanels = findPanels(rest);
      if (directPanels.length && directPanels[0].start === 0) {
        if (prefixCoreEnd > 0) marks.push({start: 0, end: prefixCoreEnd, kind: 'title'});
        for (const p of directPanels) {
          marks.push({start: afterPrefix + p.start, end: afterPrefix + p.end, kind: 'panel'});
        }
        bodyStart = text.length;
      } else {
        let sentEnd = findTitleSentenceEnd(text, afterPrefix);

        const bareParen = /\(([Aa](?:\s*(?:,\s*(?:and|&)|[\u2013\u2014,-]|and|to|&)\s*[A-Ia-i])*|\uac00)\)(?=\s)/g;
        let pm;
        while ((pm = bareParen.exec(text.slice(afterPrefix, Math.min(text.length, afterPrefix + 240))))) {
          const pAbs = afterPrefix + pm.index;
          if (pAbs >= sentEnd) break;
          if (pAbs > afterPrefix && !/\s/.test(text[pAbs - 1])) continue;
          const beforeP = text.slice(afterPrefix, pAbs).trimEnd();
          if (!beforeP || CAP_XREF_BEFORE_RE.test(beforeP)) continue;
          const tailPanels = findPanels(text.slice(pAbs));
          if (tailPanels.length && tailPanels[0].start === 0) {
            const afterA = text.slice(pAbs + tailPanels[0].end).trimStart();
            if (tailPanels.length >= 2 || (sentEnd === text.length && /^[A-Z\u00C0-\u024F\uAC00-\uD7A3]/.test(afterA))) {
              sentEnd = afterPrefix + beforeP.length;
              break;
            }
          }
        }

        const titleBody = text.slice(afterPrefix, sentEnd).trim();
        const titleNoParens = titleBody.replace(/\([^()]*\)/g, '');
        const trailing = text.slice(sentEnd).trim();
        const hasBodyAfter = trailing.length > 0;
        const okTitle = titleBody.length > 0 && !CAP_TITLE_STATS_LEAD.test(titleBody) && (
          hasBodyAfter
            ? titleBody.length <= 280
            : (titleBody.length <= 180 && !CAP_BODY_ONLY_CUE.test(titleNoParens))
        );

        const titleEnd = okTitle ? sentEnd : prefixCoreEnd;
        if (titleEnd > 0) marks.push({start: 0, end: titleEnd, kind: 'title'});
        bodyStart = titleEnd;
        while (bodyStart < text.length && /\s/.test(text[bodyStart])) bodyStart++;
      }
    }
  }

  if (bodyStart < text.length) {
    const body = text.slice(bodyStart);
    const panels = findPanels(body);
    const allowBodyPanels = !!(pref || label) || (panels.length >= 2 && panels[0].start === 0);
    if (allowBodyPanels) {
      for (const p of panels) {
        marks.push({start: bodyStart + p.start, end: bodyStart + p.end, kind: 'panel'});
      }
    }
  }

  marks.sort((a, b) => a.start - b.start || b.end - a.end);
  const runs = [];
  let cursor = 0;
  for (const mk of marks) {
    const s = Math.max(cursor, mk.start);
    const e = Math.min(text.length, mk.end);
    if (e <= s) continue;
    if (s > cursor) runs.push({kind: 'text', text: text.slice(cursor, s)});
    runs.push({kind: mk.kind, text: text.slice(s, e)});
    cursor = e;
  }
  if (cursor < text.length) runs.push({kind: 'text', text: text.slice(cursor)});
  return runs;
}

/* ---- Outline headings: equations are not sections ------------------------------------------
   Display equations set in math fonts come out of pdf.js as private-use glyphs, orphan combining
   accents and tofu ("AUC◌̂□ − AUC… Resistance = Eqn 1"), and the extractor sometimes files such a
   line as a heading. A line that is an equation is dropped from the outline; any other heading
   loses the glyphs no font can draw, so the outline never shows boxes. */
const OUTLINE_JUNK_RE = /[\uE000-\uF8FF\uFFFD\uFFFE\uFFFF\u25CC]|[\uDB80-\uDBFF][\uDC00-\uDFFF]/g;
function cleanOutlineHeading(raw) {
  let s = String(raw == null ? '' : raw).replace(/[\u0000-\u001F\u007F-\u009F]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  const junk = (s.match(OUTLINE_JUNK_RE) || []).length;
  const orphanMarks = (s.match(/(?:^|[^\p{L}\p{N}])\p{M}/gu) || []).length;
  // An equation: an equals sign standing between terms, or a numbered "Eqn 1" with math around it.
  if (/(?:^|\s)[=≈≤≥](?:\s|$)/.test(s)) return '';
  if (/\bEq(?:n|uation)?\.?\s*\(?\d+\)?/i.test(s) && /[=+−×÷∑∫√]/.test(s)) return '';
  if (junk + orphanMarks >= 2) return '';
  s = s.replace(OUTLINE_JUNK_RE, '').replace(/(^|[^\p{L}\p{N}])\p{M}+/gu, '$1').replace(/\s+/g, ' ').trim();
  return /[\p{L}\p{N}]/u.test(s) ? s : '';
}

/* ---- Preprint margin line numbers ----------------------------------------------------------
   bioRxiv/medRxiv/arXiv manuscripts carry a column of running line numbers in the margin. Given a
   page's pdf.js text items and its view box, the boxes (PDF user space, [x0, y0, x1, y1]) of those
   numbers: bare integers in the outer 16% of the page, at least five of them in one aligned column,
   counting up as they go down. A table's own numbers, a page number or a year in the text do not
   pass all of that. */
function findLineNumberBoxes(items, view) {
  const v = Array.isArray(view) && view.length >= 4 ? view.map(Number) : [0, 0, 612, 792];
  const vx0 = Math.min(v[0], v[2]), vy0 = Math.min(v[1], v[3]);
  const W = Math.abs(v[2] - v[0]) || 612, H = Math.abs(v[3] - v[1]) || 792;
  const cands = [];
  for (const it of items || []) {
    if (!it) continue;
    const s = String(it.str || '').trim();
    if (!/^\d{1,5}$/.test(s)) continue;
    const t = it.transform;
    if (!t || t.length < 6) continue;
    if (Math.abs(Number(t[1])) > Math.abs(Number(t[0])) * 0.2) continue;
    const fs = Math.hypot(Number(t[2]), Number(t[3])) || Number(it.height) || 8;
    const x = Number(t[4]) - vx0, y = Number(t[5]) - vy0;
    const w = Number(it.width) > 0 ? Number(it.width) : fs * 0.55 * s.length;
    if (!Number.isFinite(x + y) || y < H * 0.04 || y > H * 0.97) continue;
    const side = x + w <= W * 0.16 ? 'L' : x >= W * 0.84 ? 'R' : '';
    if (side) cands.push({n: Number(s), x, y, w, r: x + w, fs, side});
  }
  const tol = W * 0.025;
  const isValidCol = list => {
    if (list.length < 5) return false;
    let up = 0;
    for (let i = 1; i < list.length; i++) if (list[i].n > list[i - 1].n) up++;
    return up >= (list.length - 1) * 0.7;
  };
  const dedupeY = (list, side) => {
    const out = [];
    for (const c of list) {
      const last = out[out.length - 1];
      if (last && Math.abs(last.y - c.y) < Math.max(last.fs, c.fs) * 0.45) {
        // Keep the item closer to the outer edge when a body superscript shares a line.
        if ((side === 'L' && c.x < last.x) || (side === 'R' && c.r > last.r)) out[out.length - 1] = c;
      } else out.push(c);
    }
    return out;
  };
  const out = [];
  for (const side of ['L', 'R']) {
    const pool = cands.filter(c => c.side === side);
    if (pool.length < 5) continue;
    // Cluster by aligned right or left edge and matching font size so stray affiliation superscripts
    // inside the 16% margin band (e.g. Page 1 of bioRxiv preprints) never spoil the real line column.
    let best = [];
    for (const anchor of pool) {
      for (const edge of ['r', 'x']) {
        const raw = pool
          .filter(c => Math.abs(c[edge] - anchor[edge]) <= tol && c.fs >= anchor.fs * 0.65 && c.fs <= anchor.fs * 1.55)
          .sort((a, b) => b.y - a.y);
        const col = dedupeY(raw, side);
        if (col.length > best.length && isValidCol(col)) best = col;
      }
    }
    for (const c of best) out.push([c.x - 1.5 + vx0, c.y - c.fs * 0.3 + vy0, c.x + c.w + 1.5 + vx0, c.y + c.fs * 0.95 + vy0]);
  }
  return out;
}

const api = {normalizeRun, rawOffset, repairLigatures, assemblePdfPageText, cleanRecoveredCaption, continueCaption, parseCaptionText, parseCaptionRuns, cleanOutlineHeading, findLineNumberBoxes,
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
