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

test('parseCaptionRuns bolds legend titles and panel labels across journal styles with zero prose false positives', () => {
 const check = (name, txt, wantTitle, wantPanels, opts) => {
  const runs = FIG.parseCaptionRuns(txt, opts);
  assert.equal(runs.map(r => r.text).join(''), txt, `${name}: lossless text preservation`);
  const gotTitle = (runs.find(r => r.kind === 'title') || {}).text || null;
  const gotPanels = runs.filter(r => r.kind === 'panel').map(r => r.text);
  assert.equal(gotTitle, wantTitle, `${name}: title`);
  assert.deepEqual(gotPanels, wantPanels, `${name}: panels`);
 };

 // Positive journal styles + Opus 5.6 max red-team cases
 check('bioRxiv truncated single (A)',
  'Figure 2 | The number and orientation of MANTIS recognition sites influence restriction efficiency. (A) Liquid infection assay schematic (top) and summary of phages analysed, showing',
  'Figure 2 | The number and orientation of MANTIS recognition sites influence restriction efficiency.', ['(A)']);
 check('bioRxiv full multi-panel',
  'Figure 2 | The number and orientation of MANTIS recognition sites influence restriction efficiency. (A) Schematic. (B) Direct vs inverted repeats. (C) HtH counts.',
  'Figure 2 | The number and orientation of MANTIS recognition sites influence restriction efficiency.', ['(A)', '(B)', '(C)']);
 check('Nature lowercase comma + E. coli + ref + prose cross-refs',
  'Fig. 1 | Cryo-EM structure of E. coli Cas9 (ref. 12). a, Overall domain architecture compared to Smith et al. b, c, Active site shown in a and Fig. 2b. d–f, Assays with Vitamin A, Lipid A, and Heme b.',
  'Fig. 1 | Cryo-EM structure of E. coli Cas9 (ref. 12).', ['a,', 'b, c,', 'd–f,']);
 check('Nature H&E and T and B cells after a,',
  'Fig. 4 | Lung pathology. a, H&E staining. b, T and B cell counts. c, Titres.',
  'Fig. 4 | Lung pathology.', ['a,', 'b,', 'c,']);
 check('Nature Comm bare lowercase a / b',
  'Fig. 1 | Cell atlas. a Schematic of workflow. b UMAP of cells. Scale bar, 10 µm.',
  'Fig. 1 | Cell atlas.', ['a', 'b']);
 check('Lowercase dot a. / b.',
  'Figure 1. Cell atlas. a. Schematic of workflow. b. UMAP of cells.',
  'Figure 1. Cell atlas.', ['a.', 'b.']);
 check('Uppercase dot A. / B.',
  'Figure 5. Biochemical assays. A. Cleavage kinetics of MtsA. B. Quantification of cleavage products.',
  'Figure 5. Biochemical assays.', ['A.', 'B.']);
 check('Science (B to D) range',
  'Fig. 2. Cryo-EM maps. (A) Density. (B to D) Close-ups. (E) Curves.',
  'Fig. 2. Cryo-EM maps.', ['(A)', '(B to D)', '(E)']);
 check('Non-contiguous paired (A and C) then (B and D)',
  'Figure 3. Wing defects. (A and C) Images. (B and D) Counts. (E) Blot.',
  'Figure 3. Wing defects.', ['(A and C)', '(B and D)', '(E)']);
 check('Inline comma/and parenthesized (a), (b), and (c)',
  'Figure 2. (a) XRD patterns, (b) Raman spectra, and (c) SEM images.',
  'Figure 2.', ['(a)', '(b)', '(c)']);
 check('Direct panel with no title sentence',
  'Figure 3. (A) Western blot of MtsA. (B) Quantification from (A).',
  'Figure 3.', ['(A)', '(B)']);
 check('Period-less title before (A)',
  'Figure 2 | Overview of MANTIS assays (A) Liquid infection. (B) Transformation.',
  'Figure 2 | Overview of MANTIS assays', ['(A)', '(B)']);
 check('Oxford comma a, b, and c,',
  'Fig. 2 | Assays. a, b, and c, Quantification of phage defence across strains. d, Summary.',
  'Fig. 2 | Assays.', ['a, b, and c,', 'd,']);
 check('Colon & rparen & prime/digit sub-panels',
  'Fig. 6 | Kinetics. A: Binding curve. B: Dissociation curve.',
  'Fig. 6 | Kinetics.', ['A:', 'B:']);
 check('Right-paren panels',
  'Figure 7. Microscopy. a) Wild-type cells. b) Mutant cells.',
  'Figure 7. Microscopy.', ['a)', 'b)']);
 check('Sub-panels (A1)(A2) and (A′)',
  'Figure 1. Microscopy. (A) Overview. (A′) Inset. (B) Quantification.',
  'Figure 1. Microscopy.', ['(A)', '(A′)', '(B)']);
 check('EMBO bare uppercase A / B, C / D',
  'Figure 1. Screen. A Schematic of hits. B, C Quantification of hits. D Western blot.',
  'Figure 1. Screen.', ['A', 'B, C', 'D']);
 check('Wide range (A–L) and short labels WT/KO/0 h',
  'Figure 1. Overview. (A–L) Wing discs. (M) Counts.',
  'Figure 1. Overview.', ['(A–L)', '(M)']);
 check('Short labels (A) WT. (B) KO. (C) Het.',
  'Figure 1. Genotypes. (A) WT. (B) KO. (C) Het.',
  'Figure 1. Genotypes.', ['(A)', '(B)', '(C)']);
 check('Nested (a)(b)(c) does not steal outer (A)(B)',
  'Figure 1. Domain map. (A) Map: (a) full length; (b) N-terminal half; (c) C-terminal half. (B) Binding.',
  'Figure 1. Domain map.', ['(A)', '(B)']);
 check('LC-MS/MS and 10 ms. not treated as Ms.',
  'Figure 3. Interactors found by LC-MS/MS. (A) Scale bars, 50 pA, 10 ms. (B) Summary.',
  'Figure 3. Interactors found by LC-MS/MS.', ['(A)', '(B)']);
 check('Taxonomy sp. PCC 6803, S. Typhimurium, et al. (2015), i.p. LPS',
  'Figure 3. Growth of Synechocystis sp. PCC 6803 and S. Typhimurium after i.p. LPS (Smith et al. (2015)). (A) Plot.',
  'Figure 3. Growth of Synechocystis sp. PCC 6803 and S. Typhimurium after i.p. LPS (Smith et al. (2015)).', ['(A)']);
 check('Table with (n = 120), eLife supplement, EV1, Korean <표 1> and (가)/(나)',
  'Table 1. Baseline characteristics of the cohort (n = 120)',
  'Table 1. Baseline characteristics of the cohort (n = 120)', []);
 check('eLife figure supplement',
  'Figure 1—figure supplement 1. Knockdown efficiency.',
  'Figure 1—figure supplement 1. Knockdown efficiency.', []);
 check('Korean period-less title and (가)/(나)',
  '그림 2. 실험 개요 (가) 세포 배양 모식도. (나) 정량 분석.',
  '그림 2. 실험 개요', ['(가)', '(나)']);
 check('Korean <표 1>',
  '<표 1> 대장균 균주 목록.',
  '<표 1> 대장균 균주 목록.', []);
 check('Caller label without prefix & newline panels',
  'Knockdown efficiency.\n(A) qPCR\n(B) Blot.',
  'Knockdown efficiency.', ['(A)', '(B)'], {label: 'Figure 3'});
 check('Null opts does not throw',
  'Figure 1. Title.', 'Figure 1. Title.', [], null);

 // Strict Anti-False-Positive tests (ordinary prose MUST NEVER be bolded!)
 check('Heavy bio/math/cross-ref prose -> ZERO panels',
  'Figure 4. Comparison of strains. A. thaliana and B. subtilis were supplemented with Vitamin A, Coenzyme A, and RNase A, while poly(A) tails and (a)biotic stresses were assayed at a = 0.05 and b = 1.2 (see e.g. (A) and (B) in Fig. 1a, b). A, B, and C were indistinguishable.',
  'Figure 4. Comparison of strains.', []);
 check('Prose sentence Figure 2 shows -> nothing bolded',
  'Figure 2 shows that uptake was saturable. We then tested transport.',
  null, []);
 check('Unprefixed inline prose list (a)...(b)...(c) -> nothing bolded',
  'We had three aims: (a) to test uptake; (b) to map sites; (c) to model flux.',
  null, []);
 check('Nucleotides A, C, G, T denote -> ZERO panels',
  'Figure 4. Sequence logo. A, C, G, T denote nucleotides.',
  'Figure 4. Sequence logo.', []);
 check('Statistical letters a, P < 0.05; b, P < 0.01 -> ZERO panels',
  'Table 2. Means. a, P < 0.05 vs. control; b, P < 0.01 vs. LPS.',
  'Table 2. Means.', []);
 check('Lanes: A, marker; B, lysate -> ZERO panels',
  'Figure 3. SDS-PAGE. Lanes: A, marker; B, lysate; C, eluate.',
  'Figure 3. SDS-PAGE.', []);
 check('Abbreviation key A, anterior; P, posterior -> ZERO panels',
  'Figure 5. Wing disc. A, anterior; P, posterior.',
  'Figure 5. Wing disc.', []);
 check('Bare prose trap: A schematic... B cells / A DNA... B Cells',
  'Figure 2. Assays. A DNA fragment was purified. B Cells were stimulated.',
  'Figure 2. Assays.', []);
 check('Comma adverb trap: A, however, was lower',
  'Figure 8. Summary. A, however, was lower than B, whereas C was unchanged.',
  'Figure 8. Summary.', []);
 check('n = 5 per group after title stop does not get swallowed into title',
  'Figure 4. Serum IL-6 in mice. n = 5 per group. Error bars, s.e.m.',
  'Figure 4. Serum IL-6 in mice.', []);
 check('Data are mean ± SD -> only prefix bolded',
  'Figure 5. Data are mean ± SD of three runs. *P < 0.05.',
  'Figure 5.', []);
 check('Long single-sentence caption > 180 chars -> only prefix bolded',
  'Figure 4. Cells were grown in LB medium supplemented with ampicillin (100 ug/mL) until OD600 reached 0.6, induced with 0.5 mM IPTG for 4 h at 30 C, harvested by centrifugation, and lysed by sonication prior to SDS-PAGE analysis of soluble fractions.',
  'Figure 4.', []);
});

test('assemblePdfPageText, cleanRecoveredCaption, and continueCaption eliminate bioRxiv ligature/margin/banner leaks', () => {
 for (const [raw, want] of [
  ['in fl uence', 'influence'], ['e \u01AF iciency', 'efficiency'], ['di ff erent', 'different'],
  ['speci fi c', 'specific'], ['the fi rst', 'the first'], ['in fl ow cells', 'in flow cells'],
  ['restriction 1370 efficiency', 'restriction efficiency']
 ]) assert.equal(FIG.cleanRecoveredCaption(raw), want);
 for (const safe of [
  'in flat', 'a flow', 'of life', 'at 37 °C', 'a 1000 bp product', 'in 2024',
  'the 1370 bp band', 'n = 1370', 'analysed 1370 phages'
 ]) assert.equal(FIG.cleanRecoveredCaption(safe), safe);

 const brokenScreenshot = 'Figure 2 | The number and orientation of MANTIS recognition sites in fl uence restriction 1370 e \u01AF iciency. (A) Liquid infection assay schematic (top) and summary of phages analysed, showing . CC-BY 4.0 International license perpetuity. It is made available under a preprint (which was not certified by peer review) is the author/funder, who has granted bioRxiv a license to display the preprint in The copyright holder for this this version posted September 24, 2026. ; https://';
 const cleaned = FIG.cleanRecoveredCaption(brokenScreenshot);
 assert.equal(cleaned, 'Figure 2 | The number and orientation of MANTIS recognition sites influence restriction efficiency. (A) Liquid infection assay schematic (top) and summary of phages analysed, showing');

 const mk = (str, x, y, width, fs = 10) => ({str, width, height: fs, transform: [fs, 0, 0, fs, x, y]});
 assert.equal(FIG.assemblePdfPageText([
  mk('1370', 40, 100, 20), mk('sites in', 72, 100, 36), mk('fl', 108, 100, 6), mk('uence', 114, 100, 26),
  mk('restriction', 143, 100, 46), mk('48', 300, 36, 10),
  mk('bioRxiv preprint doi: https://doi.org/10.64898/2026.09.23.753747', 100, 770, 300, 7)
 ], {pageWidth: 612, pageHeight: 792}), 'sites influence restriction');

 // Multi-page caption stitch across pages 48 and 49
 const p48 = 'Figure 2 | Sites influence efficiency. (A) Schematic and summary, showing';
 const p49 = 'the phages tested in this study. (B) Plaque counts.\n\nFigure 3 | Next figure title.';
 const recovered = FIG.recoverFromPageTexts([], new Map([[48, p48], [49, p49]]), {lastBody: 38, lastRef: 43, tables: true, geometry: true});
 const fig2 = recovered.find(f => f.label === 'Figure 2');
 assert.ok(fig2);
 assert.equal(fig2.text, 'Figure 2 | Sites influence efficiency. (A) Schematic and summary, showing the phages tested in this study. (B) Plaque counts.');
});

test('equation lines are not outline sections, and no heading keeps glyphs a font cannot draw', () => {
 const broken1 = 'AUC\u25CC|\uF8BD\u25CC|\uF8C9 \u2212 AUC\u25CC\u0302\uF8BD\u25CC|\uF8C9 Resistance = Eqn 1 AUC\u25CC\u0302\uF8BD\u25CC\u0302\uF8C9';
 const broken2 = 'Phage strength = 1 \u2212 Eqn 2 mean AUC\u25CC\u0302\uF8BD\u25CC\u0302\uF8C9';
 assert.equal(FIG.cleanOutlineHeading(broken1), '');
 assert.equal(FIG.cleanOutlineHeading(broken2), '');
 assert.equal(FIG.cleanOutlineHeading('Liquid media infection assays'), 'Liquid media infection assays');
 assert.equal(FIG.cleanOutlineHeading('Plasmid transformation assay\uF8BD'), 'Plasmid transformation assay');
 assert.equal(FIG.cleanOutlineHeading('Cryo-EM of MtsA–MtsB (2.6 Å)'), 'Cryo-EM of MtsA–MtsB (2.6 Å)');
 const outline = FIG.outlineOf({sections: [
  {heading: 'Liquid media infection assays', level: 2, kind: 'body', page: 25},
  {heading: broken1, level: 2, kind: 'body', page: 26},
  {heading: broken2, level: 2, kind: 'body', page: 26},
  {heading: 'Plasmid transformation assay', level: 2, kind: 'body', page: 26}
 ]}, {pageBase: 1});
 assert.deepEqual(outline.map(o => [o.heading, o.page]), [['Liquid media infection assays', 26], ['Plasmid transformation assay', 27]]);
});

test('preprint margin line numbers are found as one counting column, and nothing else is', () => {
 const it = (str, x, y, w = 14, fs = 8) => ({str, width: w, height: fs, transform: [fs, 0, 0, fs, x, y]});
 const page = [];
 for (let i = 0; i < 25; i++) {
  page.push(it(String(1346 + i), 40, 700 - i * 22, 16));
  page.push(it('Body text of the manuscript continues on this line', 90, 700 - i * 22, 420, 10));
 }
 page.push(it('48', 300, 30, 10));          // page number at the foot
 page.push(it('2024', 400, 500, 18));       // a year inside the text
 const boxes = FIG.findLineNumberBoxes(page, [0, 0, 612, 792]);
 assert.equal(boxes.length, 25, 'every running number, not the page number or a year');
 assert.ok(boxes.every(b => b[2] < 612 * 0.16), 'all in the margin');
 // A table with a handful of unordered numbers near the edge is left alone.
 const table = [it('7', 40, 600), it('3', 40, 580), it('9', 40, 560), it('1', 40, 540), it('5', 40, 520), it('2', 40, 500)];
 assert.deepEqual(FIG.findLineNumberBoxes(table, [0, 0, 612, 792]), []);
 // Too few numbers is not a column.
 assert.deepEqual(FIG.findLineNumberBoxes(page.slice(0, 6), [0, 0, 612, 792]), []);
 assert.deepEqual(FIG.findLineNumberBoxes(null, null), []);
 // Page 1 with right-aligned margin line numbers (1..30) AND stray affiliation superscripts inside the 16% band.
 const p1 = [];
 for (let i = 1; i <= 30; i++) {
  const s = String(i), w = s.length === 1 ? 6 : 12;
  p1.push(it(s, 54 - w, 755 - (i - 1) * 22, w, 11));
 }
 p1.push(it('1', 81.5, 517, 3.6, 6.5), it('4', 83.3, 406, 3.6, 6.5));
 const p1Boxes = FIG.findLineNumberBoxes(p1, [0, 0, 595.22, 842]);
 assert.equal(p1Boxes.length, 30, 'finds all 30 page-1 line numbers despite affiliation superscripts in the 16% margin');
 assert.ok(p1Boxes.every(b => b[2] < 60), 'excludes the affiliation superscripts at x=81..87');
});
