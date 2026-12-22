import type { ItemDoc, SupplierDoc } from '../types/inventory';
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
  for (const tok of tokens) {
    const up = tok.toUpperCase().replace(/[^A-Z]/g, '');
    if (PACK_WORDS.has(up)) {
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

  // Strongly favor matching all words of an existing master item (e.g. "POTATO STARCH" inside "EVEREST POTATO STARCH 500GM")
  if (exactHits === candSet.size) {
    return 0.85 + 0.15 * precision;
  }
  return recall * 0.65 + precision * 0.35;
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

  // 2. Remove brand tokens from raw description and check exact match again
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
      const candKey = normKey(tokenize(it.name, ITEM_NOISE_WORDS).join(' '));
      if (candKey && candKey === noBrandKey) {
        return { item: it, confidence: 'EXACT' };
      }
    }
  }

  // 3. Token similarity scoring
  let best: { item: ItemDoc; score: number } | null = null;
  for (const it of items) {
    const candTokens = tokenize(it.name, ITEM_NOISE_WORDS);
    if (!candTokens.length) continue;
    const sBase = computeTokenScore(queryTokensBase, candTokens);
    const sAll = computeTokenScore(queryTokens, candTokens);
    const score = Math.max(sBase, sAll);
    if (!best || score > best.score) {
      best = { item: it, score };
    }
  }

  if (!best) return { item: null, confidence: 'NONE' };
  if (best.score >= 0.85) return { item: best.item, confidence: 'STRONG' };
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

export function buildReviewLinesFromParsed(
  parsed: ParsedInvoiceResult,
  items: ItemDoc[]
): ReviewInvoiceLine[] {
  return parsed.lines.map((ln, idx) => {
    const extracted = extractPackInfoFromText(ln.rawDescription);
    const match = findBestExistingItem(ln.baseItemName, ln.rawDescription, ln.brand, items);
    const it = match.item;

    // Resolve pack size/qty/uom: prefer invoice printed pack (e.g. 500GM -> PKT, 500, G)
    const rawPackQty =
      ln.packQty && ln.packQty !== 1
        ? ln.packQty
        : extracted.packQty !== null
          ? extracted.packQty
          : it?.packQty || ln.packQty || 1;

    const rawCapUom =
      ln.packQty && ln.packQty !== 1
        ? normalizeUomToken(ln.packCapacityUom, extracted.packCapacityUom || 'G')
        : extracted.packCapacityUom
          ? extracted.packCapacityUom
          : normalizeUomToken(ln.packCapacityUom || it?.packCapacityUom || 'KG', 'KG');

    const rawUom = normalizeUomToken(
      extracted.packQty && !['KG', 'G', 'LTR', 'ML'].includes(normalizeUomToken(ln.uom, 'PKT'))
        ? ln.uom
        : extracted.packType || ln.uom || it?.uom || 'PKT',
      'PKT'
    );

    const isPacked =
      (rawPackQty > 1 && (rawCapUom === 'G' || rawCapUom === 'ML' || rawCapUom === 'NOS' || rawCapUom === 'PCS')) ||
      (extracted.packQty !== null && !['KG', 'G', 'LTR', 'ML'].includes(rawUom)) ||
      (ln.packType && ln.packType !== 'LOOSE');

    const finalUom = isPacked && ['KG', 'G', 'LTR', 'ML'].includes(rawUom) ? 'PKT' : rawUom;
    const finalPackSize = isPacked
      ? normalizePackType(extracted.packType || ln.packType || 'PKT', finalUom)
      : 'LOOSE';

    const oldMasterBrand = (it?.brand || '').trim();
    const invoiceBrand = (ln.brand || '').trim();
    const brandChanged =
      Boolean(it) &&
      Boolean(invoiceBrand) &&
      normKey(oldMasterBrand) !== normKey(invoiceBrand);

    const gstPct = Number.isFinite(ln.gstPct)
      ? Math.min(100, Math.max(0, ln.gstPct))
      : Number(it?.gst || 0);

    // Compute rate: if rate is missing but taxableAmount & qty exist, derive it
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

    const cleanCustomName =
      (ln.baseItemName || extracted.strippedName || ln.rawDescription).trim().toUpperCase();

    return {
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
      packSize: finalPackSize,
      packQty: rawPackQty > 0 ? rawPackQty : 1,
      packCapacityUom: rawCapUom || finalUom,
      uom: finalUom,
      qty: ln.qty > 0 ? ln.qty : 1,
      rawRate,
      rate: effectiveExTaxRate,
      gst: gstPct,
      expiryDate: '',
    };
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
