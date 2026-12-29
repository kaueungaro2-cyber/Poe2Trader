const { app, BrowserWindow, globalShortcut, ipcMain, clipboard, Tray, Menu, nativeImage, screen, dialog, desktopCapturer } = require('electron');
const path = require('path');
const fs = require('fs');
const { MarketApiClient } = require('../services/marketApi');
const {
  buildMarketGraph,
  findArbitrageLoops,
  findConversionBridges,
  scanRecipesAndUpgrades,
  findSpreadOpportunities,
  evaluateActiveOrders,
  buildMarketOverview,
  calculateManualFlip,
  calculateGoldFarmBalance,
  compareLeagueVsStandard,
} = require('../services/arbitrageEngine');
const { parsePoE2Clipboard, matchClipboardToMarket } = require('../services/clipboardParser');
const { LocalStore } = require('../services/storage');
const { ClientLogWatcher, detectClientTxtPath } = require('../services/clientLogWatcher');
const { WindowFocusWatcher } = require('../services/windowFocusWatcher');
const { dispatchAlert, sendDiscordWebhook, sendTelegramWebhook, sendDesktopNotification } = require('../services/webhookNotifier');
const { recognizeAngeImage, terminateOcrWorker } = require('../services/ocrAngeReader');

let mainWindow = null;
let tray = null;
let store = null;
let clientWatcher = null;
let focusWatcher = null;
const api = new MarketApiClient();

let currentGraph = null;
let standardGraph = null;
let overlayMode = 'full'; // 'full' | 'mini' | 'companion'
let isClickThrough = false;
let userManuallyHidden = false;
let lastClipboardRaw = '';
let clipboardTimer = null;
let boundsSaveTimer = null;
let lastZoneInfo = null;

function createTrayIcon() {
  const iconPath = path.join(__dirname, '../../assets/icon.png');
  if (fs.existsSync(iconPath)) {
    return nativeImage.createFromPath(iconPath).resize({ width: 20, height: 20 });
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">
    <rect width="32" height="32" rx="7" fill="#0d0e14"/>
    <polygon points="16,3 28,16 16,29 4,16" fill="#d4af37" stroke="#fef08a" stroke-width="1.5"/>
    <circle cx="16" cy="16" r="3.5" fill="#60a5fa"/>
  </svg>`;
  return nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`);
}

function getDefaultBounds(mode) {
  const display = screen.getPrimaryDisplay();
  const { width: sw, height: sh } = display.workAreaSize;
  if (mode === 'mini') {
    const w = Math.min(860, sw - 40);
    return { x: Math.round((sw - w) / 2), y: 12, width: w, height: 56 };
  }
  if (mode === 'companion') {
    const w = 400;
    const h = 275;
    return { x: sw - w - 24, y: Math.round((sh - h) / 2), width: w, height: h };
  }
  const w = Math.min(1200, sw - 50);
  const h = Math.min(790, sh - 50);
  return { x: Math.round((sw - w) / 2), y: Math.round((sh - h) / 2), width: w, height: h };
}

function getSafeBounds(mode) {
  const saved = store?.getAll()?.windowBounds?.[mode];
  if (!saved || !saved.width || !saved.height) return getDefaultBounds(mode);
  const display = screen.getPrimaryDisplay();
  const { width: sw, height: sh } = display.workAreaSize;
  const x = Math.max(0, Math.min(sw - 120, saved.x));
  const y = Math.max(0, Math.min(sh - 50, saved.y));
  return { x, y, width: saved.width, height: saved.height };
}

function createWindow() {
  const initBounds = getSafeBounds('full');

  mainWindow = new BrowserWindow({
    ...initBounds,
    minWidth: 360,
    minHeight: 52,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: false,
    hasShadow: true,
    resizable: true,
    backgroundColor: '#00000000',
    icon: path.join(__dirname, '../../assets/icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.setAlwaysOnTop(true, 'screen-saver');
  mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

  const settings = store?.getAll()?.settings || {};
  mainWindow.setOpacity(Math.max(0.35, Math.min(1, settings.opacity ?? 0.94)));

  mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  mainWindow.webContents.on('did-finish-load', () => {
    const zoom = Number(store?.getAll()?.settings?.uiScale) || 1.0;
    mainWindow?.webContents?.setZoomFactor(Math.max(0.75, Math.min(1.25, zoom)));
  });

  const scheduleBoundsSave = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    clearTimeout(boundsSaveTimer);
    boundsSaveTimer = setTimeout(() => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      store.saveWindowBounds(overlayMode, mainWindow.getBounds());
    }, 350);
  };
  mainWindow.on('move', scheduleBoundsSave);
  mainWindow.on('resize', scheduleBoundsSave);
  mainWindow.on('closed', () => { mainWindow = null; });
}

function toggleVisibility() {
  if (!mainWindow) return;
  if (mainWindow.isVisible()) {
    userManuallyHidden = true;
    mainWindow.hide();
  } else {
    userManuallyHidden = false;
    mainWindow.show();
    mainWindow.setAlwaysOnTop(true, 'screen-saver');
  }
}

function setOverlayMode(newMode) {
  if (!mainWindow || !['full', 'mini', 'companion'].includes(newMode)) return;
  store.saveWindowBounds(overlayMode, mainWindow.getBounds());
  overlayMode = newMode;

  if (overlayMode === 'mini') mainWindow.setMinimumSize(460, 50);
  else if (overlayMode === 'companion') mainWindow.setMinimumSize(360, 230);
  else mainWindow.setMinimumSize(820, 540);

  mainWindow.setBounds(getSafeBounds(overlayMode), true);
  userManuallyHidden = false;
  if (!mainWindow.isVisible()) mainWindow.show();
  mainWindow.setAlwaysOnTop(true, 'screen-saver');

  mainWindow.webContents.send('overlay:mode-changed', {
    mode: overlayMode,
    isMiniMode: overlayMode === 'mini',
    isCompanion: overlayMode === 'companion',
    isClickThrough,
  });
  updateTrayMenu();
}

function setClickThrough(enable) {
  if (!mainWindow) return;
  isClickThrough = Boolean(enable);
  mainWindow.setIgnoreMouseEvents(isClickThrough, { forward: true });
  mainWindow.webContents.send('overlay:mode-changed', {
    mode: overlayMode,
    isMiniMode: overlayMode === 'mini',
    isCompanion: overlayMode === 'companion',
    isClickThrough,
  });
  updateTrayMenu();
}

// Improvement #1: Passive Screen Capture for Ange Order Book OCR
async function capturePrimaryScreenForOcr() {
  const wasVisible = mainWindow?.isVisible();
  if (wasVisible) mainWindow.hide();
  // Wait briefly so the overlay itself is not in the screenshot of PoE 2
  await new Promise((r) => setTimeout(r, 180));

  try {
    const primary = screen.getPrimaryDisplay();
    const { width, height } = primary.size;
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: Math.min(width, 1920), height: Math.min(height, 1080) },
    });
    const source = sources[0];
    if (!source) throw new Error('Nenhuma tela capturada.');
    const pngDataUrl = source.thumbnail.toDataURL();
    return { ok: true, pngDataUrl, width: source.thumbnail.getSize().width, height: source.thumbnail.getSize().height };
  } catch (err) {
    return { ok: false, error: err.message };
  } finally {
    if (mainWindow && !mainWindow.isDestroyed()) {
      userManuallyHidden = false;
      mainWindow.show();
      mainWindow.setAlwaysOnTop(true, 'screen-saver');
    }
  }
}

function inspectClipboardNow(forceEmit = false) {
  if (!mainWindow || !currentGraph) return null;
  const text = clipboard.readText();
  if (!text) return null;
  if (!forceEmit && text === lastClipboardRaw) return null;

  const parsed = parsePoE2Clipboard(text);
  if (!parsed) return null;

  lastClipboardRaw = text;
  const result = matchClipboardToMarket(parsed, currentGraph);
  if (result) {
    let relatedLoops = [];
    if (result.matched && result.item) {
      const settings = store.getAll().settings;
      const { loops } = findArbitrageLoops(currentGraph, {
        baseCurrency: settings.baseCurrency,
        capital: settings.capital,
        goldBudget: settings.goldBudget,
        maxHops: 3,
        minVolumeEx: Math.min(settings.minVolumeEx, 500),
        minStockEx: Math.min(settings.minStockEx, 200),
        minProfitPct: 0.2,
        limit: 60,
        goldOverrides: settings.goldOverrides,
      });
      relatedLoops = loops
        .filter((l) => l.steps.some((s) => s.fromId === result.item.apiId || s.toId === result.item.apiId))
        .slice(0, 3);
    }
    const payload = { ...result, relatedLoops, inspectedAt: Date.now() };
    mainWindow.webContents.send('clipboard:inspected', payload);
    return payload;
  }
  return null;
}

function startClipboardWatcher() {
  if (clipboardTimer) clearInterval(clipboardTimer);
  clipboardTimer = setInterval(() => {
    const enabled = store?.getAll()?.settings?.clipboardWatch;
    if (!enabled || !mainWindow || !currentGraph) return;
    inspectClipboardNow(false);
  }, 750);
}

function registerHotkeys() {
  globalShortcut.unregisterAll();
  const hk = store.getAll().settings.hotkeys || {};
  const results = {};

  const tryReg = (keyName, accelerator, fn) => {
    if (!accelerator) { results[keyName] = false; return; }
    try { results[keyName] = globalShortcut.register(accelerator, fn); }
    catch { results[keyName] = false; }
  };

  tryReg('toggleOverlay', hk.toggleOverlay || 'Alt+Q', () => toggleVisibility());
  tryReg('toggleMini', hk.toggleMini || 'Alt+W', () => {
    if (!mainWindow) return;
    if (!mainWindow.isVisible()) mainWindow.show();
    setOverlayMode(overlayMode === 'mini' ? 'full' : 'mini');
  });
  tryReg('toggleClickThrough', hk.toggleClickThrough || 'Alt+E', () => {
    if (!mainWindow) return;
    setClickThrough(!isClickThrough);
  });
  tryReg('inspectClipboard', hk.inspectClipboard || 'Alt+D', () => {
    if (!mainWindow) return;
    if (!mainWindow.isVisible()) mainWindow.show();
    if (overlayMode !== 'full') setOverlayMode('full');
    const res = inspectClipboardNow(true);
    mainWindow.webContents.send('clipboard:hotkey-triggered', res);
  });
  tryReg('ocrCapture', hk.ocrCapture || 'Alt+S', async () => {
    if (!mainWindow) return;
    const cap = await capturePrimaryScreenForOcr();
    if (overlayMode !== 'full') setOverlayMode('full');
    mainWindow.webContents.send('ocr:captured', cap);
  });

  updateTrayMenu();
  return results;
}

function setupClientLogWatcher() {
  if (!clientWatcher) {
    clientWatcher = new ClientLogWatcher((zoneInfo) => {
      lastZoneInfo = zoneInfo;
      const cfg = store.getAll().settings.clientLog || {};
      if (!cfg.enabled || !mainWindow) return;

      if (zoneInfo.isSafeHub && cfg.autoShowInHideout) {
        if (isClickThrough) setClickThrough(false);
        userManuallyHidden = false;
        if (!mainWindow.isVisible()) mainWindow.show();
      } else if (!zoneInfo.isSafeHub && cfg.autoClickThroughInMap) {
        if (overlayMode === 'full') setOverlayMode('mini');
        if (!isClickThrough) setClickThrough(true);
      }

      mainWindow.webContents.send('clientlog:zone', zoneInfo);
    });
  }

  const cfg = store.getAll().settings.clientLog || {};
  if (cfg.enabled) {
    const status = clientWatcher.start(cfg.path);
    if (status.active && status.path && status.path !== cfg.path) {
      store.updateSettings({ clientLog: { path: status.path } });
    }
    return status;
  }
  clientWatcher.stop();
  return { active: false, path: cfg.path || detectClientTxtPath() };
}

// Improvement #7: Focus-Aware Auto-Hide outside PoE 2
function setupFocusWatcher() {
  if (!focusWatcher) {
    focusWatcher = new WindowFocusWatcher(({ isGameOrOverlay }) => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      if (!store.getAll().settings.focusAutoHide) return;
      if (userManuallyHidden) return;

      if (isGameOrOverlay) {
        if (!mainWindow.isVisible()) {
          mainWindow.showInactive();
          mainWindow.setAlwaysOnTop(true, 'screen-saver');
        }
      } else {
        if (mainWindow.isVisible()) {
          mainWindow.hide();
        }
      }
    });
  }

  if (store.getAll().settings.focusAutoHide) {
    focusWatcher.start();
  } else {
    focusWatcher.stop();
  }
}

function updateTrayMenu() {
  if (!tray) return;
  const hk = store?.getAll()?.settings?.hotkeys || {};
  const menu = Menu.buildFromTemplate([
    { label: 'ExileVault v3 — PoE 2 Overlay', enabled: false },
    { type: 'separator' },
    { label: `Mostrar / Ocultar (${hk.toggleOverlay || 'Alt+Q'})`, click: () => toggleVisibility() },
    { label: overlayMode === 'mini' ? `Overlay Completo (${hk.toggleMini || 'Alt+W'})` : `Modo Mini HUD (${hk.toggleMini || 'Alt+W'})`, click: () => setOverlayMode(overlayMode === 'mini' ? 'full' : 'mini') },
    { label: isClickThrough ? `Destravar Cliques (${hk.toggleClickThrough || 'Alt+E'})` : `Travar Click-Through (${hk.toggleClickThrough || 'Alt+E'})`, click: () => setClickThrough(!isClickThrough) },
    { label: `Ler Order Book OCR (${hk.ocrCapture || 'Alt+S'})`, click: async () => {
      const cap = await capturePrimaryScreenForOcr();
      if (overlayMode !== 'full') setOverlayMode('full');
      mainWindow?.webContents.send('ocr:captured', cap);
    } },
    { type: 'separator' },
    { label: 'Sair', click: () => app.quit() },
  ]);
  tray.setContextMenu(menu);
}

function createTray() {
  tray = new Tray(createTrayIcon());
  tray.setToolTip('ExileVault v3 — PoE 2 Currency Overlay');
  tray.on('click', () => toggleVisibility());
  updateTrayMenu();
}

function setupIpc() {
  ipcMain.handle('store:get', () => store.getAll());

  ipcMain.handle('store:updateSettings', (_, patch) => {
    const updated = store.updateSettings(patch);
    if (typeof patch.opacity === 'number' && mainWindow) {
      mainWindow.setOpacity(Math.max(0.35, Math.min(1, patch.opacity)));
    }
    if (typeof patch.uiScale === 'number' && mainWindow) {
      mainWindow.webContents.setZoomFactor(Math.max(0.75, Math.min(1.25, patch.uiScale)));
    }
    if (patch.hotkeys) registerHotkeys();
    if (patch.clientLog) setupClientLogWatcher();
    if (typeof patch.focusAutoHide === 'boolean') setupFocusWatcher();
    return updated;
  });

  ipcMain.handle('store:setGoldOverride', (_, { apiId, goldPerUnit }) => {
    const overrides = store.setGoldOverride(apiId, goldPerUnit);
    if (currentGraph && currentGraph.itemsById[apiId]) {
      const { estimateGoldPerUnit } = require('../services/goldModel');
      currentGraph.itemsById[apiId].estGoldPerUnit = estimateGoldPerUnit(currentGraph.itemsById[apiId], overrides);
    }
    return overrides;
  });

  ipcMain.handle('store:setWatchlist', (_, list) => store.setWatchlist(list));
  ipcMain.handle('store:addTrade', (_, trade) => store.addTrade(trade));
  ipcMain.handle('store:deleteTrade', (_, id) => store.deleteTrade(id));
  ipcMain.handle('store:clearTrades', (_, paperOnly = false) => store.clearTrades(Boolean(paperOnly)));

  // Active Ange Orders
  ipcMain.handle('orders:list', () => evaluateActiveOrders(store.getAll().activeOrders, currentGraph));
  ipcMain.handle('orders:add', (_, order) => {
    const { entry, activeOrders } = store.addOrder(order);
    return { entry, activeOrders: evaluateActiveOrders(activeOrders, currentGraph) };
  });
  ipcMain.handle('orders:delete', (_, id) => evaluateActiveOrders(store.deleteOrder(id), currentGraph));

  // Export CSV
  ipcMain.handle('journal:exportCsv', async () => {
    const trades = store.getAll().trades || [];
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: 'Exportar Histórico de Lucros — ExileVault',
      defaultPath: `exilevault-lucros-${new Date().toISOString().slice(0, 10)}.csv`,
      filters: [{ name: 'CSV Spreadsheet', extensions: ['csv'] }],
    });
    if (canceled || !filePath) return { saved: false };

    const header = 'Data,Modo,Tipo,Operacao,Lucro_Divines,Lucro_Exalted,Gold_Gasto,Ex_por_10k_Gold\n';
    const rows = trades
      .map((t) => {
        const dt = new Date(t.timestamp).toISOString();
        const mode = t.isPaper ? 'SIMULACAO' : 'REAL';
        const label = `"${String(t.label || '').replace(/"/g, '""')}"`;
        const eff = t.goldSpent > 0 ? ((t.profitEx / t.goldSpent) * 10000).toFixed(1) : '0';
        return `${dt},${mode},${t.type || 'manual'},${label},${Number(t.profitDiv || 0).toFixed(3)},${Number(t.profitEx || 0).toFixed(1)},${Math.round(t.goldSpent || 0)},${eff}`;
      })
      .join('\n');

    fs.writeFileSync(filePath, '\uFEFF' + header + rows, 'utf8');
    return { saved: true, filePath };
  });

  // Improvement #12: Full Profile Export & Import (.json)
  ipcMain.handle('profile:export', async () => {
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: 'Salvar Backup do Perfil ExileVault',
      defaultPath: `exilevault-backup-${new Date().toISOString().slice(0, 10)}.json`,
      filters: [{ name: 'ExileVault Profile JSON', extensions: ['json'] }],
    });
    if (canceled || !filePath) return { saved: false };
    fs.writeFileSync(filePath, JSON.stringify(store.exportProfileObject(), null, 2), 'utf8');
    return { saved: true, filePath };
  });

  ipcMain.handle('profile:import', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Restaurar Backup do Perfil ExileVault',
      filters: [{ name: 'ExileVault Profile JSON', extensions: ['json'] }],
      properties: ['openFile'],
    });
    if (res.canceled || !res.filePaths?.[0]) return { imported: false };
    try {
      const parsed = JSON.parse(fs.readFileSync(res.filePaths[0], 'utf8'));
      const newState = store.importProfileObject(parsed);
      registerHotkeys();
      setupClientLogWatcher();
      setupFocusWatcher();
      if (mainWindow) {
        mainWindow.setOpacity(Math.max(0.35, Math.min(1, newState.settings.opacity ?? 0.94)));
        mainWindow.webContents.setZoomFactor(Math.max(0.75, Math.min(1.25, newState.settings.uiScale ?? 1)));
      }
      return { imported: true, state: newState };
    } catch (err) {
      return { imported: false, error: err.message };
    }
  });

  // Improvement #1: Passive OCR Capture & Recognition
  ipcMain.handle('ocr:captureScreen', () => capturePrimaryScreenForOcr());
  ipcMain.handle('ocr:recognizeCrop', async (_, pngDataUrl) => {
    try {
      const result = await recognizeAngeImage(pngDataUrl);
      return { ok: true, ...result };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  // Improvement #9: Desktop Notifications & Webhooks (Discord / Telegram)
  ipcMain.handle('alerts:dispatch', async (_, { title, body }) => {
    const alertCfg = store.getAll().settings.alerts || {};
    return dispatchAlert(alertCfg, { title, body });
  });

  ipcMain.handle('alerts:testWebhook', async (_, { discordWebhook, telegramBotToken, telegramChatId }) => {
    const out = { desktop: sendDesktopNotification('ExileVault — Teste de Alerta', 'Notificações nativas funcionando perfeitamente!'), discord: null, telegram: null };
    if (discordWebhook) {
      out.discord = await sendDiscordWebhook(discordWebhook, '◆ ExileVault v3 — Teste de Webhook', 'Seu alerta do **Path of Exile 2** está conectado! Você receberá alertas de Watchlist e Arbitragem aqui.');
    }
    if (telegramBotToken && telegramChatId) {
      out.telegram = await sendTelegramWebhook(telegramBotToken, telegramChatId, '*◆ ExileVault v3*\nSeu alerta do Path of Exile 2 está conectado com sucesso!');
    }
    return out;
  });

  // Client.txt Watcher controls
  ipcMain.handle('clientlog:status', () => {
    const cfg = store.getAll().settings.clientLog || {};
    return {
      enabled: Boolean(cfg.enabled),
      path: cfg.path || detectClientTxtPath(),
      detectedPath: detectClientTxtPath(),
      autoShowInHideout: cfg.autoShowInHideout !== false,
      autoClickThroughInMap: cfg.autoClickThroughInMap !== false,
      lastZone: lastZoneInfo,
    };
  });

  ipcMain.handle('clientlog:pickFile', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Selecionar Client.txt do Path of Exile 2',
      filters: [{ name: 'PoE 2 Log (Client.txt)', extensions: ['txt'] }],
      properties: ['openFile'],
    });
    if (res.canceled || !res.filePaths?.[0]) return null;
    const chosen = res.filePaths[0];
    store.updateSettings({ clientLog: { path: chosen } });
    setupClientLogWatcher();
    return chosen;
  });

  ipcMain.handle('hotkeys:update', (_, hotkeysPatch) => {
    store.updateSettings({ hotkeys: hotkeysPatch });
    const regResults = registerHotkeys();
    return { hotkeys: store.getAll().settings.hotkeys, registered: regResults };
  });

  // Window & Overlay Controls
  ipcMain.handle('window:minimize', () => { userManuallyHidden = true; mainWindow?.hide(); });
  ipcMain.handle('window:close', () => app.quit());
  ipcMain.handle('window:setMode', (_, mode) => setOverlayMode(mode));
  ipcMain.handle('window:toggleMini', () => setOverlayMode(overlayMode === 'mini' ? 'full' : 'mini'));
  ipcMain.handle('window:toggleClickThrough', () => setClickThrough(!isClickThrough));
  ipcMain.handle('window:setOpacity', (_, value) => {
    const clamped = Math.max(0.35, Math.min(1, Number(value) || 0.94));
    mainWindow?.setOpacity(clamped);
    store.updateSettings({ opacity: clamped });
    return clamped;
  });

  // Clipboard
  ipcMain.handle('clipboard:copy', (_, text) => { clipboard.writeText(String(text ?? '')); return true; });
  ipcMain.handle('clipboard:inspectNow', () => inspectClipboardNow(true));

  // Market API & Engines
  ipcMain.handle('market:getLeagues', async (_, forceRefresh = false) => api.getLeagues(Boolean(forceRefresh)));
  ipcMain.handle('market:getHealth', () => api.getHealth());

  ipcMain.handle('market:refresh', async (_, { leagueName, forceRefresh = false } = {}) => {
    let targetLeague = leagueName;
    if (!targetLeague) {
      const { leagues } = await api.getLeagues(false);
      const current = leagues.find((l) => l.isCurrent) || leagues[0];
      targetLeague = current ? current.name : 'Standard';
      store.updateSettings({ league: targetLeague });
    }

    const raw = await api.fetchFullMarketData(targetLeague, Boolean(forceRefresh));
    const st = store.getAll();
    currentGraph = buildMarketGraph(raw, st.settings.goldOverrides, st.snapshotHistory);

    if (currentGraph.snapshotEpoch) {
      store.recordSnapshotSample(targetLeague, currentGraph.snapshotEpoch, currentGraph.currentRatesSample);
    }

    return {
      leagueName: currentGraph.leagueName,
      fetchedAt: currentGraph.fetchedAt,
      fromCache: raw.fromCache,
      usingFallback: Boolean(raw.usingFallback),
      health: api.getHealth(),
      snapshotEpoch: currentGraph.snapshotEpoch,
      totalMarketVolumeEx: currentGraph.totalMarketVolumeEx,
      totalMarketCapEx: currentGraph.totalMarketCapEx,
      divinePriceEx: currentGraph.divinePriceEx,
      chaosPriceEx: currentGraph.chaosPriceEx,
      chaosPerDivine: currentGraph.chaosPerDivine,
      pairCount: currentGraph.pairCount,
      itemCount: currentGraph.itemCount,
      categories: currentGraph.categories,
      items: Object.values(currentGraph.itemsById).map((it) => ({
        apiId: it.apiId,
        itemId: it.itemId,
        text: it.text,
        category: it.category,
        iconUrl: it.iconUrl,
        priceEx: it.priceEx,
        priceDiv: it.priceDiv,
        totalVolumeEx: it.totalVolumeEx,
        totalStockEx: it.totalStockEx,
        turnoverRatio: it.turnoverRatio,
        pairCount: it.pairCount,
        change7d: it.change7d,
        estGoldPerUnit: it.estGoldPerUnit,
        pumpRisk: it.pumpRisk,
      })),
    };
  });

  ipcMain.handle('market:scanArbitrage', (_, options) => {
    if (!currentGraph) return { loops: [], goldPlan: null };
    return findArbitrageLoops(currentGraph, {
      ...options,
      goldOverrides: store.getAll().settings.goldOverrides,
    });
  });

  ipcMain.handle('market:findBridges', (_, options) => {
    if (!currentGraph) return { direct: null, bridges: [] };
    return findConversionBridges(currentGraph, {
      ...options,
      goldOverrides: store.getAll().settings.goldOverrides,
    });
  });

  ipcMain.handle('market:scanRecipes', (_, options) => {
    if (!currentGraph) return [];
    return scanRecipesAndUpgrades(currentGraph, {
      ...options,
      goldOverrides: store.getAll().settings.goldOverrides,
    });
  });

  ipcMain.handle('market:scanSpreads', (_, options) => {
    if (!currentGraph) return { crossSpreads: [], marketMaking: [] };
    return findSpreadOpportunities(currentGraph, {
      ...options,
      goldOverrides: store.getAll().settings.goldOverrides,
    });
  });

  ipcMain.handle('market:getOverview', (_, options) => {
    if (!currentGraph) return [];
    return buildMarketOverview(currentGraph, options);
  });

  ipcMain.handle('market:getItemHistory', async (_, { leagueName, itemId, logCount = 48, referenceCurrency = 'exalted' }) => {
    const targetLeague = leagueName || currentGraph?.leagueName || 'Standard';
    return api.getItemHistory(targetLeague, itemId, logCount, referenceCurrency);
  });

  // Improvement #4: 7-Day Hourly Heatmap
  ipcMain.handle('market:getHeatmap', async (_, { leagueName, itemId }) => {
    const targetLeague = leagueName || currentGraph?.leagueName || 'Standard';
    return api.getItemHourlyHeatmap(targetLeague, itemId);
  });

  ipcMain.handle('market:getMomentum', async (_, forceRefresh = false) => {
    if (!currentGraph) return { items: [], fetchedAt: Date.now() };
    const topLiquid = Object.values(currentGraph.itemsById)
      .filter((it) => it.apiId !== 'exalted' && it.totalVolumeEx >= 10000)
      .sort((a, b) => b.totalVolumeEx - a.totalVolumeEx);
    return api.getShortTermMomentum(currentGraph.leagueName, topLiquid, Boolean(forceRefresh));
  });

  // Improvement #6: Multi-League Comparator (Active League vs Standard)
  ipcMain.handle('market:compareStandard', async (_, { minVolumeEx = 2000 } = {}) => {
    if (!currentGraph) return { items: [], leagueName: '' };
    if (currentGraph.leagueName === 'Standard') {
      return { items: [], leagueName: 'Standard', isAlreadyStandard: true };
    }
    const rawStd = await api.fetchStandardMarketData();
    standardGraph = buildMarketGraph(rawStd);
    const items = compareLeagueVsStandard(currentGraph, standardGraph, { minVolumeEx });
    return { items, leagueName: currentGraph.leagueName, standardDivineEx: standardGraph.divinePriceEx };
  });

  // Calculators (#5 Gold Farm Balance + Manual Ange Flip)
  ipcMain.handle('calc:manualFlip', (_, params) => calculateManualFlip({ ...params, divinePriceEx: currentGraph?.divinePriceEx || 350 }));
  ipcMain.handle('calc:goldBalance', (_, params) => calculateGoldFarmBalance({ ...params, divinePriceEx: currentGraph?.divinePriceEx || 350 }));
}

app.whenReady().then(() => {
  store = new LocalStore(app.getPath('userData'));
  setupIpc();
  createWindow();
  createTray();
  registerHotkeys();
  startClipboardWatcher();
  setupClientLogWatcher();
  setupFocusWatcher();
});

app.on('will-quit', async () => {
  globalShortcut.unregisterAll();
  if (clipboardTimer) clearInterval(clipboardTimer);
  if (clientWatcher) clientWatcher.stop();
  if (focusWatcher) focusWatcher.stop();
  await terminateOcrWorker();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
