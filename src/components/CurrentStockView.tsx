import React, { useMemo, useState } from 'react';
import { AlertTriangle, Download, Eye, Search, Trash2, Wrench, X } from 'lucide-react';
import type { ItemDoc, WorkspaceData } from '../types/inventory';
import { removeSubdoc, saveSubdoc } from '../services/firestoreService';
import {
  computeAllStockSummaries,
  formatINR,
  formatQty,
  generateId,
  getLatestItemBaseRate,
  issueBaseQty,
  lotBaseAndRate,
  nextLegacyId,
  normKey,
  todayStr,
} from '../utils/fifo';
import { exportRowsToExcel } from '../utils/sqliteBridge';
import {
  btnPrimaryCls,
  btnSecondaryCls,
  ConfirmDialog,
  inputCls,
  labelCls,
  SectionHeader,
  selectCls,
} from './UiPrimitives';

interface AuditRow {
  id: string;
  sub: 'openingStock' | 'purchases' | 'issues' | 'wastage';
  kind: 'OPENING' | 'PURCHASE' | 'ISSUE' | 'WASTAGE';
  dt: string;
  ref: string;
  partyOrDept: string;
  rawQty: number;
  rawUom: string;
  baseDelta: number; // positive for in, negative for out
  note: string;
}

export function CurrentStockView({
  data,
  requireAdminApproval,
  notify,
  onReload,
}: {
  data: WorkspaceData;
  requireAdminApproval?: (action: string, detail?: string) => Promise<boolean>;
  notify?: (kind: 'success' | 'error' | 'info', text: string) => void;
  onReload?: () => Promise<void>;
}) {
  const [asof, setAsof] = useState('');
  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');

  // Reconcile modal for negative stock items
  const [fixTarget, setFixTarget] = useState<{
    item: ItemDoc;
    deficit: number;
    closing: number;
  } | null>(null);
  const [fixDt, setFixDt] = useState(todayStr());
  const [fixQty, setFixQty] = useState('');
  const [fixRate, setFixRate] = useState('0');
  const [savingFix, setSavingFix] = useState(false);

  // Item Stock Ledger Audit modal
  const [auditItem, setAuditItem] = useState<ItemDoc | null>(null);
  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    title: string;
    message: string;
    onConfirm: () => void;
  }>({ open: false, title: '', message: '', onConfirm: () => {} });

  const categories = useMemo(
    () =>
      Array.from(new Set(data.items.map((i) => i.category).filter(Boolean))).sort((a, b) =>
        a.localeCompare(b)
      ),
    [data.items]
  );

  const allSummaries = useMemo(
    () => computeAllStockSummaries(data, asof || undefined),
    [data, asof]
  );

  const allRows = useMemo(() => {
    const fallback = {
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
    return [...data.items]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((item) => {
        const sum = allSummaries.get(normKey(item.name)) || fallback;
        let status = 'OK';
        if (sum.closing < -1e-6) status = 'NEGATIVE STOCK';
        else if (sum.hasMissingRate) status = 'RATE MISSING';
        else if (item.minStock > 0 && sum.closing < item.minStock) status = 'LOW STOCK';
        else if (sum.closing > 0 && sum.issued <= 0) status = 'NO ISSUE';
        return { item, sum, status };
      });
  }, [data.items, allSummaries]);

  const negativeCount = useMemo(
    () => allRows.filter((r) => r.status === 'NEGATIVE STOCK').length,
    [allRows]
  );

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allRows.filter(({ item, status }) => {
      if (catFilter !== 'ALL' && item.category !== catFilter) return false;
      if (statusFilter !== 'ALL' && status !== statusFilter) return false;
      if (q) {
        return (
          item.name.toLowerCase().includes(q) ||
          item.category.toLowerCase().includes(q) ||
          (item.brand || '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [allRows, search, catFilter, statusFilter]);

  const totalValue = useMemo(
    () => rows.reduce((s, r) => s + r.sum.value, 0),
    [rows]
  );

  const auditData = useMemo(() => {
    if (!auditItem) return null;
    const k = normKey(auditItem.name);
    const baseu = auditItem.uom || auditItem.unit || '';
    const bm = data.stockBaselines.find((b) => normKey(b.item) === k);
    const baseDt = bm?.baselineDt || '';
    const openCut = Number(bm?.openingCutoffId || 0);
    const purchCut = Number(bm?.purchaseCutoffId || 0);
    const issueCut = Number(bm?.issueCutoffId || 0);
    const wasteCut = Number(bm?.wastageCutoffId || 0);

    const list: AuditRow[] = [];

    for (const op of data.openingStock) {
      if (normKey(op.item) !== k) continue;
      if (baseDt && openCut > 0 && Number(op.legacyId || 0) <= openCut) continue;
      else if (baseDt && String(op.dt || '') < baseDt) continue;
      if (asof && String(op.dt || '').slice(0, 10) > asof) continue;
      const base = lotBaseAndRate(
        op.qty,
        op.rate,
        op.packQty || 1,
        op.packCapacityUom || op.uom || op.unit,
        op.uom || op.unit,
        op.packSize || 'LOOSE',
        baseu || op.uom || op.unit
      ).base;
      list.push({
        id: op.id,
        sub: 'openingStock',
        kind: 'OPENING',
        dt: String(op.dt || ''),
        ref: 'OPENING',
        partyOrDept: 'Store Opening',
        rawQty: op.qty,
        rawUom: op.uom || op.unit || baseu,
        baseDelta: base,
        note: op.rate > 0 ? `₹${op.rate}` : 'Rate missing',
      });
    }

    for (const pu of data.purchases) {
      if (normKey(pu.item) !== k) continue;
      if (baseDt && purchCut > 0 && Number(pu.legacyId || 0) <= purchCut) continue;
      else if (baseDt && String(pu.dt || '') <= baseDt) continue;
      if (asof && String(pu.dt || '').slice(0, 10) > asof) continue;
      const base = lotBaseAndRate(
        pu.qty,
        pu.rate,
        pu.packQty || 1,
        pu.packCapacityUom || pu.uom,
        pu.uom,
        pu.packSize || 'LOOSE',
        baseu || pu.uom
      ).base;
      list.push({
        id: pu.id,
        sub: 'purchases',
        kind: 'PURCHASE',
        dt: String(pu.dt || ''),
        ref: pu.grnNo || pu.invoice || 'GRN',
        partyOrDept: pu.supplier,
        rawQty: pu.qty,
        rawUom: pu.uom || pu.packSize || baseu,
        baseDelta: base,
        note: `Inv ${pu.invoice}${pu.directIssue === 'YES' ? ' · Direct Issue' : ''}`,
      });
    }

    for (const iss of data.issues) {
      if (normKey(iss.item) !== k) continue;
      if (baseDt && issueCut > 0 && Number(iss.legacyId || 0) <= issueCut) continue;
      else if (baseDt && String(iss.dt || '') <= baseDt) continue;
      if (asof && String(iss.dt || '').slice(0, 10) > asof) continue;
      const base =
        Number(iss.issueQtyBase || 0) > 1e-9
          ? Number(iss.issueQtyBase)
          : issueBaseQty(auditItem, iss.qty, iss.issueUom || iss.uom || iss.unit || '');
      list.push({
        id: iss.id,
        sub: 'issues',
        kind: 'ISSUE',
        dt: String(iss.dt || ''),
        ref: iss.issueNo || 'ISSUE',
        partyOrDept: iss.department,
        rawQty: iss.qty,
        rawUom: iss.issueUom || iss.uom || iss.unit || baseu,
        baseDelta: -base,
        note: iss.note || '',
      });
    }

    for (const w of data.wastage) {
      if (normKey(w.item) !== k) continue;
      if (baseDt && wasteCut > 0 && Number(w.legacyId || 0) <= wasteCut) continue;
      else if (baseDt && String(w.dt || '') <= baseDt) continue;
      if (asof && String(w.dt || '').slice(0, 10) > asof) continue;
      const base = issueBaseQty(auditItem, w.qty, w.unit);
      list.push({
        id: w.id,
        sub: 'wastage',
        kind: 'WASTAGE',
        dt: String(w.dt || ''),
        ref: 'WASTAGE',
        partyOrDept: 'Spoilage / Wastage',
        rawQty: w.qty,
        rawUom: w.unit || baseu,
        baseDelta: -base,
        note: w.reason || '',
      });
    }

    list.sort((a, b) => (a.dt !== b.dt ? (a.dt < b.dt ? -1 : 1) : a.kind.localeCompare(b.kind)));
    let running = 0;
    const withBalance = list.map((row) => {
      running += row.baseDelta;
      return { ...row, running };
    });

    const summary = allSummaries.get(k);
    return {
      rows: withBalance,
      summary,
    };
  }, [auditItem, data, asof, allSummaries]);

  const openFixModal = (item: ItemDoc, closing: number) => {
    const deficit = Math.abs(closing);
    const earliestOut = [
      ...data.issues
        .filter((i) => normKey(i.item) === normKey(item.name))
        .map((i) => String(i.dt || '').slice(0, 10)),
      ...data.wastage
        .filter((w) => normKey(w.item) === normKey(item.name))
        .map((w) => String(w.dt || '').slice(0, 10)),
    ]
      .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
      .sort()[0];
    const latestRate = getLatestItemBaseRate(item.name, data).ratePerBase;
    setFixTarget({ item, deficit, closing });
    setFixDt(earliestOut || todayStr());
    setFixQty(String(Number(deficit.toFixed(3))));
    setFixRate(String(Number((latestRate || 0).toFixed(2))));
  };

  const handleSaveFix = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fixTarget) return;
    const qtyNum = Number(fixQty || 0);
    const rateNum = Math.max(0, Number(fixRate || 0));
    if (qtyNum <= 0) {
      notify?.('error', 'Enter a positive reconciliation quantity.');
      return;
    }
    setSavingFix(true);
    try {
      const it = fixTarget.item;
      await saveSubdoc(data.workspace.workspaceId, 'openingStock', generateId('op'), {
        legacyId: nextLegacyId(data.openingStock),
        dt: fixDt,
        item: it.name,
        brand: it.brand || '',
        category: it.category || 'GENERAL',
        packSize: 'LOOSE',
        packQty: 1,
        packCapacityUom: it.uom,
        uom: it.uom,
        unit: it.uom,
        qty: qtyNum,
        rate: rateNum,
        gst: it.gst || 0,
        expiryDate: '',
      });
      notify?.(
        'success',
        `Added ${formatQty(qtyNum)} ${it.uom} Opening Stock for ${it.name} to clear deficit.`
      );
      setFixTarget(null);
      await onReload?.();
    } finally {
      setSavingFix(false);
    }
  };

  const handleExport = () => {
    exportRowsToExcel(
      `Current_Stock_${asof || todayStr()}.xlsx`,
      [
        'Item',
        'Category',
        'UOM',
        'Opening',
        'Purchased',
        'Issued',
        'Wastage',
        'Closing Stock',
        'Current Value',
        'Pack Rate',
        'Min Stock',
        'Status',
        'Earliest Expiry',
      ],
      rows.map(({ item, sum, status }) => [
        item.name,
        item.category,
        item.uom,
        Number(sum.opening.toFixed(3)),
        Number(sum.purchased.toFixed(3)),
        Number(sum.issued.toFixed(3)),
        Number(sum.wastage.toFixed(3)),
        Number(sum.closing.toFixed(3)),
        Number(sum.value.toFixed(2)),
        sum.ratePerPack === null ? 'RATE MISSING' : Number(sum.ratePerPack.toFixed(2)),
        item.minStock,
        status,
        sum.earliestExpiry,
      ])
    );
  };

  return (
    <div className="space-y-4">
      <ConfirmDialog
        open={confirmState.open}
        title={confirmState.title}
        message={confirmState.message}
        destructive
        confirmLabel="Delete"
        onConfirm={confirmState.onConfirm}
        onCancel={() => setConfirmState((s) => ({ ...s, open: false }))}
      />

      <SectionHeader
        title="Current Stock & FIFO Valuation"
        subtitle="Real-time closing balances, weighted FIFO lot valuation, and stock as-on historical date."
        actions={
          <button type="button" onClick={handleExport} className={btnSecondaryCls}>
            <Download className="w-4 h-4" />
            Export Excel
          </button>
        }
      />

      {negativeCount > 0 ? (
        <div className="bg-red-50 border border-red-200 rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-xs text-red-900">
            <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
            <div>
              <strong>
                {negativeCount} item{negativeCount > 1 ? 's have' : ' has'} Negative Closing Stock
              </strong>{' '}
              because Issued + Wastage exceeded Opening + Purchases (from earlier imports or unentered Opening Stock / Purchases). Click{' '}
              <strong>Audit</strong> to inspect all entries &amp; remove duplicates, or{' '}
              <strong>Fix Deficit</strong> to add missing Opening Stock.
            </div>
          </div>
          <button
            type="button"
            onClick={() => setStatusFilter(statusFilter === 'NEGATIVE STOCK' ? 'ALL' : 'NEGATIVE STOCK')}
            className="px-3 py-1.5 rounded-md text-xs font-semibold border border-red-300 bg-white text-red-800 hover:bg-red-100 cursor-pointer shrink-0"
          >
            {statusFilter === 'NEGATIVE STOCK' ? 'Show All Items' : `Filter Negative Only (${negativeCount})`}
          </button>
        </div>
      ) : null}

      <div className="bg-white border border-slate-200 rounded-lg p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
        <div className="lg:col-span-2">
          <label className={labelCls}>Search Item / Brand</label>
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              className={`${inputCls} pl-9`}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Type item name..."
            />
          </div>
        </div>
        <div>
          <label className={labelCls}>Category</label>
          <select className={selectCls} value={catFilter} onChange={(e) => setCatFilter(e.target.value)}>
            <option value="ALL">All Categories</option>
            {categories.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className={labelCls}>Status Filter</label>
          <select
            className={selectCls}
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="ALL">All Status</option>
            <option value="NEGATIVE STOCK">Negative Stock Only</option>
            <option value="LOW STOCK">Low Stock Only</option>
            <option value="RATE MISSING">Rate Missing Only</option>
            <option value="NO ISSUE">No Issue</option>
          </select>
        </div>
        <div>
          <label className={labelCls}>Stock As On Date</label>
          <input
            type="date"
            className={inputCls}
            value={asof}
            onChange={(e) => setAsof(e.target.value)}
          />
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 py-2.5 border-b border-slate-200 flex items-center justify-between text-xs text-slate-600 bg-slate-50/70">
          <span>Showing {rows.length} items</span>
          <span>
            Total Filtered Value: <strong className="num text-slate-900">{formatINR(totalValue)}</strong>
          </span>
        </div>

        <div className="overflow-x-auto max-h-[600px]">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600 sticky top-0">
              <tr>
                <th className="px-3.5 py-2.5 font-semibold">Item</th>
                <th className="px-3.5 py-2.5 font-semibold">Category</th>
                <th className="px-3.5 py-2.5 font-semibold text-right">Opening</th>
                <th className="px-3.5 py-2.5 font-semibold text-right">Purchased</th>
                <th className="px-3.5 py-2.5 font-semibold text-right">Issued</th>
                <th className="px-3.5 py-2.5 font-semibold text-right">Wastage</th>
                <th className="px-3.5 py-2.5 font-semibold text-right">Closing</th>
                <th className="px-3.5 py-2.5 font-semibold text-right">Stock Value</th>
                <th className="px-3.5 py-2.5 font-semibold">Status &amp; Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map(({ item, sum, status }) => (
                <tr
                  key={item.id}
                  className={
                    status === 'NEGATIVE STOCK'
                      ? 'bg-red-50/40 hover:bg-red-50/70'
                      : 'hover:bg-slate-50/70'
                  }
                >
                  <td className="px-3.5 py-2">
                    <div className="font-medium text-slate-900">{item.name}</div>
                    <div className="text-xs text-slate-500">
                      1 {item.packSize} = {formatQty(item.packQty)} {item.uom}
                      {sum.earliestExpiry ? ` · Exp ${sum.earliestExpiry}` : ''}
                    </div>
                  </td>
                  <td className="px-3.5 py-2 text-xs text-slate-600">{item.category}</td>
                  <td className="px-3.5 py-2 text-right num text-slate-600">{formatQty(sum.opening)}</td>
                  <td className="px-3.5 py-2 text-right num text-slate-600">{formatQty(sum.purchased)}</td>
                  <td className="px-3.5 py-2 text-right num text-slate-600">{formatQty(sum.issued)}</td>
                  <td className="px-3.5 py-2 text-right num text-slate-600">{formatQty(sum.wastage)}</td>
                  <td
                    className={`px-3.5 py-2 text-right num font-semibold ${
                      sum.closing < -1e-6 ? 'text-red-700' : 'text-slate-900'
                    }`}
                  >
                    {formatQty(sum.closing)} {item.uom}
                  </td>
                  <td className="px-3.5 py-2 text-right num font-semibold text-slate-900">
                    {sum.ratePerPack === null ? (
                      <span className="text-red-600 text-xs">RATE MISSING</span>
                    ) : (
                      formatINR(sum.value)
                    )}
                  </td>
                  <td className="px-3.5 py-2 text-xs font-semibold whitespace-nowrap">
                    <div className="flex items-center gap-2">
                      <span
                        className={
                          status === 'NEGATIVE STOCK' || status === 'RATE MISSING'
                            ? 'text-red-600'
                            : status === 'LOW STOCK'
                            ? 'text-amber-700'
                            : status === 'NO ISSUE'
                            ? 'text-slate-500'
                            : 'text-emerald-700'
                        }
                      >
                        {status}
                      </span>
                      <button
                        type="button"
                        onClick={() => setAuditItem(item)}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 font-medium cursor-pointer"
                        title="View exact Opening, Purchase, Stock Out & Wastage ledger for this item"
                      >
                        <Eye className="w-3 h-3" />
                        Audit
                      </button>
                      {status === 'NEGATIVE STOCK' && onReload ? (
                        <button
                          type="button"
                          onClick={() => openFixModal(item, sum.closing)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-red-600 text-white hover:bg-red-700 font-medium cursor-pointer"
                          title="Add missing Opening Stock to clear negative balance"
                        >
                          <Wrench className="w-3 h-3" />
                          Fix Deficit
                        </button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
              {!rows.length ? (
                <tr>
                  <td colSpan={9} className="px-4 py-8 text-center text-slate-400">
                    No matching items found.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>

      {/* Audit Ledger Modal */}
      {auditItem && auditData ? (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-lg max-w-4xl w-full max-h-[85vh] flex flex-col overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-start justify-between gap-4 bg-slate-50">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Stock Ledger Audit · {auditItem.name} ({auditItem.uom})
                </h3>
                {auditData.summary ? (
                  <p className="text-xs text-slate-600 mt-1 num">
                    Opening: <strong>{formatQty(auditData.summary.opening)}</strong> · Purchased:{' '}
                    <strong className="text-emerald-700">+{formatQty(auditData.summary.purchased)}</strong> · Issued:{' '}
                    <strong className="text-amber-700">-{formatQty(auditData.summary.issued)}</strong> · Wastage:{' '}
                    <strong className="text-rose-700">-{formatQty(auditData.summary.wastage)}</strong> · Closing:{' '}
                    <strong className={auditData.summary.closing < -1e-6 ? 'text-red-700' : 'text-teal-800'}>
                      {formatQty(auditData.summary.closing)} {auditItem.uom}
                    </strong>
                  </p>
                ) : null}
              </div>
              <div className="flex items-center gap-2">
                {auditData.summary && auditData.summary.closing < -1e-6 && onReload ? (
                  <button
                    type="button"
                    onClick={() => openFixModal(auditItem, auditData.summary!.closing)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-red-600 text-white text-xs font-semibold hover:bg-red-700 cursor-pointer"
                  >
                    <Wrench className="w-3.5 h-3.5" />
                    Fix Deficit (+Opening)
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => setAuditItem(null)}
                  className="text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>
            <div className="overflow-y-auto flex-1">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 sticky top-0">
                  <tr>
                    <th className="px-3 py-2">Date</th>
                    <th className="px-3 py-2">Type</th>
                    <th className="px-3 py-2">Ref / Slip</th>
                    <th className="px-3 py-2">Vendor / Dept</th>
                    <th className="px-3 py-2 text-right">Entry Qty</th>
                    <th className="px-3 py-2 text-right">Base ({auditItem.uom})</th>
                    <th className="px-3 py-2 text-right">Running Bal</th>
                    <th className="px-3 py-2">Note</th>
                    <th className="px-3 py-2 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {auditData.rows.map((r) => (
                    <tr
                      key={`${r.sub}_${r.id}`}
                      className={r.running < -1e-6 ? 'bg-red-50/35' : ''}
                    >
                      <td className="px-3 py-2 num text-slate-600 whitespace-nowrap">{r.dt}</td>
                      <td className="px-3 py-2 font-semibold">
                        <span
                          className={
                            r.kind === 'OPENING'
                              ? 'text-slate-700'
                              : r.kind === 'PURCHASE'
                              ? 'text-emerald-700'
                              : r.kind === 'ISSUE'
                              ? 'text-amber-700'
                              : 'text-rose-700'
                          }
                        >
                          {r.kind}
                        </span>
                      </td>
                      <td className="px-3 py-2 num text-slate-700">{r.ref}</td>
                      <td className="px-3 py-2 text-slate-700">{r.partyOrDept}</td>
                      <td className="px-3 py-2 text-right num text-slate-600">
                        {formatQty(r.rawQty)} {r.rawUom}
                      </td>
                      <td
                        className={`px-3 py-2 text-right num font-semibold ${
                          r.baseDelta >= 0 ? 'text-emerald-700' : 'text-amber-800'
                        }`}
                      >
                        {r.baseDelta >= 0 ? `+${formatQty(r.baseDelta)}` : formatQty(r.baseDelta)}
                      </td>
                      <td
                        className={`px-3 py-2 text-right num font-bold ${
                          r.running < -1e-6 ? 'text-red-700' : 'text-slate-900'
                        }`}
                      >
                        {formatQty(r.running)}
                      </td>
                      <td className="px-3 py-2 text-slate-500 max-w-[160px] truncate" title={r.note}>
                        {r.note}
                      </td>
                      <td className="px-3 py-2 text-right">
                        {(r.sub === 'issues' || r.sub === 'wastage') && onReload ? (
                          <button
                            type="button"
                            onClick={() =>
                              setConfirmState({
                                open: true,
                                title: `Delete ${r.kind} Entry`,
                                message: `Delete ${r.kind.toLowerCase()} entry on ${r.dt} (${r.ref}: ${formatQty(r.rawQty)} ${r.rawUom}) for ${auditItem.name}?`,
                                onConfirm: async () => {
                                  setConfirmState((s) => ({ ...s, open: false }));
                                  if (requireAdminApproval) {
                                    const ok = await requireAdminApproval(
                                      `Delete ${r.kind} Entry`,
                                      `${auditItem.name} (${r.ref})`
                                    );
                                    if (!ok) return;
                                  }
                                  await removeSubdoc(data.workspace.workspaceId, r.sub, r.id);
                                  notify?.('success', `Deleted ${r.kind.toLowerCase()} entry (${r.ref}).`);
                                  await onReload();
                                },
                              })
                            }
                            className="inline-flex items-center gap-1 text-red-600 hover:text-red-800 font-medium cursor-pointer"
                            title="Delete duplicate or wrong Stock Out / Wastage entry"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            Delete
                          </button>
                        ) : (
                          <span className="text-slate-300">-</span>
                        )}
                      </td>
                    </tr>
                  ))}
                  {auditData.rows.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="px-4 py-8 text-center text-slate-400">
                        No transactions recorded for this item.
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : null}

      {fixTarget ? (
        <div className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveFix}
            className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-5 space-y-3.5"
          >
            <div className="flex items-start justify-between">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Fix Negative Stock · {fixTarget.item.name}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Current deficit is{' '}
                  <strong className="text-red-700 num">
                    {formatQty(fixTarget.closing)} {fixTarget.item.uom}
                  </strong>
                  . Adding missing Opening Stock balances it cleanly.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setFixTarget(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className={labelCls}>Opening Date</label>
                <input
                  type="date"
                  className={inputCls}
                  value={fixDt}
                  onChange={(e) => setFixDt(e.target.value)}
                  required
                />
              </div>
              <div>
                <label className={labelCls}>Qty ({fixTarget.item.uom})</label>
                <input
                  type="number"
                  step="any"
                  min="0.001"
                  className={`${inputCls} num`}
                  value={fixQty}
                  onChange={(e) => setFixQty(e.target.value)}
                  required
                />
              </div>
              <div>
                <label className={labelCls}>Rate / {fixTarget.item.uom} (₹)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  className={`${inputCls} num`}
                  value={fixRate}
                  onChange={(e) => setFixRate(e.target.value)}
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setFixTarget(null)}
                className={btnSecondaryCls}
              >
                Cancel
              </button>
              <button type="submit" disabled={savingFix} className={btnPrimaryCls}>
                {savingFix ? 'Saving...' : 'Save Opening Stock'}
              </button>
            </div>
          </form>
        </div>
      ) : null}
    </div>
  );
}
