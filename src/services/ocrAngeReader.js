/**
 * Local Passive Ange Order Book OCR Reader (v3.0 — Improvement #1)
 *
 * 100% GGG ToS Compliant:
 * - Processes a user-triggered passive screenshot crop strictly locally via tesseract.js.
 * - Zero game memory reading, zero DLL injection, zero automated inputs.
 */

let workerPromise = null;

async function getOcrWorker() {
  if (!workerPromise) {
    workerPromise = (async () => {
      const { createWorker } = require('tesseract.js');
      const worker = await createWorker('eng');
      await worker.setParameters({
        tessedit_char_whitelist: '0123456789.,:/xX \n',
      });
      return worker;
    })();
  }
  return workerPromise;
}

/**
 * Extracts plausible Bid / Ask exchange ratios or unit prices from Ange OCR text.
 * Supports formats like:
 *  - "1 : 18.5" / "1:18.5"
 *  - "385 : 1"
 *  - Standalone decimal/integer prices like "18.50" and "19.25"
 */
function parseAngeOcrText(rawText) {
  const cleaned = String(rawText || '').replace(/,/g, '.');
  const values = [];

  // 1) Detect explicit ratio lines like "1 : 19.4" or "390 : 1"
  const ratioRegex = /(\d+(?:\.\d+)?)\s*[:/]\s*(\d+(?:\.\d+)?)/g;
  let m;
  while ((m = ratioRegex.exec(cleaned)) !== null) {
    const left = parseFloat(m[1]);
    const right = parseFloat(m[2]);
    if (left > 0 && right > 0) {
      // Take the non-1 side if one side is 1, otherwise right/left
      if (Math.abs(left - 1) < 0.001) values.push(right);
      else if (Math.abs(right - 1) < 0.001) values.push(left);
      else values.push(right / left);
    }
  }

  // 2) If fewer than 2 explicit ratios found, extract standalone numeric prices
  if (values.length < 2) {
    const numRegex = /\b\d+(?:\.\d{1,4})?\b/g;
    while ((m = numRegex.exec(cleaned)) !== null) {
      const v = parseFloat(m[0]);
      if (Number.isFinite(v) && v > 0 && v < 1000000) {
        values.push(v);
      }
    }
  }

  // Deduplicate close values and find most likely Bid (lower) and Ask (higher) pair
  const unique = [];
  for (const v of values) {
    if (!unique.some((u) => Math.abs(u - v) < 0.0005)) unique.push(v);
  }
  unique.sort((a, b) => a - b);

  let suggestedBid = null;
  let suggestedAsk = null;

  if (unique.length >= 2) {
    // Pick the tightest realistic spread pair (within 0.2% .. 45% apart) if available
    let bestPair = null;
    let bestScore = Infinity;
    for (let i = 0; i < unique.length - 1; i++) {
      for (let j = i + 1; j < unique.length; j++) {
        const spread = (unique[j] - unique[i]) / unique[i];
        if (spread >= 0.002 && spread <= 0.45) {
          // Prefer realistic spreads around 2% - 12%
          const dist = Math.abs(spread - 0.05);
          if (dist < bestScore) {
            bestScore = dist;
            bestPair = [unique[i], unique[j]];
          }
        }
      }
    }
    if (bestPair) {
      suggestedBid = bestPair[0];
      suggestedAsk = bestPair[1];
    } else {
      suggestedBid = unique[0];
      suggestedAsk = unique[unique.length - 1];
    }
  } else if (unique.length === 1) {
    suggestedBid = unique[0];
    suggestedAsk = Number((unique[0] * 1.04).toFixed(3));
  }

  return {
    rawText: cleaned.trim(),
    detectedNumbers: unique.slice(0, 12),
    suggestedBid,
    suggestedAsk,
  };
}

async function recognizeAngeImage(pngDataUrl) {
  const worker = await getOcrWorker();
  const base64 = pngDataUrl.replace(/^data:image\/\w+;base64,/, '');
  const buffer = Buffer.from(base64, 'base64');
  const { data } = await worker.recognize(buffer);
  const parsed = parseAngeOcrText(data?.text || '');
  return {
    ...parsed,
    confidence: Math.round(Number(data?.confidence) || 0),
  };
}

async function terminateOcrWorker() {
  if (workerPromise) {
    try {
      const w = await workerPromise;
      await w.terminate();
    } catch {
      // ignore
    }
    workerPromise = null;
  }
}

module.exports = {
  recognizeAngeImage,
  parseAngeOcrText,
  terminateOcrWorker,
};
