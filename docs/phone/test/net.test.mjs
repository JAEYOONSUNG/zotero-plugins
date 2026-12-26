/* Waiting out a busy server, and keeping a change until there is signal for it. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {withRetry, waitFor, isOffline, mergeQueue, RETRYABLE,
        isRefused, needsKey, shouldHold, noSignal, wasNotMade} from '../net.js';

const answer = (status, headers = {}) => new Response('', {status, headers});
const noSleep = () => Promise.resolve();
const steady = {jitter: () => 0};

test('a busy server is waited out and the answer that arrives is the one returned', async () => {
  let n = 0;
  const waits = [];
  const response = await withRetry(() => { n++; return Promise.resolve(answer(n < 3 ? 429 : 200)); },
    {sleep: noSleep, onWait: ms => waits.push(ms), ...steady});
  assert.equal(response.status, 200);
  assert.equal(n, 3);
  assert.deepEqual(waits, [700, 1400], 'each wait is twice the last');
});

test('Zotero saying how long to wait is believed over any guess', () => {
  assert.equal(waitFor(answer(429, {'Retry-After': '9'}), 0, steady), 9000);
  assert.equal(waitFor(answer(503, {Backoff: '4'}), 5, steady), 4000);
  assert.equal(waitFor(answer(429), 9, steady), 20000, 'and the wait has a ceiling');
  assert.equal(waitFor(answer(429, {'Retry-After': '0'}), 3, steady), 0, 'come back now means now');
  assert.ok(waitFor(answer(429, {'Retry-After': 'soon'}), 0, steady) > 0, 'nonsense falls back to the doubling');
});

test('an answer that is not going to get better is handed back at once', async () => {
  let n = 0;
  const response = await withRetry(() => { n++; return Promise.resolve(answer(404)); }, {sleep: noSleep});
  assert.equal(response.status, 404);
  assert.equal(n, 1, 'a missing paper is not asked for again');
  assert.deepEqual([...RETRYABLE].sort(), [429, 500, 502, 503, 504]);
});

test('giving up returns the last thing the server said rather than hanging on', async () => {
  let n = 0;
  const response = await withRetry(() => { n++; return Promise.resolve(answer(503)); }, {tries: 3, sleep: noSleep, ...steady});
  assert.equal(n, 3);
  assert.equal(response.status, 503);
});

test('a request that died on the way out is tried again, and then given up on', async () => {
  let n = 0;
  await assert.rejects(() => withRetry(() => { n++; throw new TypeError('Load failed'); }, {tries: 3, sleep: noSleep, ...steady}));
  assert.equal(n, 3);
  assert.equal(isOffline(new TypeError('Load failed')), true);
  assert.equal(isOffline(new Error('키가 거부되었습니다')), false);
});

test('a note is never sent twice, however the first attempt ended', async () => {
  let n = 0;
  const response = await withRetry(() => { n++; return Promise.resolve(answer(503)); }, {tries: 1, sleep: noSleep});
  assert.equal(n, 1, 'one try, because the server may have taken it already');
  assert.equal(response.status, 503);
});

const failed = (status, more = {}) => Object.assign(new Error('no'), status ? {status} : {}, more);

test('a change is given up on only when Zotero will never take it, and kept for everything else', () => {
  for (const status of [400, 404, 413]) {
    assert.deepEqual([isRefused(failed(status)), shouldHold(failed(status))], [true, false], `${status} will be the same tomorrow`);
  }
  // A locked library, a paper that moved, a guard that was missing, a server that is busy or has fallen over.
  for (const status of [408, 409, 412, 423, 425, 428, 429, 500, 501, 502, 503, 504, 507, 520]) {
    assert.deepEqual([isRefused(failed(status)), shouldHold(failed(status))], [false, true], `${status} is about the moment`);
  }
  // No number at all: it never left, it died while the answer was being read, or the answer was cut off.
  for (const error of [failed(0, {offline: true}), new TypeError('Load failed'), new SyntaxError('Unexpected end of JSON input'), new Error('?')]) {
    assert.equal(shouldHold(error), true, error.message);
  }
  // A key that may not write is the reader's to put right, and says nothing about the change.
  for (const status of [401, 403]) {
    assert.deepEqual([needsKey(failed(status)), isRefused(failed(status)), shouldHold(failed(status))], [true, false, false]);
  }
  // One thing refused by name, in an answer that took the request, is refused for what it is.
  for (const status of [400, 403, 409]) {
    const error = failed(status, {refused: true, notMade: true});
    assert.deepEqual([isRefused(error), needsKey(error), shouldHold(error)], [true, false, false], `${status} by name`);
  }
  assert.equal(shouldHold(failed(500, {refused: false, notMade: true})), true, 'unless the fault was the server\u2019s own');
});

test('what is said about a change that is kept: it was the signal, or it was the server', () => {
  for (const error of [failed(0, {offline: true}), new TypeError('Load failed')]) assert.equal(noSignal(error), true);
  for (const error of [failed(409), failed(500), failed(503, {busy: true}), new SyntaxError('Unexpected end of JSON input')]) {
    assert.equal(noSignal(error), false, error.message);
  }
});

test('a post goes out again under the same token, unless Zotero said that it had made nothing of it', () => {
  // Nobody knows what became of these, and the token is how Zotero can tell. 412 says that it did tell.
  for (const error of [failed(0, {offline: true}), new TypeError('Load failed'), failed(412), failed(500), failed(502), failed(504)]) {
    assert.equal(wasNotMade(error), false, String(error.status || error.message));
  }
  for (const error of [failed(400), failed(404), failed(409), failed(413), failed(500, {notMade: true})]) {
    assert.equal(wasNotMade(error), true, String(error.status));
  }
});

test('changing a paper twice while offline leaves one change, and notes all of them', () => {
  let queue = [];
  queue = mergeQueue(queue, {kind: 'status', key: 'A', value: 'done'});
  queue = mergeQueue(queue, {kind: 'status', key: 'A', value: 'reading'});
  queue = mergeQueue(queue, {kind: 'rating', key: 'A', value: 4});
  queue = mergeQueue(queue, {kind: 'status', key: 'B', value: 'done'});
  queue = mergeQueue(queue, {kind: 'note', key: 'A', value: 'first'});
  queue = mergeQueue(queue, {kind: 'note', key: 'A', value: 'second'});
  assert.deepEqual(queue.map(w => `${w.kind}:${w.key}=${w.value}`),
    ['status:A=reading', 'rating:A=4', 'status:B=done', 'note:A=first', 'note:A=second'],
    'a change takes the place of the one it replaces at the moment it is made, so the queue stays in the order the reader worked');
  assert.equal(queue.filter(w => w.kind === 'status' && w.key === 'A').length, 1, 'one status for A');
  assert.equal(queue.find(w => w.kind === 'status' && w.key === 'A').value, 'reading', 'the last one wins');
  assert.equal(queue.filter(w => w.kind === 'note').length, 2, 'both notes are kept');
});

test('두 번 그은 줄은 두 개로 남고, 한 번 지우라는 뜻은 하나로 합쳐진다', () => {
  /* Two highlights on one paper are two highlights: a queue that kept one of them would lose the
     other on the train. Taking one off is different — it is said about one mark, and saying it
     twice says nothing more. */
  let queue = [];
  queue = mergeQueue(queue, {kind: 'mark', key: 'PDF1:00002|000100|00050', value: {annotationType: 'highlight'}});
  queue = mergeQueue(queue, {kind: 'mark', key: 'PDF1:00002|000400|00120', value: {annotationType: 'underline'}});
  queue = mergeQueue(queue, {kind: 'unmark', key: 'M1', value: {key: 'M1'}});
  queue = mergeQueue(queue, {kind: 'unmark', key: 'M1', value: {key: 'M1'}});
  assert.equal(queue.filter(w => w.kind === 'mark').length, 2, 'both marks are waiting');
  assert.equal(queue.filter(w => w.kind === 'unmark').length, 1, 'one mark taken off is one change');
  assert.deepEqual(queue.map(w => w.kind), ['mark', 'mark', 'unmark']);
});

test('a tag taken off again has still to be taken off, for the putting on may have gone in unheard', () => {
  const said = (kind, value = 'phage', key = 'A') => ({kind, key, value});
  const left = (...writes) => writes.reduce(mergeQueue, []).map(w => `${w.kind}:${w.key}=${w.value}`);
  assert.deepEqual(left(said('tagAdd'), said('tagRemove')), ['tagRemove:A=phage']);
  assert.deepEqual(left(said('tagRemove'), said('tagAdd'), said('tagAdd')), ['tagAdd:A=phage'], 'and what was asked for last is asked for once');
  assert.deepEqual(left(said('colAdd', 'C1'), said('colRemove', 'C1')), ['colRemove:A=C1'], 'a collection is no different');
  assert.deepEqual(left(said('tagAdd'), said('tagAdd', 'operon'), said('tagAdd', 'phage', 'B'), said('tagRemove')),
    ['tagAdd:A=operon', 'tagAdd:B=phage', 'tagRemove:A=phage'], 'nothing else is touched by it');
});

test('a refusal keeps the reader’s words even when a new change replaces a waiting one', () => {
  for (const [kind, value] of Object.entries({
    note: 'words', noteEdit: {text: 'words'}, comment: {comment: 'words'}, translation: {map: {a: 'words'}},
    mark: {annotationComment: 'words'}, pick: {annotationComment: 'words'}
  })) {
    const old = {kind, value, key: 'A', refused: 413};
    for (const next of [kind, kind === 'noteEdit' ? 'noteDelete' : 'unmark']) {
      const change = {kind: next, key: 'A', value: {}};
      assert.deepEqual(mergeQueue([old], change), [old, change], kind);
    }
  }
});

test('two unnamed deletions from one file keep their own marks', () => {
  const off = type => ({kind: 'unmark', key: 'PDF', value: {key: '', mark: {annotationType: type}}});
  const a = off('highlight'), b = off('underline');
  assert.deepEqual(mergeQueue([a], b), [a, b]);
  const named = {kind: 'unmark', key: 'MARK', value: {key: 'MARK'}};
  assert.deepEqual(mergeQueue([named], named), [named]);
});
