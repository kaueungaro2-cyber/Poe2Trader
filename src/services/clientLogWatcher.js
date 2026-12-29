/**
 * Passive Read-Only Path of Exile 2 Client.txt Zone Watcher
 *
 * 100% GGG ToS Compliant:
 * - Strictly read-only file tailing on local `logs/Client.txt` (same method used by
 *   Exiled Exchange 2, Awakened PoE Trade, and PoE Lurker).
 * - Never touches game memory, never injects DLLs, never sends game inputs.
 */

const fs = require('fs');
const path = require('path');

const COMMON_CLIENT_TXT_PATHS = [
  'C:\\Program Files (x86)\\Steam\\steamapps\\common\\Path of Exile 2\\logs\\Client.txt',
  'C:\\Program Files\\Steam\\steamapps\\common\\Path of Exile 2\\logs\\Client.txt',
  'D:\\SteamLibrary\\steamapps\\common\\Path of Exile 2\\logs\\Client.txt',
  'E:\\SteamLibrary\\steamapps\\common\\Path of Exile 2\\logs\\Client.txt',
  'F:\\SteamLibrary\\steamapps\\common\\Path of Exile 2\\logs\\Client.txt',
  'C:\\Program Files (x86)\\Grinding Gear Games\\Path of Exile 2\\logs\\Client.txt',
  'C:\\Program Files\\Grinding Gear Games\\Path of Exile 2\\logs\\Client.txt',
  'D:\\Games\\Path of Exile 2\\logs\\Client.txt',
];

// Hideouts, Towns & Safe Trade Hubs (EN + PT-BR)
const SAFE_HUB_PATTERNS = [
  /hideout/i,
  /ref[uú]gio/i,
  /kingsmarch/i,
  /clearfell encampment/i,
  /acampamento/i,
  /ardura caravan/i,
  /caravana/i,
  /ziggurat encampment/i,
  /ziggurat refuge/i,
  /encampment/i,
  /monastery/i,
  /karui shores/i,
];

function detectClientTxtPath() {
  for (const p of COMMON_CLIENT_TXT_PATHS) {
    try {
      if (fs.existsSync(p)) return p;
    } catch {
      // ignore access errors
    }
  }
  return '';
}

function isSafeTradeHub(zoneName) {
  if (!zoneName) return false;
  return SAFE_HUB_PATTERNS.some((rx) => rx.test(zoneName));
}

function parseZoneLine(line) {
  // EN: "2026/12/28 19:05:12 ... : You have entered Limestone Hideout."
  // PT-BR: "2026/12/28 19:05:12 ... : Você entrou em Refúgio..."
  const en = line.match(/:\s*You have entered (.+)\.\s*$/i);
  if (en) return en[1].trim();

  const pt = line.match(/:\s*Voc[êe] entrou (?:em|na|no) (.+)\.\s*$/i);
  if (pt) return pt[1].trim();

  return null;
}

class ClientLogWatcher {
  constructor(onZoneChange) {
    this.onZoneChange = onZoneChange;
    this.filePath = '';
    this.offset = 0;
    this.timer = null;
    this.lastZone = null;
  }

  start(customPath = '') {
    this.stop();
    const target = customPath && fs.existsSync(customPath) ? customPath : detectClientTxtPath();
    if (!target) {
      return { active: false, path: '', reason: 'Client.txt não encontrado automaticamente' };
    }

    this.filePath = target;
    try {
      const stat = fs.statSync(this.filePath);
      // Start tailing from current EOF so we don't replay old log history
      this.offset = stat.size;
    } catch (err) {
      return { active: false, path: target, reason: err.message };
    }

    this.timer = setInterval(() => this._poll(), 1500);
    return { active: true, path: this.filePath };
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  _poll() {
    if (!this.filePath) return;
    try {
      const stat = fs.statSync(this.filePath);
      if (stat.size < this.offset) {
        // Log rotated / truncated
        this.offset = 0;
      }
      if (stat.size === this.offset) return;

      const bytesToRead = Math.min(stat.size - this.offset, 65536);
      const buffer = Buffer.alloc(bytesToRead);
      const fd = fs.openSync(this.filePath, 'r');
      try {
        fs.readSync(fd, buffer, 0, bytesToRead, this.offset);
      } finally {
        fs.closeSync(fd);
      }
      this.offset += bytesToRead;

      const chunk = buffer.toString('utf8');
      const lines = chunk.split(/\r?\n/);
      let latestZone = null;
      for (const line of lines) {
        const z = parseZoneLine(line);
        if (z) latestZone = z;
      }

      if (latestZone && latestZone !== this.lastZone) {
        this.lastZone = latestZone;
        if (typeof this.onZoneChange === 'function') {
          this.onZoneChange({
            zoneName: latestZone,
            isSafeHub: isSafeTradeHub(latestZone),
            timestamp: Date.now(),
          });
        }
      }
    } catch {
      // File may be momentarily locked by PoE 2 — safely retry on next tick
    }
  }
}

module.exports = {
  ClientLogWatcher,
  detectClientTxtPath,
  parseZoneLine,
  isSafeTradeHub,
};
