/* nonmun-v59 */
/* Getting the PDF itself onto the phone.

   Where a paper's file actually lives decides this. Zotero's API serves the bytes only for the
   attachments it stores itself (linkMode imported_file / imported_url). This library keeps almost
   everything as a **linked file**: Zotero holds the path and the file sits in the Dropbox folder
   the library points at. Those bytes never reach Zotero's servers, so no key to api.zotero.org
   can fetch them — the phone has to ask Dropbox for them.

     attachment.data.linkMode   where the bytes are            how they are fetched
     imported_file / _url       Zotero storage                 GET /items/<key>/file
     linked_file                the Dropbox folder             POST /2/files/download
     linked_url                 nowhere; it is only a link     not at all

   Dropbox is reached with the user's own Dropbox app, through the PKCE flow, so there is no
   secret in this page and no server of ours in between: the browser gets a refresh token that
   stays in this phone's localStorage, exactly like the Zotero key.

   Everything here is either pure or takes its fetch and its storage as arguments, so the path
   building and the token handling are checked without a phone and without a network. */

export const DROPBOX = {
  authorize: 'https://www.dropbox.com/oauth2/authorize',
  token: 'https://api.dropboxapi.com/oauth2/token',
  download: 'https://content.dropboxapi.com/2/files/download',
  search: 'https://api.dropboxapi.com/2/files/search_v2',
  list: 'https://api.dropboxapi.com/2/files/list_folder',
  more: 'https://api.dropboxapi.com/2/files/list_folder/continue',
  link: 'https://api.dropboxapi.com/2/files/get_temporary_link'
};

export const GDRIVE = {
  authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
  files: 'https://www.googleapis.com/drive/v3/files',
  drives: 'https://www.googleapis.com/drive/v3/drives',
  about: 'https://www.googleapis.com/drive/v3/about',
  scope: 'https://www.googleapis.com/auth/drive.readonly'
};

/* ---------- where a file is ---------- */

/* The Dropbox path for a Zotero linked-file path.

   Zotero writes a linked file either relative to the base directory ("attachments:A/B.pdf") or
   as a full path. The base directory on the Mac is somewhere inside the Dropbox folder, and
   Dropbox's own paths start at the top of that folder, so what is needed is the part after it:
   "/0.Personal folder/0. Zotero". A full path is cut at its own "/Dropbox/" instead.

   Dropbox stores its names composed (NFC) while macOS hands them over decomposed (NFD); a Korean
   folder name differs in nothing else, so the name is composed here or nothing would be found. */
export function dropboxPath(zoteroPath, base = '') {
  const raw = String(zoteroPath || '').trim();
  if (!raw) return '';
  let relative = '';
  if (raw.startsWith('attachments:')) relative = raw.slice('attachments:'.length);
  else if (raw.startsWith('storage:')) return '';
  else if (/^[\\/]|^[A-Za-z]:/.test(raw)) {
    // A full path: everything below the Dropbox folder itself, whatever it is called locally.
    const cut = raw.replace(/\\/g, '/').match(/\/Dropbox[^/]*\/(.+)$/);
    if (!cut) return '';
    return tidy('/' + cut[1]);
  } else relative = raw;
  if (!relative) return '';
  const folder = String(base || '').trim().replace(/\/+$/, '');
  return tidy(`${folder ? (folder.startsWith('/') ? folder : '/' + folder) : ''}/${relative}`);
}

const stripDriveRoot = path => String(path || '').trim()
  .replace(/^\/?(?:My Drive|내 드라이브)(?=\/|$)/i, '')
  .replace(/\/+$/, '');

/* The Google Drive path (below My Drive) for a Zotero linked-file path.
   Handles relative "attachments:...", macOS CloudStorage ("GoogleDrive-x@y/My Drive/..."),
   Korean locale ("내 드라이브/..."), Windows drive ("G:\My Drive\..."), and legacy Google Drive folders. */
export function gdrivePath(zoteroPath, base = '') {
  const raw = String(zoteroPath || '').trim();
  if (!raw) return '';
  let relative = '';
  if (raw.startsWith('attachments:')) relative = raw.slice('attachments:'.length);
  else if (raw.startsWith('storage:')) return '';
  else if (/^[\\/]|^[A-Za-z]:/.test(raw)) {
    const norm = raw.replace(/\\/g, '/');
    const myDrive = norm.match(/\/(?:My Drive|내 드라이브)\/(.+)$/i);
    if (myDrive) return tidy('/' + myDrive[1]);
    const shared = norm.match(/\/(?:Shared drives|공유 드라이브)\/(.+)$/i);
    if (shared) return tidy('/Shared drives/' + shared[1]);
    const gdir = norm.match(/\/Google\s*Drive[^/]*\/(.+)$/i);
    if (gdir) {
      const sub = gdir[1].replace(/^(?:My Drive|내 드라이브)\//i, '');
      return sub ? tidy('/' + sub) : '';
    }
    return '';
  } else relative = raw;
  if (!relative) return '';
  const folder = stripDriveRoot(base);
  return tidy(`${folder ? (folder.startsWith('/') ? folder : '/' + folder) : ''}/${relative}`);
}

const tidy = path => path.replace(/\/{2,}/g, '/').normalize('NFC');

const earliestMatchIndex = (str, re) => {
  const m = re.exec(str);
  return m ? m.index : Infinity;
};

/* What to do about one attachment, before anything is fetched. */
export function fileSource(attachment, base = '', {gdriveBase = '', prefer = ''} = {}) {
  const data = (attachment && attachment.data) || attachment || {};
  const mode = String(data.linkMode || '');
  const name = String(data.filename || data.title || '');
  if (mode === 'imported_file' || mode === 'imported_url') return {kind: 'zotero', key: data.key || ''};
  if (mode === 'linked_url') return {kind: 'none', why: 'link'};
  const raw = String(data.path || '').trim();
  const isFull = /^[\\/]|^[A-Za-z]:/.test(raw);
  if (isFull) {
    // Compare earliest match index so whichever cloud root comes first wins
    // (handles both "GoogleDrive/.../Dropbox backup/a.pdf" and "Dropbox/Google Drive backup/a.pdf").
    const norm = raw.replace(/\\/g, '/');
    const dbIdx = earliestMatchIndex(norm, /\/Dropbox[^/]*\//);
    const gdIdx = Math.min(
      earliestMatchIndex(norm, /\/Google\s*Drive[^/]*\//i),
      earliestMatchIndex(norm, /\/(?:My Drive|내 드라이브)\//i),
      earliestMatchIndex(norm, /\/(?:Shared drives|공유 드라이브)\//i)
    );
    const db = dropboxPath(raw, base);
    const gd = gdrivePath(raw, gdriveBase);
    if (gd && (!db || gdIdx < dbIdx)) return {kind: 'gdrive', path: gd, name};
    if (db) return {kind: 'dropbox', path: db, name};
    return {kind: 'none', why: mode === 'linked_file' ? 'base' : 'unknown'};
  }
  const db = dropboxPath(raw, base);
  const gd = gdrivePath(raw, gdriveBase);
  if (prefer === 'gdrive' && gd) return {kind: 'gdrive', path: gd, ...(db ? {dropboxPath: db} : {}), name};
  if (db) return {kind: 'dropbox', path: db, ...(gd ? {gdrivePath: gd} : {}), name};
  if (gd) return {kind: 'gdrive', path: gd, name};
  return {kind: 'none', why: mode === 'linked_file' ? 'base' : 'unknown'};
}

/* ---------- Dropbox, through the user's own app ---------- */

const b64url = bytes => {
  let s = '';
  for (const byte of bytes) s += String.fromCharCode(byte);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

/* A Dropbox-API-Arg header has to be plain ASCII, and these paths are full of Korean. */
export function headerArg(value) {
  return JSON.stringify(value).replace(/[\u007f-￿]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}

export const DROPBOX_KEYS = {
  app: 'np.db.app', base: 'np.db.base', refresh: 'np.db.refresh',
  access: 'np.db.access', until: 'np.db.until', pkce: 'np.db.pkce'
};

/* Default folder inside Dropbox when the reader has not set a custom folder yet. */
export const DEFAULT_BASE = '/Zotero';

/* A place in Dropbox as Dropbox writes it: a slash before it and none after, and the whole of it has no name. */
const placeOf = value => {
  const bare = String(value || '').trim().replace(/\/+$/, '');
  return bare && !bare.startsWith('/') ? `/${bare}` : bare;
};
/* An answer is waited for so long and no longer: one that never comes would keep everybody waiting who wants the same. */
const HUNG = 20_000;
const lost = () => Object.assign(new Error('신호가 없습니다.'), {offline: true});
function given(asked) {
  let clock = 0;
  const late = new Promise((_, giveUp) => { clock = setTimeout(() => giveUp(lost()), HUNG); });
  return Promise.race([asked, late]).finally(() => clearTimeout(clock));
}
/* Whether a connection has been taken back, which is the only thing to forget it for. A 401 by itself is not that: a key
   that was typed wrongly gives one too, and it can be put right. */
const takenBack = (status, answer) => (status === 400 || status === 401)
  && /invalid_grant|expired|revoked|invalid_token/i.test(String((answer && (answer.error || answer.error_description || answer.error_summary)) || ''));
/* Whether it is for the reader to put right (`need`), or only a cloud that is not well at the moment. */
const forReader = status => status >= 400 && status < 500 && status !== 429;

export function createDropbox({
  store = localStorage,
  fetchImpl = (...args) => fetch(...args),
  randomBytes = n => { const out = new Uint8Array(n); crypto.getRandomValues(out); return out; },
  digest = async text => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))),
  now = () => Date.now()
} = {}) {
  const get = key => store.getItem(key) || '';
  const set = (key, value) => (value ? store.setItem(key, value) : store.removeItem(key));
  let refreshing = null;
  // Retry once with a freshly refreshed access token on 401 so clock skew or early token expiry
  // never wipes a permanent refresh_token.
  async function authedPost(url, buildInit, {retry = true} = {}) {
    const token = await self.access();
    const response = await fetchImpl(url, buildInit(token));
    if (response.status === 401 && retry && get(DROPBOX_KEYS.refresh)) {
      set(DROPBOX_KEYS.access, '');
      set(DROPBOX_KEYS.until, '');
      return authedPost(url, buildInit, {retry: false});
    }
    return response;
  }

  const self = {
    get appKey() { return get(DROPBOX_KEYS.app); },
    set appKey(value) { set(DROPBOX_KEYS.app, String(value || '').trim()); },
    get base() { return get(DROPBOX_KEYS.base) || DEFAULT_BASE; },
    set base(value) { set(DROPBOX_KEYS.base, placeOf(value)); },
    get linked() { return !!(get(DROPBOX_KEYS.app) && get(DROPBOX_KEYS.refresh)); },

    /* Step one: the address to send the phone to. The verifier is kept here and never sent,
       which is what makes the flow safe without a client secret. */
    async begin(redirectUri) {
      if (!self.appKey) throw new Error('Dropbox 앱 키가 없습니다.');
      const verifier = b64url(randomBytes(48));
      set(DROPBOX_KEYS.pkce, verifier);
      const challenge = b64url(await digest(verifier));
      const query = new URLSearchParams({
        client_id: self.appKey, response_type: 'code', code_challenge: challenge,
        code_challenge_method: 'S256', token_access_type: 'offline', redirect_uri: redirectUri
      });
      return `${DROPBOX.authorize}?${query}`;
    },

    /* Step two: the code Dropbox sent back, traded for a refresh token that lasts. */
    async finish(code, redirectUri) {
      const verifier = get(DROPBOX_KEYS.pkce);
      if (!verifier) throw new Error('이 폰에서 시작한 연결이 아닙니다. 다시 눌러 주세요.');
      const body = new URLSearchParams({
        code, grant_type: 'authorization_code', client_id: self.appKey,
        code_verifier: verifier, redirect_uri: redirectUri
      });
      const response = await fetchImpl(DROPBOX.token, {
        method: 'POST', headers: {'Content-Type': 'application/x-www-form-urlencoded'}, body: String(body)
      });
      const answer = await response.json().catch(() => ({}));
      if (!response.ok || !answer.refresh_token) throw new Error(dropboxWhy(answer, response.status));
      set(DROPBOX_KEYS.pkce, '');
      set(DROPBOX_KEYS.refresh, answer.refresh_token);
      set(DROPBOX_KEYS.access, answer.access_token || '');
      set(DROPBOX_KEYS.until, String(now() + Number(answer.expires_in || 14400) * 1000));
      return true;
    },

    /* A token good for the next minute at least; Dropbox's own last four hours.
       Coalesces concurrent refresh calls so startup list/facts never race two token POSTs. */
    async access() {
      const until = Number(get(DROPBOX_KEYS.until) || 0);
      const held = get(DROPBOX_KEYS.access);
      if (held && until - now() > 60000) return held;
      if (refreshing) return refreshing;
      const refresh = get(DROPBOX_KEYS.refresh);
      if (!refresh) throw Object.assign(new Error('Dropbox가 연결되어 있지 않습니다.'), {need: 'dropbox'});
      refreshing = given((async () => {
        const body = new URLSearchParams({grant_type: 'refresh_token', refresh_token: refresh, client_id: self.appKey});
        const response = await fetchImpl(DROPBOX.token, {
          method: 'POST', headers: {'Content-Type': 'application/x-www-form-urlencoded'}, body: String(body)
        });
        const answer = await response.json().catch(() => ({}));
        if (!response.ok || !answer.access_token) {
          if (takenBack(response.status, answer)) self.forget();
          else { set(DROPBOX_KEYS.access, ''); set(DROPBOX_KEYS.until, ''); }
          throw Object.assign(new Error(dropboxWhy(answer, response.status)), forReader(response.status) ? {need: 'dropbox'} : {});
        }
        set(DROPBOX_KEYS.access, answer.access_token);
        set(DROPBOX_KEYS.until, String(now() + Number(answer.expires_in || 14400) * 1000));
        return answer.access_token;
      })());
      try { return await refreshing; }
      finally { refreshing = null; }
    },

    /* The bytes. A path that is not found is looked for by name once: a file renamed or moved
       inside the folder is still the one the paper means. */
    async download(path, onPart = null, onPiece = null) {
      path = placeOf(path);
      const response = await authedPost(DROPBOX.download, token => ({
        method: 'POST', headers: {Authorization: `Bearer ${token}`, 'Dropbox-API-Arg': headerArg({path})}
      }));
      if (response.ok) return await wholeOf(response, onPart, onPiece);
      const text = await response.text().catch(() => '');
      if (response.status === 409 && /not_found/.test(text)) {
        const found = await self.find(path);
        if (found && found !== path) return await self.download(found, onPart, onPiece);
        throw Object.assign(new Error('Dropbox에 이 파일이 없습니다. 맥에서 Dropbox 동기화가 끝났는지 확인하세요.'), {missing: true});
      }
      if (response.status === 401) {
        set(DROPBOX_KEYS.access, ''); set(DROPBOX_KEYS.until, '');
        throw Object.assign(new Error('Dropbox 연결이 만료되었습니다. 다시 연결해 주세요.'), {need: 'dropbox'});
      }
      throw new Error(`Dropbox 오류 (${response.status})`);
    },

    /* What is in one folder, by name. One request answers for every paper, which matters on a phone:
       asking per paper cost a round trip for each name that was not there. A folder that does not
       exist is not a failure — it means nothing has been baked yet.

       Dropbox answers a page at a time and says so (`has_more`); a folder of 240 baked papers is
       481 files, so the rest is asked for rather than assumed away. Without this the papers baked
       last were simply invisible on the phone, which is indistinguishable from never baked. */
    async list(folder) {
      const out = [];
      let where = DROPBOX.list;
      let body = JSON.stringify({path: placeOf(folder), recursive: false, limit: 500});
      for (let page = 0; page < 40; page++) {
        const response = await authedPost(where, token => ({
          method: 'POST', headers: {Authorization: `Bearer ${token}`, 'Content-Type': 'application/json'}, body
        }));
        if (response.status === 409 && !page) return out;
        if (response.status === 401) {
          set(DROPBOX_KEYS.access, ''); set(DROPBOX_KEYS.until, '');
          throw Object.assign(new Error('Dropbox 연결이 만료되었습니다. 다시 연결해 주세요.'), {need: 'dropbox'});
        }
        if (!response.ok) throw new Error(`Dropbox 오류 (${response.status})`);
        const answer = await response.json();      // one that died on its way is no list, and not an empty one either
        for (const e of answer.entries || []) {
          if (!e || e['.tag'] !== 'file' || !e.name) continue;
          out.push({name: e.name, path: e.path_display || `${folder}/${e.name}`,
                    size: e.size || 0, at: e.server_modified || ''});
        }
        if (!answer.has_more || !answer.cursor) break;
        where = DROPBOX.more;
        body = JSON.stringify({cursor: answer.cursor});
      }
      return out;
    },

    /* A link an audio element can play straight from, instead of 15 MB that must arrive first.
       Dropbox serves it with byte ranges, so it starts at once and seeks; it is good for four
       hours, which is longer than any paper. */
    async link(path) {
      const response = await authedPost(DROPBOX.link, token => ({
        method: 'POST', headers: {Authorization: `Bearer ${token}`, 'Content-Type': 'application/json'},
        body: JSON.stringify({path: placeOf(path)})
      }));
      if (response.status === 401) {
        set(DROPBOX_KEYS.access, ''); set(DROPBOX_KEYS.until, '');
        throw Object.assign(new Error('Dropbox 연결이 만료되었습니다. 다시 연결해 주세요.'), {need: 'dropbox'});
      }
      if (!response.ok) return '';
      const answer = await response.json().catch(() => ({}));
      return String(answer.link || '');
    },

    /* The file of exactly that name: in the library's folder, or failing that anywhere in the Dropbox, for the folder may
       be another one or have moved. A search goes by the words of a name and gives others like it as well, and those are
       other papers': taken for this one's, they were kept as this one's too. Of two of one name nobody can say which it is. */
    async find(path) {
      const name = String(path).split('/').pop().normalize('NFC');
      if (!name) return '';
      for (const scope of [{path: self.base}, {}]) {
        const response = await authedPost(DROPBOX.search, token => ({
          method: 'POST', headers: {Authorization: `Bearer ${token}`, 'Content-Type': 'application/json'},
          body: JSON.stringify({query: name, options: {...scope, max_results: 20, filename_only: true}})
        }));
        if (response.status === 409) continue;          // no such folder to look in
        if (!response.ok) throw new Error(`Dropbox 오류 (${response.status})`);
        const answer = await response.json();
        const hits = (answer.matches || []).map(m => m.metadata?.metadata)
          .filter(m => m && m.path_display && String(m.name || '').normalize('NFC').toLowerCase() === name.toLowerCase());
        if (hits.length > 1) {
          throw Object.assign(new Error('Dropbox에 이름이 같은 파일이 여러 개라 어느 것이 이 논문의 것인지 알 수 없습니다. 맥의 Zotero에서 이 PDF를 열어 위치를 다시 지정해 주세요.'), {missing: true});
        }
        if (hits.length) return hits[0].path_display;
      }
      return '';
    },

    /* Lightweight folder & token health check for Settings diagnostics:
       distinguishes unlinked, auth expired, missing scope, offline, missing path (+ suggestions),
       empty folder, and healthy folder with PDF/audio/subfolder counts. */
    async probe(folder = self.base) {
      const path = placeOf(folder);
      if (!self.linked) return {state: 'unlinked', path: path || '/'};
      try {
        const response = await authedPost(DROPBOX.list, token => ({
          method: 'POST',
          headers: {Authorization: `Bearer ${token}`, 'Content-Type': 'application/json'},
          body: JSON.stringify({path, recursive: false, limit: 25})
        }));
        if (response.ok) {
          const answer = await response.json().catch(() => ({}));
          const entries = Array.isArray(answer.entries) ? answer.entries : [];
          let pdfs = 0, audio = 0, folders = 0, hasFacts = false;
          for (const e of entries) {
            if (!e || !e.name) continue;
            if (e['.tag'] === 'folder') folders++;
            else if (/\.pdf$/i.test(e.name)) pdfs++;
            else if (/\.m4b$/i.test(e.name)) audio++;
            if (e.name === FACTS_FILE) hasFacts = true;
          }
          const items = entries.length;
          return {state: items ? 'ok' : 'empty', path: path || '/', pdfs, audio, folders, hasFacts, items, hasMore: !!answer.has_more};
        }
        const text = await response.text().catch(() => '');
        if (response.status === 401) {
          set(DROPBOX_KEYS.access, ''); set(DROPBOX_KEYS.until, '');
          return {state: 'auth', path: path || '/', error: 'Dropbox 연결이 만료되었습니다. 다시 연결해 주세요.'};
        }
        if ((response.status === 400 || response.status === 403) && /missing_scope/i.test(text)) {
          return {state: 'scope', path: path || '/', error: 'files.metadata.read'};
        }
        if (response.status === 409 && /not_found|not_folder/i.test(text)) {
          const leaf = (path.split('/').filter(Boolean).pop() || 'Zotero');
          const suggestions = [];
          try {
            const sr = await authedPost(DROPBOX.search, token => ({
              method: 'POST',
              headers: {Authorization: `Bearer ${token}`, 'Content-Type': 'application/json'},
              body: JSON.stringify({query: leaf, options: {max_results: 10, filename_only: true}})
            }));
            if (sr.ok) {
              const sJson = await sr.json().catch(() => ({}));
              const seen = new Set();
              for (const m of sJson.matches || []) {
                const md = m && m.metadata && m.metadata.metadata;
                if (!md || md['.tag'] !== 'folder' || !md.path_display) continue;
                if (seen.has(md.path_display)) continue;
                seen.add(md.path_display);
                suggestions.push(md.path_display);
                if (suggestions.length >= 3) break;
              }
            }
          } catch (_) {}
          return {state: 'missing', path: path || '/', suggestions};
        }
        return {state: 'error', path: path || '/', status: response.status, error: `Dropbox (${response.status})`};
      } catch (err) {
        if (err && err.need === 'dropbox') return {state: 'auth', path: path || '/', error: err.message || ''};
        if (err instanceof TypeError || /network|load failed|fetch/i.test(String(err && err.message || ''))) {
          return {state: 'offline', path: path || '/'};
        }
        return {state: 'error', path: path || '/', error: String(err && err.message || '')};
      }
    },

    forget() {
      for (const key of [DROPBOX_KEYS.refresh, DROPBOX_KEYS.access, DROPBOX_KEYS.until, DROPBOX_KEYS.pkce]) set(key, '');
    }
  };
  return self;
}

function dropboxWhy(answer, status) {
  const code = String(answer && (answer.error_description || answer.error_summary || answer.error) || '');
  if (/invalid_grant|expired/.test(code)) return 'Dropbox 승인이 만료되었습니다. 다시 연결해 주세요.';
  if (/invalid_client|client_id/.test(code)) return 'Dropbox 앱 키가 올바르지 않습니다.';
  return `Dropbox 오류 (${status})${code ? ` — ${code}` : ''}`;
}

/* The code Dropbox hands back in the address, if this is that return trip. */
export function returningCode(search) {
  const query = new URLSearchParams(String(search || '').replace(/^\?/, ''));
  if (query.get('error')) return {error: query.get('error_description') || query.get('error')};
  const code = query.get('code');
  return code ? {code} : {};
}

/* ---------- Google Drive, through the user's own OAuth client ---------- */

export const GDRIVE_KEYS = {
  client: 'np.gd.client',
  secret: 'np.gd.secret',
  base: 'np.gd.base',
  refresh: 'np.gd.refresh',
  access: 'np.gd.access',
  until: 'np.gd.until',
  pkce: 'np.gd.pkce',
  state: 'np.gd.state',
  hint: 'np.gd.hint',
  expired: 'np.gd.expired'
};

export const DEFAULT_GDRIVE_BASE = '/Zotero';

const escDriveQ = value => String(value || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
function driveNameClause(name) {
  const nfc = String(name || '').normalize('NFC');
  const nfd = nfc.normalize('NFD');
  if (nfc === nfd) return `name = '${escDriveQ(nfc)}'`;
  return `(name = '${escDriveQ(nfc)}' or name = '${escDriveQ(nfd)}')`;
}

function gdriveWhy(answer, status) {
  const code = String(answer && (answer.error_description || answer.error?.message || answer.error) || '');
  if (/invalid_grant|expired/.test(code)) return 'Google Drive 승인이 만료되었습니다. 다시 연결해 주세요.';
  if (/invalid_client|unauthorized_client/.test(code)) return 'Google Drive Client ID 또는 Secret이 올바르지 않습니다.';
  return `Google Drive 오류 (${status})${code ? ` — ${code}` : ''}`;
}

/* Google Drive OAuth return (either #access_token=... from zero-secret token flow
   or ?code=...&state=gdrive:... from optional client_secret offline flow). */
export function returningGoogle(search = '', hash = '') {
  const h = new URLSearchParams(String(hash || '').replace(/^#/, ''));
  const hState = h.get('state') || '';
  if (hState.startsWith('gdrive:')) {
    if (h.get('error')) return {provider: 'gdrive', state: hState, error: h.get('error_description') || h.get('error')};
    const accessToken = h.get('access_token') || '';
    if (accessToken) {
      return {
        provider: 'gdrive',
        accessToken,
        expiresIn: Number(h.get('expires_in') || 3600),
        state: hState
      };
    }
  }
  const q = new URLSearchParams(String(search || '').replace(/^\?/, ''));
  const qState = q.get('state') || '';
  if (qState.startsWith('gdrive:')) {
    if (q.get('error')) return {provider: 'gdrive', state: qState, error: q.get('error_description') || q.get('error')};
    const code = q.get('code') || '';
    if (code) return {provider: 'gdrive', code, state: qState};
  }
  return {};
}

export function createGoogleDrive({
  store = localStorage,
  fetchImpl = (...args) => fetch(...args),
  randomBytes = n => { const out = new Uint8Array(n); crypto.getRandomValues(out); return out; },
  digest = async text => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))),
  now = () => Date.now()
} = {}) {
  const get = key => store.getItem(key) || '';
  const set = (key, value) => (value ? store.setItem(key, value) : store.removeItem(key));
  const folderIds = new Map();
  let refreshing = null;

  async function apiGet(url, params, {retry = true, binary = false, onPart = null, onPiece = null} = {}) {
    const token = await self.access();
    const qs = params ? `?${new URLSearchParams(params)}` : '';
    const response = await fetchImpl(`${url}${qs}`, {
      method: 'GET',
      headers: {Authorization: `Bearer ${token}`}
    });
    if (response.status === 401) {
      // Once more before it is believed: with a token fetched anew where one can be, and with the same one where it cannot.
      if (retry) {
        if (self.hasRefresh) { set(GDRIVE_KEYS.access, ''); set(GDRIVE_KEYS.until, ''); }
        return apiGet(url, params, {retry: false, binary, onPart, onPiece});
      }
      set(GDRIVE_KEYS.access, '');
      set(GDRIVE_KEYS.until, '');
      set(GDRIVE_KEYS.expired, '1');
      throw Object.assign(new Error('Google Drive 인증이 만료되었습니다. 다시 연결해 주세요.'), {need: 'gdrive', expired: true});
    }
    if (!response.ok) {
      const answer = await response.json().catch(() => ({}));
      throw Object.assign(new Error(gdriveWhy(answer, response.status)), {status: response.status});
    }
    return binary ? wholeOf(response, onPart, onPiece) : response.json();
  }

  async function resolveSharedDrive(driveName) {
    const key = `/Shared drives/${String(driveName || '').normalize('NFC')}`;
    if (folderIds.has(key)) return folderIds.get(key);
    const answer = await apiGet(GDRIVE.drives, {
      q: driveNameClause(driveName),
      fields: 'drives(id,name)',
      pageSize: '5'
    }).catch(error => { if (error.status === 403 || error.status === 404) return {}; throw error; });
    const hit = (answer.drives || [])[0];
    if (!hit || !hit.id) return '';
    folderIds.set(key, hit.id);
    return hit.id;
  }

  async function resolveFolder(folderPath) {
    const clean = stripDriveRoot(folderPath).replace(/^\/+/, '');
    if (!clean) return {id: 'root', driveId: ''};
    const segs = clean.split('/').filter(Boolean);
    let parentId = 'root';
    let driveId = '';
    let built = '';
    let startIdx = 0;
    if (/^(?:Shared drives|공유 드라이브)$/i.test(segs[0]) && segs.length >= 2) {
      driveId = await resolveSharedDrive(segs[1]);
      if (!driveId) return null;
      parentId = driveId;
      built = `/Shared drives/${segs[1].normalize('NFC')}`;
      startIdx = 2;
    }
    for (let i = startIdx; i < segs.length; i++) {
      const seg = segs[i];
      built += '/' + seg.normalize('NFC');
      if (folderIds.has(built)) { parentId = folderIds.get(built); continue; }
      const q = `mimeType = 'application/vnd.google-apps.folder' and '${escDriveQ(parentId)}' in parents and trashed = false and ${driveNameClause(seg)}`;
      const params = {
        q, fields: 'files(id,name)', pageSize: '5',
        supportsAllDrives: 'true', includeItemsFromAllDrives: 'true',
        ...(driveId ? {corpora: 'drive', driveId} : {})
      };
      const answer = await apiGet(GDRIVE.files, params);
      const hit = (answer.files || [])[0];
      if (!hit || !hit.id) return null;
      parentId = hit.id;
      folderIds.set(built, parentId);
    }
    return {id: parentId, driveId};
  }

  async function resolveFile(path) {
    const clean = stripDriveRoot(path).replace(/^\/+/, '');
    if (!clean) return null;
    const parts = clean.split('/').filter(Boolean);
    const name = parts.pop();
    if (!name) return null;
    const folder = await resolveFolder(parts.join('/'));
    if (!folder || !folder.id) return null;
    const q = `'${escDriveQ(folder.id)}' in parents and trashed = false and mimeType != 'application/vnd.google-apps.folder' and ${driveNameClause(name)}`;
    const answer = await apiGet(GDRIVE.files, {
      q, fields: 'files(id,name,size,mimeType)', pageSize: '5',
      supportsAllDrives: 'true', includeItemsFromAllDrives: 'true',
      ...(folder.driveId ? {corpora: 'drive', driveId: folder.driveId} : {})
    });
    return (answer.files || [])[0] || null;
  }

  async function searchByName(name) {
    if (!name) return null;
    const q = `trashed = false and mimeType != 'application/vnd.google-apps.folder' and ${driveNameClause(name)}`;
    const answer = await apiGet(GDRIVE.files, {
      q, fields: 'files(id,name,size,parents,modifiedTime)',
      orderBy: 'modifiedTime desc', pageSize: '10',
      corpora: 'allDrives', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true'
    });
    const hits = answer.files || [];
    if (!hits.length) return null;
    if (hits.length === 1) return hits[0];
    // Multiple files share the same bare filename: accept only a unique match under the configured base folder
    // so we never silently open (or cache/annotate) the wrong paper.
    if (self.base) {
      const baseFolder = await resolveFolder(self.base).catch(() => null);
      if (baseFolder && baseFolder.id) {
        const under = hits.filter(f => Array.isArray(f.parents) && f.parents.includes(baseFolder.id));
        if (under.length === 1) return under[0];
      }
    }
    return null;
  }

  async function fetchEmail(token) {
    try {
      const response = await fetchImpl(`${GDRIVE.about}?fields=user(emailAddress)`, {
        method: 'GET', headers: {Authorization: `Bearer ${token}`}
      });
      if (!response.ok) return;
      const answer = await response.json().catch(() => ({}));
      const email = String(answer.user?.emailAddress || '').trim();
      if (email) set(GDRIVE_KEYS.hint, email);
    } catch (_) {}
  }

  const self = {
    get clientId() { return get(GDRIVE_KEYS.client); },
    set clientId(value) { set(GDRIVE_KEYS.client, String(value || '').trim()); },
    get clientSecret() { return get(GDRIVE_KEYS.secret); },
    set clientSecret(value) { set(GDRIVE_KEYS.secret, String(value || '').trim()); },
    get base() {
      const raw = get(GDRIVE_KEYS.base);
      if (!raw) return DEFAULT_GDRIVE_BASE;
      if (raw === '/') return '/';
      const stored = stripDriveRoot(raw);
      return stored ? (stored.startsWith('/') ? stored : '/' + stored) : '/';
    },
    set base(value) {
      const raw = String(value || '').trim();
      if (!raw) { set(GDRIVE_KEYS.base, ''); folderIds.clear(); return; }
      const folder = stripDriveRoot(raw);
      set(GDRIVE_KEYS.base, folder ? (folder.startsWith('/') ? folder : '/' + folder) : '/');
      folderIds.clear();
    },
    get hint() { return get(GDRIVE_KEYS.hint); },
    set hint(value) { set(GDRIVE_KEYS.hint, String(value || '').trim()); },
    get hasRefresh() { return !!get(GDRIVE_KEYS.refresh); },
    get linked() {
      if (!self.clientId) return false;
      if (get(GDRIVE_KEYS.refresh)) return true;
      return !!(get(GDRIVE_KEYS.access) && Number(get(GDRIVE_KEYS.until) || 0) > now() + 30000);
    },
    get expired() {
      if (!self.clientId || get(GDRIVE_KEYS.refresh)) return false;
      if (get(GDRIVE_KEYS.expired) === '1') return true;
      return !!(get(GDRIVE_KEYS.access) && Number(get(GDRIVE_KEYS.until) || 0) <= now() + 30000);
    },

    async begin(redirectUri, {silent = false} = {}) {
      if (!self.clientId) throw new Error('Google Drive Client ID가 없습니다.');
      const state = 'gdrive:' + b64url(randomBytes(16));
      set(GDRIVE_KEYS.state, state);
      const params = {
        client_id: self.clientId,
        redirect_uri: redirectUri,
        scope: GDRIVE.scope,
        include_granted_scopes: 'true',
        state
      };
      if (self.hint) params.login_hint = self.hint;
      if (self.clientSecret) {
        const verifier = b64url(randomBytes(48));
        set(GDRIVE_KEYS.pkce, verifier);
        params.response_type = 'code';
        params.access_type = 'offline';
        params.prompt = 'consent';
        params.code_challenge = b64url(await digest(verifier));
        params.code_challenge_method = 'S256';
      } else {
        set(GDRIVE_KEYS.pkce, '');
        params.response_type = 'token';
        params.prompt = silent ? 'none' : 'select_account';
      }
      return `${GDRIVE.authorize}?${new URLSearchParams(params)}`;
    },

    async finish(returned, redirectUri) {
      const savedState = get(GDRIVE_KEYS.state);
      if (!savedState || returned.state !== savedState) {
        throw new Error('이 폰에서 시작한 Google Drive 연결이 아닙니다. 다시 눌러 주세요.');
      }
      set(GDRIVE_KEYS.state, '');
      if (returned.accessToken) {
        set(GDRIVE_KEYS.pkce, '');
        set(GDRIVE_KEYS.expired, '');
        set(GDRIVE_KEYS.access, returned.accessToken);
        set(GDRIVE_KEYS.until, String(now() + Number(returned.expiresIn || 3600) * 1000));
        await fetchEmail(returned.accessToken);
        return true;
      }
      if (returned.code) {
        const verifier = get(GDRIVE_KEYS.pkce);
        if (!verifier) throw new Error('이 폰에서 시작한 Google Drive 연결이 아닙니다. 다시 눌러 주세요.');
        const body = new URLSearchParams({
          code: returned.code,
          grant_type: 'authorization_code',
          client_id: self.clientId,
          client_secret: self.clientSecret,
          code_verifier: verifier,
          redirect_uri: redirectUri
        });
        const response = await fetchImpl(GDRIVE.token, {
          method: 'POST',
          headers: {'Content-Type': 'application/x-www-form-urlencoded'},
          body: String(body)
        });
        const answer = await response.json().catch(() => ({}));
        if (!response.ok || (!answer.access_token && !answer.refresh_token)) {
          throw new Error(gdriveWhy(answer, response.status));
        }
        set(GDRIVE_KEYS.pkce, '');
        set(GDRIVE_KEYS.expired, '');
        if (answer.refresh_token) set(GDRIVE_KEYS.refresh, answer.refresh_token);
        if (answer.access_token) {
          set(GDRIVE_KEYS.access, answer.access_token);
          set(GDRIVE_KEYS.until, String(now() + Number(answer.expires_in || 3600) * 1000));
          await fetchEmail(answer.access_token);
        }
        return true;
      }
      throw new Error('Google Drive 응답을 읽지 못했습니다.');
    },

    async access() {
      const until = Number(get(GDRIVE_KEYS.until) || 0);
      const held = get(GDRIVE_KEYS.access);
      if (held && until - now() > 60000) return held;
      if (refreshing) return refreshing;
      const refresh = get(GDRIVE_KEYS.refresh);
      if (!refresh) {
        throw Object.assign(new Error('Google Drive 인증이 만료되었습니다. 다시 연결해 주세요.'), {need: 'gdrive', expired: true});
      }
      refreshing = given((async () => {
        const body = new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: refresh,
          client_id: self.clientId,
          ...(self.clientSecret ? {client_secret: self.clientSecret} : {})
        });
        const response = await fetchImpl(GDRIVE.token, {
          method: 'POST',
          headers: {'Content-Type': 'application/x-www-form-urlencoded'},
          body: String(body)
        });
        const answer = await response.json().catch(() => ({}));
        if (!response.ok || !answer.access_token) {
          if (takenBack(response.status, answer)) {
            folderIds.clear();
            set(GDRIVE_KEYS.refresh, '');
            set(GDRIVE_KEYS.access, '');
            set(GDRIVE_KEYS.until, '');
            set(GDRIVE_KEYS.expired, '1');
            throw Object.assign(new Error(gdriveWhy(answer, response.status)), {need: 'gdrive', expired: true});
          }
          set(GDRIVE_KEYS.access, '');
          set(GDRIVE_KEYS.until, '');
          throw Object.assign(new Error(gdriveWhy(answer, response.status)), forReader(response.status) ? {need: 'gdrive'} : {});
        }
        set(GDRIVE_KEYS.expired, '');
        set(GDRIVE_KEYS.access, answer.access_token);
        set(GDRIVE_KEYS.until, String(now() + Number(answer.expires_in || 3600) * 1000));
        return answer.access_token;
      })());
      try { return await refreshing; }
      finally { refreshing = null; }
    },

    async download(path, onPart = null, onPiece = null) {
      let hit = await resolveFile(path);
      if (!hit) {
        const name = String(path || '').split('/').pop();
        hit = await searchByName(name);
      }
      if (!hit || !hit.id) {
        throw Object.assign(new Error('Google Drive에 이 파일이 없습니다. 폴더 경로나 동기화가 끝났는지 확인하세요.'), {missing: true});
      }
      return await apiGet(`${GDRIVE.files}/${encodeURIComponent(hit.id)}`, {alt: 'media', supportsAllDrives: 'true'}, {binary: true, onPart, onPiece});
    },

    async list(folder) {
      const resolved = await resolveFolder(folder);
      if (!resolved || !resolved.id) return [];
      const cleanFolder = '/' + stripDriveRoot(folder).replace(/^\/+/, '');
      const out = [];
      let pageToken = '';
      for (let page = 0; page < 40; page++) {
        const q = `'${escDriveQ(resolved.id)}' in parents and trashed = false and mimeType != 'application/vnd.google-apps.folder'`;
        const params = {
          q, fields: 'nextPageToken,files(id,name,size,modifiedTime)',
          pageSize: '500', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true',
          ...(resolved.driveId ? {corpora: 'drive', driveId: resolved.driveId} : {})
        };
        if (pageToken) params.pageToken = pageToken;
        const answer = await apiGet(GDRIVE.files, params);
        for (const f of answer.files || []) {
          if (!f || !f.name) continue;
          out.push({
            name: f.name,
            path: `${cleanFolder === '/' ? '' : cleanFolder}/${f.name}`,
            size: Number(f.size) || 0,
            at: f.modifiedTime || ''
          });
        }
        if (!answer.nextPageToken) break;
        pageToken = answer.nextPageToken;
      }
      return out;
    },

    /* Drive media downloads require an Authorization header, so audio elements use cached download bytes. */
    async link() { return ''; },

    async find(path) {
      const name = String(path || '').split('/').pop();
      const hit = await searchByName(name);
      return hit ? `/${hit.name}` : '';
    },

    async probe(folder = self.base) {
      const cleanPath = stripDriveRoot(folder || '') || '/';
      if (!self.linked) return {state: self.expired ? 'auth' : 'unlinked', path: cleanPath};
      try {
        const dir = await resolveFolder(cleanPath);
        if (!dir) {
          const leaf = escDriveQ(cleanPath.split('/').filter(Boolean).pop() || 'Zotero');
          const suggestions = [];
          try {
            const found = await apiGet(GDRIVE.files, {
              q: `mimeType = 'application/vnd.google-apps.folder' and 'root' in parents and name contains '${leaf}' and trashed = false`,
              pageSize: '5',
              fields: 'files(id,name)',
              supportsAllDrives: 'true',
              includeItemsFromAllDrives: 'true'
            });
            const seen = new Set();
            for (const f of (found && found.files) || []) {
              if (!f || !f.name) continue;
              const cand = `/${f.name}`;
              if (seen.has(cand)) continue;
              seen.add(cand);
              suggestions.push(cand);
              if (suggestions.length >= 3) break;
            }
          } catch (_) {}
          return {state: 'missing', path: cleanPath, suggestions};
        }
        const params = {
          q: `'${escDriveQ(dir.id)}' in parents and trashed = false`,
          pageSize: '25',
          fields: 'nextPageToken,files(id,name,mimeType)',
          supportsAllDrives: 'true',
          includeItemsFromAllDrives: 'true'
        };
        if (dir.driveId) { params.corpora = 'drive'; params.driveId = dir.driveId; }
        const answer = await apiGet(GDRIVE.files, params);
        const files = Array.isArray(answer && answer.files) ? answer.files : [];
        let pdfs = 0, audio = 0, folders = 0, hasFacts = false;
        for (const f of files) {
          if (!f || !f.name) continue;
          if (f.mimeType === 'application/vnd.google-apps.folder') folders++;
          else if (/\.pdf$/i.test(f.name)) pdfs++;
          else if (/\.m4b$/i.test(f.name)) audio++;
          if (f.name === FACTS_FILE) hasFacts = true;
        }
        const items = files.length;
        return {state: items ? 'ok' : 'empty', path: cleanPath, pdfs, audio, folders, hasFacts, items, hasMore: !!(answer && answer.nextPageToken)};
      } catch (err) {
        if (err && (err.need === 'gdrive' || err.expired)) return {state: 'auth', path: cleanPath, error: err.message || ''};
        if (err instanceof TypeError || /network|load failed|fetch/i.test(String(err && err.message || ''))) {
          return {state: 'offline', path: cleanPath};
        }
        return {state: 'error', path: cleanPath, error: String(err && err.message || '')};
      }
    },

    forget() {
      folderIds.clear();
      for (const key of [GDRIVE_KEYS.refresh, GDRIVE_KEYS.access, GDRIVE_KEYS.until, GDRIVE_KEYS.pkce, GDRIVE_KEYS.state, GDRIVE_KEYS.expired]) {
        set(key, '');
      }
    }
  };
  return self;
}

/* ---------- one paper's file ---------- */
/* The whole of an answer, with word of it (`onPart`) as each part of it comes: on a slow signal a paper of thirty
   megabytes is minutes on its way, and one that is coming is not one that is not. Told `false`, it lets go of the rest.

   What is too long to be held in hand is handed on a PIECE at a time (`onPiece`), and no more of it is taken before that has
   been put away: a phone closes a page that holds eighty megabytes of a voice. What comes back is then the end of it alone. */
export const PIECE = 4 * 1024 * 1024;
export async function wholeOf(response, onPart = null, onPiece = null) {
  const reader = (onPart || onPiece) && response.body && typeof response.body.getReader === 'function' ? response.body.getReader() : null;
  if (!reader) return response.arrayBuffer();
  const parts = [];
  let size = 0, held = 0;
  const joined = () => {
    const whole = new Uint8Array(held);
    for (let at = held = 0; parts.length;) { const part = parts.shift(); whole.set(part, at); at += part.byteLength; }
    return whole.buffer;
  };
  try {
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      parts.push(part.value);
      size += part.value.byteLength; held += part.value.byteLength;
      if (onPart && onPart(size) === false) throw new Error('not wanted any more');
      if (onPiece && held >= PIECE) await onPiece(joined());
    }
  } catch (error) { reader.cancel().catch(() => {}); throw error; }
  return joined();
}
/* From this phone first, then from wherever it lives. Kept apart from the app so the order, the
   errors and what is asked of each service are checked without a phone. */
export async function paperFile({
  attachment, base = '', gdriveBase = '', cache = null, zoteroFile = null,
  dropbox = null, gdrive = null, onStep = () => {}, onPart = null
} = {}) {
  const key = (attachment && (attachment.key || attachment.data?.key)) || '';
  if (cache) {
    const held = await cache.get(key).catch(() => null);
    if (held && held.byteLength) { cache.touch?.(key); return held; }
  }
  const prefer = gdrive?.linked && !dropbox?.linked ? 'gdrive' : 'dropbox';
  const source = fileSource(attachment, base, {gdriveBase: gdriveBase || gdrive?.base || '', prefer});
  if (source.kind === 'none') {
    throw Object.assign(new Error(source.why === 'link'
      ? '이 첨부는 파일이 아니라 링크입니다.'
      : '이 첨부의 파일 위치를 알 수 없습니다.'), {source});
  }
  onStep('내려받는 중…');
  let bytes;
  if (source.kind === 'zotero') {
    if (!zoteroFile) throw new Error('Zotero에서 파일을 가져올 수 없습니다.');
    bytes = await zoteroFile(key, onPart);
  } else if (source.kind === 'gdrive') {
    if (!gdrive || !gdrive.linked) {
      throw Object.assign(new Error(gdrive?.expired
        ? 'Google Drive 인증이 만료되었습니다. 다시 연결해 주세요.'
        : '이 PDF는 Google Drive 폴더에 있습니다. Google Drive를 연결해 주세요.'), {need: 'gdrive', expired: !!gdrive?.expired, source});
    }
    try {
      bytes = await gdrive.download(source.path, onPart);
    } catch (error) {
      if (error && error.missing && source.dropboxPath && dropbox && dropbox.linked) {
        bytes = await dropbox.download(source.dropboxPath, onPart);
      } else throw error;
    }
  } else {
    if (dropbox && dropbox.linked) {
      try {
        bytes = await dropbox.download(source.path, onPart);
      } catch (error) {
        if (error && error.missing && source.gdrivePath && gdrive && gdrive.linked) {
          bytes = await gdrive.download(source.gdrivePath, onPart);
        } else throw error;
      }
    } else if (gdrive && gdrive.linked && source.gdrivePath) {
      bytes = await gdrive.download(source.gdrivePath, onPart);
    } else if (gdrive && gdrive.expired && (!dropbox || !dropbox.appKey)) {
      throw Object.assign(new Error('Google Drive 인증이 만료되었습니다. 다시 연결해 주세요.'), {need: 'gdrive', expired: true, source});
    } else {
      throw Object.assign(new Error('이 PDF는 클라우드 폴더에 있습니다. Dropbox 또는 Google Drive를 연결해 주세요.'), {need: 'dropbox', source});
    }
  }
  if (!bytes || bytes.byteLength < 5) throw new Error('받은 파일이 비어 있습니다.');
  if (cache) await cache.put(key, bytes).catch(() => {});
  return bytes;
}

/* ---------- the audio this Mac baked ----------
   The Zotero plugin's bridge reads a whole paper with Supertonic and leaves one m4b audiobook in a
   sync folder (bridge/tts/book.mjs). Dropbox is already connected here for the PDFs, so that file is
   reachable from the phone: it is the same voice the Mac has, it plays with the screen off, and the
   car's buttons work on it, none of which a web page's own speech can do.

   The name has to be worked out the same way the baker worked it out, which is why safeName is
   repeated here rather than guessed at. */
export const AUDIO_BASE = '/논문 음성';
export const AUDIO_KEY = 'np.db.audio';

export function safeName(title, limit = 90) {
  const one = String(title == null ? '' : title).replace(/\s+/g, ' ').trim();
  const safe = one.replace(/[\/\\:*?"<>|\x00-\x1f]/g, '-').replace(/^[.\s-]+/, '').replace(/[.\s-]+$/, '');
  if (!safe) return '논문';
  return safe.length <= limit ? safe : safe.slice(0, limit).replace(/\s+\S*$/, '') || safe.slice(0, limit);
}

/* Where to look, newest copy first: a paper baked twice is "<name> (2).m4b". */
export function bakedPaths(title, folder = AUDIO_BASE, copies = 4) {
  const base = safeName(title), where = String(folder || AUDIO_BASE).replace(/\/+$/, '') || AUDIO_BASE;
  const out = [];
  for (let n = copies; n >= 2; n--) out.push(`${where}/${base} (${n}).m4b`);
  out.push(`${where}/${base}.m4b`);
  return out;
}

/* The bytes of the baked paper, and the sidecar beside it when there is one. Nothing is downloaded
   twice: what the phone already has is kept in the same store the PDFs use. */
/* What the Mac has baked. One listing answers for every paper, so it is kept — but not for the
   whole life of the app: the Mac bakes while the phone is open, and a listing taken this morning
   says a paper finished at noon was never baked. It is taken again when it is older than a few
   minutes, and a pull to refresh takes it again at once.

   Not to have been able to take it (`error`) is not the same as its being empty: the one there was
   is still what is known, and the next to look asks again. */
export const INDEX_FRESH = 180000;
export function bakedIndex({dropbox, folder = AUDIO_BASE, fresh = INDEX_FRESH, now = () => Date.now()} = {}) {
  let held = null, at = 0, lastError = null;
  let asks = 0, heard = 0, asking = null;       // the questions put, the last of them that is answered, and who waits
  const tell = () => { const one = asking; asking = null; if (one) { clearTimeout(one.clock); one.told(); } };
  function ask() {
    const mine = ++asks;
    const fail = error => { if (mine === asks && mine > heard) { lastError = error || new Error('list failed'); tell(); } };
    asking = {clock: setTimeout(() => fail(lost()), HUNG)};
    asking.over = new Promise(told => { asking.told = told; });
    // Whichever answer is here first is the list, a slow one that was no longer waited for as well.
    dropbox.list(folder).then(list => {
      if (mine < heard) return;
      held = list; at = now(); lastError = null; heard = asks;
      tell();
    }, fail);
  }
  return {
    async names({refresh = false} = {}) {
      if (held && !refresh && !lastError && now() - at < fresh) return held;
      if (!dropbox || !dropbox.linked) { held = []; at = now(); lastError = null; return held; }
      if (!asking) ask();                       // two papers opened at once ask one question between them
      await asking.over;
      return held || [];
    },
    /* Whether this one name is there, without a fresh listing when one was just taken. */
    async has(name) {
      const list = await this.names();
      return list.some(entry => entry.name === name);
    },
    get taken() { return at; },
    get error() { return lastError; },
    forget() { held = null; at = 0; lastError = null; }
  };
}

/* `whole`: not from a link, but all of it here first -- for a voice that has broken off on its way already. */
export async function bakedAudio({title, folder = AUDIO_BASE, dropbox, cache = null, index = null,
                                  stream = true, whole = false, refresh = false, onStep = () => {}} = {}) {
  const paths = bakedPaths(title, folder);
  /* Looked for on this phone before anything is asked of the cloud it came from: a file that is here
     plays with no signal, and after the connection has been lost or taken off. */
  for (const path of cache ? paths : []) {
    const held = await cache.get(path).catch(() => null);
    if (!held) continue;
    cache.touch?.(path);          // still listened to, so not the next thing to make room with
    return {path, bytes: held, fromCache: true};
  }
  if (!dropbox || !dropbox.linked) return null;
  /* One listing of the folder decides which of the names is there, instead of a failed download for
     each name that is not. */
  const listing = index ? await index.names({refresh}) : null;
  /* macOS hands a Korean name over decomposed and Dropbox holds it composed, so the two spellings
     of one name are compared in one spelling. */
  const there = listing ? new Set(listing.map(entry => String(entry.name).normalize('NFC'))) : null;
  const want = there ? paths.filter(path => there.has(path.split('/').pop().normalize('NFC'))) : paths;
  if (!want.length) return null;
  onStep('찾는 중');
  /* Played from a link rather than fetched whole. A baked paper is 10–30 MB: waiting for all of it
     before the voice was even offered meant that on a phone away from wifi the Mac's voice simply
     never appeared, which looked exactly like nothing having been baked. */
  const linked = async path => { try { return await dropbox.link(path); } catch (_) { return ''; } };
  for (const path of stream && !whole ? want : []) {
    const url = await linked(path);
    if (url) return {path, url, fromCache: false};
  }
  for (const path of want) {
    let bytes = null;
    try {
      // Put away as it comes, and played from there. With no room for it here there is only the hand to hold it in.
      if (await putAway(path, dropbox, cache)) bytes = await cache.get(path).catch(() => null);
      if (bytes) return {path, bytes, fromCache: false, kept: true};
      const url = whole ? await linked(path) : '';
      if (url) return {path, url, fromCache: false};
      bytes = await dropbox.download(path);
    } catch (error) { if (error && error.missing) continue; throw error; }
    if (!bytes) continue;
    if (cache && !cache.fill) await cache.put(path, bytes).catch(() => {});
    return {path, bytes, fromCache: false};
  }
  return null;
}
/* A voice put away on this phone as it comes, a piece at a time, where what keeps the files here can take it so (`fill`).
   Whether it is here then: there may be no room for it. */
const putAway = async (path, dropbox, cache) =>
  !!(cache && cache.fill) && cache.fill(path, (onPart, onPiece) => dropbox.download(path, onPart, onPiece));

/* The times the baker leaves beside a voice, under the same name. */
const timesOf = path => String(path || '').replace(/\.m4b$/, '.json');

/* The same paper put away for a journey with no signal. Called once the reader is actually
   listening to it, not when it is merely offered: nobody wants 20 MB spent on a paper they
   glanced at.

   It is two files, and a voice with no times beside it is not offered at all, so both are kept. The
   times go first: they are the ones being followed at this moment (`marks`), or fetched if nobody
   has them, and a phone that holds the voice then holds the times as well. */
export async function keepBaked({path, dropbox, cache, marks = null}) {
  if (!path || !dropbox || !cache) return false;
  const times = timesOf(path);
  const held = await cache.get(path).catch(() => null);
  if (!held || !(await cache.get(times).catch(() => null))) {
    const beside = marks ? new TextEncoder().encode(JSON.stringify(marks)) : await dropbox.download(times).catch(() => null);
    if (beside) await cache.put(times, beside).catch(() => {});
  }
  if (held) return true;
  let bytes = null;
  try {
    if (cache.fill) return await putAway(path, dropbox, cache);
    bytes = await dropbox.download(path);
  } catch (_) { return false; }
  if (!bytes) return false;
  return (await cache.put(path, bytes).catch(() => false)) !== false;
}

/* The times beside the audio: chapters, and where every sentence starts. Missing is not a failure —
   the file plays without it, it just cannot follow along.

   A voice kept on this phone (`kept`) is followed by the times kept with it. The Mac may have baked
   the paper again since, and those times belong to that voice, not to this one. A voice put away
   before its times were kept too gets them here, the first time there is signal to ask with, and so
   does one that has only now been put away (`keep`). */
export async function bakedMarks({path, dropbox = null, cache = null, kept = false, keep = false}) {
  if (!path) return null;
  const times = timesOf(path);
  const read = bytes => (bytes ? JSON.parse(new TextDecoder().decode(bytes)) : null);
  const here = async () => { try { return read(cache && await cache.get(times)); } catch (_) { return null; } };
  const mine = kept ? await here() : null;
  if (mine) return mine;
  try {
    const bytes = await dropbox.download(times);
    const marks = read(bytes);
    if ((kept || keep) && cache && marks) await cache.put(times, bytes).catch(() => {});
    return marks;
  } catch (_) { return kept ? null : here(); }
}

/* ---------- what Zotero does not know ----------
   The impact factor, how often a paper has been cited, and where the work was done are all worked
   out by the Zotero plugin on the Mac and kept in its own data file. None of it is in Zotero, so
   none of it comes down the API. The plugin leaves a small file beside the baked audio
   (`library.json`, about 140 KB for 1,200 papers, no titles and no abstracts in it) and this reads
   it: once per session, from the folder the phone is already listing. */
export const FACTS_FILE = 'library.json';

export async function libraryFacts({folder = AUDIO_BASE, dropbox, index = null, refresh = false} = {}) {
  if (!dropbox || !dropbox.linked) return null;
  const where = `${String(folder || AUDIO_BASE).replace(/\/+$/, '')}/${FACTS_FILE}`;
  if (index) {
    const listing = await index.names({refresh});
    if (!listing.some(entry => entry.name === FACTS_FILE)) return null;
  }
  let bytes = null;
  try { bytes = await dropbox.download(where); }
  catch (error) { if (error && error.missing) return null; throw error; }
  if (!bytes) return null;
  let parsed = null;
  try { parsed = JSON.parse(new TextDecoder().decode(bytes)); } catch (_) { return null; }
  if (!parsed || typeof parsed !== 'object' || !parsed.papers) return null;
  return {papers: parsed.papers || {}, journals: parsed.journals || {}, made: parsed.made || ''};
}

/* A two-letter country as the flag a phone draws for it. Anything else is left as it came. */
export function flagOf(code) {
  const two = String(code || '').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(two)) return '';
  return String.fromCodePoint(...[...two].map(letter => 0x1f1e6 + letter.charCodeAt(0) - 65));
}

/* The ink the Mac paints this journal's name in — light and dark, both measured there against the
   page they are read on. A journal whose masthead has no colour of its own (Nature's is black) has
   none here either, and its name is left in the plain meta ink rather than dressed in a grey that
   would say the same as every other grey. */
export function inkFor(facts, venue) {
  const name = String(venue || '').trim();
  const row = facts && facts.journals ? facts.journals[name] : null;
  return row && row.ink && row.inkDark ? {ink: String(row.ink), dark: String(row.inkDark)} : null;
}

/* The seven colours a paper can be marked with by hand on the Mac. The plugin names the same seven
   and a test holds the two lists together, the way it does for the bands. */
export const MARKS = ['red', 'orange', 'gold', 'green', 'teal', 'blue', 'purple'];
export const markOf = fact => (fact && MARKS.includes(fact.mark) ? fact.mark : '');

/* The band a journal's figure falls in, the same four the plugin uses. */
export const BANDS = [[30, 'top'], [10, 'high'], [5, 'mid'], [0, 'low']];
export function bandOf(jif) {
  const n = Number(jif);
  if (!Number.isFinite(n) || n <= 0) return '';
  for (const [floor, name] of BANDS) if (n >= floor) return name;
  return 'low';
}
