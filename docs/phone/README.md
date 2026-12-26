# Zotero Link — your Zotero library on a phone

A lightweight, installable web app (PWA) for reading, annotating, translating, and listening to your Zotero library on iPhone, iPad, Android, or desktop browsers. No app store, no account of its own, and no backend server.

**Open app:** **<https://jaeyoonsung.github.io/zotero-plugins/phone/>**

> **Privacy & multi-user access:** The URL above serves only the static app shell (HTML, CSS, JavaScript). Anyone can open the same address and connect **their own** Zotero, Dropbox, or Google Drive account. All API keys, OAuth tokens, library metadata, PDFs, and translation caches live strictly inside each device's browser storage (`localStorage` and `IndexedDB`) — nothing passes through our servers, and no user can see another user's library. *(Note: browser `localStorage` is scoped to the `jaeyoonsung.github.io` origin; live machine translation sends the paragraph text you translate directly from your browser to Google Translate / MyMemory, or to Gemini / OpenAI if you enter an optional AI key.)*

---

## Screens at a glance

*Every screenshot below uses a demonstration library of well-known public papers.*

| Library | Article reader & highlights | Split-view translation (phone) |
| :---: | :---: | :---: |
| <img src="../images/zoterolink-library.png" alt="Zotero Link library screen with grouped cards, reading status dots, journal colours, impact factor badges, citations, flags, and resume card" width="260"> | <img src="../images/zoterolink-read-marks.png" alt="Mobile article reader showing a yellow highlight with memo and the floating 8-colour Zotero annotation bar" width="260"> | <img src="../images/zoterolink-translate-stack.png" alt="Top and bottom split-view translation on a phone with a draggable divider and synced paragraph highlight" width="260"> |

| Interleaved bilingual (dark mode) | Read-aloud player (dark mode) |
| :---: | :---: |
| <img src="../images/zoterolink-translate-inline.png" alt="Paragraph-by-paragraph interleaved bilingual translation inside dark mode article reader" width="280"> | <img src="../images/zoterolink-listen.png" alt="Dark mode read-aloud TTS player highlighting the active sentence with section jump chips, driving mode toggle, and speed strip" width="280"> |

![Side-by-side split-view translation on an iPad showing the English original on the left and the synced Korean translation on the right](../images/zoterolink-translate-ipad.png)

---

## Quick setup (1 minute)

### 1. Connect Zotero

1. Create a private API key at **<https://www.zotero.org/settings/keys/new>**.
2. Under **Personal Library**, check all three permissions and click **Save Key**:
   - **Allow library access** (required to read your library)
   - **Allow notes access** (required to view/reuse notes and saved translations)
   - **Allow write access** (required to highlight, underline, rate, change status, or add memos)
   - *Leave **Default Group Permissions** as `None` — Zotero Link connects only to your personal library.*
3. Open **<https://jaeyoonsung.github.io/zotero-plugins/phone/>** in Safari (or Chrome), **paste your API key**, and tap **Connect**.
   - You can leave **User number** blank: Zotero Link detects your numeric Zotero User ID automatically via `GET /keys/current` (pasting `userID:apiKey` works too).
4. You can verify, copy, or replace your key anytime under **Settings → Zotero** — and under **Settings → Home Screen app**, tap **Save backup file** once to save `zoterolink-backup.json` (Zotero + Dropbox + Google Drive + optional AI key) to iCloud Drive or your password manager. If iOS ever clears web storage, tap **Restore from backup file** on the setup screen (no need to create a new Zotero API key).

> **Already have a key that gets refused when highlighting?** Open **<https://www.zotero.org/settings/keys>**, edit the key stored on your phone, turn on **Allow write access**, and click **Save Key** (or paste a new key in **Settings → Zotero → API key**).

### 2. Add to your iPhone / iPad Home Screen

On iOS, a Home Screen web app has its own storage separate from Safari. To carry your keys across automatically:

1. In Safari, open **Settings** (bottom-right gear) → **Home Screen app** → tap **Carry the key too**.
2. Tap Safari's **Share** button → **Add to Home Screen** (appears as **Zotero Link**).
3. On first launch (when the Home Screen app has no saved account yet), it imports your Zotero key (plus Dropbox and offline refresh-enabled Google Drive credentials) and immediately strips `#k=...` from the address bar — once an account is stored, a saved icon URL never overwrites it (and malformed `#k=...` hashes are stripped too), while if iOS ever clears `localStorage` the saved Home Screen icon and IndexedDB backup automatically recover your key. In Safari, `#k=...` can be cleared right away with **Clear key from address**, and is also cleared automatically on `pagehide` or after **10 minutes**.

> **Important when sharing the link:** **Carry the key too** temporarily embeds `#k=...` (your private key and long-lived refresh tokens; short-lived 1-hour Drive access tokens are omitted) in Safari's address bar until you tap **Clear key from address**, leave the page, or 10 minutes pass. When sharing Zotero Link with colleagues, **always copy only the clean base URL** (`https://jaeyoonsung.github.io/zotero-plugins/phone/`) with nothing after `#`.

---

## PDF storage: Zotero Cloud, Dropbox, or Google Drive

Where your PDFs live determines whether you need a cloud connection:

| How Zotero stores your PDFs | Extra setup required? |
|---|---|
| **Zotero Cloud storage** (`imported_file` / `imported_url`) | **None.** PDFs download directly through your Zotero API key. |
| **Linked files in Dropbox** (ZotMoov, Attanger, ZotFile) | Connect **Dropbox** in **Settings → Dropbox — original PDFs**. |
| **Linked files in Google Drive** (ZotMoov, Attanger, ZotFile) | Connect **Google Drive** in **Settings → Google Drive — original PDFs**. |
| **Both Dropbox and Google Drive** | Connect both — full paths route by whichever root marker appears first, missing relative files fall back to the other cloud, and **Settings → Library → Audio cloud** chooses which cloud serves pre-baked audio & library facts. |

| Zotero & Translation settings | Dropbox & Google Drive settings |
| :---: | :---: |
| <img src="../images/zoterolink-settings.png" alt="Settings screen showing live Zotero Read and write permission check, optional AI translation key, language, appearance, and build version" width="280"> | <img src="../images/zoterolink-cloud.png" alt="Settings screen showing Dropbox and Google Drive PDF storage cards with Connected status dots and folder paths" width="280"> |

### Connecting Dropbox (PKCE — no client secret)

1. Go to **<https://www.dropbox.com/developers/apps>** → **Create app** → **Scoped access** → **Full Dropbox**.
2. **Permissions** tab: enable `files.metadata.read` and `files.content.read`, then click **Submit**.
3. **Settings** tab → **Redirect URIs**: add `https://jaeyoonsung.github.io/zotero-plugins/phone/` and click **Add**.
4. In Zotero Link (**Settings → Dropbox**), paste the **App key**, set your Zotero folder path inside Dropbox (e.g. `/Zotero`), and tap **Connect**. **Save folder** changes the folder later and leaves the connection as it is.

*Sharing one Dropbox App key with a lab or team:* In the Dropbox App Console, click **Enable additional users** (development mode supports up to 500 users). Each person still logs into and sees only **their own** Dropbox account.

### Connecting Google Drive (zero-secret token or PKCE refresh)

1. In **<https://console.cloud.google.com/apis/library/drive.googleapis.com>**, create a project and enable **Google Drive API**.
2. Under **OAuth consent screen** (External), add your Google account email under **Test users** (no Google app verification needed for personal/lab use, up to 100 test users).
3. Under **Credentials → Create Credentials → OAuth client ID → Web application**, add `https://jaeyoonsung.github.io/zotero-plugins/phone/` under **Authorized redirect URIs**.
4. In Zotero Link (**Settings → Google Drive**), paste your **Client ID**, set your folder path (default `/Zotero`, leading `/My Drive` or `/내 드라이브` is stripped automatically), and tap **Connect**:
   - **Client ID only (fastest):** uses read-only OAuth tokens valid for 1 hour, remembers your email (`login_hint`), and offers a one-tap **Reconnect Google Drive** button right on the PDF screen when a token expires.
   - **Client ID + Client Secret (optional):** uses PKCE + `access_type=offline` to obtain a refresh token so Google Drive stays connected automatically in the background just like Dropbox.

Google Drive path matching supports relative `attachments:...` paths, macOS CloudStorage (`GoogleDrive-<email>/My Drive/...` and `내 드라이브/...`), Windows virtual drives (`G:\My Drive\...`), legacy `Google Drive` folders, Shared Drives (`includeItemsFromAllDrives`), single quotes in filenames, Korean NFC/NFD normalization, and filename search fallback for moved files.

---

## Features

### Library & organisation
- **Full library, fast incremental sync:** pages in thousands of items once (`IndexedDB`) and pulls only changes afterwards (`?since=`, `/deleted`, the trash included). Once a week it holds itself against Zotero's own list of keys and versions and fetches whatever is missing or out of date, without being asked.
- **Six sort orders with section headings:** Recently added, Recently viewed, Recently modified, Year, Rating, and Title, with an edge index rail for jumping through long lists.
- **Gestures & batch actions:** swipe left/right on a row to toggle reading status (with live preview and **Undo**), long-press for quick actions (Listen, Open PDF, Copy citation, Share, Status), or enter multi-select to update status/ratings across many papers at once.
- **Resume card:** the top of the library surfaces where you last stopped reading or listening, with progress bar and one-tap resume. A paper opens again at the very line it was left at, whatever its figures, the size of the letters or the width of the screen have done to its length since.
- **Filtering & search:** filter by collections (nested tree), tags, status (`All`, `Reading`, `Unread`, `Done`), rating, or Mac-baked audio. Search covers title, authors, journal, year, DOI, tags, and abstract with accent folding (`Muller` finds `Müller`), match highlights, and 6-item search history.
- **Desktop plugin data compatibility:** shares the exact status tags (`/unread`, `/reading`, `/done`) and `Rating: N` Extra field used by **Style Custom**. Optional `library.json` (exported beside baked audio by Style Custom) adds JIF band badges, citation counts, journal brand colours, and corresponding-author country flags.
- **Export & citation:** copy DOI, web link, slide-ready citation line, or properly braced BibTeX directly from any paper's detail screen.

### Mobile article reader & original PDF
- **`Read` mode (default) & `PDF` mode:** converts academic PDFs into a comfortable single-column mobile article layout (`Abstract`, `Intro`, `Results`, `Methods` jump pills, adjustable font size `A-` / `A+`), or switch to the original rendered PDF (`pdf.js`) in one tap with pinch-to-zoom, double-tap 2× zoom, and fullscreen tap-to-hide chrome.
- **Figure, reference & outline navigator:** extract and jump to figures/tables, numbered references, and section headings; inspect inline citations and zoom figures in a lightbox. On a paper's first page the numbers behind the authors' names and before their addresses are left alone: they are not references.
- **Themes:** automatic Light / Dark following the device (or manual override), plus PDF **Night** and **Sepia** modes.
- **Offline cache:** PDFs opened once stay cached on-device (LRU up to 250 MB) and reopen with no signal. What is on the phone is opened from the phone without asking the network first, so a tunnel that swallows requests holds nothing up: the PDF, the text read aloud, a saved translation, and the paper's notes and marks — as of the last sync, with whatever was changed here since. Clear anytime in **Settings → Library → Clear PDFs**.
- **A paper that would not come is asked for again:** one that could not be opened, or read aloud, for want of a signal opens by itself when the signal is back, and **Retry** (`다시 시도`) asks at once. One that is only slow is not given up: after twenty seconds the screen says that it is still being waited for, and it opens when it comes. Until then its words can be read, if they are here.
- **A file is this paper's or it is not opened:** a PDF that is no longer where Zotero has it is looked for in the Dropbox by its name, and only a single file of exactly that name is taken. One that is merely like it belongs to another paper, and of two of the same name nobody can say which it is: the screen says so.
- **A paper that was left stays left:** go back while a paper is still on its way and it does not come up under the next one. Its file is kept for next time, a line already asked for in it is still saved to it, and its voice, marks, translation and place in the audio stay its own. It is off the lock screen and out of the car's buttons as well, and nothing that comes for it afterwards, or stops coming, puts it on again.

### Split-view & bilingual translation
Tap **Translate** (`번역`) on any open paper — works in both **Read** and **PDF** modes:
- **Three layouts** (cycle in one tap):
  - **Top / Bottom** *(phone default `< 720 px`)*: original above, translation below, separated by a draggable divider with snap detents (`32%` / `48%` / `66%`, remembered across sessions).
  - **Side by side** *(iPad & wide-screen default `≥ 720 px`, also selectable on phones)*: 50/50 left-and-right bilingual columns.
  - **By paragraph** *(available in `Read` mode)*: interleaved translation cards directly underneath each original paragraph, collapsing the panel into a slim bottom bar.
- **Scroll & tap sync:** scrolling the original paper highlights and follows along in the translation pane; tapping any translated card jumps the original view back to that paragraph or page. Long-press any paragraph in `Read` mode to translate just that paragraph.
- **Zero-setup translation + Zotero reuse + optional AI key:**
  1. Reuses saved Zotero desktop translation child notes instantly (`0 ms`, works offline, never sent to an external translator). Korean and English each have a note of their own: the language button shows, keeps, and saves that one only, going by what a note is written in and not just by the `(KO)` or `(EN-US)` after its title.
  2. Falls back to free browser-CORS auto-translation (unofficial `translate.googleapis.com` `client=gtx` endpoint with cooldown fallback to MyMemory, UTF-8 byte-chunked for Korean/CJK text), protecting scientific tokens (`Fig. 2A`, `Table S1`, `Extended Data`, `[1–5]`) from literal mistranslation while leaving surrounding prose intact.
  3. Optionally enter your own **Gemini** (`AIza…`, sent via `x-goog-api-key` header) or **OpenAI** (`sk-…`) key under **Settings → Translation** for higher-quality technical terminology; refused keys notify you via toast before falling back. *(DeepL is omitted because its API blocks direct browser CORS requests.)*
- **Visible-first lazy loading & caching:** translates visible paragraphs first (or tap **Translate all** / stop anytime — paced with a 429 rate-limit circuit breaker) and caches results in `IndexedDB` (up to 150 papers) for offline re-reading.
- **Saving adds to a note and takes nothing out of it:** the paragraphs translated here go into the note Zotero already has in that language, where they are read. Everything else in it stays as it is — paragraphs this phone does not show, words you corrected on the Mac, whatever you wrote in between. Only a paragraph you had translated again here takes the place of its old translation, and a note that has not been on this screen is shown first. Where the note keeps another translation of a paragraph than the one on the screen, the app says so instead of just "saved"; and a translation note that has been put in the trash is left there, and a new one made.

### Highlighting, underlining, Apple Pencil ink & memos
- Works natively in **both** the **Mobile Article Reader (`Read`)** and the **Original PDF (`PDF`)** view.
- Select text to reveal a floating frosted-glass bar: **Highlight**, **Underline**, **Copy**, inline **Memo**, and **all eight Zotero colours** as one-tap dots. Tap or trackpad-click any existing mark to recolour, edit its memo, copy, or delete.
- **Apple Pencil & freehand ink (`PDF` mode):** tap **Draw** (`필기`, or press `P`) to sketch directly on PDF pages with 120 Hz coalesced pointer sampling, automatic palm rejection, 8 Zotero colours, 3 pen widths, and instant **Undo** (`⌘Z`). Saved as native Zotero `ink` annotations (`annotationType: 'ink'`, PDF bottom-left user-space vector paths) and renders existing Zotero Desktop/iPad drawings cleanly as crisp SVG.
- **iPad & desktop layout:** on screens `≥ 900 px` (iPad landscape / Mac), the library opens in a **Master-Detail Split View** (`390 px` list + right detail pane) for one-tap and arrow-key paper switching without losing scroll position. Inside the reader (`≥ 860 px`), the navigator rail, paper view, and pinned figures or side-by-side translation sit side-by-side with responsive width clamping and trackpad pinch-to-zoom (Safari gesture & `Ctrl+wheel`).
- **The same two edges on every screen:** on anything wider than a phone the title row, the cards, the panels and the bar at the foot begin and end on the edges of one column, `760 px` wide in the middle. On a phone lying on its side both edges keep clear of the camera, whichever side it is on, and at the very end of what is read aloud a line of the last sentence stays in sight, in driving mode too.
- **True Zotero annotation items:** every highlight, underline, and ink drawing is posted as a child of the PDF attachment in bottom-left PDF user-space coordinates with a valid Zotero sort index (`\d{5}|\d{6}|\d{5}`), hyphenation tidied (`RNA-\nguided` kept, `fif-\nty` joined). Desktop Zotero picks it up automatically via Zotero's streaming sync API.
- **One-tap annotation export:** copy every highlight and note in page order with the paper's citation header.
- **A line can be drawn before the PDF is there:** words marked while the paper is still opening are painted at once, and are looked for in the PDF when it opens. If it does not open, the line waits on the phone with the other changes and goes out the next time it does. Words the PDF does not have are not marked: the screen says so, and a memo written with them is kept.
- **Written down before it is sent:** every change — a note, a mark, a tag, the stars, a status, a saved translation — is stored on the phone first and struck off only when Zotero is known to have it. Close the app while it is on its way and it goes out the next time the app is opened, once.
- **Offline write queue:** edits made without signal — or while Zotero is busy, locked, or falling over — wait in the same place, as intentions in `IndexedDB`, and are merged safely against the server (`If-Unmodified-Since-Version`) when they can go. One that cannot go yet does not hold up the others.
- **Nothing is waited for for good:** a tunnel can swallow a request so that neither an answer nor an end of it ever comes. A question of the sync is asked again after twenty seconds without a sound, beside the first, and whichever is answered first is used. After forty the sync is over and says `Offline` (`오프라인`), and a change goes back among the ones that wait: it holds up neither the others nor the next sync. A long note is given more time to go up, and a paper that is being opened is still waited for.
- **To each account its own:** a change belongs to the account it was made in. Put in the key of another one, and what has not gone yet stays on the phone, is never sent to the new account, and goes out when the first is back.
- **Once, even when the answer is lost:** a change that Zotero took without this phone hearing of it is recognised when it is met again — the words of a note, the memo or the colour of a mark, a saved translation. It is not made a second time, nor taken for somebody else's. A new note or mark goes out under a write token, and one that has waited longer than the twelve hours Zotero remembers a token for is looked up before it is sent.
- **Changed on the Mac as well:** nothing anybody wrote is written over, and one line says what came of it. A note edited on both sides ends up as two, the Mac's and yours beside it. Words written into a note that is in the trash by now become a new note. A note or a mark on which something was written since is not deleted by somebody who has not seen that. A memo that was changed on the Mac first stays, and yours is set aside among the changes not taken: sent again, it goes below the other. A colour stays as the Mac has it, and a status or stars chosen here take the place of the Mac's.
- **Nothing is dropped:** only what Zotero will never accept as it is (too long, malformed, or about something since deleted) stops being retried, and it is set aside rather than discarded. The badge in the tab bar says **changes not taken**; tap it to see which paper each one was for and why it was refused, then send it again, copy its text, or discard it.
- **Taking it back:** hold the badge, or open **Settings → Library**, to see everything that is waiting and cancel any of it. **Undo** puts it back just as it was for as long as the line about it is up. What is cancelled comes off the paper too, at once and with no signal, and does not go out with the next change to that paper. One that is already on its way is not said to have been cancelled.
- **Saved means saved:** iOS drops the database connection of an app it has put in the background, and a full phone turns writes down. The connection is opened again and the write repeated; a change `IndexedDB` still will not take is kept in `localStorage`, outlasts the app being closed, and is moved over once there is room. Only when neither will have it does the app say that it could be neither sent nor saved, and the screen goes back to what it was. **Settings → Copy diagnostics** includes what the browser last said about its storage.

### Listening, driving mode & Mac-baked audiobooks
- **Cleaned academic speech:** strips running heads, download stamps, page numbers, author/affiliation blocks, licence boilerplate, figure captions, and reference lists; drops inline citation numbers from speech while keeping them visible on screen; repairs broken PDF ligatures (`fi`, `fl`, `ff`, `ti`).
- **Device voices:** lists every available system voice (paper's language first, premium/Siri voices ranked above default ones) with sample playback, separate volume slider, speeds up to `2×`, sleep timer, and an iOS speech-drop watchdog. The sleep timer belongs to the listener and not to the paper: it goes along to the next one, and once it has run out nothing starts reading again.
- **Driving mode:** oversized single-sentence display, thumb-sized controls, tap-anywhere pause, continuous play-next-paper queue, wake lock, and `mediaSession` integration for steering-wheel / dashboard / lock-screen controls. A button on the page does only what it says; the rest of the page is the pause button.
- **On to the next paper:** on a drive, papers with no text to read are passed over, how many is said on the screen and by the phone's voice, and after ten in a row it stops. One whose text cannot be had for the moment is not passed over: it is asked for again and again, and read as soon as it is here.
- **Listen to translations:** when a paper has a saved translation note, toggle **Original / Translation** in player settings to hear the translation read in a matching voice.
- **Mac-baked Supertonic audiobooks (`.m4b`):** if you pre-render papers on your Mac with the desktop plugin into a synced folder (default `/논문 음성`, configurable in **Settings → Library → Audio folder** on either Dropbox or Google Drive), Zotero Link plays the `.m4b` with its `.json` sentence-timing sidecar for true screen-off background playback — streamed directly via temporary link on Dropbox, or downloaded and cached locally on Google Drive. A paper listened to for more than a minute is kept on the phone, voice and timings together: it plays with no signal, and takes over by itself if the signal dies while it is still streaming. It is put away in pieces as it comes, so a long recording is never held in memory whole. When one that is not on the phone breaks off or stands still for several seconds, the phone's own voice reads on from the same sentence, and the Mac's takes over again once all of it is here and can be played: a damaged recording does not break into what the phone's own voice is reading. A voice whose timings are missing cannot be followed on the screen, so the phone's own voice reads the paper until they are here.
- **What the Mac has baked stays known:** when the folder cannot be asked, for want of a signal or because the cloud is not well, the papers that had a voice still have one. It is asked again by itself, after five seconds at first and then less and less often, and at once when there may be a signal again. Until it answers, the player says that it is still finding out, not that the paper was never baked, and the Mac's voice takes over from the phone's where that has got to.

---

## Language & updates

- **Automatic English & Korean UI:** detects device language automatically (`ko` → Korean, everything else → English), overridable in **Settings → App → Language** (`Automatic` / `한국어` / `English`).
- **Updates arrive by themselves, and whole:** a release is taken in as one build — every file of it or none — in a cache of its own, and a page is given all of its files out of one build. Opening the app asks the site first (for a second at most; a dead signal holds nothing up) and shows the new build in that same opening if it comes down in time, or in the next one if not. An app that iOS has kept in the background asks again when it is brought back, and gives way to a newer build only if nothing is open, typed, or on its way to Zotero. A release that is still being published, or whose files do not fit each other, is not taken in.
- **A build that does not start is not the end of it:** the last build that opened on this phone is kept, and is put back by itself when a newer one fails to come up; the newer one is not tried again until another is out, or you press **Settings → App → Check for updates**. The version row says so (`v56 · v57 would not open`), and **Copy diagnostics** says why. If there is nothing to go back to, a page says what went wrong instead of staying blank, and opens as soon as a repaired build is there. Your library, keys, and unsent changes are not part of any of this.
- **Fetch app again** (same place) throws away the copies of the app and fetches it anew, once the site has been heard from. It never deletes your `IndexedDB` library or keys, nor the PDF viewer.
- **For a release:** every `.js`, `.css` and `.html` of the app says which build it is of (`BUILD` in `app.js`, `CACHE` in `sw.js`, a line at the top of the others), and a phone takes in only files that all say the same. Change all of them at once: `sed -i '' 's/nonmun-v56/nonmun-v57/' docs/phone/*.js docs/phone/*.css docs/phone/index.html`. Phones go by that name: files pushed without a new one stay on the site. A new `pdf.js` in `vendor/` needs a new `VENDOR` name in `sw.js`. Tests hold all three to each other.

## Keyboard shortcuts (iPad / desktop)

| Key | Context | Action |
|---|---|---|
| `/` · `f` · `⌘K` | Library / Split Detail | Focus library search box |
| `↑` / `↓` or `k` / `j` | Library / Split Detail (`≥ 900 px`) | Select previous / next paper |
| `r` | Library / Split Detail | Sync library |
| `Return` | Multi-select | Finish multi-select picking |
| `⌘F` | Paper reader | Find in paper |
| `Space` / `Shift+Space` · `PageDown` / `PageUp` | Paper reader | Scroll down / up one screen *(or play/pause when audio is active)* |
| `←` / `→` | Paper reader | Previous / next page *(or previous / next sentence when audio is active)* |
| `+` / `-` / `0` *(or `⌘+` / `⌘-` / `⌘0`)* | Paper reader | Zoom in / out / reset *(PDF)* or font size *(Read)* |
| `m` | Paper reader | Toggle Read ↔ PDF mode |
| `g` | Paper reader | Toggle Figures · References · Outline rail |
| `t` | Paper reader | Toggle split-view translation |
| `p` | Paper reader (PDF) | Toggle Apple Pencil / freehand draw mode |
| `⌘Z` | Paper reader (Draw mode) | Undo last ink stroke |
| `Space` · `←` / `→` | Read-aloud player | Play / pause · previous / next sentence |
| `Esc` | Anywhere | Close active lightbox, citation, menu, draw mode, mark bar, panel, or screen |

---

## Project layout

| File | Responsibility |
|---|---|
| `index.html`, `app.css` | App shell markup, iOS-inspired grouped-row light/dark/night/sepia theme tokens; the script at the top of the page sees to it when `app.js` does not come up |
| `app.js` | Screens, Zotero sync, offline write queue, split-view translation UI, settings |
| `files.js` | PDF & audio lookup, Dropbox PKCE client, Google Drive OAuth client (token + PKCE), dual-cloud routing |
| `translate.js` | Saved Zotero translation note pairing, term protection, chunking, free CORS / Gemini / OpenAI routing |
| `figures.js` | Mobile article builder (`Read` mode), figure/table/reference/outline extractor, ligature repair |
| `pdfview.js` | `pdf.js` canvas & text-layer renderer, zoom/pan gestures, annotation overlays |
| `marks.js` | Zotero annotation payload builder (PDF user-space rects, sort index, text tidying) |
| `read.js` | Academic text cleaning for speech, citation stripping, sentence segmentation |
| `play.js` | Playback state machine, voice ranking, gapless baked audio engine, watchdog |
| `list.js` | Search, accent folding, filtering, sorting, grouping, index rail |
| `net.js` | Retry/backoff (`429` / `503`), offline detection, which failed writes are kept and which are refused for good, queued write merging |
| `i18n.js`, `en.js` | Korean-keyed runtime localisation table verified bidirectionally by tests |
| `sw.js` | Offline service worker: whole builds of the app, the one to go back to, and `pdf.js` apart from them (never caches external API responses) |
| `vendor/` | Unmodified Mozilla `pdf.js` distribution |

Everything except `app.js` and `pdfview.js` is a pure ES module with no direct DOM dependency.

## Testing

```sh
node --test docs/phone/test/*.test.mjs
```

Runs automated unit, integration, and static contract tests covering sync, conflict merging, atomic offline queues, annotations, Dropbox & Google Drive OAuth/routing (including Shared Drives and ambiguous-name protection), split-view translation, speech cleaning, playback timing, CSS class/ID contracts, how a release reaches a phone and what happens when one does not work (`sw.test.mjs`), and bidirectional `en.js` translation coverage.

Two corpus checks can also run against a local Zotero storage directory:

```sh
node docs/phone/tools/audit.mjs    ~/Zotero/storage 120   # front-matter / boilerplate leakage check
node docs/phone/tools/coverage.mjs ~/Zotero/storage 200   # body-text retention check
```

## Artwork & licence

Source code and the original full-bleed crimson vector app icons (`icon-180.png`, `icon-192.png`, `icon-512.png`) are released under the repository's [MIT licence](../../LICENSE). *Zotero Link* is an independent community companion tool and is not affiliated with or endorsed by the Corporation for Digital Scholarship / Zotero.
