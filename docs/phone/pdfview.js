/* nonmun-v59 */
/* The PDF on the screen.

   pdf.js does the decoding; this file decides what is drawn and when. A phone cannot hold a
   hundred rendered pages, so every page gets a frame of the right shape straight away — the
   scrollbar is honest from the first moment — and only the pages near the window carry a canvas.
   A page that scrolls far away gives its canvas back.

   The arithmetic is kept out of the drawing (fitScale, nearestPage, nearby) so it is checked
   without a canvas. */

import {toPdfRects, tidyRects, markText, offsetIn, markAt, pageHeightOf,
        toPdfPath, simplifyStroke, inkBounds, DEFAULT_INK_WIDTH} from './marks.js';
import {normalizeRun, rawOffset, mentionSpans, matchMention, citationSpans, expandNumericList, isSafeSupContext, inSentence, orderPageItems, orderPageLines, findLineNumberBoxes} from './figures.js';

export const MAX_PIXELS = 4e6;   // one page's canvas, about an A4 at 200dpi: iOS gives up well above this
export const ZOOMS = [1, 1.25, 1.5, 2, 3];
export const ZOOM_MIN = 1, ZOOM_MAX = 5;

export const clampZoom = value => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Number(value) || ZOOM_MIN));

/* Two fingers: how far apart they are now against how far apart they started. */
export const pinchZoom = (startZoom, startGap, gap) =>
  (!startGap || !gap ? clampZoom(startZoom) : clampZoom(startZoom * (gap / startGap)));
export const fingerGap = touches => {
  if (!touches || touches.length < 2) return 0;
  return Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
};

/* A second tap in the same place, soon enough after the first, means zoom here. */
export function isDoubleTap(previous, tap, {within = 320, slop = 36} = {}) {
  if (!previous) return false;
  return tap.at - previous.at < within &&
         Math.abs(tap.x - previous.x) < slop && Math.abs(tap.y - previous.y) < slop;
}

/* Find tight non-white content bounds of an RGBA pixel buffer so wasted PDF page margins
   never shrink figures on mobile or desktop. Crops only when >= minShrink (12%) whitespace
   is removed while keeping >= 22% width and >= 18% height. */
export function trimCanvasBounds(data, width, height, {pad = 12, threshold = 246, minShrink = 0.12} = {}) {
  if (!data || !(width > 32) || !(height > 32) || data.length < width * height * 4) return null;
  const step = width * height > 1.6e6 ? 3 : 2;
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y += step) {
    const row = y * width * 4;
    for (let x = 0; x < width; x += step) {
      const i = row + x * 4;
      if (data[i + 3] < 20) continue;
      if (data[i] < threshold || data[i + 1] < threshold || data[i + 2] < threshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX <= minX || maxY <= minY) return null;
  const x0 = Math.max(0, minX - pad), y0 = Math.max(0, minY - pad);
  const x1 = Math.min(width, maxX + pad + step), y1 = Math.min(height, maxY + pad + step);
  const cw = x1 - x0, ch = y1 - y0;
  if (cw < width * 0.22 || ch < height * 0.18) return null;
  if (cw * ch >= width * height * (1 - minShrink)) return null;
  return {x: x0, y: y0, width: cw, height: ch};
}

/* Paint PDF-space boxes (preprint margin line numbers) out of a drawn, unrotated page canvas, each
   in the colour of the paper just outside it, so night, sepia and coloured pages stay seamless. */
export function paintLineBoxes(canvas, boxes, view) {
  if (!canvas || !(canvas.width > 0) || !(canvas.height > 0) || !Array.isArray(boxes) || !boxes.length) return false;
  let ctx = null;
  try { ctx = canvas.getContext('2d'); } catch (_) { ctx = null; }
  if (!ctx || typeof ctx.fillRect !== 'function') return false;
  const v = Array.isArray(view) && view.length >= 4 ? view.map(Number) : [0, 0, 612, 792];
  const vx0 = Math.min(v[0], v[2]), vy1 = Math.max(v[1], v[3]);
  const W = Math.abs(v[2] - v[0]) || 612, H = Math.abs(v[3] - v[1]) || 792;
  const sx = canvas.width / W, sy = canvas.height / H;
  const gap = Math.max(2, Math.round(canvas.width * 0.004));
  const colourAt = (x, y) => {
    try {
      const px = Math.max(0, Math.min(canvas.width - 1, Math.round(x)));
      const py = Math.max(0, Math.min(canvas.height - 1, Math.round(y)));
      const d = ctx.getImageData(px, py, 1, 1).data;
      return `rgb(${d[0]},${d[1]},${d[2]})`;
    } catch (_) { return '#ffffff'; }
  };
  let painted = 0;
  for (const b of boxes) {
    const x = (b[0] - vx0) * sx, y = (vy1 - b[3]) * sy;
    const w = (b[2] - b[0]) * sx, h = (b[3] - b[1]) * sy;
    if (!(w > 0 && h > 0)) continue;
    ctx.fillStyle = colourAt(x - gap, y + h / 2);
    ctx.fillRect(Math.floor(x) - 1, Math.floor(y) - 1, Math.ceil(w) + 2, Math.ceil(h) + 2);
    painted++;
  }
  return painted > 0;
}

export function trimCanvas(canvas, opts = {}) {
  if (!canvas || !(canvas.width > 32) || !(canvas.height > 32)) return false;
  try {
    const ctx = canvas.getContext && canvas.getContext('2d');
    if (!ctx || typeof ctx.getImageData !== 'function') return false;
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const b = trimCanvasBounds(img && img.data, canvas.width, canvas.height, opts);
    if (!b) return false;
    const owner = canvas.ownerDocument || (typeof document !== 'undefined' ? document : null);
    if (!owner || typeof owner.createElement !== 'function') return false;
    const tmp = owner.createElement('canvas');
    tmp.width = b.width;
    tmp.height = b.height;
    const tctx = tmp.getContext && tmp.getContext('2d');
    if (!tctx) return false;
    tctx.drawImage(canvas, b.x, b.y, b.width, b.height, 0, 0, b.width, b.height);
    canvas.width = b.width;
    canvas.height = b.height;
    ctx.clearRect(0, 0, b.width, b.height);
    ctx.drawImage(tmp, 0, 0);
    try { tmp.width = tmp.height = 0; } catch (_) {}
    return true;
  } catch (_) { return false; }
}

/* The scale to draw a page at: fit its width to the column, times the reader's zoom, times the
   phone's pixel density — then pulled back if that would make a canvas too large to hold. */
export function fitScale(viewport, width, {zoom = 1, density = 1, maxPixels = MAX_PIXELS} = {}) {
  const base = (width * zoom) / viewport.width;
  const scale = base * Math.min(density, 2);
  const pixels = viewport.width * scale * viewport.height * scale;
  const capped = pixels > maxPixels ? scale * Math.sqrt(maxPixels / pixels) : scale;
  return {css: base, canvas: Math.max(0.1, capped)};
}

/* The page the reader is looking at: the one covering the middle of the window. */
export function nearestPage(tops, scrollTop, height) {
  if (!tops.length) return 1;
  const eye = scrollTop + height * 0.4;
  let at = 1;
  for (let i = 0; i < tops.length; i++) if (tops[i] <= eye) at = i + 1;
  return at;
}

/* Where to be after a zoom. The page the reader was on and the share of it they were down, not a
   number of pixels — every pixel means something else at the new zoom. Across the page the middle
   of the view is kept, so zooming in on the right-hand column does not throw the reader back to
   the left margin, which is what left-aligned pages would otherwise do. */
export function afterZoom({down = 0, across = 0, pageTop = 0, pageHeight = 1, viewWidth = 0, ratio = 1} = {}) {
  return {
    top: Math.max(0, pageTop + down * pageHeight),
    left: Math.max(0, across * ratio - viewWidth / 2)
  };
}

/* Which pages are worth holding a canvas for. */
export function nearby(page, total, reach = 1) {
  const out = [];
  for (let n = Math.max(1, page - reach); n <= Math.min(total, page + reach); n++) out.push(n);
  return out;
}

/* Where a mark made in Zotero falls on the page, as a share of the page rather than as pixels,
   so it stays put through every zoom without being worked out again.

   Zotero keeps a mark in PDF user space, whose origin is the BOTTOM left; the screen's is the top
   left. pdf.js knows how to turn one into the other, rotated pages included, and when it is not
   there to ask the flip is done by hand. */
export function markRects(view, rects) {
  const out = [];
  const width = (view && view.width) || 0, height = (view && view.height) || 0;
  if (!width || !height) return out;
  for (const rect of rects || []) {
    if (!rect || rect.length < 4) continue;
    let [x1, y1, x2, y2] = rect.map(Number);
    if (![x1, y1, x2, y2].every(Number.isFinite)) continue;
    let box;
    if (view.convertToViewportRectangle) {
      const flat = view.convertToViewportRectangle([x1, y1, x2, y2]);
      box = [Math.min(flat[0], flat[2]), Math.min(flat[1], flat[3]),
             Math.max(flat[0], flat[2]), Math.max(flat[1], flat[3])];
    } else {
      box = [Math.min(x1, x2), height - Math.max(y1, y2), Math.max(x1, x2), height - Math.min(y1, y2)];
    }
    const left = (box[0] / width) * 100, top = (box[1] / height) * 100;
    const w = ((box[2] - box[0]) / width) * 100, h = ((box[3] - box[1]) / height) * 100;
    if (w <= 0 || h <= 0) continue;
    out.push({left, top, width: w, height: h});
  }
  return out;
}

/* Convert Zotero ink paths (flat [x1, y1, ...] PDF user-space arrays) into SVG path strings inside
   the page viewport (0..width, 0..height), honouring rotated PDF pages via convertToViewportPoint. */
export function inkSvgPaths(view, paths) {
  const width = (view && view.width) || 0, height = (view && view.height) || 0;
  if (!width || !height || !Array.isArray(paths)) return [];
  const toVp = (x, y) => (view.convertToViewportPoint ? view.convertToViewportPoint(x, y) : [x, height - y]);
  const out = [];
  for (const path of paths) {
    if (!Array.isArray(path) || path.length < 4) continue;
    const segs = [];
    for (let i = 0; i < path.length - 1; i += 2) {
      const x = Number(path[i]), y = Number(path[i + 1]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      const [vx, vy] = toVp(x, y);
      if (!Number.isFinite(vx) || !Number.isFinite(vy)) continue;
      const rx = Math.round(vx * 100) / 100, ry = Math.round(vy * 100) / 100;
      segs.push(segs.length ? `L${rx} ${ry}` : `M${rx} ${ry}`);
    }
    if (segs.length >= 2) out.push(segs.join(' '));
  }
  return out;
}

/* Zotero stores a mark's place as a JSON string; a damaged one is simply not drawn. */
export function markPlace(annotation) {
  const data = (annotation && annotation.data) || annotation || {};
  let place = data.annotationPosition;
  if (typeof place === 'string') { try { place = JSON.parse(place); } catch (_) { place = null; } }
  if (!place) return null;
  const kind = String(data.annotationType || 'highlight');
  if (kind === 'ink' && Array.isArray(place.paths) && place.paths.length) {
    const bbox = inkBounds(place.paths, 2);
    if (!bbox) return null;
    return {
      page: Number(place.pageIndex || 0) + 1,
      rects: [bbox],
      paths: place.paths,
      width: Number(place.width) || DEFAULT_INK_WIDTH,
      colour: String(data.annotationColor || '#ffd400'),
      kind: 'ink',
      text: String(data.annotationText || data.annotationComment || ''),
      key: String((annotation && annotation.key) || data.key || ''),
      version: Number((annotation && annotation.version) || data.version || 0)
    };
  }
  if (!Array.isArray(place.rects)) return null;
  return {
    page: Number(place.pageIndex || 0) + 1,
    rects: place.rects,
    colour: String(data.annotationColor || '#ffd400'),
    kind,
    text: String(data.annotationText || data.annotationComment || ''),
    /* Which item it is, so a mark under the finger can be taken off again. The phone's own marks
       are drawn before the server has given them a key, and one of those carries none. */
    key: String((annotation && annotation.key) || data.key || ''),
    version: Number((annotation && annotation.version) || data.version || 0)
  };
}

/* Which in-text link (figure mention or citation) a tap landed on, measured as shares of the page
   with a touch-friendly vertical cushion so thin superscripts are easy to hit with a thumb. */
export function linkAt(boxes, {x = 0, y = 0} = {}) {
  let best = null, area = Infinity;
  for (const box of boxes || []) {
    if (!box || !box.rect) continue;
    const {left, top, width, height} = box.rect;
    const padX = Math.max(0.5, 1.4 - width / 2);
    const padY = Math.max(0.4, 1.2 - height / 2);
    if (x < left - padX || x > left + width + padX || y < top - padY || y > top + height + padY) continue;
    const size = width * height;
    if (size < area) { best = box; area = size; }
  }
  return best;
}

/* Resolve a prose selection (e.g. from the mobile article reader) back to exact PDF user-space
   rectangles on a page. Uses the same column-aware reading order, margin-line-number stripping,
   and ligature normalization that built the article, interpolates sub-item horizontal bounds so
   highlights start and end at exact word boundaries, and disambiguates repeated short words by
   their surrounding context. Pure, so all coordinate math is unit-tested in Node. */
const normMatchStr = s => normalizeRun(markText(s)).text
  .replace(/\u00ad/g, '')
  .replace(/[\u2018\u2019\u2032]/g, "'")
  .replace(/[\u201C\u201D\u2033]/g, '"')
  .replace(/\s+/g, ' ')
  .trim()
  .toLowerCase();

function compactWithMap(low) {
  const chars = [];
  const map = [];
  for (let i = 0; i < low.length; i++) {
    const folded = low[i].normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    for (let j = 0; j < folded.length; j++) {
      const ch = folded[j];
      if (/[\p{L}\p{N}]/u.test(ch)) {
        chars.push(ch);
        map.push(i);
      }
    }
  }
  return {text: chars.join(''), map};
}

function buildItemStream(lines) {
  const chars = [];
  const refs = [];
  const pushVirtualSpace = () => {
    if (chars.length && chars[chars.length - 1] !== ' ') {
      chars.push(' ');
      refs.push(null);
    }
  };
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    if (!line || !Array.isArray(line.items) || !line.items.length) continue;
    if (chars.length) {
      while (chars.length && chars[chars.length - 1] === ' ') { chars.pop(); refs.pop(); }
      const firstItem = line.items.find(it => it && it.str && it.str.trim());
      const nextFirst = firstItem ? normalizeRun(firstItem.str).text.trimStart()[0] || '' : '';
      const lastCh = chars[chars.length - 1] || '';
      const prevCh = chars[chars.length - 2] || '';
      if ((lastCh === '-' || lastCh === '\u00ad') && /\p{Ll}/u.test(prevCh) && /\p{Ll}/u.test(nextFirst)) {
        // Soft line-wrap hyphenation ("protec-\ntion" -> "protection"): drop wrap hyphen, no space.
        chars.pop();
        refs.pop();
      } else if (lastCh === '-' && /\p{L}/u.test(prevCh) && /\p{L}/u.test(nextFirst)) {
        // Author hyphen across line break ("RNA-\nguided" -> "RNA-guided"): keep hyphen, no space.
      } else {
        pushVirtualSpace();
      }
    }
    let prev = null;
    for (const cur of line.items) {
      if (!cur || !cur.str) continue;
      if (prev && !cur.sup && chars.length && chars[chars.length - 1] !== ' '
          && !/^\s/.test(cur.str) && !/^[.,;:!?)\]\u201D\u2019]/.test(cur.str)) {
        const gap = cur.x - (prev.x + prev.w);
        if (gap > Math.max(1.2, prev.h * 0.14)) pushVirtualSpace();
      }
      const norm = normalizeRun(cur.str);
      for (let k = 0; k < norm.text.length; k++) {
        let ch = norm.text[k];
        if (ch === '\u00ad') continue;
        if (/[\u2018\u2019\u2032]/.test(ch)) ch = "'";
        else if (/[\u201C\u201D\u2033]/.test(ch)) ch = '"';
        else if (/\s/.test(ch)) ch = ' ';
        if (ch === ' ' && (!chars.length || chars[chars.length - 1] === ' ')) continue;
        const rawIdx = norm.map[k];
        chars.push(ch);
        refs.push({item: cur, rawStart: rawIdx, rawEnd: rawIdx + 1});
      }
      prev = cur;
    }
  }
  while (chars.length && chars[chars.length - 1] === ' ') { chars.pop(); refs.pop(); }
  const text = chars.join('');
  return {text, low: text.toLowerCase(), refs};
}

function findAllSubstrings(haystack, needle, cap = 64) {
  const hits = [];
  if (!haystack || !needle) return hits;
  let pos = 0;
  while (hits.length < cap) {
    const at = haystack.indexOf(needle, pos);
    if (at < 0) break;
    hits.push({start: at, end: at + needle.length});
    pos = at + 1;
  }
  return hits;
}

function scoreContextMatch(streamLow, start, end, beforeCompact, afterCompact) {
  let score = 0;
  if (beforeCompact) {
    const leftC = compactWithMap(streamLow.slice(Math.max(0, start - 72), start)).text;
    let run = 0;
    const maxLen = Math.min(leftC.length, beforeCompact.length);
    for (let i = 1; i <= maxLen; i++) {
      if (leftC[leftC.length - i] === beforeCompact[beforeCompact.length - i]) run++;
      else break;
    }
    score += run * 2;
    const tail = beforeCompact.slice(-14);
    if (tail.length >= 4 && leftC.includes(tail)) score += tail.length;
  }
  if (afterCompact) {
    const rightC = compactWithMap(streamLow.slice(end, end + 72)).text;
    let run = 0;
    const maxLen = Math.min(rightC.length, afterCompact.length);
    for (let i = 0; i < maxLen; i++) {
      if (rightC[i] === afterCompact[i]) run++;
      else break;
    }
    score += run * 2;
    const head = afterCompact.slice(0, 14);
    if (head.length >= 4 && rightC.includes(head)) score += head.length;
  }
  return score;
}

function pickBestRange(ranges, streamLow, beforeCompact, afterCompact) {
  if (!ranges.length) return null;
  if (ranges.length === 1) {
    const only = ranges[0];
    return {...only, score: scoreContextMatch(streamLow, only.start, only.end, beforeCompact, afterCompact)};
  }
  let best = null;
  for (const r of ranges) {
    const score = scoreContextMatch(streamLow, r.start, r.end, beforeCompact, afterCompact);
    if (!best || score > best.score) best = {...r, score};
  }
  return best;
}

function itemSliceRect(item, minRaw, maxRaw) {
  const len = Math.max(1, item.str.length);
  const f0 = Math.max(0, Math.min(1, minRaw / len));
  const f1 = Math.max(f0, Math.min(1, maxRaw / len));
  const tx = item.transform;
  if (Array.isArray(tx) && tx.length >= 6 && (Math.abs(Number(tx[1]) || 0) > 0.01 || Number(tx[0]) < 0)) {
    const [a, b, c, d, e, f] = tx.map(Number);
    const sx = Math.hypot(a, b) || 1, sy = Math.hypot(c, d) || 1;
    const ux = a / sx, uy = b / sx, vx = c / sy, vy = d / sy;
    const d0 = item.w * f0, d1 = item.w * f1;
    const v0 = -item.h * 0.18, v1 = item.h * 0.86;
    const xs = [e + ux * d0 + vx * v0, e + ux * d1 + vx * v0, e + ux * d0 + vx * v1, e + ux * d1 + vx * v1];
    const ys = [f + uy * d0 + vy * v0, f + uy * d1 + vy * v0, f + uy * d0 + vy * v1, f + uy * d1 + vy * v1];
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  }
  return [item.x + item.w * f0, item.y - item.h * 0.18, item.x + item.w * f1, item.y + item.h * 0.86];
}

export function findRectsInItems(rawItems, query, {pageWidth = 612, view = null, contextBefore = '', contextAfter = ''} = {}) {
  const needle = normMatchStr(query);
  if (!needle || !Array.isArray(rawItems) || !rawItems.length) return null;
  const pw = Number((view && view.width) || pageWidth) || 612;
  const lines = orderPageLines(rawItems, pw);
  if (!lines.length) return null;
  const stream = buildItemStream(lines);
  if (!stream.low) return null;

  const beforeC = contextBefore ? compactWithMap(normMatchStr(contextBefore)).text : '';
  const afterC = contextAfter ? compactWithMap(normMatchStr(contextAfter)).text : '';

  // Tier 1: exact normalized match.
  let chosen = pickBestRange(findAllSubstrings(stream.low, needle), stream.low, beforeC, afterC);

  // Tier 2: whitespace/punctuation/diacritic-insensitive compact match.
  if (!chosen) {
    const cNeedle = compactWithMap(needle).text;
    if (cNeedle.length >= 2) {
      const cStream = compactWithMap(stream.low);
      const hits = findAllSubstrings(cStream.text, cNeedle).map(h => ({
        start: cStream.map[h.start],
        end: cStream.map[h.end - 1] + 1
      }));
      chosen = pickBestRange(hits, stream.low, beforeC, afterC);

      // Tier 3: head+tail anchor match for long selections spanning an inline artifact or caption.
      if (!chosen && cNeedle.length >= 36) {
        const anchorLen = Math.min(22, Math.floor(cNeedle.length * 0.35));
        const heads = findAllSubstrings(cStream.text, cNeedle.slice(0, anchorLen), 24);
        const tails = findAllSubstrings(cStream.text, cNeedle.slice(-anchorLen), 24);
        const minSpan = Math.floor(cNeedle.length * 0.68);
        const maxSpan = Math.ceil(cNeedle.length * 1.48);
        const pairs = [];
        for (const h of heads) {
          for (const t of tails) {
            const span = t.end - h.start;
            if (span >= minSpan && span <= maxSpan) {
              pairs.push({
                start: cStream.map[h.start],
                end: cStream.map[t.end - 1] + 1,
                diff: Math.abs(span - cNeedle.length)
              });
            }
          }
        }
        if (pairs.length) {
          pairs.sort((a, b) => a.diff - b.diff);
          chosen = pickBestRange(pairs.slice(0, 8), stream.low, beforeC, afterC);
        }
      }
    }
  }
  if (!chosen) return null;

  const byItem = new Map();
  for (let i = chosen.start; i < chosen.end; i++) {
    const ref = stream.refs[i];
    if (!ref || !ref.item) continue;
    const prev = byItem.get(ref.item);
    if (prev) {
      if (ref.rawStart < prev.minRaw) prev.minRaw = ref.rawStart;
      if (ref.rawEnd > prev.maxRaw) prev.maxRaw = ref.rawEnd;
    } else {
      byItem.set(ref.item, {minRaw: ref.rawStart, maxRaw: ref.rawEnd});
    }
  }
  const rawBoxes = [];
  for (const [item, bounds] of byItem) {
    const box = itemSliceRect(item, bounds.minRaw, bounds.maxRaw);
    if (box[2] - box[0] > 0.5 && box[3] - box[1] > 0.5) rawBoxes.push(box);
  }
  const rects = tidyRects(rawBoxes);
  if (!rects.length) return null;
  return {
    rects,
    offset: chosen.start,
    matchEnd: chosen.end,
    streamLength: stream.low.length,
    score: chosen.score || 0,
    text: stream.text.slice(chosen.start, chosen.end)
  };
}

export function createViewer({root, pdfjs, onPage = () => {}, onStatus = () => {}, onZoom = () => {},
                              onSelect = () => {}, onMarkTap = () => {}, onLinkTap = () => {},
                              onInk = () => {}, maxPixels = MAX_PIXELS} = {}) {
  if (!root) throw new Error('a root is required');
  let doc = null, frames = [], zoom = 1, page = 1, width = 0, density = 1, dead = false, finding = 0;
  let labels = [];
  let guide = null;
  const drawn = new Map();   // page number -> {canvas, task, scale}
  const pageItemsCache = new Map();   // bounded LRU: page number -> {view, items}
  const previewTasks = new WeakMap(); // target canvas -> {token, task}
  if (root.style && typeof root.style.removeProperty === 'function') root.style.removeProperty('--pdf-zoom');
  onZoom(1);

  const letGo = () => { try { doc && doc.destroy(); } catch (_) {} doc = null; };
  const measure = () => {
    const firstW = frames[0] && frames[0].frame && frames[0].frame.clientWidth
      ? frames[0].frame.clientWidth / Math.max(0.001, zoom) : 0;
    width = Math.max(120, firstW || root.clientWidth || root.offsetWidth || 320);
    density = Math.min(2, (typeof devicePixelRatio === 'number' && devicePixelRatio) || 1);
  };
  const centerCrop = () => {
    if (zoom <= 1.001 && root.classList && root.classList.contains('crop')) {
      const extra = (root.scrollWidth || 0) - (root.clientWidth || 0);
      if (extra > 2) root.scrollLeft = Math.round(extra / 2);
    }
  };

  async function layout() {
    root.textContent = '';
    frames = [];
    measure();
    for (let start = 1; start <= doc.numPages; start += 8) {
      const batch = [];
      for (let n = start; n < Math.min(doc.numPages + 1, start + 8); n++) {
        batch.push(doc.getPage(n).then(p => ({n, view: p.getViewport({scale: 1})})));
      }
      const views = await Promise.all(batch);
      if (dead) return;
      for (const {n, view} of views) {
        const frame = document.createElement('div');
        frame.className = 'pdf-page';
        frame.dataset.page = String(n);
        // The shape is known before anything is drawn, so nothing jumps once it is.
        frame.style.aspectRatio = `${view.width} / ${view.height}`;
        root.appendChild(frame);
        frames.push({n, frame, view, base: 0, boxes: [], linkBoxes: []});
      }
    }
    sizeFrames();
  }

  /* How big a page is drawn, as a multiple of its own PDF units, at zoom 1. The text laid over it
     is positioned as a share of the page and sized by this one number, so it is measured once
     here rather than read back from the page on every frame of a pinch — reading it there would
     be a layout for each page for each finger movement. */
  function sizeFrames() {
    for (const slot of frames) {
      const shown = slot.frame.clientWidth || 0;
      if (shown > 0 && slot.view.width > 0) slot.base = shown / Math.max(0.001, zoom) / slot.view.width;
    }
    sizeText();
  }
  function sizeText() {
    for (const slot of frames) {
      if (!slot.textLayer || !slot.base) continue;
      slot.textLayer.style.setProperty('--scale-factor', String(slot.base * zoom));
    }
  }

  async function draw(n) {
    const slot = frames[n - 1];
    if (!slot || dead) return;
    const {css, canvas: scale} = fitScale(slot.view, width, {zoom, density, maxPixels});
    const held = drawn.get(n);
    if (held && Math.abs(held.scale - scale) < 0.01) return;
    release(n);
    const pageObject = await doc.getPage(n);
    if (dead) return;
    const viewport = pageObject.getViewport({scale});
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    const task = pageObject.render({canvasContext: canvas.getContext('2d', {alpha: false}), viewport});
    drawn.set(n, {canvas, task, scale});
    try {
      await task.promise;
      if (dead) return;
      if (hideLineNumbers) await paintOutLineNumbers(n, pageObject, canvas);
      if (dead || drawn.get(n)?.canvas !== canvas) return;
      slot.frame.textContent = '';
      slot.textLayer = null;
      slot.frame.appendChild(canvas);
      paintMarks(slot);
      slot.frame.classList.add('ready');
      layText(slot, pageObject).catch(() => {});
    } catch (error) {
      if (!/cancel/i.test(String(error && error.message))) onStatus({type: 'error', error});
    }
    void css;
  }

  /* The words of the page, invisible, over the picture of them — pdf.js's own text layer. Nothing
     is read off it: it is there so a finger can take hold of a sentence, which is the one thing a
     canvas cannot offer. It is built only for the pages that carry a canvas, so a long paper holds
     three of these and not three hundred.

     The divs in it are placed as a share of the page and sized by --scale-factor, so the layer
     follows a pinch without being built again; the numbers that are measured against a font come
     right at the next draw, 140 ms after the fingers lift. */
  async function layText(slot, pageObject) {
    if (!pdfjs || typeof pdfjs.TextLayer !== 'function' || dead) return;
    const container = document.createElement('div');
    container.className = 'pdf-text';
    const viewport = pageObject.getViewport({scale: 1});
    const layer = new pdfjs.TextLayer({
      /* Flat spans, straight in the container: those are the ones pdf.js places as a share of the
         page, which is what lets the layer follow a pinch. The marked-content wrappers would put
         some of them in pixels instead. Unnormalized, as pdf.js's own viewer asks for it — the
         glyph widths the layer is measured by are the unnormalized ones. */
      textContentSource: pageObject.streamTextContent({includeMarkedContent: false, disableNormalization: true}),
      container, viewport
    });
    slot.reading = layer;
    await layer.render();
    if (dead || slot.reading !== layer || !slot.frame.classList.contains('ready')) { try { layer.cancel(); } catch (_) {} return; }
    slot.textLayer = container;
    slot.words = layer.textContentItemsStr.join('');
    slot.frame.appendChild(container);
    sizeText();
    paintLinks(slot);
  }

  /* Formal-paper cross-links over the page's text layer (Fig. 1A, Extended Data Fig. 2, Table 1,
     superscript 1–5, bracketed [1–5], author-year citations). Drawn as percentages of the page
     frame so a pinch carries them smoothly with zero per-frame relayout, and pointer-events:none
     so long-press text selection stays native everywhere on the page. */
  function paintLinks(slot) {
    slot.linkBoxes = [];
    const old = slot.frame.querySelector('.pdf-links');
    if (old) old.remove();
    if (!guide || !slot.textLayer || !slot.frame.classList.contains('ready')) return;
    if (guide.refPages && guide.refPages.has(slot.n)) return;
    const figs = guide.figures || [];
    const refs = guide.references || [];
    if (!figs.length && !refs.length) return;
    const frameRect = slot.frame.getBoundingClientRect();
    if (!frameRect || !(frameRect.width > 10) || !(frameRect.height > 10)) return;
    const owner = slot.frame.ownerDocument;
    if (!owner || typeof owner.createRange !== 'function') return;

    // Walk text nodes in the text layer, inserting a virtual space at <br> boundaries so
    // line-ending words never fuse with the next line's "Fig. 1B".
    const nodes = [];
    let raw = '';
    const walk = node => {
      for (let child = node.firstChild; child; child = child.nextSibling) {
        if (child.nodeType === 3) {
          const val = String(child.nodeValue || '');
          if (!val) continue;
          const start = raw.length;
          raw += val;
          nodes.push({node: child, start, end: raw.length});
        } else if (child.nodeType === 1) {
          if (child.tagName === 'BR') { if (raw && !/\s$/.test(raw)) raw += ' '; }
          else walk(child);
        }
      }
    };
    walk(slot.textLayer);
    if (!nodes.length || !raw) return;

    const norm = normalizeRun(raw);
    const pointAt = (offset, endSide) => {
      for (let i = 0; i < nodes.length; i++) {
        const entry = nodes[i];
        if (!endSide && offset >= entry.start && offset < entry.end) return {node: entry.node, offset: offset - entry.start};
        if (endSide && offset > entry.start && offset <= entry.end) return {node: entry.node, offset: offset - entry.start};
      }
      return null;
    };
    const rectsForRange = (sNorm, eNorm) => {
      const sRaw = rawOffset(norm.map, sNorm);
      const eRaw = rawOffset(norm.map, eNorm);
      const p1 = pointAt(sRaw, false);
      const p2 = pointAt(eRaw, true);
      if (!p1 || !p2) return [];
      try {
        const range = owner.createRange();
        range.setStart(p1.node, p1.offset);
        range.setEnd(p2.node, p2.offset);
        return [...range.getClientRects()]
          .filter(r => r && r.width > 1 && r.height > 1)
          .map(r => ({
            left: ((r.left - frameRect.left) / frameRect.width) * 100,
            top: ((r.top - frameRect.top) / frameRect.height) * 100,
            width: (r.width / frameRect.width) * 100,
            height: (r.height / frameRect.height) * 100
          }))
          .filter(b => b.left >= -1 && b.top >= -1 && b.left + b.width <= 101 && b.top + b.height <= 101 && b.width > 0.2 && b.height > 0.2);
      } catch (_) { return []; }
    };

    const placed = [];
    const overlapsExisting = box => placed.some(p => {
      const ox = Math.min(p.left + p.width, box.left + box.width) - Math.max(p.left, box.left);
      const oy = Math.min(p.top + p.height, box.top + box.height) - Math.max(p.top, box.top);
      return ox > 0 && oy > 0 && (ox * oy) / Math.max(0.01, box.width * box.height) > 0.4;
    });

    const layer = owner.createElement('div');
    layer.className = 'pdf-links';
    const addLinkBoxes = (rects, link) => {
      for (const box of rects) {
        if (overlapsExisting(box)) continue;
        placed.push(box);
        const bit = owner.createElement('div');
        if (link.kind === 'ref') bit.className = 'pdf-link ref';
        else bit.className = 'pdf-link fig';
        bit.style.cssText = `left:${box.left.toFixed(3)}%;top:${box.top.toFixed(3)}%;width:${box.width.toFixed(3)}%;height:${box.height.toFixed(3)}%`;
        layer.appendChild(bit);
        slot.linkBoxes.push({link, rect: box});
      }
    };

    if (figs.length) {
      for (const hit of mentionSpans(norm.text, {tables: true})) {
        const matched = matchMention(figs, hit);
        if (!matched) continue;
        addLinkBoxes(rectsForRange(hit.start, hit.end), {kind: 'figure', id: matched.id, label: hit.text});
      }
    }

    if (refs.length) {
      for (const hit of citationSpans(norm.text, refs)) {
        addLinkBoxes(rectsForRange(hit.start, hit.end), {kind: 'ref', ids: hit.refIds, label: hit.text});
      }
      // Superscript numeric citations (e.g. Nature / bioRxiv / Science: "systems1–5", "BREX)6")
      const byNum = new Map(refs.filter(r => r.num > 0).map(r => [r.num, r]));
      const maxNum = refs.reduce((m, r) => Math.max(m, r.num || 0), 0);
      if (maxNum > 0) {
        const spans = [...slot.textLayer.querySelectorAll('span:not(.markedContent)')];
        /* On the first page a number can be an author's or an address's. The gap before it tells the two apart as well, and is measured between
           the letters: a space can be a piece of no width, or the end of the piece before. */
        const prose = slot.n === 1 && guide.prose, before = piece => raw.slice(0, (nodes.find(entry => entry.node.parentNode === piece) || {}).start);
        const inked = piece => {
          const box = piece.getBoundingClientRect(), text = piece.textContent || '', node = piece.firstChild;
          if (text === text.trim() || !node || node.nodeType !== 3) return box;
          try {
            const range = owner.createRange();
            range.setStart(node, text.length - text.trimStart().length);
            range.setEnd(node, text.trimEnd().length);
            const ink = range.getBoundingClientRect();
            return ink.width > 0 ? ink : box;
          } catch (_) { return box; }
        };
        const beside = (left, right) => !!left && !!right && inked(right).left - inked(left).right < inked(left).height * 0.15;
        const written = (i, step) => { while (spans[i += step]) if ((spans[i].textContent || '').trim()) return spans[i]; return null; };
        for (let i = 0; i < spans.length; i++) {
          const sp = spans[i];
          const text = normalizeRun(sp.textContent || '').text.trim();
          if (!text || text.length > 14 || !/^\d{1,3}(?:\s*[,\u2013\u2014-]\s*\d{1,3})*$/.test(text)) continue;
          const r = sp.getBoundingClientRect();
          if (!r || !(r.width > 1) || !(r.height > 1)) continue;
          // Look back across up to 4 non-empty spans for a larger/lower baseline body span on the same line
          let prevText = '', isSup = false;
          for (let j = i - 1; j >= Math.max(0, i - 5); j--) {
            const pText = normalizeRun(spans[j].textContent || '').text;
            if (!pText.trim()) continue;
            const pr = spans[j].getBoundingClientRect();
            if (!pr || !(pr.height > 1)) continue;
            if (!prevText) prevText = pText;
            const sameBand = Math.abs((r.top + r.height / 2) - (pr.top + pr.height / 2)) < pr.height * 1.15;
            if (sameBand && r.height < pr.height * 0.88 && (r.bottom < pr.bottom - pr.height * 0.14 || r.top < pr.top - pr.height * 0.06)) {
              isSup = true;
              prevText = pText;
              break;
            }
            if (!sameBand) break;
          }
          if (!isSup) continue;
          const nextText = spans[i + 1] ? normalizeRun(spans[i + 1].textContent || '').text : '';
          if (!isSafeSupContext(text, prevText, maxNum, nextText)) continue;
          if (prose) {
            const next = written(i, 1);
            if (!inSentence(prose, before(sp), {apart: !beside(written(i, -1), sp), joined: beside(sp, next) && /^\s*\p{L}/u.test(next.textContent)})) continue;
          }
          const nums = expandNumericList(text, maxNum).filter(n => byNum.has(n));
          if (!nums.length) continue;
          const box = {
            left: ((r.left - frameRect.left) / frameRect.width) * 100,
            top: ((r.top - frameRect.top) / frameRect.height) * 100,
            width: (r.width / frameRect.width) * 100,
            height: (r.height / frameRect.height) * 100
          };
          addLinkBoxes([box], {kind: 'ref', ids: nums.map(n => byNum.get(n).id), label: text});
        }
      }
    }

    if (layer.childNodes.length) {
      // Keep under .pdf-text (same z-index as .pdf-marks) so long-press selection stays native.
      slot.frame.insertBefore(layer, slot.textLayer);
    }
  }

  const svgEl = tag => (document.createElementNS
    ? document.createElementNS('http://www.w3.org/2000/svg', tag)
    : document.createElement(tag));

  /* The reader's own marks, laid over the page. They are shares of the page, so they need no
     redrawing when it is zoomed — only when the page itself is drawn again. */
  let marks = new Map();
  function paintMarks(slot) {
    slot.boxes = [];
    const mine = marks.get(slot.n);
    if (!mine || !mine.length) return;
    const layer = document.createElement('div');
    layer.className = 'pdf-marks';
    let inkSvg = null;
    const ensureInkSvg = () => {
      if (inkSvg || !slot.view || !slot.view.width || !slot.view.height) return inkSvg;
      inkSvg = svgEl('svg');
      inkSvg.setAttribute('class', 'pdf-ink-svg');
      inkSvg.setAttribute('viewBox', `0 0 ${slot.view.width} ${slot.view.height}`);
      inkSvg.setAttribute('preserveAspectRatio', 'none');
      inkSvg.setAttribute('aria-hidden', 'true');
      layer.appendChild(inkSvg);
      return inkSvg;
    };
    for (const mark of mine) {
      if (mark.kind === 'ink' && Array.isArray(mark.paths) && mark.paths.length) {
        const dList = inkSvgPaths(slot.view, mark.paths);
        if (dList.length) {
          const svg = ensureInkSvg();
          if (svg) {
            for (const d of dList) {
              const p = svgEl('path');
              p.setAttribute('d', d);
              p.setAttribute('fill', 'none');
              p.setAttribute('stroke', mark.colour || '#ffd400');
              const sw = Number(mark.width || DEFAULT_INK_WIDTH);
              p.setAttribute('stroke-width', String(sw));
              if (sw >= 9) p.setAttribute('stroke-opacity', '0.38');
              p.setAttribute('stroke-linecap', 'round');
              p.setAttribute('stroke-linejoin', 'round');
              svg.appendChild(p);
            }
          }
          const pw = Number(slot.view && slot.view.width) || 0;
          const ph = Number(slot.view && slot.view.height) || 0;
          const toPct = (x, y) => {
            const [vx, vy] = slot.view.convertToViewportPoint ? slot.view.convertToViewportPoint(x, y) : [x, ph - y];
            return [(vx / pw) * 100, (vy / ph) * 100];
          };
          const pctPaths = (pw > 0 && ph > 0) ? mark.paths.map(path => {
            const pts = [];
            for (let i = 0; i < path.length - 1; i += 2) {
              const x = Number(path[i]), y = Number(path[i + 1]);
              if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
              const [px, py] = toPct(x, y);
              if (Number.isFinite(px) && Number.isFinite(py)) pts.push([px, py]);
            }
            return pts;
          }).filter(pts => pts.length >= 2) : [];
          for (const box of markRects(slot.view, mark.rects)) slot.boxes.push({mark, rect: box, paths: pctPaths});
        }
        continue;
      }
      for (const box of markRects(slot.view, mark.rects)) {
        const bit = document.createElement('div');
        bit.className = `pdf-mark ${mark.kind === 'underline' ? 'underline' : 'highlight'}`;
        bit.style.cssText = `left:${box.left}%;top:${box.top}%;width:${box.width}%;height:${box.height}%;--mark:${mark.colour}`;
        if (mark.text) bit.title = mark.text.slice(0, 120);
        layer.appendChild(bit);
        /* Where each box ended up, kept so a tap can be answered without asking the page: the
           boxes carry no listeners and take no touches of their own, or they would be between the
           finger and the words underneath. */
        slot.boxes.push({mark, rect: box});
      }
    }
    if (layer.childNodes.length) slot.frame.appendChild(layer);
  }

  /* One page's marks drawn again, without the canvas being drawn again with them. */
  function repaint(n) {
    const slot = frames[n - 1];
    if (!slot) return;
    const layer = slot.frame.querySelector('.pdf-marks');
    if (layer) layer.remove();
    if (!slot.frame.classList.contains('ready')) return;
    paintMarks(slot);
    // The words stay on top of the marks, or a highlighted sentence cannot be selected again.
    if (slot.textLayer) slot.frame.appendChild(slot.textLayer);
  }

  function release(n) {
    const held = drawn.get(n);
    if (!held) return;
    try { held.task.cancel(); } catch (_) {}
    held.canvas.width = held.canvas.height = 0;   // iOS only frees canvas memory when it is emptied
    drawn.delete(n);
    const slot = frames[n - 1];
    if (!slot) return;
    // The words go with the picture: a page that is not drawn is not one anybody can select on.
    if (slot.reading) { try { slot.reading.cancel(); } catch (_) {} }
    slot.reading = null; slot.textLayer = null; slot.words = ''; slot.linkBoxes = [];
    slot.frame.textContent = ''; slot.frame.classList.remove('ready');
  }

  /* Everything on screen thrown away and drawn again — after a zoom, where every canvas is now
     the wrong size. */
  function redraw() { for (const n of [...drawn.keys()]) release(n); look(); }

  function keep(list) {
    const wanted = new Set(list);
    for (const n of [...drawn.keys()]) if (!wanted.has(n)) release(n);
    for (const n of list) draw(n);
  }

  const look = () => {
    if (!doc || !frames.length) return;
    const tops = frames.map(f => f.frame.offsetTop);
    const at = nearestPage(tops, root.scrollTop, root.clientHeight || 0);
    keep(nearby(at, frames.length));
    if (at !== page) { page = at; onPage(page, frames.length); }
  };

  /* ---- the words under the finger ---- */
  /* The page a mark would go on, and where on it. A selection is the phone's own — a long press
     puts the handles there, which is the gesture a reader of this app already knows — and all that
     is done here is turning what it covers into the page's own coordinates.

     A mark belongs to ONE page: a selection that runs over the foot of one page and onto the next
     gives boxes in two frames, and only the first page's are made into a mark. The caller is told
     that is what happened rather than left to wonder where the rest went. */
  const labelOf = n => String((labels && labels[n - 1]) || n);
  function readSelection() {
    let picked = null;
    try { picked = root.ownerDocument && root.ownerDocument.getSelection ? root.ownerDocument.getSelection() : null; }
    catch (_) { return null; }
    if (!picked || picked.isCollapsed || !picked.rangeCount) return null;
    let range = null;
    try { range = picked.getRangeAt(0); } catch (_) { return null; }
    if (!range || !root.contains(range.commonAncestorContainer)) return null;
    const words = markText(String(picked.toString() || ''));
    if (!words) return null;
    const boxes = [...range.getClientRects()].filter(r => r && r.width > 0.5 && r.height > 0.5);
    if (!boxes.length) return null;
    const pages = [];
    for (const slot of frames) {
      if (!slot.textLayer) continue;
      const frame = slot.frame.getBoundingClientRect();
      const mine = boxes.filter(r => {
        const x = (r.left + r.right) / 2, y = (r.top + r.bottom) / 2;
        return x >= frame.left && x <= frame.right && y >= frame.top && y <= frame.bottom;
      });
      if (mine.length) pages.push({slot, frame, rects: mine});
    }
    if (!pages.length) return null;
    const first = pages[0];
    const rects = tidyRects(toPdfRects({frame: first.frame, rects: first.rects, view: first.slot.view}));
    if (!rects.length) return null;
    const near = first.rects.reduce((all, r) => ({
      left: Math.min(all.left, r.left), right: Math.max(all.right, r.right),
      top: Math.min(all.top, r.top), bottom: Math.max(all.bottom, r.bottom)
    }), {left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity});
    return {
      page: first.slot.n, pageIndex: first.slot.n - 1, pageLabel: labelOf(first.slot.n),
      text: words, rects, pageHeight: pageHeightOf(first.slot.view),
      offset: offsetIn(first.slot.words || '', words),
      spans: pages.length > 1, at: near
    };
  }

  /* Which of the reader's own marks a tap landed on. The boxes carry no listeners and take no
     touches: they lie over the words, and one that answered a touch would be between the finger
     and the sentence it is trying to take hold of. */
  function markUnder(x, y) {
    for (const slot of frames) {
      if (!slot.boxes || !slot.boxes.length) continue;
      const frame = slot.frame.getBoundingClientRect();
      if (!frame.width || !frame.height) continue;
      if (x < frame.left || x > frame.right || y < frame.top || y > frame.bottom) continue;
      const hit = markAt(slot.boxes, {x: ((x - frame.left) / frame.width) * 100, y: ((y - frame.top) / frame.height) * 100});
      if (hit) return {mark: hit.mark, page: slot.n, at: {left: x - 1, right: x + 1, top: y - 1, bottom: y + 1}};
    }
    return null;
  }

  /* Which in-text link (figure mention or citation) a tap landed on. */
  function linkUnder(x, y) {
    for (const slot of frames) {
      if (!slot.linkBoxes || !slot.linkBoxes.length) continue;
      const frame = slot.frame.getBoundingClientRect();
      if (!frame.width || !frame.height) continue;
      if (x < frame.left || x > frame.right || y < frame.top || y > frame.bottom) continue;
      const hit = linkAt(slot.linkBoxes, {x: ((x - frame.left) / frame.width) * 100, y: ((y - frame.top) / frame.height) * 100});
      if (hit) return {link: hit.link, page: slot.n, at: {left: x - 1, right: x + 1, top: y - 1, bottom: y + 1}};
    }
    return null;
  }

  let sayingSelection = null, saidSelection = false;
  const onSelectionChange = () => {
    clearTimeout(sayingSelection);
    // The handles are dragged a character at a time; the bar is told once the finger has stopped.
    sayingSelection = setTimeout(() => {
      const picked = readSelection();
      if (!picked && !saidSelection) return;
      saidSelection = !!picked;
      onSelect(picked);
    }, 90);
  };
  try { root.ownerDocument.addEventListener('selectionchange', onSelectionChange); } catch (_) {}

  let waiting = false;
  const onScroll = () => {
    if (waiting) return;
    waiting = true;
    requestAnimationFrame(() => { waiting = false; look(); });
  };
  root.addEventListener('scroll', onScroll, {passive: true});

  /* ---- the fingers, trackpad & Apple Pencil ---- */
  let pinch = null, gestureZoom = 0, lastTap = null, settle = null, touchStartAt = null, lastLinkTouch = 0, lastMarkTouch = 0;
  let drawMode = {on: false, colour: '#ff6666', width: DEFAULT_INK_WIDTH};
  /* Preprint margin line numbers, painted out of the drawn page in the paper's own colour when the
     reader asks for it. The boxes are found once per page from its text and kept. */
  let hideLineNumbers = false;
  const lineBoxCache = new Map();
  const lineBoxesOf = (n, pageObject) => {
    if (lineBoxCache.has(n)) return lineBoxCache.get(n);
    const job = pageObject.getTextContent()
      .then(tc => ({view: Array.from(pageObject.view || [0, 0, 612, 792]).map(Number), rotate: Number(pageObject.rotate) || 0,
        boxes: findLineNumberBoxes((tc && tc.items) || [], Array.from(pageObject.view || [0, 0, 612, 792]).map(Number))}))
      .catch(() => ({view: [0, 0, 612, 792], rotate: 0, boxes: []}));
    lineBoxCache.set(n, job);
    return job;
  };
  async function paintOutLineNumbers(n, pageObject, canvas) {
    if (!hideLineNumbers || !canvas || !(canvas.width > 0)) return false;
    const info = await lineBoxesOf(n, pageObject);
    if (!info.boxes.length || info.rotate % 360) return false;
    return paintLineBoxes(canvas, info.boxes, info.view);
  }
  let activeInk = null, lastPenAt = 0, penSeen = false;
  const hasStylusTouch = touches => !!(touches && [...touches].some(t => t && t.touchType === 'stylus'));

  function slotAt(x, y) {
    for (const slot of frames) {
      if (!slot.view || !slot.frame) continue;
      const rect = slot.frame.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return {slot, rect};
    }
    return null;
  }

  const onPointerDown = event => {
    if (!drawMode.on) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const isPen = event.pointerType === 'pen';
    if (isPen) {
      penSeen = true;
      lastPenAt = Date.now();
      if (root.classList) root.classList.add('pen-seen');
      // A pen landing always pre-empts a palm/touch stroke or bogus palm+pen pinch.
      if (activeInk && activeInk.pointerType === 'touch') finishInk({pointerId: activeInk.id}, true);
      if (pinch) pinch = null;
    } else if (event.pointerType === 'touch' && (penSeen || Date.now() - lastPenAt < 1200)) {
      // Once Apple Pencil is active, fingers pan/scroll instead of leaving palm smears.
      return;
    }
    if (activeInk) {
      if (activeInk.id !== event.pointerId) finishInk({pointerId: activeInk.id}, true);
      else return;
    }
    const hit = slotAt(event.clientX, event.clientY);
    if (!hit) return;
    try { event.preventDefault(); } catch (_) {}
    try { if (root.setPointerCapture) root.setPointerCapture(event.pointerId); } catch (_) {}
    const {slot, rect} = hit;
    const svg = svgEl('svg');
    svg.setAttribute('class', 'pdf-ink-live');
    svg.setAttribute('viewBox', `0 0 ${rect.width} ${rect.height}`);
    svg.setAttribute('preserveAspectRatio', 'none');
    const pathEl = svgEl('path');
    const x0 = Math.max(0, Math.min(rect.width, event.clientX - rect.left));
    const y0 = Math.max(0, Math.min(rect.height, event.clientY - rect.top));
    pathEl.setAttribute('fill', 'none');
    pathEl.setAttribute('stroke', drawMode.colour || '#ff6666');
    const pxWidth = Math.max(1.5, (drawMode.width || DEFAULT_INK_WIDTH) * (rect.width / (slot.view.width || rect.width)));
    pathEl.setAttribute('stroke-width', String(Math.round(pxWidth * 100) / 100));
    if ((drawMode.width || 0) >= 9) pathEl.setAttribute('stroke-opacity', '0.38');
    pathEl.setAttribute('stroke-linecap', 'round');
    pathEl.setAttribute('stroke-linejoin', 'round');
    pathEl.setAttribute('d', `M${Math.round(x0 * 10) / 10} ${Math.round(y0 * 10) / 10}`);
    svg.appendChild(pathEl);
    slot.frame.appendChild(svg);
    activeInk = {
      id: event.pointerId,
      pointerType: event.pointerType || 'touch',
      at: Date.now(),
      slot, rect, svg, pathEl,
      points: [{x: rect.left + x0, y: rect.top + y0}],
      d: `M${Math.round(x0 * 10) / 10} ${Math.round(y0 * 10) / 10}`
    };
  };
  const onPointerMove = event => {
    if (!activeInk || event.pointerId !== activeInk.id) return;
    if (event.pointerType === 'pen') lastPenAt = Date.now();
    try { event.preventDefault(); } catch (_) {}
    const liveRect = activeInk.slot.frame.getBoundingClientRect ? activeInk.slot.frame.getBoundingClientRect() : activeInk.rect;
    const rect = liveRect && liveRect.width && liveRect.height ? liveRect : activeInk.rect;
    const batch = typeof event.getCoalescedEvents === 'function' ? event.getCoalescedEvents() : [event];
    const events = batch && batch.length ? batch : [event];
    for (const ev of events) {
      const rxRaw = Math.max(0, Math.min(rect.width, ev.clientX - rect.left));
      const ryRaw = Math.max(0, Math.min(rect.height, ev.clientY - rect.top));
      const normX = activeInk.rect.left + rxRaw * (activeInk.rect.width / (rect.width || 1));
      const normY = activeInk.rect.top + ryRaw * (activeInk.rect.height / (rect.height || 1));
      const last = activeInk.points[activeInk.points.length - 1];
      if (Math.hypot(normX - last.x, normY - last.y) < 1.2) continue;
      activeInk.points.push({x: normX, y: normY});
      const rx = Math.round((normX - activeInk.rect.left) * 10) / 10;
      const ry = Math.round((normY - activeInk.rect.top) * 10) / 10;
      activeInk.d += ` L${rx} ${ry}`;
    }
    activeInk.pathEl.setAttribute('d', activeInk.d);
  };
  const finishInk = (event, cancelled = false) => {
    if (!activeInk || (event && event.pointerId !== activeInk.id)) return;
    const stroke = activeInk;
    activeInk = null;
    try { if (event && root.releasePointerCapture) root.releasePointerCapture(event.pointerId); } catch (_) {}
    try { stroke.svg.remove(); } catch (_) {}
    if (cancelled || !stroke.points.length) return;
    const rawPdf = stroke.points.length >= 2
      ? toPdfPath({frame: stroke.rect, points: stroke.points, view: stroke.slot.view})
      : [];
    let simple = rawPdf.length >= 4 ? simplifyStroke(rawPdf, 0.6) : [];
    const bbox = simple.length >= 4 ? inkBounds([simple], 0) : null;
    if (!bbox || (bbox[2] - bbox[0] < 2 && bbox[3] - bbox[1] < 2)) {
      // Short press/tap: write a crisp dot (period or dot on "i") rather than dropping it.
      if (Date.now() - stroke.at > 600) return;
      const p0 = stroke.points[0];
      const dotPdf = toPdfPath({frame: stroke.rect, points: [p0, {x: p0.x + 0.4, y: p0.y}], view: stroke.slot.view});
      if (dotPdf.length < 4) return;
      simple = Math.hypot(dotPdf[2] - dotPdf[0], dotPdf[3] - dotPdf[1]) >= 0.05
        ? dotPdf
        : [dotPdf[0], dotPdf[1], Math.round((dotPdf[0] + 0.3) * 1000) / 1000, dotPdf[1]];
    }
    onInk({
      page: stroke.slot.n,
      pageIndex: stroke.slot.n - 1,
      pageLabel: labelOf(stroke.slot.n),
      paths: [simple],
      width: drawMode.width || DEFAULT_INK_WIDTH,
      colour: drawMode.colour || '#ff6666',
      pageHeight: pageHeightOf(stroke.slot.view)
    });
  };
  const onPointerUp = event => finishInk(event, false);
  const onPointerCancel = event => finishInk(event, true);

  const onTouchStart = event => {
    const stylus = hasStylusTouch(event.touches);
    if (drawMode.on && stylus) {
      penSeen = true;
      lastPenAt = Date.now();
      if (root.classList) root.classList.add('pen-seen');
      try { event.preventDefault(); } catch (_) {}
      return;
    }
    if (event.touches && event.touches.length === 2) {
      // Never convert Apple Pencil + resting palm into a pinch-zoom.
      if ((activeInk && activeInk.pointerType === 'pen') || stylus) return;
      if (activeInk) finishInk({pointerId: activeInk.id}, true);
      const slot = frames[page - 1];
      const anchor = slot ? {
        page,
        down: ((root.scrollTop || 0) - (slot.frame.offsetTop || 0)) / (slot.frame.offsetHeight || 1),
        across: (root.scrollLeft || 0) + (root.clientWidth || 0) / 2,
        startZoom: zoom
      } : null;
      pinch = {gap: fingerGap(event.touches), zoom, anchor};
      touchStartAt = null;
      clearTimeout(settle);
    } else if (!drawMode.on && event.touches && event.touches.length === 1) {
      touchStartAt = {x: event.touches[0].clientX, y: event.touches[0].clientY, at: Date.now()};
    }
  };
  const restoreAnchor = anchor => {
    if (!anchor) return;
    const slot = frames[(anchor.page || page) - 1];
    if (!slot) return;
    const back = afterZoom({
      down: anchor.down, across: anchor.across,
      pageTop: slot.frame.offsetTop || 0,
      pageHeight: slot.frame.offsetHeight || 1,
      viewWidth: root.clientWidth || 0,
      ratio: zoom / (anchor.startZoom || 1)
    });
    root.scrollTop = back.top;
    root.scrollLeft = back.left;
  };
  const onTouchMove = event => {
    if (drawMode.on && hasStylusTouch(event.touches)) {
      try { event.preventDefault(); } catch (_) {}
      return;
    }
    if (!pinch || !event.touches || event.touches.length !== 2) return;
    event.preventDefault();
    api.setZoom(pinchZoom(pinch.zoom, pinch.gap, fingerGap(event.touches)), {draw: false});
  };
  const onTouchEnd = event => {
    if (pinch && (!event.touches || event.touches.length < 2)) {
      const anchor = pinch.anchor;
      pinch = null;
      restoreAnchor(anchor);
      centerCrop();
      // Drawn again once the fingers have settled, so a wobble does not start a render each frame.
      clearTimeout(settle);
      settle = setTimeout(redraw, 140);
      return;
    }
    if (drawMode.on) return;
    const touch = event.changedTouches && event.changedTouches[0];
    if (!touch || (event.touches && event.touches.length)) return;
    const started = touchStartAt;
    touchStartAt = null;
    const tap = {at: Date.now(), x: touch.clientX, y: touch.clientY};
    const quickTap = !started || (Math.hypot(tap.x - started.x, tap.y - started.y) < 12 && tap.at - started.at < 400);
    // An in-text figure or citation link wins over marks and double-tap zoom on a clean tap.
    if (quickTap && !readSelection()) {
      const linkHit = linkUnder(tap.x, tap.y);
      if (linkHit) { lastTap = null; lastLinkTouch = tap.at; onLinkTap(linkHit.link, linkHit); return; }
    }
    /* A tap on a mark the reader already made is about that mark, not about zooming: it is the
       only way to take one off again on a phone, so it wins over the double tap. */
    const hit = markUnder(tap.x, tap.y);
    if (hit) { lastTap = null; lastMarkTouch = tap.at; onMarkTap(hit.mark, hit); return; }
    if (isDoubleTap(lastTap, tap)) { api.setZoom(zoom > 1.01 ? 1 : 2); lastTap = null; }
    else lastTap = tap;
  };
  // Trackpad / mouse click on iPad or Mac Safari: answers both in-text links and existing marks.
  const onClick = event => {
    if (drawMode.on || readSelection()) return;
    // Ignore the synthesized click after ANY handled touch (link or mark) so a highlighted citation never fires both.
    if (Date.now() - Math.max(lastLinkTouch, lastMarkTouch) < 600) return;
    const linkHit = linkUnder(event.clientX, event.clientY);
    if (linkHit) { onLinkTap(linkHit.link, linkHit); return; }
    const hit = markUnder(event.clientX, event.clientY);
    if (hit) onMarkTap(hit.mark, hit);
  };
  // Trackpad pinch-to-zoom: Safari sends gesturestart/change/end; Chrome/Firefox send ctrlKey wheel.
  let gestureAnchor = null;
  const onGestureStart = event => {
    try { event.preventDefault(); } catch (_) {}
    const slot = frames[page - 1];
    gestureAnchor = slot ? {
      page,
      down: ((root.scrollTop || 0) - (slot.frame.offsetTop || 0)) / (slot.frame.offsetHeight || 1),
      across: (root.scrollLeft || 0) + (root.clientWidth || 0) / 2,
      startZoom: zoom
    } : null;
    gestureZoom = zoom;
    clearTimeout(settle);
  };
  const onGestureChange = event => {
    if (!gestureZoom || !Number.isFinite(event.scale)) return;
    try { event.preventDefault(); } catch (_) {}
    api.setZoom(clampZoom(gestureZoom * event.scale), {draw: false});
  };
  const onGestureEnd = event => {
    if (!gestureZoom) return;
    try { event.preventDefault(); } catch (_) {}
    const anchor = gestureAnchor;
    gestureAnchor = null;
    gestureZoom = 0;
    restoreAnchor(anchor);
    centerCrop();
    clearTimeout(settle);
    settle = setTimeout(redraw, 140);
  };
  const onWheel = event => {
    if (!event.ctrlKey || !Number.isFinite(event.deltaY)) return;
    event.preventDefault();
    const next = clampZoom(zoom * Math.exp(-event.deltaY * 0.008));
    api.setZoom(next, {draw: false});
    clearTimeout(settle);
    settle = setTimeout(redraw, 140);
  };
  root.addEventListener('pointerdown', onPointerDown);
  root.addEventListener('pointermove', onPointerMove);
  root.addEventListener('pointerup', onPointerUp);
  root.addEventListener('pointercancel', onPointerCancel);
  root.addEventListener('touchstart', onTouchStart, {passive: false});
  root.addEventListener('touchmove', onTouchMove, {passive: false});
  root.addEventListener('touchend', onTouchEnd, {passive: true});
  root.addEventListener('click', onClick);
  root.addEventListener('gesturestart', onGestureStart, {passive: false});
  root.addEventListener('gesturechange', onGestureChange, {passive: false});
  root.addEventListener('gestureend', onGestureEnd, {passive: false});
  root.addEventListener('wheel', onWheel, {passive: false});

  const api = {
    async open(bytes, options = {}) {
      const {deferDraw = false, ...docOptions} = options || {};
      onStatus({type: 'loading'});
      const task = pdfjs.getDocument({data: bytes, ...docOptions});
      doc = await task.promise;
      // What a page is NUMBERED, which is not what it is counted as: the sidebar on the Mac shows
      // the printed number, and a paper that opens on page 41 says 41 there.
      labels = await doc.getPageLabels().catch(() => null) || [];
      if (dead) { if (!finding) letGo(); return 0; }      // closed while it was opening
      await layout();
      if (dead) return 0;
      page = 1;
      onPage(1, doc.numPages);
      onStatus({type: 'ready', pages: doc.numPages});
      if (!deferDraw || (root.hidden === false && (root.clientWidth || 0) > 0)) { measure(); look(); sizeFrames(); centerCrop(); }
      return doc.numPages;
    },
    goto(n, {smooth = true} = {}) {
      const slot = frames[Math.max(1, Math.min(frames.length, Math.round(Number(n) || 1))) - 1];
      if (!slot) return page;
      try { slot.frame.scrollIntoView({block: 'start', behavior: smooth ? 'smooth' : 'auto'}); }
      catch (_) { root.scrollTop = slot.frame.offsetTop; }
      look();
      return page;
    },
    /* One step along the named sizes from wherever a pinch happened to leave it. */
    zoomBy(step) {
      const above = ZOOMS.findIndex(z => z > zoom + 0.001);
      const next = step > 0
        ? (above < 0 ? ZOOMS[ZOOMS.length - 1] : ZOOMS[above])
        : ZOOMS[Math.max(0, (above < 0 ? ZOOMS.length : above) - 2)];
      return api.setZoom(next ?? zoom);
    },
    /* The page grows at once — the canvas it already has is simply stretched — and is drawn again
       sharp a moment later, so a pinch follows the fingers instead of waiting for the renderer. */
    setZoom(value, {draw = true} = {}) {
      const next = clampZoom(value);
      if (Math.abs(next - zoom) < 0.001 && draw) return zoom;
      const was = zoom;
      // Where the reader is, before the pixels mean something else.
      const slot = draw ? frames[page - 1] : null;
      const held = slot ? {
        down: ((root.scrollTop || 0) - (slot.frame.offsetTop || 0)) / (slot.frame.offsetHeight || 1),
        across: (root.scrollLeft || 0) + (root.clientWidth || 0) / 2
      } : null;
      zoom = next;
      root.style.setProperty('--pdf-zoom', String(zoom));
      sizeText();   // arithmetic, not a measurement: a pinch must not cost a layout per frame
      onZoom(zoom);
      if (draw) redraw();
      if (held && slot) {
        const back = afterZoom({...held, pageTop: slot.frame.offsetTop || 0,
                                pageHeight: slot.frame.offsetHeight || 1,
                                viewWidth: root.clientWidth || 0, ratio: next / (was || 1)});
        root.scrollTop = back.top;
        root.scrollLeft = back.left;
      }
      if (draw) centerCrop();
      return zoom;
    },
    get zoom() { return zoom; },
    /* Given the annotations as Zotero holds them; the pages already drawn take them at once. */
    setMarks(annotations) {
      marks = new Map();
      for (const row of annotations || []) {
        const place = markPlace(row);
        if (!place || !place.rects.length) continue;
        if (!marks.has(place.page)) marks.set(place.page, []);
        marks.get(place.page).push(place);
      }
      for (const slot of frames) repaint(slot.n);
      return marks.size;
    },
    page: () => page,
    pages: () => frames.length,
    /* What a page is numbered, which is what Zotero writes beside a mark. */
    label: n => labelOf(n),
    /* What the reader has hold of, asked for rather than waited for: the bar's buttons work from
       this, so a mark is made from the selection as it is at the moment the button is pressed. */
    selection: () => readSelection(),
    clearSelection() {
      try { const picked = root.ownerDocument.getSelection(); if (picked) picked.removeAllRanges(); } catch (_) {}
      saidSelection = false;
    },
    /* A mark the reader has just made, drawn before the server has answered. */
    addMark(annotation) {
      const place = markPlace(annotation);
      if (!place || !place.rects.length) return 0;
      if (!marks.has(place.page)) marks.set(place.page, []);
      marks.get(place.page).push(place);
      repaint(place.page);
      return place.page;
    },
    /* And one taken off. A mark the server never took has no key; it is dropped by its place. */
    dropMark(key) {
      let gone = 0;
      for (const [page, list] of marks) {
        const left = list.filter(mark => !(key && mark.key === key));
        if (left.length === list.length) continue;
        gone += list.length - left.length;
        marks.set(page, left);
        repaint(page);
      }
      return gone;
    },
    /* Paper guide (figures, tables, references) for in-text links: painted immediately on ready pages. */
    setGuide(nextGuide) {
      guide = nextGuide || null;
      for (const slot of frames) paintLinks(slot);
    },
    /* Extract line-grouped text from every page of the open PDF + page aspect sizes + PDF bookmarks. */
    async extractTexts() {
      const pages = new Map();
      const pageSizes = new Map();
      const bookmarks = [];
      if (!doc || dead) return {pages, pageSizes, bookmarks};
      for (let start = 1; start <= doc.numPages; start += 6) {
        if (dead || !doc) return {pages, pageSizes, bookmarks};
        const nums = [];
        for (let n = start; n < Math.min(doc.numPages + 1, start + 6); n++) nums.push(n);
        const rows = await Promise.all(nums.map(async n => {
          try {
            const p = await doc.getPage(n);
            const view = typeof p.getViewport === 'function' ? p.getViewport({scale: 1}) : {width: 612, height: 792};
            const content = await p.getTextContent();
            return {n, view, text: orderPageItems((content && content.items) || [], view && view.width)};
          } catch (_) { return null; }
        }));
        for (const row of rows) {
          if (!row) continue;
          if (row.view && row.view.width > 0 && row.view.height > 0) pageSizes.set(row.n, {width: row.view.width, height: row.view.height});
          pages.set(row.n, row.text);
        }
      }
      try {
        const raw = typeof doc.getOutline === 'function' ? await doc.getOutline() : null;
        const walkOutline = async (items, level) => {
          for (const entry of items || []) {
            if (dead || !doc) return;
            let pageNum = 0;
            try {
              const dest = typeof entry.dest === 'string' ? await doc.getDestination(entry.dest) : entry.dest;
              if (Array.isArray(dest) && dest[0]) {
                const idx = await doc.getPageIndex(dest[0]);
                if (Number.isFinite(idx)) pageNum = idx + 1;
              }
            } catch (_) {}
            if (entry && entry.title && pageNum >= 1) bookmarks.push({heading: String(entry.title), page: pageNum, level});
            if (entry && Array.isArray(entry.items) && entry.items.length) await walkOutline(entry.items, level + 1);
          }
        };
        if (Array.isArray(raw) && raw.length) await walkOutline(raw, 1);
      } catch (_) {}
      return {pages, pageSizes, bookmarks};
    },
    /* Locate selected prose (e.g. from Mobile Article Reader mode) in PDF user-space coordinates
       so highlights and underlines created in Article mode become native Zotero PDF annotations. */
    async findTextRects(query, {pageHint = 1, contextBefore = '', contextAfter = ''} = {}) {
      const words = markText(query);
      if (!words || !doc) return null;
      const total = doc.numPages || frames.length || 0;
      if (!total) return null;
      const clampPage = n => Math.max(1, Math.min(total, Math.round(Number(n) || 1)));
      const hint = clampPage(pageHint);

      const loadPageItems = async n => {
        if (pageItemsCache.has(n)) {
          const hit = pageItemsCache.get(n);
          pageItemsCache.delete(n);
          pageItemsCache.set(n, hit);
          return hit;
        }
        try {
          const p = await doc.getPage(n);
          const view = (frames[n - 1] && frames[n - 1].view)
            || (typeof p.getViewport === 'function' ? p.getViewport({scale: 1}) : {width: 612, height: 792});
          const content = await p.getTextContent();
          const entry = {view, items: (content && content.items) || []};
          pageItemsCache.set(n, entry);
          if (pageItemsCache.size > 16) pageItemsCache.delete(pageItemsCache.keys().next().value);
          return entry;
        } catch (_) { return null; }
      };

      const buildResult = (n, entry, hit, {text = words, spans = false} = {}) => ({
        page: n,
        pageIndex: n - 1,
        pageLabel: labelOf(n),
        text: markText(text),
        rects: hit.rects,
        pageHeight: pageHeightOf(entry.view),
        offset: hit.offset,
        spans
      });

      // Check the hinted page and its immediate neighbours first (articles can join cross-page paragraphs).
      const near = [];
      for (const candidate of [hint, hint + 1, hint - 1]) {
        if (candidate >= 1 && candidate <= total && !near.includes(candidate)) near.push(candidate);
      }
      const checked = new Set();
      let fallbackBest = null;
      for (const n of near) {
        checked.add(n);
        const entry = await loadPageItems(n);
        if (!entry || !entry.items.length) continue;
        const hit = findRectsInItems(entry.items, words, {view: entry.view, contextBefore, contextAfter});
        if (!hit) continue;
        if ((!contextBefore && !contextAfter) || hit.score >= 4) return buildResult(n, entry, hit);
        if (!fallbackBest || hit.score > fallbackBest.hit.score) fallbackBest = {n, entry, hit};
      }
      if (fallbackBest) return buildResult(fallbackBest.n, fallbackBest.entry, fallbackBest.hit);

      // Cross-page paragraph selection: match the prefix at the end of page P and verify the suffix starts page P+1.
      if (words.length >= 24 && hint < total) {
        const entryA = await loadPageItems(hint);
        const entryB = await loadPageItems(hint + 1);
        if (entryA && entryA.items.length && entryB && entryB.items.length) {
          const toks = words.split(/\s+/);
          if (toks.length >= 4) {
            for (let cut = Math.floor(toks.length * 0.78); cut >= Math.max(2, Math.floor(toks.length * 0.25)); cut--) {
              const prefix = toks.slice(0, cut).join(' ');
              const suffix = toks.slice(cut).join(' ');
              if (prefix.length < 12 || suffix.length < 8) continue;
              const hitA = findRectsInItems(entryA.items, prefix, {view: entryA.view, contextBefore});
              if (!hitA || hitA.matchEnd < hitA.streamLength * 0.65) continue;
              const hitB = findRectsInItems(entryB.items, suffix, {view: entryB.view, contextAfter});
              if (hitB && hitB.offset <= hitB.streamLength * 0.35) {
                return buildResult(hint, entryA, hitA, {text: prefix, spans: true});
              }
            }
          }
        }
      }

      // Scan remaining pages lazily (covers shifted page numbers from front matter or abstracts).
      for (let n = 1; n <= total; n++) {
        if (checked.has(n)) continue;
        const entry = await loadPageItems(n);
        if (!entry || !entry.items.length) continue;
        const hit = findRectsInItems(entry.items, words, {view: entry.view, contextBefore, contextAfter});
        if (hit) return buildResult(n, entry, hit);
      }
      return null;
    },
    /* Render a single page cleanly into an offscreen/preview canvas (thumbnails, pinned split, lightbox). */
    async renderPageTo(n, canvas, {maxWidth = 900, maxPixels: cap = MAX_PIXELS, trim = false} = {}) {
      if (!doc || !canvas || dead) return false;
      const num = Math.max(1, Math.min(doc.numPages, Math.round(Number(n) || 1)));
      const prev = previewTasks.get(canvas);
      const token = ((prev && prev.token) || 0) + 1;
      if (prev && prev.task && typeof prev.task.cancel === 'function') {
        try { prev.task.cancel(); } catch (_) {}
      }
      previewTasks.set(canvas, {token, task: null});
      try {
        const pageObject = await doc.getPage(num);
        if (dead || (previewTasks.get(canvas)?.token !== token)) return false;
        const view = pageObject.getViewport({scale: 1});
        const dpr = Math.min(2, (typeof devicePixelRatio === 'number' && devicePixelRatio) || 1);
        const {canvas: scale} = fitScale(view, maxWidth, {zoom: 1, density: dpr, maxPixels: cap});
        const viewport = pageObject.getViewport({scale});
        const w = Math.round(viewport.width), h = Math.round(viewport.height);
        const scratch = typeof document !== 'undefined' ? document.createElement('canvas') : null;
        const scratchCtx = scratch && typeof scratch.getContext === 'function' ? scratch.getContext('2d', {alpha: false}) : null;
        const target = scratchCtx ? scratch : canvas;
        target.width = w;
        target.height = h;
        const ctx = scratchCtx || canvas.getContext('2d', {alpha: false});
        if (!ctx) return false;
        const task = pageObject.render({canvasContext: ctx, viewport});
        previewTasks.set(canvas, {token, task});
        await task.promise;
        if (dead || (previewTasks.get(canvas)?.token !== token)) return false;
        if (hideLineNumbers) await paintOutLineNumbers(num, pageObject, target);
        if (dead || (previewTasks.get(canvas)?.token !== token)) return false;
        if (trim) trimCanvas(target, {pad: Math.max(10, Math.round(8 * dpr))});
        if (target !== canvas) {
          canvas.width = target.width;
          canvas.height = target.height;
          const outCtx = canvas.getContext('2d', {alpha: false});
          if (outCtx && typeof outCtx.drawImage === 'function') outCtx.drawImage(target, 0, 0);
        }
        return !dead && previewTasks.get(canvas)?.token === token;
      } catch (_) { return false; }
    },
    setDrawMode({on = false, colour = drawMode.colour, width = drawMode.width} = {}) {
      drawMode = {on: !!on, colour: colour || '#ff6666', width: Number(width) || DEFAULT_INK_WIDTH};
      if (!drawMode.on) {
        if (activeInk) finishInk({pointerId: activeInk.id}, true);
        penSeen = false;
        if (root.classList) root.classList.remove('pen-seen');
      }
      if (root.classList) root.classList.toggle('pen-on', drawMode.on);
      return drawMode.on;
    },
    /* Preprint margin line numbers off (or back on): every drawn page is drawn again. */
    setHideLineNumbers(on) {
      const next = !!on;
      if (next === hideLineNumbers) return hideLineNumbers;
      hideLineNumbers = next;
      if (doc && !dead) redraw();
      return hideLineNumbers;
    },
    resize() {
      const slot = frames[page - 1];
      const down = slot && slot.frame.offsetHeight
        ? ((root.scrollTop || 0) - (slot.frame.offsetTop || 0)) / slot.frame.offsetHeight : null;
      measure();
      redraw();
      sizeFrames();
      if (slot && down !== null && slot.frame.offsetHeight) {
        root.scrollTop = Math.max(0, Math.round((slot.frame.offsetTop || 0) + down * slot.frame.offsetHeight));
      }
      centerCrop();
    },
    destroy() {
      dead = true;
      guide = null;
      if (activeInk) finishInk({pointerId: activeInk.id}, true);
      if (root.classList) root.classList.remove('pen-on', 'pen-seen');
      if (root.style && typeof root.style.removeProperty === 'function') root.style.removeProperty('--pdf-zoom');
      clearTimeout(settle);
      clearTimeout(sayingSelection);
      try { root.ownerDocument.removeEventListener('selectionchange', onSelectionChange); } catch (_) {}
      root.removeEventListener('scroll', onScroll);
      root.removeEventListener('pointerdown', onPointerDown);
      root.removeEventListener('pointermove', onPointerMove);
      root.removeEventListener('pointerup', onPointerUp);
      root.removeEventListener('pointercancel', onPointerCancel);
      root.removeEventListener('touchstart', onTouchStart);
      root.removeEventListener('touchmove', onTouchMove);
      root.removeEventListener('touchend', onTouchEnd);
      root.removeEventListener('click', onClick);
      root.removeEventListener('gesturestart', onGestureStart);
      root.removeEventListener('gesturechange', onGestureChange);
      root.removeEventListener('gestureend', onGestureEnd);
      root.removeEventListener('wheel', onWheel);
      for (const n of [...drawn.keys()]) release(n);
      pageItemsCache.clear();
      if (!finding) letGo();
      frames = []; root.textContent = '';
    }
  };
  /* A line is asked for by its words, and these are looked for once the PDF is open (`opened`); on a long paper they
     take a while to find. The paper closed meanwhile is held on to until they are: the line is still to be sent. */
  const {open, findTextRects: find} = api;
  api.open = (...asked) => (api.opened = open(...asked));
  api.findTextRects = async (...asked) => {
    finding++;
    try { await api.opened; return await find(...asked); } finally { if (!--finding && dead) letGo(); }
  };
  return api;
}
