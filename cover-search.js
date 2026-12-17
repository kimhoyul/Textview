'use strict';
(() => {
  const DEFAULT_ENDPOINT = 'https://chhc007.synology.me:9444/textview-nas/api.php';
  const UPDATE_MESSAGE = 'NAS 표지 검색 기능을 사용할 수 없습니다. NAS 서버 연결과 검색 파일을 확인해 주세요.';
  const cache = new Map();
  let endpoint = '';
  const mainContext = { session: null, bootstrap: null };
  const metadataContext = { session: null, bootstrap: null };
  let health = null;
  let nextLibraryRequest = 0;
  let libraryQueue = Promise.resolve();

  function clearSeriesCache() {
    for (const [key, value] of cache) if (value.results.some(result => ['series', 'novelpia'].includes(result.provider))) cache.delete(key);
  }

  function searchProvider(id) {
    return /^(series|novelpia):[1-9][0-9]{0,11}$/.exec(typeof id === 'string' ? id : '')?.[1] || null;
  }

  function validThumbnail(value, provider) {
    if (typeof value !== 'string' || value.length > 4096 || /[\u0000-\u0020\u007f]/.test(value)) return false;
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.username || url.password || url.hash || (url.port && url.port !== '443')) return false;
      return provider === 'series' ? url.hostname === 'comicthumb-phinf.pstatic.net'
        : provider === 'novelpia' && url.hostname === 'images.novelpia.com' && url.pathname.startsWith('/imagebox/cover/');
    } catch { return false; }
  }

  function getEndpoint() {
    const selected = window.TextviewNAS?.getGatewayEndpoint?.() || window.TextviewNAS?.getEndpoint?.() || DEFAULT_ENDPOINT;
    if (selected !== endpoint) {
      endpoint = selected;
      mainContext.session = mainContext.bootstrap = null;
      metadataContext.session = metadataContext.bootstrap = null;
      health = null;
      cache.clear();
    }
    return endpoint;
  }

  async function fetchTimed(url, options = {}) {
    try { return await fetch(url, { ...options, credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(25000) }); }
    catch { throw new Error('표지 검색에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.'); }
  }

  async function supportsSeries() {
    const url = getEndpoint();
    if (health && health.time > Date.now() - 60000) return health.available;
    const mark = (available, issue = '', direct = false) => {
      health = { time: Date.now(), available, issue, direct };
      return available;
    };
    let response;
    try {
      response = await fetchTimed(url + '?health=1');
    } catch {
      return mark(false, 'NAS 표지 검색 서버에 연결하지 못했습니다. NAS 접속 주소, HTTPS 및 외부 접속 상태를 확인해 주세요.');
    }
    if (!response.ok) return mark(false,
      `NAS 표지 검색 서버가 상태 확인을 거부했습니다 (HTTP ${response.status}). NAS 연결 주소와 서버 설정을 확인해 주세요.`);
    let body;
    try { body = await response.json(); }
    catch { return mark(false, 'NAS 표지 검색 서버가 올바른 JSON 상태 정보를 보내지 않았습니다. NAS api.php를 확인해 주세요.'); }
    if (body?.ok !== true) return mark(false, 'NAS 표지 검색 상태 정보가 올바르지 않습니다. NAS api.php를 확인해 주세요.');
    if (body.coverSearch !== true) return mark(false,
      body.curl === false
        ? 'NAS 서버에서 PHP cURL 확장이 비활성화되어 표지를 검색하지 못합니다.'
        : 'NAS의 표지 검색 기능이 비활성화되어 있습니다. cover-search.php와 PHP DOM 설정을 확인해 주세요.');
    return mark(true, '', body.novelpiaDirectSearch === true);
  }

  async function gateway(action, payload = {}, image = false, retry = true, context = mainContext) {
    const url = getEndpoint();
    if (action !== 'bootstrap' && !context.session) {
      if (!context.bootstrap) context.bootstrap = gateway('bootstrap', {}, false, true, context).then(data => {
        if (typeof data.sessionToken !== 'string' || !/^[A-Za-z0-9,-]{22,128}$/.test(data.sessionToken) || typeof data.csrfToken !== 'string' || !/^[a-f0-9]{64}$/.test(data.csrfToken)) throw new Error(UPDATE_MESSAGE);
        context.session = { token: data.sessionToken, csrf: data.csrfToken };
      }).finally(() => { context.bootstrap = null; });
      await context.bootstrap;
    }
    const headers = { 'Content-Type': 'application/json' };
    if (action !== 'bootstrap') {
      headers.Authorization = 'Bearer ' + context.session.token;
      headers['X-CSRF-Token'] = context.session.csrf;
    }
    const response = await fetchTimed(url, { method: 'POST', headers, body: JSON.stringify({ action, ...payload }) });
    if (image && response.ok) {
      const blob = await response.blob();
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(blob.type) || !blob.size || blob.size > 5 * 1024 * 1024) throw new Error('표지 이미지를 가져오지 못했습니다. 다른 표지를 선택해 주세요.');
      return new File([blob], '표지.' + (blob.type === 'image/png' ? 'png' : blob.type === 'image/webp' ? 'webp' : 'jpg'), { type: blob.type });
    }
    let data;
    try { data = await response.json(); } catch { throw new Error(UPDATE_MESSAGE); }
    if (!response.ok || data.ok !== true) {
      if (data.error?.code === 'SESSION_EXPIRED' && retry && action !== 'bootstrap') {
        context.session = null;
        if (context === mainContext) clearSeriesCache();
        if (image) throw new Error('표지 선택 시간이 지났습니다. 다시 검색해 주세요.');
        return gateway(action, payload, image, false, context);
      }
      if (data.error?.code === 'COVER_TOKEN_EXPIRED' && context === mainContext) clearSeriesCache();
      if (data.error?.code === 'COVER_DIRECT_UNAVAILABLE') {
        throw Object.assign(new Error('NAS가 노벨피아 작품 정보를 불러오지 못했습니다. 공식 페이지에서 작품을 확인하고 직접 연결할 수 있습니다.'), { code: data.error.code });
      }
      throw new Error(typeof data.error?.message === 'string' ? data.error.message : UPDATE_MESSAGE);
    }
    return data;
  }

  function searchLibrary(query) {
    const pending = libraryQueue.catch(() => {}).then(async () => {
      const delay = Math.max(0, nextLibraryRequest - Date.now());
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      nextLibraryRequest = Date.now() + 1000;
      const response = await fetchTimed('https://openlibrary.org/search.json?q=' + encodeURIComponent(query) + '&limit=12&fields=key,title,author_name,cover_i');
      if (!response.ok) throw new Error('표지 검색에 연결하지 못했습니다. 잠시 후 다시 검색해 주세요.');
      const data = await response.json();
      if (!Array.isArray(data.docs)) throw new Error('표지 검색 결과를 읽지 못했습니다. 다시 검색해 주세요.');
      const seen = new Set();
      return data.docs.filter(item => Number.isSafeInteger(item.cover_i) && item.cover_i > 0 && typeof item.title === 'string' && !seen.has(item.cover_i) && seen.add(item.cover_i)).map(item => ({
        id: 'openlibrary:' + item.cover_i, title: item.title, author: Array.isArray(item.author_name) ? item.author_name.filter(name => typeof name === 'string').join(', ') : '',
        thumbnailUrl: 'https://covers.openlibrary.org/b/id/' + item.cover_i + '-M.jpg?default=false', sourceName: 'Open Library', provider: 'openlibrary'
      }));
    });
    libraryQueue = pending;
    return pending;
  }

  function normalizeQuery(query) {
    if (typeof query !== 'string') throw new Error('작품 이름을 입력해 주세요.');
    query = query.trim().normalize('NFC');
    if (!query || [...query].length > 100 || /[\u0000-\u001f\u007f]/.test(query)) throw new Error('작품 이름을 100자 이내로 입력해 주세요.');
    return query;
  }

  function directNovelId(query) {
    if (typeof query !== 'string') return null;
    query = query.trim();
    const id = /^(?:novelpia:)?([1-9][0-9]{0,11})$/i.exec(query);
    if (id) return id[1];
    try {
      const url = new URL(query);
      if (url.protocol !== 'https:' || !['novelpia.com', 'www.novelpia.com'].includes(url.hostname)
          || url.username || url.password || url.port) return null;
      return /^\/novel\/([1-9][0-9]{0,11})\/?$/.exec(url.pathname)?.[1] || null;
    } catch { return null; }
  }

  function directNovelURL(query) {
    const id = directNovelId(query);
    return id ? 'https://novelpia.com/novel/' + id : '';
  }

  function gatewayResults(rows, selectedEndpoint) {
    return rows.flatMap(item => {
      const provider = searchProvider(item?.id);
      if (!provider || typeof item.title !== 'string' || !item.title.trim()) return [];
      const hasCover = typeof item.token === 'string' && /^[a-f0-9]{48}$/.test(item.token)
        && validThumbnail(item.thumbnailUrl, provider);
      // A real public Novelpia work can be shown even if it has no usable cover.
      if (!hasCover && provider !== 'novelpia') return [];
      return [{ ...item, provider, endpoint: selectedEndpoint, token: hasCover ? item.token : null,
        thumbnailUrl: hasCover ? item.thumbnailUrl : '', metadataOnly: !hasCover }];
    }).slice(0, 24);
  }

  function titleKey(value) {
    return String(value).normalize('NFC').replace(/\s+/g, '').replace(/[.。]$/u, '').toLocaleLowerCase('ko');
  }

  async function search(query) {
    const directId = directNovelId(query);
    query = directId ? 'novelpia:' + directId : normalizeQuery(query).replace(/\s+/g, ' ');
    const selectedEndpoint = getEndpoint();
    const key = selectedEndpoint + '\n' + query;
    const saved = cache.get(key);
    if (saved?.results.length && saved.time > Date.now() - 60000) return saved.results;
    const available = await supportsSeries();
    if (directId && (!available || !health?.direct)) {
      throw new Error(!available ? (health?.issue || UPDATE_MESSAGE) : '작품 주소·번호 검색을 사용하려면 NAS의 검색 파일을 업데이트해 주세요.');
    }
    let results = [];
    let primaryError = null;
    if (available) {
      try {
        const data = await gateway('cover_search', { query });
        if (!Array.isArray(data.results)) throw new Error(UPDATE_MESSAGE);
        if (selectedEndpoint !== getEndpoint()) throw new Error('NAS 연결 주소가 바뀌었습니다. 다시 검색해 주세요.');
        results = gatewayResults(data.results, selectedEndpoint);
        if (directId) results = results.filter(item => item.id === 'novelpia:' + directId);
        else results.sort((a, b) => Number(titleKey(b.title) === titleKey(query)) - Number(titleKey(a.title) === titleKey(query)));
        clearSeriesCache();
      } catch (error) { primaryError = error; }
    }
    // A work number is Novelpia-specific, never send it to unrelated catalogues.
    if (directId) {
      if (results.length) return results;
      // The public episode API has independent parsing and a separate session.
      // It must confirm the exact provider and id before supplying a work.
      if ((!primaryError || primaryError.code === 'COVER_DIRECT_UNAVAILABLE') && selectedEndpoint === getEndpoint() && window.TextviewEpisodeTitles?.getPage) {
        try {
          const page = await window.TextviewEpisodeTitles.getPage(directId, 1, 'novelpia');
          if (selectedEndpoint === getEndpoint() && page?.provider === 'novelpia' && page.productId === directId
              && typeof page.title === 'string' && page.title.trim()) {
            return [{ id: 'novelpia:' + directId, provider: 'novelpia', title: page.title.trim(),
              author: page.author, sourceName: '노벨피아', metadataOnly: true, thumbnailUrl: '', token: null }];
          }
        } catch { /* Keep the original cover lookup error. */ }
      }
      throw primaryError || new Error('작품 번호에 해당하는 공개 정보를 불러오지 못했습니다.');
    }
    if (!results.length) {
      try { results = await searchLibrary(query); }
      catch (error) { throw primaryError || new Error(!available ? (health?.issue || UPDATE_MESSAGE) : error.message); }
    }
    if (!results.length && (!available || primaryError)) throw primaryError || new Error(health?.issue || UPDATE_MESSAGE);
    if (results.length) {
      if (cache.size >= 20) cache.delete(cache.keys().next().value);
      cache.set(key, { time: Date.now(), results });
    }
    return results;
  }

  // Background attribution has a separate anonymous gateway session. Its
  // searches must not replace the tokens belonging to an open cover picker.
  async function lookup(query) {
    query = normalizeQuery(query);
    const available = await supportsSeries();
    let results = [];
    let primaryError = null;
    const metadata = rows => rows.filter(item => item && typeof item.title === 'string').map(item => ({
      ...(searchProvider(item.id) ? { id: item.id, provider: searchProvider(item.id) } : {}),
      title: item.title,
      author: Array.isArray(item.author) ? item.author.filter(name => typeof name === 'string').join(', ') : typeof item.author === 'string' ? item.author : '',
      sourceName: typeof item.sourceName === 'string' ? item.sourceName : ''
    })).filter(item => item.title.trim());
    if (available) {
      try {
        const data = await gateway('cover_search', { query }, false, true, metadataContext);
        if (!Array.isArray(data.results)) throw new Error(UPDATE_MESSAGE);
        results = metadata(data.results);
      } catch (error) { primaryError = error; }
    }
    if (!results.length) {
      try { results = metadata(await searchLibrary(query)); }
      catch (error) { throw primaryError || new Error(!available ? (health?.issue || UPDATE_MESSAGE) : error.message); }
    }
    if (!results.length && (!available || primaryError)) throw primaryError || new Error(health?.issue || UPDATE_MESSAGE);
    return results;
  }

  async function getImage(result) {
    if (searchProvider(result?.id) === result?.provider && ['series', 'novelpia'].includes(result.provider) && result.endpoint === getEndpoint() && /^[a-f0-9]{48}$/.test(result.token || '')) return gateway('cover_download', { token: result.token }, true);
    const match = /^openlibrary:([0-9]{1,15})$/.exec(result?.id || '');
    if (result?.provider !== 'openlibrary' || !match) throw new Error('표지를 다시 검색하고 선택해 주세요.');
    const response = await fetchTimed('https://covers.openlibrary.org/b/id/' + match[1] + '-L.jpg?default=false');
    const blob = await response.blob();
    if (!response.ok || !['image/jpeg', 'image/png', 'image/webp'].includes(blob.type) || !blob.size || blob.size > 5 * 1024 * 1024) throw new Error('표지 이미지를 가져오지 못했습니다. 다른 표지를 선택해 주세요.');
    return new File([blob], '표지-' + match[1] + '.jpg', { type: blob.type });
  }

  window.TextviewCoverSearch = { search, getImage, lookup, directNovelURL };
})();
