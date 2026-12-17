/* NAS connection state stays in memory. app.js owns the offline library. */
(() => {
  'use strict';

  const DEFAULT_ENDPOINT = 'https://chhc007.synology.me:9444/textview-nas/api.php';
  const MAX_FILE_BYTES = 32 * 1024 * 1024;
  const PAGE_LIMIT = 100;
  const NAME_SYNC_MAX_ENTRIES = 10000;
  const SHARED_COVER_SCOPES = ['/Books/Novel/Completed', '/Books/Novel/Ongoing'];
  const SHARED_COVER_SCOPE_LIMIT = 1000;
  const paths = {
    back: '<path d="m15 5-7 7 7 7"/>',
    next: '<path d="m9 5 7 7-7 7"/>',
    down: '<path d="m6 9 6 6 6-6"/>',
    folder: '<path fill="#9277bf" stroke="none" d="M1 5a2 2 0 0 1 2-2h5.5l2.8 2.5H21a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2Z"/><path stroke="#efe9ff" stroke-width="1.3" d="M3 8h18"/><rect x="1" y="8.3" width="22" height="12.7" rx="2.2" fill="#c5acee" stroke="none"/>',
    file: '<path d="M5 1.5h9l6 6V21q0 1.5-1.5 1.5h-13Q4 22.5 4 21V3q0-1.5 1-1.5Z" stroke="none" fill="#d3d6e5"/><path d="M14 1.5v4.8q0 1.2 1.2 1.2H20Z" fill="#9095ac" stroke="none"/><path d="M7.5 11h9m-9 3h9m-9 3h5.5" stroke="#71758b" stroke-width="1.25"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4.5 21a7.5 6 0 0 1 15 0"/>',
    lock: '<rect x="4.5" y="10" width="15" height="11" rx="2.5"/><path d="M7.5 10V7a4.5 4.5 0 0 1 9 0v3M12 14.5v2"/>',
    eye: '<path d="M2 12Q12-3 22 12 12 27 2 12Z"/><circle cx="12" cy="12" r="3.3"/>',
    eyeOff: '<path d="M3 3l18 18M9 5.3Q16 3 22 12l-2.5 3.2M5.5 8A19 19 0 0 0 2 12q6 9 14 6.4M10 10q-2 5 4 4"/>',
    phone: '<rect x="5" y="2" width="14" height="20" rx="3"/><path d="M9 11l2 2 4-4M11 18h2"/>',
    home: '<path d="m3 10 9-7 9 7v10H14v-6h-4v6H3Z"/>',
    logout: '<path d="M10 4H4v16h6m-1-8h12m-5-5 5 5-5 5"/>',
    nas: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M7 7h10M7 11h10M7 16h4"/><circle cx="16.5" cy="16.5" r=".8"/>',
    refresh: '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M5.1 8a7.5 7.5 0 0 1 12.8-3L20 8M4 16l2.1 3A7.5 7.5 0 0 0 19 16"/>',
    up: '<path d="m5 11 7-7 7 7M12 4v16"/>',
    download: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/>',
    search: '<circle cx="10.5" cy="10.5" r="7.5"/><path d="m16 16 5 5"/>',
    check: '<path d="m5 12 4.5 4.5L19 6"/>',
    close: '<path d="m6 6 12 12M18 6 6 18"/>',
    key: '<circle cx="9" cy="8" r="4"/><path d="m6.5 11-4 9h4l1-3h3l1-4"/>',
  };
  const icon = name => `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${paths[name] || ''}</svg>`;
  const screen = document.createElement('main');
  screen.id = 'nasScreen';
  screen.className = 'nas-screen';
  screen.dataset.nasUiVersion = 'nas5-ui2';
  screen.dataset.view = 'login';
  screen.hidden = true;
  screen.setAttribute('aria-label', 'NAS');
  screen.innerHTML = `
    <header class="nas-header">
      <div class="nas-toprow">
        <button type="button" class="nas-icon-button nas-back-button" id="nasBackButton" data-nas-action="back" aria-label="뒤로">${icon('back')}</button>
        <button type="button" class="nas-select-all-button" id="nasHeaderSelectAll" data-nas-action="select-all" hidden>전체 선택</button>
        <h1 id="nasTitle">
          <span class="nas-brand">호율 시리즈</span>
          <span id="nasLocationDock" hidden><button type="button" id="nasLocationCapsule" data-nas-action="open-location" aria-haspopup="dialog" aria-controls="nasLocationMenu" aria-expanded="false"><span id="nasLocationLabel">NAS</span>${icon('down')}</button></span>
          <span id="nasSelectedTitle" hidden></span>
        </h1>
        <button type="button" class="nas-icon-button" id="nasHome" data-nas-action="home" aria-label="홈으로 돌아가기" hidden>${icon('home')}</button>
        <button type="button" class="nas-icon-button" id="nasRefresh" data-nas-action="refresh" aria-label="폴더 새로고침" hidden>${icon('refresh')}</button>
        <button type="button" id="nasSelectModeToggle" data-nas-action="select" hidden>선택</button>
        <button type="button" id="nasSelectionDone" data-nas-action="selection-done" aria-label="선택 완료" hidden>완료</button>
      </div>
      <div class="nas-search" id="nasSearch" hidden>${icon('search')}<input id="nasSearchInput" type="search" placeholder="폴더 및 TXT 검색" aria-label="불러온 폴더와 TXT 검색" autocomplete="off" enterkeyhint="search"><button type="button" id="nasSearchClear" data-nas-action="clear-search" aria-label="검색 지우기" hidden>${icon('close')}</button></div>
    </header>
    <div class="nas-message" id="nasMessage" role="status" aria-live="polite" hidden><p id="nasMessageText"></p><button type="button" data-nas-action="shelf" id="nasMessageShelf" hidden>보관함 보기 ${icon('next')}</button></div>
    <section class="nas-login" id="nasLoginView" aria-labelledby="nasLoginTitle">
      <svg class="nas-emblem" viewBox="0 0 136 112" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="nasCase" x1="0" x2=".2" y1="0" y2="1"><stop stop-color="#f2e9ff"/><stop offset="1" stop-color="#ae91dd"/></linearGradient>
          <linearGradient id="nasSpine" x1="0" x2="1"><stop stop-color="#9d75d6"/><stop offset=".36" stop-color="#e1caff"/><stop offset="1" stop-color="#ae8cde"/></linearGradient>
        </defs>
        <path d="M18 42q1-8 8-9-7-1-8-9-1 8-8 9 7 1 8 9Z" fill="#d7baff"/>
        <path d="M108 31q1-6 6-7-5-1-6-7-1 6-6 7 5 1 6 7Z" fill="#f1db9c"/>
        <circle cx="119" cy="52" r="2" fill="#b48fea"/><circle cx="29" cy="14" r="1.6" fill="#e9dafb"/>
        <rect x="34" y="25" width="16" height="44" rx="3" fill="url(#nasSpine)"/>
        <rect x="51" y="13" width="18" height="56" rx="3" fill="url(#nasCase)"/>
        <path d="M37 32h10m-10 22h10m8-30h10m-10 4h10m-10 30h10" stroke="#7956a8" stroke-width="2"/>
        <g transform="rotate(-19 91 65)"><rect x="82" y="18" width="17" height="48" rx="3" fill="#ae95de"/><path d="M85 25h11M85 54h11" stroke="#f1dfff" stroke-width="2.5"/><rect x="88" y="31" width="5" height="16" rx="1.5" fill="#6b5094"/></g>
        <path d="M25 74l5-12h77l5 12Z" fill="#9378bc"/>
        <rect x="24" y="68" width="88" height="31" rx="8" fill="url(#nasCase)"/>
        <rect x="30" y="74" width="76" height="18" rx="4" fill="#39304d"/>
        <path d="M39 83h28" stroke="#bca9db" stroke-width="3.5" stroke-linecap="round"/>
        <circle cx="89" cy="83" r="2.5" fill="#bca9db"/><circle cx="97" cy="83" r="2.5" fill="#7ce4c0"/>
      </svg>
      <h2 id="nasLoginTitle">NAS 로그인</h2>
      <p class="nas-login-note" id="nasLoginNote">로그인 후 Secure SignIn 앱에서 승인해 주세요.</p>
      <form id="nasLoginForm" autocomplete="off">
        <div class="nas-auth-modes" role="group" aria-label="로그인 방식">
          <button type="button" id="nasApprovalModeButton" data-nas-auth-mode="approval" aria-pressed="true">${icon('phone')}앱 승인</button>
          <button type="button" id="nasOtpModeButton" data-nas-auth-mode="otp" aria-pressed="false" aria-controls="nasOtpField" aria-expanded="false">${icon('key')}인증번호</button>
        </div>
        <div class="nas-field">${icon('user')}<input id="nasUsername" aria-label="아이디" name="username" type="text" placeholder="아이디" maxlength="256" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" required></div>
        <div class="nas-field">${icon('lock')}<input id="nasPassword" aria-label="비밀번호" name="password" type="password" placeholder="비밀번호" maxlength="1024" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" required><button type="button" id="nasReveal" data-nas-action="reveal" aria-label="비밀번호 표시" aria-pressed="false">${icon('eye')}</button></div>
        <div class="nas-field" id="nasOtpField" hidden>${icon('key')}<input id="nasOtp" name="otp" type="text" aria-label="6자리 인증번호" placeholder="6자리 인증번호" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="one-time-code" autocapitalize="none" spellcheck="false"></div>
        <button type="submit" class="nas-primary-button" id="nasLoginButton">로그인</button>
      </form>
      <div class="nas-approval-panel" id="nasApprovalPanel" role="status" aria-live="polite" hidden><div class="nas-approval-card"><div class="nas-approval-topline"><span class="nas-approval-spinner" aria-hidden="true"></span><span class="nas-approval-status">승인 기다리는 중</span><time class="nas-approval-countdown" id="nasApprovalCountdown" role="timer" aria-live="off">02:00</time></div><p class="nas-approval-instruction">Secure SignIn 앱에서 승인해 주세요.</p><div class="nas-verify-number" id="nasVerifyNumber" hidden><span>승인 화면에서 이 번호를 확인해 주세요.</span><strong id="nasVerifyNumberValue"></strong></div></div><p class="nas-approval-followup">승인하면 자동으로 연결됩니다.</p><button type="button" class="nas-approval-cancel" id="nasApprovalCancel" data-nas-action="approval-cancel">취소</button></div>
      <button type="button" class="nas-retry-button" data-nas-action="retry" id="nasRetry" hidden>다시 연결</button>
    </section>
    <section class="nas-browser" id="nasBrowserView" aria-label="NAS 폴더와 TXT 파일" hidden>
      <p id="nasTitleProgress" class="nas-title-progress" role="status" hidden></p>
      <h2 id="nasFolderTitle" class="nas-visually-hidden">공유 폴더</h2>
      <div class="nas-list-controls">
        <span class="nas-list-count" id="nasListCount"></span>
        <label class="nas-sort"><select id="nasSort" aria-label="폴더와 파일 정렬"><option value="name">이름순</option><option value="reverse">이름 역순</option><option value="date">최신순</option><option value="size">큰 파일순</option></select>${icon('down')}</label>
      </div>
      <p class="nas-loading" id="nasListLoading" role="status" hidden>폴더를 불러오는 중…</p><div class="nas-file-list" id="nasFileList"></div>
      <div class="nas-empty" id="nasEmpty" hidden>${icon('folder')}<p id="nasEmptyText"></p></div>
      <button type="button" class="nas-more-button" data-nas-action="more" id="nasMore" hidden>더 보기 ${icon('down')}</button>
    </section>
    <div class="nas-location-layer" id="nasLocationLayer" hidden>
      <button type="button" class="nas-location-backdrop" data-nas-action="close-location" aria-label="위치 메뉴 닫기" tabindex="-1"></button>
      <section class="nas-location-menu" id="nasLocationMenu" role="dialog" aria-modal="true" aria-labelledby="nasLocationTitle">
        <div class="nas-sheet-handle"></div>
        <header class="nas-sheet-header"><h2 id="nasLocationTitle">현재 위치</h2><span id="nasConnectionLabel"></span><button type="button" class="nas-icon-button" id="nasLocationClose" data-nas-action="close-location" aria-label="닫기">${icon('close')}</button></header>
        <nav class="nas-breadcrumbs" id="nasBreadcrumbs" aria-label="현재 폴더 위치"></nav>
        <button type="button" data-nas-action="logout" id="nasLogout" hidden>${icon('logout')}로그아웃</button>
      </section>
    </div>
    <div class="nas-import-dock" id="nasImportDock" hidden><button type="button" class="nas-primary-button" id="nasImportCapsule" data-nas-action="open-import">${icon('download')}<span id="nasImportCapsuleText">보관함에 가져오기</span></button></div>
    <div class="nas-sheet" id="nasImportSheet" hidden><button type="button" class="nas-sheet-backdrop" data-nas-action="close-import" aria-label="가져오기 창 닫기" tabindex="-1"></button>
    <section class="nas-download-panel" id="nasDownloadPanel" role="dialog" aria-modal="true" aria-labelledby="nasImportTitle" tabindex="-1">
      <div class="nas-sheet-handle" aria-hidden="true"></div><header class="nas-sheet-header"><h2 id="nasImportTitle">보관함에 가져오기</h2><button type="button" class="nas-icon-button" id="nasImportClose" data-nas-action="close-import" aria-label="닫기">${icon('close')}</button></header>
      <div class="nas-book-label"><label for="nasBookName">책 이름</label><span id="nasSelectionCount">선택한 TXT 없음</span></div>
      <input id="nasBookName" type="text" value="내 책" maxlength="100" autocomplete="off" aria-label="TXT를 추가할 책 이름">
      <div class="nas-transfer-progress" id="nasTransferProgress" hidden><div class="nas-progress-heading"><span id="nasTransferStatus" role="status" aria-live="polite"></span><button type="button" data-nas-action="cancel" id="nasCancel">취소</button></div><progress id="nasDownloadProgress" max="1" value="0"></progress><p id="nasTransferFilename"></p></div>
      <button type="button" class="nas-primary-button nas-download-button" data-nas-action="download" id="nasDownloadButton">${icon('download')}<span>보관함에 추가</span></button>
    </section></div>`;
  document.body.appendChild(screen);

  const $ = id => document.getElementById(id);
  const collator = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' });
  let endpoint = DEFAULT_ENDPOINT;
  let sessionToken = '';
  let csrfToken = '';
  let authenticated = false;
  let sessionExpiresAt = 0;
  let bootstrapPromise = null;
  let activeController = null;
  let downloadController = null;
  let sequence = 0;
  let visible = false;
  let ready = false;
  let busy = '';
  let importInProgress = false;
  let currentPath = '/';
  let entries = [];
  let total = 0;
  let nextOffset = 0;
  let folderSnapshot = null;
  let savedScroll = 0;
  let previousThemeColor = null;
  let otpRequired = false;
  let authMode = 'approval';
  let approvalPending = false;
  let approvalDeadline = 0;
  let lastApprovalPollAt = 0;
  let approvalWake = null;
  let approvalCancelPromise = null;
  let lastApprovalDiagnostic = null;
  let selectionMode = false;
  let allSelected = false;
  let sortMode = 'name';
  let searchQuery = '';
  let importSheetOpen = false;
  let importReturnFocus = null;
  let locationMenuOpen = false;
  let locationReturnFocus = null;
  let transferWasActive = false;
  let approvalCountdownTimer = 0;
  let nameSyncHealth = null;
  // Unlike a foreground operation, this job belongs to the authenticated
  // connection, not the current directory, view sequence or activeController.
  let nameSync = null;
  let missingUploadHealth = null;
  let idleTimer = 0;
  let pendingConnected = false;
  let comicContext = null;
  const selected = new Map();
  const sharedCoverRequests = new Map();
  const sharedCoverContexts = new WeakMap();
  const api = { actions: {}, render, show, hide, setEndpoint, getEndpoint: () => endpoint, canSyncEpisodeNames, syncEpisodeNames, canSyncSharedCovers, findSharedCoverOrigins, getSharedCover, isSharedCoverCurrent,
    canUploadMissingTXT, supportsMissingTXT, listRemoteTXT, uploadMissingTXT, findMissingTXTOrigins,
    canBrowseComics, listComicFolder, downloadComicPage, setComicContext, showForComics };
  window.TextviewNAS = api;

  class NASError extends Error {
    constructor(code, message, diagnostic = null) { super(message); this.name = 'NASError'; this.code = code; this.diagnostic = diagnostic; }
  }

  const errorMessages = {
    OTP_REQUIRED: '6자리 인증코드를 입력해 주세요.',
    OTP_INVALID: '인증코드를 확인해 주세요. 비밀번호를 다시 입력해 주세요.',
    APPROVAL_UNAVAILABLE: '앱 승인 요청을 시작하지 못했습니다. 다시 시도해 주세요.',
    APPROVAL_DENIED: '승인 요청을 거절했습니다. 다시 로그인해 주세요.',
    APPROVAL_EXPIRED: '승인 시간이 끝났습니다. 다시 로그인해 주세요.',
    AUTH_FAILED: '계정과 비밀번호를 확인해 주세요.',
    SESSION_EXPIRED: '연결 시간이 끝났습니다. 다시 로그인해 주세요.',
    FORBIDDEN: '이 폴더나 파일에 접근할 수 없습니다.',
    NAS_UNREACHABLE: 'NAS에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.',
    INVALID_REQUEST: '요청을 처리하지 못했습니다. 다시 시도해 주세요.',
    TOO_LARGE: '32 MB 이하의 TXT 파일만 가져올 수 있습니다.',
    UPLOAD_UNAVAILABLE: 'NAS 읽기는 가능하지만 업로드가 거부되었습니다. NAS 계정의 업로드 권한을 확인해 주세요.',
    COMIC_INVALID_IMAGE: 'JPG 또는 PNG 이미지 파일을 확인해 주세요.',
    RATE_LIMITED: '요청이 많습니다. 잠시 후 다시 시도해 주세요.',
    NOT_INSTALLED: 'NAS 연결 파일을 먼저 설치해 주세요.',
    NETWORK_ERROR: 'NAS에 연결하지 못했습니다. 주소와 인터넷 연결을 확인해 주세요.',
    TIMEOUT: 'NAS 응답이 늦습니다. 잠시 후 다시 시도해 주세요.',
    CANCELLED: '다운로드를 취소했습니다.',
  };

  function failure(code, message, diagnostic = null) { return new NASError(code, message || errorMessages[code] || errorMessages.INVALID_REQUEST, diagnostic); }
  function safeApprovalDiagnostic(value) {
    if (!value || typeof value !== 'object' || !['password', 'approval-start', 'approval-status', 'approval-complete'].includes(value.stage)) return null;
    const result = { stage: value.stage };
    if (Number.isInteger(value.authVersion) && value.authVersion >= 0 && value.authVersion <= 7) result.authVersion = value.authVersion;
    if (Number.isInteger(value.upstreamCode) && value.upstreamCode >= 0 && value.upstreamCode <= 9999) result.upstreamCode = value.upstreamCode;
    if (Array.isArray(value.availableTypes)) result.availableTypes = [...new Set(value.availableTypes.filter(type => ['amfa', 'otp', 'authenticator'].includes(type)))];
    for (const key of ['proofPresent', 'typesPresent']) if (typeof value[key] === 'boolean') result[key] = value[key];
    return result;
  }
  function rememberApprovalDiagnostic(value = null) {
    lastApprovalDiagnostic = safeApprovalDiagnostic(value);
    if (lastApprovalDiagnostic) $('nasMessage').dataset.approvalDiagnostic = JSON.stringify(lastApprovalDiagnostic);
    else delete $('nasMessage').dataset.approvalDiagnostic;
  }
  function isCancelled(error) { return error?.code === 'CANCELLED' || error?.name === 'AbortError'; }
  function message(text = '', kind = '', showShelf = false) {
    $('nasMessage').hidden = !text;
    $('nasMessage').className = 'nas-message' + (kind ? ' nas-message-' + kind : '');
    $('nasMessageText').textContent = text;
    $('nasMessageShelf').hidden = !showShelf;
  }
  function notify(text) { api.actions.notify?.(text); }
  function runAction(name, ...args) {
    const action = comicContext && name === 'showHome' ? comicContext.onHome
      : comicContext && name === 'showShelf' ? comicContext.onShelf : api.actions[name];
    if (typeof action !== 'function') return;
    try { Promise.resolve(action(...args)).catch(() => notify('요청을 처리하지 못했습니다.')); }
    catch (_) { notify('요청을 처리하지 못했습니다.'); }
  }
  function scheduleIdle() {
    clearTimeout(idleTimer);
    const generation = sequence;
    idleTimer = setTimeout(() => {
      idleTimer = 0;
      if (generation !== sequence || comicContext || !canSyncEpisodeNames()) return;
      if (pendingConnected) { pendingConnected = false; runAction('nasConnected'); }
      if (canSyncEpisodeNames()) runAction('nasIdle');
    }, 0);
  }

  function revealPassword(show) {
    $('nasPassword').type = show ? 'text' : 'password';
    $('nasReveal').setAttribute('aria-pressed', String(show));
    $('nasReveal').innerHTML = icon(show ? 'eyeOff' : 'eye');
  }
  function clearSecrets(clearUsername = false) {
    revealPassword(false);
    $('nasPassword').value = '';
    $('nasOtp').value = '';
    if (clearUsername) $('nasUsername').value = '';
  }
  function resetSession() {
    cancelNameSync();
    clearApproval();
    sessionToken = csrfToken = '';
    authenticated = false;
    sessionExpiresAt = 0;
    bootstrapPromise = null;
    pendingConnected = false;
    nameSyncHealth = null;
    missingUploadHealth = null;
    sharedCoverRequests.clear();
    currentPath = '/';
    entries = [];
    total = nextOffset = 0;
    folderSnapshot = null;
    selected.clear();
    otpRequired = false;
    clearSecrets();
  }
  function applySession(data) {
    if (nameSync && (data.authenticated === false ||
        (data.sessionToken && data.sessionToken !== sessionToken) ||
        (data.csrfToken && data.csrfToken !== csrfToken))) cancelNameSync();
    if (typeof data.sessionToken === 'string' && data.sessionToken) sessionToken = data.sessionToken;
    if (typeof data.csrfToken === 'string' && data.csrfToken) csrfToken = data.csrfToken;
    if (typeof data.authenticated === 'boolean') authenticated = data.authenticated;
    refreshSessionExpiry(data.expiresIn);
  }
  function refreshSessionExpiry(value, fallback = false) {
    const seconds = Number(value);
    if (Number.isFinite(seconds) && seconds > 0 && seconds <= 86400) sessionExpiresAt = Date.now() + seconds * 1000;
    else if (fallback && authenticated) sessionExpiresAt = Date.now() + 900000;
  }
  function handleError(error) {
    if (isCancelled(error)) return;
    if (error?.code === 'SESSION_EXPIRED') resetSession();
    message(error?.message || errorMessages.NETWORK_ERROR, 'error');
    $('nasRetry').hidden = authenticated || !['NOT_INSTALLED', 'NAS_UNREACHABLE', 'NETWORK_ERROR', 'TIMEOUT'].includes(error?.code);
    updateView();
  }

  async function responseError(response) {
    let payload = null;
    try { payload = await response.json(); } catch (_) { /* A missing gateway may return an HTML page. */ }
    if (payload?.ok === false && typeof payload.error?.code === 'string') {
      const error = failure(payload.error.code, typeof payload.error.message === 'string' ? payload.error.message : undefined, safeApprovalDiagnostic(payload.error.diagnostic));
      if (error.code === 'RATE_LIMITED') error.retryAfter = retryAfter(response, payload.error.retryAfter);
      return error;
    }
    const code = response.status === 404 ? 'NOT_INSTALLED' : response.status === 413 ? 'TOO_LARGE' : response.status === 429 ? 'RATE_LIMITED' : response.status === 401 ? 'SESSION_EXPIRED' : response.status === 403 ? 'FORBIDDEN' : 'NAS_UNREACHABLE';
    const error = failure(code);
    if (code === 'RATE_LIMITED') error.retryAfter = retryAfter(response);
    return error;
  }

  function retryAfter(response, bodyValue) {
    const header = response.headers.get('Retry-After');
    const seconds = header && /^\d+$/.test(header.trim()) ? Number(header) : bodyValue;
    // Old gateways may omit the header: do not invent a 600-second delay.
    return Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 86400 ? seconds : 30;
  }

  function waitForRateLimit(seconds, signal, onWait) {
    return new Promise((resolve, reject) => {
      let timer;
      const deadline = Date.now() + seconds * 1000;
      const finish = error => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancelled);
        if (error) reject(error); else resolve();
      };
      const cancelled = () => finish(failure('CANCELLED'));
      const tick = () => {
        if (signal?.aborted) { cancelled(); return; }
        const remaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
        onWait(remaining);
        if (!remaining) finish();
        else timer = setTimeout(tick, Math.min(1000, deadline - Date.now()));
      };
      signal?.addEventListener('abort', cancelled, { once: true });
      tick();
    });
  }

  async function fileRequest(action, payload, options = {}) {
    const generation = sequence;
    while (true) {
      if (generation !== sequence || options.signal?.aborted) throw failure('CANCELLED');
      try { return await request(action, payload, options); }
      catch (error) {
        if (error?.code !== 'RATE_LIMITED') throw error;
        await waitForRateLimit(error.retryAfter || 30, options.signal, remaining => {
          if (generation !== sequence || options.signal?.aborted) return;
          if (options.onRetryWait) options.onRetryWait(remaining);
          else $('nasListLoading').textContent = remaining ? `NAS 요청 대기 중 · ${remaining}초 후 계속` : '폴더를 불러오는 중…';
        });
      }
    }
  }

  async function request(action, payload = {}, options = {}) {
    const requestGeneration = sequence;
    if (action !== 'bootstrap' && (!sessionToken || !csrfToken)) throw failure('SESSION_EXPIRED');
    const controller = new AbortController();
    const parentSignal = options.signal;
    const abortFromParent = () => controller.abort();
    if (parentSignal?.aborted) throw failure('CANCELLED');
    parentSignal?.addEventListener('abort', abortFromParent, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, options.binary || options.upload ? 120000 : 35000);
    const headers = { 'Content-Type': options.upload ? 'application/octet-stream' : 'application/json' };
    if (action !== 'bootstrap') {
      headers.Authorization = 'Bearer ' + sessionToken;
      headers['X-CSRF-Token'] = csrfToken;
    }
    if (options.upload) {
      const item = options.upload;
      headers['X-Textview-Upload-Folder'] = encodeURIComponent(item.folder);
      headers['X-Textview-Upload-Book'] = encodeURIComponent(item.book);
      headers['X-Textview-Upload-Name'] = encodeURIComponent(item.name);
      headers['X-Textview-Upload-Sha256'] = item.digest;
      headers['X-Textview-Upload-Size'] = String(item.blob.size);
    }
    try {
      const response = await fetch(endpoint, {
        method: 'POST', headers, body: options.upload ? options.upload.blob : JSON.stringify({ action, ...payload }),
        credentials: 'omit', cache: 'no-store', redirect: 'error', signal: controller.signal,
      });
      if (!response.ok) throw await responseError(response);
      const contentType = response.headers.get('Content-Type') || '';
      if (options.binary && !/\bjson\b/i.test(contentType)) {
        if (!/^(application\/octet-stream|text\/plain)\b/i.test(contentType)
            && !(options.binaryBlob && /^image\/(jpeg|png)\b/i.test(contentType))) throw failure('NAS_UNREACHABLE');
        const contentLength = Number(response.headers.get('Content-Length'));
        if (Number.isFinite(contentLength) && contentLength > MAX_FILE_BYTES) throw failure('TOO_LARGE');
        let buffer, blob;
        if (response.body?.getReader) {
          const reader = response.body.getReader();
          const chunks = [];
          let length = 0;
          try {
            while (true) {
              const result = await reader.read();
              if (result.done) break;
              length += result.value.byteLength;
              if (length > MAX_FILE_BYTES) { await reader.cancel(); throw failure('TOO_LARGE'); }
              chunks.push(result.value);
              options.onProgress?.(length);
            }
          } finally { reader.releaseLock(); }
          if (options.binaryBlob) blob = new Blob(chunks, { type: 'application/octet-stream' });
          else {
            const bytes = new Uint8Array(length);
            let offset = 0;
            chunks.forEach(chunk => { bytes.set(chunk, offset); offset += chunk.byteLength; });
            buffer = bytes.buffer;
          }
        } else {
          if (options.binaryBlob) blob = await response.blob();
          else buffer = await response.arrayBuffer();
          const length = options.binaryBlob ? blob.size : buffer.byteLength;
          if (length > MAX_FILE_BYTES) throw failure('TOO_LARGE');
          options.onProgress?.(length);
        }
        if (options.binaryBlob && (!blob.size || (Number.isFinite(contentLength) && contentLength > 0 && contentLength !== blob.size))) throw failure('NAS_UNREACHABLE');
        if (requestGeneration === sequence && !controller.signal.aborted && !parentSignal?.aborted) {
          refreshSessionExpiry(response.headers.get('X-Textview-Session-Expires-In'), true);
        }
        return options.binaryBlob ? { blob, filename: response.headers.get('X-Textview-Filename') }
          : { buffer, filename: response.headers.get('X-Textview-Filename') };
      }
      let data;
      try {
        if (options.maxJSONBytes) {
          const declared = Number(response.headers.get('Content-Length'));
          if (Number.isFinite(declared) && declared > options.maxJSONBytes) throw failure('INVALID_REQUEST');
          const reader = response.body?.getReader?.();
          if (!reader) throw failure('INVALID_REQUEST');
          const chunks = [];
          let length = 0;
          try {
            while (true) {
              const part = await reader.read();
              if (part.done) break;
              length += part.value.byteLength;
              if (length > options.maxJSONBytes) { await reader.cancel(); throw failure('INVALID_REQUEST'); }
              chunks.push(part.value);
            }
          } finally { reader.releaseLock(); }
          const bytes = new Uint8Array(length);
          let cursor = 0;
          for (const chunk of chunks) { bytes.set(chunk, cursor); cursor += chunk.byteLength; }
          data = JSON.parse(new TextDecoder().decode(bytes));
        } else data = await response.json();
      } catch (error) { if (error instanceof NASError) throw error; throw failure('NAS_UNREACHABLE'); }
      if (data?.ok !== true) throw failure(data?.error?.code || 'INVALID_REQUEST', typeof data?.error?.message === 'string' ? data.error.message : undefined);
      if (options.binary) throw failure('INVALID_REQUEST');
      if ((requestGeneration === sequence || (options.nameJob && options.nameJob === nameSync)) &&
          !controller.signal.aborted && !parentSignal?.aborted) refreshSessionExpiry(data.expiresIn);
      return data;
    } catch (error) {
      if (error instanceof NASError) throw error;
      if (timedOut) throw failure('TIMEOUT');
      if (parentSignal?.aborted || error?.name === 'AbortError') throw failure('CANCELLED');
      throw failure('NETWORK_ERROR');
    } finally {
      clearTimeout(timer);
      parentSignal?.removeEventListener('abort', abortFromParent);
    }
  }

  async function ensureBootstrap(signal, generation) {
    if (sessionToken && csrfToken) return;
    if (bootstrapPromise) return bootstrapPromise;
    const pending = (async () => {
      const data = await request('bootstrap', {}, { signal });
      if (generation !== sequence || signal?.aborted) throw failure('CANCELLED');
      if (!data.sessionToken || !data.csrfToken) throw failure('INVALID_REQUEST');
      applySession(data);
    })();
    bootstrapPromise = pending;
    try { await pending; }
    finally { if (bootstrapPromise === pending) bootstrapPromise = null; }
  }

  function beginOperation(kind) {
    activeController?.abort();
    const controller = new AbortController();
    activeController = controller;
    const generation = ++sequence;
    busy = kind;
    updateView();
    return { controller, generation };
  }
  function finishOperation(operation) {
    if (activeController !== operation.controller) return;
    activeController = null;
    busy = '';
    updateView();
    scheduleIdle();
  }

  async function connect() {
    if (!visible || busy) return;
    if (sessionExpiresAt && Date.now() >= sessionExpiresAt) resetSession();
    message();
    $('nasRetry').hidden = true;
    const operation = beginOperation('connect');
    const wasAuthenticated = authenticated;
    try {
      if (approvalCancelPromise) {
        const cancellation = approvalCancelPromise;
        await cancellation;
        if (approvalCancelPromise === cancellation) approvalCancelPromise = null;
      }
      if (operation.generation !== sequence || operation.controller.signal.aborted) return;
      await ensureBootstrap(operation.controller.signal, operation.generation);
      if (authenticated) {
        const data = await request('status', {}, { signal: operation.controller.signal });
        if (operation.generation !== sequence) return;
        applySession(data);
        if (!authenticated) throw failure('SESSION_EXPIRED');
        if (!wasAuthenticated) pendingConnected = true;
      }
    } catch (error) { if (operation.generation === sequence) handleError(error); }
    finally { finishOperation(operation); }
    if (visible && authenticated && operation.generation === sequence) {
      if (notifyComicConnected()) return;
      void loadDirectory(currentPath);
    }
  }

  function setOtpOpen(open) {
    $('nasOtpField').hidden = !open;
    $('nasOtpModeButton').setAttribute('aria-expanded', String(open));
    $('nasOtp').required = open && otpRequired;
    if (!open) $('nasOtp').value = '';
  }

  function setAuthMode(mode) {
    revealPassword(false);
    authMode = mode === 'otp' ? 'otp' : 'approval';
    otpRequired = false;
    setOtpOpen(authMode === 'otp');
    $('nasLoginNote').textContent = authMode === 'approval'
      ? '로그인 후 Secure SignIn 앱에서 승인해 주세요.'
      : 'Secure SignIn 앱의 6자리 인증번호를 입력해 주세요.';
    updateControls();
  }

  function clearApproval() {
    approvalPending = false;
    approvalDeadline = 0;
    lastApprovalPollAt = 0;
    approvalWake?.();
    $('nasVerifyNumberValue').textContent = '';
    $('nasVerifyNumber').hidden = true;
  }

  function showApproval(data) {
    const expires = Number(data.approval?.expiresIn);
    const deadline = Date.now() + (Number.isFinite(expires) && expires > 0 && expires <= 900 ? expires : 120) * 1000;
    approvalDeadline = approvalDeadline ? Math.min(approvalDeadline, deadline) : deadline;
    approvalPending = true;
    const number = data.approval?.verifyNumber;
    if (Number.isInteger(number) && number >= 0 && number <= 999999) {
      if ($('nasVerifyNumberValue').textContent !== String(number)) $('nasVerifyNumberValue').textContent = String(number);
      $('nasVerifyNumber').hidden = false;
    }
    clearSecrets();
    busy = 'approval';
    updateView();
  }

  function waitApproval(signal, milliseconds) {
    return new Promise((resolve, reject) => {
      if (signal.aborted) { reject(failure('CANCELLED')); return; }
      let timer;
      const finish = (error) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        if (approvalWake === wake) approvalWake = null;
        error ? reject(error) : resolve();
      };
      const abort = () => finish(failure('CANCELLED'));
      const wake = () => finish();
      approvalWake = wake;
      signal.addEventListener('abort', abort, { once: true });
      timer = setTimeout(wake, milliseconds);
    });
  }

  async function pollApproval(initial, operation) {
    showApproval(initial);
    lastApprovalPollAt = Date.now();
    while (true) {
      if (operation.generation !== sequence || operation.controller.signal.aborted || !visible) throw failure('CANCELLED');
      const delay = Math.max(0, lastApprovalPollAt + 5000 - Date.now());
      if (delay) { await waitApproval(operation.controller.signal, delay); continue; }
      lastApprovalPollAt = Date.now();
      let data;
      try { data = await request('approval_status', {}, { signal: operation.controller.signal }); }
      catch (error) {
        if (error?.code === 'RATE_LIMITED') {
          if (Date.now() < approvalDeadline) continue;
          throw failure('APPROVAL_EXPIRED');
        }
        throw error;
      }
      if (operation.generation !== sequence || operation.controller.signal.aborted) throw failure('CANCELLED');
      if (data.authenticated === true) {
        if (typeof data.sessionToken !== 'string' || !data.sessionToken || typeof data.csrfToken !== 'string' || !data.csrfToken) throw failure('INVALID_REQUEST');
        return data;
      }
      if (data.approval?.state !== 'pending') throw failure('INVALID_REQUEST');
      if (Date.now() >= approvalDeadline) throw failure('APPROVAL_EXPIRED');
      showApproval(data);
    }
  }

  function cancelApproval(showMessage = true) {
    if (!approvalPending) return approvalCancelPromise;
    const generation = sequence;
    const pending = request('approval_cancel').then(data => {
      if (generation === sequence && !authenticated) applySession(data);
    }).catch(error => {
      if (generation === sequence && visible && !isCancelled(error) && error?.code !== 'SESSION_EXPIRED') message('NAS 승인 요청을 취소하지 못했습니다.', 'error');
    });
    approvalCancelPromise = pending;
    clearApproval();
    activeController?.abort();
    clearSecrets();
    busy = 'approval-cancel';
    if (showMessage) message('로그인을 중단했습니다.');
    updateView();
    return pending;
  }

  async function login(event) {
    event.preventDefault();
    if (busy || !visible) return;
    if (!$('nasUsername').value.trim() || !$('nasPassword').value) { message('계정과 비밀번호를 입력해 주세요.', 'error'); return; }
    if (authMode === 'otp' && (otpRequired || $('nasOtp').value) && !/^[0-9]{6}$/.test($('nasOtp').value)) { setOtpOpen(true); message('6자리 인증코드를 입력해 주세요.', 'error'); $('nasOtp').focus(); return; }
    revealPassword(false);
    const loginMode = authMode;
    const loginParams = { username: $('nasUsername').value.trim(), password: $('nasPassword').value };
    if (loginMode === 'approval') loginParams.authMode = 'approval';
    else if ($('nasOtp').value) loginParams.otp = $('nasOtp').value;
    rememberApprovalDiagnostic();
    message();
    $('nasRetry').hidden = true;
    const operation = beginOperation('login');
    let success = false;
    try {
      await ensureBootstrap(operation.controller.signal, operation.generation);
      let data;
      try { data = await request('login', loginParams, { signal: operation.controller.signal }); }
      finally { delete loginParams.password; delete loginParams.otp; }
      if (operation.generation !== sequence) return;
      if (data.authenticated !== true && data.approval?.state === 'pending') data = await pollApproval(data, operation);
      applySession(data);
      if (!authenticated || !sessionToken || !csrfToken) throw failure('AUTH_FAILED');
      clearSecrets();
      otpRequired = false;
      setOtpOpen(false);
      currentPath = '/';
      entries = [];
      selected.clear();
      success = true;
      pendingConnected = true;
    } catch (error) {
      if (operation.generation !== sequence) return;
      if (approvalPending) void cancelApproval(false);
      if (loginMode === 'otp' && error?.code === 'OTP_REQUIRED') {
        otpRequired = true;
        setOtpOpen(true);
        message(errorMessages.OTP_REQUIRED, 'error');
      } else {
        clearSecrets();
        if (loginMode === 'approval') {
          rememberApprovalDiagnostic(error?.diagnostic);
          otpRequired = false;
          setOtpOpen(false);
          if (['OTP_REQUIRED', 'OTP_INVALID', 'APPROVAL_UNAVAILABLE'].includes(error?.code)) error = failure('APPROVAL_UNAVAILABLE');
        }
        if (error?.code === 'INVALID_REQUEST' && loginMode === 'approval') error = failure('INVALID_REQUEST', 'NAS 연결 파일을 새 버전으로 교체해 주세요.');
        if (loginMode === 'otp' && error?.code === 'OTP_INVALID') { otpRequired = true; setOtpOpen(true); error = failure('OTP_INVALID'); }
        handleError(error);
      }
    } finally {
      delete loginParams.password;
      delete loginParams.otp;
      if (operation.generation === sequence) {
        const cancellation = approvalCancelPromise;
        if (cancellation) await cancellation;
        if (operation.generation === sequence) {
          if (approvalCancelPromise === cancellation) approvalCancelPromise = null;
          clearApproval();
          $('nasOtp').value = '';
        }
      }
      finishOperation(operation);
      if (operation.generation === sequence && otpRequired && visible) $('nasOtp').focus({ preventScroll: false });
    }
    if (success && visible) {
      if (notifyComicConnected()) return;
      window.scrollTo(0, 0); void loadDirectory('/');
    }
  }

  function canBrowseComics() {
    return authenticated && !!sessionToken && !!csrfToken && !busy && !importInProgress
      && (!sessionExpiresAt || Date.now() < sessionExpiresAt);
  }

  function comicPath(path, root = true) {
    if (typeof path !== 'string' || !path.startsWith('/') || path.length > 4096
        || /[\\\u0000-\u001f\u007f]/.test(path) || (!root && path === '/')) throw failure('INVALID_REQUEST');
    if (path === '/') return path;
    if (path.split('/').slice(1).some(segment => !segment || segment === '.' || segment === '..'
        || segment.startsWith('.') || ['@eadir', '#recycle', '#snapshot'].includes(segment.toLowerCase()))) throw failure('INVALID_REQUEST');
    return path;
  }

  async function comicRequest(action, payload, options = {}) {
    if (!canBrowseComics()) throw failure(authenticated && (!sessionExpiresAt || Date.now() < sessionExpiresAt)
      ? 'INVALID_REQUEST' : 'SESSION_EXPIRED', busy ? '다른 NAS 요청이 끝난 뒤 다시 시도해 주세요.' : undefined);
    const context = { sequence, endpoint, session: sessionToken, csrf: csrfToken };
    const matches = () => context.sequence === sequence && context.endpoint === endpoint
      && context.session === sessionToken && context.csrf === csrfToken && authenticated;
    try {
      const data = await request(action, payload, options);
      if (!matches() || options.signal?.aborted) throw failure('CANCELLED');
      return data;
    } catch (error) {
      if (error?.code === 'SESSION_EXPIRED' && matches()) resetSession();
      if (error?.code === 'TOO_LARGE') throw failure('TOO_LARGE', '만화 이미지 한 장은 32 MB까지 가져올 수 있습니다.');
      if (error?.code === 'INVALID_REQUEST') throw failure('INVALID_REQUEST', 'NAS 연결 서버 업데이트가 필요합니다. 업데이트 후 다시 연결해 주세요.');
      throw error;
    }
  }

  async function listComicFolder(path, { signal, offset = 0, limit = PAGE_LIMIT } = {}) {
    comicPath(path);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 10000000
        || !Number.isSafeInteger(limit) || limit < 1 || limit > PAGE_LIMIT) throw failure('INVALID_REQUEST');
    const data = await comicRequest('comic_list', { path, offset, limit }, { signal, maxJSONBytes: 2 * 1024 * 1024 });
    if (data.path !== path || data.offset !== offset || !Number.isSafeInteger(data.total) || data.total < 0
        || !Number.isSafeInteger(data.nextOffset) || data.nextOffset < Math.min(offset, data.total)
        || data.nextOffset > Math.min(data.total, offset + limit) || (data.nextOffset <= offset && data.nextOffset < data.total)
        || !Array.isArray(data.entries) || data.entries.length > limit) throw failure('INVALID_REQUEST');
    const seen = new Set();
    const images = data.entries.map(entry => {
      if (!entry || typeof entry.name !== 'string' || typeof entry.path !== 'string' || typeof entry.isDir !== 'boolean'
          || !Number.isSafeInteger(entry.size) || entry.size < 0) throw failure('INVALID_REQUEST');
      comicPath(entry.path, false);
      if (basename(entry.path) !== entry.name || parentPath(entry.path) !== path || seen.has(entry.path)
          || (!entry.isDir && !/\.(jpe?g|png)$/i.test(entry.name))) throw failure('INVALID_REQUEST');
      seen.add(entry.path);
      return { name: entry.name, path: entry.path, isDir: entry.isDir, size: entry.size,
        ...(Number.isSafeInteger(entry.modifiedAt) && entry.modifiedAt >= 0 ? { modifiedAt: entry.modifiedAt } : {}) };
    });
    return { entries: sortEntries(images), total: data.total, nextOffset: data.nextOffset, path: data.path };
  }

  async function downloadComicPage(path, { signal, onProgress } = {}) {
    comicPath(path, false);
    if (!/\.(jpe?g|png)$/i.test(path)) throw failure('INVALID_REQUEST');
    const context = { sequence, endpoint, session: sessionToken, csrf: csrfToken };
    const data = await comicRequest('comic_download', { path }, { signal, onProgress, binary: true, binaryBlob: true });
    const signature = new Uint8Array(await data.blob.slice(0, 12).arrayBuffer());
    if (signal?.aborted || !canBrowseComics() || context.sequence !== sequence || context.endpoint !== endpoint
        || context.session !== sessionToken || context.csrf !== csrfToken) throw failure('CANCELLED');
    const png = signature.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((byte, i) => signature[i] === byte);
    const jpeg = signature.length >= 3 && signature[0] === 255 && signature[1] === 216 && signature[2] === 255;
    if ((!png && !jpeg) || (/\.png$/i.test(path) ? !png : !jpeg)) throw failure('COMIC_INVALID_IMAGE');
    return new Blob([data.blob], { type: png ? 'image/png' : 'image/jpeg' });
  }

  function setComicContext(context) {
    comicContext = context && typeof context === 'object' ? {
      onConnected: typeof context.onConnected === 'function' ? context.onConnected : null,
      onHome: typeof context.onHome === 'function' ? context.onHome : null,
      onShelf: typeof context.onShelf === 'function' ? context.onShelf : null,
      notified: false,
    } : null;
  }

  function notifyComicConnected() {
    if (!comicContext || !visible || !canBrowseComics()) return false;
    pendingConnected = false;
    if (comicContext.notified) return true;
    comicContext.notified = true;
    const callback = comicContext.onConnected;
    if (callback) {
      try { Promise.resolve(callback()).catch(() => notify('만화 폴더를 열지 못했습니다.')); }
      catch (_) { notify('만화 폴더를 열지 못했습니다.'); }
    }
    return true;
  }

  function showForComics(context = {}) {
    setComicContext(context);
    showConnection();
    if (canBrowseComics()) notifyComicConnected();
  }

  function basename(path) { return path.split('/').filter(Boolean).pop() || '내 책'; }
  function parentPath(path) { const parts = path.split('/').filter(Boolean); parts.pop(); return '/' + parts.join('/'); }
  function displaySize(bytes) {
    const size = Math.max(0, Number(bytes) || 0);
    if (size < 1024) return `${size} B`;
    if (size < 1024 * 1024) return `${Math.ceil(size / 1024)} KB`;
    return `${(size / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`;
  }
  function validEntry(entry) {
    return entry && typeof entry.name === 'string' && typeof entry.path === 'string' && entry.path.startsWith('/') && (entry.isDir === true || /\.txt$/i.test(entry.name));
  }
  function eligible(entry) { return !entry.isDir && (!Number.isFinite(Number(entry.size)) || Number(entry.size) <= MAX_FILE_BYTES); }

  function directoryPage(data, path, offset) {
    if (data.path !== path || !Number.isSafeInteger(data.total) || data.total < 0) throw failure('INVALID_REQUEST');
    const responseOffset = Number.isSafeInteger(data.offset) && data.offset >= 0 ? data.offset : offset;
    const cursor = Number.isSafeInteger(data.nextOffset) && data.nextOffset >= 0 ? data.nextOffset : responseOffset + PAGE_LIMIT;
    if (responseOffset !== offset || (cursor <= offset && cursor < data.total)) {
      throw failure('INVALID_REQUEST', '폴더 목록을 끝까지 확인하지 못했습니다. 다시 시도해 주세요.');
    }
    return { entries: Array.isArray(data.entries) ? data.entries.filter(validEntry) : [], total: data.total, nextOffset: cursor };
  }

  function sortEntries(values) {
    return [...values].sort((a, b) => {
      if (!!a.isDir !== !!b.isDir) return a.isDir ? -1 : 1;
      const byName = collator.compare(a.name, b.name);
      if (sortMode === 'date') return (b.modifiedAt || 0) - (a.modifiedAt || 0) || byName;
      if (sortMode === 'size' && !a.isDir) return (b.size || 0) - (a.size || 0) || byName;
      return sortMode === 'reverse' ? -byName : byName;
    });
  }

  function cancelListOperation(showMessage = true) {
    if (busy !== 'select-all' && busy !== 'list') return;
    const selectingAll = busy === 'select-all';
    ++sequence;
    activeController?.abort();
    activeController = null;
    busy = '';
    if (showMessage) message(selectingAll ? '전체 선택을 취소했습니다.' : '폴더 조회를 취소했습니다.');
    updateView();
  }

  // Use the original path as a stable key. Renaming can change NAS sort order
  // between pages, but should never skip a file or mount a whole book at once.
  function snapshotPage(snapshot, path, offset) {
    const { keys, listed } = snapshot;
    const page = keys.slice(offset, offset + PAGE_LIMIT).map(key => listed.get(key));
    return { path, offset, entries: page, total: keys.length, nextOffset: offset + page.length };
  }

  async function loadDirectory(path, append = false) {
    if (busy === 'select-all' || busy === 'list') cancelListOperation(false);
    if (!visible || !authenticated || busy) return;
    const offset = append ? nextOffset : 0;
    if (!append) selected.clear();
    message();
    const operation = beginOperation('list');
    let loaded = false;
    try {
      const scan = append ? folderSnapshot : nameSync?.folder === path ? nameSync.snapshot : null;
      const data = scan
        ? snapshotPage(scan, path, offset)
        : await fileRequest('list', { path, offset, limit: PAGE_LIMIT }, { signal: operation.controller.signal });
      if (operation.generation !== sequence || operation.controller.signal.aborted) return;
      const page = directoryPage(data, path, offset);
      const combined = append ? [...entries, ...page.entries] : page.entries;
      entries = sortEntries(new Map(combined.map(entry => [entry.path, entry])).values());
      currentPath = path;
      total = page.total;
      nextOffset = page.nextOffset;
      folderSnapshot = nextOffset < total ? scan : null;
      if (!append) {
        searchQuery = '';
        selectionMode = false;
        importSheetOpen = false;
        $('nasSearchInput').value = '';
        $('nasBookName').value = basename(currentPath).slice(0, 100);
        window.scrollTo(0, 0);
      }
      renderDirectory();
      loaded = true;
    } catch (error) { if (operation.generation === sequence) handleError(error); }
    finally { finishOperation(operation); }
    if (loaded && operation.generation === sequence && path !== '/') runAction('nasFolderLoaded', { folder: path, endpoint });
  }

  function canSyncEpisodeNames() {
    return authenticated && !!sessionToken && !!csrfToken && !busy && !importInProgress &&
      (!sessionExpiresAt || Date.now() < sessionExpiresAt) && window.navigator?.onLine !== false;
  }

  function canSyncSharedCovers() { return canSyncEpisodeNames(); }

  // Folder navigation may run while a background TXT upload is in flight.
  // The library serializes automatic TXT uploads and title updates.
  function canUploadMissingTXT() {
    return authenticated && !!sessionToken && !!csrfToken && !importInProgress &&
      (!busy || busy === 'list') && (!sessionExpiresAt || Date.now() < sessionExpiresAt) &&
      window.navigator?.onLine !== false;
  }

  async function supportsMissingTXT() {
    if (!canUploadMissingTXT()) return false;
    const context = { endpoint, sequence, sessionToken };
    if (missingUploadHealth && missingUploadHealth.endpoint === endpoint && missingUploadHealth.time > Date.now() - 60000) return missingUploadHealth.available;
    let available = false;
    try {
      const response = await fetch(endpoint + '?health=1', {
        method: 'GET', cache: 'no-store', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(18000),
      });
      const info = await response.json();
      available = response.ok && info?.ok === true && info.uploadMissingTxt === true;
    } catch { available = false; }
    if (context.endpoint !== endpoint || context.sequence !== sequence || context.sessionToken !== sessionToken || !canUploadMissingTXT()) return false;
    missingUploadHealth = { endpoint, available, time: Date.now() };
    return available;
  }

  /** Find exactly one existing work folder by a verified normalized title.
   *  Never create a folder, and never pick between identical work names. */
  async function findMissingTXTOrigins(books) {
    if (!canUploadMissingTXT()) return null;
    if (!Array.isArray(books) || books.length < 1 || books.length > 100 ||
        books.some(book => typeof book !== 'string' || !book.trim() || [...book].length > 100)) throw failure('INVALID_REQUEST');
    const titleKey = value => window.TextviewEpisodeTitleModel?.titleKey?.(value) || '';
    const requested = [...new Set(books)];
    const keys = new Map(), matches = new Map(requested.map(book => [book, new Set()]));
    for (const book of requested) {
      const key = titleKey(book);
      if (!key) throw failure('INVALID_REQUEST');
      const grouped = keys.get(key) || [];
      grouped.push(book);
      keys.set(key, grouped);
    }
    const context = { endpoint, sequence, session: sessionToken };
    const current = () => context.endpoint === endpoint && context.sequence === sequence &&
      context.session === sessionToken && canUploadMissingTXT();
    for (const scope of SHARED_COVER_SCOPES) {
      let cursor = 0, total = 1, pages = 0;
      while (cursor < total) {
        if (!current()) return null;
        if (++pages > SHARED_COVER_SCOPE_LIMIT / PAGE_LIMIT) throw failure('INVALID_REQUEST');
        const data = await request('list', { path: scope, offset: cursor, limit: PAGE_LIMIT });
        if (!current()) return null;
        const page = directoryPage(data, scope, cursor);
        if (page.total > SHARED_COVER_SCOPE_LIMIT) throw failure('INVALID_REQUEST');
        for (const entry of page.entries) {
          if (entry.isDir !== true || parentPath(entry.path) !== scope ||
              basename(entry.path) !== entry.name || !sharedCoverSource({endpoint,folder:entry.path})) continue;
          for (const book of keys.get(titleKey(entry.name)) || []) matches.get(book)?.add(entry.path);
        }
        cursor = page.nextOffset;
        total = page.total;
      }
    }
    if (!current()) return null;
    const origins = [], ambiguous = [];
    for (const book of requested) {
      const paths = matches.get(book);
      if ((keys.get(titleKey(book)) || []).length !== 1 || paths.size > 1) ambiguous.push(book);
      else if (paths.size === 1) origins.push({ book, endpoint: context.endpoint, folder: [...paths][0] });
    }
    return { origins, ambiguous };
  }

  /** Return a verified full direct-child TXT inventory without writing to NAS. */
  async function listRemoteTXT(folder) {
    if (!canUploadMissingTXT() || !sharedCoverSource({ endpoint, folder })) return null;
    const context = { endpoint, sessionToken, csrfToken };
    const current = () => context.endpoint === endpoint && context.sessionToken === sessionToken &&
      context.csrfToken === csrfToken && canUploadMissingTXT();
    const names = [];
    let offset = 0, total = 1, pages = 0;
    while (offset < total) {
      if (!current()) return null;
      if (++pages > NAME_SYNC_MAX_ENTRIES / PAGE_LIMIT) throw failure('INVALID_REQUEST');
      const data = await request('list', { path: folder, offset, limit: PAGE_LIMIT });
      if (!current()) return null;
      const page = directoryPage(data, folder, offset);
      if (page.total > NAME_SYNC_MAX_ENTRIES) throw failure('INVALID_REQUEST');
      for (const item of page.entries) {
        if (!item.isDir && directChild(item.path, folder) && basename(item.path) === item.name) names.push(item.name);
      }
      offset = page.nextOffset;
      total = page.total;
    }
    return names;
  }

  /** Upload one UTF-8 TXT only when the server independently confirms it is absent. */
  async function uploadMissingTXT({ folder, book, name, text } = {}) {
    if (!canUploadMissingTXT() || !sharedCoverSource({ endpoint, folder })) return null;
    if (typeof book !== 'string' || !book.trim() || [...book].length > 100 ||
        typeof name !== 'string' || !/\.txt$/i.test(name) || /[\\/:*?"<>|\u0000-\u001f\u007f]/.test(name) ||
        name.startsWith('.') || /[. ]\.txt$/i.test(name) || typeof text !== 'string') throw failure('INVALID_REQUEST');
    const blob = new Blob([text], { type: 'application/octet-stream' });
    if (blob.size > MAX_FILE_BYTES || new TextEncoder().encode(name).length > 240) throw failure('TOO_LARGE');
    if (!crypto?.subtle) throw failure('INVALID_REQUEST', '보안 연결(HTTPS)에서만 NAS에 업로드할 수 있습니다.');
    const context = { endpoint, sessionToken, csrfToken };
    const current = () => context.endpoint === endpoint && context.sessionToken === sessionToken &&
      context.csrfToken === csrfToken && canUploadMissingTXT();
    const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))]
      .map(value => value.toString(16).padStart(2, '0')).join('');
    if (!current()) return null;
    let data;
    // Retry momentary per-IP rate-lock collisions, not genuine quotas.
    for (let attempt = 0; attempt < 3; attempt++) {
      if (!current()) return null;
      try {
        data = await request('upload_missing_txt', {}, { upload: { blob, folder, book, name, digest } });
        break;
      } catch (error) {
        if (error?.code !== 'RATE_LIMITED' || (error.retryAfter || 30) > 3 || attempt === 2) throw error;
        await new Promise(resolve => setTimeout(resolve, Math.max(1, error.retryAfter || 2) * 1000));
      }
    }
    if (!current()) return null;
    if (data.folder !== folder || data.name !== name || !['uploaded', 'exists'].includes(data.status)
        || (data.status === 'uploaded' && data.bytes !== blob.size)) throw failure('INVALID_REQUEST');
    return data;
  }


  async function findSharedCoverOrigins(books) {
    if (!canSyncSharedCovers()) return null;
    const titleKey = value => value.normalize('NFC').trim().replace(/\s+/g, ' ');
    if (!Array.isArray(books) || books.length > 100 || books.some(book => typeof book !== 'string' || !book.trim() ||
        book.length > 300 || /[\u0000-\u001f\u007f]/.test(book))) throw failure('INVALID_REQUEST');
    const requested = [...new Set(books)];
    const context = { sequence, session: sessionToken, endpoint };
    const current = () => context.sequence === sequence && context.session === sessionToken && context.endpoint === endpoint && canSyncSharedCovers();
    const matches = new Map(requested.map(book => [titleKey(book), new Set()]));
    const summary = { endpoint: context.endpoint, origins: [], ambiguous: [] };
    if (!requested.length) return summary;
    try {
      // Older imports predate stored NAS origins. Check this library's two direct
      // work-folder lists only; never guess a folder or recursively scan the NAS.
      for (const scope of SHARED_COVER_SCOPES) {
        let cursor = 0, count = 1, pages = 0;
        while (cursor < count) {
          if (!current()) return null;
          if (++pages > SHARED_COVER_SCOPE_LIMIT / PAGE_LIMIT) throw failure('INVALID_REQUEST');
          const data = await request('list', { path: scope, offset: cursor, limit: PAGE_LIMIT });
          if (!current()) return null;
          const page = directoryPage(data, scope, cursor);
          if (page.total > SHARED_COVER_SCOPE_LIMIT || page.entries.length > PAGE_LIMIT ||
              page.nextOffset > Math.min(page.total, cursor + PAGE_LIMIT)) throw failure('INVALID_REQUEST');
          for (const entry of page.entries) {
            if (entry.isDir !== true || parentPath(entry.path) !== scope || basename(entry.path) !== entry.name ||
                !sharedCoverSource({ endpoint: context.endpoint, folder: entry.path })) continue;
            matches.get(titleKey(entry.name))?.add(entry.path);
          }
          cursor = page.nextOffset;
          count = page.total;
        }
      }
      if (!current()) return null;
      for (const book of requested) {
        const folders = matches.get(titleKey(book));
        if (folders.size === 1) summary.origins.push({ book, endpoint: context.endpoint, folder: [...folders][0] });
        else if (folders.size > 1) summary.ambiguous.push(book);
      }
      return summary;
    } catch (error) {
      if (!current() || isCancelled(error)) return null;
      if (error?.code === 'SESSION_EXPIRED') { resetSession(); updateView(); }
      throw error;
    }
  }

  function sharedCoverSource(source) {
    const folder = source?.folder;
    return source?.endpoint === endpoint && typeof folder === 'string' && folder.length <= 4096 && folder.startsWith('/') &&
      !folder.endsWith('/') && !/[\\\u0000-\u001f\u007f]/.test(folder) &&
      folder.split('/').slice(1).every(part => part && part !== '.' && part !== '..') ? folder : null;
  }

  function isSharedCoverCurrent(cover, source) {
    const context = sharedCoverContexts.get(cover);
    return !!context && !!sharedCoverSource(source) && authenticated && !!sessionToken && !!csrfToken &&
      context.sequence === sequence && context.session === sessionToken && context.endpoint === endpoint && context.folder === source.folder &&
      (!sessionExpiresAt || Date.now() < sessionExpiresAt) && window.navigator?.onLine !== false;
  }

  async function getSharedCover(source, options = {}) {
    const folder = sharedCoverSource(source);
    if (!folder || !authenticated || !sessionToken || !csrfToken || (sessionExpiresAt && Date.now() >= sessionExpiresAt) || window.navigator?.onLine === false) throw failure('SESSION_EXPIRED');
    const revision = options?.revision;
    if (revision !== undefined && revision !== null && (typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision))) throw failure('INVALID_REQUEST');
    const context = { sequence, session: sessionToken, endpoint, folder };
    const key = endpoint + '\n' + folder + '\n' + (revision || '');
    if (busy === 'download' && sharedCoverRequests.has(key)) return sharedCoverRequests.get(key);
    const pending = (async () => {
      const data = await request('get_shared_cover', { folder, ...(revision ? { revision } : {}) }, { signal: downloadController?.signal, maxJSONBytes: 1500000 });
      if (context.sequence !== sequence || context.session !== sessionToken || context.endpoint !== endpoint || !authenticated ||
          (sessionExpiresAt && Date.now() >= sessionExpiresAt) || window.navigator?.onLine === false) throw failure('CANCELLED');
      if (data.folder !== undefined && data.folder !== folder) throw failure('INVALID_REQUEST');
      if (data.cover === null) return null;
      const cover = data.cover;
      const safeText = value => typeof value === 'string' && value.length <= 300 && !/[\u0000-\u001f\u007f]/.test(value);
      if (!cover || cover.schemaVersion !== 1 || !/^[a-f0-9]{64}$/.test(cover.revision || '') ||
          !safeText(cover.title) || !safeText(cover.author) || !safeText(cover.sourceName) ||
          !Number.isSafeInteger(cover.width) || cover.width < 1 || cover.width > 1536 ||
          !Number.isSafeInteger(cover.height) || cover.height < 1 || cover.height > 1536 ||
          cover.folder !== folder) throw failure('INVALID_REQUEST');
      if (cover.unchanged === true) {
        if (!revision || cover.revision !== revision || cover.imageDataURL !== undefined) throw failure('INVALID_REQUEST');
      } else if (typeof cover.imageDataURL !== 'string' || cover.imageDataURL.length > 1398136 || !cover.imageDataURL.startsWith('data:image/jpeg;base64,')) throw failure('INVALID_REQUEST');
      sharedCoverContexts.set(cover, context);
      return cover;
    })().catch(error => {
      if (error?.code === 'SESSION_EXPIRED' && context.sequence === sequence && context.session === sessionToken && context.endpoint === endpoint) {
        resetSession(); updateView();
      }
      throw error;
    });
    if (busy === 'download') sharedCoverRequests.set(key, pending);
    return pending;
  }
  function cancelNameSync() {
    if (!nameSync) return;
    const job = nameSync;
    nameSync = null;
    job.controller.abort();
    job.resume?.();
    $('nasTitleProgress').hidden = true;
  }

  function resumeNameSync() {
    if (!busy && nameSync?.resume) {
      const resume = nameSync.resume;
      nameSync.resume = null;
      resume();
    }
  }

  function directChild(path, folder) {
    if (typeof path !== 'string' || typeof folder !== 'string' || folder === '/' || !folder.startsWith('/') || folder.endsWith('/')) return false;
    if (!path.startsWith(folder + '/')) return false;
    const name = path.slice(folder.length + 1);
    return !!name && !/[\\/\u0000-\u001f\u007f]/.test(name) && name !== '.' && name !== '..' && /\.txt$/i.test(name);
  }

  async function supportsNameSync(operation, provider = 'series') {
    const supports = value => value.available && (provider === 'series' || value.providers.includes(provider));
    if (nameSyncHealth && nameSyncHealth.endpoint === endpoint && nameSyncHealth.time > Date.now() - 60000) return supports(nameSyncHealth);
    const controller = new AbortController();
    const signal = operation.controller.signal;
    const abort = () => controller.abort();
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) controller.abort();
    const timer = setTimeout(abort, 18000);
    try {
      const selectedEndpoint = endpoint;
      const response = await fetch(selectedEndpoint + '?health=1', {
        method: 'GET', credentials: 'omit', cache: 'no-store', redirect: 'error', signal: controller.signal,
      });
      const data = await response.json();
      if (operation !== nameSync || signal.aborted || selectedEndpoint !== endpoint) throw failure('CANCELLED');
      const available = response.ok && data?.ok === true && data.episodeRename === true;
      nameSyncHealth = { endpoint, available, providers: Array.isArray(data.episodeProviders) ? data.episodeProviders : [], time: Date.now() };
      return supports(nameSyncHealth);
    } catch (error) {
      if (signal.aborted || operation !== nameSync) throw failure('CANCELLED');
      if (error instanceof NASError) throw error;
      throw failure('NETWORK_ERROR');
    } finally { clearTimeout(timer); signal.removeEventListener('abort', abort); }
  }

  function remapSyncedEntries(results, folder, listed) {
    const mappings = new Map(results.filter(item => ['renamed', 'unchanged'].includes(item.status) &&
      directChild(item.oldPath, folder) && directChild(item.newPath, folder)).map(item => [item.oldPath, item.newPath]));
    if (!mappings.size) return;
    const remap = entry => {
      const path = mappings.get(entry.path);
      return path ? { ...entry, path, name: basename(path) } : entry;
    };
    for (const [oldPath, newPath] of mappings) {
      const entry = listed.get(oldPath);
      if (!entry || oldPath === newPath) continue;
      listed.set(oldPath, remap(entry));
    }
    if (currentPath !== folder) return;
    entries = entries.map(remap);
    const selection = [...selected.values()].map(remap);
    selected.clear();
    selection.forEach(entry => selected.set(entry.path, entry));
    if (!visible) return;
    // Keep rows, scroll and keyboard focus stable while the user is browsing.
    if (searchQuery.trim()) { renderDirectory(); return; }
    for (const row of $('nasFileList').querySelectorAll('.nas-txt-row')) {
      const input = row.querySelector('[data-nas-file]');
      const path = mappings.get(input ? input.dataset.nasFile : row.dataset.nasFilePath);
      if (!path) continue;
      if (input) {
        input.dataset.nasFile = path;
        input.setAttribute('aria-label', basename(path) + ' 선택');
      } else row.dataset.nasFilePath = path;
      row.querySelector('.nas-file-name').textContent = basename(path);
    }
  }

  async function syncEpisodeNames({ folder, productId, title, author, pages, provider = 'series', isValid } = {}) {
    const summary = { renamed: 0, unchanged: 0, skipped: 0, conflicts: 0, results: [] };
    if (nameSync || !canSyncEpisodeNames()) return null;
    const model = window.TextviewEpisodeTitleModel;
    const safeText = (value, empty = false) => typeof value === 'string' && (empty || !!value.trim()) && [...value].length <= 300 && !/[\u0000-\u001f\u007f]/.test(value);
    if (!model?.numberFor || typeof folder !== 'string' || folder === '/' || !folder.startsWith('/') || folder.endsWith('/') ||
        /[\u0000-\u001f\u007f]/.test(folder) || !/^[1-9][0-9]{0,11}$/.test(productId || '') || typeof productId !== 'string' ||
        !['series', 'novelpia'].includes(provider) || !safeText(title) || !safeText(author, true) || !Array.isArray(pages) || pages.length > 334 ||
        pages.some(page => !Number.isSafeInteger(page) || page < 1 || page > 334)) return { ...summary, error: 'INVALID_REQUEST' };
    const knownPages = new Set(pages);
    if (!knownPages.size) return summary;
    const operation = { controller: new AbortController(), folder, snapshot: null, resume: null, writing: null };
    nameSync = operation;
    const options = { signal: operation.controller.signal, nameJob: operation };
    const syncMessage = text => {
      if (nameSync !== operation) return;
      $('nasTitleProgress').textContent = text + ' · ' + title;
      $('nasTitleProgress').hidden = false;
    };
    syncMessage('회차 제목 확인 중');
    const check = () => {
      if (operation !== nameSync || options.signal.aborted || !authenticated ||
          window.navigator?.onLine === false) throw failure('CANCELLED');
    };
    // A user-initiated request gets the next turn. Never interrupt a write
    // mid-batch to navigate, since the server may already have renamed files.
    async function waitForTurn() {
      check();
      while (busy) {
        await new Promise(resolve => { operation.resume = resolve; });
        check();
      }
      if (isValid && !isValid()) throw failure('CANCELLED');
    }
    try {
      if (!await supportsNameSync(operation, provider)) {
        return { ...summary, unsupported: true };
      }
      const candidates = new Map();
      const listed = new Map();
      let cursor = 0, directoryTotal = 1, pageCount = 0;
      while (cursor < directoryTotal) {
        await waitForTurn();
        if (++pageCount > NAME_SYNC_MAX_ENTRIES / PAGE_LIMIT) throw failure('INVALID_REQUEST');
        const data = await request('list', { path: folder, offset: cursor, limit: PAGE_LIMIT }, options);
        check();
        const page = directoryPage(data, folder, cursor);
        if (page.total > NAME_SYNC_MAX_ENTRIES) throw failure('INVALID_REQUEST');
        for (const entry of page.entries) {
          if (parentPath(entry.path) === folder && basename(entry.path) === entry.name) listed.set(entry.path, entry);
          if (!entry.isDir && directChild(entry.path, folder) && basename(entry.path) === entry.name) candidates.set(entry.path, entry);
        }
        cursor = page.nextOffset;
        directoryTotal = page.total;
        syncMessage(`파일 목록 확인 중 · ${Math.min(cursor, directoryTotal)} / ${directoryTotal}`);
      }
      await waitForTurn();
      operation.snapshot = { listed, keys: [...listed.keys()] };
      if (currentPath === folder && nextOffset < total) {
        const shown = new Set(entries.map(entry => entry.path));
        const remaining = operation.snapshot.keys.filter(key => !shown.has(key));
        folderSnapshot = remaining.length ? { listed, keys: [...shown, ...remaining] } : null;
        nextOffset = shown.size;
        total = shown.size + remaining.length;
        if (visible) updateControls();
      }
      const byNumber = new Map();
      for (const entry of candidates.values()) {
        const number = model.numberFor(entry.name, title);
        const named = number ? null : model.namedFor?.(entry.name, title);
        const found = number || named?.number;
        if (!found) continue;
        const group = byNumber.get(found) || [];
        group.push({ entry, number: found, numeric: !!number });
        byNumber.set(found, group);
      }
      const groups = new Map();
      for (const [number, sameNumber] of byNumber) {
        if (!knownPages.has(Math.ceil(number / 30))) continue;
        const numeric = sameNumber.filter(item => item.numeric);
        if (sameNumber.length !== 1) { summary.skipped += numeric.length; continue; }
        if (!numeric.length) { summary.unchanged++; continue; }
        const page = Math.ceil(number / 30);
        const group = groups.get(page) || [];
        group.push(numeric[0]);
        groups.set(page, group);
      }
      const candidateCount = [...groups.values()].reduce((sum, items) => sum + items.length, 0);
      let processed = 0;
      for (const [page, items] of groups) {
        await waitForTurn();
        syncMessage(`회차 제목 반영 중 · ${processed} / ${candidateCount}`);
        const allowed = new Map(items.map(item => [item.entry.path, item.number]));
        // A write is sent once. A lost response is reconciled by a later folder scan.
        operation.writing = request('sync_episode_names', {
          folder, paths: [...allowed.keys()], productId, page, expectedTitle: title, expectedAuthor: author,
          ...(provider === 'series' ? {} : { provider }),
        }, options);
        const data = await operation.writing;
        check();
        if ((data.provider === undefined ? 'series' : data.provider) !== provider || data.folder !== folder || data.productId !== productId || data.page !== page || !Array.isArray(data.results) || data.results.length > items.length) throw failure('INVALID_REQUEST');
        const seen = new Set();
        const accepted = [];
        for (const item of data.results) {
          if (!item || !allowed.has(item.oldPath) || seen.has(item.oldPath) || item.number !== allowed.get(item.oldPath) ||
              !['renamed', 'unchanged', 'conflict', 'missing', 'skipped'].includes(item.status) ||
              (['renamed', 'unchanged'].includes(item.status) && !directChild(item.newPath, folder))) throw failure('INVALID_REQUEST');
          if (['renamed', 'unchanged'].includes(item.status) && model.namedFor && model.namedFor(basename(item.newPath), title)?.number !== item.number) throw failure('INVALID_REQUEST');
          seen.add(item.oldPath);
          accepted.push({ oldPath: item.oldPath, newPath: item.newPath, number: item.number, status: item.status });
        }
        for (const item of accepted) {
          if (item.status === 'renamed') summary.renamed++;
          else if (item.status === 'unchanged') summary.unchanged++;
          else { summary.skipped++; if (item.status === 'conflict') summary.conflicts++; }
        }
        summary.skipped += items.length - seen.size;
        summary.results.push(...accepted);
        remapSyncedEntries(accepted, folder, listed);
        operation.writing = null;
        processed += items.length;
      }
      return summary;
    } catch (error) {
      if (operation !== nameSync) return { ...summary, cancelled: true };
      if (error?.code === 'SESSION_EXPIRED') { resetSession(); updateView(); }
      return { ...summary, error: error?.code || 'NETWORK_ERROR', cancelled: isCancelled(error) };
    } finally {
      if (nameSync === operation) {
        nameSync = null;
        $('nasTitleProgress').hidden = true;
      }
    }
  }

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function filteredEntries() {
    const query = searchQuery.trim().toLocaleLowerCase();
    return entries.filter(entry => !query || entry.name.toLocaleLowerCase().includes(query));
  }
  function entryMeta(entry) {
    let modified = '';
    if (Number.isFinite(entry.modifiedAt) && entry.modifiedAt > 0) {
      const date = new Date(entry.modifiedAt);
      const yesterday = new Date(); yesterday.setDate(yesterday.getDate() - 1);
      modified = date.toDateString() === new Date().toDateString() ? '오늘' : date.toDateString() === yesterday.toDateString() ? '어제' : `${date.getMonth() + 1}.${date.getDate()}`;
    }
    if (entry.isDir) return modified;
    return (modified ? modified + ' · ' : '') + displaySize(entry.size) + (eligible(entry) ? '' : ' · 32 MB 초과');
  }
  function syncImportSheet() {
    $('nasImportSheet').hidden = !importSheetOpen;
    screen.classList.toggle('is-sheet-open', importSheetOpen);
    $('nasLocationLayer').hidden = !locationMenuOpen;
    $('nasLocationCapsule').setAttribute('aria-expanded', String(locationMenuOpen));
    screen.classList.toggle('is-location-open', locationMenuOpen);
    document.body.classList.toggle('nas-sheet-open', visible && (importSheetOpen || locationMenuOpen));
    $('nasBrowserView').inert = importSheetOpen || locationMenuOpen;
    $('nasMessage').inert = importSheetOpen || locationMenuOpen;
    screen.querySelector('.nas-header').inert = importSheetOpen || locationMenuOpen;
    $('nasImportDock').hidden = !authenticated || !selected.size || importSheetOpen || locationMenuOpen;
  }
  function openImportSheet() {
    if (busy || !authenticated || !ready || !selected.size) return;
    importReturnFocus = document.activeElement;
    importSheetOpen = true;
    syncImportSheet();
    updateControls();
    $('nasBookName').focus({ preventScroll: true });
  }
  function closeImportSheet() {
    if (busy) return;
    importSheetOpen = false;
    syncImportSheet();
    if (importReturnFocus?.isConnected) importReturnFocus.focus({ preventScroll: true });
    importReturnFocus = null;
  }
  function openLocationMenu() {
    if (busy || !authenticated || selectionMode || importSheetOpen) return;
    locationReturnFocus = document.activeElement;
    locationMenuOpen = true;
    syncImportSheet();
    $('nasLocationClose').focus({ preventScroll: true });
  }
  function closeLocationMenu() {
    if (busy) return;
    locationMenuOpen = false;
    syncImportSheet();
    if (locationReturnFocus?.isConnected) locationReturnFocus.focus({ preventScroll: true });
    locationReturnFocus = null;
  }
  async function toggleSelectAll(checked) {
    if (busy) return;
    const available = filteredEntries().filter(eligible);
    if (!checked) {
      available.forEach(entry => selected.delete(entry.path));
      updateControls();
      return;
    }
    if (nextOffset >= total) {
      available.forEach(entry => selected.set(entry.path, entry));
      updateControls();
      return;
    }
    if (!visible || !authenticated) return;
    const path = currentPath;
    const query = searchQuery.trim().toLocaleLowerCase();
    const candidates = new Map(entries.map(entry => [entry.path, entry]));
    let cursor = nextOffset;
    let directoryTotal = total;
    message();
    const operation = beginOperation('select-all');
    try {
      while (cursor < directoryTotal) {
        $('nasListLoading').textContent = `전체 선택 목록 확인 중 · ${cursor} / ${directoryTotal}`;
        const data = folderSnapshot ? snapshotPage(folderSnapshot, path, cursor)
          : await fileRequest('list', { path, offset: cursor, limit: PAGE_LIMIT }, { signal: operation.controller.signal });
        if (operation.generation !== sequence || operation.controller.signal.aborted || !visible || !authenticated || currentPath !== path) return;
        const page = directoryPage(data, path, cursor);
        page.entries.forEach(entry => candidates.set(entry.path, entry));
        cursor = page.nextOffset;
        directoryTotal = page.total;
      }
      // Keep the original selection until every page succeeds; cancellation is atomic.
      entries = sortEntries(candidates.values());
      folderSnapshot = null;
      total = directoryTotal;
      nextOffset = cursor;
      entries.filter(entry => eligible(entry) && (!query || entry.name.toLocaleLowerCase().includes(query)))
        .forEach(entry => selected.set(entry.path, entry));
      renderDirectory();
    } catch (error) { if (operation.generation === sequence) handleError(error); }
    finally { finishOperation(operation); }
  }
  function stopApprovalCountdown() {
    if (approvalCountdownTimer) { clearInterval(approvalCountdownTimer); approvalCountdownTimer = 0; }
  }
  function updateApprovalCountdown() {
    const seconds = Math.max(0, Math.ceil((approvalDeadline - Date.now()) / 1000));
    $('nasApprovalCountdown').textContent = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
  }

  function renderDirectory() {
    $('nasFolderTitle').textContent = currentPath === '/' ? 'NAS' : basename(currentPath);
    const breadcrumbs = [];
    let accumulated = '';
    const parts = [{ name: 'NAS', path: '/' }, ...currentPath.split('/').filter(Boolean).map(name => { accumulated += '/' + name; return { name, path: accumulated }; })];
    parts.forEach((part, index) => {
      const crumb = element('button', 'nas-breadcrumb');
      crumb.innerHTML = icon(index ? 'folder' : 'nas');
      crumb.appendChild(element('span', '', part.name));
      crumb.type = 'button';
      crumb.dataset.nasPath = part.path;
      if (index === parts.length - 1) crumb.setAttribute('aria-current', 'location');
      breadcrumbs.push(crumb);
    });
    $('nasBreadcrumbs').replaceChildren(...breadcrumbs);
    const shown = filteredEntries();
    const rows = shown.map(entry => {
      const row = element(entry.isDir || !selectionMode ? 'button' : 'label', 'nas-file-row' + (entry.isDir ? ' nas-folder-row' : ' nas-txt-row'));
      if (entry.isDir) { row.type = 'button'; row.dataset.nasPath = entry.path; }
      else if (!selectionMode) { row.type = 'button'; row.dataset.nasAction = 'select-file'; row.dataset.nasFilePath = entry.path; row.disabled = !!busy || !eligible(entry); }
      if (entry.isDir) { const arrow = element('span', 'nas-file-arrow'); arrow.innerHTML = icon('next'); row.appendChild(arrow); }
      else if (selectionMode) {
        const check = element('span', 'nas-file-check');
        const input = element('input');
        input.type = 'checkbox'; input.dataset.nasFile = entry.path; input.checked = selected.has(entry.path);
        input.disabled = !!busy || !eligible(entry); input.setAttribute('aria-label', entry.name + ' 선택');
        const circle = element('span', 'nas-check-circle'); circle.setAttribute('aria-hidden', 'true'); circle.innerHTML = icon('check');
        check.append(input, circle); row.appendChild(check);
      }
      const art = element('span', 'nas-file-icon');
      art.innerHTML = icon(entry.isDir ? 'folder' : 'file');
      const copy = element('span', 'nas-file-copy');
      copy.appendChild(element('span', 'nas-file-name', entry.name));
      const meta = entryMeta(entry);
      if (meta) copy.appendChild(element('span', 'nas-file-meta', meta));
      row.append(art, copy);
      row.classList.toggle('is-unavailable', !entry.isDir && !eligible(entry));
      row.classList.toggle('is-selected', selected.has(entry.path));
      return row;
    });
    $('nasFileList').replaceChildren(...rows);
    const files = shown.filter(entry => !entry.isDir).length;
    const folders = shown.length - files;
    const counts = [folders && `폴더 ${folders}개`, files && `TXT ${files}개`].filter(Boolean);
    $('nasListCount').textContent = searchQuery.trim() ? `검색 결과 ${shown.length}개`
      : (nextOffset < total ? '불러온 ' : '') + (counts.join(' · ') || '항목 없음');
    $('nasEmpty').hidden = !!shown.length || busy === 'list';
    $('nasEmptyText').textContent = searchQuery.trim() ? '검색 결과가 없습니다.' : currentPath === '/' ? '접근할 수 있는 공유 폴더가 없습니다.' : '이 폴더에 TXT 파일이 없습니다.';
    $('nasMore').hidden = nextOffset >= total;
    updateControls();
  }

  function updateControls() {
    const locked = !!busy;
    const selectingAll = busy === 'select-all';
    const entryByPath = new Map(entries.map(entry => [entry.path, entry]));
    $('nasLoginButton').disabled = locked;
    $('nasLoginButton').textContent = busy === 'login' ? '로그인 중…' : busy === 'connect' ? '연결 중…' : busy === 'approval-cancel' ? '요청 종료 중…' : '로그인';
    ['nasUsername', 'nasPassword', 'nasOtp', 'nasRetry'].forEach(id => { $(id).disabled = locked; });
    $('nasReveal').disabled = locked;
    $('nasSort').disabled = locked;
    screen.querySelectorAll('[data-nas-auth-mode]').forEach(button => {
      const checked = button.dataset.nasAuthMode === authMode;
      button.disabled = locked;
      button.setAttribute('aria-pressed', String(checked));
    });
    $('nasApprovalCancel').disabled = !approvalPending;
    $('nasLogout').disabled = locked && !selectingAll;
    $('nasBookName').disabled = locked;
    $('nasDownloadButton').disabled = !ready || !authenticated || locked || !selected.size || !$('nasBookName').value.trim();
    $('nasDownloadButton').querySelector('span').textContent = busy === 'download' ? '가져오는 중…' : '보관함에 추가';
    const bytes = [...selected.values()].reduce((sum, item) => sum + (Number(item.size) || 0), 0);
    $('nasSelectionCount').textContent = `TXT ${selected.size}개` + (bytes ? ' · ' + displaySize(bytes) : '');
    $('nasImportCapsuleText').textContent = `${selected.size}개 보관함에 가져오기`;
    $('nasImportCapsule').disabled = !ready || locked || !selected.size;
    $('nasLocationCapsule').disabled = locked;
    $('nasLocationClose').disabled = locked;
    screen.querySelector('.nas-location-backdrop').disabled = locked;
    $('nasLocationLabel').textContent = currentPath === '/' ? 'NAS' : basename(currentPath);
    $('nasBackButton').setAttribute('aria-label', authenticated && currentPath !== '/' && !comicContext ? '상위 폴더' : '뒤로');
    $('nasBackButton').disabled = busy === 'download';
    $('nasHome').disabled = busy === 'download';
    $('nasSelectModeToggle').disabled = locked || (!entries.some(eligible) && nextOffset >= total);
    $('nasSelectionDone').disabled = locked;
    $('nasImportClose').disabled = locked;
    screen.querySelector('.nas-sheet-backdrop').disabled = locked;
    $('nasSearchInput').disabled = busy === 'download' || selectingAll;
    $('nasSearchClear').hidden = !searchQuery;
    $('nasSearchClear').disabled = busy === 'download' || selectingAll;
    $('nasSelectedTitle').textContent = `${selected.size}개 선택`;
    $('nasLocationCapsule').setAttribute('aria-label', $('nasLocationLabel').textContent + ' · 위치 및 연결 메뉴');
    screen.querySelectorAll('[data-nas-path], [data-nas-action="refresh"], [data-nas-action="up"]').forEach(button => { button.disabled = locked && !selectingAll; });
    $('nasMore').disabled = locked;
    screen.querySelectorAll('[data-nas-action="select-file"]').forEach(button => {
      const entry = entryByPath.get(button.dataset.nasFilePath);
      button.disabled = locked || !eligible(entry || { isDir: true });
    });
    screen.querySelectorAll('[data-nas-file]').forEach(input => {
      const entry = entryByPath.get(input.dataset.nasFile);
      input.disabled = locked || !eligible(entry || { isDir: true });
      input.checked = selected.has(input.dataset.nasFile);
      input.closest('.nas-file-row').classList.toggle('is-selected', input.checked);
    });
    const available = filteredEntries().filter(eligible);
    const selectedVisible = available.filter(entry => selected.has(entry.path)).length;
    allSelected = !!available.length && selectedVisible === available.length && nextOffset >= total;
    $('nasHeaderSelectAll').disabled = !selectingAll && (locked || (!available.length && nextOffset >= total));
    $('nasHeaderSelectAll').textContent = selectingAll ? '선택 취소' : allSelected ? '선택 해제' : '전체 선택';
    $('nasMore').textContent = busy === 'list' ? '불러오는 중…' : '더 보기';
    $('nasEmpty').hidden = !!filteredEntries().length || busy === 'list' || selectingAll;
    $('nasBrowserView').setAttribute('aria-busy', String(busy === 'list' || selectingAll));
    $('nasListLoading').hidden = busy !== 'list' && !selectingAll;
    if (!selectingAll) $('nasListLoading').textContent = '폴더를 불러오는 중…';
    $('nasCancel').disabled = importInProgress;
    $('nasImportDock').hidden = !authenticated || !selected.size || importSheetOpen || locationMenuOpen;
    $('nasLocationDock').hidden = !authenticated || selectionMode;
  }

  function updateView() {
    resumeNameSync();
    if (transferWasActive && busy !== 'download') {
      importSheetOpen = false;
      selectionMode = selected.size > 0;
      renderDirectory();
    }
    transferWasActive = busy === 'download';
    if (!authenticated) { selectionMode = false; importSheetOpen = false; locationMenuOpen = false; }
    screen.dataset.view = authenticated ? 'browser' : approvalPending ? 'approval' : 'login';
    screen.classList.toggle('is-selecting', authenticated && selectionMode);
    $('nasLoginView').hidden = authenticated;
    $('nasBrowserView').hidden = !authenticated;
    $('nasBackButton').hidden = authenticated && selectionMode;
    $('nasHeaderSelectAll').hidden = !authenticated || !selectionMode;
    $('nasSelectModeToggle').hidden = !authenticated || selectionMode;
    $('nasSelectionDone').hidden = !authenticated || !selectionMode;
    $('nasHome').hidden = !authenticated || selectionMode || currentPath === '/';
    $('nasRefresh').hidden = !authenticated || selectionMode;
    $('nasSelectedTitle').hidden = !authenticated || !selectionMode;
    $('nasLoginTitle').textContent = approvalPending ? '로그인 승인' : 'NAS 로그인';
    if (!authenticated && !approvalPending && authMode === 'otp' && $('nasOtpField').hidden) setOtpOpen(true);
    $('nasSearch').hidden = !authenticated;
    $('nasLogout').hidden = !authenticated;
    $('nasLoginForm').hidden = approvalPending;
    $('nasApprovalPanel').hidden = !approvalPending;
    $('nasLoginNote').hidden = approvalPending;
    $('nasConnectionLabel').textContent = approvalPending ? '승인 대기' : busy === 'connect' || busy === 'login' ? '연결 중' : authenticated ? '연결됨' : '연결 안 됨';
    $('nasConnectionLabel').classList.toggle('is-connected', authenticated);
    syncImportSheet();
    if (visible) { const color = document.querySelector('meta[name="theme-color"]'); if (color) color.content = authenticated ? '#08090b' : '#111214'; }
    if (approvalPending && visible) {
      updateApprovalCountdown();
      if (!approvalCountdownTimer) approvalCountdownTimer = setInterval(updateApprovalCountdown, 1000);
    } else stopApprovalCountdown();
    updateControls();
  }

  function filenameFromHeader(header, fallback) {
    let name = fallback;
    if (header) { try { name = decodeURIComponent(header); } catch (_) { /* Use the selected filename when the header is invalid. */ } }
    name = String(name).replace(/[\x00-\x1f\x7f]/g, '').split(/[\\/]/).pop().trim();
    return /\.txt$/i.test(name) ? name : fallback;
  }
  function resultCount(value) { return Array.isArray(value) ? value.length : Math.max(0, Number(value) || 0); }
  function resultText(result, interrupted) {
    const pieces = [];
    if (interrupted) pieces.push('가져오기를 중단했습니다.');
    if (result.added) pieces.push(`${result.added}개 파일을 보관함에 추가했습니다.`);
    if (result.skipped) pieces.push(`${result.skipped}개 파일은 이미 서재에 있습니다.`);
    if (result.failed) pieces.push(`${result.failed}개 파일을 가져오지 못했습니다.`);
    return pieces.join(' ') || (interrupted ? '가져오기를 중단했습니다.' : '가져온 파일이 없습니다.');
  }

  async function downloadSelected() {
    if (busy || !visible || !authenticated || !ready || !selected.size) return;
    if (typeof api.actions.importDownloaded !== 'function') { message('보관함을 준비하지 못했습니다. 앱을 다시 열어 주세요.', 'error'); return; }
    const bookName = $('nasBookName').value.trim();
    if (!bookName) { $('nasBookName').focus(); return; }
    const pendingWrite = nameSync?.folder === currentPath ? nameSync.writing : null;
    const origin = { endpoint, folder: currentPath };
    const controller = new AbortController();
    downloadController = controller;
    busy = 'download';
    importInProgress = false;
    message();
    $('nasTransferProgress').hidden = false;
    $('nasDownloadProgress').max = selected.size;
    $('nasDownloadProgress').value = 0;
    const result = { added: 0, skipped: 0, failed: 0 };
    const coverWarnings = new Set();
    sharedCoverRequests.clear();
    let completed = 0;
    let interrupted = false;
    let downloadError = null;
    updateView();
    try {
      if (pendingWrite) {
        $('nasTransferStatus').textContent = '변경된 파일 이름 확인 중…';
        await pendingWrite;
        if (controller.signal.aborted || !authenticated) throw failure('CANCELLED');
      }
      // Selection paths now reflect the result of the last rename batch.
      const files = [...selected.values()];
      for (let index = 0; index < files.length; index++) {
        if (controller.signal.aborted) throw failure('CANCELLED');
        const entry = files[index];
        if (Number(entry.size) > MAX_FILE_BYTES) throw failure('TOO_LARGE');
        importInProgress = false;
        $('nasTransferStatus').textContent = `다운로드 중 · ${index + 1} / ${files.length}`;
        $('nasTransferFilename').textContent = entry.name;
        updateControls();
        const data = await fileRequest('download', { path: entry.path }, {
          signal: controller.signal, binary: true,
          onProgress: bytes => { $('nasDownloadProgress').value = index + Math.min(.94, Number(entry.size) > 0 ? bytes / Number(entry.size) * .94 : 0); },
          onRetryWait: remaining => { $('nasTransferStatus').textContent = remaining ? `NAS 요청 대기 중 · ${remaining}초 후 계속` : `다운로드 중 · ${index + 1} / ${files.length}`; },
        });
        if (controller.signal.aborted) throw failure('CANCELLED');
        const file = new File([data.buffer], filenameFromHeader(data.filename, entry.name), { type: 'text/plain' });
        importInProgress = true;
        $('nasTransferStatus').textContent = `서재에 추가 중 · ${index + 1} / ${files.length}`;
        updateControls();
        const imported = await api.actions.importDownloaded([file], bookName, origin);
        if (!imported || typeof imported !== 'object') throw failure('INVALID_REQUEST', '서재에 추가한 결과를 확인하지 못했습니다.');
        const added = resultCount(imported.added), skipped = resultCount(imported.skipped), failed = resultCount(imported.failed);
        result.added += added;
        result.skipped += skipped;
        result.failed += failed;
        if (typeof imported.coverWarning === 'string' && imported.coverWarning) coverWarnings.add(imported.coverWarning);
        if (failed || (!added && !skipped)) {
          if (!failed) result.failed++;
          throw failure('INVALID_REQUEST', '서재에 저장하지 못했습니다. 선택한 파일을 유지했습니다.');
        }
        completed++;
        selected.delete(entry.path);
        $('nasDownloadProgress').value = index + 1;
        importInProgress = false;
      }
    } catch (error) {
      interrupted = true;
      if (!isCancelled(error)) downloadError = error;
      if (error?.code === 'SESSION_EXPIRED') resetSession();
    } finally {
      importInProgress = false;
      downloadController = null;
      sharedCoverRequests.clear();
      busy = '';
      $('nasTransferProgress').hidden = true;
      $('nasTransferFilename').textContent = '';
      updateView();
      scheduleIdle();
      const summary = [resultText(result, interrupted), ...coverWarnings].join(' ');
      if (visible) message((downloadError ? downloadError.message + ' ' : '') + summary, downloadError || result.failed ? 'error' : 'success', result.added > 0 || result.skipped > 0);
      else if (completed || downloadError) notify((downloadError ? downloadError.message + ' ' : '') + summary);
    }
  }

  async function logout() {
    if (busy === 'select-all') cancelListOperation(false);
    if (busy) return;
    const operation = beginOperation('logout');
    const pending = sessionToken && csrfToken ? request('logout', {}, { signal: operation.controller.signal }) : Promise.resolve();
    resetSession();
    clearSecrets(true);
    setOtpOpen(false);
    $('nasBookName').value = '내 책';
    renderDirectory();
    updateView();
    try { await pending; }
    catch (error) { if (operation.generation === sequence && !isCancelled(error) && error?.code !== 'SESSION_EXPIRED') notify('NAS 연결을 기기에서 해제했습니다.'); }
    finally {
      if (operation.generation === sequence) {
        finishOperation(operation);
        if (visible) { message('로그아웃했습니다.'); void connectAfterLogout(); }
      }
    }
  }
  async function connectAfterLogout() {
    const operation = beginOperation('connect');
    try { await ensureBootstrap(operation.controller.signal, operation.generation); }
    catch (error) { if (operation.generation === sequence) handleError(error); }
    finally { finishOperation(operation); }
  }

  function render(data = {}) { ready = Boolean(data.ready); updateView(); }
  function show() {
    comicContext = null;
    showConnection();
  }
  function showConnection() {
    if (visible) { updateView(); return; }
    visible = true;
    screen.hidden = false;
    document.body.classList.add('nas-visible');
    const color = document.querySelector('meta[name="theme-color"]');
    previousThemeColor = color?.content || null;
    if (color) color.content = authenticated ? '#08090b' : '#111214';
    window.scrollTo(0, savedScroll);
    updateView();
    void connect();
  }
  function hide() {
    const leavingRequest = !!busy;
    if (visible) savedScroll = window.scrollY;
    if (approvalPending) void cancelApproval(false);
    visible = false;
    comicContext = null;
    ++sequence;
    activeController?.abort();
    activeController = null;
    bootstrapPromise = null;
    downloadController?.abort();
    if (!downloadController) busy = '';
    resumeNameSync();
    if (leavingRequest || idleTimer || pendingConnected) scheduleIdle();
    clearSecrets();
    importSheetOpen = false;
    locationMenuOpen = false;
    stopApprovalCountdown();
    syncImportSheet();
    screen.hidden = true;
    document.body.classList.remove('nas-visible');
    const color = document.querySelector('meta[name="theme-color"]');
    if (color && previousThemeColor) color.content = previousThemeColor;
  }

  function setEndpoint(value) {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.username || url.password || url.search || url.hash) {
      throw new Error('로컬 테스트 주소만 사용할 수 있습니다.');
    }
    if (busy) throw new Error('진행 중인 요청을 먼저 끝내 주세요.');
    endpoint = url.href;
    nameSyncHealth = null;
    missingUploadHealth = null;
    resetSession();
    clearSecrets(true);
    setOtpOpen(false);
    renderDirectory();
    updateView();
    if (visible) void connect();
  }

  $('nasLoginForm').addEventListener('submit', login);
  $('nasOtp').addEventListener('input', event => { event.target.value = event.target.value.replace(/[^0-9]/g, '').slice(0, 6); });
  $('nasBookName').addEventListener('input', updateControls);
  $('nasSearchInput').addEventListener('input', event => { if (busy === 'select-all') cancelListOperation(false); searchQuery = event.target.value; renderDirectory(); });
  $('nasSort').addEventListener('change', event => {
    sortMode = event.target.value;
    entries = sortEntries(entries);
    renderDirectory();
  });
  screen.addEventListener('change', event => {
    const input = event.target.closest('[data-nas-file]');
    if (!input || busy) return;
    const entry = entries.find(item => item.path === input.dataset.nasFile);
    if (!entry || !eligible(entry)) return;
    if (input.checked) selected.set(entry.path, entry);
    else selected.delete(entry.path);
    updateControls();
  });
  screen.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button || !screen.contains(button) || button.disabled) return;
    if (button.dataset.nasAuthMode) {
      if (!busy && button.dataset.nasAuthMode !== authMode) setAuthMode(button.dataset.nasAuthMode);
      return;
    }
    if (button.dataset.nasPath) { if (locationMenuOpen) closeLocationMenu(); void loadDirectory(button.dataset.nasPath); return; }
    switch (button.dataset.nasAction) {
      case 'back': if (!comicContext && authenticated && currentPath !== '/') void loadDirectory(parentPath(currentPath)); else runAction('showHome'); break;
      case 'home': runAction('showHome'); break;
      case 'shelf': runAction('showShelf'); break;
      case 'reveal': revealPassword($('nasPassword').type === 'password'); break;
      case 'retry': void connect(); break;
      case 'refresh': void loadDirectory(currentPath); break;
      case 'up': void loadDirectory(parentPath(currentPath)); break;
      case 'more': void loadDirectory(currentPath, true); break;
      case 'select': if (!busy) { selectionMode = true; renderDirectory(); updateView(); } break;
      case 'select-file': {
        const entry = entries.find(item => item.path === button.dataset.nasFilePath);
        if (busy || !entry || !eligible(entry)) break;
        selectionMode = true; selected.set(entry.path, entry); renderDirectory(); updateView(); break;
      }
      case 'selection-done': if (!busy) { selectionMode = false; renderDirectory(); updateView(); } break;
      case 'select-all': if (busy === 'select-all') cancelListOperation(); else void toggleSelectAll(!allSelected); break;
      case 'clear-search': searchQuery = ''; $('nasSearchInput').value = ''; renderDirectory(); $('nasSearchInput').focus(); break;
      case 'open-import': openImportSheet(); break;
      case 'close-import': closeImportSheet(); break;
      case 'open-location': openLocationMenu(); break;
      case 'close-location': closeLocationMenu(); break;
      case 'download': void downloadSelected(); break;
      case 'cancel': if (!importInProgress) downloadController?.abort(); break;
      case 'logout': if (locationMenuOpen) closeLocationMenu(); void logout(); break;
      case 'approval-cancel': void cancelApproval(); break;
    }
  });
  screen.querySelector('.nas-auth-modes').addEventListener('keydown', event => {
    if (busy || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    setAuthMode(authMode === 'approval' ? 'otp' : 'approval');
    screen.querySelector('[data-nas-auth-mode][aria-pressed="true"]')?.focus();
  });
  screen.addEventListener('keydown', event => {
    if (event.key === 'Escape' && (busy === 'select-all' || busy === 'list')) { cancelListOperation(); event.preventDefault(); return; }
    if (event.key === 'Escape' && !busy) {
      if (locationMenuOpen) closeLocationMenu();
      else if (importSheetOpen) closeImportSheet();
      else if (selectionMode) { selectionMode = false; renderDirectory(); updateView(); }
      else if (searchQuery) { searchQuery = ''; $('nasSearchInput').value = ''; renderDirectory(); }
      event.preventDefault();
    }
    if (event.key === 'Tab' && locationMenuOpen) {
      const items = [$('nasLocationClose'), ...$('nasBreadcrumbs').querySelectorAll('button'), $('nasLogout')].filter(item => !item.disabled && !item.hidden);
      if (event.shiftKey && document.activeElement === items[0]) { event.preventDefault(); items[items.length - 1].focus(); }
      else if (!event.shiftKey && document.activeElement === items[items.length - 1]) { event.preventDefault(); items[0].focus(); }
    }
    if (event.key === 'Tab' && importSheetOpen) {
      const items = [$('nasImportClose'), $('nasBookName'), busy === 'download' ? $('nasCancel') : $('nasDownloadButton')].filter(item => !item.disabled && !item.hidden);
      if (!items.length) return;
      if (event.shiftKey && document.activeElement === items[0]) { event.preventDefault(); items[items.length - 1].focus(); }
      else if (!event.shiftKey && document.activeElement === items[items.length - 1]) { event.preventDefault(); items[0].focus(); }
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && $('nasPassword').type === 'text') revealPassword(false);
    if (document.visibilityState === 'visible' && visible && approvalPending) approvalWake?.();
  });
  renderDirectory();
  render();
})();
