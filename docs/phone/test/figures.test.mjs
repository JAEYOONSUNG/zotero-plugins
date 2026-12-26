/* Pure tests for figures, tables, references, inline citations and outline on the phone. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeRun, repairLigatures, rawOffset, mentionSpans, matchMention,
  parseCaptionText, parseCaptionRuns, cleanRecoveredCaption, continueCaption, extractPaperGuide, citationSpans,
  isSafeSupContext, expandNumericList, stepTo, shortFigLabel,
  orderPageItems, buildArticle, tokenizeParagraph, placeWords, findPlace, proseOfPage, inSentence,
  extractAffiliationsFromText, parseOpenAlexAffiliations,
  classifyMajorSection, majorSectionsOf,
  cleanPaperTitle, titleLooksPolluted, normalizeDoi, extractDoiFromText, confirmRemoteMetadata
} from '../figures.js';

test('ligatures and typographic minuses match mentions while mapping back to raw offsets', () => {
  const raw = 'Shown in \uFB01g. 1b and Figs. 2\u22124.';
  const norm = normalizeRun(raw);
  const hits = mentionSpans(norm.text, {tables: true});
  assert.equal(hits.length, 2);
  assert.equal(raw.slice(rawOffset(norm.map, hits[0].start), rawOffset(norm.map, hits[0].end)), '\uFB01g. 1b');
  assert.deepEqual(hits[1].numbers, [2, 3, 4]);
});

test('extractPaperGuide classifies Main, Extended Data, Supplementary figures, Tables and bioRxiv margin captions', () => {
  const pages = new Map([
    [1, 'Abstract\nWe discovered MANTIS (Fig. 1A; Extended Data Fig. 1; Table 1) in bacteria[1–2] and phage (Tesson et al., 2022).'],
    [2, 'Results\nFurther details appear in Supplementary Fig. S1 and Fig. 2.'],
    [3, 'References\n1053 1. Tesson, F. et al. Systematic and quantitative view of the antiviral arsenal of prokaryotes. Nat Commun 13, 2561 (2022). doi:10.1038/s41467-022-30269-9\n1054 2. Gao, L. et al. Diverse enzymatic activities mediate antiviral immunity in prokaryotes. Science 369, 1077 (2020).'],
    [4, '1369 Figure 1 | MANTIS operon architecture and phage defence assay.'],
    [5, 'A B C'],
    [6, '1410 Figure 2 | Cryo-EM structure of MtsABCD complex.'],
    [7, 'Extended Data Fig. 1 | Biochemical validation of hemimethylation.'],
    [8, 'Supplementary Fig. S1 | Phylogenetic tree across 3500 taxa.'],
    [9, 'Table 1 | Summary of strains and plasmids used in this study.']
  ]);
  const guide = extractPaperGuide(pages);

  assert.deepEqual(guide.figures.map(f => [f.group, f.label, f.page]), [
    ['main', 'Figure 1', 4],
    ['main', 'Figure 2', 5],   // paired with unowned artwork page 5 right before legend-only page 6
    ['extended', 'Extended Data Fig. 1', 7],
    ['supp', 'Supplementary Fig. S1', 8],
    ['table', 'Table 1', 9]
  ]);
  assert.equal(guide.figures[1].captionPage, 6);
  assert.deepEqual(guide.figures[0].mentionPages, [1]);
  assert.deepEqual(guide.figures[4].mentionPages, [1]);
  assert.equal(guide.atEnd, true);

  assert.equal(guide.references.length, 2);
  assert.equal(guide.references[0].num, 1);
  assert.equal(guide.references[0].firstAuthor, 'Tesson');
  assert.equal(guide.references[0].year, '2022');
  assert.equal(guide.references[0].doi, '10.1038/s41467-022-30269-9');
  assert.ok(guide.references[0].citeCount >= 2, 'counted both [1–2] and (Tesson et al., 2022)');
  assert.deepEqual(guide.references[0].citedPages, [1]);
  assert.ok(guide.refPages.has(3));
  assert.ok(!guide.refPages.has(1));

  assert.deepEqual(guide.outline.map(o => [o.heading, o.page]), [
    ['Abstract', 1],
    ['Results', 2],
    ['References', 3]
  ]);

  // matchMention resolves Extended Data / Supp / Table distinctly from Main
  const hits = mentionSpans('See Fig. 1A, Extended Data Fig. 1, Supplementary Fig. S1, and Table 1.', {tables: true});
  assert.deepEqual(hits.map(h => matchMention(guide.figures, h)?.id), [
    'main:1', 'extended:1', 'supp:S1', 'table:1'
  ]);

  // stepTo stops at ends
  assert.equal(stepTo(guide.figures, guide.figures[0], -1).id, 'main:1');
  assert.equal(stepTo(guide.figures, guide.figures[0], 1).id, 'main:2');
});

test('inline citation matching and superscript safety filter reject scientific notation and units', () => {
  const refs = [
    {id: 'ref:1', num: 1, firstAuthor: 'Tesson', firstAuthorNorm: 'tesson', year: '2022', yearNum: '2022', text: 'Tesson F et al. 2022.'},
    {id: 'ref:2', num: 2, firstAuthor: 'Gao', firstAuthorNorm: 'gao', year: '2020', yearNum: '2020', text: 'Gao L et al. 2020.'},
    {id: 'ref:3', num: 3, firstAuthor: 'Doron', firstAuthorNorm: 'doron', year: '2018', yearNum: '2018', text: 'Doron S et al. 2018.'}
  ];
  const spans = citationSpans('Prior studies [1–3] and (Tesson et al., 2022; Gao et al., 2020) confirmed this.', refs);
  assert.equal(spans.length, 2);
  assert.deepEqual(spans[0].refIds, ['ref:1', 'ref:2', 'ref:3']);
  assert.deepEqual(spans[1].refIds, ['ref:1', 'ref:2']);

  assert.deepEqual(expandNumericList('1–3, 5', 10), [1, 2, 3, 5]);
  assert.equal(isSafeSupContext('1–3', 'defence systems', 50), true);
  assert.equal(isSafeSupContext('6', '10', 50), false, '10^6 is scientific notation');
  assert.equal(isSafeSupContext('2', 'cm', 50), false, 'cm^2 is a unit');
  assert.equal(isSafeSupContext('2', 'Mg', 50, '+'), false, 'Mg^2+ is an ion');
  assert.equal(isSafeSupContext('2', 'R', 50), false, 'R^2 is a statistic');
  assert.equal(isSafeSupContext('99', 'systems', 50), false, 'out of bibliography range');
  assert.equal(parseCaptionText('Figure 1. shows the result.', 1), null, 'prose sentence is not a caption');
});

test('orderPageItems de-interleaves 2-column scientific PDFs and strips margin line numbers', () => {
  // Simulate a classic 2-column journal page (width 600): full-width title, then 5 rows of left & right columns
  const item = (str, x, y, w = 180, h = 10) => ({str, transform: [h, 0, 0, h, x, y], width: w, height: h});
  const items = [
    // Full-width title spanning across center
    item('Dual ATPase-activated phage defence in bacteria', 60, 740, 460, 16),
    // Interleaved left & right columns + bioRxiv left-margin line numbers
    item('75', 22, 680, 14, 9), item('Left col line one starts here', 60, 680, 210, 10), item('Right col line one starts here', 320, 680, 210, 10),
    item('76', 22, 666, 14, 9), item('Left col line two continues', 60, 666, 210, 10), item('Right col line two continues', 320, 666, 210, 10),
    item('77', 22, 652, 14, 9), item('Left col line three finishes.', 60, 652, 200, 10), item('Right col line three finishes.', 320, 652, 200, 10),
    item('78', 22, 628, 14, 9), item('Left paragraph two begins here', 60, 628, 210, 10), item('Right paragraph two begins here', 320, 628, 210, 10),
    item('79', 22, 614, 14, 9), item('Left paragraph two ends cleanly.', 60, 614, 210, 10), item('Right paragraph two ends cleanly.', 320, 614, 210, 10)
  ];
  const ordered = orderPageItems(items, 600);
  assert.ok(!/\b75\b|\b76\b|\b77\b/.test(ordered), 'margin line numbers stripped');
  assert.ok(ordered.indexOf('Dual ATPase-activated') < ordered.indexOf('Left col line one'), 'title comes before columns');
  assert.ok(ordered.indexOf('Left paragraph two ends cleanly.') < ordered.indexOf('Right col line one'),
    'entire left column finishes before right column begins');
  assert.ok(ordered.includes('Left col line three finishes.\n\nLeft paragraph two begins'),
    'vertical paragraph gap produces a paragraph break');
});

test('buildArticle reflows sections, heals split paragraphs, places inline figures once, and tokenizes links', () => {
  const pages = new Map([
    [1, [
      'Running Head Journal 2025',
      'Abstract',
      'Bacteria deploy diverse antiviral defence systems to resist phage infection across microbial ecosystems.',
      'Introduction',
      'Systematic searches uncovered candidate defence systems1–2 that protect hosts via DNA methyl-',
      'ation (Fig. 1A). Earlier surveys [1] established broad distribution across taxa.'
    ].join('\n\n')],
    [2, [
      'Running Head Journal 2025',
      'MANTIS hemimethylates asymmetric 6 bp sequences',
      'Biochemical assays confirm MtsABCD restricts phage DNA (Fig. 1B) and requires ATP hydrolysis',
      'in a strictly directional manner as shown in Table 1 and Fig. 2.',
      'References',
      '1. Tesson, F. et al. Antiviral arsenal. Nat Commun 13, 2561 (2022). doi:10.1038/s41467-022-30269-9',
      '2. Gao, L. et al. Enzymatic activities. Science 369, 1077 (2020).'
    ].join('\n\n')],
    [3, 'Running Head Journal 2025\n\nFigure 1 | MANTIS operon architecture and phage defence.\n\nFigure 2 | Cryo-EM structure of MtsABCD.\n\nTable 1 | Summary of strains used.'],
    [4, 'Running Head Journal 2025\n\nExtended Data Fig. 1 | Unmentioned supplemental validation panel.']
  ]);

  const guide = extractPaperGuide(pages);
  const article = buildArticle(pages, {
    title: 'Dual ATPase-activated phage defence',
    authors: 'Kim · Park',
    venue: 'Nature',
    year: '2025',
    guide
  });

  assert.equal(article.hasBody, true);
  assert.match(article.abstract, /Bacteria deploy diverse antiviral/);
  assert.equal(article.sections.length, 2);
  assert.equal(article.sections[0].heading, 'Introduction');
  assert.equal(article.sections[0].level, 1);
  assert.equal(article.sections[1].heading, 'MANTIS hemimethylates asymmetric 6 bp sequences');
  assert.equal(article.sections[1].level, 2, 'Results subheading recognized at level 2');
  // Hyphenated split across lines healed
  assert.ok(article.sections[0].blocks[0].text.includes('methylation (Fig. 1A)'));
  // Running head and references excluded from prose
  const allProse = article.sections.flatMap(s => s.blocks.map(b => b.text)).join(' ');
  assert.ok(!allProse.includes('Running Head Journal'));
  assert.ok(!allProse.includes('Nat Commun 13'));
  // Figure 1 placed right after Introduction paragraph (first mention), NOT duplicated in Results (Fig. 1B)
  assert.deepEqual(article.sections[0].blocks[0].figuresAfter.map(f => f.id), ['main:1']);
  assert.deepEqual(article.sections[1].blocks[0].figuresAfter.map(f => f.id), ['table:1', 'main:2']);
  // Unmentioned Extended Data Fig. 1 preserved in trailingFigures
  assert.deepEqual(article.trailingFigures.map(f => f.id), ['extended:1']);

  // Inline tokenizer turns Fig. 1A, [1], and glued superscript 1–2 into distinct interactive tokens
  const toks = tokenizeParagraph(article.sections[0].blocks[0].text, guide);
  const sup = toks.find(t => t.type === 'cite' && t.sup);
  assert.ok(sup, 'glued superscript citation tokenized');
  assert.equal(sup.text, '1–2');
  assert.deepEqual(sup.refIds, ['ref:1', 'ref:2']);
  const figTok = toks.find(t => t.type === 'fig');
  assert.ok(figTok && figTok.id === 'main:1');
  const br = toks.find(t => t.type === 'cite' && !t.sup);
  assert.ok(br && br.text === '[1]' && br.refIds[0] === 'ref:1');

  // Empty/scanned PDF returns hasBody: false so the app auto-falls back to original PDF mode
  const scanned = buildArticle(new Map([[1, ''], [2, '   ']]), {title: 'Scanned PDF'});
  assert.equal(scanned.hasBody, false);

  // Broken ToUnicode CMap / garbled font PDF automatically falls back to PDF mode (hasBody: false)
  const garbledPages = new Map([
    [1, Array.from({length: 10}, () => '3,"4%.\'(+(!#7( D%#%)$( 2\'*#,%1\'#"9( ")+( .$&-#$-&"9( .$-+\'%.( *)(').join('\n\n')]
  ]);
  const garbled = buildArticle(garbledPages, {title: 'Garbled bioRxiv'});
  assert.equal(garbled.hasBody, false, 'corrupt font layer triggers PDF fallback');
});

test('orderPageItems splits short 2-column headings from opposite right-column prose', () => {
  const item = (str, x, y, w, h = 10) => ({str, transform: [h, 0, 0, h, x, y], width: w, height: h});
  const items = [
    item('INTRODUCTION', 50, 700, 82, 11), item('(Rousset et al., 2022) revealed many', 315, 700, 210, 10),
    item('Left col sentence one starts here', 50, 684, 215, 10), item('right col sentence two continues here', 315, 684, 210, 10),
    item('Left col sentence two goes here', 50, 670, 215, 10), item('right col sentence three goes here', 315, 670, 210, 10),
    item('Left col sentence three goes here', 50, 656, 215, 10), item('right col sentence four goes here', 315, 656, 210, 10),
    item('Left col finishes cleanly here.', 50, 642, 215, 10), item('right col finishes cleanly here.', 315, 642, 210, 10)
  ];
  const text = orderPageItems(items, 600);
  assert.ok(!text.includes('INTRODUCTION (Rousset'), 'short left heading must not fuse with right column');
  assert.ok(text.indexOf('INTRODUCTION') < text.indexOf('Left col finishes cleanly here.'));
  assert.ok(text.indexOf('Left col finishes cleanly here.') < text.indexOf('(Rousset et al., 2022)'));
});

test('extractPaperGuide captures long (>700-char) Nature captions, ignores mid-sentence Fig mentions, and parses Science REFERENCES AND NOTES', () => {
  const longBody = 'a '.repeat(420) + 'Source data are provided as a Source Data file.';
  const pages = new Map([
    [1, `Fig. 1 | Defensome analysis across habitats. ${longBody}\n\nAs shown in Supplementary Fig. 10. Significance was tested by Mann-Whitney.`],
    [2, 'REFERENCES AND NOTES\n1. A. Author, Science 370, 12 (2021).\n2. B. Writer, Nature 600, 44 (2022).']
  ]);
  const guide = extractPaperGuide(pages);
  assert.deepEqual(guide.figures.map(f => f.id), ['main:1'], 'long Fig. 1 captured without phantom Supplementary Fig. 10');
  assert.equal(guide.references.length, 2, 'REFERENCES AND NOTES parsed');
  assert.equal(shortFigLabel({group: 'main', code: '1', number: 1}), 'Fig. 1');
  assert.equal(shortFigLabel({group: 'extended', code: '2', number: 2}), 'Ext. 2');
  assert.equal(shortFigLabel({group: 'supp', code: 'S3', number: 3}), 'Fig. S3');
  assert.equal(shortFigLabel({group: 'table', id: 'table:1', code: '1', number: 1}), 'Table 1');
});

test('extractAffiliationsFromText and parseOpenAlexAffiliations extract clean team affiliations & flags', () => {
  const page1 = `bioRxiv preprint doi: https://doi.org/10.64898/2026.09.23.753747; not certified by peer review.
Dual ATPase-activated DNA hemimethylation
Steven J. Shaw1,2, Tim R. Blower2,3, Mark D. Szczelkun1,2
AƯiliations
1DNA-Protein Interactions Unit, School of Biochemistry, University of Bristol, Bristol, UK.
2Department of Biosciences, Durham University, Durham, UK.
3New England Biolabs, Ipswich, MA, USA.
#These authors contributed equally
Abstract
Bacterial defence systems are diverse.\fPage 2 body.`;
  const fromPdf = extractAffiliationsFromText(page1);
  assert.equal(fromPdf.length, 3);
  assert.match(fromPdf[0].n, /University of Bristol/);
  assert.equal(fromPdf[0].c, 'GB');
  assert.equal(fromPdf[2].c, 'US');

  // BioRxiv page 1 with sequential margin line numbers (both leading and mid-line wrapped)
  const numberedPage1 = `1
1 Dual ATPase-activated DNA hemimethylation and cleavage by
2 the MANTIS defence system
3
4 Steven J. Shaw1,2,#, Sam C. Went2,3,#, 5 Mark D. Szczelkun1,2,*
8
9
10 AƯiliations
11 1DNA-Protein Interactions Unit, School of Biochemistry and Biomedical Sciences, Faculty of 12 Health and Life Sciences, University of Bristol, Bristol, UK.
13 2Multi-Defence Consortium, https://sites.exeter.ac.uk/multidefence/, Environment and 14 Sustainability Institute & Centre for Ecology and Conservation, Faculty of Environment, Science 15 and Economy, University of Exeter, Penryn, UK
16 3Department of Biosciences, Durham University, Stockton Road, Durham, UK.
17 4New England Biolabs, 240 County Road, Ipswich, MA, USA.
18
19 #These authors contributed equally
20 *Communicating authors`;
  const cleanAffs = extractAffiliationsFromText(numberedPage1);
  assert.equal(cleanAffs.length, 4);
  assert.equal(cleanAffs[0].n, 'DNA-Protein Interactions Unit, School of Biochemistry and Biomedical Sciences, Faculty of Health and Life Sciences, University of Bristol, Bristol, UK');
  assert.equal(cleanAffs[0].c, 'GB');
  assert.ok(!/\b1[1-7]\b/.test(cleanAffs.map(a => a.n).join(' ')), 'margin line numbers stripped from every affiliation');
  assert.equal(cleanAffs[3].n, 'New England Biolabs, 240 County Road, Ipswich, MA, USA');
  assert.equal(cleanAffs[3].c, 'US');

  const fromOA = parseOpenAlexAffiliations({
    authorships: [
      {is_corresponding: false, author: {display_name: 'Sam Went'}, institutions: [{display_name: 'Durham University', country_code: 'GB'}]},
      {is_corresponding: true, author: {display_name: 'Mark Szczelkun'}, institutions: [{display_name: 'University of Bristol', country_code: 'GB'}]}
    ]
  });
  assert.deepEqual(fromOA, [
    {n: 'University of Bristol', c: 'GB', l: 1, who: ['Szczelkun']},
    {n: 'Durham University', c: 'GB', who: ['Went']}
  ]);
});

test('majorSectionsOf extracts IMRaD landmark quick-jump buttons in reading order and falls back to custom headings', () => {
  assert.equal(classifyMajorSection('Materials and Methods').kind, 'methods');
  assert.equal(classifyMajorSection('2. Results and Discussion').kind, 'results-disc');
  const article = {
    abstract: 'A concise abstract.',
    sections: [
      {id: 'art-sec-0', heading: 'Introduction', level: 1, page: 1, blocks: [{text: 'x'}]},
      {id: 'art-sec-1', heading: 'Results', level: 1, page: 3, blocks: [{text: 'x'}]},
      {id: 'art-sec-2', heading: 'MANTIS cleaves DNA', level: 2, page: 4, blocks: [{text: 'x'}]},
      {id: 'art-sec-3', heading: 'Discussion', level: 1, page: 10, blocks: [{text: 'x'}]},
      {id: 'art-sec-4', heading: 'Methods', level: 1, page: 14, blocks: [{text: 'x'}]}
    ]
  };
  const guide = {references: [{id: 'ref:1', page: 12}], outline: []};
  const majors = majorSectionsOf(article, guide);
  assert.deepEqual(majors.map(m => [m.kind, m.targetId || m.page]), [
    ['abstract', 'art-abs'],
    ['intro', 'art-sec-0'],
    ['results', 'art-sec-1'],
    ['discussion', 'art-sec-3'],
    ['methods', 'art-sec-4'],
    ['refs', 12]
  ]);

  // Review paper without IMRaD headings falls back to top-level custom headings
  const review = {
    abstract: '',
    sections: [
      {id: 'art-sec-0', heading: 'Phage defence ecology', level: 1, page: 1, blocks: [{text: 'x'}]},
      {id: 'art-sec-1', heading: 'Molecular mechanisms', level: 1, page: 5, blocks: [{text: 'x'}]}
    ]
  };
  assert.deepEqual(majorSectionsOf(review, {references: [], outline: []}).map(m => m.kind), ['custom', 'custom']);
});

test('repairLigatures & normalizeRun fix corrupt Aptos/Calibri/PUA/Type1 ligatures (ff, fi, fl, ti, tt, ft) without harming real names', () => {
  // Aptos GID 431/433/434 (ff/fi/fl) & Calibri GID 415/425/332 (ti/tt/ft) as emitted in Word/bioRxiv PDFs
  assert.equal(
    repairLigatures('AƯiliations: eƯector scaƯold suƯicient diƯering oƯ-target OƯ-target eƯiciently'),
    'Affiliations: effector scaffold sufficient differing off-target Off-target efficiently'
  );
  assert.equal(
    repairLigatures('SystemaƟc anƟviral acƟvity, aƩachment at aƩTn7, soŌware & SoŌware, Ʊgure Ʋow'),
    'Systematic antiviral activity, attachment at attTn7, software & Software, figure flow'
  );
  // Publisher PUA & legacy Type1/MacRoman ligatures + C1 control ff
  assert.equal(
    repairLigatures('speci\uE103c re\uE104ect o\uE09den le\uE201overs modiÆcation ShefÆeld inØuence e\u009Biciency'),
    'specific reflect often leftovers modification Sheffield influence efficiency'
  );
  // Real Vietnamese/Japanese/Nordic names and uppercase restriction motifs stay intact
  assert.equal(
    repairLigatures('LƯƠNG TRƯƠNG Ưng Ōsaka Ōta Østergaard Sørensen Æther GACGTØC'),
    'LƯƠNG TRƯƠNG Ưng Ōsaka Ōta Østergaard Sørensen Æther GACGTØC'
  );
  // Offset mapping stays exact when a corrupt ligature expands from 1 char to 2
  const raw = 'Shown in Ʊg. 1b with eƯector';
  const norm = normalizeRun(raw);
  assert.equal(norm.text, 'Shown in fig. 1b with effector');
  const hits = mentionSpans(norm.text);
  assert.equal(raw.slice(rawOffset(norm.map, hits[0].start), rawOffset(norm.map, hits[0].end)), 'Ʊg. 1b');
});

test('cleanPaperTitle strips sequential margin line numbers without harming real scientific numbers, and confirmRemoteMetadata validates Crossref/OpenAlex hits', () => {
  // Real bioRxiv line-number leaks
  assert.equal(
    cleanPaperTitle('1 Dual ATPase-activated DNA hemimethylation and cleavage by 2 the MANTIS defence system'),
    'Dual ATPase-activated DNA hemimethylation and cleavage by the MANTIS defence system'
  );
  assert.equal(
    cleanPaperTitle('1 Supporting Information 2 Cysteine-mediated cyclic metabolism drives the 3 microbial degradation'),
    'Supporting Information Cysteine-mediated cyclic metabolism drives the microbial degradation'
  );
  assert.equal(titleLooksPolluted('1 Dual ATPase-activated DNA hemimethylation and cleavage by 2 the MANTIS defence system'), true);

  // Real scientific numbers in titles MUST stay untouched
  for (const good of [
    'Phosphorothioate DNA modification by BREX Type 4 systems in the human gut microbiome',
    'Evolutionary classification of CRISPR–Cas systems: a burst of class 2 and derived variants',
    'Chemotaxis towards autoinducer 2 mediates autoaggregation in Escherichia coli',
    'Continuous evolution of user-defined genes at 1 million times the genomic mutation rate',
    'Characterization of two novel plasmids from Geobacillus sp. 610 and 1121 strains',
    'Calcium binding to thermitase at 0, 5, and 100 mM calcium',
    '1-Butanol and isobutanol production in bacteria',
    '1000 Genomes Project phase 2 analysis'
  ]) {
    assert.equal(cleanPaperTitle(good), good, `untouched: ${good}`);
    assert.equal(titleLooksPolluted(good), false, `not polluted: ${good}`);
  }

  // DOI normalization & page-1 extraction
  assert.equal(normalizeDoi('https://doi.org/10.64898/2026.09.23.753747.'), '10.64898/2026.09.23.753747');
  assert.equal(
    extractDoiFromText('bioRxiv preprint doi: https://doi.org/10.64898/2026.09.23.753747; posted Sept 24.\fPage 2 doi:10.1038/other'),
    '10.64898/2026.09.23.753747'
  );

  // Strict cross-confirmation accepts true match & rejects wrong paper/author
  const ok = confirmRemoteMetadata({
    localTitle: '1 Dual ATPase-activated DNA hemimethylation and cleavage by 2 the MANTIS defence system',
    authors: [{lastName: 'Shaw', firstName: 'Steven J'}],
    doi: ''
  }, {
    title: 'Dual ATPase-activated DNA hemimethylation and cleavage by the MANTIS defence system',
    doi: '10.64898/2026.09.23.753747',
    authors: [{family: 'Shaw', given: 'Steven J.'}]
  }, {fromExactDoi: false});
  assert.equal(ok.confirmed, true);
  assert.equal(ok.doi, '10.64898/2026.09.23.753747');
  assert.equal(ok.title, 'Dual ATPase-activated DNA hemimethylation and cleavage by the MANTIS defence system');

  const wrongAuthor = confirmRemoteMetadata({
    localTitle: 'Dual ATPase-activated DNA hemimethylation and cleavage by the MANTIS defence system',
    authors: [{lastName: 'Shaw'}],
    doi: ''
  }, {
    title: 'Dual ATPase-activated DNA hemimethylation and cleavage by the MANTIS defence system',
    doi: '10.9999/wrong',
    authors: [{family: 'CompletelyDifferent'}]
  }, {fromExactDoi: false});
  assert.equal(wrongAuthor.confirmed, false, 'mismatched author rejects search candidate');

  const wrongTitle = confirmRemoteMetadata({
    localTitle: 'Dual ATPase-activated DNA hemimethylation and cleavage by the MANTIS defence system',
    authors: [{lastName: 'Shaw'}],
    doi: '10.64898/2026.09.23.753747'
  }, {
    title: 'Completely unrelated crystal structure of a plant kinase',
    doi: '10.64898/2026.09.23.753747',
    authors: [{family: 'Shaw'}]
  }, {fromExactDoi: true});
  assert.equal(wrongTitle.confirmed, false, 'unrelated title rejected even under exact DOI');
});

test('buildArticle keeps parent level-1 headings, splits Nature Results, promotes lead abstract, rescues bio-unit control glyphs, and filters noisy affiliations/headings', () => {
  // Bio-unit control glyphs & stray control bytes
  assert.equal(repairLigatures('Add 25 \u0004l and 50 \u0004g to \u0003-sheet \u001D\u001E'), 'Add 25 μl and 50 μg to β-sheet ');

  // Parent level-1 heading ("RESULTS") immediately followed by level-2 subheading, plus Nature "Results\nFirst line..." & lead abstract
  const naturePages = new Map([
    [1, [
      'Bacteria deploy diverse antiviral defence systems to protect hosts against bacteriophage predation across natural microbial communities. Here we systematically profile defence architectures across thousands of genomes and uncover unexpected modularity.',
      'Results\nDiscovery of the Ssp PT modification system across marine vibrios reveals coordinated DNA sensing and cleavage.',
      'Dnd Abi2Nhi PrrC BstA RMGao Cas KiwaAbi2 DndNhiAbiHPrrC Pif DRT Dsr Lit OldAditi',
      'METHODS',
      'Biochemical cleavage assays in purified buffers',
      'Purified MtsD was incubated in 25 \u0004l reactions containing 50 \u0004g substrate and a central \u0003-sheet domain.'
    ].join('\n\n')]
  ]);
  const guide = extractPaperGuide(naturePages);
  const art = buildArticle(naturePages, {title: 'Test Nature Paper', guide});
  assert.match(art.abstract, /Bacteria deploy diverse antiviral/, 'untitled page-1 Nature summary promoted to abstract');
  const heads = art.sections.map(s => [s.level, s.heading]);
  assert.deepEqual(heads, [
    [1, 'Results'],
    [1, 'METHODS'],
    [2, 'Biochemical cleavage assays in purified buffers']
  ], 'parent METHODS preserved before level-2 child, Nature Results split cleanly, and gene-list diagram row rejected as subheading');
  const majors = majorSectionsOf(art, guide);
  assert.ok(majors.find(m => m.kind === 'results')?.targetId, 'Results quick-jump has direct DOM targetId');
  assert.ok(majors.find(m => m.kind === 'methods')?.targetId, 'Methods quick-jump has direct DOM targetId');
  assert.match(art.sections[2].blocks[0].text, /25 μl reactions containing 50 μg substrate and a central β-sheet/);

  // Hardened affiliation extractor: rejects prose/masthead/copyright/download stamps & splits fused lines
  const noisyPage1 = [
    'nature microbiology Article',
    'Downloaded from academic.oup.com/nar/article/51/7/3288/ by user',
    '© 2020 Shulami et al. Published under exclusive license by The American Society for Biochemistry',
    'Check for updates Conventional genome engineering with broad range of TAM sequences including CRISPR.',
    '1Seattle Biomedical Research Institute, 307 Westlake Avenue North, Seattle, WA 98109, USA 2 School of Medicine, University of Washington, Seattle, WA, USA',
    '3College of Life Sciences, Longdong University, Qingyang 745000, P.R. China 4Gansu Key Laboratory of Crop Science, Lanzhou, China',
    '5Manchester Institute of Biotechnology, University of Manchester, Manchester, UK 2 @Twitter'
  ].join('\n');
  const affs = extractAffiliationsFromText(noisyPage1);
  assert.equal(affs.length, 5, 'extracted all 5 real institutions after splitting fused lines and rejecting boilerplate');
  assert.match(affs[0].n, /^Seattle Biomedical Research Institute.*USA$/);
  assert.match(affs[1].n, /^School of Medicine, University of Washington/);
  assert.match(affs[2].n, /^College of Life Sciences, Longdong University.*China$/);
  assert.match(affs[3].n, /^Gansu Key Laboratory of Crop Science/);
  assert.equal(affs[4].n, 'Manchester Institute of Biotechnology, University of Manchester, Manchester, UK');
});

test('space-separated captions, letter-spaced Science & heading-less PNAS refs, initials-first authors, spacing accents, PUA dashes/small-caps, and stricter affiliations', () => {
  // Spacing diacritics, PUA em-dash/hyphen, Adobe small-caps (spares currency €50)
  assert.equal(
    repairLigatures('Tu€bingen T€ubingen Fo€rster Lu¨bbe Montre´al Sz´eliov products\uE0D5albeit S\uF6BAADENOSYL \uF764-ribulose \uF76C-arabinose costs €50'),
    'Tübingen Tübingen Förster Lübbe Montréal Széliov products—albeit S-ADENOSYL D-ribulose L-arabinose costs €50'
  );

  // ASM/Springer/RSC bold space-separated captions accepted; mid-sentence prose mentions rejected
  const cap1 = parseCaptionText('FIG 1 Genetic organization of the SspFGH defense system', 4);
  const cap2 = parseCaptionText('TABLE 1 Effects of PT-based SspFGH system on phage infectivity', 6);
  const cap3 = parseCaptionText('Figure 1 pDNA concentration (A) and Acetate concentration (B)', 2);
  assert.equal(cap1?.id, 'main:1');
  assert.equal(cap2?.id, 'table:1');
  assert.equal(cap3?.id, 'main:1');
  assert.equal(parseCaptionText('Figure 2C shows that the mutant is inactive.', 5), null);
  assert.equal(parseCaptionText('Table 4 and Supplementary Data 2) confirmed it.', 6), null);
  assert.equal(parseCaptionText('FIG 1 Legend (Continued)', 5), null);

  // Letter-spaced Science REFERENCES AND NOTES + initials-first authors
  const sciGuide = extractPaperGuide(new Map([
    [1, 'Abstract\nWe tracked phage evolution across islands.'],
    [5, 'RE FE RENCES AND N OT ES\n1. K. E. Wommack, R. R. Colwell, Microbiol. Mol. Biol. Rev. 64, 69–114 (2000).\n2. M. Delbrück, J. Gen. Physiol. 23, 643–660 (1940).']
  ]));
  assert.equal(sciGuide.references.length, 2);
  assert.equal(sciGuide.references[0].firstAuthor, 'Wommack');
  assert.equal(sciGuide.references[1].firstAuthor, 'Delbrück');

  // Heading-less PNAS numbered bibliography fallback
  const pnasGuide = extractPaperGuide(new Map([
    [1, 'Introduction\nDNA phosphorothioation occurs across diverse bacteria.'],
    [5, 'buffer B over 30 min.\n1. Eckstein F, Gish G (1989) Phosphorothioates in molecular biology. Trends Biochem Sci 14:97–100.\n2. Wang L, et al. (2007) Phosphorothioation of DNA by dnd genes. Nat Chem Biol 3:709–710.\n3. Zhou X, et al. (2005) A novel DNA modification. Mol Microbiol 57:1428–1438.']
  ]));
  assert.equal(pnasGuide.references.length, 3);
  assert.equal(pnasGuide.references[0].firstAuthor, 'Eckstein');

  // Affiliations reject Downloaded at, Edited/Reviewed by, Communicated by, and trim trailing footnotes/prose spillover
  const hardAffs = extractAffiliationsFromText([
    'Downloaded at YONSEI UNIVERSITY on January 15, 2021',
    'Edited by: Trevor Carlos Charles, University of Waterloo, Canada Reviewed by: Dave Ow',
    'Communicated by James C. Wang, Harvard University, Cambridge, MA, July 29, 1997',
    '1Biotechnology Center, Dresden University of Technology, 01062 Dresden, Germany and 2DNA-Protein Interactions Unit, University of Bristol, UK. †These authors contributed equally',
    '3Sarafan ChEM-H, Stanford University, Stanford, CA, USA. *Corresponding author. Tel. (650) 555-0100',
    '4School of Medicine, Tokyo Medical University. Using different strains of T5-like phages we tested resistance.'
  ].join('\n'));
  assert.equal(hardAffs.length, 4);
  assert.equal(hardAffs[0].n, 'Biotechnology Center, Dresden University of Technology, 01062 Dresden, Germany');
  assert.equal(hardAffs[1].n, 'DNA-Protein Interactions Unit, University of Bristol, UK');
  assert.equal(hardAffs[2].n, 'Sarafan ChEM-H, Stanford University, Stanford, CA, USA');
  assert.equal(hardAffs[3].n, 'School of Medicine, Tokyo Medical University');
});

test('parseCaptionRuns and cleanRecoveredCaption match desktop zero-false-positive legend bolding and bioRxiv sanitization', () => {
  const check = (txt, wantTitle, wantPanels, opts) => {
    const runs = parseCaptionRuns(txt, opts);
    assert.equal(runs.map(r => r.text).join(''), txt);
    assert.equal((runs.find(r => r.kind === 'title') || {}).text || null, wantTitle);
    assert.deepEqual(runs.filter(r => r.kind === 'panel').map(r => r.text), wantPanels);
  };
  check('Figure 2 | The number and orientation of MANTIS recognition sites influence restriction efficiency. (A) Schematic. (B) Counts.',
    'Figure 2 | The number and orientation of MANTIS recognition sites influence restriction efficiency.', ['(A)', '(B)']);
  check('Fig. 4 | Lung pathology. a, H&E staining. b, T and B cell counts. c, Titres.',
    'Fig. 4 | Lung pathology.', ['a,', 'b,', 'c,']);
  check('Fig. 1 | Cell atlas. a Schematic of workflow. b UMAP of cells. Scale bar, 10 µm.',
    'Fig. 1 | Cell atlas.', ['a', 'b']);
  check('Fig. 2. Cryo-EM maps. (A) Density. (B to D) Close-ups. (E) Curves.',
    'Fig. 2. Cryo-EM maps.', ['(A)', '(B to D)', '(E)']);
  check('Figure 2. (a) XRD patterns, (b) Raman spectra, and (c) SEM images.',
    'Figure 2.', ['(a)', '(b)', '(c)']);
  check('그림 2. 실험 개요 (가) 세포 배양 모식도. (나) 정량 분석.',
    '그림 2. 실험 개요', ['(가)', '(나)']);
  // Anti-false-positive checks
  check('Figure 4. Comparison. A. thaliana and B. subtilis with Vitamin A, Lipid A, poly(A), (a)biotic, a = 0.05, see e.g. (A) and (B) in Fig. 1a, b. A, C, G, T denote nucleotides.',
    'Figure 4. Comparison.', []);
  check('Figure 2 shows that uptake was saturable. We then tested transport.', null, []);
  check('We had three aims: (a) to test uptake; (b) to map sites; (c) to model flux.', null, []);
  check('Figure 3. SDS-PAGE. Lanes: A, marker; B, lysate; C, eluate.', 'Figure 3. SDS-PAGE.', []);
  // BioRxiv cleanup + continuation
  const raw = 'Figure 2 | Sites in fl uence 1370 e \u01AF iciency. (A) Schematic, showing . CC-BY 4.0 International license perpetuity. It is made available under a preprint (which was not certified by peer review) is the author/funder, who has granted bioRxiv a license to display the preprint in The copyright holder for this this version posted September 24, 2026. ; https://';
  assert.equal(cleanRecoveredCaption(raw), 'Figure 2 | Sites influence efficiency. (A) Schematic, showing');
  const p1 = 'Figure 2 | Sites influence efficiency. (A) Schematic, showing';
  const p2 = 'restriction across strains. (B) Quantification.\n\nFigure 3 | Next.';
  assert.equal(continueCaption(p1, new Map([[1, p1], [2, p2]]), 1),
    'Figure 2 | Sites influence efficiency. (A) Schematic, showing restriction across strains. (B) Quantification.');
});

test('phone: equation outline lines are dropped and margin line numbers are found like on the desktop', async () => {
  const {cleanOutlineHeading, findLineNumberBoxes, extractPaperGuide} = await import('../figures.js');
  assert.equal(cleanOutlineHeading('Phage strength = 1 \u2212 Eqn 2 mean AUC\u25CC\u0302\uF8BD'), '');
  assert.equal(cleanOutlineHeading('Plasmid transformation assay'), 'Plasmid transformation assay');
  const guide = extractPaperGuide(new Map([[1, 'Methods\nWe assayed.']]), {bookmarks: [
    {title: 'Liquid media infection assays', page: 1}, {title: 'Resistance = Eqn 1 AUC\u25CC\u0302\uF8BD', page: 1}
  ]});
  assert.ok(!guide.outline.some(o => /=/.test(o.heading)), 'no equation in the outline');
  const it = (str, x, y, w = 14, fs = 8) => ({str, width: w, height: fs, transform: [fs, 0, 0, fs, x, y]});
  const items = [];
  for (let i = 0; i < 10; i++) items.push(it(String(100 + i), 36, 700 - i * 20), it('Body line', 90, 700 - i * 20, 400, 10));
  assert.equal(findLineNumberBoxes(items, [0, 0, 612, 792]).length, 10);
  // Page 1 with affiliation superscripts inside the 16% left margin still detects all 30 margin line numbers.
  const p1 = [];
  for (let i = 1; i <= 30; i++) { const s = String(i), w = s.length === 1 ? 6 : 12; p1.push(it(s, 54 - w, 755 - (i - 1) * 22, w, 11)); }
  p1.push(it('1', 81.5, 517, 3.6, 6.5), it('4', 83.3, 406, 3.6, 6.5));
  assert.equal(findLineNumberBoxes(p1, [0, 0, 595.22, 842]).length, 30);
});

/* A first page as the app lays it out: made-up names, addresses and moss. A raised number stands at the end of the word before it. */
const MOSS = 'A made-up study of moss on stone';
const TEXT = 'Mosses hold water for many weeks4. Their leaves close at noon5–7 and open again.\nRoots are missing in every species (Bryum)8,9. Nobody has counted those of Norland10,\nand they are eaten by nobody we know of.';
const mossPaper = first => new Map([[1, `${MOSS}\n\n${first}`], [2, 'Introduction\n\nStone walls are old and mosses cover their stones11. Others have shown it in Westtown12,13.'],
  [3, `References\n${Array.from({length: 14}, (_, i) => `${i + 1}. Writer${'ABCDEFGHIJKLMN'[i]}, A. et al. Made-up reference on moss. J. Moss ${10 + i}, ${100 + i}-${120 + i} (20${10 + i}).`).join('\n')}`]]);
/* What the reader is told of it: how often each reference is cited, and the numbers that can be pressed in the paragraphs of the first page. */
const citedIn = pages => {
  const guide = extractPaperGuide(pages), article = buildArticle(pages, {title: MOSS, guide});
  const paragraphs = [{text: article.abstract, page: 1}, ...article.sections.flatMap(s => s.blocks)].filter(b => b.page === 1);
  return {times: guide.references.map(r => r.citeCount).join(' '), pressed: paragraphs.flatMap(b => tokenizeParagraph(b.text, guide, b.page)).filter(t => t.type === 'cite').map(t => t.text).join(' ')};
};

test('the numbers of the authors and of their addresses are no citations, and those of the text on the same page are', () => {
  const places = '1Institute of Moss, Northtown, Norland. 2School of Ferns, Southtown, Sudland.\n3Fern College, Westtown.';
  const all = '0 0 0 1 1 1 1 1 1 1 1 1 1 0', pressed = '4 5–7 8,9 10';
  for (const names of ['Mira Fenwick1,2, Otto Brandel2 & Ines Calloway3', 'Mira Fenwick1 and Otto Brandel2,3', 'Mira Fenwick1', 'M. Fenwick1, O. T. Brandel2,3 and I. Calloway3, on behalf of the Moss Society1',
    'Jan van der Berg1 and Ana de la Cruz2,3', 'Gu-rong Bax1, To-ping Tal2,3,\nOttoline van Bergenfeld1, Mi-young Lim2 & Ina della Fonte1,3', 'Li Wu1, Xi Chen2 and Yu Ma3']) {
    for (const [how, first] of [['apart', `${names}\n\n${places}\n\n${TEXT}`], ['the addresses under the text', `${names}\n\n${TEXT}\n\n${places}`], ['in one with the text', `${names}\n${TEXT}`]]) {
      const {times, pressed: can} = citedIn(mossPaper(first));
      assert.deepEqual([times, can], [all, pressed], `${names} — ${how}`);
    }
  }
});

test('a number behind a word of prose is a citation though the page was read in another order, and one behind a name is not', () => {
  const nothing = proseOfPage('');
  for (const [before, is] of [['the old walls hold moss', true], ['(as others found)', true], ['이끼는 자란다.', true], ['Otto Brandel', false], ['Mi-young', false], ['홍이끼', false], ['the walls of Norland', false], ['', false]]) assert.equal(inSentence(nothing, before), is, before);
  assert.equal(inSentence(nothing, 'the old walls hold moss', {apart: true}), false, 'and with a gap before it nobody can say');
});

test('a text of many capitals, one that names its authors and one that goes on overleaf keep their citations on the first page', () => {
  const on = first => { const {times, pressed} = citedIn(mossPaper(first)); return [times.split(' ').slice(0, 10).join(' '), pressed]; };
  assert.deepEqual(on(`Mira Fenwick1 & Otto Brandel2\n\nDie Moose halten das Wasser viele Wochen in ihren Blättern4 und wachsen auf altem Stein5.`), ['0 0 0 1 1 0 0 0 0 0', '4 5']);
  assert.deepEqual(on(`Mira Fenwick1 & Otto Brandel2\n\nMoss was counted by the World Council of Ferns, the Northern Office for Research on Moss\n(NORM) and by Fenwick and Brandel4,5. We follow them here and count what is left of it.`), ['0 0 0 1 1 0 0 0 0 0', '4,5']);
  // A line of nearly nothing but capitals that goes on in small letters, one that ends in a word of the text, and the first words of a paragraph.
  assert.deepEqual(on(`Mira Fenwick1 & Otto Brandel2\n\nThe Stone Garden3 is old. It was the World Council of Ferns4 and the Northern Moss Office of Norland\nwhich counted the moss on every stone there, and nobody has done it since.\nMoss House, Stone Yard, Fern Hall, Old Mill and Reed Barn hold mosses5.\nNobody has seen them there in the last hundred years, and nobody will.`), ['0 0 1 1 1 0 0 0 0 0', '3 4 5']);
  const pages = mossPaper(`Mira Fenwick1 & Otto Brandel2\n\n${TEXT}\n\nThe oldest of the walls in the north were built when the stones of the`);
  pages.set(2, `old mill were given away by the Stone Garden11,12 to all who asked for them.`);
  assert.equal(citedIn(pages).pressed, '4 5–7 8,9 10 11,12');
});

test('where a reader is, in the words: found again however the text is broken, and the nearer of two that are alike', () => {
  const one = 'The cells that carried the operon outlived every phage they were given in the assay.', two = 'Nobody could say what let them go on growing while the others were lost within the hour.';
  const three = 'Under a warm light the colonies stayed small, and the older plates kept none of them at all.';
  const near = (found, i, share) => { assert.equal(found.at, i); assert.ok(Math.abs(found.share - share) < 0.02, `${found.share} for ${share}`); };
  const both = `${one} ${two}`, half = placeWords(both, 0.75);
  assert.deepEqual([half.words.length, /^[a-z]+$/.test(half.words)], [60, true]);
  // The same paragraph, to the letter; and the same words in paragraphs of their own, where three quarters of the two is the middle of the second.
  near(findPlace([{text: three, page: 1}, {text: both, page: 2}], {...half, page: 2}), 1, 0.75);
  near(findPlace([{text: one, page: 2}, {text: two, page: 2}, {text: three, page: 2}], {...half, page: 2}), 1, 0.507);
  // Citations, ligatures and hyphens are the one's and not the other's.
  near(findPlace([{text: both.replace('growing', 'growing3,4').replace('while', 'while [12]').replace('others', 'oth-\ners').replace('lost', 'lost5'), page: 2}], {...half, page: 2}), 0, 0.75);
  const fine = placeWords('The \uFB01rst of the \uFB02asks was e\uFB03cient and the second of them was not, as it was seen later on.', 0);
  near(findPlace([{text: 'The first of the flasks was effi- cient and the second of them was not, as it was seen later on.', page: 1}], fine), 0, 0);
  // From one paragraph into the next, when there is not enough of it left, and from before it at the very end.
  const next = [two, three], end = placeWords(one, 0.95, () => next.shift());
  assert.ok(end.words.includes('nobodycouldsay') && end.words.length === 60, end.words);
  near(findPlace([{text: one, page: 1}, {text: two, page: 1}], end), 0, 0.95);
  const last = placeWords(two, 0.9);
  assert.deepEqual([last.words.length, last.past > 40], [60, true]);
  near(findPlace([{text: one, page: 1}, {text: two, page: 1}], last), 1, 0.9);
  // A legend in between in this one: half of the words will do, but not far away, where half of them are somebody else's.
  const across = placeWords(one, 0.4, () => two), legend = {text: 'Figure 2. The plates of that week.', page: 3};
  near(findPlace([{text: three, page: 3}, {text: one, page: 3}, legend, {text: two, page: 3}], {...across, page: 3}), 1, 0.4);
  // By the second half of them as well, and then no further off than that legend is long.
  assert.equal(findPlace([{text: three, page: 3}, {text: one, page: 3}, legend, {text: two, page: 3}], {...placeWords(one, 0.7, () => two), page: 3}).at, 2);
  assert.equal(findPlace([{text: one, page: 9}, legend, {text: two, page: 9}], {...across, page: 3}), null);
  assert.equal(findPlace([{text: one, page: 9}, {text: two, page: 9}], {...across, page: 3}).at, 0, 'all of them are the place wherever that is now');
  // Twice in the paper: the one nearest the page it was on.
  const twice = [{text: one, page: 2}, {text: three, page: 5}, {text: one, page: 8}], start = placeWords(one, 0, () => '');
  assert.deepEqual([3, 7].map(page => findPlace(twice, {...start, page}).at), [0, 2]);
  // Not there, nothing there, nothing asked.
  for (const [texts, place] of [[[{text: three, page: 1}], half], [[], half], [[{text: one, page: 1}], {}], [[{text: one, page: 1}], {page: 4, pct: 0.4}]]) assert.equal(findPlace(texts, place), null);
  // A paper that is not in Latin letters, and one of a few words.
  const ours = '균주를 하룻밤 길러 이튿날 아침에 같은 양을 접종하고 네 시간 뒤에 세었다. 그 값은 지난번과 다르지 않았고, 다른 배지에서도 마찬가지였으며, 파지를 넣은 쪽만 늦게 자랐다.';
  near(findPlace([{text: ours, page: 1}], placeWords(ours, 0.3)), 0, 0.3);
  near(findPlace([{text: 'A note.', page: 1}], placeWords('A note.', 0.5)), 0, 0.5);
});

test('short first-page sentences with many capitals keep their citations below the author list', () => {
  for (const [text, links] of [
    ['Defence systems include CRISPR–Cas1,2, CBASS3, Thoeris4, Gabija5 and Retron Eco1.', '1,2 3 4 5'],
    ['Die Moose der Mauern halten Wasser4. Das zeigte der Botaniker Brandel5 in seinem Buch über Steine6.', '4 5 6'],
    ['Retrons are found in\n\nEscherichia coli1 and\n\nSalmonella Typhimurium2.\n\nThey encode an RT3\n\nThe Septu System4 of Escherichia Coli5', '2 4'],
    ["Editor's Summary\nDoron, Gao, Millman, Tesson and Rousset4 found Zorya, Thoeris, Druantia, Gabija and Septu5.", '4 5']
  ]) {
    assert.equal(citedIn(mossPaper('Mira Fenwick1 & Otto Brandel2\n\n' + text)).pressed, links, text);
  }
});
