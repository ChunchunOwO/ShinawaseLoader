'use strict';
const { createHash } = require('node:crypto');
const { create } = require('./providers.cjs');
const { createLyricsNormalizer } = require('./normalizer.cjs');
const names = { 'amll-ttml': 'AMLL TTML', netease: '网易云音乐', qqmusic: 'QQ 音乐', lrclib: 'LRCLIB' };
const group = (kind, children, extra = {}) => ({ kind, children: children.filter(Boolean), ...extra });
const text = (value, tone, extra = {}) => ({ kind: 'text', text: String(value), ...(tone ? { tone } : {}), ...extra });
const button = (label, action, selected = false, extra = {}) => ({ kind: 'button', text: label, action, selected, ...extra });
const pill = (label, action, selected = false, extra = {}) => ({ kind: 'pill', text: label, action, selected, ...extra });
const field = (id, label, value = '', extra = {}) => ({ kind: 'field', id, text: label, value: String(value), ...extra });
const hash = (input) => createHash('sha256').update(input).digest('hex').slice(0, 32);
const identity = (track) => hash([track.title, track.artist, Math.round(track.durationSeconds || 0)].join('\0'));
const sourceId = (candidate) => `${candidate.provider}:${candidate.providerLyricsId || hash(candidate.syncedLyrics || candidate.karaokeLyrics || candidate.plainLyrics || '')}`;
const lyrics = (candidate) => Object.fromEntries(['instrumental', 'plainLyrics', 'syncedLyrics', 'karaokeLyrics', 'translationLyrics', 'romanizationLyrics']
  .filter((key) => candidate[key] != null).map((key) => [key, candidate[key]]));

const parseTimedMap = (raw) => {
  const map = new Map();
  for (const line of String(raw || '').split(/\r?\n/u)) {
    const match = /^\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\](.*)$/u.exec(line.trim());
    if (!match) continue;
    const ms = (Number(match[1]) * 60 + Number(match[2])) * 1000 + Number((match[3] || '0').padEnd(3, '0').slice(0, 3));
    const bucket = Math.round(ms / 250) * 250;
    const value = match[4].trim();
    if (value && !map.has(bucket)) map.set(bucket, value);
  }
  return map;
};

const parsePreviewLines = (candidate) => {
  const source = candidate.karaokeLyrics || candidate.syncedLyrics || '';
  const transMap = parseTimedMap(candidate.translationLyrics);
  const romMap = parseTimedMap(candidate.romanizationLyrics);
  if (source) {
    const lines = [];
    for (const rawLine of String(source).split(/\r?\n/u)) {
      const match = /^\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\](.*)$/u.exec(rawLine.trim());
      if (!match) continue;
      const cleaned = match[4].replace(/<\d+,\d+(?:,\d+)?>/gu, '').trim();
      const time = `${match[1].padStart(2, '0')}:${match[2]}`;
      const ms = (Number(match[1]) * 60 + Number(match[2])) * 1000 + Number((match[3] || '0').padEnd(3, '0').slice(0, 3));
      const bucket = Math.round(ms / 250) * 250;
      lines.push({
        time,
        text: cleaned || '♪',
        translation: transMap.get(bucket) || '',
        romanization: romMap.get(bucket) || '',
      });
    }
    if (lines.length) return lines;
  }
  return String(candidate.plainLyrics || (candidate.instrumental ? '纯音乐' : ''))
    .split(/\r?\n/u)
    .filter(Boolean)
    .map((line) => ({ time: '--:--', text: line.trim(), translation: '', romanization: '' }));
};

exports.activate = async function activate(ctx) {
  const { zankyo: z, settings, timers } = ctx;
  let saved = settings.get(), media = null, query = '', source = 'all', candidates = [], selected = -1;
  let syncedOnly = false, translatedOnly = false, showOptions = false, showRaw = true;
  let message = '', busy = false, page, closed = false, revision = 0, task, resultSequence;
  let automatic = false, pendingAutomatic = ctx.config.forceEnable === true;
  const stop = new AbortController(), api = create(() => saved);
  const options = () => ({ ...ctx.config, ...saved });

  function normalizer() {
    const config = options();
    return createLyricsNormalizer({
      enabled: config.normalizeEnabled, traditionalToSimplified: config.normalizeTraditional,
      kanaMode: config.normalizeKana, stripNoiseWords: config.normalizeNoise, keepVersionTags: config.normalizeKeepVersion,
      includeArtist: config.normalizeIncludeArtist,
    });
  }
  function queryTrack(current = media) {
    if (!current) throw new Error('请先播放一首歌曲。');
    return {
      trackId: current.catalog?.id || null, title: current.title, artist: current.artist || '',
      album: current.metadata?.album || null, durationSeconds: current.durationSeconds || null,
    };
  }
  function cleanCandidate(candidate) {
    return {
      provider: candidate.provider, providerLyricsId: candidate.providerLyricsId || null,
      sourceId: sourceId(candidate), title: candidate.title || '', artist: candidate.artist || '', album: candidate.album || '',
      durationSeconds: candidate.durationSeconds || null, ...lyrics(candidate),
    };
  }
  async function lookup(track, signal, ids, useMemory) {
    const clean = normalizer(), normalized = {
      ...track, title: clean.normalize(track.title),
      artist: options().normalizeIncludeArtist ? clean.normalize(track.artist || '') : '',
    };
    const memory = saved.choices?.[identity(track)];
    if (useMemory && memory && ids.includes(memory.provider) && memory.id) {
      const exact = await api.byId(memory.provider, memory.id, track, signal).catch(() => null);
      if (exact) return [cleanCandidate(exact)];
    }
    const searches = await Promise.allSettled(ids.map((id) => api.search(id, normalized, signal)));
    signal.throwIfAborted();
    if (searches.every((result) => result.status === 'rejected')) throw new Error('歌词来源暂时不可用，请稍后重试或切换来源。');
    const unique = new Map();
    for (const result of searches) {
      if (result.status !== 'fulfilled') continue;
      for (const candidate of result.value) {
        const value = cleanCandidate(candidate);
        const key = hash(JSON.stringify(lyrics(value)));
        if (Buffer.byteLength(JSON.stringify(value)) <= 1024 * 1024 && !unique.has(key)) unique.set(key, value);
      }
    }
    const results = [...unique.values()].slice(0, 32);
    if (useMemory && memory) {
      const chosen = results.find((candidate) => candidate.sourceId === memory.sourceId);
      if (chosen) return [chosen];
    }
    return results;
  }
  const enabledSources = () => (saved.sources || Object.keys(names)).filter((id) => names[id]);
  const registerProviders = () => Promise.all([
    z.providers.register('lyrics', 'whitebox', { title: '歌词匹配白盒 · 多源与记忆' }, {
      lookup: ({ track, signal, automatic }) => lookup(track, signal, enabledSources(), automatic),
    }),
    ...Object.keys(names).map((id) => z.providers.register('lyrics', id, { title: '白盒 · ' + names[id] }, {
      lookup: ({ track, signal, automatic }) => lookup(track, signal, [id], automatic),
    })),
  ]);

  async function search() {
    const current = revision, track = queryTrack();
    task?.abort(); task = new AbortController();
    const signal = AbortSignal.any([stop.signal, task.signal, AbortSignal.timeout(16000)]);
    busy = true; message = ''; page.refresh();
    try {
      const searchTrack = query.trim() ? { ...track, title: normalizer().normalize(query.trim()), artist: '' } : track;
      const result = await z.core('lyrics.search', {
        source: { plugin: z.providers.plugin, provider: source === 'all' ? 'whitebox' : source },
        track: searchTrack,
      });
      signal.throwIfAborted();
      if (current !== revision) return;
      candidates = result; selected = result.length ? 0 : -1; resultSequence = media.sequence;
      message = result.length ? `找到 ${result.length} 个候选` : '未找到可用歌词，可以修改关键词或切换来源。';
    } finally { if (current === revision) { busy = false; page.refresh(); } }
  }

  async function refreshTrack() {
    const current = await z.core('media.current');
    if (closed) return;
    if (current?.sequence !== media?.sequence) {
      revision++; task?.abort(); media = current; candidates = []; selected = -1; query = ''; busy = false; message = '';
      page.refresh();
    } else media = current;
    if (pendingAutomatic) {
      try {
        await z.call('ui.lyricsProvider', { enabled: true, source: { plugin: z.providers.plugin, provider: 'whitebox' } });
        pendingAutomatic = false; automatic = true; page.refresh();
      } catch (error) {
        if (!/still loading|temporarily closed/iu.test(error?.message || '')) throw error;
      }
    } else {
      try {
        const state = await z.call('ui.lyricsProvider', {});
        const active = Boolean(state?.enabled && state?.source?.plugin === z.providers.plugin && state?.source?.provider === 'whitebox');
        if (active !== automatic) { automatic = active; page.refresh(); }
      } catch {}
    }
  }

  const candidateScoreLabel = (row) => {
    if (row.instrumental) return '纯音乐';
    if (!media?.title) return '';
    const norm = (value) => normalizer().normalize(String(value || '')).toLowerCase();
    const tExact = norm(row.title) && norm(row.title) === norm(media.title);
    const aClose = !media.artist || !row.artist || norm(row.artist).includes(norm(media.artist)) || norm(media.artist).includes(norm(row.artist));
    if (tExact && aClose) {
      if (Number.isFinite(media.durationSeconds) && Number.isFinite(row.durationSeconds) && Math.abs(media.durationSeconds - row.durationSeconds) <= 3) return '100%';
      return '96%';
    }
    if (tExact) return '88%';
    return row.karaokeLyrics ? '82%' : row.syncedLyrics ? '76%' : '65%';
  };

  function render() {
    const config = options();
    const visibleCandidates = candidates
      .map((row, origIndex) => ({ row, origIndex }))
      .filter(({ row }) => {
        if (syncedOnly && !row.syncedLyrics && !row.karaokeLyrics) return false;
        if (translatedOnly && !row.translationLyrics) return false;
        return true;
      });
    const candidate = candidates[selected];
    const previewLines = candidate ? parsePreviewLines(candidate) : [];
    const rawLyricsText = candidate ? (candidate.karaokeLyrics || candidate.syncedLyrics || candidate.plainLyrics || '纯音乐').slice(0, 60000) : '';

    const leftList = group('scroll', visibleCandidates.length
      ? visibleCandidates.map(({ row, origIndex }) => {
          const scoreLabel = candidateScoreLabel(row);
          return group('item-card', [
            group('row', [
              text(names[row.provider] || row.provider, undefined, { size: 11, weight: 'bold' }),
              row.karaokeLyrics && { kind: 'badge', text: '逐字', tone: 'primary' },
              (row.syncedLyrics && !row.karaokeLyrics) && { kind: 'badge', text: '时间轴' },
              row.translationLyrics && { kind: 'badge', text: '翻译', tone: 'success' },
              row.romanizationLyrics && { kind: 'badge', text: '罗马音' },
              { kind: 'spacer' },
              scoreLabel && text(scoreLabel, 'primary', { size: 11, weight: 'bold', shrink: false }),
            ], { align: 'center', gap: 4, wrap: false }),
            text(row.title || '未命名歌词', undefined, { size: 13, weight: 'semibold', truncate: true }),
            text([row.artist, row.album].filter(Boolean).join(' · ') || '未知歌手', 'muted', { size: 11, truncate: true }),
          ], { action: `preview/${origIndex}`, selected: selected === origIndex, padding: 10, gap: 4 });
        })
      : [group('card', [text(busy ? '正在搜索歌词来源…' : '播放歌曲后点击「重新匹配」，或输入关键词搜索。', 'muted', { size: 12 })], { padding: 16 })],
      { width: 320, height: 440, gap: 8, shrink: false });

    const rightPreview = group('column', candidate ? [
      group('card', [
        group('row', [
          group('column', [
            { kind: 'heading', text: candidate.title || '未命名歌词', size: 16, weight: 'bold' },
            text([
              names[candidate.provider] || candidate.provider,
              candidate.artist || '未知歌手',
              candidate.instrumental ? '纯音乐' : candidate.karaokeLyrics ? '逐字歌词' : candidate.syncedLyrics ? '时间轴歌词' : '纯文本',
            ].filter(Boolean).join(' · '), 'muted', { size: 12 }),
          ], { gap: 3, grow: true }),
          group('row', [
            pill(showRaw ? '收起原文' : 'LRC 原文', 'toggle-raw', showRaw),
            button('应用本曲', 'apply'),
            button('应用并记住选择', 'remember', false, { tone: 'primary' }),
          ], { gap: 6, wrap: false, shrink: false }),
        ], { align: 'center', gap: 10, wrap: false }),
      ], { padding: 14 }),
      group('scroll', previewLines.slice(0, 140).map((line) => group('row', [
        text(line.time, 'muted', { size: 11, width: 46, shrink: false }),
        group('column', [
          text(line.text, undefined, { size: 13, weight: 'medium' }),
          line.translation && text(line.translation, 'muted', { size: 12 }),
          line.romanization && text(line.romanization, 'muted', { size: 11 }),
        ], { gap: 2, grow: true }),
      ], { align: 'start', wrap: false, gap: 10, padding: 4 })), { height: showRaw ? 240 : 380, gap: 4 }),
      showRaw && { kind: 'code', text: rawLyricsText },
    ] : [
      group('card', [text('从左侧选择一条候选歌词，这里会预览对齐时间轴、翻译与罗马音。', 'muted')], { padding: 24 }),
    ], { gap: 10, grow: true });

    return group('column', [
      group('row', [
        { kind: 'heading', text: '歌词匹配白盒', size: 22, weight: 'bold' },
        { kind: 'badge', text: media ? `${media.title} · ${media.artist || '未知歌手'}` : '当前没有播放曲目' },
        { kind: 'spacer' },
        { kind: 'checkbox', text: automatic ? '自动匹配：开' : '启用白盒自动匹配', action: 'automatic', selected: automatic },
        pill('标准化与偏移', 'toggle-options', showOptions),
      ], { align: 'center', gap: 8 }),
      group('row', [
        field('lyrics-query', '搜索关键词（留空按当前曲目匹配）', query, { submit: 'search', grow: true }),
        button(busy ? '匹配中…' : '搜索', 'search', false, { tone: 'primary', shrink: false }),
        button('刷新当前曲目', 'refresh', false, { shrink: false }),
        button('忘记本曲选择', 'forget', false, { shrink: false }),
      ], { align: 'end', wrap: false, gap: 8 }),
      group('row', [
        pill('全部来源', 'source/all', source === 'all'),
        ...Object.entries(names).map(([id, label]) => pill(label, 'source/' + id, source === id)),
        { kind: 'spacer' },
        { kind: 'checkbox', text: '仅时间轴', action: 'filter-synced', selected: syncedOnly },
        { kind: 'checkbox', text: '仅翻译', action: 'filter-translated', selected: translatedOnly },
      ], { align: 'center', gap: 6 }),
      message && text(message, 'muted', { size: 12 }),
      { kind: 'split', gap: 16, children: [leftList, rightPreview] },
      showOptions && group('columns', [
        group('card', [
          { kind: 'heading', text: '本曲歌词微调', size: 15 },
          field('lyrics-offset', '偏移（毫秒，±10000）', '0'),
          group('row', [button('应用偏移', 'offset'), button('清除歌词覆盖', 'clear'), button('标记为纯音乐', 'instrumental')]),
        ], { padding: 16, gap: 10 }),
        group('card', [
          { kind: 'heading', text: '查询标准化与自动来源', size: 15 },
          group('row', [
            ...[['normalizeEnabled', '标准化'], ['normalizeTraditional', '繁简转换'], ['normalizeNoise', '移除噪声'],
              ['normalizeKeepVersion', '保留版本标记'], ['normalizeIncludeArtist', '包含歌手']].map(([id, label]) =>
              pill(`${label}：${config[id] ? '开' : '关'}`, 'option/' + id, Boolean(config[id]))),
            pill(`假名：${config.normalizeKana || 'off'}`, 'kana'),
          ], { gap: 6 }),
          text('自动匹配来源', 'muted', { size: 12 }),
          group('row', Object.entries(names).map(([id, label]) => ({
            kind: 'checkbox', text: label, action: 'enabled/' + id, selected: enabledSources().includes(id),
          })), { gap: 8 }),
        ], { padding: 16, gap: 10 }),
      ]),
    ], { gap: 12 });
  }

  page = z.ui.createPage({ id: 'lyrics', label: '歌词匹配', render, async action(name, fields) {
    if (name === 'refresh') await refreshTrack();
    else if (name === 'search') { query = fields['lyrics-query'] || ''; await search(); }
    else if (name === 'toggle-options') showOptions = !showOptions;
    else if (name === 'toggle-raw') showRaw = !showRaw;
    else if (name === 'filter-synced') syncedOnly = !syncedOnly;
    else if (name === 'filter-translated') translatedOnly = !translatedOnly;
    else if (name.startsWith('source/')) { source = name.slice(7); if (source !== 'all' && !names[source]) throw new Error('未知来源'); }
    else if (name.startsWith('preview/')) selected = Number(name.slice(8));
    else if (name === 'automatic') {
      const result = await z.call('ui.lyricsProvider', { enabled: !automatic, source: { plugin: z.providers.plugin, provider: 'whitebox' } });
      automatic = result.enabled;
    } else if (name === 'apply' || name === 'remember') {
      const candidate = candidates[selected];
      if (!candidate || resultSequence !== media?.sequence) throw new Error('曲目或候选已更新，请重新匹配。');
      const track = queryTrack();
      await z.core('lyrics.applyProvider', { expectedSequence: resultSequence, lyrics: lyrics(candidate) });
      if (name === 'remember') {
        const choices = { ...saved.choices };
        delete choices[identity(track)];
        choices[identity(track)] = { provider: candidate.provider, id: candidate.providerLyricsId || null, sourceId: candidate.sourceId };
        while (Object.keys(choices).length > 128) delete choices[Object.keys(choices)[0]];
        saved = settings.set({ choices });
      }
      message = name === 'remember' ? '已应用并记住本曲选择' : '已应用本曲歌词';
    } else if (name === 'forget') {
      const choices = { ...saved.choices }; delete choices[identity(queryTrack())]; saved = settings.set({ choices });
      message = '已忘记本曲选择';
    } else if (['offset', 'clear', 'instrumental'].includes(name)) {
      if (!media) throw new Error('请先播放歌曲');
      const offsetMs = Number(fields['lyrics-offset']);
      if (name === 'offset' && (!Number.isFinite(offsetMs) || Math.abs(offsetMs) > 10000)) throw new Error('偏移范围为 ±10000 毫秒');
      await z.core('lyrics.editCurrent', { expectedSequence: media.sequence, operation: name, offsetMs });
      message = '本曲歌词已更新';
    } else if (name.startsWith('option/')) {
      const id = name.slice(7); saved = settings.set({ [id]: !options()[id] });
    } else if (name === 'kana') {
      const values = ['off', 'auto', 'hiragana', 'katakana'];
      saved = settings.set({ normalizeKana: values[(values.indexOf(options().normalizeKana || 'off') + 1) % values.length] });
    } else if (name.startsWith('enabled/')) {
      const id = name.slice(8), values = enabledSources();
      if (!names[id]) throw new Error('未知来源');
      const sources = values.includes(id) ? values.filter((value) => value !== id) : [...values, id];
      if (!sources.length) throw new Error('至少保留一个自动匹配来源');
      saved = settings.set({ sources });
    }
  } });

  try {
    await registerProviders();
  } catch (error) {
    closed = true; stop.abort(); task?.abort(); page.close();
    throw error;
  }

  let polling = false;
  const timer = timers.setInterval(() => {
    if (closed || polling) return; polling = true;
    refreshTrack().catch((error) => { message = error.message; page.refresh(); }).finally(() => { polling = false; });
  }, 1500);
  await refreshTrack();
  return () => { closed = true; stop.abort(); task?.abort(); timers.clearInterval(timer); page.close(); };
};
