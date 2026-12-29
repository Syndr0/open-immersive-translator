import { app, BrowserWindow, Menu, Notification, Tray, dialog, ipcMain, nativeImage, screen, shell } from 'electron';
import type { ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { LocalApi, type ServiceChoices } from './api.ts';
import { trayMenu, trayTitle, type MenuActions } from './menu.ts';
import { popoverState } from './popover-state.ts';
import { TranslationQueue, type Job } from './queue.ts';
import { ensureService } from './service.ts';
import { LANGUAGES, localeOf, stringsFor, type Strings } from './strings.ts';

const PORT = Number(process.env.OIT_PORT) || 8787;
const ORIGIN = `http://127.0.0.1:${PORT}`;
// Automated tests drive the app with hidden windows, their own settings folder and a hook.
const TESTING = process.env.OIT_DESKTOP_TEST === '1';
// A packaged app carries the repository's location and the node that built it; a development
// run sits inside the repository.
const config = (() => {
  try { return JSON.parse(readFileSync(join(__dirname, 'app-config.json'), 'utf8')) as { repoRoot?: string; node?: string }; }
  catch { return {}; }
})();
const repoRoot = config.repoRoot ?? resolve(__dirname, '..', '..', '..');
const assets = join(__dirname, '..', 'assets');
const logFile = join(repoRoot, '.data', 'desktop-api.log');

app.setName('Open Immersive Translator');
if (process.env.OIT_DESKTOP_USER_DATA) app.setPath('userData', process.env.OIT_DESKTOP_USER_DATA);
const api = new LocalApi(ORIGIN);
let strings: Strings = stringsFor('en');
let tray: Tray | undefined;
let window: BrowserWindow | undefined;
let service: ChildProcess | undefined;
let ready = false;
let starting = true;
let choices: ServiceChoices | undefined;
let startup: Promise<void> | undefined;
let panel: BrowserWindow | undefined;

// The target language is the app's own setting, kept beside Electron's other data.
const settingsFile = () => join(app.getPath('userData'), 'settings.json');
let targetLanguage = 'zh-Hans';
function loadSettings() {
  try {
    const saved = JSON.parse(readFileSync(settingsFile(), 'utf8')) as { targetLanguage?: string };
    if (LANGUAGES.some(([code]) => code === saved.targetLanguage)) targetLanguage = saved.targetLanguage!;
  } catch { /* First run: the default applies. */ }
}
function saveSettings() {
  mkdirSync(dirname(settingsFile()), { recursive: true });
  writeFileSync(settingsFile(), JSON.stringify({ targetLanguage }), 'utf8');
}

const queue = new TranslationQueue(api, { size: async path => (await stat(path)).size, read: path => readFile(path) }, {
  changed: () => refresh(),
  // A finished file only says so; the notification, or the file in the panel, opens it.
  finished: job => {
    if (job.status === 'done') notify(strings.translated, job.name, () => openJob(job));
    else notify(strings.translationFailed, `${job.name}: ${job.error === 'unsupported' ? strings.unsupported : job.error === 'too-large' ? strings.tooLarge : job.error}`);
  },
});

// Tests see the notifications here instead of on screen, and can click them.
const notified: Array<{ title: string; body: string; click?: () => void }> = [];
// Kept until clicked or closed: a notification that is garbage-collected no longer reports a click.
const shown = new Set<Notification>();
function notify(title: string, body: string, click?: () => void) {
  if (TESTING) { notified.push({ title, body, click }); return; }
  if (!Notification.isSupported()) return;
  const notification = new Notification({ title, body, silent: true });
  shown.add(notification);
  notification.on('close', () => shown.delete(notification));
  notification.on('click', () => { shown.delete(notification); click?.(); });
  notification.show();
}

function showWindow(path?: string) {
  if (!ready) return;
  let created = false;
  if (!window || window.isDestroyed()) {
    created = true;
    window = new BrowserWindow({
      width: 1280, height: 840, minWidth: 760, minHeight: 520, show: false, title: strings.appName, ...(TESTING ? { paintWhenInitiallyHidden: true } : {}),
      webPreferences: { preload: join(__dirname, 'reader-preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    if (!TESTING) window.once('ready-to-show', () => window?.show());
    window.on('closed', () => { window = undefined; });
    // The window shows only the local reader; any other address opens in the browser.
    const external = (url: string) => { if (/^https?:\/\//i.test(url) && !url.startsWith(ORIGIN)) void shell.openExternal(url); };
    window.webContents.setWindowOpenHandler(({ url }) => { external(url); return { action: 'deny' }; });
    window.webContents.on('will-navigate', (event, url) => { if (!url.startsWith(ORIGIN)) { event.preventDefault(); external(url); } });
  }
  if (created || path !== undefined) void window.loadURL(`${ORIGIN}${path ?? '/'}`);
  if (!created && !TESTING) { window.show(); window.focus(); }
}

const openJob = (job: Job) => {
  if (job.documentId) showWindow(`/?document=${encodeURIComponent(job.documentId)}&targetLanguage=${encodeURIComponent(job.targetLanguage)}`);
};

async function loadChoices() {
  if (!ready) return;
  try { choices = await api.choices(); } catch { /* Kept until the service answers again. */ }
  refresh();
}

async function translate(paths: string[]) {
  if (!paths.length) return;
  await startup;
  if (ready) queue.add(paths, targetLanguage);
}

const actions: MenuActions = {
  translateFiles: () => {
    void dialog.showOpenDialog({
      title: strings.chooseFiles, properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Documents and Books', extensions: ['pdf', 'epub', 'docx', 'md', 'markdown', 'txt', 'html', 'htm'] }],
    }).then(result => { if (!result.canceled) void translate(result.filePaths); });
  },
  setLanguage: code => { targetLanguage = code; saveSettings(); refresh(); },
  chooseService: kind => { void api.choose(kind).then(next => { choices = next; refresh(); }).catch(error => notify(strings.appName, String(error.message ?? error))); },
  chooseModel: (kind, model) => { void api.choose(kind, model).then(next => { choices = next; refresh(); }).catch(error => notify(strings.appName, String(error.message ?? error))); },
  openDocuments: () => showWindow(window ? undefined : '/'),
  openJob,
  clearFinished: () => queue.clearFinished(),
  quit: () => app.quit(),
};

const menuState = () => ({ strings, ready, starting, choices, targetLanguage, jobs: queue.jobs });
function refresh() {
  if (!tray) return;
  tray.setTitle(trayTitle(queue.progress), { fontType: 'monospacedDigit' });
  if (panel && !panel.isDestroyed()) panel.webContents.send('oit:state', popoverState(menuState()));
}

// The panel under the menu-bar icon: a drop area, Choose Documents, the service, model and
// target language, and the files in progress. It closes when it loses focus, like a menu.
const PANEL_WIDTH = 320;
let panelHiddenAt = 0;
let panelForDrag = false;
let lastDrop = 0;
function createPanel() {
  panel = new BrowserWindow({
    width: PANEL_WIDTH, height: 420, show: false, frame: false, resizable: false, movable: false, minimizable: false,
    maximizable: false, fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, hasShadow: true, roundedCorners: true,
    // The system's own popover material: frosted like its menus, light or dark with the system.
    vibrancy: 'popover', visualEffectState: 'active', backgroundColor: '#00000000',
    ...(TESTING ? { paintWhenInitiallyHidden: true } : {}),
    webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  panel.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  panel.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  panel.webContents.on('will-navigate', event => event.preventDefault());
  panel.on('blur', () => { if (!TESTING && panel?.isVisible()) { panel.hide(); panelHiddenAt = Date.now(); } });
  void panel.loadFile(join(__dirname, 'panel.html'));
}
function placePanel() {
  if (!tray || !panel) return;
  const icon = tray.getBounds();
  const area = screen.getDisplayNearestPoint({ x: icon.x, y: icon.y }).workArea;
  const { width } = panel.getBounds();
  const x = Math.round(Math.min(Math.max(icon.x + icon.width / 2 - width / 2, area.x + 8), area.x + area.width - width - 8));
  panel.setPosition(x, Math.round(Math.max(icon.y + icon.height + 6, area.y + 4)));
}
function showPanel(focus: boolean) {
  if (!panel || panel.isDestroyed()) createPanel();
  refresh();
  if (TESTING) return;
  placePanel();
  if (focus) panel!.show(); else panel!.showInactive();
}
function hidePanel() { if (panel?.isVisible()) { panel.hide(); panelHiddenAt = Date.now(); } }
function togglePanel() {
  // A click on the icon first blurs an open panel, which hides it; that click then only closes it.
  if (panel?.isVisible() || Date.now() - panelHiddenAt < 250) { hidePanel(); return; }
  panelForDrag = false;
  showPanel(true);
}

const LANGUAGE_CODES = new Set<string>(LANGUAGES.map(([code]) => code));
ipcMain.handle('oit:panel', (event, action: unknown, ...args: unknown[]) => {
  // Only the panel's own page may ask, and only for these actions.
  if (!panel || event.sender !== panel.webContents) return undefined;
  switch (action) {
    case 'state': return popoverState(menuState());
    case 'translate': {
      const paths = Array.isArray(args[0]) ? args[0].filter((path): path is string => typeof path === 'string' && path.startsWith('/')) : [];
      if (paths.length) { lastDrop = Date.now(); if (!TESTING) panel.focus(); void translate(paths); }
      return undefined;
    }
    case 'choose-files': hidePanel(); actions.translateFiles(); return undefined;
    case 'language': if (typeof args[0] === 'string' && LANGUAGE_CODES.has(args[0])) actions.setLanguage(args[0]); return undefined;
    case 'service': if (typeof args[0] === 'string') actions.chooseService(args[0]); return undefined;
    case 'model': if (typeof args[0] === 'string' && typeof args[1] === 'string') actions.chooseModel(args[0], args[1]); return undefined;
    case 'open-documents': hidePanel(); actions.openDocuments(); return undefined;
    case 'open-job': { const job = queue.jobs.find(item => item.key === args[0]); if (job) { hidePanel(); actions.openJob(job); } return undefined; }
    case 'clear-finished': actions.clearFinished(); return undefined;
    case 'quit': actions.quit(); return undefined;
    case 'hide': hidePanel(); return undefined;
    case 'height': {
      const height = Math.round(Math.min(Math.max(Number(args[0]) || 0, 160), 680));
      if (panel.getContentSize()[1] !== height) { panel.setContentSize(PANEL_WIDTH, height); if (panel.isVisible()) placePanel(); }
      return undefined;
    }
    default: return undefined;
  }
});

let testPdfDestination: string | undefined;
let lastPdfFilename: string | undefined;
ipcMain.handle('oit:export-pdf', async (event, rawFilename: unknown) => {
  // Only the reader window may invoke native Skia PDF export.
  if (!window || window.isDestroyed() || event.sender !== window.webContents) return { saved: false, cancelled: true };
  const cleaned = typeof rawFilename === 'string'
    ? rawFilename.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/^\.+/, '').trim()
    : '';
  const filename = cleaned ? (cleaned.toLowerCase().endsWith('.pdf') ? cleaned : `${cleaned}.pdf`) : 'document-dual.pdf';
  lastPdfFilename = filename;
  let targetPath: string | undefined;
  if (TESTING && testPdfDestination) {
    targetPath = testPdfDestination;
  } else {
    const result = await dialog.showSaveDialog(window, {
      defaultPath: join(app.getPath('downloads'), filename),
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    });
    if (result.canceled || !result.filePath) return { saved: false, cancelled: true };
    targetPath = result.filePath;
  }
  // Uses Chromium's native Skia/PDF backend directly (real embedded fonts, selectable text,
  // compact file size), avoiding macOS Quartz PDFContext outlining system fonts into curves.
  const pdf = await event.sender.printToPDF({
    printBackground: true,
    preferCSSPageSize: true,
    pageSize: 'A4',
    generateDocumentOutline: true,
  });
  await writeFile(targetPath, pdf);
  return { saved: true, path: targetPath };
});

async function start() {
  strings = stringsFor(localeOf(app.getLocale()));
  loadSettings();
  // A template image follows the menu bar's light or dark appearance.
  const icon = nativeImage.createFromPath(join(assets, 'trayTemplate.png'));
  icon.setTemplateImage(true);
  tray = new Tray(icon);
  tray.setToolTip(strings.appName);
  tray.on('drop-files', (_event, files) => { lastDrop = Date.now(); void translate(files); });
  // A click opens the panel; a right-click keeps the plain menu as a shortcut.
  tray.on('click', togglePanel);
  tray.on('right-click', () => tray?.popUpContextMenu(Menu.buildFromTemplate(trayMenu(menuState(), actions))));
  // Dragging files over the icon opens the panel without taking focus, so the drag can carry
  // on into its drop area; if nothing is dropped, it closes again when the drag ends.
  tray.on('drag-enter', () => { if (!panel?.isVisible()) { panelForDrag = true; showPanel(false); } });
  tray.on('drag-end', () => {
    setTimeout(() => {
      if (!panelForDrag) return;
      panelForDrag = false;
      if (Date.now() - lastDrop > 1_500) hidePanel(); else if (!TESTING) panel?.focus();
    }, 400);
  });
  let lastLook = 0;
  tray.on('mouse-enter', () => { if (Date.now() - lastLook > 5_000) { lastLook = Date.now(); void loadChoices(); } });
  createPanel();
  if (process.platform === 'darwin' && !app.isPackaged) app.dock?.setIcon(join(assets, 'icon.png'));
  refresh();

  startup = (async () => {
    try {
      service = await ensureService({ api, repoRoot, port: PORT, node: config.node, logFile });
      ready = true;
    } catch (error) {
      dialog.showErrorBox(strings.startFailed, `${error instanceof Error ? error.message : String(error)}\n\n${strings.startFailedDetail(logFile)}`);
    } finally { starting = false; refresh(); }
  })();
  await startup;
  if (!ready) return;
  void loadChoices();
  setInterval(() => void loadChoices(), 60_000);
  showWindow('/');
}

if (TESTING) Object.assign(globalThis, {
  __oitDesktop: {
    translate, actions, queue,
    menu: () => trayMenu(menuState(), actions),
    togglePanel: () => togglePanel(),
    panelUrl: () => panel?.webContents.getURL(),
    title: () => tray?.getTitle(),
    url: () => window?.webContents.getURL(),
    notifications: () => notified.map(({ title, body }) => ({ title, body })),
    clickNotification: (index: number) => notified[index]?.click?.(),
    setPdfDestination: (path: string | undefined) => { testPdfDestination = path; },
    lastPdfFilename: () => lastPdfFilename,
  },
});

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => showWindow());
  // Closing the window keeps the app in the menu bar; the dock icon or the menu brings it back.
  app.on('window-all-closed', () => {});
  app.on('activate', () => showWindow());
  // A service this app started stops with it; one that was already running is left alone.
  app.on('before-quit', () => { service?.kill('SIGTERM'); });
  void app.whenReady().then(start);
}
