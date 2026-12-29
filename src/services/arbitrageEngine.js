/**
 * ExileVault v2.0 — Complete PoE 2 Quantitative Currency Engine
 *
 * Includes:
 *  1. Multi-Hop Arbitrage Scanner (3-hop & 4-hop) + Anti-Fake-Spread Consistency Score
 *  2. Gold Budget Optimizer (Knapsack allocation maximizing Divines within Gold + Capital)
 *  3. Smart Stash Liquidation Bridges (Convert Exalted/Chaos <-> Divine via best 2-hop bridge)
 *  4. Recipes, 3-to-1 Reforge Bench & Splinter -> Boss Key Profit Scanner
 *  5. Spread & Passive Market-Making Hunter (Ange Limit Orders)
 *  6. Active Ange Orders Evaluator (Undercut & Fill Detection)
 *  7. Manual Ange Calculator
 */

const { estimateGoldPerUnit, estimateTradeGoldCost, classifyGoldEfficiency } = require('./goldModel');

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function formatAngeRatio(inQty, outQty) {
  if (!inQty || !outQty || !Number.isFinite(inQty) || !Number.isFinite(outQty)) return '—';
  const r = outQty / inQty;
  if (r >= 1) {
    return `1 → ${r >= 100 ? r.toFixed(1) : r >= 10 ? r.toFixed(2) : r.toFixed(3)}`;
  }
  const inv = inQty / outQty;
  return `${inv >= 100 ? inv.toFixed(1) : inv >= 10 ? inv.toFixed(2) : inv.toFixed(3)} → 1`;
}

/**
 * Builds the directed exchange graph & unified market index from live API data.
 */
function buildMarketGraph(rawMarketData, goldOverrides = {}, snapshotHistory = []) {
  const { pairs = [], snapshotMeta = null, categories = [], ninjaData = null, leagueName = '', fetchedAt = Date.now() } = rawMarketData;

  const ninjaById = new Map();
  if (ninjaData && Array.isArray(ninjaData.lines)) {
    for (const line of ninjaData.lines) {
      if (line.id) {
        ninjaById.set(line.id.toLowerCase(), {
          primaryValue: Number(line.primaryValue) || 0,
          volumePrimaryValue: Number(line.volumePrimaryValue) || 0,
          change7d: Number(line.sparkline?.totalChange) || 0,
          sparkline: Array.isArray(line.sparkline?.data) ? line.sparkline.data : [],
        });
      }
    }
  }

  const itemsById = {};
  const adjacency = new Map();
  const pairSummaries = [];

  const ensureItem = (cObj, dataObj) => {
    if (!cObj || !cObj.ApiId) return null;
    const id = cObj.ApiId;
    const vol = Number(dataObj?.VolumeTraded) || 0;
    const val = Number(dataObj?.ValueTraded) || 0;
    const stockVal = Number(dataObj?.StockValue) || 0;
    const highStock = Number(dataObj?.HighestStock) || 0;
    const impliedEx = vol > 0 ? val / vol : 0;

    if (!itemsById[id]) {
      const ninja = ninjaById.get(id.toLowerCase());
      itemsById[id] = {
        apiId: id,
        itemId: cObj.ItemId,
        currencyItemId: cObj.CurrencyItemId,
        text: cObj.Text || id,
        category: cObj.CategoryApiId || 'currency',
        iconUrl: cObj.IconUrl || '',
        priceEx: impliedEx,
        _priceWeight: vol > 0 ? val : 0,
        _weightedPriceSum: vol > 0 ? impliedEx * val : 0,
        totalVolumeEx: 0,
        totalVolumeUnits: 0,
        totalStockEx: 0,
        maxStockUnits: 0,
        pairCount: 0,
        change7d: ninja ? ninja.change7d : null,
        sparkline: ninja ? ninja.sparkline : null,
      };
    }

    const it = itemsById[id];
    if (vol > 0 && impliedEx > 0) {
      it._weightedPriceSum += impliedEx * val;
      it._priceWeight += val;
      it.priceEx = it._weightedPriceSum / it._priceWeight;
    }
    it.totalVolumeEx += val;
    it.totalVolumeUnits += vol;
    it.totalStockEx += stockVal;
    it.maxStockUnits = Math.max(it.maxStockUnits, highStock);
    it.pairCount += 1;
    return it;
  };

  for (const p of pairs) {
    ensureItem(p.CurrencyOne, p.CurrencyOneData);
    ensureItem(p.CurrencyTwo, p.CurrencyTwoData);
  }

  if (itemsById.exalted) {
    itemsById.exalted.priceEx = 1.0;
  }

  const divinePriceEx = itemsById.divine?.priceEx || ninjaData?.core?.rates?.exalted || 350;
  const chaosPriceEx = itemsById.chaos?.priceEx || (divinePriceEx / (ninjaData?.core?.rates?.chaos || 20));
  const chaosPerDivine = chaosPriceEx > 0 ? divinePriceEx / chaosPriceEx : 20;

  for (const it of Object.values(itemsById)) {
    delete it._priceWeight;
    delete it._weightedPriceSum;
    it.priceDiv = divinePriceEx > 0 ? it.priceEx / divinePriceEx : 0;
    it.turnoverRatio = it.totalStockEx > 0 ? it.totalVolumeEx / it.totalStockEx : 0;
    it.estGoldPerUnit = estimateGoldPerUnit(it, goldOverrides);
    it.pumpRisk = assessItemPumpRisk(it);
  }

  // Build historical median rate lookup from rolling local snapshots for anti-fake-spread consistency
  const leagueHistory = (snapshotHistory || []).filter((s) => s.leagueName === leagueName);
  const currentRatesSample = {};

  const addEdge = (fromId, toId, fromData, toData, pairId) => {
    const volFrom = Number(fromData?.VolumeTraded) || 0;
    const volTo = Number(toData?.VolumeTraded) || 0;
    const valFrom = Number(fromData?.ValueTraded) || 0;
    const valTo = Number(toData?.ValueTraded) || 0;
    const stockToUnits = Number(toData?.HighestStock) || 0;
    const stockToEx = Number(toData?.StockValue) || 0;
    const stockFromEx = Number(fromData?.StockValue) || 0;

    if (volFrom <= 0 || volTo <= 0) return;

    const rate = volTo / volFrom;
    if (!Number.isFinite(rate) || rate <= 0) return;

    const fromItem = itemsById[fromId];
    const toItem = itemsById[toId];
    if (!fromItem || !toItem) return;

    const volumeEx = Math.min(valFrom, valTo);
    const pairStockEx = Math.min(stockFromEx, stockToEx);
    const fairRate = toItem.priceEx > 0 ? fromItem.priceEx / toItem.priceEx : rate;
    const edgeAdvantagePct = fairRate > 0 ? ((rate / fairRate) - 1) * 100 : 0;

    // Store liquid edge rates for rolling history consistency check
    const edgeKey = `${fromId}>${toId}`;
    if (volumeEx >= 1000) {
      currentRatesSample[edgeKey] = Number(rate.toPrecision(5));
    }

    // Consistency calculation: compare against historical snapshots + volume-to-stock ratio
    let histDriftPct = null;
    if (leagueHistory.length >= 2) {
      const histRates = leagueHistory.map((h) => h.rates?.[edgeKey]).filter((v) => typeof v === 'number' && v > 0);
      if (histRates.length >= 2) {
        const avgHist = histRates.reduce((a, b) => a + b, 0) / histRates.length;
        histDriftPct = Math.abs((rate - avgHist) / avgHist) * 100;
      }
    }

    const edge = {
      pairId,
      fromId,
      toId,
      rate,
      fairRate,
      edgeAdvantagePct,
      volumeEx,
      fromVolumeUnits: volFrom,
      toVolumeUnits: volTo,
      targetStockUnits: stockToUnits,
      targetStockEx: stockToEx,
      pairStockEx,
      histDriftPct,
    };

    if (!adjacency.has(fromId)) adjacency.set(fromId, []);
    adjacency.get(fromId).push(edge);
    pairSummaries.push(edge);
  };

  for (const p of pairs) {
    const id1 = p.CurrencyOne?.ApiId;
    const id2 = p.CurrencyTwo?.ApiId;
    if (!id1 || !id2 || id1 === id2) continue;
    addEdge(id1, id2, p.CurrencyOneData, p.CurrencyTwoData, p.CurrencyExchangeSnapshotPairId);
    addEdge(id2, id1, p.CurrencyTwoData, p.CurrencyOneData, p.CurrencyExchangeSnapshotPairId);
  }

  for (const edges of adjacency.values()) {
    edges.sort((a, b) => b.volumeEx - a.volumeEx);
  }

  return {
    leagueName,
    fetchedAt,
    snapshotEpoch: snapshotMeta?.Epoch || null,
    totalMarketVolumeEx: Number(snapshotMeta?.Volume) || 0,
    totalMarketCapEx: Number(snapshotMeta?.MarketCap) || 0,
    divinePriceEx,
    chaosPriceEx,
    chaosPerDivine,
    categories,
    itemsById,
    adjacency,
    pairSummaries,
    pairCount: pairs.length,
    itemCount: Object.keys(itemsById).length,
    currentRatesSample,
  };
}

/**
 * Evaluates a candidate arbitrage cycle with Gold Budget, Anti-Fake-Spread Consistency & Safety Score.
 */
function evaluateCycle(edges, graph, options) {
  const {
    baseCurrency = 'divine',
    capital = 10,
    goldBudget = 250000,
    slippagePctPerHop = 0.25,
    goldValueExPer10k = 0,
    goldOverrides = {},
  } = options;

  const baseItem = graph.itemsById[baseCurrency];
  if (!baseItem || !baseItem.priceEx) return null;

  const slipMult = 1 - clamp(slippagePctPerHop, 0, 10) / 100;
  let currentQty = capital;
  let rawMult = 1;
  let netMult = 1;
  let totalGold = 0;
  let bottleneckVolumeEx = Infinity;
  let bottleneckStockEx = Infinity;
  let maxEdgeDrift = 0;
  let hasHistData = false;
  let minTradesCount = Infinity;

  const steps = [];

  for (const edge of edges) {
    const fromItem = graph.itemsById[edge.fromId];
    const toItem = graph.itemsById[edge.toId];
    const inQty = currentQty;
    const outQty = inQty * edge.rate * slipMult;

    const hopGold = estimateTradeGoldCost(toItem, outQty, goldOverrides);
    totalGold += hopGold;
    rawMult *= edge.rate;
    netMult *= edge.rate * slipMult;

    bottleneckVolumeEx = Math.min(bottleneckVolumeEx, edge.volumeEx);
    bottleneckStockEx = Math.min(bottleneckStockEx, edge.targetStockEx || edge.pairStockEx || 0);
    minTradesCount = Math.min(minTradesCount, edge.fromVolumeUnits, edge.toVolumeUnits);

    if (edge.histDriftPct !== null) {
      hasHistData = true;
      maxEdgeDrift = Math.max(maxEdgeDrift, edge.histDriftPct);
    }

    steps.push({
      fromId: edge.fromId,
      fromName: fromItem.text,
      fromIcon: fromItem.iconUrl,
      fromCategory: fromItem.category,
      toId: edge.toId,
      toName: toItem.text,
      toIcon: toItem.iconUrl,
      toCategory: toItem.category,
      inQty,
      outQty,
      rawRate: edge.rate,
      netRate: edge.rate * slipMult,
      angeRatio: formatAngeRatio(inQty, outQty),
      volumeEx: edge.volumeEx,
      targetStockUnits: edge.targetStockUnits,
      targetStockEx: edge.targetStockEx,
      edgeAdvantagePct: edge.edgeAdvantagePct,
      goldCost: hopGold,
      goldPerUnit: estimateGoldPerUnit(toItem, goldOverrides),
    });

    currentQty = outQty;
  }

  const endQty = currentQty;
  const profitBase = endQty - capital;
  const profitPct = (netMult - 1) * 100;
  const rawProfitPct = (rawMult - 1) * 100;
  const profitEx = profitBase * baseItem.priceEx;
  const profitDiv = graph.divinePriceEx > 0 ? profitEx / graph.divinePriceEx : 0;

  const goldCostEx = (totalGold / 10000) * (Number(goldValueExPer10k) || 0);
  const netProfitAfterGoldEx = profitEx - goldCostEx;
  const netProfitAfterGoldDiv = graph.divinePriceEx > 0 ? netProfitAfterGoldEx / graph.divinePriceEx : 0;
  const exPer10kGold = totalGold > 0 ? (profitEx / totalGold) * 10000 : profitEx > 0 ? 9999 : 0;
  const goldEfficiency = classifyGoldEfficiency(exPer10kGold);

  const maxSafeEx = Math.min(bottleneckVolumeEx * 0.15, Math.max(bottleneckStockEx * 0.4, bottleneckVolumeEx * 0.05));
  const maxSafeBase = baseItem.priceEx > 0 ? maxSafeEx / baseItem.priceEx : 0;

  // Gold Budget Optimizer metrics: how much of this route fits in user's Capital & Gold Budget?
  const goldPerBaseUnit = capital > 0 ? totalGold / capital : totalGold;
  const maxBaseByGold = goldPerBaseUnit > 0 ? goldBudget / goldPerBaseUnit : capital;
  const optimalCapitalBase = Math.max(0, Math.min(capital, maxBaseByGold, maxSafeBase > 0 ? maxSafeBase : capital));
  const scaleRatio = capital > 0 ? optimalCapitalBase / capital : 0;
  const budgetProfitEx = profitEx * scaleRatio;
  const budgetProfitDiv = profitDiv * scaleRatio;
  const budgetGoldUsed = Math.round(totalGold * scaleRatio);

  // Anti-Fake-Spread Consistency Assessment
  let consistency = { tier: 'stable', label: 'Estável', color: '#22c55e', score: 90 };
  if (profitPct > 35 || minTradesCount < 15 || bottleneckStockEx < 400) {
    consistency = { tier: 'spike', label: 'Spike / Vol. Baixo', color: '#ef4444', score: 35 };
  } else if ((hasHistData && maxEdgeDrift > 15) || profitPct > 22 || minTradesCount < 50) {
    consistency = { tier: 'moderate', label: 'Moderada', color: '#eab308', score: 68 };
  } else if (hasHistData && maxEdgeDrift <= 6 && bottleneckVolumeEx >= 15000) {
    consistency = { tier: 'verified', label: 'Consistente ✓', color: '#22c55e', score: 98 };
  }

  const liqScore = clamp((Math.log10(Math.max(10, bottleneckVolumeEx)) - 2) / 3.5, 0, 1) * 32;
  const stockScore = clamp((Math.log10(Math.max(10, bottleneckStockEx)) - 1.5) / 3.2, 0, 1) * 22;
  const goldScore = clamp(exPer10kGold / 60, 0, 1) * 20;
  const consistScore = (consistency.score / 100) * 14;
  const marginQuality = profitPct <= 25
    ? clamp(profitPct / 8, 0.2, 1) * 12
    : clamp(1 - (profitPct - 25) / 80, 0.15, 1) * 12;
  const hopPenalty = edges.length > 3 ? 6 : 0;
  const safetyScore = Math.round(clamp(liqScore + stockScore + goldScore + consistScore + marginQuality - hopPenalty, 1, 99));

  const pathIds = [baseCurrency, ...steps.map((s) => s.toId)];
  const id = pathIds.join('>');

  // Improvement #3: Route-level Pump & Dump / Price-Fix Guard
  let pumpRisk = { level: 'clean', label: '🛡️ Limpo', color: '#22c55e', reason: '' };
  const midItems = steps.slice(0, -1).map((s) => graph.itemsById[s.toId]).filter(Boolean);
  const dangerItem = midItems.find((it) => it.pumpRisk?.level === 'danger');
  const watchItem = midItems.find((it) => it.pumpRisk?.level === 'watch');
  if (dangerItem || profitPct > 40 || (bottleneckStockEx < 600 && profitPct > 18)) {
    pumpRisk = {
      level: 'danger',
      label: '🚨 Alerta Price-Fix',
      color: '#ef4444',
      reason: dangerItem?.pumpRisk?.reason || 'Margem extrema com book raso — valide na Ange antes de comprar!',
    };
  } else if (watchItem || (profitPct > 24 && bottleneckVolumeEx < 12000)) {
    pumpRisk = {
      level: 'watch',
      label: '⚠️ Risco Pump',
      color: '#f59e0b',
      reason: watchItem?.pumpRisk?.reason || 'Spread elevado com liquidez média — prefira ordem limite.',
    };
  }

  return {
    id,
    hops: edges.length,
    baseCurrency,
    baseName: baseItem.text,
    baseIcon: baseItem.iconUrl,
    capital,
    endQty,
    profitBase,
    profitEx,
    profitDiv,
    profitPct,
    rawProfitPct,
    totalGold,
    goldCostEx,
    netProfitAfterGoldEx,
    netProfitAfterGoldDiv,
    exPer10kGold,
    goldEfficiency,
    bottleneckVolumeEx,
    bottleneckStockEx,
    maxSafeEx,
    maxSafeBase,
    optimalCapitalBase,
    budgetProfitEx,
    budgetProfitDiv,
    budgetGoldUsed,
    consistency,
    pumpRisk,
    safetyScore,
    steps,
    pathNames: pathIds.map((pid) => graph.itemsById[pid]?.text || pid),
  };
}

/**
 * Finds profitable 3-hop & 4-hop loops + computes optimal Gold Budget allocation plan.
 */
function findArbitrageLoops(graph, rawOptions = {}) {
  const options = {
    baseCurrency: rawOptions.baseCurrency || 'divine',
    capital: Math.max(0.1, Number(rawOptions.capital) || 10),
    goldBudget: Math.max(1000, Number(rawOptions.goldBudget) || 250000),
    maxHops: Number(rawOptions.maxHops) === 4 ? 4 : 3,
    minVolumeEx: Math.max(0, Number(rawOptions.minVolumeEx ?? 1500)),
    minStockEx: Math.max(0, Number(rawOptions.minStockEx ?? 500)),
    minProfitPct: Number(rawOptions.minProfitPct ?? 0.5),
    maxProfitPct: Number(rawOptions.maxProfitPct ?? 60),
    slippagePctPerHop: Number(rawOptions.slippagePctPerHop ?? 0.25),
    goldValueExPer10k: Number(rawOptions.goldValueExPer10k ?? 0),
    categories: Array.isArray(rawOptions.categories) ? rawOptions.categories : [],
    sortBy: rawOptions.sortBy || 'score',
    limit: Math.min(100, Number(rawOptions.limit) || 45),
    goldOverrides: rawOptions.goldOverrides || {},
  };

  const base = options.baseCurrency;
  const allowedCats = options.categories.length > 0 ? new Set(options.categories) : null;

  const isEdgeAllowed = (edge) => {
    if (edge.volumeEx < options.minVolumeEx) return false;
    if (edge.targetStockEx < options.minStockEx) return false;
    if (allowedCats) {
      const toCat = graph.itemsById[edge.toId]?.category;
      if (edge.toId !== base && !allowedCats.has(toCat)) return false;
    }
    return true;
  };

  const toBaseMap = new Map();
  for (const [nodeId, edges] of graph.adjacency.entries()) {
    if (nodeId === base) continue;
    const backEdge = edges.find((e) => e.toId === base && isEdgeAllowed(e));
    if (backEdge) toBaseMap.set(nodeId, backEdge);
  }

  const startEdges = (graph.adjacency.get(base) || []).filter(isEdgeAllowed);
  const results = [];
  const seen = new Set();

  // 3-Hop (Triangular)
  for (const e1 of startEdges) {
    const nodeA = e1.toId;
    const aEdges = (graph.adjacency.get(nodeA) || []).filter(
      (e) => e.toId !== base && e.toId !== nodeA && isEdgeAllowed(e)
    );
    for (const e2 of aEdges) {
      const nodeB = e2.toId;
      const e3 = toBaseMap.get(nodeB);
      if (!e3) continue;

      const grossMult = e1.rate * e2.rate * e3.rate;
      const netApproxPct = (grossMult * Math.pow(1 - options.slippagePctPerHop / 100, 3) - 1) * 100;
      if (netApproxPct < options.minProfitPct || netApproxPct > options.maxProfitPct) continue;

      const evaluated = evaluateCycle([e1, e2, e3], graph, options);
      if (evaluated && !seen.has(evaluated.id)) {
        seen.add(evaluated.id);
        results.push(evaluated);
      }
    }
  }

  // Optional 4-Hop (Quadrangular)
  if (options.maxHops >= 4) {
    const topStart = startEdges.slice(0, 45);
    for (const e1 of topStart) {
      const nodeA = e1.toId;
      const aEdges = (graph.adjacency.get(nodeA) || [])
        .filter((e) => e.toId !== base && e.toId !== nodeA && isEdgeAllowed(e))
        .sort((a, b) => b.edgeAdvantagePct - a.edgeAdvantagePct)
        .slice(0, 20);

      for (const e2 of aEdges) {
        const nodeB = e2.toId;
        const bEdges = (graph.adjacency.get(nodeB) || [])
          .filter((e) => e.toId !== base && e.toId !== nodeA && e.toId !== nodeB && isEdgeAllowed(e))
          .sort((a, b) => b.edgeAdvantagePct - a.edgeAdvantagePct)
          .slice(0, 16);

        for (const e3 of bEdges) {
          const nodeC = e3.toId;
          const e4 = toBaseMap.get(nodeC);
          if (!e4) continue;

          const grossMult = e1.rate * e2.rate * e3.rate * e4.rate;
          const netApproxPct = (grossMult * Math.pow(1 - options.slippagePctPerHop / 100, 4) - 1) * 100;
          if (netApproxPct < options.minProfitPct || netApproxPct > options.maxProfitPct) continue;

          const evaluated = evaluateCycle([e1, e2, e3, e4], graph, options);
          if (evaluated && !seen.has(evaluated.id)) {
            seen.add(evaluated.id);
            results.push(evaluated);
          }
        }
      }
    }
  }

  const sorters = {
    score: (a, b) => (b.safetyScore * 10 + Math.min(b.profitPct, 25)) - (a.safetyScore * 10 + Math.min(a.profitPct, 25)),
    goldBudget: (a, b) => b.budgetProfitEx - a.budgetProfitEx,
    profitEx: (a, b) => b.netProfitAfterGoldEx - a.netProfitAfterGoldEx,
    profitPct: (a, b) => b.profitPct - a.profitPct,
    goldEfficiency: (a, b) => b.exPer10kGold - a.exPer10kGold,
    liquidity: (a, b) => b.bottleneckVolumeEx - a.bottleneckVolumeEx,
  };
  results.sort(sorters[options.sortBy] || sorters.score);

  const sliced = results.slice(0, options.limit);

  // Build Greedy Gold-Budget Allocation Plan (top non-overlapping routes fitting Gold Budget + Capital)
  const goldPlan = buildGoldBudgetPlan(results, options.capital, options.goldBudget);

  return { loops: sliced, goldPlan };
}

/**
 * Improvement #1: Multi-Route Gold Budget Optimizer
 * Allocates user's Gold + Capital across up to 3 distinct high-efficiency routes.
 */
function buildGoldBudgetPlan(allLoops, capital, goldBudget) {
  if (!allLoops.length || goldBudget <= 0 || capital <= 0) {
    return { allocations: [], totalProfitDiv: 0, totalProfitEx: 0, totalGoldUsed: 0, goldBudget };
  }

  // Rank candidates by Exalted earned per Gold spent (filtered for safetyScore >= 55)
  const candidates = allLoops
    .filter((l) => l.safetyScore >= 55 && l.totalGold > 0 && l.profitEx > 0)
    .sort((a, b) => b.exPer10kGold - a.exPer10kGold);

  let remainingGold = goldBudget;
  let remainingCap = capital;
  const allocations = [];
  const usedMidNodes = new Set();

  for (const loop of candidates) {
    if (allocations.length >= 3 || remainingGold < 1500 || remainingCap <= 0.05) break;
    // Avoid overlapping intermediate currency across slots
    const midKey = loop.steps.slice(0, -1).map((s) => s.toId).join('|');
    if (usedMidNodes.has(midKey)) continue;

    const goldPerUnitBase = loop.totalGold / loop.capital;
    const maxByGold = goldPerUnitBase > 0 ? remainingGold / goldPerUnitBase : remainingCap;
    const allocCap = Math.min(remainingCap, maxByGold, loop.maxSafeBase > 0 ? loop.maxSafeBase : remainingCap);

    if (allocCap <= 0.05) continue;
    const ratio = allocCap / loop.capital;
    const estProfitDiv = loop.profitDiv * ratio;
    const estProfitEx = loop.profitEx * ratio;
    const goldUsed = Math.round(loop.totalGold * ratio);

    if (estProfitEx < 5) continue;

    usedMidNodes.add(midKey);
    remainingGold -= goldUsed;
    remainingCap -= allocCap;

    allocations.push({
      loopId: loop.id,
      pathNames: loop.pathNames,
      baseName: loop.baseName,
      allocatedCapital: allocCap,
      profitPct: loop.profitPct,
      estProfitDiv,
      estProfitEx,
      goldUsed,
      exPer10kGold: loop.exPer10kGold,
      safetyScore: loop.safetyScore,
    });
  }

  return {
    allocations,
    totalProfitDiv: allocations.reduce((s, a) => s + a.estProfitDiv, 0),
    totalProfitEx: allocations.reduce((s, a) => s + a.estProfitEx, 0),
    totalGoldUsed: allocations.reduce((s, a) => s + a.goldUsed, 0),
    goldBudget,
  };
}

/**
 * Improvement #2: Smart Stash Liquidation Bridge
 * Finds 2-hop bridges (From -> BridgeItem -> To) that outperform Direct Swap (From -> To).
 */
function findConversionBridges(graph, rawOptions = {}) {
  const fromId = rawOptions.fromId || 'exalted';
  const toId = rawOptions.toId || 'divine';
  const amount = Math.max(1, Number(rawOptions.amount) || 1000);
  const slippagePct = Number(rawOptions.slippagePct ?? 0.25);
  const minVolumeEx = Math.max(0, Number(rawOptions.minVolumeEx ?? 2000));
  const goldOverrides = rawOptions.goldOverrides || {};

  const fromItem = graph.itemsById[fromId];
  const toItem = graph.itemsById[toId];
  if (!fromItem || !toItem || fromId === toId) {
    return { direct: null, bridges: [] };
  }

  const slipMult = 1 - clamp(slippagePct, 0, 10) / 100;
  const fromEdges = graph.adjacency.get(fromId) || [];
  const directEdge = fromEdges.find((e) => e.toId === toId);

  let direct = null;
  if (directEdge) {
    const outQty = amount * directEdge.rate * slipMult;
    const goldCost = estimateTradeGoldCost(toItem, outQty, goldOverrides);
    direct = {
      fromId,
      fromName: fromItem.text,
      fromIcon: fromItem.iconUrl,
      toId,
      toName: toItem.text,
      toIcon: toItem.iconUrl,
      inQty: amount,
      outQty,
      rate: directEdge.rate * slipMult,
      angeRatio: formatAngeRatio(amount, outQty),
      goldCost,
      volumeEx: directEdge.volumeEx,
    };
  } else {
    // Fallback implied direct value
    const impliedRate = toItem.priceEx > 0 ? fromItem.priceEx / toItem.priceEx : 0;
    const outQty = amount * impliedRate * slipMult;
    direct = {
      fromId,
      fromName: fromItem.text,
      fromIcon: fromItem.iconUrl,
      toId,
      toName: toItem.text,
      toIcon: toItem.iconUrl,
      inQty: amount,
      outQty,
      rate: impliedRate * slipMult,
      angeRatio: formatAngeRatio(amount, outQty),
      goldCost: estimateTradeGoldCost(toItem, outQty, goldOverrides),
      volumeEx: 0,
      implied: true,
    };
  }

  const bridges = [];
  for (const e1 of fromEdges) {
    const midId = e1.toId;
    if (midId === toId || midId === fromId) continue;
    if (e1.volumeEx < minVolumeEx) continue;

    const midEdges = graph.adjacency.get(midId) || [];
    const e2 = midEdges.find((e) => e.toId === toId && e.volumeEx >= minVolumeEx);
    if (!e2) continue;

    const midItem = graph.itemsById[midId];
    const midQty = amount * e1.rate * slipMult;
    const finalQty = midQty * e2.rate * slipMult;

    const extraQty = finalQty - direct.outQty;
    const gainPct = direct.outQty > 0 ? (extraQty / direct.outQty) * 100 : 0;
    if (gainPct <= 0.3 || gainPct > 80) continue;

    const gold1 = estimateTradeGoldCost(midItem, midQty, goldOverrides);
    const gold2 = estimateTradeGoldCost(toItem, finalQty, goldOverrides);
    const totalGold = gold1 + gold2;
    const extraEx = extraQty * toItem.priceEx;
    const extraDiv = graph.divinePriceEx > 0 ? extraEx / graph.divinePriceEx : 0;
    const extraGoldOverDirect = Math.max(1, totalGold - direct.goldCost);
    const exPer10kExtraGold = (extraEx / extraGoldOverDirect) * 10000;

    bridges.push({
      id: `bridge:${fromId}>${midId}>${toId}`,
      bridgeId: midId,
      bridgeName: midItem.text,
      bridgeIcon: midItem.iconUrl,
      bridgeCategory: midItem.category,
      finalQty,
      extraQty,
      extraEx,
      extraDiv,
      gainPct,
      totalGold,
      goldDelta: totalGold - direct.goldCost,
      exPer10kExtraGold,
      goldEfficiency: classifyGoldEfficiency(exPer10kExtraGold),
      bottleneckVolumeEx: Math.min(e1.volumeEx, e2.volumeEx),
      bottleneckStockEx: Math.min(e1.targetStockEx || 0, e2.targetStockEx || 0),
      steps: [
        {
          fromId,
          fromName: fromItem.text,
          fromIcon: fromItem.iconUrl,
          toId: midId,
          toName: midItem.text,
          toIcon: midItem.iconUrl,
          inQty: amount,
          outQty: midQty,
          angeRatio: formatAngeRatio(amount, midQty),
          goldCost: gold1,
          goldPerUnit: estimateGoldPerUnit(midItem, goldOverrides),
          targetStockUnits: e1.targetStockUnits,
          targetStockEx: e1.targetStockEx,
        },
        {
          fromId: midId,
          fromName: midItem.text,
          fromIcon: midItem.iconUrl,
          toId,
          toName: toItem.text,
          toIcon: toItem.iconUrl,
          inQty: midQty,
          outQty: finalQty,
          angeRatio: formatAngeRatio(midQty, finalQty),
          goldCost: gold2,
          goldPerUnit: estimateGoldPerUnit(toItem, goldOverrides),
          targetStockUnits: e2.targetStockUnits,
          targetStockEx: e2.targetStockEx,
        },
      ],
    });
  }

  bridges.sort((a, b) => b.gainPct * Math.log10(Math.max(10, b.bottleneckVolumeEx)) - a.gainPct * Math.log10(Math.max(10, a.bottleneckVolumeEx)));
  return { direct, bridges: bridges.slice(0, 30) };
}

/**
 * Improvement #3: Recipes, 3-to-1 Reforging Bench & Splinter -> Boss Key Scanner
 */
function scanRecipesAndUpgrades(graph, rawOptions = {}) {
  const goldOverrides = rawOptions.goldOverrides || {};
  const minVolumeEx = Math.max(0, Number(rawOptions.minVolumeEx ?? 300));
  const items = graph.itemsById;
  const recipes = [];

  const addRecipe = (type, label, inputId, inputQty, outputId, outputQty = 1) => {
    const inp = items[inputId];
    const out = items[outputId];
    if (!inp || !out || !inp.priceEx || !out.priceEx) return;
    if (inp.totalVolumeEx < minVolumeEx || out.totalVolumeEx < minVolumeEx) return;

    const totalCostEx = inp.priceEx * inputQty;
    const totalRevEx = out.priceEx * outputQty;
    const profitEx = totalRevEx - totalCostEx;
    const profitPct = totalCostEx > 0 ? (profitEx / totalCostEx) * 100 : 0;
    const profitDiv = graph.divinePriceEx > 0 ? profitEx / graph.divinePriceEx : 0;

    // Gold to buy `inputQty` of input on Ange + sell `outputQty` for Divine/Exalted
    const buyGold = estimateTradeGoldCost(inp, inputQty, goldOverrides);
    const sellGold = out.priceEx >= graph.divinePriceEx
      ? estimateTradeGoldCost(items.divine, out.priceDiv * outputQty, goldOverrides)
      : estimateTradeGoldCost(items.chaos, (out.priceEx / (graph.chaosPriceEx || 15)) * outputQty, goldOverrides);
    const totalGold = buyGold + sellGold;
    const exPer10kGold = totalGold > 0 ? (profitEx / totalGold) * 10000 : 0;

    recipes.push({
      id: `rec:${inputId}>${outputId}`,
      type,
      label,
      inputId,
      inputName: inp.text,
      inputIcon: inp.iconUrl,
      inputQty,
      inputUnitEx: inp.priceEx,
      outputId,
      outputName: out.text,
      outputIcon: out.iconUrl,
      outputQty,
      outputUnitEx: out.priceEx,
      totalCostEx,
      totalRevEx,
      profitEx,
      profitDiv,
      profitPct,
      totalGold,
      exPer10kGold,
      goldEfficiency: classifyGoldEfficiency(exPer10kGold),
      minVolumeEx: Math.min(inp.totalVolumeEx, out.totalVolumeEx),
    });
  };

  // A) Splinters -> Boss Keys (300 -> 1)
  addRecipe('boss-key', '300x Splinters → Boss Key', 'breach-splinter', 300, 'breachstone', 1);
  addRecipe('boss-key', '300x Splinters → Boss Key', 'simulacrum-splinter', 300, 'simulacrum', 1);

  // B) Currency Shards (10 -> 1)
  addRecipe('shard', '10x Shards → Orb', 'transmutation-shard', 10, 'transmute', 1);
  addRecipe('shard', '10x Shards → Orb', 'regal-shard', 10, 'regal', 1);
  addRecipe('shard', '10x Shards → Orb', 'chance-shard', 10, 'chance', 1);

  // C) Delirium Liquid Emotions 3-to-1 Reforge Ladder
  const deliriumLadder = [
    'diluted-liquid-ire',
    'diluted-liquid-guilt',
    'diluted-liquid-greed',
    'liquid-paranoia',
    'liquid-envy',
    'liquid-disgust',
    'liquid-despair',
    'potent-liquid-ferocity',
    'potent-liquid-contempt',
    'potent-liquid-melancholy',
    'concentrated-liquid-fear',
    'concentrated-liquid-suffering',
    'concentrated-liquid-isolation',
  ];
  for (let i = 0; i < deliriumLadder.length - 1; i++) {
    addRecipe('delirium-3to1', 'Reforge 3→1 Delirium', deliriumLadder[i], 3, deliriumLadder[i + 1], 1);
    addRecipe('delirium-3to1', 'Reforge 3→1 Ancient Delirium', `ancient-${deliriumLadder[i]}`, 3, `ancient-${deliriumLadder[i + 1]}`, 1);
  }

  // D) Dynamic 3-to-1 Reforge Bench Upgrades (strictly valid in-game tiers: Lesser -> Normal -> Greater)
  for (const id of Object.keys(items)) {
    // Essences: 3x Lesser -> Normal, 3x Normal -> Greater (Perfect Essences are drop/vaaled only)
    if (id.startsWith('lesser-essence-of-')) {
      const base = id.replace('lesser-', '');
      if (items[base]) addRecipe('essence-3to1', 'Reforge 3→1 Essence', id, 3, base, 1);
    } else if (id.startsWith('essence-of-')) {
      const greater = `greater-${id}`;
      if (items[greater]) addRecipe('essence-3to1', 'Reforge 3→1 Essence', id, 3, greater, 1);
    }

    // Runes: 3x Lesser -> Normal, 3x Normal -> Greater
    if (id.startsWith('lesser-') && id.endsWith('-rune')) {
      const base = id.replace('lesser-', '');
      if (items[base]) addRecipe('rune-3to1', 'Reforge 3→1 Rune', id, 3, base, 1);
    } else if (id.endsWith('-rune') && !id.startsWith('greater-') && !id.startsWith('perfect-') && !id.startsWith('lesser-')) {
      const greater = `greater-${id}`;
      if (items[greater]) addRecipe('rune-3to1', 'Reforge 3→1 Rune', id, 3, greater, 1);
    }

    // Catalysts: 3x Catalyst -> Refined Catalyst (if Reforgeable in league)
    if (id.endsWith('-catalyst') && !id.startsWith('refined-')) {
      const refined = `refined-${id}`;
      if (items[refined]) addRecipe('catalyst-3to1', 'Reforge 3→1 Catalyst', id, 3, refined, 1);
    }
  }

  // Sort profitable recipes first, then highest ROI
  recipes.sort((a, b) => {
    if (a.profitEx > 0 && b.profitEx <= 0) return -1;
    if (b.profitEx > 0 && a.profitEx <= 0) return 1;
    return b.profitEx - a.profitEx;
  });

  return recipes;
}

/**
 * Spread & Market-Making Hunter (Ange Limit Order Opportunities)
 */
function findSpreadOpportunities(graph, rawOptions = {}) {
  const minVolumeEx = Math.max(0, Number(rawOptions.minVolumeEx ?? 1500));
  const categories = Array.isArray(rawOptions.categories) ? rawOptions.categories : [];
  const allowedCats = categories.length > 0 ? new Set(categories) : null;
  const goldOverrides = rawOptions.goldOverrides || {};

  const majorQuotes = ['divine', 'chaos', 'exalted'];
  const crossSpreads = [];

  for (const item of Object.values(graph.itemsById)) {
    if (majorQuotes.includes(item.apiId)) continue;
    if (allowedCats && !allowedCats.has(item.category)) continue;
    if (item.totalVolumeEx < minVolumeEx) continue;

    const quoteMarkets = [];
    for (const qId of majorQuotes) {
      const qItem = graph.itemsById[qId];
      if (!qItem || !qItem.priceEx) continue;

      const buyEdges = graph.adjacency.get(qId) || [];
      const buyEdge = buyEdges.find((e) => e.toId === item.apiId && e.volumeEx >= minVolumeEx * 0.35);

      const sellEdges = graph.adjacency.get(item.apiId) || [];
      const sellEdge = sellEdges.find((e) => e.toId === qId && e.volumeEx >= minVolumeEx * 0.35);

      if (buyEdge && sellEdge) {
        const impliedBuyEx = (1 / buyEdge.rate) * qItem.priceEx;
        const impliedSellEx = sellEdge.rate * qItem.priceEx;
        quoteMarkets.push({
          quoteId: qId,
          quoteName: qItem.text,
          quoteIcon: qItem.iconUrl,
          impliedBuyEx,
          impliedSellEx,
          buyRatePerUnit: 1 / buyEdge.rate,
          sellRatePerUnit: sellEdge.rate,
          volumeEx: buyEdge.volumeEx,
          stockUnits: buyEdge.targetStockUnits,
        });
      }
    }

    if (quoteMarkets.length >= 2) {
      const cheapestBuy = [...quoteMarkets].sort((a, b) => a.impliedBuyEx - b.impliedBuyEx)[0];
      const highestSell = [...quoteMarkets].sort((a, b) => b.impliedSellEx - a.impliedSellEx)[0];

      if (cheapestBuy.quoteId !== highestSell.quoteId && cheapestBuy.impliedBuyEx > 0) {
        const spreadPct = ((highestSell.impliedSellEx / cheapestBuy.impliedBuyEx) - 1) * 100;
        if (spreadPct >= 0.6 && spreadPct <= 80) {
          const profitPerUnitEx = highestSell.impliedSellEx - cheapestBuy.impliedBuyEx;
          const profitPerUnitDiv = graph.divinePriceEx > 0 ? profitPerUnitEx / graph.divinePriceEx : 0;

          const buyGold = estimateGoldPerUnit(item, goldOverrides);
          const sellQuoteItem = graph.itemsById[highestSell.quoteId];
          const sellGold = estimateTradeGoldCost(sellQuoteItem, highestSell.sellRatePerUnit, goldOverrides);
          const totalGoldPerUnit = buyGold + sellGold;
          const exPer10kGold = totalGoldPerUnit > 0 ? (profitPerUnitEx / totalGoldPerUnit) * 10000 : 0;
          const minLegVolEx = Math.min(cheapestBuy.volumeEx, highestSell.volumeEx);

          crossSpreads.push({
            type: 'cross-quote',
            itemId: item.itemId,
            apiId: item.apiId,
            name: item.text,
            iconUrl: item.iconUrl,
            category: item.category,
            priceEx: item.priceEx,
            priceDiv: item.priceDiv,
            buyWithId: cheapestBuy.quoteId,
            buyWithName: cheapestBuy.quoteName,
            buyWithIcon: cheapestBuy.quoteIcon,
            buyPriceInQuote: cheapestBuy.buyRatePerUnit,
            buyImpliedEx: cheapestBuy.impliedBuyEx,
            sellForId: highestSell.quoteId,
            sellForName: highestSell.quoteName,
            sellForIcon: highestSell.quoteIcon,
            sellPriceInQuote: highestSell.sellRatePerUnit,
            sellImpliedEx: highestSell.impliedSellEx,
            spreadPct,
            profitPerUnitEx,
            profitPerUnitDiv,
            totalGoldPerUnit,
            exPer10kGold,
            goldEfficiency: classifyGoldEfficiency(exPer10kGold),
            minLegVolEx,
            stockUnits: cheapestBuy.stockUnits,
            turnover: item.turnoverRatio,
            change7d: item.change7d,
          });
        }
      }
    }
  }

  crossSpreads.sort((a, b) => {
    const scoreA = Math.min(a.spreadPct, 25) * Math.log10(Math.max(10, a.minLegVolEx)) * (a.exPer10kGold >= 15 ? 1.3 : 0.8);
    const scoreB = Math.min(b.spreadPct, 25) * Math.log10(Math.max(10, b.minLegVolEx)) * (b.exPer10kGold >= 15 ? 1.3 : 0.8);
    return scoreB - scoreA;
  });

  const marketMaking = Object.values(graph.itemsById)
    .filter((it) => {
      if (it.apiId === 'exalted') return false;
      if (allowedCats && !allowedCats.has(it.category)) return false;
      return it.totalVolumeEx >= minVolumeEx * 2 && it.priceEx >= 15;
    })
    .map((it) => {
      const targetSpreadPct = it.priceEx >= graph.divinePriceEx ? 2.5 : 4.5;
      const estProfitPerUnitEx = it.priceEx * (targetSpreadPct / 100);
      const quoteCurrency = it.priceEx >= graph.divinePriceEx * 0.8 ? 'divine' : 'chaos';
      const quoteItem = graph.itemsById[quoteCurrency];
      const unitsOfQuote = quoteItem && quoteItem.priceEx > 0 ? it.priceEx / quoteItem.priceEx : 1;
      const roundTripGold = estimateGoldPerUnit(it, goldOverrides) + estimateTradeGoldCost(quoteItem, unitsOfQuote, goldOverrides);
      const exPer10kGold = roundTripGold > 0 ? (estProfitPerUnitEx / roundTripGold) * 10000 : 0;

      const quotePrice = quoteItem && quoteItem.priceEx > 0 ? it.priceEx / quoteItem.priceEx : it.priceEx;
      const suggestedBid = quotePrice * (1 - targetSpreadPct / 200);
      const suggestedAsk = quotePrice * (1 + targetSpreadPct / 200);

      return {
        type: 'limit-mm',
        itemId: it.itemId,
        apiId: it.apiId,
        name: it.text,
        iconUrl: it.iconUrl,
        category: it.category,
        priceEx: it.priceEx,
        priceDiv: it.priceDiv,
        quoteId: quoteCurrency,
        quoteName: quoteItem?.text || quoteCurrency,
        quoteIcon: quoteItem?.iconUrl || '',
        suggestedBid,
        suggestedAsk,
        targetSpreadPct,
        estProfitPerUnitEx,
        roundTripGold,
        exPer10kGold,
        goldEfficiency: classifyGoldEfficiency(exPer10kGold),
        totalVolumeEx: it.totalVolumeEx,
        totalStockEx: it.totalStockEx,
        turnover: it.turnoverRatio,
        change7d: it.change7d,
      };
    })
    .sort((a, b) => {
      const scoreA = Math.log10(Math.max(10, a.totalVolumeEx)) * Math.min(a.turnover, 8) * Math.min(a.exPer10kGold / 25, 3);
      const scoreB = Math.log10(Math.max(10, b.totalVolumeEx)) * Math.min(b.turnover, 8) * Math.min(b.exPer10kGold / 25, 3);
      return scoreB - scoreA;
    })
    .slice(0, 35);

  return {
    crossSpreads: crossSpreads.slice(0, 40),
    marketMaking,
  };
}

/**
 * Improvement #7: Active Ange Orders Evaluator (Undercut & Fill Detection)
 */
function evaluateActiveOrders(orders, graph) {
  if (!Array.isArray(orders)) return [];
  return orders.map((ord) => {
    const item = graph?.itemsById?.[ord.itemApiId];
    const quote = graph?.itemsById?.[ord.quoteApiId];
    let liveRate = null;

    if (item && quote && quote.priceEx > 0) {
      // Check direct pair first, then global ratio
      const directEdge = (graph.adjacency.get(ord.itemApiId) || []).find((e) => e.toId === ord.quoteApiId);
      liveRate = directEdge ? directEdge.rate : item.priceEx / quote.priceEx;
    }

    let status = { code: 'unknown', label: 'Sem cotação', color: '#9aa4b8' };
    let diffPct = 0;

    if (liveRate && ord.targetPrice > 0) {
      diffPct = ((ord.targetPrice - liveRate) / liveRate) * 100;
      if (ord.side === 'buy') {
        // Buying: if live market dropped <= our bid, likely filled! If market rose > 4% above our bid, undercut!
        if (liveRate <= ord.targetPrice * 1.005) {
          status = { code: 'filled', label: '✅ PROVÁVEL FILL', color: '#22c55e' };
        } else if (liveRate >= ord.targetPrice * 1.045) {
          status = { code: 'undercut', label: '🟠 POSSÍVEL UNDERCUT', color: '#f59e0b' };
        } else {
          status = { code: 'competitive', label: '🟢 COMPETITIVA', color: '#60a5fa' };
        }
      } else {
        // Selling: if live market rose >= our ask, likely filled! If market fell > 4% below our ask, undercut!
        if (liveRate >= ord.targetPrice * 0.995) {
          status = { code: 'filled', label: '✅ PROVÁVEL FILL', color: '#22c55e' };
        } else if (liveRate <= ord.targetPrice * 0.955) {
          status = { code: 'undercut', label: '🟠 POSSÍVEL UNDERCUT', color: '#f59e0b' };
        } else {
          status = { code: 'competitive', label: '🟢 COMPETITIVA', color: '#60a5fa' };
        }
      }
    }

    return {
      ...ord,
      itemIcon: ord.itemIcon || item?.iconUrl || '',
      liveRate,
      diffPct,
      status,
    };
  });
}

function buildMarketOverview(graph, { category = 'all', search = '', sortBy = 'volume', limit = 80 } = {}) {
  const q = (search || '').trim().toLowerCase();
  let list = Object.values(graph.itemsById);

  if (category && category !== 'all') {
    list = list.filter((it) => it.category === category);
  }
  if (q) {
    list = list.filter((it) => it.text.toLowerCase().includes(q) || it.apiId.toLowerCase().includes(q));
  }

  const sorters = {
    volume: (a, b) => b.totalVolumeEx - a.totalVolumeEx,
    price: (a, b) => b.priceEx - a.priceEx,
    turnover: (a, b) => b.turnoverRatio - a.turnoverRatio,
    changeUp: (a, b) => (b.change7d ?? -999) - (a.change7d ?? -999),
    changeDown: (a, b) => (a.change7d ?? 999) - (b.change7d ?? 999),
  };
  list.sort(sorters[sortBy] || sorters.volume);

  return list.slice(0, limit);
}

function calculateManualFlip({
  buyPrice,
  sellPrice,
  quantity,
  quotePriceEx,
  itemGoldPerUnit,
  quoteGoldPerUnit,
  divinePriceEx,
  goldValueExPer10k = 0,
}) {
  const qty = Math.max(0, Number(quantity) || 0);
  const bid = Math.max(0, Number(buyPrice) || 0);
  const ask = Math.max(0, Number(sellPrice) || 0);
  const qEx = Math.max(0.0001, Number(quotePriceEx) || 1);
  const divEx = Math.max(1, Number(divinePriceEx) || 350);

  const totalCostQuote = bid * qty;
  const totalRevenueQuote = ask * qty;
  const profitQuote = totalRevenueQuote - totalCostQuote;
  const profitEx = profitQuote * qEx;
  const profitDiv = profitEx / divEx;
  const spreadPct = bid > 0 ? ((ask - bid) / bid) * 100 : 0;

  const buyGold = Math.round(qty * (Number(itemGoldPerUnit) || 0));
  const sellGold = Math.round(totalRevenueQuote * (Number(quoteGoldPerUnit) || 0));
  const totalGold = buyGold + sellGold;

  const goldOppCostEx = (totalGold / 10000) * (Number(goldValueExPer10k) || 0);
  const netProfitEx = profitEx - goldOppCostEx;
  const netProfitDiv = netProfitEx / divEx;
  const exPer10kGold = totalGold > 0 ? (profitEx / totalGold) * 10000 : profitEx > 0 ? 9999 : 0;
  const efficiency = classifyGoldEfficiency(exPer10kGold);

  return {
    totalCostQuote,
    totalRevenueQuote,
    profitQuote,
    profitEx,
    profitDiv,
    spreadPct,
    buyGold,
    sellGold,
    totalGold,
    goldOppCostEx,
    netProfitEx,
    netProfitDiv,
    exPer10kGold,
    efficiency,
  };
}

/**
 * Improvement #3: Manipulation / Pump & Dump Risk Classifier for Individual Items
 */
function assessItemPumpRisk(item) {
  const chg7d = Number(item.change7d) || 0;
  const vol = Number(item.totalVolumeEx) || 0;
  const stock = Number(item.totalStockEx) || 0;
  const units = Number(item.totalVolumeUnits) || 0;
  const stockRatio = vol > 0 ? stock / vol : 1;

  if ((chg7d >= 55 && stockRatio < 0.25) || (units > 0 && units < 12 && vol < 2500)) {
    return {
      level: 'danger',
      label: '🚨 Price-Fix / Pump',
      color: '#ef4444',
      reason: 'Alta abrupta com book muito fino ou poucas unidades negociadas.',
    };
  }
  if (chg7d >= 30 && stockRatio < 0.4) {
    return {
      level: 'watch',
      label: '⚠️ Risco Pump',
      color: '#f59e0b',
      reason: `Valorizou +${chg7d.toFixed(0)}% em 7d com estoque reduzido.`,
    };
  }
  return { level: 'clean', label: '🛡️ Limpo', color: '#22c55e', reason: '' };
}

/**
 * Improvement #5: Gold Farm vs. Ange Flip Break-Even Optimizer
 */
function calculateGoldFarmBalance({ goldFarmPerHour, exPer10kGold, divinePriceEx, mapLootDivPerHour = 2 }) {
  const goldPerHr = Math.max(1000, Number(goldFarmPerHour) || 250000);
  const eff = Math.max(0, Number(exPer10kGold) || 0);
  const divEx = Math.max(1, Number(divinePriceEx) || 350);
  const mapLoot = Math.max(0, Number(mapLootDivPerHour) || 0);

  // Value generated by turning 1 hour of farmed Gold into Ange flips
  const goldValueExPerHr = (goldPerHr / 10000) * eff;
  const goldValueDivPerHr = goldValueExPerHr / divEx;

  // Assume active Ange flipping spends ~400,000 Gold/hr
  const activeFlipGoldPerHr = 400000;
  const mapMinutesPerFlipHour = Math.round((activeFlipGoldPerHr / goldPerHr) * 60);

  // Combined steady-state Divines/hr (mapping to earn gold + flipping that gold on Ange)
  // Time to flip 1 hour of farmed gold at 400k gold/hr:
  const flipHoursNeeded = goldPerHr / activeFlipGoldPerHr;
  const totalCycleHours = 1 + flipHoursNeeded;
  const combinedDivPerHour = (mapLoot + goldValueDivPerHr) / totalCycleHours;
  const pureFlipDivPerHour = (activeFlipGoldPerHr / 10000) * eff / divEx;

  return {
    goldPerHr,
    eff,
    goldValueExPerHr,
    goldValueDivPerHr,
    mapMinutesPerFlipHour,
    combinedDivPerHour,
    pureFlipDivPerHour,
    flipUpliftPct: mapLoot > 0 ? ((combinedDivPerHour - mapLoot) / mapLoot) * 100 : 0,
  };
}

/**
 * Improvement #6: Multi-League Comparator (Active League vs. Standard End-of-League Investments)
 */
function compareLeagueVsStandard(currentGraph, standardGraph, { minVolumeEx = 2000 } = {}) {
  if (!currentGraph || !standardGraph) return [];
  const results = [];

  for (const curItem of Object.values(currentGraph.itemsById)) {
    if (curItem.apiId === 'divine' || curItem.apiId === 'exalted') continue;
    if (curItem.totalVolumeEx < minVolumeEx || curItem.priceDiv < 0.05) continue;

    const stdItem = standardGraph.itemsById[curItem.apiId];
    const stdVolDiv = standardGraph.divinePriceEx > 0 ? (stdItem?.totalVolumeEx || 0) / standardGraph.divinePriceEx : 0;
    if (!stdItem || stdItem.priceDiv <= 0 || stdVolDiv < 0.15) continue;

    const multiplier = stdItem.priceDiv / curItem.priceDiv;
    const roiPct = (multiplier - 1) * 100;
    if (multiplier < 1.15 || multiplier > 30) continue;

    results.push({
      apiId: curItem.apiId,
      name: curItem.text,
      iconUrl: curItem.iconUrl,
      category: curItem.category,
      leaguePriceDiv: curItem.priceDiv,
      leaguePriceEx: curItem.priceEx,
      standardPriceDiv: stdItem.priceDiv,
      multiplier,
      roiPct,
      profitPerUnitDiv: stdItem.priceDiv - curItem.priceDiv,
      leagueVolumeEx: curItem.totalVolumeEx,
      standardVolumeEx: stdItem.totalVolumeEx,
    });
  }

  results.sort((a, b) => b.multiplier * Math.log10(Math.max(10, b.leagueVolumeEx)) - a.multiplier * Math.log10(Math.max(10, a.leagueVolumeEx)));
  return results.slice(0, 40);
}

module.exports = {
  buildMarketGraph,
  findArbitrageLoops,
  findConversionBridges,
  scanRecipesAndUpgrades,
  findSpreadOpportunities,
  evaluateActiveOrders,
  buildMarketOverview,
  calculateManualFlip,
  assessItemPumpRisk,
  calculateGoldFarmBalance,
  compareLeagueVsStandard,
  formatAngeRatio,
};
