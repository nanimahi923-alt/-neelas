import type { IncomingMessage, ServerResponse } from 'node:http';
import { GoogleGenAI } from '@google/genai';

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
  innerUnits: number;
  innerUnitUom: string;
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

const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'application/pdf',
]);

const MAX_BASE64_LENGTH = 10 * 1024 * 1024; // ~7.5 MB binary

const INVOICE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    vendorName: { type: 'string' },
    vendorGstin: { type: 'string' },
    vendorPhone: { type: 'string' },
    invoiceNo: { type: 'string' },
    invoiceDate: { type: 'string' },
    paymentMode: { type: 'string', enum: ['CASH', 'CREDIT', 'UNKNOWN'] },
    paymentHint: { type: 'string' },
    rateIncludesTax: { type: 'boolean' },
    subtotal: { type: 'number' },
    discountAmount: { type: 'number' },
    cgstTotal: { type: 'number' },
    sgstTotal: { type: 'number' },
    igstTotal: { type: 'number' },
    transportAmount: { type: 'number' },
    roundOff: { type: 'number' },
    grandTotal: { type: 'number' },
    lines: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          rawDescription: { type: 'string' },
          baseItemName: { type: 'string' },
          brand: { type: 'string' },
          hsnCode: { type: 'string' },
          qty: { type: 'number' },
          uom: { type: 'string' },
          packType: { type: 'string' },
          packQty: { type: 'number' },
          packCapacityUom: { type: 'string' },
          rate: { type: 'number' },
          gstPct: { type: 'number' },
          taxableAmount: { type: 'number' },
          lineTotal: { type: 'number' },
          innerUnits: { type: 'number' },
          innerUnitUom: { type: 'string' },
        },
        required: [
          'rawDescription',
          'baseItemName',
          'brand',
          'hsnCode',
          'qty',
          'uom',
          'packType',
          'packQty',
          'packCapacityUom',
          'rate',
          'gstPct',
          'taxableAmount',
          'lineTotal',
          'innerUnits',
          'innerUnitUom',
        ],
      },
    },
  },
  required: [
    'vendorName',
    'vendorGstin',
    'vendorPhone',
    'invoiceNo',
    'invoiceDate',
    'paymentMode',
    'paymentHint',
    'rateIncludesTax',
    'subtotal',
    'discountAmount',
    'cgstTotal',
    'sgstTotal',
    'igstTotal',
    'transportAmount',
    'roundOff',
    'grandTotal',
    'lines',
  ],
};

const EXTRACTION_PROMPT = [
  'You are reading a vendor purchase invoice (photo or PDF) for a restaurant/hotel inventory GRN.',
  'Extract all fields accurately as structured JSON matching the provided schema.',
  'Rules:',
  '1. vendorName: seller/supplier business name from the top of the invoice (NOT the buyer/customer).',
  '2. invoiceDate: normalize to YYYY-MM-DD (e.g. 21/12/2026 -> 2026-12-21). Empty string if unreadable.',
  '3. paymentMode: return "CASH" ONLY if explicitly marked Paid/Cash/UPI/Card/NEFT/IMPS; return "CREDIT" ONLY if explicitly marked Credit/On Account/Due/Balance; otherwise return "UNKNOWN". Put the short printed wording in paymentHint.',
  '4. rateIncludesTax: true ONLY if line rate column clearly includes GST/tax (e.g. "MRP" or "Incl. Tax"); usually false for GST tax invoices where CGST/SGST/IGST are added below.',
  '5. For EVERY product line item:',
  '   - rawDescription: exact printed item text.',
  '   - baseItemName: clean core item name with pack weights/volumes and brand removed, BUT ALWAYS KEEP THE FULL DISTINCTIVE PRODUCT IDENTITY AND PRODUCT DIMENSIONS (like MM/CM for sheets). Examples:',
  '     * "EVEREST POTATO STARCH 500GM" -> baseItemName: "POTATO STARCH", brand: "EVEREST", packType: "PKT", packQty: 500, packCapacityUom: "G", uom: "PKT".',
  '     * "SPRING ROLL (WHEAT FLOUR 250 MM SHEET)" -> baseItemName: "SPRING ROLL SHEET" (NEVER shorten to "FLOUR" or "WHEAT FLOUR").',
  '     * "DIJON MUSTARD 850GM" -> baseItemName: "DIJON MUSTARD", packType: "BTL" (or "JAR"), packQty: 850, packCapacityUom: "G", uom: "BTL".',
  '     * "LIGHT SOY SAUCE 500ML" -> baseItemName: "LIGHT SOY SAUCE", packType: "BTL", packQty: 500, packCapacityUom: "ML", uom: "BTL".',
  '     * "REFINED OIL 16 LTR BOX" or "SUNFLOWER OIL 16X1L" -> baseItemName: "REFINED OIL", packType: "BOX", packQty: 16, packCapacityUom: "LTR", uom: "BOX", innerUnits: 16, innerUnitUom: "LTR".',
  '   - brand: manufacturer/brand name if printed on the line or item description (empty string if none).',
  '   - hsnCode: HSN/SAC code digits if printed (empty string if none).',
  '   - qty: READ THE EXACT PRINTED BILLED QTY COLUMN (e.g. if 2 boxes, qty is 2; if 16 pouches billed directly, qty is 16). NEVER guess or divide/multiply qty yourself.',
  '   - uom: READ THE EXACT PRINTED UNIT COLUMN (PKT, BOX, BTL, TIN, CAN, JAR, BAG, KG, G, LTR, ML, NOS, PCS, DOZ, TRAY, ROLL, BUNDLE, CRT). NEVER change BOX/CASE/CTN/BAG/TIN to PKT. For sauces, mustards, vinegars, syrups, ketchups, oils prefer BTL/JAR/TIN/CAN when no unit column is printed.',
  '   - packType: uppercase container type if packed (PKT, BOX, BTL, TIN, CAN, JAR, BAG, CRT, TRAY, ROLL, BUNDLE, NOS), or LOOSE if sold by loose weight/volume (e.g. loose KG/LTR).',
  '   - packQty: numeric net weight/volume/count inside ONE printed purchase unit (e.g. 500 for 500GM, 50 for 50KG BAG, 16 for 16 LTR BOX, 15 for 15 LTR TIN, 250 for 250ML). Default 1.',
  '   - packCapacityUom: uppercase unit for packQty (G, KG, ML, LTR, NOS, PCS). Match packQty (e.g. 500GM -> packQty 500, packCapacityUom "G"; 50KG -> packQty 50, packCapacityUom "KG"; 16 LTR -> packQty 16, packCapacityUom "LTR").',
  '   - innerUnits: for ANY bulk outer pack (BOX/CRT/CASE/BAG/TIN/BUNDLE), put the total inner pieces or total LTR/KG inside ONE outer pack (e.g. "REFINED OIL 16 LTR BOX" -> innerUnits: 16, innerUnitUom: "LTR"; "REFINED OIL 12 X 1LTR BOX" -> innerUnits: 12, innerUnitUom: "LTR"; "MAIDA 50KG BAG" -> innerUnits: 50, innerUnitUom: "KG"). Put 0 if single retail pack.',
  '   - innerUnitUom: uppercase unit for innerUnits (PKT, BTL, TIN, CAN, JAR, LTR, KG, NOS, PCS), or empty string if innerUnits is 0.',
  '   - rate: printed unit rate per purchase unit.',
  '   - gstPct: TOTAL GST percent for that line (combine CGST% + SGST%, or use IGST%). E.g. 2.5% CGST + 2.5% SGST = 5. Use 0 if exempt/not printed.',
  '   - taxableAmount: taxable value before GST (0 if not shown).',
  '   - lineTotal: final line amount including GST if shown (0 if not shown).',
  '6. Do NOT invent items or totals. Ignore blank rows, headers, bank details, and signatures.',
  '7. discountAmount, transportAmount, roundOff: numeric values (0 if absent; roundOff may be negative).',
].join('\n');

function toFiniteNumber(val: unknown, fallback = 0): number {
  const n = typeof val === 'number' ? val : Number(String(val ?? '').replace(/[^0-9.-]/g, ''));
  return Number.isFinite(n) ? n : fallback;
}

function cleanStr(val: unknown, maxLen: number): string {
  return String(val ?? '').trim().slice(0, maxLen);
}

function normalizeDate(val: unknown): string {
  const s = cleanStr(val, 40);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const dmy = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/);
  if (dmy) {
    const d = dmy[1].padStart(2, '0');
    const m = dmy[2].padStart(2, '0');
    let y = dmy[3];
    if (y.length === 2) y = `20${y}`;
    return `${y}-${m}-${d}`;
  }
  return '';
}

function normalizeUnit(val: unknown, fallback: string): string {
  const raw = cleanStr(val, 24).toUpperCase().replace(/[^A-Z]/g, '');
  if (!raw) return fallback;
  const map: Record<string, string> = {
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
    NUM: 'NOS',
    NUMBER: 'NOS',
    EA: 'NOS',
    EACH: 'NOS',
    DOZEN: 'DOZ',
    CRATE: 'CRT',
    CARTON: 'CRT',
    CTN: 'CRT',
    TRAYS: 'TRAY',
    ROLLS: 'ROLL',
  };
  return map[raw] || raw;
}

function normalizeParsedInvoice(raw: unknown): ParsedInvoiceResult {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const rawMode = cleanStr(obj.paymentMode, 20).toUpperCase();
  const paymentMode: 'CASH' | 'CREDIT' | 'UNKNOWN' =
    rawMode === 'CASH' ? 'CASH' : rawMode === 'CREDIT' ? 'CREDIT' : 'UNKNOWN';

  const rawLines = Array.isArray(obj.lines) ? obj.lines : [];
  const lines: ParsedInvoiceLine[] = [];
  for (const item of rawLines) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const rawDescription = cleanStr(r.rawDescription, 220);
    const baseItemName = cleanStr(r.baseItemName || rawDescription, 180);
    if (!rawDescription && !baseItemName) continue;
    const qty = Math.max(0, toFiniteNumber(r.qty, 0));
    const uom = normalizeUnit(r.uom, 'PKT');
    const packType = normalizeUnit(r.packType, uom === 'KG' || uom === 'G' || uom === 'LTR' || uom === 'ML' ? 'LOOSE' : uom);
    const packQty = Math.max(0.001, toFiniteNumber(r.packQty, 1));
    const packCapacityUom = normalizeUnit(r.packCapacityUom, uom === 'PKT' ? 'G' : uom);
    const gstPct = Math.min(100, Math.max(0, toFiniteNumber(r.gstPct, 0)));
    const rate = Math.max(0, toFiniteNumber(r.rate, 0));
    lines.push({
      rawDescription: rawDescription || baseItemName,
      baseItemName: baseItemName || rawDescription,
      brand: cleanStr(r.brand, 120),
      hsnCode: cleanStr(r.hsnCode, 30),
      qty,
      uom,
      packType,
      packQty,
      packCapacityUom,
      rate,
      gstPct,
      taxableAmount: Math.max(0, toFiniteNumber(r.taxableAmount, 0)),
      lineTotal: Math.max(0, toFiniteNumber(r.lineTotal, 0)),
      innerUnits: Math.max(0, toFiniteNumber(r.innerUnits, 0)),
      innerUnitUom: cleanStr(r.innerUnitUom, 24) ? normalizeUnit(r.innerUnitUom, '') : '',
    });
  }

  return {
    vendorName: cleanStr(obj.vendorName, 160),
    vendorGstin: cleanStr(obj.vendorGstin, 30),
    vendorPhone: cleanStr(obj.vendorPhone, 40),
    invoiceNo: cleanStr(obj.invoiceNo, 100),
    invoiceDate: normalizeDate(obj.invoiceDate),
    paymentMode,
    paymentHint: cleanStr(obj.paymentHint, 120),
    rateIncludesTax: Boolean(obj.rateIncludesTax),
    subtotal: Math.max(0, toFiniteNumber(obj.subtotal, 0)),
    discountAmount: Math.max(0, toFiniteNumber(obj.discountAmount, 0)),
    cgstTotal: Math.max(0, toFiniteNumber(obj.cgstTotal, 0)),
    sgstTotal: Math.max(0, toFiniteNumber(obj.sgstTotal, 0)),
    igstTotal: Math.max(0, toFiniteNumber(obj.igstTotal, 0)),
    transportAmount: Math.max(0, toFiniteNumber(obj.transportAmount, 0)),
    roundOff: toFiniteNumber(obj.roundOff, 0),
    grandTotal: Math.max(0, toFiniteNumber(obj.grandTotal, 0)),
    lines,
  };
}

function extractTextFromInteraction(interaction: unknown): string {
  const it = interaction as {
    output_text?: string;
    outputs?: Array<{ type?: string; text?: string; content?: Array<{ text?: string }> }>;
  };
  if (typeof it?.output_text === 'string' && it.output_text.trim()) {
    return it.output_text.trim();
  }
  if (Array.isArray(it?.outputs)) {
    for (const out of it.outputs) {
      if (typeof out?.text === 'string' && out.text.trim()) {
        return out.text.trim();
      }
      if (Array.isArray(out?.content)) {
        const joined = out.content
          .map((c) => (typeof c?.text === 'string' ? c.text : ''))
          .join('')
          .trim();
        if (joined) return joined;
      }
    }
  }
  return '';
}

function parseJsonLoose(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) throw new Error('Empty response from invoice reader.');
  try {
    return JSON.parse(trimmed);
  } catch {
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced) return JSON.parse(fenced[1].trim());
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(trimmed.slice(start, end + 1));
    }
    throw new Error('Could not parse extracted invoice JSON.');
  }
}

export async function handleInvoiceParseBody(
  body: unknown
): Promise<{ status: number; payload: Record<string, unknown> }> {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    return {
      status: 500,
      payload: {
        error:
          'Invoice reader service is not configured on this server (missing GEMINI_API_KEY).',
      },
    };
  }

  const input = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const rawBase64 = typeof input.fileBase64 === 'string' ? input.fileBase64.trim() : '';
  const rawMime = typeof input.mimeType === 'string' ? input.mimeType.trim().toLowerCase() : '';

  if (!rawBase64) {
    return { status: 400, payload: { error: 'Missing invoice file data.' } };
  }

  const mimeType = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
  if (!ALLOWED_MIME_TYPES.has(mimeType)) {
    return {
      status: 400,
      payload: { error: 'Unsupported file format. Upload JPG, PNG, WEBP, or PDF.' },
    };
  }

  const cleanBase64 = rawBase64.replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
  if (!cleanBase64 || cleanBase64.length > MAX_BASE64_LENGTH) {
    return {
      status: 413,
      payload: { error: 'Invoice file is too large. Please upload a clearer photo or smaller PDF (max ~7 MB).' },
    };
  }

  try {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: { 'User-Agent': 'aistudio-build' },
      },
    });

    const contentType = mimeType === 'application/pdf' ? 'document' : 'image';
    const interaction = await ai.interactions.create({
      model: 'gemini-3.5-flash-lite',
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: INVOICE_JSON_SCHEMA,
      } as never,
      input: [
        {
          type: contentType,
          mime_type: mimeType,
          data: cleanBase64,
        },
        {
          type: 'text',
          text: EXTRACTION_PROMPT,
        },
      ] as never,
    });

    const text = extractTextFromInteraction(interaction);
    const parsedRaw = parseJsonLoose(text);
    const invoice = normalizeParsedInvoice(parsedRaw);

    if (!invoice.lines.length) {
      return {
        status: 422,
        payload: {
          error:
            'No item lines could be read from this invoice. Please upload a sharper, straight photo or PDF.',
          invoice,
        },
      };
    }

    return { status: 200, payload: { ok: true, invoice } };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to extract invoice details.';
    const isQuota = /429|quota|rate limit/i.test(message);
    return {
      status: isQuota ? 429 : 500,
      payload: {
        error: isQuota
          ? 'Invoice reader is temporarily busy. Please try again in a few seconds.'
          : 'Could not read this invoice right now. Please try again with a clearer image or PDF.',
      },
    };
  }
}

export function sendJson(res: ServerResponse, status: number, payload: Record<string, unknown>) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

export async function readJsonBody(req: IncomingMessage, maxBytes = 12 * 1024 * 1024): Promise<unknown> {
  const existing = (req as { body?: unknown }).body;
  if (existing && typeof existing === 'object') return existing;
  if (typeof existing === 'string' && existing.trim()) {
    return JSON.parse(existing);
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new Error('Request payload too large.');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw);
}
