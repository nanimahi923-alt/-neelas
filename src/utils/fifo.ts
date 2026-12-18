import type {
  ItemDoc,
  OpeningStockDoc,
  PurchaseChargeDoc,
  PurchaseDoc,
  IssueDoc,
  StockBaselineDoc,
  SupplierDoc,
  VendorTransactionDoc,
  WastageDoc,
  WorkspaceData,
} from '../types/inventory';

export function todayStr(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function nowTimeHm(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function nowDateTimeStr(): string {
  const d = new Date();
  const h = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  const s = String(d.getSeconds()).padStart(2, '0');
  return `${todayStr()} ${h}:${min}:${s}`;
}

export function formatINR(value: number): string {
  const n = Number.isFinite(value) ? value : 0;
  return `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function formatQty(value: number): string {
  const n = Number.isFinite(value) ? value : 0;
  if (Math.abs(n - Math.round(n)) < 1e-6) return String(Math.round(n));
  return Number(n.toFixed(3)).toString();
}

export function normKey(v?: string): string {
  return String(v || '').trim().toUpperCase();
}

export function uomMultiplier(fromUom?: string, toUom?: string): number {
  const a = normKey(fromUom);
  const b = normKey(toUom);
  if (!a || !b || a === b) return 1.0;
  if ((a === 'NOS' && b === 'PCS') || (a === 'PCS' && b === 'NOS')) return 1.0;
  if (a === 'G' && b === 'KG') return 0.001;
  if (a === 'KG' && b === 'G') return 1000.0;
  if (a === 'ML' && b === 'LTR') return 0.001;
  if (a === 'LTR' && b === 'ML') return 1000.0;
  return 1.0;
}

export function packToBaseQty(
  qtyPacks: number,
  packCapacity: number,
  capacityUom: string | undefined,
  baseUom: string | undefined
): number {
  const q = Number(qtyPacks || 0);
  const cap = Number(packCapacity || 1) || 1;
  return q * cap * uomMultiplier(capacityUom || baseUom, baseUom);
}

export function purchaseRatePerBase(
  packQty: number,
  capacityUom: string | undefined,
  baseUom: string | undefined,
  rate: number
): number {
  const cap = Number(packQty || 1) || 1;
  const r = Number(rate || 0);
  const basePerPack = cap * uomMultiplier(capacityUom || baseUom, baseUom);
  return basePerPack > 0 ? r / basePerPack : r;
}

export function lotBaseAndRate(
  qty: number,
  rate: number,
  packQty: number,
  capacityUom: string | undefined,
  rowUom: string | undefined,
  packType: string | undefined,
  baseUom: string | undefined
): { base: number; unitRate: number } {
  const q = Number(qty || 0);
  const r = Number(rate || 0);
  const cap = Number(packQty || 1) || 1;
  const ru = normKey(rowUom);
  const cu = normKey(capacityUom);
  const bu = normKey(baseUom);
  const pt = normKey(packType);

  const isWeightPair =
    (ru === 'KG' && bu === 'G') ||
    (ru === 'G' && bu === 'KG') ||
    (ru === 'LTR' && bu === 'ML') ||
    (ru === 'ML' && bu === 'LTR');
  const direct = pt === '' || pt === 'LOOSE' || (Boolean(ru) && ru !== cu && isWeightPair);

  if (direct) {
    const mult = uomMultiplier(ru || bu, bu);
    const base = q * mult;
    return { base, unitRate: mult > 0 ? r / mult : r };
  }
  const mult = uomMultiplier(cu || bu, bu);
  const base = q * cap * mult;
  return { base, unitRate: cap * mult > 0 ? r / (cap * mult) : r };
}

export function issueBaseQty(
  itemMaster: ItemDoc | undefined,
  qty: number,
  issueUom: string,
  packSizeFallback?: string
): number {
  const q = Number(qty || 0);
  const iu = normKey(issueUom);
  const purchaseUnit = normKey(itemMaster?.packSize);
  const packCapacity = Number(itemMaster?.packQty || 1) || 1;
  const base = normKey(itemMaster?.uom || itemMaster?.unit);

  if (!base && iu) return q;
  if (!iu || iu === base) return q;
  if ((iu === 'KG' && base === 'G') || (iu === 'G' && base === 'KG')) {
    return q * uomMultiplier(iu, base);
  }
  if ((iu === 'LTR' && base === 'ML') || (iu === 'ML' && base === 'LTR')) {
    return q * uomMultiplier(iu, base);
  }
  if (purchaseUnit && iu === purchaseUnit) {
    const capUom = normKey(itemMaster?.packCapacityUom) || base;
    return q * packCapacity * uomMultiplier(capUom, base);
  }
  const numericPack = Number(packSizeFallback || 0);
  if (Number.isFinite(numericPack) && numericPack > 0) return q * numericPack;
  return q;
}

export function resolveReqLineMeasure(
  line: {
    uom: string;
    requestedQty: number;
    packSize?: string;
    packQty?: number;
    packCapacityUom?: string;
    baseQty?: number;
    baseUom?: string;
  },
  master?: Pick<ItemDoc, 'uom' | 'unit' | 'packSize' | 'packQty' | 'packCapacityUom'>
): {
  isPack: boolean;
  packLabel: string;
  packQty: number;
  packCapacityUom: string;
  perUnitBase: number;
  totalBase: number;
  baseUom: string;
  measureText: string;
  summaryText: string;
} {
  const qty = Number(line.requestedQty || 0);
  const reqU = (line.uom || master?.uom || 'NOS').trim();
  const baseU = (line.baseUom || master?.uom || master?.unit || reqU).trim();
  const reqK = normKey(reqU);
  const baseK = normKey(baseU);

  const linePackQty = Number(line.packQty || 0);
  const hasExplicitLinePack =
    linePackQty > 0 &&
    ((Boolean(line.packSize) && normKey(line.packSize) !== 'LOOSE') ||
      (reqK !== 'LOOSE' && reqK !== baseK));

  const matchesMasterPack =
    Boolean(master?.packSize) &&
    normKey(master?.packSize) !== 'LOOSE' &&
    reqK === normKey(master?.packSize) &&
    Number(master?.packQty || 0) > 0;

  let effPackQty = 1;
  let effCapUom = reqU;
  let isPack = false;

  if (hasExplicitLinePack) {
    effPackQty = linePackQty;
    effCapUom = (line.packCapacityUom || master?.packCapacityUom || baseU).trim();
    isPack =
      reqK !== 'LOOSE' &&
      (reqK !== baseK || Math.abs(effPackQty - 1) > 1e-6 || normKey(effCapUom) !== baseK);
  } else if (matchesMasterPack && master) {
    effPackQty = Number(master.packQty || 1) || 1;
    effCapUom = (master.packCapacityUom || baseU).trim();
    isPack = true;
  }

  const perUnitBase = isPack
    ? effPackQty * uomMultiplier(effCapUom, baseU)
    : uomMultiplier(reqU, baseU);
  const totalBase =
    line.baseQty !== undefined && Number(line.baseQty) > 0
      ? Number(line.baseQty)
      : Number((qty * perUnitBase).toFixed(4));

  const measureText = isPack ? `1 ${reqU} = ${formatQty(effPackQty)} ${effCapUom}` : '';
  const summaryText = isPack
    ? `${formatQty(qty)} ${reqU} (${measureText} · Total: ${formatQty(totalBase)} ${baseU})`
    : reqK !== baseK && Math.abs(perUnitBase - 1) > 1e-6
    ? `${formatQty(qty)} ${reqU} (${formatQty(totalBase)} ${baseU})`
    : `${formatQty(qty)} ${reqU}`;

  return {
    isPack,
    packLabel: isPack ? reqU : 'LOOSE',
    packQty: isPack ? effPackQty : 1,
    packCapacityUom: isPack ? effCapUom : baseU,
    perUnitBase,
    totalBase,
    baseUom: baseU,
    measureText,
    summaryText,
  };
}

export interface FifoLot {
  type: 'opening' | 'purchase';
  docId: string;
  legacyId: number;
  dt: string;
  dtDay?: string;
  base: number;
  left: number;
  rate: number;
  packQty: number;
  expiryDate?: string;
}

const itemMasterMapCache = new WeakMap<readonly ItemDoc[], Map<string, ItemDoc>>();
const baselineMapCache = new WeakMap<readonly StockBaselineDoc[], Map<string, StockBaselineDoc>>();
const openingByItemCache = new WeakMap<readonly OpeningStockDoc[], Map<string, OpeningStockDoc[]>>();
const purchaseByItemCache = new WeakMap<readonly PurchaseDoc[], Map<string, PurchaseDoc[]>>();
const issueByItemCache = new WeakMap<readonly IssueDoc[], Map<string, IssueDoc[]>>();
const wastageByItemCache = new WeakMap<readonly WastageDoc[], Map<string, WastageDoc[]>>();

function getItemMasterMap(items: readonly ItemDoc[]): Map<string, ItemDoc> {
  let map = itemMasterMapCache.get(items);
  if (!map) {
    map = new Map<string, ItemDoc>();
    for (const it of items) {
      const k = normKey(it.name);
      if (k && !map.has(k)) map.set(k, it);
    }
    itemMasterMapCache.set(items, map);
  }
  return map;
}

function getByItemMap<T>(
  arr: readonly T[],
  cache: WeakMap<readonly T[], Map<string, T[]>>,
  getName: (row: T) => string | undefined
): Map<string, T[]> {
  let map = cache.get(arr);
  if (!map) {
    map = new Map<string, T[]>();
    for (const row of arr) {
      const k = normKey(getName(row));
      let list = map.get(k);
      if (!list) {
        list = [];
        map.set(k, list);
      }
      list.push(row);
    }
    cache.set(arr, map);
  }
  return map;
}

function getBaselineForItem(itemName: string, baselines: StockBaselineDoc[]): StockBaselineDoc | undefined {
  let map = baselineMapCache.get(baselines);
  if (!map) {
    map = new Map<string, StockBaselineDoc>();
    for (const b of baselines) {
      const k = normKey(b.item);
      if (k && !map.has(k)) map.set(k, b);
    }
    baselineMapCache.set(baselines, map);
  }
  return map.get(normKey(itemName));
}

function sortLotsChrono(a: FifoLot, b: FifoLot): number {
  if (a.dt !== b.dt) return a.dt < b.dt ? -1 : 1;
  if (a.type !== b.type) return a.type < b.type ? -1 : 1;
  if (a.legacyId !== b.legacyId) return a.legacyId - b.legacyId;
  return a.docId < b.docId ? -1 : 1;
}

export function fifoOrder(lots: FifoLot[], dt: string): FifoLot[] {
  const d = String(dt || '').slice(0, 10);
  const onOrBefore = lots.filter((l) => l.left > 1e-9 && String(l.dt || '').slice(0, 10) <= d);
  const after = lots.filter((l) => l.left > 1e-9 && String(l.dt || '').slice(0, 10) > d);
  return [...onOrBefore, ...after];
}

function consumeLotsFifo(
  lots: FifoLot[],
  dt: string,
  need0: number,
  onTake?: (qty: number, rate: number) => void
): void {
  let need = need0;
  if (need <= 1e-9) return;
  const d = String(dt || '').slice(0, 10);
  for (let i = 0; i < lots.length; i++) {
    const lot = lots[i];
    if (lot.left <= 1e-9) continue;
    const lotDay = lot.dtDay ?? String(lot.dt || '').slice(0, 10);
    if (lotDay > d) continue;
    const take = Math.min(need, lot.left);
    lot.left -= take;
    need -= take;
    if (onTake && take > 1e-9) onTake(take, lot.rate);
    if (need <= 1e-9) return;
  }
  for (let i = 0; i < lots.length; i++) {
    const lot = lots[i];
    if (lot.left <= 1e-9) continue;
    const lotDay = lot.dtDay ?? String(lot.dt || '').slice(0, 10);
    if (lotDay <= d) continue;
    const take = Math.min(need, lot.left);
    lot.left -= take;
    need -= take;
    if (onTake && take > 1e-9) onTake(take, lot.rate);
    if (need <= 1e-9) return;
  }
}

function isBeforeBaseline(
  docDt: string | undefined,
  legacyId: number | undefined,
  baseDt: string,
  cutId: number,
  isOpening: boolean
): boolean {
  if (!baseDt) return false;
  const lid = Number(legacyId || 0);
  if (cutId > 0 && lid > 0) {
    return lid <= cutId;
  }
  const d = String(docDt || '').slice(0, 10);
  return isOpening ? d < baseDt : d <= baseDt;
}

export function buildFifoLots(
  itemName: string,
  data: Pick<WorkspaceData, 'items' | 'openingStock' | 'purchases' | 'stockBaselines'>
): FifoLot[] {
  const k = normKey(itemName);
  const itemMaster = getItemMasterMap(data.items).get(k);
  const baseu = itemMaster?.uom || itemMaster?.unit || '';
  const bm = getBaselineForItem(itemName, data.stockBaselines);
  const baseDt = bm?.baselineDt || '';
  const openCut = Number(bm?.openingCutoffId || 0);
  const purchCut = Number(bm?.purchaseCutoffId || 0);

  const opRows = getByItemMap(data.openingStock, openingByItemCache, (x) => x.item).get(k) || [];
  const puRows = getByItemMap(data.purchases, purchaseByItemCache, (x) => x.item).get(k) || [];

  const lots: FifoLot[] = [];

  for (const op of opRows) {
    if (isBeforeBaseline(op.dt, op.legacyId, baseDt, openCut, true)) continue;
    const { base, unitRate } = lotBaseAndRate(
      op.qty,
      op.rate,
      op.packQty || 1,
      op.packCapacityUom || op.uom || op.unit,
      op.uom || op.unit,
      op.packSize || 'LOOSE',
      baseu
    );
    const dtStr = String(op.dt || '');
    lots.push({
      type: 'opening',
      docId: op.id,
      legacyId: Number(op.legacyId || 0),
      dt: dtStr,
      dtDay: dtStr.slice(0, 10),
      base,
      left: base,
      rate: unitRate,
      packQty: Number(op.packQty || 1),
      expiryDate: op.expiryDate,
    });
  }

  for (const pu of puRows) {
    if (isBeforeBaseline(pu.dt, pu.legacyId, baseDt, purchCut, false)) continue;
    const { base, unitRate } = lotBaseAndRate(
      pu.qty,
      pu.rate,
      pu.packQty || 1,
      pu.packCapacityUom || pu.uom,
      pu.uom,
      pu.packSize || 'LOOSE',
      baseu
    );
    const dtStr = String(pu.dt || '');
    lots.push({
      type: 'purchase',
      docId: pu.id,
      legacyId: Number(pu.legacyId || 0),
      dt: dtStr,
      dtDay: dtStr.slice(0, 10),
      base,
      left: base,
      rate: unitRate,
      packQty: Number(pu.packQty || 1),
      expiryDate: pu.expiryDate,
    });
  }

  lots.sort(sortLotsChrono);
  return lots;
}

interface OutflowTx {
  dt: string;
  typ: 0 | 1; // 0 = issue, 1 = wastage
  legacyId: number;
  docId: string;
  need: number;
}

function collectOutflows(
  itemName: string,
  data: Pick<WorkspaceData, 'items' | 'issues' | 'wastage' | 'stockBaselines'>,
  asof?: string
): OutflowTx[] {
  const k = normKey(itemName);
  const itemMaster = getItemMasterMap(data.items).get(k);
  const bm = getBaselineForItem(itemName, data.stockBaselines);
  const baseDt = bm?.baselineDt || '';
  const issueCut = Number(bm?.issueCutoffId || 0);
  const wasteCut = Number(bm?.wastageCutoffId || 0);

  const issRows = getByItemMap(data.issues, issueByItemCache, (x) => x.item).get(k) || [];
  const wasteRows = getByItemMap(data.wastage, wastageByItemCache, (x) => x.item).get(k) || [];

  const tx: OutflowTx[] = [];
  for (const iss of issRows) {
    if (isBeforeBaseline(iss.dt, iss.legacyId, baseDt, issueCut, false)) continue;
    if (asof && String(iss.dt || '').slice(0, 10) > asof) continue;
    const baseNeed =
      Number(iss.issueQtyBase || 0) > 1e-9
        ? Number(iss.issueQtyBase)
        : issueBaseQty(itemMaster, iss.qty, iss.issueUom || iss.uom || iss.unit || '');
    tx.push({
      dt: String(iss.dt || ''),
      typ: 0,
      legacyId: Number(iss.legacyId || 0),
      docId: iss.id,
      need: baseNeed,
    });
  }

  for (const w of wasteRows) {
    if (isBeforeBaseline(w.dt, w.legacyId, baseDt, wasteCut, false)) continue;
    if (asof && String(w.dt || '').slice(0, 10) > asof) continue;
    tx.push({
      dt: String(w.dt || ''),
      typ: 1,
      legacyId: Number(w.legacyId || 0),
      docId: w.id,
      need: issueBaseQty(itemMaster, w.qty, w.unit),
    });
  }

  tx.sort((a, b) => {
    if (a.dt !== b.dt) return a.dt < b.dt ? -1 : 1;
    if (a.typ !== b.typ) return a.typ - b.typ;
    if (a.legacyId !== b.legacyId) return a.legacyId - b.legacyId;
    return a.docId < b.docId ? -1 : 1;
  });

  return tx;
}

export interface StockSummary {
  opening: number;
  purchased: number;
  issued: number;
  wastage: number;
  closing: number;
  value: number;
  ratePerPack: number | null; // null => RATE MISSING
  earliestExpiry: string;
  hasMissingRate: boolean;
}

export function computeItemStockSummary(
  itemName: string,
  data: WorkspaceData,
  asof?: string
): StockSummary {
  const k = normKey(itemName);
  const itemMaster = getItemMasterMap(data.items).get(k);
  const baseu = itemMaster?.uom || itemMaster?.unit || '';
  const bm = getBaselineForItem(itemName, data.stockBaselines);
  const baseDt = bm?.baselineDt || '';
  const openCut = Number(bm?.openingCutoffId || 0);
  const purchCut = Number(bm?.purchaseCutoffId || 0);
  const issueCut = Number(bm?.issueCutoffId || 0);
  const wasteCut = Number(bm?.wastageCutoffId || 0);

  const opRows = getByItemMap(data.openingStock, openingByItemCache, (x) => x.item).get(k) || [];
  const puRows = getByItemMap(data.purchases, purchaseByItemCache, (x) => x.item).get(k) || [];
  const issRows = getByItemMap(data.issues, issueByItemCache, (x) => x.item).get(k) || [];
  const wasteRows = getByItemMap(data.wastage, wastageByItemCache, (x) => x.item).get(k) || [];

  let opening = 0;
  let purchased = 0;
  let issued = 0;
  let wastage = 0;
  const lots: FifoLot[] = [];
  const outflows: OutflowTx[] = [];

  for (const op of opRows) {
    if (isBeforeBaseline(op.dt, op.legacyId, baseDt, openCut, true)) continue;
    const dtStr = String(op.dt || '');
    const dtDay = dtStr.slice(0, 10);
    if (asof && dtDay > asof) continue;
    const { base, unitRate } = lotBaseAndRate(
      op.qty,
      op.rate,
      op.packQty || 1,
      op.packCapacityUom || op.uom || op.unit,
      op.uom || op.unit,
      op.packSize || 'LOOSE',
      baseu || op.uom || op.unit
    );
    opening += base;
    lots.push({
      type: 'opening',
      docId: op.id,
      legacyId: Number(op.legacyId || 0),
      dt: dtStr,
      dtDay,
      base,
      left: base,
      rate: unitRate,
      packQty: Number(op.packQty || 1),
      expiryDate: op.expiryDate,
    });
  }

  for (const pu of puRows) {
    if (isBeforeBaseline(pu.dt, pu.legacyId, baseDt, purchCut, false)) continue;
    const dtStr = String(pu.dt || '');
    const dtDay = dtStr.slice(0, 10);
    if (asof && dtDay > asof) continue;
    const { base, unitRate } = lotBaseAndRate(
      pu.qty,
      pu.rate,
      pu.packQty || 1,
      pu.packCapacityUom || pu.uom,
      pu.uom,
      pu.packSize || 'LOOSE',
      baseu || pu.uom
    );
    purchased += base;
    lots.push({
      type: 'purchase',
      docId: pu.id,
      legacyId: Number(pu.legacyId || 0),
      dt: dtStr,
      dtDay,
      base,
      left: base,
      rate: unitRate,
      packQty: Number(pu.packQty || 1),
      expiryDate: pu.expiryDate,
    });
  }

  for (const iss of issRows) {
    if (isBeforeBaseline(iss.dt, iss.legacyId, baseDt, issueCut, false)) continue;
    const dtStr = String(iss.dt || '');
    if (asof && dtStr.slice(0, 10) > asof) continue;
    const b =
      Number(iss.issueQtyBase || 0) > 1e-9
        ? Number(iss.issueQtyBase)
        : issueBaseQty(itemMaster, iss.qty, iss.issueUom || iss.uom || iss.unit || '');
    issued += b;
    outflows.push({
      dt: dtStr,
      typ: 0,
      legacyId: Number(iss.legacyId || 0),
      docId: iss.id,
      need: b,
    });
  }

  for (const w of wasteRows) {
    if (isBeforeBaseline(w.dt, w.legacyId, baseDt, wasteCut, false)) continue;
    const dtStr = String(w.dt || '');
    if (asof && dtStr.slice(0, 10) > asof) continue;
    const b = issueBaseQty(itemMaster, w.qty, w.unit);
    wastage += b;
    outflows.push({
      dt: dtStr,
      typ: 1,
      legacyId: Number(w.legacyId || 0),
      docId: w.id,
      need: b,
    });
  }

  const closing = opening + purchased - issued - wastage;

  if (lots.length > 1) lots.sort(sortLotsChrono);
  if (outflows.length > 1) {
    outflows.sort((a, b) => {
      if (a.dt !== b.dt) return a.dt < b.dt ? -1 : 1;
      if (a.typ !== b.typ) return a.typ - b.typ;
      if (a.legacyId !== b.legacyId) return a.legacyId - b.legacyId;
      return a.docId < b.docId ? -1 : 1;
    });
  }

  for (let i = 0; i < outflows.length; i++) {
    consumeLotsFifo(lots, outflows[i].dt, outflows[i].need);
  }

  let value = 0;
  let ratedBaseTotal = 0;
  let remainingCount = 0;
  let ratedCount = 0;
  let unratedCount = 0;
  let earliestExpiry = '';
  const today = todayStr();

  for (let i = 0; i < lots.length; i++) {
    const l = lots[i];
    if (l.left <= 1e-9) continue;
    remainingCount++;
    const r = Number(l.rate || 0);
    if (r > 0) {
      ratedCount++;
      value += l.left * r;
      ratedBaseTotal += l.left;
    } else {
      unratedCount++;
    }
    const exp = String(l.expiryDate || '').slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(exp) && exp >= today) {
      if (!earliestExpiry || exp < earliestExpiry) earliestExpiry = exp;
    }
  }

  let ratePerPack: number | null = 0;
  if (remainingCount === 0) {
    ratePerPack = 0;
  } else if (ratedCount === 0) {
    ratePerPack = null;
  } else {
    const cap = Number(itemMaster?.packQty || 1) > 0 ? Number(itemMaster?.packQty || 1) : 1;
    const avgBaseRate = ratedBaseTotal > 0 ? value / ratedBaseTotal : 0;
    ratePerPack = avgBaseRate * cap;
  }

  return {
    opening,
    purchased,
    issued,
    wastage,
    closing,
    value,
    ratePerPack,
    earliestExpiry,
    hasMissingRate: unratedCount > 0 && remainingCount > 0,
  };
}

export function fifoPreviewCost(
  itemName: string,
  baseQty: number,
  dt: string,
  data: WorkspaceData
): { cost: number; avgRate: number; breakup: string } {
  const need0 = Number(baseQty || 0);
  if (need0 <= 1e-9 || !itemName) return { cost: 0, avgRate: 0, breakup: '' };
  const itemMaster = getItemMasterMap(data.items).get(normKey(itemName));
  const baseu = itemMaster?.uom || itemMaster?.unit || 'unit';

  const lots = buildFifoLots(itemName, data);
  const outflows = collectOutflows(itemName, data);
  for (let i = 0; i < outflows.length; i++) {
    consumeLotsFifo(lots, outflows[i].dt, outflows[i].need);
  }

  const used: { qty: number; rate: number }[] = [];
  consumeLotsFifo(lots, dt, need0, (take, rate) => {
    used.push({ qty: take, rate });
  });
  const cost = used.reduce((s, u) => s + u.qty * u.rate, 0);
  const consumed = used.reduce((s, u) => s + u.qty, 0);
  const avgRate = consumed > 0 ? cost / consumed : 0;
  const breakup = used
    .map((u) => `${formatQty(u.qty)} ${baseu} @ ₹${Number(u.rate.toFixed(4))}/${baseu}`)
    .join(' + ');
  return { cost, avgRate, breakup };
}

export function computeInvoiceTotal(
  lines: PurchaseDoc[],
  charge?: PurchaseChargeDoc
): number {
  const lineSub = lines.reduce((s, l) => s + Number(l.qty || 0) * Number(l.rate || 0), 0);
  const lineGst = lines.reduce(
    (s, l) => s + (Number(l.qty || 0) * Number(l.rate || 0) * Number(l.gst || 0)) / 100,
    0
  );
  if (!charge) return lineSub + lineGst;
  const discount = Number(charge.discountAmount || 0);
  const transport = Number(charge.transport || 0);
  const tGstAmt = (transport * Number(charge.transportGst || 0)) / 100;
  const roundOff = Number(charge.roundOff || 0);

  let itemGst = 0;
  if (charge.discountGst === undefined || charge.discountGst === null) {
    // Legacy invoice (before Discount GST % existed): allocate discount proportionally across lines before item GST
    for (const l of lines) {
      const lineBase = Number(l.qty || 0) * Number(l.rate || 0);
      const share = lineSub > 0 ? lineBase / lineSub : 0;
      const discounted = Math.max(0, lineBase - discount * share);
      itemGst += (discounted * Number(l.gst || 0)) / 100;
    }
  } else {
    itemGst = lineGst - (discount * Number(charge.discountGst || 0)) / 100;
  }

  return Math.max(0, lineSub - discount) + transport + itemGst + tGstAmt + roundOff;
}

interface InvoiceGroupIndex {
  all: ReturnType<typeof computeInvoiceGroupsRaw>;
  byVendor: Map<string, ReturnType<typeof computeInvoiceGroupsRaw>>;
  byCredit: ReturnType<typeof computeInvoiceGroupsRaw>;
  byCash: ReturnType<typeof computeInvoiceGroupsRaw>;
  byVendorCredit: Map<string, ReturnType<typeof computeInvoiceGroupsRaw>>;
  byVendorCash: Map<string, ReturnType<typeof computeInvoiceGroupsRaw>>;
}

const invoiceGroupIndexCache = new WeakMap<object, WeakMap<object, InvoiceGroupIndex>>();

function computeInvoiceGroupsRaw(
  purchases: PurchaseDoc[],
  purchaseCharges: PurchaseChargeDoc[]
) {
  const map = new Map<
    string,
    { dt: string; supplier: string; invoice: string; grnNo: string; purchaseType: 'CREDIT' | 'CASH'; lines: PurchaseDoc[] }
  >();
  for (const p of purchases) {
    const pt = (p.purchaseType || 'CREDIT').toUpperCase() as 'CREDIT' | 'CASH';
    const key = `${p.dt}__${normKey(p.supplier)}__${normKey(p.invoice)}__${pt}`;
    let g = map.get(key);
    if (!g) {
      g = {
        dt: p.dt,
        supplier: p.supplier,
        invoice: p.invoice,
        grnNo: p.grnNo || '',
        purchaseType: pt,
        lines: [],
      };
      map.set(key, g);
    }
    if (!g.grnNo && p.grnNo) g.grnNo = p.grnNo;
    g.lines.push(p);
  }

  const chargesByKey = new Map<string, PurchaseChargeDoc>();
  for (const c of purchaseCharges) {
    const ck = `${c.dt}__${normKey(c.supplier)}__${normKey(c.invoice)}`;
    if (!chargesByKey.has(ck)) chargesByKey.set(ck, c);
  }

  return Array.from(map.values()).map((g) => {
    const ch = chargesByKey.get(`${g.dt}__${normKey(g.supplier)}__${normKey(g.invoice)}`);
    return {
      ...g,
      charge: ch,
      total: computeInvoiceTotal(g.lines, ch),
    };
  });
}

function getInvoiceGroupIndex(
  data: Pick<WorkspaceData, 'purchases' | 'purchaseCharges'>
): InvoiceGroupIndex {
  let byCharges = invoiceGroupIndexCache.get(data.purchases);
  if (!byCharges) {
    byCharges = new WeakMap();
    invoiceGroupIndexCache.set(data.purchases, byCharges);
  }
  let idx = byCharges.get(data.purchaseCharges);
  if (idx) return idx;

  const all = computeInvoiceGroupsRaw(data.purchases, data.purchaseCharges);
  const byVendor = new Map<string, typeof all>();
  const byCredit: typeof all = [];
  const byCash: typeof all = [];
  const byVendorCredit = new Map<string, typeof all>();
  const byVendorCash = new Map<string, typeof all>();

  for (const g of all) {
    const vk = normKey(g.supplier);
    let vList = byVendor.get(vk);
    if (!vList) {
      vList = [];
      byVendor.set(vk, vList);
    }
    vList.push(g);

    if (g.purchaseType === 'CREDIT') {
      byCredit.push(g);
      let vcList = byVendorCredit.get(vk);
      if (!vcList) {
        vcList = [];
        byVendorCredit.set(vk, vcList);
      }
      vcList.push(g);
    } else {
      byCash.push(g);
      let vcaList = byVendorCash.get(vk);
      if (!vcaList) {
        vcaList = [];
        byVendorCash.set(vk, vcaList);
      }
      vcaList.push(g);
    }
  }

  idx = { all, byVendor, byCredit, byCash, byVendorCredit, byVendorCash };
  byCharges.set(data.purchaseCharges, idx);
  return idx;
}

export function vendorInvoiceGroups(
  data: Pick<WorkspaceData, 'purchases' | 'purchaseCharges'>,
  vendorName?: string,
  purchaseType?: 'CREDIT' | 'CASH'
) {
  const idx = getInvoiceGroupIndex(data);
  const vk = vendorName ? normKey(vendorName) : '';
  if (vk) {
    if (purchaseType === 'CREDIT') return idx.byVendorCredit.get(vk) || [];
    if (purchaseType === 'CASH') return idx.byVendorCash.get(vk) || [];
    return idx.byVendor.get(vk) || [];
  }
  if (purchaseType === 'CREDIT') return idx.byCredit;
  if (purchaseType === 'CASH') return idx.byCash;
  return idx.all;
}

export function vendorOutstanding(
  vendorName: string,
  data: Pick<WorkspaceData, 'suppliers' | 'purchases' | 'purchaseCharges' | 'vendorTransactions'>,
  asof?: string
): number {
  const outMap = computeAllVendorOutstandings(data, asof);
  const vk = normKey(vendorName);
  const cached = outMap.get(vk);
  if (cached !== undefined) return cached;
  // Fallback in case vendorName appears in invoices/transactions without a suppliers master doc
  const creditInvoices = vendorInvoiceGroups(data, vendorName, 'CREDIT').filter(
    (g) => !asof || String(g.dt || '').slice(0, 10) <= asof
  );
  const credit = creditInvoices.reduce((s, g) => s + g.total, 0);
  const payments = data.vendorTransactions
    .filter(
      (t) =>
        normKey(t.vendor) === vk &&
        normKey(t.type) === 'PAYMENT' &&
        (!asof || String(t.dt || '').slice(0, 10) <= asof)
    )
    .reduce((s, t) => s + Number(t.amount || 0), 0);
  return credit - payments;
}

type SummaryAsofMap = Map<string, Map<string, StockSummary>>;
const allStockSummariesCache = new WeakMap<object, object>();

function getOrCreateWeakBranch<K extends object, V extends object>(
  wm: WeakMap<K, object>,
  key: K,
  create: () => V
): V {
  let next = wm.get(key) as V | undefined;
  if (!next) {
    next = create();
    wm.set(key, next);
  }
  return next;
}

export function computeAllStockSummaries(
  data: WorkspaceData,
  asof?: string
): Map<string, StockSummary> {
  // Warm WeakMap indexes upfront so every item reads its slice in O(1)
  getItemMasterMap(data.items);
  getByItemMap(data.openingStock, openingByItemCache, (x) => x.item);
  getByItemMap(data.purchases, purchaseByItemCache, (x) => x.item);
  getByItemMap(data.issues, issueByItemCache, (x) => x.item);
  getByItemMap(data.wastage, wastageByItemCache, (x) => x.item);

  const w1 = getOrCreateWeakBranch(allStockSummariesCache, data.items, () => new WeakMap());
  const w2 = getOrCreateWeakBranch(w1 as WeakMap<object, object>, data.openingStock, () => new WeakMap());
  const w3 = getOrCreateWeakBranch(w2 as WeakMap<object, object>, data.purchases, () => new WeakMap());
  const w4 = getOrCreateWeakBranch(w3 as WeakMap<object, object>, data.issues, () => new WeakMap());
  const w5 = getOrCreateWeakBranch(w4 as WeakMap<object, object>, data.wastage, () => new WeakMap());
  const byAsof = getOrCreateWeakBranch(
    w5 as WeakMap<object, object>,
    data.stockBaselines,
    () => new Map<string, Map<string, StockSummary>>() as unknown as SummaryAsofMap
  ) as SummaryAsofMap;

  const cacheKey = `${asof || '__LIVE__'}__${todayStr()}`;
  const cached = byAsof.get(cacheKey);
  if (cached) return cached;

  const out = new Map<string, StockSummary>();
  for (const it of data.items) {
    const k = normKey(it.name);
    out.set(k, computeItemStockSummary(it.name, data, asof));
  }
  byAsof.set(cacheKey, out);
  return out;
}

function prevDateStr(dt: string): string {
  const clean = dt.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return '';
  const [y, m, d] = clean.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d));
  utc.setUTCDate(utc.getUTCDate() - 1);
  return utc.toISOString().slice(0, 10);
}

export function computeAllStockLedgersForPeriod(
  data: WorkspaceData,
  from?: string,
  to?: string
): Map<string, StockSummary> {
  const toMap = computeAllStockSummaries(data, to || undefined);
  if (!from) return toMap;
  const prevDay = prevDateStr(from);
  if (!prevDay) return toMap;
  const beforeMap = computeAllStockSummaries(data, prevDay);
  const out = new Map<string, StockSummary>();
  for (const [k, toSum] of toMap.entries()) {
    const beforeSum = beforeMap.get(k);
    if (!beforeSum) {
      out.set(k, toSum);
      continue;
    }
    const inPeriodOpen = toSum.opening - beforeSum.opening;
    const opening = beforeSum.closing + inPeriodOpen;
    const purchased = Math.max(0, toSum.purchased - beforeSum.purchased);
    const issued = Math.max(0, toSum.issued - beforeSum.issued);
    const wastage = Math.max(0, toSum.wastage - beforeSum.wastage);
    const closing = opening + purchased - issued - wastage;
    out.set(k, {
      ...toSum,
      opening,
      purchased,
      issued,
      wastage,
      closing,
    });
  }
  return out;
}

const allVendorOutstandingsCache = new WeakMap<object, object>();

export function computeAllVendorOutstandings(
  data: Pick<WorkspaceData, 'suppliers' | 'purchases' | 'purchaseCharges' | 'vendorTransactions'>,
  asof?: string
): Map<string, number> {
  const w1 = getOrCreateWeakBranch(allVendorOutstandingsCache, data.suppliers, () => new WeakMap());
  const w2 = getOrCreateWeakBranch(w1 as WeakMap<object, object>, data.purchases, () => new WeakMap());
  const w3 = getOrCreateWeakBranch(w2 as WeakMap<object, object>, data.purchaseCharges, () => new WeakMap());
  const byAsof = getOrCreateWeakBranch(
    w3 as WeakMap<object, object>,
    data.vendorTransactions,
    () => new Map<string, Map<string, number>>()
  ) as Map<string, Map<string, number>>;

  const cacheKey = asof || '__LIVE__';
  const hit = byAsof.get(cacheKey);
  if (hit) return hit;

  const creditByVendor = new Map<string, number>();
  const creditGroups = vendorInvoiceGroups(data, undefined, 'CREDIT');
  for (const g of creditGroups) {
    if (asof && String(g.dt || '').slice(0, 10) > asof) continue;
    const vk = normKey(g.supplier);
    creditByVendor.set(vk, (creditByVendor.get(vk) || 0) + g.total);
  }

  const paidByVendor = new Map<string, number>();
  for (const t of data.vendorTransactions) {
    if (normKey(t.type) !== 'PAYMENT') continue;
    if (asof && String(t.dt || '').slice(0, 10) > asof) continue;
    const vk = normKey(t.vendor);
    paidByVendor.set(vk, (paidByVendor.get(vk) || 0) + Number(t.amount || 0));
  }

  const out = new Map<string, number>();
  for (const sup of data.suppliers) {
    const vk = normKey(sup.name);
    const opening =
      !asof || !sup.openingDate || String(sup.openingDate).slice(0, 10) <= asof
        ? Number(sup.openingBalance || 0)
        : 0;
    const bal = opening + (creditByVendor.get(vk) || 0) - (paidByVendor.get(vk) || 0);
    out.set(vk, bal);
  }
  byAsof.set(cacheKey, out);
  return out;
}

export interface VendorPeriodSummary {
  vendorName: string;
  opening: number;
  cashGrns: number;
  creditGrns: number;
  settlements: number;
  netOutstanding: number;
}

export function computeAllVendorPeriodSummaries(
  data: Pick<WorkspaceData, 'suppliers' | 'purchases' | 'purchaseCharges' | 'vendorTransactions'>,
  from?: string,
  to?: string
): Map<string, VendorPeriodSummary> {
  const inDateRange = (dt?: string) => {
    const d = String(dt || '').slice(0, 10);
    return (!from || d >= from) && (!to || d <= to);
  };
  const isBeforeFrom = (dt?: string) => {
    if (!from) return false;
    const d = String(dt || '').slice(0, 10);
    return Boolean(d) && d < from;
  };

  const preCreditByVendor = new Map<string, number>();
  const prePaidByVendor = new Map<string, number>();
  const cashByVendor = new Map<string, number>();
  const creditByVendor = new Map<string, number>();
  const vendorDisplayNames = new Map<string, string>();

  const cashGroups = vendorInvoiceGroups(data, undefined, 'CASH');
  for (const g of cashGroups) {
    const vk = normKey(g.supplier);
    if (vk && !vendorDisplayNames.has(vk)) vendorDisplayNames.set(vk, g.supplier);
    if (!inDateRange(g.dt)) continue;
    cashByVendor.set(vk, (cashByVendor.get(vk) || 0) + g.total);
  }

  const creditGroups = vendorInvoiceGroups(data, undefined, 'CREDIT');
  for (const g of creditGroups) {
    const vk = normKey(g.supplier);
    if (vk && !vendorDisplayNames.has(vk)) vendorDisplayNames.set(vk, g.supplier);
    if (isBeforeFrom(g.dt)) {
      preCreditByVendor.set(vk, (preCreditByVendor.get(vk) || 0) + g.total);
    } else if (inDateRange(g.dt)) {
      creditByVendor.set(vk, (creditByVendor.get(vk) || 0) + g.total);
    }
  }

  const paidByVendor = new Map<string, number>();
  for (const t of data.vendorTransactions) {
    if (normKey(t.type) !== 'PAYMENT') continue;
    const vk = normKey(t.vendor);
    if (vk && !vendorDisplayNames.has(vk)) vendorDisplayNames.set(vk, t.vendor);
    const amt = Number(t.amount || 0);
    if (isBeforeFrom(t.dt)) {
      prePaidByVendor.set(vk, (prePaidByVendor.get(vk) || 0) + amt);
    } else if (inDateRange(t.dt)) {
      paidByVendor.set(vk, (paidByVendor.get(vk) || 0) + amt);
    }
  }

  const allKeys = new Set<string>();
  const supplierMap = new Map<string, SupplierDoc>();
  for (const sup of data.suppliers) {
    const vk = normKey(sup.name);
    allKeys.add(vk);
    supplierMap.set(vk, sup);
    vendorDisplayNames.set(vk, sup.name);
  }
  for (const vk of preCreditByVendor.keys()) allKeys.add(vk);
  for (const vk of prePaidByVendor.keys()) allKeys.add(vk);
  for (const vk of cashByVendor.keys()) allKeys.add(vk);
  for (const vk of creditByVendor.keys()) allKeys.add(vk);
  for (const vk of paidByVendor.keys()) allKeys.add(vk);

  const out = new Map<string, VendorPeriodSummary>();
  for (const vk of allKeys) {
    const sup = supplierMap.get(vk);
    const opDate = String(sup?.openingDate || '').slice(0, 10);
    const masterOpening =
      !to || !opDate || opDate <= to ? Number(sup?.openingBalance || 0) : 0;
    const opening =
      masterOpening +
      (preCreditByVendor.get(vk) || 0) -
      (prePaidByVendor.get(vk) || 0);
    const cashGrns = cashByVendor.get(vk) || 0;
    const creditGrns = creditByVendor.get(vk) || 0;
    const settlements = paidByVendor.get(vk) || 0;
    out.set(vk, {
      vendorName: sup?.name || vendorDisplayNames.get(vk) || vk,
      opening,
      cashGrns,
      creditGrns,
      settlements,
      netOutstanding: opening + creditGrns - settlements,
    });
  }
  return out;
}

export function nextSequenceNo(prefix: string, existingValues: (string | undefined)[]): string {
  let maxNum = 0;
  const re = new RegExp(`^${prefix}-?(\\d+)$`, 'i');
  for (const val of existingValues) {
    const m = String(val || '').trim().match(re);
    if (m) {
      const n = parseInt(m[1], 10);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }
  return `${prefix}-${String(maxNum + 1).padStart(4, '0')}`;
}

export function sanitizeDocId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
  return cleaned || `doc_${Date.now()}`;
}

export function nextLegacyId(items: { legacyId?: number }[]): number {
  let max = 0;
  for (const it of items) {
    const n = Number(it.legacyId || 0);
    if (n > max) max = n;
  }
  return max + 1;
}

export function generateId(prefix = 'id'): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now()}_${rand}`.slice(0, 120);
}

type LatestRateEntry = {
  ratePerBase: number;
  source: 'LAST PURCHASE' | 'OPENING STOCK' | 'CONTRACT' | 'NO RATE';
};
const latestRateCache = new WeakMap<object, object>();

function buildLatestItemRateMap(data: WorkspaceData): Map<string, LatestRateEntry> {
  const w1 = getOrCreateWeakBranch(latestRateCache, data.items, () => new WeakMap());
  const w2 = getOrCreateWeakBranch(w1 as WeakMap<object, object>, data.purchases, () => new WeakMap());
  const w3 = getOrCreateWeakBranch(w2 as WeakMap<object, object>, data.openingStock, () => new WeakMap());
  const cached = (w3 as WeakMap<object, Map<string, LatestRateEntry>>).get(data.vendorContracts);
  if (cached) return cached;

  const itemMap = getItemMasterMap(data.items);
  const out = new Map<string, LatestRateEntry>();

  const bestPurchase = new Map<string, { dt: string; legacyId: number; ratePerBase: number }>();
  for (const p of data.purchases) {
    if (!(Number(p.rate || 0) > 0)) continue;
    const k = normKey(p.item);
    if (!k) continue;
    const cur = bestPurchase.get(k);
    const dtStr = String(p.dt || '');
    const leg = Number(p.legacyId || 0);
    if (cur && (cur.dt > dtStr || (cur.dt === dtStr && cur.legacyId >= leg))) continue;
    const itemMaster = itemMap.get(k);
    const baseu = itemMaster?.uom || itemMaster?.unit || '';
    const { unitRate } = lotBaseAndRate(
      p.qty,
      p.rate,
      p.packQty || 1,
      p.packCapacityUom || p.uom,
      p.uom,
      p.packSize || 'LOOSE',
      baseu
    );
    if (unitRate > 0) bestPurchase.set(k, { dt: dtStr, legacyId: leg, ratePerBase: unitRate });
  }
  for (const [k, v] of bestPurchase.entries()) {
    out.set(k, { ratePerBase: v.ratePerBase, source: 'LAST PURCHASE' });
  }

  const bestOpening = new Map<string, { dt: string; ratePerBase: number }>();
  for (const op of data.openingStock) {
    if (!(Number(op.rate || 0) > 0)) continue;
    const k = normKey(op.item);
    if (!k || out.has(k)) continue;
    const cur = bestOpening.get(k);
    const dtStr = String(op.dt || '');
    if (cur && cur.dt >= dtStr) continue;
    const itemMaster = itemMap.get(k);
    const baseu = itemMaster?.uom || itemMaster?.unit || '';
    const { unitRate } = lotBaseAndRate(
      op.qty,
      op.rate,
      op.packQty || 1,
      op.packCapacityUom || op.uom || op.unit,
      op.uom || op.unit,
      op.packSize || 'LOOSE',
      baseu
    );
    if (unitRate > 0) bestOpening.set(k, { dt: dtStr, ratePerBase: unitRate });
  }
  for (const [k, v] of bestOpening.entries()) {
    out.set(k, { ratePerBase: v.ratePerBase, source: 'OPENING STOCK' });
  }

  for (const c of data.vendorContracts) {
    if (!c.active || !(Number(c.rate || 0) > 0)) continue;
    const k = normKey(c.item);
    if (!k || out.has(k)) continue;
    const itemMaster = itemMap.get(k);
    const baseu = itemMaster?.uom || itemMaster?.unit || '';
    const unitRate = purchaseRatePerBase(
      itemMaster?.packQty || 1,
      itemMaster?.packCapacityUom || baseu,
      baseu,
      c.rate
    );
    if (unitRate > 0) out.set(k, { ratePerBase: unitRate, source: 'CONTRACT' });
  }

  (w3 as WeakMap<object, Map<string, LatestRateEntry>>).set(data.vendorContracts, out);
  return out;
}

export function getLatestItemBaseRate(
  itemName: string,
  data: WorkspaceData
): LatestRateEntry {
  const k = normKey(itemName);
  if (!k) return { ratePerBase: 0, source: 'NO RATE' };
  const map = buildLatestItemRateMap(data);
  return map.get(k) || { ratePerBase: 0, source: 'NO RATE' };
}

export interface PartyIngredientSummaryRow {
  item: string;
  baseUom: string;
  requiredBaseQty: number;
  availableBaseQty: number;
  shortageBaseQty: number;
  unitRate: number;
  totalCost: number;
  fifoCostAvailable: number;
  rateSource: 'FIFO' | 'FIFO + EST' | 'LAST PURCHASE' | 'OPENING STOCK' | 'CONTRACT' | 'MANUAL' | 'NO RATE';
  sources: string[];
}

export interface PartyDishCostRow {
  recipeName: string;
  portionsPerGuest: number;
  totalPortions: number;
  ingredientCost: number;
  costPerPortion: number;
  menuSellingPrice: number;
}

export function computePartyCostBreakdown(
  menuLines: { recipeName: string; portionsPerGuest: number; sellingPrice?: number }[],
  extraItems: { item: string; qty: number; uom: string; estimatedRate?: number }[],
  guestCount: number,
  dt: string,
  data: WorkspaceData
): {
  ingredients: PartyIngredientSummaryRow[];
  dishCosts: PartyDishCostRow[];
  totalIngredientCost: number;
  missingRateCount: number;
  shortageCount: number;
} {
  const pax = Math.max(0, Number(guestCount || 0));
  const recipesByName = new Map(data.recipes.map((r) => [normKey(r.name), r]));
  const itemsByName = new Map(data.items.map((i) => [normKey(i.name), i]));

  type RawNeed = { itemName: string; baseQty: number; manualRate?: number; sourceLabel: string };
  const rawNeeds: RawNeed[] = [];

  const expandRecipe = (
    recipeName: string,
    totalUnitsNeeded: number,
    unitUom: string | undefined,
    topDishLabel: string,
    visited: Set<string>,
    perDishRaw: Map<string, number>
  ) => {
    const rk = normKey(recipeName);
    if (!rk || visited.has(rk) || totalUnitsNeeded <= 0) return;
    const rec = recipesByName.get(rk);
    if (!rec) return;

    const nextVisited = new Set(visited);
    nextVisited.add(rk);

    let batchFactor = totalUnitsNeeded;
    if (rec.recipeType === 'SUB') {
      const yQty = Number(rec.yieldQty || 1) > 0 ? Number(rec.yieldQty || 1) : 1;
      const mult = unitUom && rec.yieldUom ? uomMultiplier(unitUom, rec.yieldUom) : 1;
      batchFactor = (totalUnitsNeeded * mult) / yQty;
    }

    for (const ln of rec.lines || []) {
      const lineTotal = Number(ln.qty || 0) * batchFactor;
      if (lineTotal <= 0) continue;
      const isSub = ln.lineType === 'SUB_RECIPE' || recipesByName.has(normKey(ln.item));
      if (isSub && ln.lineType === 'SUB_RECIPE') {
        expandRecipe(ln.item, lineTotal, ln.uom, topDishLabel, nextVisited, perDishRaw);
      } else {
        const ik = normKey(ln.item);
        const itemMaster = itemsByName.get(ik);
        const baseQty = itemMaster
          ? issueBaseQty(itemMaster, lineTotal, ln.uom)
          : lineTotal;
        const canonicalName = itemMaster?.name || ln.item;
        rawNeeds.push({ itemName: canonicalName, baseQty, sourceLabel: topDishLabel });
        perDishRaw.set(canonicalName, (perDishRaw.get(canonicalName) || 0) + baseQty);
      }
    }
  };

  const dishCostRequests: {
    recipeName: string;
    portionsPerGuest: number;
    totalPortions: number;
    menuSellingPrice: number;
    perDishRaw: Map<string, number>;
  }[] = [];

  for (const ml of menuLines) {
    const totalPortions = pax * Number(ml.portionsPerGuest || 0);
    if (!ml.recipeName || totalPortions <= 0) continue;
    const rec = recipesByName.get(normKey(ml.recipeName));
    const perDishRaw = new Map<string, number>();
    expandRecipe(
      ml.recipeName,
      totalPortions,
      undefined,
      `${ml.recipeName} (${formatQty(totalPortions)})`,
      new Set<string>(),
      perDishRaw
    );
    dishCostRequests.push({
      recipeName: rec?.name || ml.recipeName,
      portionsPerGuest: Number(ml.portionsPerGuest || 0),
      totalPortions,
      menuSellingPrice: Number(ml.sellingPrice ?? rec?.sellingPrice ?? 0),
      perDishRaw,
    });
  }

  for (const ex of extraItems) {
    const q = Number(ex.qty || 0);
    if (!ex.item || q <= 0) continue;
    const itemMaster = itemsByName.get(normKey(ex.item));
    const baseQty = itemMaster ? issueBaseQty(itemMaster, q, ex.uom) : q;
    const canonicalName = itemMaster?.name || ex.item;
    let manualRatePerBase: number | undefined;
    if (Number(ex.estimatedRate || 0) > 0) {
      const mult = baseQty > 0 ? q / baseQty : 1;
      manualRatePerBase = Number(ex.estimatedRate) * mult;
    }
    rawNeeds.push({
      itemName: canonicalName,
      baseQty,
      manualRate: manualRatePerBase,
      sourceLabel: `Special Item (${formatQty(q)} ${ex.uom})`,
    });
  }

  const grouped = new Map<
    string,
    {
      item: string;
      baseUom: string;
      requiredBaseQty: number;
      manualRate?: number;
      sources: Set<string>;
    }
  >();

  for (const n of rawNeeds) {
    const k = normKey(n.itemName);
    const itemMaster = itemsByName.get(k);
    const existing = grouped.get(k);
    if (!existing) {
      grouped.set(k, {
        item: itemMaster?.name || n.itemName,
        baseUom: itemMaster?.uom || itemMaster?.unit || 'UNIT',
        requiredBaseQty: n.baseQty,
        manualRate: n.manualRate,
        sources: new Set([n.sourceLabel]),
      });
    } else {
      existing.requiredBaseQty += n.baseQty;
      if (n.manualRate && !existing.manualRate) existing.manualRate = n.manualRate;
      existing.sources.add(n.sourceLabel);
    }
  }

  const itemEffectiveRate = new Map<string, number>();
  const ingredients: PartyIngredientSummaryRow[] = [];

  for (const entry of grouped.values()) {
    const itemMaster = itemsByName.get(normKey(entry.item));
    const stockSummary = itemMaster ? computeItemStockSummary(entry.item, data) : null;
    const asOfSummary = itemMaster && dt ? computeItemStockSummary(entry.item, data, dt) : stockSummary;
    const availableBaseQty = Math.max(
      0,
      Math.min(stockSummary?.closing || 0, asOfSummary?.closing ?? stockSummary?.closing ?? 0)
    );
    const shortageBaseQty = Math.max(0, entry.requiredBaseQty - availableBaseQty);
    const coveredQty = Math.min(entry.requiredBaseQty, availableBaseQty);

    const fifoAvail =
      itemMaster && coveredQty > 1e-9
        ? fifoPreviewCost(entry.item, coveredQty, dt, data)
        : { cost: 0, avgRate: 0, breakup: '' };

    const latest = itemMaster
      ? getLatestItemBaseRate(entry.item, data)
      : { ratePerBase: 0, source: 'NO RATE' as const };

    const fallbackRate =
      fifoAvail.avgRate > 0
        ? fifoAvail.avgRate
        : latest.ratePerBase > 0
        ? latest.ratePerBase
        : Number(entry.manualRate || 0);

    let totalCost = 0;
    let rateSource: PartyIngredientSummaryRow['rateSource'] = 'NO RATE';

    if (entry.manualRate && entry.manualRate > 0 && fifoAvail.cost <= 0 && latest.ratePerBase <= 0) {
      totalCost = entry.requiredBaseQty * entry.manualRate;
      rateSource = 'MANUAL';
    } else if (coveredQty >= entry.requiredBaseQty - 1e-6 && fifoAvail.cost > 0) {
      totalCost = fifoAvail.cost;
      rateSource = 'FIFO';
    } else if (coveredQty > 1e-6 && fifoAvail.cost > 0) {
      const estShortageRate = latest.ratePerBase > 0 ? latest.ratePerBase : fallbackRate;
      totalCost = fifoAvail.cost + shortageBaseQty * estShortageRate;
      rateSource = estShortageRate > 0 ? 'FIFO + EST' : 'FIFO';
    } else if (fallbackRate > 0) {
      totalCost = entry.requiredBaseQty * fallbackRate;
      rateSource = latest.source !== 'NO RATE' ? latest.source : 'MANUAL';
    }

    const unitRate = entry.requiredBaseQty > 0 ? totalCost / entry.requiredBaseQty : fallbackRate;
    itemEffectiveRate.set(normKey(entry.item), unitRate);

    ingredients.push({
      item: entry.item,
      baseUom: entry.baseUom,
      requiredBaseQty: entry.requiredBaseQty,
      availableBaseQty,
      shortageBaseQty,
      unitRate,
      totalCost,
      fifoCostAvailable: fifoAvail.cost,
      rateSource,
      sources: Array.from(entry.sources),
    });
  }

  ingredients.sort((a, b) => b.totalCost - a.totalCost || a.item.localeCompare(b.item));

  const dishCosts: PartyDishCostRow[] = dishCostRequests.map((d) => {
    let ingredientCost = 0;
    for (const [itemName, qty] of d.perDishRaw.entries()) {
      const rate = itemEffectiveRate.get(normKey(itemName)) || 0;
      ingredientCost += qty * rate;
    }
    return {
      recipeName: d.recipeName,
      portionsPerGuest: d.portionsPerGuest,
      totalPortions: d.totalPortions,
      ingredientCost,
      costPerPortion: d.totalPortions > 0 ? ingredientCost / d.totalPortions : 0,
      menuSellingPrice: d.menuSellingPrice,
    };
  });

  const totalIngredientCost = ingredients.reduce((s, r) => s + r.totalCost, 0);
  const missingRateCount = ingredients.filter((r) => r.rateSource === 'NO RATE').length;
  const shortageCount = ingredients.filter((r) => r.shortageBaseQty > 1e-6).length;

  return {
    ingredients,
    dishCosts,
    totalIngredientCost,
    missingRateCount,
    shortageCount,
  };
}

export function parseBrandTokens(brandStr?: string, brandsArr?: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const pushVal = (raw?: string) => {
    const clean = String(raw || '').trim();
    if (!clean) return;
    const k = normKey(clean);
    if (seen.has(k)) return;
    seen.add(k);
    out.push(clean);
  };
  for (const part of String(brandStr || '').split(',')) {
    pushVal(part);
  }
  if (Array.isArray(brandsArr)) {
    for (const b of brandsArr) pushVal(b);
  }
  return out;
}

const itemBrandsMapCache = new WeakMap<object, object>();

export function buildAllItemBrandsMap(
  data: Pick<WorkspaceData, 'items' | 'itemVendors' | 'purchases' | 'openingStock' | 'issues'>
): Map<string, string[]> {
  const b1 = getOrCreateWeakBranch(itemBrandsMapCache, data.items, () => new WeakMap());
  const b2 = getOrCreateWeakBranch(b1 as WeakMap<object, object>, data.itemVendors, () => new WeakMap());
  const b3 = getOrCreateWeakBranch(b2 as WeakMap<object, object>, data.purchases, () => new WeakMap());
  const b4 = getOrCreateWeakBranch(b3 as WeakMap<object, object>, data.openingStock, () => new WeakMap());
  const cached = (b4 as WeakMap<object, Map<string, string[]>>).get(data.issues);
  if (cached) return cached;

  const seenMap = new Map<string, Set<string>>();
  const outMap = new Map<string, string[]>();
  const addFor = (rawItem?: string, rawBrand?: string) => {
    const k = normKey(rawItem);
    const clean = String(rawBrand || '').trim();
    if (!k || !clean) return;
    let seen = seenMap.get(k);
    let out = outMap.get(k);
    if (!seen || !out) {
      seen = new Set<string>();
      out = [];
      seenMap.set(k, seen);
      outMap.set(k, out);
    }
    const bk = normKey(clean);
    if (seen.has(bk)) return;
    seen.add(bk);
    out.push(clean);
  };

  for (const master of data.items) {
    for (const b of parseBrandTokens(master.brand, master.brands)) addFor(master.name, b);
  }
  for (const iv of data.itemVendors) {
    for (const b of parseBrandTokens(iv.brand)) addFor(iv.item, b);
  }
  for (const pu of data.purchases) addFor(pu.item, pu.brand);
  for (const op of data.openingStock) addFor(op.item, op.brand);
  for (const iss of data.issues) addFor(iss.item, iss.brand);

  (b4 as WeakMap<object, Map<string, string[]>>).set(data.issues, outMap);
  return outMap;
}

export function collectItemBrands(
  itemName: string,
  data: Pick<WorkspaceData, 'items' | 'itemVendors' | 'purchases' | 'openingStock' | 'issues'>
): string[] {
  const k = normKey(itemName);
  if (!k) return [];
  return buildAllItemBrandsMap(data).get(k) || [];
}

export interface BrandStockRow {
  brand: string;
  opening: number;
  purchased: number;
  issued: number;
  closing: number;
}

export function computeItemBrandBreakdown(
  itemName: string,
  data: Pick<WorkspaceData, 'items' | 'openingStock' | 'purchases' | 'issues' | 'stockBaselines'>,
  asOfDate?: string
): BrandStockRow[] {
  const k = normKey(itemName);
  if (!k) return [];
  const itemMaster = getItemMasterMap(data.items).get(k);
  const baseu = itemMaster?.uom || itemMaster?.unit || '';
  const bm = getBaselineForItem(itemName, data.stockBaselines);
  const baseDt = bm?.baselineDt || '';
  const openCut = Number(bm?.openingCutoffId || 0);
  const purchCut = Number(bm?.purchaseCutoffId || 0);
  const issueCut = Number(bm?.issueCutoffId || 0);
  const asof = (asOfDate || '').slice(0, 10);

  const opRows = getByItemMap(data.openingStock, openingByItemCache, (x) => x.item).get(k) || [];
  const puRows = getByItemMap(data.purchases, purchaseByItemCache, (x) => x.item).get(k) || [];
  const issRows = getByItemMap(data.issues, issueByItemCache, (x) => x.item).get(k) || [];

  const map = new Map<string, BrandStockRow>();
  const ensure = (rawBrand?: string): BrandStockRow => {
    const clean = String(rawBrand || '').trim() || 'Unspecified / General';
    const bk = normKey(clean);
    let row = map.get(bk);
    if (!row) {
      row = { brand: clean, opening: 0, purchased: 0, issued: 0, closing: 0 };
      map.set(bk, row);
    }
    return row;
  };

  for (const op of opRows) {
    if (isBeforeBaseline(op.dt, op.legacyId, baseDt, openCut, true)) continue;
    if (asof && String(op.dt || '').slice(0, 10) > asof) continue;
    const { base } = lotBaseAndRate(
      op.qty,
      op.rate,
      op.packQty || 1,
      op.packCapacityUom || op.uom || op.unit,
      op.uom || op.unit,
      op.packSize || 'LOOSE',
      baseu
    );
    ensure(op.brand).opening += base;
  }

  for (const pu of puRows) {
    if (isBeforeBaseline(pu.dt, pu.legacyId, baseDt, purchCut, false)) continue;
    if (asof && String(pu.dt || '').slice(0, 10) > asof) continue;
    const { base } = lotBaseAndRate(
      pu.qty,
      pu.rate,
      pu.packQty || 1,
      pu.packCapacityUom || pu.uom,
      pu.uom,
      pu.packSize || 'LOOSE',
      baseu
    );
    ensure(pu.brand).purchased += base;
  }

  for (const iss of issRows) {
    if (isBeforeBaseline(iss.dt, iss.legacyId, baseDt, issueCut, false)) continue;
    if (asof && String(iss.dt || '').slice(0, 10) > asof) continue;
    const baseNeed =
      Number(iss.issueQtyBase || 0) > 1e-9
        ? Number(iss.issueQtyBase)
        : issueBaseQty(itemMaster, iss.qty, iss.issueUom || iss.uom || iss.unit || '');
    ensure(iss.brand).issued += baseNeed;
  }

  const rows = Array.from(map.values()).map((r) => ({
    ...r,
    closing: r.opening + r.purchased - r.issued,
  }));
  rows.sort((a, b) => b.closing - a.closing || a.brand.localeCompare(b.brand));
  return rows;
}

