import type { ItemDoc, PurchaseDoc, SupplierDoc } from '../types/inventory';
import { PACK_TYPES, UOM_OPTIONS } from '../types/inventory';
import { normKey } from './fifo';

export interface ParsedInvoiceLine {
  rawDescription: string;
  baseItemName: string;
  brand: string;
  hsnCode: string;
  qty: number;
  uom: string;
  packType: string;
  packQty: number;
  packCapacityUom: string;
  rate: number;
  gstPct: number;
  taxableAmount: number;
  lineTotal: number;
  innerUnits?: number;
  innerUnitUom?: string;
}

export interface ParsedInvoiceResult {
  vendorName: string;
  vendorGstin: string;
  vendorPhone: string;
  invoiceNo: string;
  invoiceDate: string;
  paymentMode: 'CASH' | 'CREDIT' | 'UNKNOWN';
  paymentHint: string;
  rateIncludesTax: boolean;
  subtotal: number;
  discountAmount: number;
  cgstTotal: number;
  sgstTotal: number;
  igstTotal: number;
  transportAmount: number;
  roundOff: number;
  grandTotal: number;
  lines: ParsedInvoiceLine[];
}

export interface ReviewInvoiceLine {
  id: string;
  include: boolean;
  rawDescription: string;
  matchedItemName: string; // exact existing ItemDoc.name, or '' if new/unmatched
  customItemName: string; // fallback name when creating/unmatched
  matchConfidence: 'EXACT' | 'STRONG' | 'POSSIBLE' | 'NONE';
  oldMasterBrand: string;
  invoiceBrand: string;
  brand: string; // active brand applied to GRN line
  brandChanged: boolean;
  updateMasterBrand: boolean; // updates Item Master primary brand ONLY (never alters FIFO/old GRNs)
  hsnCode: string;
  category: string;
  packSize: string; // e.g. 'PKT', 'LOOSE', 'BTL'
  packQty: number; // e.g. 500
  packCapacityUom: string; // e.g. 'G', 'KG', 'ML', 'LTR'
  uom: string; // purchase unit e.g. 'PKT'
  qty: number; // vendor qty in purchase unit
  rawRate: number; // rate as printed on invoice
  rate: number; // ex-GST rate used in GRN
  gst: number; // GST %
  expiryDate: string;
  inheritedFromMaster: boolean; // true when packSize/uom came from existing Item Master (e.g. BTL)
  isBulkOuter: boolean; // true when invoice billed in BOX/BAG/CRT/BUNDLE or bulk multipack
  origQty: number;
  origUom: string;
  origPackSize: string;
  origPackQty: number;
  origPackCapUom: string;
  origRawRate: number;
  origRate: number;
  isConverted: boolean;
  convertFactor: number;
  convertTargetUom: string;
  convertTargetPackSize: string;
  conversionHint: string; // e.g. "Past GRN: ₹140/PKT → likely BOX of 16"
  lastGrnSummary: string; // e.g. "Last GRN: 16 PKT @ ₹140/PKT"
}

const PACK_WORDS = new Set([
  'PKT',
  'PKTS',
  'PACK',
  'PACKET',
  'PACKETS',
  'POUCH',
  'POUCHES',
  'BAG',
  'BAGS',
  'BOX',
  'BOXES',
  'BTL',
  'BTLS',
  'BOTTLE',
  'BOTTLES',
  'TIN',
  'TINS',
  'CAN',
  'CANS',
  'JAR',
  'JARS',
  'CRT',
  'CARTON',
  'CRATE',
  'CTN',
  'TRAY',
  'TRAYS',
  'ROLL',
  'ROLLS',
  'BUNDLE',
  'DOZ',
  'DOZEN',
  'NOS',
  'PCS',
  'PC',
  'PIECE',
  'PIECES',
  'EA',
  'EACH',
]);

const ITEM_NOISE_WORDS = new Set([
  ...PACK_WORDS,
  'G',
  'GM',
  'GMS',
  'GR',
  'GRAM',
  'GRAMS',
  'KG',
  'KGS',
  'KILO',
  'ML',
  'MLS',
  'L',
  'LT',
  'LTR',
  'LTRS',
  'LITRE',
  'LITER',
  'LITRES',
  'LITERS',
  'MRP',
  'NET',
  'WT',
  'SIZE',
  'OF',
  'X',
  'AND',
  'WITH',
]);

const VENDOR_NOISE_WORDS = new Set([
  'PVT',
  'PRIVATE',
  'LTD',
  'LIMITED',
  'LLP',
  'CO',
  'COMPANY',
  'INC',
  'MS',
  'M/S',
  'SRI',
  'SHRI',
  'THE',
  'AND',
  'ENTERPRISE',
  'ENTERPRISES',
  'TRADER',
  'TRADERS',
  'TRADING',
  'DISTRIBUTOR',
  'DISTRIBUTORS',
  'SUPPLIER',
  'SUPPLIERS',
  'STORE',
  'STORES',
  'AGENCIES',
  'AGENCY',
  'FOODS',
]);

const UNIT_ALIAS_MAP: Record<string, string> = {
  KGS: 'KG',
  KILO: 'KG',
  KILOGRAM: 'KG',
  KILOGRAMS: 'KG',
  GM: 'G',
  GMS: 'G',
  GR: 'G',
  GRAM: 'G',
  GRAMS: 'G',
  L: 'LTR',
  LT: 'LTR',
  LTRS: 'LTR',
  LITRE: 'LTR',
  LITER: 'LTR',
  LITRES: 'LTR',
  LITERS: 'LTR',
  MLS: 'ML',
  PKTS: 'PKT',
  PACK: 'PKT',
  PACKET: 'PKT',
  PACKETS: 'PKT',
  POUCH: 'PKT',
  POUCHES: 'PKT',
  BOTTLE: 'BTL',
  BOTTLES: 'BTL',
  BTLS: 'BTL',
  BOXES: 'BOX',
  BX: 'BOX',
  TINS: 'TIN',
  CANS: 'CAN',
  JARS: 'JAR',
  BAGS: 'BAG',
  PC: 'PCS',
  PIECE: 'PCS',
  PIECES: 'PCS',
  NO: 'NOS',
  EA: 'NOS',
  EACH: 'NOS',
  DOZEN: 'DOZ',
  CRATE: 'CRT',
  CARTON: 'CRT',
  CTN: 'CRT',
  TRAYS: 'TRAY',
  ROLLS: 'ROLL',
};

export function normalizeUomToken(raw: string, fallback = 'PKT'): string {
  const clean = raw.toUpperCase().replace(/[^A-Z]/g, '');
  if (!clean) return fallback;
  const mapped = UNIT_ALIAS_MAP[clean] || clean;
  if (UOM_OPTIONS.includes(mapped)) return mapped;
  return fallback;
}

export function normalizePackType(raw: string, uom: string): string {
  const clean = raw.toUpperCase().replace(/[^A-Z]/g, '');
  const mapped = UNIT_ALIAS_MAP[clean] || clean;
  if (PACK_TYPES.includes(mapped)) return mapped;
  if (PACK_TYPES.includes(uom)) return uom;
  if (uom === 'KG' || uom === 'G' || uom === 'LTR' || uom === 'ML') return 'LOOSE';
  return 'PKT';
}

export function extractPackInfoFromText(text: string): {
  strippedName: string;
  packQty: number | null;
  packCapacityUom: string | null;
  packType: string | null;
} {
  let working = text.replace(/[()[\],;/]+/g, ' ').replace(/\s+/g, ' ').trim();
  let packQty: number | null = null;
  let packCapacityUom: string | null = null;
  let packType: string | null = null;

  const qtyUnitRegex =
    /\b(\d+(?:\.\d+)?)\s*(KGS?|KILOGRAMS?|GMS?|GRAMS?|G|LTRS?|LITRES?|LITERS?|LT|L|MLS?|PCS?|PIECES?|NOS?)\b/i;
  const m = working.match(qtyUnitRegex);
  if (m) {
    const num = Number(m[1]);
    if (Number.isFinite(num) && num > 0) {
      packQty = num;
      packCapacityUom = normalizeUomToken(m[2], 'G');
      working = working.replace(m[0], ' ').replace(/\s+/g, ' ').trim();
    }
  }

  const tokens = working.split(/\s+/).filter(Boolean);
  const kept: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    const prevUp = i > 0 ? tokens[i - 1].toUpperCase().replace(/[^A-Z]/g, '') : '';
    const up = tok.toUpperCase().replace(/[^A-Z]/g, '');
    const isFoodRoll =
      (up === 'ROLL' || up === 'ROLLS') &&
      ['SPRING', 'EGG', 'VEG', 'CHICKEN', 'PANEER', 'SUSHI', 'SWISS', 'CINNAMON', 'BREAD'].includes(prevUp);
    if (!isFoodRoll && PACK_WORDS.has(up)) {
      if (!packType) {
        packType = normalizePackType(up, 'PKT');
      }
      continue;
    }
    kept.push(tok);
  }

  if (packQty !== null && !packType) {
    packType = 'PKT';
  }

  return {
    strippedName: kept.join(' ').trim(),
    packQty,
    packCapacityUom,
    packType,
  };
}

function tokenize(text: string, noise: Set<string>): string[] {
  return text
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !/^\d+$/.test(t) && !noise.has(t));
}

const BULK_OUTER_UNITS = new Set(['BOX', 'CRT', 'BAG', 'BUNDLE', 'CASE', 'CTN', 'CARTON', 'CRATE']);

const GENERIC_SINGLE_WORDS = new Set([
  'FLOUR',
  'OIL',
  'SAUCE',
  'POWDER',
  'PASTE',
  'SHEET',
  'WATER',
  'MILK',
  'CREAM',
  'BUTTER',
  'CHEESE',
  'SUGAR',
  'SALT',
  'SPICE',
  'MASALA',
  'SEED',
  'SEEDS',
  'LEAF',
  'LEAVES',
  'RICE',
  'DAL',
  'BEAN',
  'BEANS',
  'MIX',
  'SYRUP',
  'JUICE',
  'ESSENCE',
  'COLOR',
  'COLOUR',
  'VINEGAR',
  'MUSTARD',
  'PEPPER',
  'CHILLI',
  'CHILI',
  'TOMATO',
  'ONION',
  'GARLIC',
  'GINGER',
  'STARCH',
  'NOODLE',
  'NOODLES',
  'PASTA',
  'BREAD',
  'CAKE',
  'ROLL',
  'SPRING',
  'WHEAT',
  'CORN',
  'SOY',
  'SOYA',
]);

function computeTokenScore(queryTokens: string[], candidateTokens: string[]): number {
  if (!queryTokens.length || !candidateTokens.length) return 0;
  const candSet = new Set(candidateTokens);
  const querySet = new Set(queryTokens);

  let exactHits = 0;
  let partialHits = 0;
  for (const qt of querySet) {
    if (candSet.has(qt)) {
      exactHits += 1;
      continue;
    }
    if (
      qt.length >= 4 &&
      candidateTokens.some((ct) => ct.length >= 4 && (ct.startsWith(qt) || qt.startsWith(ct)))
    ) {
      partialHits += 0.7;
    }
  }

  const matched = exactHits + partialHits;
  if (matched === 0) return 0;
  const recall = matched / candSet.size;
  const precision = matched / querySet.size;

  // Guard: never match a single generic word (e.g. "FLOUR") inside a multi-word product name
  // like "SPRING ROLL (WHEAT FLOUR 250 MM SHEET)".
  if (candSet.size === 1) {
    const onlyWord = candidateTokens[0];
    if (querySet.size >= 3 && exactHits === 1) {
      return GENERIC_SINGLE_WORDS.has(onlyWord) ? 0.15 : 0.35;
    }
    if (querySet.size === 2 && exactHits === 1 && GENERIC_SINGLE_WORDS.has(onlyWord)) {
      return 0.4;
    }
    if (querySet.size === 1 && exactHits === 1) {
      return 1;
    }
  }

  // Only give subset boost when ALL words of a multi-word master item match and at least half of query is explained
  if (candSet.size >= 2 && exactHits === candSet.size && precision >= 0.5) {
    return 0.85 + 0.15 * precision;
  }

  // Strong multi-word product match (e.g. "TYJ SPRING ROLL SHEET" vs "SPRING ROLL (WHEAT FLOUR 250 MM SHEET)"):
  // 3 exact matching words with strong recall on the master item is clearly the same product even with a brand prefix like TYJ
  if (exactHits >= 3 && recall >= 0.65) {
    return Math.max(0.8, (2 * recall * precision) / (recall + precision));
  }

  // Two-word exact phrase match where candidate is 3 words (e.g. "TYJ SPRING ROLL" vs "SPRING ROLL ...")
  if (exactHits >= 2 && candSet.size <= 3 && recall >= 0.65) {
    return Math.max(0.68, (2 * recall * precision) / (recall + precision));
  }

  // Balanced F1-like score so extra distinctive words prevent false matches
  return (2 * recall * precision) / (recall + precision);
}

export function extractInnerUnitsFromText(text: string): {
  count: number;
  unit: string;
} {
  const clean = text.toUpperCase();
  // Pattern 1: "12 X 1LTR", "16x1L", "24 X 200G"
  const multMatch = clean.match(
    /\b(\d{1,3})\s*[X*]\s*\d+(?:\.\d+)?\s*(KGS?|GMS?|G|LTRS?|LITRES?|LITERS?|LT|L|MLS?|PCS?|NOS?)?\b/
  );
  if (multMatch) {
    const count = Number(multMatch[1]);
    if (Number.isFinite(count) && count > 1 && count <= 500) {
      const unitRaw = multMatch[2] || '';
      const mapped = unitRaw ? normalizeUomToken(unitRaw, 'PKT') : 'PKT';
      return { count, unit: mapped === 'G' || mapped === 'ML' ? 'PKT' : mapped };
    }
  }
  // Pattern 2: "16 LTR", "15 L", "50 KG" (when inside a BOX/BAG/TIN/CTN description)
  const bulkWtMatch = clean.match(
    /\b(\d{1,3})\s*(KGS?|KILOGRAMS?|LTRS?|LITRES?|LITERS?|LT|L)\b/
  );
  if (bulkWtMatch) {
    const count = Number(bulkWtMatch[1]);
    if (Number.isFinite(count) && count >= 2 && count <= 500) {
      const mapped = normalizeUomToken(bulkWtMatch[2], 'LTR');
      return { count, unit: mapped };
    }
  }
  // Pattern 3: "(15 PCS)", "12 BTL", "20 PKTS"
  const innerCountMatch = clean.match(/\b(\d{1,3})\s*(PKTS?|POUCH(?:ES)?|BTLS?|BOTTLES?|TINS?|CANS?|JARS?|PCS?|PIECES?|NOS?)\b/);
  if (innerCountMatch) {
    const count = Number(innerCountMatch[1]);
    if (Number.isFinite(count) && count > 1 && count <= 500) {
      return { count, unit: normalizeUomToken(innerCountMatch[2], 'PKT') };
    }
  }
  return { count: 0, unit: '' };
}

function getLatestPurchaseForItem(
  itemName: string,
  purchases: PurchaseDoc[]
): PurchaseDoc | null {
  if (!purchases.length || !itemName) return null;
  const target = normKey(itemName);
  let latest: PurchaseDoc | null = null;
  for (const p of purchases) {
    if (normKey(p.item) !== target) continue;
    if (!p.qty || p.qty <= 0 || !p.rate || p.rate <= 0) continue;
    if (!latest || (p.dt || '') > (latest.dt || '') || ((p.dt || '') === (latest.dt || '') && (p.legacyId || 0) > (latest.legacyId || 0))) {
      latest = p;
    }
  }
  return latest;
}

const STANDARD_PACK_MULTIPLIERS = [2, 4, 5, 6, 8, 10, 12, 14, 15, 16, 18, 20, 24, 25, 30, 40, 50, 100];

function guessMultiplierFromRateRatio(
  invoiceUnitRate: number,
  lastGrnRate: number
): number {
  if (!invoiceUnitRate || !lastGrnRate || lastGrnRate <= 0) return 0;
  const ratio = invoiceUnitRate / lastGrnRate;
  if (ratio < 1.8) return 0;
  let bestMult = 0;
  let bestErr = Infinity;
  for (const m of STANDARD_PACK_MULTIPLIERS) {
    const err = Math.abs(ratio - m) / m;
    if (err <= 0.22 && err < bestErr) {
      bestErr = err;
      bestMult = m;
    }
  }
  if (bestMult > 0) return bestMult;
  return Math.round(ratio);
}

export function findBestExistingItem(
  baseItemName: string,
  rawDescription: string,
  brand: string,
  items: ItemDoc[]
): { item: ItemDoc | null; confidence: 'EXACT' | 'STRONG' | 'POSSIBLE' | 'NONE' } {
  if (!items.length) return { item: null, confidence: 'NONE' };

  const baseStripped = extractPackInfoFromText(baseItemName).strippedName || baseItemName;
  const rawStripped = extractPackInfoFromText(rawDescription).strippedName || rawDescription;

  const brandTokens = new Set(tokenize(brand, new Set()));
  const baseKey = normKey(baseStripped);
  const rawKey = normKey(rawStripped);

  // 1. Exact key match on cleaned base name or stripped raw description
  for (const it of items) {
    const ik = normKey(it.name);
    if (!ik) continue;
    if (baseKey && ik === baseKey) return { item: it, confidence: 'EXACT' };
  }
  for (const it of items) {
    const ik = normKey(extractPackInfoFromText(it.name).strippedName || it.name);
    if (!ik) continue;
    if (baseKey && ik === baseKey) return { item: it, confidence: 'EXACT' };
    if (rawKey && ik === rawKey) return { item: it, confidence: 'EXACT' };
  }

  // 2. Remove brand tokens from query and compare against both full and brand-stripped master names
  const queryTokensBase = tokenize(baseStripped, ITEM_NOISE_WORDS).filter(
    (t) => !brandTokens.has(t)
  );
  const queryTokensRaw = tokenize(rawStripped, ITEM_NOISE_WORDS).filter(
    (t) => !brandTokens.has(t)
  );
  const queryTokens = Array.from(new Set([...queryTokensBase, ...queryTokensRaw]));

  if (queryTokensBase.length > 0) {
    const noBrandKey = normKey(queryTokensBase.join(' '));
    for (const it of items) {
      const itemBrandTokens = new Set(tokenize(it.brand || '', new Set()));
      const candKeyFull = normKey(tokenize(it.name, ITEM_NOISE_WORDS).join(' '));
      const candKeyNoBrand = normKey(
        tokenize(it.name, ITEM_NOISE_WORDS)
          .filter((t) => !itemBrandTokens.has(t))
          .join(' ')
      );
      if ((candKeyFull && candKeyFull === noBrandKey) || (candKeyNoBrand && candKeyNoBrand === noBrandKey)) {
        return { item: it, confidence: 'EXACT' };
      }
    }
  }

  // 3. Token similarity scoring (stripping item's own brand prefix like "TYJ" so "TYJ SPRING ROLL SHEET" matches "SPRING ROLL (WHEAT FLOUR 250 MM SHEET)")
  let best: { item: ItemDoc; score: number } | null = null;
  for (const it of items) {
    const itemBrandTokens = new Set(tokenize(it.brand || '', new Set()));
    const candTokensFull = tokenize(it.name, ITEM_NOISE_WORDS);
    const candTokensNoBrand = candTokensFull.filter((t) => !itemBrandTokens.has(t));
    if (!candTokensFull.length) continue;

    const scores = [
      computeTokenScore(queryTokensBase, candTokensFull),
      computeTokenScore(queryTokens, candTokensFull),
    ];
    if (candTokensNoBrand.length > 0 && candTokensNoBrand.length !== candTokensFull.length) {
      scores.push(
        computeTokenScore(queryTokensBase, candTokensNoBrand),
        computeTokenScore(queryTokens, candTokensNoBrand)
      );
    }
    const score = Math.max(...scores);
    if (!best || score > best.score) {
      best = { item: it, score };
    }
  }

  if (!best) return { item: null, confidence: 'NONE' };
  if (best.score >= 0.74) return { item: best.item, confidence: 'STRONG' };
  if (best.score >= 0.58) return { item: best.item, confidence: 'POSSIBLE' };
  return { item: null, confidence: 'NONE' };
}

export function findBestVendor(
  vendorName: string,
  suppliers: SupplierDoc[]
): { supplier: SupplierDoc | null; confidence: 'EXACT' | 'STRONG' | 'NONE' } {
  const clean = vendorName.trim();
  if (!clean || !suppliers.length) return { supplier: null, confidence: 'NONE' };
  const targetKey = normKey(clean);
  for (const s of suppliers) {
    if (normKey(s.name) === targetKey) {
      return { supplier: s, confidence: 'EXACT' };
    }
  }

  const qTokens = tokenize(clean, VENDOR_NOISE_WORDS);
  if (!qTokens.length) return { supplier: null, confidence: 'NONE' };
  let best: { supplier: SupplierDoc; score: number } | null = null;
  for (const s of suppliers) {
    const cTokens = tokenize(s.name, VENDOR_NOISE_WORDS);
    if (!cTokens.length) continue;
    const score = computeTokenScore(qTokens, cTokens);
    if (!best || score > best.score) {
      best = { supplier: s, score };
    }
  }

  if (best && best.score >= 0.65) {
    return { supplier: best.supplier, confidence: 'STRONG' };
  }
  return { supplier: null, confidence: 'NONE' };
}

export function computeExTaxRate(rate: number, gstPct: number, rateIncludesTax: boolean): number {
  const r = Number.isFinite(rate) && rate >= 0 ? rate : 0;
  const g = Number.isFinite(gstPct) && gstPct > 0 ? gstPct : 0;
  if (!rateIncludesTax || g <= 0) return Number(r.toFixed(4));
  return Number((r / (1 + g / 100)).toFixed(4));
}

export function applyUnitConversion(
  ln: ReviewInvoiceLine,
  rawFactor: number,
  targetUomRaw: string,
  targetPackSizeRaw?: string
): ReviewInvoiceLine {
  const factor = Number.isFinite(rawFactor) && rawFactor > 0 ? rawFactor : 1;
  if (factor === 1 && !targetUomRaw) return ln;
  const targetUom = normalizeUomToken(targetUomRaw || ln.convertTargetUom || 'KG', 'KG');
  const isLooseBase = targetUom === 'KG' || targetUom === 'G' || targetUom === 'LTR' || targetUom === 'ML';
  const targetPackSize = targetPackSizeRaw
    ? normalizePackType(targetPackSizeRaw, targetUom)
    : isLooseBase
      ? 'LOOSE'
      : normalizePackType(targetUom, targetUom);

  const newQty = Number((ln.origQty * factor).toFixed(4));
  const newRate = Number((ln.origRate / factor).toFixed(4));
  const newRawRate = Number((ln.origRawRate / factor).toFixed(4));

  return {
    ...ln,
    qty: newQty,
    rate: newRate,
    rawRate: newRawRate,
    uom: targetUom,
    packSize: targetPackSize,
    packQty: isLooseBase ? 1 : ln.origPackQty > 0 && ln.origPackSize !== targetPackSize ? 1 : ln.packQty,
    packCapacityUom: isLooseBase ? targetUom : ln.packCapacityUom,
    isConverted: true,
    convertFactor: factor,
    convertTargetUom: targetUom,
    convertTargetPackSize: targetPackSize,
  };
}

export function revertUnitConversion(ln: ReviewInvoiceLine): ReviewInvoiceLine {
  return {
    ...ln,
    qty: ln.origQty,
    rate: ln.origRate,
    rawRate: ln.origRawRate,
    uom: ln.origUom,
    packSize: ln.origPackSize,
    packQty: ln.origPackQty,
    packCapacityUom: ln.origPackCapUom,
    isConverted: false,
  };
}

function resolveLinePackFromInvoiceAndMaster(
  rawDesc: string,
  invUomRaw: string,
  invPackTypeRaw: string,
  invPackQtyRaw: number,
  invPackCapRaw: string,
  it: ItemDoc | null,
  lastPur: PurchaseDoc | null
): {
  uom: string;
  packSize: string;
  packQty: number;
  packCapacityUom: string;
  inheritedFromMaster: boolean;
  isBulkOuter: boolean;
} {
  const extracted = extractPackInfoFromText(rawDesc);
  const invUom = normalizeUomToken(invUomRaw || extracted.packType || 'PKT', 'PKT');
  const invPackType = normalizePackType(invPackTypeRaw || extracted.packType || invUom, invUom);

  const explicitBulkOuter =
    BULK_OUTER_UNITS.has(invUom) ||
    BULK_OUTER_UNITS.has(invPackType) ||
    Boolean(extracted.packType && BULK_OUTER_UNITS.has(extracted.packType));

  const packQty =
    invPackQtyRaw && invPackQtyRaw !== 1
      ? invPackQtyRaw
      : extracted.packQty !== null
        ? extracted.packQty
        : it?.packQty || 1;

  const packCapacityUom =
    invPackQtyRaw && invPackQtyRaw !== 1
      ? normalizeUomToken(invPackCapRaw, extracted.packCapacityUom || 'G')
      : extracted.packCapacityUom
        ? extracted.packCapacityUom
        : normalizeUomToken(invPackCapRaw || it?.packCapacityUom || 'KG', 'KG');

  // If invoice billed in a bulk outer pack (BOX/BAG/CRT), keep the outer pack on orig* so converter handles it cleanly
  if (explicitBulkOuter) {
    const outerUnit = BULK_OUTER_UNITS.has(invUom)
      ? invUom
      : BULK_OUTER_UNITS.has(invPackType)
        ? invPackType
        : extracted.packType || 'BOX';
    const outerPack = normalizePackType(outerUnit, outerUnit);
    return {
      uom: outerUnit,
      packSize: outerPack,
      packQty: packQty > 0 ? packQty : 1,
      packCapacityUom: packCapacityUom || outerUnit,
      inheritedFromMaster: false,
      isBulkOuter: true,
    };
  }

  // PRIORITY: If matched to an existing Item Master record (or last GRN), inherit its container type (e.g. BTL, JAR, TIN, CAN, KG)!
  if (it) {
    const masterPack = (it.packSize || lastPur?.packSize || '').toUpperCase().trim();
    const masterUom = normalizeUomToken(it.uom || it.unit || lastPur?.uom || '', 'NOS');
    const hasSpecificMasterContainer =
      masterPack && masterPack !== 'LOOSE' && PACK_TYPES.includes(masterPack);
    if (hasSpecificMasterContainer) {
      return {
        uom: UOM_OPTIONS.includes(masterUom) && !['KG', 'G', 'LTR', 'ML'].includes(masterUom)
          ? masterUom
          : masterPack,
        packSize: masterPack,
        packQty: packQty > 0 ? packQty : it.packQty || 1,
        packCapacityUom: packCapacityUom || normalizeUomToken(it.packCapacityUom || masterUom, 'G'),
        inheritedFromMaster: true,
        isBulkOuter: packQty >= 10 && (packCapacityUom === 'KG' || packCapacityUom === 'LTR'),
      };
    }
    if (['KG', 'G', 'LTR', 'ML'].includes(masterUom)) {
      return {
        uom: masterUom,
        packSize: 'LOOSE',
        packQty: packQty > 0 ? packQty : 1,
        packCapacityUom: packCapacityUom || masterUom,
        inheritedFromMaster: true,
        isBulkOuter: packQty >= 10 && (packCapacityUom === 'KG' || packCapacityUom === 'LTR'),
      };
    }
  }

  // Smart container heuristic for unmatched sauce/mustard/oil/vinegar lines
  const upperDesc = rawDesc.toUpperCase();
  const looksLikeBottle =
    /\b(SAUCE|MUSTARD|VINEGAR|SYRUP|KETCHUP|CHUTNEY|DRESSING|ESSENCE|LIQUID|WINE)\b/.test(upperDesc) &&
    !/\b(POUCH|PKT|PACK|PACKET|SACHET)\b/.test(upperDesc);
  if (looksLikeBottle && invPackType === 'PKT') {
    return {
      uom: 'BTL',
      packSize: 'BTL',
      packQty: packQty > 0 ? packQty : 1,
      packCapacityUom: packCapacityUom || 'ML',
      inheritedFromMaster: false,
      isBulkOuter: false,
    };
  }

  const isPacked =
    (packQty > 1 && ['G', 'ML', 'NOS', 'PCS'].includes(packCapacityUom)) ||
    (extracted.packQty !== null && !['KG', 'G', 'LTR', 'ML'].includes(invUom)) ||
    (invPackType && invPackType !== 'LOOSE');

  const finalUom = isPacked && ['KG', 'G', 'LTR', 'ML'].includes(invUom) ? 'PKT' : invUom;
  const finalPackSize = isPacked ? normalizePackType(extracted.packType || invPackType || 'PKT', finalUom) : 'LOOSE';

  return {
    uom: finalUom,
    packSize: finalPackSize,
    packQty: packQty > 0 ? packQty : 1,
    packCapacityUom: packCapacityUom || finalUom,
    inheritedFromMaster: false,
    isBulkOuter: packQty >= 10 && (packCapacityUom === 'KG' || packCapacityUom === 'LTR'),
  };
}

function resolveSuggestedConversion(
  rawDesc: string,
  origUom: string,
  origPackSize: string,
  origPackQty: number,
  origPackCapUom: string,
  origRate: number,
  invInnerUnits: number,
  invInnerUom: string,
  it: ItemDoc | null,
  lastPur: PurchaseDoc | null
): {
  factor: number;
  targetUom: string;
  targetPackSize: string;
  autoApply: boolean;
  isBulkOuter: boolean;
  hint: string;
} {
  const fromText = extractInnerUnitsFromText(rawDesc);
  const masterUom = it ? normalizeUomToken(it.uom || it.unit || lastPur?.uom || '', '') : '';
  const masterPack = it ? (it.packSize || lastPur?.packSize || '').toUpperCase().trim() : '';

  const isOuterBox = BULK_OUTER_UNITS.has(origUom) || BULK_OUTER_UNITS.has(origPackSize);

  // Check historical rate ratio (catches e.g. 2 BOX @ ₹2240 when last GRN was ₹140/PKT -> ratio 16!)
  const ratioMult = lastPur ? guessMultiplierFromRateRatio(origRate, lastPur.rate) : 0;

  // Case A: Outer BOX / CRT / CASE / BUNDLE (e.g. "REFINED OIL 16 LTR BOX" -> 16 PKT/LTR @ rate/16)
  if (isOuterBox && origUom !== 'BAG' && origPackSize !== 'BAG') {
    const packQtyBulk =
      origPackQty > 1 && ['KG', 'LTR', 'NOS', 'PCS'].includes(origPackCapUom) ? origPackQty : 0;
    const innerCount =
      invInnerUnits > 1
        ? invInnerUnits
        : fromText.count > 1
          ? fromText.count
          : packQtyBulk > 1
            ? packQtyBulk
            : ratioMult > 1
              ? ratioMult
              : 1;

    let targetUom = invInnerUom || fromText.unit || (packQtyBulk > 1 ? origPackCapUom : 'PKT');
    let targetPackSize =
      targetUom === 'KG' || targetUom === 'LTR' ? 'LOOSE' : normalizePackType(targetUom, targetUom);
    if (it) {
      if (masterPack && masterPack !== 'LOOSE' && !BULK_OUTER_UNITS.has(masterPack) && PACK_TYPES.includes(masterPack)) {
        targetPackSize = masterPack;
        targetUom = !BULK_OUTER_UNITS.has(masterUom) && masterUom ? masterUom : masterPack;
      } else if (['KG', 'G', 'LTR', 'ML'].includes(masterUom)) {
        targetUom = masterUom;
        targetPackSize = 'LOOSE';
      }
    }

    const hint =
      ratioMult > 1 && innerCount === ratioMult && lastPur
        ? `Past GRN was ₹${lastPur.rate.toFixed(0)}/${lastPur.uom || targetUom} — likely ${innerCount} ${targetUom} per ${origUom}`
        : innerCount <= 1
          ? `Check how many units / LTR are inside 1 ${origUom} before applying!`
          : '';

    const autoApply = Boolean(
      innerCount > 1 &&
        it &&
        masterUom &&
        !BULK_OUTER_UNITS.has(masterUom) &&
        masterUom !== origUom &&
        (invInnerUnits > 1 || fromText.count > 1 || packQtyBulk > 1)
    );
    return {
      factor: innerCount,
      targetUom,
      targetPackSize,
      autoApply,
      isBulkOuter: true,
      hint,
    };
  }

  // Case B: Bulk weight/volume BAG / TIN / CAN (e.g. "MAIDA 50KG BAG" -> 50 KG)
  const isBagOrBulkWeight =
    origUom === 'BAG' ||
    origPackSize === 'BAG' ||
    origUom === 'TIN' ||
    origUom === 'CAN' ||
    (origPackQty >= 5 && (origPackCapUom === 'KG' || origPackCapUom === 'LTR'));

  if (isBagOrBulkWeight && origPackQty > 1 && (origPackCapUom === 'KG' || origPackCapUom === 'LTR')) {
    const targetUom = origPackCapUom;
    const autoApply = Boolean(it && (masterUom === targetUom || masterPack === 'LOOSE'));
    return {
      factor: origPackQty,
      targetUom,
      targetPackSize: 'LOOSE',
      autoApply,
      isBulkOuter: true,
      hint: '',
    };
  }

  // Case C: Invoice didn't say BOX, but rate jumped >= 1.8× vs last GRN (e.g. misread BOX as PKT!)
  if (ratioMult > 1 && lastPur) {
    const targetUom = normalizeUomToken(lastPur.uom || masterUom || origUom, origUom);
    const targetPackSize =
      targetUom === 'KG' || targetUom === 'LTR'
        ? 'LOOSE'
        : normalizePackType(lastPur.packSize || masterPack || targetUom, targetUom);
    return {
      factor: ratioMult,
      targetUom,
      targetPackSize,
      autoApply: false,
      isBulkOuter: true,
      hint: `Invoice rate ₹${origRate.toFixed(0)} is ~${ratioMult}× your last GRN (₹${lastPur.rate.toFixed(0)}/${targetUom}) — is this a BOX/BAG of ${ratioMult}?`,
    };
  }

  return {
    factor: 1,
    targetUom: masterUom || origUom,
    targetPackSize: origPackSize,
    autoApply: false,
    isBulkOuter: false,
    hint: '',
  };
}

export function remapLineToExistingItem(
  ln: ReviewInvoiceLine,
  it: ItemDoc | null,
  purchases: PurchaseDoc[] = []
): ReviewInvoiceLine {
  if (!it) {
    return {
      ...ln,
      matchedItemName: '',
      matchConfidence: 'NONE',
      oldMasterBrand: '',
      brandChanged: false,
      updateMasterBrand: false,
      inheritedFromMaster: false,
      lastGrnSummary: '',
      conversionHint: '',
    };
  }
  const baseLine = ln.isConverted ? revertUnitConversion(ln) : ln;
  const lastPur = getLatestPurchaseForItem(it.name, purchases);
  const pack = resolveLinePackFromInvoiceAndMaster(
    baseLine.rawDescription,
    baseLine.origUom,
    baseLine.origPackSize,
    baseLine.origPackQty,
    baseLine.origPackCapUom,
    it,
    lastPur
  );
  const oldBrand = (it.brand || '').trim();
  const invBrand = baseLine.invoiceBrand.trim();
  const changed = Boolean(invBrand) && normKey(oldBrand) !== normKey(invBrand);

  const lastGrnSummary = lastPur
    ? `Last GRN: ${lastPur.qty} ${lastPur.uom || ''} @ ₹${lastPur.rate.toFixed(2)}/${lastPur.uom || 'unit'}`
    : '';

  const updated: ReviewInvoiceLine = {
    ...baseLine,
    matchedItemName: it.name,
    matchConfidence: 'EXACT',
    category: it.category || baseLine.category,
    hsnCode: baseLine.hsnCode || it.hsnCode || '',
    oldMasterBrand: oldBrand,
    brand: invBrand || oldBrand || baseLine.brand,
    brandChanged: changed,
    updateMasterBrand: changed,
    packSize: pack.packSize,
    packQty: pack.packQty,
    packCapacityUom: pack.packCapacityUom,
    uom: pack.uom,
    inheritedFromMaster: pack.inheritedFromMaster,
    isBulkOuter: pack.isBulkOuter,
    origUom: pack.isBulkOuter ? baseLine.origUom : pack.uom,
    origPackSize: pack.isBulkOuter ? baseLine.origPackSize : pack.packSize,
    lastGrnSummary,
    conversionHint: '',
  };

  const conv = resolveSuggestedConversion(
    updated.rawDescription,
    updated.origUom,
    updated.origPackSize,
    updated.origPackQty,
    updated.origPackCapUom,
    updated.origRate,
    0,
    updated.convertTargetUom,
    it,
    lastPur
  );
  updated.isBulkOuter = conv.isBulkOuter;
  updated.convertFactor = conv.factor > 1 ? conv.factor : updated.convertFactor || 1;
  updated.convertTargetUom = conv.targetUom;
  updated.convertTargetPackSize = conv.targetPackSize;
  updated.conversionHint = conv.hint;
  if (conv.autoApply && conv.factor > 1) {
    return applyUnitConversion(updated, conv.factor, conv.targetUom, conv.targetPackSize);
  }
  return updated;
}

export function buildReviewLinesFromParsed(
  parsed: ParsedInvoiceResult,
  items: ItemDoc[],
  purchases: PurchaseDoc[] = []
): ReviewInvoiceLine[] {
  return parsed.lines.map((ln, idx) => {
    const extracted = extractPackInfoFromText(ln.rawDescription);
    const match = findBestExistingItem(ln.baseItemName, ln.rawDescription, ln.brand, items);
    const it = match.item;
    const lastPur = it ? getLatestPurchaseForItem(it.name, purchases) : null;

    const pack = resolveLinePackFromInvoiceAndMaster(
      ln.rawDescription,
      ln.uom,
      ln.packType,
      ln.packQty,
      ln.packCapacityUom,
      it,
      lastPur
    );

    const oldMasterBrand = (it?.brand || '').trim();
    const invoiceBrand = (ln.brand || '').trim();
    const brandChanged =
      Boolean(it) &&
      Boolean(invoiceBrand) &&
      normKey(oldMasterBrand) !== normKey(invoiceBrand);

    const gstPct = Number.isFinite(ln.gstPct)
      ? Math.min(100, Math.max(0, ln.gstPct))
      : Number(it?.gst || 0);

    const rawRate =
      ln.rate > 0
        ? ln.rate
        : ln.qty > 0 && ln.taxableAmount > 0
          ? Number((ln.taxableAmount / ln.qty).toFixed(4))
          : 0;
    const effectiveExTaxRate =
      ln.rate > 0
        ? computeExTaxRate(rawRate, gstPct, parsed.rateIncludesTax)
        : rawRate;
    const origQty = ln.qty > 0 ? ln.qty : 1;

    const cleanCustomName =
      (ln.baseItemName || extracted.strippedName || ln.rawDescription).trim().toUpperCase();

    const conv = resolveSuggestedConversion(
      ln.rawDescription,
      pack.uom,
      pack.packSize,
      pack.packQty,
      pack.packCapacityUom,
      effectiveExTaxRate,
      Number(ln.innerUnits || 0),
      String(ln.innerUnitUom || ''),
      it,
      lastPur
    );

    const lastGrnSummary = lastPur
      ? `Last GRN: ${lastPur.qty} ${lastPur.uom || ''} @ ₹${lastPur.rate.toFixed(2)}/${lastPur.uom || 'unit'}`
      : '';

    const baseLine: ReviewInvoiceLine = {
      id: `inv_ln_${idx}_${Date.now()}`,
      include: true,
      rawDescription: ln.rawDescription,
      matchedItemName: it ? it.name : '',
      customItemName: cleanCustomName,
      matchConfidence: match.confidence,
      oldMasterBrand,
      invoiceBrand,
      brand: invoiceBrand || oldMasterBrand,
      brandChanged,
      updateMasterBrand: brandChanged,
      hsnCode: (ln.hsnCode || it?.hsnCode || '').trim(),
      category: (it?.category || '').trim(),
      packSize: pack.packSize,
      packQty: pack.packQty,
      packCapacityUom: pack.packCapacityUom,
      uom: pack.uom,
      qty: origQty,
      rawRate,
      rate: effectiveExTaxRate,
      gst: gstPct,
      expiryDate: '',
      inheritedFromMaster: pack.inheritedFromMaster,
      isBulkOuter: conv.isBulkOuter,
      origQty,
      origUom: pack.uom,
      origPackSize: pack.packSize,
      origPackQty: pack.packQty,
      origPackCapUom: pack.packCapacityUom,
      origRawRate: rawRate,
      origRate: effectiveExTaxRate,
      isConverted: false,
      convertFactor: conv.factor > 1 ? conv.factor : 1,
      convertTargetUom: conv.targetUom,
      convertTargetPackSize: conv.targetPackSize,
      conversionHint: conv.hint,
      lastGrnSummary,
    };

    if (conv.autoApply && conv.factor > 1) {
      return applyUnitConversion(baseLine, conv.factor, conv.targetUom, conv.targetPackSize);
    }
    return baseLine;
  });
}

export async function fileToUploadPayload(
  file: File
): Promise<{ fileBase64: string; mimeType: string }> {
  const mime = (file.type || '').toLowerCase();
  const isPdf = mime === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');

  if (isPdf) {
    const dataUrl = await readFileAsDataUrl(file);
    return {
      fileBase64: dataUrl.replace(/^data:[^;]+;base64,/, ''),
      mimeType: 'application/pdf',
    };
  }

  // Compress camera/phone images for fast mobile upload
  const compressed = await compressImageToJpeg(file, 1600, 0.82);
  return {
    fileBase64: compressed.replace(/^data:[^;]+;base64,/, ''),
    mimeType: 'image/jpeg',
  };
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read the selected file.'));
    reader.readAsDataURL(file);
  });
}

function compressImageToJpeg(file: File, maxDim: number, quality: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        URL.revokeObjectURL(objectUrl);
        let { width, height } = img;
        if (!width || !height) {
          reject(new Error('Invalid image dimensions.'));
          return;
        }
        if (width > maxDim || height > maxDim) {
          const scale = maxDim / Math.max(width, height);
          width = Math.round(width * scale);
          height = Math.round(height * scale);
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas compression unavailable.'));
          return;
        }
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      } catch (e) {
        reject(e instanceof Error ? e : new Error('Failed to process image.'));
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Could not load the image file.'));
    };
    img.src = objectUrl;
  });
}
