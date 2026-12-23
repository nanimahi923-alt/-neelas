import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  Download,
  Package,
  Search,
  Store,
  TrendingUp,
  X,
} from 'lucide-react';
import type { ItemDoc, TabKey, WorkspaceData } from '../types/inventory';
import {
  collectItemBrands,
  computeAllStockLedgersForPeriod,
  computeItemBrandBreakdown,
  formatINR,
  formatQty,
  issueBaseQty,
  lotBaseAndRate,
  normKey,
  todayStr,
} from '../utils/fifo';
import { exportRowsToExcel } from '../utils/sqliteBridge';
import { matchesMultiWordQuery, scoreItemMatch } from './SearchableItemSelect';

type MovementFilter = 'ALL' | 'OPENING' | 'PURCHASE' | 'ISSUE' | 'WASTAGE';

interface MovementEntry {
  id: string;
  kind: 'OPENING' | 'PURCHASE' | 'ISSUE' | 'WASTAGE';
  dt: string;
  ref: string;
  party: string;
  brand: string;
  rawQty: number;
  rawUom: string;
  rate: number;
  gstPct: number;
  lineValue: number;
  baseDelta: number;
  running: number;
  note: string;
  purchaseType?: string;
}

interface VendorPurchaseSummary {
  vendor: string;
  invoices: Set<string>;
  totalBaseQty: number;
  totalRawQty: number;
  sampleUom: string;
  totalValue: number;
  minRate: number;
  maxRate: number;
  lastRate: number;
  lastDate: string;
  lastRef: string;
  lastPurchaseType: string;
  brands: Set<string>;
}

export function QuickItemLookupModal({
  open,
  data,
  canOpenReports,
  onNavigate,
  onClose,
}: {
  open: boolean;
  data: WorkspaceData;
  canOpenReports: boolean;
  onNavigate: (tab: TabKey) => void;
  onClose: () => void;
}) {
  const today = todayStr();
  const [query, setQuery] = useState('');
  const [selectedName, setSelectedName] = useState('');
  const [mobileShowDetail, setMobileShowDetail] = useState(false);
  const [fromDt, setFromDt] = useState('');
  const [toDt, setToDt] = useState('');
  const [mvFilter, setMvFilter] = useState<MovementFilter>('ALL');
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 30);
    return () => clearTimeout(t);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const itemVendorLookup = useMemo(() => {
    const map = new Map<string, { lastVendor: string; lastDate: string; allNames: string[] }>();
    const nameSets = new Map<string, Set<string>>();
    const ensure = (itemName: string) => {
      const k = normKey(itemName);
      let entry = map.get(k);
      if (!entry) {
        entry = { lastVendor: '', lastDate: '', allNames: [] };
        map.set(k, entry);
      }
      let ns = nameSets.get(k);
      if (!ns) {
        ns = new Set<string>();
        nameSets.set(k, ns);
      }
      return { entry, ns };
    };

    const sortedPurchases = [...data.purchases].sort((a, b) =>
      String(a.dt || '') > String(b.dt || '') ? -1 : String(a.dt || '') < String(b.dt || '') ? 1 : 0
    );
    for (const p of sortedPurchases) {
      if (!p.item || !p.supplier) continue;
      const { entry, ns } = ensure(p.item);
      const clean = p.supplier.trim();
      if (!entry.lastVendor) {
        entry.lastVendor = clean;
        entry.lastDate = String(p.dt || '').slice(0, 10);
      }
      ns.add(clean);
    }
    for (const iv of data.itemVendors) {
      if (!iv.item || !iv.vendor) continue;
      const { entry, ns } = ensure(iv.item);
      const clean = iv.vendor.trim();
      if (!entry.lastVendor) entry.lastVendor = clean;
      ns.add(clean);
    }
    for (const vc of data.vendorContracts) {
      if (!vc.item || !vc.vendor) continue;
      const { entry, ns } = ensure(vc.item);
      const clean = vc.vendor.trim();
      if (!entry.lastVendor) entry.lastVendor = clean;
      ns.add(clean);
    }
    for (const [k, entry] of map.entries()) {
      entry.allNames = Array.from(nameSets.get(k) || []);
    }
    return map;
  }, [data.purchases, data.itemVendors, data.vendorContracts]);

  const periodSummaries = useMemo(
    () =>
      open
        ? computeAllStockLedgersForPeriod(data, fromDt || undefined, toDt || undefined)
        : new Map(),
    [open, data, fromDt, toDt]
  );

  const liveSummaries = useMemo(
    () => (open ? computeAllStockLedgersForPeriod(data, undefined, undefined) : new Map()),
    [open, data]
  );

  const matchedItems = useMemo(() => {
    if (!open) return [];
    const q = query.trim();
    const sorted = [...data.items].sort((a, b) => a.name.localeCompare(b.name));
    if (!q) return sorted.slice(0, 60);

    const hits: { item: ItemDoc; score: number }[] = [];
    for (const it of sorted) {
      const brands = collectItemBrands(it.name, data);
      const vendors = itemVendorLookup.get(normKey(it.name))?.allNames || [];
      if (
        matchesMultiWordQuery(
          q,
          it.name,
          it.category,
          it.subCategory,
          it.hsnCode,
          ...brands,
          ...vendors
        )
      ) {
        const sc = scoreItemMatch(
          it.name,
          q,
          it.category,
          it.subCategory,
          it.hsnCode,
          ...brands,
          ...vendors
        );
        hits.push({ item: it, score: sc });
      }
    }
    hits.sort((a, b) => (a.score !== b.score ? a.score - b.score : a.item.name.localeCompare(b.item.name)));
    return hits.slice(0, 60).map((h) => h.item);
  }, [open, query, data, itemVendorLookup]);

  // Auto-select top match immediately as user types so variation appears instantaneously
  useEffect(() => {
    if (!open) return;
    if (matchedItems.length === 0) {
      setSelectedName('');
      setActiveIdx(0);
      return;
    }
    const stillVisible = selectedName
      ? matchedItems.find((i) => normKey(i.name) === normKey(selectedName))
      : undefined;
    if (!stillVisible) {
      setSelectedName(matchedItems[0].name);
      setActiveIdx(0);
    }
  }, [open, matchedItems, selectedName]);

  const selectedItem = useMemo(
    () =>
      selectedName
        ? data.items.find((i) => normKey(i.name) === normKey(selectedName)) || null
        : matchedItems[0] || null,
    [selectedName, data.items, matchedItems]
  );

  const detail = useMemo(() => {
    if (!open || !selectedItem) return null;
    const k = normKey(selectedItem.name);
    const baseu = selectedItem.uom || selectedItem.unit || '';
    const bm = data.stockBaselines.find((b) => normKey(b.item) === k);
    const baseDt = bm?.baselineDt || '';
    const openCut = Number(bm?.openingCutoffId || 0);
    const purchCut = Number(bm?.purchaseCutoffId || 0);
    const issueCut = Number(bm?.issueCutoffId || 0);
    const wasteCut = Number(bm?.wastageCutoffId || 0);
    const inPeriod = (dtStr: string) => {
      const s = String(dtStr || '').slice(0, 10);
      return (!fromDt || s >= fromDt) && (!toDt || s <= toDt);
    };

    const allEvents: MovementEntry[] = [];
    const vendorMap = new Map<string, VendorPurchaseSummary>();
    let anyPurchaseOutsidePeriod = 0;

    for (const op of data.openingStock) {
      if (normKey(op.item) !== k) continue;
      if (baseDt && openCut > 0 && Number(op.legacyId || 0) <= openCut) continue;
      else if (baseDt && String(op.dt || '') < baseDt) continue;
      const dtOnly = String(op.dt || '').slice(0, 10);
      if (toDt && dtOnly > toDt) continue;
      const { base } = lotBaseAndRate(
        op.qty,
        op.rate,
        op.packQty || 1,
        op.packCapacityUom || op.uom || op.unit,
        op.uom || op.unit,
        op.packSize || 'LOOSE',
        baseu || op.uom || op.unit
      );
      const val = Number(op.qty || 0) * Number(op.rate || 0) * (1 + Number(op.gst || 0) / 100);
      allEvents.push({
        id: op.id,
        kind: 'OPENING',
        dt: String(op.dt || ''),
        ref: 'OPENING',
        party: 'Store Opening',
        brand: op.brand || '',
        rawQty: Number(op.qty || 0),
        rawUom: op.uom || op.unit || baseu,
        rate: Number(op.rate || 0),
        gstPct: Number(op.gst || 0),
        lineValue: val,
        baseDelta: base,
        running: 0,
        note: op.expiryDate ? `Exp ${op.expiryDate}` : '',
      });
    }

    for (const pu of data.purchases) {
      if (normKey(pu.item) !== k) continue;
      if (baseDt && purchCut > 0 && Number(pu.legacyId || 0) <= purchCut) continue;
      else if (baseDt && String(pu.dt || '') <= baseDt) continue;
      const dtOnly = String(pu.dt || '').slice(0, 10);
      if (!inPeriod(dtOnly)) {
        anyPurchaseOutsidePeriod += 1;
      }
      if (toDt && dtOnly > toDt) continue;
      const { base } = lotBaseAndRate(
        pu.qty,
        pu.rate,
        pu.packQty || 1,
        pu.packCapacityUom || pu.uom,
        pu.uom,
        pu.packSize || 'LOOSE',
        baseu || pu.uom
      );
      const rate = Number(pu.rate || 0);
      const gstPct = Number(pu.gst || 0);
      const val = Number(pu.qty || 0) * rate * (1 + gstPct / 100);
      const refLabel = pu.grnNo || pu.invoice || 'GRN';
      allEvents.push({
        id: pu.id,
        kind: 'PURCHASE',
        dt: String(pu.dt || ''),
        ref: refLabel,
        party: pu.supplier || 'Unknown Vendor',
        brand: pu.brand || '',
        rawQty: Number(pu.qty || 0),
        rawUom: pu.uom || pu.packSize || baseu,
        rate,
        gstPct,
        lineValue: val,
        baseDelta: base,
        running: 0,
        note: `Inv ${pu.invoice || '-'}${pu.directIssue === 'YES' ? ' · Direct Issue' : ''}`,
        purchaseType: (pu.purchaseType || 'CREDIT').toUpperCase(),
      });

      if (inPeriod(dtOnly)) {
        const vName = (pu.supplier || 'Unknown Vendor').trim();
        const vk = normKey(vName);
        let vs = vendorMap.get(vk);
        if (!vs) {
          vs = {
            vendor: vName,
            invoices: new Set<string>(),
            totalBaseQty: 0,
            totalRawQty: 0,
            sampleUom: pu.uom || pu.packSize || baseu,
            totalValue: 0,
            minRate: rate > 0 ? rate : Number.POSITIVE_INFINITY,
            maxRate: rate > 0 ? rate : 0,
            lastRate: rate,
            lastDate: dtOnly,
            lastRef: refLabel,
            lastPurchaseType: (pu.purchaseType || 'CREDIT').toUpperCase(),
            brands: new Set<string>(),
          };
          vendorMap.set(vk, vs);
        }
        vs.invoices.add(pu.grnNo || pu.invoice || pu.id);
        vs.totalBaseQty += base;
        vs.totalRawQty += Number(pu.qty || 0);
        vs.totalValue += val;
        if (rate > 0) {
          vs.minRate = Math.min(vs.minRate, rate);
          vs.maxRate = Math.max(vs.maxRate, rate);
        }
        if (pu.brand && pu.brand.trim()) vs.brands.add(pu.brand.trim());
        if (dtOnly >= vs.lastDate) {
          vs.lastDate = dtOnly;
          vs.lastRate = rate;
          vs.lastRef = refLabel;
          vs.lastPurchaseType = (pu.purchaseType || 'CREDIT').toUpperCase();
        }
      }
    }

    for (const iss of data.issues) {
      if (normKey(iss.item) !== k) continue;
      if (baseDt && issueCut > 0 && Number(iss.legacyId || 0) <= issueCut) continue;
      else if (baseDt && String(iss.dt || '') <= baseDt) continue;
      const dtOnly = String(iss.dt || '').slice(0, 10);
      if (toDt && dtOnly > toDt) continue;
      const base =
        Number(iss.issueQtyBase || 0) > 1e-9
          ? Number(iss.issueQtyBase)
          : issueBaseQty(selectedItem, iss.qty, iss.issueUom || iss.uom || iss.unit || '');
      allEvents.push({
        id: iss.id,
        kind: 'ISSUE',
        dt: String(iss.dt || ''),
        ref: iss.issueNo || 'ISSUE',
        party: iss.department || 'Department',
        brand: iss.brand || '',
        rawQty: Number(iss.qty || 0),
        rawUom: iss.issueUom || iss.uom || iss.unit || baseu,
        rate: base > 0 ? Number(iss.issueCost || 0) / base : 0,
        gstPct: 0,
        lineValue: Number(iss.issueCost || 0),
        baseDelta: -base,
        running: 0,
        note: iss.note || '',
      });
    }

    for (const w of data.wastage) {
      if (normKey(w.item) !== k) continue;
      if (baseDt && wasteCut > 0 && Number(w.legacyId || 0) <= wasteCut) continue;
      else if (baseDt && String(w.dt || '') <= baseDt) continue;
      const dtOnly = String(w.dt || '').slice(0, 10);
      if (toDt && dtOnly > toDt) continue;
      const base = issueBaseQty(selectedItem, w.qty, w.unit);
      allEvents.push({
        id: w.id,
        kind: 'WASTAGE',
        dt: String(w.dt || ''),
        ref: 'WASTAGE',
        party: 'Spoilage / Wastage',
        brand: '',
        rawQty: Number(w.qty || 0),
        rawUom: w.unit || baseu,
        rate: base > 0 ? Number(w.amount || 0) / base : 0,
        gstPct: 0,
        lineValue: Number(w.amount || 0),
        baseDelta: -base,
        running: 0,
        note: w.reason || '',
      });
    }

    allEvents.sort((a, b) =>
      a.dt !== b.dt ? (a.dt < b.dt ? -1 : 1) : a.kind.localeCompare(b.kind)
    );
    let run = 0;
    const withRunning = allEvents.map((ev) => {
      run += ev.baseDelta;
      return { ...ev, running: run };
    });

    const periodEvents = withRunning.filter((ev) => {
      if (!fromDt) return true;
      return ev.dt.slice(0, 10) >= fromDt;
    });

    const vendors = Array.from(vendorMap.values()).sort((a, b) =>
      a.lastDate !== b.lastDate ? (a.lastDate > b.lastDate ? -1 : 1) : b.totalValue - a.totalValue
    );

    const mappedOnlyVendors = Array.from(
      new Set([
        ...data.itemVendors.filter((iv) => normKey(iv.item) === k).map((iv) => iv.vendor.trim()),
        ...data.vendorContracts.filter((vc) => normKey(vc.item) === k).map((vc) => vc.vendor.trim()),
      ])
    ).filter((v) => v && !vendorMap.has(normKey(v)));

    const summary = periodSummaries.get(k) || {
      opening: 0,
      purchased: 0,
      issued: 0,
      wastage: 0,
      closing: 0,
      value: 0,
      ratePerPack: 0 as number | null,
      earliestExpiry: '',
      hasMissingRate: false,
    };

    const brandBreakdown =
      collectItemBrands(selectedItem.name, data).length > 1
        ? computeItemBrandBreakdown(selectedItem.name, data, toDt || undefined)
        : [];

    const periodEventsNewestFirst = [...periodEvents].reverse();

    return {
      summary,
      vendors,
      mappedOnlyVendors,
      brandBreakdown,
      events: periodEventsNewestFirst,
      anyPurchaseOutsidePeriod,
    };
  }, [open, selectedItem, data, fromDt, toDt, periodSummaries]);

  const filteredEvents = useMemo(() => {
    if (!detail) return [];
    if (mvFilter === 'ALL') return detail.events;
    return detail.events.filter((e) => e.kind === mvFilter);
  }, [detail, mvFilter]);

  const handleExportItemLedger = () => {
    if (!selectedItem || !detail) return;
    exportRowsToExcel(
      `Item_Variation_${selectedItem.name.replace(/[^a-zA-Z0-9]+/g, '_')}_${today}.xlsx`,
      ['Date', 'Type', 'Ref / GRN', 'Vendor / Dept', 'Brand', 'Entry Qty', 'UOM', 'Rate (₹)', 'GST %', 'Base Delta', 'Running Bal', 'Amount (₹)', 'Note'],
      detail.events.map((ev) => [
        ev.dt,
        ev.kind,
        ev.ref,
        ev.party,
        ev.brand || '-',
        Number(ev.rawQty.toFixed(3)),
        ev.rawUom,
        Number(ev.rate.toFixed(2)),
        Number(ev.gstPct.toFixed(2)),
        Number(ev.baseDelta.toFixed(3)),
        Number(ev.running.toFixed(3)),
        Number(ev.lineValue.toFixed(2)),
        ev.note,
      ])
    );
  };

  if (!open) return null;

  const isThisMonth = fromDt === `${today.slice(0, 7)}-01` && toDt === today;
  const isToday = fromDt === today && toDt === today;
  const isOverall = !fromDt && !toDt;

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!matchedItems.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = Math.min(activeIdx + 1, matchedItems.length - 1);
      setActiveIdx(next);
      setSelectedName(matchedItems[next].name);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const next = Math.max(activeIdx - 1, 0);
      setActiveIdx(next);
      setSelectedName(matchedItems[next].name);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = matchedItems[activeIdx] || matchedItems[0];
      if (target) {
        setSelectedName(target.name);
        setMobileShowDetail(true);
      }
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/55 flex items-start justify-center p-2 sm:p-5 no-print"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white border border-slate-200 rounded-xl shadow-2xl w-full max-w-6xl max-h-[92vh] flex flex-col overflow-hidden">
        {/* Top Instant Search Bar */}
        <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/90 flex items-center gap-3 shrink-0">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-teal-700 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActiveIdx(0);
                setMobileShowDetail(false);
              }}
              onKeyDown={handleSearchKeyDown}
              placeholder="Type item name to see Opening, Purchase, Vendors & Variation immediately..."
              className="w-full pl-10 pr-9 py-2.5 text-sm font-medium bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-100"
            />
            {query ? (
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  setActiveIdx(0);
                  inputRef.current?.focus();
                }}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                aria-label="Clear item search"
              >
                <X className="w-4 h-4" />
              </button>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-slate-500 hover:bg-slate-200/70 hover:text-slate-800 cursor-pointer shrink-0"
            aria-label="Close item search"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Main Split Body */}
        <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[300px_1fr]">
          {/* Left: Matching Items */}
          <aside
            className={`border-b lg:border-b-0 lg:border-r border-slate-200 bg-white overflow-y-auto ${
              mobileShowDetail ? 'hidden lg:block' : 'block'
            }`}
          >
            <div className="px-3.5 py-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500 bg-slate-50 border-b border-slate-100 sticky top-0 flex items-center justify-between">
              <span>{query.trim() ? `Matches (${matchedItems.length})` : `Items (${data.items.length})`}</span>
              <span className="hidden sm:inline font-normal normal-case text-slate-400">↑↓ / Enter</span>
            </div>
            {matchedItems.length === 0 ? (
              <div className="px-4 py-10 text-center text-xs text-slate-400">
                No items found for &ldquo;{query}&rdquo;.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {matchedItems.map((it, idx) => {
                  const k = normKey(it.name);
                  const isSel = selectedItem ? normKey(selectedItem.name) === k : idx === 0;
                  const live = liveSummaries.get(k);
                  const closing = live?.closing ?? 0;
                  const vInfo = itemVendorLookup.get(k);
                  return (
                    <button
                      key={it.id}
                      type="button"
                      onClick={() => {
                        setSelectedName(it.name);
                        setActiveIdx(idx);
                        setMvFilter('ALL');
                        setMobileShowDetail(true);
                      }}
                      className={`w-full text-left px-3.5 py-2.5 transition-colors cursor-pointer ${
                        isSel
                          ? 'bg-teal-50/90 border-l-4 border-l-teal-700'
                          : 'hover:bg-slate-50 border-l-4 border-l-transparent'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-900 leading-snug">
                          {it.name}
                        </span>
                        <span
                          className={`text-xs font-bold num shrink-0 ${
                            closing < -1e-6
                              ? 'text-red-700'
                              : closing > 0
                              ? 'text-teal-800'
                              : 'text-slate-400'
                          }`}
                        >
                          {formatQty(closing)} {it.uom}
                        </span>
                      </div>
                      <div className="mt-0.5 flex items-center justify-between gap-2 text-[11px] text-slate-500">
                        <span className="truncate">{it.category || 'GENERAL'}</span>
                        {vInfo?.lastVendor ? (
                          <span className="truncate max-w-[130px] text-slate-600 font-medium">
                            {vInfo.lastVendor}
                          </span>
                        ) : null}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </aside>

          {/* Right: Instant Item Variation, Opening, Purchases & Vendors */}
          <section
            className={`flex-1 min-h-0 overflow-y-auto bg-slate-50/50 p-4 space-y-4 ${
              mobileShowDetail ? 'block' : 'hidden lg:block'
            }`}
          >
            {!selectedItem || !detail ? (
              <div className="h-full flex flex-col items-center justify-center py-16 text-slate-400 text-sm">
                <Package className="w-8 h-8 mb-2 opacity-50" />
                Select or type an item name to view its variation.
              </div>
            ) : (
              <>
                {/* Item Title & Actions */}
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <button
                      type="button"
                      onClick={() => setMobileShowDetail(false)}
                      className="lg:hidden inline-flex items-center gap-1 text-xs font-semibold text-teal-700 mb-1.5 cursor-pointer"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" /> Back to matches
                    </button>
                    <h2 className="text-lg font-display font-bold text-slate-900 leading-tight">
                      {selectedItem.name}
                    </h2>
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 mt-1 text-xs text-slate-600">
                      <span>{selectedItem.subCategory ? `${selectedItem.category} · ${selectedItem.subCategory}` : selectedItem.category}</span>
                      <span className="text-slate-300">|</span>
                      <span>
                        1 {selectedItem.packSize || selectedItem.uom} = {formatQty(selectedItem.packQty || 1)} {selectedItem.uom}
                      </span>
                      {selectedItem.brand ? (
                        <>
                          <span className="text-slate-300">|</span>
                          <span>Brand: <strong className="text-slate-800">{selectedItem.brand}</strong></span>
                        </>
                      ) : null}
                      {selectedItem.hsnCode ? (
                        <>
                          <span className="text-slate-300">|</span>
                          <span className="num">HSN {selectedItem.hsnCode}</span>
                        </>
                      ) : null}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={handleExportItemLedger}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" /> Export
                    </button>
                    {canOpenReports ? (
                      <button
                        type="button"
                        onClick={() => {
                          onNavigate('reports');
                          onClose();
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-teal-800 bg-teal-50 border border-teal-200 rounded-md hover:bg-teal-100 cursor-pointer"
                      >
                        Reports <ArrowUpRight className="w-3.5 h-3.5" />
                      </button>
                    ) : null}
                  </div>
                </div>

                {/* Date Scope Controls */}
                <div className="flex flex-wrap items-center justify-between gap-2 bg-white border border-slate-200 rounded-lg px-3 py-2 text-xs">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setFromDt('');
                        setToDt('');
                      }}
                      className={`px-2.5 py-1 rounded border font-medium cursor-pointer ${
                        isOverall
                          ? 'bg-slate-900 text-white border-slate-900'
                          : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      Overall (All Dates)
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setFromDt(`${today.slice(0, 7)}-01`);
                        setToDt(today);
                      }}
                      className={`px-2.5 py-1 rounded border font-medium cursor-pointer ${
                        isThisMonth
                          ? 'bg-slate-900 text-white border-slate-900'
                          : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      This Month
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setFromDt(today);
                        setToDt(today);
                      }}
                      className={`px-2.5 py-1 rounded border font-medium cursor-pointer ${
                        isToday
                          ? 'bg-slate-900 text-white border-slate-900'
                          : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      Today
                    </button>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="date"
                      value={fromDt}
                      onChange={(e) => setFromDt(e.target.value)}
                      className="px-2 py-1 text-xs border border-slate-300 rounded bg-white text-slate-800"
                      aria-label="From date"
                    />
                    <span className="text-slate-400">to</span>
                    <input
                      type="date"
                      value={toDt}
                      onChange={(e) => setToDt(e.target.value)}
                      className="px-2 py-1 text-xs border border-slate-300 rounded bg-white text-slate-800"
                      aria-label="To date"
                    />
                  </div>
                </div>

                {/* Stock Variation KPI Strip */}
                <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-2.5">
                  <div className="bg-white border border-slate-200 rounded-lg px-3 py-2.5">
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Opening</div>
                    <div className="text-base font-bold text-slate-900 num mt-0.5">
                      {formatQty(detail.summary.opening)} <span className="text-xs font-medium text-slate-500">{selectedItem.uom}</span>
                    </div>
                  </div>
                  <div className="bg-emerald-50/70 border border-emerald-200 rounded-lg px-3 py-2.5">
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-emerald-700">Purchased</div>
                    <div className="text-base font-bold text-emerald-900 num mt-0.5">
                      +{formatQty(detail.summary.purchased)} <span className="text-xs font-medium text-emerald-700">{selectedItem.uom}</span>
                    </div>
                  </div>
                  <div className="bg-amber-50/70 border border-amber-200 rounded-lg px-3 py-2.5">
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-amber-700">Issued</div>
                    <div className="text-base font-bold text-amber-900 num mt-0.5">
                      -{formatQty(detail.summary.issued)} <span className="text-xs font-medium text-amber-700">{selectedItem.uom}</span>
                    </div>
                  </div>
                  <div className="bg-rose-50/70 border border-rose-200 rounded-lg px-3 py-2.5">
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-rose-700">Wastage</div>
                    <div className="text-base font-bold text-rose-900 num mt-0.5">
                      -{formatQty(detail.summary.wastage)} <span className="text-xs font-medium text-rose-700">{selectedItem.uom}</span>
                    </div>
                  </div>
                  <div
                    className={`border rounded-lg px-3 py-2.5 ${
                      detail.summary.closing < -1e-6
                        ? 'bg-red-50 border-red-300'
                        : 'bg-teal-50/80 border-teal-200'
                    }`}
                  >
                    <div
                      className={`text-[11px] font-semibold uppercase tracking-wide ${
                        detail.summary.closing < -1e-6 ? 'text-red-700' : 'text-teal-700'
                      }`}
                    >
                      Closing
                    </div>
                    <div
                      className={`text-base font-bold num mt-0.5 ${
                        detail.summary.closing < -1e-6 ? 'text-red-800' : 'text-teal-950'
                      }`}
                    >
                      {formatQty(detail.summary.closing)} <span className="text-xs font-medium opacity-80">{selectedItem.uom}</span>
                    </div>
                  </div>
                  <div className="bg-white border border-slate-200 rounded-lg px-3 py-2.5">
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Stock Value</div>
                    <div className="text-base font-bold text-slate-900 num mt-0.5">
                      {detail.summary.ratePerPack === null ? (
                        <span className="text-xs text-red-600">Rate Missing</span>
                      ) : (
                        formatINR(detail.summary.value)
                      )}
                    </div>
                  </div>
                </div>

                {/* Brand Variation (only when multiple brands exist) */}
                {detail.brandBreakdown.length > 0 ? (
                  <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                    <div className="px-3.5 py-2 border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                      <TrendingUp className="w-3.5 h-3.5 text-teal-700" />
                      Brand-wise Variation
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs text-left">
                        <thead className="bg-slate-50/70 border-b border-slate-100 text-slate-500">
                          <tr>
                            <th className="px-3.5 py-1.5 font-semibold">Brand</th>
                            <th className="px-3.5 py-1.5 font-semibold text-right">Opening</th>
                            <th className="px-3.5 py-1.5 font-semibold text-right">Purchased</th>
                            <th className="px-3.5 py-1.5 font-semibold text-right">Issued</th>
                            <th className="px-3.5 py-1.5 font-semibold text-right">Closing</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {detail.brandBreakdown.map((br) => (
                            <tr key={br.brand}>
                              <td className="px-3.5 py-1.5 font-semibold text-slate-800">{br.brand}</td>
                              <td className="px-3.5 py-1.5 text-right num text-slate-600">{formatQty(br.opening)}</td>
                              <td className="px-3.5 py-1.5 text-right num text-emerald-700">+{formatQty(br.purchased)}</td>
                              <td className="px-3.5 py-1.5 text-right num text-amber-700">-{formatQty(br.issued)}</td>
                              <td className="px-3.5 py-1.5 text-right num font-bold text-slate-900">
                                {formatQty(br.closing)} {selectedItem.uom}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : null}

                {/* Purchased From (Vendor Breakdown) */}
                <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                  <div className="px-3.5 py-2 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-800 flex items-center gap-1.5">
                      <Store className="w-3.5 h-3.5 text-teal-700" />
                      Purchased From Vendors ({detail.vendors.length})
                    </span>
                    {!isOverall && detail.anyPurchaseOutsidePeriod > 0 ? (
                      <button
                        type="button"
                        onClick={() => {
                          setFromDt('');
                          setToDt('');
                        }}
                        className="text-[11px] font-semibold text-teal-700 hover:text-teal-900 cursor-pointer"
                      >
                        Show all-time purchases ({detail.anyPurchaseOutsidePeriod} outside date range)
                      </button>
                    ) : null}
                  </div>
                  {detail.vendors.length === 0 ? (
                    <div className="px-4 py-4 text-xs text-slate-500">
                      No purchase GRNs recorded for this item in the selected date range.
                      {detail.mappedOnlyVendors.length > 0 ? (
                        <div className="mt-1.5 text-slate-700">
                          Linked / Contract Vendors:{' '}
                          <strong>{detail.mappedOnlyVendors.join(', ')}</strong>
                        </div>
                      ) : null}
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs text-left">
                        <thead className="bg-slate-50/70 border-b border-slate-100 text-slate-500">
                          <tr>
                            <th className="px-3.5 py-2 font-semibold">Vendor</th>
                            <th className="px-3.5 py-2 font-semibold text-right">Bills</th>
                            <th className="px-3.5 py-2 font-semibold text-right">Purchased Qty</th>
                            <th className="px-3.5 py-2 font-semibold text-right">Last Rate (₹)</th>
                            <th className="px-3.5 py-2 font-semibold text-right">Rate Range</th>
                            <th className="px-3.5 py-2 font-semibold text-right">Total (₹)</th>
                            <th className="px-3.5 py-2 font-semibold">Last Bill</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {detail.vendors.map((v) => {
                            const hasRange =
                              Number.isFinite(v.minRate) &&
                              v.maxRate > 0 &&
                              Math.abs(v.maxRate - v.minRate) > 0.01;
                            return (
                              <tr key={v.vendor} className="hover:bg-slate-50/70">
                                <td className="px-3.5 py-2">
                                  <div className="font-semibold text-slate-900">{v.vendor}</div>
                                  {v.brands.size > 0 ? (
                                    <div className="text-[11px] text-slate-500">
                                      {Array.from(v.brands).join(', ')}
                                    </div>
                                  ) : null}
                                </td>
                                <td className="px-3.5 py-2 text-right num text-slate-700">
                                  {v.invoices.size}
                                </td>
                                <td className="px-3.5 py-2 text-right num font-semibold text-emerald-800">
                                  {formatQty(v.totalBaseQty)} {selectedItem.uom}
                                </td>
                                <td className="px-3.5 py-2 text-right num font-semibold text-slate-900">
                                  {formatINR(v.lastRate)}
                                </td>
                                <td className="px-3.5 py-2 text-right num text-slate-500">
                                  {hasRange
                                    ? `${formatINR(v.minRate)} – ${formatINR(v.maxRate)}`
                                    : 'Same'}
                                </td>
                                <td className="px-3.5 py-2 text-right num font-bold text-slate-900">
                                  {formatINR(v.totalValue)}
                                </td>
                                <td className="px-3.5 py-2 text-slate-600 whitespace-nowrap num">
                                  {v.lastDate} · {v.lastRef}{' '}
                                  <span
                                    className={`text-[10px] font-bold ${
                                      v.lastPurchaseType === 'CASH'
                                        ? 'text-emerald-700'
                                        : 'text-sky-700'
                                    }`}
                                  >
                                    ({v.lastPurchaseType})
                                  </span>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                {/* Movement / Variation Ledger */}
                <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                  <div className="px-3.5 py-2 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-800">
                      Opening, Purchase &amp; Stock Variation ({filteredEvents.length})
                    </span>
                    <div className="flex flex-wrap items-center gap-1">
                      {(['ALL', 'OPENING', 'PURCHASE', 'ISSUE', 'WASTAGE'] as MovementFilter[]).map(
                        (f) => (
                          <button
                            key={f}
                            type="button"
                            onClick={() => setMvFilter(f)}
                            className={`px-2 py-0.5 text-[11px] font-semibold rounded border cursor-pointer ${
                              mvFilter === f
                                ? 'bg-teal-700 text-white border-teal-700'
                                : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                            }`}
                          >
                            {f === 'ALL'
                              ? 'All'
                              : f === 'OPENING'
                              ? 'Opening'
                              : f === 'PURCHASE'
                              ? 'Purchase'
                              : f === 'ISSUE'
                              ? 'Issued'
                              : 'Wastage'}
                          </button>
                        )
                      )}
                    </div>
                  </div>
                  <div className="overflow-x-auto max-h-72">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 sticky top-0">
                        <tr>
                          <th className="px-3 py-1.5 font-semibold">Date</th>
                          <th className="px-3 py-1.5 font-semibold">Type</th>
                          <th className="px-3 py-1.5 font-semibold">Ref / GRN</th>
                          <th className="px-3 py-1.5 font-semibold">Vendor / Dept</th>
                          <th className="px-3 py-1.5 font-semibold text-right">Entry Qty</th>
                          <th className="px-3 py-1.5 font-semibold text-right">Rate (₹)</th>
                          <th className="px-3 py-1.5 font-semibold text-right">Base ({selectedItem.uom})</th>
                          <th className="px-3 py-1.5 font-semibold text-right">Running Bal</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {filteredEvents.length === 0 ? (
                          <tr>
                            <td colSpan={8} className="px-4 py-6 text-center text-slate-400">
                              No entries found for the selected filter.
                            </td>
                          </tr>
                        ) : (
                          filteredEvents.slice(0, 120).map((ev) => (
                            <tr
                              key={`${ev.kind}_${ev.id}`}
                              className={ev.running < -1e-6 ? 'bg-red-50/35' : 'hover:bg-slate-50/70'}
                            >
                              <td className="px-3 py-1.5 num text-slate-600 whitespace-nowrap">
                                {ev.dt.slice(0, 10)}
                              </td>
                              <td className="px-3 py-1.5 font-semibold whitespace-nowrap">
                                <span
                                  className={
                                    ev.kind === 'OPENING'
                                      ? 'text-slate-700'
                                      : ev.kind === 'PURCHASE'
                                      ? 'text-emerald-700'
                                      : ev.kind === 'ISSUE'
                                      ? 'text-amber-700'
                                      : 'text-rose-700'
                                  }
                                >
                                  {ev.kind}
                                </span>
                              </td>
                              <td className="px-3 py-1.5 num text-slate-700 whitespace-nowrap">
                                {ev.ref}
                                {ev.purchaseType ? (
                                  <span
                                    className={`ml-1 text-[10px] font-bold ${
                                      ev.purchaseType === 'CASH'
                                        ? 'text-emerald-700'
                                        : 'text-sky-700'
                                    }`}
                                  >
                                    {ev.purchaseType}
                                  </span>
                                ) : null}
                              </td>
                              <td className="px-3 py-1.5 text-slate-800">
                                <div className="font-medium">{ev.party}</div>
                                {(ev.brand || ev.note) ? (
                                  <div className="text-[10px] text-slate-500 truncate max-w-[200px]">
                                    {[ev.brand, ev.note].filter(Boolean).join(' · ')}
                                  </div>
                                ) : null}
                              </td>
                              <td className="px-3 py-1.5 text-right num text-slate-600 whitespace-nowrap">
                                {formatQty(ev.rawQty)} {ev.rawUom}
                              </td>
                              <td className="px-3 py-1.5 text-right num text-slate-700 whitespace-nowrap">
                                {ev.rate > 0 ? formatINR(ev.rate) : '-'}
                              </td>
                              <td
                                className={`px-3 py-1.5 text-right num font-semibold whitespace-nowrap ${
                                  ev.baseDelta >= 0 ? 'text-emerald-700' : 'text-amber-800'
                                }`}
                              >
                                {ev.baseDelta >= 0
                                  ? `+${formatQty(ev.baseDelta)}`
                                  : formatQty(ev.baseDelta)}
                              </td>
                              <td
                                className={`px-3 py-1.5 text-right num font-bold whitespace-nowrap ${
                                  ev.running < -1e-6 ? 'text-red-700' : 'text-slate-900'
                                }`}
                              >
                                {formatQty(ev.running)}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
