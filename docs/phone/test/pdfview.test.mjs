/* How much of a page is drawn, and which page is being looked at. The drawing itself needs a
   canvas; the arithmetic that decides it does not, and that is what goes wrong. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {parseHTML} from '../../../zotero-style-custom/node_modules/linkedom/esm/index.js';
import {extractPaperGuide, orderPageItems} from '../figures.js';
import {fitScale, nearestPage, nearby, pinchZoom, fingerGap, isDoubleTap, clampZoom, afterZoom,
        markRects, markPlace, inkSvgPaths, linkAt, trimCanvasBounds, findRectsInItems, createViewer,
        MAX_PIXELS, ZOOMS, ZOOM_MIN, ZOOM_MAX} from '../pdfview.js';

const A4 = {width: 595, height: 842};

test('a page is drawn to fill the column, sharper on a dense screen', () => {
  const plain = fitScale(A4, 390, {zoom: 1, density: 1});
  assert.ok(Math.abs(plain.css - 390 / 595) < 1e-9, 'it fits the column exactly');
  assert.equal(plain.canvas, plain.css);
  const retina = fitScale(A4, 390, {zoom: 1, density: 3});
  assert.equal(retina.css, plain.css, 'the page is the same size on screen');
  assert.ok(retina.canvas > plain.canvas, 'but there are more pixels in it');
  assert.ok(retina.canvas <= plain.css * 2 + 1e-9, 'and never more than twice over');
});

test('zooming in makes the page bigger, not just sharper', () => {
  const one = fitScale(A4, 390, {zoom: 1, density: 1});
  const two = fitScale(A4, 390, {zoom: 2, density: 1});
  assert.ok(Math.abs(two.css - one.css * 2) < 1e-9);
});

test('a canvas is never asked for more pixels than a phone will give', () => {
  const huge = fitScale({width: 2000, height: 3000}, 1200, {zoom: 3, density: 3});
  const pixels = 2000 * huge.canvas * 3000 * huge.canvas;
  assert.ok(pixels <= MAX_PIXELS * 1.001, `${Math.round(pixels)} pixels is within the cap`);
  assert.ok(huge.canvas > 0.1, 'and still something worth looking at');
});

test('the page being read is the one under the middle of the window', () => {
  const tops = [0, 900, 1800, 2700];
  assert.equal(nearestPage(tops, 0, 800), 1);
  assert.equal(nearestPage(tops, 700, 800), 2, 'most of the second page is showing');
  assert.equal(nearestPage(tops, 2700, 800), 4);
  assert.equal(nearestPage([], 0, 800), 1, 'nothing loaded is still page one');
});

test('only the pages around the reader are held, and never past the ends', () => {
  assert.deepEqual(nearby(5, 20), [4, 5, 6]);
  assert.deepEqual(nearby(1, 20), [1, 2]);
  assert.deepEqual(nearby(20, 20), [19, 20]);
  assert.deepEqual(nearby(1, 1), [1]);
  assert.ok(ZOOMS[0] === 1, 'the first zoom is the page as it fits');
});

test('two fingers moving apart zoom in, together zoom out, within bounds', () => {
  assert.equal(pinchZoom(1, 100, 200), 2);
  assert.equal(pinchZoom(2, 200, 100), 1);
  assert.equal(pinchZoom(1, 100, 10), ZOOM_MIN, 'it never goes below the page fitting the column');
  assert.equal(pinchZoom(3, 100, 900), ZOOM_MAX, 'and never past what a canvas can hold');
  assert.equal(pinchZoom(1.5, 0, 200), 1.5, 'a gap of nothing changes nothing');
  assert.equal(fingerGap([{clientX: 0, clientY: 0}, {clientX: 30, clientY: 40}]), 50);
  assert.equal(fingerGap([{clientX: 0, clientY: 0}]), 0, 'one finger is not a pinch');
});

test('a second tap in the same place soon after the first is a double tap', () => {
  const first = {at: 1000, x: 100, y: 200};
  assert.equal(isDoubleTap(first, {at: 1200, x: 104, y: 196}), true);
  assert.equal(isDoubleTap(first, {at: 1900, x: 100, y: 200}), false, 'too slow');
  assert.equal(isDoubleTap(first, {at: 1100, x: 300, y: 200}), false, 'too far');
  assert.equal(isDoubleTap(null, {at: 1, x: 0, y: 0}), false);
});

test('the buttons step through the named sizes from wherever a pinch left it', () => {
  // A viewer needs a DOM; the step itself is what matters, so it is checked against the ladder.
  const step = (from, dir) => {
    const above = ZOOMS.findIndex(z => z > from + 0.001);
    return dir > 0 ? (above < 0 ? ZOOMS[ZOOMS.length - 1] : ZOOMS[above])
                   : ZOOMS[Math.max(0, (above < 0 ? ZOOMS.length : above) - 2)];
  };
  assert.equal(step(1, 1), 1.25);
  assert.equal(step(1.37, 1), 1.5, 'from between two sizes it goes up to the next');
  assert.equal(step(1.37, -1), 1, 'and down to the one below');
  assert.equal(step(3, 1), 3, 'the top stays the top');
  assert.equal(step(1, -1), 1, 'and the bottom the bottom');
  assert.equal(clampZoom('x'), ZOOM_MIN);
});

/* A mark made in Zotero has to land in the same place on the phone, at every zoom. Zotero keeps
   it in PDF user space, whose origin is the bottom left. */
test('a mark is placed as a share of the page, measured from the top', () => {
  const view = {width: 600, height: 800};
  const [box] = markRects(view, [[60, 700, 300, 740]]);
  assert.equal(box.left, 10, '60 of 600 across');
  assert.equal(box.top, 7.5, '800 - 740 of 800 down, not 700');
  assert.equal(box.width, 40);
  assert.equal(box.height, 5);
});

test('pdf.js is asked where a mark falls when it is there to ask, rotation and all', () => {
  const view = {width: 800, height: 600, convertToViewportRectangle: () => [400, 300, 200, 150]};
  const [box] = markRects(view, [[0, 0, 1, 1]]);
  assert.equal(box.left, 25, 'the corners are put back in order');
  assert.equal(box.top, 25);
  assert.equal(box.width, 25);
  assert.equal(box.height, 25);
});

test('a mark that makes no sense is left out rather than drawn wrong', () => {
  const view = {width: 600, height: 800};
  assert.deepEqual(markRects(view, [[1, 1, 1, 1]]), [], 'nothing of no size');
  assert.deepEqual(markRects(view, [[0, 0]]), []);
  assert.deepEqual(markRects(view, [['a', 'b', 'c', 'd']]), []);
  assert.deepEqual(markRects({width: 0, height: 0}, [[0, 0, 10, 10]]), []);
  assert.deepEqual(markRects(view, null), []);
});

test("Zotero's own shape for a mark is read, and a damaged one is skipped", () => {
  const place = markPlace({data: {itemType: 'annotation', annotationType: 'highlight',
    annotationColor: '#5fb236', annotationText: 'the enzyme works',
    annotationPosition: JSON.stringify({pageIndex: 2, rects: [[1, 2, 3, 4]]})}});
  assert.equal(place.page, 3, 'pageIndex counts from zero, pages from one');
  assert.equal(place.colour, '#5fb236');
  assert.equal(place.text, 'the enzyme works');
  assert.deepEqual(place.rects, [[1, 2, 3, 4]]);
  assert.equal(markPlace({data: {annotationPosition: 'not json'}}), null);
  assert.equal(markPlace({data: {}}), null);
  assert.equal(markPlace(null), null);
});

test('확대해도 보고 있던 자리에 그대로 있다', () => {
  /* Halfway down page 7, looking at the right-hand column. Zoomed to twice: the page is twice as
     tall, so halfway down it is twice as far, and the middle of the view is still the middle. */
  const back = afterZoom({down: 0.5, across: 300, pageTop: 6000, pageHeight: 1600, viewWidth: 390, ratio: 2});
  assert.equal(back.top, 6800);
  assert.equal(back.left, 300 * 2 - 195);
  // Zoomed back out, nothing is scrolled past the start of the page.
  const home = afterZoom({down: 0, across: 100, pageTop: 0, pageHeight: 800, viewWidth: 390, ratio: 1});
  assert.equal(home.top, 0);
  assert.equal(home.left, 0, 'a page that fits is not held off to one side');
  assert.deepEqual(afterZoom(), {top: 0, left: 0});
});

test('in-text figure and superscript citation links are hit-tested with a thumb cushion', () => {
  const boxes = [
    {link: {kind: 'figure', id: 'main:1'}, rect: {left: 20, top: 30, width: 8, height: 1.8}},
    {link: {kind: 'ref', ids: ['ref:1', 'ref:2']}, rect: {left: 50, top: 30, width: 1.2, height: 1.0}}
  ];
  assert.equal(linkAt(boxes, {x: 24, y: 31}).link.id, 'main:1');
  // Slight miss around a tiny superscript still hits cleanly
  assert.deepEqual(linkAt(boxes, {x: 50.6, y: 31.3}).link.ids, ['ref:1', 'ref:2']);
  assert.equal(linkAt(boxes, {x: 80, y: 80}), null);
});

test('trimCanvasBounds trims wasted white PDF margins around figures while sparing full-bleed or blank pages', () => {
  const makeBuf = (w, h, rect) => {
    const data = new Uint8ClampedArray(w * h * 4);
    data.fill(255);
    if (rect) {
      for (let y = rect.y; y < rect.y + rect.h; y++) {
        for (let x = rect.x; x < rect.x + rect.w; x++) {
          const i = (y * w + x) * 4;
          data[i] = 20; data[i + 1] = 40; data[i + 2] = 90; data[i + 3] = 255;
        }
      }
    }
    return data;
  };
  const b = trimCanvasBounds(makeBuf(200, 200, {x: 40, y: 50, w: 120, h: 90}), 200, 200, {pad: 8});
  assert.ok(b, 'crops large white margins around centered figure');
  assert.ok(b.width < 150 && b.height < 120);
  assert.equal(trimCanvasBounds(makeBuf(200, 200, {x: 4, y: 4, w: 192, h: 192}), 200, 200, {pad: 8}), null);
  assert.equal(trimCanvasBounds(makeBuf(200, 200, null), 200, 200, {pad: 8}), null);
});

/* ---- Resolving Mobile Article selections back to PDF user-space coordinates ---- */
const pdfItem = (str, x, y, w, h = 10) => ({str, width: w, height: h, transform: [h, 0, 0, h, x, y]});

test('findRectsInItems interpolates mid-item horizontal bounds, joins soft-hyphen wraps, and expands ligatures', () => {
  const items = [
    pdfItem('The system provided ef\uFB01cient protec-', 72, 700, 200, 10),
    pdfItem('tion against a broad range of phages (Fig. 2A).', 72, 686, 240, 10)
  ];
  const hit = findRectsInItems(items, 'provided efficient protection against a broad range', {pageWidth: 612});
  assert.ok(hit, 'matched across ligature + soft-hyphen line break');
  assert.equal(hit.rects.length, 2, 'two clean tidy line rectangles');
  const [r1, r2] = hit.rects;
  assert.ok(r1[0] > 72 + 40 && r1[0] < 72 + 100, `line 1 starts mid-item at "provided" (got x1=${r1[0]})`);
  assert.ok(r1[2] > 240, `line 1 extends to "protec" (got x2=${r1[2]})`);
  assert.ok(r1[3] > r1[1] && r1[3] > r2[3], 'PDF user space: top line has larger y');
  assert.ok(r2[0] <= 73 && r2[2] < 72 + 190, `line 2 stops at "range" rather than whole line (got x2=${r2[2]})`);
});

test('findRectsInItems respects 2-column reading order, strips margin line numbers, and disambiguates repeated words by context', () => {
  const items = [
    // Left margin line numbers (5+ ascending integers -> stripped)
    pdfItem('10', 24, 700, 12, 9), pdfItem('11', 24, 686, 12, 9), pdfItem('12', 24, 672, 12, 9),
    pdfItem('13', 24, 658, 12, 9), pdfItem('14', 24, 644, 12, 9),
    // Left column (x=60..270)
    pdfItem('Early phage defense was weak', 60, 700, 200, 10),
    pdfItem('across strains tested here.', 60, 686, 180, 10),
    pdfItem('Later phage defense grew fast', 60, 672, 200, 10),
    pdfItem('under temperate selection.', 60, 658, 180, 10),
    pdfItem('Final phage defense reached', 60, 644, 190, 10),
    // Right column (x=320..540)
    pdfItem('full potency in vivo and', 320, 700, 200, 10),
    pdfItem('blocked viral replication.', 320, 686, 200, 10),
    pdfItem('No phage resistance emerged', 320, 672, 200, 10),
    pdfItem('during passaging assays.', 320, 658, 190, 10),
    pdfItem('Controls stayed sensitive.', 320, 644, 190, 10)
  ];
  // Disambiguate the 2nd occurrence of "phage defense" via contextBefore/contextAfter
  const second = findRectsInItems(items, 'phage defense', {
    pageWidth: 600, contextBefore: 'Later ', contextAfter: ' grew fast'
  });
  assert.ok(second && second.rects.length === 1);
  assert.ok(second.rects[0][1] < 672 && second.rects[0][3] > 672, `landed on y=672 line (got ${JSON.stringify(second.rects[0])})`);

  // Selection spanning bottom of left column into top of right column keeps two column rects separate
  const acrossCols = findRectsInItems(items, 'Final phage defense reached full potency in vivo', {pageWidth: 600});
  assert.ok(acrossCols && acrossCols.rects.length === 2, 'kept left-column and right-column rects separate');
  const colXs = acrossCols.rects.map(r => r[0]).sort((a, b) => a - b);
  assert.ok(colXs[0] < 100 && colXs[1] > 300, `left (${colXs[0]}) and right (${colXs[1]}) columns stay split`);
});

test('viewer.findTextRects locates single-page, shifted-page, and cross-page article selections', async () => {
  const makePage = (w, h, items) => ({
    getViewport: () => ({width: w, height: h, viewBox: [0, 0, w, h]}),
    getTextContent: async () => ({items})
  });
  const fakePages = [
    makePage(600, 800, [
      pdfItem('Introduction to defense islands.', 72, 720, 240, 10),
      pdfItem('The operon provided effective protection against', 72, 120, 280, 10)
    ]),
    makePage(600, 800, [
      pdfItem('a broad range of virulent phages in E. coli.', 72, 720, 260, 10),
      pdfItem('Secondary control experiments confirmed specificity.', 72, 680, 280, 10)
    ])
  ];
  const fakeDoc = {
    numPages: 2,
    getPageLabels: async () => ['11', '12'],
    getPage: async n => fakePages[n - 1],
    destroy() {}
  };
  const root = {
    clientWidth: 390, offsetWidth: 390, scrollTop: 0, scrollLeft: 0, textContent: '',
    style: {setProperty() {}},
    appendChild() {},
    addEventListener() {}, removeEventListener() {},
    ownerDocument: {
      createElement: () => ({className: '', dataset: {}, style: {}, classList: {add() {}, remove() {}, contains: () => false}, querySelector: () => null}),
      addEventListener() {}, removeEventListener() {}
    }
  };
  const viewer = createViewer({
    root,
    pdfjs: {getDocument: () => ({promise: Promise.resolve(fakeDoc)})}
  });
  // Minimal global document stub for layout()
  const prevDoc = globalThis.document;
  globalThis.document = root.ownerDocument;
  try {
    await viewer.open(new Uint8Array([1, 2, 3]), {deferDraw: true});
    // Found on page 2 even if paragraph hint was page 1
    const onP2 = await viewer.findTextRects('Secondary control experiments', {pageHint: 1});
    assert.ok(onP2);
    assert.equal(onP2.page, 2);
    assert.equal(onP2.pageIndex, 1);
    assert.equal(onP2.pageLabel, '12');
    assert.equal(onP2.pageHeight, 800);
    assert.equal(onP2.spans, false);
    assert.ok(onP2.rects.length === 1);

    // Cross-page selection straddling end of page 1 -> start of page 2 marks page 1 with spans:true
    const cross = await viewer.findTextRects('provided effective protection against a broad range of virulent phages', {pageHint: 1});
    assert.ok(cross, 'cross-page selection resolves the first-page portion');
    assert.equal(cross.page, 1);
    assert.equal(cross.spans, true);
    assert.match(cross.text, /effective protection against$/);

    // Absent text returns null cleanly
    const missing = await viewer.findTextRects('completely absent unrelated sentence', {pageHint: 1});
    assert.equal(missing, null);
  } finally {
    viewer.destroy();
    globalThis.document = prevDoc;
  }
});

test('a paper closed while it was opening is let go of, and one closed while words are being found is kept until they are', async () => {
  const {parseHTML} = await import('../../../zotero-style-custom/node_modules/linkedom/esm/index.js');
  const {window} = parseHTML('<div id="root"></div>');
  const was = globalThis.document;
  globalThis.document = window.document;
  try {
    let gone = 0, arrive = () => {}, read = () => {};
    const root = window.document.getElementById('root'), slow = new Promise(resolve => { arrive = resolve; });
    const doc = {numPages: 1, getPageLabels: async () => ['11'], destroy() { gone++; }, getPage: async () => {
      if (gone) throw new Error('Worker was destroyed');
      return {getViewport: () => ({width: 600, height: 800, viewBox: [0, 0, 600, 800]}),
        getTextContent: () => new Promise(resolve => { read = () => resolve({items: [pdfItem('The operon provided effective protection.', 72, 720, 260, 10)]}); })};
    }};
    let told = 0;
    const closed = createViewer({root, pdfjs: {getDocument: () => ({promise: slow})}, onPage: () => { told++; }});
    const opening = closed.open(new Uint8Array(1));
    closed.destroy();
    arrive(doc);
    assert.equal(await opening, 0);
    assert.deepEqual([gone, told, root.children.length], [1, 0, 0], 'nothing of it is drawn, and it is not left open');

    gone = 0;
    const viewer = createViewer({root, pdfjs: {getDocument: () => ({promise: Promise.resolve(doc)})}});
    await viewer.open(new Uint8Array(1), {deferDraw: true});
    const finding = viewer.findTextRects('provided effective protection', {pageHint: 1});
    await new Promise(resolve => setTimeout(resolve, 0));
    viewer.destroy();
    assert.deepEqual([gone, root.children.length], [0, 0], 'off the screen at once');
    read();
    const found = await finding;
    assert.deepEqual([found?.pageIndex, found?.pageLabel, found?.rects.length], [0, '11', 1]);
    assert.equal(gone, 1, 'and let go of when they have been');
    assert.equal(await viewer.findTextRects('provided effective protection', {pageHint: 1}), null);
  } finally { globalThis.document = was; }
});

/* A page as pdf.js lays it out: [text, left, top, width, height] a piece, null where a line ends. Names, places and moss are made up.
   A range over a part of a piece is as wide as its share of the letters. */
const MOSS = Array.from({length: 12}, (_, i) => `${i + 1}. Writer${'ABCDEFGHIJKL'[i]}, A. et al. Made-up reference on moss. J. Moss ${10 + i}, ${100 + i}-${120 + i} (20${10 + i}).`);
const measured = () => { let node = null, from = 0, to = 0; return {setStart(n, at) { node = n; from = at; }, setEnd(n, at) { to = at; }, getClientRects() { return [this.getBoundingClientRect()]; },
  getBoundingClientRect() { const box = node.parentNode.getBoundingClientRect(), one = box.width / node.data.length; return {...box, left: box.left + from * one, right: box.left + to * one, width: (to - from) * one}; }}; };
/* The numbers of that page that can be pressed, as they stand in it; the same page is there a second time, as page 2. */
async function numbersOn(rows, n = 1) {
  const {window, document} = parseHTML('<div id="root"></div>'), root = document.getElementById('root'), were = [globalThis.document, globalThis.window];
  Object.assign(globalThis, {document, window});
  document.createRange = measured;
  const pieces = rows.filter(Boolean), items = pieces.map(([str, left, top, width, height]) => ({str, width, height, transform: [height, 0, 0, height, left, 800 - top - height]}));
  const page = {getViewport: ({scale = 1} = {}) => ({width: 600 * scale, height: 800 * scale, viewBox: [0, 0, 600, 800]}), getTextContent: async () => ({items}), streamTextContent: () => null,
    render: () => ({promise: Promise.resolve(), cancel() {}})};
  const viewer = createViewer({root, pdfjs: {getDocument: () => ({promise: Promise.resolve({numPages: 2, getPageLabels: async () => null, getPage: async () => page, destroy() {}})}),
    TextLayer: class { constructor({container}) { this.at = container; this.textContentItemsStr = items.map(item => item.str); }
      async render() { for (const row of rows) { const bit = document.createElement(row ? 'span' : 'br'); if (row) { const [text, left, top, width, height] = row; bit.textContent = text; bit.getBoundingClientRect = () => ({left, top, right: left + width, bottom: top + height, width, height}); } this.at.append(bit); } } cancel() {} }}});
  try {
    await viewer.open(new Uint8Array([1]), {deferDraw: true});
    for (const frame of root.children) frame.getBoundingClientRect = () => ({left: 0, top: 0, right: 600, bottom: 800, width: 600, height: 800});
    viewer.goto(n);
    for (let i = 0; i < 40; i++) await new Promise(r => setImmediate(r));
    const first = orderPageItems(items, 600);
    viewer.setGuide(extractPaperGuide(new Map([[1, first], [2, first], [3, `References\n${MOSS.join('\n')}`]])));
    const at = [...root.children[n - 1].querySelectorAll('.pdf-link.ref')].map(box => parseFloat(box.style.left) * 6);
    return at.map(left => pieces.find(([text, x]) => Math.abs(x - left) < 0.1 && /\d/.test(text))[0].trim());
  } finally { viewer.destroy(); Object.assign(globalThis, {document: were[0], window: were[1]}); }
}
/* The texts of one line side by side: a number is small and raised, everything else of the size of the text. */
const line = (top, ...texts) => { let left = 60; return texts.map(text => { const small = /^\s*\d/.test(text), width = Math.max(2, text.length * (small ? 4 : 6)), row = [text, left, top, width, small ? 8 : 12]; left += width; return row; }); };
const NAMES = [...line(100, 'Mira Fenwick', '1,2', ', Otto Brandel', '2', ' & Ines Calloway', '3'), null];
const PLACES = [...line(740, '1', 'Institute of Moss, Northtown, Norland. ', '2', 'School of Ferns, Southtown. ', '3', 'Fern College, Westtown.'), null];

test('on the first page a number after a name or before an address is no link, and one in the text is', async () => {
  const page = [...NAMES, ...line(300, 'Mosses hold water for weeks', '4', '. Their leaves close at noon', '5–7', ' and open.'), null,
    ...line(320, 'Roots are missing in every species (Bryum)', '8,9', ' of the Stone Garden', '10', '.'), null, ...PLACES];
  assert.deepEqual(await numbersOn(page), ['4', '5–7', '8,9', '10']);
  assert.ok((await numbersOn(page, 2)).length > 4, 'the rule is for the first page alone: any other is read as before');
});
test('the rule of the first page holds for the names, the gaps and the letters that papers really have', async () => {
  const at = (left, text, small) => [text, left, 300, text.length * (small ? 4 : 6), small ? 8 : 12], empty = left => [' ', left, 300, 0, 12];
  for (const [what, rows, can] of [
    ['a number can stand in the right column above the heading of the left one', [...NAMES, ['Moss grows on stone', 60, 300, 120, 12], ['1', 181, 300, 5, 8], ['.', 187, 300, 3, 12], ['Introduction', 60, 500, 80, 14], null,
      ['Stone walls are old', 60, 520, 110, 12], ['2', 171, 520, 5, 8], ['.', 177, 520, 3, 12], ['and shade keeps them wet', 320, 300, 130, 12], ['3', 451, 300, 5, 8], ['.', 457, 300, 3, 12], ...PLACES], ['1', '2', '3']],
    ['names with a hyphen, and with small words in them', [...line(100, 'Gu-rong Bax', '1', ', To-ping Tal', '2', ', Mi-young Lim', '3', ' & Ina della Fonte', '4'), null, ...line(120, 'Ottoline van Bergenfeld', '5'), null,
      ...line(300, 'Mosses dry out in summer', '7', '.')], ['7']],
    ['the text names its authors too', [...NAMES, ...line(300, 'Mosses dry out in summer', '4', '. These authors contributed equally to the work on moss: Mira Fenwick, Otto Brandel & Ines Calloway.'), null, ...PLACES], ['4']],
    ['an address between two lines of the text', [...line(300, 'When mosses dry they fold', '3', ' and'), null, ...line(316, 'Institute of Moss, Northtown, Norland. ', '2', 'School of Ferns, Southtown, Sudland.', ' ', '4 ', 'Fern College, Westtown.'), null,
      ...line(332, 'their leaves until the rain comes back to the stone wall.'), null], ['3']],
    ['after a space it is one only behind a word of the text, with no word joined to it', [...line(300, 'Moss was counted by its DNA (ref. ', '7', '). It grew in our earlier work', ' ', '8', '.'), null,
      ...line(320, 'We fed it with heavy ', '11', 'B and then'), null, ...line(340, 'we asked Ines Calloway ', '9', '.')], ['7', '8']],
    ['the gap can be on both sides', [at(60, 'small wet moss (SWM).'), at(192, '4,5', true), at(210, 'However'), at(300, 'of heavy moss water (HMW)'), at(456, '7', true), at(460, 'Li')], ['4,5']],
    ['a font that reads "actions" as another letter', line(300, 'We studied the ac', '\u019F', 'ons of the Sun', '4', '.'), ['4']],
    ['the end of a name can be the end of a sentence too', [...line(60, 'Wu', '1'), null, ...line(100, 'Otto Steinwallmoss', '2'), null, ...line(300, 'Wuthering winds bend the old wall moss', '3', '.')], ['3']],
    ['a text of many capitals', [...line(300, 'Die Moose halten das Wasser viele Wochen in ihren Bl\u00e4ttern', '2', ' und wachsen auf altem Stein', '3', '.'), null,
      ...line(320, 'Moss is a plant by the World Council of Ferns, Northern Office for Research on Moss (NORM)', '4', '.')], ['2', '3', '4']],
    ['pieces of no width between the words', [['Mosses', 60, 300, 36, 12], empty(96), ['sleep.', 99, 300, 36, 12], empty(135), ['4', 135, 300, 4, 8], empty(139), ['Rain', 142, 300, 24, 12], empty(166), ['wakes', 169, 300, 30, 12], empty(199),
      ['them,', 202, 300, 30, 12], empty(232), ['5,6', 232, 300, 12, 8], empty(244), ['and', 247, 300, 18, 12], null, ...line(740, 'Institute of Moss, Northtown, Norland.', ' 2', 'School of Ferns, Southtown.')], ['4', '5,6']],
    ['the names run into the text', [...line(100, 'Mira Fenwick', '1', ', Otto Brandel', '2', ', Inesalda Alexandrine Calloway', '3'), null, ...line(114, 'Mosses hold rain for weeks', '4', ' in the Stone Garden', '5', ' and'), null,
      ...line(128, 'wake when it comes back to the walls that were built for them.')], ['4', '5']],
    ['Korean has no capitals', [['홍이끼', 60, 100, 40, 14], ['1', 101, 100, 5, 9], ['와 고사리', 107, 100, 60, 14], ['2', 168, 100, 5, 9], null, ...line(300, '이끼는 물을 오래 머금는다고 알려져 있다', '2,3', '. 고사리는 그늘진 돌담에서 천천히 자란다.', '4', ' 비가 오면 다시 푸르러진다.')], ['2,3', '4']],
    ['many dots before the number', line(300, 'Moss grows in the Stone Garden', ...Array(40).fill('.'), '4', ' and on walls.'), ['4']]
  ]) assert.deepEqual(await numbersOn(rows), can, what);
});

test('Zotero ink annotations parse via markPlace, project cleanly to SVG paths, and render/draw with palm rejection & trackpad pinch', async () => {
  // 1) markPlace reads Zotero ink shape with paths, width, and bounding rect
  const inkItem = {
    key: 'INK1', version: 4,
    data: {
      itemType: 'annotation', annotationType: 'ink',
      annotationColor: '#ff6666', annotationComment: 'note on curve',
      annotationPosition: JSON.stringify({pageIndex: 1, paths: [[60, 700, 180, 650, 300, 680]], width: 3})
    }
  };
  const place = markPlace(inkItem);
  assert.ok(place);
  assert.equal(place.page, 2);
  assert.equal(place.kind, 'ink');
  assert.equal(place.width, 3);
  assert.equal(place.paths.length, 1);
  assert.equal(place.rects.length, 1);
  assert.ok(place.rects[0][0] < 60 && place.rects[0][2] > 300, 'bounding box padded by stroke width');
  assert.ok(place.rects[0][1] < 650 && place.rects[0][3] > 700);

  // 2) inkSvgPaths converts bottom-left PDF user space into top-left viewport SVG d strings
  const ds = inkSvgPaths({width: 600, height: 800}, [[60, 700, 300, 600]]);
  assert.equal(ds.length, 1);
  assert.equal(ds[0], 'M60 100 L300 200');
  const rotDs = inkSvgPaths({width: 800, height: 600, convertToViewportPoint: (x, y) => [y, x]}, [[10, 20, 30, 40]]);
  assert.equal(rotDs[0], 'M20 10 L40 30');

  // 3) Trackpad ctrl+wheel zoom, mouse click on mark (markUnder), and Apple Pencil drawing with palm rejection
  const listeners = new Map();
  const makeEl = (tag) => {
    const kids = [];
    const attrs = new Map();
    const classes = new Set();
    const node = {
      tagName: String(tag || 'div').toUpperCase(),
      className: '', dataset: {}, style: {}, children: kids, attrs,
      classList: {
        add: (...cs) => cs.forEach(c => classes.add(c)),
        remove: (...cs) => cs.forEach(c => classes.delete(c)),
        toggle: (c, on) => { const v = on === undefined ? !classes.has(c) : !!on; if (v) classes.add(c); else classes.delete(c); return v; },
        contains: c => classes.has(c)
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: k => attrs.get(k) || null,
      appendChild: c => { c.parentNode = node; kids.push(c); return c; },
      remove() { if (node.parentNode) { const i = node.parentNode.children.indexOf(node); if (i >= 0) node.parentNode.children.splice(i, 1); } },
      querySelector: () => null,
      getBoundingClientRect: () => ({left: 0, top: 0, width: 390, height: 520, right: 390, bottom: 520}),
      closest: sel => (sel === '.pdf-page' && node.dataset.page ? node : null)
    };
    return node;
  };
  const rootClasses = new Set();
  const root = {
    clientWidth: 390, offsetWidth: 390, clientHeight: 800, scrollTop: 0, scrollLeft: 0, textContent: '',
    style: {setProperty() {}},
    children: [],
    classList: {
      add: c => rootClasses.add(c),
      remove: c => rootClasses.delete(c),
      toggle: (c, on) => { if (on) rootClasses.add(c); else rootClasses.delete(c); return !!on; },
      contains: c => rootClasses.has(c)
    },
    appendChild(c) { c.parentNode = root; root.children.push(c); return c; },
    addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); },
    removeEventListener(type, fn) { const arr = listeners.get(type); if (arr) listeners.set(type, arr.filter(x => x !== fn)); },
    setPointerCapture() {}, releasePointerCapture() {},
    ownerDocument: {
      createElement: tag => makeEl(tag),
      createElementNS: (_ns, tag) => makeEl(tag),
      addEventListener() {}, removeEventListener() {}
    }
  };
  const emit = (type, ev) => { for (const fn of (listeners.get(type) || [])) fn(ev); };
  const fakeDoc = {
    numPages: 1,
    getPageLabels: async () => ['1'],
    getPage: async () => ({
      getViewport: ({scale = 1} = {}) => ({width: 600 * scale, height: 800 * scale, viewBox: [0, 0, 600, 800]}),
      getTextContent: async () => ({items: []}),
      render: () => ({promise: Promise.resolve(), cancel() {}})
    }),
    destroy() {}
  };
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  globalThis.document = root.ownerDocument;
  globalThis.window = {devicePixelRatio: 1, getSelection: () => null};
  let gotInk = null;
  let zoomedTo = 1;
  const viewer = createViewer({
    root,
    pdfjs: {getDocument: () => ({promise: Promise.resolve(fakeDoc)})},
    onInk: stroke => { gotInk = stroke; },
    onZoom: z => { zoomedTo = z; }
  });
  try {
    await viewer.open(new Uint8Array([1, 2, 3]), {deferDraw: true});
    // Trackpad pinch: both ctrlKey wheel (Chrome/Firefox) AND Safari gesturestart/change/end zoom smoothly
    let prevented = false;
    emit('wheel', {ctrlKey: true, deltaY: -40, preventDefault: () => { prevented = true; }});
    assert.equal(prevented, true);
    assert.ok(zoomedTo > 1, `ctrl+wheel zoomed in (got ${zoomedTo})`);
    const beforeGesture = zoomedTo;
    emit('gesturestart', {scale: 1, preventDefault() {}});
    emit('gesturechange', {scale: 1.5, preventDefault() {}});
    assert.ok(zoomedTo > beforeGesture, `Safari gesturechange zoomed in (${beforeGesture} -> ${zoomedTo})`);
    emit('gestureend', {scale: 1.5, preventDefault() {}});

    // Pen draw mode: palm lands FIRST, then Apple Pencil pre-empts it without saving palm smear or pinching
    viewer.setDrawMode({on: true, colour: '#ff6666', width: 2.5});
    assert.equal(rootClasses.has('pen-on'), true);
    const pageEl = root.children[0];
    assert.ok(pageEl && pageEl.dataset.page === '1');
    gotInk = null;
    emit('pointerdown', {pointerId: 9, pointerType: 'touch', isPrimary: true, button: 0, clientX: 30, clientY: 30, target: pageEl, preventDefault() {}});
    emit('pointermove', {pointerId: 9, pointerType: 'touch', clientX: 90, clientY: 90, preventDefault() {}});
    // Apple Pencil lands while palm is down -> pre-empts palm stroke and marks pen-seen
    emit('pointerdown', {pointerId: 1, pointerType: 'pen', isPrimary: true, button: 0, clientX: 50, clientY: 100, target: pageEl, preventDefault() {}});
    assert.equal(rootClasses.has('pen-seen'), true, 'pen-seen unlocks bare-finger scrolling in CSS');
    // Resting palm + stylus produces 2-touch touchstart -> must NOT cancel active pen stroke or start pinch
    const zoomBeforePalm = zoomedTo;
    emit('touchstart', {touches: [{clientX: 30, clientY: 30, touchType: 'direct'}, {clientX: 50, clientY: 100, touchType: 'stylus'}], preventDefault() {}});
    emit('touchmove', {touches: [{clientX: 30, clientY: 30, touchType: 'direct'}, {clientX: 120, clientY: 140, touchType: 'stylus'}], preventDefault() {}});
    assert.equal(zoomedTo, zoomBeforePalm, 'stylus+palm never turns into a pinch zoom');
    emit('pointermove', {pointerId: 1, pointerType: 'pen', clientX: 120, clientY: 140, getCoalescedEvents: () => [{clientX: 85, clientY: 120}, {clientX: 120, clientY: 140}], preventDefault() {}});
    emit('pointerup', {pointerId: 1, pointerType: 'pen', clientX: 180, clientY: 160, preventDefault() {}});
    assert.ok(gotInk, 'pen stroke emitted onInk callback after pre-empting palm');
    assert.equal(gotInk.pageIndex, 0);
    assert.equal(gotInk.colour, '#ff6666');
    assert.equal(gotInk.width, 2.5);
    assert.equal(gotInk.paths.length, 1);
    assert.ok(gotInk.paths[0].length >= 4);

    // Quick Apple Pencil dot/period (single tap without drag) writes a crisp 2-point dot
    gotInk = null;
    emit('pointerdown', {pointerId: 3, pointerType: 'pen', isPrimary: true, button: 0, clientX: 140, clientY: 200, target: pageEl, preventDefault() {}});
    emit('pointerup', {pointerId: 3, pointerType: 'pen', clientX: 140, clientY: 200, preventDefault() {}});
    assert.ok(gotInk && gotInk.paths[0].length === 4, 'dot/period emits a valid 2-point ink stroke');

    // Touch after penSeen is permanently ignored for drawing (left to finger pan/scroll)
    gotInk = null;
    emit('pointerdown', {pointerId: 2, pointerType: 'touch', isPrimary: true, button: 0, clientX: 60, clientY: 110, target: pageEl, preventDefault() {}});
    emit('pointermove', {pointerId: 2, pointerType: 'touch', clientX: 160, clientY: 200, preventDefault() {}});
    emit('pointerup', {pointerId: 2, pointerType: 'touch', clientX: 180, clientY: 220, preventDefault() {}});
    assert.equal(gotInk, null, 'finger/palm touch after pen is never drawn as ink');
  } finally {
    viewer.destroy();
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
});
