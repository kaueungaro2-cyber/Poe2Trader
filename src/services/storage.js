/**
 * Local JSON persistence for ExileVault v3.0
 * Stores settings, themes, zoom scale, OCR ROI crop box, hotkeys, window bounds,
 * gold overrides, active Ange orders, watchlist, webhooks, focus auto-hide,
 * onboarding progress, paper/real trades, and full profile backup/restore.
 */

const fs = require('fs');
const path = require('path');

const DEFAULT_STATE = {
  settings: {
    league: '',
    baseCurrency: 'divine',
    capital: 10,
    goldBudget: 250000,
    goldFarmPerHour: 250000,
    maxHops: 3,
    minVolumeEx: 3000,
    minStockEx: 750,
    minProfitPct: 0.5,
    maxProfitPct: 60,
    slippagePctPerHop: 0.25,
    goldValueExPer10k: 0,
    opacity: 0.94,
    autoRefreshMinutes: 3,
    clipboardWatch: true,
    clipboardDumpAutoAdd: true,
    soundAlerts: true,
    divineGoal: 100,
    theme: 'obsidian', // 'obsidian' | 'divine' | 'minimal'
    uiScale: 1.0,      // 0.85 | 1.0 | 1.15
    focusAutoHide: false,
    goldOverrides: {},
    ocrCropBox: null, // { x, y, width, height } normalized 0..1
    hotkeys: {
      toggleOverlay: 'Alt+Q',
      toggleMini: 'Alt+W',
      toggleClickThrough: 'Alt+E',
      inspectClipboard: 'Alt+D',
      ocrCapture: 'Alt+S',
    },
    alerts: {
      desktopNotifications: true,
      discordWebhook: '',
      telegramBotToken: '',
      telegramChatId: '',
      notifyHighScoreArb: false,
      highScoreArbMinPct: 12,
    },
    clientLog: {
      enabled: false,
      path: '',
      autoShowInHideout: true,
      autoClickThroughInMap: true,
    },
    onboarding: {
      dismissed: false,
      steps: {
        setBudget: false,
        usedPreset: false,
        openedCompanion: false,
        usedInspectorOrOcr: false,
        loggedTrade: false,
      },
    },
  },
  windowBounds: {
    full: null,
    mini: null,
    companion: null,
  },
  watchlist: [
    { apiId: 'divine', name: 'Divine Orb', alertType: 'below', targetPriceEx: 350, enabled: false },
    { apiId: 'chaos', name: 'Chaos Orb', alertType: 'above', targetPriceEx: 22, enabled: false },
  ],
  activeOrders: [],
  trades: [],
  snapshotHistory: [],
  sessionStartedAt: null,
};

class LocalStore {
  constructor(baseDir) {
    this.filePath = path.join(baseDir, 'exilevault-data.json');
    this.state = this._load();
  }

  _mergeDefaults(parsed) {
    return {
      ...DEFAULT_STATE,
      ...parsed,
      settings: {
        ...DEFAULT_STATE.settings,
        ...(parsed.settings || {}),
        goldOverrides: {
          ...DEFAULT_STATE.settings.goldOverrides,
          ...(parsed.settings?.goldOverrides || {}),
        },
        hotkeys: {
          ...DEFAULT_STATE.settings.hotkeys,
          ...(parsed.settings?.hotkeys || {}),
        },
        alerts: {
          ...DEFAULT_STATE.settings.alerts,
          ...(parsed.settings?.alerts || {}),
        },
        clientLog: {
          ...DEFAULT_STATE.settings.clientLog,
          ...(parsed.settings?.clientLog || {}),
        },
        onboarding: {
          ...DEFAULT_STATE.settings.onboarding,
          ...(parsed.settings?.onboarding || {}),
          steps: {
            ...DEFAULT_STATE.settings.onboarding.steps,
            ...(parsed.settings?.onboarding?.steps || {}),
          },
        },
      },
      windowBounds: {
        ...DEFAULT_STATE.windowBounds,
        ...(parsed.windowBounds || {}),
      },
      watchlist: Array.isArray(parsed.watchlist) ? parsed.watchlist : DEFAULT_STATE.watchlist,
      activeOrders: Array.isArray(parsed.activeOrders) ? parsed.activeOrders : [],
      trades: Array.isArray(parsed.trades) ? parsed.trades : [],
      snapshotHistory: Array.isArray(parsed.snapshotHistory) ? parsed.snapshotHistory : [],
    };
  }

  _load() {
    try {
      if (fs.existsSync(this.filePath)) {
        return this._mergeDefaults(JSON.parse(fs.readFileSync(this.filePath, 'utf8')));
      }
    } catch {
      // Fallback cleanly
    }
    return JSON.parse(JSON.stringify(DEFAULT_STATE));
  }

  _save() {
    try {
      const dir = path.dirname(this.filePath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(this.filePath, JSON.stringify(this.state, null, 2), 'utf8');
    } catch (err) {
      console.error('Erro ao salvar estado local:', err.message);
    }
  }

  getAll() {
    return this.state;
  }

  updateSettings(patch) {
    const cur = this.state.settings;
    this.state.settings = {
      ...cur,
      ...patch,
      goldOverrides: patch.goldOverrides ? { ...cur.goldOverrides, ...patch.goldOverrides } : cur.goldOverrides,
      hotkeys: patch.hotkeys ? { ...cur.hotkeys, ...patch.hotkeys } : cur.hotkeys,
      alerts: patch.alerts ? { ...cur.alerts, ...patch.alerts } : cur.alerts,
      clientLog: patch.clientLog ? { ...cur.clientLog, ...patch.clientLog } : cur.clientLog,
      onboarding: patch.onboarding
        ? {
            ...cur.onboarding,
            ...patch.onboarding,
            steps: patch.onboarding.steps ? { ...cur.onboarding.steps, ...patch.onboarding.steps } : cur.onboarding.steps,
          }
        : cur.onboarding,
    };
    this._save();
    return this.state.settings;
  }

  setGoldOverride(apiId, goldPerUnit) {
    const id = (apiId || '').toLowerCase();
    if (!id) return this.state.settings.goldOverrides;
    if (goldPerUnit === null || goldPerUnit === undefined || goldPerUnit === '') {
      delete this.state.settings.goldOverrides[id];
    } else {
      this.state.settings.goldOverrides[id] = Math.max(0, Math.round(Number(goldPerUnit) || 0));
    }
    this._save();
    return this.state.settings.goldOverrides;
  }

  saveWindowBounds(mode, bounds) {
    if (!bounds || !bounds.width || !bounds.height) return;
    this.state.windowBounds[mode] = {
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.round(bounds.width),
      height: Math.round(bounds.height),
    };
    this._save();
  }

  setWatchlist(list) {
    this.state.watchlist = Array.isArray(list) ? list : [];
    this._save();
    return this.state.watchlist;
  }

  addOrder(order) {
    const entry = {
      id: `ord_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      createdAt: Date.now(),
      itemApiId: order.itemApiId,
      itemName: order.itemName || order.itemApiId,
      itemIcon: order.itemIcon || '',
      side: order.side === 'sell' ? 'sell' : 'buy',
      quoteApiId: order.quoteApiId || 'divine',
      quoteName: order.quoteName || 'Divine Orb',
      targetPrice: Number(order.targetPrice) || 0,
      quantity: Math.max(1, Number(order.quantity) || 1),
      goldSpent: Math.max(0, Number(order.goldSpent) || 0),
      expectedProfitEx: Number(order.expectedProfitEx) || 0,
      expectedProfitDiv: Number(order.expectedProfitDiv) || 0,
      isPaper: Boolean(order.isPaper),
      notes: order.notes || '',
    };
    this.state.activeOrders.unshift(entry);
    this._save();
    return { entry, activeOrders: this.state.activeOrders };
  }

  deleteOrder(id) {
    this.state.activeOrders = this.state.activeOrders.filter((o) => o.id !== id);
    this._save();
    return this.state.activeOrders;
  }

  addTrade(trade) {
    const entry = {
      id: `tr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      timestamp: Date.now(),
      label: trade.label || 'Flip de Currency',
      itemKey: trade.itemKey || '',
      type: trade.type || 'arbitrage',
      isPaper: Boolean(trade.isPaper),
      profitEx: Number(trade.profitEx) || 0,
      profitDiv: Number(trade.profitDiv) || 0,
      goldSpent: Number(trade.goldSpent) || 0,
      notes: trade.notes || '',
    };
    this.state.trades.unshift(entry);
    if (!entry.isPaper && !this.state.sessionStartedAt) {
      this.state.sessionStartedAt = entry.timestamp;
    }
    this._save();
    return { entry, trades: this.state.trades };
  }

  deleteTrade(id) {
    this.state.trades = this.state.trades.filter((t) => t.id !== id);
    this._save();
    return this.state.trades;
  }

  clearTrades(paperOnly = false) {
    if (paperOnly) {
      this.state.trades = this.state.trades.filter((t) => !t.isPaper);
    } else {
      this.state.trades = [];
      this.state.sessionStartedAt = null;
    }
    this._save();
    return this.state.trades;
  }

  recordSnapshotSample(leagueName, epoch, pairRatesMap) {
    if (!leagueName || !epoch) return this.state.snapshotHistory;
    const existing = this.state.snapshotHistory.find((s) => s.leagueName === leagueName && s.epoch === epoch);
    if (existing) return this.state.snapshotHistory;
    this.state.snapshotHistory.unshift({ leagueName, epoch, recordedAt: Date.now(), rates: pairRatesMap });
    this.state.snapshotHistory = this.state.snapshotHistory.slice(0, 8);
    this._save();
    return this.state.snapshotHistory;
  }

  // Improvement #12: Full Profile Export & Restore
  exportProfileObject() {
    const { snapshotHistory, ...exportable } = this.state;
    return {
      schema: 'exilevault-profile-v3',
      exportedAt: new Date().toISOString(),
      data: exportable,
    };
  }

  importProfileObject(obj) {
    const payload = obj?.data && typeof obj.data === 'object' ? obj.data : obj;
    if (!payload || typeof payload !== 'object') {
      throw new Error('Arquivo de backup inválido.');
    }
    this.state = this._mergeDefaults({
      ...payload,
      snapshotHistory: this.state.snapshotHistory,
    });
    this._save();
    return this.state;
  }
}

module.exports = { LocalStore, DEFAULT_STATE };
