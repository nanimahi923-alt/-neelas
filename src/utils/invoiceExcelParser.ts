import * as XLSX from 'xlsx';
import {
  extractInnerUnitsFromText,
  extractPackInfoFromText,
  normalizePackType,
  normalizeUomToken,
  type ParsedInvoiceLine,
  type ParsedInvoiceResult,
} from './invoiceMatch';

type ColKey =
  | 'item'
  | 'brand'
  | 'hsn'
  | 'qty'
  | 'uom'
  | 'packSize'
  | 'rate'
  | 'taxable'
  | 'gstPct'
  | 'cgstPct'
  | 'sgstPct'
  | 'igstPct'
  | 'cgstAmt'
  | 'sgstAmt'
  | 'igstAmt'
  | 'taxAmt'
  | 'total'
  | 'vendor'
  | 'invoiceNo'
  | 'invoiceDate'
  | 'paymentMode';

const COL_PATTERNS: Record<ColKey, string[]> = {
  item: [
    'item name',
    'product name',
    'description of goods',
    'item description',
    'description',
    'particulars',
    'material name',
    'material',
    'product',
    'item',
    'sku name',
    'goods',
    'name of item',
  ],
  brand: ['brand', 'brand name', 'make', 'manufacturer', 'mfr', 'company'],
  hsn: ['hsn code', 'hsn/sac', 'hsn', 'sac code', 'sac'],
  qty: [
    'billed qty',
    'inv qty',
    'invoice qty',
    'quantity',
    'qty',
    'qnty',
    'count',
    'billed quantity',
  ],
  uom: ['purchase uom', 'pack unit', 'uom', 'unit of measure', 'unit', 'per', 'measure'],
  packSize: ['pack size', 'packing', 'net wt', 'weight', 'variant', 'capacity', 'pack'],
  rate: [
    'unit rate',
    'unit price',
    'basic rate',
    'rate/unit',
    'landing rate',
    'price',
    'rate',
    'ptr',
    'cost',
  ],
  taxable: [
    'taxable value',
    'taxable amt',
    'taxable amount',
    'taxable',
    'basic value',
    'basic amount',
    'base amount',
    'net value',
    'subtotal',
    'sub total',
  ],
  gstPct: ['gst %', 'gst%', 'gst rate', 'tax %', 'tax%', 'tax rate', 'igst/gst %', 'gst'],
  cgstPct: ['cgst %', 'cgst%', 'cgst rate'],
  sgstPct: ['sgst %', 'sgst%', 'sgst rate'],
  igstPct: ['igst %', 'igst%', 'igst rate'],
  cgstAmt: ['cgst amt', 'cgst amount', 'cgst value', 'cgst'],
  sgstAmt: ['sgst amt', 'sgst amount', 'sgst value', 'sgst'],
  igstAmt: ['igst amt', 'igst amount', 'igst value', 'igst'],
  taxAmt: ['tax amount', 'tax amt', 'total tax', 'gst amount', 'gst amt'],
  total: [
    'line total',
    'total amount',
    'total amt',
    'gross amount',
    'final amount',
    'net amount',
    'net total',
    'amount',
    'total',
    'value',
  ],
  vendor: ['vendor name', 'supplier name', 'vendor', 'supplier', 'seller', 'party name', 'party'],
  invoiceNo: ['invoice no', 'invoice number', 'inv no', 'bill no', 'bill number', 'invoice #'],
  invoiceDate: ['invoice date', 'inv date', 'bill date', 'date'],
  paymentMode: ['payment mode', 'payment type', 'pay mode', 'cash/credit', 'terms'],
};

function normHeader(val: unknown): string {
  return String(val ?? '')
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/[():.,]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function toNum(val: unknown): number {
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  const s = String(val ?? '')
    .replace(/[₹$,]/g, '')
    .replace(/\s+/g, '')
    .replace(/%/g, '');
  if (!s || s === '-') return 0;
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}

function parseExcelOrTextDate(val: unknown): string {
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, '0');
    const d = String(val.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  if (typeof val === 'number' && val > 25000 && val < 80000) {
    const parsed = XLSX.SSF.parse_date_code(val);
    if (parsed && parsed.y && parsed.m && parsed.d) {
      return `${String(parsed.y).padStart(4, '0')}-${String(parsed.m).padStart(2, '0')}-${String(parsed.d).padStart(2, '0')}`;
    }
  }
  const s = String(val ?? '').trim();
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const dmy = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/);
  if (dmy) {
    const d = dmy[1].padStart(2, '0');
    const m = dmy[2].padStart(2, '0');
    const y = dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3];
    return `${y}-${m}-${d}`;
  }
  const dt = new Date(s);
  if (!Number.isNaN(dt.getTime()) && dt.getFullYear() >= 2000 && dt.getFullYear() <= 2100) {
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
  }
  return '';
}

function matchColumnKey(headerRaw: string): { key: ColKey; score: number } | null {
  if (!headerRaw) return null;
  let best: { key: ColKey; score: number } | null = null;
  const keys = Object.keys(COL_PATTERNS) as ColKey[];
  for (const key of keys) {
    const patterns = COL_PATTERNS[key];
    for (let i = 0; i < patterns.length; i++) {
      const p = patterns[i];
      if (headerRaw === p) {
        const sc = 100 - i;
        if (!best || sc > best.score) best = { key, score: sc };
        break;
      }
      if (headerRaw.includes(p)) {
        // Avoid matching "gst" header to "gst amt" or "cgst" to "gst"
        if (key === 'gstPct' && (headerRaw.includes('cgst') || headerRaw.includes('sgst') || headerRaw.includes('igst') || headerRaw.includes('amt') || headerRaw.includes('amount') || headerRaw.includes('value') || headerRaw.includes('hsn'))) {
          continue;
        }
        if ((key === 'cgstAmt' || key === 'sgstAmt' || key === 'igstAmt') && headerRaw.includes('%')) {
          continue;
        }
        if (key === 'total' && (headerRaw.includes('tax') || headerRaw.includes('sub'))) {
          continue;
        }
        if (key === 'uom' && headerRaw.includes('price')) {
          continue;
        }
        if (key === 'rate' && headerRaw.includes('tax rate')) {
          continue;
        }
        if (key === 'item' && (headerRaw.includes('brand') || headerRaw.includes('code') || headerRaw.includes('hsn'))) {
          continue;
        }
        const sc = 70 - i;
        if (!best || sc > best.score) best = { key, score: sc };
      }
    }
  }
  return best;
}

function detectHeaderRow(rows: unknown[][]): {
  rowIdx: number;
  colMap: Partial<Record<ColKey, number>>;
} | null {
  let bestRowIdx = -1;
  let bestScore = 0;
  let bestMap: Partial<Record<ColKey, number>> = {};

  const maxScan = Math.min(rows.length, 30);
  for (let r = 0; r < maxScan; r++) {
    const row = rows[r] || [];
    const colMap: Partial<Record<ColKey, number>> = {};
    const usedScore: Partial<Record<ColKey, number>> = {};
    let rowScore = 0;

    for (let c = 0; c < row.length; c++) {
      const h = normHeader(row[c]);
      if (!h || h.length > 45) continue;
      const m = matchColumnKey(h);
      if (!m) continue;
      if (colMap[m.key] === undefined || m.score > (usedScore[m.key] || 0)) {
        colMap[m.key] = c;
        usedScore[m.key] = m.score;
        rowScore += m.score;
      }
    }

    const hasCore =
      colMap.item !== undefined &&
      (colMap.qty !== undefined || colMap.rate !== undefined || colMap.total !== undefined || colMap.taxable !== undefined);
    if (hasCore && rowScore > bestScore) {
      bestScore = rowScore;
      bestRowIdx = r;
      bestMap = colMap;
    }
  }

  if (bestRowIdx < 0) return null;
  return { rowIdx: bestRowIdx, colMap: bestMap };
}

function snapGstPct(rawPct: number): number {
  if (rawPct <= 0) return 0;
  const slabs = [0, 3, 5, 12, 18, 28];
  for (const s of slabs) {
    if (Math.abs(rawPct - s) <= 0.65) return s;
  }
  return Number(rawPct.toFixed(1));
}

function extractTopMetadata(rows: unknown[][], headerRowIdx: number): {
  vendorName: string;
  vendorGstin: string;
  vendorPhone: string;
  invoiceNo: string;
  invoiceDate: string;
  paymentMode: 'CASH' | 'CREDIT' | 'UNKNOWN';
  paymentHint: string;
} {
  let vendorName = '';
  let vendorGstin = '';
  let vendorPhone = '';
  let invoiceNo = '';
  let invoiceDate = '';
  let paymentMode: 'CASH' | 'CREDIT' | 'UNKNOWN' = 'UNKNOWN';
  let paymentHint = '';

  const scanLimit = Math.min(headerRowIdx, 18);
  for (let r = 0; r < scanLimit; r++) {
    const row = rows[r] || [];
    for (let c = 0; c < row.length; c++) {
      const cell = String(row[c] ?? '').trim();
      if (!cell) continue;
      const lower = cell.toLowerCase();
      const nextVal = String(row[c + 1] ?? '').trim() || String(row[c + 2] ?? '').trim();

      if (!vendorName && /^(vendor|supplier|seller|from|party)(\s*name)?\s*[:=-]/i.test(cell)) {
        vendorName = cell.replace(/^[^:=-]+[:=-]\s*/, '').trim() || nextVal;
      } else if (!vendorName && /^(vendor|supplier|seller|party)(\s*name)?$/i.test(cell) && nextVal) {
        vendorName = nextVal;
      }

      if (!invoiceNo && /^(invoice|inv|bill)\s*(no\.?|number|#)\s*[:=-]/i.test(cell)) {
        invoiceNo = cell.replace(/^[^:=-]+[:=-]\s*/, '').trim() || nextVal;
      } else if (!invoiceNo && /^(invoice|inv|bill)\s*(no\.?|number|#)$/i.test(cell) && nextVal) {
        invoiceNo = nextVal;
      }

      if (!invoiceDate && /^(invoice|inv|bill)?\s*date\s*[:=-]/i.test(cell)) {
        const inline = cell.replace(/^[^:=-]+[:=-]\s*/, '').trim();
        invoiceDate = parseExcelOrTextDate(inline) || parseExcelOrTextDate(row[c + 1]) || parseExcelOrTextDate(row[c + 2]);
      } else if (!invoiceDate && /^(invoice|inv|bill)?\s*date$/i.test(cell)) {
        invoiceDate = parseExcelOrTextDate(row[c + 1]) || parseExcelOrTextDate(row[c + 2]);
      }

      if (!vendorGstin) {
        const gstMatch = cell.match(/\b([0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z])\b/);
        if (gstMatch) vendorGstin = gstMatch[1];
      }

      if (!vendorPhone && /(phone|mobile|mob|tel|contact)/i.test(lower)) {
        const ph = (cell + ' ' + nextVal).match(/\b(\+?\d[\d\s-]{8,14}\d)\b/);
        if (ph) vendorPhone = ph[1].replace(/\s+/g, '');
      }

      if (paymentMode === 'UNKNOWN' && /(payment|terms|mode)/i.test(lower)) {
        const combo = `${cell} ${nextVal}`.toUpperCase();
        if (/\b(CASH|PAID|UPI|CARD|NEFT|IMPS|RTGS)\b/.test(combo)) {
          paymentMode = 'CASH';
          paymentHint = `${cell} ${nextVal}`.trim().slice(0, 60);
        } else if (/\b(CREDIT|DUE|ON ACCOUNT|LEDGER)\b/.test(combo)) {
          paymentMode = 'CREDIT';
          paymentHint = `${cell} ${nextVal}`.trim().slice(0, 60);
        }
      }
    }
  }

  return { vendorName, vendorGstin, vendorPhone, invoiceNo, invoiceDate, paymentMode, paymentHint };
}

function isSummaryOrNoiseRow(itemText: string): 'TOTAL' | 'SUBTOTAL' | 'DISCOUNT' | 'TRANSPORT' | 'ROUNDOFF' | 'SKIP' | null {
  const norm = itemText.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!norm) return 'SKIP';
  if (/^(grand total|net payable|invoice total|bill total|total payable|amount payable|total incl|final total)\b/.test(norm)) {
    return 'TOTAL';
  }
  if (/^(total|net total)\b/.test(norm) && norm.length <= 20) {
    return 'TOTAL';
  }
  if (/^(sub total|subtotal|taxable total|total taxable|basic total)\b/.test(norm)) {
    return 'SUBTOTAL';
  }
  if (/^(discount|less discount|trade discount|cash discount|disc)\b/.test(norm)) {
    return 'DISCOUNT';
  }
  if (/^(transport|freight|delivery|shipping|packing|forwarding|loading|handling|cartage)\b/.test(norm)) {
    return 'TRANSPORT';
  }
  if (/^(round off|roundoff|rounding|round)\b/.test(norm)) {
    return 'ROUNDOFF';
  }
  if (/^(cgst|sgst|igst|utgst|total tax|total gst|tax summary|bank details|declaration|authorised|authorized|terms and conditions|thank you|for )\b/.test(norm)) {
    return 'SKIP';
  }
  return null;
}

export async function parseInvoiceSpreadsheetFile(file: File): Promise<ParsedInvoiceResult> {
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: 'array', cellDates: true });
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) {
    throw new Error('The uploaded Excel/CSV file is empty.');
  }
  const sheet = workbook.Sheets[sheetName];
  const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '', blankrows: false });
  if (!rows.length) {
    throw new Error('No rows found in the uploaded file.');
  }

  const detected = detectHeaderRow(rows);
  if (!detected) {
    throw new Error(
      'Could not detect invoice columns. Make sure your Excel/CSV has headers like Item Name, Qty, Rate, UOM, GST %.'
    );
  }

  const { rowIdx, colMap } = detected;
  const meta = extractTopMetadata(rows, rowIdx);

  let vendorName = meta.vendorName;
  let invoiceNo = meta.invoiceNo;
  let invoiceDate = meta.invoiceDate;
  let paymentMode = meta.paymentMode;
  let paymentHint = meta.paymentHint;

  let subtotal = 0;
  let discountAmount = 0;
  let cgstTotal = 0;
  let sgstTotal = 0;
  let igstTotal = 0;
  let transportAmount = 0;
  let roundOff = 0;
  let grandTotal = 0;

  const lines: ParsedInvoiceLine[] = [];

  for (let r = rowIdx + 1; r < rows.length; r++) {
    const row = rows[r] || [];
    const rawDesc = colMap.item !== undefined ? String(row[colMap.item] ?? '').trim() : '';
    const joinedRowText = row.map((v) => String(v ?? '').trim()).filter(Boolean).join(' ');
    if (!joinedRowText) continue;

    // Check summary/footer rows using item column or first non-empty label cell
    const labelForSummary = rawDesc || String(row[0] ?? '').trim() || String(row[1] ?? '').trim();
    const summaryKind = isSummaryOrNoiseRow(labelForSummary);
    if (summaryKind) {
      const nums = row.map((v) => toNum(v)).filter((n) => Math.abs(n) > 0);
      const lastNum = nums.length ? nums[nums.length - 1] : 0;
      if (summaryKind === 'TOTAL' && lastNum > 0) grandTotal = Math.max(grandTotal, lastNum);
      else if (summaryKind === 'SUBTOTAL' && lastNum > 0) subtotal = lastNum;
      else if (summaryKind === 'DISCOUNT' && Math.abs(lastNum) > 0) discountAmount += Math.abs(lastNum);
      else if (summaryKind === 'TRANSPORT' && lastNum > 0) transportAmount += lastNum;
      else if (summaryKind === 'ROUNDOFF' && Math.abs(lastNum) < 10) roundOff = lastNum;
      continue;
    }

    // Skip repeated header rows
    if (normHeader(rawDesc) === normHeader(rows[rowIdx][colMap.item!])) continue;

    // Populate header metadata from flat CSV columns if present
    if (!vendorName && colMap.vendor !== undefined) vendorName = String(row[colMap.vendor] ?? '').trim();
    if (!invoiceNo && colMap.invoiceNo !== undefined) invoiceNo = String(row[colMap.invoiceNo] ?? '').trim();
    if (!invoiceDate && colMap.invoiceDate !== undefined) invoiceDate = parseExcelOrTextDate(row[colMap.invoiceDate]);
    if (paymentMode === 'UNKNOWN' && colMap.paymentMode !== undefined) {
      const pm = String(row[colMap.paymentMode] ?? '').toUpperCase();
      if (/\b(CASH|PAID|UPI|CARD)\b/.test(pm)) {
        paymentMode = 'CASH';
        paymentHint = pm.slice(0, 40);
      } else if (/\b(CREDIT|DUE)\b/.test(pm)) {
        paymentMode = 'CREDIT';
        paymentHint = pm.slice(0, 40);
      }
    }

    const qty = colMap.qty !== undefined ? toNum(row[colMap.qty]) : 0;
    const rate = colMap.rate !== undefined ? toNum(row[colMap.rate]) : 0;
    const taxableCol = colMap.taxable !== undefined ? toNum(row[colMap.taxable]) : 0;
    const totalCol = colMap.total !== undefined ? toNum(row[colMap.total]) : 0;

    // Skip rows with no numeric data at all (e.g. category headings / notes)
    if (!rawDesc || (qty <= 0 && rate <= 0 && taxableCol <= 0 && totalCol <= 0)) {
      continue;
    }

    const brand = colMap.brand !== undefined ? String(row[colMap.brand] ?? '').trim() : '';
    const hsnCode = colMap.hsn !== undefined ? String(row[colMap.hsn] ?? '').trim() : '';
    const packColText = colMap.packSize !== undefined ? String(row[colMap.packSize] ?? '').trim() : '';
    const uomColText = colMap.uom !== undefined ? String(row[colMap.uom] ?? '').trim() : '';

    const combinedDesc = [rawDesc, packColText].filter(Boolean).join(' ').trim();
    const extracted = extractPackInfoFromText(combinedDesc);
    const inner = extractInnerUnitsFromText(combinedDesc);

    const rawUom = normalizeUomToken(uomColText || extracted.packType || 'PKT', 'PKT');
    const packType = normalizePackType(extracted.packType || uomColText || rawUom, rawUom);
    const packQty = extracted.packQty !== null && extracted.packQty > 0 ? extracted.packQty : 1;
    const packCapacityUom = extracted.packCapacityUom || (rawUom === 'PKT' ? 'G' : rawUom);

    const cgstAmt = colMap.cgstAmt !== undefined ? Math.max(0, toNum(row[colMap.cgstAmt])) : 0;
    const sgstAmt = colMap.sgstAmt !== undefined ? Math.max(0, toNum(row[colMap.sgstAmt])) : 0;
    const igstAmt = colMap.igstAmt !== undefined ? Math.max(0, toNum(row[colMap.igstAmt])) : 0;
    const taxAmt = colMap.taxAmt !== undefined ? Math.max(0, toNum(row[colMap.taxAmt])) : cgstAmt + sgstAmt + igstAmt;

    cgstTotal += cgstAmt;
    sgstTotal += sgstAmt;
    igstTotal += igstAmt;

    const effectiveQty = qty > 0 ? qty : 1;
    const taxableAmount =
      taxableCol > 0
        ? taxableCol
        : rate > 0 && qty > 0
          ? Number((rate * qty).toFixed(2))
          : totalCol > 0 && taxAmt > 0
            ? Number((totalCol - taxAmt).toFixed(2))
            : totalCol;

    let gstPct = 0;
    if (colMap.gstPct !== undefined && toNum(row[colMap.gstPct]) > 0) {
      gstPct = toNum(row[colMap.gstPct]);
    } else if (colMap.cgstPct !== undefined || colMap.sgstPct !== undefined || colMap.igstPct !== undefined) {
      const cPct = colMap.cgstPct !== undefined ? toNum(row[colMap.cgstPct]) : 0;
      const sPct = colMap.sgstPct !== undefined ? toNum(row[colMap.sgstPct]) : 0;
      const iPct = colMap.igstPct !== undefined ? toNum(row[colMap.igstPct]) : 0;
      gstPct = iPct > 0 ? iPct : cPct + sPct;
    } else if (taxAmt > 0 && taxableAmount > 0) {
      gstPct = snapGstPct((taxAmt / taxableAmount) * 100);
    }
    gstPct = Math.min(100, Math.max(0, gstPct));

    const effectiveRate =
      rate > 0 ? rate : taxableAmount > 0 ? Number((taxableAmount / effectiveQty).toFixed(4)) : 0;

    const lineTotal =
      totalCol > 0
        ? totalCol
        : Number((taxableAmount * (1 + gstPct / 100)).toFixed(2));

    lines.push({
      rawDescription: rawDesc,
      baseItemName: extracted.strippedName || rawDesc,
      brand,
      hsnCode,
      qty: effectiveQty,
      uom: rawUom,
      packType,
      packQty,
      packCapacityUom,
      rate: effectiveRate,
      gstPct,
      taxableAmount,
      lineTotal,
      innerUnits: inner.count > 1 ? inner.count : 0,
      innerUnitUom: inner.count > 1 ? inner.unit : '',
    });
  }

  if (!lines.length) {
    throw new Error(
      'No valid item rows were found in this Excel/CSV file. Check that Qty and Rate columns contain numbers.'
    );
  }

  if (subtotal <= 0) {
    subtotal = Number(lines.reduce((s, l) => s + l.taxableAmount, 0).toFixed(2));
  }
  const computedGstSum =
    cgstTotal + sgstTotal + igstTotal > 0
      ? cgstTotal + sgstTotal + igstTotal
      : lines.reduce((s, l) => s + (l.taxableAmount * l.gstPct) / 100, 0);
  if (grandTotal <= 0) {
    grandTotal = Number((subtotal + computedGstSum - discountAmount + transportAmount + roundOff).toFixed(2));
  }

  return {
    vendorName,
    vendorGstin: meta.vendorGstin,
    vendorPhone: meta.vendorPhone,
    invoiceNo,
    invoiceDate,
    paymentMode,
    paymentHint,
    rateIncludesTax: false,
    subtotal,
    discountAmount,
    cgstTotal,
    sgstTotal,
    igstTotal,
    transportAmount,
    roundOff,
    grandTotal,
    lines,
  };
}

export function downloadSampleInvoiceTemplate(): void {
  const sampleRows = [
    ['Vendor Name:', 'HYPERPURE'],
    ['Invoice No:', 'INV-2026-101'],
    ['Invoice Date:', new Date().toISOString().slice(0, 10)],
    ['Payment Mode:', ''],
    [],
    ['Item Name', 'Brand', 'HSN Code', 'Pack Size', 'Qty', 'UOM', 'Rate', 'GST %', 'Amount'],
    ['POTATO STARCH 500GM', 'EVEREST', '1108', '500GM', 4, 'PKT', 90, 5, 360],
    ['DIJON MUSTARD 850GM', 'MAILLE', '2103', '850GM', 2, 'BTL', 300, 12, 600],
    ['REFINED OIL 16 LTR BOX', 'FORTUNE', '1512', '16 LTR', 2, 'BOX', 2240, 5, 4480],
    ['MAIDA 50KG BAG', 'LOCAL', '1101', '50KG', 1, 'BAG', 2200, 0, 2200],
    ['SPRING ROLL (WHEAT FLOUR 250 MM SHEET)', 'TYJ', '1905', '1 PKT', 5, 'PKT', 120, 5, 600],
  ];
  const ws = XLSX.utils.aoa_to_sheet(sampleRows);
  ws['!cols'] = [
    { wch: 38 },
    { wch: 14 },
    { wch: 10 },
    { wch: 12 },
    { wch: 8 },
    { wch: 8 },
    { wch: 10 },
    { wch: 8 },
    { wch: 12 },
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Invoice');
  XLSX.writeFile(wb, 'GRN_Invoice_Template.xlsx');
}
