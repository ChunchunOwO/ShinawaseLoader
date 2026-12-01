#!/usr/bin/env node
import { appendFileSync, closeSync, createReadStream, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, statSync, lstatSync, writeFileSync, rmSync, copyFileSync, renameSync, watch } from 'node:fs';
import { createServer } from 'node:http';
import { basename, dirname, extname, join, normalize, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { isZip, readZip } from './echomod-archive.mjs';
import { copy as i18nCopy, normalizeLocale } from './i18n.mjs';
import { PATCH_REVISION } from './echo-asar.mjs';
import { detectEchoRuntime, nativeExecutableNames, readEchoReleaseVersion } from './echo-runtime.mjs';
import { launchZankyo } from './zankyo-session.mjs';
import { ZankyoMods } from './zankyo-mods.mjs';
import { ZankyoUi } from './zankyo-ui.mjs';
import { fingerprintStock, readRuntimeFingerprint, syncModdedRuntime } from './runtime-sync.mjs';
import { DEFAULT_UPDATE_MIRRORS, UPDATE_PACKAGES, UPDATE_REPO, acquireLock, createDeadline, createSourceHealth, dropStaleCache, fetchBuffer, fetchFirstValid, fetchSmallFromSources, isNetworkFailure, normalizeMirrorBases, parseMirrorManifest } from './update-net.mjs';
import {
  DARWIN_APP_NAMES,
  LINUX_EXE_NAMES,
  echoUserDataDirectory,
  installRootFromTarget,
  isEchoExecutablePath,
  isPlaytestPath,
  linuxSteamRoots,
  loaderStateDirectory,
  rankEchoInstall,
  resourcesDirForExecutable,
} from './platform.mjs';

const c = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  cyan: '\x1b[36m',
  bCyan: '\x1b[96m',
  green: '\x1b[32m',
  bGreen: '\x1b[92m',
  yellow: '\x1b[33m',
  bYellow: '\x1b[93m',
  red: '\x1b[31m',
  bRed: '\x1b[91m',
  magenta: '\x1b[35m',
  bMagenta: '\x1b[95m',
  white: '\x1b[97m',
  gray: '\x1b[90m',
};
const printLogo = (subtitle = loaderVersion) => {
  const art = [
    '███████╗██╗  ██╗██╗███╗   ██╗ █████╗ ██╗    ██╗ █████╗ ███████╗███████╗',
    '██╔════╝██║  ██║██║████╗  ██║██╔══██╗██║    ██║██╔══██╗██╔════╝██╔════╝',
    '███████╗███████║██║██╔██╗ ██║███████║██║ █╗ ██║███████║███████╗█████╗  ',
    '╚════██║██╔══██║██║██║╚██╗██║██╔══██║██║███╗██║██╔══██║╚════██║██╔══╝  ',
    '███████║██║  ██║██║██║ ╚████║██║  ██║╚███╔███╔╝██║  ██║███████║███████╗',
    '╚══════╝╚═╝  ╚═╝╚═╝╚═╝  ╚═══╝╚═╝  ╚═╝ ╚══╝╚══╝ ╚═╝  ╚═╝╚══════╝╚══════╝',
  ];
  for (const line of art) console.log(`${c.white}${line}${c.reset}`);
  if (subtitle) console.log(`${c.gray}${subtitle}${c.reset}`);
};

const readChoice = (items, hint) => new Promise((resolve) => {
  if (!process.stdin.isTTY) return resolve(items[0]?.value);
  let index = 0;
  const draw = () => {
    process.stdout.write('\x1b[2J\x1b[H');
    printLogo();
    process.stdout.write('\n');
    items.forEach((item, i) => {
      const tone = i === index ? `${c.cyan}${c.bold}` : c.gray;
      process.stdout.write(`  ${item.key}  ${tone}${item.label}${c.reset}\n`);
    });
    if (hint) process.stdout.write(`\n${c.gray}  ${hint}${c.reset}\n`);
  };
  const cleanup = () => {
    try { process.stdin.setRawMode(false); } catch {}
    process.stdin.removeListener('data', onData);
  };
  const onData = (buf) => {
    const bytes = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
    if (bytes[0] === 3) { cleanup(); process.exit(130); }
    if (bytes[0] === 13 || bytes[0] === 10) { cleanup(); process.stdout.write('\n'); return resolve(items[index].value); }
    if (bytes[0] === 27 && bytes[1] === 91) {
      if (bytes[2] === 65) index = (index + items.length - 1) % items.length;
      if (bytes[2] === 66) index = (index + 1) % items.length;
      draw();
      return;
    }
    const digit = String.fromCharCode(bytes[0]);
    const found = items.findIndex((item) => String(item.key) === digit);
    if (found >= 0) { index = found; draw(); }
  };
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.on('data', onData);
  draw();
});

const loaderDir = dirname(fileURLToPath(import.meta.url));
const loaderVersion = '1.9.0.3';
const DEFAULT_MARKET_CATALOG_URL = 'https://echo.shiinasuki.com/mod-market/index.json';
// Last verified Steam host. Do not treat FileVersion as an Electron ABI.
// Isolated runtime tracks the installed asar/exe via runtime-sync.mjs.
const alignedEchoProduct = 'echo-steam';
const alignedEchoVersion = '26.10.26';
const alignedElectronVersion = '43.8.1';
// 5105150 is ECHO Playtest.
const echoSteamAppId = '5105090';
const echoUserDataFolderName = 'ECHO Steam';
const root = resolve(process.env.ECHO_MOD_HOME || loaderDir);
const workspaceRoot = resolve(process.env.ECHO_WORKSPACE_ROOT || join(root, '..'));
const gameRoot = resolve(process.env.ECHO_GAME_ROOT || join(root, '..'));
const modsRoot = resolve(process.env.ECHO_MODS_HOME || join(gameRoot, 'Mods'));
const pluginsRoot = resolve(process.env.ECHO_PLUGINS_HOME || join(gameRoot, 'Plugins'));
const logsRoot = resolve(process.env.ECHO_LOGS_HOME || join(root, 'Logs'));
const statePath = join(root, 'loader-state.json');
const loaderConfigPath = join(root, 'loader.config.json');
const installedRoot = join(modsRoot, 'installed');
const installedPluginsRoot = join(pluginsRoot, 'installed');
const dropRoot = modsRoot;
const processedRoot = join(modsRoot, '.processed');
const processedPluginsRoot = join(pluginsRoot, '.processed');
const defaultPort = Number(process.env.ECHO_MOD_PORT || 17862);
const defaultDebugPort = Number(process.env.ECHO_MOD_DEBUG_PORT || 9229);
const togetherRelayPort = Number(process.env.ECHO_TOGETHER_RELAY_PORT || 47891);
const togetherModId = 'echo.listen-together';
const packageTypes = new Set(['echo-external-mod', 'echo-plugin-package', 'echo-next-plugin-package', 'echo-workshop-item']);
const packageExtensions = new Set(['.echomod', '.echo']);
const maxPackageBytes = 512 * 1024 * 1024;
const logFilePath = join(logsRoot, 'loader.log');
const errorLogPath = join(logsRoot, 'errors.log');
const logRanks = { DEBUG: 10, INFO: 20, WARN: 30, ERROR: 40 };
let configuredLogLevel = 'INFO';

const readJson = (file, fallback) => {
  try { return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/u, '')); } catch { return fallback; }
};
// Cheap change token used to validate mtime-keyed caches without re-reading file contents.
const fileToken = (file) => {
  const stats = statSync(file, { throwIfNoEntry: false });
  return stats ? `${stats.mtimeMs}:${stats.size}` : 'missing';
};
const writeJson = (file, value) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
};
const formatLogValue = (value) => {
  if (value instanceof Error) return value.stack || value.message;
  if (typeof value === 'string') return value;
  try { return JSON.stringify(value); } catch { return String(value); }
};
// Lines are batched and appended once per event-loop turn instead of two
// synchronous appends per line (chatty Mods forward every console call here),
// and each file rotates to <name>.1 past maxLogBytes so it cannot grow without
// bound. The exit hook flushes whatever is still pending.
let logsDirReady = false;
let pendingLogText = '';
let pendingErrorText = '';
let logFlushScheduled = false;
const maxLogBytes = 8 * 1024 * 1024;
const logRotateCheckBytes = 512 * 1024;
let logBytesSinceRotateCheck = logRotateCheckBytes;
const rotateLogFile = (file) => {
  const stats = statSync(file, { throwIfNoEntry: false });
  if (!stats || stats.size < maxLogBytes) return;
  try { renameSync(file, `${file}.1`); } catch {}
};
const flushLogs = () => {
  logFlushScheduled = false;
  if (!pendingLogText && !pendingErrorText) return;
  const text = pendingLogText;
  const errors = pendingErrorText;
  pendingLogText = '';
  pendingErrorText = '';
  try {
    if (!logsDirReady) {
      mkdirSync(logsRoot, { recursive: true });
      logsDirReady = true;
    }
    if (logBytesSinceRotateCheck >= logRotateCheckBytes) {
      logBytesSinceRotateCheck = 0;
      rotateLogFile(logFilePath);
      rotateLogFile(errorLogPath);
    }
    if (text) appendFileSync(logFilePath, text, 'utf8');
    if (errors) appendFileSync(errorLogPath, errors, 'utf8');
    logBytesSinceRotateCheck += text.length + errors.length;
  } catch { logsDirReady = false; }
};
process.on('exit', flushLogs);
const log = (level, message, ...values) => {
  const normalizedLevel = String(level || 'INFO').toUpperCase();
  const severity = normalizedLevel.endsWith(':ERROR') ? 'ERROR' : normalizedLevel.endsWith(':WARN') ? 'WARN' : normalizedLevel.endsWith(':DEBUG') ? 'DEBUG' : normalizedLevel.endsWith(':INFO') || normalizedLevel.endsWith(':LOG') ? 'INFO' : normalizedLevel;
  if ((logRanks[severity] || logRanks.INFO) < (logRanks[configuredLogLevel] || logRanks.INFO)) return;
  const line = `[${new Date().toISOString()}] [${normalizedLevel}] ${message}${values.length ? ` ${values.map(formatLogValue).join(' ')}` : ''}`;
  pendingLogText += `${line}\n`;
  if (severity === 'ERROR') pendingErrorText += `${line}\n`;
  if (!logFlushScheduled) {
    logFlushScheduled = true;
    setImmediate(flushLogs);
  }
  const method = severity === 'ERROR' ? console.error : severity === 'WARN' ? console.warn : console.log;
  method(line);
};

const defaultUiSettings = Object.freeze({
  density: 'comfortable',
  accentColor: '',
  animations: true,
  cardLayout: 'list',
  showModDescriptions: true,
  showModVersions: true,
  showModIds: true,
  rememberFilters: true,
  modSort: 'name',
  modFilter: 'all',
  lastShinawasePage: 'mods',
  // Default off: the Steam launch reminder popup is opt-in.
  steamLaunchReminder: false,
  showTitlebarBrand: true,
});
const sanitizeUiSettings = (value) => {
  const input = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const pick = (key, allowed) => (allowed.includes(input[key]) ? input[key] : defaultUiSettings[key]);
  const bool = (key) => (typeof input[key] === 'boolean' ? input[key] : defaultUiSettings[key]);
  return {
    density: pick('density', ['comfortable', 'compact']),
    accentColor: typeof input.accentColor === 'string' && /^#[0-9a-f]{6}$/iu.test(input.accentColor) ? input.accentColor.toLowerCase() : '',
    animations: bool('animations'),
    cardLayout: pick('cardLayout', ['list', 'grid']),
    showModDescriptions: bool('showModDescriptions'),
    showModVersions: bool('showModVersions'),
    showModIds: bool('showModIds'),
    rememberFilters: bool('rememberFilters'),
    modSort: pick('modSort', ['name', 'recent', 'enabled']),
    modFilter: pick('modFilter', ['all', 'active', 'inactive']),
    lastShinawasePage: typeof input.lastShinawasePage === 'string' && /^[a-z0-9._/-]{1,160}$/iu.test(input.lastShinawasePage)
      ? input.lastShinawasePage : defaultUiSettings.lastShinawasePage,
    steamLaunchReminder: bool('steamLaunchReminder'),
    showTitlebarBrand: bool('showTitlebarBrand'),
  };
};

const loaderConfig = readJson(loaderConfigPath, {
  autoStart: false,
  autoStartMode: 'manual',
  enableWebConsole: false,
  showConsole: false,
  port: 17862,
  debugPort: 9229,
  loadMode: 'external-cdp',
  safeMode: false,
  debugMode: false,
  injectIntervalMs: 5000,
  startupDelayMs: 500,
  logLevel: 'info',
  nativeHost: true,
  nativePort: 17863,
  nativeMemoryApi: true,
  autoUpdate: true,
  marketUrl: DEFAULT_MARKET_CATALOG_URL,
  ui: { ...defaultUiSettings },
});
const marketCatalogUrl = String(process.env.ECHO_MOD_MARKET_URL || loaderConfig.marketUrl || DEFAULT_MARKET_CATALOG_URL).trim() || DEFAULT_MARKET_CATALOG_URL;
let marketAuth = (loaderConfig.marketAuth && typeof loaderConfig.marketAuth === 'object') ? loaderConfig.marketAuth : null;
const persistMarketAuth = (value) => {
  marketAuth = value && typeof value === 'object' ? value : null;
  writeJson(loaderConfigPath, { ...readJson(loaderConfigPath, loaderConfig), marketAuth });
  return marketAuth;
};

let uiSettings = sanitizeUiSettings(loaderConfig.ui);
const persistUiSettings = (patch) => {
  uiSettings = sanitizeUiSettings({ ...uiSettings, ...(patch && typeof patch === 'object' ? patch : {}) });
  writeJson(loaderConfigPath, { ...readJson(loaderConfigPath, loaderConfig), ui: uiSettings });
  zankyoMods?.uiSettingsChanged(uiSettings);
  return uiSettings;
};
const persistAutoUpdate = (enabled) => {
  const next = enabled !== false;
  writeJson(loaderConfigPath, { ...readJson(loaderConfigPath, loaderConfig), autoUpdate: next });
  return next;
};
const autoUpdateEnabled = () => readJson(loaderConfigPath, loaderConfig).autoUpdate !== false;

const args = process.argv.slice(2);
if (args[0]?.toLowerCase() === '--gpui') args[0] = 'gpui';
const command = args[0] && !args[0].startsWith('-') ? args.shift() : 'serve';
const devMode = command === 'dev';
const option = (name, fallback = null) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const hasFlag = (...names) => names.some((name) => args.includes(name));
const clamp = (value, min, max, fallback) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
};

const loadModeValue = String(option('--load-mode', option('--mode', process.env.ECHO_MOD_LOAD_MODE || loaderConfig.loadMode || 'external-cdp'))).toLowerCase();
const loadMode = new Set(['external-cdp', 'attach-only', 'disabled']).has(loadModeValue) ? loadModeValue : 'external-cdp';
const autoStartModeValue = String(loaderConfig.autoStartMode || (loaderConfig.autoStart === true ? 'app-asar-bridge' : 'manual')).toLowerCase();
const autoStartMode = new Set(['manual', 'app-asar-bridge']).has(autoStartModeValue) ? autoStartModeValue : 'manual';
const autoStart = loaderConfig.autoStart === true && autoStartMode === 'app-asar-bridge';
const safeMode = hasFlag('--safe-mode', '--no-mods') || String(process.env.ECHO_MOD_SAFE_MODE || '').toLowerCase() === 'true' || loaderConfig.safeMode === true;
let debugMode = hasFlag('--debug', '--debug-mode') || String(process.env.ECHO_MOD_DEBUG || '').toLowerCase() === 'true' || loaderConfig.debugMode === true;
const injectIntervalMs = clamp(option('--inject-interval', process.env.ECHO_MOD_INJECT_INTERVAL || loaderConfig.injectIntervalMs), 1000, 60000, 5000);
const startupDelayMs = clamp(option('--startup-delay', process.env.ECHO_MOD_STARTUP_DELAY || loaderConfig.startupDelayMs), 0, 30000, 500);
const requestedLogLevel = String(option('--log-level', process.env.ECHO_MOD_LOG_LEVEL || loaderConfig.logLevel || (debugMode ? 'debug' : 'info'))).toUpperCase();
configuredLogLevel = Object.hasOwn(logRanks, requestedLogLevel) ? requestedLogLevel : (debugMode ? 'DEBUG' : 'INFO');
const setDebugMode = (enabled) => {
  debugMode = enabled === true;
  configuredLogLevel = debugMode ? 'DEBUG' : (Object.hasOwn(logRanks, requestedLogLevel) && requestedLogLevel !== 'DEBUG' ? requestedLogLevel : 'INFO');
  writeJson(loaderConfigPath, { ...readJson(loaderConfigPath, loaderConfig), debugMode, logLevel: configuredLogLevel.toLowerCase() });
  log('INFO', `debug ${debugMode ? 'on' : 'off'}`);
  return debugMode;
};
const port = Number(option('--port', process.env.ECHO_MOD_PORT || loaderConfig.port || defaultPort));

// Browser pages can reach 127.0.0.1, so the API refuses (a) Host headers that are
// not loopback (DNS rebinding) and (b) any request carrying an Origin header
// without the per-install token, which only the renderer receives (loader UI, plus
// the apiAuthShim page patch that lets existing mods call /api/* unchanged).
// Non-browser clients (testing SDK, PowerShell, curl) send no Origin and pass.
const apiTokenPath = join(root, '.api-token');
const apiToken = command === 'gpui' ? null : (() => {
  try {
    const saved = readFileSync(apiTokenPath, 'utf8').trim();
    if (/^[0-9a-f]{48}$/u.test(saved)) return saved;
  } catch {}
  const fresh = randomBytes(24).toString('hex');
  try { writeFileSync(apiTokenPath, fresh, { mode: 0o600 }); } catch {}
  return fresh;
})();
const hasApiToken = (request) => {
  const given = Buffer.from(String(request.headers['x-shinawase-token'] || ''));
  const expected = Buffer.from(apiToken);
  return given.length === expected.length && timingSafeEqual(given, expected);
};
const debugPort = Number(option('--debug-port', process.env.ECHO_MOD_DEBUG_PORT || loaderConfig.debugPort || defaultDebugPort));
const nativeHostEnabled = !safeMode && loaderConfig.nativeHost !== false && !hasFlag('--no-native-host');
const nativeMemoryApi = nativeHostEnabled && loaderConfig.nativeMemoryApi !== false;
const nativePort = Number(option('--native-port', process.env.ECHO_NATIVE_PORT || loaderConfig.nativePort || 17863));
const inspectPort = Number(option('--inspect-port', process.env.ECHO_INSPECT_PORT || loaderConfig.inspectPort || 9230));
const nativeStatusPath = join(root, 'native-host.json');
const echoExe = option('--echo', null);
const userDataRoot = loaderStateDirectory();
const selectionPath = join(userDataRoot, 'selection.json');
const echoUserDataPath = () => echoUserDataDirectory({ folderName: echoUserDataFolderName });
const persistLocale = (value) => {
  const localeValue = normalizeLocale(value) || 'zh';
  const selection = readJson(selectionPath, {});
  writeJson(selectionPath, { ...selection, locale: localeValue });
  writeJson(loaderConfigPath, { ...readJson(loaderConfigPath, loaderConfig), locale: localeValue });
  return localeValue;
};
const DISCLAIMER_CONSENT_PHRASE = '我同意';
const isDisclaimerAccepted = () => readJson(selectionPath, {}).disclaimerAccepted === true;
const persistDisclaimerAccepted = () => {
  const selection = readJson(selectionPath, {});
  writeJson(selectionPath, {
    ...selection,
    disclaimerAccepted: true,
    disclaimerAcceptedAt: new Date().toISOString(),
  });
  return true;
};
const detectLocale = () => normalizeLocale(option('--locale', process.env.ECHO_LOADER_LOCALE || loaderConfig.locale || readJson(selectionPath, {}).locale || process.env.LANG));
let locale = detectLocale();
const t = (key) => (i18nCopy[locale || 'zh'] || i18nCopy.zh)[key] || key;
const promptLocale = async () => {
  if (!process.stdin.isTTY) return persistLocale(process.env.LANG?.toLowerCase().startsWith('zh') ? 'zh' : 'en');
  const picked = await readChoice(
    [{ key: '1', label: '中文', value: 'zh' }, { key: '2', label: 'English', value: 'en' }],
    '1 / 2    arrows    Enter',
  );
  return persistLocale(picked);
};
const loaderStats = { startedAt: Date.now(), injects: 0, lastInjectAt: null, lastError: null };

const exportableConfigKeys = [
  'autoStart', 'autoStartMode', 'enableWebConsole', 'showConsole', 'port', 'debugPort', 'loadMode',
  'safeMode', 'debugMode', 'injectIntervalMs', 'startupDelayMs', 'logLevel', 'nativeHost', 'nativePort',
  'nativeMemoryApi', 'inspectPort', 'autoUpdate',
];
const exportLoaderSettings = () => {
  const config = readJson(loaderConfigPath, loaderConfig);
  const settings = {};
  for (const key of exportableConfigKeys) if (config[key] !== undefined) settings[key] = config[key];
  return {
    type: 'shinawase-loader-settings',
    version: 1,
    exportedAt: new Date().toISOString(),
    loaderVersion,
    settings: { ...settings, locale: locale || 'zh', ui: uiSettings },
  };
};
const configPortKeys = new Set(['port', 'debugPort', 'nativePort', 'inspectPort']);
const configBooleanKeys = new Set(['autoStart', 'enableWebConsole', 'showConsole', 'safeMode', 'debugMode', 'nativeHost', 'nativeMemoryApi', 'autoUpdate']);
// Imported values land in loader.config.json and are read on the next start, so
// a bad port or a non-boolean flag must be rejected here rather than stop the
// Loader from booting.
const isValidConfigValue = (key, value) => {
  if (configPortKeys.has(key)) return Number.isInteger(value) && value >= 1 && value <= 65535;
  if (configBooleanKeys.has(key)) return typeof value === 'boolean';
  if (key === 'injectIntervalMs' || key === 'startupDelayMs') return Number.isInteger(value) && value >= 0 && value <= 3600000;
  return typeof value === 'string' && value.length <= 64;
};
const importLoaderSettings = (payload) => {
  const wrapper = payload && typeof payload === 'object' ? payload : null;
  const source = wrapper && wrapper.settings && typeof wrapper.settings === 'object' ? wrapper.settings : wrapper;
  if (!source || typeof source !== 'object' || Array.isArray(source)) throw new Error('settings_import_invalid');
  const applied = [];
  const requiresRestart = [];
  const config = readJson(loaderConfigPath, loaderConfig);
  for (const key of exportableConfigKeys) {
    if (source[key] === undefined || JSON.stringify(config[key]) === JSON.stringify(source[key])) continue;
    if (!isValidConfigValue(key, source[key])) throw new Error(`settings_import_invalid_${key}`);
    config[key] = source[key];
    if (key === 'debugMode') applied.push(key);
    else requiresRestart.push(key);
  }
  writeJson(loaderConfigPath, config);
  if (typeof source.debugMode === 'boolean' && source.debugMode !== debugMode) setDebugMode(source.debugMode);
  if (typeof source.locale === 'string' && normalizeLocale(source.locale)) {
    if (normalizeLocale(source.locale) !== (locale || 'zh')) applied.push('locale');
    locale = persistLocale(source.locale);
  }
  if (source.ui && typeof source.ui === 'object') {
    persistUiSettings(source.ui);
    applied.push('ui');
  }
  log('INFO', `settings imported applied=[${applied.join(',')}] restart=[${requiresRestart.join(',')}]`);
  return { ok: true, applied, requiresRestart, locale: locale || 'zh', ui: uiSettings };
};

const readState = () => {
  const state = readJson(statePath, { version: 2, mods: {} });
  return { version: 2, mods: {}, ...state, mods: state?.mods && typeof state.mods === 'object' ? state.mods : {} };
};
const saveState = (state) => writeJson(statePath, state);
const safeId = (id) => typeof id === 'string' && /^[a-z0-9][a-z0-9._-]{1,63}$/iu.test(id);
const safeRelative = (value) => {
  if (typeof value !== 'string' || !value || value.includes('\0')) throw new Error('invalid_mod_file');
  // Convert backslashes before normalize(): POSIX normalize() treats '\' as an
  // ordinary character, so 'a\..\..\x' would otherwise slip past the traversal
  // check on non-Windows hosts. Windows verdicts are unchanged.
  const clean = normalize(value.replaceAll('\\', '/')).replaceAll('\\', '/');
  if (clean === '.' || clean.startsWith('../') || clean === '..' || clean.startsWith('/') || /^[a-z]:/iu.test(clean)) throw new Error('invalid_mod_file');
  return clean;
};
const packageKind = (type) => type === 'echo-plugin-package' || type === 'echo-next-plugin-package' ? 'plugin' : 'mod';
const installedDirectory = (id, kind = 'mod') => join(kind === 'plugin' ? installedPluginsRoot : installedRoot, id);
const manifestNames = ['echo.mod.json', 'echo.plugin.json', 'manifest.json'];
const findPackage = (id, preferredKind = null) => {
  if (!safeId(id)) return null;
  const kinds = preferredKind === 'plugin' ? ['plugin', 'mod'] : preferredKind === 'mod' ? ['mod', 'plugin'] : ['mod', 'plugin'];
  for (const kind of kinds) {
    const directory = installedDirectory(id, kind);
    for (const manifestName of manifestNames) {
      const path = join(directory, manifestName);
      const manifest = readJson(path, null);
      if (manifest) return { id, kind, directory, manifest, manifestName };
    }
  }
  return null;
};
const readManifest = (id, kind = null) => findPackage(id, kind)?.manifest || null;
// A package can be on disk with no loader-state record: an install interrupted
// between the folder write and the state write, a hand-copied folder, or a file
// dropped in by an older Loader. The Mods page reads state while the Market
// reads disk, so such a package looks installed in one and missing in the other.
// Register it disabled - visible and togglable, and never injected until the
// user opts in.
// An interrupted import writes the manifest before the payload files, so a
// manifest alone does not prove the package is usable.
const hasPackageEntry = (record) => {
  const manifest = record.manifest || {};
  try {
    const entry = safeRelative(manifest.entry || manifest.main || manifest.zankyo?.entry || (record.kind === 'plugin' ? 'plugin.js' : 'mod.js'));
    return existsSync(join(record.directory, entry));
  } catch { return false; }
};
const packagesOnDisk = () => {
  const found = [];
  for (const [directory, kind] of [[installedRoot, 'mod'], [installedPluginsRoot, 'plugin']]) {
    let entries = [];
    try { entries = readdirSync(directory, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (!entry.isDirectory() || !safeId(entry.name)) continue;
      const record = findPackage(entry.name, kind);
      if (record && hasPackageEntry(record)) found.push({ id: entry.name, kind: record.kind });
    }
  }
  return found;
};
const reconcileStateWithDisk = () => {
  const state = readState();
  const missing = packagesOnDisk().filter(({ id }) => !state.mods[id]);
  if (!missing.length) return [];
  for (const { id, kind } of missing) state.mods[id] = { kind, enabled: false, importedAt: null };
  saveState(state);
  log('INFO', `registered unrecorded packages on disk: ${missing.map(({ id }) => id).join(', ')}`);
  return missing.map(({ id }) => id);
};
const configPath = (id, manifest = null) => {
  const record = findPackage(id);
  if (!record || !manifest) throw new Error('mod_not_installed');
  return join(record.directory, safeRelative(manifest.config || 'config.json'));
};
const readModConfig = (id) => {
  const record = findPackage(id);
  const manifest = record?.manifest;
  if (!manifest) throw new Error('mod_not_installed');
  return readJson(configPath(id, manifest), {});
};
const readModConfigSchema = (id, manifest = readManifest(id), knownRecord = null) => {
  if (!manifest?.configSchema) return null;
  if (typeof manifest.configSchema === 'object') return manifest.configSchema;
  if (typeof manifest.configSchema !== 'string') return null;
  const record = knownRecord || findPackage(id);
  return record ? readJson(join(record.directory, safeRelative(manifest.configSchema)), null) : null;
};
const writeModConfig = (id, config) => {
  const record = findPackage(id);
  const manifest = record?.manifest;
  if (!manifest) throw new Error('mod_not_installed');
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('mod_config_object_required');
  writeJson(configPath(id, manifest), config);
};
const iconMime = new Map([
  ['.svg', 'image/svg+xml'], ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'], ['.webp', 'image/webp'], ['.ico', 'image/x-icon'],
]);
const iconCache = new Map();
const iconDataUrl = (id, manifest, knownRecord = null) => {
  if (!manifest?.icon) return null;
  const record = knownRecord || findPackage(id);
  if (!record) return null;
  const iconPath = join(record.directory, safeRelative(manifest.icon));
  const mime = iconMime.get(extname(iconPath).toLowerCase());
  if (!mime) return null;
  const token = fileToken(iconPath);
  if (token === 'missing') return null;
  const cached = iconCache.get(iconPath);
  if (cached?.token === token) return cached.dataUrl;
  const dataUrl = `data:${mime};base64,${readFileSync(iconPath).toString('base64')}`;
  iconCache.set(iconPath, { token, dataUrl });
  return dataUrl;
};
const modSummaries = () => {
  const state = readState();
  return Object.keys(state.mods).sort().flatMap((id) => {
    const entry = state.mods[id] || {};
    const record = findPackage(id, entry.kind);
    if (!record) return [];
    const manifest = record.manifest;
    return [{
      id,
      kind: record.kind,
      folder: record.kind === 'plugin' ? 'Plugins' : 'Mods',
      name: manifest.name || id,
      version: manifest.version || '1.0.0',
      description: manifest.description || '',
      iconDataUrl: iconDataUrl(id, manifest, record),
      configFile: manifest.config || 'config.json',
      configSchema: readModConfigSchema(id, manifest, record),
      configUi: typeof manifest.configUi === 'string' ? manifest.configUi : null,
      enabled: state.mods[id].enabled === true,
      importedAt: typeof entry.importedAt === 'string' ? entry.importedAt : null,
      directory: record.directory,
      main: Boolean(manifest.main || manifest.native?.main || manifest.nativeShell),
      native: Boolean(manifest.native || manifest.main || manifest.nativeShell),
      nativeMemory: manifest.native?.memory === true,
      gpui: Boolean(manifest.gpui?.entry),
      zankyo: Boolean(manifest.zankyo?.entry),
      electron: Boolean(manifest.entry || manifest.main || manifest.native?.main || manifest.nativeShell),
    }];
  });
};

const mimeTypes = new Map([
  ['.js', 'text/javascript; charset=utf-8'], ['.mjs', 'text/javascript; charset=utf-8'], ['.cjs', 'text/javascript; charset=utf-8'],
  ['.html', 'text/html; charset=utf-8'], ['.htm', 'text/html; charset=utf-8'], ['.css', 'text/css; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'], ['.txt', 'text/plain; charset=utf-8'], ['.md', 'text/markdown; charset=utf-8'],
  ['.svg', 'image/svg+xml'], ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.gif', 'image/gif'], ['.webp', 'image/webp'],
  ['.ico', 'image/x-icon'], ['.wasm', 'application/wasm'], ['.woff', 'font/woff'], ['.woff2', 'font/woff2'], ['.dll', 'application/octet-stream'],
  ['.node', 'application/octet-stream'], ['.so', 'application/octet-stream'], ['.dylib', 'application/octet-stream'],
]);
const modFile = (id, fileName) => {
  if (!safeId(id)) throw new Error('invalid_mod_id');
  const record = findPackage(id);
  if (!record) throw new Error('mod_not_installed');
  const base = resolve(record.directory);
  const target = resolve(base, safeRelative(fileName));
  if (relative(base, target).startsWith('..')) throw new Error('invalid_mod_file');
  const metadata = lstatSync(target, { throwIfNoEntry: false });
  if (!metadata?.isFile() || metadata.isSymbolicLink()) throw new Error('mod_file_missing');
  return { target, contentType: mimeTypes.get(extname(target).toLowerCase()) || 'application/octet-stream' };
};

const packageFile = (path, data) => ({ path: safeRelative(path), data: Buffer.isBuffer(data) ? data : Buffer.from(data) });
const projectNativeShellManifest = (workshop, entry) => ({
  id: workshop.id,
  name: workshop.title || workshop.id,
  version: workshop.version || '1.0.0',
  description: entry?.description || '',
  entry: entry?.renderer || 'mod.js',
  nativeShell: workshop.content?.entry || 'native-shell.json',
  config: entry?.config || 'config.json',
  configSchema: entry?.configSchema,
  configUi: entry?.configUi,
  icon: entry?.icon,
  minEchoVersion: workshop.compatibility?.minEchoVersion,
  content: workshop.content,
});
const collectDirectoryFiles = (directory, skipName) => {
  const files = [];
  const visit = (current, prefix = '') => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const filePath = join(current, entry.name);
      const packagePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) visit(filePath, packagePath);
      else if (entry.isFile() && packagePath.toLowerCase() !== skipName.toLowerCase()) files.push(packageFile(packagePath, readFileSync(filePath)));
    }
  };
  visit(directory);
  return files;
};
const packagePayloadFromDirectory = (directory) => {
  const manifestName = ['echo.mod.json', 'echo.plugin.json', 'manifest.json'].find((name) => existsSync(join(directory, name)));
  if (manifestName) {
    const manifest = readJson(join(directory, manifestName), null);
    if (!manifest) throw new Error('mod_manifest_invalid');
    return {
      type: manifestName === 'echo.plugin.json' ? 'echo-plugin-package' : 'echo-external-mod',
      manifest,
      manifestFile: manifestName,
      files: collectDirectoryFiles(directory, manifestName),
    };
  }
  const workshop = readJson(join(directory, 'echo.workshop.json'), null);
  if (!workshop || workshop.type !== 'echo-workshop-item' || workshop.content?.kind !== 'native-shell') throw new Error('mod_manifest_missing');
  const entry = readJson(join(directory, String(workshop.content.entry || 'native-shell.json')), {});
  return {
    type: 'echo-workshop-item',
    manifest: projectNativeShellManifest(workshop, entry),
    manifestFile: 'echo.workshop.json',
    files: collectDirectoryFiles(directory, 'echo.workshop.json'),
    workshop,
  };
};
const packagePayloadFromZip = (source) => {
  const entries = readZip(readFileSync(source), { maxBytes: maxPackageBytes });
  // Reject case-insensitive duplicate paths across all entries (manifest
  // included) before selecting one manifest: a case-variant second manifest
  // would otherwise land in the file list and overwrite the imported manifest
  // on a case-insensitive file system.
  const seenEntryPaths = new Set();
  for (const entry of entries) {
    const key = entry.path.replaceAll('\\', '/').toLowerCase();
    if (seenEntryPaths.has(key)) throw new Error('duplicate_mod_file');
    seenEntryPaths.add(key);
  }
  const byPath = new Map(entries.map((entry) => [entry.path.replaceAll('\\', '/').toLowerCase(), entry]));
  const manifestEntry = ['echo.mod.json', 'echo.plugin.json', 'manifest.json', 'echo.workshop.json'].map((name) => byPath.get(name)).find(Boolean);
  if (!manifestEntry) throw new Error('mod_manifest_missing');
  let manifest = JSON.parse(manifestEntry.data.toString('utf8'));
  let type = manifestEntry.path.toLowerCase().endsWith('plugin.json') ? 'echo-plugin-package' : 'echo-external-mod';
  if (manifestEntry.path.toLowerCase().endsWith('workshop.json')) {
    if (manifest.type === 'echo-workshop-item' && manifest.content?.kind === 'native-shell') {
      const nested = byPath.get(String(manifest.content.entry || 'native-shell.json').toLowerCase());
      const entry = nested ? JSON.parse(nested.data.toString('utf8')) : {};
      return {
        type: 'echo-workshop-item',
        manifest: projectNativeShellManifest(manifest, entry),
        manifestFile: manifestEntry.path,
        files: entries.filter((entryFile) => entryFile.path !== manifestEntry.path).map((entryFile) => packageFile(entryFile.path, entryFile.data)),
        workshop: manifest,
      };
    }
    if (manifest.content?.entry) {
      const nested = byPath.get(String(manifest.content.entry).toLowerCase());
      if (nested) {
        const packageValue = JSON.parse(nested.data.toString('utf8'));
        manifest = packageValue.manifest || manifest;
        type = packageValue.type || type;
      }
    }
  }
  return { type, manifest, manifestFile: manifestEntry.path, files: entries.filter((entry) => entry.path !== manifestEntry.path).map((entry) => packageFile(entry.path, entry.data)) };
};
const readPackagePayload = (source) => {
  const resolved = resolve(source);
  if (statSync(resolved).isDirectory()) return packagePayloadFromDirectory(resolved);
  const bytes = readFileSync(resolved);
  if (bytes.length > maxPackageBytes) throw new Error('echomod_too_large');
  if (isZip(bytes)) return packagePayloadFromZip(resolved);
  const payload = JSON.parse(bytes.toString('utf8'));
  return { ...payload, files: (Array.isArray(payload.files) ? payload.files : []).map((file) => packageFile(file.path, file.encoding === 'base64' ? Buffer.from(String(file.content || ''), 'base64') : String(file.content ?? ''))) };
};
const importPackage = (source) => {
  const payload = readPackagePayload(source);
  if (!payload || !packageTypes.has(payload.type) || !payload.manifest || !safeId(payload.manifest.id)) throw new Error('invalid_echomod_package');
  const kind = packageKind(payload.type);
  const nativeOnly = !payload.manifest.entry && !payload.manifest.main && payload.manifest.zankyo?.entry;
  const manifest = { ...payload.manifest, ...(!nativeOnly ? { entry: payload.manifest.entry || payload.manifest.main || (kind === 'plugin' ? 'plugin.js' : 'mod.js') } : {}) };
  const files = Array.isArray(payload.files) ? payload.files : [];
  const target = installedDirectory(manifest.id, kind);
  // Seed the duplicate check with the manifest file names this import writes
  // below, so no payload file can overwrite them after writeJson runs.
  const seenPaths = new Set([kind === 'plugin' ? 'echo.plugin.json' : 'echo.mod.json']);
  if (payload.type === 'echo-workshop-item' && payload.workshop) seenPaths.add('echo.workshop.json');
  const validatedFiles = files.map((file) => {
    const path = safeRelative(file?.path);
    const pathKey = process.platform === 'win32' ? path.toLowerCase() : path;
    if (seenPaths.has(pathKey)) throw new Error('duplicate_mod_file');
    seenPaths.add(pathKey);
    const data = Buffer.isBuffer(file.data) ? file.data : Buffer.from(String(file.content ?? ''));
    if (data.length > maxPackageBytes) throw new Error('mod_file_too_large');
    const targetFile = join(target, path);
    if (relative(target, targetFile).startsWith('..')) throw new Error('invalid_mod_file');
    return { path, data };
  });
  const entryPath = safeRelative(manifest.entry || manifest.zankyo.entry);
  const samePath = (left, right) => process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
  if (!validatedFiles.some((file) => samePath(file.path, entryPath))) throw new Error('mod_entry_missing');
  if (manifest.zankyo !== undefined) {
    if (!manifest.zankyo || typeof manifest.zankyo.entry !== 'string') throw new Error('invalid_zankyo_entry');
    const zankyoEntry = safeRelative(manifest.zankyo.entry);
    if (!validatedFiles.some((file) => samePath(file.path, zankyoEntry))) throw new Error('zankyo_entry_missing');
  }
  rmSync(installedDirectory(manifest.id, 'mod'), { recursive: true, force: true });
  rmSync(installedDirectory(manifest.id, 'plugin'), { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  writeJson(join(target, kind === 'plugin' ? 'echo.plugin.json' : 'echo.mod.json'), manifest);
  if (payload.type === 'echo-workshop-item' && payload.workshop) {
    writeJson(join(target, 'echo.workshop.json'), payload.workshop);
  }
  for (const file of validatedFiles) {
    const path = file.path;
    const targetFile = join(target, path);
    mkdirSync(dirname(targetFile), { recursive: true });
    writeFileSync(targetFile, file.data);
  }
  const state = readState();
  const previous = state.mods[manifest.id] || {};
  state.mods[manifest.id] = { ...previous, kind, enabled: previous.enabled === true, importedAt: new Date().toISOString() };
  saveState(state);
  if (manifest.id === togetherModId) void syncTogetherRelay();
  void notifyNativeHost('install');
  log('INFO', `installed ${kind} ${manifest.id} v${manifest.version || '1.0.0'}`);
  return manifest;
};

const removeMod = (id) => {
  if (!safeId(id)) throw new Error('invalid_mod_id');
  const state = readState();
  rmSync(installedDirectory(id, 'mod'), { recursive: true, force: true });
  rmSync(installedDirectory(id, 'plugin'), { recursive: true, force: true });
  delete state.mods[id];
  saveState(state);
  if (id === togetherModId) void syncTogetherRelay();
  void notifyNativeHost('uninstall');
  log('INFO', `uninstalled package ${id}`);
};
const setEnabled = (id, enabled) => {
  if (!safeId(id) || !findPackage(id)) throw new Error('mod_not_installed');
  const state = readState();
  const record = findPackage(id);
  state.mods[id] = { ...(state.mods[id] || {}), kind: record?.kind || 'mod', enabled };
  saveState(state);
  if (id === togetherModId) void syncTogetherRelay();
  void notifyNativeHost(enabled ? 'enable' : 'disable');
  log('INFO', `${enabled ? 'enabled' : 'disabled'} mod ${id}`);
};

const nativeHostUrl = () => {
  const status = readJson(nativeStatusPath, null);
  return `http://127.0.0.1:${Number(status?.port || nativePort)}`;
};
const callNativeHost = async (body) => {
  const remote = await fetch(`${nativeHostUrl()}/call`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  return remoteJson(remote);
};
const notifyNativeHost = async (reason = 'reload') => {
  if (!nativeHostEnabled) return null;
  try {
    // Package changes restart only the packages that changed; an explicit API
    // reload restarts all of them.
    const remote = await fetch(`${nativeHostUrl()}/reload`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ changedOnly: reason !== 'api' }) });
    return remoteJson(remote);
  } catch (error) {
    log('DEBUG', `native host reload skipped (${reason})`, error instanceof Error ? error.message : String(error));
    return null;
  }
};

const dropLocations = [
  { kind: 'mod', root: modsRoot, processedRoot },
  { kind: 'plugin', root: pluginsRoot, processedRoot: processedPluginsRoot },
];
const dropWatchers = [];
const dropTimers = [];
const pendingDrops = new Set();
const waitForStableFile = async (source) => {
  let previous = -1;
  for (let attempt = 0; attempt < 12; attempt++) {
    if (!existsSync(source)) throw new Error('drop_file_missing');
    const size = statSync(source).size;
    if (size > 0 && size === previous) return;
    previous = size;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 250));
  }
  throw new Error('drop_file_still_changing');
};
const processDropFile = async (location, fileName) => {
  const pendingKey = `${location.kind}:${fileName}`;
  if (!fileName || !packageExtensions.has(extname(fileName).toLowerCase()) || pendingDrops.has(pendingKey)) return;
  const source = join(location.root, fileName);
  if (!existsSync(source) || !statSync(source).isFile()) return;
  pendingDrops.add(pendingKey);
  try {
    await waitForStableFile(source);
    const manifest = importPackage(source);
    const archived = join(location.processedRoot, `${Date.now()}-${basename(fileName)}`);
    renameSync(source, archived);
    log('INFO', `auto-imported ${manifest.id} from ${location.kind}/${basename(fileName)}`);
    void requestInjection('auto-import').catch((error) => log('WARN', `reinject after auto-import failed: ${error.message}`));
  } catch (error) {
    log('WARN', `auto-import skipped ${location.kind}/${basename(fileName)}: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    pendingDrops.delete(pendingKey);
  }
};
const scanDropRoot = (location) => {
  let entries = [];
  try { entries = readdirSync(location.root, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    if (entry.isFile() && packageExtensions.has(extname(entry.name).toLowerCase())) void processDropFile(location, entry.name);
  }
};
const startDropWatcher = () => {
  if (dropWatchers.length || dropTimers.length) return;
  for (const location of dropLocations) {
    let watching = false;
    try {
      dropWatchers.push(watch(location.root, (_event, fileName) => void processDropFile(location, String(fileName || ''))));
      watching = true;
    } catch (error) { log('WARN', `drop watcher unavailable for ${location.kind}: ${error.message}`); }
    // fs.watch delivers drops immediately; the rescan is only a safety net, so
    // it can run rarely. Fall back to a tight 2s scan only when watch failed.
    dropTimers.push(setInterval(() => scanDropRoot(location), watching ? 15000 : 2000));
    scanDropRoot(location);
    log('INFO', `watching ${location.root} for .echomod/.echo files`);
  }
};

let echoProcess = null;
let zankyoSession = null;
let zankyoMods = null;
let zankyoUi = null;
let launchPromise = null;
let watchTimer = null;
let watchActive = false;
let lastInjectedTargetCount = -1;
let lastCycleTargetCount = 0;
let lastCycleReadyCount = 0;
const cdpTimeoutMs = 15000;
// One WebSocket per target that is reused for every evaluation in an injection
// cycle. A single dispatcher resolves calls by id (instead of one listener per
// in-flight call re-parsing every frame), and a close handler rejects pending
// calls immediately rather than letting them run into the 15s timeout.
const openCdpSession = async (webSocketUrl) => {
  const socket = new WebSocket(webSocketUrl);
  const pending = new Map();
  let sequence = 0;
  const withTimeout = (work, label, onTimeout) => new Promise((resolvePromise, reject) => {
    const timer = setTimeout(() => { onTimeout?.(); reject(new Error(label)); }, cdpTimeoutMs);
    Promise.resolve(work).then((value) => { clearTimeout(timer); resolvePromise(value); }, (error) => { clearTimeout(timer); reject(error); });
  });
  // A connect that fails or times out must still release the socket; the
  // injection loop retries every few seconds and would otherwise pile them up.
  try {
    await withTimeout(new Promise((resolvePromise, reject) => {
      socket.addEventListener('open', () => resolvePromise(), { once: true });
      socket.addEventListener('error', () => reject(new Error('cdp_socket_error')), { once: true });
    }), 'cdp_connect_timeout');
  } catch (error) {
    try { socket.close(); } catch {}
    throw error;
  }
  socket.addEventListener('message', (event) => {
    let message;
    try { message = JSON.parse(String(event.data)); } catch { return; }
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    if (message.error) entry.reject(new Error(message.error.message || entry.method)); else entry.resolve(message.result);
  });
  // A closed WebSocket drops send() silently, so a call on it would only end at
  // cdpTimeoutMs; the flag lets the session cache replace it right away.
  let closed = false;
  const failAll = (reason) => {
    for (const entry of pending.values()) entry.reject(new Error(reason));
    pending.clear();
  };
  socket.addEventListener('close', () => { closed = true; failAll('cdp_socket_closed'); }, { once: true });
  socket.addEventListener('error', () => { closed = true; failAll('cdp_socket_error'); });
  const call = (method, params) => {
    // Never sent, so it is always safe to retry on a new session.
    if (closed) return Promise.reject(new Error('cdp_session_closed'));
    const id = ++sequence;
    return withTimeout(new Promise((resolvePromise, reject) => {
      pending.set(id, { resolve: resolvePromise, reject, method });
      try { socket.send(JSON.stringify({ id, method, params })); } catch (error) { pending.delete(id); reject(error); }
    }), `cdp_${method}_timeout`, () => pending.delete(id));
  };
  return {
    async evaluate(expression) {
      const result = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
      if (result?.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || 'echo_renderer_evaluation_failed');
      return result;
    },
    get closed() { return closed; },
    close: () => { closed = true; try { socket.close(); } catch {} },
  };
};
// One-off session, for targets other than ECHO's renderer (the main-process
// inspector).
const cdpEvaluate = async (webSocketUrl, expression) => {
  const session = await openCdpSession(webSocketUrl);
  try { return await session.evaluate(expression); } finally { session.close(); }
};
// ECHO's renderer keeps one CDP session per target (approach from PR #37 by
// Aliang-re). Attaching and detaching a DevTools session on every injection
// cycle or API call made ECHO tear down and re-create its lyrics provider, so
// the lyrics page flashed every injectIntervalMs on the same track. A session
// is replaced as soon as its socket closes or a call on it fails, and dropped
// when its target goes away.
const cdpSessionCache = new Map();
const cdpSessionFor = async (webSocketUrl) => {
  const existing = cdpSessionCache.get(webSocketUrl);
  if (existing && !existing.closed) return existing;
  if (existing) cdpSessionCache.delete(webSocketUrl);
  const session = await openCdpSession(webSocketUrl);
  cdpSessionCache.set(webSocketUrl, session);
  return session;
};
const closeCdpSession = (webSocketUrl) => {
  const session = cdpSessionCache.get(webSocketUrl);
  cdpSessionCache.delete(webSocketUrl);
  try { session?.close(); } catch {}
};
const pruneCdpSessions = (targets) => {
  const live = new Set(targets.map((target) => target.webSocketDebuggerUrl));
  for (const webSocketUrl of [...cdpSessionCache.keys()]) {
    if (!live.has(webSocketUrl)) closeCdpSession(webSocketUrl);
  }
};
// Evaluates on the shared session. Any transport failure (closed socket,
// timeout) replaces the session; only a call that was never sent is retried,
// because an expression that may already have run (a player command) must not
// run twice. Script exceptions reach the caller unchanged.
const isCdpTransportError = (error) => /^cdp_/u.test(String(error?.message || ''));
const rendererEvaluate = async (webSocketUrl, expression) => {
  for (let attempt = 0; ; attempt += 1) {
    const session = await cdpSessionFor(webSocketUrl);
    try {
      return await session.evaluate(expression);
    } catch (error) {
      if (!session.closed && !isCdpTransportError(error)) throw error;
      closeCdpSession(webSocketUrl);
      if (attempt >= 1 || error?.message !== 'cdp_session_closed') throw error;
    }
  }
};
// Main is ECHO's own renderer document only. Every other page target - account
// and Workshop login windows on third-party sites, data: popups, the desktop
// music wall (26.10, index.html?desktopWall=1) - is never probed or injected,
// because the probe hands the page this loader's API token.
const isEchoRendererDocument = (href) => {
  let url;
  try { url = new URL(href); } catch { return false; }
  if (url.protocol === 'file:' || url.protocol === 'app:') return /\/renderer\/index\.html$/iu.test(url.pathname);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  return (url.protocol === 'http:' || url.protocol === 'https:') && loopback && (url.pathname === '/' || /\/index\.html$/iu.test(url.pathname));
};
const classifyEchoWindow = (url = '', title = '') => {
  const href = String(url || '');
  const name = String(title || '');
  if (/[?&]desktopLyrics=1/i.test(href) || /ECHO Desktop Lyrics/i.test(name)) return 'DesktopLyrics';
  if (/[?&]taskbarMiniPlayer=1/i.test(href) || /Taskbar Mini Player/i.test(name)) return 'TaskbarMiniPlayer';
  if (/[?&]miniPlayer=1/i.test(href) || /ECHO Mini Player/i.test(name)) return 'MiniPlayer';
  if (/[?&]pet=1/i.test(href) || /^ECHO Pet$/i.test(name)) return 'Pet';
  if (/[?&]desktopWall=1/i.test(href) || /Desktop Wall$/i.test(name)) return 'DesktopWall';
  if (/[?&](?:echo-)?cli=1/i.test(href) || /ECHO CLI/i.test(name)) return 'Cli';
  if (/quick-search\.html/i.test(href) || /[?&]quickSearch=1/i.test(href) || /^ECHO Quick Search$/i.test(name)) return 'QuickSearch';
  if (/ECHO (?:Debug |Developer )?Console/i.test(name) || /调试控制台/i.test(name) || /^DevConsole$/i.test(name)) return 'DevConsole';
  if (/auxiliary\.html/i.test(href)) return 'Auxiliary';
  return isEchoRendererDocument(href) ? 'Main' : 'External';
};
const cdpTargets = async () => {
  const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
  if (!response.ok) throw new Error(`cdp_http_${response.status}`);
  const targets = await response.json();
  return (Array.isArray(targets) ? targets : []).filter((target) => target.type === 'page' && target.webSocketDebuggerUrl && !/^devtools:/i.test(target.url || '') && !/chrome-error/i.test(target.url || ''));
};
const cdpMainTargets = async () => {
  const targets = await cdpTargets();
  return targets.filter((target) => classifyEchoWindow(target.url, target.title) === 'Main');
};
const externalContext = (id, manifest) => ({
  id,
  manifest,
  config: readModConfig(id),
  baseUrl: `http://127.0.0.1:${port}`,
});

const loaderUiPath = join(loaderDir, 'loader-ui.js');
let uiExpressionCache = null;
const injectLoaderUi = async (session) => {
  // The wrapper embeds locale copy and UI settings, so the cache token has to
  // cover all inputs that change the generated expression, not just the file.
  const disclaimerAccepted = isDisclaimerAccepted();
  // LOCALES are embedded from i18n.mjs; include its fingerprint so copy edits reinject.
  const i18nPath = join(loaderDir, 'i18n.mjs');
  const token = `${fileToken(loaderUiPath)}:${fileToken(i18nPath)}:${locale || 'zh'}:${JSON.stringify(uiSettings)}:${disclaimerAccepted ? 1 : 0}`;
  if (uiExpressionCache?.token !== token) {
    const uiSource = readFileSync(loaderUiPath, 'utf8');
    uiExpressionCache = {
      token,
      expression: [
        '(() => {',
        `const LOADER_PORT = ${Number(port)};`,
        `const LOADER_TOKEN = ${JSON.stringify(apiToken)};`,
        `const LOADER_VERSION = ${JSON.stringify(loaderVersion)};`,
        `let LOADER_LOCALE = ${JSON.stringify(locale || 'zh')};`,
        `const LOCALES = ${JSON.stringify({ zh: i18nCopy.zh, en: i18nCopy.en })};`,
        `let T = LOCALES[LOADER_LOCALE] || LOCALES.zh;`,
        `const LOADER_UI_SETTINGS = ${JSON.stringify(uiSettings)};`,
        `const DISCLAIMER_ACCEPTED = ${disclaimerAccepted ? 'true' : 'false'};`,
        `const DISCLAIMER_CONSENT_PHRASE = ${JSON.stringify(DISCLAIMER_CONSENT_PHRASE)};`,
        uiSource,
        '})()',
      ].join('\n'),
    };
  }
  return session.evaluate(uiExpressionCache.expression);
};

const playerRuntimeExpression = `(() => {
    if (window.__echoExternalPlayer?.version >= 1) return 'already';
    // Called on every status/control request. child/sibling links form a tree,
    // so an explicit stack walks it in the same pre-order as the old recursion
    // without a visited Set per call or a recursion-depth cutoff on long lists.
    const findQueue = () => {
      const root = window.__echoReactRoot?._internalRoot?.current;
      if (!root) return null;
      const stack = [root];
      let budget = 500000;
      while (stack.length && budget-- > 0) {
        const fiber = stack.pop();
        const value = fiber.memoizedProps?.value;
        if (value && typeof value.playTrack === 'function' && typeof value.appendToQueue === 'function') return value;
        if (fiber.sibling) stack.push(fiber.sibling);
        if (fiber.child) stack.push(fiber.child);
      }
      return null;
    };
    const playback = () => window.echo?.playback;
    const asPlayable = (track) => {
      if (!track) return null;
      if (track.mediaType === 'streaming' || track.providerTrackId) {
        const quality = track.streamingQuality || track.quality || 'lossless';
        const id = String(track.stableKey || track.id || track.trackId || '');
        return {
          mediaType: 'streaming',
          trackId: id,
          provider: track.provider,
          providerTrackId: track.providerTrackId,
          quality,
          streamingQuality: quality,
          stableKey: id,
          title: track.title || '',
          artist: track.artist || '',
          album: track.album || '',
          albumArtist: track.albumArtist || track.artist || '',
          duration: Number(track.duration) || 0,
          coverThumb: track.coverThumb || null,
          playable: track.unavailable !== true && track.playable !== false,
        };
      }
      if (track.mediaType === 'remote' || track.remotePath || track.sourceId) {
        return {
          mediaType: 'remote',
          trackId: String(track.id || track.trackId || ''),
          sourceId: track.sourceId || null,
          stableKey: track.stableKey || null,
          remotePath: track.remotePath || null,
          title: track.title || '',
          artist: track.artist || '',
          album: track.album || '',
          duration: Number(track.duration) || 0,
          coverThumb: track.coverThumb || null,
        };
      }
      return {
        mediaType: 'local',
        trackId: String(track.id || track.trackId || track.path || ''),
        path: track.path || track.filePath || '',
        title: track.title || '',
        artist: track.artist || '',
        album: track.album || '',
        duration: Number(track.duration) || 0,
        coverThumb: track.coverThumb || null,
      };
    };
    const snapshot = (status, queue) => {
      const current = queue?.currentTrack || null;
      return {
        connected: Boolean(playback()),
        queueBound: Boolean(queue),
        state: status?.state || 'stopped',
        currentTrackId: status?.currentTrackId || current?.id || '',
        currentFilePath: status?.filePath || status?.currentFilePath || current?.path || '',
        positionSeconds: Number.isFinite(Number(status?.positionSeconds)) ? Number(status.positionSeconds) : Number(status?.positionMs || 0) / 1000,
        durationSeconds: Number.isFinite(Number(status?.durationSeconds))
          ? Number(status.durationSeconds)
          : Number.isFinite(Number(status?.durationMs))
            ? Number(status.durationMs) / 1000
            : Number(current?.duration) || 0,
        title: current?.title || status?.currentTrackTitle || status?.title || '',
        artist: current?.artist || status?.currentTrackArtist || status?.artist || '',
        album: current?.album || status?.currentTrackAlbum || status?.album || '',
        mediaType: current?.mediaType || null,
        provider: current?.provider || null,
        canGoNext: queue?.canGoNext === true,
        canGoPrevious: queue?.canGoPrevious === true,
        queueCount: Array.isArray(queue?.items) ? queue.items.length : 0,
        currentTrack: current,
      };
    };
    const player = {
      version: 1,
      mode: 'external-cdp',
      queue: findQueue,
      playback,
      async status() {
        const queue = findQueue();
        const status = await playback()?.getStatus?.();
        return snapshot(status, queue);
      },
      async play() { return playback()?.play?.(); },
      async pause() { return playback()?.pause?.(); },
      async stop() { return playback()?.stop?.(); },
      async seek(positionSeconds) { return playback()?.seek?.(Number(positionSeconds) || 0); },
      async next() {
        const queue = findQueue();
        if (queue?.playNext) return queue.playNext();
        throw new Error('echo_queue_unavailable');
      },
      async previous() {
        const queue = findQueue();
        if (queue?.playPrevious) return queue.playPrevious();
        throw new Error('echo_queue_unavailable');
      },
      async playTrack(track, options = {}) {
        const queue = findQueue();
        if (queue?.playTrack) return queue.playTrack(track, options);
        const api = playback();
        if (!api?.playMediaItem && !api?.playLocalFile) throw new Error('echo_playback_api_unavailable');
        const item = asPlayable(track);
        if (item?.mediaType === 'local') {
          return api.playLocalFile({
            filePath: item.path,
            trackId: item.trackId,
            startSeconds: options.startSeconds,
            metadata: { title: item.title, artist: item.artist, album: item.album, coverUrl: item.coverThumb },
          });
        }
        return api.playMediaItem({ item, startSeconds: options.startSeconds, forceRefresh: options.forceRefresh === true });
      },
      async playMedia(item, options = {}) {
        const api = playback();
        if (!api?.playMediaItem) throw new Error('echo_playback_api_unavailable');
        return api.playMediaItem({ item: asPlayable(item) || item, startSeconds: options.startSeconds, forceRefresh: options.forceRefresh === true });
      },
      async playLocal(request = {}) {
        const api = playback();
        if (!api?.playLocalFile) throw new Error('echo_playback_api_unavailable');
        return api.playLocalFile(request);
      },
      async prepare(track) {
        const api = playback();
        const item = asPlayable(track);
        if (item?.mediaType === 'local') return api?.prepareLocalFile?.({ filePath: item.path, trackId: item.trackId });
        return api?.prepareMediaItem?.({ item });
      },
      append(track, source) {
        const queue = findQueue();
        if (!queue?.appendToQueue) throw new Error('echo_queue_unavailable');
        return queue.appendToQueue(track, source);
      },
      replaceQueue(tracks, options) {
        const queue = findQueue();
        if (!queue?.replaceQueue) throw new Error('echo_queue_unavailable');
        return queue.replaceQueue(tracks, options);
      },
      clearQueue() {
        const queue = findQueue();
        if (!queue?.clearQueue) throw new Error('echo_queue_unavailable');
        return queue.clearQueue();
      },
      async setRepeat(mode) {
        const api = playback();
        if (!api?.setRepeatMode) throw new Error('echo_playback_api_unavailable');
        return api.setRepeatMode(mode);
      },
      async command(payload = {}) {
        const action = String(payload.action || '');
        if (action === 'status') return player.status();
        if (action === 'play') { await player.play(); return player.status(); }
        if (action === 'pause') { await player.pause(); return player.status(); }
        if (action === 'stop') { await player.stop(); return player.status(); }
        if (action === 'seek') { await player.seek(payload.positionSeconds); return player.status(); }
        if (action === 'next') { await player.next(); return player.status(); }
        if (action === 'previous') { await player.previous(); return player.status(); }
        if (action === 'playTrack') { await player.playTrack(payload.track || payload.item, payload.options || payload); return player.status(); }
        if (action === 'playMedia') { await player.playMedia(payload.item, payload); return player.status(); }
        if (action === 'playLocal' || action === 'load') {
          await player.playLocal({
            filePath: String(payload.filePath || ''),
            trackId: String(payload.trackId || payload.filePath || ''),
            mimeType: String(payload.mimeType || ''),
            startSeconds: Number(payload.positionSeconds || payload.startSeconds) || 0,
            metadata: {
              title: String(payload.title || ''),
              artist: String(payload.artist || ''),
              album: String(payload.album || ''),
              albumArtist: String(payload.albumArtist || ''),
              coverUrl: String(payload.coverUrl || ''),
              fileName: String(payload.fileName || ''),
              durationSeconds: Number(payload.durationSeconds) || 0,
            },
          });
          if (payload.state && payload.state !== 'playing') await player.pause();
          return player.status();
        }
        if (action === 'append') { player.append(payload.track || payload.item, payload.source); return player.status(); }
        if (action === 'replaceQueue') { player.replaceQueue(payload.tracks || [], payload.options); return player.status(); }
        if (action === 'clearQueue') { player.clearQueue(); return player.status(); }
        if (action === 'setRepeat') { await player.setRepeat(payload.mode || 'off'); return player.status(); }
        throw new Error('player_action_invalid');
      },
    };
    window.__echoExternalPlayer = player;
    return 'installed';
  })()`;
const injectPlayerRuntime = (session) => session.evaluate(playerRuntimeExpression);

const extendRuntimeExpression = `(() => {
    if (window.__echoExternalExtend?.version >= 1) return 'already';
    const blocked = new Set(['__proto__', 'constructor', 'prototype', '__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__']);
    const hooks = new Map();
    const styles = new Map();
    const replacements = new Map();
    const hiddenNav = new Set();
    const hiddenSelectors = new Map();
    let navStyle = null;
    const safeId = (value) => String(value || '').replace(/[^a-zA-Z0-9:_-]/g, '');
    const routeSelector = (routeId) => '.page-surface[data-route-id="' + safeId(routeId) + '"]';
    const navSelector = (routeId) => '[data-workshop-icon="nav-' + safeId(routeId) + '"]';
    const resolvePath = (path) => {
      const parts = String(path || '').split('.').filter(Boolean);
      if (!parts.length || parts.some((part) => blocked.has(part))) throw new Error('extend_path_invalid');
      let owner = window.echo;
      for (let i = 0; i < parts.length - 1; i++) {
        owner = owner?.[parts[i]];
        if (!owner || (typeof owner !== 'object' && typeof owner !== 'function')) throw new Error('extend_path_missing');
      }
      return { owner, key: parts[parts.length - 1], path: parts.join('.') };
    };
    const ensureStyle = (id, cssText) => {
      let node = styles.get(id);
      if (!node) {
        node = document.createElement('style');
        node.dataset.echoExternalExtend = id;
        document.head.append(node);
        styles.set(id, node);
      }
      node.textContent = String(cssText || '');
      return () => {
        node.remove();
        styles.delete(id);
      };
    };
    const syncNavCss = () => {
      const rules = [];
      hiddenNav.forEach((routeId) => rules.push(navSelector(routeId) + '{display:none!important}'));
      hiddenSelectors.forEach((selector) => rules.push(selector + '{display:none!important}'));
      if (!rules.length) {
        navStyle?.remove();
        navStyle = null;
        return;
      }
      if (!navStyle) {
        navStyle = document.createElement('style');
        navStyle.dataset.echoExternalExtend = 'chrome';
        document.head.append(navStyle);
      }
      navStyle.textContent = rules.join('');
    };
    const ensureReplacePage = (routeId) => {
      let page = document.querySelector('[data-echo-external-replace="' + safeId(routeId) + '"]');
      if (!page) {
        page = document.createElement('section');
        page.className = 'echo-external-mod-page';
        page.hidden = true;
        page.dataset.echoExternalReplace = safeId(routeId);
        (document.querySelector('.app-shell') || document.body).append(page);
      }
      return page;
    };
    const currentRoute = () => document.querySelector('.page-surface[data-route-id]:not([hidden])')?.getAttribute('data-route-id') || null;
    // Surfaces this runtime hid, so restoring them needs no document-wide scan.
    const replacedSurfaces = new Set();
    const syncReplacements = () => {
      if (!replacements.size && !replacedSurfaces.size) return syncRouteObserver();
      const routeId = currentRoute();
      replacements.forEach((entry, id) => {
        const native = document.querySelector(routeSelector(id));
        const page = ensureReplacePage(id);
        if (routeId === id) {
          if (native) {
            native.dataset.echoExternalReplaced = 'true';
            native.style.setProperty('display', 'none', 'important');
            replacedSurfaces.add(native);
          }
          page.hidden = false;
          if (!entry.mounted) {
            try {
              if (typeof entry.render === 'function') entry.cleanup = entry.render(page);
              else if (typeof entry.html === 'string') page.innerHTML = entry.html;
              entry.mounted = true;
            } catch (error) {
              page.textContent = 'Route replacement failed: ' + (error?.message || error);
            }
          }
          return;
        }
        page.hidden = true;
      });
      replacedSurfaces.forEach((surface) => {
        const id = surface.getAttribute('data-route-id');
        if (surface.isConnected && replacements.has(id) && id === routeId) return;
        replacedSurfaces.delete(surface);
        delete surface.dataset.echoExternalReplaced;
        if (!surface.dataset.echoExternalHidden) surface.style.removeProperty('display');
      });
      syncRouteObserver();
    };
    // echo-steam dropped per-route [data-workshop-icon] nav hooks the
    // CSS hiding relied on, but exposes native sidebar route hiding through the
    // sidebarHiddenRouteIds app setting. Apply both: the CSS path still covers
    // older ECHO builds, the settings patch covers the Steam renderer. Only
    // routes this runtime hid itself are ever restored, so user-hidden routes
    // stay hidden.
    const nativeNavOwned = new Set();
    const readNativeHiddenRoutes = async (app) => {
      const settings = await app.getSettings();
      return Array.isArray(settings?.sidebarHiddenRouteIds) ? settings.sidebarHiddenRouteIds.map(String) : [];
    };
    const hideNativeNav = async (id) => {
      const app = window.echo?.app;
      if (!id || typeof app?.getSettings !== 'function' || typeof app?.setSettings !== 'function') return;
      try {
        const hidden = await readNativeHiddenRoutes(app);
        if (hidden.includes(id)) return;
        const next = await app.setSettings({ sidebarHiddenRouteIds: [...hidden, id] });
        const applied = Array.isArray(next?.sidebarHiddenRouteIds) ? next.sidebarHiddenRouteIds.map(String) : [];
        if (applied.includes(id)) nativeNavOwned.add(id);
      } catch {}
    };
    const showNativeNav = async (id) => {
      const app = window.echo?.app;
      if (!id || !nativeNavOwned.has(id) || typeof app?.getSettings !== 'function' || typeof app?.setSettings !== 'function') return;
      nativeNavOwned.delete(id);
      try {
        const hidden = await readNativeHiddenRoutes(app);
        if (!hidden.includes(id)) return;
        await app.setSettings({ sidebarHiddenRouteIds: hidden.filter((routeId) => routeId !== id) });
      } catch {}
    };
    const extend = {
      version: 1,
      mode: 'external-cdp',
      css(id, cssText) {
        return ensureStyle(safeId(id) || 'style', cssText);
      },
      removeCss(id) {
        const node = styles.get(safeId(id));
        node?.remove();
        styles.delete(safeId(id));
      },
      hook(path, wrapper) {
        if (typeof wrapper !== 'function') throw new Error('extend_hook_invalid');
        const target = resolvePath(path);
        if (hooks.has(target.path)) extend.unhook(target.path);
        const original = target.owner[target.key];
        if (typeof original !== 'function') throw new Error('extend_hook_not_function');
        const wrapped = function (...args) {
          return wrapper.call(this, original.bind(this), ...args);
        };
        target.owner[target.key] = wrapped;
        hooks.set(target.path, { owner: target.owner, key: target.key, original });
        return () => extend.unhook(target.path);
      },
      unhook(path) {
        const target = resolvePath(path);
        const entry = hooks.get(target.path);
        if (!entry) return;
        if (entry.owner === target.owner) entry.owner[entry.key] = entry.original;
        hooks.delete(target.path);
      },
      on(type, handler, options) {
        window.addEventListener(type, handler, options);
        return () => window.removeEventListener(type, handler, options);
      },
      navigate(routeId) {
        window.dispatchEvent(new CustomEvent('app:navigate:route', { detail: String(routeId || '') }));
      },
      currentRoute,
      replaceRoute(routeId, options = {}) {
        const id = safeId(routeId);
        if (!id) throw new Error('extend_route_invalid');
        extend.restoreRoute(id);
        replacements.set(id, {
          render: typeof options.render === 'function' ? options.render : null,
          html: typeof options.html === 'string' ? options.html : null,
          cleanup: null,
          mounted: false,
        });
        syncReplacements();
        return () => extend.restoreRoute(id);
      },
      restoreRoute(routeId) {
        const id = safeId(routeId);
        const entry = replacements.get(id);
        if (!entry) return;
        try { entry.cleanup?.(); } catch {}
        document.querySelector('[data-echo-external-replace="' + id + '"]')?.remove();
        replacements.delete(id);
        syncReplacements();
      },
      hideNav(routeId) {
        const id = safeId(routeId);
        hiddenNav.add(id);
        syncNavCss();
        void hideNativeNav(id);
        return () => extend.showNav(id);
      },
      showNav(routeId) {
        const id = safeId(routeId);
        hiddenNav.delete(id);
        syncNavCss();
        void showNativeNav(id);
      },
      hide(selector) {
        const key = String(selector || '');
        if (!key) throw new Error('extend_selector_invalid');
        hiddenSelectors.set(key, key);
        syncNavCss();
        return () => extend.show(key);
      },
      show(selector) {
        hiddenSelectors.delete(String(selector || ''));
        syncNavCss();
      },
      observe(selector, callback) {
        if (typeof callback !== 'function') throw new Error('extend_observe_invalid');
        const run = () => document.querySelectorAll(String(selector || '')).forEach((node) => callback(node));
        const observer = new MutationObserver(run);
        observer.observe(document.documentElement, { childList: true, subtree: true });
        run();
        return () => observer.disconnect();
      },
    };
    window.addEventListener('app:navigate:route', () => requestAnimationFrame(syncReplacements));
    window.addEventListener('app:navigate:lyrics', () => requestAnimationFrame(syncReplacements));
    window.addEventListener('app:navigate:lyrics-back', () => requestAnimationFrame(syncReplacements));
    window.addEventListener('app:navigate:queue', () => requestAnimationFrame(syncReplacements));
    window.addEventListener('app:navigate:settings', () => requestAnimationFrame(syncReplacements));
    // The document-wide [hidden] observer only runs while a route replacement
    // exists; ECHO toggles hidden constantly, and with no replacement there is
    // nothing to sync.
    const routeObserver = new MutationObserver(() => syncReplacements());
    let routeObserverActive = false;
    function syncRouteObserver() {
      const wanted = replacements.size > 0 || replacedSurfaces.size > 0;
      if (wanted === routeObserverActive) return;
      routeObserverActive = wanted;
      if (wanted) routeObserver.observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ['hidden'] });
      else routeObserver.disconnect();
    }
    window.__echoExternalExtend = extend;
    return 'installed';
  })()`;
const injectExtendRuntime = (session) => session.evaluate(extendRuntimeExpression);

const removeInjected = async (id) => {
  if (zankyoMods) return zankyoMods.dispose(id);
  // Mods are only ever injected into ECHO's main renderer, so only those
  // targets need the dispose round trip.
  let targets = [];
  try { targets = await cdpMainTargets(); } catch { return; }
  for (const target of targets) {
    await rendererEvaluate(target.webSocketDebuggerUrl, `(() => {
      const mod = window.__echoExternalMods?.[${JSON.stringify(id)}];
      try { mod?.dispose?.(); } catch {}
      if (${JSON.stringify(id)} === 'echo.listen-together') {
        try { window.__echoTogetherExternalDispose?.(); } catch {}
      }
      if (window.__echoExternalMods) delete window.__echoExternalMods[${JSON.stringify(id)}];
      return true;
    })()`).catch(() => undefined);
  }
};

const injectIntoTarget = async (session, plan, { force = false } = {}) => {
  const expression = `(async () => {
    const id = ${JSON.stringify(plan.id)}, ctx = ${plan.contextJson}, signature = ${JSON.stringify(plan.signature)};
    window.__echoExternalMods = window.__echoExternalMods || {};
    const old = window.__echoExternalMods[id];
    if (old?.signature === signature && !${force ? 'true' : 'false'}) return { status: 'already' };
    try { old?.dispose?.(); } catch {}
    const settingsKey = 'echo.external-mod.' + id;
    const settings = {
      get() { try { return JSON.parse(localStorage.getItem(settingsKey) || '{}'); } catch { return {}; } },
      set(patch) { const next = { ...settings.get(), ...patch }; localStorage.setItem(settingsKey, JSON.stringify(next)); return next; },
    };
    const request = async (path, options = {}) => {
      const r = await fetch(ctx.baseUrl + path, {
        method: options.method || 'POST',
        headers: { 'content-type': 'application/json' },
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      });
      const text = await r.text();
      let value;
      try { value = JSON.parse(text); } catch { value = text; }
      if (!r.ok) throw new Error(value?.error || text || 'external_mod_request_failed');
      return value;
    };
    const assetUrl = (filePath) => ctx.baseUrl + '/api/mod/' + encodeURIComponent(id) + '/file/' + encodeURIComponent(String(filePath || '').replaceAll('\\\\', '/'));
    const loadAsset = async (filePath, options = {}) => {
      const response = await fetch(assetUrl(filePath));
      if (!response.ok) throw new Error('mod_asset_http_' + response.status);
      return options.binary === true ? response.arrayBuffer() : response.text();
    };
    const publicEchoPath = (path) => {
      const parts = String(path || '').split('.').filter(Boolean);
      if (!parts.length || parts.some((part) => !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(part) || ['__proto__', 'constructor', 'prototype'].includes(part))) throw new Error('echo_sdk_path_invalid');
      let owner = window.echo;
      let value = window.echo;
      for (const part of parts) { owner = value; value = value?.[part]; }
      return { owner, value };
    };
    const sdk = {
      version: 1,
      mode: 'external-cdp',
      getEcho() { return window.echo; },
      list(path = '') {
        const value = path ? publicEchoPath(path).value : window.echo;
        return value && (typeof value === 'object' || typeof value === 'function') ? Object.keys(value).sort() : [];
      },
      get(path) { return publicEchoPath(path).value; },
      call(path, ...callArgs) {
        const target = publicEchoPath(path);
        if (typeof target.value !== 'function') throw new Error('echo_sdk_method_not_found');
        return target.value.apply(target.owner, callArgs);
      },
      async status() { return request('/api/status', { method: 'GET' }); },
    };
    const sidebarDisposers = [];
    const extendDisposers = [];
    const trackExtend = (dispose) => {
      if (typeof dispose === 'function') extendDisposers.push(dispose);
      return dispose;
    };
    const rawExtend = window.__echoExternalExtend;
    const extend = rawExtend ? {
      version: rawExtend.version,
      mode: rawExtend.mode,
      css: (styleId, cssText) => trackExtend(rawExtend.css(id + ':' + String(styleId || 'style'), cssText)),
      removeCss: (styleId) => rawExtend.removeCss(id + ':' + String(styleId || 'style')),
      hook: (path, wrapper) => trackExtend(rawExtend.hook(path, wrapper)),
      unhook: (path) => rawExtend.unhook(path),
      on: (type, handler, options) => trackExtend(rawExtend.on(type, handler, options)),
      navigate: (routeId) => rawExtend.navigate(routeId),
      currentRoute: () => rawExtend.currentRoute(),
      replaceRoute: (routeId, options) => trackExtend(rawExtend.replaceRoute(routeId, options)),
      restoreRoute: (routeId) => rawExtend.restoreRoute(routeId),
      hideNav: (routeId) => trackExtend(rawExtend.hideNav(routeId)),
      showNav: (routeId) => rawExtend.showNav(routeId),
      hide: (selector) => trackExtend(rawExtend.hide(selector)),
      show: (selector) => rawExtend.show(selector),
      observe: (selector, callback) => trackExtend(rawExtend.observe(selector, callback)),
    } : null;
    const sidebar = {
      register(options = {}) {
        const register = window.__echoExternalLoaderUi?.registerSidebar;
        if (typeof register !== 'function') throw new Error('loader_ui_not_ready');
        const dispose = register(id, options, { id, manifest: ctx.manifest, config: ctx.config, assetUrl, loadAsset, toast: (message) => bridge.toast(message), echo: window.echo });
        if (typeof dispose === 'function') sidebarDisposers.push(dispose);
        return () => {
          const index = sidebarDisposers.indexOf(dispose);
          if (index >= 0) sidebarDisposers.splice(index, 1);
          dispose?.();
        };
      },
    };
    const bridge = {
      ...ctx,
      sdk,
      settings,
      fetchJson: (url, options = {}) => request('/api/proxy', { body: { url, ...options } }),
      uploadFile: (input) => request('/api/upload', { body: input }),
      assetUrl,
      loadAsset,
      sidebar,
      toast: (message) => {
        if (typeof window.__echoModToast === 'function') window.__echoModToast(message, 'info');
        else window.dispatchEvent(new CustomEvent('app:show-chrome-notice', { detail: String(message) }));
      },
      echo: window.echo,
      player: window.__echoExternalPlayer || null,
      extend,
      native: {
        version: 1,
        mode: 'in-process-asar-bridge',
        status: () => request('/api/native/status', { method: 'GET' }),
        modules: () => request('/api/native/call', { body: { method: 'modules', packageId: id } }),
        invoke: (method, payload) => request('/api/native/call', { body: { method: 'invoke', packageId: id, payload: { method, payload } } }),
        read: (input) => request('/api/native/call', { body: { method: 'read', packageId: id, payload: input } }),
        write: (input) => request('/api/native/call', { body: { method: 'write', packageId: id, payload: input } }),
        protect: (input) => request('/api/native/call', { body: { method: 'protect', packageId: id, payload: input } }),
        scan: (input) => request('/api/native/call', { body: { method: 'scan', packageId: id, payload: input } }),
        moduleInfo: async (name) => { const r = await request('/api/native/call', { body: { method: 'modules', packageId: id } }); return (r.modules || []).find(m => String(m.name).toLowerCase() === String(name||'').toLowerCase()) || null; },
        readBytes: async (module, offset, size) => { const r = await request('/api/native/call', { body: { method: 'read', packageId: id, payload: { module, offset, size } } }); const bin = atob(r.data || ''); const bytes = new Uint8Array(bin.length); for (let i=0;i<bin.length;i++) bytes[i]=bin.charCodeAt(i); return bytes; },
        readInt32: async (module, offset) => { const bytes = await bridge.native.readBytes(module, offset, 4); return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getInt32(0, true); },
        readUInt32: async (module, offset) => { const bytes = await bridge.native.readBytes(module, offset, 4); return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, true); },
        readFloat: async (module, offset) => { const bytes = await bridge.native.readBytes(module, offset, 4); return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getFloat32(0, true); },
        readDouble: async (module, offset) => { const bytes = await bridge.native.readBytes(module, offset, 8); return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getFloat64(0, true); },
        readBigInt64: async (module, offset) => { const bytes = await bridge.native.readBytes(module, offset, 8); return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigInt64(0, true).toString(); },
        readBigUint64: async (module, offset) => { const bytes = await bridge.native.readBytes(module, offset, 8); return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(0, true).toString(); },
        readPointer: async (module, offset) => { const bytes = await bridge.native.readBytes(module, offset, 8); return '0x' + new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(0, true).toString(16); },
        readString: async (module, offset, size) => { const bytes = await bridge.native.readBytes(module, offset, size); let end = 0; while (end < bytes.length && bytes[end] !== 0) end++; return new TextDecoder('utf-8').decode(bytes.subarray(0, end)); },
        writeBytes: (module, offset, bytes) => { let bin=''; const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes); for (let i=0;i<arr.length;i++) bin += String.fromCharCode(arr[i]); return request('/api/native/call', { body: { method: 'write', packageId: id, payload: { module, offset, data: btoa(bin) } } }); },
        writeInt32: (module, offset, value) => { const bytes = new Uint8Array(4); new DataView(bytes.buffer).setInt32(0, value, true); return bridge.native.writeBytes(module, offset, bytes); },
        writeUInt32: (module, offset, value) => { const bytes = new Uint8Array(4); new DataView(bytes.buffer).setUint32(0, value, true); return bridge.native.writeBytes(module, offset, bytes); },
        writeFloat: (module, offset, value) => { const bytes = new Uint8Array(4); new DataView(bytes.buffer).setFloat32(0, value, true); return bridge.native.writeBytes(module, offset, bytes); },
        writeDouble: (module, offset, value) => { const bytes = new Uint8Array(8); new DataView(bytes.buffer).setFloat64(0, value, true); return bridge.native.writeBytes(module, offset, bytes); },
        writeBigInt64: (module, offset, value) => { const bytes = new Uint8Array(8); new DataView(bytes.buffer).setBigInt64(0, typeof value === 'bigint' ? value : BigInt(value), true); return bridge.native.writeBytes(module, offset, bytes); },
      },
      main: {
        version: 1,
        mode: 'in-process-asar-bridge',
        invoke: (method, payload) => request('/api/native/call', { body: { method: 'main.invoke', packageId: id, payload: { method, payload } } }),
      },
      loaderSettings: {
        get: async () => (await request('/api/ui-settings', { method: 'GET' })).ui,
        set: async (patch) => {
          const applier = window.__echoExternalLoaderUi?.setUiSettings;
          if (typeof applier === 'function') return applier(patch);
          return (await request('/api/ui-settings', { method: 'PUT', body: { ui: patch } })).ui;
        },
        onChange: (handler) => {
          if (typeof handler !== 'function') return () => {};
          const listener = (event) => { try { handler(event.detail); } catch (error) { modConsole.error('loaderSettings.onChange', error?.message || error); } };
          window.addEventListener('shinawase:ui-settings', listener);
          return trackExtend(() => window.removeEventListener('shinawase:ui-settings', listener));
        },
      },
    };
    // Forwarded lines are batched into one POST per 250ms (or per 250 lines)
    // instead of one request per console call; a Mod that logs every frame
    // would otherwise flood the loader with requests. Flushed on dispose.
    const logQueue = [];
    let logFlushTimer = 0;
    const flushModLog = () => {
      if (logFlushTimer) clearTimeout(logFlushTimer);
      logFlushTimer = 0;
      if (!logQueue.length) return;
      const entries = logQueue.splice(0, logQueue.length);
      void fetch(ctx.baseUrl + '/api/log', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, entries }) }).catch(() => undefined);
    };
    const modConsole = Object.fromEntries(['debug', 'info', 'log', 'warn', 'error'].map((level) => [level, (...values) => {
      const message = values.map((value) => { try { return typeof value === 'string' ? value : JSON.stringify(value); } catch { return String(value); } }).join(' ');
      logQueue.push({ level, message: message.length > 8192 ? message.slice(0, 8192) : message });
      if (logQueue.length >= 250) flushModLog();
      else if (!logFlushTimer) logFlushTimer = setTimeout(flushModLog, 250);
      const native = window.console?.[level] || window.console?.log;
      native?.call(window.console, '[Mod ' + id + ']', ...values);
    }]));
    bridge.console = modConsole;
    bridge.log = modConsole.log;
    let returnedDispose;
    try {
      returnedDispose = await (async function(echoExternalMod, console) { ${plan.source}\n })(bridge, modConsole);
    } catch (error) {
      console.error('[ECHO external mod]', id, error);
      throw error;
    }
    const dispose = () => {
      try { if (typeof returnedDispose === 'function') returnedDispose(); } finally {
        while (sidebarDisposers.length) sidebarDisposers.pop()?.();
        while (extendDisposers.length) extendDisposers.pop()?.();
        flushModLog();
      }
    };
    // The entry source is not kept here: the compiled script already holds it,
    // and a second copy per Mod (plus its JSON literal in this script) only cost
    // renderer memory.
    window.__echoExternalMods[id] = { signature, dispose };
    return { status: 'injected', id };
  })()`;
  return session.evaluate(expression);
};

const modEntrySource = (id, manifest, entry) => {
  const source = readFileSync(entry, 'utf8');
  const extension = extname(entry).toLowerCase();
  if (manifest.entryType === 'html' || extension === '.html' || extension === '.htm') {
    return `echoExternalMod.sidebar.register({ label: ${JSON.stringify(manifest.name || id)}, order: ${Number(manifest.sidebarOrder) || 50}, html: ${JSON.stringify(source)} });`;
  }
  if (manifest.entryType === 'css' || extension === '.css') {
    return `const style = document.createElement('style'); style.dataset.echoExternalMod = ${JSON.stringify(id)}; style.textContent = ${JSON.stringify(source)}; document.head.append(style); return () => style.remove();`;
  }
  return source;
};
// Plans are cached per package and validated with cheap stat() tokens for the
// manifest, entry, and config files, so the steady-state injection cycle does
// not re-read and re-hash every enabled package every few seconds.
const planCache = new Map();
const injectionPlan = (id, stateEntry) => {
  const kindKey = stateEntry?.kind || '';
  const cached = planCache.get(id);
  if (cached && cached.kindKey === kindKey && cached.tokens.every(([file, token]) => fileToken(file) === token)) {
    return cached.plan;
  }
  const record = findPackage(id, stateEntry?.kind);
  const manifest = record?.manifest;
  if (!record || !manifest) {
    planCache.delete(id);
    return null;
  }
  const manifestPath = join(record.directory, record.manifestName);
  const tokens = [[manifestPath, fileToken(manifestPath)]];
  try {
    const config = join(record.directory, safeRelative(manifest.config || 'config.json'));
    tokens.push([config, fileToken(config)]);
  } catch {}
  let source;
  // Official ECHO sandboxed plugins (echo.plugin.json with apiVersion +
  // permissions, packaged as echo-next-plugin-package) target ECHO's own plugin
  // VM (`echo.commands`, `echo.net`, ...), not the echoExternalMod SDK. Running
  // their entry in the renderer would just throw, so surface a clear notice
  // instead and point at the native importer.
  if (record.kind === 'plugin' && Number(manifest.apiVersion) >= 1 && Array.isArray(manifest.permissions)) {
    const message = `"${manifest.name || id}" is an official ECHO sandboxed plugin (apiVersion ${Number(manifest.apiVersion)}); ShinawaseLoader does not execute it. Import the .echo package from ECHO's native Plugins page instead.`;
    source = `echoExternalMod.log(${JSON.stringify(message)}); echoExternalMod.toast(${JSON.stringify(message)});`;
  } else if (manifest.zankyo?.entry && !manifest.entry && !manifest.main) {
    source = `echoExternalMod.log("This package requires Zankyo / GPUI.");`;
  } else {
    const entry = join(record.directory, safeRelative(manifest.entry || (record.kind === 'plugin' ? 'plugin.js' : 'mod.js')));
    tokens.push([entry, fileToken(entry)]);
    if (!existsSync(entry)) {
      if (!manifest.main && !manifest.native) {
        planCache.delete(id);
        return null;
      }
      source = '/* shinawase native-only package */';
    } else {
      source = modEntrySource(id, manifest, entry);
    }
  }
  const contextJson = JSON.stringify(externalContext(id, manifest));
  const signature = createHash('sha256').update(`${source}\n${contextJson}`).digest('hex');
  const plan = { id, manifest, source, contextJson, signature };
  planCache.set(id, { kindKey, tokens, plan });
  return plan;
};

// Single readiness + injection-state probe. It also applies the streaming echo
// proxy patch in place, replacing what used to be three round trips per target
// per cycle (ready check, echo patch, state snapshot) with one.
// Existing mods call ${baseUrl}/api/* directly with fetch/XMLHttpRequest. The
// loader API requires a token for browser requests, so this idempotent page
// patch (same style as the echo proxy patch below) attaches it to requests that
// target this loader's own port, letting those mods run unmodified.
const apiAuthShim = `(() => {
  const st = window.__echoShinawaseApiAuth || (window.__echoShinawaseApiAuth = {});
  st.port = ${Number(port)};
  st.token = ${JSON.stringify(apiToken)};
  if (st.patched) return;
  st.patched = true;
  const isLoaderApi = (value) => {
    try {
      const u = new URL(String(value), location.href);
      return u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) && Number(u.port) === st.port && u.pathname.startsWith('/api/');
    } catch { return false; }
  };
  const nativeFetch = window.fetch;
  window.fetch = function (input, init) {
    const url = input instanceof Request ? input.url : input;
    if (!isLoaderApi(url)) return nativeFetch.apply(this, arguments);
    const headers = new Headers(init?.headers || (input instanceof Request ? input.headers : undefined));
    headers.set('x-shinawase-token', st.token);
    return input instanceof Request
      ? nativeFetch.call(this, new Request(input, { ...init, headers }))
      : nativeFetch.call(this, input, { ...init, headers });
  };
  const nativeOpen = XMLHttpRequest.prototype.open;
  const nativeSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__shinawaseLoaderApi = isLoaderApi(url);
    return nativeOpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function () {
    if (this.__shinawaseLoaderApi) { try { this.setRequestHeader('x-shinawase-token', st.token); } catch {} }
    return nativeSend.apply(this, arguments);
  };
})();`;

// The page re-checks its own URL with the same classifier before anything else:
// a target can navigate between /json/list and this evaluation, and the API
// token below must only ever reach ECHO's main renderer document.
const targetProbeExpression = `(() => {
  const isEchoRendererDocument = ${isEchoRendererDocument.toString()};
  const classifyEchoWindow = ${classifyEchoWindow.toString()};
  const windowType = classifyEchoWindow(String(location.href || ''), String(document.title || ''));
  if (windowType !== 'Main') return { ready: false, windowType };
  ${apiAuthShim}
  const splash = document.querySelector('.echo-startup-shell');
  if (splash && document.documentElement.dataset.echoStartup !== 'ready') return { ready: false, windowType };
  if (!document.querySelector('.app-shell')) return { ready: false, windowType };
  const extra = window.__echoShinawaseStreaming;
  if (extra && !window.__echoShinawaseEchoPatched) {
    const base = window.echo || {};
    try {
      window.echo = new Proxy(base, {
        get(target, prop) {
          const value = Reflect.get(target, prop);
          if ((value === null || value === undefined) && extra[prop]) return extra[prop];
          return value;
        }
      });
      window.__echoShinawaseEchoPatched = true;
    } catch {}
  }
  return {
    ready: true,
    windowType,
    uiVersion: Number(window.__echoExternalLoaderUi?.version || 0),
    playerVersion: Number(window.__echoExternalPlayer?.version || 0),
    extendVersion: Number(window.__echoExternalExtend?.version || 0),
    mods: Object.fromEntries(Object.entries(window.__echoExternalMods || {}).map(([id, value]) => [id, String(value?.signature || '').slice(0, 64)]))
  };
})()`;

const injectEnabled = async () => {
  if (safeMode || loadMode === 'disabled') return 0;
  lastCycleTargetCount = 0;
  lastCycleReadyCount = 0;
  if (zankyoMods) {
    await zankyoSession.ready;
    if (!zankyoSession.connected) throw new Error('gpui_session_disconnected');
    const packages = Object.entries(readState().mods).map(([id, value]) => {
      const record = findPackage(id, value?.kind);
      return record && { id, ...record, config: readModConfig(id), enabled: value?.enabled === true };
    }).filter(Boolean);
    await zankyoMods.sync(packages);
    lastCycleTargetCount = 1;
    lastCycleReadyCount = 1;
    loaderStats.injects += 1;
    loaderStats.lastInjectAt = Date.now();
    return 1;
  }
  const targets = await cdpMainTargets();
  lastCycleTargetCount = targets.length;
  const state = readState();
  const active = Object.entries(state.mods).filter(([, value]) => value?.enabled === true);
  const plans = active.map(([id, value]) => injectionPlan(id, value)).filter(Boolean);
  if (targets.length !== lastInjectedTargetCount) {
    lastInjectedTargetCount = targets.length;
    log('INFO', `ECHO main targets=${targets.length}, enabledPackages=${plans.length}`);
  }
  pruneCdpSessions(targets);
  for (const target of targets) {
    const webSocketUrl = target.webSocketDebuggerUrl;
    let session;
    try { session = await cdpSessionFor(webSocketUrl); } catch { continue; }
    try {
      let probe = null;
      try {
        probe = await session.evaluate(targetProbeExpression);
      } catch (error) {
        // A dead socket only fails at cdpTimeoutMs; replace it now so the next
        // cycle injects on a new session instead of stalling on this one.
        if (session.closed || isCdpTransportError(error)) closeCdpSession(webSocketUrl);
        continue;
      }
      const targetState = probe?.result?.value;
      if (targetState?.ready !== true) continue;
      lastCycleReadyCount += 1;
      const uiReloaded = targetState.uiVersion < 66;
      // Replacing a live UI drops the sidebar pages mods registered on it, so
      // those mods have to run again (dispose + inject, as on disable/enable).
      const uiReplaced = uiReloaded && targetState.uiVersion > 0;
      if (uiReloaded) await injectLoaderUi(session).catch((error) => log('WARN', `loader UI injection failed: ${error.message}`, error));
      if (targetState.playerVersion < 1) await injectPlayerRuntime(session).catch((error) => log('WARN', `player runtime injection failed: ${error.message}`, error));
      if (targetState.extendVersion < 1) await injectExtendRuntime(session).catch((error) => log('WARN', `extend runtime injection failed: ${error.message}`, error));
      for (const plan of plans) {
        if (!uiReloaded && targetState.mods?.[plan.id] === plan.signature) continue;
        await injectIntoTarget(session, plan, { force: uiReplaced }).catch((error) => log('WARN', `inject ${plan.id}: ${error.message}`, error));
      }
    } catch (error) {
      // Same reporting as before (noteIntervalInjectionFailure), on a new session next time.
      closeCdpSession(webSocketUrl);
      throw error;
    } finally {
      if (session.closed) closeCdpSession(webSocketUrl);
    }
  }
  loaderStats.injects += 1;
  loaderStats.lastInjectAt = Date.now();
  return targets.length;
};
let injectionPromise = null;
let injectionQueued = false;
const requestInjection = (reason = 'manual') => {
  if (safeMode || loadMode === 'disabled') {
    log('DEBUG', `injection skipped (${reason})`);
    return Promise.resolve(0);
  }
  if (injectionPromise) {
    injectionQueued = true;
    return injectionPromise;
  }
  injectionPromise = injectEnabled().finally(() => {
    injectionPromise = null;
    if (injectionQueued) {
      injectionQueued = false;
      void requestInjection('queued').catch((error) => log('WARN', 'queued injection failed', error));
    }
  });
  return injectionPromise;
};

let togetherUploadProgress = { active: false, loaded: 0, total: 0, stage: 'idle', quality: 'opus' };
const rendererValue = async (expression) => {
  const targets = await cdpMainTargets();
  const target = targets.find((candidate) => !String(candidate.url || '').startsWith('devtools://')) || targets[0];
  if (!target) throw new Error('echo_renderer_not_ready');
  const result = await rendererEvaluate(target.webSocketDebuggerUrl, expression);
  if (result?.exceptionDetails) throw new Error(result.exceptionDetails.text || 'echo_renderer_evaluation_failed');
  return result?.result?.value;
};
const rendererSdkInfo = async () => rendererValue(`(() => {
  const echo = window.echo || {};
  return Object.fromEntries(Object.keys(echo).sort().map((key) => {
    const value = echo[key];
    return [key, typeof value === 'object' && value ? Object.keys(value).sort() : typeof value];
  }));
})()`);
const sdkStatus = async () => {
  if (zankyoSession) {
    try { return { connected: zankyoSession.connected, runtime: 'gpui', ...(await zankyoSession.call('session.describe')) }; }
    catch (error) { return { connected: false, runtime: 'gpui', error: error.message }; }
  }
  try { return { connected: true, namespaces: await rendererSdkInfo() }; }
  catch (error) { return { connected: false, error: error instanceof Error ? error.message : String(error) }; }
};
const playbackStatus = async () => {
  if (zankyoSession) return zankyoSession.call('core.call', { method: 'playback.get' });
  const status = await rendererValue('(async()=>await window.echo?.playback?.getStatus?.())()');
  const positionSeconds = Number.isFinite(Number(status?.positionSeconds)) ? Number(status.positionSeconds) : Number(status?.positionMs || 0) / 1000;
  const durationSeconds = Number.isFinite(Number(status?.durationSeconds)) ? Number(status.durationSeconds) : Number(status?.durationMs || 0) / 1000;
  return {
    state: status?.state || 'stopped',
    currentTrackId: status?.currentTrackId || '',
    currentFilePath: status?.filePath || status?.currentFilePath || '',
    positionSeconds,
    durationSeconds,
    currentTrackTitle: status?.currentTrackTitle || status?.title || '',
    currentTrackArtist: status?.currentTrackArtist || status?.artist || '',
    currentTrackAlbum: status?.currentTrackAlbum || status?.album || '',
    currentTrackAlbumArtist: status?.currentTrackAlbumArtist || status?.albumArtist || '',
    currentTrackCoverUrl: status?.currentTrackCoverUrl || status?.coverUrl || '',
  };
};
const playbackControl = async (payload) => {
  if (zankyoSession) {
    const action = payload?.action || 'status';
    if (!['status', 'play', 'pause', 'stop', 'next', 'previous', 'seek'].includes(action)) throw new Error(`gpui_player_action_unsupported: ${action}`);
    return { ok: true, result: await zankyoSession.call('core.call', {
      method: action === 'status' ? 'playback.get' : 'playback.control',
      input: { ...payload, action: action === 'play' ? 'resume' : action,
        ...(action === 'seek' ? { seconds: Number(payload.seconds ?? payload.positionSeconds) } : {}) },
    }) };
  }
  const input = JSON.stringify(payload && typeof payload === 'object' ? payload : {});
  const value = await rendererValue(`(async()=>{
    if (!window.__echoExternalPlayer) throw new Error('echo_player_runtime_unavailable');
    return window.__echoExternalPlayer.command(${input});
  })()`);
  return { ok: true, ...(value || {}) };
};
const remoteJson = async (response) => {
  const text = await response.text();
  let value;
  try { value = JSON.parse(text); } catch { value = { error: text }; }
  if (!response.ok) throw new Error(value?.error || `remote_http_${response.status}`);
  return value;
};
const publishTogetherTrack = async (payload) => {
  const filePath = resolve(String(payload?.filePath || ''));
  if (!existsSync(filePath) || !statSync(filePath).isFile()) throw new Error('audio_file_invalid');
  const info = statSync(filePath);
  const server = String(payload?.serverUrl || '').replace(/\/+$/u, '');
  const roomCode = String(payload?.roomCode || '').toUpperCase().replace(/[^A-Z0-9]/gu, '').slice(0, 6);
  const roomToken = String(payload?.roomToken || '');
  if (!server.startsWith('https://') || roomCode.length !== 6 || !roomToken) throw new Error('room_session_invalid');
  const quality = payload?.quality === 'direct' ? 'direct' : 'opus';
  const metadata = {
    sizeBytes: info.size,
    quality,
    sourceId: String(payload?.sourceId || filePath).slice(0, 180),
    title: String(payload?.title || filePath.split(/[\\/]/u).pop() || 'audio').slice(0, 180),
    artist: String(payload?.artist || '').slice(0, 180),
    album: String(payload?.album || '').slice(0, 180),
    albumArtist: String(payload?.albumArtist || '').slice(0, 180),
    coverUrl: String(payload?.coverUrl || '').slice(0, 4000),
    durationSeconds: Number(payload?.durationSeconds || 0),
    positionSeconds: Number(payload?.positionSeconds || 0),
    state: payload?.state === 'playing' ? 'playing' : 'paused',
    mimeType: 'application/octet-stream',
    fileName: filePath.split(/[\\/]/u).pop() || 'audio',
  };
  togetherUploadProgress = { active: true, loaded: 0, total: info.size, stage: 'preparing', quality };
  try {
    const prepared = await remoteJson(await fetch(`${server}/v1/rooms/${encodeURIComponent(roomCode)}/track?token=${encodeURIComponent(roomToken)}`, {
      method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify(metadata),
    }));
    const stream = createReadStream(filePath);
    let loaded = 0;
    stream.on('data', (chunk) => { loaded += chunk.length; togetherUploadProgress = { active: true, loaded, total: info.size, stage: 'uploading', quality }; });
    const upload = await fetch(prepared.uploadUrl, { method: 'PUT', headers: { 'Content-Length': String(info.size), 'Content-Type': 'application/octet-stream' }, body: stream, duplex: 'half' });
    if (!upload.ok) throw new Error(`media_upload_http_${upload.status}`);
    togetherUploadProgress = { active: false, loaded: info.size, total: info.size, stage: 'complete', quality };
    return { ok: true, mediaId: prepared.mediaId, title: metadata.title, quality };
  } catch (error) {
    togetherUploadProgress = { active: false, loaded: 0, total: info.size, stage: 'error', quality };
    throw error;
  }
};
let togetherRelayServer = null;
let togetherRelaySync = Promise.resolve();
let relayLifecycleActive = false;
const isTogetherEnabled = () => {
  const state = readState();
  return state.mods[togetherModId]?.enabled === true && Boolean(findPackage(togetherModId, state.mods[togetherModId]?.kind));
};
const startTogetherRelay = () => {
  if (togetherRelayServer) return Promise.resolve();
  const relay = createServer(async (request, response) => {
    const relayUrl = new URL(request.url || '/', `http://127.0.0.1:${togetherRelayPort}`);
    if (request.method === 'OPTIONS') { response.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS' }); return response.end(); }
    try {
      if (request.method === 'GET' && relayUrl.pathname === '/v1/together/status') return jsonResponse(response, 200, { ok: true, ...(await playbackStatus()) });
      if (request.method === 'GET' && relayUrl.pathname === '/v1/together/config') return jsonResponse(response, 200, { ok: true, relayPort: togetherRelayPort });
      if (request.method === 'GET' && relayUrl.pathname === '/v1/together/upload-progress') return jsonResponse(response, 200, { ok: true, ...togetherUploadProgress });
      const body = request.method === 'POST' ? await readRequest(request) : {};
      if (request.method === 'POST' && relayUrl.pathname === '/v1/together/control') return jsonResponse(response, 200, await playbackControl(body));
      if (request.method === 'POST' && relayUrl.pathname === '/v1/together/publish') return jsonResponse(response, 200, await publishTogetherTrack(body));
      return jsonResponse(response, 404, { error: 'not_found' });
    } catch (error) { return jsonResponse(response, 400, { error: error instanceof Error ? error.message : String(error) }); }
  });
  togetherRelayServer = relay;
  return new Promise((resolvePromise, reject) => {
    const startupError = (error) => {
      if (togetherRelayServer === relay) togetherRelayServer = null;
      reject(error);
    };
    relay.once('error', startupError);
    relay.listen(togetherRelayPort, '127.0.0.1', () => {
      relay.off('error', startupError);
      relay.on('error', (error) => log('WARN', `Together relay: ${error.message}`));
      resolvePromise();
    });
  });
};
const stopTogetherRelay = () => new Promise((resolvePromise) => {
  const relay = togetherRelayServer;
  togetherRelayServer = null;
  if (!relay) return resolvePromise();
  relay.closeAllConnections?.();
  relay.close((error) => {
    if (error && error.code !== 'ERR_SERVER_NOT_RUNNING') log('WARN', `Together relay stop: ${error.message}`);
    resolvePromise();
  });
});
const syncTogetherRelay = () => {
  if (!relayLifecycleActive) return Promise.resolve();
  togetherRelaySync = togetherRelaySync.catch(() => undefined).then(async () => {
    if (isTogetherEnabled()) await startTogetherRelay();
    else await stopTogetherRelay();
  }).catch((error) => log('WARN', `Together relay: ${error.message}`));
  return togetherRelaySync;
};
// One failing interval tick repeats every second; without dedupe a single
// unreachable CDP endpoint buries loader.log in identical lines.
let intervalFailure = null;
const intervalFailureSummaryMs = 60000;
const describeIntervalFailure = (error) => {
  const name = error instanceof Error ? error.name : typeof error;
  const message = error instanceof Error ? error.message : String(error);
  const cause = error instanceof Error && error.cause
    ? ` (${error.cause instanceof Error ? error.cause.message : String(error.cause)})`
    : '';
  return `${name}: ${message}${cause}`;
};
const intervalFailureHint = () => zankyoSession
  ? 'restart ECHO through Shinawase to create a new encrypted Zankyo session'
  : `check that ECHO was started with --remote-debugging-port=${debugPort} (ECHO.modded.exe and start-echo-with-mods.cmd add it; the stock Steam entry does not)`;
const noteIntervalInjectionFailure = (error) => {
  const signature = describeIntervalFailure(error);
  const now = Date.now();
  if (!intervalFailure || intervalFailure.signature !== signature) {
    intervalFailure = { signature, count: 1, lastLoggedAt: now };
    log('WARN', `interval injection failed: ${signature} - ${intervalFailureHint()}`);
    return;
  }
  intervalFailure.count += 1;
  if (now - intervalFailure.lastLoggedAt < intervalFailureSummaryMs) return;
  intervalFailure.lastLoggedAt = now;
  log('WARN', `interval injection still failing (${intervalFailure.count} attempts): ${signature} - ${intervalFailureHint()}`);
};
const startWatch = () => {
  if (safeMode || loadMode === 'disabled') {
    log('INFO', `Mod injection disabled (${safeMode ? 'safe-mode' : 'load-mode'})`);
    return;
  }
  if (watchActive) return;
  watchActive = true;
  // Poll fast (1s) while ECHO targets exist but none is past the splash yet,
  // and during the first minute before ECHO shows a page at all (the bridge
  // starts the Loader before ECHO's window), so mods appear right after
  // startup even with a long injectIntervalMs (idea from PR #37). Settle to
  // injectIntervalMs once injected, or when no ECHO appears.
  const fastPollMs = Math.min(1000, injectIntervalMs);
  const startupWindowMs = 60000;
  const watchStartedAt = Date.now();
  let everReady = false;
  const tick = async () => {
    try {
      await requestInjection('interval');
      if (intervalFailure) {
        log('INFO', `interval injection recovered after ${intervalFailure.count} failed attempt(s)`);
        intervalFailure = null;
      }
    } catch (error) {
      noteIntervalInjectionFailure(error);
    }
    if (lastCycleReadyCount > 0) everReady = true;
    const startupPending = lastCycleReadyCount === 0
      && (lastCycleTargetCount > 0 || (!everReady && Date.now() - watchStartedAt < startupWindowMs));
    watchTimer = setTimeout(tick, startupPending ? fastPollMs : injectIntervalMs);
  };
  watchTimer = setTimeout(tick, startupDelayMs);
  log('INFO', zankyoSession ? `watching Zankyo packages every ${injectIntervalMs}ms`
    : `watching ECHO CDP on ${debugPort} every ${injectIntervalMs}ms`);
};
const echoExeNames = [...(process.platform === 'linux' ? LINUX_EXE_NAMES : ['ECHO.exe', 'ECHO Steam.exe', 'ECHO NEXT.exe', 'ECHO Playtest.exe']), ...nativeExecutableNames];
const isPlaytestInstall = (exePath) => isPlaytestPath(exePath);
const addSteamCommonRoots = (roots, libraryRoot) => {
  if (!libraryRoot) return;
  const common = join(libraryRoot, 'steamapps', 'common');
  roots.add(libraryRoot);
  roots.add(common);
  roots.add(join(common, 'ECHO'));
};
const echoCandidateRoots = () => {
  const roots = new Set([
    process.cwd(), workspaceRoot, dirname(root),
    process.env.ECHO_ROOT, process.env.ECHO_INSTALL_ROOT,
    process.env.ProgramFiles ? join(process.env.ProgramFiles, 'ECHO') : null,
    process.env.ProgramFiles ? join(process.env.ProgramFiles, 'Steam', 'steamapps', 'common') : null,
    process.env.ProgramFiles ? join(process.env.ProgramFiles, 'Steam', 'steamapps', 'common', 'ECHO') : null,
    process.env['ProgramFiles(x86)'] ? join(process.env['ProgramFiles(x86)'], 'Steam', 'steamapps', 'common') : null,
    process.env['ProgramFiles(x86)'] ? join(process.env['ProgramFiles(x86)'], 'Steam', 'steamapps', 'common', 'ECHO') : null,
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Programs') : null,
  ]);
  const vdfRoots = [
    process.env['ProgramFiles(x86)'] && join(process.env['ProgramFiles(x86)'], 'Steam', 'steamapps', 'libraryfolders.vdf'),
    process.env.ProgramFiles && join(process.env.ProgramFiles, 'Steam', 'steamapps', 'libraryfolders.vdf'),
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Steam', 'steamapps', 'libraryfolders.vdf'),
    ...(process.platform === 'darwin' ? [join(homedir(), 'Library', 'Application Support', 'Steam', 'steamapps', 'libraryfolders.vdf')] : []),
    ...(process.platform === 'linux' ? linuxSteamRoots().map((steam) => join(steam, 'steamapps', 'libraryfolders.vdf')) : []),
  ];
  for (const vdf of vdfRoots) {
    if (!vdf || !existsSync(vdf)) continue;
    try {
      const text = readFileSync(vdf, 'utf8');
      for (const match of text.matchAll(/"path"\s+"([^"]+)"/giu)) addSteamCommonRoots(roots, match[1].replaceAll('\\\\', '\\'));
    } catch {}
  }
  if (process.platform === 'win32') {
    for (const drive of ['C:', 'D:', 'E:', 'F:']) {
      addSteamCommonRoots(roots, join(drive, 'SteamLibrary'));
      roots.add(join(drive, 'steamapps', 'common'));
      roots.add(join(drive, 'steamapps', 'common', 'ECHO'));
    }
  }
  if (process.platform === 'darwin') {
    addSteamCommonRoots(roots, join(homedir(), 'Library', 'Application Support', 'Steam'));
  }
  if (process.platform === 'linux') {
    for (const steam of linuxSteamRoots()) addSteamCommonRoots(roots, steam);
  }
  return [...roots].filter(Boolean).map((value) => resolve(String(value)));
};
// localeCompare puts "...\ECHO Playtest\ECHO.exe" ahead of "...\ECHO\ECHO.exe"
// because a space sorts before '\'. Prefer the stable Steam install.
const readAsarJson = (archive, relativePath) => {
  let fd;
  try {
    const stat = statSync(archive);
    fd = openSync(archive, 'r');
    const prefix = Buffer.alloc(16);
    if (readSync(fd, prefix, 0, 16, 0) < 16) return null;
    const headerSize = prefix.readUInt32LE(4);
    if (headerSize <= 8 || headerSize > stat.size) return null;
    const header = Buffer.alloc(headerSize);
    if (readSync(fd, header, 0, headerSize, 8) < headerSize) return null;
    const jsonSize = header.readInt32LE(4);
    const tree = JSON.parse(header.subarray(8, 8 + jsonSize).toString('utf8'));
    let node = tree;
    for (const part of String(relativePath || '').replaceAll('\\', '/').split('/').filter(Boolean)) {
      node = node?.files?.[part];
      if (!node) return null;
    }
    if (node.files || node.unpacked || node.link) return null;
    const size = Number(node.size);
    const text = Buffer.alloc(size);
    if (readSync(fd, text, 0, size, 8 + headerSize + Number(node.offset)) < size) return null;
    return JSON.parse(text.toString('utf8').replace(/^\uFEFF/u, ''));
  } catch {
    return null;
  } finally {
    if (fd !== undefined) try { closeSync(fd); } catch {}
  }
};
// /api/status describes every discovered install on each poll; keep one entry
// per executable so two installs do not evict each other and re-parse the
// asar header every time.
const echoProductCache = new Map();
const readEchoProduct = (exePath) => {
  let runtime;
  try { runtime = detectEchoRuntime(exePath); } catch {}
  if (runtime?.runtime === 'gpui') return {
    path: exePath, executable: runtime.executable, runtime: 'gpui', product: 'echo-gpui',
    edition: 'zankyo', version: runtime.version || null, electronVersion: null,
    source: 'shinawase-probe',
  };
  const dir = dirname(exePath);
  const asar = join(resourcesDirForExecutable(exePath), 'app.asar');
  const versionFile = join(dir, 'version');
  const releaseFile = join(dir, 'echo-release-version.txt');
  let cacheKey = '';
  const asarStat = statSync(asar, { throwIfNoEntry: false });
  if (asarStat) cacheKey += `|${asarStat.mtimeMs}|${asarStat.size}`;
  const versionStat = statSync(versionFile, { throwIfNoEntry: false });
  if (versionStat) cacheKey += `|${versionStat.mtimeMs}`;
  const releaseStat = statSync(releaseFile, { throwIfNoEntry: false });
  if (releaseStat) cacheKey += `|r:${releaseStat.mtimeMs}|${releaseStat.size}`;
  const cached = echoProductCache.get(exePath);
  if (cached?.key === cacheKey) return cached.value;
  const asarPackage = readAsarJson(asar, 'package.json');
  const releaseVersion = !asarStat ? readEchoReleaseVersion(dir) : null;
  let electronVersion = null;
  try {
    const text = readFileSync(versionFile, 'utf8').trim();
    if (/^\d+\.\d+\.\d+/.test(text)) electronVersion = text.split(/\s/u)[0];
  } catch {}
  const playtest = isPlaytestInstall(exePath);
  const nextName = /^ECHO NEXT\.exe$/iu.test(basename(exePath)) || /^ECHO NEXT$/i.test(basename(dir))
    || /\/ECHO NEXT\.app\/Contents\/MacOS\/ECHO$/i.test(String(exePath || '').replaceAll('\\', '/'));
  const value = {
    path: exePath,
    product: asarPackage?.name || (releaseVersion ? 'echo-zankyo' : null),
    version: asarPackage?.version || releaseVersion || null,
    edition: playtest ? 'playtest' : nextName ? 'next' : (asarPackage?.name || (releaseVersion ? 'zankyo' : alignedEchoProduct)),
    electronVersion,
    alignedEchoVersion,
    source: asarPackage ? 'asar-package.json' : (releaseVersion ? 'release-version-file' : (electronVersion ? 'version-file' : 'path')),
  };
  echoProductCache.set(exePath, { key: cacheKey, value });
  while (echoProductCache.size > 16) echoProductCache.delete(echoProductCache.keys().next().value);
  return value;
};
const describeEchoInstall = (exePath) => readEchoProduct(exePath);
// Discovery walks Steam library folders up to 5 levels deep, which is far too
// expensive to repeat on every 4s status poll from the loader UI. Cache hits
// for 60s; keep misses short so a fresh install is picked up quickly.
let echoDiscoveryCache = { at: 0, hint: null, list: null };
const discoverEchoes = (hint = null) => {
  const cacheHint = hint || null;
  const maxAgeMs = echoDiscoveryCache.list?.length ? 60000 : 5000;
  if (echoDiscoveryCache.list && echoDiscoveryCache.hint === cacheHint && Date.now() - echoDiscoveryCache.at < maxAgeMs) {
    return echoDiscoveryCache.list;
  }
  const found = new Set();
  const add = (value) => {
    if (!value) return;
    const candidate = resolve(String(value));
    try { if (existsSync(candidate) && statSync(candidate).isFile() && isEchoExecutablePath(candidate)) found.add(candidate); } catch {}
  };
  const walk = (directory, depth = 0) => {
    if (!directory || depth > 5 || !existsSync(directory)) return;
    let entries;
    try { entries = readdirSync(directory, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const path = join(directory, entry.name);
      if (entry.isFile() && isEchoExecutablePath(path)) add(path);
      else if (entry.isDirectory() && !['node_modules', 'app.asar.unpacked', '.git', 'Mods', 'installed', 'ShinawaseLoader', 'modded-runtime'].includes(entry.name)) walk(path, depth + 1);
    }
  };
  const direct = hint || echoExe || process.env.ECHO_EXE || process.env.ECHO_ROOT || loaderConfig.echoExe || loaderConfig.echoRoot || readJson(selectionPath, {}).echoExe;
  if (direct) {
    const path = resolve(String(direct));
    try { if (existsSync(path) && statSync(path).isFile()) add(path); else walk(path); } catch {}
  }
  for (const candidate of echoCandidateRoots()) {
    for (const name of echoExeNames) add(join(candidate, name));
    if (process.platform === 'darwin') {
      for (const name of DARWIN_APP_NAMES) add(join(candidate, name, 'Contents', 'MacOS', 'ECHO'));
    }
    walk(candidate);
  }
  if (process.platform === 'darwin') {
    for (const base of ['/Applications', join(homedir(), 'Applications')]) {
      for (const name of DARWIN_APP_NAMES) add(join(base, name, 'Contents', 'MacOS', 'ECHO'));
    }
  }
  const list = [...found].sort((left, right) => {
    const delta = rankEchoInstall(left) - rankEchoInstall(right);
    return delta || left.localeCompare(right);
  });
  echoDiscoveryCache = { at: Date.now(), hint: cacheHint, list };
  return list;
};
const resolveEchoHint = (hint) => {
  if (!hint) return null;
  const path = resolve(String(hint).trim());
  try {
    if (!existsSync(path)) return null;
    if (statSync(path).isFile()) return isEchoExecutablePath(path) ? path : null;
    if (!statSync(path).isDirectory()) return null;
    const direct = [
      ...echoExeNames.map((name) => join(path, name)),
      ...(process.platform === 'darwin' ? DARWIN_APP_NAMES.map((name) => join(path, name, 'Contents', 'MacOS', 'ECHO')) : []),
    ].filter((file) => {
      try { return existsSync(file) && statSync(file).isFile() && isEchoExecutablePath(file); } catch { return false; }
    });
    if (!direct.length) return null;
    return direct.sort((left, right) => rankEchoInstall(left) - rankEchoInstall(right) || left.localeCompare(right))[0];
  } catch {
    return null;
  }
};
const explicitEchoHint = () => echoExe
  || process.env.ECHO_EXE
  || process.env.ECHO_ROOT
  || process.env.ECHO_INSTALL_ROOT
  || loaderConfig.echoExe
  || loaderConfig.echoRoot
  || null;
const persistedEchoHint = () => {
  const selection = readJson(selectionPath, {});
  return selection.echoExe || selection.echoRoot || null;
};
const findEcho = () => {
  const explicit = resolveEchoHint(explicitEchoHint());
  if (explicit) return explicit;
  const persisted = resolveEchoHint(persistedEchoHint());
  if (persisted && !isPlaytestInstall(persisted)) return persisted;
  const found = discoverEchoes().filter((path) => !isPlaytestInstall(path));
  if (!found.length) throw new Error('ECHO executable not found; pass --echo <directory-or-exe> (Playtest is never auto-selected)');
  return found[0];
};
const echoRootFromExe = (exePath) => {
  const macRoot = process.platform === 'win32' ? null : installRootFromTarget(exePath);
  if (macRoot) return macRoot;
  try { return statSync(exePath).isDirectory() ? exePath : dirname(exePath); } catch { return dirname(exePath); }
};
const describeRuntimeSync = () => {
  try {
    const runtime = detectEchoRuntime(findEcho());
    if (runtime.runtime === 'gpui') return { ok: true, current: true, runtime: 'gpui', executable: runtime.executable };
    const echoRoot = echoRootFromExe(findEcho());
    const stock = fingerprintStock(echoRoot);
    const previous = readRuntimeFingerprint(root);
    const current = previous?.asarSha256 === stock.asarSha256
      && (previous?.patchStatus === 'patched' || previous?.patchStatus === 'already-patched')
      && (Number(previous?.patchRevision) || 1) >= PATCH_REVISION;
    return {
      ok: true,
      current,
      echoVersion: stock.echoVersion,
      electronVersion: stock.electronVersion,
      asarSha256: stock.asarSha256,
      lastSync: previous,
    };
  } catch (error) {
    return { ok: false, current: false, error: error instanceof Error ? error.message : String(error) };
  }
};
const syncIsolatedRuntime = (options = {}) => {
  try {
    const echoRoot = echoRootFromExe(findEcho());
    const result = syncModdedRuntime({ echoRoot, loaderRoot: root, force: options.force === true });
    const detail = result.stock?.echoVersion || result.error || result.reason || '';
    log(result.ok ? 'INFO' : 'WARN', `isolated runtime ${result.status}${result.reason ? ` (${result.reason})` : ''}`, detail);
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log('WARN', 'isolated runtime sync failed', message);
    return { ok: false, status: 'error', error: message };
  }
};

const mainInspectorTarget = async () => {
  const response = await fetch(`http://127.0.0.1:${inspectPort}/json`);
  if (!response.ok) return null;
  const targets = await response.json();
  return (Array.isArray(targets) ? targets : []).find((item) => item.webSocketDebuggerUrl) || null;
};
const bootstrapMainInspector = async (target) => {
  const loaderLiteral = JSON.stringify(root.replaceAll('\\', '/'));
  const result = await cdpEvaluate(target.webSocketDebuggerUrl, `(async () => {
    process.env.ECHO_MOD_HOME = process.env.ECHO_MOD_HOME || ${loaderLiteral};
    const path = require('node:path');
    const bootstrap = require(path.join(process.env.ECHO_MOD_HOME, 'main-bootstrap.cjs'));
    return bootstrap.startShinawaseMainBootstrap();
  })()`);
  log('INFO', 'main inspector bootstrap', result?.result?.value || result);
  return result?.result?.value || { ok: true };
};
const attachMainInspector = async () => {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const target = await mainInspectorTarget();
      if (target) return await bootstrapMainInspector(target);
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  log('DEBUG', `main inspector unavailable on ${inspectPort}; renderer CDP and optional asar-bridge remain active`);
  return null;
};
const launchEcho = () => {
  if (!launchPromise) launchPromise = launchEchoNow().finally(() => { launchPromise = null; });
  return launchPromise;
};
const launchEchoNow = async () => {
  if (loadMode === 'attach-only') throw new Error('load_mode_attach_only');
  if (devMode) return launchEchoDev();
  const executable = findEcho();
  if (echoProcess && !echoProcess.killed) return executable;
  const runtime = detectEchoRuntime(executable);
  if (runtime.runtime === 'gpui') {
    const nativeRequest = async (path, method = 'GET', body) => {
      if (!/^\/api\/(?:status|disclaimer|ui-settings|mods|mod\/[^/?]+(?:\/(?:config|enable|disable))?|market(?:\/(?:install|upload|login|logout|me|unlist|delete|page|mod\/[^/?]+))?|settings\/(?:export|import|auto-update)|logs|console|locale|debug|perf|update|import|reinject|proxy|upload)(?:\?[^#]*)?$/u.test(path)) {
        throw new Error('native_ui_route_not_allowed');
      }
      const response = await fetch(`http://127.0.0.1:${port}${path}`, {
        method, headers: { 'content-type': 'application/json', 'x-shinawase-token': apiToken },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(20000),
      });
      const result = await response.json();
      if (!response.ok || result.ok === false) throw new Error(result.error || `Loader HTTP ${response.status}`);
      return result;
    };
    const launchArgs = JSON.parse(process.env.ECHO_SHINAWASE_ARGS || '[]');
    if (!Array.isArray(launchArgs) || launchArgs.some((arg) => typeof arg !== 'string')) throw new Error('invalid_native_launch_args');
    zankyoSession = await launchZankyo(runtime.executable, launchArgs, {
      cwd: echoRootFromExe(executable),
      log: (message) => log('DEBUG', 'Zankyo', message.trim()),
    });
    echoProcess = zankyoSession.child;
    zankyoMods = new ZankyoMods(zankyoSession, {
      log,
      request: nativeRequest,
      settingsDirectory: join(root, 'zankyo-settings'),
      baseUrl: `http://127.0.0.1:${port}`,
      onToast: message => {
        zankyoUi?.message(message, 'info');
        void zankyoUi?.publish().catch(error => log('WARN', 'native notification failed', error));
      },
      onUiEvent: (event) => { void zankyoUi?.event(event).catch((error) => log('WARN', 'native UI action failed', error)); },
      onPage: (owner, page, onAction) => zankyoUi?.registerPage(owner, page, onAction),
      onToggle: async (id) => {
        const entry = readState().mods[id];
        if (!entry) throw new Error('mod_not_found');
        setEnabled(id, entry.enabled !== true);
        await requestInjection('native-toggle');
      },
    });
    const active = zankyoSession;
    echoProcess.once('exit', () => {
      if (zankyoSession !== active) return;
      zankyoUi?.close();
      zankyoUi = null;
      void zankyoMods.close();
      zankyoSession = null;
      zankyoMods = null;
      echoProcess = null;
      if (process.env.ECHO_MOD_HOST_OWNS_LIFETIME === '1') process.exit(0);
    });
    await active.ready;
    const description = await active.call('session.describe');
    if (Array.isArray(description?.methods) && (!description.methods.includes('providers.register') || !description.methods.includes('providers.poll'))) {
      zankyoMods.providersSupported = false;
      log('WARN', '当前 ECHO GPUI 客户端未提供外部 providers 接口，流媒体/歌词/MV 等扩展来源可能无法加载，请更新 Zankyo GPUI 客户端。');
    }
    zankyoUi = new ZankyoUi(active, {
      version: loaderVersion,
      packages: () => zankyoMods?.status || [],
      request: nativeRequest,
    });
    await zankyoUi.start();
    // The warning also appears with safe mode or all Mods disabled.
    if (safeMode || loadMode === 'disabled') {
      const packages = Object.entries(readState().mods).map(([id, value]) => {
        const record = findPackage(id, value?.kind);
        return record && { id, ...record, config: readModConfig(id), enabled: value?.enabled === true };
      }).filter(Boolean);
      await zankyoMods.sync(packages, { safeMode: true });
    } else {
      await requestInjection('zankyo-start');
      startWatch();
    }
    log('INFO', 'Zankyo 版本适配正在进行中，不保证完全可用性。');
    return runtime.executable;
  }
  syncIsolatedRuntime();
  echoProcess = spawn(executable, [`--remote-debugging-port=${debugPort}`, `--inspect=${inspectPort}`], {
    cwd: process.platform === 'darwin' ? echoRootFromExe(executable) : dirname(executable),
    env: {
      ...process.env,
      ECHO_MOD_ROOT: gameRoot,
      ECHO_MOD_HOME: root,
      ECHO_GAME_ROOT: gameRoot,
      ECHO_MODS_HOME: modsRoot,
      ECHO_PLUGINS_HOME: pluginsRoot,
      ECHO_LOGS_HOME: logsRoot,
      ...(process.env.ECHO_USER_DATA_PATH_OVERRIDE ? { ECHO_USER_DATA_PATH_OVERRIDE: process.env.ECHO_USER_DATA_PATH_OVERRIDE } : {}),
    },
    detached: false,
    stdio: 'ignore',
    windowsHide: true,
  });
  echoProcess.once('exit', () => { echoProcess = null; });
  log('INFO', `launched ECHO ${executable} inspect=${inspectPort}`);
  void attachMainInspector();
  startWatch();
  return executable;
};

// `dev --source "<ECHOSTEAM_SOURCE>"` runs an ECHO source checkout's own
// `npm run dev` (electron-vite) instead of an installed ECHO. electron-vite
// forwards --remoteDebuggingPort/--inspect to the Electron it spawns, so the
// renderer (served by the loopback Vite server) and the main process are
// reached the same way as under ECHO.modded.exe. No isolated runtime is synced
// and no app.asar is patched, so the startup card and asar bridge do not apply.
const resolveDevSource = () => {
  const hint = option('--source', process.env.ECHOSTEAM_ROOT || null);
  if (!hint) throw new Error('dev mode needs an ECHO source checkout; pass --source <ECHOSTEAM_SOURCE> or set ECHOSTEAM_ROOT');
  const source = resolve(hint);
  const manifest = readJson(join(source, 'package.json'), null);
  const dependencies = { ...(manifest?.dependencies || {}), ...(manifest?.devDependencies || {}) };
  if (!manifest?.scripts?.dev || !dependencies['electron-vite']) {
    throw new Error(`not an ECHO source checkout (package.json with a dev script and electron-vite expected): ${source}`);
  }
  if (!existsSync(join(source, 'node_modules', 'electron-vite'))) {
    throw new Error(`ECHO source dependencies are not installed; run npm ci in ${source}`);
  }
  return source;
};
// electron-vite restarts Electron whenever main or preload sources change, so
// the main bootstrap re-runs for every new inspector target instead of once.
let devInspectorTimer = null;
const watchDevMainInspector = () => {
  if (devInspectorTimer) return;
  let bootstrappedId = null;
  const tick = async () => {
    try {
      const target = await mainInspectorTarget();
      if (target && target.id !== bootstrappedId) {
        await bootstrapMainInspector(target);
        bootstrappedId = target.id;
      }
    } catch {}
    devInspectorTimer = echoProcess ? setTimeout(tick, 1500) : null;
  };
  devInspectorTimer = setTimeout(tick, 1500);
};
const launchEchoDev = () => {
  const source = resolveDevSource();
  if (echoProcess) return source;
  const devArgs = [
    'run', 'dev', '--',
    ...(hasFlag('--full') ? ['--full'] : []),
    '--remoteDebuggingPort', String(debugPort),
    '--inspect', String(inspectPort),
  ];
  // npm is a .cmd shim on Windows, which spawn only runs through a shell; every
  // argument above is a fixed literal or a number, so nothing needs quoting.
  const windows = process.platform === 'win32';
  echoProcess = spawn(windows ? 'npm.cmd' : 'npm', devArgs, {
    cwd: source,
    env: {
      ...process.env,
      ECHO_MOD_ROOT: gameRoot,
      ECHO_MOD_HOME: root,
      ECHO_GAME_ROOT: gameRoot,
      ECHO_MODS_HOME: modsRoot,
      ECHO_PLUGINS_HOME: pluginsRoot,
      ECHO_LOGS_HOME: logsRoot,
    },
    shell: windows,
    stdio: 'inherit',
  });
  echoProcess.once('error', (error) => log('ERROR', 'ECHO dev launch failed', error instanceof Error ? error.message : String(error)));
  echoProcess.once('exit', (code) => {
    echoProcess = null;
    log('INFO', `ECHO dev exited${code === null ? '' : ` (${code})`}`);
    if (devMode) process.exit(code || 0);
  });
  log('INFO', `launched ECHO dev in ${source} cdp=${debugPort} inspect=${inspectPort}`);
  watchDevMainInspector();
  startWatch();
  return source;
};

const jsonResponse = (response, status, value) => {
  const text = JSON.stringify(value);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'content-type, x-shinawase-token',
    'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
  });
  response.end(text);
};
const readRequest = async (request) => {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 64 * 1024 * 1024) throw new Error('request_too_large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
};

// Read only the last chunk of the log instead of the whole file: log files
// grow without bound and the web console polls the tail every 1.5s.
const readLogTail = (file, tail = 80) => {
  try {
    const stats = statSync(file, { throwIfNoEntry: false });
    if (!stats?.size) return '';
    const maxBytes = 256 * 1024;
    const start = Math.max(0, stats.size - maxBytes);
    const buffer = Buffer.alloc(stats.size - start);
    const descriptor = openSync(file, 'r');
    try { readSync(descriptor, buffer, 0, buffer.length, start); } finally { closeSync(descriptor); }
    let text = buffer.toString('utf8');
    if (start > 0) text = text.slice(text.indexOf('\n') + 1);
    return text.split(/\r?\n/).filter(Boolean).slice(-Math.max(1, tail)).join('\n');
  } catch { return ''; }
};
const runConsoleCommand = async (line) => {
  const parts = String(line || '').trim().split(/\s+/);
  const cmd = String(parts.shift() || '').toLowerCase();
  if (!cmd || cmd === 'help') {
    return [
      'help                 show this list',
      'status               loader ports and packages',
      'inject               reinject enabled mods',
      'debug [on|off]       toggle debug logging',
      'log [n]              tail loader.log',
      'error [n]            tail errors.log',
      'packages             installed packages',
      'clear                clear this console',
    ].join('\n');
  }
  if (cmd === 'status') {
    let echo = null;
    try { echo = describeEchoInstall(findEcho()); } catch {}
    return JSON.stringify({
      loaderVersion, port, debugPort, inspectPort, debugMode, locale: locale || 'zh',
      echo: echo && { product: echo.product, version: echo.version, electron: echo.electronVersion, path: echo.path, edition: echo.edition },
      packages: modSummaries().map((item) => (item.enabled ? '* ' : '  ') + (item.name || item.id)),
    }, null, 2);
  }
  if (cmd === 'inject' || cmd === 'reinject') return 'injected targets=' + (await requestInjection('console'));
  if (cmd === 'debug') {
    const enabled = parts[0] ? !['off', '0', 'false'].includes(String(parts[0]).toLowerCase()) : !debugMode;
    setDebugMode(enabled);
    return 'debug ' + (debugMode ? 'on' : 'off');
  }
  if (cmd === 'log') return readLogTail(logFilePath, Number(parts[0]) || 80) || '(empty)';
  if (cmd === 'error' || cmd === 'errors') return readLogTail(errorLogPath, Number(parts[0]) || 80) || '(empty)';
  if (cmd === 'packages') {
    return modSummaries().map((item) => (item.enabled ? 'on ' : 'off') + '  ' + (item.name || item.id) + '  ' + (item.version || '')).join('\n') || '(none)';
  }
  if (cmd === 'locale') return String(locale || 'zh');
  if (cmd === 'market') {
    const list = await listMarket({ force: true });
    if (!list.ok) return 'market error: ' + (list.error || 'offline');
    return list.mods.map((item) => `${item.status.padEnd(10)}  ${item.name}  ${item.version}${item.installedVersion && item.installedVersion !== item.version ? '  local ' + item.installedVersion : ''}`).join('\n') || '(empty)';
  }
  return 'unknown command: ' + cmd;
};

const compareModVersions = (left, right) => {
  const parts = (value) => String(value || '0').split(/[^\d]+/u).map((part) => Number(part) || 0);
  const a = parts(left);
  const b = parts(right);
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    if ((a[i] || 0) > (b[i] || 0)) return 1;
    if ((a[i] || 0) < (b[i] || 0)) return -1;
  }
  return 0;
};
const marketFetchBuffer = async (url, timeoutMs = 120000) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { 'user-agent': `ShinawaseLoader/${loaderVersion}`, accept: '*/*' },
    });
    if (!response.ok) throw new Error(`market_http_${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > maxPackageBytes) throw new Error('echomod_too_large');
    return bytes;
  } finally { clearTimeout(timer); }
};
const resolveMarketAssetUrl = (value, catalogUrl = marketCatalogUrl) => {
  const catalog = new URL(catalogUrl);
  const target = new URL(String(value || ''), catalog);
  if (!/^https?:$/u.test(target.protocol)) throw new Error('market_url_not_allowed');
  if (target.username || target.password) throw new Error('market_url_not_allowed');
  if (target.origin !== catalog.origin) throw new Error('market_url_not_allowed');
  const rootPath = catalog.pathname.replace(/\/[^/]*$/u, '/');
  if (!target.pathname.startsWith(rootPath)) throw new Error('market_url_not_allowed');
  return target;
};
let marketCatalogCache = { at: 0, url: '', catalog: null };
const MARKET_CATALOG_TTL_MS = 30 * 1000;
const readMarketCatalog = async (options = {}) => {
  const force = options.force === true;
  const now = Date.now();
  if (!force && marketCatalogCache.catalog && marketCatalogCache.url === marketCatalogUrl && now - marketCatalogCache.at < MARKET_CATALOG_TTL_MS) {
    return marketCatalogCache.catalog;
  }
  const bytes = await marketFetchBuffer(marketCatalogUrl, 15000);
  const catalog = JSON.parse(bytes.toString('utf8'));
  if (!catalog || typeof catalog !== 'object' || !Array.isArray(catalog.mods)) throw new Error('market_catalog_invalid');
  marketCatalogCache = { at: now, url: marketCatalogUrl, catalog };
  return catalog;
};
const normalizeMarketListing = (raw) => {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || '').trim();
  if (!safeId(id)) return null;
  const file = String(raw.file || raw.url || '').trim();
  if (!file) return null;
  const sha = String(raw.sha256 || raw.sha || '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/u.test(sha)) return null;
  const size = Number(raw.size) || 0;
  if (size <= 0 || size > maxPackageBytes) return null;
  const iconDataUrl = typeof raw.iconDataUrl === 'string' && raw.iconDataUrl.startsWith('data:') ? raw.iconDataUrl : null;
  let iconUrl = null;
  if (raw.icon) {
    try { iconUrl = resolveMarketAssetUrl(raw.icon).href; } catch { iconUrl = null; }
  }
  return {
    id,
    name: String(raw.name || id),
    nameZh: raw.nameZh ? String(raw.nameZh) : null,
    version: String(raw.version || '1.0.0'),
    description: String(raw.description || ''),
    descriptionZh: raw.descriptionZh ? String(raw.descriptionZh) : null,
    author: String(raw.author || ''),
    authorId: raw.authorId ? String(raw.authorId) : '',
    channel: raw.channel === 'official' ? 'official' : 'community',
    featured: raw.featured === true,
    unlisted: raw.unlisted === true,
    canManage: raw.canManage === true,
    tags: Array.isArray(raw.tags) ? raw.tags.map((tag) => String(tag)).filter(Boolean).slice(0, 8) : [],
    minEchoVersion: raw.minEchoVersion ? String(raw.minEchoVersion) : null,
    homepage: raw.homepage ? String(raw.homepage) : null,
    file,
    icon: raw.icon ? String(raw.icon) : null,
    iconUrl,
    iconDataUrl,
    sha256: sha,
    size,
    downloads: Number(raw.downloads) || 0,
    views: Number(raw.views) || 0,
    installs: Number(raw.installs) || 0,
    intro: raw.intro ? String(raw.intro) : '',
    introZh: raw.introZh ? String(raw.introZh) : '',
    hasReadme: raw.hasReadme === true,
    uploadedAt: raw.uploadedAt ? String(raw.uploadedAt) : null,
  };
};
const marketRecommendScore = (item, installedIds, installedTags) => {
  if (installedIds.has(item.id) && item.updateAvailable !== true) return 0;
  let score = 0;
  if (item.featured) score += 48;
  if (item.channel === 'official') score += 18;
  if (item.updateAvailable) score += 36;
  for (const tag of item.tags || []) if (installedTags.has(tag)) score += 14;
  const downloads = Number(item.downloads) || 0;
  if (downloads > 0) score += Math.min(24, Math.sqrt(downloads) * 2.2);
  const uploaded = Date.parse(item.uploadedAt || '') || 0;
  if (uploaded && Date.now() - uploaded < 14 * 86400000) score += 8;
  return score;
};
const decorateMarketListing = (listing, state = readState()) => {
  const record = findPackage(listing.id);
  const installedVersion = record ? String(record.manifest?.version || '1.0.0') : null;
  const enabled = state.mods[listing.id]?.enabled === true;
  const updateAvailable = Boolean(installedVersion && compareModVersions(listing.version, installedVersion) > 0);
  const status = record && updateAvailable ? 'update' : record ? 'installed' : 'available';
  return { ...listing, installed: Boolean(record), installedVersion, enabled, updateAvailable, status };
};
const listMarket = async (options = {}) => {
  try {
    let catalog;
    if (marketAuth?.token) {
      catalog = await marketApiCall('catalog');
      if (!catalog || typeof catalog !== 'object' || !Array.isArray(catalog.mods)) throw new Error('market_catalog_invalid');
    } else {
      catalog = await readMarketCatalog(options);
    }
    const seen = new Set();
    const state = readState();
    const mods = catalog.mods.map(normalizeMarketListing).filter(Boolean).filter((item) => {
      if (!item.id || seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    }).map((item) => decorateMarketListing(item, state));
    const installedIds = new Set(mods.filter((item) => item.installed).map((item) => item.id));
    const installedTags = new Set(mods.filter((item) => item.installed).flatMap((item) => item.tags || []));
    const recommended = mods
      .filter((item) => !item.unlisted)
      .map((item) => ({ item, score: marketRecommendScore(item, installedIds, installedTags) }))
      .filter((row) => row.score > 0)
      .sort((left, right) => right.score - left.score)
      .map((row) => row.item);
    const tags = [...new Set(mods.flatMap((item) => item.tags || []))];
    return {
      ok: true,
      catalogUrl: marketCatalogUrl,
      name: catalog.name || 'Mod Market',
      updatedAt: catalog.updatedAt || null,
      mods,
      recommended,
      tags,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log('WARN', `market catalog failed: ${message}`);
    return { ok: false, catalogUrl: marketCatalogUrl, error: message, mods: [] };
  }
};
const installMarketMod = async (id, options = {}) => {
  if (!safeId(id)) throw new Error('invalid_mod_id');
  const list = await listMarket({ force: options.refresh === true });
  const listing = (list.mods || []).find((item) => item && item.id === id);
  if (!listing) throw new Error('market_mod_not_found');
  const fileUrl = resolveMarketAssetUrl(listing.file);
  const bytes = await marketFetchBuffer(fileUrl.href, 120000);
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== listing.sha256) throw new Error('market_checksum_mismatch');
  const temp = join(logsRoot, `market-${listing.id}-${Date.now()}.echomod`);
  mkdirSync(logsRoot, { recursive: true });
  writeFileSync(temp, bytes);
  try {
    const existed = Boolean(findPackage(listing.id));
    const previousEnabled = readState().mods[listing.id]?.enabled === true;
    const manifest = importPackage(temp);
    if (manifest.id !== listing.id) {
      removeMod(manifest.id);
      throw new Error('market_id_mismatch');
    }
    const enable = options.enable === false ? false : (existed ? previousEnabled : true);
    if (enable) {
      setEnabled(listing.id, true);
      void requestInjection('market-install').catch((error) => log('WARN', `reinject after market install failed: ${error.message}`));
    }
    log('INFO', `market ${existed ? 'updated' : 'installed'} ${listing.id} v${manifest.version || listing.version}`);
    void marketApiCall('event', { method: 'POST', body: { type: 'install', id: listing.id } }).catch((error) => log('DEBUG', `market event skipped: ${error.message}`));
    return { ok: true, updated: existed, enabled: enable, manifest };
  } finally {
    rmSync(temp, { force: true });
  }
};
const marketApiCall = async (path, options = {}) => {
  const target = resolveMarketAssetUrl(new URL(String(path || '').replace(/^\//u, ''), new URL('api/', marketCatalogUrl)).href);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs || 120000);
  try {
    const headers = { 'user-agent': `ShinawaseLoader/${loaderVersion}`, accept: 'application/json', 'content-type': 'application/json' };
    if (marketAuth?.token) headers.authorization = 'Token ' + String(marketAuth.token);
    const response = await fetch(target.href, {
      method: options.method || 'GET',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: controller.signal,
    });
    const text = await response.text();
    let value = {};
    try { value = JSON.parse(text); } catch { value = { error: text.slice(0, 240) }; }
    if (!response.ok || value?.ok === false) throw new Error(value?.error || `market_http_${response.status}`);
    return value;
  } finally { clearTimeout(timer); }
};
const uploadMarketMod = async (bytes, name) => {
  const data = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  if (!data.length) throw new Error('empty_package');
  if (data.length > 32 * 1024 * 1024) throw new Error('echomod_too_large');
  const result = await marketApiCall('upload', { method: 'POST', body: { data: data.toString('base64'), name: String(name || 'mod.echomod') } });
  marketCatalogCache = { at: 0, url: '', catalog: null };
  log('INFO', `market uploaded ${result.mod?.id || name} v${result.mod?.version || ''}`);
  return result;
};

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url || '/', `http://127.0.0.1:${port}`);
    const hostHeader = String(request.headers.host || '').toLowerCase();
    if (![`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`].includes(hostHeader)) {
      return jsonResponse(response, 403, { error: 'host_not_allowed' });
    }
    if (request.method === 'OPTIONS') return jsonResponse(response, 204, {});
    if (request.headers.origin !== undefined && !hasApiToken(request)) {
      return jsonResponse(response, 403, { error: 'api_token_required' });
    }
    if (url.pathname.startsWith('/api/') && url.pathname !== '/api/status' && !hasApiToken(request)) {
      let nativeTarget = Boolean(zankyoSession);
      if (!nativeTarget) {
        try { nativeTarget = detectEchoRuntime(findEcho()).runtime === 'gpui'; } catch {}
      }
      if (nativeTarget) return jsonResponse(response, 403, { error: 'api_token_required' });
    }
    if (url.pathname.startsWith('/api/zankyo')) {
      if (!hasApiToken(request)) return jsonResponse(response, 403, { error: 'api_token_required' });
      if (!zankyoSession) return jsonResponse(response, 409, { error: 'gpui_session_unavailable' });
      if (request.method === 'GET' && url.pathname === '/api/zankyo/status') {
        return jsonResponse(response, 200, { ...(await sdkStatus()), packages: zankyoMods.status });
      }
      // No generic/native RPC proxy: privileged commands stay in the owning
      // Loader process and enabled package contexts.
      return jsonResponse(response, 404, { error: 'not_found' });
    }
    if (request.method === 'GET' && url.pathname === '/') {
      return jsonResponse(response, 200, { ok: true, service: 'ShinawaseLoader', version: loaderVersion });
    }
    if (request.method === 'GET' && url.pathname === '/api/status') {
      const togetherRelay = isTogetherEnabled() && togetherRelayServer
        ? { port: togetherRelayPort, url: `http://127.0.0.1:${togetherRelayPort}` }
        : null;
      let selectedEchoInstall = null;
      try { selectedEchoInstall = describeEchoInstall(findEcho()); } catch {}
      const echoes = discoverEchoes(echoExe || null);
      return jsonResponse(response, 200, {
        ok: true, loaderVersion, root, gameRoot, port, debugPort,
        loadMode, runtime: zankyoSession ? 'gpui' : 'electron',
        zankyo: zankyoSession ? { connected: zankyoSession.connected, experimental: true } : null,
        autoStart, autoStartMode, safeMode, debugMode, injectIntervalMs, startupDelayMs, logLevel: configuredLogLevel,
        nativeHost: nativeHostEnabled, nativePort, nativeMemoryApi, inspectPort, locale: locale || 'zh',
        debugMode, stats: loaderStats,
        dropRoot, pluginDropRoot: pluginsRoot,
        folders: { logs: logsRoot, mods: modsRoot, plugins: pluginsRoot, echoUserData: echoUserDataPath() },
        echoTarget: {
          product: selectedEchoInstall?.product || null,
          version: selectedEchoInstall?.version || null,
          electron: selectedEchoInstall?.electronVersion || null,
          alignedProduct: alignedEchoProduct,
          alignedVersion: alignedEchoVersion,
          alignedElectron: alignedElectronVersion,
          steamAppId: echoSteamAppId,
          userData: echoUserDataPath(),
          userDataOverride: Boolean(String(process.env.ECHO_USER_DATA_PATH_OVERRIDE || '').trim()),
          selected: selectedEchoInstall?.path || null,
          edition: selectedEchoInstall?.edition || null,
          source: selectedEchoInstall?.source || null,
          runtime: describeRuntimeSync(),
        },
        ...(togetherRelay ? { togetherRelay } : {}),
        echo: echoes,
        echoInstalls: echoes.map(describeEchoInstall),
        marketUrl: marketCatalogUrl,
        autoUpdate: autoUpdateEnabled(),
      });
    }
    if (request.method === 'GET' && url.pathname === '/api/echoes') return jsonResponse(response, 200, { echoes: discoverEchoes() });
    if (request.method === 'GET' && url.pathname === '/api/sdk') return jsonResponse(response, 200, { version: 1, mode: 'external-cdp', player: { version: 1, mode: 'external-cdp' }, extend: { version: 1, mode: 'external-cdp' }, native: { version: 1, mode: 'in-process-asar-bridge', enabled: nativeHostEnabled, memoryApi: nativeMemoryApi, memory: nativeMemoryApi, scan: true }, main: { version: 1, mode: 'in-process-asar-bridge' }, ...await sdkStatus() });
    if (request.method === 'GET' && url.pathname === '/api/native/status') {
      try { return jsonResponse(response, 200, await callNativeHost({ method: 'status' })); }
      catch (error) { return jsonResponse(response, 200, { ok: false, enabled: nativeHostEnabled, error: error instanceof Error ? error.message : String(error), hint: 'Enable app-asar-bridge so the in-process native host can start inside ECHO.' }); }
    }
    if (request.method === 'POST' && url.pathname === '/api/native/call') return jsonResponse(response, 200, await callNativeHost(await readRequest(request)));
    if (request.method === 'POST' && url.pathname === '/api/native/reload') return jsonResponse(response, 200, await notifyNativeHost('api') || { ok: false, error: 'native_host_unavailable' });
    if (request.method === 'GET' && url.pathname === '/api/player') return jsonResponse(response, 200, await playbackControl({ action: 'status' }));
    if (request.method === 'POST' && url.pathname === '/api/player') return jsonResponse(response, 200, await playbackControl(await readRequest(request)));
    if (request.method === 'GET' && url.pathname === '/api/logs') {
      const kind = url.searchParams.get('kind') === 'error' ? errorLogPath : logFilePath;
      const tail = Math.min(400, Math.max(20, Number(url.searchParams.get('tail') || 80)));
      return jsonResponse(response, 200, { folder: logsRoot, logFile: logFilePath, errorFile: errorLogPath, file: kind, text: readLogTail(kind, tail) });
    }
    if (request.method === 'POST' && url.pathname === '/api/logs') {
      // Clear the selected log file (default: loader.log). The loader appends via
      // appendFileSync, so truncating is safe and the next log keeps writing.
      const kind = url.searchParams.get('kind') === 'error' ? errorLogPath : logFilePath;
      try { writeFileSync(kind, ''); } catch (error) { return jsonResponse(response, 500, { ok: false, error: String(error.message || error) }); }
      return jsonResponse(response, 200, { ok: true, file: kind });
    }
    if (request.method === 'POST' && url.pathname === '/api/console') {
      const body = await readRequest(request);
      return jsonResponse(response, 200, { ok: true, output: await runConsoleCommand(body.command) });
    }
    if (request.method === 'POST' && url.pathname === '/api/locale') {
      const body = await readRequest(request);
      locale = persistLocale(body.locale);
      return jsonResponse(response, 200, { ok: true, locale });
    }
    if (request.method === 'GET' && url.pathname === '/api/disclaimer') {
      return jsonResponse(response, 200, {
        ok: true,
        accepted: isDisclaimerAccepted(),
        phrase: DISCLAIMER_CONSENT_PHRASE,
      });
    }
    if (request.method === 'POST' && url.pathname === '/api/disclaimer') {
      const body = await readRequest(request).catch(() => ({}));
      const consent = String(body?.consent ?? body?.phrase ?? '').trim();
      if (consent !== DISCLAIMER_CONSENT_PHRASE) {
        return jsonResponse(response, 400, { ok: false, error: 'disclaimer_consent_mismatch', phrase: DISCLAIMER_CONSENT_PHRASE });
      }
      persistDisclaimerAccepted();
      uiExpressionCache = null;
      return jsonResponse(response, 200, { ok: true, accepted: true, phrase: DISCLAIMER_CONSENT_PHRASE });
    }
    if (request.method === 'GET' && url.pathname === '/api/ui-settings') {
      return jsonResponse(response, 200, { ok: true, ui: uiSettings, defaults: defaultUiSettings });
    }
    if (request.method === 'PUT' && url.pathname === '/api/ui-settings') {
      const body = await readRequest(request);
      const patch = body.ui && typeof body.ui === 'object' ? body.ui : body;
      return jsonResponse(response, 200, { ok: true, ui: persistUiSettings(patch) });
    }
    if (request.method === 'GET' && url.pathname === '/api/settings/export') {
      return jsonResponse(response, 200, { ok: true, ...exportLoaderSettings() });
    }
    if (request.method === 'POST' && url.pathname === '/api/settings/auto-update') {
      const body = await readRequest(request);
      const enabled = persistAutoUpdate(body.enabled !== false);
      log('INFO', `auto-update ${enabled ? 'on' : 'off'}`);
      return jsonResponse(response, 200, { ok: true, autoUpdate: enabled });
    }
    if (request.method === 'POST' && url.pathname === '/api/settings/import') {
      return jsonResponse(response, 200, importLoaderSettings(await readRequest(request)));
    }
    if (request.method === 'POST' && url.pathname === '/api/debug') {
      const body = await readRequest(request);
      const enabled = setDebugMode(body.enabled === true);
      return jsonResponse(response, 200, { ok: true, debugMode: enabled });
    }
    if (request.method === 'POST' && url.pathname === '/api/perf') {
      const report = {
        generatedAt: new Date().toISOString(),
        loaderVersion,
        locale: locale || 'zh',
        uptimeMs: Date.now() - loaderStats.startedAt,
        injects: loaderStats.injects,
        lastInjectAt: loaderStats.lastInjectAt,
        memory: process.memoryUsage(),
        port, debugPort, inspectPort, nativePort,
        packages: modSummaries().map((item) => ({ id: item.id, enabled: item.enabled, version: item.version })),
      };
      const file = join(logsRoot, `perf-${Date.now()}.json`);
      writeJson(file, report);
      return jsonResponse(response, 200, { ok: true, file, report });
    }
    if (request.method === 'GET' && url.pathname === '/api/runtime') {
      return jsonResponse(response, 200, describeRuntimeSync());
    }
    if (request.method === 'POST' && url.pathname === '/api/runtime/sync') {
      const body = await readRequest(request).catch(() => ({}));
      return jsonResponse(response, 200, syncIsolatedRuntime({ force: body?.force === true }));
    }
    if (request.method === 'GET' && url.pathname === '/api/update') {
      try {
        return jsonResponse(response, 200, await checkSelfUpdate());
      } catch (error) {
        return jsonResponse(response, 200, { ok: false, local: loaderVersion, error: error instanceof Error ? error.message : String(error) });
      }
    }
    if (request.method === 'POST' && url.pathname === '/api/update') {
      try {
        const result = await applySelfUpdate({ force: true, auto: false });
        if (result.ok && result.applied?.some((item) => item.kind === 'package')) {
          void requestInjection('self-update').catch((error) => log('WARN', `reinject after self-update failed: ${error.message}`));
        }
        return jsonResponse(response, 200, result);
      } catch (error) {
        return jsonResponse(response, 200, { ok: false, local: loaderVersion, error: error instanceof Error ? error.message : String(error) });
      }
    }
    if (request.method === 'POST' && url.pathname === '/api/log') {
      const body = await readRequest(request);
      const id = safeId(body.id) ? body.id : 'unknown-mod';
      // Injected Mods batch lines as { id, entries: [{ level, message }] };
      // the single { id, level, message } shape stays accepted.
      const entries = Array.isArray(body.entries) ? body.entries.slice(0, 256) : [body];
      for (const entry of entries) {
        const level = ['debug', 'info', 'log', 'warn', 'error'].includes(entry?.level) ? String(entry.level).toUpperCase() : 'INFO';
        const message = String(entry?.message || '').slice(0, 8192);
        log(`MOD:${level}`, `${id} ${message}`);
      }
      return jsonResponse(response, 204, {});
    }
    if (request.method === 'GET' && url.pathname === '/api/mods') {
      const packages = modSummaries();
      return jsonResponse(response, 200, { mods: packages, plugins: packages.filter((item) => item.kind === 'plugin'), root, modsRoot, pluginsRoot });
    }
    if (request.method === 'GET' && url.pathname === '/api/market') {
      return jsonResponse(response, 200, await listMarket({ force: url.searchParams.get('force') === '1' }));
    }
    if (request.method === 'POST' && url.pathname === '/api/market/install') {
      const body = await readRequest(request);
      return jsonResponse(response, 200, await installMarketMod(String(body.id || ''), { enable: body.enable, refresh: true }));
    }
    if (request.method === 'POST' && url.pathname === '/api/market/upload') {
      const body = await readRequest(request);
      return jsonResponse(response, 200, await uploadMarketMod(Buffer.from(String(body.data || ''), 'base64'), body.name));
    }
    if (request.method === 'POST' && url.pathname === '/api/market/login') {
      const body = await readRequest(request);
      const result = await marketApiCall('login', { method: 'POST', body: { identification: body.identification || body.username, password: body.password } });
      persistMarketAuth({ token: result.token, user: result.user });
      return jsonResponse(response, 200, { ok: true, user: result.user });
    }
    if (request.method === 'POST' && url.pathname === '/api/market/logout') {
      persistMarketAuth(null);
      return jsonResponse(response, 200, { ok: true });
    }
    if (request.method === 'GET' && url.pathname === '/api/market/me') {
      if (!marketAuth?.token) return jsonResponse(response, 200, { ok: true, user: null });
      try {
        const result = await marketApiCall('me');
        if (result.user) persistMarketAuth({ ...marketAuth, user: result.user });
        return jsonResponse(response, 200, { ok: true, user: result.user || null });
      } catch {
        persistMarketAuth(null);
        return jsonResponse(response, 200, { ok: true, user: null });
      }
    }
    if (request.method === 'POST' && url.pathname === '/api/market/unlist') {
      const body = await readRequest(request);
      marketCatalogCache = { at: 0, url: '', catalog: null };
      return jsonResponse(response, 200, await marketApiCall(body.unlisted === false ? 'relist' : 'unlist', { method: 'POST', body: { id: body.id } }));
    }
    if (request.method === 'POST' && url.pathname === '/api/market/delete') {
      const body = await readRequest(request);
      marketCatalogCache = { at: 0, url: '', catalog: null };
      return jsonResponse(response, 200, await marketApiCall('delete', { method: 'POST', body: { id: body.id } }));
    }
    const marketModMatch = url.pathname.match(/^\/api\/market\/mod\/([^/]+)$/u);
    if (marketModMatch && request.method === 'GET') {
      const id = decodeURIComponent(marketModMatch[1]);
      return jsonResponse(response, 200, await marketApiCall('mod/' + encodeURIComponent(id)));
    }
    if (request.method === 'POST' && url.pathname === '/api/market/page') {
      const body = await readRequest(request);
      marketCatalogCache = { at: 0, url: '', catalog: null };
      return jsonResponse(response, 200, await marketApiCall('page', { method: 'POST', body }));
    }
    if (request.method === 'POST' && url.pathname === '/api/market/event') {
      const body = await readRequest(request);
      return jsonResponse(response, 200, await marketApiCall('event', { method: 'POST', body: { type: body.type || 'view', id: body.id } }));
    }
    if (request.method === 'GET' && url.pathname === '/api/market/search') {
      const list = await listMarket();
      const query = String(url.searchParams.get('q') || '');
      const tag = String(url.searchParams.get('tag') || '');
      const mods = (list.mods || []).filter((item) => {
        const hay = [item.name, item.nameZh, item.id, item.description, item.descriptionZh, item.author, ...(item.tags || [])].join(' ').toLowerCase();
        if (query && !hay.toLowerCase().includes(query.toLowerCase())) return false;
        if (tag && !(item.tags || []).includes(tag)) return false;
        return true;
      });
      return jsonResponse(response, 200, { ok: list.ok, query, tag, mods });
    }
    const fileMatch = url.pathname.match(/^\/api\/mod\/([^/]+)\/file\/(.+)$/u);
    if (fileMatch && request.method === 'GET') {
      const id = decodeURIComponent(fileMatch[1]);
      const fileName = decodeURIComponent(fileMatch[2]);
      const file = modFile(id, fileName);
      response.writeHead(200, {
        'content-type': file.contentType,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'access-control-allow-origin': '*',
      });
      return response.end(readFileSync(file.target));
    }
    if (request.method === 'POST' && url.pathname === '/api/import') {
      const body = await readRequest(request);
      const temp = join(root, `.import-${randomUUID()}.echomod`);
      writeFileSync(temp, Buffer.from(String(body.data || ''), 'base64'));
      try {
        const manifest = importPackage(temp);
        return jsonResponse(response, 200, { manifest });
      } finally { rmSync(temp, { force: true }); }
    }
    const configMatch = url.pathname.match(/^\/api\/mod\/([^/]+)\/config$/u);
    if (configMatch && request.method === 'GET') {
      const id = decodeURIComponent(configMatch[1]);
      const manifest = readManifest(id);
      return jsonResponse(response, 200, { id, config: readModConfig(id), schema: readModConfigSchema(id, manifest), manifest });
    }
    if (configMatch && request.method === 'PUT') {
      const id = decodeURIComponent(configMatch[1]);
      const body = await readRequest(request);
      writeModConfig(id, body.config);
      void requestInjection('config').catch((error) => log('WARN', 'config injection failed', error));
      return jsonResponse(response, 200, { ok: true, config: readModConfig(id) });
    }
    const match = url.pathname.match(/^\/api\/mod\/([^/]+)\/(enable|disable)$/u);
    if (request.method === 'POST' && match) {
      const id = decodeURIComponent(match[1]);
      setEnabled(id, match[2] === 'enable');
      if (match[2] === 'enable') void requestInjection('enable').catch((error) => log('WARN', 'enable injection failed', error));
      else void removeInjected(id);
      return jsonResponse(response, 200, { ok: true });
    }
    const deleteMatch = url.pathname.match(/^\/api\/mod\/([^/]+)$/u);
    if (request.method === 'DELETE' && deleteMatch) {
      const id = decodeURIComponent(deleteMatch[1]);
      setEnabled(id, false);
      void removeInjected(id);
      removeMod(id);
      return jsonResponse(response, 200, { ok: true });
    }
    if (request.method === 'POST' && url.pathname === '/api/launch') {
      return jsonResponse(response, 200, { executable: await launchEcho() });
    }
    if (request.method === 'POST' && url.pathname === '/api/reinject') {
      return jsonResponse(response, 200, { targets: await requestInjection('api') });
    }
    if (request.method === 'POST' && url.pathname === '/api/proxy') {
      const body = await readRequest(request);
      const target = new URL(String(body.url));
      if (!/^https?:$/u.test(target.protocol)) throw new Error('proxy_url_not_allowed');
      const remote = await fetch(target, {
        method: body.method || 'GET',
        headers: body.headers || {},
        body: body.body === undefined ? undefined : (typeof body.body === 'string' ? body.body : JSON.stringify(body.body)),
      });
      const text = await remote.text();
      let value;
      try { value = JSON.parse(text); } catch { value = text; }
      return jsonResponse(response, remote.status, value);
    }
    if (request.method === 'POST' && url.pathname === '/api/upload') {
      const body = await readRequest(request);
      const filePath = resolve(String(body.filePath || ''));
      if (!existsSync(filePath) || !statSync(filePath).isFile()) throw new Error('upload_file_missing');
      const remote = await fetch(String(body.url), {
        method: 'PUT',
        headers: { 'content-type': body.contentType || 'application/octet-stream', ...(body.headers || {}) },
        body: createReadStream(filePath),
        duplex: 'half',
      });
      return jsonResponse(response, remote.status, { ok: remote.ok, status: remote.status, text: await remote.text() });
    }
    jsonResponse(response, 404, { error: 'not_found' });
  } catch (error) {
    jsonResponse(response, 400, { error: error instanceof Error ? error.message : String(error) });
  }
});

const printList = () => {
  const mods = modSummaries();
  console.log(`${c.white}${t('packages')}${c.reset}`);
  if (!mods.length) {
    console.log(`${c.gray}  ${t('noneInstalled')}${c.reset}`);
    return;
  }
  for (const item of mods) {
    const mark = item.enabled ? `${c.green}${t('on')} ${c.reset}` : `${c.gray}${t('off')}${c.reset}`;
    console.log(`  ${mark}  ${item.name}  ${c.gray}${item.id}  ${item.version}${c.reset}`);
  }
};

const UPDATE_SKIP = new Set(['node.exe', 'node_modules', 'logs', 'backups', 'modded-runtime', 'loader-state.json', 'loader.config.json', 'loader-debug.log', '.git', '.processed', '.update-staging', '.update-backup', '.api-token']);
const updateUsesOfficialSource = () => readJson(selectionPath, {}).nodeMirror === 'official';
// Source order: the maintainer's signed mirror first (see update-net.mjs), then
// the GitHub mirror, then GitHub itself. Users who picked "official" skip the proxy.
const githubUpdateSources = () => updateUsesOfficialSource()
  ? [{ id: 'github', raw: `https://raw.githubusercontent.com/${UPDATE_REPO}/main`, archive: `https://codeload.github.com/${UPDATE_REPO}/zip/refs/heads/main` }]
  : [
    { id: 'ghproxy', raw: `https://ghproxy.net/https://raw.githubusercontent.com/${UPDATE_REPO}/main`, archive: `https://ghproxy.net/https://github.com/${UPDATE_REPO}/archive/refs/heads/main.zip` },
    { id: 'github', raw: `https://raw.githubusercontent.com/${UPDATE_REPO}/main`, archive: `https://codeload.github.com/${UPDATE_REPO}/zip/refs/heads/main` },
  ];
const updateMirrorBases = () => {
  const fromEnv = process.env.SHINAWASE_UPDATE_MIRRORS;
  if (fromEnv !== undefined) return normalizeMirrorBases(fromEnv.split(','));
  if (updateUsesOfficialSource()) return []; // "Official sources (direct)" was chosen in setup
  const configured = readJson(loaderConfigPath, loaderConfig).updateMirrors;
  return normalizeMirrorBases(Array.isArray(configured) ? configured : DEFAULT_UPDATE_MIRRORS);
};
const updateStampPath = join(logsRoot, 'last-self-update.json');
const updateLockPath = join(logsRoot, 'update.lock');
const updateCacheDir = join(logsRoot, 'update-cache');
// Launch-time (auto) runs have a hard 45s budget so a bad network can never hold
// ECHO's startup hostage; downloads keep their .part files and resume next time.
// Manual runs (the Update button) are patient but still stall-detected.
const makeUpdateContext = (auto) => {
  const limits = auto
    ? { headersMs: 6000, stallMs: 12000, minBps: 200 * 1024, totalMs: 45000 }
    : { headersMs: 15000, stallMs: 20000, minBps: 40 * 1024, totalMs: 20 * 60 * 1000 };
  return { ...limits, deadline: createDeadline(limits.totalMs), health: createSourceHealth() };
};
const netOptions = (ctx, extra = {}) => ({ headersMs: ctx.headersMs, stallMs: ctx.stallMs, minBps: ctx.minBps, deadline: ctx.deadline, health: ctx.health, onAttempt: (candidate, code) => log('INFO', code ? `update source ${candidate.id} failed: ${code}` : `update source ${candidate.id} ok`), ...extra });
const compareVersions = (left, right) => {
  const parts = (value) => String(value || '0').split(/[^\d]+/u).map((part) => Number(part) || 0);
  const a = parts(left);
  const b = parts(right);
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    if ((a[i] || 0) > (b[i] || 0)) return 1;
    if ((a[i] || 0) < (b[i] || 0)) return -1;
  }
  return 0;
};
const localPackageVersion = (id) => readJson(join(modsRoot, 'installed', id, 'echo.mod.json'), {}).version || null;
const checkUpdateMirror = async (ctx) => {
  for (const base of updateMirrorBases()) {
    const id = `mirror:${base}`;
    if (ctx.health.isDown(id)) continue;
    try {
      const manifestBytes = await fetchBuffer(`${base}/mirror-manifest.json`, { headersMs: ctx.headersMs, stallMs: ctx.stallMs, deadline: ctx.deadline, maxBytes: 256 * 1024 });
      const signature = (await fetchBuffer(`${base}/mirror-manifest.sig`, { headersMs: ctx.headersMs, stallMs: ctx.stallMs, deadline: ctx.deadline, maxBytes: 4096 })).toString('utf8');
      return { base, id, manifest: parseMirrorManifest(manifestBytes, signature) };
    } catch (error) {
      const code = error?.code || (error instanceof Error ? error.message : String(error));
      log('INFO', `update mirror ${base} unavailable: ${code}`);
      if (code === 'update_deadline') throw error;
      if (isNetworkFailure(error)) ctx.health.down(id);
    }
  }
  return null;
};
const githubUpdateJson = async (ctx, rel) => {
  const { data } = await fetchSmallFromSources(githubUpdateSources().map((source) => ({ id: source.id, url: `${source.raw}/${rel}` })), netOptions(ctx));
  return JSON.parse(data.toString('utf8'));
};
const inspectUpdates = async (ctx) => {
  const mirror = await checkUpdateMirror(ctx);
  let remote;
  let packages;
  if (mirror) {
    remote = mirror.manifest.loader.version;
    packages = UPDATE_PACKAGES.map((item) => {
      const entry = mirror.manifest.packages.find((candidate) => candidate.id === item.id);
      const local = localPackageVersion(item.id);
      if (!entry) return { id: item.id, file: item.file, local, remote: null, updateAvailable: false };
      return { id: item.id, file: entry.file, sha256: entry.sha256, size: entry.size, local, remote: entry.version, updateAvailable: compareVersions(entry.version, local || '0') > 0 };
    });
  } else {
    const remoteLoader = await githubUpdateJson(ctx, 'ShinawaseLoader/loader-version.json');
    remote = String(remoteLoader?.version || '');
    packages = [];
    for (const item of UPDATE_PACKAGES) {
      try {
        const remoteManifest = await githubUpdateJson(ctx, item.manifest);
        const local = localPackageVersion(item.id);
        const remoteVersion = String(remoteManifest?.version || '');
        packages.push({ id: item.id, file: item.file, local, remote: remoteVersion, updateAvailable: compareVersions(remoteVersion, local || '0') > 0 });
      } catch (error) {
        if (error?.code === 'update_deadline') throw error;
        packages.push({ id: item.id, error: error instanceof Error ? error.message : String(error) });
      }
    }
  }
  const loaderUpdate = compareVersions(remote, loaderVersion) > 0;
  return {
    status: { ok: true, local: loaderVersion, remote, updateAvailable: loaderUpdate || packages.some((item) => item.updateAvailable), loaderUpdate, packages, via: mirror ? 'mirror' : 'github' },
    mirror,
  };
};
const checkSelfUpdate = async () => (await inspectUpdates(makeUpdateContext(false))).status;

// Files are staged first, then swapped in one by one with a backup, so a failure
// (or a kill) part-way rolls back to the previous files instead of leaving a mix.
const applyLoaderFiles = (files) => {
  const staging = join(root, '.update-staging');
  const backup = join(root, '.update-backup');
  rmSync(staging, { recursive: true, force: true });
  rmSync(backup, { recursive: true, force: true });
  const plan = [];
  try {
    for (const file of files) {
      const normalized = String(file.path || '').replaceAll('\\', '/');
      const marker = '/ShinawaseLoader/';
      const at = normalized.indexOf(marker);
      if (at < 0) continue;
      const relativePath = normalized.slice(at + marker.length);
      if (!relativePath || relativePath.endsWith('/')) continue;
      const top = relativePath.split('/')[0];
      if (UPDATE_SKIP.has(top.toLowerCase()) || UPDATE_SKIP.has(relativePath.toLowerCase())) continue;
      if (relativePath.split('/').includes('..')) continue;
      const target = join(root, relativePath);
      if (relative(root, target).startsWith('..')) continue;
      const staged = join(staging, relativePath);
      mkdirSync(dirname(staged), { recursive: true });
      writeFileSync(staged, file.data);
      plan.push({ relativePath, staged, target });
    }
    const swapped = [];
    try {
      for (const item of plan) {
        mkdirSync(dirname(item.target), { recursive: true });
        const hadOld = existsSync(item.target);
        if (hadOld) {
          const saved = join(backup, item.relativePath);
          mkdirSync(dirname(saved), { recursive: true });
          copyFileSync(item.target, saved);
        }
        try { renameSync(item.staged, item.target); } catch { copyFileSync(item.staged, item.target); }
        swapped.push({ ...item, hadOld });
      }
    } catch (error) {
      for (const item of swapped.reverse()) {
        try {
          if (item.hadOld) copyFileSync(join(backup, item.relativePath), item.target);
          else rmSync(item.target, { force: true });
        } catch { /* best effort */ }
      }
      throw error;
    }
    return plan.length;
  } finally {
    rmSync(staging, { recursive: true, force: true });
    rmSync(backup, { recursive: true, force: true });
  }
};

const applySelfUpdate = async (options = {}) => {
  const force = options.force === true;
  const auto = options.auto === true;
  const config = readJson(loaderConfigPath, loaderConfig);
  if (auto && config.autoUpdate === false) {
    log('INFO', 'self-update skipped: disabled');
    return { ok: true, skipped: 'disabled', local: loaderVersion };
  }
  const stamp = readJson(updateStampPath, {});
  if (auto && !force && Number(stamp.checkedAt) && Date.now() - Number(stamp.checkedAt) < 10 * 60 * 1000 && !stamp.failedAt) {
    log('INFO', 'self-update skipped: checked recently');
    return { ok: true, skipped: 'recent', local: loaderVersion, remote: stamp.remote || null };
  }
  if (auto && !force && Number(stamp.failedAt) && Date.now() - Number(stamp.failedAt) < 5 * 60 * 1000) {
    log('INFO', 'self-update skipped: failed recently');
    return { ok: true, skipped: 'recent-failure', local: loaderVersion, remote: stamp.remote || null };
  }
  const release = acquireLock(updateLockPath);
  if (!release) {
    log('INFO', 'self-update skipped: another update is running');
    return auto ? { ok: true, skipped: 'busy', local: loaderVersion } : { ok: false, local: loaderVersion, error: 'update_in_progress' };
  }
  const ctx = makeUpdateContext(auto);
  const fail = (message, extra = {}) => {
    log('WARN', `self-update failed: ${message}`);
    writeJson(updateStampPath, { ...stamp, failedAt: Date.now(), error: message });
    return { ok: false, local: loaderVersion, error: message, ...extra };
  };
  try {
    dropStaleCache(updateCacheDir);
    let inspected;
    try {
      inspected = await inspectUpdates(ctx);
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error));
    }
    const { status, mirror } = inspected;
    if (!status.updateAvailable) {
      writeJson(updateStampPath, { checkedAt: Date.now(), local: loaderVersion, remote: status.remote });
      log('INFO', `self-update idle local=${loaderVersion} remote=${status.remote} via=${status.via}`);
      return { ok: true, updated: false, ...status };
    }
    const applied = [];
    try {
      if (status.loaderUpdate) {
        const candidates = [];
        if (mirror) candidates.push({ id: mirror.id, url: `${mirror.base}/${mirror.manifest.loader.archive}`, sha256: mirror.manifest.loader.sha256, size: mirror.manifest.loader.size });
        for (const source of githubUpdateSources()) candidates.push({ id: source.id, url: source.archive });
        let files = null;
        const { source } = await fetchFirstValid(candidates, {
          ...netOptions(ctx),
          cacheDir: updateCacheDir,
          cacheName: 'loader',
          maxBytes: 256 * 1024 * 1024,
          validate: (data) => {
            const entries = readZip(data, { maxEntries: 20000, maxBytes: 256 * 1024 * 1024 });
            const versionFile = entries.find((file) => String(file.path || '').replaceAll('\\', '/').endsWith('/ShinawaseLoader/loader-version.json'));
            if (!versionFile || String(JSON.parse(versionFile.data.toString('utf8')).version || '') !== status.remote) throw new Error('update_archive_version_mismatch');
            files = entries;
          },
        });
        applyLoaderFiles(files);
        applied.push({ kind: 'loader', version: status.remote, source: source.id });
        log('INFO', `self-update loader ${loaderVersion} -> ${status.remote} via ${source.id}`);
      }
      for (const item of status.packages.filter((entry) => entry.updateAvailable && entry.file)) {
        const candidates = [];
        if (mirror && item.sha256) candidates.push({ id: mirror.id, url: `${mirror.base}/${item.file}`, sha256: item.sha256, size: item.size });
        for (const source of githubUpdateSources()) candidates.push({ id: source.id, url: `${source.raw}/${item.file}` });
        const { data: bytes, source } = await fetchFirstValid(candidates, { ...netOptions(ctx), cacheDir: updateCacheDir, cacheName: `pkg-${item.id}` });
        const temp = join(logsRoot, `update-${item.id}.echomod`);
        mkdirSync(logsRoot, { recursive: true });
        writeFileSync(temp, bytes);
        try {
          const manifest = importPackage(temp);
          applied.push({ kind: 'package', id: manifest.id, version: manifest.version || item.remote, source: source.id });
          log('INFO', `self-update package ${manifest.id} v${manifest.version || item.remote} via ${source.id}`);
        } finally {
          rmSync(temp, { force: true });
        }
      }
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error), { remote: status.remote, applied });
    }
    writeJson(updateStampPath, { checkedAt: Date.now(), local: loaderVersion, remote: status.remote, applied });
    return {
      ok: true,
      updated: applied.length > 0,
      local: loaderVersion,
      remote: status.remote,
      applied,
      restart: status.loaderUpdate,
    };
  } finally {
    release();
  }
};

const run = async () => {
  if (command === 'gpui') {
    const { runGpui } = await import('./gpui-host.mjs');
    return runGpui(args, readPackagePayload);
  }
  mkdirSync(installedRoot, { recursive: true });
  mkdirSync(installedPluginsRoot, { recursive: true });
  mkdirSync(dropRoot, { recursive: true });
  mkdirSync(processedRoot, { recursive: true });
  mkdirSync(pluginsRoot, { recursive: true });
  mkdirSync(processedPluginsRoot, { recursive: true });
  mkdirSync(logsRoot, { recursive: true });
  if (command === 'self-update') {
    const result = await applySelfUpdate({
      quiet: hasFlag('--quiet'),
      force: hasFlag('--force'),
      auto: hasFlag('--auto') || hasFlag('--quiet'),
    });
    if (!hasFlag('--quiet')) printLogo(result.remote || loaderVersion);
    // Undici leaves an idle keep-alive socket behind after the last update
    // request. Exiting from inside the write callback raced that socket's
    // teardown and tripped the libuv UV_HANDLE_CLOSING assertion on Windows, so
    // let the loop drain; the unref'd watchdog only force-exits when something
    // is still pending, so the launcher is never held open.
    process.exitCode = 0;
    process.stdout.write(`${JSON.stringify(result, null, hasFlag('--quiet') ? 0 : 2)}\n`, () => {
      const watchdog = setTimeout(() => process.exit(0), 5000);
      watchdog.unref();
    });
    return;
  }
  if (!locale) locale = await promptLocale();
  printLogo();
  if (command === 'init' || command === 'install-loader') {
    reconcileStateWithDisk();
    writeJson(statePath, readState());
    console.log(`${c.gray}${t('initialized')}${c.reset}  ${root}`);
    return;
  }
  if (command === 'list') return printList();
  if (command === 'import' || command === 'install') {
    const sourceIndex = args.findIndex((value) => !value.startsWith('-'));
    const source = args[sourceIndex];
    if (!source) throw new Error('ShinawaseLoader.mjs import <file.echomod|file.echo>');
    const stateBeforeImport = readState();
    const manifest = importPackage(source);
    console.log(`${c.gray}${t('imported')}${c.reset}  ${manifest.name || manifest.id}  ${manifest.version || '1.0.0'}`);
    // '--enable' only turns on a freshly installed package; re-importing a Mod
    // the user already switched off keeps it off, as the macOS setup does.
    if (hasFlag('--enable') && !stateBeforeImport.mods[manifest.id]) {
      setEnabled(manifest.id, true);
      console.log(`${c.gray}${t('enabled')}${c.reset}  ${manifest.id}`);
    }
    return;
  }
  if (command === 'uninstall') {
    removeMod(args[0]);
    console.log(`${c.gray}${t('removed')}${c.reset}  ${args[0]}`);
    return;
  }
  if (command === 'enable' || command === 'disable') {
    setEnabled(args[0], command === 'enable');
    if (command === 'enable') await requestInjection('cli').catch(() => undefined);
    console.log(`${c.gray}${command === 'enable' ? t('enabled') : t('disabled')}${c.reset}  ${args[0]}`);
    return;
  }
  if (command === 'launch') {
    console.log(`${c.gray}${t('launched')}${c.reset}  ${await launchEcho()}`);
    return;
  }
  if (command === 'sync-runtime') {
    const result = syncIsolatedRuntime({ force: hasFlag('--force') });
    console.log(JSON.stringify({
      ok: result.ok,
      status: result.status,
      reason: result.reason,
      echoVersion: result.stock?.echoVersion || result.next?.echoVersion || null,
      error: result.error || null,
    }, null, 2));
    if (!result.ok && result.status !== 'busy') process.exitCode = 1;
    return;
  }

  const isAttach = command === 'attach';
  let attachRuntime;
  if (isAttach) { try { attachRuntime = detectEchoRuntime(findEcho()).runtime; } catch {} }
  if (attachRuntime === 'gpui') {
    throw new Error('gpui_attach_requires_shinawase_launch: quit ECHO and use run or ECHO.modded');
  }
  if (devMode) {
    if (loadMode === 'attach-only') throw new Error('load_mode_attach_only');
    resolveDevSource();
  }
  try {
    const existing = await fetch(`http://127.0.0.1:${port}/api/status`);
    if (existing.ok) {
      const status = await existing.json();
      if (status?.ok) {
        console.log(`${c.gray}${t('listen')}${c.reset}  ${t('alreadyRunning')} ${port}`);
        if (isAttach) startWatch();
        if (command === 'run') {
          const response = await fetch(`http://127.0.0.1:${port}/api/launch`, { method: 'POST', headers: { 'x-shinawase-token': apiToken } });
          if (!response.ok) throw new Error(`existing_loader_launch_failed: ${response.status}`);
        }
        if (devMode) throw new Error(`a Loader already serves port ${port}; stop it or pass --port for dev mode`);
        return;
      }
    }
  } catch {}
  reconcileStateWithDisk();
  relayLifecycleActive = true;
  startDropWatcher();
  await syncTogetherRelay();
  server.listen(port, '127.0.0.1', () => {
    console.log(`${c.gray}${t('listen')}${c.reset}   http://127.0.0.1:${port}`);
    console.log(`${c.gray}${t('cdp')}${c.reset}      ${debugPort}`);
    console.log(`${c.gray}${t('inspect')}${c.reset}  ${inspectPort}`);
    console.log(`${c.gray}${t('native')}${c.reset}   ${nativeHostEnabled ? nativePort : t('off')}`);
    if (togetherRelayServer) console.log(`${c.gray}${t('together')}${c.reset} ${togetherRelayPort}`);
    if (devMode) return;
    const runtime = syncIsolatedRuntime();
    if (runtime?.stock?.echoVersion) console.log(`${c.gray}runtime${c.reset}  ${runtime.status} ${runtime.stock.echoVersion}`);
  });

  if (isAttach) {
    void attachMainInspector();
    startWatch();
  }
  if (command === 'run' || devMode) await launchEcho();
};

run().catch((error) => {
  console.error(`\n${c.gray}${t('failed')}${c.reset}`, error instanceof Error ? error.message : error, '\n');
  process.exitCode = 1;
});
