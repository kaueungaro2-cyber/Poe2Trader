/**
 * GGG-Compliant Passive Clipboard Parser for Path of Exile 2
 *
 * Parses standard PoE 2 Ctrl+C item text (English & Portuguese clients).
 * Never touches game memory or injects into the client.
 */

function normalizeName(str) {
  return (str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s'-]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Common PT-BR -> EN currency aliases for Brazilian PoE2 players
const PT_BR_ALIASES = {
  'orbe divino': 'divine orb',
  'orbe exaltado': 'exalted orb',
  'orbe do caos': 'chaos orb',
  'orbe vaal': 'vaal orb',
  'orbe da alquimia': 'orb of alchemy',
  'orbe regio': 'regal orb',
  'orbe da anulacao': 'orb of annulment',
  'orbe da chance': 'orb of chance',
  'orbe da transmutacao': 'orb of transmutation',
  'orbe do aumento': 'orb of augmentation',
  'prisma do lapidador': "gemcutter's prism",
  'orbe do artificie': "artificer's orb",
  'orbe do joalheiro menor': "lesser jeweller's orb",
  'orbe do joalheiro maior': "greater jeweller's orb",
  'orbe do joalheiro perfeito': "perfect jeweller's orb",
  'espelho de kalandra': 'mirror of kalandra',
  'orbe do caos perfeito': 'perfect chaos orb',
  'orbe do caos maior': 'greater chaos orb',
  'orbe exaltado perfeito': 'perfect exalted orb',
  'orbe exaltado maior': 'greater exalted orb',
  'trava de hinekora': "hinekora's lock",
};

/**
 * Checks if clipboard text looks like a Path of Exile 2 item copy (Ctrl+C).
 */
function parsePoE2Clipboard(text) {
  if (!text || typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!trimmed.includes('--------')) return null;

  const lines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length < 3) return null;

  let itemClass = '';
  let rarity = '';
  let name = '';
  let stackSize = 1;
  let maxStackSize = 1;

  for (let i = 0; i < Math.min(lines.length, 15); i++) {
    const line = lines[i];
    if (/^(Item Class|Classe do Item):/i.test(line)) {
      itemClass = line.split(':').slice(1).join(':').trim();
      continue;
    }
    if (/^(Rarity|Raridade):/i.test(line)) {
      rarity = line.split(':').slice(1).join(':').trim();
      // Next non-separator line is the item name
      if (lines[i + 1] && !lines[i + 1].startsWith('--------')) {
        name = lines[i + 1].trim();
      }
      continue;
    }
    const stackMatch = line.match(/^(?:Stack Size|Tamanho da Pilha):\s*([\d.,\s]+)\s*\/\s*([\d.,\s]+)/i);
    if (stackMatch) {
      stackSize = parseInt(stackMatch[1].replace(/[^\d]/g, ''), 10) || 1;
      maxStackSize = parseInt(stackMatch[2].replace(/[^\d]/g, ''), 10) || stackSize;
    }
  }

  if (!name) return null;

  return {
    raw: trimmed,
    itemClass,
    rarity,
    name,
    normalizedName: normalizeName(name),
    stackSize,
    maxStackSize,
  };
}

/**
 * Matches a parsed PoE2 item against the live currency market index.
 */
function matchClipboardToMarket(parsed, marketSnapshot) {
  if (!parsed || !marketSnapshot || !marketSnapshot.itemsById) return null;

  let query = parsed.normalizedName;
  if (PT_BR_ALIASES[query]) {
    query = PT_BR_ALIASES[query];
  }

  const items = Object.values(marketSnapshot.itemsById);

  // 1. Exact normalized text match
  let found = items.find((it) => normalizeName(it.text) === query);

  // 2. Exact apiId match
  if (!found) {
    const slug = query.replace(/\s+/g, '-');
    found = items.find((it) => it.apiId.toLowerCase() === slug);
  }

  // 3. Partial contains match (only if reasonably specific)
  if (!found && query.length >= 4) {
    found = items.find((it) => normalizeName(it.text).includes(query) || query.includes(normalizeName(it.text)));
  }

  if (!found) {
    return {
      parsed,
      matched: false,
      item: null,
    };
  }

  const divPrice = marketSnapshot.divinePriceEx || 1;
  const unitEx = found.priceEx || 0;
  const unitDiv = unitEx / divPrice;
  const stackEx = unitEx * parsed.stackSize;
  const stackDiv = stackEx / divPrice;

  // Find all live exchange pairs involving this item and see where it sells BEST
  const relatedPairs = (marketSnapshot.pairSummaries || [])
    .filter((p) => p.fromId === found.apiId)
    .sort((a, b) => b.edgeAdvantagePct - a.edgeAdvantagePct)
    .slice(0, 6);

  return {
    parsed,
    matched: true,
    item: found,
    valuation: {
      unitEx,
      unitDiv,
      stackEx,
      stackDiv,
      stackSize: parsed.stackSize,
    },
    bestSellPairs: relatedPairs,
  };
}

module.exports = {
  parsePoE2Clipboard,
  matchClipboardToMarket,
  normalizeName,
};
