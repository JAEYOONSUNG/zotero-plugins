/* Making a mark, not only looking at one. What is checked here is the part that is invisible when
   it is wrong: a highlight that lands a line too low, one that sorts to the end of the sidebar
   instead of beside the sentence it is on, one Zotero's own validator would refuse. All of it is
   arithmetic, so none of it needs a phone. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {COLOURS, DEFAULT_COLOUR, KINDS, INK_WIDTHS, DEFAULT_INK_WIDTH, isColour, pageHeightOf,
        toPdfRects, tidyRects, topRect, sortIndex, offsetIn, markText, annotationBody, asItem, markAt,
        inkBounds, simplifyStroke, toPdfPath, inkAnnotationBody} from '../marks.js';

/* An A4 page, drawn 390 wide on the glass with its top 100 down the window. */
const A4 = {width: 595, height: 842, viewBox: [0, 0, 595, 842]};
const FRAME = {left: 0, top: 100, width: 390, height: 552};

test('the eight colours are Zotero own, and nothing else is sent', () => {
  assert.deepEqual(COLOURS.map(c => c.hex),
    ['#ffd400', '#ff6666', '#5fb236', '#2ea8e5', '#a28ae5', '#e56eee', '#f19837', '#aaaaaa']);
  assert.equal(DEFAULT_COLOUR, '#ffd400');
  assert.deepEqual(KINDS, ['highlight', 'underline']);
  assert.equal(isColour('#5fb236'), true);
  assert.equal(isColour('#5FB236'), true, 'however it was written down');
  // A colour Zotero has no name for would be taken as far as the server and come back a failure.
  assert.equal(isColour('#123456'), false);
  assert.equal(isColour(''), false);
  assert.equal(isColour(null), false);
});

test('a box on the glass becomes a box on the page, measured from the bottom', () => {
  // A line a third of the way down the page, a tenth in from the left margin.
  const [box] = toPdfRects({frame: FRAME, rects: [{left: 39, top: 100 + 184, right: 351, bottom: 100 + 196}], view: A4});
  assert.ok(Math.abs(box[0] - 59.5) < 0.01, 'a tenth of 595 across');
  assert.ok(Math.abs(box[2] - 535.5) < 0.01);
  // 184/552 of the way down a 842-high page is 280.6 from the top, so 561.3 from the bottom.
  assert.ok(Math.abs(box[3] - (842 - 184 / 552 * 842)) < 0.01, `the top is ${box[3]}`);
  assert.ok(box[3] > box[1], 'up the page is a larger y, as Zotero keeps it');
});

test('pdf.js is asked where a box falls when it is there to ask, rotation and all', () => {
  const turned = {width: 842, height: 595, convertToPdfPoint: (x, y) => [y, x]};
  const [box] = toPdfRects({frame: {left: 0, top: 0, width: 842, height: 595},
                            rects: [{left: 10, top: 20, right: 60, bottom: 30}], view: turned});
  assert.deepEqual(box, [20, 10, 30, 60], 'the page, not the glass');
});

test('a box of no size, or one measured in nothing, is not a mark', () => {
  assert.deepEqual(toPdfRects({frame: FRAME, rects: [{left: 10, top: 110, right: 10.1, bottom: 110.1}], view: A4}), []);
  assert.deepEqual(toPdfRects({frame: {left: 0, top: 0, width: 0, height: 0}, rects: [{left: 1, top: 1, right: 9, bottom: 9}], view: A4}), []);
  assert.deepEqual(toPdfRects({frame: FRAME, rects: [{left: NaN, top: 1, right: 9, bottom: 9}], view: A4}), []);
  assert.deepEqual(toPdfRects({}), []);
});

test('the boxes of one line are joined, and the lines come out in reading order', () => {
  /* A selection of two lines: the first comes back in three pieces because the citation in the
     middle of it is set in another font. A highlight drawn from those has visible seams. */
  const tidy = tidyRects([
    [100, 700, 180, 712], [182, 700, 240, 712], [241, 700, 300, 712],
    [100, 684, 260, 696]
  ]);
  assert.deepEqual(tidy, [[100, 700, 300, 712], [100, 684, 260, 696]],
    'one box per line, the top of the page first');
});

test('what only touches the line above it is not part of it, and neither is the next column', () => {
  // The superscript of a citation overlaps the line above by a little: two lines, not one.
  const small = tidyRects([[100, 700, 300, 712], [301, 709, 306, 716]]);
  assert.equal(small.length, 2, `${JSON.stringify(small)} is two things`);
  // The gutter of a two-column page is wider than a space, so the two columns stay two.
  const columns = tidyRects([[80, 700, 280, 712], [320, 700, 520, 712]]);
  assert.equal(columns.length, 2);
  assert.deepEqual(tidyRects([]), []);
  assert.deepEqual(tidyRects([[1, 1, 1, 1], null, ['a', 'b', 'c', 'd']]), []);
});

test('the topmost line is the one a mark is sorted by', () => {
  assert.deepEqual(topRect([[100, 684, 260, 696], [100, 700, 300, 712]]), [100, 700, 300, 712]);
  assert.equal(topRect([]), null);
  assert.equal(topRect(null), null);
});

/* The sidebar on the Mac shows the marks of a paper in the order they are read. That order is a
   string, and Zotero's own validator refuses any other shape: \d{5}|\d{6}|\d{5}. */
test("a mark sorts where it is read, in Zotero's own shape", () => {
  const index = sortIndex({pageIndex: 2, rects: [[100, 700, 300, 712]], pageHeight: 842, offset: 1234});
  assert.equal(index, '00002|001234|00130', '842 - 712 is 130 down the page');
  assert.match(index, /^\d{5}\|\d{6}\|\d{5}$/, 'the shape Zotero validates');
  // Two marks on the same line of a two-column page: the words, not the height, put them in order.
  const left = sortIndex({pageIndex: 0, rects: [[80, 700, 280, 712]], pageHeight: 842, offset: 40});
  const right = sortIndex({pageIndex: 0, rects: [[320, 700, 520, 712]], pageHeight: 842, offset: 900});
  assert.ok(left < right, `${left} comes before ${right}`);
  // Page before anything else, and nothing of the three ever grows past its width.
  assert.ok(sortIndex({pageIndex: 1, rects: [[0, 0, 1, 1]], pageHeight: 842}) >
            sortIndex({pageIndex: 0, rects: [[0, 840, 1, 842]], pageHeight: 842, offset: 999999}));
  assert.match(sortIndex({}), /^00000\|000000\|00000$/);
  assert.match(sortIndex({pageIndex: 7, rects: [[0, 900, 1, 950]], pageHeight: 842}), /\|00000$/,
    'a box above the top of the page is not sorted above it');
});

test('the page is as tall as its viewBox says, not as its turned viewport does', () => {
  assert.equal(pageHeightOf(A4), 842);
  // A page turned on its side: the viewport swaps its sides and the viewBox does not.
  assert.equal(pageHeightOf({width: 842, height: 595, viewBox: [0, 0, 595, 842]}), 842);
  assert.equal(pageHeightOf({width: 595, height: 842}), 842, 'without a viewBox, what there is');
  assert.equal(pageHeightOf(null), 0);
});

test('how far into the page a mark begins, so two on one line keep their order', () => {
  const page = 'Introduction\nMicrobial decomposers can degrade newly encountered materials.';
  assert.equal(offsetIn(page, 'Microbial'), 13);
  // The glass joins the page's runs with spaces the page itself does not have.
  assert.equal(offsetIn(page, 'decomposers  can'), page.replace(/\s+/g, ' ').indexOf('decomposers can'));
  assert.equal(offsetIn(page, 'nothing of the sort'), 0, 'not found is the start of the page');
  assert.equal(offsetIn('', 'x'), 0);
  assert.equal(offsetIn(null, null), 0);
});

test('the words of a mark read as a sentence, not as a column', () => {
  assert.equal(markText('The enzyme works at fif-\nty degrees.'), 'The enzyme works at fifty degrees.');
  assert.equal(markText('RNA-\nguided defence'), 'RNA-guided defence', 'a real hyphen keeps its hyphen');
  assert.equal(markText('  two   spaces \n and a break '), 'two spaces and a break');
  assert.equal(markText('soft­hyphen'), 'softhyphen');
  assert.equal(markText(null), '');
});

test('the child item Zotero would have written, and nothing else', () => {
  const body = annotationBody({
    attachment: 'PDF1', kind: 'underline', colour: '#5fb236', text: 'the enzyme works at fif-\nty',
    comment: '', pageIndex: 2, pageLabel: '43', rects: [[100.0004, 700, 300, 712]],
    pageHeight: 842, offset: 1234
  });
  assert.equal(body.itemType, 'annotation');
  assert.equal(body.parentItem, 'PDF1', 'a mark hangs off the FILE, not off the paper');
  assert.equal(body.annotationType, 'underline');
  assert.equal(body.annotationColor, '#5fb236');
  assert.equal(body.annotationText, 'the enzyme works at fifty');
  assert.equal(body.annotationPageLabel, '43', 'what the page is numbered, not what it is counted as');
  assert.equal(body.annotationSortIndex, '00002|001234|00130');
  // The place travels as a string, which is how the API carries it, and is rounded as Zotero does.
  assert.equal(typeof body.annotationPosition, 'string');
  assert.deepEqual(JSON.parse(body.annotationPosition), {pageIndex: 2, rects: [[100, 700, 300, 712]]});
  assert.deepEqual(body.tags, []);
});

test('a mark Zotero would refuse is never sent', () => {
  const ok = {attachment: 'PDF1', rects: [[1, 2, 30, 20]], pageHeight: 842};
  assert.equal(annotationBody({...ok, kind: 'ink'}).annotationType, 'highlight',
    'only the two kinds this app can draw');
  assert.equal(annotationBody({...ok, colour: '#123456'}).annotationColor, DEFAULT_COLOUR);
  assert.equal(annotationBody({...ok, pageIndex: 0}).annotationPageLabel, '1');
  assert.throws(() => annotationBody({...ok, attachment: ''}), /file/);
  assert.throws(() => annotationBody({...ok, rects: []}), /somewhere/);
  assert.throws(() => annotationBody({...ok, rects: [[5, 5, 5, 5]]}), /somewhere/);
});

test('a mark drawn before the server has answered is still a mark the app can draw', () => {
  const body = annotationBody({attachment: 'PDF1', rects: [[1, 2, 30, 20]], pageHeight: 842});
  const pending = asItem(body);
  assert.equal(pending.key, '', 'no key yet: the server has not been asked');
  assert.equal(pending.data.itemType, 'annotation');
  const saved = asItem(body, {key: 'NNN', version: 43});
  assert.equal(saved.key, 'NNN');
  assert.equal(saved.data.version, 43);
});

/* A phone has no right-click: a tap on a mark is the only way to take one off, so the tap has to
   land on it. The boxes are shares of the page, which is how they are drawn. */
test('a tap lands on the mark it looks like it landed on', () => {
  const line = {key: 'A', rect: {left: 10, top: 20, width: 60, height: 1.4}};
  const word = {key: 'B', rect: {left: 30, top: 20, width: 8, height: 1.4}};
  assert.equal(markAt([line], {x: 40, y: 20.7}).key, 'A');
  // A line is a millimetre and a half tall; a tap a little above or below it still means it.
  assert.equal(markAt([line], {x: 40, y: 19.9}).key, 'A');
  assert.equal(markAt([line], {x: 40, y: 25}), null, 'but not two lines away');
  assert.equal(markAt([line], {x: 90, y: 20.7}), null, 'nor past the end of it');
  // A word highlighted inside a highlighted sentence is the one meant.
  assert.equal(markAt([line, word], {x: 33, y: 20.7}).key, 'B');
  assert.equal(markAt([], {x: 1, y: 1}), null);
  assert.equal(markAt(null), null);
});

test('Apple Pencil freehand ink: simplifies strokes, converts to PDF bottom-left paths, and builds native Zotero ink payloads', () => {
  assert.deepEqual(INK_WIDTHS, [1.5, 2.5, 4.5]);
  assert.equal(DEFAULT_INK_WIDTH, 2.5);

  // Collinear points collapse cleanly while a sharp right-angle corner stays intact
  const raw = [0, 0, 10, 0.1, 20, 0, 30, -0.1, 40, 0, 40, 15, 40, 30, 40, 45];
  const simp = simplifyStroke(raw, 1.0);
  assert.deepEqual(simp, [0, 0, 40, 0, 40, 45], 'kept start, corner, and end');

  // Glass coordinates -> flat [x1, y1, x2, y2, ...] in PDF bottom-left user space
  const flat = toPdfPath({
    frame: FRAME,
    points: [{x: 39, y: 100 + 184}, {x: 351, y: 100 + 368}],
    view: A4
  });
  assert.equal(flat.length, 4);
  assert.ok(Math.abs(flat[0] - 59.5) < 0.1);
  assert.ok(Math.abs(flat[1] - (842 - 184 / 552 * 842)) < 0.2);
  assert.ok(flat[1] > flat[3], 'lower on the glass is smaller y in PDF space');

  // Rotated page uses pdf.js convertToPdfPoint when available
  const rotFlat = toPdfPath({
    frame: FRAME,
    points: [{x: 10, y: 110}, {x: 50, y: 150}],
    view: {width: 595, height: 842, convertToPdfPoint: (x, y) => [y * 2, x * 3]}
  });
  assert.equal(rotFlat.length, 4);
  assert.ok(rotFlat[2] > rotFlat[0]);

  // Bounds & full Zotero annotationType: 'ink' body
  const bounds = inkBounds([flat]);
  assert.ok(bounds && bounds[0] < bounds[2] && bounds[1] < bounds[3]);
  const body = inkAnnotationBody({
    attachment: 'ATT123', colour: '#ff6666', width: 4.5,
    pageIndex: 2, pageLabel: '3', paths: [flat], pageHeight: 842
  });
  assert.equal(body.itemType, 'annotation');
  assert.equal(body.parentItem, 'ATT123');
  assert.equal(body.annotationType, 'ink');
  assert.equal(body.annotationColor, '#ff6666');
  assert.equal(body.annotationPageLabel, '3');
  assert.match(body.annotationSortIndex, /^\d{5}\|\d{6}\|\d{5}$/);
  const pos = JSON.parse(body.annotationPosition);
  assert.equal(pos.pageIndex, 2);
  assert.equal(pos.width, 4.5);
  assert.equal(Array.isArray(pos.paths) && pos.paths.length, 1);
  assert.deepEqual(pos.paths[0], flat);

  // Empty or malformed ink paths are refused cleanly
  assert.throws(() => inkAnnotationBody({attachment: 'ATT123', paths: []}));
  assert.throws(() => inkAnnotationBody({attachment: '', paths: [flat]}));

  // Polyline hit-testing: circling a paragraph hits the drawn rim without swallowing taps inside the loop
  const circle = {
    key: 'INK_LOOP',
    rect: {left: 10, top: 10, width: 60, height: 60},
    paths: [[[10, 10], [70, 10], [70, 70], [10, 70], [10, 10]]]
  };
  assert.equal(markAt([circle], {x: 40, y: 10.5})?.key, 'INK_LOOP', 'tap on top stroke hits');
  assert.equal(markAt([circle], {x: 40, y: 40}), null, 'tap inside hollow circle passes through');
});
