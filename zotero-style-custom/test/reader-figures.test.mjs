/* The figures of a preprint, which are not where they are talked about. bioRxiv, medRxiv and arXiv
   lift every figure out of the text and put it after the references, so reading page 7 and wanting
   Figure 3 means scrolling twenty pages away. What is checked here is the arithmetic of holding one
   beside the other: which figures a paper has, what page each is on, and which figure the page
   being read is talking about. */
import test from 'node:test';
import assert from 'node:assert/strict';
import FIG from '../src/reader-figures.js';

/* A preprint: eight pages of text, then the figures one to a page. Pages come from the extractor,
   which numbers them from zero. */
const preprint = () => ({
  sections: [
    {heading: 'Introduction', kind: 'body', page: 0, paragraphs: [{sentences: [
      {text: 'Retrons defend bacteria against phage.', page: 0},
      {text: 'We mapped the operon (Fig. 1a) across 300 genomes.', page: 0}]}]},
    {heading: 'Results', kind: 'body', page: 2, paragraphs: [{sentences: [
      {text: 'Activity rose with temperature, as Fig. 2 shows.', page: 2},
      {text: 'The same held for the variants in Figs. 3 and 4.', page: 2}]}]},
    {heading: 'Discussion', kind: 'body', page: 5, paragraphs: [{sentences: [
      {text: 'This leaves the mechanism open.', page: 5}]}]},
    {heading: 'References', kind: 'back', page: 7, paragraphs: [{sentences: [
      // The reference list names figures of OTHER papers: it must not be read for mentions.
      {text: 'Seo H. 2019. Something, see Fig. 9 therein.', page: 7}]}]}
  ],
  captions: [
    {kind: 'figure', label: 'Figure 1', text: 'Figure 1. The operon.', page: 9},
    {kind: 'figure', label: 'Figure 2', text: 'Figure 2. Activity against temperature.', page: 10},
    {kind: 'figure', label: 'Figure 3', text: 'Figure 3. Variants.', page: 11},
    {kind: 'figure', label: 'Figure 4', text: 'Figure 4. More variants.', page: 12},
    {kind: 'table', label: 'Table 1', text: 'Table 1. Strains.', page: 13}
  ]
});

test('a mention names every figure it names, ranges and lists included', () => {
  assert.deepEqual(FIG.mentionsIn('as Fig. 2 shows'), [2]);
  assert.deepEqual(FIG.mentionsIn('Figure 10 and Figure 3'), [10, 3], 'in the order the text names them');
  assert.deepEqual(FIG.mentionsIn('the panels in Fig. 2a-c'), [2], 'panels of one figure are one figure');
  assert.deepEqual(FIG.mentionsIn('Figs. 3 and 4'), [3, 4]);
  assert.deepEqual(FIG.mentionsIn('Figs. 2–4'), [2, 3, 4], 'a range is every figure in it');
  assert.deepEqual(FIG.mentionsIn('Fig. 2, 5, 6'), [2, 5, 6]);
  assert.deepEqual(FIG.mentionsIn('그림 3 에서'), [3], 'the Korean word for it too');
  // Said twice is one figure, and a range far too wide is a page range or a typo.
  assert.deepEqual(FIG.mentionsIn('Fig. 2 and again Fig. 2'), [2]);
  assert.deepEqual(FIG.mentionsIn('Figs. 2-40'), [2, 40]);
  // Not a figure.
  assert.deepEqual(FIG.mentionsIn('the configuration of 2 genes'), []);
  assert.deepEqual(FIG.mentionsIn(''), []);
  assert.deepEqual(FIG.mentionsIn(null), []);
});

test("a figure's page is the reader's page, not the extractor's", () => {
  const figs = FIG.figuresOf(preprint(), {pageBase: 1});
  assert.deepEqual(figs.map(f => f.label), ['Figure 1', 'Figure 2', 'Figure 3', 'Figure 4']);
  // The extractor counts pages from zero and the reader from one: a pane one page out shows the
  // page BEFORE the figure, every time.
  assert.deepEqual(figs.map(f => f.page), [10, 11, 12, 13]);
  assert.deepEqual(figs.map(f => f.number), [1, 2, 3, 4]);
  assert.equal(figs[1].text, 'Figure 2. Activity against temperature.');
  // Tables only when they are asked for.
  assert.equal(FIG.figuresOf(preprint(), {pageBase: 1}).length, 4);
  assert.equal(FIG.figuresOf(preprint(), {pageBase: 1, tables: true}).length, 5);
  assert.deepEqual(FIG.figuresOf({}, {pageBase: 1}), []);
  assert.deepEqual(FIG.figuresOf(null), []);
});

test('the figures come out in the order the paper puts them, whatever order they were found in', () => {
  const jumbled = {captions: [
    {kind: 'figure', label: 'Figure 3', page: 11}, {kind: 'figure', label: 'Figure 1', page: 9},
    {kind: 'figure', label: 'Figure 2', page: 10}]};
  assert.deepEqual(FIG.figuresOf(jumbled, {pageBase: 1}).map(f => f.label), ['Figure 1', 'Figure 2', 'Figure 3']);
  // A caption with no number in its label keeps its place and can never be jumped to from the text.
  const unnumbered = FIG.figuresOf({captions: [{kind: 'figure', label: 'Figure', page: 9}]}, {pageBase: 1});
  assert.equal(unnumbered[0].number, 0);
  assert.equal(FIG.figureFor(unnumbered, 'see Fig. 1'), null, 'nothing to match a mention against');
});

test('the body of each page, and only the body: a reference list names other papers’ figures', () => {
  const pages = FIG.bodyByPage(preprint(), {pageBase: 1});
  assert.match(pages.get(3), /as Fig\. 2 shows/, 'the extractor’s page 2 is the reader’s page 3');
  assert.equal(pages.has(8), false, 'the reference list is not body');
  assert.equal(FIG.lastBodyPage(preprint(), {pageBase: 1}), 6, 'the text ends at page 6');
});

test('a paper that keeps its figures at the end is the one worth holding a figure beside', () => {
  const paper = preprint();
  const figs = FIG.figuresOf(paper, {pageBase: 1});
  assert.equal(FIG.keepsFiguresAtEnd(figs, {lastBody: FIG.lastBodyPage(paper, {pageBase: 1})}), true);
  // A journal article has its figures on the pages that discuss them: the figure is already on screen.
  const journal = {captions: [{kind: 'figure', label: 'Figure 1', page: 1}, {kind: 'figure', label: 'Figure 2', page: 3}]};
  assert.equal(FIG.keepsFiguresAtEnd(FIG.figuresOf(journal, {pageBase: 1}), {lastBody: 8}), false);
  // One figure says nothing either way.
  assert.equal(FIG.keepsFiguresAtEnd(FIG.figuresOf({captions: [{kind: 'figure', label: 'Figure 1', page: 20}]}, {pageBase: 1}), {lastBody: 8}), false);
  assert.equal(FIG.keepsFiguresAtEnd([], {lastBody: 8}), false);
});

test('the page being read says which figure to hold, and a page that names none changes nothing', () => {
  const paper = preprint();
  const figs = FIG.figuresOf(paper, {pageBase: 1});
  const pages = FIG.bodyByPage(paper, {pageBase: 1});
  // Reading page 3, which says "as Fig. 2 shows": Figure 2, which is physically on page 11.
  const here = FIG.figureFor(figs, pages.get(3));
  assert.equal(here.label, 'Figure 2');
  assert.equal(here.page, 11);
  // Page 1 names Figure 1 by one of its panels.
  assert.equal(FIG.figureFor(figs, pages.get(1)).label, 'Figure 1');
  /* Page 6 names none. A figure that vanished at every paragraph with no mention in it would be
     worse than no figure, so what is being shown stays. */
  assert.equal(FIG.figureFor(figs, pages.get(6), {held: here}).label, 'Figure 2');
  assert.equal(FIG.figureFor(figs, pages.get(6)), null, 'and with nothing held, nothing is claimed');
  // A mention of a figure this paper does not have is not a figure to show.
  assert.equal(FIG.figureFor(figs, 'see Fig. 9 therein'), null);
});

test('stepping stops at both ends rather than wrapping round', () => {
  const figs = FIG.figuresOf(preprint(), {pageBase: 1});
  assert.equal(FIG.stepTo(figs, figs[0], 1).label, 'Figure 2');
  assert.equal(FIG.stepTo(figs, figs[1], -1).label, 'Figure 1');
  assert.equal(FIG.stepTo(figs, figs[0], -1).label, 'Figure 1', 'the first stays the first');
  assert.equal(FIG.stepTo(figs, figs[3], 1).label, 'Figure 4', 'and the last the last');
  assert.equal(FIG.stepTo(figs, null, 1).label, 'Figure 1', 'from nothing, forward is the first');
  assert.equal(FIG.stepTo(figs, null, -1).label, 'Figure 4');
  assert.equal(FIG.stepTo([], null, 1), null);
});

test('extended data, supplementary figures, tables, and margin-numbered bioRxiv captions are classified and recovered', () => {
  const spans = FIG.mentionSpans('See Extended Data Fig. 2b, Supplementary Fig. S1, and Table 1.', {tables: true});
  assert.deepEqual(spans.map(s => [s.kind, s.group, s.numbers]), [
    ['figure', 'extended', [2]],
    ['figure', 'supp', [1]],
    ['table', 'table', [1]]
  ]);
  const cached = {
    captions: [
      {kind: 'figure', label: 'Figure 1', text: 'Figure 1 | Operon.', page: 45},
      {kind: 'table', label: 'Table 1', text: 'Table 1 | Cryo-EM statistics.', page: 43}
    ],
    skipped: {
      other: [{page: 47, text: '1369 Figure 2 | Inverted repeats stimulate restriction by MANTIS.'}],
      tables: []
    },
    sections: []
  };
  const all = FIG.figuresOf(cached, {tables: true, pageBase: 1});
  assert.deepEqual(all.map(f => [f.label, f.group, f.page]), [
    ['Table 1', 'table', 44],
    ['Figure 1', 'main', 46],
    ['Figure 2', 'main', 48]
  ]);
  // bioRxiv artwork page (52) paired with legend-only page (53)
  const recovered = FIG.recoverFromPageTexts(all, new Map([
    [52, 'A B C MtsA MtsB'],
    [53, '1458 Figure 4 | Cryo-EM structure of MtsA and MtsC bound to DNA.']
  ]), {lastBody: 38, lastRef: 43, tables: true});
  const fig4 = recovered.find(f => f.label === 'Figure 4');
  assert.ok(fig4, 'Figure 4 recovered from back page');
  assert.equal(fig4.page, 52, 'points at artwork page 52 rather than text-only legend page 53');
  assert.match(fig4.text, /Cryo-EM structure of MtsA/);
});

test('bibliography parsing, inline citation spans (bracket + author-year), superscript safety, and outline', () => {
  const structured = {
    sections: [
      {heading: 'Abstract', level: 1, kind: 'abstract', page: 0, paragraphs: []},
      {heading: 'Introduction', level: 1, kind: 'body', page: 2, paragraphs: [{sentences: [
        {text: 'Systematic searches revealed antiviral systems [1–3] and DefenseFinder (Tesson et al., 2022).', page: 2}
      ]}]},
      {heading: 'Results', level: 1, kind: 'body', page: 4, paragraphs: [{sentences: [
        {text: 'Similar to PADLOC (Payne et al., 2021) [2].', page: 4}
      ]}]}
    ],
    references: [
      {page: 38, text: '1. Tesson, F. et al. Systematic and quantitative view of the antiviral arsenal of prokaryotes. Nat. Commun. 13, 2561 (2022). doi:10.1038/s41467-022-30269-9'},
      {page: 38, text: '2. Mordret, E. et al. Protein and genomic language models uncover bacterial immunity. Science (2025).'},
      {page: 38, text: '3. Payne, L. J. et al. PADLOC: a web server for antiviral defence systems. Nucleic Acids Res. 49 (2021).'}
    ]
  };
  const refs = FIG.referencesOf(structured, {pageBase: 1});
  assert.equal(refs.length, 3);
  assert.equal(refs[0].num, 1);
  assert.equal(refs[0].firstAuthor, 'Tesson');
  assert.equal(refs[0].year, '2022');
  assert.equal(refs[0].doi, '10.1038/s41467-022-30269-9');
  assert.deepEqual(refs[0].citedPages, [3]);
  assert.deepEqual(refs[1].citedPages, [3, 5]);
  assert.deepEqual(refs[2].citedPages, [3, 5]);

  const hits = FIG.citationSpans('Found systems [1–3] and (Tesson et al., 2022; Payne et al., 2021) but not Table [1].', refs);
  assert.equal(hits.length, 2);
  assert.deepEqual(hits[0].nums, [1, 2, 3]);
  assert.deepEqual(hits[1].refIds, ['ref:1', 'ref:3']);

  // Superscript citation context filtering: accept real citations, reject exponents/units/ions/out-of-range
  assert.equal(FIG.isSafeSupContext('1–5', 'candidate defence systems', 123), true);
  assert.equal(FIG.isSafeSupContext('6', '(also termed Gao_29)', 123), true);
  assert.equal(FIG.isSafeSupContext('12–14', 'ATPase motors', 123), true);
  assert.equal(FIG.isSafeSupContext('6', '10', 123), false, 'scientific notation 10^6');
  assert.equal(FIG.isSafeSupContext('2', 'area in cm', 123), false, 'unit cm^2');
  assert.equal(FIG.isSafeSupContext('2', 'Mg', 123, '+'), false, 'ion Mg^2+');
  assert.equal(FIG.isSafeSupContext('2', 'fit R', 123), false, 'R^2');
  assert.equal(FIG.isSafeSupContext('200', 'systems', 123), false, 'above reference count');

  const outline = FIG.outlineOf(structured, {pageBase: 1});
  assert.deepEqual(outline.map(o => [o.heading, o.page]), [
    ['Abstract', 1],
    ['Introduction', 3],
    ['Results', 5],
    ['References', 39]
  ]);
});

test('합자와 타이포그래피 기호가 들어간 본문에서도 그림 언급을 찾는다 — 자리는 원문 좌표 그대로',async()=>{
 /* pdf.js builds its text layer with disableNormalization:true, so what stands in the DOM is what the
    font had: a one-character "fi" ligature, a math minus, a non-breaking space. A paper set in such a
    font used to lose every mention it has.

    The offsets a DOM Range is measured in belong to the RAW text, so the raw text must not change
    length. What this holds is both halves: the match is found in the normalised copy, and the offsets
    map back to exactly the raw characters the underline must be drawn over. */
 const raw = 'see ﬁg. 1b and Figs. 1− 3, also ﬂat Fig. 2';
 const {text, map} = FIG.normalizeRun(raw);
 assert.equal(text, 'see fig. 1b and Figs. 1- 3, also flat Fig. 2');
 assert.deepEqual(FIG.mentionsIn(text), [1, 2, 3], 'the ligatured one, the range, and the hard space');

 for (const hit of FIG.mentionSpans(text)) {
  const from = FIG.rawOffset(map, hit.start), to = FIG.rawOffset(map, hit.end);
  assert.equal(raw.slice(from, to).replace(/[ﬁﬂ]/g, m => ({'ﬁ':'fi','ﬂ':'fl'}[m]))
                 .replace(/[−]/g,'-').replace(/[  ]/g,' '),
               hit.text, `"${hit.text}" maps back to the raw characters under it`);
 }
 // An offset past the end still maps, rather than landing nowhere.
 assert.equal(FIG.rawOffset(map, text.length), raw.length);
 assert.equal(FIG.rawOffset([], 7), 7, 'no map is no translation');
 // Nothing to normalise leaves the string and its offsets alone.
 const plain = FIG.normalizeRun('Fig. 2 shows');
 assert.equal(plain.text, 'Fig. 2 shows');
 assert.equal(FIG.rawOffset(plain.map, 5), 5);
 assert.deepEqual(FIG.normalizeRun(null), {text: '', map: [0]});
 // Corrupt Aptos/Calibri/Type1 ligatures expand while preserving raw DOM offsets
 const corrupt = FIG.normalizeRun('See Ʊg. 1b for eƯector acƟvity');
 assert.equal(corrupt.text, 'See fig. 1b for effector activity');
 assert.deepEqual(FIG.mentionsIn(corrupt.text), [1]);
});

test('recoverFromPageTexts recovers multiple figures/tables sharing one combined caption page', () => {
 const pageTexts = new Map([
  [15, 'Figure 3 | Binding kinetics of MtsC measured by SPR across salt conditions. Figure 4 | Cryo-EM map of the MtsABCD complex at 2.6 A resolution. Table 1 | Data collection and refinement statistics for MtsB and MtsC.']
 ]);
 const got = FIG.recoverFromPageTexts([], pageTexts, {lastBody: 10, lastRef: 13, tables: true});
 assert.deepEqual(got.map(f => f.label), ['Figure 3', 'Figure 4', 'Table 1']);
 assert.match(got[0].text, /Binding kinetics/);
 assert.match(got[1].text, /Cryo-EM map/);
 assert.match(got[2].text, /refinement statistics/);
 assert.equal(FIG.parseCaptionText('FIG 1 Genetic organization of the SspFGH defense system', 4)?.id, 'main:1');
 assert.equal(FIG.parseCaptionText('TABLE 1 Effects of PT-based SspFGH system on phage infectivity', 6)?.id, 'table:1');
 assert.equal(FIG.parseCaptionText('Figure 2C shows that the mutant is inactive.', 5), null);
});
