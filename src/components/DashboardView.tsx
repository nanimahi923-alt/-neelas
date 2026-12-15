import React, { useEffect, useMemo, useState } from 'react';
import { motion } from 'motion/react';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Calendar,
  ChefHat,
  Clock,
  CreditCard,
  Database,
  Flame,
  IndianRupee,
  Layers,
  Maximize2,
  MessageCircle,
  Minimize2,
  PackageCheck,
  Printer,
  Receipt,
  Scale,
  ShoppingBag,
  Sparkles,
  TrendingUp,
  Truck,
  Upload,
} from 'lucide-react';
import type { TabKey, WorkspaceData } from '../types/inventory';
import { batchWriteSubdocs, updateWorkspaceMeta } from '../services/firestoreService';
import {
  computeAllStockSummaries,
  computeAllVendorPeriodSummaries,
  formatINR,
  formatQty,
  normKey,
  todayStr,
  vendorInvoiceGroups,
} from '../utils/fifo';
import {
  buildNonMovingWhatsappText,
  buildWhatsappHref,
  computeNonMovingItems,
  getWorkspaceNonMovingThreshold,
} from '../utils/nonMovingAlerts';
import { buildStarterCatalogOps } from '../utils/starterCatalog';
import { btnPrimaryCls, btnSecondaryCls, inputCls, labelCls } from './UiPrimitives';

function formatShortINR(n: number): string {
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (abs >= 10000000) return `${sign}₹${(abs / 10000000).toFixed(1)}Cr`;
  if (abs >= 100000) return `${sign}₹${(abs / 100000).toFixed(1)}L`;
  if (abs >= 1000) return `${sign}₹${(abs / 1000).toFixed(1)}K`;
  return `${sign}₹${Math.round(abs)}`;
}

function shiftDateStr(dateStr: string, deltaDays: number): string {
  const parts = dateStr.split('-').map(Number);
  if (parts.length !== 3 || parts.some((x) => !Number.isFinite(x))) return dateStr;
  const d = new Date(parts[0], parts[1] - 1, parts[2]);
  d.setDate(d.getDate() + deltaDays);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

function buildSmoothAreaPaths(points: { x: number; y: number }[], baselineY: number) {
  if (points.length === 0) return { line: '', area: '' };
  if (points.length === 1) {
    const p = points[0];
    return {
      line: `M ${p.x} ${p.y}`,
      area: `M ${p.x} ${baselineY} L ${p.x} ${p.y} Z`,
    };
  }
  let line = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i];
    const p1 = points[i + 1];
    const dx = (p1.x - p0.x) * 0.45;
    line += ` C ${(p0.x + dx).toFixed(1)} ${p0.y.toFixed(1)}, ${(p1.x - dx).toFixed(1)} ${p1.y.toFixed(
      1
    )}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
  }
  const first = points[0];
  const last = points[points.length - 1];
  const area = `${line} L ${last.x.toFixed(1)} ${baselineY.toFixed(1)} L ${first.x.toFixed(
    1
  )} ${baselineY.toFixed(1)} Z`;
  return { line, area };
}

function MiniSparkline({
  values,
  color,
  fillColor,
  dark = false,
}: {
  values: number[];
  color: string;
  fillColor: string;
  dark?: boolean;
}) {
  if (values.length < 2 || values.every((v) => v <= 0)) {
    return (
      <svg viewBox="0 0 120 32" className="w-24 h-8 shrink-0">
        <line
          x1={2}
          y1={26}
          x2={118}
          y2={26}
          stroke={dark ? '#334155' : '#e2e8f0'}
          strokeWidth={1.5}
          strokeDasharray="3 3"
        />
      </svg>
    );
  }
  const max = Math.max(1, ...values);
  const pts = values.map((v, i) => ({
    x: 3 + (i / (values.length - 1)) * 114,
    y: 28 - (v / max) * 23,
  }));
  const { line, area } = buildSmoothAreaPaths(pts, 30);
  const last = pts[pts.length - 1];
  return (
    <svg viewBox="0 0 120 32" className="w-24 h-8 shrink-0 overflow-visible">
      <path d={area} fill={fillColor} />
      <path d={line} fill="none" stroke={color} strokeWidth={1.8} strokeLinecap="round" />
      <circle cx={last.x} cy={last.y} r={2.5} fill={color} />
    </svg>
  );
}

function RadialGauge({
  pct,
  label,
  sublabel,
  color,
  dark = false,
}: {
  pct: number;
  label: string;
  sublabel: string;
  color: string;
  dark?: boolean;
}) {
  const clamped = Math.max(0, Math.min(100, pct));
  const r = 24;
  const c = 2 * Math.PI * r;
  const dash = (clamped / 100) * c;
  return (
    <div className="flex items-center gap-3">
      <div className="relative w-14 h-14 shrink-0">
        <svg viewBox="0 0 60 60" className="w-full h-full -rotate-90">
          <circle
            cx={30}
            cy={30}
            r={r}
            fill="none"
            stroke={dark ? 'rgba(255,255,255,0.12)' : '#e2e8f0'}
            strokeWidth={5.5}
          />
          <circle
            cx={30}
            cy={30}
            r={r}
            fill="none"
            stroke={color}
            strokeWidth={5.5}
            strokeLinecap="round"
            strokeDasharray={`${dash} ${c}`}
            className="transition-all duration-500"
          />
        </svg>
        <div
          className={`absolute inset-0 flex items-center justify-center text-[11px] font-bold num ${
            dark ? 'text-white' : 'text-slate-900'
          }`}
        >
          {Math.round(clamped)}%
        </div>
      </div>
      <div className="min-w-0">
        <div className={`text-xs font-semibold truncate ${dark ? 'text-white' : 'text-slate-900'}`}>
          {label}
        </div>
        <div className={`text-[11px] truncate ${dark ? 'text-slate-400' : 'text-slate-500'}`}>
          {sublabel}
        </div>
      </div>
    </div>
  );
}

const RING_COLORS = ['#14b8a6', '#38bdf8', '#34d399', '#fbbf24', '#a78bfa', '#64748b'];

type SlideId = 'ALL' | 'CAPITAL' | 'TRENDS' | 'OPS' | 'LEDGER';
const SLIDES: { id: SlideId; label: string }[] = [
  { id: 'ALL', label: 'Full Deck' },
  { id: 'CAPITAL', label: '01 · Capital & KPIs' },
  { id: 'TRENDS', label: '02 · Trends & Pulse' },
  { id: 'OPS', label: '03 · Stock & Vendors' },
  { id: 'LEDGER', label: '04 · Ledger & Activity' },
];

export function DashboardView({
  data,
  onNavigate,
  notify,
  onReload,
}: {
  data: WorkspaceData;
  onNavigate: (tab: TabKey) => void;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
  onReload: () => Promise<void>;
}) {
  const [busyImport, setBusyImport] = useState(false);
  const today = todayStr();
  const thisMonthPrefix = today.slice(0, 7);

  const [chartTab, setChartTab] = useState<'MONTH' | 'DAY'>(() => {
    const months = new Set<string>();
    data.purchases.forEach((p) => months.add(String(p.dt || '').slice(0, 7)));
    data.posBills.forEach((b) => months.add(String(b.dt || '').slice(0, 7)));
    return months.size <= 2 ? 'DAY' : 'MONTH';
  });

  const [periodMode, setPeriodMode] = useState<string>('ALL');
  const [fromDt, setFromDt] = useState(`${thisMonthPrefix}-01`);
  const [toDt, setToDt] = useState(today);
  const [seriesFocus, setSeriesFocus] = useState<'ALL' | 'PROCUREMENT' | 'POS'>('ALL');
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [hoveredCatIdx, setHoveredCatIdx] = useState<number | null>(null);
  const [hoveredPulseDay, setHoveredPulseDay] = useState<string | null>(null);
  const [consumptionTab, setConsumptionTab] = useState<'ITEMS' | 'DEPTS'>('ITEMS');
  const [vendorTab, setVendorTab] = useState<'PAYABLE' | 'SPEND' | 'POS_MIX'>('PAYABLE');
  const [summaryTab, setSummaryTab] = useState<'MONTH' | 'DAY'>('MONTH');
  const [rightBottomTab, setRightBottomTab] = useState<'FEED' | 'ALERTS' | 'MENU'>('FEED');
  const [presentationMode, setPresentationMode] = useState(false);
  const [activeSlide, setActiveSlide] = useState<SlideId>('ALL');

  useEffect(() => {
    if (!presentationMode) {
      setActiveSlide('ALL');
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPresentationMode(false);
      if (e.key === 'ArrowRight') {
        setActiveSlide((cur) => {
          const idx = SLIDES.findIndex((s) => s.id === cur);
          return SLIDES[(idx + 1) % SLIDES.length].id;
        });
      }
      if (e.key === 'ArrowLeft') {
        setActiveSlide((cur) => {
          const idx = SLIDES.findIndex((s) => s.id === cur);
          return SLIDES[(idx - 1 + SLIDES.length) % SLIDES.length].id;
        });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [presentationMode]);

  const availableMonths = useMemo(() => {
    const set = new Set<string>();
    const add = (d?: string) => {
      const m = String(d || '').slice(0, 7);
      if (/^\d{4}-\d{2}$/.test(m)) set.add(m);
    };
    data.purchases.forEach((p) => add(p.dt));
    data.issues.forEach((i) => add(i.dt));
    data.wastage.forEach((w) => add(w.dt));
    data.expenses.forEach((e) => add(e.dt));
    data.posBills.forEach((b) => add(b.dt));
    add(today);
    return Array.from(set).sort((a, b) => (a > b ? -1 : 1));
  }, [data.purchases, data.issues, data.wastage, data.expenses, data.posBills, today]);

  const activeRange = useMemo(() => {
    if (periodMode === 'ALL') {
      return { from: '', to: '', asof: undefined as string | undefined, label: 'Overall Books' };
    }
    if (periodMode === 'TODAY') {
      return { from: today, to: today, asof: undefined, label: `Today (${today})` };
    }
    if (periodMode === 'LAST_30') {
      const start = shiftDateStr(today, -29);
      return { from: start, to: today, asof: undefined, label: 'Last 30 Days' };
    }
    if (periodMode === 'CUSTOM') {
      return {
        from: fromDt,
        to: toDt,
        asof: toDt && toDt < today ? toDt : undefined,
        label: `${fromDt || '...'} to ${toDt || '...'}`,
      };
    }
    const [yStr, mStr] = periodMode.split('-');
    const y = Number(yStr);
    const m = Number(mStr);
    const lastDay = new Date(y, m, 0).getDate();
    const mStart = `${periodMode}-01`;
    const mEnd = `${periodMode}-${String(lastDay).padStart(2, '0')}`;
    return {
      from: mStart,
      to: mEnd,
      asof: mEnd < today ? mEnd : undefined,
      label: `Month ${periodMode}`,
    };
  }, [periodMode, fromDt, toDt, today]);

  const metrics = useMemo(() => {
    const inRange = (d: string) => {
      const s = String(d || '').slice(0, 10);
      if (periodMode === 'ALL') return true;
      if (/^\d{4}-\d{2}$/.test(periodMode)) return s.slice(0, 7) === periodMode;
      return (!activeRange.from || s >= activeRange.from) && (!activeRange.to || s <= activeRange.to);
    };

    const filteredPurchases = data.purchases.filter((p) => inRange(p.dt));
    const purchaseTaxable = filteredPurchases.reduce(
      (s, p) => s + Number(p.qty || 0) * Number(p.rate || 0),
      0
    );
    const gstTotal = filteredPurchases.reduce(
      (s, p) => s + (Number(p.qty || 0) * Number(p.rate || 0) * Number(p.gst || 0)) / 100,
      0
    );

    const allInvoiceGroups = vendorInvoiceGroups(data);
    const allGroups = allInvoiceGroups.filter((g) => inRange(g.dt));
    const purchaseInvoiceTotal = allGroups.reduce((s, g) => s + g.total, 0);
    const cashPurchase = allGroups
      .filter((g) => g.purchaseType === 'CASH')
      .reduce((s, g) => s + g.total, 0);
    const creditPurchase = allGroups
      .filter((g) => g.purchaseType === 'CREDIT')
      .reduce((s, g) => s + g.total, 0);

    const transportTotal = allGroups.reduce((s, g) => s + Number(g.charge?.transport || 0), 0);
    const transportGstTotal = allGroups.reduce(
      (s, g) => s + (Number(g.charge?.transport || 0) * Number(g.charge?.transportGst || 0)) / 100,
      0
    );

    const filteredIssues = data.issues.filter((i) => inRange(i.dt));
    const stockOutTotal = filteredIssues.reduce((s, i) => s + Number(i.issueCost || 0), 0);
    const issueSlipCount = new Set(filteredIssues.map((i) => i.issueNo || i.id)).size;

    const deptIssueMap = new Map<string, number>();
    const itemIssueMap = new Map<string, { qtyBase: number; cost: number }>();
    const itemsByName = new Map(data.items.map((i) => [normKey(i.name), i]));

    for (const iss of filteredIssues) {
      const dept = (iss.department || 'Unassigned').trim() || 'Unassigned';
      const cost = Number(iss.issueCost || 0);
      deptIssueMap.set(dept, (deptIssueMap.get(dept) || 0) + cost);

      const cur = itemIssueMap.get(iss.item) || { qtyBase: 0, cost: 0 };
      cur.qtyBase += Number(iss.issueQtyBase || iss.qty || 0);
      cur.cost += cost;
      itemIssueMap.set(iss.item, cur);
    }

    const departmentBreakdown = Array.from(deptIssueMap.entries())
      .map(([name, amount]) => ({ name, amount }))
      .sort((a, b) => b.amount - a.amount);

    const topIssuedItems = Array.from(itemIssueMap.entries())
      .map(([name, info]) => ({
        name,
        qtyBase: info.qtyBase,
        cost: info.cost,
        uom: itemsByName.get(normKey(name))?.uom || '',
      }))
      .sort((a, b) => b.cost - a.cost)
      .slice(0, 6);

    const vendorPaid = data.vendorTransactions
      .filter((t) => inRange(t.dt) && t.type.toUpperCase() === 'PAYMENT')
      .reduce((s, t) => s + Number(t.amount || 0), 0);

    const wastageTotal = data.wastage
      .filter((w) => inRange(w.dt))
      .reduce((s, w) => s + Number(w.amount || 0), 0);

    const expensesTotal = data.expenses
      .filter((e) => inRange(e.dt))
      .reduce((s, e) => s + Number(e.amount || 0), 0);

    const paidPosBills = data.posBills.filter((b) => b.status === 'PAID' && inRange(b.dt));
    const openKotCount = data.posBills.filter((b) => b.status === 'OPEN_KOT').length;
    const posSalesTotal = paidPosBills.reduce((s, b) => s + Number(b.grandTotal || 0), 0);
    const posSalesExclGst = paidPosBills.reduce(
      (s, b) =>
        s +
        Math.max(0, Number(b.subtotal || 0) - Number(b.discountAmount || 0)) +
        Number(b.serviceCharge || 0) +
        Number(b.roundOff || 0),
      0
    );
    const posGstTotal = paidPosBills.reduce((s, b) => s + Number(b.gstAmount || 0), 0);
    const posBillCount = paidPosBills.length;

    let posCashTotal = 0;
    let posUpiTotal = 0;
    let posCardTotal = 0;
    let posDueTotal = 0;
    let posDineIn = 0;
    let posTakeaway = 0;
    let posDelivery = 0;
    const menuDishMap = new Map<string, { qty: number; revenue: number }>();

    for (const b of paidPosBills) {
      const gt = Number(b.grandTotal || 0);
      if (b.paymentMode === 'DUE') {
        posDueTotal += gt;
      } else if (b.cashAmount || b.upiAmount || b.cardAmount) {
        posCashTotal += Number(b.cashAmount || 0);
        posUpiTotal += Number(b.upiAmount || 0);
        posCardTotal += Number(b.cardAmount || 0);
      } else if (b.paymentMode === 'UPI') {
        posUpiTotal += gt;
      } else if (b.paymentMode === 'CARD') {
        posCardTotal += gt;
      } else {
        posCashTotal += gt;
      }
      if (b.orderType === 'TAKEAWAY') posTakeaway += gt;
      else if (b.orderType === 'DELIVERY') posDelivery += gt;
      else posDineIn += gt;

      for (const ln of b.lines || []) {
        const key = ln.itemName || 'Item';
        const cur = menuDishMap.get(key) || { qty: 0, revenue: 0 };
        cur.qty += Number(ln.qty || 0);
        cur.revenue += Number(ln.qty || 0) * Number(ln.rate || 0);
        menuDishMap.set(key, cur);
      }
    }

    const topMenuDishes = Array.from(menuDishMap.entries())
      .map(([name, info]) => ({ name, qty: info.qty, revenue: info.revenue }))
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, 6);

    const vendorPeriodMap =
      periodMode === 'ALL'
        ? computeAllVendorPeriodSummaries(data)
        : computeAllVendorPeriodSummaries(
            data,
            activeRange.from || undefined,
            activeRange.to || undefined
          );
    const vendorPayablesList = Array.from(vendorPeriodMap.values())
      .map((v) => ({
        name: v.vendorName,
        balance: v.netOutstanding,
      }))
      .filter((v) => v.balance > 0.01)
      .sort((a, b) => b.balance - a.balance);

    let totalOutstanding = 0;
    for (const v of vendorPeriodMap.values()) {
      totalOutstanding += v.netOutstanding;
    }

    const vendorSpendMap = new Map<string, number>();
    for (const g of allGroups) {
      vendorSpendMap.set(g.supplier, (vendorSpendMap.get(g.supplier) || 0) + g.total);
    }
    const vendorSpendList = Array.from(vendorSpendMap.entries())
      .map(([name, amount]) => ({ name, amount }))
      .sort((a, b) => b.amount - a.amount);

    let currentStockVal = 0;
    let lowStockCount = 0;
    let missingRateCount = 0;
    let activeStockItemsCount = 0;
    const expiringSoon: { item: string; expiry: string; qty: number; uom: string }[] = [];
    const catStockMap = new Map<string, { value: number; count: number }>();
    const itemValuationRows: {
      name: string;
      category: string;
      closing: number;
      uom: string;
      value: number;
    }[] = [];

    const plus30 = new Date();
    plus30.setDate(plus30.getDate() + 30);
    const plus30Str = plus30.toISOString().slice(0, 10);

    const stockSummaryMap = computeAllStockSummaries(data, activeRange.asof);
    for (const it of data.items) {
      const sum = stockSummaryMap.get(normKey(it.name));
      if (!sum) continue;
      currentStockVal += sum.value;
      if (sum.closing > 0) activeStockItemsCount += 1;
      if (it.minStock > 0 && sum.closing < it.minStock) lowStockCount += 1;
      if (sum.hasMissingRate) missingRateCount += 1;

      if (sum.value > 0) {
        itemValuationRows.push({
          name: it.name,
          category: it.category || 'GENERAL',
          closing: sum.closing,
          uom: it.uom,
          value: sum.value,
        });
      }

      if (sum.value > 0 || sum.closing > 0) {
        const mainCat = (it.category || 'UNCATEGORIZED').trim() || 'UNCATEGORIZED';
        const cat = it.subCategory ? `${mainCat} · ${it.subCategory.trim()}` : mainCat;
        const prev = catStockMap.get(cat) || { value: 0, count: 0 };
        prev.value += sum.value;
        prev.count += 1;
        catStockMap.set(cat, prev);
      }

      if (sum.earliestExpiry && sum.earliestExpiry <= plus30Str && sum.closing > 0) {
        expiringSoon.push({
          item: it.name,
          expiry: sum.earliestExpiry,
          qty: sum.closing,
          uom: it.uom,
        });
      }
    }

    const topStockItems = itemValuationRows.sort((a, b) => b.value - a.value).slice(0, 6);
    const sortedCategories = Array.from(catStockMap.entries())
      .map(([name, info]) => ({ name, value: info.value, count: info.count }))
      .sort((a, b) => b.value - a.value);

    // Recent Store Activity Feed (latest real GRNs, Kitchen Dispatches, POS Bills, Vendor Payments)
    const activityItems: {
      id: string;
      dt: string;
      kind: 'GRN' | 'ISSUE' | 'POS' | 'PAY';
      title: string;
      subtitle: string;
      amount: number;
    }[] = [];

    for (const g of allGroups) {
      activityItems.push({
        id: `grn-${g.supplier}-${g.invoice}-${g.dt}`,
        dt: g.dt.slice(0, 10),
        kind: 'GRN',
        title: `${g.supplier}`,
        subtitle: `GRN ${g.grnNo || g.invoice} · ${g.purchaseType} · ${g.lines.length} lines`,
        amount: g.total,
      });
    }

    const issueSlipMap = new Map<
      string,
      { dt: string; dept: string; lines: number; cost: number }
    >();
    for (const iss of filteredIssues) {
      const slip = iss.issueNo || iss.id;
      const cur = issueSlipMap.get(slip) || {
        dt: iss.dt.slice(0, 10),
        dept: iss.department,
        lines: 0,
        cost: 0,
      };
      cur.lines += 1;
      cur.cost += Number(iss.issueCost || 0);
      issueSlipMap.set(slip, cur);
    }
    for (const [slip, info] of issueSlipMap.entries()) {
      activityItems.push({
        id: `iss-${slip}`,
        dt: info.dt,
        kind: 'ISSUE',
        title: `Dispatch → ${info.dept}`,
        subtitle: `${slip} · ${info.lines} items (FIFO)`,
        amount: info.cost,
      });
    }

    for (const b of paidPosBills) {
      activityItems.push({
        id: `pos-${b.id}`,
        dt: b.dt.slice(0, 10),
        kind: 'POS',
        title: `POS Bill ${b.billNo}`,
        subtitle: `${b.orderType.replace('_', '-')} · ${b.paymentMode}`,
        amount: Number(b.grandTotal || 0),
      });
    }

    for (const t of data.vendorTransactions) {
      if (inRange(t.dt) && t.type.toUpperCase() === 'PAYMENT') {
        const payParts = [t.payMode, t.payTime, t.reference].filter(Boolean);
        activityItems.push({
          id: `pay-${t.id}`,
          dt: t.dt.slice(0, 10),
          kind: 'PAY',
          title: `Paid ${t.vendor}`,
          subtitle: payParts.length ? payParts.join(' · ') : 'Vendor Settlement',
          amount: Number(t.amount || 0),
        });
      }
    }

    const recentActivity = activityItems
      .sort((a, b) => (a.dt > b.dt ? -1 : a.dt < b.dt ? 1 : 0))
      .slice(0, 7);

    // Month-by-month summary
    const monthMap = new Map<
      string,
      {
        pu: number;
        puInclGst: number;
        gst: number;
        cash: number;
        credit: number;
        stockOut: number;
        wastage: number;
        posSales: number;
      }
    >();
    const ensureMonth = (dt: string) => {
      const m = String(dt || '').slice(0, 7);
      if (!/^\d{4}-\d{2}$/.test(m)) return null;
      let cur = monthMap.get(m);
      if (!cur) {
        cur = {
          pu: 0,
          puInclGst: 0,
          gst: 0,
          cash: 0,
          credit: 0,
          stockOut: 0,
          wastage: 0,
          posSales: 0,
        };
        monthMap.set(m, cur);
      }
      return cur;
    };
    for (const p of data.purchases) {
      const cur = ensureMonth(p.dt);
      if (!cur) continue;
      const v = Number(p.qty || 0) * Number(p.rate || 0);
      cur.pu += v;
      cur.gst += (v * Number(p.gst || 0)) / 100;
    }
    for (const g of allInvoiceGroups) {
      const cur = ensureMonth(g.dt);
      if (!cur) continue;
      cur.puInclGst += g.total;
      if (g.purchaseType === 'CASH') cur.cash += g.total;
      else cur.credit += g.total;
    }
    for (const iss of data.issues) {
      const cur = ensureMonth(iss.dt);
      if (cur) cur.stockOut += Number(iss.issueCost || 0);
    }
    for (const w of data.wastage) {
      const cur = ensureMonth(w.dt);
      if (cur) cur.wastage += Number(w.amount || 0);
    }
    for (const b of data.posBills) {
      if (b.status !== 'PAID') continue;
      const cur = ensureMonth(b.dt);
      if (cur) cur.posSales += Number(b.grandTotal || 0);
    }
    const monthRows = Array.from(monthMap.entries()).sort((a, b) => (a[0] > b[0] ? -1 : 1));
    const monthGrand = monthRows.reduce(
      (acc, [, r]) => ({
        pu: acc.pu + r.pu,
        puInclGst: acc.puInclGst + r.puInclGst,
        gst: acc.gst + r.gst,
        cash: acc.cash + r.cash,
        credit: acc.credit + r.credit,
        stockOut: acc.stockOut + r.stockOut,
        wastage: acc.wastage + r.wastage,
        posSales: acc.posSales + r.posSales,
      }),
      { pu: 0, puInclGst: 0, gst: 0, cash: 0, credit: 0, stockOut: 0, wastage: 0, posSales: 0 }
    );

    // Day-wise totals + Payment sparkline map
    const dayMap = new Map<
      string,
      {
        purchase: number;
        purchaseInclGst: number;
        stockOut: number;
        wastage: number;
        posSales: number;
        vendorPaid: number;
      }
    >();
    const ensureDay = (dt: string) => {
      const d = String(dt || '').slice(0, 10);
      let cur = dayMap.get(d);
      if (!cur) {
        cur = {
          purchase: 0,
          purchaseInclGst: 0,
          stockOut: 0,
          wastage: 0,
          posSales: 0,
          vendorPaid: 0,
        };
        dayMap.set(d, cur);
      }
      return cur;
    };
    for (const p of filteredPurchases) {
      const cur = ensureDay(p.dt);
      const base = Number(p.qty || 0) * Number(p.rate || 0);
      cur.purchase += base;
      cur.purchaseInclGst += base * (1 + Number(p.gst || 0) / 100);
    }
    for (const iss of filteredIssues) {
      ensureDay(iss.dt).stockOut += Number(iss.issueCost || 0);
    }
    for (const w of data.wastage) {
      if (!inRange(w.dt)) continue;
      ensureDay(w.dt).wastage += Number(w.amount || 0);
    }
    for (const b of paidPosBills) {
      ensureDay(b.dt).posSales += Number(b.grandTotal || 0);
    }
    for (const t of data.vendorTransactions) {
      if (inRange(t.dt) && t.type.toUpperCase() === 'PAYMENT') {
        ensureDay(t.dt).vendorPaid += Number(t.amount || 0);
      }
    }

    const dailyRows = Array.from(dayMap.entries())
      .sort((a, b) => (a[0] > b[0] ? -1 : 1))
      .slice(0, 15);

    // 28-Day Store Activity Pulse
    const pulseAnchor = activeRange.to && activeRange.to < today ? activeRange.to : today;
    const pulseMap = new Map<string, { pu: number; out: number; pos: number }>();
    const ensurePulse = (dt: string) => {
      const d = String(dt || '').slice(0, 10);
      let cur = pulseMap.get(d);
      if (!cur) {
        cur = { pu: 0, out: 0, pos: 0 };
        pulseMap.set(d, cur);
      }
      return cur;
    };
    for (const p of data.purchases) {
      const base = Number(p.qty || 0) * Number(p.rate || 0);
      ensurePulse(p.dt).pu += base * (1 + Number(p.gst || 0) / 100);
    }
    for (const iss of data.issues) {
      ensurePulse(iss.dt).out += Number(iss.issueCost || 0);
    }
    for (const b of data.posBills) {
      if (b.status === 'PAID') ensurePulse(b.dt).pos += Number(b.grandTotal || 0);
    }

    const pulse28Days = Array.from({ length: 28 }, (_, i) => {
      const dt = shiftDateStr(pulseAnchor, -(27 - i));
      const rec = pulseMap.get(dt) || { pu: 0, out: 0, pos: 0 };
      const flow = rec.pu + rec.out + rec.pos;
      return { dt, pu: rec.pu, out: rec.out, pos: rec.pos, flow };
    });

    const healthyPct =
      data.items.length > 0
        ? Math.max(0, Math.round(((data.items.length - lowStockCount) / data.items.length) * 100))
        : 100;

    const netOperatingSpread = posSalesExclGst - stockOutTotal - wastageTotal - expensesTotal;

    const nonMovingThreshold = getWorkspaceNonMovingThreshold(data);
    const nonMovingItems = computeNonMovingItems(data, nonMovingThreshold);

    return {
      purchaseTaxable,
      purchaseInvoiceTotal,
      invoiceCount: allGroups.length,
      cashPurchase,
      creditPurchase,
      gstTotal,
      transportTotal,
      transportGstTotal,
      stockOutTotal,
      issueSlipCount,
      departmentBreakdown,
      topIssuedItems,
      vendorPaid,
      wastageTotal,
      expensesTotal,
      posSalesTotal,
      posSalesExclGst,
      posGstTotal,
      posBillCount,
      openKotCount,
      posCashTotal,
      posUpiTotal,
      posCardTotal,
      posDueTotal,
      posDineIn,
      posTakeaway,
      posDelivery,
      topMenuDishes,
      netOperatingSpread,
      totalOutstanding,
      vendorPayablesList,
      vendorSpendList,
      currentStockVal,
      activeStockItemsCount,
      lowStockCount,
      missingRateCount,
      healthyPct,
      topStockItems,
      sortedCategories,
      recentActivity,
      expiringSoon: expiringSoon.sort((a, b) => (a.expiry < b.expiry ? -1 : 1)),
      nonMovingThreshold,
      nonMovingItems,
      monthRows,
      monthGrand,
      dailyRows,
      pulse28Days,
    };
  }, [data, periodMode, activeRange, today]);

  const sparkChrono = useMemo(() => metrics.dailyRows.slice().reverse(), [metrics.dailyRows]);

  const ringCategories = useMemo(() => {
    const list = metrics.sortedCategories;
    const base =
      list.length <= 5
        ? list
        : [
            ...list.slice(0, 5),
            {
              name: 'Other Categories',
              value: list.slice(5).reduce((s, c) => s + c.value, 0),
              count: list.slice(5).reduce((s, c) => s + c.count, 0),
            },
          ];
    const total = Math.max(
      1,
      base.reduce((s, c) => s + c.value, 0)
    );
    const radius = 58;
    const circ = 2 * Math.PI * radius;
    let offset = 0;
    return base.map((c, idx) => {
      const share = c.value / total;
      const dash = share * circ;
      const seg = {
        ...c,
        pct: share * 100,
        color: RING_COLORS[idx % RING_COLORS.length],
        dash,
        offset,
        circ,
      };
      offset += dash;
      return seg;
    });
  }, [metrics.sortedCategories]);

  const chartSeries = useMemo(() => {
    if (chartTab === 'MONTH') {
      return metrics.monthRows
        .slice(0, 12)
        .reverse()
        .map(([label, r]) => ({
          key: label,
          label,
          shortLabel: label.slice(2),
          purchase: r.puInclGst || r.pu + r.gst,
          purchaseExcl: r.pu,
          stockOut: r.stockOut,
          posSales: r.posSales,
          wastage: r.wastage,
        }));
    }
    return metrics.dailyRows
      .slice(0, 14)
      .reverse()
      .map(([label, r]) => ({
        key: label,
        label,
        shortLabel: label.slice(5),
        purchase: r.purchaseInclGst,
        purchaseExcl: r.purchase,
        stockOut: r.stockOut,
        posSales: r.posSales,
        wastage: r.wastage,
      }));
  }, [chartTab, metrics.monthRows, metrics.dailyRows]);

  const chartMax = useMemo(() => {
    let max = 0;
    for (const pt of chartSeries) {
      if (seriesFocus !== 'POS') max = Math.max(max, pt.purchase, pt.stockOut);
      if (seriesFocus !== 'PROCUREMENT') max = Math.max(max, pt.posSales);
    }
    return max > 0 ? max * 1.14 : 1000;
  }, [chartSeries, seriesFocus]);

  const chartPlot = useMemo(() => {
    const left = 64;
    const right = 896;
    const top = 22;
    const bottom = 212;
    const height = bottom - top;
    const width = right - left;
    const count = chartSeries.length;

    const coords = chartSeries.map((pt, idx) => {
      const slotW = count > 0 ? width / count : width;
      const cx = count === 1 ? left + width / 2 : left + slotW * idx + slotW / 2;
      const yPu = bottom - (pt.purchase / chartMax) * height;
      const yOut = bottom - (pt.stockOut / chartMax) * height;
      const yPos = bottom - (pt.posSales / chartMax) * height;
      return { ...pt, cx, slotW, yPu, yOut, yPos };
    });

    const puPaths = buildSmoothAreaPaths(
      coords.map((c) => ({ x: c.cx, y: c.yPu })),
      bottom
    );
    const posPaths = buildSmoothAreaPaths(
      coords.map((c) => ({ x: c.cx, y: c.yPos })),
      bottom
    );
    return { left, right, top, bottom, height, width, coords, puPaths, posPaths };
  }, [chartSeries, chartMax]);

  const activePoint = useMemo(() => {
    if (!chartSeries.length) return null;
    if (hoveredIdx !== null && chartSeries[hoveredIdx]) return chartSeries[hoveredIdx];
    return chartSeries[chartSeries.length - 1];
  }, [chartSeries, hoveredIdx]);

  const activeCategoryHover =
    hoveredCatIdx !== null && ringCategories[hoveredCatIdx] ? ringCategories[hoveredCatIdx] : null;

  const maxPulseFlow = useMemo(
    () => Math.max(1, ...metrics.pulse28Days.map((d) => d.flow)),
    [metrics.pulse28Days]
  );

  const selectedPulseDay = useMemo(() => {
    if (hoveredPulseDay) {
      return metrics.pulse28Days.find((d) => d.dt === hoveredPulseDay) || null;
    }
    const lastActive = [...metrics.pulse28Days].reverse().find((d) => d.flow > 0);
    return lastActive || metrics.pulse28Days[metrics.pulse28Days.length - 1];
  }, [hoveredPulseDay, metrics.pulse28Days]);

  const isWorkspaceEmpty =
    data.items.length === 0 && data.purchases.length === 0 && data.openingStock.length === 0;

  const handleQuickDbUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusyImport(true);
    try {
      const buf = await file.arrayBuffer();
      const { parseSqliteDatabaseFile } = await import('../utils/sqliteBridge');
      const summary = await parseSqliteDatabaseFile(buf, data);
      const curName = (data.workspace.restaurantName || '').trim().toUpperCase();
      const shouldUpdateName =
        Boolean(summary.restaurantName) && (!curName || curName === 'RESTAURANT INVENTORY');
      if (shouldUpdateName || summary.isCentralStore) {
        await updateWorkspaceMeta(data.workspace.workspaceId, {
          restaurantName: shouldUpdateName ? summary.restaurantName : data.workspace.restaurantName,
          mode: summary.isCentralStore ? 'CENTRAL_STORE' : data.workspace.mode,
        });
      }
      await batchWriteSubdocs(data.workspace.workspaceId, summary.ops);
      notify('success', `Imported ${summary.ops.length} records from ${file.name} with zero data loss.`);
      await onReload();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Could not import .db file.');
    } finally {
      setBusyImport(false);
      e.target.value = '';
    }
  };

  const handleLoadStarterCatalog = async () => {
    setBusyImport(true);
    try {
      const ops = buildStarterCatalogOps();
      await batchWriteSubdocs(data.workspace.workspaceId, ops);
      notify('success', 'Loaded 21 Reference Categories & 203 Audited Items from your software.');
      await onReload();
    } finally {
      setBusyImport(false);
    }
  };

  const avgBillValue = metrics.posBillCount > 0 ? metrics.posSalesTotal / metrics.posBillCount : 0;
  const purchaseTotalMix = Math.max(1, metrics.creditPurchase + metrics.cashPurchase);
  const creditSharePct = (metrics.creditPurchase / purchaseTotalMix) * 100;
  const cashSharePct = (metrics.cashPurchase / purchaseTotalMix) * 100;
  const dispatchToPurchasePct =
    metrics.purchaseInvoiceTotal > 0
      ? Math.min(100, (metrics.stockOutTotal / metrics.purchaseInvoiceTotal) * 100)
      : metrics.stockOutTotal > 0
      ? 100
      : 0;
  const foodCostRatio =
    metrics.posSalesTotal > 0 ? (metrics.stockOutTotal / metrics.posSalesTotal) * 100 : null;
  const maxMonthPu = useMemo(
    () => Math.max(1, ...metrics.monthRows.map(([, r]) => r.pu)),
    [metrics.monthRows]
  );

  // Unified surface styles that automatically adapt cleanly in Fullscreen Boardroom Mode
  const dark = presentationMode;
  const cardCls = dark
    ? 'bg-slate-900/90 border border-slate-800 rounded-xl text-slate-100'
    : 'bg-white border border-slate-200 rounded-xl text-slate-900';
  const subBarCls = dark
    ? 'bg-slate-950/70 border border-slate-800 rounded-lg text-slate-200'
    : 'bg-slate-50 border border-slate-200 rounded-lg text-slate-800';
  const segWrapCls = dark
    ? 'inline-flex rounded-md border border-slate-700 p-0.5 bg-slate-950 text-xs'
    : 'inline-flex rounded-md border border-slate-200 p-0.5 bg-slate-50 text-xs';
  const segBtnCls = (active: boolean) =>
    `px-2.5 py-1 rounded font-medium cursor-pointer transition-colors ${
      active
        ? dark
          ? 'bg-teal-700 text-white'
          : 'bg-white text-teal-800 shadow-xs'
        : dark
        ? 'text-slate-400 hover:text-white'
        : 'text-slate-600 hover:text-slate-900'
    }`;
  const dividerCls = dark ? 'divide-slate-800' : 'divide-slate-100';
  const borderTopCls = dark ? 'border-slate-800' : 'border-slate-100';
  const titleCls = dark ? 'text-white' : 'text-slate-900';
  const mutedCls = dark ? 'text-slate-400' : 'text-slate-500';
  const accentLinkCls = dark
    ? 'text-teal-300 hover:text-teal-200 hover:underline font-medium cursor-pointer no-print'
    : 'text-teal-700 hover:underline font-medium cursor-pointer no-print';

  const showSlide = (slide: Exclude<SlideId, 'ALL'>) =>
    !presentationMode || activeSlide === 'ALL' || activeSlide === slide;

  const gradPrefix = dark ? 'pres' : 'std';

  const dashboardBody = (
    <div
      className={
        presentationMode
          ? 'max-w-[1540px] mx-auto px-4 sm:px-8 py-6 space-y-6'
          : 'space-y-6'
      }
    >
      {/* EXECUTIVE TOOLBAR */}
      <div className="flex flex-col xl:flex-row xl:items-end xl:justify-between gap-4 no-print">
        <div>
          <div
            className={`text-[11px] font-semibold uppercase tracking-widest ${
              dark ? 'text-teal-300' : 'text-teal-700'
            }`}
          >
            Executive Boardroom Deck ·{' '}
            {data.workspace.mode === 'CENTRAL_STORE' ? 'Central Store' : 'Restaurant & Kitchen'}
          </div>
          <h1 className={`text-2xl font-bold mt-0.5 ${titleCls}`}>
            {data.workspace.restaurantName}
          </h1>
          <p className={`text-xs mt-0.5 ${mutedCls}`}>
            Live FIFO stock capital, procurement velocity, kitchen consumption, and POS revenue.
          </p>
        </div>

        <div className="flex flex-wrap items-end gap-2">
          <div
            className={`inline-flex rounded-lg border p-1 text-xs ${
              dark ? 'border-slate-800 bg-slate-900' : 'border-slate-200 bg-white'
            }`}
          >
            {[
              { id: 'ALL', label: 'Overall' },
              { id: thisMonthPrefix, label: 'This Month' },
              { id: 'LAST_30', label: 'Last 30D' },
              { id: 'TODAY', label: 'Today' },
              { id: 'CUSTOM', label: 'Custom' },
            ].map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setPeriodMode(p.id)}
                className={`px-3 py-1.5 rounded-md font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  periodMode === p.id
                    ? dark
                      ? 'bg-teal-600 text-white'
                      : 'bg-slate-900 text-white'
                    : dark
                    ? 'text-slate-300 hover:text-white'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="w-36">
            <label className={`${labelCls} ${dark ? 'text-slate-400' : ''}`}>Month Filter</label>
            <select
              className={
                dark
                  ? 'w-full px-3 py-2 text-sm bg-slate-900 border border-slate-700 rounded-md text-white focus:outline-none focus:border-teal-500'
                  : inputCls
              }
              value={
                periodMode === 'ALL' || /^\d{4}-\d{2}$/.test(periodMode) ? periodMode : 'CUSTOM'
              }
              onChange={(e) => setPeriodMode(e.target.value)}
            >
              <option value="ALL">All Months</option>
              {availableMonths.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
              <option value="CUSTOM">Custom Range</option>
            </select>
          </div>

          {periodMode === 'CUSTOM' ? (
            <>
              <div>
                <label className={`${labelCls} ${dark ? 'text-slate-400' : ''}`}>From</label>
                <input
                  type="date"
                  className={
                    dark
                      ? 'w-full px-3 py-2 text-sm bg-slate-900 border border-slate-700 rounded-md text-white'
                      : inputCls
                  }
                  value={fromDt}
                  onChange={(e) => setFromDt(e.target.value)}
                />
              </div>
              <div>
                <label className={`${labelCls} ${dark ? 'text-slate-400' : ''}`}>To</label>
                <input
                  type="date"
                  className={
                    dark
                      ? 'w-full px-3 py-2 text-sm bg-slate-900 border border-slate-700 rounded-md text-white'
                      : inputCls
                  }
                  value={toDt}
                  onChange={(e) => setToDt(e.target.value)}
                />
              </div>
            </>
          ) : null}

          <button
            type="button"
            onClick={() => setPresentationMode((prev) => !prev)}
            className={`inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-sm font-medium rounded-md border transition-colors cursor-pointer shrink-0 ${
              dark
                ? 'bg-slate-900 border-slate-700 text-white hover:bg-slate-800'
                : 'bg-white border-slate-300 text-slate-800 hover:bg-slate-50'
            }`}
          >
            {dark ? (
              <>
                <Minimize2 className="w-4 h-4 text-teal-300" />
                Exit Fullscreen
              </>
            ) : (
              <>
                <Maximize2 className="w-4 h-4 text-teal-700" />
                Present Fullscreen
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-sm font-medium text-white bg-teal-700 rounded-md hover:bg-teal-600 transition-colors cursor-pointer shrink-0"
          >
            <Printer className="w-4 h-4" />
            Print Deck
          </button>
        </div>
      </div>

      {/* Fullscreen Presentation Slide Switcher */}
      {presentationMode ? (
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 rounded-xl bg-slate-900 border border-slate-800 no-print">
          <div className="flex flex-wrap items-center gap-1.5">
            {SLIDES.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setActiveSlide(s.id)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                  activeSlide === s.id
                    ? 'bg-teal-600 text-white'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <button
              type="button"
              onClick={() => {
                const idx = SLIDES.findIndex((s) => s.id === activeSlide);
                setActiveSlide(SLIDES[(idx - 1 + SLIDES.length) % SLIDES.length].id);
              }}
              className="p-1.5 rounded border border-slate-700 hover:bg-slate-800 text-slate-200 cursor-pointer"
              aria-label="Previous Slide"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                const idx = SLIDES.findIndex((s) => s.id === activeSlide);
                setActiveSlide(SLIDES[(idx + 1) % SLIDES.length].id);
              }}
              className="p-1.5 rounded border border-slate-700 hover:bg-slate-800 text-slate-200 cursor-pointer"
              aria-label="Next Slide"
            >
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
            <span className="hidden sm:inline ml-1">Arrows navigate · Esc exits</span>
          </div>
        </div>
      ) : null}

      {/* Print-Only Header */}
      <div className="hidden print:block border-b-2 border-slate-800 pb-3">
        <div className="flex items-baseline justify-between">
          <div className="text-xl font-bold text-slate-900">
            {data.workspace.restaurantName} — Executive Store Operations Deck
          </div>
          <div className="text-xs text-slate-600 num">Printed: {today}</div>
        </div>
        <div className="text-xs text-slate-600 mt-1">
          Scope: {activeRange.label} · {data.items.length} Master Items · {data.suppliers.length}{' '}
          Vendors
        </div>
      </div>

      {/* Empty Workspace Onboarding Banner */}
      {isWorkspaceEmpty ? (
        <div className="bg-white border border-teal-200 rounded-xl p-5 space-y-3 no-print text-slate-900">
          <div className="flex items-start gap-3">
            <Database className="w-5 h-5 text-teal-700 shrink-0 mt-0.5" />
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Bring Your Desktop Data Into Cloud (Zero Data Erase)
              </h2>
              <p className="text-sm text-slate-600 mt-1">
                Upload your <code>inventory.db</code> / <code>central_store.db</code> file to restore
                all live stock, vendors, GRNs, dispatches, and staff accounts—or load the 203
                audited starter items right away.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2.5 pt-1">
            <label className={btnPrimaryCls}>
              <Upload className="w-4 h-4" />
              {busyImport ? 'Importing...' : 'Upload inventory.db / central_store.db'}
              <input
                type="file"
                accept=".db,.sqlite,.sqlite3"
                className="hidden"
                disabled={busyImport}
                onChange={(e) => void handleQuickDbUpload(e)}
              />
            </label>
            <button
              type="button"
              disabled={busyImport}
              onClick={() => void handleLoadStarterCatalog()}
              className={btnSecondaryCls}
            >
              <Sparkles className="w-4 h-4 text-teal-700" />
              Load 203 Audited Items &amp; 21 Categories
            </button>
            <button
              type="button"
              onClick={() => onNavigate('data_sync')}
              className={btnSecondaryCls}
            >
              Open Excel &amp; Sync Tools
            </button>
          </div>
        </div>
      ) : null}

      {/* SLIDE 01: SIGNATURE DARK COMMAND STAGE + 4 SPARKLINE KPI CARDS */}
      {showSlide('CAPITAL') ? (
        <>
          <motion.section
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.25 }}
            className="relative overflow-hidden rounded-xl bg-gradient-to-br from-slate-950 via-slate-900 to-teal-950 text-white border border-slate-800 p-6 print:[background:none] print:text-slate-900 print:border-slate-300"
          >
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
              <div className="lg:col-span-7 flex flex-col justify-between">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-white/10 print:border-slate-200">
                  <div className="text-[11px] font-semibold uppercase tracking-widest text-teal-300 print:text-teal-800">
                    Executive Balance &amp; Capital Position · {activeRange.label}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setPresentationMode(false);
                      onNavigate('financials');
                    }}
                    className="text-xs text-teal-300 hover:text-white print:hidden font-medium inline-flex items-center gap-1 cursor-pointer"
                  >
                    P&amp;L &amp; Balance Sheet
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 py-5">
                  <div>
                    <div className="text-xs font-medium text-slate-300 print:text-slate-600">
                      Closing Inventory Capital (FIFO)
                    </div>
                    <div className="mt-1.5 text-3xl sm:text-4xl font-bold tracking-tight text-white print:text-slate-900 num">
                      {formatINR(metrics.currentStockVal)}
                    </div>
                    <div className="mt-2 text-xs text-slate-300 print:text-slate-600">
                      {metrics.activeStockItemsCount} stocked / {data.items.length} master items ·{' '}
                      {metrics.sortedCategories.length} active categories
                    </div>
                  </div>

                  <div className="sm:border-l sm:border-white/10 print:sm:border-slate-200 sm:pl-6">
                    <div className="text-xs font-medium text-slate-300 print:text-slate-600">
                      Total Procurement Volume (Incl. GST)
                    </div>
                    <div className="mt-1.5 text-3xl sm:text-4xl font-bold tracking-tight text-teal-300 print:text-teal-800 num">
                      {formatINR(metrics.purchaseInvoiceTotal)}
                    </div>
                    <div className="mt-2 text-xs text-slate-300 print:text-slate-600 num">
                      {metrics.invoiceCount} GRNs · Taxable {formatINR(metrics.purchaseTaxable)} ·
                      GST {formatINR(metrics.gstTotal)}
                    </div>
                  </div>
                </div>

                {/* 3 Live Radial Speedometer Gauges */}
                <div className="py-4 border-t border-b border-white/10 print:border-slate-200 grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <RadialGauge
                    pct={metrics.healthyPct}
                    label="Stock Health"
                    sublabel={`${metrics.lowStockCount} low stock items`}
                    color="#34d399"
                    dark
                  />
                  <RadialGauge
                    pct={creditSharePct}
                    label="Credit Mix"
                    sublabel={`Cash ${cashSharePct.toFixed(0)}% of GRNs`}
                    color="#38bdf8"
                    dark
                  />
                  <RadialGauge
                    pct={dispatchToPurchasePct}
                    label="Dispatch Velocity"
                    sublabel={`${metrics.issueSlipCount} kitchen slips`}
                    color="#fbbf24"
                    dark
                  />
                </div>

                <div className="pt-4 grid grid-cols-2 sm:grid-cols-4 gap-4">
                  <div>
                    <div className="text-[11px] uppercase tracking-wider text-slate-400 print:text-slate-500">
                      POS Revenue
                    </div>
                    <div className="mt-1 text-base font-semibold text-emerald-300 print:text-emerald-700 num">
                      {formatINR(metrics.posSalesTotal)}
                    </div>
                    <div className="text-[11px] text-slate-400 print:text-slate-500 num">
                      {metrics.posBillCount} paid bills
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] uppercase tracking-wider text-slate-400 print:text-slate-500">
                      Kitchen Dispatch
                    </div>
                    <div className="mt-1 text-base font-semibold text-sky-300 print:text-sky-700 num">
                      {formatINR(metrics.stockOutTotal)}
                    </div>
                    <div className="text-[11px] text-slate-400 print:text-slate-500 num">
                      FIFO issued value
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] uppercase tracking-wider text-slate-400 print:text-slate-500">
                      Vendor Payable
                    </div>
                    <div className="mt-1 text-base font-semibold text-amber-300 print:text-amber-700 num">
                      {formatINR(metrics.totalOutstanding)}
                    </div>
                    <div className="text-[11px] text-slate-400 print:text-slate-500 num">
                      {metrics.vendorPayablesList.length} pending due ·{' '}
                      {periodMode === 'ALL' ? 'Overall' : activeRange.label}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] uppercase tracking-wider text-slate-400 print:text-slate-500">
                      {metrics.posBillCount > 0 ? 'Operating Spread' : 'Wastage & OpEx'}
                    </div>
                    <div
                      className={`mt-1 text-base font-semibold num ${
                        metrics.posBillCount > 0
                          ? metrics.netOperatingSpread >= 0
                            ? 'text-emerald-300 print:text-emerald-700'
                            : 'text-rose-300 print:text-red-700'
                          : 'text-rose-300 print:text-red-700'
                      }`}
                    >
                      {formatINR(
                        metrics.posBillCount > 0
                          ? metrics.netOperatingSpread
                          : metrics.wastageTotal + metrics.expensesTotal
                      )}
                    </div>
                    <div className="text-[11px] text-slate-400 print:text-slate-500 num">
                      {metrics.posBillCount > 0
                        ? `OpEx+Waste ${formatShortINR(metrics.wastageTotal + metrics.expensesTotal)}`
                        : `OpEx ${formatINR(metrics.expensesTotal)}`}
                    </div>
                  </div>
                </div>
              </div>

              {/* Right 5 Cols: Interactive Inventory Capital Donut Ring */}
              <div className="lg:col-span-5 lg:border-l lg:border-white/10 print:lg:border-slate-200 lg:pl-6">
                <div className="flex items-center justify-between mb-3">
                  <div className="text-xs font-semibold uppercase tracking-wider text-slate-300 print:text-slate-700">
                    Inventory Capital Allocation
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setPresentationMode(false);
                      onNavigate('current_stock');
                    }}
                    className="text-xs text-teal-300 hover:text-white print:hidden cursor-pointer"
                  >
                    Stock Ledger →
                  </button>
                </div>

                {ringCategories.length > 0 && metrics.currentStockVal > 0 ? (
                  <div className="flex flex-col sm:flex-row items-center gap-5">
                    <div className="relative w-40 h-40 shrink-0">
                      <svg viewBox="0 0 148 148" className="w-full h-full -rotate-90">
                        <circle
                          cx={74}
                          cy={74}
                          r={58}
                          fill="none"
                          stroke="rgba(255,255,255,0.08)"
                          strokeWidth={17}
                        />
                        {ringCategories.map((seg, idx) => {
                          const isDimmed = hoveredCatIdx !== null && hoveredCatIdx !== idx;
                          return (
                            <circle
                              key={seg.name}
                              cx={74}
                              cy={74}
                              r={58}
                              fill="none"
                              stroke={seg.color}
                              strokeWidth={hoveredCatIdx === idx ? 21 : 17}
                              strokeDasharray={`${seg.dash} ${seg.circ}`}
                              strokeDashoffset={-seg.offset}
                              opacity={isDimmed ? 0.32 : 1}
                              className="transition-all duration-200 cursor-pointer"
                              onMouseEnter={() => setHoveredCatIdx(idx)}
                              onMouseLeave={() => setHoveredCatIdx(null)}
                            />
                          );
                        })}
                      </svg>
                      <div className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none px-3">
                        <div className="text-[10px] uppercase tracking-wider text-slate-400 print:text-slate-500 truncate max-w-[92px]">
                          {activeCategoryHover ? `${activeCategoryHover.pct.toFixed(1)}%` : 'TOTAL FIFO'}
                        </div>
                        <div className="text-base font-bold text-white print:text-slate-900 num leading-tight mt-0.5">
                          {formatShortINR(
                            activeCategoryHover ? activeCategoryHover.value : metrics.currentStockVal
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex-1 w-full divide-y divide-white/10 print:divide-slate-200 text-xs">
                      {ringCategories.map((seg, idx) => (
                        <div
                          key={seg.name}
                          onMouseEnter={() => setHoveredCatIdx(idx)}
                          onMouseLeave={() => setHoveredCatIdx(null)}
                          className={`py-1.5 flex items-center justify-between gap-2 cursor-pointer transition-opacity ${
                            hoveredCatIdx !== null && hoveredCatIdx !== idx ? 'opacity-45' : ''
                          }`}
                        >
                          <span className="inline-flex items-center gap-2 min-w-0">
                            <span
                              className="w-2.5 h-2.5 rounded-xs shrink-0"
                              style={{ backgroundColor: seg.color }}
                            />
                            <span className="truncate text-slate-200 print:text-slate-800 font-medium">
                              {seg.name}
                            </span>
                          </span>
                          <span className="num shrink-0 text-slate-100 print:text-slate-900 font-semibold">
                            {formatShortINR(seg.value)}{' '}
                            <span className="text-slate-400 print:text-slate-500 font-normal">
                              {seg.pct.toFixed(0)}%
                            </span>
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="py-12 text-center text-xs text-slate-400">
                    Add stock or purchase entries to visualize live inventory allocation.
                  </div>
                )}
              </div>
            </div>
          </motion.section>

          {/* 4 SPARKLINE KPI CARDS */}
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.28, delay: 0.04 }}
            className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4"
          >
            <div className={`${cardCls} p-4 flex flex-col justify-between`}>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div
                    className={`text-[11px] font-semibold uppercase tracking-wider flex items-center gap-1.5 ${mutedCls}`}
                  >
                    <ShoppingBag className={`w-3.5 h-3.5 ${dark ? 'text-teal-400' : 'text-teal-700'}`} />
                    Purchases (Excl. GST)
                  </div>
                  <div className={`mt-1.5 text-2xl font-bold num ${titleCls}`}>
                    {formatINR(metrics.purchaseTaxable)}
                  </div>
                </div>
                <MiniSparkline
                  values={sparkChrono.map((d) => d[1].purchaseInclGst)}
                  color={dark ? '#2dd4bf' : '#0f766e'}
                  fillColor={dark ? 'rgba(45, 212, 191, 0.16)' : 'rgba(15, 118, 110, 0.14)'}
                  dark={dark}
                />
              </div>
              <div
                className={`mt-3 pt-2.5 border-t ${borderTopCls} flex justify-between text-[11px] ${mutedCls} num`}
              >
                <span>Credit {formatShortINR(metrics.creditPurchase)}</span>
                <span>Cash {formatShortINR(metrics.cashPurchase)}</span>
              </div>
            </div>

            <div className={`${cardCls} p-4 flex flex-col justify-between`}>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div
                    className={`text-[11px] font-semibold uppercase tracking-wider flex items-center gap-1.5 ${mutedCls}`}
                  >
                    <Receipt className={`w-3.5 h-3.5 ${dark ? 'text-emerald-400' : 'text-emerald-600'}`} />
                    Customer POS Sales
                  </div>
                  <div className={`mt-1.5 text-2xl font-bold num ${titleCls}`}>
                    {formatINR(metrics.posSalesTotal)}
                  </div>
                </div>
                <MiniSparkline
                  values={sparkChrono.map((d) => d[1].posSales)}
                  color={dark ? '#34d399' : '#16a34a'}
                  fillColor={dark ? 'rgba(52, 211, 153, 0.16)' : 'rgba(22, 163, 74, 0.14)'}
                  dark={dark}
                />
              </div>
              <div
                className={`mt-3 pt-2.5 border-t ${borderTopCls} flex justify-between text-[11px] ${mutedCls} num`}
              >
                <span>Avg Bill {formatINR(avgBillValue)}</span>
                <span>{metrics.openKotCount} open KOT</span>
              </div>
            </div>

            <div className={`${cardCls} p-4 flex flex-col justify-between`}>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div
                    className={`text-[11px] font-semibold uppercase tracking-wider flex items-center gap-1.5 ${mutedCls}`}
                  >
                    <Truck className={`w-3.5 h-3.5 ${dark ? 'text-sky-400' : 'text-sky-600'}`} />
                    Kitchen Dispatch (FIFO)
                  </div>
                  <div className={`mt-1.5 text-2xl font-bold num ${titleCls}`}>
                    {formatINR(metrics.stockOutTotal)}
                  </div>
                </div>
                <MiniSparkline
                  values={sparkChrono.map((d) => d[1].stockOut)}
                  color={dark ? '#38bdf8' : '#0284c7'}
                  fillColor={dark ? 'rgba(56, 189, 248, 0.16)' : 'rgba(2, 132, 199, 0.14)'}
                  dark={dark}
                />
              </div>
              <div
                className={`mt-3 pt-2.5 border-t ${borderTopCls} flex justify-between text-[11px] ${mutedCls} num`}
              >
                <span>{metrics.issueSlipCount} slips</span>
                <span>
                  {foodCostRatio !== null
                    ? `Cost/Sales ${foodCostRatio.toFixed(1)}%`
                    : `Wastage ${formatShortINR(metrics.wastageTotal)}`}
                </span>
              </div>
            </div>

            <div className={`${cardCls} p-4 flex flex-col justify-between`}>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div
                    className={`text-[11px] font-semibold uppercase tracking-wider flex items-center gap-1.5 ${mutedCls}`}
                  >
                    <IndianRupee className={`w-3.5 h-3.5 ${dark ? 'text-amber-400' : 'text-amber-600'}`} />
                    Vendor Settlements
                  </div>
                  <div className={`mt-1.5 text-2xl font-bold num ${titleCls}`}>
                    {formatINR(metrics.vendorPaid)}
                  </div>
                </div>
                <MiniSparkline
                  values={sparkChrono.map((d) => d[1].vendorPaid)}
                  color={dark ? '#fbbf24' : '#d97706'}
                  fillColor={dark ? 'rgba(251, 191, 36, 0.16)' : 'rgba(217, 119, 6, 0.14)'}
                  dark={dark}
                />
              </div>
              <div
                className={`mt-3 pt-2.5 border-t ${borderTopCls} flex justify-between text-[11px] ${mutedCls} num`}
              >
                <span>Input GST {formatShortINR(metrics.gstTotal)}</span>
                <span className={`${dark ? 'text-amber-300' : 'text-amber-700'} font-semibold`}>
                  Due {formatShortINR(metrics.totalOutstanding)}
                </span>
              </div>
            </div>
          </motion.div>
        </>
      ) : null}

      {/* SLIDE 02: TRAJECTORY COMBO CHART + 28-DAY STORE ACTIVITY PULSE */}
      {showSlide('TRENDS') ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className={`lg:col-span-8 ${cardCls} p-5`}>
            <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <TrendingUp className={`w-4 h-4 ${dark ? 'text-teal-400' : 'text-teal-700'}`} />
                  <h2 className={`text-base font-semibold ${titleCls}`}>
                    Procurement, Kitchen Dispatch &amp; POS Trajectory
                  </h2>
                </div>
                <p className={`text-xs mt-0.5 ${mutedCls}`}>
                  {chartTab === 'MONTH'
                    ? 'Monthly view — click any month point to filter dashboard.'
                    : 'Daily view — smooth flow across latest active dates.'}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 no-print">
                <div className={segWrapCls}>
                  {(
                    [
                      { id: 'ALL', label: 'All Flows' },
                      { id: 'PROCUREMENT', label: 'Purchase / Issue' },
                      { id: 'POS', label: 'POS Sales' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setSeriesFocus(opt.id)}
                      className={segBtnCls(seriesFocus === opt.id)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                <div className={segWrapCls}>
                  <button
                    type="button"
                    onClick={() => {
                      setChartTab('MONTH');
                      setHoveredIdx(null);
                    }}
                    className={segBtnCls(chartTab === 'MONTH')}
                  >
                    Monthly
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setChartTab('DAY');
                      setHoveredIdx(null);
                    }}
                    className={segBtnCls(chartTab === 'DAY')}
                  >
                    Daily
                  </button>
                </div>
              </div>
            </div>

            {activePoint ? (
              <div
                className={`mt-3 px-3.5 py-2 ${subBarCls} flex flex-wrap items-center justify-between gap-3 text-xs`}
              >
                <span className={`font-bold num ${titleCls}`}>{activePoint.label}</span>
                <div className="flex flex-wrap items-center gap-4">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-xs bg-teal-500 inline-block" />
                    Purchase:{' '}
                    <strong className={`num ${titleCls}`}>{formatINR(activePoint.purchase)}</strong>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-xs bg-sky-500 inline-block" />
                    Dispatch:{' '}
                    <strong className={`num ${titleCls}`}>{formatINR(activePoint.stockOut)}</strong>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-xs bg-emerald-500 inline-block" />
                    POS:{' '}
                    <strong className={`num ${dark ? 'text-emerald-300' : 'text-emerald-700'}`}>
                      {formatINR(activePoint.posSales)}
                    </strong>
                  </span>
                </div>
              </div>
            ) : null}

            {chartSeries.length > 0 ? (
              <div className="mt-3">
                <svg
                  viewBox="0 0 920 245"
                  className="w-full h-56 overflow-visible select-none"
                  role="img"
                  aria-label="Procurement, Dispatch and POS Sales Trajectory Chart"
                >
                  <defs>
                    <linearGradient id={`${gradPrefix}PuArea`} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={dark ? '#2dd4bf' : '#0f766e'} stopOpacity="0.28" />
                      <stop offset="100%" stopColor={dark ? '#2dd4bf' : '#0f766e'} stopOpacity="0.01" />
                    </linearGradient>
                    <linearGradient id={`${gradPrefix}PosArea`} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#22c55e" stopOpacity="0.24" />
                      <stop offset="100%" stopColor="#22c55e" stopOpacity="0.01" />
                    </linearGradient>
                  </defs>

                  {[0, 0.25, 0.5, 0.75, 1].map((pct) => {
                    const y = chartPlot.bottom - pct * chartPlot.height;
                    return (
                      <g key={pct}>
                        <line
                          x1={chartPlot.left}
                          y1={y}
                          x2={chartPlot.right}
                          y2={y}
                          stroke={
                            dark
                              ? pct === 0
                                ? '#334155'
                                : '#1e293b'
                              : pct === 0
                              ? '#cbd5e1'
                              : '#e2e8f0'
                          }
                          strokeWidth={1}
                          strokeDasharray={pct === 0 ? undefined : '4 4'}
                        />
                        <text
                          x={chartPlot.left - 10}
                          y={y + 3.5}
                          textAnchor="end"
                          className={`text-[10px] ${dark ? 'fill-slate-400' : 'fill-slate-400'}`}
                          style={{ fontFamily: 'var(--font-mono)' }}
                        >
                          {formatShortINR(chartMax * pct)}
                        </text>
                      </g>
                    );
                  })}

                  {seriesFocus !== 'POS'
                    ? chartPlot.coords.map((c) => {
                        const barW = Math.min(26, Math.max(10, c.slotW * 0.34));
                        const barH = Math.max(c.stockOut > 0 ? 3 : 0, chartPlot.bottom - c.yOut);
                        return (
                          <rect
                            key={`bar-${c.key}`}
                            x={c.cx - barW / 2}
                            y={chartPlot.bottom - barH}
                            width={barW}
                            height={barH}
                            rx={3}
                            fill="#0284c7"
                            opacity={dark ? 0.42 : 0.28}
                          />
                        );
                      })
                    : null}

                  {seriesFocus !== 'POS' && chartPlot.coords.length >= 2 ? (
                    <>
                      <path d={chartPlot.puPaths.area} fill={`url(#${gradPrefix}PuArea)`} />
                      <path
                        d={chartPlot.puPaths.line}
                        fill="none"
                        stroke={dark ? '#2dd4bf' : '#0f766e'}
                        strokeWidth={2.5}
                        strokeLinecap="round"
                      />
                    </>
                  ) : null}

                  {seriesFocus !== 'POS' && chartPlot.coords.length === 1 ? (
                    <rect
                      x={chartPlot.coords[0].cx - 38}
                      y={chartPlot.coords[0].yPu}
                      width={26}
                      height={Math.max(3, chartPlot.bottom - chartPlot.coords[0].yPu)}
                      rx={3}
                      fill={dark ? '#2dd4bf' : '#0f766e'}
                    />
                  ) : null}

                  {seriesFocus !== 'PROCUREMENT' && chartPlot.coords.length >= 2 ? (
                    <>
                      <path d={chartPlot.posPaths.area} fill={`url(#${gradPrefix}PosArea)`} />
                      <path
                        d={chartPlot.posPaths.line}
                        fill="none"
                        stroke="#22c55e"
                        strokeWidth={2.5}
                        strokeLinecap="round"
                      />
                    </>
                  ) : null}

                  {seriesFocus !== 'PROCUREMENT' && chartPlot.coords.length === 1 ? (
                    <rect
                      x={chartPlot.coords[0].cx + 20}
                      y={chartPlot.coords[0].yPos}
                      width={26}
                      height={Math.max(3, chartPlot.bottom - chartPlot.coords[0].yPos)}
                      rx={3}
                      fill="#22c55e"
                    />
                  ) : null}

                  {chartPlot.coords.map((c, idx) => {
                    const isActive =
                      hoveredIdx === idx ||
                      (hoveredIdx === null && idx === chartPlot.coords.length - 1);
                    const isFiltered = chartTab === 'MONTH' && periodMode === c.key;
                    const puColor = dark ? '#2dd4bf' : '#0f766e';
                    return (
                      <g
                        key={`hit-${c.key}`}
                        onMouseEnter={() => setHoveredIdx(idx)}
                        onMouseLeave={() => setHoveredIdx(null)}
                        onClick={() => {
                          if (chartTab === 'MONTH') {
                            setPeriodMode((prev) => (prev === c.key ? 'ALL' : c.key));
                          }
                        }}
                        className={chartTab === 'MONTH' ? 'cursor-pointer' : undefined}
                      >
                        {isActive || isFiltered ? (
                          <line
                            x1={c.cx}
                            y1={chartPlot.top}
                            x2={c.cx}
                            y2={chartPlot.bottom}
                            stroke={isFiltered ? puColor : '#64748b'}
                            strokeWidth={1}
                            strokeDasharray="3 3"
                          />
                        ) : null}

                        {seriesFocus !== 'POS' && chartPlot.coords.length >= 2 ? (
                          <circle
                            cx={c.cx}
                            cy={c.yPu}
                            r={isActive ? 5 : 3}
                            fill={isActive ? puColor : dark ? '#0f172a' : '#ffffff'}
                            stroke={puColor}
                            strokeWidth={2}
                          />
                        ) : null}

                        {seriesFocus !== 'PROCUREMENT' && chartPlot.coords.length >= 2 ? (
                          <circle
                            cx={c.cx}
                            cy={c.yPos}
                            r={isActive ? 5 : 3}
                            fill={isActive ? '#22c55e' : dark ? '#0f172a' : '#ffffff'}
                            stroke="#22c55e"
                            strokeWidth={2}
                          />
                        ) : null}

                        <text
                          x={c.cx}
                          y={chartPlot.bottom + 20}
                          textAnchor="middle"
                          className={`text-[10px] ${
                            isActive || isFiltered
                              ? dark
                                ? 'fill-teal-300 font-semibold'
                                : 'fill-teal-800 font-semibold'
                              : 'fill-slate-400'
                          }`}
                          style={{ fontFamily: 'var(--font-mono)' }}
                        >
                          {c.shortLabel}
                        </text>

                        <rect
                          x={c.cx - c.slotW / 2}
                          y={chartPlot.top}
                          width={c.slotW}
                          height={chartPlot.height + 24}
                          fill="transparent"
                        />
                      </g>
                    );
                  })}
                </svg>
              </div>
            ) : (
              <div className="py-16 text-center text-sm text-slate-400">
                No activity recorded in {activeRange.label}.
              </div>
            )}
          </div>

          {/* 28-Day Store Activity Pulse */}
          <div className={`lg:col-span-4 ${cardCls} p-5 flex flex-col justify-between`}>
            <div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Activity className={`w-4 h-4 ${dark ? 'text-teal-400' : 'text-teal-700'}`} />
                  <h2 className={`text-sm font-semibold ${titleCls}`}>28-Day Store Activity Pulse</h2>
                </div>
                <span className={`text-[11px] num ${mutedCls}`}>4 Weeks</span>
              </div>
              <p className={`text-xs mt-0.5 ${mutedCls}`}>
                Hover any day cell to inspect procurement, dispatch &amp; POS volume.
              </p>

              <div className="mt-4 grid grid-cols-7 gap-1.5">
                {metrics.pulse28Days.map((day) => {
                  const ratio = day.flow > 0 ? day.flow / maxPulseFlow : 0;
                  const bg = dark
                    ? ratio === 0
                      ? 'bg-slate-800/70 text-slate-500 border-slate-800'
                      : ratio < 0.25
                      ? 'bg-teal-950 text-teal-300 border-teal-800'
                      : ratio < 0.55
                      ? 'bg-teal-800 text-white border-teal-700'
                      : ratio < 0.8
                      ? 'bg-teal-600 text-white border-teal-500'
                      : 'bg-emerald-400 text-slate-950 border-emerald-300'
                    : ratio === 0
                    ? 'bg-slate-100 text-slate-400 border-slate-200'
                    : ratio < 0.25
                    ? 'bg-teal-100 text-teal-900 border-teal-200'
                    : ratio < 0.55
                    ? 'bg-teal-300 text-teal-950 border-teal-400'
                    : ratio < 0.8
                    ? 'bg-teal-600 text-white border-teal-700'
                    : 'bg-slate-900 text-teal-300 border-slate-900';
                  const isSelected = selectedPulseDay?.dt === day.dt;
                  return (
                    <button
                      key={day.dt}
                      type="button"
                      onMouseEnter={() => setHoveredPulseDay(day.dt)}
                      onClick={() => setHoveredPulseDay(day.dt)}
                      className={`h-9 rounded-md border text-[11px] font-semibold num flex items-center justify-center transition-transform cursor-pointer ${bg} ${
                        isSelected
                          ? dark
                            ? 'ring-2 ring-teal-400 scale-105'
                            : 'ring-2 ring-teal-700 ring-offset-1 scale-105'
                          : ''
                      }`}
                      title={`${day.dt}: ${formatINR(day.flow)}`}
                    >
                      {day.dt.slice(8)}
                    </button>
                  );
                })}
              </div>

              <div className={`mt-3 flex items-center justify-between text-[10px] ${mutedCls}`}>
                <span>Idle</span>
                <div className="flex items-center gap-1">
                  <span
                    className={`w-3 h-3 rounded-xs border ${
                      dark ? 'bg-slate-800 border-slate-700' : 'bg-slate-100 border-slate-200'
                    }`}
                  />
                  <span className="w-3 h-3 rounded-xs bg-teal-200" />
                  <span className="w-3 h-3 rounded-xs bg-teal-400" />
                  <span className="w-3 h-3 rounded-xs bg-teal-600" />
                  <span className={`w-3 h-3 rounded-xs ${dark ? 'bg-emerald-400' : 'bg-slate-900'}`} />
                </div>
                <span>Peak Day</span>
              </div>
            </div>

            {selectedPulseDay ? (
              <div className={`mt-4 pt-3 border-t ${borderTopCls} space-y-1.5 text-xs`}>
                <div className="flex items-center justify-between">
                  <span className={`font-bold num ${titleCls}`}>{selectedPulseDay.dt}</span>
                  <span className={`num font-semibold ${dark ? 'text-teal-300' : 'text-teal-800'}`}>
                    Total {formatINR(selectedPulseDay.flow)}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-2 pt-1 text-[11px] num">
                  <div
                    className={`${
                      dark ? 'bg-slate-950 border-slate-800' : 'bg-slate-50 border-slate-200'
                    } border rounded px-2 py-1.5`}
                  >
                    <div className={mutedCls}>Purchase</div>
                    <div className={`font-semibold mt-0.5 ${titleCls}`}>
                      {formatShortINR(selectedPulseDay.pu)}
                    </div>
                  </div>
                  <div
                    className={`${
                      dark ? 'bg-slate-950 border-slate-800' : 'bg-slate-50 border-slate-200'
                    } border rounded px-2 py-1.5`}
                  >
                    <div className={mutedCls}>Dispatch</div>
                    <div className={`font-semibold mt-0.5 ${dark ? 'text-sky-300' : 'text-sky-700'}`}>
                      {formatShortINR(selectedPulseDay.out)}
                    </div>
                  </div>
                  <div
                    className={`${
                      dark ? 'bg-slate-950 border-slate-800' : 'bg-slate-50 border-slate-200'
                    } border rounded px-2 py-1.5`}
                  >
                    <div className={mutedCls}>POS Sales</div>
                    <div
                      className={`font-semibold mt-0.5 ${
                        dark ? 'text-emerald-300' : 'text-emerald-700'
                      }`}
                    >
                      {formatShortINR(selectedPulseDay.pos)}
                    </div>
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* SLIDE 03: OPERATIONAL INTELLIGENCE TRIO */}
      {showSlide('OPS') ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className={`lg:col-span-4 ${cardCls} p-5 flex flex-col justify-between`}>
            <div>
              <div className="flex items-center justify-between gap-2 mb-3">
                <div className="flex items-center gap-2">
                  <Layers className={`w-4 h-4 ${dark ? 'text-teal-400' : 'text-teal-700'}`} />
                  <h3 className={`text-sm font-semibold ${titleCls}`}>
                    Top High-Value Stock Items
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setPresentationMode(false);
                    onNavigate('current_stock');
                  }}
                  className={`text-xs ${accentLinkCls}`}
                >
                  All Items →
                </button>
              </div>
              {metrics.topStockItems.length > 0 ? (
                <div className={`divide-y ${dividerCls}`}>
                  {metrics.topStockItems.map((it) => {
                    const maxVal = metrics.topStockItems[0]?.value || 1;
                    const pct = (it.value / maxVal) * 100;
                    return (
                      <div key={it.name} className="py-2.5 space-y-1.5">
                        <div className="flex items-baseline justify-between gap-2 text-xs">
                          <span className={`font-medium truncate ${dark ? 'text-slate-200' : 'text-slate-800'}`}>
                            {it.name}
                          </span>
                          <span className={`num font-semibold shrink-0 ${titleCls}`}>
                            {formatINR(it.value)}
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <div
                            className={`flex-1 h-1.5 rounded-xs overflow-hidden ${
                              dark ? 'bg-slate-800' : 'bg-slate-100'
                            }`}
                          >
                            <div
                              className="h-full bg-teal-600"
                              style={{ width: `${Math.min(100, pct)}%` }}
                            />
                          </div>
                          <span className={`text-[11px] num shrink-0 ${mutedCls}`}>
                            {formatQty(it.closing)} {it.uom}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="py-10 text-center text-xs text-slate-400">
                  No valued stock batches in store yet.
                </div>
              )}
            </div>
            <div className={`pt-3 mt-2 border-t ${borderTopCls} text-[11px] ${mutedCls}`}>
              Ranked by live FIFO closing batch value
            </div>
          </div>

          <div className={`lg:col-span-4 ${cardCls} p-5 flex flex-col justify-between`}>
            <div>
              <div className="flex items-center justify-between gap-2 mb-3">
                <div className="flex items-center gap-2">
                  <Flame className={`w-4 h-4 ${dark ? 'text-sky-400' : 'text-sky-700'}`} />
                  <h3 className={`text-sm font-semibold ${titleCls}`}>Kitchen Consumption</h3>
                </div>
                <div className={`${segWrapCls} no-print`}>
                  <button
                    type="button"
                    onClick={() => setConsumptionTab('ITEMS')}
                    className={segBtnCls(consumptionTab === 'ITEMS')}
                  >
                    Top Items
                  </button>
                  <button
                    type="button"
                    onClick={() => setConsumptionTab('DEPTS')}
                    className={segBtnCls(consumptionTab === 'DEPTS')}
                  >
                    Departments
                  </button>
                </div>
              </div>

              {consumptionTab === 'ITEMS' ? (
                metrics.topIssuedItems.length > 0 ? (
                  <div className={`divide-y ${dividerCls}`}>
                    {metrics.topIssuedItems.map((it) => {
                      const maxC = metrics.topIssuedItems[0]?.cost || 1;
                      return (
                        <div key={it.name} className="py-2.5 space-y-1.5">
                          <div className="flex items-baseline justify-between gap-2 text-xs">
                            <span
                              className={`font-medium truncate ${
                                dark ? 'text-slate-200' : 'text-slate-800'
                              }`}
                            >
                              {it.name}
                            </span>
                            <span className={`num font-semibold shrink-0 ${titleCls}`}>
                              {formatINR(it.cost)}
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            <div
                              className={`flex-1 h-1.5 rounded-xs overflow-hidden ${
                                dark ? 'bg-slate-800' : 'bg-slate-100'
                              }`}
                            >
                              <div
                                className="h-full bg-sky-500"
                                style={{ width: `${Math.min(100, (it.cost / maxC) * 100)}%` }}
                              />
                            </div>
                            <span className={`text-[11px] num shrink-0 ${mutedCls}`}>
                              {formatQty(it.qtyBase)} {it.uom}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="py-10 text-center text-xs text-slate-400">
                    No kitchen dispatches recorded in {activeRange.label}.
                  </div>
                )
              ) : metrics.departmentBreakdown.length > 0 ? (
                <div className={`divide-y ${dividerCls}`}>
                  {metrics.departmentBreakdown.slice(0, 6).map((d) => {
                    const pct =
                      metrics.stockOutTotal > 0 ? (d.amount / metrics.stockOutTotal) * 100 : 0;
                    return (
                      <div key={d.name} className="py-2.5 space-y-1.5">
                        <div className="flex items-baseline justify-between gap-2 text-xs">
                          <span
                            className={`font-medium truncate ${
                              dark ? 'text-slate-200' : 'text-slate-800'
                            }`}
                          >
                            {d.name}
                          </span>
                          <span className={`num font-semibold shrink-0 ${titleCls}`}>
                            {formatINR(d.amount)}
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <div
                            className={`flex-1 h-1.5 rounded-xs overflow-hidden ${
                              dark ? 'bg-slate-800' : 'bg-slate-100'
                            }`}
                          >
                            <div
                              className="h-full bg-sky-500"
                              style={{ width: `${Math.min(100, pct)}%` }}
                            />
                          </div>
                          <span className={`text-[11px] num shrink-0 ${mutedCls}`}>
                            {pct.toFixed(0)}%
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="py-10 text-center text-xs text-slate-400">
                  No department dispatch activity in {activeRange.label}.
                </div>
              )}
            </div>
            <div className={`pt-3 mt-2 border-t ${borderTopCls} flex items-center justify-between text-[11px] ${mutedCls}`}>
              <span>FIFO issue cost breakdown</span>
              <button
                type="button"
                onClick={() => {
                  setPresentationMode(false);
                  onNavigate('stock_out');
                }}
                className={accentLinkCls}
              >
                Dispatch Log →
              </button>
            </div>
          </div>

          <div className={`lg:col-span-4 ${cardCls} p-5 flex flex-col justify-between`}>
            <div>
              <div className="flex items-center justify-between gap-2 mb-3">
                <h3 className={`text-sm font-semibold ${titleCls}`}>Vendor &amp; Cash Mix</h3>
                <div className={`${segWrapCls} no-print`}>
                  <button
                    type="button"
                    onClick={() => setVendorTab('PAYABLE')}
                    className={segBtnCls(vendorTab === 'PAYABLE')}
                  >
                    Payables
                  </button>
                  <button
                    type="button"
                    onClick={() => setVendorTab('SPEND')}
                    className={segBtnCls(vendorTab === 'SPEND')}
                  >
                    Top Spend
                  </button>
                  <button
                    type="button"
                    onClick={() => setVendorTab('POS_MIX')}
                    className={segBtnCls(vendorTab === 'POS_MIX')}
                  >
                    POS Mix
                  </button>
                </div>
              </div>

              {vendorTab === 'PAYABLE' ? (
                metrics.vendorPayablesList.length > 0 ? (
                  <div className={`divide-y ${dividerCls}`}>
                    {metrics.vendorPayablesList.slice(0, 6).map((v) => {
                      const maxB = metrics.vendorPayablesList[0]?.balance || 1;
                      return (
                        <div key={v.name} className="py-2.5 space-y-1.5">
                          <div className="flex justify-between text-xs gap-2">
                            <span
                              className={`font-medium truncate ${
                                dark ? 'text-slate-200' : 'text-slate-800'
                              }`}
                            >
                              {v.name}
                            </span>
                            <span
                              className={`num font-semibold shrink-0 ${
                                dark ? 'text-amber-300' : 'text-amber-700'
                              }`}
                            >
                              {formatINR(v.balance)}
                            </span>
                          </div>
                          <div
                            className={`h-1.5 w-full rounded-xs overflow-hidden ${
                              dark ? 'bg-slate-800' : 'bg-slate-100'
                            }`}
                          >
                            <div
                              className="h-full bg-amber-500"
                              style={{ width: `${Math.min(100, (v.balance / maxB) * 100)}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="py-10 text-center text-xs text-emerald-500">
                    {periodMode === 'ALL'
                      ? 'All vendor accounts settled — zero pending dues.'
                      : `No pending vendor dues in ${activeRange.label}.`}
                  </div>
                )
              ) : null}

              {vendorTab === 'SPEND' ? (
                metrics.vendorSpendList.length > 0 ? (
                  <div className={`divide-y ${dividerCls}`}>
                    {metrics.vendorSpendList.slice(0, 6).map((v) => {
                      const maxS = metrics.vendorSpendList[0]?.amount || 1;
                      return (
                        <div key={v.name} className="py-2.5 space-y-1.5">
                          <div className="flex justify-between text-xs gap-2">
                            <span
                              className={`font-medium truncate ${
                                dark ? 'text-slate-200' : 'text-slate-800'
                              }`}
                            >
                              {v.name}
                            </span>
                            <span
                              className={`num font-semibold shrink-0 ${
                                dark ? 'text-teal-300' : 'text-teal-800'
                              }`}
                            >
                              {formatINR(v.amount)}
                            </span>
                          </div>
                          <div
                            className={`h-1.5 w-full rounded-xs overflow-hidden ${
                              dark ? 'bg-slate-800' : 'bg-slate-100'
                            }`}
                          >
                            <div
                              className="h-full bg-teal-600"
                              style={{ width: `${Math.min(100, (v.amount / maxS) * 100)}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="py-10 text-center text-xs text-slate-400">
                    No vendor purchases in {activeRange.label}.
                  </div>
                )
              ) : null}

              {vendorTab === 'POS_MIX' ? (
                metrics.posSalesTotal > 0 ? (
                  <div className="space-y-3">
                    <div
                      className={`h-2.5 w-full rounded-sm overflow-hidden flex ${
                        dark ? 'bg-slate-800' : 'bg-slate-100'
                      }`}
                    >
                      <div
                        className="bg-emerald-500"
                        style={{ width: `${(metrics.posCashTotal / metrics.posSalesTotal) * 100}%` }}
                      />
                      <div
                        className="bg-teal-500"
                        style={{ width: `${(metrics.posUpiTotal / metrics.posSalesTotal) * 100}%` }}
                      />
                      <div
                        className="bg-sky-500"
                        style={{ width: `${(metrics.posCardTotal / metrics.posSalesTotal) * 100}%` }}
                      />
                      <div
                        className="bg-amber-500"
                        style={{ width: `${(metrics.posDueTotal / metrics.posSalesTotal) * 100}%` }}
                      />
                    </div>
                    <div className={`divide-y ${dividerCls} text-xs`}>
                      {[
                        { label: 'Cash Counter', val: metrics.posCashTotal, color: '#10b981' },
                        { label: 'UPI / QR Instant', val: metrics.posUpiTotal, color: '#14b8a6' },
                        { label: 'Credit / Debit Card', val: metrics.posCardTotal, color: '#0ea5e9' },
                        { label: 'Customer Due / Credit', val: metrics.posDueTotal, color: '#f59e0b' },
                      ].map((row) => (
                        <div key={row.label} className="py-2 flex items-center justify-between">
                          <span
                            className={`inline-flex items-center gap-2 font-medium ${
                              dark ? 'text-slate-200' : 'text-slate-700'
                            }`}
                          >
                            <span
                              className="w-2.5 h-2.5 rounded-xs inline-block"
                              style={{ backgroundColor: row.color }}
                            />
                            {row.label}
                          </span>
                          <span className={`num font-semibold ${titleCls}`}>
                            {formatINR(row.val)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="py-10 text-center text-xs text-slate-400">
                    No paid POS bills settled in {activeRange.label}.
                  </div>
                )
              ) : null}
            </div>

            <div className={`pt-3 mt-2 border-t ${borderTopCls} flex items-center justify-between text-[11px] ${mutedCls}`}>
              <span>
                Total due ({periodMode === 'ALL' ? 'Overall' : activeRange.label}):{' '}
                {formatINR(metrics.totalOutstanding)}
              </span>
              <button
                type="button"
                onClick={() => {
                  setPresentationMode(false);
                  onNavigate('vendor_payments');
                }}
                className={accentLinkCls}
              >
                Vendor Ledger →
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* SLIDE 04: FINANCIAL LEDGER + LIVE STORE ACTIVITY / ALERTS / LAUNCHPAD */}
      {showSlide('LEDGER') ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className={`lg:col-span-8 ${cardCls} overflow-hidden`}>
            <div
              className={`px-4 py-3 border-b ${borderTopCls} flex flex-wrap items-center justify-between gap-2`}
            >
              <div className="flex items-center gap-2 text-sm font-semibold">
                <Calendar className={`w-4 h-4 ${dark ? 'text-teal-400' : 'text-teal-700'}`} />
                <div className={segWrapCls}>
                  <button
                    type="button"
                    onClick={() => setSummaryTab('MONTH')}
                    className={segBtnCls(summaryTab === 'MONTH')}
                  >
                    Month-Wise Ledger
                  </button>
                  <button
                    type="button"
                    onClick={() => setSummaryTab('DAY')}
                    className={segBtnCls(summaryTab === 'DAY')}
                  >
                    Day-Wise Ledger
                  </button>
                </div>
              </div>
              <div className="flex items-center gap-4 text-xs no-print">
                <button
                  type="button"
                  onClick={() => {
                    setPresentationMode(false);
                    onNavigate('financials');
                  }}
                  className={accentLinkCls}
                >
                  P&amp;L &amp; Balance Sheet →
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPresentationMode(false);
                    onNavigate('reports');
                  }}
                  className={accentLinkCls}
                >
                  Full Reports →
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              {summaryTab === 'MONTH' ? (
                <table className="w-full text-xs text-left">
                  <thead
                    className={
                      dark
                        ? 'bg-slate-950/70 border-b border-slate-800 text-slate-400'
                        : 'bg-slate-50 border-b border-slate-200 text-slate-600'
                    }
                  >
                    <tr>
                      <th className="px-3.5 py-2.5 font-semibold">Month</th>
                      <th className="px-3.5 py-2.5 font-semibold text-right">Purchases (Excl.)</th>
                      <th className="px-3.5 py-2.5 font-semibold text-right">GST Input</th>
                      <th className="px-3.5 py-2.5 font-semibold text-right">Cash</th>
                      <th className="px-3.5 py-2.5 font-semibold text-right">Credit</th>
                      <th className="px-3.5 py-2.5 font-semibold text-right">Stock Out</th>
                      <th className="px-3.5 py-2.5 font-semibold text-right">POS Sales</th>
                    </tr>
                  </thead>
                  <tbody className={`divide-y ${dividerCls}`}>
                    {metrics.monthRows.length > 0 ? (
                      <tr
                        className={
                          dark
                            ? 'bg-teal-950/60 font-semibold text-white'
                            : 'bg-teal-50/70 font-semibold text-slate-900'
                        }
                      >
                        <td className="px-3.5 py-2.5">GRAND TOTAL</td>
                        <td className="px-3.5 py-2.5 text-right num">
                          {formatINR(metrics.monthGrand.pu)}
                        </td>
                        <td className="px-3.5 py-2.5 text-right num">
                          {formatINR(metrics.monthGrand.gst)}
                        </td>
                        <td className="px-3.5 py-2.5 text-right num">
                          {formatINR(metrics.monthGrand.cash)}
                        </td>
                        <td className="px-3.5 py-2.5 text-right num">
                          {formatINR(metrics.monthGrand.credit)}
                        </td>
                        <td className="px-3.5 py-2.5 text-right num">
                          {formatINR(metrics.monthGrand.stockOut)}
                        </td>
                        <td
                          className={`px-3.5 py-2.5 text-right num ${
                            dark ? 'text-emerald-300' : 'text-emerald-800'
                          }`}
                        >
                          {formatINR(metrics.monthGrand.posSales)}
                        </td>
                      </tr>
                    ) : null}
                    {metrics.monthRows.map(([m, row]) => {
                      const isSelected = periodMode === m;
                      const barPct = Math.min(100, (row.pu / maxMonthPu) * 100);
                      return (
                        <tr
                          key={m}
                          onClick={() => setPeriodMode((prev) => (prev === m ? 'ALL' : m))}
                          className={`cursor-pointer transition-colors ${
                            isSelected
                              ? dark
                                ? 'bg-teal-950/40'
                                : 'bg-teal-50/50'
                              : dark
                              ? 'hover:bg-slate-800/60'
                              : 'hover:bg-slate-50/70'
                          }`}
                        >
                          <td className="px-3.5 py-2.5">
                            <div
                              className={`num font-semibold ${
                                dark ? 'text-teal-300' : 'text-teal-800'
                              }`}
                            >
                              {m}
                            </div>
                            <div
                              className={`mt-1 h-1 w-16 rounded-xs overflow-hidden ${
                                dark ? 'bg-slate-800' : 'bg-slate-100'
                              }`}
                            >
                              <div className="h-full bg-teal-500" style={{ width: `${barPct}%` }} />
                            </div>
                          </td>
                          <td className={`px-3.5 py-2.5 text-right num ${titleCls}`}>
                            {formatINR(row.pu)}
                          </td>
                          <td className={`px-3.5 py-2.5 text-right num ${mutedCls}`}>
                            {formatINR(row.gst)}
                          </td>
                          <td className={`px-3.5 py-2.5 text-right num ${mutedCls}`}>
                            {formatINR(row.cash)}
                          </td>
                          <td className={`px-3.5 py-2.5 text-right num ${mutedCls}`}>
                            {formatINR(row.credit)}
                          </td>
                          <td className={`px-3.5 py-2.5 text-right num ${mutedCls}`}>
                            {formatINR(row.stockOut)}
                          </td>
                          <td
                            className={`px-3.5 py-2.5 text-right num font-semibold ${
                              dark ? 'text-emerald-300' : 'text-emerald-700'
                            }`}
                          >
                            {formatINR(row.posSales)}
                          </td>
                        </tr>
                      );
                    })}
                    {!metrics.monthRows.length ? (
                      <tr>
                        <td colSpan={7} className="px-4 py-10 text-center text-slate-400">
                          No transactions recorded yet.
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              ) : (
                <table className="w-full text-xs text-left">
                  <thead
                    className={
                      dark
                        ? 'bg-slate-950/70 border-b border-slate-800 text-slate-400'
                        : 'bg-slate-50 border-b border-slate-200 text-slate-600'
                    }
                  >
                    <tr>
                      <th className="px-3.5 py-2.5 font-semibold">Date</th>
                      <th className="px-3.5 py-2.5 font-semibold text-right">Purchases</th>
                      <th className="px-3.5 py-2.5 font-semibold text-right">Incl. GST</th>
                      <th className="px-3.5 py-2.5 font-semibold text-right">Stock Out</th>
                      <th className="px-3.5 py-2.5 font-semibold text-right">POS Sales</th>
                      <th className="px-3.5 py-2.5 font-semibold text-right">Wastage</th>
                    </tr>
                  </thead>
                  <tbody className={`divide-y ${dividerCls}`}>
                    {metrics.dailyRows.map(([dt, row]) => (
                      <tr
                        key={dt}
                        className={dark ? 'hover:bg-slate-800/60' : 'hover:bg-slate-50/70'}
                      >
                        <td className={`px-3.5 py-2.5 num font-medium ${titleCls}`}>{dt}</td>
                        <td className={`px-3.5 py-2.5 text-right num ${titleCls}`}>
                          {formatINR(row.purchase)}
                        </td>
                        <td className={`px-3.5 py-2.5 text-right num ${mutedCls}`}>
                          {formatINR(row.purchaseInclGst)}
                        </td>
                        <td className={`px-3.5 py-2.5 text-right num ${mutedCls}`}>
                          {formatINR(row.stockOut)}
                        </td>
                        <td
                          className={`px-3.5 py-2.5 text-right num font-semibold ${
                            dark ? 'text-emerald-300' : 'text-emerald-700'
                          }`}
                        >
                          {formatINR(row.posSales)}
                        </td>
                        <td
                          className={`px-3.5 py-2.5 text-right num ${
                            dark ? 'text-rose-300' : 'text-red-700'
                          }`}
                        >
                          {formatINR(row.wastage)}
                        </td>
                      </tr>
                    ))}
                    {!metrics.dailyRows.length ? (
                      <tr>
                        <td colSpan={6} className="px-4 py-10 text-center text-slate-400">
                          No transactions in {activeRange.label}.
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              )}
            </div>
          </div>

          {/* Right 4 Cols: Live Store Feed / Inventory Alerts / Top Menu + Quick Launchpad */}
          <div className="lg:col-span-4 space-y-5">
            <div className={`${cardCls} p-4`}>
              <div className="flex items-center justify-between gap-2 mb-3">
                <div className={segWrapCls}>
                  <button
                    type="button"
                    onClick={() => setRightBottomTab('FEED')}
                    className={segBtnCls(rightBottomTab === 'FEED')}
                  >
                    Live Feed
                  </button>
                  <button
                    type="button"
                    onClick={() => setRightBottomTab('ALERTS')}
                    className={segBtnCls(rightBottomTab === 'ALERTS')}
                  >
                    Alerts ({metrics.lowStockCount + metrics.expiringSoon.length + metrics.nonMovingItems.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setRightBottomTab('MENU')}
                    className={segBtnCls(rightBottomTab === 'MENU')}
                  >
                    Top Dishes
                  </button>
                </div>
                <Clock className={`w-4 h-4 shrink-0 ${mutedCls}`} />
              </div>

              {rightBottomTab === 'FEED' ? (
                metrics.recentActivity.length > 0 ? (
                  <div className={`divide-y ${dividerCls}`}>
                    {metrics.recentActivity.map((act) => (
                      <div key={act.id} className="py-2 flex items-start justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <div className={`font-medium truncate ${titleCls}`}>
                            <span
                              className={`mr-1.5 font-mono text-[10px] font-bold ${
                                act.kind === 'POS'
                                  ? dark
                                    ? 'text-emerald-300'
                                    : 'text-emerald-700'
                                  : act.kind === 'ISSUE'
                                  ? dark
                                    ? 'text-sky-300'
                                    : 'text-sky-700'
                                  : act.kind === 'PAY'
                                  ? dark
                                    ? 'text-amber-300'
                                    : 'text-amber-700'
                                  : dark
                                  ? 'text-teal-300'
                                  : 'text-teal-700'
                              }`}
                            >
                              {act.kind}
                            </span>
                            {act.title}
                          </div>
                          <div className={`text-[11px] truncate ${mutedCls}`}>
                            {act.dt} · {act.subtitle}
                          </div>
                        </div>
                        <span className={`num font-semibold shrink-0 ${titleCls}`}>
                          {formatINR(act.amount)}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="py-8 text-center text-xs text-slate-400">
                    No activity recorded in {activeRange.label}.
                  </div>
                )
              ) : null}

              {rightBottomTab === 'ALERTS' ? (
                <div>
                  <div
                    className={`grid grid-cols-4 divide-x ${dividerCls} border ${borderTopCls} rounded-lg text-center py-2.5`}
                  >
                    <div>
                      <div className={`text-[10px] ${mutedCls}`}>Low Stock</div>
                      <div
                        className={`text-base font-bold num mt-0.5 ${
                          metrics.lowStockCount > 0 ? 'text-amber-500' : 'text-emerald-500'
                        }`}
                      >
                        {metrics.lowStockCount}
                      </div>
                    </div>
                    <div>
                      <div className={`text-[10px] ${mutedCls}`}>Non-Moving</div>
                      <div
                        className={`text-base font-bold num mt-0.5 ${
                          metrics.nonMovingItems.length > 0 ? 'text-amber-500' : 'text-emerald-500'
                        }`}
                      >
                        {metrics.nonMovingItems.length}
                      </div>
                    </div>
                    <div>
                      <div className={`text-[10px] ${mutedCls}`}>No Rate</div>
                      <div
                        className={`text-base font-bold num mt-0.5 ${
                          metrics.missingRateCount > 0 ? 'text-rose-500' : 'text-emerald-500'
                        }`}
                      >
                        {metrics.missingRateCount}
                      </div>
                    </div>
                    <div>
                      <div className={`text-[10px] ${mutedCls}`}>Expiring</div>
                      <div
                        className={`text-base font-bold num mt-0.5 ${
                          metrics.expiringSoon.length > 0 ? 'text-rose-500' : 'text-emerald-500'
                        }`}
                      >
                        {metrics.expiringSoon.length}
                      </div>
                    </div>
                  </div>
                  {metrics.nonMovingItems.length > 0 ? (
                    <div className={`mt-3 pt-2.5 border-t ${borderTopCls} space-y-2 text-xs`}>
                      <div className="flex items-center justify-between gap-2">
                        <span className={`font-semibold flex items-center gap-1.5 ${titleCls}`}>
                          <Clock className="w-3.5 h-3.5 text-amber-500" />
                          Non-Moving ≥{metrics.nonMovingThreshold}d ({metrics.nonMovingItems.length})
                        </span>
                        <button
                          type="button"
                          onClick={() => onNavigate('current_stock')}
                          className={accentLinkCls}
                        >
                          View All
                        </button>
                      </div>
                      {metrics.nonMovingItems.slice(0, 4).map((nm) => (
                        <div key={nm.item.id} className="flex justify-between gap-2 text-amber-700">
                          <span className="truncate">{nm.item.name}</span>
                          <span className="num shrink-0">
                            {nm.daysIdle}d · {formatQty(nm.closingQty)} {nm.uom}
                          </span>
                        </div>
                      ))}
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        <a
                          href={buildWhatsappHref(
                            data.workspace.execChefWhatsapp,
                            buildNonMovingWhatsappText(
                              data.workspace.restaurantName,
                              metrics.nonMovingThreshold,
                              metrics.nonMovingItems,
                              'Executive Chef'
                            )
                          )}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-semibold bg-emerald-700 text-white hover:bg-emerald-800"
                        >
                          <MessageCircle className="w-3 h-3" />
                          WA Exec Chef
                        </a>
                        <a
                          href={buildWhatsappHref(
                            data.workspace.storeManagerWhatsapp,
                            buildNonMovingWhatsappText(
                              data.workspace.restaurantName,
                              metrics.nonMovingThreshold,
                              metrics.nonMovingItems,
                              'Store Manager'
                            )
                          )}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-semibold bg-teal-700 text-white hover:bg-teal-800"
                        >
                          <MessageCircle className="w-3 h-3" />
                          WA Store Mgr
                        </a>
                      </div>
                    </div>
                  ) : null}
                  {metrics.expiringSoon.length > 0 ? (
                    <div className={`mt-3 pt-2.5 border-t ${borderTopCls} space-y-1.5 text-xs`}>
                      <div className={`font-semibold flex items-center gap-1.5 ${titleCls}`}>
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-500" />
                        Expiring Within 30 Days
                      </div>
                      {metrics.expiringSoon.slice(0, 5).map((ex, i) => (
                        <div key={i} className="flex justify-between text-rose-500">
                          <span className="truncate pr-2">{ex.item}</span>
                          <span className="num shrink-0">
                            {ex.expiry} ({formatQty(ex.qty)} {ex.uom})
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="text-xs text-emerald-500 mt-3 flex items-center gap-1.5">
                      <PackageCheck className="w-4 h-4" />
                      All active stock batches have &gt;30 days shelf life.
                    </div>
                  )}
                </div>
              ) : null}

              {rightBottomTab === 'MENU' ? (
                metrics.topMenuDishes.length > 0 ? (
                  <div className={`divide-y ${dividerCls}`}>
                    {metrics.topMenuDishes.map((dish) => (
                      <div key={dish.name} className="py-2 flex items-center justify-between text-xs gap-2">
                        <div className="min-w-0">
                          <div className={`font-medium truncate ${titleCls}`}>{dish.name}</div>
                          <div className={`text-[11px] num ${mutedCls}`}>
                            {formatQty(dish.qty)} portions sold
                          </div>
                        </div>
                        <span className={`num font-semibold shrink-0 ${dark ? 'text-emerald-300' : 'text-emerald-700'}`}>
                          {formatINR(dish.revenue)}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="py-8 text-center text-xs text-slate-400">
                    Settle bills in POS Customer Billing to rank top selling dishes.
                  </div>
                )
              ) : null}
            </div>

            <div className={`${cardCls} p-4 no-print`}>
              <h3 className={`text-sm font-semibold mb-3 ${titleCls}`}>Quick Launchpad</h3>
              <div className="grid grid-cols-2 gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setPresentationMode(false);
                    onNavigate('pos_billing');
                  }}
                  className={`p-2.5 text-left border rounded-lg font-semibold flex items-center gap-2 cursor-pointer ${
                    dark
                      ? 'border-teal-700 bg-teal-950/60 text-teal-200 hover:border-teal-500'
                      : 'border-teal-300 bg-teal-50/40 text-teal-900 hover:border-teal-600'
                  }`}
                >
                  <CreditCard className="w-3.5 h-3.5 text-teal-500 shrink-0" />
                  <span>POS Billing</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPresentationMode(false);
                    onNavigate('purchase_entry');
                  }}
                  className={`p-2.5 text-left border rounded-lg font-medium flex items-center gap-2 cursor-pointer ${
                    dark
                      ? 'border-slate-700 text-slate-200 hover:border-teal-500 hover:bg-slate-800'
                      : 'border-slate-200 text-slate-800 hover:border-teal-600 hover:bg-teal-50/30'
                  }`}
                >
                  <ShoppingBag className={`w-3.5 h-3.5 shrink-0 ${mutedCls}`} />
                  <span>Purchase GRN</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPresentationMode(false);
                    onNavigate('stock_out');
                  }}
                  className={`p-2.5 text-left border rounded-lg font-medium flex items-center gap-2 cursor-pointer ${
                    dark
                      ? 'border-slate-700 text-slate-200 hover:border-teal-500 hover:bg-slate-800'
                      : 'border-slate-200 text-slate-800 hover:border-teal-600 hover:bg-teal-50/30'
                  }`}
                >
                  <Truck className={`w-3.5 h-3.5 shrink-0 ${mutedCls}`} />
                  <span>Stock Out</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPresentationMode(false);
                    onNavigate('financials');
                  }}
                  className={`p-2.5 text-left border rounded-lg font-medium flex items-center gap-2 cursor-pointer ${
                    dark
                      ? 'border-slate-700 text-slate-200 hover:border-teal-500 hover:bg-slate-800'
                      : 'border-slate-200 text-slate-800 hover:border-teal-600 hover:bg-teal-50/30'
                  }`}
                >
                  <Scale className={`w-3.5 h-3.5 shrink-0 ${mutedCls}`} />
                  <span>P&amp;L / Balance</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPresentationMode(false);
                    onNavigate('masters_items');
                  }}
                  className={`p-2.5 text-left border rounded-lg font-medium flex items-center gap-2 cursor-pointer ${
                    dark
                      ? 'border-slate-700 text-slate-200 hover:border-teal-500 hover:bg-slate-800'
                      : 'border-slate-200 text-slate-800 hover:border-teal-600 hover:bg-teal-50/30'
                  }`}
                >
                  <Database className={`w-3.5 h-3.5 shrink-0 ${mutedCls}`} />
                  <span>Items ({data.items.length})</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPresentationMode(false);
                    onNavigate('masters_recipes');
                  }}
                  className={`p-2.5 text-left border rounded-lg font-medium flex items-center gap-2 cursor-pointer ${
                    dark
                      ? 'border-slate-700 text-slate-200 hover:border-teal-500 hover:bg-slate-800'
                      : 'border-slate-200 text-slate-800 hover:border-teal-600 hover:bg-teal-50/30'
                  }`}
                >
                  <ChefHat className={`w-3.5 h-3.5 shrink-0 ${mutedCls}`} />
                  <span>Recipes ({data.recipes.length})</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );

  if (presentationMode) {
    return (
      <div className="fixed inset-0 z-50 bg-slate-950 text-white overflow-y-auto print:static print:bg-white print:text-slate-900">
        {dashboardBody}
      </div>
    );
  }

  return dashboardBody;
}
