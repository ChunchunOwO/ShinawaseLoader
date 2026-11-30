'use strict';
const { existsSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const backend = require('./providers.cjs');
const names = {
  netease: '网易云音乐', qqmusic: 'QQ 音乐', bilibili: '哔哩哔哩',
  soundcloud: 'SoundCloud', youtube: 'YouTube', spotify: 'Spotify', tidal: 'TIDAL', qobuz: 'Qobuz',
};
const home = {
  netease: 'https://music.163.com', qqmusic: 'https://y.qq.com', bilibili: 'https://www.bilibili.com',
  soundcloud: 'https://soundcloud.com', youtube: 'https://www.youtube.com', spotify: 'https://accounts.spotify.com',
  tidal: 'https://login.tidal.com', qobuz: 'https://www.qobuz.com',
};
const loadProviderIcon = (id) => {
  const path = join(__dirname, '..', 'provider-icons', `${id}.svg`);
  try {
    if (!existsSync(path)) return undefined;
    const bytes = readFileSync(path);
    if (bytes.length > 32000) return undefined;
    return { format: 'svg', bytes: [...bytes] };
  } catch {
    return undefined;
  }
};
const providerIcons = Object.fromEntries(Object.keys(names).map((id) => [id, loadProviderIcon(id)]));

const group = (kind, children, extra = {}) => ({ kind, children: children.filter(Boolean), ...extra });
const text = (value, tone, extra = {}) => ({ kind: 'text', text: String(value), ...(tone ? { tone } : {}), ...extra });
const button = (label, action, selected = false, extra = {}) => ({ kind: 'button', text: label, action, selected, ...extra });
const pill = (label, action, selected = false, extra = {}) => ({ kind: 'pill', text: label, action, selected, ...extra });
const field = (id, label, value = '', extra = {}) => ({ kind: 'field', id, text: label, value, ...extra });
const browserUserAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const cover = (value) => value?.startsWith('echo-image://remote/') ? decodeURIComponent(value.slice(20).split('?')[0]) : value;
const httpCover = (value) => {
  const url = cover(value);
  return typeof url === 'string' && /^https?:\/\//iu.test(url) ? url : '';
};
const formatDuration = (duration) => {
  const value = Number(duration);
  if (!Number.isFinite(value) || value <= 0) return '--:--';
  const seconds = value > 36000 ? Math.round(value / 1000) : Math.round(value);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};
const sourceTrack = (track) => {
  const coverUrl = httpCover(track.coverThumb || track.coverUrl);
  return {
    providerTrackId: String(track.providerTrackId),
    title: track.title || 'Untitled',
    artist: track.artist || '',
    album: track.album || '',
    duration: Math.max(0, Number(track.duration) || 0),
    playable: track.playable !== false,
    unavailableReason: track.unavailableReason || '',
    ...(coverUrl ? { coverUrl } : {}),
  };
};
const collectionItem = (item, kind) => {
  const id = `${kind}:${item.providerAlbumId || item.providerPlaylistId || item.providerArtistId || ''}`;
  const coverUrl = httpCover(item.coverThumb || item.avatarUrl || item.coverUrl);
  return {
    id,
    kind: kind === 'artist' ? 'folder' : kind,
    itemType: kind,
    title: item.title || item.name || item.providerArtistId || 'Untitled',
    artist: item.artist || item.creator || '',
    releaseDate: item.releaseDate || '',
    provider: item.provider || '',
    coverUrl,
    ...(Number.isInteger(item.trackCount) ? { itemCount: item.trackCount } : {}),
  };
};

exports.activate = async function activate(ctx) {
  const { zankyo: z, settings, timers } = ctx;
  let saved = settings.get();
  let provider = names[saved.provider] ? saved.provider : (names[ctx.config.defaultProvider] ? ctx.config.defaultProvider : 'netease');
  const defaultQuality = ['standard', 'high', 'lossless', 'hires'].includes(ctx.config.defaultQuality) ? ctx.config.defaultQuality : 'high';
  const currentQuality = () => saved.quality || defaultQuality;
  let query = '', type = 'track', pageNumber = 1, view = 'browse', busy = false, closed = false;
  let tracks = [], collections = [], playlistTracks = [], selectedAlbum = null, selectedArtist = null, selectedPlaylist = null;
  let title = '搜索音乐，或从左侧切换流媒体平台', hasMore = false, location = null;
  let message = '', qr = null, qrKey = '', qrTimer, task;
  const stop = new AbortController();
  const ncm = ctx.importDependency('@neteasecloudmusicapienhanced/api');
  const api = backend.create(() => saved, ncm);
  const relay = await z.media.createRelay();
  const signal = () => AbortSignal.any([stop.signal, AbortSignal.timeout(16000)]);
  const invoke = (id, method, input, abort = signal()) => api.invoke(id, method, input, abort);
  const save = (patch) => { saved = settings.set(patch); };
  const account = (id = provider) => saved.accounts?.[id] || {};
  const hasCredential = (id) => {
    const acc = account(id);
    return Boolean(acc.cookie || acc.accessToken || acc.browser);
  };
  const recentSearches = () => Array.isArray(saved.recentSearches) ? saved.recentSearches : [];
  const rememberSearch = (term) => {
    const clean = String(term || '').trim();
    if (!clean) return;
    const next = [clean, ...recentSearches().filter((item) => item !== clean)].slice(0, 10);
    save({ recentSearches: next });
  };

  async function browse(id, input) {
    const { collectionId, page = 1, pageSize = 24, signal: abort } = input;
    if (collectionId) {
      const [kind, ...parts] = collectionId.split(':');
      const key = parts.join(':');
      let result;
      if (kind === 'album') result = await invoke(id, 'getAlbum', { providerAlbumId: key }, abort);
      else if (kind === 'artist') result = await invoke(id, 'getArtist', { providerArtistId: key }, abort);
      else if (kind === 'playlist') result = await invoke(id, 'getPlaylist', { providerPlaylistId: key, page, pageSize }, abort);
      else if (kind === 'liked') result = await invoke(id, 'getLikedSongsPlaylist', { page, pageSize }, abort);
      else if (kind === 'daily') result = await invoke(id, 'getDailyRecommendPlaylist', {}, abort);
      else throw new Error('未知的流媒体集合。');
      const all = result.tracks || result.topTracks || [];
      const paged = ['playlist', 'liked'].includes(kind);
      return {
        tracks: (paged ? all : all.slice((page - 1) * pageSize, page * pageSize)).map(sourceTrack),
        albums: (result.albums || []).map((item) => collectionItem(item, 'album')),
        detail: result.album || result.artist || result.playlist || null,
        collections: [],
        hasMore: paged ? Boolean(result.hasMore) : page * pageSize < all.length,
      };
    }
    const instance = api.providers.get(id), items = [];
    if (instance.getLikedSongsPlaylist) items.push({ id: 'liked:', kind: 'playlist', itemType: 'liked', title: '我喜欢的音乐', artist: names[id] });
    if (instance.getDailyRecommendPlaylist) items.push({ id: 'daily:', kind: 'playlist', itemType: 'daily', title: '每日推荐', artist: names[id] });
    if (instance.listAccountPlaylists) {
      const playlists = await invoke(id, 'listAccountPlaylists', {}, abort);
      items.push(...playlists.map((item) => collectionItem(item, 'playlist')));
    }
    return { tracks: [], collections: items.slice((page - 1) * pageSize, page * pageSize), hasMore: page * pageSize < items.length };
  }

  async function isAudioStreamUrl(url, headers, abort) {
    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: { ...headers, Range: 'bytes=0-15' },
        redirect: 'follow',
        signal: abort,
      });
      await response.body?.cancel();
      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      return (response.status === 200 || response.status === 206)
        && !contentType.includes('text/html')
        && !contentType.includes('application/json');
    } catch {
      return false;
    }
  }

  async function resolveBilibiliAudio(providerTrackId, abort) {
    const raw = String(providerTrackId || '').trim();
    const bvid = (/BV[0-9A-Za-z]+/iu.exec(raw) || [])[0] || raw;
    if (!bvid) throw new Error('无效的 Bilibili 视频标识。');
    const cookie = account('bilibili').cookie || '';
    const headers = {
      Accept: 'application/json,text/plain,*/*',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8,ja;q=0.7',
      'User-Agent': browserUserAgent,
      Referer: 'https://www.bilibili.com/',
      Origin: 'https://www.bilibili.com',
      ...(cookie ? { Cookie: cookie } : {}),
    };
    const viewRes = await fetch(`https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`, { headers, signal: abort });
    const view = await viewRes.json().catch(() => null);
    const cid = view?.data?.cid;
    if (!cid) throw new Error('无法获取 Bilibili 视频分P信息。');
    const playRes = await fetch(`https://api.bilibili.com/x/player/playurl?bvid=${encodeURIComponent(bvid)}&cid=${cid}&fnval=16&fnver=0&fourk=1`, { headers, signal: abort });
    const play = await playRes.json().catch(() => null);
    const audio = [...(play?.data?.dash?.audio || [])].sort((a, b) => (Number(b.bandwidth) || 0) - (Number(a.bandwidth) || 0))[0];
    const url = audio?.baseUrl || audio?.base_url;
    if (!url || !/^https?:/iu.test(url)) throw new Error('未能提取可用的 Bilibili 音频流。');
    return { url, headers: { 'User-Agent': browserUserAgent, Referer: 'https://www.bilibili.com/', Origin: 'https://www.bilibili.com', ...(cookie ? { Cookie: cookie } : {}) } };
  }

  async function unblockNeteasePlayback(providerTrackId, abort) {
    if (ctx.config.autoUnblock === false || typeof ncm?.song_url_match !== 'function') return null;
    const numericId = Number(providerTrackId);
    if (!Number.isFinite(numericId) || numericId <= 0) return null;
    const cookie = account('netease').cookie || '';
    const headers = { 'User-Agent': browserUserAgent, Referer: 'https://music.163.com/' };
    for (const source of ['byfuns', 'unm', 'qijieya', 'ddyr', 'msls', 'oi', undefined]) {
      try {
        const res = await ncm.song_url_match({ id: numericId, ...(source ? { source } : {}), ...(cookie ? { cookie } : {}) });
        const data = res?.body?.data;
        const url = typeof data === 'string' ? data : (data && typeof data === 'object' ? (data.url || data.proxyUrl) : null);
        const proxyUrl = res?.body?.proxyUrl;
        const playUrl = (proxyUrl && /^https?:/iu.test(String(proxyUrl))) ? String(proxyUrl) : url;
        if (!playUrl || !/^https?:/iu.test(String(playUrl))) continue;
        if (await isAudioStreamUrl(String(playUrl), headers, abort)) {
          return { url: String(playUrl), headers };
        }
      } catch {}
    }
    return null;
  }

  const registerProviders = () => Promise.all(Object.keys(names).flatMap((id) => {
    const pending = [z.providers.register('sources', id, { title: `Streaming · ${names[id]}` }, {
      async search({ query, page = 1, pageSize = 24, signal }) {
        const result = await invoke(id, 'search', { provider: id, query, page, pageSize, mediaTypes: ['track'] }, signal);
        return { tracks: result.tracks.slice(0, pageSize).map(sourceTrack), hasMore: Boolean(result.hasMore) };
      },
      browse: (input) => browse(id, input),
      async resolve({ providerTrackId, signal }) {
        if (['spotify', 'tidal'].includes(id)) throw new Error(`${names[id]} 的当前接口仅支持目录浏览，播放需使用官方播放器。`);
        const track = await invoke(id, 'getTrack', { providerTrackId }, signal);
        let playback = null, primaryError = null;
        try {
          playback = await invoke(id, 'resolvePlayback', { provider: id, providerTrackId, quality: currentQuality() }, signal);
        } catch (error) {
          primaryError = error;
        }
        if ((!playback?.url || playback.freeTrialInfo) && id === 'netease') {
          const unblocked = await unblockNeteasePlayback(providerTrackId, signal);
          if (unblocked?.url) playback = unblocked;
        }
        if ((!playback?.url || playback.freeTrialInfo) && id === 'bilibili') {
          playback = await resolveBilibiliAudio(providerTrackId, signal).catch((error) => {
            primaryError ??= error;
            return null;
          });
        }
        if (!playback?.url || playback.freeTrialInfo) {
          if (track.playable === false) throw new Error(track.unavailableReason || '当前账号无整曲播放权限。');
          throw primaryError || new Error('平台未提供整曲播放地址。');
        }
        return {
          ...sourceTrack(track),
          url: relay.publish(playback.url, playback.headers || {}),
          lyricsProvider: id,
          followStreamRate: true,
        };
      },
    })];
    if (typeof api.providers.get(id).getLyrics === 'function') {
      pending.push(z.providers.register('lyrics', id, { title: `Streaming · ${names[id]}（精确曲目）` }, {
        async lookup({ track, exact, signal }) {
          if (!exact || !track.trackId) return [];
          const result = await invoke(id, 'getLyrics', { providerTrackId: track.trackId }, signal);
          if (result.status === 'missing') return [];
          return [{
            ...result, provider: id, title: track.title, artist: track.artist || '', album: track.album || '',
            durationSeconds: track.durationSeconds || null,
          }];
        },
      }));
    }
    return pending;
  }));

  async function load() {
    task?.abort(); task = new AbortController();
    const current = task;
    busy = true; page.refresh();
    const abort = AbortSignal.any([signal(), current.signal]);
    try {
      if (location) {
        const result = await browse(provider, { collectionId: location.id, page: pageNumber, signal: abort });
        if (type === 'playlist') {
          playlistTracks = result.tracks;
          selectedPlaylist = { ...location, ...(result.detail || {}) };
        } else {
          tracks = result.tracks;
          collections = result.collections;
          title = location.title;
        }
        hasMore = result.hasMore;
      } else {
        const result = await invoke(provider, 'search', { provider, query, page: pageNumber, pageSize: 24, mediaTypes: [type] }, abort);
        if (pageNumber === 1) rememberSearch(query);
        tracks = (result.tracks || []).map(sourceTrack);
        collections = [
          ...(result.albums || []).map((item) => collectionItem(item, 'album')),
          ...(result.artists || []).map((item) => collectionItem(item, 'artist')),
          ...(result.playlists || []).map((item) => collectionItem(item, 'playlist')),
        ].slice(0, 24);
        title = `${names[provider]} · ${query}`;
        hasMore = Boolean(result.hasMore);
      }
      abort.throwIfAborted();
    } finally { if (task === current) { busy = false; page.refresh(); } }
  }

  async function openAlbumDetail(item) {
    selectedAlbum = { ...item, loading: true, tracks: [] };
    page.refresh();
    try {
      const result = await invoke(provider, 'getAlbum', { providerAlbumId: item.id.split(':').slice(1).join(':') });
      selectedAlbum = { ...item, ...(result.album || {}), tracks: (result.tracks || []).map(sourceTrack), loading: false };
    } catch (error) {
      selectedAlbum = { ...item, loading: false, tracks: [], error: error.message };
    }
    page.refresh();
  }

  async function openArtistDetail(item) {
    selectedArtist = { ...item, loading: true, topTracks: [], albums: [] };
    page.refresh();
    try {
      const result = await invoke(provider, 'getArtist', { providerArtistId: item.id.split(':').slice(1).join(':') });
      selectedArtist = {
        ...item,
        ...(result.artist || {}),
        topTracks: (result.topTracks || result.tracks || []).map(sourceTrack),
        albums: (result.albums || []).map((album) => collectionItem(album, 'album')),
        loading: false,
      };
    } catch (error) {
      selectedArtist = { ...item, loading: false, topTracks: [], albums: [], error: error.message };
    }
    page.refresh();
  }

  async function openPlaylistDetail(item) {
    location = item;
    selectedPlaylist = { ...item, loading: true };
    playlistTracks = [];
    pageNumber = 1;
    type = 'playlist';
    page.refresh();
    try {
      const result = await browse(provider, { collectionId: item.id, page: 1 });
      playlistTracks = result.tracks;
      selectedPlaylist = { ...item, ...(result.detail || {}), loading: false };
      hasMore = result.hasMore;
    } catch (error) {
      selectedPlaylist = { ...item, loading: false, error: error.message };
    }
    page.refresh();
  }

  async function queue(items, mode) {
    if (!items.length) return;
    await z.core('queue.submit', {
      mode,
      tracks: items.slice(0, 1000).map((track) => ({
        kind: 'source',
        source: { plugin: z.providers.plugin, provider },
        track: sourceTrack(track),
      })),
    });
    message = mode === 'play' ? '已开始播放' : '已加入队列';
  }

  async function loginCheck() {
    if (!qrKey || closed) return;
    const result = (await ncm.login_qr_check({ key: qrKey, timestamp: Date.now() })).body;
    if (closed) return;
    if (result.code === 803 && result.cookie) {
      save({ accounts: { ...saved.accounts, netease: { cookie: result.cookie } } });
      qr = null; qrKey = ''; timers.clearInterval(qrTimer); message = '网易云音乐已登录'; page.refresh();
    } else if (result.code === 800) {
      qrKey = ''; timers.clearInterval(qrTimer); message = '二维码已过期，请重新生成。'; page.refresh();
    }
  }

  const coverBox = (url, width, height = width, radius = 6) => url
    ? { kind: 'image', url, width, height, radius, shrink: false }
    : { kind: 'avatar', text: '♪', width, height, radius, shrink: false };

  const renderTrackRow = (track, index, actionPrefix = '') => {
    const instance = api.providers.get(provider);
    const unavailable = track.playable === false;
    return group('item', [
      text(String((pageNumber - 1) * 24 + index + 1).padStart(2, '0'), 'muted', { size: 11, width: 24, shrink: false }),
      coverBox(track.coverUrl, 40, 40, 6),
      group('column', [
        group('row', [
          text(track.title || 'Untitled', undefined, { size: 13, weight: 'semibold', truncate: true, grow: true }),
          unavailable && { kind: 'badge', text: '不可播', tone: 'muted' },
        ], { wrap: false, gap: 6, align: 'center' }),
        text([track.artist, track.album].filter(Boolean).join(' · ') || names[provider], 'muted', { size: 11, truncate: true }),
      ], { gap: 2, grow: true }),
      text(formatDuration(track.duration), 'muted', { size: 11, width: 44, shrink: false }),
      group('row', [
        ...(['spotify', 'tidal'].includes(provider)
          ? [pill('官方', 'login-web')]
          : [
              pill('播放', `${actionPrefix}play/${index}`, false, { tone: 'primary' }),
              pill('下一首', `${actionPrefix}next/${index}`),
              pill('队列', `${actionPrefix}append/${index}`),
            ]),
        instance.setTrackLiked && pill('喜欢', `${actionPrefix}like/${index}`),
      ], { wrap: false, gap: 4, shrink: false }),
    ], { action: `${actionPrefix}play/${index}`, padding: 8, gap: 10, radius: 10 });
  };

  function renderSourceRail() {
    const activeEntries = Object.entries(names);
    const recents = recentSearches();
    return group('column', [
      group('row', [
        text('流媒体源', undefined, { size: 13, weight: 'semibold' }),
        { kind: 'badge', text: String(activeEntries.length) },
        { kind: 'spacer' },
        pill('账号', view === 'account' ? 'tab/browse' : 'tab/account', view === 'account'),
      ], { align: 'center', wrap: false, gap: 6 }),
      group('column', activeEntries.map(([id, label]) => {
        const logged = hasCredential(id);
        const iconImg = providerIcons[id];
        return group('item', [
          iconImg ? { kind: 'image', image: iconImg, width: 18, height: 18, radius: 4, shrink: false }
            : { kind: 'avatar', text: label, width: 18, height: 18, radius: 4, shrink: false },
          group('column', [
            text(label, undefined, { size: 12, weight: 'semibold', truncate: true }),
            text(logged ? '已配置凭据' : (['spotify', 'tidal'].includes(id) ? '仅目录' : '快速浏览'), 'muted', { size: 10, truncate: true }),
          ], { gap: 1, grow: true }),
          { kind: 'dot', tone: logged ? 'success' : (provider === id ? 'primary' : 'muted'), width: 7 },
        ], { action: `provider/${id}`, selected: provider === id, padding: 8, gap: 8, radius: 10 });
      }), { gap: 6 }),
      recents.length > 0 && group('card', [
        group('row', [
          text('最近搜索', 'muted', { size: 11, weight: 'semibold' }),
          { kind: 'spacer' },
          pill('清空', 'clear-recent'),
        ], { align: 'center', wrap: false }),
        group('row', recents.map((term, index) => pill(term, `recent/${index}`, term === query)), { gap: 6 }),
      ], { padding: 10, gap: 8, radius: 12 }),
    ], { width: 228, gap: 10, shrink: false });
  }

  function renderAccountPage() {
    const acc = account();
    return group('column', [
      group('row', [
        button('← 返回浏览', 'tab/browse'),
        { kind: 'heading', text: `账号设置 · ${names[provider]}`, size: 18 },
        { kind: 'badge', text: hasCredential(provider) ? '已配置' : '未配置', tone: hasCredential(provider) ? 'success' : 'muted' },
      ], { align: 'center', gap: 10 }),
      group('card', [
        text('账号凭据仅保存到本 Mod 的本地 Loader 设置；留空表示保留原凭据。', 'muted', { size: 12 }),
        group('row', [button('在浏览器打开登录页', 'login-web')]),
        ...(['netease', 'qqmusic', 'bilibili', 'youtube', 'soundcloud'].includes(provider)
          ? [field('stream-cookie', 'Cookie', '', { secret: true })]
          : [field('stream-token', 'Access Token', '', { secret: true })]),
        ...(['youtube', 'soundcloud'].includes(provider) ? [
          field('stream-browser', 'yt-dlp 浏览器登录来源（chrome / edge / firefox，留空使用 Cookie）', acc.browser || ''),
          text('需要系统可用的 yt-dlp。浏览器来源由用户自行选择。', 'muted', { size: 11 }),
        ] : []),
        ...(provider === 'qobuz' ? [
          field('stream-app', 'Qobuz App ID', saved.qobuzAppId || ''),
          field('stream-secret', 'Qobuz App Secret', '', { secret: true }),
        ] : []),
        provider === 'tidal' && field('stream-scope', 'Access Token Scopes', acc.scope || ''),
        group('row', [
          button('保存账号', 'save-account', false, { tone: 'primary' }),
          button('移除账号', 'logout'),
          provider === 'netease' && button('网易云扫码登录', 'login-qr'),
        ]),
        qr && group('column', [
          { kind: 'image', image: qr, width: 180, height: 180, radius: 10 },
          qrKey && button('检查扫码结果', 'login-check'),
        ], { gap: 8 }),
        ...(provider === 'netease' ? [
          { kind: 'divider' },
          text('或使用网易云手机号验证码登录', 'muted', { size: 12 }),
          group('row', [
            field('stream-country', '国家码', '86'),
            field('stream-phone', '手机号'),
            field('stream-captcha', '短信验证码', '', { secret: true }),
          ], { gap: 8 }),
          group('row', [button('发送验证码', 'phone-code'), button('手机号登录', 'phone-login')]),
        ] : []),
      ], { padding: 18, gap: 12 }),
    ], { gap: 14, grow: true });
  }

  function renderAlbumDetailPage() {
    const album = selectedAlbum;
    const list = album.tracks || [];
    return group('column', [
      group('row', [button('← 返回列表', 'back-album')]),
      group('card', [
        group('row', [
          coverBox(album.coverUrl, 136, 136, 12),
          group('column', [
            { kind: 'kicker', text: 'ALBUM' },
            { kind: 'heading', text: album.title || '专辑', size: 22, weight: 'bold' },
            album.artist && text(album.artist, 'muted', { size: 13 }),
            group('row', [
              { kind: 'badge', text: names[provider] || provider },
              { kind: 'badge', text: `${list.length || album.itemCount || 0} 首` },
              album.releaseDate && { kind: 'badge', text: album.releaseDate },
            ], { gap: 6 }),
            group('row', [
              button(album.loading ? '读取中…' : '立即播放专辑', 'play-album', false, { tone: 'primary', disabled: album.loading || !list.length }),
              button('加入队列', 'append-album', false, { disabled: !list.length }),
            ], { gap: 8 }),
          ], { gap: 8, grow: true }),
        ], { gap: 18, align: 'center', wrap: false }),
      ], { padding: 18 }),
      album.error && text(album.error, 'error'),
      group('scroll', list.length
        ? list.map((track, index) => renderTrackRow(track, index, 'album-'))
        : [text(album.loading ? '正在读取专辑曲目…' : '暂无可显示曲目', 'muted')], { height: 440, gap: 6 }),
    ], { gap: 14, grow: true });
  }

  function renderArtistDetailPage() {
    const artist = selectedArtist;
    const top = artist.topTracks || [];
    const discography = artist.albums || [];
    return group('column', [
      group('row', [button('← 返回列表', 'back-artist')]),
      group('card', [
        group('row', [
          coverBox(artist.coverUrl, 116, 116, 999),
          group('column', [
            { kind: 'kicker', text: 'ARTIST' },
            { kind: 'heading', text: artist.title || '艺人', size: 22, weight: 'bold' },
            group('row', [
              { kind: 'badge', text: names[provider] || provider },
              { kind: 'badge', text: `${top.length} 首热门` },
              { kind: 'badge', text: `${discography.length} 张专辑` },
            ], { gap: 6 }),
            group('row', [
              button(artist.loading ? '读取中…' : '播放热门歌曲', 'play-artist', false, { tone: 'primary', disabled: artist.loading || !top.length }),
              button('加入队列', 'append-artist', false, { disabled: !top.length }),
            ], { gap: 8 }),
          ], { gap: 8, grow: true }),
        ], { gap: 18, align: 'center', wrap: false }),
      ], { padding: 18 }),
      artist.error && text(artist.error, 'error'),
      { kind: 'heading', text: '热门歌曲', size: 15 },
      group('scroll', top.length
        ? top.map((track, index) => renderTrackRow(track, index, 'artist-'))
        : [text(artist.loading ? '正在读取艺人歌曲…' : '暂无热门歌曲', 'muted')], { height: 320, gap: 6 }),
      discography.length > 0 && { kind: 'heading', text: '发行专辑', size: 15 },
      discography.length > 0 && group('grid', discography.map((item, index) => group('item-card', [
        coverBox(item.coverUrl, 176, 176, 10),
        text(item.title, undefined, { size: 13, weight: 'semibold', truncate: true }),
        text(item.releaseDate || item.artist || names[provider], 'muted', { size: 11, truncate: true }),
      ], { width: 200, action: `open-artist-album/${index}`, padding: 10, gap: 6 })), { gap: 12 }),
    ], { gap: 14, grow: true });
  }

  function renderPlaylistWorkspace() {
    const instance = api.providers.get(provider);
    const activePlaylist = selectedPlaylist;
    return group('split', [
      group('column', [
        group('row', [
          field('stream-playlist-id', '输入歌单 ID 或链接打开', '', { submit: 'open-playlist-id', grow: true }),
          pill('打开', 'open-playlist-id', false, { tone: 'primary', shrink: false }),
        ], { align: 'end', wrap: false, gap: 6 }),
        group('row', [
          instance.listAccountPlaylists && pill('我的歌单', 'mine'),
          instance.getLikedSongsPlaylist && pill('喜欢', 'liked'),
          instance.getDailyRecommendPlaylist && pill('每日推荐', 'daily'),
        ], { gap: 6 }),
        group('scroll', collections.length
          ? collections.map((item, index) => group('item', [
              coverBox(item.coverUrl, 40, 40, 6),
              group('column', [
                text(item.title, undefined, { size: 12, weight: 'semibold', truncate: true }),
                text([item.artist, item.itemCount !== undefined ? `${item.itemCount} 首` : ''].filter(Boolean).join(' · ') || '歌单', 'muted', { size: 10, truncate: true }),
              ], { gap: 1, grow: true }),
            ], { action: `open/${index}`, selected: activePlaylist?.id === item.id, padding: 8, gap: 8 }))
          : [text(busy ? '读取歌单中…' : '点击上方「我的歌单」或搜索歌单', 'muted', { size: 12 })], { height: 430, gap: 6 }),
      ], { width: 280, gap: 10, shrink: false }),
      group('column', activePlaylist ? [
        group('card', [
          group('row', [
            coverBox(activePlaylist.coverUrl, 64, 64, 8),
            group('column', [
              { kind: 'heading', text: activePlaylist.title || '歌单', size: 16, weight: 'bold' },
              text(`${names[provider]} · ${playlistTracks.length} 首`, 'muted', { size: 12 }),
            ], { gap: 4, grow: true }),
            group('row', [
              pill('播放全部', 'play-playlist', false, { tone: 'primary' }),
              pill('加入队列', 'append-playlist'),
            ], { gap: 6, wrap: false, shrink: false }),
          ], { align: 'center', gap: 12, wrap: false }),
        ], { padding: 14 }),
        activePlaylist.error && text(activePlaylist.error, 'error'),
        group('scroll', playlistTracks.length
          ? playlistTracks.map((track, index) => renderTrackRow(track, index, 'pl-'))
          : [text(activePlaylist.loading ? '正在读取歌单曲目…' : '暂无曲目', 'muted')], { height: 370, gap: 6 }),
      ] : [
        group('card', [text('从左侧选择歌单、我喜欢的音乐或每日推荐以查看曲目。', 'muted')], { padding: 24 }),
      ], { gap: 10, grow: true }),
    ], { gap: 14 });
  }

  function renderWorkspace() {
    const instance = api.providers.get(provider);
    if (view === 'account') return renderAccountPage();
    if (selectedAlbum) return renderAlbumDetailPage();
    if (selectedArtist) return renderArtistDetailPage();
    const supportedTabs = ['track', 'album', 'artist', 'playlist'].filter((value) =>
      !instance.descriptor?.supportedSearchMediaTypes || instance.descriptor.supportedSearchMediaTypes.includes(value));
    const resultCount = type === 'track' ? tracks.length : collections.length;
    const summaryText = `${names[provider]} · ${{ track: '单曲', album: '专辑', artist: '艺人', playlist: '歌单' }[type] || type} · ${query ? (busy && !resultCount ? '搜索中…' : `${resultCount} 个结果`) : '准备搜索'}`;
    return group('column', [
      group('card', [
        group('row', [
          field('stream-query', '搜索歌曲、歌手、专辑或歌单', query, { submit: 'search', grow: true }),
          button(busy ? '搜索中…' : '搜索', 'search', false, { tone: 'primary', shrink: false }),
        ], { wrap: false, align: 'end', gap: 10 }),
        group('row', [
          text(summaryText, 'muted', { size: 12 }),
          { kind: 'spacer' },
          instance.listAccountPlaylists && pill('我的歌单', 'mine'),
          instance.getLikedSongsPlaylist && pill('我喜欢的音乐', 'liked'),
          instance.getDailyRecommendPlaylist && pill('每日推荐', 'daily'),
        ], { align: 'center', gap: 6 }),
      ], { padding: 14, gap: 10 }),
      group('row', [
        group('tabs', supportedTabs.map((value) => ({
          kind: 'tab',
          text: { track: '单曲', album: '专辑', artist: '艺人', playlist: '歌单' }[value],
          action: `type/${value}`,
          selected: type === value,
        })), { grow: true, wrap: false }),
        group('row', ['standard', 'high', 'lossless', 'hires'].map((quality, i) =>
          pill(['标准', '高音质', '无损', 'Hi-Res'][i], `quality/${quality}`, currentQuality() === quality)), { gap: 4, wrap: false, shrink: false }),
      ], { align: 'center', gap: 10 }),
      message && text(message, 'success', { size: 12 }),
      ['spotify', 'tidal'].includes(provider) && text('此平台当前仅提供目录浏览；原生音频播放请使用官方客户端。', 'muted', { size: 12 }),
      type === 'playlist'
        ? renderPlaylistWorkspace()
        : type === 'album'
          ? (collections.length
              ? group('grid', collections.map((item, index) => group('item-card', [
                  coverBox(item.coverUrl, 176, 176, 10),
                  text(item.title, undefined, { size: 13, weight: 'semibold', truncate: true }),
                  text(item.artist || names[provider], 'muted', { size: 11, truncate: true }),
                  text([item.itemCount !== undefined ? `${item.itemCount} 首` : '', item.releaseDate].filter(Boolean).join(' · ') || names[provider], 'muted', { size: 10, truncate: true }),
                ], { width: 202, action: `open/${index}`, padding: 10, gap: 5 })), { gap: 12 })
              : group('card', [text(busy ? '正在搜索专辑…' : '暂无专辑结果', 'muted')], { padding: 24 }))
          : type === 'artist'
            ? (collections.length
                ? group('grid', collections.map((item, index) => group('item-card', [
                    coverBox(item.coverUrl, 112, 112, 999),
                    text(item.title, undefined, { size: 13, weight: 'semibold', truncate: true }),
                    text(names[provider], 'muted', { size: 11, truncate: true }),
                  ], { width: 176, align: 'center', action: `open/${index}`, padding: 14, gap: 6 })), { gap: 12 })
                : group('card', [text(busy ? '正在搜索艺人…' : '暂无艺人结果', 'muted')], { padding: 24 }))
            : group('column', [
                tracks.length > 0 && group('row', [
                  text('#', 'muted', { size: 11, width: 24, shrink: false }),
                  text('歌曲', 'muted', { size: 11, grow: true }),
                  text('时长', 'muted', { size: 11, width: 44, shrink: false }),
                  pill('播放本页', 'play-page', false, { tone: 'primary' }),
                  pill('本页加入队列', 'append-page'),
                ], { align: 'center', wrap: false, padding: 6, gap: 10 }),
                group('scroll', tracks.length
                  ? tracks.map((track, index) => renderTrackRow(track, index))
                  : [group('card', [text(busy ? '正在请求平台…' : '暂无结果。输入关键词按回车搜索，或打开左侧/上方我的歌单。', 'muted')], { padding: 24 })],
                  { height: 480, gap: 6 }),
              ], { gap: 8 }),
      type !== 'playlist' && (pageNumber > 1 || hasMore) && group('row', [
        pageNumber > 1 && button('上一页', 'previous'),
        text(`第 ${pageNumber} 页`, 'muted', { size: 12 }),
        hasMore && button('下一页', 'more'),
      ], { align: 'center', gap: 10 }),
    ], { gap: 12, grow: true });
  }

  function render() {
    return group('column', [
      group('row', [
        { kind: 'heading', text: '流媒体', size: 22, weight: 'bold' },
        { kind: 'spacer' },
        button(view === 'account' ? '返回发现页' : '账号管理', view === 'account' ? 'tab/browse' : 'tab/account'),
      ], { align: 'center', gap: 10 }),
      { kind: 'split', gap: 18, children: [renderSourceRail(), renderWorkspace()] },
    ], { gap: 14 });
  }

  const page = z.ui.createPage({ id: 'streaming', label: '流媒体', render, async action(name, fields) {
    if (name.startsWith('provider/')) {
      provider = name.slice(9); if (!names[provider]) throw new Error('未知平台');
      task?.abort(); timers.clearInterval(qrTimer); qr = null; qrKey = ''; busy = false; save({ provider });
      location = null; selectedAlbum = null; selectedArtist = null; selectedPlaylist = null; playlistTracks = [];
      tracks = []; collections = []; pageNumber = 1; message = '';
      return;
    }
    if (name.startsWith('tab/')) { view = name.slice(4); return; }
    if (name.startsWith('quality/')) { save({ quality: name.slice(8) }); return; }
    if (name.startsWith('type/')) {
      type = name.slice(5); location = null; selectedAlbum = null; selectedArtist = null;
      if (query) { pageNumber = 1; await load(); }
      return;
    }
    if (name === 'back-album') { selectedAlbum = null; return; }
    if (name === 'back-artist') { selectedArtist = null; return; }
    if (name === 'clear-recent') { save({ recentSearches: [] }); return; }
    if (name.startsWith('recent/')) {
      const term = recentSearches()[Number(name.slice(7))];
      if (term) { query = term; location = null; selectedAlbum = null; selectedArtist = null; pageNumber = 1; view = 'browse'; await load(); }
      return;
    }
    if (name === 'search') {
      query = (fields['stream-query'] || '').trim();
      location = null; selectedAlbum = null; selectedArtist = null; pageNumber = 1;
      if (query) await load();
    } else if (name === 'previous' || name === 'more') {
      pageNumber += name === 'more' ? 1 : -1; await load();
    } else if (['liked', 'daily'].includes(name)) {
      type = 'playlist';
      await openPlaylistDetail({ id: name + ':', title: name === 'liked' ? '我喜欢的音乐' : '每日推荐', itemType: name });
    } else if (name === 'mine') {
      busy = true; type = 'playlist'; location = null; page.refresh();
      try {
        const result = await browse(provider, { signal: signal(), page: 1 });
        collections = result.collections; hasMore = result.hasMore; title = '我的歌单'; pageNumber = 1;
      } finally { busy = false; }
    } else if (name === 'open-playlist-id') {
      const raw = (fields['stream-playlist-id'] || '').trim();
      const idMatch = /(?:[?&]id=|playlist\/)(\d+)|^([a-z0-9._:-]+)$/iu.exec(raw);
      const playlistId = idMatch?.[1] || idMatch?.[2];
      if (!playlistId) throw new Error('请输入有效的歌单 ID 或链接');
      await openPlaylistDetail({ id: `playlist:${playlistId}`, title: `歌单 ${playlistId}`, itemType: 'playlist' });
    } else if (name.startsWith('open-artist-album/')) {
      const item = selectedArtist?.albums?.[Number(name.slice(18))];
      if (!item) throw new Error('专辑列表已更新');
      await openAlbumDetail(item);
    } else if (name.startsWith('open/')) {
      const item = collections[Number(name.slice(5))]; if (!item) throw new Error('列表已更新');
      if (item.itemType === 'album') await openAlbumDetail(item);
      else if (item.itemType === 'artist') await openArtistDetail(item);
      else await openPlaylistDetail(item);
    } else if (name === 'play-album' || name === 'append-album') {
      await queue(selectedAlbum?.tracks || [], name === 'play-album' ? 'play' : 'append');
    } else if (name === 'play-artist' || name === 'append-artist') {
      await queue(selectedArtist?.topTracks || [], name === 'play-artist' ? 'play' : 'append');
    } else if (name === 'play-playlist' || name === 'append-playlist') {
      await queue(playlistTracks, name === 'play-playlist' ? 'play' : 'append');
    } else if (['play-page', 'append-page'].includes(name)) {
      await queue(tracks, name === 'play-page' ? 'play' : 'append');
    } else if (/^(?:album-|artist-|pl-)?(play|next|append|like)\//u.test(name)) {
      const match = /^(?:(album|artist|pl)-)?(play|next|append|like)\/(\d+)$/u.exec(name);
      const scope = match[1], operation = match[2], index = Number(match[3]);
      const list = scope === 'album' ? (selectedAlbum?.tracks || [])
        : scope === 'artist' ? (selectedArtist?.topTracks || [])
        : scope === 'pl' ? playlistTracks : tracks;
      const track = list[index];
      if (!track) throw new Error('列表已更新');
      if (operation === 'like') {
        await invoke(provider, 'setTrackLiked', { providerTrackId: track.providerTrackId, liked: true });
        message = '已加入平台喜欢列表';
      } else {
        await queue([track], { play: 'play', next: 'playNext', append: 'append' }[operation]);
      }
    } else if (name === 'login-web') await z.ui.openUrl(home[provider]);
    else if (name === 'save-account') {
      const next = { ...account() };
      for (const [id, key] of [['stream-cookie', 'cookie'], ['stream-token', 'accessToken']]) {
        if (fields[id]?.trim()) {
          if (/[\r\n]/u.test(fields[id]) || fields[id].length > 16384) throw new Error('账号凭据格式不正确');
          next[key] = fields[id].trim();
        }
      }
      if (['youtube', 'soundcloud'].includes(provider)) {
        const browser = fields['stream-browser']?.trim() || '';
        if (browser && !['chrome', 'edge', 'firefox', 'brave', 'chromium', 'opera', 'safari'].includes(browser)) throw new Error('不支持的浏览器');
        next.browser = browser || undefined;
      }
      const patch = { accounts: { ...saved.accounts, [provider]: next } };
      if (provider === 'tidal' && fields['stream-scope']?.trim()) next.scope = fields['stream-scope'].trim();
      if (provider === 'qobuz') {
        patch.qobuzAppId = fields['stream-app']?.trim() || saved.qobuzAppId;
        if (fields['stream-secret']?.trim()) patch.qobuzAppSecret = fields['stream-secret'].trim();
      }
      save(patch); message = '账号设置已保存';
    } else if (name === 'logout') {
      timers.clearInterval(qrTimer); qr = null; qrKey = '';
      const accounts = { ...saved.accounts }; delete accounts[provider]; save({ accounts }); message = '账号已移除';
    } else if (name === 'login-qr') {
      const key = (await ncm.login_qr_key({ timestamp: Date.now() })).body?.data?.unikey;
      if (!key) throw new Error('无法生成登录二维码');
      const data = (await ncm.login_qr_create({ key, qrimg: true })).body?.data?.qrimg;
      const match = /^data:image\/png;base64,(.+)$/u.exec(data || '');
      if (!match) throw new Error('登录二维码格式无效');
      qr = { format: 'png', bytes: [...Buffer.from(match[1], 'base64')] }; qrKey = key;
      timers.clearInterval(qrTimer);
      let checking = false;
      qrTimer = timers.setInterval(() => {
        if (checking) return; checking = true;
        loginCheck().catch(() => {}).finally(() => { checking = false; });
      }, 2500);
    } else if (name === 'login-check') await loginCheck();
    else if (name === 'phone-code' || name === 'phone-login') {
      const phone = fields['stream-phone']?.trim(), countrycode = fields['stream-country']?.trim() || '86';
      if (!/^\d{5,20}$/u.test(phone || '') || !/^\d{1,4}$/u.test(countrycode)) throw new Error('手机号或国家码不正确');
      if (name === 'phone-code') {
        const result = (await ncm.captcha_sent({ phone, ctcode: countrycode })).body;
        if (result?.code !== 200) throw new Error('验证码发送失败，请稍后再试');
        message = '验证码已发送';
      } else {
        const captcha = fields['stream-captcha']?.trim();
        if (!/^\d{4,8}$/u.test(captcha || '')) throw new Error('请填写短信验证码');
        const result = (await ncm.login_cellphone({ phone, countrycode, captcha })).body;
        if (!result?.cookie || result.code !== 200) throw new Error('登录失败，请检查验证码');
        if (!closed) save({ accounts: { ...saved.accounts, netease: { cookie: result.cookie } } });
        message = '网易云音乐已登录';
      }
    }
  } });

  try {
    await registerProviders();
  } catch (error) {
    closed = true; stop.abort(); task?.abort(); timers.clearInterval(qrTimer); page.close(); relay.close();
    throw error;
  }
  return () => { closed = true; stop.abort(); task?.abort(); timers.clearInterval(qrTimer); page.close(); relay.close(); };
};
