/**
 * Live Verification Test Suite for ExileVault v3.0 (All v2 + v3 Improvements)
 */

const { MarketApiClient } = require('../src/services/marketApi');
const {
  buildMarketGraph,
  findArbitrageLoops,
  findConversionBridges,
  scanRecipesAndUpgrades,
  findSpreadOpportunities,
  evaluateActiveOrders,
  calculateManualFlip,
  calculateGoldFarmBalance,
  compareLeagueVsStandard,
} = require('../src/services/arbitrageEngine');
const { parsePoE2Clipboard, matchClipboardToMarket } = require('../src/services/clipboardParser');
const { parseZoneLine, isSafeTradeHub } = require('../src/services/clientLogWatcher');
const { parseAngeOcrText } = require('../src/services/ocrAngeReader');
const { isPoE2OrOverlayProcess } = require('../src/services/windowFocusWatcher');

async function run() {
  const api = new MarketApiClient();
  console.log('1) Fetching live PoE 2 leagues & API health...');
  const { leagues } = await api.getLeagues();
  const current = leagues.find((l) => l.isCurrent) || leagues[0];
  console.log(`   Active league: ${current.name} (Divine = ${current.divinePrice.toFixed(1)} Ex)`);

  console.log('2) Building live market graph...');
  const raw = await api.fetchFullMarketData(current.name);
  const graph = buildMarketGraph(raw);
  const health = api.getHealth();
  console.log(`   Loaded ${graph.pairCount} pairs & ${graph.itemCount} items | Health: poe2scout=${health.poe2scout.status}(${health.poe2scout.latencyMs}ms), poe.ninja=${health.poeNinja.status}(${health.poeNinja.latencyMs}ms)`);

  console.log('\n3) Testing Arbitrage + Gold Plan + Pump Guard...');
  const { loops, goldPlan } = findArbitrageLoops(graph, {
    baseCurrency: 'divine', capital: 10, goldBudget: 150000, maxHops: 3, minVolumeEx: 5000, minStockEx: 1500, limit: 5,
  });
  if (loops[0]) {
    console.log(`   #1: ${loops[0].pathNames.join(' -> ')} | +${loops[0].profitPct.toFixed(2)}% | PumpGuard: ${loops[0].pumpRisk.label} | Score: ${loops[0].safetyScore}`);
  }
  console.log(`   Gold Plan: +${goldPlan.totalProfitDiv.toFixed(2)} Div using ${goldPlan.totalGoldUsed.toLocaleString()} Gold`);

  console.log('\n4) Testing 7-Day (168h) Hourly Heatmap (Divine Orb)...');
  const divItem = graph.itemsById.divine;
  const hm = await api.getItemHourlyHeatmap(current.name, divItem.itemId);
  console.log(`   Heatmap valid=${hm.valid} (${hm.sampleCount}h) | Best Buy: ${hm.bestBuyHour?.hour}h (${hm.bestBuyHour?.diffPct.toFixed(2)}%) | Best Sell: ${hm.bestSellHour?.hour}h (+${hm.bestSellHour?.diffPct.toFixed(2)}%)`);

  console.log('\n5) Testing Gold Farm vs Ange Flip Balance...');
  const gb = calculateGoldFarmBalance({ goldFarmPerHour: 250000, exPer10kGold: 120, divinePriceEx: graph.divinePriceEx, mapLootDivPerHour: 2.5 });
  console.log(`   Gold Value/h: +${gb.goldValueDivPerHr.toFixed(2)} Div | Combined: ${gb.combinedDivPerHour.toFixed(2)} Div/h (${gb.flipUpliftPct >= 0 ? '+' : ''}${gb.flipUpliftPct.toFixed(1)}%) | Map min/flip hr: ${gb.mapMinutesPerFlipHour}m`);

  console.log('\n6) Testing Multi-League Comparator (Active vs Standard)...');
  const rawStd = await api.fetchStandardMarketData();
  const stdGraph = buildMarketGraph(rawStd);
  const stdComps = compareLeagueVsStandard(graph, stdGraph, { minVolumeEx: 2000 });
  console.log(`   Found ${stdComps.length} End-of-League Standard opportunities:`);
  for (const c of stdComps.slice(0, 3)) {
    console.log(`   ${c.name}: League ${c.leaguePriceDiv.toFixed(2)} Div -> Standard ${c.standardPriceDiv.toFixed(2)} Div (${c.multiplier.toFixed(2)}x)`);
  }

  console.log('\n7) Testing Passive OCR Ange Ratio Parser...');
  const ocrParsed = parseAngeOcrText('Market Ratio\n1 : 18.45\n1 : 19.30\nStock: 420');
  console.log(`   OCR Parsed: Bid=${ocrParsed.suggestedBid} Ask=${ocrParsed.suggestedAsk} (all: ${ocrParsed.detectedNumbers.join(', ')})`);

  console.log('\n8) Testing Focus Process Matcher, Client.txt & Clipboard...');
  console.log(`   Focus PoE2=${isPoE2OrOverlayProcess('PathOfExileSteam')} Chrome=${isPoE2OrOverlayProcess('chrome')}`);
  const z1 = parseZoneLine('2026/12/28 19:05:12 [INFO Client 1] : You have entered Limestone Hideout.');
  const matched = matchClipboardToMarket(parsePoE2Clipboard(`Item Class: Stackable Currency\nRarity: Currency\nOrbe Divino\n--------\nStack Size: 4/20`), graph);
  console.log(`   Zone="${z1}" safe=${isSafeTradeHub(z1)} | Clip: ${matched.item?.text} x${matched.valuation?.stackSize}`);

  console.log('\n9) Testing Bridges, Recipes, Orders & Calc...');
  const br = findConversionBridges(graph, { fromId: 'exalted', toId: 'divine', amount: 2000, minVolumeEx: 5000 });
  const rec = scanRecipesAndUpgrades(graph, { minVolumeEx: 200 });
  const sp = findSpreadOpportunities(graph, { minVolumeEx: 5000 });
  const ord = evaluateActiveOrders([{ id: '1', itemApiId: 'divine', side: 'buy', quoteApiId: 'exalted', targetPrice: 300, quantity: 1 }], graph);
  const calc = calculateManualFlip({ buyPrice: 18.45, sellPrice: 19.3, quantity: 5, quotePriceEx: graph.divinePriceEx, itemGoldPerUnit: 650, quoteGoldPerUnit: 800, divinePriceEx: graph.divinePriceEx });
  console.log(`   Bridges=${br.bridges.length} Recipes=${rec.filter((r) => r.profitEx > 0).length} Spreads=${sp.crossSpreads.length} Order=${ord[0].status.label} Calc=+${calc.profitDiv.toFixed(2)} Div`);

  console.log('\nALL V3.0 ENGINE TESTS PASSED!');
}

run().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
