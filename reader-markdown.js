// Novel TXT keeps its original whitespace. Only the reading view gets markup.
(() => {
  'use strict';
  const models = new WeakMap();
  const tags = { '*': 'em', '**': 'strong', '~~': 'del' };
  // Web novel chapter numbers often follow the marker directly, e.g. #001 or ##002화.
  const block = /^ {0,3}(?:(#{1,6})(?:[ \t]+(?=\S)|(?=\d+(?:[^0-9a-zA-Z_]|$)))|>[ \t]?|(-{3,})[ \t]*$)/;
  const inline = /\\[\\*~#>!\-]|!\[([^\]\r\n]{0,500})\]\((https:\/\/(?:[^\s()<>\\]|\([^\s()<>\\]*\))+)\)|\*+|~{2,}/gi;

  function imageURL(value) {
    try {
      const url = new URL(value);
      if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
    } catch { /* Keep invalid image syntax as ordinary text. */ }
    return '';
  }

  // Pair markers on the same line. Unpaired markers and spaced stars used as
  // scene breaks remain literal. Only a fixed set of DOM tags can be created.
  function tokensFor(line) {
    const tokens = [], stack = [];
    for (const match of line.matchAll(inline)) {
      const [mark, alt, url] = match;
      const start = match.index, end = start + mark.length;
      if (mark[0] === '\\') {
        tokens.push({ start, end: start + 1, escape: true });
      } else if (url) {
        const src = imageURL(url);
        if (src) tokens.push({ start, end, src, alt });
      } else if (tags[mark] || mark === '***') {
        const open = stack[stack.length - 1];
        if (open?.mark === mark && start > open.end && !/\s/.test(line[start - 1])) {
          open.paired = true;
          stack.pop();
          tokens.push({ start, end, close: mark === '***' ? 2 : 1 });
        } else if (end < line.length && !/\s/.test(line[end])) {
          const token = { start, end, mark };
          tokens.push(token);
          stack.push(token);
        }
      }
      if (tokens.length > 10000) return [];
    }
    return tokens.filter(token => !token.mark || token.paired);
  }

  function render(reader, source) {
    // Avoid allocating a DOM element per line for large plain-text novels.
    if (!/(?:^ {0,3}(?:#{1,6}[ \t0-9]|>|---)|\*|~~|!\[|\\[\\#>\-])/m.test(source)) {
      reader.textContent = source;
      return;
    }
    const fragment = document.createDocumentFragment(), spans = [];
    let length = 0;
    function record(node, raw) {
      spans.push({ node, raw, start: length });
      length += node.nodeType === Node.TEXT_NODE ? node.length : 1;
    }
    function text(parent, start, end) {
      if (end <= start) return;
      const node = document.createTextNode(source.slice(start, end));
      parent.appendChild(node);
      record(node, start);
    }
    function element(parent, tag) {
      const child = document.createElement(tag);
      parent.appendChild(child);
      return child;
    }
    function format(parent, line, base, tokens) {
      let cursor = base;
      for (const token of tokens) {
        text(parent, cursor, base + token.start);
        cursor = base + token.end;
        if (token.src) {
          const img = element(parent, 'img');
          img.alt = token.alt || '삽화';
          img.loading = 'lazy';
          img.referrerPolicy = 'no-referrer';
          img.draggable = false;
          img.src = token.src;
          record(img, base + token.start);
        } else if (token.close) {
          for (let n = 0; n < token.close; n++) parent = parent.parentNode;
        } else if (token.paired) {
          parent = token.mark === '***' ? element(element(parent, 'strong'), 'em')
            : element(parent, tags[token.mark]);
        }
      }
      text(parent, cursor, base + line.length);
    }

    let pending = 0;
    for (const match of source.matchAll(/([^\r\n]*)(?:\r\n?|\n|$)/g)) {
      const line = match[1], start = match.index;
      const prefix = block.exec(line);
      const skip = prefix?.[0].length || 0;
      const body = line.slice(skip);
      const tokens = /[*~!\\]/.test(body) ? tokensFor(body) : [];
      if (!prefix && !tokens.length) continue;
      text(fragment, pending, start);
      if (prefix?.[2]) {
        record(element(fragment, 'hr'), start);
      } else {
        const tag = prefix?.[1] ? 'h' + prefix[1].length : 'blockquote';
        const parent = prefix ? element(fragment, tag) : fragment;
        format(parent, body, start + skip, tokens);
        if (prefix && !body) record(parent, start);
      }
      // A block supplies its own line ending. Keep blank lines around it.
      pending = start + (prefix ? match[0].length : line.length);
      if (spans.length > 50000) { reader.textContent = source; return; }
    }
    if (!spans.length) { reader.textContent = source; return; }
    text(fragment, pending, source.length);
    reader.replaceChildren(fragment);

    // Search in rendered characters for column layout, then translate the
    // chosen character back to a UTF-16 offset in the unmodified editor text.
    function locate(offset) {
      let low = 0, high = spans.length;
      while (low + 1 < high) {
        const mid = (low + high) >> 1;
        if (spans[mid].start <= offset) low = mid;
        else high = mid;
      }
      const span = spans[low], index = offset - span.start;
      return { node: span.node, index, raw: span.raw + index };
    }
    models.set(reader.firstChild, { length, source, locate });
  }

  window.TextviewMarkdown = { render, modelFor: reader => models.get(reader?.firstChild) };
})();
