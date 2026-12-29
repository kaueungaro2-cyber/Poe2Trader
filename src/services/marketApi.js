/**
 * Live PoE 2 Market Data Client (v3.0)
 *
 * New in v3.0:
 *  - Real-time API Health & Latency Diagnostics (poe2scout + poe.ninja)
 *  - Automatic League-Start Fallback to poe.ninja when poe2scout is unavailable
 *  - 7-Day (168h) Hourly & Day-of-Week Heatmap Analyzer (Best Hour to Buy vs Sell)
 *  - Short-Term Momentum Scanner (1h / 6h / 24h)
 *
 * 100% GGG ToS Compliant: strictly read-only public community APIs with caching.
 */

const USER_AGENT = 'ExileVault-PoE2-Overlay/3.0 (GGG-Compliant Read-Only Market Analyzer)';
const POE2SCOUT_BASE = 'https://api.poe2scout.com/poe2';
const POENINJA_BASE = 'https://poe.ninja/poe2/api';

const CACHE_TTL = {
  leagues: 15 * 60 * 1000,
  categories: 30 * 60 * 1000,
  snapshot: 2 * 60 * 1000,
  standardSnapshot: 15 * 60 * 1000,
  ninja: 5 * 60 * 1000,
  itemHistory: 5 * 60 * 1000,
  heatmap: 15 * 60 * 1000,
  momentum: 6 * 60 * 1000,
};

class MarketApiClient {
  constructor() {
    this.cache = new Map();
    this.inFlight = new Map();
    this.health = {
      poe2scout: { status: 'idle', latencyMs: 0, lastOkAt: null, lastError: null },
      poeNinja: { status: 'idle', latencyMs: 0, lastOkAt: null, lastError: null },
      usingFallback: false,
    };
  }

  getHealth() {
    return this.health;
  }

  async _fetchJson(url, cacheKey, ttlMs, forceRefresh = false, provider = 'poe2scout') {
    const now = Date.now();
    if (!forceRefresh && cacheKey && this.cache.has(cacheKey)) {
      const entry = this.cache.get(cacheKey);
      if (now - entry.ts < ttlMs) {
        return { data: entry.data, fromCache: true, fetchedAt: entry.ts };
      }
    }

    if (cacheKey && this.inFlight.has(cacheKey)) {
      return this.inFlight.get(cacheKey);
    }

    const promise = (async () => {
      const t0 = Date.now();
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 18000);
        const res = await fetch(url, {
          headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
          signal: controller.signal,
        });
        clearTimeout(timeout);

        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        const ts = Date.now();

        if (this.health[provider]) {
          this.health[provider] = {
            status: 'ok',
            latencyMs: ts - t0,
            lastOkAt: ts,
            lastError: null,
          };
        }

        if (cacheKey) this.cache.set(cacheKey, { data, ts });
        return { data, fromCache: false, fetchedAt: ts };
      } catch (err) {
        if (this.health[provider]) {
          this.health[provider] = {
            ...this.health[provider],
            status: 'error',
            latencyMs: Date.now() - t0,
            lastError: err.message,
          };
        }
        throw err;
      } finally {
        if (cacheKey) this.inFlight.delete(cacheKey);
      }
    })();

    if (cacheKey) this.inFlight.set(cacheKey, promise);
    return promise;
  }

  async getLeagues(forceRefresh = false) {
    try {
      const url = `${POE2SCOUT_BASE}/Leagues`;
      const res = await this._fetchJson(url, 'leagues', CACHE_TTL.leagues, forceRefresh, 'poe2scout');
      const list = Array.isArray(res.data) ? res.data : [];
      const sorted = [...list].sort((a, b) => {
        if (a.IsCurrent && !b.IsCurrent) return -1;
        if (!a.IsCurrent && b.IsCurrent) return 1;
        if (a.Value === 'Standard') return -1;
        if (b.Value === 'Standard') return 1;
        return (b.DivinePrice || 0) - (a.DivinePrice || 0);
      });
      return {
        leagues: sorted.map((l) => ({
          name: l.Value,
          shortName: l.ShortName,
          isCurrent: Boolean(l.IsCurrent),
          divinePrice: Number(l.DivinePrice) || 0,
          chaosDivinePrice: Number(l.ChaosDivinePrice) || 0,
        })),
        fetchedAt: res.fetchedAt,
      };
    } catch {
      // Fallback to poe.ninja index-state leagues!
      const res = await this._fetchJson(`${POENINJA_BASE}/data/index-state`, 'ninjaLeagues', CACHE_TTL.leagues, forceRefresh, 'poeNinja');
      const list = Array.isArray(res.data?.economyLeagues) ? res.data.economyLeagues : [];
      return {
        leagues: list.map((l, idx) => ({
          name: l.name,
          shortName: l.url,
          isCurrent: Boolean(l.indexed) || idx === 0,
          divinePrice: 350,
          chaosDivinePrice: 20,
        })),
        fetchedAt: res.fetchedAt,
      };
    }
  }

  async getCategories(leagueName, forceRefresh = false) {
    const enc = encodeURIComponent(leagueName);
    const url = `${POE2SCOUT_BASE}/Leagues/${enc}/Items/Categories`;
    try {
      const res = await this._fetchJson(url, `cats:${leagueName}`, CACHE_TTL.categories, forceRefresh, 'poe2scout');
      return (res.data?.CurrencyCategories || []).map((c) => ({ id: c.ApiId, label: c.Label, icon: c.Icon }));
    } catch {
      return [{ id: 'currency', label: 'Currency', icon: '' }];
    }
  }

  async getExchangeSnapshot(leagueName, forceRefresh = false) {
    const enc = encodeURIComponent(leagueName);
    const res = await this._fetchJson(`${POE2SCOUT_BASE}/Leagues/${enc}/ExchangeSnapshot`, `snapMeta:${leagueName}`, CACHE_TTL.snapshot, forceRefresh, 'poe2scout');
    return res.data;
  }

  async getSnapshotPairs(leagueName, forceRefresh = false, customTtl = CACHE_TTL.snapshot) {
    const enc = encodeURIComponent(leagueName);
    const res = await this._fetchJson(`${POE2SCOUT_BASE}/Leagues/${enc}/SnapshotPairs`, `pairs:${leagueName}`, customTtl, forceRefresh, 'poe2scout');
    return {
      pairs: Array.isArray(res.data) ? res.data : [],
      fetchedAt: res.fetchedAt,
      fromCache: res.fromCache,
    };
  }

  async getNinjaOverview(leagueName, forceRefresh = false) {
    const enc = encodeURIComponent(leagueName);
    const url = `${POENINJA_BASE}/economy/exchange/current/overview?league=${enc}&type=Currency`;
    try {
      const res = await this._fetchJson(url, `ninja:${leagueName}`, CACHE_TTL.ninja, forceRefresh, 'poeNinja');
      return res.data;
    } catch {
      return null;
    }
  }

  /**
   * Improvement #2: Builds synthetic pairs from poe.ninja if poe2scout is down during League Start.
   */
  _synthesizePairsFromNinja(ninjaData) {
    if (!ninjaData || !Array.isArray(ninjaData.lines)) return [];
    const exPerDiv = Number(ninjaData.core?.rates?.exalted) || 350;
    const itemsMeta = new Map();
    for (const ci of ninjaData.items || []) itemsMeta.set(ci.id, ci);
    for (const ci of ninjaData.core?.items || []) itemsMeta.set(ci.id, ci);

    const divItem = {
      CurrencyItemId: 14, ItemId: 291, ApiId: 'divine', Text: 'Divine Orb', CategoryApiId: 'currency',
      IconUrl: itemsMeta.get('divine')?.image || '',
    };
    const exItem = {
      CurrencyItemId: 13, ItemId: 290, ApiId: 'exalted', Text: 'Exalted Orb', CategoryApiId: 'currency',
      IconUrl: itemsMeta.get('exalted')?.image || '',
    };

    const synthetic = [];
    let pid = 900000;
    // Divine <-> Exalted
    synthetic.push({
      CurrencyExchangeSnapshotPairId: ++pid,
      Volume: 500000,
      CurrencyOne: divItem,
      CurrencyTwo: exItem,
      CurrencyOneData: { ValueTraded: 500000, RelativePrice: exPerDiv, StockValue: 150000, VolumeTraded: Math.round(500000 / exPerDiv), HighestStock: 400 },
      CurrencyTwoData: { ValueTraded: 500000, RelativePrice: 1, StockValue: 150000, VolumeTraded: 500000, HighestStock: 150000 },
    });

    for (const line of ninjaData.lines) {
      if (!line.id || line.id === 'divine' || line.id === 'exalted') continue;
      const primaryDiv = Number(line.primaryValue) || 0;
      if (primaryDiv <= 0) continue;
      const priceEx = primaryDiv * exPerDiv;
      const volEx = Math.max(200, (Number(line.volumePrimaryValue) || 5) * exPerDiv);
      const volUnits = Math.max(1, Math.round(volEx / priceEx));
      const meta = itemsMeta.get(line.id) || {};
      const cObj = {
        CurrencyItemId: ++pid,
        ItemId: pid,
        ApiId: line.id,
        Text: meta.name || line.id,
        CategoryApiId: 'currency',
        IconUrl: meta.image || '',
      };

      synthetic.push({
        CurrencyExchangeSnapshotPairId: ++pid,
        Volume: volEx,
        CurrencyOne: cObj,
        CurrencyTwo: divItem,
        CurrencyOneData: { ValueTraded: volEx, RelativePrice: priceEx, StockValue: volEx * 0.4, VolumeTraded: volUnits, HighestStock: Math.max(1, Math.round(volUnits * 0.4)) },
        CurrencyTwoData: { ValueTraded: volEx, RelativePrice: exPerDiv, StockValue: volEx * 0.4, VolumeTraded: Math.max(1, Math.round(volEx / exPerDiv)), HighestStock: Math.max(1, Math.round((volEx * 0.4) / exPerDiv)) },
      });
    }
    return synthetic;
  }

  async getItemHistory(leagueName, itemId, logCount = 48, referenceCurrency = 'exalted') {
    const enc = encodeURIComponent(leagueName);
    const url = `${POE2SCOUT_BASE}/Leagues/${enc}/Items/${encodeURIComponent(itemId)}/History?logCount=${logCount}&referenceCurrency=${encodeURIComponent(referenceCurrency)}`;
    const res = await this._fetchJson(url, `hist:${leagueName}:${itemId}:${logCount}:${referenceCurrency}`, CACHE_TTL.itemHistory, false, 'poe2scout');
    const history = Array.isArray(res.data?.PriceHistory) ? res.data.PriceHistory : [];
    const chronological = [...history].sort((a, b) => new Date(a.Time).getTime() - new Date(b.Time).getTime());
    return {
      history: chronological.map((pt) => ({
        time: pt.Time,
        price: Number(pt.Price) || 0,
        quantity: Number(pt.Quantity) || 0,
      })),
      fetchedAt: res.fetchedAt,
    };
  }

  /**
   * Improvement #4: 7-Day (168h) Hourly & Day-of-Week Heatmap
   * Reveals the best local hours of day to BUY cheap vs SELL high.
   */
  async getItemHourlyHeatmap(leagueName, itemId) {
    const cacheKey = `heatmap:${leagueName}:${itemId}`;
    const now = Date.now();
    if (this.cache.has(cacheKey) && now - this.cache.get(cacheKey).ts < CACHE_TTL.heatmap) {
      return this.cache.get(cacheKey).data;
    }

    const { history } = await this.getItemHistory(leagueName, itemId, 168, 'exalted');
    if (history.length < 12) {
      return { valid: false, hours: [], days: [], bestBuyHour: null, bestSellHour: null };
    }

    const overallAvg = history.reduce((s, h) => s + h.price, 0) / history.length;
    const hourBuckets = Array.from({ length: 24 }, (_, h) => ({ hour: h, sum: 0, count: 0 }));
    const dayLabels = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
    const dayBuckets = dayLabels.map((label, d) => ({ day: d, label, sum: 0, count: 0 }));

    for (const pt of history) {
      const dt = new Date(pt.time);
      if (Number.isNaN(dt.getTime()) || pt.price <= 0) continue;
      const h = dt.getHours();
      const d = dt.getDay();
      hourBuckets[h].sum += pt.price;
      hourBuckets[h].count += 1;
      dayBuckets[d].sum += pt.price;
      dayBuckets[d].count += 1;
    }

    const hours = hourBuckets.map((b) => {
      const avg = b.count > 0 ? b.sum / b.count : overallAvg;
      const diffPct = overallAvg > 0 ? ((avg - overallAvg) / overallAvg) * 100 : 0;
      return { hour: b.hour, avg, diffPct, count: b.count };
    });

    const days = dayBuckets.map((b) => {
      const avg = b.count > 0 ? b.sum / b.count : overallAvg;
      const diffPct = overallAvg > 0 ? ((avg - overallAvg) / overallAvg) * 100 : 0;
      return { day: b.day, label: b.label, avg, diffPct, count: b.count };
    });

    const populatedHours = hours.filter((h) => h.count > 0);
    const bestBuyHour = [...populatedHours].sort((a, b) => a.diffPct - b.diffPct)[0] || null;
    const bestSellHour = [...populatedHours].sort((a, b) => b.diffPct - a.diffPct)[0] || null;

    const result = {
      valid: true,
      sampleCount: history.length,
      overallAvg,
      hours,
      days,
      bestBuyHour,
      bestSellHour,
    };

    this.cache.set(cacheKey, { data: result, ts: now });
    return result;
  }

  async getShortTermMomentum(leagueName, candidateItems, forceRefresh = false) {
    const cacheKey = `momentum:${leagueName}`;
    const now = Date.now();
    if (!forceRefresh && this.cache.has(cacheKey)) {
      const cached = this.cache.get(cacheKey);
      if (now - cached.ts < CACHE_TTL.momentum) {
        return { items: cached.data, fetchedAt: cached.ts, fromCache: true };
      }
    }

    const targets = candidateItems.slice(0, 26);
    const results = [];
    const concurrency = 4;

    for (let i = 0; i < targets.length; i += concurrency) {
      const batch = targets.slice(i, i + concurrency);
      const batchRes = await Promise.all(
        batch.map(async (it) => {
          try {
            const { history } = await this.getItemHistory(leagueName, it.itemId, 26, 'exalted');
            if (history.length < 3) return null;

            const latest = history[history.length - 1].price;
            const prev1h = history[Math.max(0, history.length - 2)].price;
            const prev6h = history[Math.max(0, history.length - 7)].price;
            const prev24h = history[0].price;

            const chg1h = prev1h > 0 ? ((latest - prev1h) / prev1h) * 100 : 0;
            const chg6h = prev6h > 0 ? ((latest - prev6h) / prev6h) * 100 : 0;
            const chg24h = prev24h > 0 ? ((latest - prev24h) / prev24h) * 100 : 0;

            const prices = history.map((h) => h.price);
            const min24h = Math.min(...prices);
            const max24h = Math.max(...prices);
            const rangePos = max24h > min24h ? ((latest - min24h) / (max24h - min24h)) * 100 : 50;

            let signal = { code: 'neutral', label: 'Lateral', color: '#9aa4b8' };
            if (chg24h <= -7 || (chg6h <= -4 && rangePos <= 25)) {
              signal = { code: 'dip', label: '🟢 BUY THE DIP', color: '#22c55e' };
            } else if (chg6h >= 6 && chg1h >= 0.5) {
              signal = { code: 'breakout', label: '🔥 BREAKOUT / ALTA', color: '#f59e0b' };
            } else if (chg24h >= 14 && rangePos >= 88) {
              signal = { code: 'sellhigh', label: '💰 VENDER NO TOPO', color: '#60a5fa' };
            } else if (chg6h <= -2.5) {
              signal = { code: 'cooling', label: '🟡 RECUANDO', color: '#eab308' };
            }

            return {
              apiId: it.apiId,
              itemId: it.itemId,
              name: it.text,
              iconUrl: it.iconUrl,
              category: it.category,
              priceEx: it.priceEx,
              priceDiv: it.priceDiv,
              totalVolumeEx: it.totalVolumeEx,
              chg1h,
              chg6h,
              chg24h,
              min24h,
              max24h,
              rangePos,
              signal,
              spark: prices.slice(-16),
            };
          } catch {
            return null;
          }
        })
      );
      for (const r of batchRes) if (r) results.push(r);
    }

    results.sort((a, b) => Math.abs(b.chg6h) + Math.abs(b.chg24h) * 0.5 - (Math.abs(a.chg6h) + Math.abs(a.chg24h) * 0.5));
    const ts = Date.now();
    this.cache.set(cacheKey, { data: results, ts });
    return { items: results, fetchedAt: ts, fromCache: false };
  }

  async fetchFullMarketData(leagueName, forceRefresh = false) {
    this.health.usingFallback = false;
    try {
      const [pairsRes, snapshotMeta, categories, ninjaData] = await Promise.all([
        this.getSnapshotPairs(leagueName, forceRefresh),
        this.getExchangeSnapshot(leagueName, forceRefresh).catch(() => null),
        this.getCategories(leagueName, forceRefresh),
        this.getNinjaOverview(leagueName, forceRefresh),
      ]);

      return {
        leagueName,
        pairs: pairsRes.pairs,
        snapshotMeta,
        categories,
        ninjaData,
        fetchedAt: pairsRes.fetchedAt,
        fromCache: pairsRes.fromCache,
        usingFallback: false,
        health: this.getHealth(),
      };
    } catch (scoutErr) {
      // Automatic fallback to poe.ninja!
      const ninjaData = await this.getNinjaOverview(leagueName, forceRefresh);
      if (!ninjaData) {
        throw new Error(`Ambas as APIs indisponíveis (poe2scout: ${scoutErr.message})`);
      }
      this.health.usingFallback = true;
      return {
        leagueName,
        pairs: this._synthesizePairsFromNinja(ninjaData),
        snapshotMeta: null,
        categories: [{ id: 'currency', label: 'Currency', icon: '' }],
        ninjaData,
        fetchedAt: Date.now(),
        fromCache: false,
        usingFallback: true,
        health: this.getHealth(),
      };
    }
  }

  async fetchStandardMarketData() {
    const pairsRes = await this.getSnapshotPairs('Standard', false, CACHE_TTL.standardSnapshot);
    return {
      leagueName: 'Standard',
      pairs: pairsRes.pairs,
      snapshotMeta: null,
      categories: [],
      ninjaData: null,
      fetchedAt: pairsRes.fetchedAt,
    };
  }
}

module.exports = { MarketApiClient };
