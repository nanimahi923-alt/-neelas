import type { ItemDoc, WorkspaceData } from '../types/inventory';
import { computeAllStockSummaries, formatINR, formatQty, normKey, todayStr } from './fifo';

export interface NonMovingItemInfo {
  item: ItemDoc;
  closingQty: number;
  uom: string;
  stockValue: number;
  lastIssueDate: string;
  firstInDate: string;
  referenceDate: string;
  daysIdle: number;
  neverIssued: boolean;
  earliestExpiry: string;
}

function parseIsoDayMs(dtStr?: string): number | null {
  const clean = String(dtStr || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return null;
  const [y, m, d] = clean.split('-').map(Number);
  if (!y || !m || !d) return null;
  return Date.UTC(y, m - 1, d);
}

export function daysBetweenIso(fromDt: string, toDt: string): number {
  const a = parseIsoDayMs(fromDt);
  const b = parseIsoDayMs(toDt);
  if (a === null || b === null) return 0;
  return Math.max(0, Math.floor((b - a) / 86400000));
}

export function getWorkspaceNonMovingThreshold(data: Pick<WorkspaceData, 'workspace'>): number {
  const raw = Number(data.workspace.nonMovingThresholdDays || 15);
  if (!Number.isFinite(raw) || raw < 1) return 15;
  return Math.min(365, Math.round(raw));
}

const movementMapCache = new WeakMap<object, object>();
const nonMovingCache = new WeakMap<object, object>();

function getWeakBranch<K extends object, V extends object>(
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

export function computeItemMovementMap(
  data: WorkspaceData
): Map<string, { lastIssueDate: string; firstInDate: string; daysIdle: number; neverIssued: boolean }> {
  const today = todayStr();
  const c1 = getWeakBranch(movementMapCache, data.items, () => new WeakMap());
  const c2 = getWeakBranch(c1 as WeakMap<object, object>, data.issues, () => new WeakMap());
  const c3 = getWeakBranch(c2 as WeakMap<object, object>, data.wastage, () => new WeakMap());
  const c4 = getWeakBranch(c3 as WeakMap<object, object>, data.openingStock, () => new WeakMap());
  const c5 = getWeakBranch(c4 as WeakMap<object, object>, data.purchases, () => new WeakMap());
  const byDay = getWeakBranch(
    c5 as WeakMap<object, object>,
    data.stockBaselines,
    () => new Map<string, Map<string, { lastIssueDate: string; firstInDate: string; daysIdle: number; neverIssued: boolean }>>()
  );
  const existing = byDay.get(today);
  if (existing) return existing;

  const lastOutByItem = new Map<string, string>();
  const firstInByItem = new Map<string, string>();

  const recordMaxOut = (itemName: string, dt?: string) => {
    const k = normKey(itemName);
    const d = String(dt || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return;
    const prev = lastOutByItem.get(k);
    if (!prev || d > prev) lastOutByItem.set(k, d);
  };

  const recordMinIn = (itemName: string, dt?: string) => {
    const k = normKey(itemName);
    const d = String(dt || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return;
    const prev = firstInByItem.get(k);
    if (!prev || d < prev) firstInByItem.set(k, d);
  };

  for (const iss of data.issues) recordMaxOut(iss.item, iss.dt);
  for (const w of data.wastage) recordMaxOut(w.item, w.dt);
  for (const op of data.openingStock) recordMinIn(op.item, op.dt);
  for (const pu of data.purchases) recordMinIn(pu.item, pu.dt);
  for (const bm of data.stockBaselines) recordMinIn(bm.item, bm.baselineDt);

  const out = new Map<
    string,
    { lastIssueDate: string; firstInDate: string; daysIdle: number; neverIssued: boolean }
  >();

  for (const it of data.items) {
    const k = normKey(it.name);
    const lastIssueDate = lastOutByItem.get(k) || '';
    const firstInDate = firstInByItem.get(k) || '';
    const refDt = lastIssueDate || firstInDate;
    const daysIdle = refDt ? daysBetweenIso(refDt, today) : 0;
    out.set(k, {
      lastIssueDate,
      firstInDate,
      daysIdle,
      neverIssued: !lastIssueDate,
    });
  }

  byDay.set(today, out);
  return out;
}

export function computeNonMovingItems(
  data: WorkspaceData,
  thresholdDaysOverride?: number
): NonMovingItemInfo[] {
  const threshold = Math.max(
    1,
    Math.round(Number(thresholdDaysOverride ?? getWorkspaceNonMovingThreshold(data)) || 15)
  );
  const today = todayStr();
  const n1 = getWeakBranch(nonMovingCache, data.items, () => new WeakMap());
  const n2 = getWeakBranch(n1 as WeakMap<object, object>, data.openingStock, () => new WeakMap());
  const n3 = getWeakBranch(n2 as WeakMap<object, object>, data.purchases, () => new WeakMap());
  const n4 = getWeakBranch(n3 as WeakMap<object, object>, data.issues, () => new WeakMap());
  const n5 = getWeakBranch(n4 as WeakMap<object, object>, data.wastage, () => new WeakMap());
  const byKey = getWeakBranch(
    n5 as WeakMap<object, object>,
    data.stockBaselines,
    () => new Map<string, NonMovingItemInfo[]>()
  );
  const cacheKey = `${threshold}__${today}`;
  const cached = byKey.get(cacheKey);
  if (cached) return cached;

  const summaries = computeAllStockSummaries(data);
  const movementMap = computeItemMovementMap(data);

  const list: NonMovingItemInfo[] = [];
  for (const it of data.items) {
    const k = normKey(it.name);
    const sum = summaries.get(k);
    if (!sum || sum.closing <= 1e-6) continue;

    const mv = movementMap.get(k);
    const lastIssueDate = mv?.lastIssueDate || '';
    const firstInDate = mv?.firstInDate || '';
    const referenceDate = lastIssueDate || firstInDate;
    const daysIdle = mv?.daysIdle || 0;
    const neverIssued = mv ? mv.neverIssued : true;

    if (daysIdle < threshold) continue;

    list.push({
      item: it,
      closingQty: sum.closing,
      uom: it.uom || it.unit || 'NOS',
      stockValue: sum.value,
      lastIssueDate,
      firstInDate,
      referenceDate,
      daysIdle,
      neverIssued,
      earliestExpiry: sum.earliestExpiry || '',
    });
  }

  list.sort((a, b) => {
    if (Math.abs(b.stockValue - a.stockValue) > 0.01) {
      return b.stockValue - a.stockValue;
    }
    if (b.daysIdle !== a.daysIdle) {
      return b.daysIdle - a.daysIdle;
    }
    return a.item.name.localeCompare(b.item.name);
  });
  byKey.set(cacheKey, list);
  return list;
}

export function normalizeWhatsappNumber(raw?: string): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length < 8) return '';
  if (digits.length === 10) return `91${digits}`;
  return digits;
}

export function buildNonMovingWhatsappText(
  workspaceName: string,
  thresholdDays: number,
  items: NonMovingItemInfo[],
  recipientRole: 'Executive Chef' | 'Store Manager' | 'Executive Chef & Store Manager'
): string {
  const today = todayStr();
  const totalValue = items.reduce((s, r) => s + r.stockValue, 0);
  const actionNote =
    recipientRole === 'Executive Chef'
      ? 'Action (Executive Chef): Please plan Chef Specials / menu utilization or kitchen transfers to clear idle stock.'
      : recipientRole === 'Store Manager'
      ? 'Action (Store Manager): Please hold fresh POs on these items, check shelf/expiry status, and coordinate issue with Executive Chef.'
      : 'Action (Exec Chef & Store Manager): Please review idle stock, plan kitchen usage, and pause unnecessary POs.';

  const lines: string[] = [
    `*DAILY NON-MOVING STOCK ALERT*`,
    `Outlet: *${workspaceName}*`,
    `Date: ${today} | Idle >= ${thresholdDays} Days`,
    `Attention: *${recipientRole}*`,
    `Non-Moving Items: *${items.length}* | Tied Stock Value: *${formatINR(totalValue)}*`,
    ``,
    ...items.slice(0, 15).map((r, idx) => {
      const lastLabel = r.lastIssueDate ? `Last Issue: ${r.lastIssueDate}` : 'Never Issued';
      const valTxt = r.stockValue > 0 ? ` (${formatINR(r.stockValue)})` : '';
      const expTxt = r.earliestExpiry ? ` | Exp: ${r.earliestExpiry}` : '';
      return `${idx + 1}. *${r.item.name}* — ${formatQty(r.closingQty)} ${r.uom}${valTxt} · *${r.daysIdle}d idle* · ${lastLabel}${expTxt}`;
    }),
  ];

  if (items.length > 15) {
    lines.push(`...and ${items.length - 15} more item(s). Check Neela's Inventory -> Current Stock.`);
  }

  lines.push('', actionNote);
  return lines.join('\n');
}

export function buildWhatsappHref(phoneRaw: string | undefined, message: string): string {
  const digits = normalizeWhatsappNumber(phoneRaw);
  const encoded = encodeURIComponent(message);
  return digits ? `https://wa.me/${digits}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
}
