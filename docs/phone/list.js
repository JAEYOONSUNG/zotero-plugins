/* nonmun-v55 */
/* Which papers are shown, in what order, and how they are found.

   A library of a few thousand papers is searched on every keystroke, so the text each paper is
   searched by is built once and kept against the paper object itself: a paper that changes is a
   new object, so the old text falls away with it and nothing has to be invalidated by hand.

   None of this touches the DOM, so the searching and the sorting are checked without a phone. */

import {cleanPaperTitle} from './figures.js';

const hayOf = new WeakMap();
const chosungOfCache = new WeakMap();
const CHOSEONG_LIST = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
const COMPOUND_JAMO = {
  'ㄳ': 'ㄱㅅ', 'ㄵ': 'ㄴㅈ', 'ㄶ': 'ㄴㅎ', 'ㄺ': 'ㄹㄱ', 'ㄻ': 'ㄹㅁ',
  'ㄼ': 'ㄹㅂ', 'ㄽ': 'ㄹㅅ', 'ㄾ': 'ㄹㅌ', 'ㄿ': 'ㄹㅍ', 'ㅀ': 'ㄹㅎ', 'ㅄ': 'ㅂㅅ'
};
const expandJamo = s => String(s ?? '').replace(/[ㄳㄵㄶㄺㄻㄼㄽㄾㄿㅀㅄ]/g, ch => COMPOUND_JAMO[ch] || ch);

/* Extract Korean initial consonants (초성) while keeping ASCII/digits/spaces so "ㅋㄹㅅㅍ" finds "크리스퍼". */
export function chosungOf(text) {
  let out = '';
  for (const ch of String(text ?? '').normalize('NFC')) {
    const code = ch.codePointAt(0);
    if (code >= 0xac00 && code <= 0xd7a3) out += CHOSEONG_LIST[Math.floor((code - 0xac00) / 588)];
    else out += ch;
  }
  return out.toLowerCase();
}
const isChosungNeedle = word => /^[ㄱ-ㅎ]{2,}$/.test(word);

/* Latin accents are folded, so Muller finds Müller; Hangul is composed, so a name typed on the
   phone matches one that came from a Mac. */
export function fold(text) {
  return String(text ?? '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .normalize('NFC').toLowerCase();
}

export function haystack(item) {
  const held = hayOf.get(item);
  if (held !== undefined) return held;
  const data = item.data || {};
  const people = (data.creators || []).map(c => `${c.lastName || ''} ${c.firstName || ''} ${c.name || ''}`);
  const tags = (data.tags || []).map(t => t.tag);
  const text = fold([
    data.title, cleanPaperTitle(data.title), data.publicationTitle, data.bookTitle, data.repository, data.publisher,
    data.date, data.DOI, data.shortTitle, data.abstractNote, ...people, ...tags
  ].filter(Boolean).join(' '));
  hayOf.set(item, text);
  return text;
}

function haystackChosung(item) {
  const held = chosungOfCache.get(item);
  if (held !== undefined) return held;
  const c = chosungOf(haystack(item));
  chosungOfCache.set(item, c);
  return c;
}

/* Every word has to appear somewhere, so "seo 2026 science" narrows rather than widens. A word in
   quotes is taken whole. Supports smart field operators (author:, year:, journal:, tag:, doi:) and -exclude. */
export function words(query) {
  const norm = String(query ?? '').replace(/[“”„‟＂]/g, '"');
  const out = [];
  for (const piece of norm.match(/-?(?:[a-zA-Z가-힣]+:)?(?:"[^"]*"|\S+)/g) || []) {
    let cleaned = piece.replace(/^(-?(?:[a-zA-Z가-힣]+:)?)"(.*)"$/, '$1$2');
    // Unclosed leading quote while typing: strip it so the list doesn't blank out mid-phrase.
    cleaned = cleaned.replace(/^(-?(?:[a-zA-Z가-힣]+:)?)"/, '$1');
    const word = expandJamo(fold(cleaned));
    if (!word || word === '-') continue;
    // Ignore half-typed bare operators like "author:" or "-tag:" until a value is entered.
    if (/^-?(?:author|저자|year|연도|journal|저널|tag|태그|doi):$/.test(word)) continue;
    out.push(word);
  }
  return out;
}

/* Return only positive non-operator words for text highlighting on rows. */
export function highlightWords(query) {
  return words(query)
    .filter(w => !w.startsWith('-'))
    .map(w => w.replace(/^(?:author|저자|year|연도|journal|저널|tag|태그|doi):/, ''))
    .filter(w => w && !isChosungNeedle(w) && !/^[<>]=?\d{4}$/.test(w) && !/^\d{4}-\d{4}$/.test(w) && !/^\d{4}-$/.test(w) && !/^-\d{4}$/.test(w));
}

function matchYearExpr(year, expr) {
  if (!/^\d|^[<>-]/.test(expr)) return true;   // ignore half-typed non-numeric expr like year:abc
  if (!year) return false;
  const range = /^(\d{4})-(\d{4})$/.exec(expr);
  if (range) {
    const a = Number(range[1]), b = Number(range[2]);
    return year >= Math.min(a, b) && year <= Math.max(a, b);
  }
  const openStart = /^(\d{4})-$/.exec(expr);
  if (openStart) return year >= Number(openStart[1]);
  const openEnd = /^-(\d{4})$/.exec(expr);
  if (openEnd) return year <= Number(openEnd[1]);
  const cmp = /^(>=|<=|>|<)(\d{4})$/.exec(expr);
  if (cmp) {
    const n = Number(cmp[2]);
    if (cmp[1] === '>=') return year >= n;
    if (cmp[1] === '<=') return year <= n;
    if (cmp[1] === '>') return year > n;
    return year < n;
  }
  if (/^\d{4}$/.test(expr)) return year === Number(expr);
  if (/^\d{1,3}$/.test(expr)) return String(year).startsWith(expr);
  return true;
}

function matchOneToken(item, rawToken) {
  const negated = rawToken.startsWith('-') && rawToken.length > 1;
  const token = negated ? rawToken.slice(1) : rawToken;
  const data = item.data || {};
  let hit = false;
  const op = /^(author|저자|year|연도|journal|저널|tag|태그|doi):(.+)$/.exec(token);
  if (op) {
    const [, field, val] = op;
    const normField = s => fold(s).replace(/["“”„‟＂]/g, '').replace(/\s+/g, ' ').trim();
    if (field === 'author' || field === '저자') {
      const people = normField((data.creators || []).map(c => `${c.lastName || ''} ${c.firstName || ''} ${c.name || ''}`).join(' '));
      hit = people.includes(val) || (isChosungNeedle(val) && chosungOf(people).includes(val));
    } else if (field === 'year' || field === '연도') {
      hit = matchYearExpr(yearOf(item), val);
    } else if (field === 'journal' || field === '저널') {
      const venue = normField([data.publicationTitle, data.bookTitle, data.repository, data.publisher].filter(Boolean).join(' '));
      hit = venue.includes(val) || (isChosungNeedle(val) && chosungOf(venue).includes(val));
    } else if (field === 'tag' || field === '태그') {
      const tags = (data.tags || []).map(t => normField(t.tag || ''));
      hit = tags.some(t => t.includes(val) || (isChosungNeedle(val) && chosungOf(t).includes(val)));
    } else if (field === 'doi') {
      const doi = fold(data.DOI || '');
      hit = doi.includes(val) || haystack(item).includes(val);
    }
  } else {
    const hay = haystack(item);
    hit = hay.includes(token) || (isChosungNeedle(token) && haystackChosung(item).includes(token));
  }
  return negated ? !hit : hit;
}

export const matches = (item, needles) => needles.every(word => matchOneToken(item, word));

export const SORTS = [
  ['added', '최근 추가'],
  ['seen', '최근 본'],
  ['modified', '최근 변경'],
  ['year', '연도'],
  ['rating', '별점'],
  ['title', '제목'],
  ['jif', 'JIF'],
  ['cited', '인용']
];

export const defaultSortDir = how => (how === 'title' ? 'asc' : 'desc');

const yearOf = item => Number((String(item.data?.date || '').match(/\b(1[6-9]\d\d|20\d\d|21\d\d)\b/) || [])[1] || 0);
const ratingOf = item => Number((String(item.data?.extra || '').match(/^\s*Rating:\s*([0-5])\s*$/im) || [])[1] || 0);
const titleOf = item => fold(cleanPaperTitle(item.data?.title || ''));
const when = (item, field) => String(item.data?.[field] || '');
const numFact = (factsFor, key, field) => {
  const f = factsFor ? factsFor(key) : null;
  const n = Number(f && f[field]);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/* A sort always falls back to the most recently added, so two papers of the same year or the same
   rating keep a stable and sensible order rather than whatever the array happened to hold.
   Items without a value for partial signals (seen, year, rating, JIF, cited) stay at the bottom
   even when the sort direction is flipped, so missing facts never flood the top of the list. */
export function sortRows(rows, how = 'added', {seenAt = () => 0, factsFor = () => null, dir = ''} = {}) {
  const way = dir === 'asc' || dir === 'desc' ? dir : defaultSortDir(how);
  const flip = way === 'asc' ? -1 : 1;
  const recent = (a, b) => when(b, 'dateAdded').localeCompare(when(a, 'dateAdded'));
  const cmpNum = get => (a, b) => {
    const va = get(a), vb = get(b);
    if (!va && !vb) return recent(a, b);
    if (!va) return 1;
    if (!vb) return -1;
    return (vb - va) * flip || recent(a, b);
  };
  const by = {
    added: (a, b) => when(b, 'dateAdded').localeCompare(when(a, 'dateAdded')) * flip,
    // Papers never opened fall to the bottom together, in the order they were added.
    seen: cmpNum(item => seenAt(item.key) || 0),
    modified: (a, b) => when(b, 'dateModified').localeCompare(when(a, 'dateModified')) * flip || recent(a, b),
    year: cmpNum(yearOf),
    rating: cmpNum(ratingOf),
    title: (a, b) => {
      const diff = titleOf(a).localeCompare(titleOf(b), 'ko');
      return (way === 'desc' ? -diff : diff) || recent(a, b);
    },
    jif: cmpNum(item => numFact(factsFor, item.key, 'jif')),
    cited: cmpNum(item => numFact(factsFor, item.key, 'cited'))
  };
  return rows.slice().sort(by[how] || by.added);
}

/* A collection and everything filed under it. Zotero nests collections, and a paper sits in the
   one it was filed in, not in its parents: picking 파지 방어 and seeing nothing because every
   paper is in a sub-collection of it is not what anyone means by picking it. */
export function familyOf(collections, key) {
  const family = new Set(key ? [key] : []);
  if (!key) return family;
  const children = new Map();
  for (const row of collections || []) {
    const parent = (row.data && row.data.parentCollection) || '';
    if (!parent) continue;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(row.key);
  }
  const walk = [key];
  while (walk.length) {
    for (const child of children.get(walk.pop()) || []) {
      if (family.has(child)) continue;   // a cycle in the data must not become a loop here
      family.add(child);
      walk.push(child);
    }
  }
  return family;
}

/* The library narrowed to what is being looked at. The original array is never touched. */
export function filterRows(items, {collection = '', collections = null, unfiledOnly = false, status = '', tag = '', q = '', statusOf, minRating = 0, bakedOnly = false, isBaked = null, offlineOnly = false, isOffline = null} = {}) {
  const needles = words(q);
  const family = collections || (collection && collection !== '__unfiled__' ? new Set([collection]) : null);
  let rows = items;
  if (unfiledOnly || collection === '__unfiled__') rows = rows.filter(item => !(item.data.collections && item.data.collections.length));
  else if (family && family.size) rows = rows.filter(item => (item.data.collections || []).some(c => family.has(c)));
  if (status) rows = rows.filter(item => statusOf(item) === status);
  if (tag) rows = rows.filter(item => (item.data.tags || []).some(t => t.tag === tag));
  if (minRating > 0) rows = rows.filter(item => ratingOf(item) >= minRating);
  if (bakedOnly && typeof isBaked === 'function') rows = rows.filter(item => isBaked(item));
  if (offlineOnly && typeof isOffline === 'function') rows = rows.filter(item => isOffline(item));
  if (needles.length) rows = rows.filter(item => matches(item, needles));
  return rows === items ? rows.slice() : rows;
}

/* The tags worth offering as a filter: the ones actually used, commonest first, without the
   plumbing the desktop plugin writes. */
export function usefulTags(items, {limit = 40} = {}) {
  const count = new Map();
  for (const item of items) {
    for (const {tag} of item.data?.tags || []) {
      if (!tag || /^\//.test(tag) || /^style-custom:/.test(tag)) continue;
      count.set(tag, (count.get(tag) || 0) + 1);
    }
  }
  return [...count.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ko'))
    .slice(0, limit)
    .map(([tag, n]) => ({tag, n}));
}

/* ---------- where you are in a long list ---------- */
/* A thousand papers scroll past without a landmark. The heading a paper sits under depends on the
   order the list is in — a date for the three date orders, the year, the stars, the first letter —
   and a paper whose heading is the same as the one above it draws none, so the headings fall where
   the list actually changes. */
const CHOSEONG = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';

/* The letter a title is filed under: the leading consonant for Hangul, the plain letter for the
   alphabets that have accents, and # for everything that starts with a digit or a bracket. */
export function initialOf(title) {
  const first = String(title ?? '').trim()[0];
  if (!first) return '#';
  const code = first.codePointAt(0);
  if (code >= 0xac00 && code <= 0xd7a3) return CHOSEONG[Math.floor((code - 0xac00) / 588)];
  if (/\p{L}/u.test(first)) return first.toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  return '#';
}

/* Today and yesterday have names; a week has one; after that a month is what anyone means. */
export function dayName(at, now = Date.now()) {
  if (!at) return '';
  const was = new Date(at), today = new Date(now);
  if (Number.isNaN(was.getTime())) return '';
  const midnight = d => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((midnight(today) - midnight(was)) / 86400000);
  if (days <= 0) return '오늘';
  if (days === 1) return '어제';
  if (days < 7) return '이번 주';
  if (was.getFullYear() === today.getFullYear() && was.getMonth() === today.getMonth()) return '이번 달';
  if (was.getFullYear() === today.getFullYear()) return `${was.getMonth() + 1}월`;
  return `${was.getFullYear()}년 ${was.getMonth() + 1}월`;
}

/* The rail down the right edge of a long list needs a landmark of one or two characters. A letter
   is already one, a year is told by its last two digits, a rating by how many stars, and the
   bucket for what has neither is a dot. A heading with no short form — a date, mostly — returns
   nothing, and the rail is simply not offered for that order. */
export function railLabel(group) {
  const text = String(group ?? '').trim();
  if (!text) return '';
  if (/모름|없음|안 봄/.test(text)) return '·';
  if (/^★+$/.test(text)) return String(text.length);
  const year = /^(\d{4})년$/.exec(text);
  if (year) return year[1].slice(2);
  return text.length <= 2 ? text : '';
}

export function groupOf(item, how = 'added', {now = Date.now(), seenAt = () => 0, factsFor = () => null} = {}) {
  if (how === 'year') { const year = yearOf(item); return year ? `${year}년` : '연도 모름'; }
  if (how === 'rating') { const n = ratingOf(item); return n ? '★'.repeat(n) : '별점 없음'; }
  if (how === 'title') return initialOf(item.data?.title);
  if (how === 'seen') return dayName(seenAt(item.key), now) || '아직 안 봄';
  if (how === 'jif') {
    const j = numFact(factsFor, item.key, 'jif');
    return j >= 20 ? 'JIF 20+' : j >= 10 ? 'JIF 10–19' : j >= 5 ? 'JIF 5–9' : j > 0 ? 'JIF <5' : 'JIF 없음';
  }
  if (how === 'cited') {
    const c = numFact(factsFor, item.key, 'cited');
    return c >= 1000 ? '인용 1,000+' : c >= 100 ? '인용 100+' : c >= 10 ? '인용 10+' : c > 0 ? '인용 1–9' : '인용 없음';
  }
  const at = Date.parse(when(item, how === 'modified' ? 'dateModified' : 'dateAdded'));
  return dayName(at, now) || '날짜 모름';
}
