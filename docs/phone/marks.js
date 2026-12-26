/* nonmun-v59 */
/* Making a mark on the page, rather than only looking at one.

   A highlight drawn on the phone has to be the same object Zotero would have made: a child item of
   the PDF attachment, its place kept in PDF user space so the Mac draws it in the same words, and a
   sort index in Zotero's own shape so it lands in the right row of the sidebar rather than at the
   end of the list. None of that needs a screen, so all of it is here and checked without one —
   what the phone's own PDF view contributes is three measurements: the box the page occupies on the
   glass, the boxes the reader's selection occupies, and the words inside it.

   Zotero's page coordinates have their origin at the BOTTOM left and grow upwards; the glass has
   its origin at the top left and grows down. Every flip in this file is that one. */

/* Zotero's eight. The phone may not offer a colour the Mac cannot show, so the list is Zotero's
   own (Zotero.Annotations.COLORS) rather than a palette of this app's choosing. */
export const COLOURS = [
  {id: 'yellow', hex: '#ffd400'},
  {id: 'red', hex: '#ff6666'},
  {id: 'green', hex: '#5fb236'},
  {id: 'blue', hex: '#2ea8e5'},
  {id: 'purple', hex: '#a28ae5'},
  {id: 'magenta', hex: '#e56eee'},
  {id: 'orange', hex: '#f19837'},
  {id: 'gray', hex: '#aaaaaa'}
];
export const DEFAULT_COLOUR = COLOURS[0].hex;
export const KINDS = ['highlight', 'underline'];
export const INK_WIDTHS = [1.5, 2.5, 4.5];
export const DEFAULT_INK_WIDTH = 2.5;

/* A colour Zotero would refuse is not sent: it would be taken as far as the server and come back
   as a failure the reader cannot act on. */
export const isColour = hex => COLOURS.some(c => c.hex === String(hex || '').toLowerCase());

/* The page's own height in PDF units, which is what a sort index is measured against. A rotated
   page's viewport swaps its sides; the viewBox does not, and the viewBox is what Zotero uses. */
export function pageHeightOf(view) {
  const box = view && view.viewBox;
  if (Array.isArray(box) && box.length >= 4) {
    const height = Number(box[3]) - Number(box[1]);
    if (Number.isFinite(height) && height > 0) return height;
  }
  const height = Number(view && view.height);
  return Number.isFinite(height) && height > 0 ? height : 0;
}

/* Where a box on the glass falls on the page. `frame` is the box the page itself occupies — the
   same element the canvas fills — so the arithmetic is a share of it and holds at every zoom.

   pdf.js knows how to turn a point of its own viewport into a point of the page, rotation and all,
   and is asked when it is there to ask. Without it the flip is done by hand, which is right for
   the unrotated page that nearly every paper is. */
export function toPdfRects({frame, rects, view} = {}) {
  const out = [];
  const width = Number(frame && frame.width) || 0, height = Number(frame && frame.height) || 0;
  const pw = Number(view && view.width) || 0, ph = Number(view && view.height) || 0;
  if (!width || !height || !pw || !ph) return out;
  const toPdf = (x, y) => (view.convertToPdfPoint ? view.convertToPdfPoint(x, y) : [x, ph - y]);
  for (const rect of rects || []) {
    if (!rect) continue;
    const left = Number(rect.left), top = Number(rect.top);
    const right = Number(rect.right ?? left + Number(rect.width || 0));
    const bottom = Number(rect.bottom ?? top + Number(rect.height || 0));
    if (![left, top, right, bottom].every(Number.isFinite)) continue;
    // Into the page's own viewport, as a share of the box it is drawn in.
    const vx1 = ((left - frame.left) / width) * pw, vx2 = ((right - frame.left) / width) * pw;
    const vy1 = ((top - frame.top) / height) * ph, vy2 = ((bottom - frame.top) / height) * ph;
    const [x1, y1] = toPdf(vx1, vy1);
    const [x2, y2] = toPdf(vx2, vy2);
    const box = [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];
    if (box[2] - box[0] <= 0.5 || box[3] - box[1] <= 0.5) continue;   // a sliver is a stray rect
    out.push(box);
  }
  return out;
}

/* A selection of one line comes back as several boxes — one per run of text with its own font —
   and a highlight made of those has visible seams. Boxes that share a line are joined into one;
   the lines are then put in reading order, top of the page first.

   "Share a line" is most of their height overlapping, not merely touching: the superscript of a
   citation overlaps the line above it by a little and is not part of it. */
export function tidyRects(rects, {overlap = 0.6, gap = 0.8} = {}) {
  const boxes = (rects || [])
    .map(r => (Array.isArray(r) ? r.map(Number) : null))
    .filter(r => r && r.length >= 4 && r.every(Number.isFinite) && r[2] > r[0] && r[3] > r[1]);
  if (!boxes.length) return [];
  const lines = [];
  for (const box of boxes.sort((a, b) => b[3] - a[3] || a[0] - b[0])) {
    const mine = lines.find(line => {
      const shared = Math.min(line[3], box[3]) - Math.max(line[1], box[1]);
      return shared > 0 && shared >= Math.min(line[3] - line[1], box[3] - box[1]) * overlap;
    });
    if (!mine) { lines.push(box.slice(0, 4)); continue; }
    /* Joined only across a gap narrow enough to be the space between two words: `gap` is a share
       of the line's own height, so it means the same thing in a footnote as in a title. The space
       between two columns is wider than that, and the two stay two. */
    const apart = Math.max(mine[0], box[0]) - Math.min(mine[2], box[2]);
    if (apart > gap * Math.max(1, mine[3] - mine[1])) { lines.push(box.slice(0, 4)); continue; }
    mine[0] = Math.min(mine[0], box[0]); mine[1] = Math.min(mine[1], box[1]);
    mine[2] = Math.max(mine[2], box[2]); mine[3] = Math.max(mine[3], box[3]);
  }
  return lines
    .sort((a, b) => b[3] - a[3] || a[0] - b[0])
    .map(box => box.map(n => Math.round(n * 1000) / 1000));
}

/* The topmost line of a mark: the one a sort index is measured from. Up the page is a LARGER y. */
export const topRect = rects => (rects || []).reduce((top, box) => (!top || box[3] > top[3] ? box : top), null);

/* Zotero's own shape — page, then how far into the page's words, then how far down the page — each
   part zero-padded so the three sort as text. Without the middle part two marks on the same line of
   a two-column page would come out in the wrong order; with it they come out as they are read.
   Kept to the letter of Zotero's validator: \d{5}|\d{6}|\d{5}. */
export function sortIndex({pageIndex = 0, rects = [], pageHeight = 0, offset = 0} = {}) {
  const page = Math.max(0, Math.floor(Number(pageIndex) || 0));
  const words = Math.max(0, Math.floor(Number(offset) || 0));
  const top = topRect(rects);
  const height = Number(pageHeight) || 0;
  const down = top && height ? Math.max(0, Math.floor(height - top[3])) : 0;
  const part = (value, width) => String(value).slice(0, width).padStart(width, '0');
  return `${part(page, 5)}|${part(words, 6)}|${part(down, 5)}`;
}

/* How far into the page's words the mark begins. The page's text as pdf.js read it, and the words
   the reader selected: the offset is where the one sits in the other. A selection whose text
   cannot be found again — the glass joins runs with spaces the page does not have — is placed at
   the start of the page, which still sorts by page and by line. */
export function offsetIn(pageText, selected) {
  const page = String(pageText || ''), want = String(selected || '').trim();
  if (!page || !want) return 0;
  const at = page.indexOf(want);
  if (at >= 0) return at;
  // The first few words are enough to find the line, and survive the joining.
  const head = want.slice(0, 40).replace(/\s+/g, ' ').trim();
  const loose = page.replace(/\s+/g, ' ');
  const near = loose.indexOf(head);
  return near >= 0 ? near : 0;
}

/* The words of a mark, as they should read in the sidebar rather than as the page laid them out:
   the line breaks of a column are not the reader's, and a word split across two lines is one word.
   "trans-\nporter" is one word; "RNA-\nguided" keeps its hyphen — the same rule read.js reads a
   paper aloud by. */
export function markText(raw) {
  return String(raw || '')
    .replace(/\u00ad/g, '')
    // A word broken across two lines is one word, and loses the hyphen the column gave it.
    .replace(/(\p{Ll})-[ \t]*\n[ \t]*(\p{Ll})/gu, '$1$2')
    // A hyphen the author wrote keeps it, and does not gain a space where the line ended.
    .replace(/(\p{L}-)[ \t]*\n[ \t]*(?=\p{L})/gu, '$1')
    .replace(/\s*\n\s*/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/* The child item Zotero would have written. `attachment` is the PDF's key, not the paper's: an
   annotation hangs off the file it is drawn on, and one hung off the paper is refused. */
export function annotationBody({attachment, kind = 'highlight', colour = DEFAULT_COLOUR, text = '',
                                comment = '', pageIndex = 0, pageLabel = '', rects = [],
                                pageHeight = 0, offset = 0} = {}) {
  if (!attachment) throw new Error('a mark belongs to a file');
  const type = KINDS.includes(kind) ? kind : 'highlight';
  const boxes = tidyRects(rects);
  if (!boxes.length) throw new Error('a mark needs somewhere to be');
  return {
    itemType: 'annotation',
    parentItem: String(attachment),
    annotationType: type,
    annotationText: markText(text),
    annotationComment: String(comment ?? ''),
    annotationColor: isColour(colour) ? String(colour).toLowerCase() : DEFAULT_COLOUR,
    annotationPageLabel: String(pageLabel || pageIndex + 1),
    annotationSortIndex: sortIndex({pageIndex, rects: boxes, pageHeight, offset}),
    // The API carries a mark's place as a JSON string, not as an object.
    annotationPosition: JSON.stringify({pageIndex: Math.max(0, Math.floor(pageIndex)), rects: boxes}),
    tags: []
  };
}

/* An item of the shape the rest of the app already draws, made from a body that has only just been
   posted — so a mark appears under the finger rather than after the next sync. */
export function asItem(body, {key = '', version = 0} = {}) {
  return {key: String(key), version: Number(version) || 0, data: {key: String(key), version: Number(version) || 0, ...body}};
}

/* Zotero's ink annotations store flat [x1, y1, x2, y2, ...] strokes in PDF user space (bottom-left
   origin). These helpers convert Apple Pencil / pointer strokes into exact Zotero API v3 payloads
   and simplify 120Hz ProMotion point streams with Ramer-Douglas-Peucker so syncing stays fast. */
export function inkBounds(paths, pad = 2) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const path of paths || []) {
    if (!Array.isArray(path)) continue;
    for (let i = 0; i < path.length - 1; i += 2) {
      const x = Number(path[i]), y = Number(path[i + 1]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  if (!Number.isFinite(minX)) return null;
  const p = Math.max(0, Number(pad) || 0);
  const x1 = Math.round((minX - p) * 1000) / 1000;
  const y1 = Math.round((minY - p) * 1000) / 1000;
  const x2 = Math.round(Math.max(maxX + p, x1 + 1) * 1000) / 1000;
  const y2 = Math.round(Math.max(maxY + p, y1 + 1) * 1000) / 1000;
  return [x1, y1, x2, y2];
}

export function simplifyStroke(flat, epsilon = 0.6) {
  if (!Array.isArray(flat) || flat.length < 4) return [];
  const pts = [];
  for (let i = 0; i < flat.length - 1; i += 2) {
    const x = Number(flat[i]), y = Number(flat[i + 1]);
    if (Number.isFinite(x) && Number.isFinite(y)) pts.push([x, y]);
  }
  if (pts.length < 2) return [];
  const epsSq = Math.max(0, Number(epsilon) || 0) ** 2;
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    if (b - a <= 1) continue;
    const [ax, ay] = pts[a], [bx, by] = pts[b];
    const dx = bx - ax, dy = by - ay, lenSq = dx * dx + dy * dy;
    let best = -1, bestDist = -1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = pts[i];
      let dSq;
      if (lenSq < 1e-9) {
        dSq = (px - ax) ** 2 + (py - ay) ** 2;
      } else {
        const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
        const cx = ax + t * dx, cy = ay + t * dy;
        dSq = (px - cx) ** 2 + (py - cy) ** 2;
      }
      if (dSq > bestDist) { bestDist = dSq; best = i; }
    }
    if (best > 0 && bestDist > epsSq) {
      keep[best] = 1;
      stack.push([a, best], [best, b]);
    }
  }
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    if (!keep[i]) continue;
    out.push(Math.round(pts[i][0] * 1000) / 1000, Math.round(pts[i][1] * 1000) / 1000);
  }
  return out;
}

export function toPdfPath({frame, points, view} = {}) {
  const width = Number(frame && frame.width) || 0, height = Number(frame && frame.height) || 0;
  const pw = Number(view && view.width) || 0, ph = Number(view && view.height) || 0;
  if (!width || !height || !pw || !ph || !Array.isArray(points) || points.length < 2) return [];
  const toPdf = (x, y) => (view.convertToPdfPoint ? view.convertToPdfPoint(x, y) : [x, ph - y]);
  const out = [];
  for (const pt of points) {
    if (!pt) continue;
    const cx = Number(pt.x), cy = Number(pt.y);
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) continue;
    const vx = ((cx - frame.left) / width) * pw;
    const vy = ((cy - frame.top) / height) * ph;
    const [px, py] = toPdf(vx, vy);
    if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
    out.push(Math.round(px * 1000) / 1000, Math.round(py * 1000) / 1000);
  }
  return out.length >= 4 ? out : [];
}

export function inkAnnotationBody({attachment, colour = DEFAULT_COLOUR, comment = '',
                                   pageIndex = 0, pageLabel = '', paths = [],
                                   width = DEFAULT_INK_WIDTH, pageHeight = 0} = {}) {
  if (!attachment) throw new Error('a mark belongs to a file');
  const cleanPaths = (paths || [])
    .map(p => simplifyStroke(p, 0.5))
    .filter(p => p.length >= 4);
  if (!cleanPaths.length) throw new Error('a mark needs somewhere to be');
  const bbox = inkBounds(cleanPaths, 1);
  if (!bbox) throw new Error('a mark needs somewhere to be');
  const strokeWidth = Math.max(0.5, Math.min(20, Number(width) || DEFAULT_INK_WIDTH));
  return {
    itemType: 'annotation',
    parentItem: String(attachment),
    annotationType: 'ink',
    annotationText: '',
    annotationComment: String(comment ?? ''),
    annotationColor: isColour(colour) ? String(colour).toLowerCase() : DEFAULT_COLOUR,
    annotationPageLabel: String(pageLabel || pageIndex + 1),
    annotationSortIndex: sortIndex({pageIndex, rects: [bbox], pageHeight, offset: 0}),
    annotationPosition: JSON.stringify({
      pageIndex: Math.max(0, Math.floor(pageIndex)),
      paths: cleanPaths,
      width: Math.round(strokeWidth * 100) / 100
    }),
    tags: []
  };
}

function distToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-9) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/* Which mark a tap landed on, given the marks drawn on that page as shares of it. The topmost
   match wins, as the smallest does among overlapping ones: a word highlighted inside a highlighted
   sentence is the one meant. Ink marks hit-test distance to their actual polyline strokes so
   circling a paragraph does not swallow taps inside it. */
export function markAt(boxes, {x = 0, y = 0} = {}) {
  let best = null, area = Infinity;
  for (const box of boxes || []) {
    if (!box || !box.rect) continue;
    if (Array.isArray(box.paths) && box.paths.length) {
      const tol = Math.max(1.8, Number(box.tol) || 0);
      const {left, top, width, height} = box.rect;
      if (x < left - tol || x > left + width + tol || y < top - tol || y > top + height + tol) continue;
      let minDist = Infinity;
      for (const poly of box.paths) {
        if (!Array.isArray(poly) || poly.length < 2) continue;
        for (let i = 0; i < poly.length - 1; i++) {
          const d = distToSegment(x, y, poly[i][0], poly[i][1], poly[i + 1][0], poly[i + 1][1]);
          if (d < minDist) minDist = d;
        }
      }
      if (minDist <= tol) {
        const size = minDist * 2;
        if (size < area) { best = box; area = size; }
      }
      continue;
    }
    const {left, top, width, height} = box.rect;
    // A line is a few millimetres tall; a tap needs a little more than that to be fair.
    const pad = Math.max(0, 1.2 - height / 2);
    if (x < left - 0.5 || x > left + width + 0.5 || y < top - pad || y > top + height + pad) continue;
    const size = width * height;
    if (size < area) { best = box; area = size; }
  }
  return best;
}
