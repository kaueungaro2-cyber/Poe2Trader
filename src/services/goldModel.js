/**
 * PoE 2 Currency Exchange Gold Fee Estimation Model
 *
 * In Path of Exile 2 (Ange's Currency Exchange), gold fees are paid by the order
 * placer based on the item and quantity REQUESTED ("I Want" side).
 *
 * Values are based on observed PoE 2 Currency Exchange fee tiers and can be
 * overridden per-currency in the UI Calculator or Settings.
 */

const KNOWN_GOLD_FEES = {
  // Core high-tier currencies
  mirror: 2500,
  'hinekoras-lock': 1500,
  divine: 800,
  'perfect-jewellers-orb': 600,
  'greater-jewellers-orb': 300,
  'lesser-jewellers-orb': 100,
  'perfect-chaos-orb': 500,
  'greater-chaos-orb': 250,
  'perfect-exalted-orb': 450,
  'greater-exalted-orb': 220,
  annul: 250,
  chance: 180,
  chaos: 160,
  exalted: 120,
  vaal: 120,
  regal: 110,
  alch: 100,
  gcp: 140,
  'gemcutters-prism': 140,
  artificer: 100,
  'artificers-orb': 100,
  bauble: 90,
  'glassblowers-bauble': 90,
  transmute: 25,
  aug: 25,
  'orb-of-augmentation': 25,
  'orb-of-transmutation': 25,
  'armourers-scrap': 40,
  'blacksmiths-whetstone': 40,
  'arcanists-etcher': 60,
  'scroll-of-wisdom': 10,
};

const CATEGORY_BASE_GOLD = {
  currency: 120,
  ritual: 350, // Omens
  lineagesupportgems: 400,
  vaultkeys: 350,
  fragments: 250,
  ultimatum: 200, // Soul Cores
  essences: 150,
  delirium: 140,
  breach: 120,
  abyss: 180,
  uncutgems: 200,
  runes: 120,
  expedition: 80,
  incursion: 220,
  idol: 250,
  verisium: 180,
  vaal: 180,
};

/**
 * Estimates gold fee per 1 unit requested ("I Want") on Ange's Currency Exchange.
 * @param {object} item - { apiId, category, priceEx }
 * @param {object} customOverrides - Optional map { [apiId]: goldPerUnit }
 * @returns {number} Estimated gold per unit
 */
function estimateGoldPerUnit(item, customOverrides = {}) {
  if (!item) return 150;
  const apiId = (item.apiId || '').toLowerCase();

  if (customOverrides && typeof customOverrides[apiId] === 'number' && customOverrides[apiId] >= 0) {
    return customOverrides[apiId];
  }

  if (KNOWN_GOLD_FEES[apiId] !== undefined) {
    return KNOWN_GOLD_FEES[apiId];
  }

  // Dynamic tier scaling based on category + Exalted value
  const catBase = CATEGORY_BASE_GOLD[(item.category || '').toLowerCase()] || 160;
  const priceEx = Number(item.priceEx) || 0;

  if (priceEx >= 50000) return Math.max(catBase, 1500);
  if (priceEx >= 5000) return Math.max(catBase, 900);
  if (priceEx >= 1000) return Math.max(catBase, 650);
  if (priceEx >= 300) return Math.max(catBase, 450);
  if (priceEx >= 50) return Math.max(catBase, 280);
  if (priceEx >= 10) return Math.max(catBase, 180);
  if (priceEx < 1) return Math.min(catBase, 50);

  return catBase;
}

/**
 * Estimates total gold cost to request `quantity` units of `targetItem`.
 */
function estimateTradeGoldCost(targetItem, quantity, customOverrides = {}) {
  const perUnit = estimateGoldPerUnit(targetItem, customOverrides);
  return Math.max(0, Math.round(perUnit * Math.max(0, quantity)));
}

/**
 * Classifies gold efficiency (Exalted earned per 10,000 Gold spent).
 */
function classifyGoldEfficiency(exPer10kGold) {
  if (!Number.isFinite(exPer10kGold) || exPer10kGold <= 0) {
    return { tier: 'trap', label: 'Prejuízo / Armadilha', color: '#ef4444' };
  }
  if (exPer10kGold >= 40) {
    return { tier: 'elite', label: 'Elite (Ouro Muito Eficiente)', color: '#22c55e' };
  }
  if (exPer10kGold >= 15) {
    return { tier: 'good', label: 'Bom Retorno p/ Gold', color: '#eab308' };
  }
  if (exPer10kGold >= 5) {
    return { tier: 'moderate', label: 'Moderado (Consome Gold)', color: '#f97316' };
  }
  return { tier: 'trap', label: 'Armadilha de Gold', color: '#ef4444' };
}

module.exports = {
  KNOWN_GOLD_FEES,
  CATEGORY_BASE_GOLD,
  estimateGoldPerUnit,
  estimateTradeGoldCost,
  classifyGoldEfficiency,
};
