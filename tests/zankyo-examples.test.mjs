import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { createPage } from '../ShinawaseLoader/zankyo-page.mjs';
import { createMediaRelay } from '../ShinawaseLoader/zankyo-media.mjs';
import { ZankyoProviders } from '../ShinawaseLoader/zankyo-providers.mjs';
import { ZankyoMods } from '../ShinawaseLoader/zankyo-mods.mjs';

const require = createRequire(import.meta.url);
const entry = name => require(`../examples/${name}/echomod/zankyo/mod.cjs`);
const flatten = node => node ? [node, ...(node.children || []).flatMap(flatten)] : [];
const originalFetch = globalThis.fetch;
const track = { sequence: 1, title: 'Test Song', artist: 'Artist', metadata: { album: 'Album' }, durationSeconds: 180,
  mvTrack: { id: 'Local:1', title: 'Test Song', artist: 'Artist', durationSeconds: 180 } };

function fixture(id) {
  const root = mkdtempSync(join(tmpdir(), 'shinawase-port-'));
  let settings = {}, media = structuredClone(track), action, screen;
  const calls = [], providers = new Map(), intervals = new Map(), relays = [];
  const ncm = { cloudsearch: async () => ({ body: { code: 200, result: { songCount: 1, songs: [{
    id: 1, name: 'Test Song', ar: [{ name: 'Artist' }], al: { name: 'Album' }, dt: 180000,
  }] } } }), song_url_v1: async () => ({ body: { data: [{ url: 'https://media.test/audio', type: 'mp3', br: 320000 }] } }) };
  const ctx = {
    id, config: {}, dataRoot: root,
    settings: { get: () => structuredClone(settings), set: patch => structuredClone(settings = { ...settings, ...patch }) },
    timers: { setInterval: callback => { const key = {}; intervals.set(key, callback); return key; },
      clearInterval: key => intervals.delete(key) },
    importDependency: name => {
      assert.equal(name, '@neteasecloudmusicapienhanced/api');
      return ncm;
    },
    zankyo: {
      providers: { plugin: `shinawase.${id}`, register: async (kind, id, _, handlers) => providers.set(`${kind}/${id}`, handlers) },
      media: { createRelay: async () => { const relay = await createMediaRelay(); relays.push(relay); return relay; } },
      settings: { set: async patch => calls.push(['settings.set', patch]) },
      core: async (method, input) => {
        calls.push([method, input]);
        if (method === 'media.current') return structuredClone(media);
        if (method === 'lyrics.search') return providers.get(`lyrics/${input.source.provider}`).lookup({
          track: input.track, signal: AbortSignal.timeout(1000), automatic: false,
        });
        return null;
      },
      call: async (method, input) => { calls.push([method, input]); return { enabled: input?.enabled }; },
      ui: {
        createPage: descriptor => createPage({
          onAction: handler => { action = handler; return () => { action = null; }; },
          page: (_, value) => { screen = value.body; return () => { screen = null; }; },
        }, descriptor),
        choosePath: async () => [join(root, 'sample.mp4')],
        openUrl: async url => calls.push(['openUrl', url]),
      },
    },
  };
  return {
    ctx, root, providers, calls, relays, intervals, ncm,
    action: (name, fields) => action(name, fields), nodes: () => flatten(screen),
    settings: () => settings, media: value => { media = value; },
    close() { for (const relay of relays) relay.close(); rmSync(root, { recursive: true, force: true }); },
  };
}

test('Streaming external entry searches, submits stable queue references and resolves a credentialed relay', async t => {
  const f = fixture('echo.community-streaming');
  let disposed;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const address = new URL(url);
    if (address.hostname === 'media.test') {
      assert.equal(init.headers.Cookie, 'secret-cookie');
      return new Response('audio', { status: 206, headers: { 'Content-Range': 'bytes 0-4/5' } });
    }
    assert.equal(address.hostname, 'music.163.com');
    return new Response(JSON.stringify({ code: 200, songs: [{ id: 1, name: 'Test Song',
      artists: [{ name: 'Artist' }], album: { name: 'Album' }, duration: 180000 }] }));
  });
  try {
    disposed = await entry('ECHO-Streaming').activate(f.ctx);
    assert.equal(f.providers.size >= 8, true);
    await f.action('search', { 'stream-query': 'Test Song' });
    assert.ok(f.nodes().some(node => node.text?.includes('Test Song')));
    await f.action('play/0');
    const queue = f.calls.find(([method]) => method === 'queue.submit')[1];
    assert.equal(queue.tracks[0].source.plugin, 'shinawase.echo.community-streaming');
    assert.equal(queue.tracks[0].track.providerTrackId, '1');
    assert.equal(JSON.stringify(queue).includes('url'), false);
    await f.action('save-account', { 'stream-cookie': 'secret-cookie' });
    assert.equal(f.settings().accounts.netease.cookie, 'secret-cookie');
    assert.equal(JSON.stringify(f.nodes()).includes('secret-cookie'), false);
    const resolved = await f.providers.get('sources/netease').resolve({ providerTrackId: '1', signal: AbortSignal.timeout(2000) });
    assert.equal(resolved.title, 'Test Song');
    assert.equal(resolved.lyricsProvider, 'netease');
    const relayUrl = resolved.url;
    const response = await originalFetch(relayUrl, { headers: { Range: 'bytes=0-4' } });
    assert.equal(await response.text(), 'audio');
    disposed(); disposed = null;
    assert.equal(f.nodes().length, 0);
    assert.equal(f.intervals.size, 0);
    await assert.rejects(originalFetch(relayUrl));
  } finally { disposed?.(); f.close(); }
});

test('MV external session binds a local candidate, serves ranges and retires video on deactivate', async () => {
  const f = fixture('echo.mv');
  let disposed;
  try {
    writeFileSync(join(f.root, 'sample.mp4'), 'video-data');
    disposed = await entry('ECHO-MV').activate(f.ctx);
    await f.action('local');
    const handlers = f.providers.get('mv/network');
    const status = await handlers.status();
    assert.equal(status.video.trackId, 'Local:1');
    assert.match(status.video.url, /^http:\/\/127\.0\.0\.1:\d+\/mv-[a-f0-9]{48}\.mp4$/u);
    assert.equal(await (await originalFetch(status.video.url, { headers: { Range: 'bytes=2-5' } })).text(), 'deo-');
    await assert.rejects(handlers.select({ trackId: 'Local:other', candidateId: 'x' }), /曲目/);
    await handlers.deactivate();
    assert.equal((await handlers.status()).video, null);
    assert.equal((await originalFetch(status.video.url)).status, 404);
    disposed(); disposed = null;
    assert.equal(f.intervals.size, 0);
    assert.equal(f.nodes().length, 0);
  } finally { disposed?.(); f.close(); }
});

test('lyrics external entry retains full preview, applies the captured sequence and remembers choices', async t => {
  const f = fixture('echo.lyrics-match-whitebox');
  let disposed;
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(new URL(url).hostname, 'lrclib.net');
    return new Response(JSON.stringify([{ id: 123, trackName: 'Test Song', artistName: 'Artist', albumName: 'Album',
      duration: 180, syncedLyrics: '[00:01.00]Test lyrics', plainLyrics: 'Test lyrics', instrumental: false }]));
  });
  try {
    disposed = await entry('ECHO-LyricsMatchWhitebox').activate(f.ctx);
    assert.equal(f.providers.size, 5);
    await f.action('source/lrclib');
    await f.action('search', {});
    assert.ok(f.nodes().some(node => node.text?.includes('[00:01.00]Test lyrics')));
    await f.action('remember');
    const apply = f.calls.find(([method]) => method === 'lyrics.applyProvider')[1];
    assert.equal(apply.expectedSequence, 1);
    assert.equal(apply.lyrics.syncedLyrics, '[00:01.00]Test lyrics');
    assert.equal(Object.keys(f.settings().choices).length, 1);
    assert.equal(JSON.stringify(f.settings().choices).includes('Test lyrics'), false);
    f.media({ ...track, sequence: 2, title: 'Other song' });
    await f.action('refresh');
    const before = f.calls.filter(([method]) => method === 'lyrics.applyProvider').length;
    await f.action('apply');
    assert.equal(f.calls.filter(([method]) => method === 'lyrics.applyProvider').length, before);
    assert.ok(f.nodes().some(node => node.tone === 'error'));
    disposed(); disposed = null;
    assert.equal(f.intervals.size, 0);
  } finally { disposed?.(); f.close(); }
});

test('provider callbacks can call Core while the polling loop continues; close aborts pending callbacks', async () => {
  const pending = [];
  let respond;
  const root = mkdtempSync(join(tmpdir(), 'shinawase-provider-'));
  const session = { connected: true, call: async (method, params) => {
    if (method === 'providers.poll') return pending.splice(0);
    if (method === 'core.call') {
      if (params.method === 'outer') return new Promise(resolve => {
        respond = resolve; pending.push({ owner: 'fixture', id: 1, method: 'contribution.search', input: { id: 'test' } });
      });
      return 'nested-core-result';
    }
    if (method === 'providers.reply') { respond(params.result); return null; }
    return [];
  } };
  const mods = new ZankyoMods(session);
  try {
    writeFileSync(join(root, 'entry.js'), "await echoExternalMod.zankyo.providers.register('sources','test',{title:'Test'},{search:async()=>({nested:await echoExternalMod.zankyo.core('inner')})});");
    await mods.sync([{ id: 'fixture', manifest: { zankyo: { entry: 'entry.js' } }, directory: root, config: {}, enabled: true }]);
    const core = session.call('core.call', { method: 'outer' });
    await mods.providerEvents();
    assert.deepEqual(await core, { nested: 'nested-core-result' });
    const providers = new ZankyoProviders(async () => {});
    await providers.register('sources', 'stall', { title: 'Stall' }, { search: async () => new Promise(() => {}) });
    const callback = providers.dispatch({ method: 'contribution.search', input: { id: 'stall' } });
    providers.close();
    await assert.rejects(callback);
  } finally { await mods.close(); rmSync(root, { recursive: true, force: true }); }
});

test('CJS package dependencies reload after edits, including recovery from a failed module', async () => {
  const root = mkdtempSync(join(tmpdir(), 'shinawase-modules-'));
  const calls = [];
  const mods = new ZankyoMods({ connected: false, call: async (method, params) => { calls.push([method, params]); return []; } });
  const pkg = { id: 'modules', manifest: { zankyo: { entry: 'entry.js' } }, directory: root, config: {}, enabled: true };
  try {
    writeFileSync(join(root, 'entry.js'), "const mod=await echoExternalMod.importModule('child.cjs'); await echoExternalMod.zankyo.core('value',mod);");
    writeFileSync(join(root, 'child.cjs'), 'module.exports={version:1};');
    assert.equal((await mods.sync([pkg]))[0].state, 'loaded');
    writeFileSync(join(root, 'child.cjs'), 'module.exports={version:3};');
    await mods.sync([pkg]);
    assert.equal(calls.filter(([method]) => method === 'core.call').at(-1)[1].input.version, 3, 'same-size edit');
    writeFileSync(join(root, 'child.cjs'), 'throw new Error("broken module");');
    assert.equal((await mods.sync([pkg]))[0].state, 'error');
    const before = calls.length;
    assert.equal((await mods.sync([pkg]))[0].state, 'error');
    assert.equal(calls.length, before, 'a failed dependency is not run again until it changes');
    writeFileSync(join(root, 'child.cjs'), 'module.exports={version:2};');
    assert.equal((await mods.sync([pkg]))[0].state, 'loaded');
    assert.equal(calls.filter(([method]) => method === 'core.call').at(-1)[1].input.version, 2);
  } finally { await mods.close(); rmSync(root, { recursive: true, force: true }); }
});

test('active manifests preserve Electron entries and declare separate external Zankyo entries', () => {
  for (const name of ['ECHO-Streaming', 'ECHO-MV', 'ECHO-LyricsMatchWhitebox']) {
    const manifest = JSON.parse(readFileSync(new URL(`../examples/${name}/echomod/echo.mod.json`, import.meta.url)));
    assert.equal(manifest.entry, 'mod.js');
    assert.equal(manifest.zankyo.entry, 'zankyo.js');
    const source = readFileSync(new URL(`../examples/${name}/echomod/zankyo.js`, import.meta.url), 'utf8');
    new (Object.getPrototypeOf(async function () {}).constructor)('echoExternalMod', source);
  }
});

test('MV quality changes work before playback starts and Lyrics survives loading preferences', async () => {
  const mv = fixture('echo.mv');
  mv.media(null);
  let mvDisposed, lyricsDisposed;
  try {
    mvDisposed = await entry('ECHO-MV').activate(mv.ctx);
    await mv.action('quality/1080p');
    const lyrics = fixture('echo.lyrics-match-whitebox');
    let ready = false;
    lyrics.ctx.config = { forceEnable: true };
    lyrics.ctx.zankyo.call = async (method, input) => {
      lyrics.calls.push([method, input]);
      if (method === 'ui.lyricsProvider') {
        if (!ready) throw new Error('lyrics preferences still loading');
        return { enabled: input?.enabled === true, source: input?.source || null };
      }
      return null;
    };
    try {
      lyricsDisposed = await entry('ECHO-LyricsMatchWhitebox').activate(lyrics.ctx);
      assert.ok(lyrics.nodes().some(node => node.text === '启用白盒自动匹配'));
      ready = true;
      await lyrics.action('refresh');
      assert.ok(lyrics.nodes().some(node => node.text === '自动匹配：开'));
    } finally { lyricsDisposed?.(); lyrics.close(); }
  } finally { mvDisposed?.(); mv.close(); }
});

test('ZankyoProviders coalesces same-tick registrations and clarifies unsupported GPUI hosts', async () => {
  const registerCalls = [];
  const providers = new ZankyoProviders(async (method, params) => {
    registerCalls.push({ method, params });
    return null;
  });
  await Promise.all([
    providers.register('sources', 'netease', { title: 'NetEase' }, { search: async () => ({ tracks: [] }) }),
    providers.register('sources', 'qqmusic', { title: 'QQ Music' }, { search: async () => ({ tracks: [] }) }),
    providers.register('lyrics', 'netease', { title: 'NetEase Lyrics' }, { lookup: async () => [] }),
  ]);
  assert.equal(registerCalls.length, 1);
  assert.equal(registerCalls[0].method, 'providers.register');
  assert.equal(registerCalls[0].params.contributions.sources.length, 2);
  assert.equal(registerCalls[0].params.contributions.lyrics.length, 1);
  providers.close();

  const unsupported = new ZankyoProviders(async () => {
    throw new Error('unknown Shinawase UI method providers.register');
  });
  await assert.rejects(
    unsupported.register('sources', 'netease', { title: 'NetEase' }, { search: async () => ({ tracks: [] }) }),
    /gpui_providers_unsupported/,
  );
  unsupported.close();
});

test('ZankyoMods logs load failures and stops polling unsupported providers.poll hosts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'shinawase-poll-'));
  const logs = [];
  let pollCalls = 0;
  const session = {
    connected: true,
    call: async (method) => {
      if (method === 'providers.poll') {
        pollCalls++;
        throw new Error('unknown Shinawase UI method providers.poll');
      }
      return [];
    },
  };
  const mods = new ZankyoMods(session, { log: (level, msg) => logs.push({ level, msg }) });
  try {
    writeFileSync(join(root, 'bad.js'), "throw new Error('boom');");
    const status = await mods.sync([{ id: 'bad.mod', manifest: { zankyo: { entry: 'bad.js' } }, directory: root, config: {}, enabled: true }]);
    assert.equal(status[0].state, 'error');
    assert.ok(logs.some(entry => entry.level === 'WARN' && entry.msg.includes('bad.mod') && entry.msg.includes('boom')));

    const provider = new ZankyoProviders(async () => null);
    await provider.register('sources', 'demo', { title: 'Demo' }, { search: async () => ({ tracks: [] }) });
    mods.running.set('demo', { providers: provider, handlers: new Set(), revoke() {} });
    await mods.providerEvents();
    await mods.providerEvents();
    assert.equal(pollCalls, 1);
    assert.equal(mods.providersSupported, false);
    provider.close();
    mods.running.delete('demo');
  } finally {
    await mods.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('Replicated Zankyo UIs emit split layouts, covers, parsed lyric rows and auto-enable MV player bar source', async t => {
  const streaming = fixture('echo.community-streaming');
  t.mock.method(globalThis, 'fetch', async (url) => {
    const address = new URL(url);
    if (address.hostname === 'lrclib.net') {
      return new Response(JSON.stringify([{
        id: 456, trackName: 'Line Test', artistName: 'Artist', albumName: 'Album',
        duration: 180, syncedLyrics: '[00:05.00]First line\n[00:10.00]Second line', plainLyrics: 'First line', instrumental: false,
      }]));
    }
    const rawBody = address.pathname.includes('/album/')
      ? {
          code: 200,
          album: { id: 10, name: 'Debut Album', artist: { name: 'Artist' }, picUrl: 'https://img.test/album.jpg' },
          songs: [{ id: 11, name: 'Track One', ar: [{ name: 'Artist' }], al: { name: 'Debut Album', picUrl: 'https://img.test/album.jpg' }, dt: 200000 }],
        }
      : {
          code: 200,
          result: {
            songs: [{ id: 1, name: 'Cover Song', ar: [{ name: 'Artist' }], al: { name: 'Album', picUrl: 'https://img.test/cover.jpg' }, dt: 185000 }],
            albums: [{ id: 10, name: 'Debut Album', artist: { name: 'Artist' }, picUrl: 'https://img.test/album.jpg', size: 10 }],
          },
          songs: [{ id: 1, name: 'Cover Song', artists: [{ name: 'Artist' }], album: { name: 'Album', picUrl: 'https://img.test/cover.jpg' }, duration: 185000 }],
          albums: [{ id: 10, name: 'Debut Album', artist: { name: 'Artist' }, picUrl: 'https://img.test/album.jpg', size: 10 }],
        };
    return new Response(JSON.stringify(rawBody));
  });
  let streamDisposed, mvDisposed, lyricsDisposed;
  try {
    streamDisposed = await entry('ECHO-Streaming').activate(streaming.ctx);
    assert.ok(streaming.nodes().some(n => n.kind === 'split'));
    assert.ok(!streaming.nodes().some(n => /SHINAWASE\s*·|shinawase\./i.test(String(n.text || ''))));
    assert.ok(streaming.nodes().some(n => n.kind === 'image' && n.image?.format === 'svg'));
    await streaming.action('search', { 'stream-query': 'Cover Song' });
    assert.ok(streaming.nodes().some(n => n.kind === 'image' && String(n.url).startsWith('https://img.test/cover.jpg') && n.width === 40));
    await streaming.action('type/album');
    assert.ok(streaming.nodes().some(n => n.kind === 'grid'));
    await streaming.action('open/0');
    assert.ok(streaming.nodes().some(n => n.text === 'Debut Album'));
    await streaming.action('back-album');
    assert.ok(streaming.nodes().some(n => n.kind === 'grid'));

    const mv = fixture('echo.mv');
    mv.ctx.zankyo.settings.get = async () => ({ lyricsWorkshopMvSource: null, lyricsWorkshopMvResume: true });
    mvDisposed = await entry('ECHO-MV').activate(mv.ctx);
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.ok(mv.calls.some(([method, patch]) => method === 'settings.set' && patch.lyricsWorkshopMvSource?.plugin === 'shinawase.echo.mv'));
    assert.ok(mv.nodes().some(n => n.kind === 'split'));
    assert.ok(!mv.nodes().some(n => /SHINAWASE\s*·|shinawase\./i.test(String(n.text || ''))));
    mvDisposed(); mvDisposed = null; mv.close();

    const lyrics = fixture('echo.lyrics-match-whitebox');
    lyricsDisposed = await entry('ECHO-LyricsMatchWhitebox').activate(lyrics.ctx);
    assert.ok(!lyrics.nodes().some(n => /SHINAWASE\s*·|shinawase\./i.test(String(n.text || ''))));
    await lyrics.action('source/lrclib');
    await lyrics.action('search', {});
    assert.ok(lyrics.nodes().some(n => n.kind === 'split'));
    assert.ok(lyrics.nodes().some(n => n.text === '00:05'));
    assert.ok(lyrics.nodes().some(n => n.text === 'First line'));
    lyricsDisposed(); lyricsDisposed = null; lyrics.close();
  } finally {
    streamDisposed?.();
    streaming.close();
  }
});

test('MediaRelay follows safe redirects and Streaming resolves Bilibili without yt-dlp', async t => {
  const { createServer } = await import('node:http');
  const target = createServer((req, res) => {
    if (req.url === '/redirect') {
      res.writeHead(302, { Location: '/final' }).end();
      return;
    }
    if (req.url === '/final') {
      res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': '5' }).end('audio');
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise(resolve => target.listen(0, '127.0.0.1', resolve));
  const relay = await createMediaRelay();
  const baseUrl = `http://127.0.0.1:${target.address().port}`;
  const streaming = fixture('echo.community-streaming');
  const originalFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const value = String(url);
    if (value.startsWith('http://127.0.0.1:')) return originalFetch(url, init);
    if (value.includes('api.bilibili.com/x/web-interface/view')) {
      return new Response(JSON.stringify({ code: 0, data: { bvid: 'BV1xx', cid: 99, title: 'Bili Track', owner: { name: 'UP' }, duration: 120, pic: 'https://img.test/bili.jpg' } }));
    }
    if (value.includes('api.bilibili.com/x/player/playurl')) {
      return new Response(JSON.stringify({ code: 0, data: { dash: { audio: [{ baseUrl: `${baseUrl}/redirect`, bandwidth: 192000 }] } } }));
    }
    return originalFetch(url, init);
  });
  let disposed;
  try {
    const relayed = relay.publish(`${baseUrl}/redirect`);
    const hopped = await originalFetch(relayed);
    assert.equal(hopped.status, 200);
    assert.equal(await hopped.text(), 'audio');

    disposed = await entry('ECHO-Streaming').activate(streaming.ctx);
    const resolved = await streaming.providers.get('sources/bilibili').resolve({
      providerTrackId: 'BV1xx',
      signal: AbortSignal.timeout(4000),
    });
    assert.equal(resolved.title, 'Bili Track');
    const audioRes = await originalFetch(resolved.url);
    assert.equal(audioRes.status, 200);
    assert.equal(await audioRes.text(), 'audio');
    disposed(); disposed = null;
  } finally {
    disposed?.();
    streaming.close();
    relay.close();
    target.close();
  }
});
