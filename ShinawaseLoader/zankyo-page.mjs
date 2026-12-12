// Translate the flat markup emitted by the original Electron sidebar templates.
// No CSS, script, URL or event attribute is evaluated.
function legacyMarkup(source, buttons, prefix) {
  const children = [];
  const entity = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', '#39': "'" };
  const tokens = /<(h[1-6]|p|div|span|button)((?:\s+(?:class|style|id|type)=(?:"[^"<>]*"|'[^'<>]*'))*)\s*>([^<]*)<\/\1\s*>|<br\s*\/?>|([^<]+)/iyu;
  while (tokens.lastIndex < source.length) {
    const match = tokens.exec(source);
    if (!match || children.length >= 128) throw new Error('electron_mod_requires_port: unsupported sidebar markup');
    const tag = match[1]?.toLowerCase();
    const text = (match[3] ?? match[4] ?? '').trim().replace(/&(amp|quot|apos|lt|gt|nbsp|#39);/gu, (_, key) => entity[key]);
    if (!text) continue;
    if (tag === 'button') {
      const action = prefix + buttons.length;
      const id = /\sid=["']([^"']+)["']/iu.exec(match[2])?.[1];
      buttons.push({ id, action, onclick: null });
      children.push({ kind: 'button', text, action });
    } else children.push({ kind: tag?.startsWith('h') ? 'heading' : 'text', text });
  }
  return { kind: 'column', children };
}

export function registerLegacyPage(ui, page, context) {
  const id = page.id || 'main';
  let buttons = [], cleanup, remove, stop, closed = false, revision = 0, body;
  const update = (value, markup) => {
    if (closed) return;
    const source = String(value ?? '');
    if (source.length > 32768) throw new Error('legacy_sidebar_too_large');
    const next = [];
    body = markup ? legacyMarkup(source, next, 'legacy/' + id + '/' + (++revision) + '/')
      : { kind: 'text', text: source };
    if (remove) remove = ui.page(id, { label: page.label, body });
    buttons = next;
  };
  const root = {
    dataset: Object.create(null),
    set textContent(value) { update(value, false); },
    set innerHTML(value) { update(value, true); },
    querySelector(selector) {
      if (selector === 'button') return buttons[0] ?? null;
      if (selector.startsWith('#')) return buttons.find(button => button.id === selector.slice(1)) ?? null;
      throw new Error('electron_mod_requires_port: unsupported sidebar selector');
    },
  };
  const close = () => {
    if (closed) return;
    closed = true;
    stop?.();
    try { cleanup?.(); } finally { remove?.(); buttons = []; }
  };
  try {
    if (typeof page.render === 'function') {
      if (page.render.constructor.name === 'AsyncFunction') throw new Error('electron_mod_requires_port: async render');
      const result = page.render(root, context);
      if (typeof result === 'function') cleanup = result;
    } else if (typeof page.html === 'string') root.innerHTML = page.html;
    if (!body || buttons.some(button => typeof button.onclick !== 'function')) {
      throw new Error('electron_mod_requires_port: sidebar requires native controls');
    }
    stop = ui.onAction(action => buttons.find(button => button.action === action)?.onclick?.());
    remove = ui.page(id, { label: page.label, body });
    return close;
  } catch (error) {
    close();
    throw error;
  }
}

/** Native page lifecycle shared by external Mods. */
export function createPage(ui, { id = 'main', label, render, action }) {
  let closed = false, pending = Promise.resolve(), error = '', previous = '', remove;
  const refresh = () => {
    if (closed) return;
    const body = { kind: 'column', children: [
      ...(error ? [{ kind: 'text', text: error, tone: 'error' }] : []),
      render(),
    ] };
    const next = JSON.stringify(body);
    if (next !== previous) { remove = ui.page(id, { label, body }); previous = next; }
  };
  const stop = ui.onAction((name, fields = {}) => {
    pending = pending.catch(() => {}).then(async () => {
      if (closed) return;
      error = '';
      try { await action(name, fields); }
      catch (failure) { error = String(failure.message || failure).slice(0, 2048); }
      refresh();
    });
    return pending;
  });
  refresh();
  return {
    refresh,
    error(message) { error = String(message); refresh(); },
    close() { closed = true; stop(); remove?.(); },
  };
}
