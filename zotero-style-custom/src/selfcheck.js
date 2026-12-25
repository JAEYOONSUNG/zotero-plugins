/* A self-check that runs inside the real Zotero.

   The plugin's behaviour is covered by 486 Node tests, but those run against
   linkedom and a fixture. The bugs that actually shipped were the ones only the
   real runtime could show: innerHTML missing on createElementNS SVG elements,
   <button> not growing around wrapped content, a manifest byte that made the
   whole .xpi vanish. This exercises each feature against the user's own library
   and writes a report, so "it works" is something read back rather than assumed.

   It is read-only by default. The one write it performs is a no-op: a rating is
   written back at the value it already had, which drives the whole transaction
   without changing what the user sees. */
(function (root) {
  'use strict';

  const ok = (name, detail) => ({name, pass: true, detail: detail ?? ''});
  const bad = (name, detail) => ({name, pass: false, detail: String(detail)});

  async function attempt(name, fn) {
    try {
      const detail = await fn();
      return detail === false ? bad(name, 'returned false') : ok(name, detail);
    } catch (error) {
      // The message is the part worth reading; a stack of jar: URLs is not.
      // Reporting only the stack hid every explanation these checks write.
      const said = String(error && error.message || error || 'failed');
      const where = error && error.stack ? String(error.stack).split('\n')[0] : '';
      return bad(name, where && !where.includes(said) ? `${said}  [${where}]` : said);
    }
  }

  /* Journal figures arrive in two layers. The archive carries only what may be
     passed on, built from OpenAlex under CC0; that figure is a two-year mean
     citedness, not a Journal Impact Factor. Figures an institution licenses to
     a reader are never packaged and never published: they sit in a folder in
     the Zotero data directory and win wherever they exist.

     Which layer each table came from is the whole point, so the report says it
     per file, with the record count, the file's own date and size when it is
     the reader's own, and one named record with its figure. That last part is
     what makes the line checkable: a reader can look at the IF column, find
     that journal, and see the same number. Nothing here opens anything. */
  async function journalLayerReport(runtime, {io = null, join = null} = {}) {
    const {dir, tables} = runtime.journalFigureLayers();
    if (!tables.length) throw new Error('the runtime records no journal tables');
    const catalog = Array.isArray(runtime.catalog) ? runtime.catalog : [];
    const highest = catalog.reduce((best, row) =>
      Number.isFinite(row && row.impactFactor) && (!best || row.impactFactor > best.impactFactor) ? row : best, null);
    const said = [];
    for (const table of tables) {
      if (!table.layer) { said.push(`${table.file}: 읽지 않음`); continue; }
      const parts = [table.layer === 'local' ? '내 폴더' : '배포본', `${table.count}건`];
      if (table.layer === 'local' && io && dir) {
        try {
          const stat = await io.stat(join ? join(dir, table.file) : dir.replace(/\/+$/, '') + '/' + table.file);
          const when = stat && stat.lastModified ? new Date(stat.lastModified).toISOString().slice(0, 10) : null;
          if (when) parts.push(when);
          if (stat && Number.isFinite(stat.size)) parts.push(Math.round(stat.size / 1024) + 'KB');
        } catch (ignored) { /* the figures loaded; only the file's date is missing */ }
      }
      if (table.file === 'if-catalog.json' && highest) {
        parts.push(`최고 ${highest.title} ${highest.impactFactor}`);
        if (highest.authority) parts.push('authority ' + highest.authority);
      }
      said.push(`${table.file}: ${parts.join(' · ')}`);
    }
    if (!catalog.length) throw new Error('no journal figures loaded from either layer: ' + said.join(' · '));
    return `폴더 ${dir || '없음'} · ` + said.join(' / ');
  }


  /* Pure helpers for the checks that read the reader's own library. Each takes
     plain data so a test can drive it without Zotero. */

  // Journals named by both a JCR record and a publisher-page record: the figure
  // the lookup returns must be the JCR one.
  function jcrPrecedence(catalog, createJournals, nameOf) {
    const groups = new Map();
    for (const row of Array.isArray(catalog) ? catalog : []) {
      const key = nameOf(row && row.title);
      if (!key) continue;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    const lookup = createJournals(catalog);
    const wins = [], losses = [];
    let both = 0, undecided = 0;
    for (const rows of groups.values()) {
      const jcr = rows.filter(row => row.authority === 'jcr');
      if (!jcr.length || jcr.length === rows.length) continue;
      both++;
      const probe = {getField: field => field === 'publicationTitle' ? jcr[0].title : ''};
      const got = lookup.lookup(probe);
      if (!got) { undecided++; continue; }
      if (got.authority === 'jcr' && jcr.some(row => row.impactFactor === got.impactFactor)) wins.push(`${jcr[0].title} ${got.impactFactor} (JCR)`);
      else losses.push(`${jcr[0].title} ${got.impactFactor} (${got.authority || 'non-JCR'})`);
    }
    return {both, wins, losses, undecided};
  }

  /* Items whose shown status contradicts their tags. More than one status tag
     is a contradiction whatever is shown (an item tagged /unread, /reading and
     /done passed the earlier check because it skipped them). A lone /unread
     disagrees with a shown status unless it is an automatic tag (type 1) and
     reading time was recorded, which is the case the reader sees as reading. */
  function statusContradictions(rows) {
    const bad = [];
    for (const row of rows || []) {
      const entries = (row.tags || []).map(tag => ({name: String(tag && tag.tag != null ? tag.tag : tag).trim().toLowerCase(), automatic: !!tag && typeof tag === 'object' && Number(tag.type) === 1}));
      const status = entries.filter(entry => /^\/(unread|reading|done)$/.test(entry.name));
      if (new Set(status.map(entry => entry.name)).size > 1) { bad.push(row.id); continue; }
      const unread = status.find(entry => entry.name === '/unread');
      if (!unread || row.status === 'unread') continue;
      if (unread.automatic && Number(row.seconds) >= 30) continue;
      bad.push(row.id);
    }
    return bad;
  }

  // Standalone attachments (not regular items, no parent paper) that still carry a rating tag: nothing moves them.
  function orphanRatingTags(rows) {
    const keys = [];
    for (const row of rows || []) {
      if (!row || row.regular || row.hasParent) continue;
      if ((row.tags || []).some(tag => /^style-custom:rating:[0-5]$/.test(String(tag && tag.tag != null ? tag.tag : tag)))) keys.push(row.key || row.id);
    }
    return keys;
  }

  // Followed authors whose news has never been through a sweep's classifier.
  function newsWithoutClassification(rows) {
    // A row went through the classifier when a sweep recorded places, or the load-time pass marked its papers `unclassified` (nothing to judge by yet).
    return (rows || []).filter(row => row && Array.isArray(row.news) && row.news.length && !Array.isArray(row.placesSeen)
      && !row.news.some(work => work && (work.unclassified || work.verified))).map(row => row.name || row.id);
  }

  // Followed authors whose stored news lists one paper twice, by the rule the sweep itself uses.
  function rowsWithDuplicateNews(rows, dedupe) {
    return (rows || []).filter(row => row && Array.isArray(row.news) && dedupe(row.news).length !== row.news.length).map(row => row.name || row.id);
  }

  // Stored works whose people list names someone twice (by id, else by name).
  function worksWithDuplicatePeople(works) {
    let count = 0;
    for (const work of works || []) {
      const seen = new Set();
      let dup = false;
      for (const person of (work && work.people) || []) {
        const name = String(person.name || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
        // The same rule the load-time cleaning uses: by id, else normalised name and position.
        const key = person.id || (name ? name + '|' + String(person.position || '') : '');
        if (!key) continue;
        if (seen.has(key)) dup = true; else seen.add(key);
      }
      if (dup) count++;
    }
    return count;
  }

  // Stored rows (keyed "libraryID:key") whose paper is trashed or gone.
  function staleRows(keys, isLive) {
    return (keys || []).filter(key => !isLive(key));
  }

  // Every column key's context-menu plan, built and never run: which columns would offer nothing.
  function planCoverage(keys, plan) {
    const empty = [], failed = [];
    let total = 0;
    for (const key of keys || []) {
      try {
        const entries = plan({key}) || [];
        if (entries.some(entry => entry && !entry.separator && entry.label)) total++; else empty.push(key);
      } catch (error) { failed.push(key + ': ' + (error && error.message || error)); }
    }
    return {empty, failed, total};
  }

  // What the ⋯ column's cell must hold: a real button that says it opens a menu (so the button sweep never presses it).
  function moreButtonProblems(cell) {
    const button = cell && cell.querySelector && cell.querySelector('button');
    if (!button) return ['no button in the cell'];
    const problems = [];
    if (button.getAttribute('data-opens') !== 'menu') problems.push('the button lacks data-opens="menu"');
    if (!button.title) problems.push('the button has no tooltip');
    if (!String(button.textContent || '').trim()) problems.push('the button has no glyph');
    return problems;
  }

  // A check that read the data: duplicate people lists are a failure, not a footnote.
  function requireNoDuplicatePeople(works, cleaned = 0) {
    const dup = worksWithDuplicatePeople(works);
    const said = `중복 저자 목록이 남은 논문 ${dup}편 / ${works.length}편` + (cleaned ? ` · 불러올 때 메모리에서 정리한 논문 ${cleaned}편` : '');
    if (dup) throw new Error(said);
    return said;
  }

  function missingMembers(target, names) {
    return names.filter(name => !target || typeof target[name] === 'undefined');
  }

  /* The live reader check (src/selfcheck-reader.js): opt-in through extensions.style-custom.selfCheckReader. It opens a
     PDF in a background reader tab, measures the reader panel on it and closes the tab; without the flag nothing here
     touches Zotero.Reader, so the default self-check never opens a reader. Returns null when not asked for. */
  async function readerCheck(Zotero, runtime, {reader = false, readerAI = false, timeoutMs, readerKey = ''} = {}) {
    if (reader !== true) return null;
    // The AI round trip (three real requests to the account bridge) only ever rides on the reader check.
    const ai = readerAI === true;
    return attempt('the reader features work in a real reader', async () => {
      const live = root.CustomStyleSelfCheckReader || (typeof require === 'function' ? require('./selfcheck-reader.js') : null);
      if (!live || typeof live.run !== 'function') throw new Error('selfcheck-reader.js is not loaded');
      const report = await live.run(Zotero, runtime, {...(timeoutMs ? {timeoutMs} : {}), ai, ...(readerKey ? {readerKey} : {})});
      // A report that could not be written is worth more said than lost: the detail is all that is left of it.
      const where = (report.path ? ' → ' + report.path : '') + (report.writeError ? ' (NOT WRITTEN: ' + report.writeError + ')' : '');
      const failed = report.steps.filter(step => !step.pass);
      if (failed.length) throw new Error(`${failed.length} of ${report.steps.length} reader steps failed: ` + failed.map(step => `${step.name}: ${step.detail}`).join(' ; ') + where);
      return `${report.steps.length} reader steps passed on item ${report.attachment ? report.attachment.itemID : '?'} in ${report.timings.total} ms (${report.mode || 'no reader'}): `
        + report.steps.map(step => step.name).join(' · ') + where;
    });
  }

  async function run(Zotero, runtime, {network = true, repair = false, fill = false, shots = false, seed = '', reader = false, readerAI = false, readerKey = ''} = {}) {
    const results = [];
    const win = Zotero.getMainWindow && Zotero.getMainWindow();
    const doc = win && win.document;
    const library = Zotero.Libraries.userLibraryID;

    // Half the plugin calls Zotero.Items.getAll(libraryID) as if it returned an
    // array. Whether it does is exactly the sort of thing only the real Zotero
    // can answer, so the answer is recorded rather than assumed.
    let raw = null, getAllShape = 'missing';
    try {
      raw = Zotero.Items.getAll ? Zotero.Items.getAll(library) : null;
      getAllShape = raw && typeof raw.then === 'function' ? 'promise'
        : Array.isArray(raw) ? 'array of ' + raw.length
        : raw === null || raw === undefined ? String(raw) : typeof raw;
      if (raw && typeof raw.then === 'function') raw = await raw;
    } catch (error) { getAllShape = 'threw: ' + (error && error.message || error); raw = null; }
    const all = (Array.isArray(raw) ? raw : []).filter(item => {
      try { return runtime.isRegular(item); } catch (ignored) { return false; }
    });
    const withDOI = all.filter(item => {
      try { return !!runtime.signalTools.bareDOI(runtime.citationRecord(item).doi); }
      catch (ignored) { return false; }
    });

    /* A demonstration library, for pictures that show nobody's own work: public
       papers from a JSON file named by a pref, with collections, tags, notes,
       highlights on a placeholder PDF, reading time, status and rating. Only
       into an empty library, only when asked, and never on a library that
       already holds anything. */
    if (seed) results.push(await attempt('a demonstration library is seeded from the named file', async () => {
      const library = Zotero.Libraries.userLibraryID;
      const existing = await Zotero.Items.getAll(library);
      if (existing.some(item => item.isRegularItem && item.isRegularItem())) throw new Error('the library is not empty; refusing to seed into it');
      const spec = JSON.parse(await IOUtils.readUTF8(seed));
      const dir = PathUtils.parent(seed);
      const collections = new Map();
      for (const c of spec.collections || []) {
        const col = new Zotero.Collection(); col.libraryID = library; col.name = c.name;
        if (c.parent && collections.has(c.parent)) col.parentID = collections.get(c.parent);
        await col.saveTx(); collections.set(c.name, col.id);
      }
      const made = [];
      for (const r of spec.items || []) {
        const type = r.itemType || 'journalArticle';
        const item = new Zotero.Item(type); item.libraryID = library;
        item.setField('title', r.title);
        if (r.year) item.setField('date', String(r.year));
        if (r.doi && type === 'journalArticle') item.setField('DOI', r.doi);
        if (r.url) item.setField('url', r.url);
        if (r.journal && type === 'journalArticle') item.setField('publicationTitle', r.journal);
        if (r.journal && type === 'preprint') item.setField('repository', r.journal);
        if (r.repository && type === 'dataset') item.setField('repository', r.repository);
        if (r.university && type === 'thesis') item.setField('university', r.university);
        if (r.number && type === 'patent') item.setField('patentNumber', r.number);
        item.setCreators((r.authors || []).map(([last, first]) => first ? {firstName: first, lastName: last, creatorType: type === 'patent' ? 'inventor' : 'author'} : {name: last, creatorType: type === 'patent' ? 'inventor' : 'author', fieldMode: 1}));
        if (r.collections) item.setCollections(r.collections.map(n => collections.get(n)).filter(Boolean));
        if (r.tags) item.setTags(r.tags.map(tag => ({tag})));
        await item.saveTx(); made.push(item);
      }
      for (const n of spec.notes || []) {
        const note = new Zotero.Item('note'); note.libraryID = library; note.parentID = made[n.item].id; note.setNote(n.text); await note.saveTx();
      }
      const attachments = new Map();
      const pdf = PathUtils.join(dir, 'demo-paper.pdf');
      const withPdf = new Set([...(spec.annotations || []).map(a => a.item), ...(spec.reading || []).map(r => r.item)]);
      for (const index of withPdf) {
        const att = await Zotero.Attachments.importFromFile({file: pdf, parentItemID: made[index].id, title: 'Full text PDF'});
        attachments.set(index, att);
      }
      let highlights = 0;
      for (const a of spec.annotations || []) {
        const att = attachments.get(a.item);
        for (const [i, h] of (a.highlights || []).entries()) {
          const ann = new Zotero.Item('annotation'); ann.libraryID = library; ann.parentID = att.id;
          ann.annotationType = 'highlight'; ann.annotationText = h.text; ann.annotationComment = h.comment || '';
          ann.annotationColor = h.color || '#ffd400'; ann.annotationPageLabel = String(h.page || 1);
          ann.annotationSortIndex = `${String((h.page || 1) - 1).padStart(5, '0')}|${String(i * 100).padStart(6, '0')}|00000`;
          ann.annotationPosition = JSON.stringify({pageIndex: (h.page || 1) - 1, rects: [[72, 700 - i * 40, 520, 716 - i * 40]]});
          await ann.saveTx(); highlights++;
        }
      }
      for (const r of spec.reading || []) {
        const item = made[r.item], att = attachments.get(r.item);
        const pages = r.read || [0], each = Math.max(1, Math.round(r.seconds / pages.length));
        for (const page of pages) await runtime.addReading(item, each, {attachmentID: att.id, pageIndex: page, totalPages: r.pages || 9});
        await runtime.edit([item], {status: r.status || 'unread', rating: r.rating || 0});
      }
      await runtime.flush();
      return `${made.length} papers · ${collections.size} collections · ${(spec.notes || []).length} notes · ${highlights} highlights · ${(spec.reading || []).length} read`;
    }));

    results.push(await attempt('Zotero.Items.getAll returns what the plugin assumes', () => {
      if (getAllShape === 'promise' && !runtime.libraryItems) {
        throw new Error('it returns a Promise and nothing awaits it; every sweep fails on its first line');
      }
      if (!all.length) throw new Error('shape was ' + getAllShape + ' -- no papers reached the plugin');
      return getAllShape;
    }));

    /* The 관련 논문 surroundings talk to Crossref, Europe PMC, Bluesky, Hacker News and
       Wikipedia through Zotero's own HTTP stack, which the offline tests cannot reach. One
       paper with a DOI is asked once (cached answers count); nothing opens. */
    results.push(await attempt('a paper\'s surroundings come back through the live transport', async () => {
      const item = all.find(entry => entry?.isRegularItem?.() && /^10\./.test(String(entry.getField?.('DOI') || '').trim()));
      if (!item) return 'skipped: no paper with a DOI';
      const doi = String(item.getField('DOI')).trim();
      const issues = await runtime.doiIssues(doi);
      const reactions = await runtime.doiReactions(doi, [item.getField('url')].filter(Boolean));
      const status = issues?.summary?.status;
      if (!['retracted', 'concern', 'corrected', 'clean', 'notice', 'unknown'].includes(status)) throw new Error('no issue status for ' + doi);
      const failed = [...(issues.summary.failed || []), ...(reactions?.failed || [])];
      if (status === 'unknown' && ['Bluesky', 'Wikipedia'].every(name => failed.includes(name))) {
        throw new Error('every source failed for ' + doi + ': ' + failed.join(', '));
      }
      const counts = ['bluesky', 'hackerNews', 'wikipedia'].map(key => `${key} ${reactions?.[key]?.count ?? '-'}`).join(' · ');
      return `${doi} · ${status} · ${issues.events?.length || 0} events · ${counts} · landing ${reactions?.landing ? 'resolved' : 'none'}${failed.length ? ' · failed ' + failed.join(', ') : ''}`;
    }));

    results.push(await attempt('plugin is live', () => {
      if (!runtime.active) throw new Error('runtime is not active');
      return `v${runtime.version} · ${all.length} papers · ${Object.keys(runtime.cache.items || {}).length} cached`;
    }));

    /* The version number comes from the manifest and is read fresh on every
       start, but the panel's script and stylesheet can come out of Firefox's
       startup cache -- compiled from an earlier file at the same path. A user
       then sees the old panel under the new number. So the check reads the
       code actually running, and the stylesheet actually applied, for a marker
       of this build. */
    results.push(await attempt('the running panel is this build, not a cached one', () => {
      const MARK = 'sc-watch-who';
      const bench = root.CustomStyleWorkbench;
      const code = bench ? String(bench.attach || '') : '';
      const liveScript = code.includes(MARK);
      /* And a rule only this build's stylesheet has: the status line of a
         paper's surroundings. Update both marks when a change touches only
         one of the two files. */
      const SHEET = rule => String(rule.selectorText || '').trim() === '#style-custom-workbench .sc-around-statusline'
        && String(rule.style?.getPropertyValue('display') || '').includes('flex');
      let liveSheet = false, sheets = 0;
      for (const sheet of win.document.styleSheets) {
        if (!String(sheet.href || '').endsWith('content/workbench.css')) continue;
        sheets++;
        try { for (const rule of sheet.cssRules) if (SHEET(rule)) { liveSheet = true; break; } }
        catch (error) { throw new Error('the panel stylesheet could not be read: ' + (error.message || error)); }
      }
      // The runtime and the reader tools change without the panel: each gets a mark of its own.
      const RUNTIME_MARK = 'paperIssues', READER_MARK = 'labelsByOwner';
      const liveRuntime = typeof runtime[RUNTIME_MARK] === 'function';
      const readerCode = String(root.CustomStyleReaderTools?.create || '');
      const liveReader = !readerCode || readerCode.includes(READER_MARK);
      const said = `script ${liveScript ? 'current' : 'STALE'} · runtime ${liveRuntime ? 'current' : 'STALE'} · reader ${liveReader ? 'current' : 'STALE'} · stylesheet ${sheets ? (liveSheet ? 'current' : 'STALE') : 'not loaded yet'}`;
      if (!liveScript || !liveRuntime || !liveReader || (sheets && !liveSheet)) throw new Error(said + ' -- delete the startup cache and restart with -purgecaches');
      return `v${runtime.version} · ${said}`;
    }));

    results.push(await attempt('every column is registered', () => {
      const missing = (runtime.columnDefinitions || []).map(row => row[0])
        .filter(key => !runtime.featureColumns.has(key) && runtime.columnFeature(key) && runtime.featureEnabled(runtime.columnFeature(key)));
      if (missing.length) throw new Error('not registered: ' + missing.join(', '));
      return `${runtime.columns.length} columns`;
    }));

    // renderCell is where Gecko-only failures surface; a thrown error here
    // blanks a column in the real tree while every Node test still passes.
    results.push(await attempt('every column renders a cell', () => {
      if (!doc) throw new Error('no main window');
      const sample = all.slice(0, 3);
      const failures = [];
      for (const [key] of runtime.columnDefinitions || []) {
        for (const item of sample) {
          try {
            const value = runtime.value(key, item);
            const cell = runtime.renderCell(key, -1, value, {className: ''}, doc);
            if (!cell || typeof cell.textContent !== 'string') throw new Error('no cell');
          } catch (error) { failures.push(key + ': ' + (error.message || error)); }
        }
      }
      if (failures.length) throw new Error(failures.slice(0, 5).join(' | '));
      return `${(runtime.columnDefinitions || []).length} columns × ${sample.length} papers`;
    }));

    /* The list's own controls, exercised the way the reader meets them and never
       the way that opens something: a cell is drawn and inspected, an event is
       dispatched at a real cell and the attribute it sets is read, a menu plan
       is built and not shown. Nothing here is clicked, and no popup is opened. */
    const borrowRow = (item, fn) => {
      const view = win && win.ZoteroPane && win.ZoteroPane.itemsView;
      if (!view || typeof view.getRow !== 'function') throw new Error('no item tree to render into');
      const original = view.getRow;
      try { view.getRow = () => ({ref: item}); return fn(); } finally { view.getRow = original; }
    };

    results.push(await attempt('the ⋯ column draws a button that says it opens a menu', () => {
      if (!doc) throw new Error('no main window');
      const item = all[0];
      if (!item) throw new Error('no paper to draw');
      const cell = borrowRow(item, () => runtime.renderCell('more', 0, '', {className: ''}, doc));
      const problems = moreButtonProblems(cell);
      if (problems.length) throw new Error(problems.join(' · '));
      return 'a button · data-opens=menu · not pressed';
    }));

    results.push(await attempt('the status cell draws with its tooltip and is not opened', () => {
      if (!doc) throw new Error('no main window');
      const item = all.find(paper => runtime.canEdit(paper)) || all[0];
      if (!item) throw new Error('no paper to draw');
      const cell = borrowRow(item, () => runtime.renderCell('status', 0, runtime.value('status', item), {className: ''}, doc));
      if (!String(cell.title || '').trim()) throw new Error('the status cell has no tooltip');
      const popups = doc.querySelectorAll ? doc.querySelectorAll('menupopup[state="open"], panel[panelopen="true"]').length : 0;
      return `tooltip "${String(cell.title).split('\n')[0].slice(0, 60)}" · drawing opened ${popups} popups`;
    }));

    /* The status column and the coloured /reading, /done dot before the title tell one story:
       the glyph is drawn in the tag's own colour and the word in that hue at a readable 4.5:1.
       Drawn and read; nothing is clicked or written. */
    results.push(await attempt('the status cell and the title\'s tag dot share one colour', () => {
      if (!doc) throw new Error('no main window');
      const hasTag = (paper, name) => { try { return paper.getTags().some(tag => tag.tag === name); } catch (_) { return false; } };
      const paper = all.find(item => hasTag(item, '/reading') || hasTag(item, '/done'));
      if (!paper) return 'no paper tagged /reading or /done; not probed';
      const label = runtime.state(paper).status;
      const P = runtime.palette(doc);
      const tone = runtime.statusTone(paper, label, P);
      if (!tone) return `the library gives /${label} no colour; the column keeps its own palette`;
      const cell = borrowRow(paper, () => runtime.renderCell('status', 0, runtime.value('status', paper), {className: ''}, doc));
      const rgb = hex => { const n = parseInt(String(hex).slice(1), 16); return `rgb(${n >> 16 & 255}, ${n >> 8 & 255}, ${n & 255})`; };
      const same = (drawn, hex) => String(drawn).replace(/\s/g, '').toLowerCase() === rgb(hex).replace(/\s/g, '') || String(drawn).toLowerCase() === String(hex).toLowerCase();
      if (!same(cell.firstChild && cell.firstChild.style.color, tone.mark)) throw new Error(`glyph ${cell.firstChild && cell.firstChild.style.color} is not the /${label} dot ${tone.mark}`);
      if (!same(cell.lastChild && cell.lastChild.style.color, tone.ink)) throw new Error(`word ${cell.lastChild && cell.lastChild.style.color} is not the readable ink ${tone.ink}`);
      if (runtime.journalIdentity.readable(tone.ink, !!P.dark) !== tone.ink) throw new Error(`the word's ink ${tone.ink} is under 4.5:1`);
      return `/${label} ${tone.mark} · word ${tone.ink} · ${P.dark ? 'dark' : 'light'}`;
    }));

    /* renderCell runs for every visible cell while the list scrolls; a screen of rows has to draw
       in a fraction of a frame budget per row. Cells are drawn off-screen and dropped. */
    results.push(await attempt('a screen of the plugin\'s columns draws quickly (40 rows)', () => {
      if (!doc) throw new Error('no main window');
      const keys = ['journalMark', 'if', 'citations', 'status', 'rating', 'time', 'tags', 'files', 'progress', 'more']
        .filter(key => runtime.featureColumns && runtime.featureColumns.has(key));
      const sample = all.slice(0, 40);
      if (!sample.length || !keys.length) return 'nothing to draw';
      const clock = () => (win && win.performance ? win.performance.now() : Date.now());
      const started = clock();
      for (const item of sample) borrowRow(item, () => { for (const key of keys) runtime.renderCell(key, 0, runtime.value(key, item), {className: ''}, doc); });
      const ms = clock() - started;
      const said = `${sample.length} rows × ${keys.length} columns in ${Math.round(ms)} ms (${(ms / sample.length).toFixed(1)} ms a row)`;
      if (ms > 800) throw new Error(said + ' -- scrolling will stutter');
      return said;
    }));

    results.push(await attempt('every column in the list takes the hover, not only the first', async () => {
      /* The reader saw the tint let go as the pointer reached the columns on the right. Each visible column is
         hovered in turn and its cell's own painted colour is read: a mark that sets no colour is the same as no
         mark at all, so the measure here is what the eye sees, not what the attributes say. */
      if (!doc || !win) throw new Error('no main window');
      const state = runtime.windows.get(win);
      if (!state || !state.cellsCleanup) throw new Error('the cell hover handlers are not attached');
      if (runtime.getSetting && !runtime.getSetting('hoverColumn')) return 'the hover tint is switched off in settings; nothing to probe';
      // A selected row keeps its own colour on purpose, so the probe needs a row that is not selected.
      const row = [...doc.querySelectorAll('#zotero-items-tree .virtualized-table-body .row')].find(r => !r.classList.contains('selected'));
      if (!row) return 'no unselected row in the list; not probed';
      if (doc.hidden) return 'the window is hidden, so animation frames do not run; hover not probed';
      const tree = row.closest('#zotero-items-tree');
      const columns = (() => { try { return (win.ZoteroPane.itemsView.tree._getVisibleColumns() || []).map(c => c.dataKey); } catch (ignored) { return []; } })();
      const wait = ms => new Promise(resolve => win.setTimeout(resolve, ms));
      const paint = node => { try { return String(win.getComputedStyle(node).backgroundColor || ''); } catch (ignored) { return ''; } };
      const cells = [...row.querySelectorAll('.cell')];
      if (!cells.length) return 'the row has no cells; not probed';
      const plain = cells.map(paint);
      const bad = [], lit = [];
      try {
        for (let i = 0; i < cells.length; i++) {
          const cell = cells[i];
          const name = columns.find(k => cell.classList.contains(k)) || [...cell.classList].filter(c => c !== 'cell' && c !== 'first-column' && c !== 'no-padding')[0] || '(no class)';
          cell.dispatchEvent(new win.MouseEvent('mouseover', {bubbles: true, cancelable: true, buttons: 0}));
          for (let waited = 0; waited < 400 && !cell.hasAttribute('data-sc-hover-cell'); waited += 50) await wait(50);
          if (!cell.hasAttribute('data-sc-hover-cell')) { bad.push(`${name}: no mark`); continue; }
          if (!tree.getAttribute('data-sc-hover-col')) { bad.push(`${name}: the tree did not name the column`); continue; }
          await wait(30);
          const now = paint(cell);
          if (now === plain[i]) bad.push(`${name}: marked but still ${now || 'unpainted'}`);
          else lit.push(name);
        }
      } finally {
        for (const cell of cells) cell.removeAttribute('data-sc-hover-cell');
        if (tree) tree.removeAttribute('data-sc-hover-col');
      }
      if (bad.length) throw new Error(`${bad.length} of ${cells.length} columns do not light up: ` + bad.join(' | '));
      return `all ${cells.length} visible columns light up (${lit.slice(0, 10).join(', ')}${lit.length > 10 ? ' +' + (lit.length - 10) : ''})`;
    }));

    results.push(await attempt('hovering a cell sets the hover attributes and leaving clears them', async () => {
      if (!doc || !win) throw new Error('no main window');
      const state = runtime.windows.get(win);
      if (!state || !state.cellsCleanup) throw new Error('the cell hover handlers are not attached');
      if (runtime.getSetting && !runtime.getSetting('hoverColumn')) return 'the hover tint is switched off in settings; nothing to probe';
      const cell = doc.querySelector('#zotero-items-tree .virtualized-table-body .row .cell');
      if (!cell) return 'no visible row in the list; not probed';
      const tree = cell.closest('#zotero-items-tree');
      const wait = ms => new Promise(resolve => win.setTimeout(resolve, ms));
      try {
        cell.dispatchEvent(new win.MouseEvent('mouseover', {bubbles: true, cancelable: true, buttons: 0}));
        for (let waited = 0; waited < 600 && !cell.hasAttribute('data-sc-hover-cell'); waited += 50) await wait(50);
        if (!cell.hasAttribute('data-sc-hover-cell')) {
          if (doc.hidden) return 'the window is hidden, so animation frames do not run; hover not probed';
          throw new Error('mouseover set no data-sc-hover-cell on the cell');
        }
        if (!tree.getAttribute('data-sc-hover-col')) throw new Error('the tree did not record the hovered column');
        // What Zotero fires when the pointer leaves the list: mouseout to an element outside it, then mouseleave of the tree.
        /* The handler must clear; whether the attributes stay gone depends on the real pointer:
           Gecko synthesises a trusted mouseover under a resting pointer after any relayout, and
           the user's mouse may well be over the list while this runs. So the handler's own count
           is the proof, and a trusted re-hover is reported rather than counted as a failure. */
        const dbg = state.cellsDebug || {}, before = {clears: dbg.clears || 0, trusted: dbg.trustedOvers || 0};
        cell.dispatchEvent(new win.MouseEvent('mouseout', {bubbles: true, cancelable: true, relatedTarget: doc.documentElement}));
        // The way a real pointer leaves: it arrives over something else, and that mouseover clears too.
        if ((dbg.clears || 0) <= before.clears) { doc.documentElement.dispatchEvent(new win.MouseEvent('mouseover', {bubbles: true, cancelable: true, buttons: 0})); await wait(120); }
        if ((dbg.clears || 0) <= before.clears) throw new Error(`mouseout to outside the list did not run the clear handler (outs ${dbg.outs}, clears ${dbg.clears})`);
        await wait(80);
        const again = cell.hasAttribute('data-sc-hover-cell') || tree.hasAttribute('data-sc-hover-col');
        if (again && (dbg.trustedOvers || 0) <= before.trusted) throw new Error(`mouseout to outside the list left the hover attributes behind (outs ${dbg.outs}, clears ${dbg.clears}, applies ${dbg.applies}, trusted overs ${dbg.trustedOvers})`);
        const rehover = again ? ' · the real pointer re-hovered the list afterwards (trusted mouseover), which is expected' : '';
        cell.dispatchEvent(new win.MouseEvent('mouseover', {bubbles: true, cancelable: true, buttons: 0}));
        for (let waited = 0; waited < 600 && !cell.hasAttribute('data-sc-hover-cell'); waited += 50) await wait(50);
        tree.dispatchEvent(new win.MouseEvent('mouseleave', {bubbles: false}));
        if ((dbg.clears || 0) <= before.clears + 1 && (cell.hasAttribute('data-sc-hover-cell') || tree.hasAttribute('data-sc-hover-col'))) throw new Error('mouseleave of the list left the hover attributes behind');
        return 'mouseover set the cell and the column; mouseout to outside and mouseleave each ran the clear' + rehover;
      } finally {
        cell.removeAttribute('data-sc-hover-cell');
        if (tree) tree.removeAttribute('data-sc-hover-col');
      }
    }));

    results.push(await attempt('every column offers its own right-click actions', () => {
      if (!win) throw new Error('no main window');
      const item = all.find(paper => paper.getField('publicationTitle')) || all[0];
      if (!item) throw new Error('no paper to plan for');
      const keys = (runtime.columnDefinitions || []).map(row => row[0]).filter(key => key !== 'more');
      const out = planCoverage(keys, ctx => runtime.itemCells.plan({rt: runtime, win, item, items: [item], key: ctx.key, text: ''}));
      if (out.failed.length || out.empty.length) throw new Error([...out.failed, out.empty.length ? 'no actions for: ' + out.empty.join(', ') : ''].filter(Boolean).join(' | '));
      return `${out.total} columns · plans built, none shown`;
    }));

    results.push(await attempt('state and value read back for every paper', () => {
      let errors = 0, lastError = '';
      for (const item of all) {
        try { runtime.state(item); } catch (error) { errors++; lastError = String(error.message || error); }
      }
      if (errors) throw new Error(`${errors} papers failed: ${lastError}`);
      return `${all.length} papers`;
    }));

    results.push(await attempt('the panel opens and every tab draws', async () => {
      if (!win) throw new Error('no main window');
      const state = runtime.windows.get(win);
      const bench = state && state.workbench;
      if (!bench) throw new Error('workbench not attached');
      const errorsBefore = [];
      const tabs = (root.CustomStyleWorkbench && root.CustomStyleWorkbench.TABS || []).map(row => row[0]);
      const failed = [];
      for (const tab of tabs) {
        try {
          await bench.show(tab);
          const status = bench.panel.querySelector('.sc-status');
          if (status && status.dataset.error === 'true') failed.push(tab + ': ' + status.textContent);
        } catch (error) { failed.push(tab + ': ' + (error.message || error)); }
      }
      try { await bench.toggle(false); } catch (ignored) {}
      if (failed.length) throw new Error(failed.join(' | '));
      return `${tabs.length} tabs, ${errorsBefore.length} errors`;
    }));

    /* What a headless Chrome preview cannot show: how Zotero's own engine lays the panel out on
       the reader's real library. Every tab, in normal and compact density: a box poking out of the
       rounded or filled box that holds it, a one-line control whose text wrapped, text clipped
       without an ellipsis, and two texts drawn over each other. Read only; nothing is pressed. */
    results.push(await attempt('every tab lays out inside its frames in Zotero itself', async () => {
      if (!win) throw new Error('no main window');
      const bench = runtime.windows.get(win)?.workbench;
      if (!bench) throw new Error('workbench not attached');
      const tabs = (root.CustomStyleWorkbench && root.CustomStyleWorkbench.TABS || []).map(row => row[0]);
      const host = () => bench.panel?.closest?.('#style-custom-workbench') || win.document.getElementById('style-custom-workbench');
      const found = new Map();
      const note = (key, where) => { if (!found.has(key)) found.set(key, new Set()); found.get(key).add(where); };
      const style = el => win.getComputedStyle(el);
      const label = el => { const c = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 2).join('.') : ''; return el.localName + (c ? '.' + c : '') + ' "' + String(el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 32) + '"'; };
      const shown = el => { const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) return false; for (let n = el; n && n.nodeType === 1; n = n.parentElement) { const s = style(n); if (s.display === 'none' || s.visibility === 'hidden') return false; if (n.localName === 'details' && !n.open && !el.closest('summary')) return false; if (n.id === 'style-custom-workbench') break; } return true; };
      const framed = n => { const s = style(n); return (parseFloat(s.borderTopLeftRadius) || 0) >= 4 && (s.backgroundColor !== 'rgba(0, 0, 0, 0)' || parseFloat(s.borderTopWidth) > 0 || s.boxShadow !== 'none'); };
      // The part of a box actually on screen: cut by every ancestor that clips (an ellipsis cell, a scroller).
      const visibleRect = el => { const r = el.getBoundingClientRect(); let L = r.left, T = r.top, R = r.right, B = r.bottom;
        for (let n = el.parentElement; n && n.nodeType === 1; n = n.parentElement) { const s = style(n); if (s.overflowX !== 'visible' || s.overflowY !== 'visible') { const q = n.getBoundingClientRect(); L = Math.max(L, q.left); T = Math.max(T, q.top); R = Math.min(R, q.right); B = Math.min(B, q.bottom); } if (n.id === 'style-custom-workbench') break; }
        return R - L >= 1 && B - T >= 1 ? {left: L, top: T, right: R, bottom: B} : null; };
      // The part of a box painted before the panel's own clip: what a scroller or an ellipsis cell leaves, but not the panel's overflow:hidden, which would hide the very escape being looked for.
      const paintedRect = el => { const r = el.getBoundingClientRect(); let L = r.left, T = r.top, R = r.right, B = r.bottom;
        for (let n = el.parentElement; n && n.nodeType === 1 && n.id !== 'style-custom-workbench'; n = n.parentElement) { const s = style(n); if (s.overflowX !== 'visible' || s.overflowY !== 'visible') { const q = n.getBoundingClientRect(); L = Math.max(L, q.left); T = Math.max(T, q.top); R = Math.min(R, q.right); B = Math.min(B, q.bottom); } }
        return R - L >= 1 && B - T >= 1 ? {left: L, top: T, right: R, bottom: B} : null; };
      const faded = el => { for (let n = el; n && n.nodeType === 1; n = n.parentElement) { if (Number(style(n).opacity) === 0) return true; if (n.id === 'style-custom-workbench') break; } return false; };
      const probe = where => {
        const rootEl = host(); if (!rootEl) return;
        const all = [...rootEl.querySelectorAll('*')].filter(shown);
        const texts = [];
        for (const el of all) {
          const s = style(el), r = el.getBoundingClientRect();
          /* A fixed or absolute box has no frame to be measured against, so the old probe skipped it. Each is checked
             against the panel itself instead: the part of it that is actually painted (not cut by a clipping ancestor)
             must lie inside the panel, or it is a dark pill, a bar or a menu poking out beside the rail or past the edge. */
          if (s.position === 'fixed' || s.position === 'absolute') {
            const painted = paintedRect(el), edge = rootEl.getBoundingClientRect();
            if (painted && (edge.left - painted.left > 1.5 || painted.right - edge.right > 1.5 || edge.top - painted.top > 1.5 || painted.bottom - edge.bottom > 1.5)) note('outside the panel · ' + label(el) + ' (' + s.position + ')', where);
            continue;
          }
          // Anything else painted beyond the panel's own box is the same defect, whatever it is positioned by.
          { const painted = paintedRect(el), edge = rootEl.getBoundingClientRect();
            if (el !== rootEl && painted && (edge.left - painted.left > 1.5 || painted.right - edge.right > 1.5)) note('outside the panel · ' + label(el), where); }
          let p = el.parentElement; while (p && p !== rootEl && !framed(p)) { if (style(p).overflow !== 'visible') { p = null; break; } p = p.parentElement; }
          if (p && p !== rootEl && style(p).overflow === 'visible') { const q = p.getBoundingClientRect(); const over = Math.max(q.left - r.left, r.right - q.right, q.top - r.top, r.bottom - q.bottom); if (over > 1.5) note('escape · ' + label(el) + ' out of ' + label(p), where); }
          const own = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
          if (own) {
            const seen = visibleRect(el);
            if (seen && !faded(el)) texts.push({el, r: seen});
            if (el.scrollWidth > el.clientWidth + 2 && s.overflowX !== 'visible' && s.textOverflow !== 'ellipsis' && el.clientWidth > 0) note('clipped · ' + label(el), where);
          }
          if (el.matches('button,[role=button],summary,select,.sc-chip,.sc-count,.sc-nav-count,[class*=badge],[class*=pill]') && !el.matches('.sc-hit-title-link,.sc-hit-title,.sc-overview-fact')) {
            const walker = win.document.createTreeWalker(el, 4); let tn;
            while ((tn = walker.nextNode())) { if (!tn.textContent.trim()) continue; const range = win.document.createRange(); range.selectNodeContents(tn); const tops = [...range.getClientRects()].filter(x => x.width > 1).map(x => x.top); const lh = parseFloat(style(tn.parentElement).lineHeight) || 14; if (tops.length > 1 && Math.max(...tops) - Math.min(...tops) > lh * 0.6) { note('wrap · ' + label(el), where); break; } }
            if (el.scrollHeight > el.clientHeight + 2 && s.overflowY === 'visible' && el.clientHeight > 0) note('taller than its box · ' + label(el), where);
          }
        }
        // Raw text outside its box: a text node's own rectangles against the nearest framed element holding it.
        const walk = win.document.createTreeWalker(rootEl, 4); let node;
        while ((node = walk.nextNode())) {
          if (!node.textContent.trim() || !node.parentElement || !shown(node.parentElement)) continue;
          let box = node.parentElement; while (box && box !== rootEl && !framed(box)) { if (style(box).overflow !== 'visible') { box = null; break; } box = box.parentElement; }
          if (!box || box === rootEl || style(box).overflow !== 'visible') continue;
          const q = box.getBoundingClientRect(), range = win.document.createRange(); range.selectNodeContents(node);
          for (const r of range.getClientRects()) { const over = Math.max(q.left - r.left, r.right - q.right, q.top - r.top, r.bottom - q.bottom); if (r.width > 1 && over > 1.5) { note('text escape · "' + node.textContent.trim().slice(0, 24) + '" out of ' + label(box), where); break; } }
        }
        /* A box floating over the page with its own opaque background (the selection bar) covers the rows that
           scroll behind it: that is occlusion, not two things drawn on top of each other. What matters there is
           that the page keeps room under the bar, so its last row can be scrolled clear of it. */
        const overlayOf = el => { const bar = el.closest('#style-custom-workbench > .sc-selection-bar'); if (!bar) return null; const s = style(bar); return (s.position === 'absolute' || s.position === 'fixed') && !/^rgba\([^)]*,\s*0\)$|^transparent$/.test(s.backgroundColor) ? bar : null; };
        for (const bar of rootEl.querySelectorAll(':scope > .sc-selection-bar')) {
          if (!shown(bar)) continue;
          const scroller = rootEl.querySelector('.sc-body'); if (!scroller || scroller.scrollHeight <= scroller.clientHeight + 1) continue;
          const room = parseFloat(style(scroller).paddingBottom) || 0, need = bar.getBoundingClientRect().height + (parseFloat(style(bar).bottom) || 0);
          if (room + 1 < need) note(`the floating bar hides the end of the list · ${Math.round(room)}px of room under ${Math.round(need)}px of bar`, where);
        }
        for (let i = 0; i < texts.length; i++) for (let j = i + 1; j < texts.length; j++) {
          const a = texts[i], b = texts[j]; if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
          const oa = overlayOf(a.el), ob = overlayOf(b.el); if (oa !== ob && (oa || ob)) continue;
          const x = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left), y = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
          if (x > 3 && y > 3) note('overlap · ' + label(a.el) + ' ⟷ ' + label(b.el), where);
        }
      };
      const panel = host();
      if (!panel) throw new Error('panel not found');
      const density = panel.getAttribute('data-density');
      let width = 0; const diag = {};
      try {
        for (const mode of ['normal', 'compact']) {
          if (mode === 'compact') panel.setAttribute('data-density', 'compact'); else panel.removeAttribute('data-density');
          for (const tab of tabs) { try { await bench.show(tab); await new Promise(r => win.setTimeout(r, 120)); width = width || Math.round(host().getBoundingClientRect().width); probe(mode + ':' + tab);
            const tile = tab === 'explore' && host().querySelector('.sc-overview-fact');
            if (tile) { const cs = style(tile); diag[mode] = {display: cs.display, height: cs.height, minHeight: cs.minHeight, maxHeight: cs.maxHeight, appearance: cs.appearance || cs.MozAppearance, lineHeight: cs.lineHeight, box: Math.round(tile.getBoundingClientRect().height), kids: [...tile.children].map(k => k.localName + ':' + Math.round(k.getBoundingClientRect().top - tile.getBoundingClientRect().top) + '+' + Math.round(k.getBoundingClientRect().height))}; } } catch (error) { note('error · ' + (error.message || error), mode + ':' + tab); } }
        }
        /* The Authors tab with a person's view open: the part that grew a stray dark pill at the panel's left edge in
           a screenshot, and the longest page the panel draws. Only with the network allowed (a person's view reads their
           OpenAlex profile and works) and a followed author to open; the table's own row opening is what a user does. */
        const watched = network ? (runtime.watchedAuthors?.() || []) : [];
        if (watched.length) {
          for (const mode of ['normal', 'compact']) {
            if (mode === 'compact') panel.setAttribute('data-density', 'compact'); else panel.removeAttribute('data-density');
            try {
              bench.state.watchOpen = watched[0].id;
              await bench.show('authors');
              for (let n = 0; n < 40 && !host().querySelector('.sc-person-detail h3, .sc-watch-expand-body h3'); n++) await new Promise(r => win.setTimeout(r, 150));
              await new Promise(r => win.setTimeout(r, 300));
              probe(mode + ':authors with a person open');
            } finally { bench.state.watchOpen = ''; }
          }
        }
      } finally {
        if (density) panel.setAttribute('data-density', density); else panel.removeAttribute('data-density');
        try { await bench.toggle(false); } catch (ignored) {}
      }
      const lines = [...found].map(([key, places]) => key + ' [' + [...places].slice(0, 4).join(', ') + (places.size > 4 ? ' +' + (places.size - 4) : '') + ']');
      // The whole list goes to a file beside the report; the result line keeps the first forty.
      try {
        const io = globalThis.IOUtils || win.IOUtils, paths = globalThis.PathUtils || win.PathUtils;
        await io.writeUTF8(paths.join(Zotero.DataDirectory.dir, 'style-custom-layout.json'),
          JSON.stringify({width, density, diag, at: new Date().toISOString(), problems: [...found].map(([key, places]) => ({key, places: [...places]}))}, null, 1));
      } catch (ignored) {}
      if (lines.length) throw new Error(`panel ${width}px: ${lines.length} layout problems: ` + lines.slice(0, 40).join(' | '));
      return `panel ${width}px · ${tabs.length} tabs × 2 densities · clean`;
    }));

    results.push(await attempt('every safe button on every tab survives a press', async () => {
      /* The real DOM, not the fixture: XUL quirks, missing globals and stale
         handlers show up here. Only buttons marked data-safe="view" are pressed
         (once each); a status line naming a JavaScript error fails. */
      const state = runtime.windows.get(win);
      const bench = state && state.workbench;
      if (!bench) throw new Error('workbench not attached');
      const tabs = (root.CustomStyleWorkbench && root.CustomStyleWorkbench.TABS || []).map(row => row[0]);
      const {pressed, broken} = await sweepSafeButtons({bench, runtime, tabs, wait: ms => new Promise(resolve => win.setTimeout(resolve, ms))});
      if (broken.length) throw new Error(broken.join(' | '));
      return `${pressed} buttons pressed across ${tabs.length} tabs, none threw`;
    }));

    results.push(await attempt('a view-only redraw keeps the reader\'s place on long tabs', async () => {
      /* The user reported the page jumping to the top (graph tab, 2026-10-06). On the graph tab and two other
         long tabs the scroll area is put at its middle, an already pressed data-safe="view" control is pressed
         again (the same view, drawn again: nothing is written, opened or fetched), and the place must hold. */
      const state = runtime.windows.get(win);
      const bench = state && state.workbench;
      if (!bench) throw new Error('workbench not attached');
      const {checked, lost} = await scrollKeepCheck({bench, runtime, wait: ms => new Promise(resolve => win.setTimeout(resolve, ms))});
      if (lost.length) throw new Error(lost.join(' | '));
      return checked.join(' · ') || 'no tab long enough to scroll';
    }));

    results.push(await attempt('a second double-click on any column edge leaves the column where the first put it', async () => {
      /* The user reported a fit that keeps growing or shrinking by the same
         amount at every double-click. Every edge is fitted twice; the second
         must not move it. The layout is put back afterwards. */
      const state = runtime.windows.get(win);
      if (!state?.columnFit) throw new Error('column fit not attached');
      const tree = win.ZoteroPane?.itemsView?.tree, visible = tree?._getVisibleColumns?.() || [];
      const root = win.document.getElementById(tree.props.id);
      const keyOf = node => [...node.classList].find(n => !['resizer', 'draggable', 'react-draggable'].includes(n) && !n.startsWith('react-draggable-'));
      const cell = key => root.querySelector(`.virtualized-table-header .cell.${win.CSS.escape(key)}`);
      const layout = {};
      for (const c of visible) { const node = cell(c.dataKey); if (node && !c.fixedWidth) layout[c.dataKey] = node.getBoundingClientRect().width; }
      const edges = [...root.querySelectorAll('.virtualized-table-header .resizer')]
        .map(node => ({ node, i: visible.findIndex(c => c.dataKey === keyOf(node)) - 1 }))
        .filter(({ i }) => i >= 0 && !visible[i].fixedWidth && !visible[i].staticWidth);
      const pause = () => new Promise(resolve => win.setTimeout(resolve, 150));
      const drift = [], seen = [];
      try {
        for (const { node, i } of edges) {
          const key = visible[i].dataKey;
          const said = [];
          const press = async () => { root.querySelector(`.virtualized-table-header .resizer.${win.CSS.escape(keyOf(node))}`)?.dispatchEvent(new win.MouseEvent('dblclick', { bubbles: true, cancelable: true, view: win })); await pause(); said.push(String(state.columnFit.last).replace(/^style-custom\\@sungjaeyoon\\.dev-/, '').replace(/ \(content.*$/, '') + (state.tableRoll?.rolling ? ' rolled' : ' flat')); return cell(key)?.getBoundingClientRect().width || 0; };
          const first = await press(), second = await press(), third = await press();
          const label = key.replace(/^style-custom@sungjaeyoon\.dev-/, '');
          seen.push(`${label} ${Math.round(first)}`);
          if (Math.abs(second - first) > 1 || Math.abs(third - second) > 1) drift.push(`${label} ${Math.round(first)} → ${Math.round(second)} → ${Math.round(third)} [${said.join(' / ')}]`);
        }
      } finally {
        try { tree._columns.onResize(layout, true); runtime.rollTable?.(win, state); } catch (error) { Zotero.logError(error); }
      }
      if (drift.length) throw new Error(drift.join(' | '));
      return `${edges.length} edges steady: ${seen.join(' · ')}`;
    }));

    results.push(await attempt('a double-click on a column edge fits the column to its content', async () => {
      /* The user reported the fit not happening. The handler is real code on
         the real header: dispatch the double-click it listens for and read
         back what it did, or where it stopped. */
      const state = runtime.windows.get(win);
      if (!state || !state.columnFit) throw new Error('column fit not attached');
      const resizers = [...win.document.querySelectorAll('.virtualized-table-header .resizer')];
      if (!resizers.length) throw new Error('no column resizers in the items header');
      const tree = win.ZoteroPane?.itemsView?.tree;
      const visible = tree?._getVisibleColumns?.() || [];
      const keyOf = node => [...node.classList].find(n => !['resizer', 'draggable'].includes(n));
      // The edge the user reported: the right edge of Zotero's own Publication
      // column, which is the resizer of whatever column follows it.
      const afterPublication = visible[visible.findIndex(c => c.dataKey === 'publicationTitle') + 1]?.dataKey;
      const target = resizers.find(node => afterPublication && keyOf(node) === afterPublication)
        || resizers.find(node => visible.findIndex(c => c.dataKey === keyOf(node)) >= 1) || resizers[0];
      // The resizer is named after the column at whose left edge it sits; the
      // fit is of the column before it, as in a spreadsheet.
      const edge = [...target.classList].find(n => !['resizer', 'draggable'].includes(n));
      const key = visible[visible.findIndex(c => c.dataKey === edge) - 1]?.dataKey || edge;
      const cell = () => win.document.querySelector(`#${tree.props.id} .virtualized-table-header .cell.${win.CSS.escape(key)}`);
      const before = cell()?.getBoundingClientRect().width;
      // Every width as it was, so the check leaves the user's layout alone.
      const layout = {};
      for (const c of visible) { const node = win.document.querySelector(`#${tree.props.id} .virtualized-table-header .cell.${win.CSS.escape(c.dataKey)}`); if (node) layout[c.dataKey] = node.getBoundingClientRect().width; }
      target.dispatchEvent(new win.MouseEvent('dblclick', { bubbles: true, cancelable: true, view: win }));
      await new Promise(resolve => win.setTimeout(resolve, 120));
      const after = cell()?.getBoundingClientRect().width;
      try { tree._columns.onResize(layout, true); runtime.rollTable?.(win, state); } catch (error) { Zotero.logError(error); }
      if (!state.columnFit.seen) throw new Error(`the double-click never reached the handler (resizer classes: ${target.className})`);
      if (!state.columnFit.fitted) throw new Error(`the handler stopped: ${state.columnFit.last}`);
      return `${state.columnFit.last} · header ${Math.round(before)} → ${Math.round(after)}px · ${resizers.length} resizers`;
    }));

    results.push(await attempt('dragging a column edge moves that column alone; the one after it keeps its width', async () => {
      /* Zotero's own drag trades width between the two columns at the edge.
         The plugin takes the drag over so the left column changes and the
         rest follow, as in a spreadsheet; every width is put back after. */
      const state = runtime.windows.get(win);
      if (!state?.columnDrag) throw new Error('column drag not attached');
      const tree = win.ZoteroPane?.itemsView?.tree, visible = tree?._getVisibleColumns?.() || [];
      const root = win.document.getElementById(tree.props.id);
      const keyOf = node => [...node.classList].find(n => !['resizer', 'draggable'].includes(n));
      const resizers = [...root.querySelectorAll('.virtualized-table-header .resizer')];
      const target = resizers.find(node => { const i = visible.findIndex(c => c.dataKey === keyOf(node)); return i >= 1 && !visible[i - 1].fixedWidth && !visible[i - 1].staticWidth && !visible[i].fixedWidth && !visible[i].staticWidth; });
      if (!target) throw new Error('no edge between two flexible columns');
      const edge = keyOf(target), i = visible.findIndex(c => c.dataKey === edge);
      const left = visible[i - 1].dataKey, right = visible[i].dataKey;
      const cell = key => root.querySelector(`.virtualized-table-header .cell.${win.CSS.escape(key)}`);
      const layout = {};
      for (const c of visible) { const node = cell(c.dataKey); if (node && !c.fixedWidth) layout[c.dataKey] = node.getBoundingClientRect().width; }
      const before = { left: cell(left).getBoundingClientRect().width, right: cell(right).getBoundingClientRect().width };
      const x = target.getBoundingClientRect().left + 5;
      const mouse = (type, clientX, node) => node.dispatchEvent(new win.MouseEvent(type, { bubbles: true, cancelable: true, view: win, clientX, clientY: 10, button: 0 }));
      mouse('mousedown', x, target.firstElementChild || target); mouse('mousemove', x + 20, win.document); mouse('mousemove', x + 40, win.document); mouse('mouseup', x + 40, win.document);
      await new Promise(resolve => win.setTimeout(resolve, 120));
      const after = { left: cell(left).getBoundingClientRect().width, right: cell(right).getBoundingClientRect().width };
      try { tree._columns.onResize(layout, true); runtime.rollTable?.(win, state); } catch (error) { Zotero.logError(error); }
      if (!state.columnDrag.drags) throw new Error('the drag never reached the handler');
      if (Math.abs(after.left - before.left - 40) > 2) throw new Error(`${left} went ${Math.round(before.left)} → ${Math.round(after.left)}, not +40`);
      if (Math.abs(after.right - before.right) > 2) throw new Error(`${right} moved with it: ${Math.round(before.right)} → ${Math.round(after.right)}`);
      return `${state.columnDrag.last}; ${right} stayed at ${Math.round(after.right)}px`;
    }));

    results.push(await attempt('the list rolls sideways when its columns do not fit, and lies flat when they do', async () => {
      /* The roll is computed from the widths Zotero stored, not from what
         the flex layout squeezed them to, so a layout wider than the window
         shows a scrollbar instead of unreadable columns. */
      const state = runtime.windows.get(win);
      const roll = runtime.rollTable(win, state);
      if (!roll) throw new Error('the list could not be measured: ' + (state.tableRoll?.error || 'no tree'));
      const tree = win.ZoteroPane.itemsView.tree, root = win.document.getElementById(tree.props.id);
      const list = root.querySelector('.windowed-list'), header = root.querySelector('.virtualized-table-header'), body = root.querySelector('.virtualized-table-body');
      if (roll.rolling) {
        if (Math.abs(parseFloat(list.style.minWidth) - roll.wanted) >= 1) throw new Error(`rolling, but the rows are ${list.style.minWidth} wide, not ${roll.wanted}`);
        if (!header.style.width) throw new Error('rolling, but the header was not widened');
        if (body.scrollWidth <= body.clientWidth) throw new Error('rolling, but the body has nothing to scroll');
      }
      else if (list.style.minWidth || header.style.width) throw new Error('flat, but the roll styles are still on');
      return `${roll.rolling ? 'rolling' : 'flat'}: columns want ${roll.wanted}px, the list offers ${roll.available}px · header ${Math.round(header.getBoundingClientRect().width)}px, rows ${Math.round(list.getBoundingClientRect().width)}px, body scrolls ${body.scrollWidth} in ${body.clientWidth}`;
    }));

    results.push(await attempt('the panel can sit in a Zotero tab and fill it', async () => {
      const state = runtime.windows.get(win);
      const bench = state && state.workbench;
      if (!bench || typeof bench.dock !== 'function') throw new Error('workbench not attached');
      if (!win.Zotero_Tabs || typeof win.Zotero_Tabs.add !== 'function') return 'this window has no tab bar';
      const before = win.Zotero_Tabs.selectedID;
      await bench.show('explore');
      if (!bench.docked() && !bench.dock()) throw new Error('Zotero_Tabs.add refused: ' + (bench.dockError?.() || 'no reason given'));
      try {
        // Docking re-renders the list on a large library; wait for it (up to 3 s) rather than a fixed 250 ms.
        let drawn = null;
        for (let waited = 0; waited < 3000 && !drawn; waited += 100) {
          await new Promise(resolve => win.setTimeout(resolve, 100));
          drawn = bench.panel.querySelector('.sc-paper-card, .sc-empty, .sc-hits');
        }
        const inTab = !!bench.panel.closest('#tabs-deck, .tab-container, [id^="zotero-tabs"], deck') || bench.panel.parentNode !== win.document.documentElement;
        const rect = bench.panel.getBoundingClientRect();
        const tabID = win.Zotero_Tabs.selectedID;
        if (!inTab) throw new Error('the panel did not move into the tab');
        if (rect.width < 400 || rect.height < 300) throw new Error(`the panel measures ${Math.round(rect.width)}×${Math.round(rect.height)} in the tab`);
        if (!drawn) throw new Error('nothing drawn inside the tab');
        return `tab ${tabID} · ${Math.round(rect.width)}×${Math.round(rect.height)} · ${bench.docked() ? 'docked' : 'not docked'}`;
      } finally {
        try { bench.undock(); } catch (ignored) {}
        try { await bench.toggle(false); } catch (ignored) {}
        try { if (before) win.Zotero_Tabs.select(before); } catch (ignored) {}
      }
    }));

    results.push(await attempt('the item menu shows a sign on every verb', () => {
      const menu = win.document.getElementById('style-custom-itemmenu');
      if (!menu) throw new Error('menu not attached');
      const items = [...menu.querySelectorAll('menuitem, menu')].filter(node => node.closest('menupopup')?.parentNode === menu || node.parentNode?.parentNode === menu);
      const top = [...menu.querySelector('menupopup').children].filter(node => node.localName === 'menuitem' || node.localName === 'menu');
      const signed = top.filter(node => node.getAttribute('image') && /iconic/.test(node.className));
      const bare = top.filter(node => !node.getAttribute('image')).map(node => node.getAttribute('label'));
      if (signed.length < 15) throw new Error(`${signed.length} of ${top.length} entries carry a sign · bare: ${bare.join(' · ')}`);
      const sample = signed[0].getAttribute('image');
      if (!/^data:image\/svg\+xml/.test(sample)) throw new Error('the sign is not an inline SVG: ' + sample.slice(0, 40));
      // And every label has English waiting for it, so the menu is not the one place a distributed copy speaks Korean.
      // In Korean the labels are the keys; ask the dictionary for each one as English would.
      const i18n = runtime.i18n;
      const labels = top.map(node => node.getAttribute('label')).filter(Boolean);
      const before = i18n.locale();
      let untranslated = [];
      try { i18n.use('en-US'); untranslated = labels.filter(label => /[가-힣]/.test(i18n.t(label))); }
      finally { i18n.use(before); }
      if (untranslated.length) throw new Error(`${untranslated.length} menu labels have no English: ${untranslated.slice(0, 4).join(' · ')}`);
      return `${signed.length}/${top.length} entries signed · ${menu.querySelectorAll('menuseparator').length} separators · English for all ${labels.length}`;
    }));

    results.push(await attempt('the sidebar shows an icon for every tab', () => {
      const state = runtime.windows.get(win);
      const bench = state && state.workbench;
      if (!bench) throw new Error('workbench not attached');
      const buttons = [...bench.panel.querySelectorAll('nav button[data-tab]')];
      const blank = buttons.filter(b => !b.querySelector('.sc-nav-icon svg *')).map(b => b.dataset.tab);
      if (blank.length) throw new Error('no icon: ' + blank.join(', '));
      return `${buttons.length} icons`;
    }));

    /* A journal the registry knows is printed in its own ink in 보유 문헌: the span carries data-known and
       both themes' inks. Every rendered venue is checked against the registry's own verdict, and a venue
       the registry knows must be present for the check to say anything (Science and Nature always are). */
    results.push(await attempt('a known journal is drawn in its ink in 보유 문헌', async () => {
      const state = runtime.windows.get(win);
      const bench = state && state.workbench;
      if (!bench) throw new Error('workbench not attached');
      const identity = runtime.journalIdentity;
      if (!identity || typeof identity.identify !== 'function') throw new Error('no journal identity on the runtime');
      for (const name of ['Science', 'Nature']) if (!identity.identify(name)) throw new Error(name + ' is not known to the registry');
      await bench.show('explore');
      const spans = [...bench.panel.querySelectorAll('.sc-paper-venue')];
      const bad = [], inked = [];
      for (const span of spans) {
        const known = identity.identify(String(span.textContent).trim());
        if (!known) continue;
        const ink = span.style.getPropertyValue('--j-ink-l');
        if (span.dataset.known !== '1' || !ink) bad.push(span.textContent);
        else inked.push(span.textContent);
      }
      try { await bench.toggle(false); } catch (ignored) {}
      if (bad.length) throw new Error('known journals without their ink: ' + [...new Set(bad)].slice(0, 5).join(' | '));
      return `${inked.length} of ${spans.length} venues in ink`;
    }));

    results.push(await attempt('every library-wide sweep reads real items', async () => {
      const got = await runtime.libraryItems(library);
      if (!Array.isArray(got) || !got.length) throw new Error('libraryItems returned ' + (got && got.length));
      const needing = await runtime.itemsNeedingSignals(library);
      const stragglers = await runtime.visibleRatingTagItems(library);
      const stars = await runtime.starTagItems(library);
      return `${got.length} items · ${needing.length} need signals · ${stragglers.length} rating tags · ${stars.length} star tags`;
    }));

    // Both plugins claim a place in the items toolbar. Whether either one is
    // actually there, and whether they can be told apart, is not something the
    // code can answer about itself.
    // What is actually in that toolbar, in order, so the button can be placed
    // beside the other tools rather than guessed at.
    // The language toggle, proved against the running application rather than
    // against the table on its own.
    results.push(await attempt('the panel speaks the chosen language', () => {
      const chosen = runtime.pref('language', 'en-US');
      const active = runtime.applyLocale();
      const samples = ['보유 문헌', '관계 그래프', '주석', '문헌을 하나 선택하세요.'];
      const shown = samples.map(text => runtime.t(text));
      if (active === 'en-US' && shown.every((text, i) => text === samples[i])) {
        throw new Error('English is selected but nothing is being translated');
      }
      if (active === 'ko-KR' && shown.some((text, i) => text !== samples[i])) {
        throw new Error('Korean is selected but text is being translated anyway');
      }
      const table = runtime.i18n._table();
      const size = Object.keys(table).length;
      const covered = samples.filter(text => table[text] !== undefined).length;
      return `설정 ${chosen} → ${active} · 사전 ${size}개 · 예: ${shown.slice(0, 2).join(' / ')}`
        + ` · 표본 ${covered}/${samples.length}`;
    }));

    // And how much of the interface the table actually reaches, counted rather
    // than guessed: an untranslated string still reads in Korean, so coverage
    // is a number to improve, not a breakage.
    results.push(await attempt('how much of the interface is translated', () => {
      const table = runtime.i18n._table();
      const labels = (runtime.columnDefinitions || []).map(row => row[1]);
      const tabs = (root.CustomStyleWorkbench?.TABS || []).map(row => row[1]);
      const wanted = [...labels, ...tabs].filter(Boolean);
      const missing = wanted.filter(text => /[가-힣]/.test(text) && table[text] === undefined);
      return `사전 ${Object.keys(table).length}개 · 열·탭 ${wanted.length}개 중 미번역 ${missing.length}`
        + (missing.length ? ` (${missing.slice(0, 4).join(', ')})` : '');
    }));

    results.push(await attempt('where the toolbar button sits', () => {
      if (!doc) throw new Error('no main window');
      const bar = doc.getElementById('zotero-items-toolbar');
      if (!bar) throw new Error('no items toolbar');
      return [...bar.children].map(child =>
        `${child.id || child.localName}${child.id === 'style-custom-workbench-button' ? '*' : ''}`).join(' > ');
    }));

    results.push(await attempt('both plugins have their own toolbar shortcut', () => {
      if (!doc) throw new Error('no main window');
      const bar = doc.getElementById('zotero-items-toolbar');
      if (!bar) throw new Error('no items toolbar');
      const ours = doc.getElementById('style-custom-workbench-button');
      const theirs = doc.getElementById('zotpop-toolbar-button');
      const missing = [!ours && 'Style Custom', !theirs && 'ZotPoP'].filter(Boolean);
      if (missing.length) throw new Error('no toolbar button for ' + missing.join(' and '));
      const image = button => String(button.getAttribute('image') || '');
      if (image(ours) === image(theirs)) throw new Error('both buttons use the same icon');
      const hidden = [ours, theirs].filter(button => button.hidden
        || (win.getComputedStyle && win.getComputedStyle(button).display === 'none'));
      if (hidden.length) throw new Error(`${hidden.length} toolbar button(s) are present but not visible`);
      return `${image(ours).split('/').pop()} + ${image(theirs).split('/').pop()}`;
    }));

    results.push(await attempt('a failed request is reported as a sentence, not a URL', () => {
      const failures = root.CustomStyleFailures;
      if (!failures) throw new Error('the failure translator did not load');
      const budget = Object.assign(new Error(
        'HTTP GET https://api.openalex.org/works?per_page=25&filter=author.id%3AA1 failed with status code 429'),
        {status: 429});
      const said = failures.describe(budget);
      if (/https?:\/\//.test(said)) throw new Error('still printing the URL: ' + said);
      if (!/OpenAlex/.test(said)) throw new Error('does not say which service: ' + said);
      return said.slice(0, 60) + '…';
    }));

    // Whether the figures on screen are the reader's own or the ones the archive
    // ships. Read-only, and it opens nothing.
    results.push(await attempt('where each journal table came from: the reader\'s own folder or the shipped archive', () =>
      journalLayerReport(runtime, {io: typeof IOUtils !== 'undefined' ? IOUtils : null,
      join: typeof PathUtils !== 'undefined' ? ((a, b) => PathUtils.join(a, b)) : null})));

    // What the Files column actually says, for one item of each kind. A verdict
    // that never reaches the cell is a verdict nobody sees.
    // How much of this library's own journal list gets a real colour, now that
    // the registry knows a publisher for nearly every JCR journal.
    results.push(await attempt('journal colours reach the library', async () => {
      const identity = runtime.journalIdentity;
      const size = identity._registrySize ? identity._registrySize() : 0;
      const venues = new Set();
      for (const item of await runtime.libraryItems(library)) {
        if (!runtime.isRegular(item)) continue;
        const venue = String(item.getField('publicationTitle') || '').trim();
        if (venue) venues.add(venue);
      }
      let exact = 0, rule = 0, publisher = 0, derived = 0;
      for (const venue of venues) {
        const id = identity.identify(venue);
        if (!id) { derived++; continue; }
        if (id.exact) exact++; else if (id.viaPublisher) publisher++; else if (id.known) rule++; else derived++;
      }
      if (!size) throw new Error('journal registry did not load');
      return `등록 저널 ${size} · 이 라이브러리 저널 ${venues.size}종: 브랜드색 ${exact} · 규칙 ${rule} · 출판사색 ${publisher} · 유도색 ${derived}`;
    }));

    results.push(await attempt('the files column says what the scan found', async () => {
      if (!doc) throw new Error('no main window');
      const findings = await runtime.attachmentFindings(library);
      const said = [];
      // The badge text, not the group heading: the column says "SI", which is
      // what publishers call it and what the user is looking for.
      for (const [label, rows] of [['SI', findings.supplementary],
                                   ['중복', findings.duplicate], ['다른 논문', findings.foreign]]) {
        if (!rows.length) { said.push(`${label} 0`); continue; }
        const item = await Zotero.Items.getAsync(Number(rows[0].id));
        // renderCell finds its item through the visible row, so a row has to
        // stand in for one. Borrowed and put straight back: the alternative is
        // changing what the user has selected in order to test a badge.
        const view = win.ZoteroPane && win.ZoteroPane.itemsView;
        if (!view || typeof view.getRow !== 'function') throw new Error('no item tree to render into');
        const original = view.getRow;
        let cell;
        try {
          view.getRow = () => ({ref: item});
          cell = runtime.renderCell('files', 0, runtime.value('files', item), {className: ''}, doc);
        } finally { view.getRow = original; }
        const text = String(cell.textContent || '');
        const shown = typeof runtime.t === 'function' ? runtime.t(label) : label;
        if (!text.includes(label) && !text.includes(shown)) throw new Error(`${label}: the cell reads "${text}"`);
        said.push(`${label} ${rows.length} -> "${text}"`);
      }
      return said.join(' · ');
    }));

    // The citation map and the affiliation column share one sweep, so one check
    // reports how far it has got.
    results.push(await attempt('the citation record behind the map', async () => {
      const works = Object.values(runtime.paperWorks());
      const stale = staleRows(Object.keys(runtime.paperWorks()), key => {
        const at = key.indexOf(':');
        let item = null;
        try { item = Zotero.Items.getByLibraryAndKey(Number(key.slice(0, at)), key.slice(at + 1)); } catch (ignored) { item = null; }
        return !!item && !item.deleted;
      });
      if (stale.length) throw new Error(`휴지통에 있거나 사라진 논문의 기록이 ${stale.length}건 남아 집계에 섞임 (${stale.slice(0, 3).join(', ')}) — 다음 시작 때 정리됩니다`);
      const withRefs = works.filter(work => Array.isArray(work.references) && work.references.length);
      const references = withRefs.reduce((n, work) => n + work.references.length, 0);
      const institutions = Object.values(runtime.institutionTable());
      const ranked = institutions.filter(row => row.hIndex > 0);
      return `조회한 논문 ${works.length} · 참고문헌 있는 논문 ${withRefs.length} · 참고문헌 ${references}건`
        + ` · 기관 ${institutions.length} (h-index 있음 ${ranked.length})`;
    }));

    results.push(await attempt('the affiliation column has something to say', async () => {
      if (!doc) throw new Error('no main window');
      const all = await runtime.libraryItems(library);
      const papers = all.filter(item => runtime.isRegular(item));
      const known = papers.map(item => runtime.affiliationOf(item)).filter(Boolean);
      if (!known.length) return '아직 조회 전 (인용 목록 가져오기를 실행하세요)';
      const international = known.filter(row => row.international).length;
      const tiered = known.filter(row => row.tier).length;
      const sample = known.find(row => row.first && row.first.institution);
      return `${known.length}편 · 국제공동 ${international} · 기관 등급 있음 ${tiered}`
        + (sample ? ` · 예: ${sample.first.institution}${sample.first.country ? ' (' + sample.first.country + ')' : ''}` : '');
    }));

    results.push(await attempt('what the attachment scan found', async () => {
      const found = await runtime.attachmentFindings(library);
      const orphan = found.orphan || [];
      const placed = orphan.filter(row => row.home && row.home.id).length;
      return `보충자료 ${found.supplementary.length} · 중복 ${found.duplicate.length}`
        + ` · 다른 논문 ${found.foreign.length} · 첨부 없음 ${found.missing.length}`
        + ` · 보충자료만 ${orphan.length} (원논문 찾음 ${placed})`
        + (found.unread ? ` · 미판별 ${found.unread}` : '');
    }));

    // Latest work, read back from the real library. Read-only; nothing opens.
    results.push(await attempt('JCR impact factors win over publisher pages', () => {
      const out = jcrPrecedence(runtime.catalog, records => runtime.journalTools.create(records), value => runtime.journalTools.name(value));
      if (out.losses.length) throw new Error('a non-JCR figure won: ' + out.losses.slice(0, 5).join(' | '));
      return `JCR와 출판사 페이지에 모두 있는 저널 ${out.both}종 · JCR 값 채택 ${out.wins.length} · 판정 보류 ${out.undecided}`
        + (out.wins.length ? ' · 예: ' + out.wins.slice(0, 3).join(', ') : '');
    }));

    results.push(await attempt('followed authors\' unverified news', () => {
      const rows = runtime.watchedAuthors();
      const held = rows.map(row => ({name: row.name || row.id, n: (row.unverified || []).length})).filter(row => row.n);
      const total = held.reduce((n, row) => n + row.n, 0);
      held.sort((a, b) => b.n - a.n);
      return `확인 필요 ${total}편 (저자 ${held.length}명)` + (held.length ? ' · ' + held.slice(0, 3).map(row => `${row.name} ${row.n}`).join(', ') : '');
    }));

    results.push(await attempt('the API ZotPoP calls exists', () => {
      const names = ['queueForReading', 'isQueued', 'watchAuthor', 'watchedAuthors', 'state', 'paperWorks'];
      const missing = missingMembers(Zotero.StyleCustom, names);
      if (missing.length) throw new Error('Zotero.StyleCustom lacks: ' + missing.join(', '));
      return names.join(', ');
    }));

    // A finding about the reader's own tags is reported, not failed: nothing in the plugin is wrong, and a step
    // that stays red until tags are edited by hand is noise. The 정리 list in the panel holds the repair buttons;
    // only the repair run fixes them here.
    results.push(await attempt('reading status agrees with tags', async () => {
      const rows = all.map(item => ({id: item.key || item.id, numeric: item.id, tags: item.getTags(), status: runtime.state(item).status, seconds: runtime.state(item).seconds}));
      const bad = statusContradictions(rows);
      if (!bad.length) return `${all.length}편 중 모순 0건`;
      const ids = rows.filter(row => bad.includes(row.id)).map(row => row.numeric);
      if (repair) {
        const out = await runtime.fixStatusTags(ids);
        return `${bad.length}건 발견 → 표시 중인 상태만 남기고 정리 ${out.fixed}건 (${bad.slice(0, 5).join(', ')})`;
      }
      return `${bad.length}건 발견 — 라이브러리 정리에 나열됨 (${bad.slice(0, 5).join(', ')})`;
    }));

    results.push(await attempt('corresponding authors are counted once', () => {
      const works = Object.values(runtime.paperWorks()).filter(work => work && !work.missing);
      return requireNoDuplicatePeople(works, runtime.peopleCleaned || 0);
    }));

    results.push(await attempt('followed authors\' stored news went through the classifier', () => {
      const rows = runtime.watchedAuthors();
      const unclassified = newsWithoutClassification(rows);
      if (unclassified.length) throw new Error(`placesSeen도 미분류 표시도 없이 news만 있는 관심 저자 ${unclassified.length}명 (동명이인 검사를 거치지 않음): ${unclassified.slice(0, 5).join(', ')}`);
      const loose = rows.reduce((n, row) => n + (row.news || []).filter(work => work && work.unclassified).length, 0);
      return `${rows.length}명 · 미분류 논문 ${loose}편 (다음 조회 때 확인)`;
    }));

    results.push(await attempt('followed authors\' news lists no paper twice', () => {
      const twins = rowsWithDuplicateNews(runtime.watchedAuthors(), list => runtime.dedupeNews(list));
      if (twins.length) throw new Error(`중복 논문이 남은 관심 저자 ${twins.length}명: ${twins.slice(0, 5).join(', ')}`);
      return 'ok';
    }));

    results.push(await attempt('standalone attachments carry no rating tag', async () => {
      const rows = [];
      for (const item of await runtime.libraryItems(library)) {
        let regular = false;
        try { regular = runtime.isRegular(item); } catch (ignored) { regular = false; }
        if (regular) continue;
        rows.push({id: item.id, key: item.key, regular: false, hasParent: !!(item.parentItemID ?? item.parentID), tags: item.getTags ? item.getTags() : []});
      }
      const orphans = orphanRatingTags(rows);
      if (!orphans.length) return '없음';
      if (repair) {
        const out = await runtime.removeOrphanRatingTags(rows.filter(row => orphans.includes(row.key || row.id)).map(row => row.id));
        return `${orphans.length}건 발견 → 태그 삭제 ${out.removed}건 (${orphans.slice(0, 5).join(', ')})`;
      }
      return `${orphans.length}건 발견 — 라이브러리 정리에 나열됨 (${orphans.slice(0, 5).join(', ')}) · 읽기 전용 확인, 지우지 않았습니다`;
    }));

    results.push(await attempt('the panel reports what is still empty', async () => {
      const pending = await runtime.backfillPending(library);
      return `signals ${pending.signals} · journals ${pending.journals} · authors ${pending.authors}`;
    }));

    results.push(await attempt('every citation style renders', () => {
      const item = all.find(paper => paper.getField('title'));
      if (!item) throw new Error('no paper with a title');
      const record = runtime.bibliographyRecord(item);
      const out = [];
      const F = runtime.citationFormats;
      for (const style of [...F.PANEL_STYLES, ...F.EXPORTS]) {
        let text = '';
        if (style.key === 'bibtex') text = F.bibtex(record);
        else if (style.key === 'ris') text = F.ris(record);
        else if (style.key === 'endnote') text = F.endnote(record);
        else text = F.format(style.key, record);
        if (!String(text).trim()) throw new Error(style.label + ' produced nothing');
        out.push(style.label);
      }
      return out.join(', ');
    }));

    // The dialog once shipped with every row overlapping, because a <button>
    // does not grow around wrapped content in Gecko and no Node test could see
    // it. Opening it for real is the only check that means anything.
    results.push(await attempt('the citation dialog opens with usable rows', async () => {
      if (!win) throw new Error('no main window');
      const item = all[0];
      if (!item) throw new Error('empty library');
      const backdrop = await runtime.citationPanel(win, [item]);
      const rows = [...backdrop.querySelectorAll('.sc-cite-row, [role=button]')];
      const empty = rows.filter(row => !String(row.textContent || '').trim()).length;
      const boxes = rows.map(row => row.getBoundingClientRect && row.getBoundingClientRect());
      // Rows that overlap vertically are the exact failure that shipped before.
      let overlaps = 0;
      for (let i = 1; i < boxes.length; i++) {
        const a = boxes[i - 1], b = boxes[i];
        if (a && b && a.height && b.height && b.top < a.bottom - 1) overlaps++;
      }
      const closeButton = backdrop.querySelector('.sc-cite-close');
      if (closeButton) closeButton.click(); else backdrop.remove();
      if (!rows.length) throw new Error('no rows');
      if (empty) throw new Error(`${empty} rows produced no text`);
      if (overlaps) throw new Error(`${overlaps} rows overlap the one above`);
      return `${rows.length} rows, none empty, none overlapping`;
    }));

    /* The rating lives in Extra. The default run only reads it: writing the
       value an item already holds is not a no-op on one that still carries a
       legacy star tag (the tag goes and Extra gains a line), so the write that
       drives the whole transaction is a repair step, asked for by name. */
    results.push(await attempt('a rating is read from Extra without writing', async () => {
      const item = all.find(paper => runtime.canEdit(paper) && runtime.state(paper).rating > 0)
        || all.find(paper => runtime.canEdit(paper));
      if (!item) throw new Error('nothing editable');
      const rating = runtime.state(item).rating;
      if (!Number.isFinite(rating) || rating < 0 || rating > 5) throw new Error(`rating out of range: ${rating}`);
      const tags = (item.getTags() || []).map(tag => tag.tag || tag);
      if (tags.some(tag => /^style-custom:rating:/.test(tag))) throw new Error('rating tag is still written');
      return `rating ${rating} · extra ${JSON.stringify(String(item.getField('extra') || '')).slice(0, 60)}`;
    }));

    results.push(await attempt('rating tags left in the library', async () => {
      const stragglers = await runtime.visibleRatingTagItems(library);
      return `${stragglers.length} papers still carry one`;
    }));

    results.push(await attempt('the reading history is in this plugin', () => {
      const entries = Object.values(runtime.cache.items || {}).filter(entry => entry && entry.seconds > 0);
      const hours = entries.reduce((sum, entry) => sum + entry.seconds, 0) / 3600;
      return `${entries.length} papers · ${hours.toFixed(1)} h`;
    }));

    results.push(await attempt('the watchlist is readable and ordered', () => {
      const watched = runtime.watchedAuthorsByNews();
      const withNews = watched.filter(row => row.news && row.news.length);
      return `${watched.length} followed · ${withNews.length} with news · limit ${runtime.WATCH_LIMIT}`;
    }));

    results.push(await attempt('the follow limit is known', () => {
      const limit = runtime.WATCH_LIMIT;
      if (!Number.isFinite(limit) || limit < 1) throw new Error('no follow limit');
      return `${runtime.watchedAuthors().length} followed of ${limit}`;
    }));

    /* What the outside services are told about this caller.

       Leaving the address blank used to fail this check, which made it
       permanently red for anyone who had decided not to give one -- and a check
       that is always red is a check nobody reads. Supplying an address is a
       choice about publishing it, not a setting that is wrong when unset, so an
       empty one is reported rather than complained about. A key that is missing
       is a different matter: the daily allowance without one is about ten
       requests, which does stop the sweeps working. */
    results.push(await attempt('contact details reach the APIs', () => {
      const options = runtime.discoverOptions();
      const bits = [];
      bits.push(options.apiKey ? `OpenAlex key ok (${String(options.apiKey).length} chars)` : 'NO OPENALEX KEY');
      bits.push(options.email
        ? `mailto set (polite pool)`
        : 'mailto 없음 — 익명 대기열을 씁니다. 설정 → 연락 이메일에 주소를 넣으면 빨라집니다.');
      if (!options.apiKey) throw new Error(bits.join(' · ') + ' · 키 없이는 하루 약 10건입니다');
      return bits.join(' · ');
    }));

    results.push(await attempt('patents: the USPTO key, if any, is accepted', async () => {
      const key = runtime.patentsKey();
      if (!key) return 'no USPTO key set — the patents tier is off. Free at data.uspto.gov (MyUSPTO).';
      if (!network) return `key set (${key.length} chars) · not tried offline`;
      const [row] = runtime.watchedAuthors();
      if (!row) return `key set (${key.length} chars) · no followed author to try`;
      const payload = await runtime.discoverJSON(runtime.patentTools.searchURL(row.name), {headers: runtime.patentTools.headers(key)});
      const found = runtime.patentTools.readPatents(payload);
      const mine = found.filter(patent => runtime.patentTools.matchesInventor(patent, row.name));
      return `${row.name}: ${found.length} answered · ${mine.length} match the inventor` + (mine[0] ? ` · e.g. ${mine[0].id} ${mine[0].title.slice(0, 50)}` : '');
    }));

    if (network) {
      results.push(await attempt('Crossref answers for real papers', async () => {
        const sample = withDOI.slice(0, 3);
        if (!sample.length) throw new Error('no paper with a DOI');
        const seen = [];
        for (const item of sample) {
          const {signals, reason} = await runtime.fetchPaperSignals(item);
          seen.push(reason === 'ok' ? (signals.status + (signals.partial ? '(partial)' : '')) : reason);
        }
        return seen.join(', ');
      }));

      results.push(await attempt('OpenAlex answers for a real journal', async () => {
        const item = all.find(paper => runtime.journalRecord(paper).issn || runtime.journalRecord(paper).name);
        if (!item) throw new Error('no journal on any paper');
        const record = runtime.journalRecord(item);
        const hit = await runtime.fetchJournalMetric(record);
        if (!hit) throw new Error('no answer for ' + record.name);
        return `${record.name} -> ${hit.citedness === null ? 'not indexed' : '~' + hit.citedness}`;
      }));

      results.push(await attempt('the watchlist sweep reaches OpenAlex', async () => {
        const watched = runtime.watchedAuthors();
        if (!watched.length) return 'nobody followed; skipped';
        const url = runtime.discoverTools.watchedWorksURL(watched.slice(0, 50).map(row => row.id),
          Object.assign({since: '2026-01-01'}, runtime.discoverOptions()));
        if (!url) throw new Error('no url built');
        const payload = await runtime.discoverJSON(url);
        const works = runtime.discoverTools.readWorks(payload);
        return `${works.length} works for ${Math.min(50, watched.length)} authors in one request`;
      }));
    }

    // Asked for explicitly, because these change the user's library rather than
    // reading it: the rating migration they asked for, and the sweep that fills
    // the three columns that have been empty since the day they shipped.
    if (repair) {
      results.push(await attempt('a rating round-trips through Extra', async () => {
        const item = all.find(paper => runtime.canEdit(paper) && runtime.state(paper).rating > 0)
          || all.find(paper => runtime.canEdit(paper));
        if (!item) throw new Error('nothing editable');
        const before = runtime.state(item).rating;
        const extraBefore = String(item.getField('extra') || '');
        await runtime.edit([item], {rating: before});
        const after = runtime.state(item).rating;
        const tags = (item.getTags() || []).map(tag => tag.tag || tag);
        if (after !== before) throw new Error(`rating changed ${before} -> ${after}`);
        if (tags.some(tag => /^style-custom:rating:/.test(tag))) throw new Error('rating tag is still written');
        const expected = runtime.model.updateExtra(extraBefore, {rating: before});
        const extraAfter = String(item.getField('extra') || '');
        if (extraAfter !== expected) throw new Error(`extra mismatch: ${JSON.stringify(extraAfter)}`);
        return `rating ${before} kept · extra ${JSON.stringify(extraAfter).slice(0, 60)}`;
      }));
        results.push(await attempt('following one more author is possible (repair: writes and removes a probe)', async () => {
          const probe = 'A999999999';
          const had = runtime.watchedAuthors().some(row => row.id === probe);
          if (had) return 'probe already present; skipped';
          await runtime.watchAuthor({id: probe, name: 'Self-check probe', institution: ''});
          const added = runtime.watchedAuthors().some(row => row.id === probe);
          await runtime.unwatchAuthor(probe);
          const gone = !runtime.watchedAuthors().some(row => row.id === probe);
          if (!added) throw new Error('could not add');
          if (!gone) throw new Error('could not remove');
          return `added and removed at ${runtime.watchedAuthors().length} followed`;
        }));
      results.push(await attempt('rating tags moved to Extra', async () => {
        const stragglers = await runtime.visibleRatingTagItems(library);
        if (!stragglers.length) {
          const stray = await runtime.moveStrayRatingTags(library);
          return `no papers left · attachments: ${stray.moved} lifted, ${stray.alreadyRated} already rated, ${stray.orphans} standalone left alone`;
        }
        const {fixed, skipped} = await runtime.hideRatingTags(stragglers);
        const stray = await runtime.moveStrayRatingTags(library);
        const after = await runtime.visibleRatingTagItems(library);
        if (after.length) throw new Error(`${after.length} papers still carry a rating tag`);
        return `${fixed} papers moved${skipped ? `, ${skipped} not editable` : ''}`
          + ` · attachments: ${stray.moved} lifted to their paper, ${stray.alreadyRated} already rated, ${stray.orphans} standalone left alone`;
      }));
    }
    if (fill) {
      results.push(await attempt('the backfill runs over the whole library', async () => {
        const report = await runtime.runBackfill({libraryID: library});
        const bits = [];
        if (report.signals) bits.push(`signals ok ${report.signals.ok} · none ${report.signals['not-found']} · err ${report.signals.error}` + (report.signals.partialOnly ? ` · partial ${report.signals.partialOnly}` : ''));
        if (report.journals) bits.push(`journals found ${report.journals.found} · missing ${report.journals.missing}` + (report.journals.profiles ? ` · profiles filled ${report.journals.profiles.filled}/${report.journals.profiles.journals}` : ''));
        if (report.authors) bits.push(`authors ${report.authors.authors} · with news ${report.authors.withNews} · works ${report.authors.works} · records ${report.authors.profiles ?? '-'}`);
        if (report.patents) bits.push(report.patents.skipped === 'no-key' ? 'patents skipped (no USPTO key)' : `patents checked ${report.patents.checked} · with patents ${report.patents.withPatents} · new ${report.patents.fresh}` + (report.patents.unauthorized ? ' · KEY REFUSED' : ''));
        if (report.budgetGone) bits.push('stopped: OpenAlex budget spent');
        return bits.join(' | ') || 'nothing to do';
      }));
      results.push(await attempt('what the retraction column now shows', async () => {
        const counts = {};
        let partial = 0;
        for (const item of all) {
          const found = runtime.signalsOf(item);
          if (!found) continue;
          counts[found.status] = (counts[found.status] || 0) + 1;
          if (found.partial) partial++;
        }
        return JSON.stringify(counts) + (partial ? ` · ${partial} partial` : '');
      }));
    }

    if (shots) results.push(await attempt('pictures of the panel for the README, taken off the hidden window', async () => {
      /* drawWindow paints from layout, so a window hidden from the screen still
         yields its picture. Nothing is brought forward. */
      const state = runtime.windows.get(win), bench = state && state.workbench;
      if (!bench) throw new Error('workbench not attached');
      const dir = PathUtils.join(Zotero.DataDirectory.dir, 'style-custom-shots');
      await IOUtils.makeDirectory(dir, { ignoreExisting: true });
      try { win.resizeTo(1720, 1080); } catch (ignored) {}
      // Zotero's own banners (upgrade, sync, Word plugin) are not the subject.
      for (const el of win.document.querySelectorAll('#post-upgrade-banner, #mac-word-plugin-install-banner, #retracted-items-banner, #file-renaming-banner-container, [id*="sync-reminder"], notification-message, notification')) { el.hidden = true; el.style.display = 'none'; }
      const dismiss = () => { for (const b of bench.panel.querySelectorAll('.sc-welcome button, .sc-notice button')) if (/Got it|Later|알겠어요|나중에/.test(b.textContent)) b.click(); };
      const shoot = async (name, target = win) => {
        await new Promise(resolve => win.setTimeout(resolve, 1200));
        const scale = 2, w = target.innerWidth, h = target.innerHeight;
        const canvas = win.document.createElementNS('http://www.w3.org/1999/xhtml', 'canvas');
        canvas.width = w * scale; canvas.height = h * scale;
        const ctx = canvas.getContext('2d'); ctx.scale(scale, scale);
        ctx.drawWindow(target, 0, 0, w, h, '#ffffff');
        const data = canvas.toDataURL('image/png').split(',')[1];
        await IOUtils.write(PathUtils.join(dir, name + '.png'), Uint8Array.from(atob(data), c => c.charCodeAt(0)));
        return `${name} ${w}×${h}`;
      };
      const library = Zotero.Libraries.userLibraryID;
      const all = (await Zotero.Items.getAll(library)).filter(item => item.isRegularItem && item.isRegularItem());
      const byTitle = part => all.find(item => String(item.getField('title')).includes(part));
      const one = byTitle('dual-RNA-guided') || all[0];
      const three = [one, byTitle('Programmable editing of a target base'), byTitle('Search-and-replace')].filter(Boolean);
      const select = async items => { try { await win.ZoteroPane.selectItems(items.map(i => i.id)); } catch (ignored) {} await new Promise(resolve => win.setTimeout(resolve, 400)); };
      bench.state.scope = 'library';
      const taken = [];
      try { await bench.toggle(false); } catch (ignored) {}
      try { await runtime.useColumns(win); } catch (ignored) {}
      await new Promise(resolve => win.setTimeout(resolve, 500));
      // The columns the README talks about, and only those, at widths that read.
      let columnsNote = '';
      try {
        const tree = win.ZoteroPane.itemsView.tree, cols = tree._columns._columns || [];
        // A plugin column's key in the tree is the one registration handed back, not its name.
        const key = name => (runtime.featureColumns && runtime.featureColumns.get(name)) || name;
        const widths = {title: 430, firstCreator: 150, year: 56, journalMark: 120, if: 60, citations: 130, status: 90, rating: 84, time: 80, files: 70, correspondingInstitution: 220};
        const keep = new Set(Object.keys(widths).map(key)); keep.add(key('more')); // the narrow actions column stays where the user keeps it
        cols.forEach((column, index) => { const want = keep.has(column.dataKey); if (!!column.hidden === want) tree._columns.toggleHidden(index); });
        await new Promise(resolve => win.setTimeout(resolve, 300));
        const present = new Set(cols.map(c => c.dataKey));
        tree._columns.onResize(Object.fromEntries(Object.entries(widths).map(([name, width]) => [key(name), width]).filter(([k]) => present.has(k))), true);
        await new Promise(resolve => win.setTimeout(resolve, 300));
        columnsNote = 'visible: ' + cols.filter(c => !c.hidden).map(c => c.dataKey).join(',');
      } catch (error) { columnsNote = 'columns failed: ' + (error.message || error); }
      try { await win.ZoteroPane.collectionsView.selectLibrary(library); } catch (ignored) {}
      await select(one ? [one] : []);
      taken.push(await shoot('library'));
      await select([]);
      const plan = [['explore', []], ['related', [one]], ['authors', [one]], ['journals', []], ['annotations', [one]], ['graph', []], ['collections', []], ['reading', []], ['matrix', three]];
      for (const [tab, items] of plan) {
        try {
          await select(items.filter(Boolean));
          bench.state.scope = 'library';
          await bench.show(tab); if (!bench.docked()) { try { bench.dock(); } catch (ignored) {} }
          dismiss();
          if (tab === 'related') {
            // The reading order takes five or six requests; wait for its rows,
            // not a fixed time, so the picture is of the result.
            for (let waited = 0; waited < 15000 && !bench.panel.querySelector('.sc-path-row, .sc-hit'); waited += 250) {
              await new Promise(resolve => win.setTimeout(resolve, 250));
            }
            await new Promise(resolve => win.setTimeout(resolve, 400));
          } else await new Promise(resolve => win.setTimeout(resolve, tab === 'authors' ? 6000 : 800));
          taken.push(await shoot(tab));
        } catch (error) { taken.push(`${tab} failed: ${error.message || error}`); }
      }
      try { await bench.toggle(false); } catch (ignored) {}
      // ZotPoP, in its own tab: one search on an open source, then its picture.
      try {
        const zotpop = Zotero.ZotPoP;
        if (zotpop && typeof zotpop.openSearch === 'function') {
          const tabID = zotpop.openSearch(win, {keywords: 'CRISPR base editing'});
          await new Promise(resolve => win.setTimeout(resolve, 2500));
          const browser = win.document.getElementById(tabID)?.querySelector('browser');
          const cw = browser?.contentWindow, cd = cw?.document;
          if (!cd) throw new Error('ZotPoP tab has no document');
          const source = cd.getElementById('source'); if (source) { source.value = 'openalex'; source.dispatchEvent(new cw.Event('change', {bubbles: true})); }
          const keywords = cd.getElementById('keywords'); if (keywords && !keywords.value) keywords.value = 'CRISPR base editing';
          const max = cd.getElementById('maxResults'); if (max) max.value = '60';
          cd.getElementById('search-btn')?.click();
          for (let i = 0; i < 60; i++) { await new Promise(resolve => win.setTimeout(resolve, 1000)); if ((cd.getElementById('results-body')?.children.length || 0) >= 20) break; }
          await new Promise(resolve => win.setTimeout(resolve, 1500));
          taken.push(await shoot('zotpop'));
          try { win.Zotero_Tabs.close(tabID); } catch (ignored) {}
        }
      } catch (error) { taken.push('zotpop failed: ' + (error.message || error)); }
      return taken.join(' · ') + ' · ' + columnsNote + ' → ' + dir;
    }));

    /* The reader panel (listen, summary, chat, translation) on whatever readers are open: measured, never pressed. The probe
       opens the panel for a moment, reads sizes, colours and overflow on each tab, checks that every button declares what it
       does (data-safe / data-opens / data-writes), that the PDF view is beside the panel and not under it, and that page 1
       extracts through pdf.js; then it puts the panel back. It does not call the speaker, an AI or a translator, and while it
       runs nothing is persisted (no tab, no .struct file) and no summary starts by itself. */
    results.push(await attempt('the reader panel lays out on an open reader and presses nothing', async () => {
      if (!runtime.readerAssist || typeof runtime.readerAssist.probeAll !== 'function') throw new Error('the reader panel is not loaded');
      const probes = await runtime.readerAssist.probeAll();
      if (!probes.length) return 'no PDF reader is open, so there is nothing to measure';
      const problems = probes.flatMap(p => p.problems.map(x => `reader ${p.reader}: ${x}`));
      if (problems.length) throw new Error(problems.slice(0, 6).join(' ; ') + (problems.length > 6 ? ` ; and ${problems.length - 6} more` : ''));
      // Also checked per reader: the PDF view ends where the panel begins (never under it), the player, filter and tab rows
      // fit their cards, and page 1 is read through pdf.js with positions (no plain-text fallback), without writing the cache.
      const pages = probes.map(p => p.extraction ? `${p.extraction.sentences} sentences/${p.extraction.rects} with positions` : 'no extraction').join(', ');
      return `${probes.length} reader(s), ${probes.reduce((n, p) => n + p.checked, 0)} elements measured on three tabs, no overlap with the PDF, page 1 extracted: ${pages}, player ${probes.map(p => p.player).join('/')}`;
    }));

    // Last, so the probe above measured only the readers the user had open, and nothing below shares its time.
    const live = await readerCheck(Zotero, runtime, {reader, readerAI, readerKey});
    if (live) results.push(live);

    const passed = results.filter(row => row.pass).length;
    return {
      version: runtime.version, when: new Date().toISOString(),
      passed, failed: results.length - passed, results
    };
  }

  /* The sweep presses ONLY buttons the workbench marked data-safe="view": tab and view switches, disclosure,
     "more"/"less", focus. Everything else is left alone whatever its label, language or other attributes, so a new
     button that writes is safe until someone deliberately marks it. data-writes / data-opens stay as documentation. */
  function safeButtons(panel) {
    return [...panel.querySelectorAll('.sc-body button[data-safe="view"]')]
      .filter(b => !b.disabled && !b.hidden && b.getAttribute('data-safe') === 'view' && b.textContent.trim());
  }
  async function sweepSafeButtons({bench, runtime, tabs, wait, limit = 12}) {
    const jsError = /TypeError|ReferenceError|RangeError|is not a function|Cannot read|Cannot set|undefined|NaN/;
    const broken = []; let pressed = 0;
    // Some view switches remember the choice as the panel preference: whatever a press saved is put back, only if it changed.
    const savedUI = JSON.parse(JSON.stringify(runtime.cache.workbenchUI || {}));
    /* Failing spies on the plugin's own save and open paths, live only while a button is
       being pressed: a call is recorded and swallowed, so a view button that writes the data
       file, edits a paper or opens something fails this step without doing it. (Zotero's own
       objects are left alone: swallowing a write there would lose someone else's.) */
    const violations = [];
    let pressing = false;
    const restores = [];
    const spy = (owner, name, label) => {
      if (!owner || typeof owner[name] !== 'function') return;
      const real = owner[name], own = Object.prototype.hasOwnProperty.call(owner, name);
      owner[name] = function (...args) {
        if (!pressing) return real.apply(this, args);
        violations.push(label + '.' + name);
        return Promise.resolve();
      };
      restores.push(() => { if (own) owner[name] = real; else delete owner[name]; });
    };
    for (const name of ['flush', 'edit', 'importWork', 'watchAuthor', 'unwatchAuthor', 'queueForReading', 'resolveNamesake', 'moveStrayRatingTags', 'hideRatingTags']) spy(runtime, name, 'runtime');
    spy(runtime.storage, 'write', 'storage');
    const service = runtime.libraryService;
    if (service) {
      const verbs = /^(save|set|add|remove|create|trash|delete|rename|open|move|relate|unrelate|restore|merge|import|index|update|apply|replace|write|put|drop|extract|attach|link|unlink|synthesis|memoTo|resolve|accept|reject)/i;
      const names = new Set();
      for (let o = service; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) for (const name of Object.getOwnPropertyNames(o)) if (name !== 'constructor') names.add(name);
      for (const name of names) if (verbs.test(name)) spy(service, name, 'library');
    }
    for (const tab of tabs) {
      try { await bench.show(tab); } catch (error) { broken.push(tab + ' · show → ' + (error.message || error)); continue; }
      const seen = new Set();
      for (const b of safeButtons(bench.panel).filter(b => { const k = b.textContent.trim(); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, limit)) {
        const label = b.textContent.trim();
        if (!b.isConnected) continue;
        const before = violations.length;
        pressing = true;
        try { b.click(); pressed++; } catch (error) { pressing = false; broken.push(`${tab} · ${label} → ${error.message || error}`); continue; }
        try { await wait(60); } finally { pressing = false; }
        if (violations.length > before) broken.push(`${tab} · ${label} → tried to write or open: ${[...new Set(violations.slice(before))].join(', ')}`);
        const status = bench.panel.querySelector('.sc-status');
        if (status && status.dataset.error === 'true' && jsError.test(status.textContent)) broken.push(`${tab} · ${label} → ${status.textContent.slice(0, 80)}`);
        if (bench.state.tab !== tab) { try { await bench.show(tab); } catch (ignored) {} }
      }
    }
    try { await bench.toggle(false); } catch (ignored) {}
    for (const undo of restores.reverse()) { try { undo(); } catch (ignored) {} }
    if (JSON.stringify(savedUI) !== JSON.stringify(runtime.cache.workbenchUI || {})) { runtime.cache.workbenchUI = savedUI; runtime.dirty = true; }
    return {pressed, broken};
  }

  /* The press for scrollKeepCheck: a data-safe="view" control already pressed (aria-pressed="true"), so pressing it
     again redraws the same view. Chosen from safeButtons, the allowlist, and nothing else. */
  function samePressButton(panel) {
    return safeButtons(panel).find(b => b.getAttribute('aria-pressed') === 'true' && b.getClientRects?.().length) || null;
  }
  async function scrollKeepCheck({bench, runtime, tabs = ['graph', 'explore', 'journals'], wait}) {
    const checked = [], lost = [];
    const savedUI = JSON.parse(JSON.stringify(runtime.cache.workbenchUI || {}));
    const keyed = '[data-item-id],[data-node-id],[data-author-id],[data-annotation-id],[data-key],[data-venue],h2,h3,h4';
    const keyOf = el => el.getAttribute('data-item-id') || el.getAttribute('data-node-id') || el.getAttribute('data-author-id') || el.getAttribute('data-annotation-id') || el.getAttribute('data-key') || el.getAttribute('data-venue') || ('h:' + String(el.textContent || '').trim().slice(0, 80));
    const marks = body => {
      const top = body.getBoundingClientRect().top, out = [];
      for (const el of body.querySelectorAll(keyed)) {
        const r = el.getBoundingClientRect(); if (!r.height) continue;
        if (r.top >= top + body.clientHeight) break; if (r.top < top) continue;
        out.push([keyOf(el), r.top - top]); if (out.length >= 8) break;
      }
      return out;
    };
    try {
      for (const tab of tabs) {
        try { await bench.show(tab); } catch (error) { lost.push(tab + ' · show → ' + (error.message || error)); continue; }
        await wait(400);
        const body = bench.panel.querySelector('.sc-body');
        const max = body ? body.scrollHeight - body.clientHeight : 0;
        if (!body || max < 120) { checked.push(`${tab}: too short (${Math.max(0, max)}px)`); continue; }
        body.scrollTop = Math.round(max / 2); await wait(80);
        const before = body.scrollTop, seen = marks(body);
        const press = samePressButton(bench.panel);
        const how = press ? (press.getAttribute('aria-label') || press.textContent.trim()).slice(0, 30) : 'render()';
        if (press) press.click(); else await bench.render();
        await wait(700);
        if (bench.state.tab !== tab) { checked.push(`${tab}: ${how} changed tab, skipped`); continue; }
        const after = body.scrollTop, now = body.scrollHeight - body.clientHeight;
        const top = body.getBoundingClientRect().top;
        const held = seen.some(([key, offset]) => { const el = [...body.querySelectorAll(keyed)].find(e => keyOf(e) === key); return el && Math.abs(el.getBoundingClientRect().top - top - offset) <= 4; });
        if (Math.abs(after - before) <= 4 || held || (after < before && after >= now - 4)) checked.push(`${tab}: ${how} kept ${before}→${after}`);
        else lost.push(`${tab}: ${how} moved ${before}→${after}`);
      }
    } finally {
      try { await bench.toggle(false); } catch (ignored) {}
      if (JSON.stringify(savedUI) !== JSON.stringify(runtime.cache.workbenchUI || {})) { runtime.cache.workbenchUI = savedUI; runtime.dirty = true; }
    }
    return {checked, lost};
  }

  const api = {run, readerCheck, safeButtons, sweepSafeButtons, samePressButton, scrollKeepCheck, journalLayerReport, jcrPrecedence, statusContradictions, orphanRatingTags, newsWithoutClassification, rowsWithDuplicateNews, worksWithDuplicatePeople, requireNoDuplicatePeople, staleRows, planCoverage, moreButtonProblems, missingMembers};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.CustomStyleSelfCheck = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
