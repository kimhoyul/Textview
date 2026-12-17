'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const BASE = new URL('./', location.href);
  const PREFIX = 'offline-txt-v2:' + BASE.pathname + ':';
  const DB_NAME = PREFIX + 'bookshelf';
  const MAX_FILE_BYTES = 32 * 1024 * 1024;
  const DEFAULTS = { fontSize: 20, lineHeight: 1.9, padding: 12, verticalPadding: 12,
    dark: true, wrap: 'word', viewMode: 'page', pageEffect: 'none' };
  const collator = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' });
  const memoryState = new Map();
  let db = null;
  let chapters = [];
  let current = null;
  let readingActive = false;
  let shelfActive = false;
  let nasActive = false;
  let detailActive = false;
  let detailBookName = null;
  let detailReturn = 'home';
  let readerBackTarget = 'shelf';
  let coverActive = false;
  let coverBookName = null;
  let coverDraft = null;
  let coverProcessing = false;
  let coverRequest = 0;
  let coverSearchRequest = 0;
  let coverSearch = { query: '', results: [], loading: false, error: '' };
  const coverURLs = new Map();
  const coverMetadataAttempts = new Set();
  const sharedCoverJobs = new Map();
  const sharedCoverOrigins = new Map();
  const sharedCoverCheckedAt = new Map();
  const SHARED_COVER_INTERVAL = 5 * 60 * 1000;
  const SHARED_COVER_RETRY = 60 * 1000;
  let sharedCoverSweepRunning = false;
  let sharedCoverSweepWake = false;
  let sharedCoverDiscoveryAfter = 0;
  let sharedCoverTimer = 0;
  const coverEditGeneration = new Map();
  let coverMetadataUpdating = false;
  const episodeTitleMaps = new WeakMap();
  const episodeTitleJobs = new Map();
  const episodeTitleStatus = new Map();
  const episodeTitleGeneration = new Map();
  const episodeTitleRetryAfter = new Map();
  const pendingNASNames = new Set();
  const nasNameRetryAfter = new Map();
  const nasOriginJobs = new Map();
  let nasNameSyncRunning = false;
  let nasNameSyncWake = false;
  const pendingNASUploads = new Set();
  const nasUploadCheckedAt = new Map();
  const NAS_UPLOAD_RECHECK = 5 * 60 * 1000;
  const NAS_UPLOAD_RETRY = 60 * 1000;
  let nasUploadRunning = false;
  let nasUploadWake = false;
  let nasUploadTimer = 0;
  let nasUploadDiscoveryAt = 0;
  let nasUploadDiscoveryRunning = false;
  const nasUploadFailureNotified = new Set();
  let homeError = '';
  let settings = { ...DEFAULTS };
  let busy = false;
  const libraryWaiters = new Set();
  async function waitForLibrary() {
    while (busy && db) await new Promise(resolve => libraryWaiters.add(resolve));
  }
  let switching = false;
  let suppressPosition = false;
  let positionTimer;
  let toastTimer;
  let lastRatio = 0;
  let editingReader = false;
  let readerEditContext = null;
  let checkingReaderText = false;
  let layoutToken = 0;
  let pendingLayoutRatio = null;
  let lastWidth = innerWidth;
  let stateErrorShown = false;
  let offlineReady = false;
  let registration = null;
  let backupFile = null;
  let backupURL = null;
  let renameBookSource = null;
  let newTXTOrigin = '';
  let newTXTInitial = null;
  let renameBookReturnToLibrary = false;
  let coverReturnTarget = 'shelf';
  let chapterOrderEditing = false;
  let chapterOrderMoveId = null;
  let chapterOrderSaving = false;
  let chapterOrderMessage = '';

  // Reading state is synchronously mirrored to localStorage, then persisted to
  // IndexedDB. The synchronous copy also handles a mobile process being suspended.
  function readState(key, fallback) {
    let record = memoryState.get(key);
    try {
      const local = JSON.parse(localStorage.getItem(PREFIX + key) || 'null');
      if (local && typeof local.updatedAt === 'number' &&
          (!record || local.updatedAt >= record.updatedAt)) record = local;
    } catch { /* IndexedDB remains the fallback when localStorage is blocked. */ }
    if (!record) return fallback;
    memoryState.set(key, record);
    return record.value;
  }

  function writeState(key, value) {
    const record = { key, value, updatedAt: Date.now() };
    memoryState.set(key, record);
    try { localStorage.setItem(PREFIX + key, JSON.stringify(record)); } catch { /* See DB fallback below. */ }
    if (db) dbRequest('state', 'put', record).catch(() => {
      if (!stateErrorShown) {
        stateErrorShown = true;
        showToast('읽던 위치 저장에 실패했습니다. 저장 공간을 확인하고 원본 TXT를 보관하세요.');
      }
    });
  }

  function openDatabase() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(new Error('이 환경에서는 기기 책장을 사용할 수 없습니다. Safari 일반 모드로 열어 주세요.'));
      const request = indexedDB.open(DB_NAME, 1);
      let settled = false;
      const timer = setTimeout(() => {
        settled = true;
        reject(new Error('기기 책장을 열지 못했습니다. 다른 뷰어 창을 닫고 다시 실행해 주세요.'));
      }, 10000);
      request.onupgradeneeded = () => {
        const database = request.result;
        const meta = database.createObjectStore('chapters', { keyPath: 'id' });
        meta.createIndex('book', 'book', { unique: false });
        database.createObjectStore('texts', { keyPath: 'id' });
        database.createObjectStore('state', { keyPath: 'key' });
      };
      request.onsuccess = () => {
        clearTimeout(timer);
        if (settled) { request.result.close(); return; }
        settled = true;
        resolve(request.result);
      };
      request.onerror = () => {
        clearTimeout(timer);
        settled = true;
        reject(request.error || new Error('기기 저장 공간을 열지 못했습니다.'));
      };
      request.onblocked = () => showNotice('다른 뷰어 창을 닫은 후 다시 열어 주세요. 책장 업데이트가 대기 중입니다.');
    });
  }

  // Resolve on transaction completion, not only request success. This ensures
  // "saved" is never shown while a write might still roll back.
  function dbRequest(storeName, method, argument) {
    return new Promise((resolve, reject) => {
      let mode = 'readonly';
      if (['put', 'add', 'delete', 'clear'].includes(method)) mode = 'readwrite';
      const tx = db.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
      let request;
      if (argument === undefined) request = store[method]();
      else request = store[method](argument);
      let result;
      request.onsuccess = () => { result = request.result; };
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error || request.error || new Error('저장 작업을 완료하지 못했습니다.'));
      tx.onerror = () => { /* onabort delivers the final error. */ };
    });
  }

  function saveChapter(meta, text) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['chapters', 'texts'], 'readwrite');
      tx.objectStore('chapters').add(meta);
      tx.objectStore('texts').add({ id: meta.id, text });
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error || new Error('TXT 저장에 실패했습니다.'));
      tx.onerror = () => {};
    });
  }

  function chapterId(book, name) { return JSON.stringify([book.normalize('NFC'), name.normalize('NFC')]); }
  function cleanName(name) { return name.replace(/\.txt$/i, ''); }
  function chapterSortNumber(chapter) {
    const model = window.TextviewEpisodeTitleModel;
    const known = model?.numberFor(chapter.name, chapter.book) ?? model?.namedFor(chapter.name)?.number ?? null;
    if (known !== null) return known;
    // Display/order-only fallback for filenames such as "1화_프롤로그.txt".
    const stem = chapter.name.normalize('NFC').replace(/\.txt$/i, '').trim();
    const match = /^(?:제\s*)?([0-9]{1,6})\s*(?:화|회)?(?:$|[\s._:-])/u.exec(stem);
    const number = match ? Number(match[1]) : null;
    return number !== null && number >= 1 && number <= 10000 ? number : null;
  }
  function compareFiles(a, b) {
    const first = chapterSortNumber(a), second = chapterSortNumber(b);
    if (first !== null && second !== null && first !== second) return first - second;
    return collator.compare(a.name, b.name);
  }
  function storedChapterOrder(book) {
    const saved = memoryState.get('chapter-order:' + book)?.value;
    if (!Array.isArray(saved?.ids) || saved.ids.length > 20000 ||
        saved.ids.some(id => typeof id !== 'string') || new Set(saved.ids).size !== saved.ids.length) return null;
    return saved.ids;
  }
  function inBook(book) {
    const list = chapters.filter(chapter => chapter.book === book).sort(compareFiles);
    const saved = storedChapterOrder(book);
    if (!saved) return list;
    const lookup = new Map(list.map(chapter => [chapter.id, chapter]));
    const ordered = saved.map(id => lookup.get(id)).filter(Boolean);
    const placed = new Set(ordered.map(chapter => chapter.id));
    return ordered.concat(list.filter(chapter => !placed.has(chapter.id)));
  }
  function clamp(value, min, max, fallback) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
    return Math.min(max, Math.max(min, value));
  }
  function normalizeSettings(value) {
    if (!value || typeof value !== 'object') value = DEFAULTS;
    return {
      fontSize: clamp(value.fontSize, 14, 34, 20),
      lineHeight: clamp(value.lineHeight, 1.4, 2.4, 1.9),
      padding: clamp(value.padding, 12, 40, DEFAULTS.padding),
      verticalPadding: clamp(value.verticalPadding, 12, 40, DEFAULTS.verticalPadding),
      dark: typeof value.dark === 'boolean' ? value.dark : DEFAULTS.dark,
      wrap: value.wrap === 'character' ? 'character' : 'word',
      viewMode: value.viewMode === 'scroll' ? 'scroll' : 'page',
      pageEffect: 'none'
    };
  }
  function formatBytes(bytes) {
    if (bytes < 1024 * 1024) return Math.round(bytes / 1024) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  }
  function explainError(error) {
    if (error?.name === 'QuotaExceededError') return '기기 저장 공간이 부족합니다. 일부 책이나 다른 데이터를 정리해 주세요.';
    if (error?.name === 'NotReadableError') return '파일을 읽지 못했습니다. 클라우드 파일을 기기에 내려받고 다시 시도해 주세요.';
    return error?.message || String(error);
  }
  function showNotice(message) { $('notice').textContent = message; $('notice').hidden = false; }
  function showToast(message) {
    const toast = $('toast');
    let container = document.body;
    for (const dialog of document.querySelectorAll('dialog')) if (dialog.open) container = dialog;
    container.appendChild(toast);
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('show'), 3200);
  }
  function showDialog(id) { if (!$(id).open) $(id).showModal(); }
  function closeDialog(id) { $(id).close(); }
  function setBusy(value) {
    busy = value;
    if (!busy) {
      libraryWaiters.forEach(resolve => resolve());
      libraryWaiters.clear();
    }
    for (const id of ['openBtn', 'emptyImportBtn', 'chaptersBtn', 'exportBtn', 'restoreBtn', 'pickFilesBtn', 'deleteBookBtn', 'addToBookBtn', 'newTXTInBookBtn', 'newTXTFromImportBtn', 'newTXTSave', 'newTXTCancel', 'newTXTCloseTop', 'renameBookBtn', 'renameBookSave', 'renameBookCancel']) {
      $(id).disabled = busy || !db;
    }
    $('bookName').disabled = busy;
    $('newTXTBook').disabled = busy;
    $('newTXTName').disabled = busy;
    $('newTXTBody').disabled = busy;
    $('renameBookInput').disabled = busy;
    $('encoding').disabled = busy;
    document.querySelectorAll('dialog [data-close]').forEach(button => { button.disabled = busy; });
    $('deleteBookBtn').disabled = busy || !db || inBook($('bookSelect').value).length === 0;
    $('renameBookBtn').disabled = busy || !db || inBook($('bookSelect').value).length === 0;
    updateNavigation();
    renderHome();
    if (!busy) { void drainNASNameSync(); void queueSharedCoverSync(); }
  }

  function storedCover(book) {
    const value = memoryState.get('cover:' + book)?.value;
    return value?.blob instanceof Blob || coverCredits(value).novelpiaId ? value : null;
  }

  function episodeInfo(book) {
    const value = memoryState.get('episode-titles:' + book)?.value;
    if (!value || typeof value !== 'object' || !window.TextviewEpisodeTitleModel) return null;
    if (!episodeTitleMaps.has(value)) {
      const record = window.TextviewEpisodeTitleModel.normalize(value);
      episodeTitleMaps.set(value, record ? { ...record, titles: new Map(record.episodes.map(item => [item.number, item.title])) } : null);
    }
    const info = episodeTitleMaps.get(value);
    const model = window.TextviewEpisodeTitleModel;
    const credits = coverCredits(storedCover(book));
    const provider = model.providerForSource?.(credits.sourceName) || null;
    return info && model.sameEpisodeTitle(info.title, book, info.provider) && (!credits.author || model.authorKey(credits.author) === model.authorKey(info.author))
      && (!provider || provider === info.provider) && (!credits.novelpiaId || credits.novelpiaId === info.productId) ? info : null;
  }

  function episodeNumber(chapter) {
    const model = window.TextviewEpisodeTitleModel;
    return model?.numberFor(chapter.name, chapter.book) ?? model?.namedFor(chapter.name)?.number ?? null;
  }

  function displayChapterTitle(chapter, withNumber = false) {
    const named = window.TextviewEpisodeTitleModel?.namedFor(chapter.name);
    const model = window.TextviewEpisodeTitleModel;
    if (named) return model?.descriptiveTitle(named.title)
      ? (withNumber ? `${named.number}화 · ${named.title}` : named.title) : `${named.number}화`;
    const number = episodeNumber(chapter);
    const title = number && episodeInfo(chapter.book)?.titles.get(number);
    if (title && model?.descriptiveTitle(title)) return withNumber ? `${number}화 · ${title}` : title;
    const name = cleanName(chapter.name);
    return number && !model?.descriptiveTitle(name) ? `${number}화` : name;
  }

  function updateTitleStatus(book, patch) {
    episodeTitleStatus.set(book, patch);
    if (detailActive && detailBookName === book) {
      window.TextviewBookDetail?.updateTitleSync(book, { ...patch, online: navigator.onLine });
    }
  }

  async function updateEpisodeTitles(book, force = false) {
    if (!db || busy || episodeTitleJobs.has(book) || !window.TextviewEpisodeTitles || !window.TextviewEpisodeTitleModel) return;
    if (!force && Date.now() < (episodeTitleRetryAfter.get(book) || 0)) return;
    const list = inBook(book);
    if (!list.length) return;
    const numbers = [...new Set(list.map(chapter => window.TextviewEpisodeTitleModel.numberFor(chapter.name, chapter.book)).filter(Boolean))];
    if (!numbers.length) {
      queueNASNameSync(book);
      if (force) { episodeTitleStatus.set(book, { message: '숫자로 된 회차 파일이 없습니다.' }); renderBookDetail(); }
      return;
    }
    if (!navigator.onLine) {
      if (force) { episodeTitleStatus.set(book, { error: '인터넷 연결 후 회차 제목을 불러와 주세요.' }); renderBookDetail(); }
      return;
    }
    const model = bookModel(book);
    const saved = episodeInfo(book);
    const cached = saved && window.TextviewEpisodeTitleModel.sameEpisodeTitle(saved.title, book, saved.provider) &&
      (!model.author || window.TextviewEpisodeTitleModel.authorKey(model.author) === window.TextviewEpisodeTitleModel.authorKey(saved.author)) ? saved : null;
    const fresh = cached && cached.checkedAt > Date.now() - 24 * 60 * 60 * 1000;
    if (!force && fresh && numbers.every(number => cached.titles.has(number) || cached.pages.includes(Math.floor((number - 1) / 30) + 1))) { queueNASNameSync(book); return; }
    const job = {};
    const generation = episodeTitleGeneration.get(book) || 0;
    const sourceIdentity = JSON.stringify(coverCredits(storedCover(book)));
    episodeTitleJobs.set(book, job);
    const valid = () => !!db && chapters.some(item => item.book === book) && episodeTitleJobs.get(book) === job && (episodeTitleGeneration.get(book) || 0) === generation
      && JSON.stringify(coverCredits(storedCover(book))) === sourceIdentity;
    const status = patch => { if (valid()) updateTitleStatus(book, patch); };
    status({ loading: true, message: '회차 제목을 불러오는 중… 다른 화면으로 이동해도 계속됩니다.' });
    let added = 0;
    try {
      const target = cached || await window.TextviewEpisodeTitles.resolveBook(model);
      if (!valid()) return;
      const provider = target.provider || 'series';
      const wanted = force || !fresh ? numbers : numbers.filter(number => !cached.titles.has(number) && !cached.pages.includes(Math.floor((number - 1) / 30) + 1));
      const pages = [...new Set(wanted.map(number => Math.floor((number - 1) / 30) + 1))].sort((a, b) => a - b);
      const titles = new Map(cached?.titles || []);
      const checkedPages = new Set(fresh && !force ? cached?.pages || [] : []);
      let completed = 0;
      for (const page of pages) {
        await waitForLibrary();
        if (!valid()) return;
        const result = await window.TextviewEpisodeTitles.getPage(target.productId, page, provider);
        if (!valid()) return;
        if ((result.provider === undefined ? 'series' : result.provider) !== provider || !window.TextviewEpisodeTitleModel.sameEpisodeTitle(result.title, book, provider) ||
            (model.author && window.TextviewEpisodeTitleModel.authorKey(model.author) !== window.TextviewEpisodeTitleModel.authorKey(result.author))) throw new Error('작품 정보가 일치하지 않아 회차 제목을 적용하지 않았습니다.');
        for (const number of titles.keys()) if (number > (page - 1) * 30 && number <= page * 30) titles.delete(number);
        for (const item of result.episodes) titles.set(item.number, item.title);
        checkedPages.add(page);
        const value = window.TextviewEpisodeTitleModel.normalize({ provider, productId: target.productId, title: result.title,
          author: result.author, episodes: [...titles].map(([number, title]) => ({ number, title })), pages: [...checkedPages], checkedAt: completed + 1 === pages.length ? Date.now() : 0 });
        if (!value) throw new Error('회차 제목 정보를 확인하지 못했습니다.');
        const record = { key: 'episode-titles:' + book, value, updatedAt: Date.now() };
        // Imports and book changes get priority. Re-check identity after each
        // wait so deleting or replacing a work never revives stale metadata.
        await waitForLibrary();
        if (!valid()) return;
        await dbRequest('state', 'put', record);
        if (!valid()) return;
        memoryState.set(record.key, record);
        added = numbers.filter(number => titles.has(number)).length;
        status({ loading: true, message: `회차 제목 ${++completed} / ${pages.length} 확인 중…` });
        if (readingActive && !editingReader && current?.book === book) {
          const title = displayChapterTitle(current, true) + ' · 호율 시리즈';
          if (document.title !== title) {
            document.title = title;
            renderReaderUI();
          }
        }
      }
      episodeTitleRetryAfter.delete(book);
      status({ message: added
        ? `실제 소제목 ${added.toLocaleString('ko-KR')}개를 저장했습니다. 숫자만 공개된 회차는 번호를 유지합니다.`
        : provider === 'series'
          ? '네이버 시리즈에 별도 회차 소제목이 공개되지 않아 기존 번호를 유지합니다.'
          : '해당 연재처에 별도 회차 소제목이 공개되지 않아 기존 번호를 유지합니다.' });
    } catch (error) {
      episodeTitleRetryAfter.set(book, Date.now() + 5 * 60 * 1000);
      status({ error: (added ? `${added}개 제목을 저장했습니다. ` : '') + explainError(error) });
    } finally {
      if (episodeTitleJobs.get(book) === job) {
        episodeTitleJobs.delete(book);
        if (episodeTitleStatus.get(book)?.loading) updateTitleStatus(book, {});
        // Refresh the visible catalog once, not once per 30-episode response.
        if (detailActive && detailBookName === book) renderBookDetail();
        else if (!readingActive && !nasActive && !detailActive && !busy) renderHome();
        if ($('libraryDialog').open && $('bookSelect').value === book) renderChapterList();
      }
      queueNASNameSync(book);
    }
  }

  function normalizedNASOrigin(book, source) {
    if (!source || typeof source.endpoint !== 'string' || typeof source.folder !== 'string' || !window.TextviewNAS?.getEndpoint) return null;
    try {
      const url = new URL(source.endpoint);
      if (url.href !== window.TextviewNAS.getEndpoint() || url.username || url.password || url.search || url.hash ||
          !(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) return null;
      const folder = source.folder;
      if (!folder.startsWith('/') || folder.endsWith('/') || folder.length > 4096 || /[\\\u0000-\u001f\u007f]/.test(folder) || folder.split('/').slice(1).some(part => !part || part === '.' || part === '..')) return null;
      const model = window.TextviewEpisodeTitleModel;
      if (!model || model.titleKey(folder.split('/').pop()) !== model.titleKey(book)) return null;
      return { endpoint: url.href, folder, syncedKey: typeof source.syncedKey === 'string' && source.syncedKey.length <= 8192 ? source.syncedKey : '' };
    } catch { return null; }
  }

  function nasOrigin(book) {
    const value = memoryState.get('nas-origin:' + book)?.value;
    return normalizedNASOrigin(book, value) ? value : null;
  }

  async function applySharedNASCover(book, source) {
    if (sharedCoverJobs.has(book)) return sharedCoverJobs.get(book);
    const pending = syncSharedNASCover(book, source);
    sharedCoverJobs.set(book, pending);
    try { return await pending; }
    finally { if (sharedCoverJobs.get(book) === pending) sharedCoverJobs.delete(book); }
  }

  async function syncSharedNASCover(book, source) {
    const safe = normalizedNASOrigin(book, source);
    const nas = window.TextviewNAS;
    if (!safe || !db || !inBook(book).length || !nas?.getSharedCover || !window.TextviewCoverImage?.restore) return false;
    const key = 'cover:' + book;
    const original = memoryState.get(key);
    const shared = original?.value?.sharedNAS;
    // A cover chosen on this phone always takes precedence over the NAS cover.
    if (original?.value?.blob instanceof Blob && (!shared || shared.endpoint !== safe.endpoint || shared.folder !== safe.folder)) return false;
    const generation = episodeTitleGeneration.get(book) || 0;
    const editGeneration = coverEditGeneration.get(book) || 0;
    const valid = () => !!db && !busy && !switching && !suppressPosition && !coverProcessing && !!inBook(book).length && (episodeTitleGeneration.get(book) || 0) === generation &&
      (coverEditGeneration.get(book) || 0) === editGeneration && memoryState.get(key) === original &&
      sharedCoverOrigin(book)?.endpoint === safe.endpoint && sharedCoverOrigin(book)?.folder === safe.folder;
    const cover = await nas.getSharedCover(safe, { revision: shared?.revision });
    if (!cover || !valid() || !nas.isSharedCoverCurrent?.(cover, safe)) return false;
    if (shared?.revision === cover.revision) return false;
    const value = await window.TextviewCoverImage.restore(cover.imageDataURL);
    if (!valid() || !nas.isSharedCoverCurrent(cover, safe)) return false;
    if (value.width !== cover.width || value.height !== cover.height) throw new Error('NAS 표지 이미지 정보를 확인하지 못했습니다.');
    const record = { key, value: { ...value, ...coverCredits(original?.value?.novelpiaId ? original.value : cover),
      sharedNAS: { endpoint: safe.endpoint, folder: safe.folder, revision: cover.revision } }, updatedAt: Date.now() };
    const saved = await new Promise((resolve, reject) => {
      const tx = db.transaction('state', 'readwrite');
      const store = tx.objectStore('state');
      const request = store.get(key);
      let written = false;
      request.onsuccess = () => {
        if (!valid() || !nas.isSharedCoverCurrent(cover, safe)) return;
        const existing = request.result;
        const priorShared = existing?.value?.sharedNAS;
        const unchanged = original ? existing?.updatedAt === original.updatedAt && priorShared?.endpoint === shared?.endpoint &&
          priorShared?.folder === shared?.folder && priorShared?.revision === shared?.revision : !existing;
        if (!unchanged) return;
        store.put(record);
        written = true;
      };
      tx.oncomplete = () => resolve(written);
      tx.onabort = () => reject(tx.error || new Error('표지를 기기에 저장하지 못했습니다.'));
      tx.onerror = () => {};
    });
    if (saved && valid() && nas.isSharedCoverCurrent(cover, safe)) {
      memoryState.set(key, record);
      renderHome();
      if (coverBookName === book && coverDraft && !coverDraft.changed && !coverProcessing) {
        releaseCoverDraft();
        coverDraft = { url: coverURL(book), custom: true, changed: false, ownedURL: false, ...coverCredits(record.value) };
        renderCoverPicker();
      }
      return true;
    }
    return false;
  }

  function sharedCoverOrigin(book) {
    // Cover discovery does not link TXT files or trigger NAS file-name changes.
    return nasOrigin(book) || normalizedNASOrigin(book, memoryState.get('cover:' + book)?.value?.sharedNAS) ||
      normalizedNASOrigin(book, sharedCoverOrigins.get(book));
  }

  function sharedCoverEligible(book) {
    const value = memoryState.get('cover:' + book)?.value;
    if (!(value?.blob instanceof Blob)) return true;
    return !!value.sharedNAS && value.sharedNAS.endpoint === window.TextviewNAS?.getEndpoint?.();
  }

  function canAutoSyncSharedCovers() {
    return !!db && !busy && !switching && !suppressPosition && !coverProcessing && navigator.onLine &&
      document.visibilityState !== 'hidden' && !!window.TextviewNAS?.canSyncSharedCovers?.();
  }

  function scheduleSharedCoverSync(delay = SHARED_COVER_INTERVAL) {
    clearTimeout(sharedCoverTimer);
    sharedCoverTimer = 0;
    if (!canAutoSyncSharedCovers()) return;
    sharedCoverTimer = setTimeout(() => { sharedCoverTimer = 0; void queueSharedCoverSync(); }, delay);
  }

  function queueSharedCoverSync(force = false) {
    clearTimeout(sharedCoverTimer);
    sharedCoverTimer = 0;
    if (force) {
      sharedCoverCheckedAt.clear();
      sharedCoverDiscoveryAfter = 0;
      if (sharedCoverSweepRunning) sharedCoverSweepWake = true;
    }
    if (sharedCoverSweepRunning) { sharedCoverSweepWake = true; return; }
    if (!canAutoSyncSharedCovers()) return;
    return drainSharedCoverSync();
  }

  async function drainSharedCoverSync() {
    if (sharedCoverSweepRunning || !canAutoSyncSharedCovers()) return;
    sharedCoverSweepRunning = true;
    let nextDelay = SHARED_COVER_INTERVAL;
    const nas = window.TextviewNAS;
    const endpoint = nas.getEndpoint();
    const sameConnection = () => canAutoSyncSharedCovers() && window.TextviewNAS === nas && nas.getEndpoint() === endpoint;
    try {
      const books = [...new Set(chapters.map(chapter => chapter.book))].filter(sharedCoverEligible);
      const missing = books.filter(book => !sharedCoverOrigin(book));
      if (missing.length && Date.now() >= sharedCoverDiscoveryAfter && nas.findSharedCoverOrigins) {
        sharedCoverDiscoveryAfter = Date.now() + SHARED_COVER_INTERVAL;
        try {
          for (let offset = 0; offset < missing.length && sameConnection(); offset += 100) {
            const names = missing.slice(offset, offset + 100);
            const generations = new Map(names.map(book => [book, episodeTitleGeneration.get(book) || 0]));
            const found = await nas.findSharedCoverOrigins(names);
            if (!found) { sharedCoverDiscoveryAfter = 0; nextDelay = 1000; break; }
            if (!sameConnection() || found.endpoint !== endpoint) break;
            const ambiguous = new Set(Array.isArray(found.ambiguous) ? found.ambiguous : []);
            const matches = new Map();
            for (const source of Array.isArray(found.origins) ? found.origins : []) {
              if (!source || !names.includes(source.book) || !normalizedNASOrigin(source.book, source)) continue;
              if (!matches.has(source.book)) matches.set(source.book, new Map());
              matches.get(source.book).set(source.folder, source);
            }
            for (const [book, folders] of matches) {
              if (!sameConnection()) break;
              if (ambiguous.has(book) || folders.size !== 1 || sharedCoverOrigin(book) || !inBook(book).length ||
                  !sharedCoverEligible(book) || (episodeTitleGeneration.get(book) || 0) !== generations.get(book)) continue;
              sharedCoverOrigins.set(book, folders.values().next().value);
            }
          }
        } catch {
          sharedCoverDiscoveryAfter = Date.now() + SHARED_COVER_RETRY;
          nextDelay = SHARED_COVER_RETRY;
        }
      }
      for (const book of books) {
        if (!sameConnection()) break;
        const source = sharedCoverOrigin(book);
        if (!source || !inBook(book).length || !sharedCoverEligible(book) || Date.now() < (sharedCoverCheckedAt.get(book) || 0)) continue;
        const generation = episodeTitleGeneration.get(book) || 0;
        try {
          await applySharedNASCover(book, source);
          if (sameConnection() && (episodeTitleGeneration.get(book) || 0) === generation && sharedCoverOrigin(book)?.folder === source.folder) sharedCoverCheckedAt.set(book, Date.now() + SHARED_COVER_INTERVAL);
        } catch (error) {
          const retry = error?.code === 'CANCELLED' ? 1000 : SHARED_COVER_RETRY;
          sharedCoverCheckedAt.set(book, Date.now() + retry);
          nextDelay = Math.min(nextDelay, retry);
        }
      }
    } finally {
      sharedCoverSweepRunning = false;
      if (sharedCoverSweepWake && canAutoSyncSharedCovers()) {
        sharedCoverSweepWake = false;
        queueMicrotask(() => { void queueSharedCoverSync(); });
      } else {
        sharedCoverSweepWake = false;
        const now = Date.now();
        for (const due of sharedCoverCheckedAt.values()) if (due > now) nextDelay = Math.min(nextDelay, Math.max(1000, due - now));
        if (sharedCoverDiscoveryAfter > now) nextDelay = Math.min(nextDelay, Math.max(1000, sharedCoverDiscoveryAfter - now));
        scheduleSharedCoverSync(nextDelay);
      }
    }
  }

  async function bindNASOrigin(book, source, replace = false) {
    const pending = nasOriginJobs.get(book);
    if (pending) { await pending; return bindNASOrigin(book, source, replace); }
    let release;
    const lock = new Promise(resolve => { release = resolve; });
    nasOriginJobs.set(book, lock);
    try {
    const safe = normalizedNASOrigin(book, source);
    if (!db || !inBook(book).length || !safe) return false;
    const old = nasOrigin(book);
    if (old && old.folder !== safe.folder && !replace) return false;
    if (old && old.endpoint === safe.endpoint && old.folder === safe.folder && (!replace || !old.syncedKey)) { queueNASNameSync(book); queueNASMissingUpload(book); return true; }
    const generation = episodeTitleGeneration.get(book) || 0;
    const record = { key: 'nas-origin:' + book, value: { ...safe, syncedKey: '' }, updatedAt: Date.now() };
    await dbRequest('state', 'put', record);
    if (!db || !inBook(book).length || (episodeTitleGeneration.get(book) || 0) !== generation) return false;
    memoryState.set(record.key, record);
    nasNameRetryAfter.delete(book);
    queueNASNameSync(book);
    queueNASMissingUpload(book, true);
    return true;
    } finally { if (nasOriginJobs.get(book) === lock) nasOriginJobs.delete(book); release(); }
  }

  function nasNamesKey(book, info) {
    return `${memoryState.get('episode-titles:' + book)?.updatedAt || 0}:${info.provider || 'series'}:${info.productId}:${info.pages.join(',')}`;
  }

  function queueNASNameSync(book) {
    if (!db || !chapters.some(item => item.book === book)) return;
    const origin = nasOrigin(book), info = episodeInfo(book);
    if (!origin || !info) return;
    if (origin.syncedKey === nasNamesKey(book, info)) {
      pendingNASNames.delete(book);
      return;
    }
    pendingNASNames.add(book);
    if (nasNameSyncRunning) nasNameSyncWake = true;
    if (!nasNameSyncRunning && !window.TextviewNAS?.canSyncEpisodeNames?.()) {
      const previous = episodeTitleStatus.get(book) || {};
      const nasMessage = 'NAS에 연결하면 파일 이름에도 반영합니다.';
      if (previous.nasMessage !== nasMessage) updateTitleStatus(book, { ...previous, nasMessage });
    }
    void drainNASNameSync();
  }

  async function drainNASNameSync() {
    const nas = window.TextviewNAS;
    if (nasNameSyncRunning || !db || busy || !navigator.onLine || !nas?.canSyncEpisodeNames?.()) return;
    if (nasUploadRunning) { nasNameSyncWake = true; return; }
    nasNameSyncRunning = true;
    try {
      for (const book of [...pendingNASNames]) {
        if (!db || busy || !navigator.onLine || !nas.canSyncEpisodeNames()) break;
        if (episodeTitleJobs.has(book) || Date.now() < (nasNameRetryAfter.get(book) || 0)) continue;
        const origin = nasOrigin(book), info = episodeInfo(book);
        if (!origin || !info || !inBook(book).length) { pendingNASNames.delete(book); continue; }
        const pages = [...new Set([...info.pages, ...info.episodes.map(item => Math.ceil(item.number / 30))])].sort((a, b) => a - b);
        if (!pages.length) continue;
        const key = nasNamesKey(book, info);
        if (origin.syncedKey === key) { pendingNASNames.delete(book); continue; }
        const generation = episodeTitleGeneration.get(book) || 0;
        const valid = () => !!db && chapters.some(item => item.book === book) && nasOrigin(book) === origin && (episodeTitleGeneration.get(book) || 0) === generation && episodeInfo(book) && nasNamesKey(book, episodeInfo(book)) === key;
        const status = text => { if (valid()) updateTitleStatus(book, { ...episodeTitleStatus.get(book), nasMessage: text }); };
        status('NAS 파일 이름에 회차 제목을 반영하는 중… 다른 화면으로 이동해도 계속됩니다.');
        try {
          const result = await nas.syncEpisodeNames({ folder: origin.folder, provider: info.provider || 'series', productId: info.productId, title: info.title, author: info.author, pages, isValid: valid });
          if (!valid()) continue;
          if (!result || result.cancelled || result.error === 'SESSION_EXPIRED') {
            status('NAS에 다시 연결하면 남은 파일 이름을 반영합니다.');
            break;
          }
          if (result.unsupported || result.error) throw new Error(result.unsupported ? 'NAS 연결 파일을 업데이트한 뒤 다시 연결해 주세요.' : 'NAS 파일 이름을 반영하지 못했습니다. 다시 연결하면 재시도합니다.');
          if (result.conflicts || result.skipped) {
            status(`NAS 파일 ${result.renamed || 0}개 이름 반영 · 중복 또는 확인이 필요한 파일은 유지했습니다.`);
            nasNameRetryAfter.set(book, Date.now() + 5 * 60 * 1000);
            continue;
          }
          await waitForLibrary();
          if (!valid()) continue;
          const record = { key: 'nas-origin:' + book, value: { ...origin, syncedKey: key }, updatedAt: Date.now() };
          await dbRequest('state', 'put', record);
          if (!valid()) continue;
          memoryState.set(record.key, record);
          pendingNASNames.delete(book);
          nasNameRetryAfter.delete(book);
          updateTitleStatus(book, { ...episodeTitleStatus.get(book), nasMessage: result.renamed ? `NAS 파일 ${result.renamed}개 이름을 반영했습니다.` : 'NAS 파일 이름에 회차 제목이 반영되어 있습니다.' });
          if (result.renamed && !readingActive) showToast(`${book} · NAS 파일 ${result.renamed}개 이름을 반영했습니다.`);
        } catch (error) {
          if (valid()) { nasNameRetryAfter.set(book, Date.now() + 5 * 60 * 1000); status(explainError(error)); }
        }
      }
    } finally {
      nasNameSyncRunning = false;
      void drainNASMissingUpload();
      if (nasNameSyncWake) { nasNameSyncWake = false; queueMicrotask(() => { void drainNASNameSync(); }); }
    }
  }


  function scheduleNASUploadRetry() {
    clearTimeout(nasUploadTimer);
    nasUploadTimer = 0;
    if (!db || !navigator.onLine || !window.TextviewNAS?.canUploadMissingTXT?.()) return;
    const now = Date.now();
    let delay = NAS_UPLOAD_RECHECK;
    for (const due of nasUploadCheckedAt.values()) if (due > now) delay = Math.min(delay, Math.max(1000, due - now));
    if (nasUploadDiscoveryAt > now) delay = Math.min(delay, Math.max(1000, nasUploadDiscoveryAt - now));
    nasUploadTimer = setTimeout(() => { nasUploadTimer = 0; nasIdle(); }, delay);
  }

  async function discoverMissingNASOrigins() {
    const nas = window.TextviewNAS;
    if (nasUploadDiscoveryRunning || !db || busy || switching || editingReader || !navigator.onLine ||
        !nas?.canUploadMissingTXT?.() || !nas?.findMissingTXTOrigins ||
        Date.now() < nasUploadDiscoveryAt) return;
    const books = [...new Set(chapters.map(chapter => chapter.book))].filter(book => !nasOrigin(book));
    if (!books.length) return;
    nasUploadDiscoveryRunning = true;
    nasUploadDiscoveryAt = Date.now() + NAS_UPLOAD_RECHECK;
    const endpoint = nas.getEndpoint();
    try {
      const result = await nas.findMissingTXTOrigins(books.slice(0, 100));
      if (!result || !db || nas.getEndpoint() !== endpoint || !nas.canUploadMissingTXT()) return;
      const found = new Set();
      for (const source of result.origins || []) {
        const book = source?.book;
        if (!books.includes(book) || found.has(book) || nasOrigin(book) || !inBook(book).length ||
            !normalizedNASOrigin(book, source)) continue;
        found.add(book);
        try { await bindNASOrigin(book, source); }
        catch { /* No folder is ever guessed if the local link cannot be saved. */ }
      }
      for (const book of books.slice(0, 100)) {
        if (nasOrigin(book) || !inBook(book).length) continue;
        episodeTitleStatus.set(book, { ...episodeTitleStatus.get(book),
          uploadMessage: 'NAS 업로드 대기 · NAS에서 이 작품 폴더를 한 번 열어 연결해 주세요.' });
      }
      renderBookDetail();
      if (books.length > 100) nasUploadDiscoveryAt = Date.now() + 1000;
    } catch (error) {
      if (nas.getEndpoint() === endpoint && nas.canUploadMissingTXT()) {
        for (const book of books.slice(0, 100)) {
          if (nasOrigin(book)) continue;
          episodeTitleStatus.set(book, { ...episodeTitleStatus.get(book),
            uploadMessage: 'NAS 작품 폴더를 자동으로 확인하지 못했습니다. NAS에서 작품 폴더를 직접 열어 주세요.' });
        }
        renderBookDetail();
      }
    } finally {
      nasUploadDiscoveryRunning = false;
      scheduleNASUploadRetry();
    }
  }

  function queueNASMissingUpload(book, force = false) {
    if (!db || !inBook(book).length || !nasOrigin(book)) return;
    if (force) nasUploadCheckedAt.delete(book);
    if (Date.now() < (nasUploadCheckedAt.get(book) || 0)) { scheduleNASUploadRetry(); return; }
    pendingNASUploads.add(book);
    if (nasUploadRunning) { nasUploadWake = true; return; }
    void drainNASMissingUpload();
  }

  async function drainNASMissingUpload() {
    const nas = window.TextviewNAS;
    if (nasUploadRunning || nasNameSyncRunning || !db || busy || switching || editingReader ||
        !navigator.onLine || !nas?.canUploadMissingTXT?.()) return;
    nasUploadRunning = true;
    try {
      for (const book of [...pendingNASUploads]) {
        if (!db || busy || switching || editingReader || nasNameSyncRunning || !navigator.onLine || !nas.canUploadMissingTXT()) break;
        if (episodeTitleJobs.has(book) || Date.now() < (nasUploadCheckedAt.get(book) || 0)) continue;
        const origin = nasOrigin(book);
        if (!origin || !inBook(book).length) { pendingNASUploads.delete(book); continue; }
        const generation = episodeTitleGeneration.get(book) || 0;
        const connection = nas.getEndpoint();
        const valid = () => !!db && !busy && !switching && !editingReader && !!navigator.onLine &&
          nas.canUploadMissingTXT() && nas.getEndpoint() === connection &&
          nasOrigin(book)?.folder === origin.folder && (episodeTitleGeneration.get(book) || 0) === generation;
        const update = (text) => {
          if (!valid()) return;
          updateTitleStatus(book, { ...episodeTitleStatus.get(book), uploadMessage: text });
        };
        let uploaded = 0, skipped = 0;
        try {
          if (!await nas.supportsMissingTXT()) {
            update('NAS 서버에 TXT 업로드 기능을 적용하면 누락된 파일을 전송합니다.');
            nasUploadCheckedAt.set(book, Date.now() + NAS_UPLOAD_RECHECK);
            pendingNASUploads.delete(book);
            continue;
          }
          const names = await nas.listRemoteTXT(origin.folder);
          if (!names || !valid()) break;
          const model = window.TextviewEpisodeTitleModel;
          const remoteNames = new Set(names.map(name => name.normalize('NFC').toLocaleLowerCase('ko')));
          const remoteNumbers = new Set(names.map(name => model.numberFor(name, book) ?? model.namedFor(name)?.number).filter(Boolean));
          const localChapters = inBook(book);
          const localCounts = new Map();
          for (const chapter of localChapters) {
            const num = episodeNumber(chapter);
            if (num) localCounts.set(num, (localCounts.get(num) || 0) + 1);
          }
          const targets = localChapters.filter(chapter => {
            const number = episodeNumber(chapter);
            const oldKey = chapter.originalFileName?.normalize('NFC').toLocaleLowerCase('ko');
            return !remoteNames.has(chapter.name.normalize('NFC').toLocaleLowerCase('ko')) &&
              !(oldKey && remoteNames.has(oldKey)) &&
              !(number && (remoteNumbers.has(number) || localCounts.get(number) > 1));
          }).length;
          if (targets) update(`NAS 누락 TXT ${targets}개 업로드 준비 중…`);
          for (const chapter of localChapters) {
            if (!valid() || !inBook(book).some(item => item.id === chapter.id)) break;
            const num = episodeNumber(chapter);
            const nameKey = chapter.name.normalize('NFC').toLocaleLowerCase('ko');
            const oldKey = chapter.originalFileName?.normalize('NFC').toLocaleLowerCase('ko');
            if (remoteNames.has(nameKey) || (oldKey && remoteNames.has(oldKey)) ||
                (num && (remoteNumbers.has(num) || localCounts.get(num) > 1))) { skipped++; continue; }
            const content = await dbRequest('texts', 'get', chapter.id);
            if (!valid() || !inBook(book).some(item => item.id === chapter.id)) break;
            if (typeof content?.text !== 'string') { skipped++; continue; }
            const outcome = await nas.uploadMissingTXT({ folder: origin.folder, book, name: chapter.name, text: content.text });
            if (!valid() || !outcome) break;
            if (outcome.status === 'uploaded') uploaded++;
            else skipped++;
            remoteNames.add(nameKey);
            if (num) remoteNumbers.add(num);
            if (uploaded) update(`NAS 누락 TXT 업로드 ${uploaded} / ${targets}개 완료 · 계속 확인 중…`);
          }
          if (!valid()) break;
          pendingNASUploads.delete(book);
          nasUploadCheckedAt.set(book, Date.now() + NAS_UPLOAD_RECHECK);
          nasUploadFailureNotified.delete(book);
          update(uploaded ? `NAS에 없던 TXT ${uploaded}개를 업로드했습니다.` : 'NAS TXT 파일을 확인했습니다.');
          if (uploaded) showToast(`${book} · NAS에 없던 TXT ${uploaded}개 업로드 완료`);
        } catch (error) {
          if (!valid()) break;
          pendingNASUploads.delete(book);
          const reason = explainError(error).slice(0, 180);
          const retryMs = error?.code === 'RATE_LIMITED'
            ? Math.max(1000, Math.min(10 * 60 * 1000, (error.retryAfter || 30) * 1000))
            : error?.code === 'UPLOAD_UNAVAILABLE' || error?.code === 'FORBIDDEN' ? NAS_UPLOAD_RECHECK : NAS_UPLOAD_RETRY;
          nasUploadCheckedAt.set(book, Date.now() + retryMs);
          const detail = (uploaded ? `${uploaded}개 업로드 완료 · ` : '') + 'NAS TXT 업로드 실패: ' + reason;
          update(detail);
          if (!nasUploadFailureNotified.has(book)) {
            nasUploadFailureNotified.add(book);
            showToast(`${book} · ${detail}`);
          }
        }
      }
    } finally {
      nasUploadRunning = false;
      if (nasNameSyncWake) { nasNameSyncWake = false; void drainNASNameSync(); }
      if (nasUploadWake) {
        nasUploadWake = false;
        queueMicrotask(() => { void drainNASMissingUpload(); });
      }
      scheduleNASUploadRetry();
    }
  }

  function nasIdle(forceCovers = false) {
    for (const book of new Set(chapters.map(chapter => chapter.book))) { queueNASNameSync(book); queueNASMissingUpload(book); }
    void discoverMissingNASOrigins();
    void queueSharedCoverSync(forceCovers);
    scheduleNASUploadRetry();
  }
  function nasConnected() {
    nasNameRetryAfter.clear();
    nasUploadCheckedAt.clear();
    nasUploadDiscoveryAt = 0;
    nasUploadFailureNotified.clear();
    nasIdle(true);
  }
  async function nasFolderLoaded(source) {
    for (const book of new Set(chapters.map(chapter => chapter.book))) {
      const origin = nasOrigin(book), safe = normalizedNASOrigin(book, source);
      if (safe && (!origin || (origin.endpoint === safe.endpoint && origin.folder === safe.folder))) {
        try { await bindNASOrigin(book, source, Boolean(origin)); } catch { showToast('NAS 원본 폴더를 저장하지 못했습니다. 다시 열어 주세요.'); }
      }
    }
    void queueSharedCoverSync();
    for (const book of new Set(chapters.map(chapter => chapter.book))) if (normalizedNASOrigin(book, source)) queueNASMissingUpload(book, true);
  }

  async function nasAlias(book, file, decoded) {
    const model = window.TextviewEpisodeTitleModel;
    if (!model?.namedFor) return null;
    const named = model.namedFor(file.name);
    const number = named?.number ?? model.numberFor(file.name, book);
    if (!number) return null;
    const candidates = inBook(book).filter(chapter => episodeNumber(chapter) === number);
    if (candidates.length !== 1 || candidates[0].name === file.name || Boolean(model.namedFor(candidates[0].name)) === Boolean(named)) return null;
    const stored = await dbRequest('texts', 'get', candidates[0].id);
    return stored?.text === decoded.text ? candidates[0] : null;
  }

  function coverCredits(value) {
    const clean = text => typeof text === 'string' ? text.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 300) : '';
    return { author: clean(Array.isArray(value?.author) ? value.author.filter(item => typeof item === 'string').join(', ') : value?.author),
      sourceName: clean(value?.sourceName),
      ...(value?.sourceName === '노벨피아' && typeof value.novelpiaId === 'string' && /^[1-9][0-9]{0,11}$/.test(value.novelpiaId)
        ? { novelpiaId: String(value.novelpiaId) } : {}) };
  }

  // Older cover records did not retain search metadata. Only exact titles with
  // one consistent author/source can safely supply it without a new selection.
  function matchingCoverCredits(book, results) {
    const titleKey = title => String(title || '').normalize('NFC').replace(/\[(?:독점|완결|연재)\]/g, '').replace(/\s+/g, '').toLocaleLowerCase('ko').replace(/[.。]$/u, '');
    const matches = results.filter(item => titleKey(item.title) === titleKey(book));
    if (!matches.length) return null;
    const credits = matches.map(coverCredits);
    const first = credits[0];
    return first.author && first.sourceName && credits.every(item => item.author === first.author && item.sourceName === first.sourceName) ? first : null;
  }

  async function updateLegacyCoverMetadata(books) {
    if (coverMetadataUpdating || busy || !db || !navigator.onLine || !window.TextviewCoverSearch?.lookup) return;
    coverMetadataUpdating = true;
    try {
      const sorted = [...books].sort((a, b) => b.lastReadAt - a.lastReadAt);
      for (const book of sorted) {
        if (!db || busy || !navigator.onLine) break;
        const original = memoryState.get('cover:' + book.name);
        const value = original?.value;
        if (!(value?.blob instanceof Blob) || Object.hasOwn(value, 'author') || Object.hasOwn(value, 'sourceName') || coverMetadataAttempts.has(book.name)) continue;
        coverMetadataAttempts.add(book.name);
        try {
          const credits = matchingCoverCredits(book.name, await window.TextviewCoverSearch.lookup(book.name));
          if (!credits || !db || memoryState.get(original.key) !== original) continue;
          const record = { ...original, value: { ...value, ...credits } };
          // A user's newer image selection always takes precedence.
          const saved = await new Promise((resolve, reject) => {
            const tx = db.transaction('state', 'readwrite');
            const store = tx.objectStore('state');
            const request = store.get(original.key);
            let written = false;
            request.onsuccess = () => {
              const existing = request.result;
              if (existing?.updatedAt === original.updatedAt && existing.value?.blob instanceof Blob &&
                  !Object.hasOwn(existing.value, 'author') && !Object.hasOwn(existing.value, 'sourceName')) {
                store.put(record); written = true;
              }
            };
            tx.oncomplete = () => resolve(written);
            tx.onabort = () => reject(tx.error || new Error('작품 정보를 저장하지 못했습니다.'));
            tx.onerror = () => {};
          });
          if (saved && memoryState.get(original.key) === original) {
            memoryState.set(original.key, record);
            if (coverBookName === book.name && coverDraft && !coverDraft.changed) Object.assign(coverDraft, credits);
            renderHome();
          }
        } catch { coverMetadataAttempts.delete(book.name); /* The next online session can retry. */ }
      }
    } finally { coverMetadataUpdating = false; }
  }

  function coverURL(book) {
    const blob = storedCover(book)?.blob;
    const previous = coverURLs.get(book);
    if (previous && previous.blob === blob) return previous.url;
    if (previous) {
      coverURLs.delete(book);
      requestAnimationFrame(() => URL.revokeObjectURL(previous.url));
    }
    if (!blob) return '';
    const url = URL.createObjectURL(blob);
    coverURLs.set(book, { blob, url });
    return url;
  }

  function releaseCoverDraft() {
    if (coverDraft?.ownedURL) URL.revokeObjectURL(coverDraft.url);
    coverDraft = null;
  }

  function hideCoverPicker() {
    coverReturnTarget = 'shelf';
    coverRequest++;
    coverSearchRequest++;
    window.TextviewCoverPicker?.hide();
    releaseCoverDraft();
    coverActive = false;
    coverBookName = null;
  }

  function renderCoverPicker() {
    if (!coverBookName || !window.TextviewCoverPicker) return;
    const list = inBook(coverBookName);
    window.TextviewCoverPicker.render({
      book: bookModel(coverBookName),
      chapters: list.map(chapter => ({ id: chapter.id, name: chapter.name,
        title: displayChapterTitle(chapter, true), episodeNumber: chapterSortNumber(chapter) })),
      hasCustomOrder: !!storedChapterOrder(coverBookName),
      ready: !!db && !busy && !switching, busy: coverProcessing
    });
    if (coverDraft) window.TextviewCoverPicker.setDraft(coverDraft);
    window.TextviewCoverPicker.setSearch?.(coverSearch);
  }

  function showCoverPicker(book, tab = 'cover') {
    if (editingReader || busy || switching || suppressPosition || coverProcessing || !db ||
        !window.TextviewCoverPicker || !inBook(book).length) return;
    const returnToDetail = detailActive && detailBookName === book;
    savePosition();
    hideCoverPicker();
    coverReturnTarget = returnToDetail ? 'detail' : 'shelf';
    coverBookName = book;
    coverActive = true;
    const saved = storedCover(book);
    coverDraft = { url: coverURL(book), custom: saved?.blob instanceof Blob, changed: false, ownedURL: false, ...coverCredits(saved) };
    coverSearch = { query: book, results: [], loading: false, error: '' };
    readingActive = false;
    shelfActive = false;
    nasActive = false;
    detailActive = false;
    detailBookName = null;
    readerBackTarget = 'shelf';
    window.TextviewNAS?.hide();
    window.TextviewReaderUI?.hide();
    window.TextviewReaderLayout?.hide();
    $('reader').hidden = true;
    window.TextviewHome?.hide();
    window.TextviewShelf?.hide();
    window.TextviewBookDetail?.hide();
    renderCoverPicker();
    window.TextviewCoverPicker.setTab(tab === 'chapters' ? 'chapters' : 'cover');
    window.TextviewCoverPicker.setStatus('');
    window.TextviewCoverPicker.show();
    $('themeColor').content = '#111214';
    document.title = book + ' · 작품 관리';
    if (tab !== 'chapters') void searchCovers(saved?.novelpiaId || book);
  }

  function confirmLeaveCoverManager() {
    if (window.TextviewCoverPicker?.hasUnsavedFilenameEdit?.() &&
        !confirm('작성 중인 TXT 파일명 변경을 버리고 이동할까요?')) return false;
    return !coverDraft?.changed || confirm('저장하지 않은 표지 변경 사항을 버리고 이동할까요?');
  }

  function backFromCoverManager() {
    if (!coverActive || !confirmLeaveCoverManager()) return;
    const book = coverBookName;
    const target = coverReturnTarget;
    const priorDetailReturn = detailReturn;
    hideCoverPicker();
    if (target === 'detail' && book && inBook(book).length) {
      showBookDetail(book);
      detailReturn = priorDetailReturn;
    } else showShelf();
  }

  function readFromCoverManager(book) {
    if (!coverActive || book !== coverBookName || !confirmLeaveCoverManager()) return;
    hideCoverPicker();
    showBookDetail(book);
    detailReturn = 'shelf';
  }

  function navigateCoverManager(mode, book) {
    if (!coverActive || coverBookName !== book || !confirmLeaveCoverManager()) return;
    hideCoverPicker();
    showShelf();
    if (mode === 'new') openNewTXT(book);
    else if (mode === 'import') openImport(book);
    else if (mode === 'rename') openRenameBook(book);
    else if (mode === 'files') openLibrary(book);
  }


  // The chapter primary key embeds the saved filename. Rename both atomically,
  // together with the user's edited TXT text, bookmarks and ordering metadata.
  function renameChapterFileInDB(book, oldId, newName, original) {
    const newId = chapterId(book, newName);
    const originalFileName = original.originalFileName || original.name;
    const keys = ['position:' + oldId, 'bookmark:' + oldId, 'last', 'lastBook:' + book, 'chapter-order:' + book];
    const snapshots = new Map();
    for (const key of keys) {
      readState(key, null);
      if (memoryState.has(key)) snapshots.set(key, memoryState.get(key));
    }
    const updated = new Map();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['chapters', 'texts', 'state'], 'readwrite');
      const metaStore = tx.objectStore('chapters');
      const textStore = tx.objectStore('texts');
      const stateStore = tx.objectStore('state');
      let cause = null;
      const stop = message => { if (!cause) { cause = new Error(message); tx.abort(); } };
      const freshest = (key, stored) => {
        const cached = snapshots.get(key);
        return cached && (!stored || (cached.updatedAt || 0) > (stored.updatedAt || 0)) ? cached : stored;
      };
      const moveState = (key, nextKey = key, transform = value => value) => {
        const request = stateStore.get(key);
        request.onsuccess = () => {
          const record = freshest(key, request.result);
          if (record) {
            const value = transform(record.value);
            if (value !== undefined) {
              const moved = { ...record, key: nextKey, value, updatedAt: Math.max(Date.now(), (record.updatedAt || 0) + 1) };
              stateStore.put(moved);
              updated.set(nextKey, moved);
            } else if (key !== nextKey) stateStore.delete(nextKey);
          } else if (key !== nextKey) stateStore.delete(nextKey);
          if (nextKey !== key) stateStore.delete(key);
        };
      };
      tx.oncomplete = () => resolve({ oldId, newId, newName, updated, oldKeys: ['position:' + oldId, 'bookmark:' + oldId] });
      tx.onabort = () => reject(cause || tx.error || new Error('TXT 파일명 변경을 저장하지 못했습니다.'));
      tx.onerror = () => {};
      const listing = metaStore.index('book').getAll(book);
      listing.onsuccess = () => {
        const records = listing.result;
        if (!Array.isArray(records) || !records.some(row => row.id === oldId && row.name === original.name)) {
          stop('다른 창에서 회차가 변경되었습니다. 작품을 다시 열어 주세요.');
          return;
        }
        if (records.some(row => row.id !== oldId &&
            row.name.normalize('NFC').toLocaleLowerCase('ko') === newName.toLocaleLowerCase('ko'))) {
          stop('같은 책에 동일한 TXT 파일명이 있습니다. 덮어쓰지 않았습니다.');
          return;
        }
        const source = records.find(row => row.id === oldId);
        const dest = metaStore.get(newId);
        dest.onsuccess = () => {
          if (dest.result) { stop('이전에 저장된 TXT와 이름이 충돌합니다.'); return; }
          const request = textStore.get(oldId);
          request.onsuccess = () => {
            if (typeof request.result?.text !== 'string') {
              stop('기존 본문이 누락되어 파일명 변경을 취소했습니다.');
              return;
            }
            // add() refuses to overwrite an existing saved TXT.
            metaStore.add({ ...source, id: newId, name: newName, originalFileName });
            textStore.add({ ...request.result, id: newId });
            metaStore.delete(oldId);
            textStore.delete(oldId);
            moveState('position:' + oldId, 'position:' + newId);
            moveState('bookmark:' + oldId, 'bookmark:' + newId);
            moveState('last', 'last', id => id === oldId ? newId : id);
            moveState('lastBook:' + book, 'lastBook:' + book, id => id === oldId ? newId : id);
            moveState('chapter-order:' + book, 'chapter-order:' + book, value =>
              Array.isArray(value?.ids) ? { ...value, ids: value.ids.map(id => id === oldId ? newId : id) } : undefined);
          };
        };
      };
    });
  }

  async function renameManagedChapterFile(book, id, requestedName) {
    if (!coverActive || coverBookName !== book || !db || busy || coverProcessing || editingReader || switching)
      throw new Error('작품 관리 화면에서 다시 시도해 주세요.');
    const chapter = chapters.find(item => item.book === book && item.id === id);
    if (!chapter) throw new Error('회차를 찾지 못했습니다. 작품 관리를 다시 열어 주세요.');
    const raw = typeof requestedName === 'string' ? requestedName.trim().normalize('NFC') : '';
    const name = /\.txt$/i.test(raw) ? raw : raw + '.txt';
    if (!raw || [...name].length > 200 || new TextEncoder().encode(name).length > 240 ||
        /[\\/:*?"<>|\u0000-\u001f\u007f]/.test(name) || name.startsWith('.') || /[. ]\.txt$/i.test(name)) {
      throw new Error('TXT 파일명은 1~200자이며, 경로 구분자와 특수문자를 사용할 수 없습니다.');
    }
    if (name === chapter.name) return { renamed: false, name, id };
    if (inBook(book).some(item => item.id !== id &&
        item.name.normalize('NFC').toLocaleLowerCase('ko') === name.toLocaleLowerCase('ko')))
      throw new Error('같은 이름의 TXT가 이미 있습니다. 원본을 덮어쓰지 않았습니다.');
    const result = await renameChapterFileInDB(book, id, name, chapter);
    // The IndexedDB commit must finish before localStorage mirrors can change.
    for (const oldKey of result.oldKeys) {
      memoryState.delete(oldKey);
      try { localStorage.removeItem(PREFIX + oldKey); } catch {}
    }
    for (const [key, record] of result.updated) {
      memoryState.set(key, record);
      if (/^(?:last$|lastBook:|position:|bookmark:)/.test(key)) {
        try { localStorage.setItem(PREFIX + key, JSON.stringify(record)); } catch {}
      }
    }
    try {
      if (sessionStorage.getItem(PREFIX + 'returnToReader') === id)
        sessionStorage.setItem(PREFIX + 'returnToReader', result.newId);
    } catch {}
    if (current?.id === id) {
      current = { ...current, id: result.newId, name };
      if ($('reader').dataset.chapterId === id) $('reader').dataset.chapterId = result.newId;
      if (readingActive) {
        $('title').textContent = displayChapterTitle(current, true);
        document.title = displayChapterTitle(current, true) + ' · 호율 시리즈';
      }
    }
    // Preserve the old Synology spelling as metadata. A later background scan
    // must not create a second NAS file when the original still exists.
    await refreshChapters();
    renderCoverPicker();
    showToast('TXT 파일명을 변경했습니다. 본문과 읽기 기록은 유지됩니다.');
    return { renamed: true, name, id: result.newId };
  }


  // Only the selected local chapter is removed. No Synology or external files
  // are contacted. The entire delete and state reconciliation is atomic.
  function deleteManagedChapterFromDB(book, id, expectedName, expectedIds) {
    const remaining = expectedIds.filter(item => item !== id);
    const keys = ['position:' + id, 'bookmark:' + id, 'last', 'lastBook:' + book, 'chapter-order:' + book];
    const snapshots = new Map();
    for (const key of keys) {
      readState(key, null);
      if (memoryState.has(key)) snapshots.set(key, memoryState.get(key));
    }
    const updated = new Map(), removed = new Set(['position:' + id, 'bookmark:' + id]);
    const latest = (key, stored) => {
      const cached = snapshots.get(key);
      return cached && (!stored || (cached.updatedAt || 0) > (stored.updatedAt || 0)) ? cached : stored;
    };
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['chapters', 'texts', 'state'], 'readwrite');
      const metaStore = tx.objectStore('chapters');
      const texts = tx.objectStore('texts');
      const stateStore = tx.objectStore('state');
      let cause = null;
      const stop = message => { if (!cause) { cause = new Error(message); tx.abort(); } };
      const set = (key, value, previous) => {
        const record = { key, value, updatedAt: Math.max(Date.now(), (previous?.updatedAt || 0) + 1) };
        stateStore.put(record);
        updated.set(key, record);
      };
      const moveIfCurrent = (key, fallbackId, deleteIfEmpty = false) => {
        const request = stateStore.get(key);
        request.onsuccess = () => {
          const record = latest(key, request.result);
          if (deleteIfEmpty) {
            stateStore.delete(key);
            removed.add(key);
          } else if (record?.value === id) {
            set(key, fallbackId, record);
          }
        };
      };
      tx.oncomplete = () => resolve({ bookDeleted: remaining.length === 0, updated, removed });
      tx.onabort = () => reject(cause || tx.error || new Error('TXT 삭제를 완료하지 못했습니다. 기존 회차는 유지됩니다.'));
      tx.onerror = () => {};
      const listing = metaStore.index('book').getAll(book);
      listing.onsuccess = () => {
        const actual = listing.result;
        const known = new Set(expectedIds);
        if (actual.length !== expectedIds.length || known.size !== expectedIds.length ||
            actual.some(entry => !known.has(entry.id)) ||
            !actual.some(entry => entry.id === id && entry.name === expectedName)) {
          stop('다른 창에서 책 내용이 변경되었습니다. 작품 관리를 다시 열어 주세요.');
          return;
        }
        const textRequest = texts.get(id);
        textRequest.onsuccess = () => {
          if (typeof textRequest.result?.text !== 'string') {
            stop('저장된 본문을 확인하지 못했습니다. 삭제를 중단했습니다.');
            return;
          }
          metaStore.delete(id);
          texts.delete(id);
          stateStore.delete('position:' + id);
          stateStore.delete('bookmark:' + id);
          // Preserve a sensible next-reading target without leaving stale IDs.
          moveIfCurrent('last', remaining[0] || null);
          moveIfCurrent('lastBook:' + book, remaining[0] || null, remaining.length === 0);
          const orderReq = stateStore.get('chapter-order:' + book);
          orderReq.onsuccess = () => {
            const current = latest('chapter-order:' + book, orderReq.result);
            if (!remaining.length) {
              stateStore.delete('chapter-order:' + book);
              removed.add('chapter-order:' + book);
              for (const key of ['cover:', 'episode-titles:', 'nas-origin:']) {
                stateStore.delete(key + book);
                removed.add(key + book);
              }
            } else if (Array.isArray(current?.value?.ids)) {
              const keep = new Set(remaining);
              const ids = current.value.ids.filter(value => keep.delete(value));
              ids.push(...remaining.filter(value => keep.has(value)));
              set('chapter-order:' + book, { ...current.value, ids }, current);
            }
          };
        };
      };
    });
  }

  async function deleteManagedChapter(book, id) {
    if (!coverActive || coverBookName !== book || busy || coverProcessing || !db || editingReader || switching)
      throw new Error('작품 관리 화면에서 다시 시도해 주세요.');
    const list = inBook(book);
    const selected = list.find(entry => entry.id === id);
    if (!selected) throw new Error('해당 TXT가 없습니다. 다시 목록을 확인해 주세요.');
    const lastChapter = list.length === 1;
    // A modal with the filename and explicit destructive warning must be shown
    // by the caller before arriving here. Do not use a second generic confirm.
    setBusy(true);
    let committed = false;
    try {
      const result = await deleteManagedChapterFromDB(book, id, selected.name, list.map(entry => entry.id));
      committed = true;
      for (const key of result.removed) {
        memoryState.delete(key);
        try { localStorage.removeItem(PREFIX + key); } catch {}
      }
      for (const [key, record] of result.updated) {
        memoryState.set(key, record);
        if (key === 'last' || key.startsWith('lastBook:')) {
          try { localStorage.setItem(PREFIX + key, JSON.stringify(record)); } catch {}
        }
      }
      try {
        if (sessionStorage.getItem(PREFIX + 'returnToReader') === id)
          sessionStorage.removeItem(PREFIX + 'returnToReader');
      } catch {}
      if (current?.id === id) {
        current = null;
        readingActive = false;
        clearTimeout(positionTimer);
        $('reader').textContent = '';
        $('reader').dataset.chapterId = '';
        $('reader').hidden = true;
      }
      episodeTitleGeneration.set(book, (episodeTitleGeneration.get(book) || 0) + 1);
      episodeTitleJobs.delete(book);
      pendingNASNames.delete(book);
      nasNameRetryAfter.delete(book);
      pendingNASUploads.delete(book);
      nasUploadCheckedAt.delete(book);
      nasUploadFailureNotified.delete(book);
      if (lastChapter) {
        episodeTitleStatus.delete(book);
        episodeTitleRetryAfter.delete(book);
        sharedCoverOrigins.delete(book);
        sharedCoverCheckedAt.delete(book);
        const existingCover = coverURLs.get(book);
        if (existingCover) {
          coverURLs.delete(book);
          requestAnimationFrame(() => URL.revokeObjectURL(existingCover.url));
        }
      }
      await refreshChapters();
      if (result.bookDeleted) {
        hideCoverPicker();
        setBusy(false); // showShelf requires the global busy flag to be clear.
        showShelf();
        showToast('마지막 TXT를 삭제해 작품이 보관함에서 사라졌습니다. NAS 원본은 유지됩니다.');
      } else {
        renderCoverPicker();
        showToast('선택한 TXT를 앱 보관함에서 삭제했습니다. NAS 원본은 유지됩니다.');
      }
      return result;
    } catch (error) {
      if (committed) {
        // A post-commit UI failure is not a failed delete; do not invite retry.
        try { await refreshChapters(); } catch {}
        throw new Error('TXT는 삭제됐지만 화면 갱신에 실패했습니다. 앱을 다시 열어 확인해 주세요.');
      }
      throw error;
    } finally {
      setBusy(false);
      // The combined manager's availability is based on the global busy flag.
      // Re-enable controls after both successful and failed deletes.
      if (coverActive && coverBookName === book) renderCoverPicker();
    }
  }

  async function saveManagedChapterOrder(book, ids = null) {
    if (!coverActive || coverBookName !== book || busy || coverProcessing || !db) {
      throw new Error('작품 관리 화면에서 다시 시도해 주세요.');
    }
    await persistChapterOrder(book, ids);
    renderHome();
    updateNavigation();
    // Refresh the combined management list immediately after a successful save.
    renderCoverPicker();
  }

  async function searchCovers(query) {
    if (!coverActive || coverProcessing) return;
    window.TextviewCoverPicker.setStatus('');
    const term = String(query || '').trim().slice(0, 160);
    const token = ++coverSearchRequest;
    if (!navigator.onLine) {
      coverSearch = { query: term, results: [], loading: false, error: '인터넷 연결 후 표지를 검색해 주세요.' };
      renderCoverPicker();
      return;
    }
    if (!term) {
      coverSearch = { query: term, results: [], loading: false, error: '작품 제목을 입력해 주세요.' };
      renderCoverPicker();
      return;
    }
    coverSearch = { query: term, results: [], loading: true, error: '' };
    renderCoverPicker();
    try {
      if (!window.TextviewCoverSearch) throw new Error('표지 검색을 불러오지 못했습니다. 앱을 다시 열어 주세요.');
      const results = await window.TextviewCoverSearch.search(term);
      if (!coverActive || token !== coverSearchRequest) return;
      coverSearch = { query: term, results, loading: false, error: '' };
    } catch (error) {
      if (!coverActive || token !== coverSearchRequest) return;
      const saved = storedCover(coverBookName);
      const url = window.TextviewCoverSearch?.directNovelURL?.(term);
      const linked = saved?.novelpiaId && url === 'https://novelpia.com/novel/' + saved.novelpiaId;
      coverSearch = { query: term, loading: false, error: linked ? '' : explainError(error),
        results: linked ? [{ id: 'novelpia:' + saved.novelpiaId, title: coverBookName, ...coverCredits(saved),
          metadataOnly: true, local: true, provider: 'novelpia' }] : [] };
    }
    renderCoverPicker();
  }

  async function selectCoverFile(file, resultId = '', searchResult = null) {
    if (!coverActive || coverProcessing || busy || !db) return;
    const token = ++coverRequest;
    coverProcessing = true;
    renderCoverPicker();
    window.TextviewCoverPicker.setStatus('표지를 준비하고 있습니다.');
    try {
      const value = await window.TextviewCoverImage.prepare(file);
      if (!coverActive || token !== coverRequest) return;
      const credits = searchResult ? selectedCredits(searchResult) : coverDraft?.novelpiaId ? coverCredits(coverDraft) : {};
      releaseCoverDraft();
      coverDraft = { ...value, url: URL.createObjectURL(value.blob), custom: true,
        changed: true, ownedURL: true, resultId, ...credits };
      window.TextviewCoverPicker.setStatus('');
    } catch (error) {
      if (token === coverRequest) window.TextviewCoverPicker.setStatus(explainError(error), true);
    } finally {
      coverProcessing = false;
      renderCoverPicker();
    }
  }

  function selectedCredits(result) {
    const match = /^novelpia:([1-9][0-9]{0,11})$/.exec(result?.id || '');
    const credits = coverCredits(result);
    if (match && result.provider === 'novelpia' && window.TextviewEpisodeTitleModel?.sameEpisodeTitle(result.title, coverBookName, 'novelpia')) {
      return { ...credits, sourceName: '노벨피아', novelpiaId: match[1] };
    }
    return { author: credits.author, sourceName: credits.sourceName };
  }

  function linkNovel(id, author) {
    if (!coverActive || coverProcessing || busy || !db || !coverDraft || !/^[1-9][0-9]{0,11}$/.test(id)) return;
    const result = coverSearch.results.find(row => row.id === 'novelpia:' + id);
    const direct = window.TextviewCoverSearch.directNovelURL(coverSearch.query) === 'https://novelpia.com/novel/' + id;
    if (!result && (!direct || !coverSearch.error)) return;
    if (result && !window.TextviewEpisodeTitleModel.sameEpisodeTitle(result.title, coverBookName, 'novelpia')) {
      window.TextviewCoverPicker.setStatus('책 이름과 검색된 작품명이 달라 연결하지 않았습니다.', true);
      return;
    }
    Object.assign(coverDraft, coverCredits({ author: result?.local ? author : result?.author || author, sourceName: '노벨피아', novelpiaId: id }),
      { changed: true, resultId: 'novelpia:' + id, linkOnly: true });
    renderCoverPicker();
    window.TextviewCoverPicker.setStatus('노벨피아 ' + id + ' · 저장하면 현재 표지를 유지하고 작품을 연결합니다.');
  }

  async function selectSearchCover(id) {
    if (!coverActive || coverProcessing) return;
    const result = coverSearch.results.find(item => item.id === id);
    if (!result) return;
    const token = ++coverRequest;
    coverProcessing = true;
    renderCoverPicker();
    window.TextviewCoverPicker.setStatus('선택한 표지를 불러오고 있습니다.');
    let file;
    try {
      file = await window.TextviewCoverSearch.getImage(result);
    } catch (error) {
      if (token === coverRequest) window.TextviewCoverPicker.setStatus(explainError(error), true);
    } finally {
      coverProcessing = false;
      renderCoverPicker();
    }
    if (file && coverActive && token === coverRequest) await selectCoverFile(file, id, result);
  }

  function useDefaultCover() {
    if (!coverActive || coverProcessing) return;
    releaseCoverDraft();
    coverDraft = { url: '', custom: false, changed: !!storedCover(coverBookName), ownedURL: false, author: '', sourceName: '' };
    window.TextviewCoverPicker.setStatus('');
    renderCoverPicker();
  }

  async function saveCover() {
    if (!coverActive || !coverDraft?.changed || coverProcessing || busy || !db) return;
    const book = coverBookName;
    const key = 'cover:' + book;
    const previousCredits = JSON.stringify(coverCredits(storedCover(book)));
    coverEditGeneration.set(book, (coverEditGeneration.get(book) || 0) + 1);
    coverProcessing = true;
    renderCoverPicker();
    const linking = !!coverDraft.linkOnly;
    window.TextviewCoverPicker.setStatus(linking ? '작품 정보를 저장하고 있습니다.' : '표지를 저장하고 있습니다.');
    try {
      if (linking) {
        const value = coverDraft.ownedURL ? { blob: coverDraft.blob, width: coverDraft.width, height: coverDraft.height,
          fileName: coverDraft.fileName } : coverDraft.custom ? storedCover(book) : {};
        const record = { key, value: { ...value, ...coverCredits(coverDraft) }, updatedAt: Date.now() };
        await dbRequest('state', 'put', record);
        memoryState.set(key, record);
      } else if (coverDraft.custom) {
        const record = { key, value: { blob: coverDraft.blob, width: coverDraft.width,
          height: coverDraft.height, fileName: coverDraft.fileName, ...coverCredits(coverDraft) }, updatedAt: Date.now() };
        await dbRequest('state', 'put', record);
        memoryState.set(key, record);
      } else {
        await dbRequest('state', 'delete', key);
        memoryState.delete(key);
      }
      if (JSON.stringify(coverCredits(storedCover(book))) !== previousCredits) {
        // A pending request for the previous source must not update this book.
        episodeTitleGeneration.set(book, (episodeTitleGeneration.get(book) || 0) + 1);
        episodeTitleJobs.delete(book);
        episodeTitleRetryAfter.delete(book);
        episodeTitleStatus.delete(book);
        pendingNASNames.delete(book);
      }
      // Stay on the unified screen so the user can manage chapters next.
      // Replace any temporary image URL with the newly committed DB record.
      releaseCoverDraft();
      const stored = storedCover(book);
      coverDraft = { url: coverURL(book), custom: stored?.blob instanceof Blob,
        changed: false, ownedURL: false, ...coverCredits(stored) };
      coverProcessing = false;
      renderHome();
      const message = linking ? '노벨피아 작품을 연결했습니다.' : '표지를 저장했습니다.';
      window.TextviewCoverPicker.setStatus(message);
      showToast(message);
    } catch (error) {
      window.TextviewCoverPicker.setStatus('표지 저장에 실패했습니다. ' + explainError(error), true);
    } finally {
      coverProcessing = false;
      renderCoverPicker();
    }
  }

  // Each screen reads the same existing chapter metadata and reading state.
  function bookModel(name) {
    const list = inBook(name);
    if (!list.length) return null;
    const globalLast = readState('last', null);
    const savedId = readState('lastBook:' + name, null);
    const isLastBook = list.some(chapter => chapter.id === globalLast);
    const saved = list.find(chapter => chapter.id === globalLast) || list.find(chapter => chapter.id === savedId);
    const chapter = saved || list[0];
    const ratio = ratioOf(chapter.id);
    return {
      name, count: list.length,
      bytes: list.reduce((sum, item) => sum + item.bytes, 0),
      addedAt: list.reduce((latest, item) => Math.max(latest, item.addedAt || 0), 0),
      lastReadAt: saved ? memoryState.get(isLastBook ? 'last' : 'lastBook:' + name)?.updatedAt || 0 : 0,
      chapterId: chapter.id, chapterName: displayChapterTitle(chapter, true), ratio, hasRead: !!saved,
      progressRatio: (list.findIndex(item => item.id === chapter.id) + ratio) / list.length,
      artIndex: window.TextviewHome?.getArtIndex(name) || 0,
      coverUrl: coverURL(name), hasCustomCover: storedCover(name)?.blob instanceof Blob, ...coverCredits(storedCover(name))
    };
  }

  function renderBookDetail() {
    if (!window.TextviewBookDetail || !detailBookName) return;
    const book = bookModel(detailBookName);
    window.TextviewBookDetail.render({ book,
      chapters: inBook(detailBookName).map(chapter => ({
        id: chapter.id, name: chapter.name, title: displayChapterTitle(chapter), episodeNumber: chapterSortNumber(chapter),
        bytes: chapter.bytes, encoding: chapter.encoding, addedAt: chapter.addedAt,
        ratio: ratioOf(chapter.id),
        hasRead: !!readState('position:' + chapter.id, null) || (book?.hasRead && chapter.id === book.chapterId),
        bookmarked: !!readState('bookmark:' + chapter.id, null)
      })),
      ready: !!db && !busy && !switching,
      hasEpisodeTitles: !!episodeInfo(detailBookName)?.episodes.length,
      titleSync: { ...episodeTitleStatus.get(detailBookName), online: navigator.onLine },
      error: book ? '' : '작품을 찾지 못했습니다.'
    });
  }

  function renderHome() {
    const books = [...new Set(chapters.map(chapter => chapter.book))].map(bookModel).filter(Boolean);
    if (readingActive && current) {
      const book = books.find(item => item.name === current.book);
      if (book) window.TextviewReaderLayout?.setCover(book);
    }
    books.sort((a, b) => b.addedAt - a.addedAt || collator.compare(a.name, b.name));
    const data = { books, lastId: readState('last', null), ready: !!db && !busy, error: homeError };
    window.TextviewHome?.render(data);
    window.TextviewShelf?.render(data);
    window.TextviewNAS?.render({ ready: !!db && !busy, error: homeError });
    renderBookDetail();
    renderCoverPicker();
    void updateLegacyCoverMetadata(books);
  }

  function openComix() {
    if (editingReader || busy || switching || suppressPosition || coverProcessing || !window.HoyulComix) return;
    savePosition();
    hideCoverPicker();
    readingActive = false;
    shelfActive = false;
    nasActive = false;
    detailActive = false;
    detailBookName = null;
    window.TextviewBookDetail?.hide();
    window.TextviewNAS?.hide();
    window.TextviewReaderUI?.hide();
    window.TextviewReaderLayout?.hide();
    window.TextviewHome?.hide();
    window.TextviewShelf?.hide();
    $('reader').hidden = true;
    void window.HoyulComix.show();
  }

  function showHome() {
    if (editingReader || busy || switching || suppressPosition || coverProcessing) return;
    savePosition();
    hideCoverPicker();
    readingActive = false;
    shelfActive = false;
    nasActive = false;
    detailActive = false;
    detailBookName = null;
    readerBackTarget = 'shelf';
    window.TextviewBookDetail?.hide();
    window.TextviewNAS?.hide();
    window.TextviewReaderUI?.hide();
    window.TextviewReaderLayout?.hide();
    $('reader').hidden = true;
    renderHome();
    window.TextviewShelf?.hide();
    window.TextviewHome?.show();
    $('themeColor').content = '#111214';
    document.title = '호율 시리즈 · 홈';
    window.scrollTo(0, 0);
    void queueSharedCoverSync();
  }

  function openLibrary(book) {
    if (editingReader || busy || switching || !db) return;
    savePosition();
    $('chapterSearch').value = '';
    renderBooks(book || current?.book);
    showDialog('libraryDialog');
  }

  function showBookDetail(book, fromReader = false) {
    if (editingReader || busy || switching || suppressPosition || coverProcessing || !db || !window.TextviewBookDetail) return;
    if (!inBook(book).length) { showToast('작품을 찾지 못했습니다.'); return; }
    savePosition();
    if (!fromReader && !detailActive) detailReturn = shelfActive || coverActive ? 'shelf' : 'home';
    hideCoverPicker();
    detailBookName = book;
    detailActive = true;
    readingActive = false;
    shelfActive = false;
    nasActive = false;
    window.TextviewNAS?.hide();
    window.TextviewReaderUI?.hide();
    window.TextviewReaderLayout?.hide();
    $('reader').hidden = true;
    window.TextviewHome?.hide();
    window.TextviewShelf?.hide();
    renderBookDetail();
    window.TextviewBookDetail.show();
    $('themeColor').content = '#111214';
    document.title = book + ' · 호율 시리즈';
    void updateEpisodeTitles(book);
  }

  function backFromBookDetail() {
    if (detailReturn === 'shelf') showShelf();
    else showHome();
  }

  function backFromReader() {
    if (readerBackTarget === 'detail' && current) showBookDetail(current.book, true);
    else showShelf();
  }

  function showShelf() {
    if (editingReader || busy || switching || suppressPosition || coverProcessing || !db) return;
    savePosition();
    hideCoverPicker();
    readingActive = false;
    shelfActive = true;
    nasActive = false;
    detailActive = false;
    detailBookName = null;
    readerBackTarget = 'shelf';
    window.TextviewBookDetail?.hide();
    window.TextviewNAS?.hide();
    window.TextviewReaderUI?.hide();
    window.TextviewReaderLayout?.hide();
    $('reader').hidden = true;
    renderHome();
    window.TextviewHome?.hide();
    window.TextviewShelf?.show();
    $('themeColor').content = '#08090b';
    document.title = '호율 시리즈 · 보관함';
    void queueSharedCoverSync();
  }

  function getRatio() {
    if (readingActive && window.TextviewReaderLayout) return window.TextviewReaderLayout.getRatio();
    const max = Math.max(0, document.documentElement.scrollHeight - innerHeight);
    if (max === 0) return 0;
    return clamp(scrollY / max, 0, 1, 0);
  }
  function ratioOf(id) {
    return clamp(readState('position:' + id, { ratio: 0 })?.ratio, 0, 1, 0);
  }
  function savePosition() {
    clearTimeout(positionTimer);
    if (editingReader || !readingActive || !current || suppressPosition || switching) return;
    lastRatio = getRatio();
    writeState('position:' + current.id, { ratio: lastRatio,
      coverProgress: window.TextviewReaderLayout?.getState().coverProgress ?? 0 });
  }
  function scrollToRatio(ratio) {
    if (readingActive && window.TextviewReaderLayout) {
      window.TextviewReaderLayout.setRatio(ratio);
      lastRatio = ratio;
      return;
    }
    const max = Math.max(0, document.documentElement.scrollHeight - innerHeight);
    window.scrollTo(0, max * ratio);
    lastRatio = ratio;
  }
  function seekReader(value, commit = false) {
    const layout = window.TextviewReaderLayout;
    if (editingReader || !db || !readingActive || !current || busy || switching || suppressPosition || layout?.getState().transitioning || !Number.isFinite(value)) return;
    const ratio = clamp(value, 0, 1, 0);
    if (layout) layout.setRatio(ratio, { seek: true });
    else scrollToRatio(ratio);
    lastRatio = getRatio();
    updateProgress();
    if (commit) savePosition();
  }
  function updateProgress() {
    if (editingReader) return;
    if (!readingActive) { renderReaderUI(); return; }
    if (!current) { $('scrollProgress').textContent = '0%'; return; }
    const ratio = getRatio();
    $('scrollProgress').textContent = Math.round(ratio * 100) + '%';
    if (!suppressPosition && !switching) lastRatio = ratio;
    renderReaderUI();
  }

  function showNAS() {
    if (editingReader || busy || switching || suppressPosition || coverProcessing) return;
    savePosition();
    hideCoverPicker();
    readingActive = false;
    shelfActive = false;
    nasActive = true;
    detailActive = false;
    detailBookName = null;
    readerBackTarget = 'shelf';
    window.TextviewBookDetail?.hide();
    window.TextviewReaderUI?.hide();
    window.TextviewReaderLayout?.hide();
    $('reader').hidden = true;
    window.TextviewHome?.hide();
    window.TextviewShelf?.hide();
    renderHome();
    window.TextviewNAS?.show();
    document.title = '호율 시리즈 · NAS';
  }
  function renderReaderUI() {
    if (!window.TextviewReaderUI) return;
    const list = current ? inBook(current.book) : [];
    const index = list.findIndex(chapter => chapter.id === current?.id);
    const layout = window.TextviewReaderLayout?.getState() || {};
    window.TextviewReaderUI.render({ active: readingActive && !!current,
      backLabel: readerBackTarget === 'detail' ? '작품 상세로 돌아가기' : '보관함으로 돌아가기',
      ready: !!db && !editingReader && !busy && !switching && !suppressPosition && !layout.transitioning, settings,
      chapterName: current ? displayChapterTitle(current, true) : '', bookName: current?.book || '',
      chapterId: current?.id || '', chapterNumber: current ? episodeNumber(current) || (index >= 0 ? index + 1 : null) : null,
      bookmarked: !!(current && readState('bookmark:' + current.id, null)),
      ratio: layout.progress ?? lastRatio, page: layout.page || 1, pageCount: layout.pageCount || 1,
      canPrevChapter: index > 0, canNextChapter: index >= 0 && index < list.length - 1 });
  }

  function readerLayoutWillChange() {
    if (editingReader || !readingActive || switching || pendingLayoutRatio !== null || suppressPosition) return;
    pendingLayoutRatio = getRatio();
    suppressPosition = true;
    clearTimeout(positionTimer);
    renderReaderUI();
  }
  async function readerLayoutChanged() {
    if (editingReader || !readingActive || switching) { pendingLayoutRatio = null; return; }
    const ratio = pendingLayoutRatio ?? lastRatio;
    const token = ++layoutToken;
    suppressPosition = true;
    clearTimeout(positionTimer);
    await frames();
    if (token !== layoutToken) return;
    await window.TextviewReaderLayout?.reflow(ratio);
    await frames();
    if (token !== layoutToken) return;
    pendingLayoutRatio = null;
    suppressPosition = false;
    updateProgress();
    savePosition();
  }

  function readerMoved() {
    if (editingReader) return;
    updateProgress();
    if (readingActive && current && !switching && !suppressPosition) {
      clearTimeout(positionTimer);
      positionTimer = setTimeout(savePosition, 300);
    }
  }
  function frames() { return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); }

  function beginReaderEditing() {
    if (editingReader || !db || !readingActive || !current || busy || switching || suppressPosition ||
        $('reader').hidden || $('reader').dataset.chapterId !== current.id || document.querySelector('dialog[open]')) return null;
    const context = { id: current.id, ratio: getRatio(),
      coverProgress: window.TextviewReaderLayout?.getState().coverProgress ?? 0,
      textOffset: window.TextviewReaderLayout?.getState().textOffset ?? null };
    savePosition();
    editingReader = true;
    readerEditContext = context;
    clearTimeout(positionTimer);
    layoutToken++;
    pendingLayoutRatio = null;
    window.TextviewReaderUI?.closeSettings(false, false);
    // Stop keyboard/resize reflows before the editor changes the viewport.
    window.TextviewReaderLayout?.hide();
    updateNavigation();
    return context;
  }

  async function endReaderEditing(context) {
    if (!editingReader || context !== readerEditContext) return;
    try {
      if (readingActive && current?.id === context.id) {
        window.TextviewReaderLayout?.show();
        await frames();
        await window.TextviewReaderLayout?.reflow(context.ratio);
        scrollToRatio(context.ratio);
        await frames();
      }
    } catch (error) {
      showToast('읽기 화면을 복원하지 못했습니다. ' + explainError(error));
    } finally {
      editingReader = false;
      readerEditContext = null;
      updateNavigation();
      updateProgress();
      savePosition();
      void refreshCurrentText();
    }
  }

  window.TextviewReaderEditing = { begin: beginReaderEditing, end: endReaderEditing,
    isActive: () => editingReader };

  async function openChapter(id) {
    if (editingReader || switching || busy || suppressPosition || !db) return;
    const meta = chapters.find(chapter => chapter.id === id);
    if (!meta) return;
    savePosition();
    switching = true;
    suppressPosition = true;
    pendingLayoutRatio = null;
    window.TextviewReaderUI?.closeSettings(false, false);
    updateNavigation();
    try {
      const savedRatio = ratioOf(id);
      const content = await dbRequest('texts', 'get', id);
      if (!content || typeof content.text !== 'string') throw new Error('이 TXT의 본문을 찾지 못했습니다. 원본 파일을 다시 가져와 주세요.');
      current = meta;
      if (detailActive) readerBackTarget = 'detail';
      else if (!readingActive) readerBackTarget = 'shelf';
      readingActive = true;
      shelfActive = false;
      nasActive = false;
      detailActive = false;
      window.TextviewBookDetail?.hide();
      window.TextviewNAS?.hide();
      window.TextviewHome?.hide();
      window.TextviewShelf?.hide();
      applySettings();
      if (window.TextviewMarkdown) window.TextviewMarkdown.render($('reader'), content.text);
      else $('reader').textContent = content.text;
      $('reader').dataset.chapterId = meta.id;
      $('reader').hidden = false;
      $('empty').hidden = true;
      $('title').textContent = displayChapterTitle(meta, true);
      $('subtitle').textContent = meta.book;
      document.title = displayChapterTitle(meta, true) + ' · 호율 시리즈';
      writeState('last', meta.id);
      writeState('lastBook:' + meta.book, meta.id);
      window.TextviewReaderLayout?.show(bookModel(meta.book), readState('position:' + id, null));
      renderReaderUI();
      await frames();
      await window.TextviewReaderLayout?.reflow(savedRatio);
      scrollToRatio(savedRatio);
      await frames();
    } catch (error) { showToast(explainError(error)); }
    finally {
      switching = false;
      suppressPosition = false;
      updateNavigation();
      updateProgress();
      if (readingActive && current) void updateEpisodeTitles(current.book);
    }
  }
  function updateNavigation() {
    let list = [];
    let index = -1;
    if (current) {
      list = inBook(current.book);
      index = list.findIndex(chapter => chapter.id === current.id);
    }
    $('prevBtn').disabled = busy || switching || index <= 0;
    $('nextBtn').disabled = busy || switching || index < 0 || index >= list.length - 1;
    if (index < 0) $('chapterProgress').textContent = '- / -';
    else $('chapterProgress').textContent = (index + 1) + ' / ' + list.length;
    renderReaderUI();
    renderBookDetail();
  }
  async function refreshCurrentText() {
    if (editingReader || checkingReaderText || !db || !readingActive || !current || busy || switching || suppressPosition || document.querySelector('dialog[open]')) return;
    const id = current.id;
    checkingReaderText = true;
    try {
      const content = await dbRequest('texts', 'get', id);
      // A restored page can still show an older DOM after another page saved.
      // Reuse normal chapter loading, without writing a replacement TXT record.
      if (editingReader || !db || !readingActive || current?.id !== id || busy || switching || suppressPosition || document.querySelector('dialog[open]')) return;
      const source = window.TextviewMarkdown?.modelFor($('reader'))?.source ?? $('reader').textContent;
      if (typeof content?.text === 'string' && content.text !== source) await openChapter(id);
    } catch (error) { showToast('저장된 본문을 다시 확인하지 못했습니다. ' + explainError(error)); }
    finally { checkingReaderText = false; }
  }
  async function goChapter(offset) {
    if (editingReader || !current || busy || switching) return;
    const list = inBook(current.book);
    const index = list.findIndex(chapter => chapter.id === current.id) + offset;
    if (list[index]) await openChapter(list[index].id);
  }
  function applySettings() {
    const root = document.documentElement.style;
    root.setProperty('--font-size', settings.fontSize + 'px');
    root.setProperty('--line-height', settings.lineHeight);
    root.setProperty('--reader-padding', settings.padding + 'px');
    root.setProperty('--reader-vertical-padding', settings.verticalPadding + 'px');
    window.TextviewReaderLayout?.configure(settings);
    document.body.classList.toggle('dark', settings.dark);
    if (settings.dark) { $('themeBtn').textContent = '라이트'; $('themeColor').content = '#111214'; }
    else { $('themeBtn').textContent = '다크'; $('themeColor').content = '#f7f4ef'; }
    if (!readingActive) $('themeColor').content = '#111214';
    $('lineBtn').textContent = '줄간격 ' + settings.lineHeight;
    $('paddingBtn').textContent = '여백 ' + settings.padding;
    renderReaderUI();
  }
  async function changeSettings(change) {
    if (editingReader || switching) return;
    const ratio = lastRatio;
    const token = ++layoutToken;
    suppressPosition = true;
    clearTimeout(positionTimer);
    change();
    applySettings();
    writeState('settings', settings);
    await frames();
    if (token !== layoutToken) return;
    await window.TextviewReaderLayout?.reflow(ratio);
    if (token !== layoutToken) return;
    if (readingActive && current) scrollToRatio(ratio);
    await frames();
    if (token !== layoutToken) return;
    suppressPosition = false;
    pendingLayoutRatio = null;
    updateProgress();
    savePosition();
  }
  function nextSetting(values, currentValue) {
    const next = values.find(value => value > currentValue + 0.001);
    if (next !== undefined) return next;
    return values[0];
  }

  async function refreshChapters() {
    chapters = await dbRequest('chapters', 'getAll');
    renderBooks();
    updateNavigation();
    renderOfflineStatus();
    renderHome();
  }
  function renderBooks(preferredBook) {
    let selected = preferredBook || $('bookSelect').value;
    if (!selected && current) selected = current.book;
    const books = [...new Set(chapters.map(chapter => chapter.book))].sort(collator.compare);
    $('bookSelect').replaceChildren();
    for (const book of books) {
      const option = document.createElement('option');
      option.value = book;
      option.textContent = book;
      $('bookSelect').appendChild(option);
    }
    if (books.includes(selected)) $('bookSelect').value = selected;
    $('bookSelect').disabled = books.length === 0;
    renderChapterList();
  }
  function renderChapterList() {
    const book = $('bookSelect').value;
    const list = inBook(book);
    const positions = new Map(list.map((chapter, index) => [chapter.id, index]));
    const search = $('chapterSearch').value.trim().toLocaleLowerCase();
    const fragment = document.createDocumentFragment();
    const shown = list.filter(chapter => (chapter.name + ' ' + displayChapterTitle(chapter, true)).toLocaleLowerCase().includes(search));
    for (const chapter of shown) {
      if (chapterOrderEditing) {
        const position = positions.get(chapter.id);
        const row = document.createElement('div');
        row.className = 'chapter-order-row';
        const label = document.createElement('span');
        label.className = 'chapter-order-label';
        label.textContent = (position + 1) + '번째 · ' + displayChapterTitle(chapter, true);
        const edit = document.createElement('button');
        edit.type = 'button';
        edit.className = 'chapter-order-change';
        edit.textContent = '위치 이동';
        edit.disabled = busy || chapterOrderSaving;
        edit.setAttribute('aria-label', displayChapterTitle(chapter, true) + ' 순서 이동');
        edit.addEventListener('click', () => {
          chapterOrderMoveId = chapter.id;
          chapterOrderMessage = '';
          renderChapterList();
          $('chapterOrderPosition')?.focus({ preventScroll: true });
          $('chapterOrderPosition')?.select();
        });
        row.append(label, edit);
        if (chapterOrderMoveId === chapter.id) {
          const form = document.createElement('form');
          form.className = 'chapter-order-move';
          const targetLabel = document.createElement('label');
          targetLabel.htmlFor = 'chapterOrderPosition';
          targetLabel.textContent = '이동할 위치 (1~' + list.length + ')';
          const input = document.createElement('input');
          input.id = 'chapterOrderPosition';
          input.type = 'number';
          input.inputMode = 'numeric';
          input.min = '1';
          input.max = String(list.length);
          input.step = '1';
          input.value = String(position + 1);
          input.required = true;
          const apply = document.createElement('button');
          apply.type = 'submit';
          apply.textContent = '적용';
          apply.disabled = busy || chapterOrderSaving;
          form.append(targetLabel, input, apply);
          form.addEventListener('submit', event => {
            event.preventDefault();
            void moveChapterOrder(book, chapter.id, input.value);
          });
          row.appendChild(form);
        }
        fragment.appendChild(row);
        continue;
      }
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'chapter-row';
      if (current?.id === chapter.id) { button.classList.add('current'); button.setAttribute('aria-current', 'page'); }
      const name = document.createElement('span');
      name.textContent = displayChapterTitle(chapter, true);
      const progress = document.createElement('span');
      progress.textContent = Math.round(ratioOf(chapter.id) * 100) + '%';
      button.append(name, progress);
      button.addEventListener('click', () => {
        if (editingReader || busy || switching) return;
        closeDialog('libraryDialog');
        void openChapter(chapter.id);
      });
      fragment.appendChild(button);
    }
    if (shown.length === 0) {
      const note = document.createElement('p');
      note.className = 'small';
      note.textContent = '표시할 TXT가 없습니다.';
      fragment.appendChild(note);
    }
    const chapterListElement = $('chapterList');
    const previousScroll = chapterListElement.scrollTop;
    chapterListElement.replaceChildren(fragment);
    chapterListElement.scrollTop = previousScroll;
    $('chapterOrderToggle').disabled = busy || chapterOrderSaving || list.length < 2;
    $('chapterOrderToggle').textContent = chapterOrderEditing ? '편집 완료' : '순서 편집';
    $('chapterOrderReset').hidden = !chapterOrderEditing || !storedChapterOrder(book);
    $('chapterOrderReset').disabled = busy || chapterOrderSaving;
    $('chapterOrderMessage').textContent = chapterOrderMessage || (chapterOrderEditing ? '회차의 위치 이동을 눌러 원하는 순서를 지정하세요.' : '');
    $('librarySummary').textContent = '저장된 TXT ' + list.length + '개 · ' + formatBytes(list.reduce((sum, item) => sum + item.bytes, 0));
    $('deleteBookBtn').disabled = busy || list.length === 0;
    $('renameBookBtn').disabled = busy || list.length === 0;
    $('newTXTInBookBtn').disabled = busy || list.length === 0;
    $('addToBookBtn').hidden = !shelfActive;
  }

  function persistChapterOrder(book, ids = null) {
    if (!db || !inBook(book).length) return Promise.reject(new Error('회차를 다시 불러온 뒤 시도해 주세요.'));
    const currentIds = inBook(book).map(chapter => chapter.id);
    const expected = ids || currentIds;
    const currentSet = new Set(currentIds);
    if (!Array.isArray(expected) || expected.length !== currentIds.length ||
        new Set(expected).size !== expected.length || expected.some(id => !currentSet.has(id)))
      return Promise.reject(new Error('회차 목록이 변경되었습니다. 다시 시도해 주세요.'));
    const key = 'chapter-order:' + book;
    const record = ids ? { key, value: { ids: [...ids] }, updatedAt: Date.now() } : null;
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['chapters', 'state'], 'readwrite');
      let reason = null;
      const request = tx.objectStore('chapters').index('book').getAll(book);
      request.onsuccess = () => {
        const actual = request.result;
        const expectedIds = new Set(expected);
        if (actual.length !== expected.length || actual.some(chapter => !expectedIds.has(chapter.id))) {
          reason = new Error('다른 창에서 회차가 변경되었습니다. 보관함을 다시 열어 주세요.');
          tx.abort();
          return;
        }
        if (record) tx.objectStore('state').put(record);
        else tx.objectStore('state').delete(key);
      };
      tx.oncomplete = () => {
        if (record) memoryState.set(key, record);
        else memoryState.delete(key);
        resolve();
      };
      tx.onabort = () => reject(reason || tx.error || new Error('회차 순서를 저장하지 못했습니다.'));
      tx.onerror = () => {};
    });
  }

  async function moveChapterOrder(book, id, destination) {
    if (busy || chapterOrderSaving || !chapterOrderEditing || !db) return;
    const list = inBook(book);
    const oldIndex = list.findIndex(item => item.id === id);
    const target = Number(destination);
    if (oldIndex < 0 || !Number.isSafeInteger(target) || target < 1 || target > list.length) {
      chapterOrderMessage = '1부터 ' + list.length + '까지의 위치를 입력해 주세요.';
      $('chapterOrderMessage').textContent = chapterOrderMessage;
      return;
    }
    chapterOrderMoveId = null;
    if (oldIndex === target - 1) { renderChapterList(); return; }
    const ids = list.map(item => item.id);
    ids.splice(oldIndex, 1);
    ids.splice(target - 1, 0, id);
    chapterOrderSaving = true;
    chapterOrderMessage = '순서를 저장하는 중…';
    renderChapterList();
    try {
      await persistChapterOrder(book, ids);
      chapterOrderMessage = target + '번째로 이동했습니다.';
      renderHome();
      updateNavigation();
    } catch (error) { chapterOrderMessage = explainError(error); }
    finally { chapterOrderSaving = false; renderChapterList(); }
  }

  async function resetChapterOrder() {
    if (busy || chapterOrderSaving || !db) return;
    const book = $('bookSelect').value;
    if (!storedChapterOrder(book)) return;
    chapterOrderSaving = true;
    chapterOrderMessage = '회차 번호순으로 복원하는 중…';
    renderChapterList();
    try {
      await persistChapterOrder(book, null);
      chapterOrderMoveId = null;
      chapterOrderMessage = '회차 번호순으로 복원했습니다.';
      renderHome();
      updateNavigation();
    } catch (error) { chapterOrderMessage = explainError(error); }
    finally { chapterOrderSaving = false; renderChapterList(); }
  }

  function openChapterOrder(book) {
    if (!db || busy || editingReader || switching) return;
    showCoverPicker(book, 'chapters');
  }

  function openImport(book) {
    if (editingReader || !db || busy || switching || suppressPosition) return;
    if (!shelfActive) {
      showShelf();
      if (!shelfActive) return;
    }
    let selected = book;
    if (!selected && current) selected = current.book;
    if (!selected) selected = readState('importBook', '내 책');
    $('bookName').value = selected;
    $('importStatus').textContent = '';
    $('importDetails').hidden = true;
    $('importProgress').hidden = true;
    showDialog('importDialog');
  }


  function newTXTCurrentDraft() {
    return { book: $('newTXTBook').value, name: $('newTXTName').value, text: $('newTXTBody').value };
  }

  function newTXTHasUnsavedChanges() {
    if (!newTXTInitial) return false;
    const draft = newTXTCurrentDraft();
    return Object.keys(newTXTInitial).some(key => draft[key] !== newTXTInitial[key]);
  }

  function openNewTXT(bookName = null) {
    if (editingReader || busy || switching || suppressPosition || coverProcessing || !db) return;
    const fromImport = $('importDialog').open;
    const fromLibrary = $('libraryDialog').open;
    const suggestedBook = typeof bookName === 'string' ? bookName :
      fromImport ? $('bookName').value : fromLibrary ? $('bookSelect').value :
      current?.book || readState('importBook', '');
    const books = [...new Set(chapters.map(chapter => chapter.book))].sort(collator.compare);
    const choices = $('newTXTBookSuggestions');
    choices.replaceChildren();
    for (const book of books) {
      const item = document.createElement('option');
      item.value = book;
      choices.appendChild(item);
    }
    $('newTXTBook').value = suggestedBook || '';
    $('newTXTName').value = '';
    $('newTXTBody').value = '';
    $('newTXTError').textContent = '';
    newTXTInitial = newTXTCurrentDraft();
    newTXTOrigin = fromImport ? 'import' : fromLibrary ? 'library' : '';
    if (fromImport) closeDialog('importDialog');
    if (fromLibrary) closeDialog('libraryDialog');
    showDialog('newTXTDialog');
    (suggestedBook ? $('newTXTName') : $('newTXTBook')).focus({ preventScroll: true });
  }

  function cancelNewTXT() {
    if (busy) return;
    if (newTXTHasUnsavedChanges() && !confirm('작성 중인 새 TXT를 저장하지 않고 닫을까요?')) return;
    $('newTXTDialog').close();
  }

  async function createNewTXT() {
    if (busy || editingReader || switching || suppressPosition || !db || !$('newTXTDialog').open) return;
    const showError = message => { $('newTXTError').textContent = message; };
    const rawBook = $('newTXTBook').value.trim().normalize('NFC');
    const rawName = $('newTXTName').value.trim().normalize('NFC');
    if (!rawBook || [...rawBook].length > 100 || /[\u0000-\u001f\u007f]/.test(rawBook)) {
      showError('책 이름을 1~100자 이내로 입력해 주세요.');
      return;
    }
    const previousBook = [...new Set(chapters.map(chapter => chapter.book))]
      .find(book => book.normalize('NFC').toLocaleLowerCase('ko') === rawBook.toLocaleLowerCase('ko'));
    const book = previousBook || rawBook;
    const name = /\.txt$/i.test(rawName) ? rawName : rawName + '.txt';
    if (!rawName || [...name].length > 200 || new TextEncoder().encode(name).length > 240 ||
        /[\\/:*?"<>|\u0000-\u001f\u007f]/.test(name) || name.startsWith('.') ||
        /[. ]\.txt$/i.test(name) || name === '.' || name === '..') {
      showError('TXT 이름에 사용할 수 없는 문자나 길이가 있습니다. 다른 이름을 입력해 주세요.');
      return;
    }
    const id = chapterId(book, name);
    if (inBook(book).some(item => item.name.normalize('NFC').toLocaleLowerCase('ko') === name.toLocaleLowerCase('ko'))) {
      showError('이 책에 같은 이름의 TXT가 이미 있습니다. 기존 본문은 변경하지 않았습니다.');
      return;
    }
    const text = $('newTXTBody').value.replace(/\r\n?/g, '\n');
    if (text.includes('\u0000')) {
      showError('본문에 사용할 수 없는 문자(NUL)가 포함되어 있습니다.');
      return;
    }
    const bytes = new Blob([text]).size;
    if (bytes > MAX_FILE_BYTES) {
      showError('TXT 본문은 32 MB 이하로 작성해 주세요.');
      return;
    }
    showError('새 TXT를 기기에 저장하는 중…');
    setBusy(true);
    let saved = false;
    try {
      // add/add in one transaction: a simultaneous tab cannot overwrite
      // an existing chapter or its user-edited text.
      await saveChapter({ id, book, name, bytes, encoding: 'utf-8', addedAt: Date.now() }, text);
      saved = true;
      await refreshChapters();
      writeState('importBook', book);
      newTXTInitial = null;
      newTXTOrigin = '';
      closeDialog('newTXTDialog');
      renderBooks(book);
      setBusy(false);
      queueNASMissingUpload(book, true);
      showToast('새 TXT를 저장했습니다. 직접 작성한 본문은 기기에 보관됩니다.');
      await openChapter(id);
    } catch (error) {
      showError(saved
        ? 'TXT는 저장됐지만 목록 갱신에 실패했습니다. 앱을 다시 열어 확인해 주세요. 저장 버튼을 반복해서 누르지 마세요.'
        : error?.name === 'ConstraintError'
          ? '다른 창에 같은 이름의 TXT가 있습니다. 기존 파일은 덮어쓰지 않았습니다.'
          : explainError(error));
    } finally {
      setBusy(false);
    }
  }

  async function decodeFile(file, requested) {
    if (file.size > MAX_FILE_BYTES) throw new Error('파일 하나는 32 MB까지 지원합니다. 큰 파일은 나누어 가져와 주세요.');
    const bytes = new Uint8Array(await file.arrayBuffer());
    let encoding = requested;
    let text;
    if (encoding === 'auto') {
      if (bytes[0] === 0xff && bytes[1] === 0xfe) encoding = 'utf-16le';
      else if (bytes[0] === 0xfe && bytes[1] === 0xff) encoding = 'utf-16be';
      else {
        try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); encoding = 'utf-8'; }
        catch { encoding = 'euc-kr'; }
      }
    }
    if (text === undefined) text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
    text = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    if (text.includes('\u0000')) throw new Error('텍스트 인코딩을 확인해 주세요. UTF-16 파일이라면 인코딩을 직접 선택하세요.');
    return { text, encoding };
  }

  async function importFiles(files, options = {}) {
    if (editingReader || busy || !db || files.length === 0) return { added: 0, skipped: 0, failed: files.length, details: ['서재에 추가할 수 없습니다.'] };
    const book = ((options.bookName ?? $('bookName').value).trim() || '내 책').normalize('NFC').slice(0, 100);
    const encoding = options.encoding ?? $('encoding').value;
    const known = new Set(chapters.map(chapter => chapter.id));
    let added = 0, skipped = 0, failed = 0;
    const details = [];
    setBusy(true);
    $('importProgress').hidden = false;
    $('importProgress').max = files.length;
    $('importProgress').value = 0;
    try {
      for (let index = 0; index < files.length; index++) {
        const file = files[index];
        $('importStatus').textContent = (index + 1) + ' / ' + files.length + ' · ' + file.name;
        try {
          if (!/\.txt$/i.test(file.name)) { skipped++; details.push(file.name + ': TXT가 아니어서 제외'); }
          else {
            const id = chapterId(book, file.name);
            if (known.has(id)) { skipped++; details.push(file.name + ': 같은 책에 같은 파일명이 있어 건너뜀'); }
            else {
              const decoded = await decodeFile(file, encoding);
              const alias = options.nasAlias ? await nasAlias(book, file, decoded) : null;
              if (alias) { skipped++; details.push(file.name + ': 파일명만 다른 같은 회차가 있어 건너뜀'); }
              else {
                await saveChapter({ id, book, name: file.name, bytes: file.size, encoding: decoded.encoding, addedAt: Date.now() }, decoded.text);
                known.add(id);
                added++;
              }
            }
          }
        } catch (error) {
          failed++;
          details.push(file.name + ': ' + explainError(error));
          if (error?.name === 'QuotaExceededError') {
            details.push('저장 공간 부족으로 남은 파일 처리를 중단했습니다. 완료된 파일은 유지됩니다.');
            break;
          }
        }
        $('importProgress').value = index + 1;
        if (index % 10 === 0) await new Promise(resolve => setTimeout(resolve, 0));
      }
      writeState('importBook', book);
      await refreshChapters();
      $('importStatus').textContent = added + '개 저장 완료 · ' + skipped + '개 건너뜀 · ' + failed + '개 실패';
      $('importDetails').textContent = details.slice(0, 50).join('\n');
      $('importDetails').hidden = details.length === 0;
    } catch (error) { $('importStatus').textContent = explainError(error); }
    finally { setBusy(false); $('fileInput').value = ''; }
    const list = inBook(book);
    if (readingActive && list.length && current?.book !== book) {
      let id = readState('lastBook:' + book, list[0].id);
      if (!list.some(item => item.id === id)) id = list[0].id;
      await openChapter(id);
    }
    renderBooks(book);
    if (added) queueNASMissingUpload(book, true);
    return { added, skipped, failed, details };
  }

  async function importDownloaded(files, bookName, source = null) {
    if (editingReader || !db || busy || switching || suppressPosition) throw new Error('서재에 추가할 수 없습니다. 잠시 후 다시 시도해 주세요.');
    if (!Array.isArray(files) || !files.length || typeof bookName !== 'string') throw new Error('TXT 파일과 책 이름을 확인해 주세요.');
    if (files.some(file => !(file instanceof File) || !/\.txt$/i.test(file.name) || file.size > MAX_FILE_BYTES)) throw new Error('32 MB 이하의 TXT 파일만 추가할 수 있습니다.');
    const result = await importFiles(files, { bookName, encoding: 'auto', nasAlias: true });
    if (source && (result.added || result.skipped)) {
      const book = (bookName.trim() || '내 책').normalize('NFC').slice(0, 100);
      try {
        if (await bindNASOrigin(book, source, true)) {
          try { await applySharedNASCover(book, source); }
          catch { result.coverWarning = 'TXT는 저장했습니다. 작품 표지는 다시 가져올 때 적용합니다.'; }
        }
      }
      catch { showToast('TXT는 저장했습니다. NAS 원본 폴더는 다시 연결할 때 저장합니다.'); }
    }
    return result;
  }


  // Changing a book's name changes each chapter's primary key. Move every
  // chapter, its edited text, reading position and bookmark in ONE transaction.
  // Existing TXT/COMIX schemas are kept; no migration or NAS call is needed.
  function renameStoredBook(oldName, newName, originalChapters) {
    const idMap = new Map(originalChapters.map(chapter => [chapter.id, chapterId(newName, chapter.name)]));
    const byOldId = new Map(originalChapters.map(chapter => [chapter.id, chapter]));
    const bookKeys = ['cover:', 'episode-titles:', 'nas-origin:', 'lastBook:', 'chapter-order:'];
    const oldStateKeys = [
      ...originalChapters.flatMap(chapter => ['position:' + chapter.id, 'bookmark:' + chapter.id]),
      ...bookKeys.map(prefix => prefix + oldName)
    ];
    const snapshots = new Map();
    for (const key of [...oldStateKeys, 'last', 'importBook']) {
      readState(key, null);
      if (memoryState.has(key)) snapshots.set(key, memoryState.get(key));
    }
    const updated = new Map();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['chapters', 'texts', 'state'], 'readwrite');
      const chapterStore = tx.objectStore('chapters');
      const textStore = tx.objectStore('texts');
      const stateStore = tx.objectStore('state');
      let reason = null;
      const stop = message => {
        if (reason) return;
        reason = new Error(message);
        tx.abort();
      };
      const freshest = (key, stored) => {
        const cached = snapshots.get(key);
        return cached && (!stored || (cached.updatedAt || 0) > (stored.updatedAt || 0)) ? cached : stored;
      };
      const moveState = (oldKey, newKey, mapValue = value => value) => {
        const req = stateStore.get(oldKey);
        req.onsuccess = () => {
          const record = freshest(oldKey, req.result);
          const converted = record ? mapValue(record.value) : undefined;
          if (record && converted !== undefined) {
            const moved = { ...record, key: newKey, value: converted,
              updatedAt: Math.max(Date.now(), (record.updatedAt || 0) + 1) };
            stateStore.put(moved);
            updated.set(newKey, moved);
          } else if (oldKey !== newKey) {
            // A book with this name does not exist, so stale destination state
            // from a previously deleted book must not be resurrected.
            stateStore.delete(newKey);
          }
          if (oldKey !== newKey) stateStore.delete(oldKey);
        };
      };
      tx.oncomplete = () => resolve({ idMap, oldStateKeys, updated });
      tx.onabort = () => reject(reason || tx.error || new Error('책 이름을 저장하지 못했습니다. 이전 이름과 데이터는 유지됩니다.'));
      tx.onerror = () => {};
      const listing = chapterStore.index('book').getAll(oldName);
      listing.onsuccess = () => {
        const records = listing.result;
        if (!Array.isArray(records) || records.length !== originalChapters.length ||
            records.some(record => !byOldId.has(record.id) || record.name !== byOldId.get(record.id).name)) {
          stop('다른 창에서 책 내용이 변경되었습니다. 보관함을 다시 열고 시도해 주세요.');
          return;
        }
        const target = chapterStore.index('book').getAll(newName);
        target.onsuccess = () => {
          if (target.result.length) {
            stop('변경할 이름으로 저장된 다른 책이 있습니다.');
            return;
          }
          for (const chapter of records) {
            const newId = idMap.get(chapter.id);
            if (!newId) { stop('회차 저장 정보를 확인하지 못했습니다.'); return; }
            const request = textStore.get(chapter.id);
            request.onsuccess = () => {
              if (typeof request.result?.text !== 'string') {
                stop('저장된 본문이 누락되어 책 이름을 변경하지 않았습니다.');
                return;
              }
              textStore.put({ ...request.result, id: newId });
              textStore.delete(chapter.id);
              chapterStore.put({ ...chapter, id: newId, book: newName });
              chapterStore.delete(chapter.id);
            };
            for (const prefix of ['position:', 'bookmark:'])
              moveState(prefix + chapter.id, prefix + newId);
          }
          for (const prefix of ['cover:', 'episode-titles:', 'nas-origin:'])
            moveState(prefix + oldName, prefix + newName);
          moveState('chapter-order:' + oldName, 'chapter-order:' + newName,
            value => Array.isArray(value?.ids) ? { ids: value.ids.map(id => idMap.get(id)).filter(Boolean) } : undefined);
          moveState('lastBook:' + oldName, 'lastBook:' + newName,
            id => idMap.get(id));
          moveState('last', 'last', id => idMap.get(id));
          moveState('importBook', 'importBook', book => book === oldName ? newName : undefined);
        };
      };
    });
  }

  function openRenameBook(bookName = null) {
    if (editingReader || busy || switching || !db) return;
    const name = typeof bookName === 'string' ? bookName : $('bookSelect').value;
    if (!inBook(name).length) return;
    renameBookSource = name;
    renameBookReturnToLibrary = $('libraryDialog').open;
    $('renameBookOriginal').textContent = '현재 이름: ' + name;
    $('renameBookInput').value = name;
    $('renameBookError').textContent = '';
    if (renameBookReturnToLibrary) closeDialog('libraryDialog');
    showDialog('renameBookDialog');
    $('renameBookInput').focus({ preventScroll: true });
    $('renameBookInput').select();
  }

  async function renameBook() {
    const oldName = renameBookSource;
    if (!oldName || !db || busy || switching || editingReader) return;
    const newName = $('renameBookInput').value.trim().normalize('NFC');
    const error = message => { $('renameBookError').textContent = message; };
    if (!newName || newName.length > 100 || /[\u0000-\u001f\u007f]/.test(newName)) {
      error('책 이름은 1~100자 이내로 입력해 주세요.');
      return;
    }
    if (newName === oldName) { $('renameBookDialog').close(); return; }
    if (chapters.some(chapter => chapter.book !== oldName &&
        chapter.book.normalize('NFC').toLocaleLowerCase('ko') === newName.toLocaleLowerCase('ko'))) {
      error('같은 이름의 책이 이미 있습니다. 다른 이름을 입력해 주세요.');
      return;
    }
    const originalChapters = inBook(oldName);
    if (!originalChapters.length) { error('해당 책을 찾지 못했습니다.'); return; }
    const destinationIds = new Set(originalChapters.map(chapter => chapterId(newName, chapter.name)));
    if (destinationIds.size !== originalChapters.length) {
      error('이름을 변경하면 회차 파일명이 중복됩니다. 변경을 중단했습니다.');
      return;
    }
    savePosition();
    setBusy(true);
    error('TXT와 읽기 기록을 유지하면서 이름을 변경하는 중…');
    try {
      const { idMap, oldStateKeys, updated } = await renameStoredBook(oldName, newName, originalChapters);
      // The DB commit is complete. Update the synchronous localStorage mirror
      // only now, so an aborted rename cannot disturb reading progress.
      for (const key of oldStateKeys) {
        memoryState.delete(key);
        try { localStorage.removeItem(PREFIX + key); } catch {}
      }
      for (const [key, record] of updated) {
        memoryState.set(key, record);
        if (/^(?:position:|bookmark:|lastBook:)/.test(key) || key === 'last' || key === 'importBook') {
          try { localStorage.setItem(PREFIX + key, JSON.stringify(record)); } catch {}
        }
      }
      if (current?.book === oldName) {
        const nextId = idMap.get(current.id);
        current = { ...current, book: newName, id: nextId };
        if (readingActive) {
          $('reader').dataset.chapterId = nextId;
          $('subtitle').textContent = newName;
          renderReaderUI();
          updateProgress();
        }
      }
      if (detailBookName === oldName) detailBookName = newName;
      if (coverBookName === oldName) coverBookName = newName;
      if (coverURLs.has(oldName)) {
        const old = coverURLs.get(oldName);
        coverURLs.delete(oldName);
        requestAnimationFrame(() => URL.revokeObjectURL(old.url));
      }
      episodeTitleGeneration.set(oldName, (episodeTitleGeneration.get(oldName) || 0) + 1);
      episodeTitleJobs.delete(oldName);
      episodeTitleStatus.delete(oldName);
      episodeTitleRetryAfter.delete(oldName);
      pendingNASNames.delete(oldName);
      nasNameRetryAfter.delete(oldName);
      pendingNASUploads.delete(oldName);
      nasUploadCheckedAt.delete(oldName);
      nasUploadFailureNotified.delete(oldName);
      sharedCoverOrigins.delete(oldName);
      sharedCoverCheckedAt.delete(oldName);
      try {
        const id = sessionStorage.getItem(PREFIX + 'returnToReader');
        if (idMap.has(id)) sessionStorage.setItem(PREFIX + 'returnToReader', idMap.get(id));
      } catch {}
      await refreshChapters();
      const returnToLibrary = renameBookReturnToLibrary;
      renameBookSource = null;
      renameBookReturnToLibrary = false;
      closeDialog('renameBookDialog');
      setBusy(false);
      renderBooks(newName);
      if (returnToLibrary) openLibrary(newName);
      showToast('책 이름을 변경했습니다. 본문과 읽기 기록은 그대로 유지됩니다.');
    } catch (exception) {
      error(explainError(exception));
    } finally {
      setBusy(false);
    }
  }

  async function deleteBook() {
    if (editingReader || busy || switching || !db) return;
    const book = $('bookSelect').value;
    const list = inBook(book);
    if (!list.length || !confirm('“' + book + '”의 TXT ' + list.length + '개를 앱 책장에서 삭제할까요?\n파일 앱에 있는 원본은 삭제하지 않습니다.')) return;
    savePosition();
    setBusy(true);
    episodeTitleGeneration.set(book, (episodeTitleGeneration.get(book) || 0) + 1);
    sharedCoverOrigins.delete(book);
    sharedCoverCheckedAt.delete(book);
    pendingNASNames.delete(book);
    nasNameRetryAfter.delete(book);
    pendingNASUploads.delete(book);
    nasUploadCheckedAt.delete(book);
    nasUploadFailureNotified.delete(book);
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction(['chapters', 'texts', 'state'], 'readwrite');
        for (const chapter of list) {
          tx.objectStore('chapters').delete(chapter.id);
          tx.objectStore('texts').delete(chapter.id);
          tx.objectStore('state').delete('position:' + chapter.id);
          tx.objectStore('state').delete('bookmark:' + chapter.id);
        }
        tx.objectStore('state').delete('cover:' + book);
        tx.objectStore('state').delete('episode-titles:' + book);
        tx.objectStore('state').delete('nas-origin:' + book);
        tx.objectStore('state').delete('chapter-order:' + book);
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error);
        tx.onerror = () => {};
      });
      for (const chapter of list) {
        memoryState.delete('position:' + chapter.id);
        memoryState.delete('bookmark:' + chapter.id);
        try { localStorage.removeItem(PREFIX + 'position:' + chapter.id); } catch {}
        try { localStorage.removeItem(PREFIX + 'bookmark:' + chapter.id); } catch {}
      }
      memoryState.delete('cover:' + book);
      memoryState.delete('episode-titles:' + book);
      memoryState.delete('nas-origin:' + book);
      memoryState.delete('chapter-order:' + book);
      pendingNASNames.delete(book);
      nasNameRetryAfter.delete(book);
      episodeTitleJobs.delete(book);
      episodeTitleStatus.delete(book);
      episodeTitleRetryAfter.delete(book);
      coverURL(book);
      if (current?.book === book) {
        readingActive = false;
        window.TextviewReaderUI?.hide();
        window.TextviewReaderLayout?.hide();
        current = null;
        clearTimeout(positionTimer);
        $('reader').textContent = '';
        $('reader').hidden = true;
        $('empty').hidden = false;
        $('title').textContent = '호율 시리즈';
        $('subtitle').textContent = '책장에서 다른 책을 선택하거나 TXT를 추가하세요.';
        document.title = '호율 시리즈';
        lastRatio = 0;
        writeState('last', null);
        window.scrollTo(0, 0);
      }
      await refreshChapters();
      updateProgress();
      showToast('선택한 책을 삭제했습니다.');
    } catch (error) { showToast(explainError(error)); }
    finally {
      setBusy(false); renderChapterList();
    if (!current && !shelfActive && !nasActive) showHome();
    }
  }

  async function makeBackup() {
    if (editingReader || busy || !db) return;
    savePosition();
    setBusy(true);
    $('backupStatus').textContent = '백업 파일 준비 중…';
    $('backupReady').hidden = true;
    try {
      const texts = await dbRequest('texts', 'getAll');
      const byId = new Map(texts.map(record => [record.id, record.text]));
      const items = chapters.map(meta => {
        const text = byId.get(meta.id);
        if (typeof text !== 'string') throw new Error('누락된 본문이 있어 백업을 중단했습니다: ' + meta.name);
        return { book: meta.book, name: meta.name, text, encoding: meta.encoding,
          ...(typeof meta.originalFileName === 'string' ? { originalFileName: meta.originalFileName } : {}),
          position: ratioOf(meta.id), coverProgress: readState('position:' + meta.id, null)?.coverProgress,
          bookmark: readState('bookmark:' + meta.id, null) };
      });
      const payload = { format: 'offline-txt-bookshelf', version: 1, exportedAt: new Date().toISOString(),
        settings, last: readState('last', null), chapters: items };
      const covers = [];
      for (const book of new Set(chapters.map(chapter => chapter.book))) {
        const cover = storedCover(book);
        if (cover) {
          const item = { book, image: cover.blob instanceof Blob ? await window.TextviewCoverImage.serialize(cover) : null };
          if (Object.hasOwn(cover, 'author') || Object.hasOwn(cover, 'sourceName')) Object.assign(item, coverCredits(cover));
          covers.push(item);
        }
      }
      if (covers.length) payload.covers = covers;
      const episodeTitles = [];
      for (const book of new Set(chapters.map(chapter => chapter.book))) {
        const value = memoryState.get('episode-titles:' + book)?.value;
        if (window.TextviewEpisodeTitleModel?.normalize(value)) episodeTitles.push({ book, ...value });
      }
      if (episodeTitles.length) payload.episodeTitles = episodeTitles;
      const chapterOrders = [];
      for (const book of new Set(chapters.map(chapter => chapter.book))) {
        if (storedChapterOrder(book)) chapterOrders.push({ book, ids: inBook(book).map(chapter => chapter.id) });
      }
      if (chapterOrders.length) payload.chapterOrders = chapterOrders;
      const filename = '호율-시리즈-책장-백업-' + new Date().toISOString().slice(0, 10) + '.json';
      backupFile = new File([JSON.stringify(payload)], filename, { type: 'application/json' });
      if (backupURL) URL.revokeObjectURL(backupURL);
      backupURL = URL.createObjectURL(backupFile);
      $('backupLink').href = backupURL;
      $('backupLink').download = filename;
      $('backupReady').hidden = false;
      $('shareBackupBtn').hidden = true;
      if (navigator.canShare && navigator.canShare({ files: [backupFile] })) $('shareBackupBtn').hidden = false;
      $('backupStatus').textContent = items.length + '개 TXT · ' + formatBytes(backupFile.size) + ' · 아래 버튼으로 파일 앱에 저장하세요.';
    } catch (error) { $('backupStatus').textContent = explainError(error); }
    finally { setBusy(false); }
  }

  async function restoreBackup(file) {
    if (editingReader || !file || busy || !db) return;
    if (file.size > 200 * 1024 * 1024) { $('backupStatus').textContent = '백업은 200 MB까지 불러올 수 있습니다.'; return; }
    setBusy(true);
    $('backupStatus').textContent = '백업 확인 중…';
    let added = 0, skipped = 0;
    try {
      const payload = JSON.parse(await file.text());
      if (payload?.format !== 'offline-txt-bookshelf' || payload.version !== 1 || !Array.isArray(payload.chapters) || payload.chapters.length > 20000) throw new Error('이 뷰어에서 만든 책장 백업 파일이 아닙니다.');
      // Validate the whole structure before writing; existing chapters are never overwritten.
      for (const item of payload.chapters) {
        if (!item || typeof item.book !== 'string' || !item.book.trim() || item.book.length > 100 ||
            typeof item.name !== 'string' || !item.name || item.name.length > 255 || typeof item.text !== 'string' || item.text.length > MAX_FILE_BYTES ||
            (item.originalFileName !== undefined &&
              (typeof item.originalFileName !== 'string' || item.originalFileName.length > 255 ||
                !/\.txt$/i.test(item.originalFileName) || /[\\/:*?"<>|\u0000-\u001f\u007f]/.test(item.originalFileName))))
          throw new Error('백업에 올바르지 않거나 너무 큰 TXT 항목이 있습니다.');
      }
      const validBooks = new Set([...chapters.map(chapter => chapter.book),
        ...payload.chapters.map(item => item.book.trim().normalize('NFC'))]);
      const restoredCovers = new Map();
      if (payload.covers !== undefined) {
        if (!Array.isArray(payload.covers) || payload.covers.length > validBooks.size) throw new Error('백업의 표지 목록이 올바르지 않습니다.');
        for (const item of payload.covers) {
          if (!item || typeof item.book !== 'string' || !item.book.trim() || item.book.length > 100) throw new Error('백업의 표지 작품명이 올바르지 않습니다.');
          const book = item.book.trim().normalize('NFC');
          if (!validBooks.has(book) || restoredCovers.has(book)) throw new Error('백업의 표지 작품명이 올바르지 않습니다.');
          for (const field of ['author', 'sourceName']) {
            if (item[field] !== undefined && (typeof item[field] !== 'string' || item[field].length > 300 || /[\u0000-\u001f\u007f]/.test(item[field]))) throw new Error('백업의 작품 정보가 올바르지 않습니다.');
          }
          const value = item.image === null && coverCredits(item).novelpiaId ? {} : await window.TextviewCoverImage.restore(item.image);
          if (item.author !== undefined || item.sourceName !== undefined) Object.assign(value, coverCredits(item));
          restoredCovers.set(book, value);
        }
      }
      const restoredOrders = new Map();
      if (payload.chapterOrders !== undefined) {
        if (!Array.isArray(payload.chapterOrders) || payload.chapterOrders.length > validBooks.size)
          throw new Error('백업의 회차 순서 목록이 올바르지 않습니다.');
        for (const entry of payload.chapterOrders) {
          if (typeof entry?.book !== 'string' || !entry.book.trim() || !Array.isArray(entry.ids) ||
              entry.ids.length < 1 || entry.ids.length > 20000) throw new Error('백업의 회차 순서가 올바르지 않습니다.');
          const book = entry.book.trim().normalize('NFC');
          if (!validBooks.has(book) || restoredOrders.has(book) || new Set(entry.ids).size !== entry.ids.length)
            throw new Error('백업의 회차 순서에 중복되거나 알 수 없는 작품이 있습니다.');
          for (const id of entry.ids) {
            if (typeof id !== 'string') throw new Error('백업의 회차 저장 ID가 올바르지 않습니다.');
            let parts;
            try { parts = JSON.parse(id); } catch { throw new Error('백업의 회차 저장 ID가 올바르지 않습니다.'); }
            if (!Array.isArray(parts) || parts.length !== 2 || parts[0] !== book ||
                typeof parts[1] !== 'string' || !parts[1] || id !== chapterId(book, parts[1]))
              throw new Error('백업의 회차 저장 ID가 올바르지 않습니다.');
          }
          restoredOrders.set(book, entry.ids);
        }
      }
      const restoredTitles = new Map();
      if (payload.episodeTitles !== undefined) {
        if (!Array.isArray(payload.episodeTitles) || payload.episodeTitles.length > validBooks.size) throw new Error('백업의 회차 제목 목록이 올바르지 않습니다.');
        for (const item of payload.episodeTitles) {
          if (!item || typeof item.book !== 'string' || !item.book.trim() || item.book.length > 100) throw new Error('백업의 회차 제목 작품명이 올바르지 않습니다.');
          const book = item.book.trim().normalize('NFC');
          const value = window.TextviewEpisodeTitleModel?.normalize(item);
          if (!value || !validBooks.has(book) || restoredTitles.has(book) || window.TextviewEpisodeTitleModel.titleKey(value.title) !== window.TextviewEpisodeTitleModel.titleKey(book)) throw new Error('백업의 회차 제목 정보가 올바르지 않습니다.');
          restoredTitles.set(book, value);
        }
      }
      const wasEmpty = chapters.length === 0;
      const previouslyPresentBooks = new Set(chapters.map(chapter => chapter.book));
      const availableBooks = new Set(chapters.map(chapter => chapter.book));
      const known = new Set(chapters.map(chapter => chapter.id));
      for (const item of payload.chapters) {
        const book = item.book.trim().normalize('NFC');
        const id = chapterId(book, item.name);
        if (known.has(id)) { skipped++; continue; }
        await saveChapter({ id, book, name: item.name, bytes: new Blob([item.text]).size, encoding: 'backup',
          ...(typeof item.originalFileName === 'string' ? { originalFileName: item.originalFileName } : {}),
          addedAt: Date.now() }, item.text);
        availableBooks.add(book);
        known.add(id);
        writeState('position:' + id, { ratio: clamp(item.position, 0, 1, 0), coverProgress: clamp(item.coverProgress, 0, 1, 0) });
        if (item.bookmark && typeof item.bookmark.ratio === 'number') {
          writeState('bookmark:' + id, { ratio: clamp(item.bookmark.ratio, 0, 1, 0) });
        }
        added++;
        if (added % 10 === 0) {
          $('backupStatus').textContent = added + '개 복원 중…';
          await new Promise(resolve => setTimeout(resolve, 0));
        }
      }
      for (const [book, value] of restoredCovers) {
        if (!availableBooks.has(book)) continue;
        const key = 'cover:' + book;
        const record = await dbRequest('state', 'get', key);
        if (record?.value?.blob instanceof Blob || record?.value?.novelpiaId) { memoryState.set(key, record); continue; }
        const restored = { key, value, updatedAt: Date.now() };
        await dbRequest('state', 'put', restored);
        memoryState.set(key, restored);
      }
      for (const [book, value] of restoredTitles) {
        if (!availableBooks.has(book)) continue;
        const key = 'episode-titles:' + book;
        const existing = await dbRequest('state', 'get', key);
        if (window.TextviewEpisodeTitleModel.normalize(existing?.value)) { memoryState.set(key, existing); continue; }
        const record = { key, value, updatedAt: Date.now() };
        await dbRequest('state', 'put', record);
        memoryState.set(key, record);
      }
      for (const [book, ids] of restoredOrders) {
        // Do not replace an existing user's ordering when importing backup
        // chapters into a book already present on this device.
        if (!availableBooks.has(book) || previouslyPresentBooks.has(book)) continue;
        const applicable = ids.filter(id => known.has(id));
        if (!applicable.length) continue;
        const record = { key: 'chapter-order:' + book, value: { ids: applicable }, updatedAt: Date.now() };
        await dbRequest('state', 'put', record);
        memoryState.set(record.key, record);
      }
      if (wasEmpty) {
        settings = normalizeSettings(payload.settings);
        applySettings();
        writeState('settings', settings);
        if (typeof payload.last === 'string' && known.has(payload.last)) writeState('last', payload.last);
      }
      $('backupStatus').textContent = added + '개 복원 완료 · 같은 파일명 ' + skipped + '개 건너뜀';
    } catch (error) { $('backupStatus').textContent = added + '개 복원됨. ' + explainError(error); }
    finally {
      try { await refreshChapters(); } catch (error) { showToast(explainError(error)); }
      setBusy(false);
      $('backupInput').value = '';
    }
    if (readingActive && !current && chapters.length) {
      let id = readState('last', chapters[0].id);
      if (!chapters.some(chapter => chapter.id === id)) id = chapters[0].id;
      await openChapter(id);
    }
  }

  function renderOfflineStatus(message) {
    const button = $('offlineStatus');
    button.classList.toggle('ready', offlineReady && !!db);
    button.classList.toggle('error', !offlineReady);
    if (message) { button.textContent = message; return; }
    if (offlineReady && db) {
      let text = '앱 저장 완료 · TXT ' + chapters.length + '개 기기 보관';
      if (!navigator.onLine) text += ' · 오프라인';
      button.textContent = text;
    } else if (!db) button.textContent = '기기 책장 준비 상태를 확인해 주세요';
    else button.textContent = '앱 오프라인 저장 미완료 · 설치·저장에서 확인';
  }

  function askWorker(worker, repair) {
    return new Promise((resolve, reject) => {
      const channel = new MessageChannel();
      const timer = setTimeout(() => { channel.port1.close(); reject(new Error('앱 저장 상태 응답이 없습니다. 인터넷 연결 후 다시 열어 주세요.')); }, 10000);
      channel.port1.onmessage = event => {
        clearTimeout(timer);
        channel.port1.close();
        resolve(event.data);
      };
      worker.postMessage({ type: 'CHECK_OFFLINE', repair }, [channel.port2]);
    });
  }

  async function checkOffline(repair = false) {
    try {
      if (!window.isSecureContext || !['https:', 'http:'].includes(location.protocol) || !('serviceWorker' in navigator)) {
        throw new Error('오프라인 설치에는 HTTPS 주소가 필요합니다. 파일 앱의 HTML 미리보기나 일반 HTTP 내부 IP로는 설치할 수 없습니다.');
      }
      const worker = navigator.serviceWorker.controller || registration?.active;
      if (!worker) throw new Error('앱을 기기에 저장하는 중입니다. 연결 상태를 확인한 뒤 다시 확인해 주세요.');
      const result = await askWorker(worker, repair);
      if (!result.ready) throw new Error('필수 앱 파일 저장 미완료: ' + (result.missing || []).join(', ') + '. 인터넷 연결 상태에서 다시 확인하세요.');
      if (!navigator.serviceWorker.controller) throw new Error('앱 파일은 저장되었습니다. 인터넷이 연결된 상태에서 앱을 한 번 닫았다가 다시 열어 주세요.');
      if (!db) throw new Error('앱 파일은 저장되었지만 기기 책장을 사용할 수 없습니다. Safari 일반 모드에서 다시 열어 주세요.');
      await dbRequest('chapters', 'count');
      offlineReady = true;
      $('cacheDetails').textContent = '앱 파일 저장 완료 · 기기 책장 접근 정상 · 버전 ' + result.version + '. 가져온 TXT는 인터넷 없이 열 수 있습니다.';
    } catch (error) {
      offlineReady = false;
      $('cacheDetails').textContent = explainError(error);
    }
    renderOfflineStatus();
  }

  async function setupOffline() {
    if (!window.isSecureContext || !['https:', 'http:'].includes(location.protocol) || !('serviceWorker' in navigator)) {
      await checkOffline();
      showNotice($('cacheDetails').textContent);
      return;
    }
    navigator.serviceWorker.addEventListener('controllerchange', () => { void checkOffline(); });
    try {
      registration = await navigator.serviceWorker.register('./sw.js', { scope: './', updateViaCache: 'none' });
      navigator.serviceWorker.ready.then(() => checkOffline()).catch(() => {});
      if (navigator.serviceWorker.controller) await checkOffline();
      else renderOfflineStatus('앱을 기기에 저장하는 중…');
      if (registration.installing) {
        const installing = registration.installing;
        installing.addEventListener('statechange', () => {
          if (installing.state === 'redundant' && !navigator.serviceWorker.controller) {
            $('cacheDetails').textContent = '필수 앱 파일 설치에 실패했습니다. HTTPS 주소와 파일 업로드 상태를 확인하고 다시 실행하세요.';
            renderOfflineStatus('앱 설치 미완료 · 설치·저장에서 확인');
          }
        });
      }
      if (registration.waiting) $('cacheDetails').textContent += ' 새 버전은 이 앱의 모든 창을 닫고 다시 열면 적용됩니다.';
    } catch (error) {
      if (navigator.serviceWorker.controller) await checkOffline();
      else {
        $('cacheDetails').textContent = '앱 설치 실패: ' + explainError(error);
        renderOfflineStatus('앱 저장 실패 · 설치·저장에서 확인');
      }
    }
  }

  async function openHelp() {
    if (editingReader || busy || switching || !db) return;
    if (!readingActive) {
      const id = current?.id || readState('last', null) || chapters[0]?.id;
      if (!id) { showToast('작품을 선택한 뒤 읽기 설정을 열어 주세요.'); return; }
      await openChapter(id);
    }
    if (readingActive) window.TextviewReaderUI?.openSettings();
  }

  function toggleBookmark() {
    if (editingReader || !readingActive || !current || busy || switching) return;
    const key = 'bookmark:' + current.id;
    const marked = readState(key, null);
    writeState(key, marked ? null : { ratio: getRatio() });
    renderReaderUI();
  }

  // Event bindings: file pickers and sharing are opened directly by user gestures.
  $('openBtn').addEventListener('click', () => openImport());
  $('emptyImportBtn').addEventListener('click', () => openImport());
  $('pickFilesBtn').addEventListener('click', () => { $('fileInput').value = ''; $('fileInput').click(); });
  $('newTXTFromImportBtn').addEventListener('click', () => openNewTXT());
  $('newTXTInBookBtn').addEventListener('click', () => openNewTXT());
  $('newTXTForm').addEventListener('submit', event => { event.preventDefault(); void createNewTXT(); });
  $('newTXTCancel').addEventListener('click', cancelNewTXT);
  $('newTXTCloseTop').addEventListener('click', cancelNewTXT);
  $('newTXTDialog').addEventListener('cancel', event => {
    if (busy || (newTXTHasUnsavedChanges() && !confirm('작성 중인 새 TXT를 저장하지 않고 닫을까요?'))) event.preventDefault();
  });
  $('newTXTDialog').addEventListener('close', () => {
    const origin = newTXTOrigin;
    newTXTOrigin = '';
    newTXTInitial = null;
    if (origin === 'import' && !busy) showDialog('importDialog');
    else if (origin === 'library' && !busy) showDialog('libraryDialog');
  });
  $('fileInput').addEventListener('change', () => { void importFiles(Array.from($('fileInput').files || [])); });
  $('prevBtn').addEventListener('click', () => { void goChapter(-1); });
  $('nextBtn').addEventListener('click', () => { void goChapter(1); });
  $('homeBtn').addEventListener('click', showHome);
  $('chaptersBtn').addEventListener('click', () => openLibrary());
  if (window.TextviewHome) window.TextviewHome.actions = {
    openChapter: id => { void openChapter(id); }, openNAS: showNAS,
    openBook: showBookDetail, openLibrary: showShelf,
    openImport: () => openImport(), openHelp, showHome, openComix, notify: showToast
  };
  if (window.HoyulComix) window.HoyulComix.actions = { openNovel: () => { window.HoyulComix.hide(); showHome(); }, notify: showToast };
  if (window.TextviewShelf) window.TextviewShelf.actions = {
    openBook: showCoverPicker, manageBook: book => showCoverPicker(book, 'chapters'),
    renameBook: openRenameBook, newTXT: openNewTXT,
    openImport: () => openImport(), openHelp,
    showHome, notify: showToast
  };
  if (window.TextviewNAS) window.TextviewNAS.actions = { showHome, showShelf, importDownloaded, nasIdle, nasConnected, nasFolderLoaded, notify: showToast };
  if (window.TextviewBookDetail) window.TextviewBookDetail.actions = {
    back: backFromBookDetail, openChapter, notify: showToast, refreshTitles: book => updateEpisodeTitles(book, true),
    reorderChapters: openChapterOrder
  };
  if (window.TextviewCoverPicker) window.TextviewCoverPicker.actions = {
    back: backFromCoverManager, selectFile: selectCoverFile, useDefault: useDefaultCover,
    save: saveCover, openBook: readFromCoverManager, search: searchCovers,
    chooseResult: selectSearchCover, linkNovel,
    renameChapterFile: (book, id, name) => renameManagedChapterFile(book, id, name),
    deleteChapter: (book, id) => deleteManagedChapter(book, id),
    saveOrder: (book, ids) => saveManagedChapterOrder(book, ids),
    resetOrder: book => saveManagedChapterOrder(book, null),
    newTXT: book => navigateCoverManager('new', book),
    importTXT: book => navigateCoverManager('import', book),
    renameBook: book => navigateCoverManager('rename', book),
    manageFiles: book => navigateCoverManager('files', book)
  };
  if (window.TextviewReaderUI) window.TextviewReaderUI.actions = {
    back: backFromReader, toggleBookmark, openContents: () => openLibrary(current?.book),
    edit: () => $('editBtn').click(),
    changeSettings: patch => changeSettings(() => {
      settings = normalizeSettings({ ...settings, ...patch });
    }),
    page: delta => {
      if (!editingReader && readingActive && !busy && !switching && !suppressPosition) window.TextviewReaderLayout?.page(delta);
    },
    seek: seekReader,
    layoutWillChange: readerLayoutWillChange, layoutChanged: readerLayoutChanged,
    notify: showToast
  };
  $('bookSelect').addEventListener('change', () => {
    chapterOrderMoveId = null;
    chapterOrderMessage = '';
    renderChapterList();
  });
  $('chapterOrderToggle').addEventListener('click', () => {
    if (busy || chapterOrderSaving) return;
    chapterOrderEditing = !chapterOrderEditing;
    chapterOrderMoveId = null;
    chapterOrderMessage = '';
    renderChapterList();
  });
  $('chapterOrderReset').addEventListener('click', () => { void resetChapterOrder(); });
  $('libraryDialog').addEventListener('close', () => {
    chapterOrderEditing = false;
    chapterOrderMoveId = null;
    chapterOrderMessage = '';
  });
  $('chapterSearch').addEventListener('input', renderChapterList);
  $('addToBookBtn').addEventListener('click', () => {
    const book = $('bookSelect').value;
    closeDialog('libraryDialog');
    openImport(book);
  });
  $('renameBookBtn').addEventListener('click', () => openRenameBook());
  $('renameBookForm').addEventListener('submit', event => { event.preventDefault(); void renameBook(); });
  $('renameBookCancel').addEventListener('click', () => { $('renameBookDialog').close(); });
  $('renameBookDialog').addEventListener('close', () => {
    const original = renameBookSource;
    const returnToLibrary = renameBookReturnToLibrary;
    renameBookSource = null;
    renameBookReturnToLibrary = false;
    if (returnToLibrary && original && !busy && db && !editingReader) openLibrary(original);
  });
  $('deleteBookBtn').addEventListener('click', () => { void deleteBook(); });
  $('fontDownBtn').addEventListener('click', () => { void changeSettings(() => { settings.fontSize = Math.max(14, settings.fontSize - 1); }); });
  $('fontUpBtn').addEventListener('click', () => { void changeSettings(() => { settings.fontSize = Math.min(34, settings.fontSize + 1); }); });
  $('lineBtn').addEventListener('click', () => { void changeSettings(() => { settings.lineHeight = nextSetting([1.6, 1.8, 1.9, 2.0, 2.2], settings.lineHeight); }); });
  $('paddingBtn').addEventListener('click', () => { void changeSettings(() => { settings.padding = nextSetting([14, 18, 22, 28, 34], settings.padding); }); });
  $('themeBtn').addEventListener('click', () => { void changeSettings(() => { settings.dark = !settings.dark; }); });
  $('topBtn').addEventListener('click', () => seekReader(0, true));
  $('helpBtn').addEventListener('click', openHelp);
  $('offlineStatus').addEventListener('click', openHelp);
  $('checkOfflineBtn').addEventListener('click', async () => {
    $('checkOfflineBtn').disabled = true;
    $('cacheDetails').textContent = '필수 앱 파일 확인 중…';
    await checkOffline(navigator.onLine);
    $('checkOfflineBtn').disabled = false;
  });
  $('exportBtn').addEventListener('click', () => { void makeBackup(); });
  $('restoreBtn').addEventListener('click', () => { $('backupInput').value = ''; $('backupInput').click(); });
  $('backupInput').addEventListener('change', () => { void restoreBackup($('backupInput').files?.[0]); });
  $('shareBackupBtn').addEventListener('click', async () => {
    if (!backupFile) return;
    try { await navigator.share({ files: [backupFile], title: '호율 시리즈 책장 백업' }); }
    catch (error) { if (error.name !== 'AbortError') $('backupStatus').textContent = explainError(error); }
  });
  document.querySelectorAll('dialog').forEach(dialog => {
    dialog.querySelector('[data-close]')?.addEventListener('click', () => dialog.close());
    dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  });
  window.addEventListener('scroll', readerMoved, { passive: true });
  window.TextviewReaderLayout?.onChange(readerMoved);
  window.addEventListener('pagehide', savePosition);
  window.addEventListener('pageshow', () => { void refreshCurrentText(); });
  document.addEventListener('textview:editorclosed', () => { void refreshCurrentText(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { savePosition(); clearTimeout(sharedCoverTimer); sharedCoverTimer = 0; }
    else { nasIdle(); void refreshCurrentText(); }
  });
  window.addEventListener('resize', () => {
    // Ignore Safari address-bar height changes; restore only after a width change.
    if (Math.abs(innerWidth - lastWidth) < 2) return;
    lastWidth = innerWidth;
    if (readingActive && current && !switching) void changeSettings(() => {});
  });
  window.addEventListener('online', () => { void checkOffline(); renderHome(); nasConnected(); if (detailActive && detailBookName) void updateEpisodeTitles(detailBookName); else if (readingActive && current) void updateEpisodeTitles(current.book); });
  window.addEventListener('offline', () => { clearTimeout(sharedCoverTimer); sharedCoverTimer = 0; renderOfflineStatus(); renderBookDetail(); });
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';

  async function start() {
    settings = normalizeSettings(readState('settings', DEFAULTS));
    applySettings();
    showHome();
    try {
      db = await openDatabase();
      db.onversionchange = () => {
        db.close(); db = null;
        homeError = '앱이 업데이트되었습니다. 앱을 닫았다가 다시 열어 주세요.';
        setBusy(false); showNotice(homeError);
      };
      const storedState = await dbRequest('state', 'getAll');
      for (const record of storedState) memoryState.set(record.key, record);
      settings = normalizeSettings(readState('settings', DEFAULTS));
      applySettings();
      await refreshChapters();
      setBusy(false);
      let last = readState('last', null);
      if (!chapters.some(chapter => chapter.id === last) && chapters.length) last = [...chapters].sort(compareFiles)[0].id;
      current = chapters.find(chapter => chapter.id === last) || null;
      // Editing reloads the page. Consume its one-shot marker to keep that flow.
      let returnToReader = null;
      try {
        returnToReader = sessionStorage.getItem(PREFIX + 'returnToReader');
        sessionStorage.removeItem(PREFIX + 'returnToReader');
      } catch { /* Normal launches still show Home when sessionStorage is blocked. */ }
      if (returnToReader && chapters.some(chapter => chapter.id === returnToReader)) await openChapter(returnToReader);
      else if (new URL(location.href).searchParams.get('mode') === 'comix') openComix();
      else showHome();
    } catch (error) {
      db = null;
      homeError = '기기 책장을 열지 못했습니다. ' + explainError(error);
      setBusy(false);
      showNotice(homeError);
    }
    await setupOffline();
  }
  void start();
})();
