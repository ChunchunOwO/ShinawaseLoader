'use strict';
const { createEngine } = require('../main.cjs');
const { AsyncLocalStorage } = require('node:async_hooks');
const group = (kind, children, extra = {}) => ({ kind, children: children.filter(Boolean), ...extra });
const text = (value, tone, extra = {}) => ({ kind: 'text', text: String(value), ...(tone ? { tone } : {}), ...extra });
const button = (label, action, selected = false, extra = {}) => ({ kind: 'button', text: label, action, selected, ...extra });
const pill = (label, action, selected = false, extra = {}) => ({ kind: 'pill', text: label, action, selected, ...extra });
const field = (id, label, value = '', extra = {}) => ({ kind: 'field', id, text: label, value: String(value), ...extra });
const qualities = ['720p', '1080p', '1440p', '2160p', 'max'].map((value) => ({ value, label: value === 'max' ? '最高可用' : value }));
const providerLabel = (provider) => ({ bilibili: '哔哩哔哩', youtube: 'YouTube', local: '本地视频' }[provider] || provider || '未知');
const formatSec = (sec) => {
  const value = Number(sec);
  if (!Number.isFinite(value) || value <= 0) return '--:--';
  return `${Math.floor(value / 60)}:${String(Math.round(value) % 60).padStart(2, '0')}`;
};
const httpCover = (value) => typeof value === 'string' && /^https?:\/\//iu.test(value) ? value : '';

exports.activate = async function activate(ctx) {
  const { zankyo: z, settings, timers } = ctx;
  let saved = settings.get(), track = null, snapshot = null, candidates = [], video = null, phase = 'idle', message = '';
  let closed = false, page, revision = 0, work, hostActive = false;
  const stop = new AbortController(), requests = new AsyncLocalStorage();
  const relay = await z.media.createRelay();
  const engine = createEngine({
    dataDir: ctx.dataRoot,
    config: () => ({ ...ctx.config, bilibiliCookie: saved.bilibiliCookie || ctx.config.bilibiliCookie }),
    readBilibiliCookie: () => '',
    fetchImpl: (url, init = {}) => fetch(url, {
      ...init, redirect: 'error',
      signal: AbortSignal.any([stop.signal, ...(init.signal ? [init.signal] : []),
        ...(requests.getStore() ? [requests.getStore()] : []), AbortSignal.timeout(12000)]),
    }),
  });
  const refresh = () => { if (!closed) page?.refresh(); };
  function invalidate() {
    revision++; work?.abort(); video = null; candidates = []; relay.clear();
  }
  function expected(id) {
    if (id && track?.id !== id) throw new Error('曲目已切换，请重新操作。');
    if (!track) throw new Error('请先播放一首歌曲。');
    return revision;
  }
  async function publish(selected, current) {
    if (!selected) { video = null; return; }
    let url;
    if (selected.provider === 'local') {
      const file = engine.getVideoFileForProtocol(selected.id);
      if (!file?.filePath) throw new Error('本地 MV 文件不存在。');
      url = await relay.publishFile(file.filePath);
    } else {
      const stream = await engine.getStreamVariantForProtocol(selected.id, selected.selectedQualityId);
      if (!stream?.url) throw new Error(selected.provider === 'youtube' ? '此 YouTube MV 由原实现提供浏览器播放，请使用外部打开。' : '此 MV 暂无可用的视频流。');
      url = relay.publish(stream.url, stream.headers || {});
    }
    if (current !== revision || closed) return;
    video = {
      url, trackId: track.id, title: selected.title || track.title, sourceLabel: selected.provider,
      timingKey: `${z.providers.plugin}/network/${selected.provider}:${selected.sourceId || selected.id}`,
      quality: selected.qualityLabel || '本地', startSeconds: Math.max(0, selected.offsetMs / 1000),
      durationSeconds: selected.durationSeconds || 0, canLowerQuality: selected.provider !== 'local',
    };
    phase = 'ready'; message = 'MV 已就绪'; refresh();
  }
  async function search(query, automatic, abort) {
    const current = expected();
    phase = 'searching'; message = '正在匹配 MV…'; refresh();
    const local = engine.findLocalCandidates({ snapshot });
    const remembered = engine.getSelected({ trackId: track.id });
    if (automatic && remembered) {
      await publish(remembered, current);
      if (video) return;
    }
    if (automatic && local[0]?.score >= 0.7) {
      await publish(await engine.selectVideo({ trackId: track.id, videoId: local[0].id }), current);
      return;
    }
    const network = await requests.run(abort, () => engine.searchNetworkCandidates({
      snapshot, query, autoSelect: automatic,
    }));
    abort.throwIfAborted();
    if (current !== revision) return;
    candidates = [...local, ...network].slice(0, 24);
    if (automatic) await publish(engine.getSelected({ trackId: track.id }), current);
    if (!video) { phase = candidates.length ? 'candidates' : 'empty'; message = candidates.length ? '请选择匹配的 MV' : '未找到匹配 MV'; }
    refresh();
  }
  function startSearch(query, automatic) {
    work?.abort(); work = new AbortController();
    const abort = AbortSignal.any([stop.signal, work.signal, AbortSignal.timeout(18000)]);
    const current = revision;
    void search(query, automatic, abort).catch((error) => {
      if (!closed && current === revision && !work?.signal.aborted) {
        phase = 'error'; message = String(error.message).slice(0, 1024); refresh();
      }
    });
  }
  async function observe({ track: next, enabled = true, active = true }) {
    const wasActive = hostActive;
    hostActive = enabled && active;
    if (next?.id === track?.id) {
      const prefs = engine.getSettings();
      if (hostActive && !wasActive && track && prefs.enabled !== false && prefs.autoSearch !== false) startSearch(undefined, true);
      return;
    }
    invalidate(); track = next; phase = 'idle'; message = '';
    if (!track) { snapshot = null; refresh(); return; }
    const current = revision;
    const media = await z.core('media.current');
    if (current !== revision) return;
    snapshot = {
      trackId: track.id, title: track.title, artist: track.artist, durationSeconds: track.durationSeconds,
      ...(media?.mvTrack?.id === track.id && media.path ? { path: media.path } : {}),
    };
    const prefs = engine.getSettings();
    if (enabled && active && prefs.enabled !== false && prefs.autoSearch !== false) startSearch(undefined, true);
    refresh();
  }
  const handlers = {
    observe,
    status: async () => ({
      loggedIn: Boolean(saved.bilibiliCookie || ctx.config.bilibiliCookie), username: saved.bilibiliCookie ? '个人会话' : '',
      video,
      automatic: {
        trackId: track?.id || null, phase, message,
        candidates: candidates.map((row) => ({
          id: row.id, title: row.title || '', artist: row.artist || '',
          durationSeconds: row.durationSeconds || 0, score: row.score || 0, reasons: row.reasons || row.rawProviderJson?.reasons || [],
        })),
      },
      capabilities: Object.keys(handlers).filter((key) => key !== 'status'), qualities,
    }),
    async search({ trackId, query }) { expected(trackId); startSearch(query, false); },
    async select({ trackId, candidateId, signal }) {
      const current = expected(trackId); work?.abort();
      const selected = await requests.run(signal, () => engine.selectVideo({ trackId: track.id, videoId: candidateId }));
      signal.throwIfAborted();
      if (current !== revision) throw new Error('曲目已切换');
      await publish(selected, current);
    },
    async retry() { expected(); startSearch(undefined, true); },
    async clear() {
      expected(); work?.abort(); engine.clearSelected({ trackId: track.id });
      video = null; relay.clear(); phase = 'idle'; message = '已清除本曲 MV'; refresh();
    },
    async deactivate() { hostActive = false; invalidate(); phase = 'idle'; refresh(); },
    async quality({ quality }) {
      if (!qualities.some((item) => item.value === quality)) throw new Error('无效画质');
      engine.setSettings({ patch: { maxQuality: quality } }); engine.flush();
      if (!track) { refresh(); return; }
      const current = expected(), selected = engine.getSelected({ trackId: track.id });
      if (selected) {
        await engine.resolveStreams({ videoId: selected.id, forceRefresh: true });
        await publish(engine.getSelected({ trackId: track.id }), current);
      }
      refresh();
    },
    async lowerQuality({ url }) {
      if (url !== video?.url) return;
      const index = qualities.findIndex((item) => item.value === engine.getSettings().maxQuality);
      if (index > 0) await handlers.quality({ quality: qualities[index - 1].value });
    },
    async playbackFailed({ url }) {
      if (url !== video?.url) return;
      video = null; phase = 'error'; message = 'MV 播放失败，可降低画质或重试。'; refresh();
    },
    async skip({ trackId, candidateId }) {
      expected(trackId); candidates = candidates.filter((candidate) => candidate.id !== candidateId); refresh();
    },
    async load({ trackId, video: id, startSeconds = 0, signal }) {
      await handlers.select({ trackId, candidateId: id, signal });
      if (video) video.startSeconds = Math.max(0, Math.min(600, startSeconds));
    },
    async searchUrl({ query }) { return 'https://search.bilibili.com/video?keyword=' + encodeURIComponent(query); },
  };
  await z.providers.register('mv', 'network', { title: 'ECHO MV · 网络与本地' }, handlers);
  async function currentTrack() {
    const media = await z.core('media.current');
    if (media?.mvTrack?.id !== track?.id) await observe({ track: media?.mvTrack || null, enabled: false, active: false });
  }
  async function enable() {
    await z.settings.set({ lyricsWorkshopMvSource: { plugin: z.providers.plugin, provider: 'network' }, lyricsWorkshopMvResume: true });
  }
  async function ensureMvSelected() {
    if (typeof z.settings?.get !== 'function') return;
    try {
      const current = await z.settings.get();
      if (!current?.lyricsWorkshopMvSource && current?.lyricsWorkshopMvResume !== false) await enable();
    } catch (error) {
      if (/still loading|temporarily closed/iu.test(error?.message || '')) {
        timers.setTimeout(() => { if (!closed) void ensureMvSelected(); }, 1000);
      }
    }
  }
  void ensureMvSelected();

  function render() {
    const prefs = engine.getSettings(), selected = track && engine.getSelected({ trackId: track.id });
    const selectedThumb = httpCover(selected?.thumbnailUrl || selected?.coverUrl);
    return group('column', [
      group('card', [
        group('row', [
          group('column', [
            { kind: 'heading', text: track ? `${track.title} · ${track.artist || ''}` : '当前没有播放曲目', size: 20, weight: 'bold' },
            text(message || '播放歌曲后将在底栏显示「MV」按钮，点击即可开启原生 MV 视图。', phase === 'error' ? 'error' : 'muted', { size: 12 }),
          ], { gap: 4, grow: true }),
          group('row', [
            button('打开原生 MV 面板', 'open-mv', false, { tone: 'primary' }),
            button('启用此 MV 来源', 'enable'),
            button('刷新当前曲目', 'refresh'),
          ], { gap: 8, wrap: false, shrink: false }),
        ], { align: 'center', gap: 14 }),
      ], { padding: 18 }),
      selected && group('card', [
        group('row', [
          selectedThumb ? { kind: 'image', url: selectedThumb, width: 120, height: 68, radius: 8, shrink: false }
            : { kind: 'avatar', text: 'MV', width: 68, height: 68, radius: 10, shrink: false },
          group('column', [
            text(`已选 MV · ${selected.title}`, 'success', { size: 14, weight: 'semibold', truncate: true }),
            group('row', [
              { kind: 'badge', text: providerLabel(selected.provider) },
              { kind: 'badge', text: selected.qualityLabel || '默认画质' },
              { kind: 'badge', text: `起点偏移 ${selected.offsetMs || 0} ms` },
            ], { gap: 6 }),
          ], { gap: 4, grow: true }),
          group('row', [
            pill('-0.5s', 'nudge/-500'),
            pill('-0.1s', 'nudge/-100'),
            pill('+0.1s', 'nudge/100'),
            pill('+0.5s', 'nudge/500'),
            pill('检测音频起点', 'detect-start'),
            pill('在浏览器打开', 'external'),
          ], { gap: 6, wrap: true, shrink: false }),
        ], { align: 'center', gap: 14 }),
      ], { padding: 16 }),
      { kind: 'split', gap: 16, children: [
        group('column', [
          group('card', [
            group('row', [
              field('mv-query', '搜索网络 MV 关键词', '', { submit: 'search', grow: true }),
              button('搜索候选', 'search', false, { tone: 'primary', shrink: false }),
              button('重新匹配', 'retry', false, { shrink: false }),
              button('清除本曲', 'clear', false, { shrink: false }),
            ], { align: 'end', wrap: false, gap: 8 }),
            group('row', [
              field('mv-url', '绑定自定义 Bilibili / YouTube 链接', '', { grow: true }),
              button('绑定链接', 'bind', false, { shrink: false }),
              button('导入本地视频', 'local', false, { shrink: false }),
            ], { align: 'end', wrap: false, gap: 8 }),
          ], { padding: 14, gap: 10 }),
          group('row', [
            { kind: 'heading', text: `MV 候选 · ${candidates.length}`, size: 15 },
            { kind: 'spacer' },
            text('点击候选即可切换并同步到原生 MV 界面', 'muted', { size: 11 }),
          ], { align: 'center' }),
          group('scroll', candidates.length
            ? candidates.map((row, index) => {
                const thumb = httpCover(row.thumbnailUrl || row.coverUrl);
                const isSelected = selected?.id === row.id;
                const reasons = (row.reasons || row.rawProviderJson?.reasons || []).slice(0, 3);
                return group('item', [
                  thumb ? { kind: 'image', url: thumb, width: 96, height: 54, radius: 8, shrink: false }
                    : { kind: 'avatar', text: row.provider === 'local' ? 'F' : 'V', width: 54, height: 54, radius: 8, shrink: false },
                  group('column', [
                    group('row', [
                      text(row.title || '未命名视频', undefined, { size: 13, weight: 'semibold', truncate: true, grow: true }),
                      { kind: 'badge', text: `${Math.round((row.score || 0) * 100)}%`, tone: isSelected ? 'primary' : undefined },
                    ], { align: 'center', wrap: false, gap: 6 }),
                    text([providerLabel(row.provider), row.artist || '', formatSec(row.durationSeconds)].filter(Boolean).join(' · '), 'muted', { size: 11, truncate: true }),
                    reasons.length > 0 && group('row', reasons.map((reason) => ({ kind: 'badge', text: reason, tone: 'muted' })), { gap: 4 }),
                  ], { gap: 3, grow: true }),
                  group('row', [
                    pill(isSelected ? '当前已选' : '选择', 'select/' + index, isSelected, { tone: isSelected ? 'primary' : undefined }),
                    row.providerUrl && pill('外部打开', 'external/' + index),
                  ], { gap: 6, wrap: false, shrink: false }),
                ], { action: 'select/' + index, selected: isSelected, padding: 10, gap: 12 });
              })
            : [group('card', [text('播放曲目后会自动查找本地与网络 MV 候选。', 'muted', { size: 12 })], { padding: 20 })],
            { height: 420, gap: 8 }),
        ], { gap: 12, grow: true }),
        group('column', [
          group('card', [
            { kind: 'heading', text: 'MV 设置与画质', size: 15 },
            text('最高画质上限', 'muted', { size: 11 }),
            group('row', qualities.map((item) => pill(item.label, 'quality/' + item.value, prefs.maxQuality === item.value)), { gap: 6 }),
            { kind: 'divider' },
            button(prefs.autoSearch ? '自动搜索网络 MV：开' : '自动搜索网络 MV：关', 'automatic', prefs.autoSearch, { kind: 'switch' }),
            button(prefs.titleOnlySearch ? '只用歌曲名搜 MV：开' : '只用歌曲名搜 MV：关', 'title-only', prefs.titleOnlySearch, { kind: 'switch' }),
            button(prefs.allow60fps ? '允许 60fps：开' : '允许 60fps：关', 'fps', prefs.allow60fps, { kind: 'switch' }),
          ], { padding: 16, gap: 10 }),
          selected && group('card', [
            { kind: 'heading', text: '起播点偏移设置', size: 15 },
            field('mv-offset', 'MV 起点偏移（毫秒，±600000）', selected.offsetMs || 0),
            button('保存偏移', 'offset'),
          ], { padding: 16, gap: 8 }),
          group('card', [
            { kind: 'heading', text: 'Bilibili 账号（高画质 Cookie）', size: 15 },
            field('mv-cookie', saved.bilibiliCookie ? '更新 Cookie（已配置）' : '输入哔哩哔哩 Cookie', '', { secret: true }),
            group('row', [button('保存账号', 'account'), button('移除账号', 'logout')], { gap: 8 }),
          ], { padding: 16, gap: 8 }),
        ], { width: 320, gap: 12, shrink: false }),
      ] },
    ], { gap: 14 });
  }

  page = z.ui.createPage({ id: 'mv', label: 'MV', render, async action(name, fields) {
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(18000)]);
    if (name === 'refresh') await currentTrack();
    else if (name === 'enable') { await enable(); message = '已选为原生 MV 来源'; }
    else if (name === 'open-mv') { await enable(); await z.call('ui.openMv'); }
    else if (name === 'automatic' || name === 'title-only' || name === 'fps') {
      const key = { automatic: 'autoSearch', 'title-only': 'titleOnlySearch', fps: 'allow60fps' }[name];
      engine.setSettings({ patch: { [key]: !engine.getSettings()[key] } }); engine.flush();
    } else if (name === 'retry') await handlers.retry();
    else if (name === 'clear') await handlers.clear();
    else if (name === 'search') await handlers.search({ query: fields['mv-query']?.trim(), trackId: track?.id });
    else if (name.startsWith('quality/')) await handlers.quality({ quality: name.slice(8) });
    else if (name.startsWith('select/')) {
      const row = candidates[Number(name.slice(7))]; if (!row) throw new Error('候选已更新');
      await handlers.select({ trackId: track?.id, candidateId: row.id, signal }); await enable();
    } else if (name === 'local') {
      const current = expected(), id = track.id;
      const files = await z.ui.choosePath();
      if (current !== revision || track.id !== id) throw new Error('曲目已切换');
      if (files?.[0]) await publish(engine.bindLocalVideo({ trackId: id, filePath: files[0] }), current);
    } else if (name === 'bind') {
      const current = expected();
      const selected = engine.bindUrl({ trackId: track.id, url: fields['mv-url']?.trim() });
      await publish(selected, current);
    } else if (name.startsWith('nudge/')) {
      const current = expected(), delta = Number(name.slice(6));
      const selected = engine.getSelected({ trackId: track.id });
      if (!selected) throw new Error('请先选择 MV');
      const offsetMs = Math.max(-600000, Math.min(600000, (Number(selected.offsetMs) || 0) + delta));
      await publish(engine.setOffset({ trackId: track.id, offsetMs }), current);
    } else if (name === 'offset') {
      const current = expected(), offsetMs = Number(fields['mv-offset']);
      if (!Number.isFinite(offsetMs) || Math.abs(offsetMs) > 600000) throw new Error('偏移范围为 ±600000 毫秒');
      await publish(engine.setOffset({ trackId: track.id, offsetMs }), current);
    } else if (name === 'detect-start') {
      const current = expected(), id = track.id, selected = engine.getSelected({ trackId: id });
      if (!selected) throw new Error('请先选择 MV');
      const result = await engine.detectAudioStart({ videoId: selected.id });
      if (current !== revision) throw new Error('曲目已切换');
      await publish(engine.applyAudioStart({
        trackId: id, videoId: selected.id,
        startMs: result.startMs, expectedOffsetMs: selected.offsetMs,
      }), current);
    } else if (name === 'external' || name.startsWith('external/')) {
      const selected = name === 'external' ? engine.getSelected({ trackId: track?.id }) : candidates[Number(name.slice(9))];
      if (selected?.providerUrl) await z.ui.openUrl(selected.providerUrl);
      else throw new Error('本地视频请使用原生 MV 面板播放。');
    } else if (name === 'account') {
      const cookie = fields['mv-cookie']?.trim();
      if (!cookie || /[\r\n]/u.test(cookie) || cookie.length > 16384) throw new Error('Cookie 格式不正确');
      saved = settings.set({ bilibiliCookie: cookie }); message = '账号已保存';
    } else if (name === 'logout') { saved = settings.set({ bilibiliCookie: '' }); message = '账号已移除'; }
  } });

  await currentTrack();
  let polling = false;
  const timer = timers.setInterval(() => {
    if (polling || closed) return; polling = true;
    currentTrack().catch((error) => { message = error.message; refresh(); }).finally(() => { polling = false; });
  }, 1500);
  return () => {
    closed = true; stop.abort(); work?.abort(); timers.clearInterval(timer); page.close();
    relay.close(); engine.flush(); engine.dispose();
  };
};
