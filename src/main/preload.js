const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('exileVault', {
  // Store & Persistence
  getState: () => ipcRenderer.invoke('store:get'),
  updateSettings: (patch) => ipcRenderer.invoke('store:updateSettings', patch),
  setGoldOverride: (payload) => ipcRenderer.invoke('store:setGoldOverride', payload),
  setWatchlist: (list) => ipcRenderer.invoke('store:setWatchlist', list),
  addTrade: (trade) => ipcRenderer.invoke('store:addTrade', trade),
  deleteTrade: (id) => ipcRenderer.invoke('store:deleteTrade', id),
  clearTrades: (paperOnly) => ipcRenderer.invoke('store:clearTrades', paperOnly),
  exportJournalCsv: () => ipcRenderer.invoke('journal:exportCsv'),
  exportProfile: () => ipcRenderer.invoke('profile:export'),
  importProfile: () => ipcRenderer.invoke('profile:import'),

  // Active Ange Orders
  listOrders: () => ipcRenderer.invoke('orders:list'),
  addOrder: (order) => ipcRenderer.invoke('orders:add', order),
  deleteOrder: (id) => ipcRenderer.invoke('orders:delete', id),

  // Passive OCR Reader (#1)
  captureScreenOcr: () => ipcRenderer.invoke('ocr:captureScreen'),
  recognizeOcrCrop: (pngDataUrl) => ipcRenderer.invoke('ocr:recognizeCrop', pngDataUrl),

  // Notifications & Webhooks (#9)
  dispatchAlert: (payload) => ipcRenderer.invoke('alerts:dispatch', payload),
  testWebhook: (payload) => ipcRenderer.invoke('alerts:testWebhook', payload),

  // Client.txt Zone Watcher & Hotkeys
  getClientLogStatus: () => ipcRenderer.invoke('clientlog:status'),
  pickClientLogFile: () => ipcRenderer.invoke('clientlog:pickFile'),
  updateHotkeys: (patch) => ipcRenderer.invoke('hotkeys:update', patch),

  // Window & Overlay Controls
  minimize: () => ipcRenderer.invoke('window:minimize'),
  close: () => ipcRenderer.invoke('window:close'),
  setMode: (mode) => ipcRenderer.invoke('window:setMode', mode),
  toggleMini: () => ipcRenderer.invoke('window:toggleMini'),
  toggleClickThrough: () => ipcRenderer.invoke('window:toggleClickThrough'),
  setOpacity: (val) => ipcRenderer.invoke('window:setOpacity', val),

  // Clipboard
  copyText: (text) => ipcRenderer.invoke('clipboard:copy', text),
  inspectClipboard: () => ipcRenderer.invoke('clipboard:inspectNow'),

  // Live Market & Engines
  getLeagues: (forceRefresh) => ipcRenderer.invoke('market:getLeagues', forceRefresh),
  getApiHealth: () => ipcRenderer.invoke('market:getHealth'),
  refreshMarket: (opts) => ipcRenderer.invoke('market:refresh', opts),
  scanArbitrage: (opts) => ipcRenderer.invoke('market:scanArbitrage', opts),
  findBridges: (opts) => ipcRenderer.invoke('market:findBridges', opts),
  scanRecipes: (opts) => ipcRenderer.invoke('market:scanRecipes', opts),
  scanSpreads: (opts) => ipcRenderer.invoke('market:scanSpreads', opts),
  getOverview: (opts) => ipcRenderer.invoke('market:getOverview', opts),
  getItemHistory: (opts) => ipcRenderer.invoke('market:getItemHistory', opts),
  getHeatmap: (opts) => ipcRenderer.invoke('market:getHeatmap', opts),
  getMomentum: (forceRefresh) => ipcRenderer.invoke('market:getMomentum', forceRefresh),
  compareStandard: (opts) => ipcRenderer.invoke('market:compareStandard', opts),
  calculateManualFlip: (params) => ipcRenderer.invoke('calc:manualFlip', params),
  calculateGoldBalance: (params) => ipcRenderer.invoke('calc:goldBalance', params),

  // Push events
  onModeChanged: (cb) => ipcRenderer.on('overlay:mode-changed', (_, data) => cb(data)),
  onClipboardInspected: (cb) => ipcRenderer.on('clipboard:inspected', (_, data) => cb(data)),
  onClipboardHotkey: (cb) => ipcRenderer.on('clipboard:hotkey-triggered', (_, data) => cb(data)),
  onZoneChanged: (cb) => ipcRenderer.on('clientlog:zone', (_, data) => cb(data)),
  onOcrCaptured: (cb) => ipcRenderer.on('ocr:captured', (_, data) => cb(data)),
});
