/* nonmun-v59 */
/* Talking to Zotero over a phone's signal.

   Three things go wrong on a train that never go wrong on a desk: the server asks to be left
   alone for a while (429, or a Backoff header on an ordinary answer), a request dies halfway,
   and there is no signal at all. The first two are waited out here. The third is the caller's
   business — a read can fail, but a change the reader made must not simply vanish, so app.js
   keeps those and sends them when the signal comes back.

   Nothing here touches the network itself: it is handed something to run, so the waiting and the
   giving up are checked in milliseconds. */

export const RETRYABLE = new Set([429, 500, 502, 503, 504]);

/* How long to wait before trying again. Zotero says so itself in Retry-After or Backoff; without
   that it is doubled each time, with a little jitter so two phones do not come back in step. */
export function waitFor(response, attempt, {base = 700, cap = 20000, jitter = () => Math.random()} = {}) {
  const said = headerOf(response, 'Retry-After') ?? headerOf(response, 'Backoff');
  const seconds = Number(said);
  // A server saying "come back now" is believed as readily as one saying "come back in a minute".
  if (said !== null && said !== undefined && said !== '' && Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(cap, Math.max(0, seconds) * 1000);
  }
  return Math.round(Math.min(cap, base * 2 ** attempt) + jitter() * 250);
}
const headerOf = (response, name) => {
  try { return response && response.headers && response.headers.get(name); } catch (_) { return null; }
};

/* A request that died on the way out, rather than one the server answered. */
export const isOffline = error =>
  error instanceof TypeError || /network|load failed|fetch/i.test(String(error && error.message || ''));

/* Runs it, waits out a server asking to be left alone, and gives up after so many tries.
   `tries` of 1 means no retrying at all, which is what a note being posted gets: the server may
   have taken it even though the answer never arrived, and a second one would be a second note. */
export async function withRetry(run, {
  tries = 3,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  onWait = () => {},
  ...rest
} = {}) {
  let last = null;
  for (let attempt = 0; attempt < tries; attempt++) {
    if (attempt) { const ms = waitFor(last, attempt - 1, rest); onWait(ms, attempt, last); await sleep(ms); }
    try {
      const response = await run(attempt);
      if (!RETRYABLE.has(response.status) || attempt === tries - 1) return response;
      last = response;
    } catch (error) {
      if (!isOffline(error) || attempt === tries - 1) throw error;
      last = null;
    }
  }
  return last;
}

/* What is to become of a change Zotero did not take. Both the one just pressed and the ones waiting
   to go ask here, so that neither gives up on something the other would keep.

   Only three answers are about the change itself and will be the same tomorrow: it makes no sense to
   Zotero (400), what it was about is gone (404), or it is too long (413). One thing refused by name in
   an answer that took the rest is the same, whatever its number (`refused`). Every other answer is
   about the moment — a library locked by another write (409), a paper that moved again (412), a server
   that fell over — and so is one that never finished arriving, which has no number at all. */
const FOR_GOOD = new Set([400, 404, 413]);
const statusOf = error => Number(error && error.status) || 0;
export const isRefused = error => Boolean(error && error.refused) || FOR_GOOD.has(statusOf(error));

/* A key that may not write says nothing about the change, and nothing at all goes out until the
   reader has put the key right. */
export const needsKey = error => !isRefused(error) && (statusOf(error) === 401 || statusOf(error) === 403);

/* Whether a change that has just failed is kept on the phone to be sent again. */
export const shouldHold = error => !isRefused(error) && !needsKey(error);

/* Whether it was the signal, for what is said about it: one that never left, or died on its way back. */
export const noSignal = error => Boolean(error && error.offline) || (!statusOf(error) && isOffline(error));

/* A post carries a token, and Zotero answers 412 to one it has already dealt with. That is what makes
   it safe to send a post again when the answer to it was lost. After an answer that said no it is the
   opposite: the same token could be told "already taken" about something that was never made. */
export const wasNotMade = error => Boolean(error && error.notMade)
  || (statusOf(error) >= 400 && statusOf(error) < 500 && statusOf(error) !== 412);

/* What a change the reader made is, kept so it can be sent later. Not the fields to write — the
   intention — because by the time there is signal again the paper may have moved on, and
   "mark it done" still means the same thing while a list of tags would not. */
export function queueKey(write) {
  // Before Zotero tells us the key, several different deletions may name the same PDF.
  const mark = write.kind === 'unmark' && write.value?.mark;
  return `${write.kind}:${write.key}` + (mark ? ':' + JSON.stringify(mark) : '');
}

/* One change per kind per paper: marking a paper read and then unread leaves one change, not two
   fighting each other. Some are different — every note written is its own, and so is every mark
   drawn on a page: two highlights on one paper are two highlights, not one that won. `pick` is a mark
   on words whose place in the file is not known yet. */
export const EACH_ITS_OWN = new Set(['note', 'mark', 'pick', 'tagAdd', 'tagRemove', 'colAdd', 'colRemove', 'noteDelete']);
const OPPOSITE_KIND = {tagAdd: 'tagRemove', tagRemove: 'tagAdd', colAdd: 'colRemove', colRemove: 'colAdd'};
const alike = (write, held, kind) => held.kind === kind && held.key === write.key && held.value === write.value;
/* A mark drawn just as one was that had been rubbed out before anybody knew what Zotero calls it (`mark`: how it looks). */
const drawnAgain = (write, held) => write.kind === 'mark' && held.kind === 'unmark' && held.key === write.key
  && JSON.stringify((held.value || {}).mark) === JSON.stringify(write.value);
/* Whether a change is the very opposite of one that waits. */
export const undoes = (write, held) => alike(write, held, OPPOSITE_KIND[write.kind]) || drawnAgain(write, held);
// A refusal with words of its own stays in the inspector until its owner deals with it.
const carriesWords = new Set(['note', 'noteEdit', 'comment', 'translation', 'mark', 'pick']);
export const setAside = row => row.refused && carriesWords.has(row.kind);
export function mergeQueue(queue, write) {
  let out = queue.filter(held => setAside(held) || EACH_ITS_OWN.has(held.kind) || queueKey(held) !== queueKey(write));
  if (write.kind === 'noteDelete') {
    out = out.filter(held => setAside(held) || !((held.kind === 'noteEdit' || held.kind === 'noteDelete') && held.key === write.key));
  }
  if (OPPOSITE_KIND[write.kind]) {
    /* In place of the same thing asked for before, and of its opposite. The two do not cancel out: the one that
       waits may have gone in, with only its answer lost, and then nothing would take it back. */
    out = out.filter(held => !(undoes(write, held) || alike(write, held, write.kind)));
  }
  if (write.kind === 'mark') out = out.filter(held => !drawnAgain(write, held));
  out.push(write);
  return out;
}
