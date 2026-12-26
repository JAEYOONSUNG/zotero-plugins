/* nonmun-v59 */
/* The figures, tables, outline and citations of a paper on the phone.

   Pure ESM with no DOM and no network, so every parser and matching rule runs in Node without a
   phone. Works from raw pdf.js page texts (always present when a PDF is open, even offline or
   unindexed) and merges cleanly with read.js's readable() structure when Zotero fulltext exists. */

const KO_FIG = '\uadf8\ub9bc';
const KO_TBL = '\ud45c';

const FIG_PREFIX = '(?:(?:extended\\s+data|supplementary|supplemental|suppl\\.?)\\s+)?';
const RUN_FIG = '(S?\\d{1,3}[a-z]?(?:\\s*(?:[-\\u2013\\u2014,]|and|&|~)\\s*S?\\d{1,3}[a-z]?)*)';
const MENTION_FIG_SOURCE = `(?:\\b${FIG_PREFIX}(?:fig(?:s?\\.|ures?|s)?)|${KO_FIG})\\s*\\.?\\s*${RUN_FIG}`;
const MENTION_ALL_SOURCE = `(?:\\b${FIG_PREFIX}(?:fig(?:s?\\.|ures?|s)?|tables?)|${KO_FIG}|${KO_TBL})\\s*\\.?\\s*${RUN_FIG}`;
const mentionRe = (tables = false) => new RegExp(tables ? MENTION_ALL_SOURCE : MENTION_FIG_SOURCE, 'gi');

export const RANGE_MAX = 8;

/* pdf.js builds its text layer with disableNormalization:true, so ligatures ("fi") and math
   minuses stand in the DOM as single characters. In addition, Microsoft Word / macOS Quartz
   PDF exports of Aptos & Calibri and older Type1/PUA publisher fonts emit OpenType glyph IDs
   directly as Unicode (e.g. Aptos GID 431 U+01AF "Ư" for "ff", Calibri U+019F "Ɵ" for "ti",
   U+01A9 "Ʃ" for "tt", U+014C "Ō" for "ft", MacRoman "Æ"/"Ø" for "fi"/"fl", PUA U+E103/E104/E09D).
   Match on a normalized copy and map offsets back to the raw DOM text so Range coordinates stay exact. */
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
    case '\u01AF': // Ư — Aptos GID 431 = "ff" (AƯiliations, eƯector, oƯ-target, OƯ-target; spares LƯƠNG/Ưng)
      return isAsciiLetter(prev) && (isLowerAscii(prev) || isLowerAscii(next) || (prev === 'O' && !isUpperOrExt(next))) ? 'ff' : null;
    case '\u01B1': // Ʊ — Aptos GID 433 = "fi"
      return (isLowerAscii(prev) || isLowerAscii(next)) ? 'fi' : null;
    case '\u01B2': // Ʋ — Aptos GID 434 = "fl"
      return (isLowerAscii(prev) || isLowerAscii(next)) ? 'fl' : null;
    case '\u019F': // Ɵ — Calibri GID 415 = "ti" (SystemaƟc, anƟviral, ConƟg, Ɵon)
      return (isAsciiLetter(prev) || isLowerAscii(next)) ? 'ti' : null;
    case '\u01A9': // Ʃ — Calibri GID 425 = "tt" (aƩachment, aƩTn7)
      return isAsciiLetter(prev) && (isLowerAscii(prev) || isLowerAscii(next)) ? 'tt' : null;
    case '\u01AB': // ƫ — Calibri GID 427 = "tti"
      return isAsciiLetter(prev) && (isLowerAscii(prev) || isLowerAscii(next)) ? 'tti' : null;
    case '\u01AA': // ƪ — Calibri GID 426 = "ttf"
      return isAsciiLetter(prev) && (isLowerAscii(prev) || isLowerAscii(next)) ? 'ttf' : null;
    case '\u019E': // ƞ — Calibri GID 414 = "tf"
      return isAsciiLetter(prev) && (isLowerAscii(prev) || isLowerAscii(next)) ? 'tf' : null;
    case '\u0196': // Ɩ — Calibri GID 406 = "st"
      return (isLowerAscii(prev) || (isAsciiLetter(prev) && isLowerAscii(next))) ? 'st' : null;
    case '\u014C': // Ō — Calibri GID 332 = "ft" (soŌware, SoŌware, aŌer; spares Ōsaka/Ōta)
      return isLowerAscii(prev) ? 'ft' : null;
    case '\uE103': // Publisher PUA "fi" (specic, disulde, rst)
      return (isAsciiLetter(prev) || isAsciiLetter(next)) ? 'fi' : null;
    case '\uE104': // Publisher PUA "fl" (reect, exible)
      return (isAsciiLetter(prev) || isAsciiLetter(next)) ? 'fl' : null;
    case '\uE09D': // Publisher PUA "ft" (oen, Aer, soware)
    case '\uE201': // Publisher PUA "ft" (leovers, so)
      return (isAsciiLetter(prev) || isAsciiLetter(next)) ? 'ft' : null;
    case '\uE0D5': // Publisher PUA em-dash (productsalbeit, regionsand)
      return (isAsciiLetter(prev) || isAsciiLetter(next)) ? '\u2014' : null;
    case '\uF6BA': // Adobe/Nature PUA hyphen (SADENOSYL, FURANOSYLBORATE)
      return (isAsciiLetter(prev) || isAsciiLetter(next)) ? '-' : null;
    case '\u00C6': // Æ — Legacy Type1/MacRoman "fi" between lowercase (modiÆcation, ShefÆeld)
      return (isLowerAscii(prev) && isLowerAscii(next)) ? 'fi' : null;
    case '\u00D8': // Ø — Legacy Type1/MacRoman "fl" between lowercase (inØuence, reØect)
      return (isLowerAscii(prev) && isLowerAscii(next)) ? 'fl' : null;
    case '\u009B': // C1 control "ff" between lowercase (e\x9Biciency -> efficiency)
      return (isLowerAscii(prev) && isLowerAscii(next)) ? 'ff' : null;
    case '\u0004': // Oxford/NAR Symbol font U+0004 = "μ" before metric units (25 \x04l, 50 \x04g, \x04M, \x04m)
      return (next === 'l' || next === 'L' || next === 'g' || next === 'M' || next === 'm') ? '\u03BC' : '';
    case '\u0003': // Oxford/NAR Symbol font U+0003 = "β" before hyphen (Isopropyl-\x03-, \x03-sheet)
      return next === '-' ? '\u03B2' : '';
    default: {
      const code = ch.charCodeAt(0);
      // Adobe PUA small-caps (U+F761..U+F77A -> A..Z, e.g. -ribulose -> D-ribulose, -arabinose -> L-arabinose)
      if (code >= 0xF761 && code <= 0xF77A) return String.fromCharCode(code - 0xF761 + 65);
      if ((code >= 0 && code <= 8) || code === 11 || (code >= 14 && code <= 31) || (code >= 127 && code <= 159)) {
        return '';
      }
      return null;
    }
  }
}

/* Type1 / older Springer-Wiley-ASM PDFs split diaeresis/acute accents out as spacing glyphs
   ("Lu¨bbe", "Montre´al", "Tu€bingen", "T€ubingen", "Sz´eliov"). Recombine them strictly inside
   alphabetic words so standalone currency ("€50") or punctuation stays untouched. */
const UMLAUT_MAP = {a: 'ä', e: 'ë', i: 'ï', o: 'ö', u: 'ü', y: 'ÿ', A: 'Ä', E: 'Ë', I: 'Ï', O: 'Ö', U: 'Ü'};
const ACUTE_MAP = {a: 'á', e: 'é', i: 'í', o: 'ó', u: 'ú', y: 'ý', A: 'Á', E: 'É', I: 'Í', O: 'Ó', U: 'Ú'};

function repairSpacingAccents(s) {
  if (!/[\u00A8\u00B4\u20AC]/.test(s)) return s;
  return s
    // Vowel followed by spacing umlaut/euro-umlaut inside a word (Tu€bingen, Fo€rster, Lu¨bbe, Bo¨blingen)
    .replace(/([A-Za-z])([aeiouyAEIOUY])[\u00A8\u20AC](?=[A-Za-z])/g, (_, p, v) => p + (UMLAUT_MAP[v] || v))
    // Spacing umlaut/euro-umlaut BEFORE vowel inside a word (T€ubingen, H¨artig, K¨orner, Rydstr€om)
    .replace(/([A-Za-z])[\u00A8\u20AC]([aeiouyAEIOUY])(?=[A-Za-z])/g, (_, p, v) => p + (UMLAUT_MAP[v] || v))
    // Vowel followed by spacing acute inside a word (Montre´al, He´roux, Rossell´o)
    .replace(/([A-Za-z])([aeiouyAEIOUY])\u00B4(?=[A-Za-z])/g, (_, p, v) => p + (ACUTE_MAP[v] || v))
    // Spacing acute BEFORE vowel inside a word (Sz´eliov, Garc´ia, Vald´es)
    .replace(/([A-Za-z])\u00B4([aeiouyAEIOUY])(?=[A-Za-z])/g, (_, p, v) => p + (ACUTE_MAP[v] || v))
    // Trailing vowel after acute at word end (Rossell´o, Szostkov´a)
    .replace(/([A-Za-z])\u00B4([aeiouy])(?![A-Za-z])/g, (_, p, v) => p + (ACUTE_MAP[v] || v));
}

export function repairLigatures(raw) {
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
  const base = changed ? out : source;
  return repairSpacingAccents(base);
}

const ODD_DASH = /[\u2010\u2011\u2012\u2212\u2043\uFE58\uFE63\uFF0D]/;
const ODD_SPACE = /[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/;

export function normalizeRun(raw) {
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

export function rawOffset(map, at) {
  if (!Array.isArray(map) || !map.length) return at;
  const n = map[Math.max(0, Math.min(map.length - 1, at))];
  return Number.isFinite(n) ? n : at;
}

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

export function mentionSpans(text, {tables = false} = {}) {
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
      kind: 'table', group: 'table', label: norm, number, code,
      id: `table:${isExt ? 'ext:' : isSupp ? 'supp:' : ''}${code || norm.toLowerCase()}`
    };
  }
  const isExt = /extended\s+data/i.test(raw);
  const isSupp = !isExt && (hasS || /supp(?:l\.?|lement(?:ary|al))?/i.test(raw));
  const group = isExt ? 'extended' : isSupp ? 'supp' : 'main';
  const code = number > 0 ? ((hasS && isSupp) ? 'S' + number : String(number)) : '';
  const norm = raw || (number ? `Figure ${number}` : 'Figure');
  return {
    kind: 'figure', group, label: norm, number, code,
    id: `${group}:${code || norm.toLowerCase()}`
  };
}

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

export function cleanRecoveredCaption(raw, repairLigaturesFn, {geometry = false} = {}) {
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

export function continueCaption(caption, pageTexts, p, {cap = 2200} = {}) {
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

const CAPTION_HEAD_RE = /^\s*(?:\d{1,5}\s+)?((?:(?:supplementary|supplemental|extended\s+data|source\s+data)\s+)?(?:fig(?:ure)?|table)\.?\s*(?:S?\d{1,3}))(?:\s*([|.:–—])(?:\s+(.*)|$)|\s+((?:[A-Z\u00C0-\u024F(]|pDNA|mRNA|tRNA|rRNA|sRNA|cDNA|gDNA|ssDNA|dsDNA|d-|l-).*))$/i;
const CAPTION_PROSE_LEAD_RE = /^(?:shows?|showed|illustrates?|depicts?|presents?|compares?|indicates?|demonstrates?|reveals?|summarizes?|lists?|contains?|confirms?|displays?|highlights?|was|were|is|are|has|have|can|may|will|and|or|in|for|of|with|to|by|from|at|as|legend\s*\(continued\))\b/i;

export function parseCaptionText(text, page) {
  const cleaned = String(text || '').replace(/\s+/g, ' ').trim();
  const m = CAPTION_HEAD_RE.exec(cleaned);
  if (!m) return null;
  const label = m[1].replace(/\s+/g, ' ').replace(/\.$/, '').trim();
  const sep = m[2] || '';
  const rest = String(m[2] ? (m[3] || '') : (m[4] || '')).trim();
  if (sep === '.' && rest && !/^(?:[A-Z(]|\d|[a-z]{1,4}[A-Z])/.test(rest)) return null;
  if ((sep === '.' || !sep) && CAPTION_PROSE_LEAD_RE.test(rest)) return null;
  if (!sep) {
    // Bold space-separated captions ("FIG 1 Genetic...", "Table 1 Plasmids...", "Fig. 1 Mechanism...")
    // require a real descriptive title (at least 3 words) and reject bare prose references.
    if (!rest || rest.split(/\s+/).length < 3 || /^[,;)\]]/.test(rest)) return null;
    if (/^[a-z]\b/.test(rest)) return null;
  }
  const full = sep
    ? `${label} ${sep}${rest ? ' ' + rest : ''}`.replace(/\s+/g, ' ').trim()
    : `${label} ${rest}`.replace(/\s+/g, ' ').trim();
  const info = classifyCaption(label, /\btable\b/i.test(label) ? 'table' : 'figure');
  return {...info, page, text: full};
}

/* ---- Zero-False-Positive Legend Title & Panel Label Parser ----------------------------------
   Splits a figure/table legend into lossless runs: Array<{kind: 'title' | 'panel' | 'text', text}>.
   Invariant: runs.map(r => r.text).join('') === String(text || '').
   No regex lookbehind (safe on Safari/iOS < 16.4 and Gecko). */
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
    if (/^(?:p\s*[<>=\u2264\u2265]|different (?:letters|superscripts)\b)/i.test(after)) return false;
    const keyM = group.multi && family.startsWith('comma') && /^([A-Za-z])\s+(?:denote|indicate|represent|are|were|means|values)\b/i.exec(after);
    if (keyM && (keyM[1] < 'a') === (family === 'commaUpper')) return false;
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

export function parseCaptionRuns(rawText, opts) {
  const label = (opts && opts.label) || '';
  const text = String(rawText == null ? '' : rawText);
  if (!text) return [];
  const marks = [];

  const pref = CAP_RUN_PREFIX_RE.exec(text);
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

/* ---- Outline headings: equations are not sections (same rule as the desktop plugin) --------- */
const OUTLINE_JUNK_RE = /[\uE000-\uF8FF\uFFFD\uFFFE\uFFFF\u25CC]|[\uDB80-\uDBFF][\uDC00-\uDFFF]/g;
export function cleanOutlineHeading(raw) {
  let s = String(raw == null ? '' : raw).replace(/[\u0000-\u001F\u007F-\u009F]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  const junk = (s.match(OUTLINE_JUNK_RE) || []).length;
  const orphanMarks = (s.match(/(?:^|[^\p{L}\p{N}])\p{M}/gu) || []).length;
  if (/(?:^|\s)[=≈≤≥](?:\s|$)/.test(s)) return '';
  if (/\bEq(?:n|uation)?\.?\s*\(?\d+\)?/i.test(s) && /[=+−×÷∑∫√]/.test(s)) return '';
  if (junk + orphanMarks >= 2) return '';
  s = s.replace(OUTLINE_JUNK_RE, '').replace(/(^|[^\p{L}\p{N}])\p{M}+/gu, '$1').replace(/\s+/g, ' ').trim();
  return /[\p{L}\p{N}]/u.test(s) ? s : '';
}

/* ---- Preprint margin line numbers (same rule as the desktop plugin) -------------------------
   Boxes in PDF user space [x0, y0, x1, y1] of the running line numbers down a manuscript margin. */
export function findLineNumberBoxes(items, view) {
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
        if ((side === 'L' && c.x < last.x) || (side === 'R' && c.r > last.r)) out[out.length - 1] = c;
      } else out.push(c);
    }
    return out;
  };
  const out = [];
  for (const side of ['L', 'R']) {
    const pool = cands.filter(c => c.side === side);
    if (pool.length < 5) continue;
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

export function matchMention(items, hit) {
  const list = items || [];
  if (!list.length || !hit || !Array.isArray(hit.numbers) || !hit.numbers.length) return null;
  const targetKind = hit.kind || 'figure';
  const targetGroup = hit.group || (targetKind === 'table' ? 'table' : 'main');
  for (let i = 0; i < hit.numbers.length; i++) {
    const num = hit.numbers[i];
    const code = hit.codes && hit.codes[i];
    const exact = list.find(f => f.kind === targetKind && f.group === targetGroup && f.number === num
      && (!code || !f.code || f.code === code || String(f.number) === String(num)));
    if (exact) return exact;
  }
  if (targetGroup === 'main' || targetGroup === 'table') {
    for (const num of hit.numbers) {
      const same = list.find(f => f.kind === targetKind && f.number === num);
      if (same) return same;
    }
  }
  return null;
}

export function shortFigLabel(fig) {
  if (!fig) return '';
  const code = fig.code || (fig.number > 0 ? String(fig.number) : '');
  if (fig.group === 'table') {
    if (/^table:ext:/i.test(fig.id || '')) return code ? `Ext. Tab. ${code}` : (fig.label || 'Table');
    if (/^table:supp:/i.test(fig.id || '')) return code ? `Tab. ${code}` : (fig.label || 'Table');
    return code ? `Table ${code}` : (fig.label || 'Table');
  }
  if (fig.group === 'extended') return code ? `Ext. ${code}` : (fig.label || 'Ext.');
  if (fig.group === 'supp') return code ? `Fig. ${/^S/i.test(code) ? code : 'S' + code}` : (fig.label || 'Supp.');
  return code ? `Fig. ${code}` : (fig.label || 'Fig.');
}

export function stepTo(items, held, delta) {
  const list = items || [];
  if (!list.length) return null;
  const at = held ? list.findIndex(f => (f.id && held.id ? f.id === held.id : f.label === held.label && f.page === held.page)) : -1;
  const next = at < 0 ? (delta > 0 ? 0 : list.length - 1) : at + (delta > 0 ? 1 : -1);
  return list[Math.min(list.length - 1, Math.max(0, next))] || null;
}

/* ---- References & Inline Citations ---------------------------------------------------------- */
const normAuthor = s => String(s || '')
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z\u00c0-\u024f\uac00-\ud7a3'-]/g, '').trim();

const DOI_RE = /\b(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)\b/;
const CITE_RANGE_MAX = 20;

export function expandNumericList(run, maxNum = 999) {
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
      } else { add(a); add(b); }
    } else if (/^\d{1,3}$/.test(part)) {
      add(Number(part));
    }
  }
  return out;
}

const BAD_SUP_PREV = /(?:(?:\u00d7|\*|x|×)\s*10|\b10|\b(?:cm|mm|nm|\u00b5m|\u03bcm|km|m|ml|mL|\u00b5l|\u03bcl|L|mg|\u00b5g|\u03bcg|ng|kg|g|mol|mM|\u00b5M|\u03bcM|nM|M|bp|kb|Mb|nt|aa|kDa|Da|Hz|kHz|MHz|s|ms|min|hr|h|d|K|V|mV|W|Pa|bar|Gy|Sv|R|r|\u03c7|chi|p|F|t|n|N|e)|[+\-\u2212=^<>~\/]|\b(?:Mg|Ca|Zn|Fe|Mn|Cu|Ni|Co|Na|K|Cl|H|OH|SO|PO|NH))\s*$/i;
const BAD_SUP_NEXT = /^[+\-\u2212\u00b0%]/;

export function isSafeSupContext(rawText, prevText, maxRefNum, nextText = '') {
  const s = String(rawText || '').trim();
  if (!s || !(maxRefNum > 0)) return false;
  if (!/^\d{1,3}(?:\s*[,\u2013\u2014-]\s*\d{1,3})*$/.test(s)) return false;
  const prev = String(prevText || '').trimEnd();
  if (!prev) return false;
  if (!/[A-Za-z\u00C0-\u024F\uAC00-\uD7A3.,;:!?)\]\u201D\u2019"']$/.test(prev)) return false;
  if (BAD_SUP_PREV.test(prev)) return false;
  if (BAD_SUP_NEXT.test(String(nextText || '').trimStart())) return false;
  return expandNumericList(s, maxRefNum).length > 0;
}

/* The first page carries the names and the addresses of the authors as well, and a number raised beside those ("Mira Fenwick¹˒²", "²School of …")
   stands for an address and never for a reference. Where they are differs from paper to paper: above a heading, above a text that has none, in
   small print under it. Two things do not: nearly every word of such a list begins with a capital, and the number of an address belongs to the
   word after it. The rule is the one of Style Custom on the Mac (`citationBoxes`), for what this phone knows of a page. */
// A hyphenated word is one, known by its first letter: "Min-young" is a name, and "young" alone would not be.
const WORDS = /\p{L}+(?:[-\u2010\u2011'\u2019]\p{L}+)*/gu, isWord = word => /^\p{Ll}[^\p{Lu}]{2,}$/u.test(word);
const BETWEEN_NAMES = /^(?:and|und|et|van|von|der|den|de|del|della|di|da|du|dos|la|le|ter|ten|bin|al|el)$/;
// A short sentence listing proper nouns may have just one verb among all those capitals.
// Name particles and the connecting words of affiliations are not evidence of prose.
const hasProse = words => words.some(word => isWord(word) && !/^(?:the|for|with|behalf|des|les|aux)$/.test(word));
/* Korean has no capitals to tell a name by, but its sentences end in "다.", and names and addresses do not. */
function isNames(text, korean = !/다\./.test(text)) {
  const words = (text.match(WORDS) || []).filter(word => !BETWEEN_NAMES.test(word));
  if (hasProse(words)) return false;
  return words.length > 0 && words.filter(word => /^\p{Lu}/u.test(word) || (korean && /^\p{Script=Hangul}/u.test(word))).length * 5 >= words.length * 3;
}
/* What the first page says, in letters: `said`, its text, and `named`, its lists, each with the letters before it, so that whatever ends in the one
   or the other is found there. A list can stand in one with the text, line by line; a line that goes on in small letters is none, however many
   capitals it has. */
const TAIL = 16;
export function proseOfPage(text) {
  let all = '', said = '', named = '', continued = false;
  for (const block of repairLigatures(text).split(/\n\s*\n/)) {
    const lines = block.split('\n'), names = !continued && isNames(block);
    const goesOn = line => (/^\p{Ll}+/u.exec(line || '') || []).some(word => !BETWEEN_NAMES.test(word));
    if (!names) said += all.slice(1 - TAIL) + lettersOf(block);
    lines.forEach((line, i) => {
      const letters = lettersOf(line);
      if (names || (!continued && isNames(line, false) && !goesOn(lines[i + 1]))) named += all.slice(1 - TAIL) + letters;
      all += letters;
    });
    // Some PDFs leave a blank line at every line break, even in the middle of a sentence.
    continued = !names && (/(?:^|\s)(?:in|of|and|or)\s*$/u.test(block)
      || (/\d+\s*$/.test(block) && /\b(?:a|an|the)\s+\p{Lu}/u.test(block)));
  }
  return {said, named};
}
/* Whether a number stands in a sentence there. `before` is what comes before it; `apart`, there is a gap between the two; `joined`, and none to
   the word after it. A whole word of prose right before it is enough, for a page can be read in another order than it is laid out in. */
export function inSentence({said, named}, before, {apart = false, joined = false} = {}) {
  const near = repairLigatures(String(before || '').slice(-160)), tail = lettersOf(near).slice(-TAIL);
  const [last = '', second = ''] = (near.match(WORDS) || []).slice(-2).reverse(), inText = said.includes(tail), inNames = named.includes(tail);
  if (apart) return inText && !inNames && !joined && (isWord(last) || /^\p{Ll}/u.test(second));
  if (inNames) return inText && isWord(last);
  return inText || /(?:^|\s)["'(\u2018\u201c]?\p{Ll}[\p{Ll}'\u2019\u2010\u2011-]{2,}[^\p{L}\s]*\s*$|\p{Script=Hangul}\s?다\.\s*$/u.test(near);
}

export function parseReferenceEntry(rawText, page, fallbackIdx) {
  let text = String(rawText || '').replace(/\s+/g, ' ').trim();
  if (!text || text.length < 8) return null;
  text = text.replace(/^\d{3,5}\s+(?=\d{1,3}\.\s+[A-Z])/, '');
  let num = 0;
  let body = text;
  const numMatch = /^\s*(?:\[(\d{1,3})\]|(\d{1,3})[.)])\s+([\s\S]+)$/.exec(text);
  if (numMatch) {
    num = Number(numMatch[1] || numMatch[2]);
    body = numMatch[3].trim();
  }
  const yearMatch = /\(((?:19|20)\d{2}[a-z]?)\)|\b((?:19|20)\d{2}[a-z]?)\b/.exec(body);
  const year = yearMatch ? (yearMatch[1] || yearMatch[2]) : '';
  const yearNum = year ? year.slice(0, 4) : '';
  const initialsFirst = /^(?:[A-Z]\.\s*){1,3}((?:(?:de|van|von|der|den|da|di|du|la|le|del|dos|van\s+der)\s+)*[A-Z\u00C0-\u024F][A-Za-z\u00C0-\u024F'\u2019-]{1,30})(?:\s*,|\s+et\s+al|\s+and\b)/i.exec(body);
  const surnameFirst = /^((?:(?:de|van|von|der|den|da|di|du|la|le|del|dos|van\s+der)\s+)*[A-Z\u00C0-\u024F][A-Za-z\u00C0-\u024F'\u2019-]{1,30})(?:\s*,|\s+[A-Z]{1,3}\b|\s+et\s+al)/i.exec(body);
  const firstAuthor = (initialsFirst ? initialsFirst[1] : (surnameFirst ? surnameFirst[1] : '')).trim();
  const firstAuthorNorm = normAuthor(firstAuthor);
  const doiMatch = DOI_RE.exec(body);
  const doi = doiMatch ? doiMatch[1].replace(/[.,;)]+$/, '') : '';
  const shortLabel = num > 0
    ? `[${num}] ${firstAuthor ? firstAuthor + (year ? ' (' + year + ')' : '') : body.slice(0, 40)}`
    : `${firstAuthor || body.slice(0, 28)}${year ? ' (' + year + ')' : ''}`;
  return {
    id: num > 0 ? `ref:${num}` : `ref:i${fallbackIdx}`,
    num, label: shortLabel, text: body, raw: text,
    firstAuthor, firstAuthorNorm, year, yearNum, doi, page,
    citedPages: [], citeCount: 0
  };
}

function matchAuthorYear(authorRaw, yearRaw, refs) {
  const target = normAuthor(authorRaw);
  const year = String(yearRaw || '').trim();
  const y4 = year.slice(0, 4);
  if (!target || !y4) return null;
  let hit = refs.find(r => r.firstAuthorNorm === target && (r.year === year || r.yearNum === y4));
  if (hit) return hit;
  hit = refs.find(r => (r.year === year || r.yearNum === y4) && normAuthor(r.text.slice(0, 48)).includes(target));
  return hit || null;
}

export function citationSpans(text, refs) {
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

  if (maxNum > 0) {
    const br = /\[\s*(\d{1,3}(?:\s*[,\u2013\u2014-]\s*\d{1,3})*)\s*\]/g;
    let m;
    while ((m = br.exec(source))) {
      if (/\b(?:fig|figs|figure|table|tables|eq|equation|step|lane|panel|section|box|no)\.?\s*$/i.test(source.slice(Math.max(0, m.index - 16), m.index))) continue;
      const nums = expandNumericList(m[1], maxNum).filter(n => byNum.has(n));
      if (!nums.length) continue;
      out.push({
        start: m.index, end: m.index + m[0].length, text: m[0],
        kind: 'bracket', nums, refIds: nums.map(n => byNum.get(n).id)
      });
    }
  }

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
      start: pm.index, end: pm.index + pm[0].length, text: pm[0],
      kind: 'author-year',
      nums: matchedIds.map(id => (list.find(r => r.id === id) || {}).num || 0).filter(Boolean),
      refIds: matchedIds
    });
  }
  return out.sort((a, b) => a.start - b.start);
}

/* ---- Whole-paper guide extraction from PDF page texts + optional readable() structure ------- */
const REF_HEAD_RE = /^\s*(?:\d{1,5}\s+)?(?:\d+\.?\s*)?(references?(?:\s+and\s+notes)?|notes\s+and\s+references?|bibliography|literature cited|works cited|참고\s*문헌)\s*:?\s*$/i;
const REF_HEAD_COMPACT_RE = /^(?:\d{1,2}\.?)?(?:references?(?:andnotes)?|notesandreferences?|bibliography|literaturecited|workscited|참고문헌):?$/i;
function isRefHeading(line) {
  const s = String(line || '').trim();
  if (!s || s.length > 56) return false;
  if (REF_HEAD_RE.test(s)) return true;
  // Catch Science-style letter-spaced headings ("RE FERENCES AND NOTES", "RE FE RENCES AND N OT ES")
  if (s.length <= 44 && !/[a-z]{5,}/.test(s)) {
    const compact = s.replace(/^\d{3,5}\s+/, '').replace(/\s+/g, '');
    if (REF_HEAD_COMPACT_RE.test(compact)) return true;
  }
  return false;
}
const BACK_STOP_RE = /^\s*(?:\d{1,5}\s+)?(?:\d+\.?\s*)?(methods?|materials and methods|extended data|supplementary (?:information|figures?|tables?|material)|figure legends?|figures?|tables?|acknowledg?ements?|author contributions?)\s*:?\s*$/i;
const SECTION_HEAD_RE = /^\s*(?:\d{1,5}\s+)?(?:(?:\d+(?:\.\d+){0,2}|[IVX]+)[.)]?\s+)?(abstract|introduction|background|results?(?:\s+and\s+discussion)?|discussion|conclusions?|methods?|materials\s+and\s+methods|experimental(?:\s+procedures)?|references?|bibliography|acknowledg?ements?|extended\s+data|supplementary\s+(?:information|material))\s*:?\s*$/i;
const NUM_REF_START_RE = /^(?:\[\d{1,3}\]|\d{1,3}[.)])\s+[A-Z\u00C0-\u024F]/;
const REF_BIB_SIGNAL_RE = /(?:(?:19|20)\d{2}\b|\bet\s+al\.?|\bdoi[:\s]|,\s*\d{1,5}[\u2013\u2014-]\d{1,5}\b)/i;

function extractRefsFromPages(pages) {
  const entries = [];
  let inRefs = false;
  let current = null;
  const flush = () => {
    if (current && current.text.length >= 16) entries.push(current);
    current = null;
  };
  for (const {page, text} of pages) {
    const lines = String(text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean)
      .map(rawLine => rawLine.replace(/^\d{3,5}\s+(?=(?:[A-Z]|\d{1,3}[.)]\s|\[\d{1,3}\]))/, ''));
    // Heading-less reference block fallback (PNAS, Wiley, post-Methods Nature refs):
    // detect a cluster of >= 3 numbered bibliography entries on a page even without a "References" heading.
    let autoStartIdx = -1;
    if (!inRefs) {
      const refIdxs = [];
      for (let i = 0; i < lines.length; i++) {
        if (!NUM_REF_START_RE.test(lines[i])) continue;
        const win = `${lines[i]} ${lines[i + 1] || ''}`;
        if (REF_BIB_SIGNAL_RE.test(win)) refIdxs.push(i);
      }
      if (refIdxs.length >= 3) autoStartIdx = refIdxs[0];
    }
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (isRefHeading(line)) { flush(); inRefs = true; continue; }
      if (!inRefs && i === autoStartIdx) { flush(); inRefs = true; }
      if (!inRefs) continue;
      if (BACK_STOP_RE.test(line)) { flush(); inRefs = false; continue; }
      if (/^\s*(?:(?:extended\s+data|supplementary)\s+)?(?:fig(?:ure)?|table)\s*\.?\s*S?\d+\s*[|.:–—]/i.test(line)) {
        flush(); inRefs = false; continue;
      }
      // Numbered reference start: "1. Tesson..." or "[1] Tesson..."
      if (NUM_REF_START_RE.test(line)) {
        flush();
        current = {page, text: line};
        continue;
      }
      // Author-year unnumbered reference start: "Tesson, F. et al. ... (2022)"
      if (!current && /^[A-Z\u00C0-\u024F][\w'\u2019-]{1,24},\s+[A-Z]/.test(line)) {
        current = {page, text: line};
        continue;
      }
      if (current) {
        if (/^[A-Z\u00C0-\u024F][\w'\u2019-]{1,24},\s+[A-Z](?:\.|\s)/.test(line) && !/^(?:\[\d|\d+[.)])/.test(current.text) && /(?:19|20)\d{2}/.test(current.text)) {
          flush();
          current = {page, text: line};
        } else {
          current.text += ' ' + line;
        }
      }
    }
  }
  flush();
  return entries;
}

export function extractPaperGuide(pageTexts, {readablePaper = null, bookmarks = null} = {}) {
  const pages = [...(pageTexts instanceof Map
    ? pageTexts.entries()
    : Array.isArray(pageTexts)
      ? pageTexts.map((t, i) => [i + 1, t])
      : Object.entries(pageTexts || {}).map(([k, v]) => [Number(k), v]))]
    .filter(([p, txt]) => Number.isFinite(p) && p >= 1 && txt != null)
    .map(([page, text]) => ({page, text: normalizeRun(text).text}))
    .sort((a, b) => a.page - b.page);

  /* 1. References */
  const rawRefs = [];
  if (readablePaper && Array.isArray(readablePaper.references) && readablePaper.references.length) {
    for (const r of readablePaper.references) {
      if (r && r.text && Number(r.page) >= 1) rawRefs.push({page: Number(r.page), text: r.text});
    }
  }
  if (!rawRefs.length) rawRefs.push(...extractRefsFromPages(pages));

  const references = [];
  const seenRefNums = new Set();
  for (let i = 0; i < rawRefs.length; i++) {
    const parsed = parseReferenceEntry(rawRefs[i].text, rawRefs[i].page, i + 1);
    if (!parsed) continue;
    if (parsed.num > 0) {
      if (seenRefNums.has(parsed.num)) continue;
      seenRefNums.add(parsed.num);
    }
    references.push(parsed);
  }
  const refPages = new Set(references.map(r => r.page).filter(p => p >= 1));
  const lastRef = refPages.size ? Math.max(...refPages) : 0;

  /* 2. Figures & Tables */
  const byId = new Map();
  const usedPages = new Set();
  const addItem = item => {
    if (!item || !Number.isFinite(item.page) || item.page < 1) return;
    if (byId.has(item.id)) {
      const cur = byId.get(item.id);
      if ((item.text || '').length > (cur.text || '').length + 20) cur.text = item.text;
      return;
    }
    byId.set(item.id, {...item, mentionPages: []});
    usedPages.add(item.page);
    if (item.captionPage) usedPages.add(item.captionPage);
  };

  if (readablePaper && Array.isArray(readablePaper.captions)) {
    for (const c of readablePaper.captions) {
      if (!c || !c.text) continue;
      const parsed = parseCaptionText(cleanRecoveredCaption(c.text, repairLigatures, {geometry: false}), Number(c.page) || 1);
      if (parsed) addItem(parsed);
    }
  }

  // Last body page: last page before references, or last page with substantial prose outside refPages
  const firstRefPage = refPages.size ? Math.min(...refPages) : 0;
  const lastBody = firstRefPage > 1 ? firstRefPage - 1 : Math.max(0, Math.floor(pages.length * 0.65));
  const linedPageMap = new Map(pages.map(p => [p.page, p.text]));

  for (const {page, text} of pages) {
    if (refPages.has(page)) continue;
    const rawBlocks = text.split(/\n\s*\n/).map(b => b.trim()).filter(Boolean);
    const pageHits = [];
    for (const block of rawBlocks) {
      const lines = block.split('\n').map(l => l.trim()).filter(Boolean);
      const chunks = [];
      let cur = '';
      for (const line of lines) {
        if (parseCaptionText(line, page)) {
          if (cur) chunks.push(cur);
          cur = line;
        } else if (cur) {
          cur += ' ' + line;
        }
      }
      if (cur) chunks.push(cur);
      for (const chunk of chunks) {
        const stitched = continueCaption(chunk.replace(/\s+/g, ' ').trim(), linedPageMap, page, {cap: 2200});
        const cleaned = cleanRecoveredCaption(stitched, repairLigatures, {geometry: false});
        const candidate = parseCaptionText(cleaned.length > 2200 ? `${cleaned.slice(0, 2199)}…` : cleaned, page);
        if (!candidate) continue;
        pageHits.push(candidate);
      }
    }
    const flatPage = text.replace(/\s+/g, ' ').trim();
    for (const candidate of pageHits) {
      let targetPage = page;
      if (pageHits.length === 1) {
        const idx = flatPage.toLowerCase().indexOf(candidate.label.toLowerCase());
        const beforeHeader = (idx >= 0 ? flatPage.slice(0, idx) : '').replace(/\b\d{1,5}\b/g, '').trim();
        if (page - 1 > Math.max(lastBody, lastRef) && !usedPages.has(page - 1) && beforeHeader.length < 280) {
          targetPage = page - 1;
        }
      }
      candidate.page = targetPage;
      candidate.captionPage = page;
      addItem(candidate);
    }
  }

  const groupOrder = {main: 0, extended: 1, supp: 2, table: 3};
  const figures = [...byId.values()].sort((a, b) =>
    (a.page - b.page) || ((groupOrder[a.group] ?? 9) - (groupOrder[b.group] ?? 9)) || (a.number - b.number)
  );

  /* 3. Cross-link mentionPages for figures & citeCount/citedPages for references */
  const byRefNum = new Map(references.filter(r => r.num > 0).map(r => [r.num, r]));
  const byRefId = new Map(references.map(r => [r.id, r]));
  const maxRefNum = references.reduce((m, r) => Math.max(m, r.num || 0), 0);
  const prose = proseOfPage((pages.find(({page}) => page === 1) || {}).text);

  for (const {page, text} of pages) {
    if (refPages.has(page)) continue;
    for (const hit of mentionSpans(text, {tables: true})) {
      const matched = matchMention(figures, hit);
      if (matched && page !== matched.page && page !== matched.captionPage && !matched.mentionPages.includes(page)) {
        matched.mentionPages.push(page);
      }
    }
    if (references.length) {
      for (const hit of citationSpans(text, references)) {
        for (const id of hit.refIds) {
          const r = byRefId.get(id);
          if (!r) continue;
          r.citeCount++;
          if (!r.citedPages.includes(page)) r.citedPages.push(page);
        }
      }
      if (maxRefNum > 0) {
        const glued = /([A-Za-z)\u201D\u2019])(\d{1,3}(?:[,\u2013\u2014-]\d{1,3})*)(?=[.,;:!?)]*(?:\s|$))/g;
        let gm;
        while ((gm = glued.exec(text))) {
          const prev = text.slice(Math.max(0, gm.index - 18), gm.index + 1);
          if (!isSafeSupContext(gm[2], prev, maxRefNum)) continue;
          const wordBefore = /([A-Za-z]+)$/.exec(prev);
          if (wordBefore && wordBefore[1].length <= 4 && /^\d+$/.test(gm[2])) continue;
          if (page === 1 && !inSentence(prose, text.slice(0, gm.index + 1))) continue;
          for (const n of expandNumericList(gm[2], maxRefNum)) {
            const r = byRefNum.get(n);
            if (!r) continue;
            r.citeCount++;
            if (!r.citedPages.includes(page)) r.citedPages.push(page);
          }
        }
      }
    }
  }
  for (const f of figures) f.mentionPages.sort((a, b) => a - b);
  for (const r of references) r.citedPages.sort((a, b) => a - b);

  /* 4. Outline (PDF bookmarks > readable() sections > scanned headings) */
  const outline = [];
  const seenHeadings = new Set();
  const pushOutline = (heading, page, level = 1) => {
    const cleanHead = cleanOutlineHeading(heading);
    if (!cleanHead || !Number.isFinite(page) || page < 1) return;
    const key = `${cleanHead.toLowerCase()}@${page}`;
    if (seenHeadings.has(key)) return;
    seenHeadings.add(key);
    outline.push({id: `sec:${outline.length}`, heading: cleanHead, level: Math.max(1, Math.min(3, level)), page});
  };
  if (Array.isArray(bookmarks) && bookmarks.length) {
    for (const b of bookmarks) pushOutline(b.heading || b.title, Number(b.page), Number(b.level) || 1);
  }
  if (!outline.length && readablePaper && Array.isArray(readablePaper.sections)) {
    for (const s of readablePaper.sections) {
      if (s && s.heading) pushOutline(s.heading, Number(s.page) || 1, 1);
    }
  }
  if (!outline.length) {
    for (const {page, text} of pages) {
      for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim().replace(/^\d{3,5}\s+(?=[A-Z])/, '');
        if (line.length >= 4 && line.length <= 72 && SECTION_HEAD_RE.test(line)) {
          pushOutline(line.replace(/:$/, ''), page, 1);
        }
      }
    }
  }
  if (references.length && !outline.some(o => /^references?$|^bibliography$/i.test(o.heading))) {
    pushOutline('References', references[0].page, 1);
  }

  const numberedFigs = figures.filter(f => f.page > 0);
  const atEnd = numberedFigs.length >= 2 && lastBody > 0
    && numberedFigs.filter(f => f.page >= lastBody).length >= Math.ceil(numberedFigs.length * 0.8);

  return {figures, references, outline, refPages, atEnd, prose};
}

/* ---- Column-aware PDF text ordering (single & 2-column scientific PDFs) --------------------- */
function medianOf(nums, fallback = 0) {
  if (!nums.length) return fallback;
  const sorted = [...nums].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function percentileOf(nums, p, fallback = 0) {
  if (!nums.length) return fallback;
  const sorted = [...nums].sort((a, b) => a - b);
  const idx = Math.max(0, Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p)));
  return sorted[idx];
}

function dropMarginLineNumbers(items, pageWidth) {
  const checkEdge = pred => {
    const cands = items
      .filter(it => pred(it) && it.w < 36 && /^\d{1,5}$/.test(it.str.trim()))
      .sort((a, b) => b.y - a.y);
    if (cands.length < 5) return null;
    let inc = 0;
    for (let i = 1; i < cands.length; i++) {
      const prev = Number(cands[i - 1].str.trim());
      const cur = Number(cands[i].str.trim());
      if (cur > prev && cur - prev <= 6) inc++;
    }
    return inc >= Math.ceil((cands.length - 1) * 0.75) ? new Set(cands) : null;
  };
  const leftDrop = checkEdge(it => it.x < pageWidth * 0.12);
  const rightDrop = checkEdge(it => it.x > pageWidth * 0.88);
  if (!leftDrop && !rightDrop) return items;
  return items.filter(it => !(leftDrop && leftDrop.has(it)) && !(rightDrop && rightDrop.has(it)));
}

function assembleLineItems(lineItems) {
  const ordered = [...lineItems].sort((a, b) => a.x - b.x);
  let text = '';
  let prev = null;
  for (const cur of ordered) {
    const s = cur.str;
    if (!s) continue;
    if (!text) {
      text = s;
    } else if (cur.sup || /\s$/.test(text) || /^\s/.test(s) || /^[.,;:!?)\]\u201D\u2019]/.test(s)) {
      text += s;
    } else {
      const gap = cur.x - (prev.x + prev.w);
      text += (gap > Math.max(1.2, prev.h * 0.14) ? ' ' : '') + s;
    }
    prev = cur;
  }
  const cleanText = repairLigatures(text.replace(/\s+/g, ' ').trim());
  const left = ordered[0].x;
  const right = ordered.reduce((m, it) => Math.max(m, it.x + it.w), left);
  const y = medianOf(ordered.map(it => it.y), ordered[0].y);
  const h = medianOf(ordered.filter(it => !it.sup).map(it => it.h), ordered[0].h);
  return {text: cleanText, items: ordered, left, right, y, h};
}

function clusterVisualLines(rawItems, medianH) {
  const yTol = Math.max(3, medianH * 0.42);
  const sorted = [...rawItems].sort((a, b) => (b.y - a.y) || (a.x - b.x));
  const groups = [];
  for (const item of sorted) {
    let target = null;
    for (let i = groups.length - 1; i >= Math.max(0, groups.length - 4); i--) {
      if (Math.abs(item.y - groups[i].y) <= yTol) { target = groups[i]; break; }
    }
    if (target) {
      target.items.push(item);
    } else {
      groups.push({y: item.y, items: [item]});
    }
  }
  const lines = groups.map(g => assembleLineItems(g.items)).filter(l => l.text);
  // Re-attach isolated superscript numeric citation spans sitting just above a body line
  const merged = [];
  const consumed = new Set();
  for (let i = 0; i < lines.length; i++) {
    if (consumed.has(i)) continue;
    const line = lines[i];
    if (/^\d{1,3}(?:\s*[,\u2013\u2014-]\s*\d{1,3})*$/.test(line.text) && line.h < medianH * 0.88 && i + 1 < lines.length) {
      const below = lines[i + 1];
      const dy = line.y - below.y;
      if (dy > 0 && dy <= medianH * 0.82 && line.left >= below.left - 12 && line.left <= below.right + 24) {
        const supItems = line.items.map(it => ({...it, sup: true}));
        lines[i + 1] = assembleLineItems([...below.items, ...supItems]);
        consumed.add(i);
        continue;
      }
    }
    merged.push(line);
  }
  return merged;
}

function formatColumnLines(lines, medianH) {
  if (!lines.length) return [];
  const ordered = [...lines].sort((a, b) => b.y - a.y);
  const steps = [];
  for (let i = 1; i < ordered.length; i++) {
    const dy = ordered[i - 1].y - ordered[i].y;
    if (dy > medianH * 0.5 && dy < medianH * 3.2) steps.push(dy);
  }
  const medianStep = medianOf(steps, medianH * 1.25);
  const colLeft = percentileOf(ordered.map(l => l.left), 0.2, ordered[0].left);
  const colRight = percentileOf(ordered.map(l => l.right), 0.85, ordered[0].right);
  const colWidth = Math.max(60, colRight - colLeft);

  const out = [];
  for (let i = 0; i < ordered.length; i++) {
    const line = ordered[i];
    if (i > 0) {
      const prev = ordered[i - 1];
      const dy = prev.y - line.y;
      const bigGap = dy > medianStep * 1.36;
      const prevEnded = /[.!?。？！:"\u201D\u2019)\]]$/.test(prev.text);
      const indented = (line.left - colLeft) > Math.max(8, medianH * 0.85)
        && (prevEnded || prev.right < colRight - Math.max(18, colWidth * 0.08));
      const shortBreak = prev.right < colRight - Math.max(36, colWidth * 0.16)
        && prevEnded && /^[A-Z0-9\u00C0-\u024F\uAC00-\uD7A3]/.test(line.text);
      const sizeShift = line.h > medianH * 1.16 || prev.h > medianH * 1.16;
      if (bigGap || indented || shortBreak || sizeShift) out.push('');
    }
    out.push(line.text);
  }
  return out;
}

function layoutPageLines(rawItems, pageWidth = 612) {
  const list = Array.isArray(rawItems) ? rawItems : [];
  if (!list.length) return {hasCoords: false, groups: [], medianH: 10};
  const width = Number(pageWidth) > 100 ? Number(pageWidth) : 612;

  const positioned = [];
  let hasCoords = false;
  for (const item of list) {
    const str = String(item && item.str || '');
    if (!str.trim()) continue;
    if (item && Array.isArray(item.transform) && item.transform.length >= 6) {
      hasCoords = true;
      const x = Number(item.transform[4]) || 0;
      const y = Number(item.transform[5]) || 0;
      const txH = Math.hypot(Number(item.transform[2]) || 0, Number(item.transform[3]) || 0);
      const h = Math.max(4, Math.abs(Number(item.height) || txH || Number(item.transform[0]) || 10));
      const w = Math.max(0, Number(item.width) || (str.length * h * 0.48));
      positioned.push({str, x, y, w, h, sup: false, transform: item.transform});
    }
  }
  if (!hasCoords) return {hasCoords: false, groups: [], medianH: 10};

  const cleaned = dropMarginLineNumbers(positioned, width);
  if (!cleaned.length) return {hasCoords: true, groups: [], medianH: 10};
  const medianH = medianOf(cleaned.map(it => it.h), 10);
  const visualLines = clusterVisualLines(cleaned, medianH);
  if (!visualLines.length) return {hasCoords: true, groups: [], medianH};

  // Detect 2-column layout via center gutter gaps or vertically overlapping left/right columns
  const mid = width * 0.5;
  const minGap = Math.max(10, width * 0.018);
  const gutterMids = [];
  let leftOnly = 0, rightOnly = 0, crossing = 0;
  let leftMinY = Infinity, leftMaxY = -Infinity, rightMinY = Infinity, rightMaxY = -Infinity;

  for (const line of visualLines) {
    const items = line.items;
    let foundGutter = false;
    for (let i = 1; i < items.length; i++) {
      const aEnd = items[i - 1].x + items[i - 1].w;
      const bStart = items[i].x;
      const gap = bStart - aEnd;
      // A column gutter straddles the center band (including short left headings opposite a full right column!)
      if (gap >= minGap && aEnd <= width * 0.56 && bStart >= width * 0.44) {
        const clampedCenter = Math.max(width * 0.42, Math.min(width * 0.58, (aEnd + bStart) / 2));
        gutterMids.push(clampedCenter);
        foundGutter = true;
        break;
      }
    }
    if (!foundGutter) {
      if (line.right <= width * 0.54) {
        leftOnly++;
        leftMinY = Math.min(leftMinY, line.y);
        leftMaxY = Math.max(leftMaxY, line.y);
      } else if (line.left >= width * 0.46) {
        rightOnly++;
        rightMinY = Math.min(rightMinY, line.y);
        rightMaxY = Math.max(rightMaxY, line.y);
      } else {
        crossing++;
      }
    }
  }

  const totalSpanY = Math.max(1, Math.max(leftMaxY, rightMaxY) - Math.min(leftMinY, rightMinY));
  const overlapY = Math.max(0, Math.min(leftMaxY, rightMaxY) - Math.max(leftMinY, rightMinY));
  const isTwoCol = gutterMids.length >= 4
    || (leftOnly >= 5 && rightOnly >= 5 && (crossing / visualLines.length) < 0.25 && (overlapY / totalSpanY) > 0.22);

  if (!isTwoCol) return {hasCoords: true, groups: [{lines: visualLines, format: true}], medianH};

  const gutterX = gutterMids.length >= 4 ? medianOf(gutterMids, mid) : mid;
  const wide = [], leftCol = [], rightCol = [];
  for (const line of visualLines) {
    const items = line.items;
    let splitIdx = -1;
    for (let i = 1; i < items.length; i++) {
      const aEnd = items[i - 1].x + items[i - 1].w;
      const bStart = items[i].x;
      // Split whenever the horizontal gap straddles gutterX (handles short headings like "RESULTS" beside col 2!)
      if ((bStart - aEnd) >= Math.max(8, width * 0.014) && aEnd <= gutterX + 10 && bStart >= gutterX - 10) {
        splitIdx = i;
        break;
      }
    }
    if (splitIdx > 0) {
      const l = assembleLineItems(items.slice(0, splitIdx));
      const r = assembleLineItems(items.slice(splitIdx));
      if (l.text) leftCol.push(l);
      if (r.text) rightCol.push(r);
    } else if (line.right <= gutterX + 12) {
      leftCol.push(line);
    } else if (line.left >= gutterX - 12) {
      rightCol.push(line);
    } else {
      wide.push(line);
    }
  }

  wide.sort((a, b) => b.y - a.y);
  const groups = [];
  // Partition into horizontal bands separated by full-width spanning lines (Title, Abstract, full-width figures)
  const bounds = [Infinity, ...wide.map(w => w.y), -Infinity];
  for (let b = 0; b < bounds.length - 1; b++) {
    const topY = bounds[b];
    const botY = bounds[b + 1];
    const bandLeft = leftCol.filter(l => l.y < topY && l.y > botY);
    const bandRight = rightCol.filter(l => l.y < topY && l.y > botY);
    if (bandLeft.length) groups.push({lines: bandLeft, format: true});
    if (bandRight.length) groups.push({lines: bandRight, format: true});
    if (b < wide.length) groups.push({lines: [wide[b]], format: false});
  }
  return {hasCoords: true, groups, medianH};
}

export function orderPageLines(rawItems, pageWidth = 612) {
  const {hasCoords, groups} = layoutPageLines(rawItems, pageWidth);
  if (!hasCoords || !groups.length) return [];
  const out = [];
  for (const g of groups) {
    const ordered = g.format ? [...g.lines].sort((a, b) => b.y - a.y) : g.lines;
    for (const line of ordered) out.push(line);
  }
  return out;
}

export function orderPageItems(rawItems, pageWidth = 612) {
  const list = Array.isArray(rawItems) ? rawItems : [];
  if (!list.length) return '';
  const {hasCoords, groups, medianH} = layoutPageLines(list, pageWidth);

  // Fallback for minimal/synthetic items without PDF coordinates
  if (!hasCoords) {
    const lines = [];
    let cur = '';
    for (const item of list) {
      const str = String(item && item.str || '');
      cur += (cur && str && !/\s$/.test(cur) && !/^\s/.test(str) ? ' ' : '') + str;
      if (item && item.hasEOL) {
        if (cur.trim()) lines.push(cur.trim());
        cur = '';
      }
    }
    if (cur.trim()) lines.push(cur.trim());
    return lines.join('\n');
  }

  if (!groups.length) return '';
  if (groups.length === 1 && groups[0].format) {
    return formatColumnLines(groups[0].lines, medianH).join('\n');
  }

  const out = [];
  const pushBlock = lines => {
    if (!lines.length) return;
    if (out.length && out[out.length - 1] !== '') out.push('');
    out.push(...lines);
  };
  for (const g of groups) {
    pushBlock(g.format ? formatColumnLines(g.lines, medianH) : g.lines.map(l => l.text));
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/* ---------- Where in the article a reader is ---------- */
/* In the words, and not in how far down: the same text is another height without its figures, with them drawn and in another size of letters,
   and the words Zotero has of it are broken into other paragraphs than the PDF's. Letters only, for a number between them is a citation in
   the one and gone in the other. */
const lettersOf = text => String(text || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}]+/gu, '');
const PLACE = 60;
/* The words from `share` of this paragraph on, and as much of what comes `next` as they want; at the very end of it all, some of those before. */
export function placeWords(text, share = 0, next = () => '') {
  let all = lettersOf(text);
  const at = Math.max(0, Math.min(1, Number(share) || 0)) * all.length;
  for (let more = '-'; all.length < at + PLACE && more;) { more = next(); all += lettersOf(more); }
  const from = Math.max(0, Math.min(Math.floor(at), all.length - PLACE));
  return {words: all.slice(from, from + PLACE), past: Math.round((at - from) * 100) / 100};
}
/* Which of these paragraphs ({text, page}) they are in now and what share of it is before them; of several, the one nearest the page they
   were on. Half of them will do: the other half may be on the far side of a legend in this one. */
export function findPlace(paragraphs, {words = '', past = 0, page = 1} = {}) {
  const starts = [];
  let all = '';
  for (const {text} of paragraphs) { starts.push(all.length); all += lettersOf(text); }
  const inside = at => { let i = starts.length - 1; while (i > 0 && starts[i] > at) i--; return i; };
  for (const [from, to] of words.length < PLACE ? [[0, words.length]] : [[0, PLACE], [0, PLACE / 2], [PLACE / 2, PLACE]]) {
    const some = words.slice(from, to);
    let best = null;
    for (let at = some ? all.indexOf(some) : -1; at >= 0; at = all.indexOf(some, at + 1)) {
      const far = Math.abs((Number(paragraphs[inside(at)].page) || 1) - page);
      if (!best || far < best.far) best = {at, far};
    }
    if (!best || (some.length < words.length && best.far > 2)) continue;
    const at = Math.max(0, best.at - from + past), i = inside(at), size = (i + 1 < starts.length ? starts[i + 1] : all.length) - starts[i];
    return {at: i, share: size ? Math.min(1, (at - starts[i]) / size) : 0};
  }
  return null;
}

/* ---- Automatic Mobile Article Builder & Inline Rich Tokenization ---------------------------- */
const ART_FURNITURE = [
  /^\s*\d{1,4}\s*$/,
  /^\s*(?:page\s+)?\d{1,4}\s*(?:of|\/)\s*\d{1,4}\s*$/i,
  /^\s*this content downloaded/i,
  /^\s*(?:https?:\/\/|www\.|doi:)\S*\s*$/i,
  /^\s*(?:see discussions|citations:?\s*\d+|reads\s*\d+)\s*$/i,
  /^\s*author manuscript\b/i,
  /^\s*\[?(?:e|pre)?print\]?\s*$/i,
  /^\s*check for updates\s*$/i,
  /^\s*(?:received|accepted|revised|published(?:\s+online)?|available online)\s*[:,]?\s*(?:\d|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i,
  /^\s*keywords?\s*[:：]/i,
  /^\s*\*?\s*(?:e-?mail|correspondence|corresponding author|lead contact)\s*[:.]/i,
  /^\s*\d{0,2}\s*these authors (?:contributed|jointly)/i
];
const ART_STAMP = [
  /downloaded\s+from/i,
  /all rights reserved/i, /©|\(c\)\s*\d{4}|ª\s*\d{4}/,
  /creativecommons\.org/i, /\bHHS Public Access\b/i,
  /1234567890\(\)/,
  /\|\s*(?:doi:|www\.|https?:\/\/)/i,
  /\blicen[cs]e information\b/i, /\bexclusive licensee\b/i,
  /bioRxiv preprint doi:/i, /medRxiv preprint doi:/i,
  /not certified by peer review/i,
  /\b(?:vol\.?\s*\d+\s*[|·, ]+\s*(?:no\.?\s*\d+|\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)))/i,
  /^\s*(?:nature(?:\s+(?:biotechnology|methods|microbiology|communications|genetics|medicine|reviews))?|science|cell|pnas|nucleic acids research|annual review of [a-z]+)\b[^.!?]{0,90}$/i,
  /\belsevier\s+inc\b|\bspringer\s+nature\b|\bpublished by oxford university press\b/i,
  /\b\d{1,3}\s+of\s+\d{1,3}\s*$/i
];
const ART_FRONT = [
  /\b[\w.%+-]+@[\w.-]+\.[a-z]{2,}\b/i,
  /\borcid\.org\b/i,
  /^\s*(?:received|accepted|revised|published(?:\s+online)?|available online)\s*[:,]?\s*\d/i,
  /^\s*(?:keywords?|key words|subject (?:areas|terms)|abbreviations)\s*[:：]/i,
  /^\s*(?:doi|https?:\/\/doi\.org)\b/i,
  /^\s*\d{0,2}\s*(?:department|institute|institut|laborator(?:y|ies)|school|college|faculty|division|centre|center|graduate school|university|hospital|core facilities)\b/i,
  /^\s*\d{0,2}\s*(?:these authors|corresponding author|correspondence|present address|e-?mail)\b/i,
  /^\s*\*?\s*correspondence\s*(?:and requests|to|:)/i,
  /[†‡§¶]\s*,|\b(?:USA|UK|Germany|Israel|Switzerland|Scotland|Estonia|India|Japan|China|Korea|France|Netherlands|Sweden|Denmark|Canada|Australia)\s*$/
];
const ART_LICENCE = /\b(?:creative\s+commons|this article is licensed under|open access this article|the images or other third[- ]party material|permits use, sharing|no changes were made|copyright holder for this preprint)\b/i;
const ART_CAPTION_RE = /^\s*(?:(?:supplementary|supplemental|extended\s+data|supporting|source\s+data)\s+)?(?:fig(?:ure)?s?|table|box|scheme|chart|plate)\s*\.?\s*(?:s\s*)?\d+[a-z]?(?:\s*[.:|)\]–—-]|\s+[A-Z\u00C0-\u024F(]|\s*$)/i;
const ART_BACK_RE = /^\s*(?:\d+\.?\s*)?(acknowledge?ments?|author contributions?|competing interests?|conflicts? of interest|data availability|code availability|supplementary (?:information|material)|funding|ethics|reporting summary|감사의 글)\s*:?\s*$/i;
const ART_MAJOR_HEAD = /^(?:(?:\d+(?:\.\d+){0,2}|[IVX]+)[.)]?\s+)?(abstract|summary|introduction|background|related work|results?(?:\s+and\s+discussion)?|discussion|conclusions?|limitations?|methods?|materials\s+and\s+methods|experimental(?:\s+procedures)?|star\s+methods|초록|서론|방법|결과|논의|결론)\s*[:.]?\s*$/iu;
const ART_POST_REF_HEAD = /^(?:(?:\d+(?:\.\d+){0,2}|[IVX]+)[.)]?\s+)?(methods?|materials\s+and\s+methods|experimental(?:\s+procedures)?|star\s+methods|방법)\s*[:.]?\s*$/iu;

const normEdge = line => String(line || '').replace(/\d+/g, '#').replace(/\s+/g, ' ').trim().toLowerCase();

function repeatedEdgeLines(pages) {
  if (pages.length < 2) return new Set();
  const few = pages.length < 4;
  const seen = new Map();
  pages.forEach(({text}, at) => {
    const lines = String(text || '').split('\n').map(l => l.trim()).filter(Boolean);
    const edges = new Set([...lines.slice(0, 4), ...lines.slice(-4)]);
    for (const line of edges) {
      if (line.length > 160 || (line.length > 90 && /[.!?]$/.test(line))) continue;
      const key = normEdge(line);
      if (!key || key.length < 4 || ART_MAJOR_HEAD.test(line)) continue;
      if (!seen.has(key)) seen.set(key, new Set());
      seen.get(key).add(at);
    }
  });
  const out = new Set();
  for (const [key, where] of seen) {
    if (few) { if (where.size === pages.length && key.length <= 60 && !/[.!?]$/.test(key)) out.add(key); }
    // Share 0.28 catches alternating odd/even running headers even when cover/ref pages omit them.
    else if (where.size >= Math.max(3, Math.ceil(pages.length * 0.28))) out.add(key);
  }
  return out;
}

function isAuthorBlock(line) {
  if (/[†‡§¶]/.test(line) && /,/.test(line) && !/[.!?]\s/.test(line)) return true;
  if (/[.!?]$/.test(line) && hasProse((line.match(WORDS) || []).filter(word => !BETWEEN_NAMES.test(word)))) return false;
  const names = (line.match(/\p{Lu}\p{L}{1,}\s*\d{1,2}(?:\s*,\s*\d{1,2})*/gu) || []).length;
  const commas = (line.match(/,/g) || []).length;
  const stops = (line.match(/[.!?]\s/g) || []).length;
  return (names >= 3 && (commas >= 2 || /\s&\s|\band\b/.test(line)) && stops === 0)
    || (names >= 4 && commas >= 4 && stops === 0);
}

function isGarbledText(text) {
  const s = String(text || '').replace(/\s+/g, '');
  if (s.length < 40) return false;
  const weird = (s.match(/[$%^*_+={}<>~\\|`'"#@!?()[\]]/g) || []).length;
  const letters = (s.match(/[A-Za-z\u00C0-\u024F\uAC00-\uD7A3]/g) || []).length;
  return (weird / s.length) > 0.16 || (letters / s.length) < 0.55;
}

function looksLikeDiagramNoise(text) {
  const s = String(text || '').trim();
  if (!s) return true;
  if (isGarbledText(s)) return true;
  // Pure DNA/RNA sequence or numeric table rows without prose sentences
  if (/^[ACGTUNacgtun\s\d'′’35-]+$/.test(s)) return true;
  const words = s.split(/\s+/).filter(Boolean);
  if (words.length >= 4 && !/[.!?。？！]/.test(s)) {
    const codeLike = words.filter(w =>
      (/^[A-Z0-9][A-Za-z0-9_/-]{0,16}$/.test(w) && (/\d/.test(w) || /[A-Z]{2,}/.test(w) || /[a-z][A-Z]/.test(w)))
    ).length;
    if (codeLike / words.length >= 0.55 && s.length < 220) return true;
  }
  return false;
}

function dehyphenateLines(lines) {
  return lines.join('\n')
    .replace(/(\p{Ll})-\n(\p{Ll})/gu, '$1$2')
    .replace(/(\p{L})\n(?=\p{L})/gu, '$1 ')
    .replace(/\n+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function isArtJunk(line, repeats) {
  if (!line) return true;
  if (ART_FURNITURE.some(re => re.test(line))) return true;
  if (line.length <= 220 && ART_STAMP.some(re => re.test(line))) return true;
  if (repeats.has(normEdge(line))) return true;
  return false;
}

function looksLikeSubheading(line, nextBlock = '') {
  if (!line || line.length < 12 || line.length > 92) return false;
  if (!/^[A-Z0-9\u00C0-\u024F\uAC00-\uD7A3]/.test(line)) return false;
  if (/[.,;!?:\-\u2013\u2014®©ª†‡§¶]$/.test(line)) return false;
  if (/[®©ª†‡§¶]|https?:\/\/|doi\.org|et\s+al\.?/i.test(line)) return false;
  // Reject bare trailing page numbers ("Running Title 3"), mid-line sentences, or unclosed parens
  if (/\s+\d{1,3}$/.test(line) || /[.!?]\s+[A-Z]/.test(line)) return false;
  if ((line.match(/\(/g) || []).length !== (line.match(/\)/g) || []).length) return false;
  if (ART_CAPTION_RE.test(line)) return false;
  if (ART_FRONT.some(re => re.test(line))) return false;
  if (isAuthorBlock(line)) return false;
  if (isGarbledText(line)) return false;
  // A line whose next block continues in lowercase is a split paragraph, never a subheading
  if (nextBlock && /^[a-z,;)\]]/.test(nextBlock.trim())) return false;
  // Reject prose lines carrying inline citations, figure mentions, journal citations, finite clauses, or dangling words
  if (/\[\d|\((?:fig|table)\b|\b(?:vol\.?|pp\.?|19\d\d|20\d\d)\b/i.test(line) || /[a-z]\d{1,3}[,\u2013\u2014-]\d/.test(line)) return false;
  if (/\b(?:the|a|an|of|to|in|for|with|by|from|that|which|and|or|via|as|at|on|is|are|was|were|both|into|enabling|measuring|including|using|showing|containing|indicating|associated)$/i.test(line)) return false;
  if (/\b(?:in\s+this\s+(?:study|review|work|paper)|we\s+(?:identified|address|show|found|describe|report|present|demonstrate|developed|investigated|used)|has\s+become|has\s+been|have\s+been|was\s+[a-z]+ed|were\s+[a-z]+ed|can\s+be|could\s+be|will\s+be|should\s+be|involves\s+modified|recently-introduced)\b/i.test(line)) return false;
  if (/,\s+[A-Z][a-z]+\s+[a-z]+/.test(line)) return false;
  // Reject repeated chart/axis label phrases ("DAAO activity (with phages) DAAO activity (with phages)")
  if (/^(.{10,36})\s+\1/i.test(line)) return false;
  const words = line.split(/\s+/).filter(Boolean);
  const numbered = /^\d+(?:\.\d+){1,3}\.?\s+(?:\|\s*)?[A-Za-z\uAC00-\uD7A3]/.test(line);
  if (!numbered && (words.length < 3 || words.length > 14)) return false;
  if (numbered && (words.length < 2 || words.length > 16)) return false;
  // Reject DNA motifs, gene-code lists, or numeric table rows
  if (!/[A-Za-z\uAC00-\uD7A3]{3,}/.test(line)) return false;
  if (/^(?:[A-Za-z]\s+){2,}[A-Za-z]$/.test(line)) return false;
  const realWords = words.filter(w => /^[A-Za-z\u00C0-\u024F\uAC00-\uD7A3][a-z\u00C0-\u024F\uAC00-\uD7A3'-]{2,}$/.test(w)).length;
  const longProseWords = words.filter(w => /^[A-Za-z\u00C0-\u024F\uAC00-\uD7A3][a-z\u00C0-\u024F\uAC00-\uD7A3'-]{3,}$/.test(w)).length;
  const codeWords = words.filter(w =>
    /^[A-Z0-9][A-Za-z0-9_/-]{1,}$/.test(w) && (/\d/.test(w) || /^[A-Z]{2,}$/.test(w) || /[a-z][A-Z]/.test(w))
  ).length;
  if (!numbered && (realWords < 2 || longProseWords < 1 || (codeWords / words.length) >= 0.4)) return false;
  return true;
}

export function buildArticle(pageTexts, {
  title = '', authors = '', venue = '', year = '', abstract = '', guide = null, readablePaper = null
} = {}) {
  const pages = [...(pageTexts instanceof Map
    ? pageTexts.entries()
    : Array.isArray(pageTexts)
      ? pageTexts.map((t, i) => [i + 1, t])
      : Object.entries(pageTexts || {}).map(([k, v]) => [Number(k), v]))]
    .filter(([p, txt]) => Number.isFinite(p) && p >= 1 && txt != null)
    .map(([page, text]) => ({page, text: normalizeRun(text).text.replace(/\r/g, '')}))
    .sort((a, b) => a.page - b.page);

  const figs = (guide && Array.isArray(guide.figures)) ? guide.figures : [];
  const outlineByPage = new Map();
  for (const o of ((guide && guide.outline) || [])) {
    const key = String(o.heading || '').trim().toLowerCase();
    if (!key) continue;
    if (!outlineByPage.has(o.page)) outlineByPage.set(o.page, []);
    outlineByPage.get(o.page).push({...o, key});
  }
  const figPages = new Set();
  for (const f of figs) {
    if (f.page) figPages.add(f.page);
    if (f.captionPage) figPages.add(f.captionPage);
  }
  const refPages = (guide && guide.refPages instanceof Set) ? guide.refPages : new Set();

  const sections = [];
  const ensureSection = (heading, page, level = 1) => {
    const cur = sections[sections.length - 1];
    if (cur && !cur.blocks.length && !cur.heading && !heading) return cur;
    const sec = {id: `art-sec-${sections.length}`, heading, level, page, blocks: []};
    sections.push(sec);
    return sec;
  };
  let curSec = ensureSection('', 1, 1);
  let blockSeq = 0;

  const repeats = repeatedEdgeLines(pages);
  const abstractParts = [];
  let inRefs = false, inBack = false, inAbstract = false, started = false;
  let garbledBlocks = 0, inspectedBlocks = 0;
  const titlePrefix = String(title || '').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 36);

  for (const {page, text} of pages) {
    // Pure figure/caption pages (e.g. end-of-preprint artwork pages) render inline as figure cards instead
    const rawBlocks = text.split(/\n\s*\n/).map(b => b.trim()).filter(Boolean);
    if (figPages.has(page) && !refPages.has(page)) {
      const proseChars = rawBlocks
        .filter(b => !ART_CAPTION_RE.test(b) && !/^(?:[A-Za-z0-9]\s+){1,12}[A-Za-z0-9]?$/.test(b))
        .reduce((n, b) => n + (b.length >= 120 ? b.length : 0), 0);
      if (proseChars < 240) continue;
    }

    for (let bi = 0; bi < rawBlocks.length; bi++) {
      const block = rawBlocks[bi];
      const nextBlock = rawBlocks[bi + 1] || '';
      const rawLines = block.split('\n')
        .map(l => l.trim().replace(/^\d{1,5}\s+(?=[A-Za-z\u00C0-\u024F\uAC00-\uD7A3([])/, ''))
        .filter(Boolean);
      const kept = [];
      for (const line of rawLines) {
        if (isArtJunk(line, repeats)) continue;
        if (!started && (isAuthorBlock(line) || (line.length <= 360 && ART_FRONT.some(re => re.test(line))))) continue;
        kept.push(line);
      }
      if (!kept.length) continue;

      // Split a major section heading glued to line 1 of a multi-line block (e.g. Nature "Results\nDiscovery of...")
      if (kept.length > 1 && kept[0].length < 80) {
        const firstLine = kept[0];
        if (isRefHeading(firstLine)) { inRefs = true; inBack = false; inAbstract = false; continue; }
        if (ART_BACK_RE.test(firstLine)) { inBack = true; inAbstract = false; continue; }
        if (inRefs && ART_POST_REF_HEAD.test(firstLine)) {
          inRefs = false; inBack = false; inAbstract = false; started = true;
          const cleanHead = firstLine.replace(/^(?:\d+(?:\.\d+)*|[IVX]+)[.)]?\s+/, '').replace(/[:.]\s*$/, '');
          curSec = ensureSection(cleanHead, page, 1);
          kept.shift();
        } else if (ART_MAJOR_HEAD.test(firstLine)) {
          inRefs = false; inBack = false; started = true;
          const cleanHead = firstLine.replace(/^(?:\d+(?:\.\d+)*|[IVX]+)[.)]?\s+/, '').replace(/[:.]\s*$/, '');
          if (/^(?:abstract|summary|초록)$/i.test(cleanHead)) inAbstract = true;
          else { inAbstract = false; curSec = ensureSection(cleanHead, page, 1); }
          kept.shift();
        }
      }

      // Single-line section headings & transitions
      if (kept.length === 1 && kept[0].length < 120) {
        const head = kept[0];
        if (isRefHeading(head)) { inRefs = true; inBack = false; inAbstract = false; continue; }
        if (ART_BACK_RE.test(head)) { inBack = true; inAbstract = false; continue; }
        if (inRefs && ART_POST_REF_HEAD.test(head)) {
          inRefs = false; inBack = false; inAbstract = false; started = true;
          const cleanHead = head.replace(/^(?:\d+(?:\.\d+)*|[IVX]+)[.)]?\s+/, '').replace(/[:.]\s*$/, '');
          curSec = ensureSection(cleanHead, page, 1);
          continue;
        }
        if (ART_MAJOR_HEAD.test(head)) {
          inRefs = false; inBack = false; started = true;
          const cleanHead = head.replace(/^(?:\d+(?:\.\d+)*|[IVX]+)[.)]?\s+/, '').replace(/[:.]\s*$/, '');
          if (/^(?:abstract|summary|초록)$/i.test(cleanHead)) {
            inAbstract = true;
          } else {
            inAbstract = false;
            curSec = ensureSection(cleanHead, page, 1);
          }
          continue;
        }
        const pageOutlines = outlineByPage.get(page) || [];
        const matchedOut = pageOutlines.find(o => o.key === head.toLowerCase().replace(/[:.]\s*$/, ''));
        if (matchedOut && !isRefHeading(head) && !ART_BACK_RE.test(head)) {
          inRefs = false; inBack = false; inAbstract = false; started = true;
          curSec = ensureSection(matchedOut.heading, page, matchedOut.level || 1);
          continue;
        }
        if (started && !inRefs && !inBack && looksLikeSubheading(head, nextBlock)) {
          inAbstract = false;
          curSec = ensureSection(head, page, 2);
          continue;
        }
      }

      if (inRefs || inBack) continue;

      // Cut figure caption tail sharing a block with prose above it
      const capCut = kept.findIndex((line, i) => i > 0 && ART_CAPTION_RE.test(line));
      if (capCut > 0) kept.length = capCut;
      if (!kept.length) continue;

      const joined = dehyphenateLines(kept);
      if (joined.length >= 40) {
        inspectedBlocks++;
        if (isGarbledText(joined)) { garbledBlocks++; continue; }
      }
      if (joined.length < 2 || !/[A-Za-z\u00C0-\u024F\uAC00-\uD7A3]{2,}/.test(joined)) continue;
      if (looksLikeDiagramNoise(joined)) continue;
      if (ART_CAPTION_RE.test(joined)) continue;
      if (joined.length <= 1200 && ART_LICENCE.test(joined)) continue;
      if (!started && (isAuthorBlock(joined) || (joined.length <= 720 && ART_FRONT.some(re => re.test(joined))))) continue;
      if (page === 1 && titlePrefix.length >= 16 && joined.toLowerCase().startsWith(titlePrefix)) continue;

      if (inAbstract) {
        // End abstract automatically if we moved onto page 2 and already captured a substantial abstract
        if (page > 1 && abstractParts.join(' ').length > 260) {
          inAbstract = false;
        } else {
          abstractParts.push(joined);
          continue;
        }
      }

      // Heal paragraphs split across a column or page boundary (before short-fragment filtering)
      const prev = curSec.blocks[curSec.blocks.length - 1];
      if (prev && (page - prev.page) <= 1
        && !/[.!?。？！:"\u201D\u2019)\]]$/.test(prev.text)
        && /^[a-z,;)\]]/.test(joined)) {
        prev.text = prev.text.endsWith('-') && /^[a-z]/.test(joined)
          ? prev.text.slice(0, -1) + joined
          : `${prev.text} ${joined}`;
        continue;
      }

      if (joined.length < 20 || !/[A-Za-z\u00C0-\u024F\uAC00-\uD7A3]{3,}/.test(joined)) continue;
      if (joined.length > 100 || /[.!?。？！]\s/.test(joined)) started = true;
      curSec.blocks.push({id: `art-p-${blockSeq++}`, text: joined, page, figuresAfter: []});
    }
  }

  // Keep non-empty sections AND parent level-1 headings (e.g. "RESULTS") immediately followed by child subsections
  let cleanSections = [];
  for (let i = 0; i < sections.length; i++) {
    const s = sections[i];
    if (s.blocks.length > 0) { cleanSections.push(s); continue; }
    if (s.level === 1 && s.heading) {
      let hasChild = false;
      for (let j = i + 1; j < sections.length; j++) {
        if (sections[j].level <= 1) break;
        if (sections[j].blocks.length > 0) { hasChild = true; break; }
      }
      if (hasChild) cleanSections.push(s);
    }
  }
  let finalAbstract = abstractParts.join('\n\n').trim() || repairLigatures(String(abstract || '')).replace(/\s+/g, ' ').trim();
  // Nature-family articles omit an explicit "Abstract" heading: promote the page-1 lead summary before Results/Intro
  if (!finalAbstract && cleanSections.length >= 2 && !cleanSections[0].heading && cleanSections[0].page === 1
    && cleanSections[0].blocks.length >= 1 && classifyMajorSection(cleanSections[1].heading)) {
    const firstBlock = cleanSections[0].blocks[0];
    if (firstBlock && firstBlock.page === 1 && firstBlock.text.length >= 220 && firstBlock.text.length <= 2200
      && !/[†‡§¶]|@/.test(firstBlock.text)) {
      finalAbstract = firstBlock.text;
      cleanSections[0].blocks.shift();
      if (!cleanSections[0].blocks.length) cleanSections.shift();
    }
  }

  // Fallback to Zotero readablePaper when PDF text extraction yielded no body (e.g. offline/PDF unavailable)
  const countWords = secs => secs.reduce((n, s) =>
    n + s.blocks.reduce((m, b) => m + (b.text.match(/\S+/g) || []).length, 0), 0);

  if (countWords(cleanSections) < 35 && readablePaper && Array.isArray(readablePaper.sections) && readablePaper.sections.length) {
    cleanSections = [];
    blockSeq = 0;
    for (const sec of readablePaper.sections) {
      const blocks = [];
      let buf = [], bufPage = sec.page || 1;
      const flush = () => {
        if (!buf.length) return;
        blocks.push({id: `art-p-${blockSeq++}`, text: buf.join(' '), page: bufPage, figuresAfter: []});
        buf = [];
      };
      for (const s of sec.sentences || []) {
        if (!s || !s.text) continue;
        if (buf.length && (buf.length >= 4 || (s.page && s.page !== bufPage && buf.length >= 2))) flush();
        if (!buf.length) bufPage = s.page || sec.page || 1;
        buf.push(s.text);
      }
      flush();
      if (/^(?:abstract|summary|초록)$/i.test(String(sec.heading || '').trim())) {
        if (!finalAbstract && blocks.length) finalAbstract = blocks.map(b => b.text).join('\n\n');
        continue;
      }
      if (blocks.length) {
        cleanSections.push({id: `art-sec-${cleanSections.length}`, heading: sec.heading || '', level: 1, page: sec.page || 1, blocks});
      }
    }
  }

  // Avoid duplicating the abstract as the very first untitled paragraph
  if (finalAbstract && cleanSections.length && !cleanSections[0].heading && cleanSections[0].blocks.length) {
    const lead = cleanSections[0].blocks[0].text.slice(0, 80).toLowerCase();
    if (lead.length >= 30 && finalAbstract.toLowerCase().includes(lead)) {
      cleanSections[0].blocks.shift();
      if (!cleanSections[0].blocks.length) cleanSections.shift();
    }
  }

  // Attach each figure/table card right after the FIRST paragraph that mentions it
  const placedFigs = new Set();
  for (const sec of cleanSections) {
    for (const block of sec.blocks) {
      for (const hit of mentionSpans(block.text, {tables: true})) {
        const matched = matchMention(figs, hit);
        if (matched && !placedFigs.has(matched.id)) {
          placedFigs.add(matched.id);
          block.figuresAfter.push(matched);
        }
      }
    }
  }
  const trailingFigures = figs.filter(f => !placedFigs.has(f.id));

  // If a large share of the PDF's text layer had broken font encoding (e.g. corrupt ToUnicode CMap),
  // fall back to original PDF view rather than showing a patchy article with missing body paragraphs.
  const corruptFont = inspectedBlocks >= 8 && (garbledBlocks / inspectedBlocks) >= 0.35;
  const bodyWords = corruptFont ? 0 : countWords(cleanSections);
  const absWords = corruptFont ? 0 : (finalAbstract.match(/\S+/g) || []).length;
  const words = bodyWords + absWords;
  const totalBlocks = corruptFont ? 0 : cleanSections.reduce((n, s) => n + s.blocks.length, 0);
  const hasBody = !corruptFont && (totalBlocks >= 2 || bodyWords >= 12 || (totalBlocks >= 1 && words >= 12));

  return {
    meta: {
      title: String(title || '').trim(),
      authors: String(authors || '').trim(),
      venue: String(venue || '').trim(),
      year: String(year || '').trim(),
      words,
      minutes: Math.max(1, Math.round(words / 220)),
      pages: pages.length || (readablePaper && readablePaper.stats ? readablePaper.stats.pages : 0)
    },
    abstract: finalAbstract,
    sections: cleanSections,
    trailingFigures,
    hasBody
  };
}

/* `page`: the one the paragraph begins on. One of the first page is held against what that says, and against itself, for it can go on overleaf. */
export function tokenizeParagraph(text, guide, page = 0) {
  const source = String(text || '');
  if (!source) return [];
  const figs = (guide && Array.isArray(guide.figures)) ? guide.figures : [];
  const refs = (guide && Array.isArray(guide.references)) ? guide.references : [];
  if (!figs.length && !refs.length) return [{type: 'text', text: source}];
  const first = page === 1 && guide.prose, prose = first && {said: first.said + proseOfPage(source).said, named: first.named};

  const spans = [];
  if (figs.length) {
    for (const hit of mentionSpans(source, {tables: true})) {
      const matched = matchMention(figs, hit);
      if (!matched) continue;
      spans.push({start: hit.start, end: hit.end, type: 'fig', text: hit.text, id: matched.id, label: hit.text, prio: 2});
    }
  }
  if (refs.length) {
    for (const hit of citationSpans(source, refs)) {
      spans.push({start: hit.start, end: hit.end, type: 'cite', text: hit.text, refIds: hit.refIds, sup: false, prio: 1});
    }
    const byNum = new Map(refs.filter(r => r.num > 0).map(r => [r.num, r]));
    const maxNum = refs.reduce((m, r) => Math.max(m, r.num || 0), 0);
    if (maxNum > 0) {
      const glued = /([A-Za-z)\u201D\u2019])(\d{1,3}(?:[,\u2013\u2014-]\d{1,3})*)(?=[.,;:!?)]*(?:\s|$))/g;
      let gm;
      while ((gm = glued.exec(source))) {
        const numStart = gm.index + gm[1].length;
        const numEnd = numStart + gm[2].length;
        const prev = source.slice(Math.max(0, gm.index - 18), numStart);
        const next = source.slice(numEnd, numEnd + 6);
        if (!isSafeSupContext(gm[2], prev, maxNum, next)) continue;
        const wordBefore = /([A-Za-z]+)$/.exec(prev);
        if (wordBefore && wordBefore[1].length <= 4 && /^\d+$/.test(gm[2])) continue;
        if (prose && !inSentence(prose, source.slice(0, numStart))) continue;
        const nums = expandNumericList(gm[2], maxNum).filter(n => byNum.has(n));
        if (!nums.length) continue;
        spans.push({
          start: numStart, end: numEnd, type: 'cite', text: gm[2],
          refIds: nums.map(n => byNum.get(n).id), sup: true, prio: 0
        });
      }
    }
  }
  if (!spans.length) return [{type: 'text', text: source}];

  spans.sort((a, b) => (a.start - b.start) || (b.prio - a.prio) || ((b.end - b.start) - (a.end - a.start)));
  const tokens = [];
  let cursor = 0;
  for (const sp of spans) {
    if (sp.start < cursor) continue;
    if (sp.start > cursor) tokens.push({type: 'text', text: source.slice(cursor, sp.start)});
    tokens.push(sp);
    cursor = sp.end;
  }
  if (cursor < source.length) tokens.push({type: 'text', text: source.slice(cursor)});
  return tokens;
}

/* ---- Research Team Affiliations (OpenAlex JSON + Page-1 Fulltext Fallback) ------------------ */
const COUNTRY_HINTS = [
  [/\b(?:united states(?: of america)?|u\.?s\.?a\.?)\b/i, 'US'],
  [/\b(?:united kingdom|u\.?k\.?|(?<!new\s+)england|scotland|wales|northern ireland)\b/i, 'GB'],
  [/\b(?:south korea|republic of korea|korea)\b/i, 'KR'],
  [/\b(?:germany|deutschland)\b/i, 'DE'],
  [/\bfrance\b/i, 'FR'],
  [/\bjapan\b/i, 'JP'],
  [/\b(?:china|p\.?r\.?\s*china)\b/i, 'CN'],
  [/\bswitzerland\b/i, 'CH'],
  [/\bisrael\b/i, 'IL'],
  [/\bcanada\b/i, 'CA'],
  [/\baustralia\b/i, 'AU'],
  [/\b(?:netherlands|the netherlands)\b/i, 'NL'],
  [/\bsweden\b/i, 'SE'],
  [/\bdenmark\b/i, 'DK'],
  [/\bspain\b/i, 'ES'],
  [/\bitaly\b/i, 'IT'],
  [/\bsingapore\b/i, 'SG'],
  [/\bindia\b/i, 'IN'],
  [/\bbelgium\b/i, 'BE'],
  [/\baustria\b/i, 'AT'],
  [/\bnorway\b/i, 'NO'],
  [/\bfinland\b/i, 'FI'],
  [/\bbrazil\b/i, 'BR'],
  [/\bireland\b/i, 'IE'],
  [/\btaiwan\b/i, 'TW']
];
const AFF_INST_RE = /\b(?:university|universit[éä]|institute|institut|department|school\s+of|college\s+of|faculty\s+of|division\s+of|centre\s+(?:for|of)|center\s+(?:for|of)|laborator(?:y|ies)(?!-)|hospital|clinic|academy\s+of|consortium|biolabs|max\s+planck|broad\s+institute|wellcome\s+sanger|cnrs|inserm|eth\s+zurich|embl|caltech|scripps|pasteur|weizmann|riken|kaist|postech|howard\s+hughes|fred\s+hutchinson|key\s+laboratory|research\s+cent(?:er|re)|research\s+institute|medical\s+cent(?:er|re)|cancer\s+cent(?:er|re)|genoscope|graduate\s+school)\b/i;
const AFF_STOP_RE = /^\s*(?:abstract|summary|introduction|background|keywords?|key words|significance|highlights|correspondence|communicating authors?|\*\s*correspond|#\s*these authors|these authors contributed|present address|e-?mail|received|accepted|results|check for updates)\b/i;
const AFF_SKIP_RE = /\b(?:biorxiv preprint|medrxiv preprint|copyright holder|all rights reserved|creative commons|cc-by|not certified by peer review|https?:\/\/doi\.org|downloaded\s+(?:from|at|by)|exclusive\s+licen[cs]e|published\s+(?:under|by|online)|check\s+for\s+updates|open\s+access|edited\s+by|reviewed\s+by|reviewers?\s*:|communicated\s+by|academic\s+editor|handling\s+editor|nature\s+(?:microbiology|biotechnology|communications|genetics|medicine|methods|reviews))\b|[©®ª]|[\w.%+-]+@[\w.-]+\.[a-z]{2,}/i;
const AFF_PROSE_RE = /\b(?:we\s+(?:show|found|demonstrate|report|present|identified|developed|characterized|describe|investigated|discovered|engineered|analyzed)|here,\s*we|although|however|whereas|therefore|furthermore|nevertheless|consisting\s+of|respectively|conventional\s+genome|broad\s+range\s+of|to\s+regions\s+where|the\s+active\s+site|could\s+be\s+removed|using\s+different|is\s+a\s+|are\s+a\s+|was\s+used|were\s+used|has\s+been|have\s+been)\b/i;
const AFF_SPLIT_COUNTRY_RE = /\b(USA|U\.S\.A\.|United States|UK|U\.K\.|United Kingdom|P\.?R\.?\s*China|China|Japan|Germany|France|Republic of Korea|South Korea|Korea|Canada|Australia|Switzerland|Israel|Netherlands|Sweden|Denmark|Spain|Italy|Singapore|India|Taiwan)\b[.;,]?\s+(?:(?:and|&)\s+)?(?=\d{1,2}\s*[A-Z\u00C0-\u024F])/g;
const AFF_TAIL_CUT_RE = /(?:\s*[†‡§¶*#]?\s*(?:these\s+authors\s+contributed|corresponding\s+author|correspondence|present\s+address|the\s+authors\s+declare|tel\.?\s*\(?[\d+]|\(received\b|received\s+(?:for\s+review\s+)?\d|accepted\s+\d|published\b)[\s\S]*)$/i;

function inferCountry(line) {
  for (const [re, code] of COUNTRY_HINTS) if (re.test(line)) return code;
  return '';
}

/* Detect and strip confirmed bioRxiv/manuscript sequential margin line numbers on page 1
   (e.g. "10 Affiliations", "11 1DNA-Protein ... Faculty of 12 Health ...", "21 7New England ... 240 County Road").
   Only strips numbers that belong to the monotonic margin sequence (never real street/postal numbers like 240). */
function stripPage1MarginLineNumbers(pageText) {
  const lines = String(pageText || '').replace(/\r/g, '').split('\n');
  const tagged = lines.map(raw => {
    const t = raw.trim();
    const bare = /^(\d{1,3})$/.exec(t);
    if (bare) return {raw: t, num: Number(bare[1]), rest: '', bare: true};
    const lead = /^(\d{1,3})\s+([\s\S]+)$/.exec(t);
    if (lead && Number(lead[1]) >= 1 && Number(lead[1]) <= 150) {
      return {raw: t, num: Number(lead[1]), rest: lead[2].trim(), bare: false};
    }
    return {raw: t, num: 0, rest: t, bare: false};
  });

  // Confirm a real monotonic margin-number sequence (at least 5 increasing steps <= 8 apart, starting near top)
  const numbered = tagged.map((entry, idx) => ({entry, idx})).filter(x => x.entry.num > 0);
  if (numbered.length < 5) return lines;
  const seq = [];
  for (const cand of numbered) {
    if (!seq.length) {
      if (cand.entry.num <= 10) seq.push(cand);
      continue;
    }
    const prevNum = seq[seq.length - 1].entry.num;
    if (cand.entry.num > prevNum && cand.entry.num - prevNum <= 8) {
      seq.push(cand);
    } else if (seq.length === 1 && cand.entry.num === prevNum && cand.entry.num <= 3 && !cand.entry.bare) {
      // Handle duplicate "1" line before "1 Title..." (page number 1 followed by line 1)
      seq[0] = cand;
    }
  }
  const hasGapOrBare = seq.some((x, i) => x.entry.bare || (i > 0 && x.entry.num - seq[i - 1].entry.num > 1));
  if (seq.length < 5 || (seq.length < 8 && !hasGapOrBare)) return lines;

  const seqByIdx = new Map();
  for (let i = 0; i < seq.length; i++) {
    const nextNum = i + 1 < seq.length ? seq[i + 1].entry.num : seq[i].entry.num + 1;
    seqByIdx.set(seq[i].idx, {num: seq[i].entry.num, nextNum});
  }

  return tagged.map((entry, idx) => {
    const info = seqByIdx.get(idx);
    if (!info) return entry.raw;
    if (entry.bare) return '';
    let rest = entry.rest;
    // Strip exact missing consecutive wrap line numbers (info.num < k < info.nextNum) inside wrapped lines
    if (info.nextNum - info.num > 1 && info.nextNum - info.num <= 8) {
      let cursor = 0;
      for (let k = info.num + 1; k < info.nextNum; k++) {
        const re = new RegExp(`(?:^|\\s)${k}\\s+(?=[A-Za-z\\u00C0-\\u024F\\uAC00-\\uD7A3“"'(\\[#*†‡§¶])`, 'g');
        re.lastIndex = cursor;
        const m = re.exec(rest);
        if (m) {
          const leadSpace = m[0].startsWith(' ') ? ' ' : '';
          rest = rest.slice(0, m.index) + leadSpace + rest.slice(m.index + m[0].length);
          cursor = m.index + leadSpace.length;
        }
      }
    }
    return rest.replace(/\s{2,}/g, ' ').trim();
  });
}

export function extractAffiliationsFromText(fulltext) {
  const firstPage = repairLigatures(String(fulltext || '').split('\f')[0] || '');
  if (!firstPage.trim()) return [];
  const rawLines = stripPage1MarginLineNumbers(firstPage)
    .flatMap(l => l.replace(AFF_SPLIT_COUNTRY_RE, '$1\n').split('\n'))
    .map(l => l.trim());
  const chunks = [];
  let cur = '';
  let inAffBlock = false;
  const flush = () => {
    let cleaned = cur
      .replace(/^\s*[*†‡§¶#]*\s*(?:corresponding\s+author\.?\s*)?(?:mailing\s+address\s*:\s*)?/i, '')
      .replace(AFF_TAIL_CUT_RE, '')
      .replace(/https?:\/\/\S+/g, '')
      .replace(/\s+\d{1,2}\s+@\w+\b.*$/g, '')
      .replace(/\s+@\w+\b/g, '')
      .replace(/\s+,/g, ',')
      .replace(/,\s*,+/g, ',')
      .replace(/\s{2,}/g, ' ')
      .replace(/[.,;\s]+$/, '')
      .trim();
    // Trim 2-column prose sentence spillover after a closing period (e.g. "Medical University. Using different strains...")
    const proseAfterStop = /\.\s+(?=(?:[A-Z][a-z]+\s+[a-z]+\s+[a-z]+))/.exec(cleaned);
    if (proseAfterStop && proseAfterStop.index >= 14 && !AFF_INST_RE.test(cleaned.slice(proseAfterStop.index + 1))) {
      cleaned = cleaned.slice(0, proseAfterStop.index).trim();
    }
    if (cleaned.length >= 12 && cleaned.length <= 240 && /^[A-Z\u00C0-\u024F\uAC00-\uD7A3]/.test(cleaned)
      && AFF_INST_RE.test(cleaned) && !AFF_SKIP_RE.test(cleaned) && !AFF_PROSE_RE.test(cleaned)) {
      chunks.push(cleaned);
    }
    cur = '';
  };
  for (const raw of rawLines) {
    if (!raw) { if (cur && cur.length > 40) flush(); continue; }
    if (AFF_SKIP_RE.test(raw)) { flush(); continue; }
    // Stop once we reach Abstract/Introduction/footnote markers after collecting affiliations
    if (AFF_STOP_RE.test(raw)) {
      flush();
      if (chunks.length || /^(?:abstract|summary|introduction)\b/i.test(raw)) break;
      continue;
    }
    // Catch "Affiliations" heading (even if a legacy ligature escaped normalization)
    if (/^a.{1,4}iliations?:?$/i.test(raw)) { flush(); inAffBlock = true; continue; }
    // Numbered affiliation start: "1DNA-Protein...", "2 Department of...", "3. School of..."
    const numStart = /^(\d{1,2})[.)]?\s*([A-Z\u00C0-\u024F].*)$/.exec(raw);
    if (numStart && (inAffBlock || AFF_INST_RE.test(numStart[2]) || Number(numStart[1]) <= 15)) {
      const rest = numStart[2].trim();
      // Ignore author lines like "12 Shaw..." or margin line numbers on prose
      if (rest.length >= 8 && !/^[\p{Lu}\p{L}'-]+\s+[\p{Lu}]\.\s*[\p{Lu}]/u.test(rest)) {
        if (inAffBlock || AFF_INST_RE.test(rest)) {
          flush();
          inAffBlock = true;
          cur = rest;
          continue;
        }
      }
    }
    if (cur) {
      // Continuation line of the current numbered affiliation; flush if cur already closed cleanly with a sentence stop or country
      if (/^[†‡§¶#*]\s*/.test(raw) || /^\d{1,4}$/.test(raw)) { flush(); continue; }
      if (/\.\s*$/.test(cur) && (inferCountry(cur) || !AFF_INST_RE.test(raw))) {
        flush();
        if (AFF_INST_RE.test(raw) && !isAuthorBlock(raw) && /^[A-Z\u00C0-\u024F]/.test(raw) && raw.length >= 16 && raw.length <= 240) cur = raw;
        continue;
      }
      cur += ' ' + raw;
    } else if (AFF_INST_RE.test(raw) && !isAuthorBlock(raw) && /^[A-Z\u00C0-\u024F]/.test(raw) && raw.length >= 16 && raw.length <= 240) {
      cur = raw;
    }
  }
  flush();

  const seen = new Set();
  const out = [];
  for (const text of chunks) {
    const key = text.toLowerCase().replace(/[^a-z0-9]+/g, '');
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const c = inferCountry(text);
    out.push(c ? {n: text, c} : {n: text});
    if (out.length >= 10) break;
  }
  return out;
}

export function parseCrossrefAffiliations(work) {
  const authors = Array.isArray(work && work.author) ? work.author : [];
  const byName = new Map();
  for (const a of authors) {
    const surname = String((a && a.family) || '').replace(/\s+/g, ' ').trim();
    for (const af of (a && Array.isArray(a.affiliation) ? a.affiliation : [])) {
      const name = repairLigatures(String((af && af.name) || ''))
        .replace(/https?:\/\/\S+/g, '').replace(/\s+,/g, ',').replace(/,\s*,+/g, ',').replace(/\s{2,}/g, ' ').replace(/[.,;\s]+$/, '').trim();
      if (!name) continue;
      const key = name.toLowerCase();
      let rec = byName.get(key);
      if (!rec) { rec = {n: name.slice(0, 140), c: inferCountry(name), count: 0, who: []}; byName.set(key, rec); }
      rec.count++;
      if (surname && !rec.who.includes(surname) && rec.who.length < 4) rec.who.push(surname);
    }
  }
  return [...byName.values()].sort((a, b) => (b.count - a.count) || a.n.localeCompare(b.n)).slice(0, 10)
    .map(r => {
      const entry = {n: r.n};
      if (r.c) entry.c = r.c;
      if (r.who.length) entry.who = r.who;
      return entry;
    });
}

export function parseOpenAlexAffiliations(work) {
  const list = Array.isArray(work && work.authorships) ? work.authorships : [];
  if (!list.length) return [];
  const byName = new Map();
  for (const a of list) {
    if (!a || typeof a !== 'object') continue;
    const lead = !!a.is_corresponding;
    const rawName = String((a.author && a.author.display_name) || a.raw_author_name || '').trim();
    const surname = rawName ? rawName.split(/\s+/).slice(-1)[0] : '';
    const insts = Array.isArray(a.institutions) && a.institutions.length
      ? a.institutions
      : (Array.isArray(a.raw_affiliation_strings) ? a.raw_affiliation_strings.map(s => ({display_name: s})) : []);
    for (const inst of insts) {
      const name = String((inst && (inst.display_name || inst.institution)) || '').replace(/\s+/g, ' ').trim();
      if (!name) continue;
      const key = name.toLowerCase();
      const cc = String((inst && inst.country_code) || inferCountry(name) || '').trim().toUpperCase();
      let rec = byName.get(key);
      if (!rec) {
        rec = {n: name.slice(0, 120), c: /^[A-Z]{2}$/.test(cc) ? cc : '', l: 0, count: 0, who: []};
        byName.set(key, rec);
      }
      rec.count += 1;
      if (lead) rec.l = 1;
      if (!rec.c && /^[A-Z]{2}$/.test(cc)) rec.c = cc;
      if (surname && !rec.who.includes(surname) && rec.who.length < 4) rec.who.push(surname);
    }
  }
  return [...byName.values()]
    .sort((a, b) => (b.l - a.l) || (b.count - a.count) || a.n.localeCompare(b.n))
    .slice(0, 10)
    .map(r => {
      const entry = {n: r.n};
      if (r.c) entry.c = r.c;
      if (r.l) entry.l = 1;
      if (r.who.length) entry.who = r.who;
      return entry;
    });
}

/* ---- R1: Major Landmark Section Extractor for One-Tap Quick-Jump Chips --------------------- */
const MAJOR_KIND_RULES = [
  [/^(?:abstract|summary|초록)$/i, 'abstract'],
  [/^(?:introduction|서론)$/i, 'intro'],
  [/^(?:background|related work|배경)$/i, 'background'],
  [/^results?\s+and\s+discussion$/i, 'results-disc'],
  [/^(?:results?|findings?|결과)$/i, 'results'],
  [/^(?:discussion|논의|고찰)$/i, 'discussion'],
  [/^(?:conclusions?|concluding remarks|결론)$/i, 'conclusion'],
  [/^(?:methods?|materials?\s+and\s+methods?|experimental(?:\s+procedures)?|star\s+methods|methodology|방법)$/i, 'methods'],
  [/^(?:limitations?|한계)$/i, 'limitations'],
  [/^(?:references?(?:\s+and\s+notes)?|bibliography|literature cited|works cited|참고문헌)$/i, 'refs']
];

export function classifyMajorSection(heading) {
  const clean = String(heading || '').replace(/^(?:\d+(?:\.\d+)*|[IVX]+)[.)]?\s+/, '').replace(/[:.]\s*$/, '').trim();
  if (!clean) return null;
  for (const [re, kind] of MAJOR_KIND_RULES) if (re.test(clean)) return {kind, heading: clean};
  return null;
}

export function majorSectionsOf(article, guide) {
  const out = [];
  const seenKind = new Set();
  const seenTarget = new Set();
  const push = entry => {
    if (!entry) return;
    if (entry.kind !== 'custom' && seenKind.has(entry.kind)) return;
    const key = entry.targetId || `${entry.kind}:${entry.page}`;
    if (seenTarget.has(key)) return;
    if (entry.kind !== 'custom') seenKind.add(entry.kind);
    seenTarget.add(key);
    out.push(entry);
  };

  if (article && article.abstract) {
    push({id: 'jump-abstract', kind: 'abstract', label: 'Abstract', page: 1, targetId: 'art-abs'});
  }
  const secs = (article && Array.isArray(article.sections)) ? article.sections : [];
  for (const sec of secs) {
    if (!sec || !sec.heading) continue;
    const matched = classifyMajorSection(sec.heading);
    if (matched) {
      push({id: `jump-${matched.kind}`, kind: matched.kind, label: matched.heading, page: sec.page || 1, targetId: sec.id});
    }
  }
  // Also catch major sections known only from PDF bookmarks/outline (e.g. when viewing in PDF mode before body match)
  const outline = (guide && Array.isArray(guide.outline)) ? guide.outline : [];
  for (const o of outline) {
    if (!o || !o.heading) continue;
    const matched = classifyMajorSection(o.heading);
    if (matched && matched.kind !== 'refs') {
      push({id: `jump-${matched.kind}`, kind: matched.kind, label: matched.heading, page: o.page || 1, targetId: ''});
    }
  }
  // If a review/perspective paper uses custom top-level section headings instead of IMRaD, expose its top-level headings
  if (out.filter(x => x.kind !== 'abstract').length < 2) {
    for (const sec of secs) {
      if (!sec || !sec.heading || sec.level > 1) continue;
      if (out.length >= 6) break;
      const short = sec.heading.length > 18 ? `${sec.heading.slice(0, 17)}…` : sec.heading;
      push({id: `jump-${sec.id}`, kind: 'custom', label: short, page: sec.page || 1, targetId: sec.id});
    }
  }
  const refs = (guide && Array.isArray(guide.references)) ? guide.references : [];
  if (refs.length) {
    push({id: 'jump-refs', kind: 'refs', label: 'References', page: refs[0].page || 1, targetId: ''});
  }
  // Keep exact reading order even when a section came from PDF outline fallback (abstract first, refs last).
  const rank = x => (x.kind === 'abstract' ? 0 : x.kind === 'refs' ? 2 : 1);
  return out.sort((a, b) => (rank(a) - rank(b)) || ((a.page || 1) - (b.page || 1)));
}

/* ---- Title Line-Number Cleaning, DOI Extraction & Multi-Source Confirmation ----------------- */
const TITLE_NUM_KEEP_BEFORE = /\b(?:type|class|group|cluster|system|phase|stage|factor|subunit|domain|site|region|box|gene|protein|enzyme|receptor|channel|kinase|polymerase|nuclease|case|part|section|chapter|figure|fig|table|vol|no|autoinducer|crispr|cas|strain|line|clone|sp|ssp|subsp|var|chromosome|chr|exon|intron|codons?|motif|family|clade|lineage|tier|level|grade|rank|step|day|week|month|year|hour|min|at|of|in|to|for|with|from|between|than|over|under|per|into|and|or|vs|versus|plus|minus)\.?\s*$/i;
const TITLE_NUM_KEEP_AFTER = /^\s*(?:[-–—/%°′'’:,]|mM|µM|μM|nM|pM|M|mg|µg|μg|ng|kg|g|mL|µL|μL|L|bp|kb|Mb|Gb|nt|aa|kDa|Da|nm|µm|μm|mm|cm|m|km|Å|Hz|kHz|MHz|s|ms|min|h|hr|hrs|d|days?|weeks?|months?|years?|fold|times|million|billion|thousand|percent|st|nd|rd|th|D|H|C|N|P|S|O|K|V|W|Pa|Gy)\b/i;

/* Strip confirmed sequential PDF margin line numbers leaked into scraped titles, e.g.
   "1 Dual ATPase-activated DNA hemimethylation and cleavage by 2 the MANTIS defence system"
   -> "Dual ATPase-activated DNA hemimethylation and cleavage by the MANTIS defence system".
   Requires >= 2 consecutive integers (n at start, n+1 at a realistic line-wrap stride, etc.)
   and rejects numbers adjacent to scientific identifiers or units so "Type 4", "class 2",
   "autoinducer 2", "1 million", "1-butanol", and "1000 Genomes" stay untouched. */
export function cleanPaperTitle(raw) {
  let s = repairLigatures(String(raw == null ? '' : raw)).replace(/\s+/g, ' ').trim();
  if (!s) return '';
  const lead = /^(\d{1,2})\s+(?=[A-Za-z\u00C0-\u024F\uAC00-\uD7A3“"'(\[])/.exec(s);
  if (lead) {
    const startNum = Number(lead[1]);
    const restAfterLead = s.slice(lead[1].length);
    if (startNum >= 1 && startNum <= 25 && !TITLE_NUM_KEEP_AFTER.test(restAfterLead)) {
      const cuts = [{start: 0, end: lead[0].length, num: startNum}];
      let expect = startNum + 1;
      let cursor = lead[0].length;
      while (expect <= startNum + 10) {
        const re = new RegExp(`\\s+${expect}\\s+(?=[A-Za-z\\u00C0-\\u024F\\uAC00-\\uD7A3“"'(\\[])`, 'g');
        re.lastIndex = cursor;
        let found = null;
        let m;
        while ((m = re.exec(s))) {
          const stride = m.index - cursor;
          if (stride < 12) continue;
          if (stride > 135) break;
          const before = s.slice(Math.max(0, m.index - 28), m.index);
          const after = s.slice(m.index + m[0].length - 1);
          if (TITLE_NUM_KEEP_BEFORE.test(before) || TITLE_NUM_KEEP_AFTER.test(after)) continue;
          found = {start: m.index, end: m.index + m[0].length, num: expect};
          break;
        }
        if (!found) break;
        cuts.push(found);
        cursor = found.end;
        expect++;
      }
      if (cuts.length >= 2) {
        let out = '';
        let pos = 0;
        for (let i = 0; i < cuts.length; i++) {
          out += s.slice(pos, cuts[i].start);
          if (i > 0) out += ' ';
          pos = cuts[i].end;
        }
        out += s.slice(pos);
        s = out.replace(/\s+/g, ' ').trim();
      }
    }
  }
  return s;
}

export function titleLooksPolluted(raw) {
  const s = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
  if (!s) return false;
  if (cleanPaperTitle(s) !== s) return true;
  if (/^\d{1,2}\s+[A-Z\u00C0-\u024F]/.test(s) && !TITLE_NUM_KEEP_AFTER.test(s.replace(/^\d{1,2}/, ''))) return true;
  if (/\.pdf$/i.test(s)) return true;
  return false;
}

export function normalizeDoi(raw) {
  let s = repairLigatures(String(raw == null ? '' : raw)).trim();
  if (!s) return '';
  s = s.replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/i, '').trim();
  const m = /(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)/.exec(s);
  if (!m) return '';
  return m[1].replace(/[.,;)\]]+$/, '');
}

export function extractDoiFromText(text) {
  const s = String(text || '');
  if (!s) return '';
  const head = s.split('\f')[0].slice(0, 5000);
  const stamped = /(?:preprint\s+doi|doi\.org\/|doi\s*[:：]\s*(?:https?:\/\/(?:dx\.)?doi\.org\/)?)\s*(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)/i.exec(head);
  if (stamped) return normalizeDoi(stamped[1]);
  const bare = /\b(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)\b/.exec(head);
  return bare ? normalizeDoi(bare[1]) : '';
}

const titleWordTokens = text => cleanPaperTitle(String(text || ''))
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase()
  .replace(/\b\d{1,3}\b/g, ' ')
  .replace(/[^a-z0-9\uac00-\ud7a3]+/g, ' ')
  .trim()
  .split(/\s+/)
  .filter(w => w.length >= 2);

function authorSurnames(list) {
  const out = new Set();
  for (const a of list || []) {
    const raw = typeof a === 'string' ? a : (a && (a.lastName || a.family || a.name || a.display_name)) || '';
    const last = String(raw).trim().split(/[\s,]+/).filter(Boolean);
    if (!last.length) continue;
    const picked = (typeof a === 'object' && a && (a.lastName || a.family)) ? last[last.length - 1] : last[last.length - 1];
    const norm = normAuthor(picked);
    if (norm.length >= 2) out.add(norm);
  }
  return out;
}

/* Cross-confirm a candidate authoritative title/DOI from Crossref or OpenAlex against the local
   paper record. Uses word-token Dice similarity (ignoring stray line numbers) + author-surname
   confirmation for search results so a wrong paper can never overwrite title or DOI. */
export function confirmRemoteMetadata({localTitle = '', authors = [], doi = ''} = {}, candidate = null, {fromExactDoi = false} = {}) {
  const localClean = cleanPaperTitle(localTitle);
  const localDoi = normalizeDoi(doi);
  if (!candidate || typeof candidate !== 'object') {
    return {confirmed: false, score: 0, title: localClean, doi: localDoi};
  }
  const remoteRaw = Array.isArray(candidate.title) ? candidate.title[0] : candidate.title;
  const remoteClean = cleanPaperTitle(String(remoteRaw || '').replace(/<[^>]+>/g, ' '));
  const remoteDoi = normalizeDoi(candidate.doi || candidate.DOI || '');
  const aToks = titleWordTokens(localClean);
  const bToks = titleWordTokens(remoteClean);
  if (!aToks.length || !bToks.length) {
    return {confirmed: false, score: 0, title: localClean, doi: localDoi};
  }
  const setA = new Set(aToks);
  const setB = new Set(bToks);
  let overlap = 0;
  for (const w of setA) if (setB.has(w)) overlap++;
  const dice = (2 * overlap) / (setA.size + setB.size);
  const contain = overlap / Math.min(setA.size, setB.size);
  const localAuth = authorSurnames(authors);
  const remoteAuth = authorSurnames(candidate.authors || candidate.author || []);
  let authorOk = true;
  if (!fromExactDoi && localAuth.size && remoteAuth.size) {
    authorOk = false;
    for (const s of localAuth) if (remoteAuth.has(s)) { authorOk = true; break; }
  }
  const minDice = fromExactDoi ? 0.65 : 0.80;
  const minContain = fromExactDoi ? 0.85 : 0.90;
  const confirmed = authorOk && (dice >= minDice || (Math.min(setA.size, setB.size) >= 5 && contain >= minContain));
  if (!confirmed) {
    return {confirmed: false, score: dice, title: localClean, doi: localDoi};
  }
  const adoptTitle = remoteClean && (titleLooksPolluted(localTitle) || titleLooksPolluted(localClean) || dice >= 0.88)
    ? remoteClean : localClean;
  return {
    confirmed: true,
    score: Number(dice.toFixed(3)),
    title: adoptTitle || localClean,
    doi: localDoi || remoteDoi
  };
}
