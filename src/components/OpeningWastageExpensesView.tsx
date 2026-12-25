import React, { useMemo, useState } from 'react';
import { Building2, CheckCircle2, Download, Pencil, Plus, Search, Store, Trash2, X } from 'lucide-react';
import {
  getStaffDisplayName,
  PACK_TYPES,
  UOM_OPTIONS,
  type StaffSession,
  type TabKey,
  type WorkspaceData,
} from '../types/inventory';
import { clampStr, removeSubdoc, saveSubdoc } from '../services/firestoreService';
import { exportRowsToExcel } from '../utils/sqliteBridge';
import {
  collectItemBrands,
  computeAllStockSummaries,
  computeItemStockSummary,
  fifoPreviewCost,
  formatINR,
  formatQty,
  generateId,
  getLatestItemBaseRate,
  issueBaseQty,
  nextLegacyId,
  normKey,
  nowTimeHm,
  todayStr,
  vendorInvoiceGroups,
  vendorOutstanding,
} from '../utils/fifo';
import {
  btnDangerCls,
  btnPrimaryCls,
  btnSecondaryCls,
  ConfirmDialog,
  inputCls,
  labelCls,
  SectionHeader,
  selectCls,
} from './UiPrimitives';
import { SearchableItemSelect } from './SearchableItemSelect';

export function OpeningWastageExpensesView({
  activeTab,
  data,
  staffSession,
  requireAdminApproval,
  notify,
  onReload,
}: {
  activeTab: TabKey;
  data: WorkspaceData;
  staffSession?: StaffSession;
  requireAdminApproval: (action: string, detail?: string) => Promise<boolean>;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
  onReload: () => Promise<void>;
}) {
  const wsId = data.workspace.workspaceId;
  const today = todayStr();

  const sortedItems = useMemo(
    () => [...data.items].sort((a, b) => a.name.localeCompare(b.name)),
    [data.items]
  );
  const sortedVendors = useMemo(
    () => [...data.suppliers].sort((a, b) => a.name.localeCompare(b.name)),
    [data.suppliers]
  );
  const sortedDepts = useMemo(
    () => [...data.departments].sort((a, b) => a.name.localeCompare(b.name)),
    [data.departments]
  );

  // Opening Stock mode switch (Store FIFO Opening vs Department Opening Stock)
  const [opMode, setOpMode] = useState<'STORE' | 'DEPARTMENT'>('STORE');
  const [opDt, setOpDt] = useState(today);
  const [opItem, setOpItem] = useState('');
  const [opBrand, setOpBrand] = useState('');
  const [opPack, setOpPack] = useState('LOOSE');
  const [opPackQty, setOpPackQty] = useState('1');
  const [opUom, setOpUom] = useState('KG');
  const [opQty, setOpQty] = useState('');
  const [opRate, setOpRate] = useState('0');
  const [opExpiry, setOpExpiry] = useState('');
  const [editingOpId, setEditingOpId] = useState<string | null>(null);
  const [opSearch, setOpSearch] = useState('');

  // Department Opening Stock (physically isolated from Central Store FIFO stock)
  const [dopDt, setDopDt] = useState(today);
  const [dopDept, setDopDept] = useState('');
  const [dopItem, setDopItem] = useState('');
  const [dopBrand, setDopBrand] = useState('');
  const [dopPack, setDopPack] = useState('LOOSE');
  const [dopPackQty, setDopPackQty] = useState('1');
  const [dopUom, setDopUom] = useState('KG');
  const [dopQty, setDopQty] = useState('');
  const [dopRate, setDopRate] = useState('0');
  const [dopExpiry, setDopExpiry] = useState('');
  const [dopNotes, setDopNotes] = useState('');
  const [editingDopId, setEditingDopId] = useState<string | null>(null);
  const [dopDeptFilter, setDopDeptFilter] = useState('ALL');
  const [dopSearch, setDopSearch] = useState('');
  const [dopLimit, setDopLimit] = useState(100);

  // Wastage
  const [wDt, setWDt] = useState(today);
  const [wItem, setWItem] = useState('');
  const [wQty, setWQty] = useState('');
  const [wUnit, setWUnit] = useState('KG');
  const [wReason, setWReason] = useState('');

  // Vendor Payment
  const [vpDt, setVpDt] = useState(today);
  const [vpTime, setVpTime] = useState(() => nowTimeHm());
  const [vpPayMode, setVpPayMode] = useState('CASH');
  const [vpVendor, setVpVendor] = useState('');
  const [vpAmount, setVpAmount] = useState('');
  const [vpRef, setVpRef] = useState('');
  const [vpNote, setVpNote] = useState('');

  // Expense
  const [editingExpId, setEditingExpId] = useState<string | null>(null);
  const [exDt, setExDt] = useState(today);
  const [exCat, setExCat] = useState('TRANSPORT CHARGES');
  const [exCustomCat, setExCustomCat] = useState('');
  const [exDept, setExDept] = useState('');
  const [exDesc, setExDesc] = useState('');
  const [exAmt, setExAmt] = useState('');
  const [exFromDt, setExFromDt] = useState(`${today.slice(0, 7)}-01`);
  const [exToDt, setExToDt] = useState(today);
  const [exFilterDept, setExFilterDept] = useState('ALL');
  const [exFilterSearch, setExFilterSearch] = useState('');

  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    title: string;
    message: string;
    onConfirm: () => void;
  }>({ open: false, title: '', message: '', onConfirm: () => {} });

  const confirmDialog = (
    <ConfirmDialog
      open={confirmState.open}
      title={confirmState.title}
      message={confirmState.message}
      destructive
      confirmLabel="Delete"
      onConfirm={confirmState.onConfirm}
      onCancel={() => setConfirmState((s) => ({ ...s, open: false }))}
    />
  );

  const [opLimit, setOpLimit] = useState(100);
  const [wstLimit, setWstLimit] = useState(100);
  const [vpLimit, setVpLimit] = useState(100);
  const [expLimit, setExpLimit] = useState(100);

  const stockSummaryMap = useMemo(
    () => (activeTab === 'opening_stock' ? computeAllStockSummaries(data) : null),
    [activeTab, data.items, data.openingStock, data.purchases, data.issues, data.wastage, data.stockBaselines]
  );

  const deficitItems = useMemo(() => {
    if (!stockSummaryMap) return [];
    return sortedItems
      .map((it) => ({ item: it, sum: stockSummaryMap.get(normKey(it.name)) }))
      .filter((x) => x.sum && x.sum.closing < -1e-6)
      .map((x) => ({ item: x.item, closing: x.sum!.closing, deficit: Math.abs(x.sum!.closing) }));
  }, [stockSummaryMap, sortedItems]);

  // ==================== OPENING STOCK ====================
  if (activeTab === 'opening_stock') {

    const handleSaveOpening = async (e: React.FormEvent) => {
      e.preventDefault();
      const qty = Number(opQty || 0);
      const rate = Number(opRate || 0);
      const packQty = Number(opPackQty || 1) || 1;
      if (!opItem || qty <= 0) {
        notify('error', 'Select Item and enter positive Qty.');
        return;
      }
      const it = sortedItems.find((i) => normKey(i.name) === normKey(opItem));
      const docId = editingOpId || generateId('op');
      const payload: Record<string, unknown> = {
        dt: opDt,
        item: opItem,
        brand: clampStr(opBrand, 120),
        category: it?.category || 'GENERAL',
        packSize: opPack,
        packQty,
        packCapacityUom: it?.packCapacityUom || opUom,
        uom: opUom,
        unit: opUom,
        qty,
        rate: Math.max(0, rate),
        gst: it?.gst || 0,
        expiryDate: clampStr(opExpiry, 25),
      };
      if (editingOpId) {
        const beforeSum = computeItemStockSummary(opItem, data);
        const simData = {
          ...data,
          openingStock: data.openingStock.map((o) =>
            o.id === editingOpId
              ? {
                  ...o,
                  dt: opDt,
                  item: opItem,
                  packSize: opPack,
                  packQty,
                  packCapacityUom: it?.packCapacityUom || opUom,
                  uom: opUom,
                  unit: opUom,
                  qty,
                  rate: Math.max(0, rate),
                }
              : o
          ),
        };
        const simSum = computeItemStockSummary(opItem, simData);
        if (simSum.closing < -1e-6 && simSum.closing < beforeSum.closing - 1e-6) {
          notify(
            'error',
            `Cannot reduce Opening Stock for ${opItem}: stock already issued/consumed. Reducing it would drop closing stock to ${formatQty(simSum.closing)} ${it?.uom || opUom}.`
          );
          return;
        }
        const ok = await requireAdminApproval('Edit Opening Stock', opItem);
        if (!ok) return;
      }
      if (!editingOpId) payload.legacyId = nextLegacyId(data.openingStock);
      await saveSubdoc(wsId, 'openingStock', docId, payload, Boolean(editingOpId));
      notify('success', editingOpId ? 'Opening stock updated.' : 'Opening stock added.');
      setEditingOpId(null);
      setOpItem('');
      setOpBrand('');
      setOpQty('');
      setOpRate('0');
      setOpExpiry('');
      await onReload();
    };

    const deptOpeningRows = data.departmentOpeningStock || [];
    const deptChoices = (() => {
      const m = new Map<string, string>();
      for (const d of sortedDepts) {
        if (d.name) m.set(normKey(d.name), d.name);
      }
      if (!m.has('MAIN KITCHEN')) m.set('MAIN KITCHEN', 'MAIN KITCHEN');
      return Array.from(m.values()).sort((a, b) => a.localeCompare(b));
    })();

    const resetDopForm = () => {
      setEditingDopId(null);
      setDopItem('');
      setDopBrand('');
      setDopPack('LOOSE');
      setDopPackQty('1');
      setDopUom('KG');
      setDopQty('');
      setDopRate('0');
      setDopExpiry('');
      setDopNotes('');
    };

    const handleSaveDeptOpening = async (e: React.FormEvent) => {
      e.preventDefault();
      const qty = Number(dopQty || 0);
      const rate = Number(dopRate || 0);
      const packQty = Number(dopPackQty || 1) || 1;
      if (!dopDept) {
        notify('error', 'Select a Department first.');
        return;
      }
      if (!dopItem || !Number.isFinite(qty) || qty <= 0) {
        notify('error', 'Select Item and enter positive Qty.');
        return;
      }
      const it = sortedItems.find((i) => normKey(i.name) === normKey(dopItem));
      const docId = editingDopId || generateId('dop');
      const payload: Record<string, unknown> = {
        dt: dopDt || today,
        department: clampStr(dopDept, 120),
        item: clampStr(dopItem, 180),
        brand: clampStr(dopBrand, 120),
        category: clampStr(it?.category || 'GENERAL', 120),
        packSize: clampStr(dopPack || 'LOOSE', 40),
        packQty: packQty > 0 ? packQty : 1,
        packCapacityUom: clampStr(it?.packCapacityUom || dopUom, 40),
        uom: clampStr(dopUom, 40),
        unit: clampStr(dopUom, 40),
        qty,
        rate: Math.max(0, Number.isFinite(rate) ? rate : 0),
        gst: it?.gst || 0,
        expiryDate: clampStr(dopExpiry, 25),
        notes: clampStr(dopNotes, 300),
        createdBy: clampStr(getStaffDisplayName(staffSession) || 'STAFF', 120),
      };
      if (editingDopId) {
        const ok = await requireAdminApproval('Edit Dept Opening Stock', `${dopDept} - ${dopItem}`);
        if (!ok) return;
      } else {
        payload.legacyId = nextLegacyId(deptOpeningRows);
      }
      await saveSubdoc(wsId, 'departmentOpeningStock', docId, payload, Boolean(editingDopId));
      notify(
        'success',
        editingDopId
          ? `Updated opening stock for ${dopDept} (${dopItem}).`
          : `Saved opening stock for ${dopDept} (${dopItem}).`
      );
      resetDopForm();
      await onReload();
    };

    const deptSummaryMap = new Map<string, { name: string; count: number; value: number }>();
    for (const row of deptOpeningRows) {
      const k = normKey(row.department);
      const val = Number(row.qty || 0) * Number(row.rate || 0);
      const cur = deptSummaryMap.get(k);
      if (cur) {
        cur.count += 1;
        cur.value += val;
      } else {
        deptSummaryMap.set(k, { name: row.department, count: 1, value: val });
      }
    }
    const deptSummaryList = Array.from(deptSummaryMap.values()).sort((a, b) =>
      a.name.localeCompare(b.name)
    );
    const totalDeptOpeningValue = deptSummaryList.reduce((acc, s) => acc + s.value, 0);

    return (
      <div className="space-y-6">
        {confirmDialog}
        <SectionHeader
          title="Opening Stock Lots"
          subtitle={
            opMode === 'STORE'
              ? 'Record initial Central Store stock or fix missing opening lot rates for accurate FIFO valuation.'
              : 'Record department-wise opening stock (Indian, South Indian, Chinese, Main Kitchen, Bar, etc.). Kept separate so Central Store stock is never double-counted.'
          }
          actions={
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg border border-slate-200">
              <button
                type="button"
                onClick={() => setOpMode('STORE')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer transition-colors ${
                  opMode === 'STORE'
                    ? 'bg-white text-teal-800 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Store className="w-3.5 h-3.5" />
                Store Opening ({data.openingStock.length})
              </button>
              <button
                type="button"
                onClick={() => setOpMode('DEPARTMENT')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer transition-colors ${
                  opMode === 'DEPARTMENT'
                    ? 'bg-white text-teal-800 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Building2 className="w-3.5 h-3.5" />
                Department Opening ({deptOpeningRows.length})
              </button>
            </div>
          }
        />

        {opMode === 'DEPARTMENT' ? (() => {
          const q = dopSearch.trim().toLowerCase();
          const filteredDop = [...deptOpeningRows]
            .filter((row) => {
              if (dopDeptFilter !== 'ALL' && normKey(row.department) !== normKey(dopDeptFilter)) {
                return false;
              }
              if (!q) return true;
              return (
                row.item.toLowerCase().includes(q) ||
                row.department.toLowerCase().includes(q) ||
                row.dt.toLowerCase().includes(q) ||
                (row.brand || '').toLowerCase().includes(q) ||
                (row.notes || '').toLowerCase().includes(q)
              );
            })
            .sort((a, b) => (a.dt > b.dt ? -1 : a.dt < b.dt ? 1 : (b.legacyId || 0) - (a.legacyId || 0)));

          return (
            <div className="space-y-5">
              <div className="bg-teal-50/60 border border-teal-200 rounded-lg px-4 py-2.5 text-xs text-teal-950 flex flex-wrap items-center justify-between gap-2">
                <span>
                  <strong>Separate Department Inventory:</strong> Stock entered here belongs to the individual department (e.g. Indian Kitchen, Bar, Main Kitchen) and does <strong>not</strong> inflate Central Store closing stock.
                </span>
                <span className="font-bold num text-teal-900">
                  Total Dept Opening Value: {formatINR(totalDeptOpeningValue)}
                </span>
              </div>

              {deptSummaryList.length > 0 ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                  <button
                    type="button"
                    onClick={() => setDopDeptFilter('ALL')}
                    className={`text-left rounded-lg border p-3 cursor-pointer transition-colors ${
                      dopDeptFilter === 'ALL'
                        ? 'bg-teal-700 text-white border-teal-700'
                        : 'bg-white text-slate-900 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    <div className={`text-[11px] font-semibold ${dopDeptFilter === 'ALL' ? 'text-teal-100' : 'text-slate-500'}`}>
                      ALL DEPARTMENTS
                    </div>
                    <div className="text-sm font-bold num mt-0.5">{formatINR(totalDeptOpeningValue)}</div>
                    <div className={`text-[11px] num ${dopDeptFilter === 'ALL' ? 'text-teal-100' : 'text-slate-500'}`}>
                      {deptOpeningRows.length} lot(s)
                    </div>
                  </button>
                  {deptSummaryList.map((s) => {
                    const active = normKey(dopDeptFilter) === normKey(s.name);
                    return (
                      <button
                        key={s.name}
                        type="button"
                        onClick={() => setDopDeptFilter(active ? 'ALL' : s.name)}
                        className={`text-left rounded-lg border p-3 cursor-pointer transition-colors ${
                          active
                            ? 'bg-teal-700 text-white border-teal-700'
                            : 'bg-white text-slate-900 border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        <div className={`text-[11px] font-semibold truncate ${active ? 'text-teal-100' : 'text-slate-500'}`} title={s.name}>
                          {s.name}
                        </div>
                        <div className="text-sm font-bold num mt-0.5">{formatINR(s.value)}</div>
                        <div className={`text-[11px] num ${active ? 'text-teal-100' : 'text-slate-500'}`}>
                          {s.count} lot(s)
                        </div>
                      </button>
                    );
                  })}
                </div>
              ) : null}

              <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                <form onSubmit={handleSaveDeptOpening} className="bg-white border border-slate-200 rounded-lg p-5 h-fit space-y-3">
                  <h2 className="text-sm font-semibold text-slate-900">
                    {editingDopId ? 'Edit Dept Opening Stock' : 'Add Dept Opening Stock'}
                  </h2>
                  <div>
                    <label className={labelCls}>Department *</label>
                    <select className={selectCls} value={dopDept} onChange={(e) => setDopDept(e.target.value)}>
                      <option value="">Select Department</option>
                      {deptChoices.map((d) => (
                        <option key={d} value={d}>{d}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className={labelCls}>Date</label>
                    <input type="date" className={inputCls} value={dopDt} onChange={(e) => setDopDt(e.target.value)} />
                  </div>
                  <div>
                    <label className={labelCls}>Item *</label>
                    <SearchableItemSelect
                      items={sortedItems}
                      value={dopItem}
                      placeholder="Search & select item..."
                      onSelect={(nm) => {
                        setDopItem(nm);
                        const it = sortedItems.find((i) => normKey(i.name) === normKey(nm));
                        if (it) {
                          setDopPack(it.packSize || 'LOOSE');
                          setDopPackQty(String(it.packQty || 1));
                          setDopUom(it.packSize !== 'LOOSE' ? it.packSize : it.uom);
                        }
                        const latest = getLatestItemBaseRate(nm, data);
                        if (latest.ratePerBase > 0) {
                          const pq = it && it.packSize !== 'LOOSE' ? Math.max(1, Number(it.packQty || 1)) : 1;
                          setDopRate(String(Number((latest.ratePerBase * pq).toFixed(2))));
                        }
                        const choices = collectItemBrands(nm, data);
                        setDopBrand(choices.length === 1 ? choices[0] : it?.brand || '');
                      }}
                    />
                  </div>
                  {(() => {
                    const brandChoices = dopItem ? collectItemBrands(dopItem, data) : [];
                    return (
                      <div>
                        <label className={labelCls}>Brand (Optional)</label>
                        <input
                          type="text"
                          list="dop-brand-list"
                          className={inputCls}
                          value={dopBrand}
                          onChange={(e) => setDopBrand(e.target.value)}
                          placeholder="e.g. AMUL, FORTUNE"
                          maxLength={120}
                        />
                        <datalist id="dop-brand-list">
                          {brandChoices.map((b) => (
                            <option key={b} value={b} />
                          ))}
                        </datalist>
                      </div>
                    );
                  })()}
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className={labelCls}>Pack</label>
                      <select className={selectCls} value={dopPack} onChange={(e) => setDopPack(e.target.value)}>
                        {PACK_TYPES.map((p) => <option key={p} value={p}>{p}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className={labelCls}>Conv Qty</label>
                      <input type="number" step="any" className={`${inputCls} num`} value={dopPackQty} onChange={(e) => setDopPackQty(e.target.value)} />
                    </div>
                    <div>
                      <label className={labelCls}>UOM</label>
                      <select className={selectCls} value={dopUom} onChange={(e) => setDopUom(e.target.value)}>
                        {UOM_OPTIONS.map((u) => <option key={u} value={u}>{u}</option>)}
                      </select>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className={labelCls}>Quantity *</label>
                      <input type="number" step="any" className={`${inputCls} num`} value={dopQty} onChange={(e) => setDopQty(e.target.value)} />
                    </div>
                    <div>
                      <label className={labelCls}>Rate per Unit (₹)</label>
                      <input type="number" step="0.01" className={`${inputCls} num`} value={dopRate} onChange={(e) => setDopRate(e.target.value)} />
                    </div>
                  </div>
                  <div>
                    <label className={labelCls}>Expiry Date (Optional)</label>
                    <input type="date" className={inputCls} value={dopExpiry} onChange={(e) => setDopExpiry(e.target.value)} />
                  </div>
                  <div>
                    <label className={labelCls}>Note (Optional)</label>
                    <input
                      type="text"
                      className={inputCls}
                      value={dopNotes}
                      onChange={(e) => setDopNotes(e.target.value)}
                      placeholder="e.g. Shift handover / fridge count"
                      maxLength={300}
                    />
                  </div>
                  <div className="flex gap-2">
                    <button type="submit" className={btnPrimaryCls}>
                      <Plus className="w-4 h-4" /> {editingDopId ? 'Update' : 'Save Dept Opening'}
                    </button>
                    {editingDopId ? (
                      <button type="button" onClick={resetDopForm} className={btnSecondaryCls}>
                        Cancel
                      </button>
                    ) : null}
                  </div>
                </form>

                <div className="lg:col-span-2 bg-white border border-slate-200 rounded-lg overflow-hidden">
                  <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2.5">
                    <div className="text-sm font-semibold text-slate-900">
                      Department Opening Stock ({filteredDop.length})
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        className={`${selectCls} w-44 py-1.5 text-xs`}
                        value={dopDeptFilter}
                        onChange={(e) => setDopDeptFilter(e.target.value)}
                      >
                        <option value="ALL">All Departments</option>
                        {deptChoices.map((d) => (
                          <option key={d} value={d}>{d}</option>
                        ))}
                      </select>
                      <div className="relative sm:w-52">
                        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
                        <input
                          type="text"
                          className={`${inputCls} pl-8 pr-7 py-1.5 text-xs`}
                          value={dopSearch}
                          onChange={(e) => setDopSearch(e.target.value)}
                          placeholder="Search item, dept..."
                        />
                        {dopSearch ? (
                          <button
                            type="button"
                            onClick={() => setDopSearch('')}
                            className="absolute right-2 top-2 text-slate-400 hover:text-slate-700 cursor-pointer"
                            title="Clear search"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        ) : null}
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          exportRowsToExcel(
                            `dept_opening_stock_${today}.xlsx`,
                            ['Date', 'Department', 'Item', 'Brand', 'Pack', 'Qty', 'UOM', 'Rate (₹)', 'Value (₹)', 'Expiry', 'Note'],
                            filteredDop.map((r) => [
                              r.dt,
                              r.department,
                              r.item,
                              r.brand || '',
                              r.packSize || 'LOOSE',
                              r.qty,
                              r.uom || r.unit || '',
                              r.rate,
                              Number((r.qty * r.rate).toFixed(2)),
                              r.expiryDate || '',
                              r.notes || '',
                            ])
                          );
                        }}
                        className={`${btnSecondaryCls} py-1.5 px-2.5 text-xs`}
                      >
                        <Download className="w-3.5 h-3.5" /> Excel
                      </button>
                    </div>
                  </div>
                  <div className="overflow-x-auto max-h-[540px]">
                    <table className="w-full text-sm text-left">
                      <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600 sticky top-0">
                        <tr>
                          <th className="px-3 py-2">Date</th>
                          <th className="px-3 py-2">Department</th>
                          <th className="px-3 py-2">Item</th>
                          <th className="px-3 py-2 text-right">Qty</th>
                          <th className="px-3 py-2 text-right">Rate / Value</th>
                          <th className="px-3 py-2 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {filteredDop.length === 0 ? (
                          <tr>
                            <td colSpan={6} className="px-4 py-8 text-center text-sm text-slate-500">
                              No department opening stock entries yet. Use the form on the left to record initial stock inside any department.
                            </td>
                          </tr>
                        ) : (
                          filteredDop.slice(0, dopLimit).map((row) => (
                            <tr key={row.id} className="hover:bg-slate-50/70">
                              <td className="px-3 py-2 num text-slate-600 whitespace-nowrap">{row.dt}</td>
                              <td className="px-3 py-2 font-semibold text-teal-800 whitespace-nowrap">{row.department}</td>
                              <td className="px-3 py-2 font-medium text-slate-900">
                                <div>{row.item}</div>
                                {row.brand || row.notes ? (
                                  <div className="text-[11px] font-normal text-slate-500">
                                    {[row.brand, row.notes].filter(Boolean).join(' · ')}
                                  </div>
                                ) : null}
                              </td>
                              <td className="px-3 py-2 text-right num whitespace-nowrap">
                                {formatQty(row.qty)} {row.uom || row.unit}
                              </td>
                              <td className="px-3 py-2 text-right num whitespace-nowrap">
                                <div>{formatINR(row.rate)}</div>
                                <div className="text-[11px] text-slate-500">
                                  Val: {formatINR(row.qty * row.rate)}
                                </div>
                              </td>
                              <td className="px-3 py-2 text-right whitespace-nowrap space-x-2">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingDopId(row.id);
                                    setDopDt(row.dt);
                                    setDopDept(row.department);
                                    setDopItem(row.item);
                                    setDopBrand(row.brand || '');
                                    setDopPack(row.packSize || 'LOOSE');
                                    setDopPackQty(String(row.packQty || 1));
                                    setDopUom(row.uom || row.unit || 'NOS');
                                    setDopQty(String(row.qty));
                                    setDopRate(String(row.rate));
                                    setDopExpiry(row.expiryDate || '');
                                    setDopNotes(row.notes || '');
                                  }}
                                  className="text-xs font-medium text-teal-700 hover:underline cursor-pointer"
                                >
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setConfirmState({
                                      open: true,
                                      title: 'Delete Dept Opening Stock',
                                      message: `Delete opening stock entry for ${row.item} (${row.department})?`,
                                      onConfirm: async () => {
                                        setConfirmState((s) => ({ ...s, open: false }));
                                        const ok = await requireAdminApproval(
                                          'Delete Dept Opening Stock',
                                          `${row.department} - ${row.item}`
                                        );
                                        if (!ok) return;
                                        await removeSubdoc(wsId, 'departmentOpeningStock', row.id);
                                        notify('success', 'Department opening stock deleted.');
                                        await onReload();
                                      },
                                    })
                                  }
                                  className="text-xs font-medium text-red-600 hover:underline cursor-pointer"
                                >
                                  Delete
                                </button>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                  {filteredDop.length > dopLimit ? (
                    <div className="px-4 py-2.5 border-t border-slate-200 bg-slate-50 flex items-center justify-between text-xs text-slate-600">
                      <span>Showing {Math.min(dopLimit, filteredDop.length)} of {filteredDop.length} records</span>
                      <div className="flex gap-2">
                        <button type="button" onClick={() => setDopLimit((n) => n + 100)} className="font-semibold text-teal-700 hover:underline cursor-pointer">Show More (+100)</button>
                        <button type="button" onClick={() => setDopLimit(filteredDop.length)} className="font-medium text-slate-600 hover:underline cursor-pointer">Show All</button>
                      </div>
                    </div>
                  ) : null}
                </div>
              </div>
            </div>
          );
        })() : (
        <>
        {deficitItems.length > 0 ? (
          <div className="bg-red-50 border border-red-200 rounded-lg p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm font-semibold text-red-900">
                Negative Stock Deficit Detected ({deficitItems.length} item{deficitItems.length > 1 ? 's' : ''})
              </div>
              <div className="text-xs text-red-700">
                Issued/Wastage exceeded Opening + Purchases. Click &quot;Fill Deficit&quot; to add missing Opening Stock, or remove duplicate Stock Out entries.
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {deficitItems.slice(0, 12).map(({ item: it, closing, deficit }) => (
                <button
                  key={it.id}
                  type="button"
                  onClick={() => {
                    const latest = getLatestItemBaseRate(it.name, data);
                    setEditingOpId(null);
                    setOpItem(it.name);
                    setOpBrand(it.brand || '');
                    setOpPack('LOOSE');
                    setOpPackQty('1');
                    setOpUom(it.uom || 'NOS');
                    setOpQty(String(Number(deficit.toFixed(3))));
                    setOpRate(String(Number((latest.ratePerBase || 0).toFixed(2))));
                    notify('info', `Pre-filled ${formatQty(deficit)} ${it.uom} for ${it.name}. Verify date/rate and click Save Opening Stock.`);
                  }}
                  className="px-2.5 py-1.5 rounded-md bg-white border border-red-300 hover:bg-red-100 text-xs text-red-900 flex items-center gap-2 cursor-pointer"
                >
                  <span className="font-semibold">{it.name}</span>
                  <span className="num text-red-700 font-bold">
                    {formatQty(closing)} {it.uom}
                  </span>
                  <span className="text-teal-700 font-semibold">+ Fill {formatQty(deficit)}</span>
                </button>
              ))}
            </div>
          </div>
        ) : null}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <form onSubmit={handleSaveOpening} className="bg-white border border-slate-200 rounded-lg p-5 h-fit space-y-3">
            <h2 className="text-sm font-semibold text-slate-900">
              {editingOpId ? 'Edit Opening Lot' : 'Add Opening Stock'}
            </h2>
            <div>
              <label className={labelCls}>Date</label>
              <input type="date" className={inputCls} value={opDt} onChange={(e) => setOpDt(e.target.value)} />
            </div>
            <div>
              <label className={labelCls}>Item *</label>
              <SearchableItemSelect
                items={sortedItems}
                value={opItem}
                placeholder="Search & select item..."
                onSelect={(nm) => {
                  setOpItem(nm);
                  const it = sortedItems.find((i) => normKey(i.name) === normKey(nm));
                  if (it) {
                    setOpPack(it.packSize || 'LOOSE');
                    setOpPackQty(String(it.packQty || 1));
                    setOpUom(it.packSize !== 'LOOSE' ? it.packSize : it.uom);
                  }
                  const choices = collectItemBrands(nm, data);
                  setOpBrand(choices.length === 1 ? choices[0] : it?.brand || '');
                }}
              />
            </div>
            {(() => {
              const brandChoices = opItem ? collectItemBrands(opItem, data) : [];
              return (
                <div>
                  <label className={labelCls}>Brand (Optional)</label>
                  <input
                    type="text"
                    list="op-brand-list"
                    className={inputCls}
                    value={opBrand}
                    onChange={(e) => setOpBrand(e.target.value)}
                    placeholder="e.g. AMUL, MILKY MIST"
                    maxLength={120}
                  />
                  <datalist id="op-brand-list">
                    {brandChoices.map((b) => (
                      <option key={b} value={b} />
                    ))}
                  </datalist>
                  {brandChoices.length > 0 ? (
                    <div className="flex flex-wrap gap-1 mt-1">
                      {brandChoices.map((b) => (
                        <button
                          key={b}
                          type="button"
                          onClick={() => setOpBrand(b)}
                          className={`px-1.5 py-0.5 text-[10px] font-medium rounded border cursor-pointer ${
                            normKey(opBrand) === normKey(b)
                              ? 'bg-teal-700 text-white border-teal-700'
                              : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                          }`}
                        >
                          {b}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              );
            })()}
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className={labelCls}>Pack</label>
                <select className={selectCls} value={opPack} onChange={(e) => setOpPack(e.target.value)}>
                  {PACK_TYPES.map((p) => <option key={p} value={p}>{p}</option>)}
                </select>
              </div>
              <div>
                <label className={labelCls}>Conv Qty</label>
                <input type="number" step="any" className={`${inputCls} num`} value={opPackQty} onChange={(e) => setOpPackQty(e.target.value)} />
              </div>
              <div>
                <label className={labelCls}>UOM</label>
                <select className={selectCls} value={opUom} onChange={(e) => setOpUom(e.target.value)}>
                  {UOM_OPTIONS.map((u) => <option key={u} value={u}>{u}</option>)}
                </select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Quantity *</label>
                <input type="number" step="any" className={`${inputCls} num`} value={opQty} onChange={(e) => setOpQty(e.target.value)} />
              </div>
              <div>
                <label className={labelCls}>Rate per Unit (₹)</label>
                <input type="number" step="0.01" className={`${inputCls} num`} value={opRate} onChange={(e) => setOpRate(e.target.value)} />
              </div>
            </div>
            <div>
              <label className={labelCls}>Expiry Date (Optional)</label>
              <input type="date" className={inputCls} value={opExpiry} onChange={(e) => setOpExpiry(e.target.value)} />
            </div>
            <div className="flex gap-2">
              <button type="submit" className={btnPrimaryCls}>
                <Plus className="w-4 h-4" /> {editingOpId ? 'Update' : 'Save Opening Stock'}
              </button>
              {editingOpId ? (
                <button
                  type="button"
                  onClick={() => {
                    setEditingOpId(null);
                    setOpItem('');
                    setOpBrand('');
                    setOpQty('');
                    setOpRate('0');
                    setOpExpiry('');
                  }}
                  className={btnSecondaryCls}
                >
                  Cancel
                </button>
              ) : null}
            </div>
          </form>

          {(() => {
            const q = opSearch.trim().toLowerCase();
            const filteredOp = [...data.openingStock]
              .filter((op) => {
                if (!q) return true;
                if (q === 'missing') return !(op.rate > 0);
                return (
                  op.item.toLowerCase().includes(q) ||
                  op.dt.toLowerCase().includes(q) ||
                  (op.category || '').toLowerCase().includes(q) ||
                  (op.brand || '').toLowerCase().includes(q)
                );
              })
              .sort((a, b) => (a.dt > b.dt ? -1 : 1));
            return (
              <div className="lg:col-span-2 bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
                  <div className="text-sm font-semibold text-slate-900">
                    Opening Stock Records (
                    {q ? `${filteredOp.length} / ${data.openingStock.length}` : data.openingStock.length})
                  </div>
                  <div className="relative sm:w-64">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
                    <input
                      type="text"
                      className={`${inputCls} pl-8 pr-7 py-1.5 text-xs`}
                      value={opSearch}
                      onChange={(e) => setOpSearch(e.target.value)}
                      placeholder="Search item, date, or MISSING..."
                    />
                    {opSearch ? (
                      <button
                        type="button"
                        onClick={() => setOpSearch('')}
                        className="absolute right-2 top-2 text-slate-400 hover:text-slate-700 cursor-pointer"
                        title="Clear search"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    ) : null}
                  </div>
                </div>
                <div className="overflow-x-auto max-h-[540px]">
                  <table className="w-full text-sm text-left">
                    <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600 sticky top-0">
                      <tr>
                        <th className="px-3.5 py-2">Date</th>
                        <th className="px-3.5 py-2">Item</th>
                        <th className="px-3.5 py-2 text-right">Qty</th>
                        <th className="px-3.5 py-2 text-right">Rate</th>
                        <th className="px-3.5 py-2 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredOp.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="px-4 py-8 text-center text-sm text-slate-500">
                            No opening stock records match &quot;{opSearch}&quot;.
                          </td>
                        </tr>
                      ) : (
                        filteredOp.slice(0, opLimit).map((op) => (
                          <tr key={op.id}>
                        <td className="px-3.5 py-2 num text-slate-600">{op.dt}</td>
                        <td className="px-3.5 py-2 font-medium text-slate-900">
                          <div>{op.item}</div>
                          {op.brand ? (
                            <div className="text-[11px] font-normal text-slate-500">{op.brand}</div>
                          ) : null}
                        </td>
                        <td className="px-3.5 py-2 text-right num">
                          {formatQty(op.qty)} {op.uom || op.unit}
                        </td>
                        <td className="px-3.5 py-2 text-right num">
                          {op.rate > 0 ? formatINR(op.rate) : <span className="text-red-600 text-xs">MISSING</span>}
                        </td>
                        <td className="px-3.5 py-2 text-right whitespace-nowrap space-x-2">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingOpId(op.id);
                              setOpDt(op.dt);
                              setOpItem(op.item);
                              setOpBrand(op.brand || '');
                              setOpPack(op.packSize || 'LOOSE');
                              setOpPackQty(String(op.packQty || 1));
                              setOpUom(op.uom || op.unit || 'NOS');
                              setOpQty(String(op.qty));
                              setOpRate(String(op.rate));
                              setOpExpiry(op.expiryDate || '');
                            }}
                            className="text-xs font-medium text-teal-700 hover:underline cursor-pointer"
                          >
                            Edit Rate
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setConfirmState({
                                open: true,
                                title: 'Delete Opening Stock',
                                message: `Delete opening stock entry for ${op.item}?`,
                                onConfirm: async () => {
                                  setConfirmState((s) => ({ ...s, open: false }));
                                  const beforeSum = computeItemStockSummary(op.item, data);
                                  const simSum = computeItemStockSummary(op.item, {
                                    ...data,
                                    openingStock: data.openingStock.filter((o) => o.id !== op.id),
                                  });
                                  if (simSum.closing < -1e-6 && simSum.closing < beforeSum.closing - 1e-6) {
                                    const itMaster = sortedItems.find((x) => normKey(x.name) === normKey(op.item));
                                    notify(
                                      'error',
                                      `Cannot delete Opening Stock for ${op.item}: already used by Stock Out / Wastage (would drop closing stock to ${formatQty(simSum.closing)} ${itMaster?.uom || ''}).`
                                    );
                                    return;
                                  }
                                  const ok = await requireAdminApproval('Delete Opening Stock', op.item);
                                  if (!ok) return;
                                  await removeSubdoc(wsId, 'openingStock', op.id);
                                  notify('success', 'Opening stock deleted.');
                                  await onReload();
                                },
                              })
                            }
                            className="text-xs font-medium text-red-600 hover:underline cursor-pointer"
                          >
                            Delete
                          </button>
                        </td>
                      </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
                {filteredOp.length > opLimit ? (
                  <div className="px-4 py-2.5 border-t border-slate-200 bg-slate-50 flex items-center justify-between text-xs text-slate-600">
                    <span>Showing {Math.min(opLimit, filteredOp.length)} of {filteredOp.length} records</span>
                    <div className="flex gap-2">
                      <button type="button" onClick={() => setOpLimit((n) => n + 100)} className="font-semibold text-teal-700 hover:underline cursor-pointer">Show More (+100)</button>
                      <button type="button" onClick={() => setOpLimit(filteredOp.length)} className="font-medium text-slate-600 hover:underline cursor-pointer">Show All</button>
                    </div>
                  </div>
                ) : null}
              </div>
            );
          })()}
        </div>
        </>
        )}
      </div>
    );
  }

  // ==================== WASTAGE ====================
  if (activeTab === 'wastage') {
    const selectedMaster = sortedItems.find((i) => normKey(i.name) === normKey(wItem));
    const overallSum = wItem ? computeItemStockSummary(wItem, data) : null;
    const asOfSum = wItem && wDt ? computeItemStockSummary(wItem, data, wDt) : overallSum;
    const effectiveAvail = Math.max(0, overallSum?.closing || 0);
    const estCost =
      wItem && Number(wQty || 0) > 0
        ? fifoPreviewCost(wItem, issueBaseQty(selectedMaster, Number(wQty), wUnit), wDt, data).cost
        : 0;

    const handleSaveWastage = async (e: React.FormEvent) => {
      e.preventDefault();
      const q = Number(wQty || 0);
      if (!wItem || q <= 0) {
        notify('error', 'Select Item and positive quantity.');
        return;
      }
      const baseNeed = issueBaseQty(selectedMaster, q, wUnit);
      const uomLabel = selectedMaster?.uom || wUnit;
      if (effectiveAvail <= 1e-6) {
        notify(
          'error',
          `Cannot save wastage for ${wItem}: available closing stock is ${formatQty(overallSum?.closing || 0)} ${uomLabel}.`
        );
        return;
      }
      if (baseNeed > effectiveAvail + 1e-6) {
        notify(
          'error',
          `Insufficient stock for wastage of ${wItem}. Requested: ${formatQty(baseNeed)} ${uomLabel}, Available Closing: ${formatQty(effectiveAvail)} ${uomLabel}.`
        );
        return;
      }
      await saveSubdoc(wsId, 'wastage', generateId('wst'), {
        legacyId: nextLegacyId(data.wastage),
        dt: wDt,
        item: wItem,
        qty: q,
        unit: wUnit,
        reason: clampStr(wReason || 'Spoilage / Wastage', 300),
        amount: estCost,
      });
      notify('success', `Wastage logged (${formatINR(estCost)}).`);
      setWItem('');
      setWQty('');
      setWReason('');
      await onReload();
    };

    return (
      <div className="space-y-6">
        {confirmDialog}
        <SectionHeader title="Wastage & Spoilage" subtitle="Deduct spoiled or expired items from stock with automatic FIFO valuation." />
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <form onSubmit={handleSaveWastage} className="bg-white border border-slate-200 rounded-lg p-5 h-fit space-y-3">
            <h2 className="text-sm font-semibold text-slate-900">Record Wastage</h2>
            <div>
              <label className={labelCls}>Date</label>
              <input type="date" className={inputCls} value={wDt} onChange={(e) => setWDt(e.target.value)} />
            </div>
            <div>
              <label className={labelCls}>Item *</label>
              <SearchableItemSelect
                items={sortedItems}
                value={wItem}
                placeholder="Type any words to search item..."
                onSelect={(nm) => {
                  setWItem(nm);
                  const it = sortedItems.find((i) => normKey(i.name) === normKey(nm));
                  if (it) setWUnit(it.uom || 'NOS');
                }}
              />
            </div>
            {overallSum ? (
              (() => {
                const dateSum = asOfSum || overallSum;
                const differs =
                  Math.abs(overallSum.closing - dateSum.closing) > 1e-6 ||
                  Math.abs(overallSum.purchased - dateSum.purchased) > 1e-6;
                return (
                  <div
                    className={`rounded-md border px-3 py-2 text-xs space-y-1 ${
                      dateSum.closing <= 1e-6
                        ? 'bg-red-50 border-red-200 text-red-800'
                        : 'bg-slate-50 border-slate-200 text-slate-700'
                    }`}
                  >
                    <div>
                      On <strong className="num">{wDt}</strong> — Opening:{' '}
                      <strong className="num">{formatQty(dateSum.opening)}</strong> · Purchase:{' '}
                      <strong className="num">+{formatQty(dateSum.purchased)}</strong> · Issued:{' '}
                      <strong className="num">-{formatQty(dateSum.issued + dateSum.wastage)}</strong> · Closing:{' '}
                      <strong className="num">{formatQty(dateSum.closing)} {selectedMaster?.uom}</strong>
                    </div>
                    {differs ? (
                      <div className="text-[11px] text-amber-800">
                        Current Total Closing (All Dates):{' '}
                        <strong className="num">{formatQty(overallSum.closing)} {selectedMaster?.uom}</strong>{' '}
                        (includes purchases/entries after {wDt}).
                      </div>
                    ) : null}
                  </div>
                );
              })()
            ) : null}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Quantity *</label>
                <input type="number" step="any" className={`${inputCls} num`} value={wQty} onChange={(e) => setWQty(e.target.value)} />
              </div>
              <div>
                <label className={labelCls}>Unit</label>
                <select className={selectCls} value={wUnit} onChange={(e) => setWUnit(e.target.value)}>
                  {UOM_OPTIONS.map((u) => <option key={u} value={u}>{u}</option>)}
                </select>
              </div>
            </div>
            <div>
              <label className={labelCls}>Reason</label>
              <input type="text" className={inputCls} value={wReason} onChange={(e) => setWReason(e.target.value)} placeholder="Expired / Damaged" />
            </div>
            <div className="text-xs text-slate-600">
              Estimated FIFO Loss: <strong className="num text-red-700">{formatINR(estCost)}</strong>
            </div>
            <button type="submit" className={btnPrimaryCls}>Save Wastage</button>
          </form>

          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 text-sm font-semibold text-slate-900">
              Wastage History ({data.wastage.length})
            </div>
            <div className="overflow-x-auto max-h-[500px]">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600 sticky top-0">
                  <tr>
                    <th className="px-3.5 py-2">Date</th>
                    <th className="px-3.5 py-2">Item</th>
                    <th className="px-3.5 py-2 text-right">Qty</th>
                    <th className="px-3.5 py-2">Reason</th>
                    <th className="px-3.5 py-2 text-right">Loss</th>
                    <th className="px-3.5 py-2 text-right">Delete</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {[...data.wastage]
                    .sort((a, b) => (a.dt > b.dt ? -1 : 1))
                    .slice(0, wstLimit)
                    .map((w) => (
                      <tr key={w.id}>
                        <td className="px-3.5 py-2 num text-slate-600">{w.dt}</td>
                        <td className="px-3.5 py-2 font-medium text-slate-900">{w.item}</td>
                        <td className="px-3.5 py-2 text-right num">{formatQty(w.qty)} {w.unit}</td>
                        <td className="px-3.5 py-2 text-xs text-slate-600">{w.reason}</td>
                        <td className="px-3.5 py-2 text-right num text-red-700 font-semibold">{formatINR(w.amount)}</td>
                        <td className="px-3.5 py-2 text-right">
                          <button
                            type="button"
                            onClick={() =>
                              setConfirmState({
                                open: true,
                                title: 'Delete Wastage Entry',
                                message: `Delete wastage entry for ${w.item}?`,
                                onConfirm: async () => {
                                  setConfirmState((s) => ({ ...s, open: false }));
                                  const ok = await requireAdminApproval('Delete Wastage', w.item);
                                  if (!ok) return;
                                  await removeSubdoc(wsId, 'wastage', w.id);
                                  notify('success', 'Deleted wastage entry.');
                                  await onReload();
                                },
                              })
                            }
                            className={btnDangerCls}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
            {data.wastage.length > wstLimit ? (
              <div className="px-4 py-2.5 border-t border-slate-200 bg-slate-50 flex items-center justify-between text-xs text-slate-600">
                <span>Showing {Math.min(wstLimit, data.wastage.length)} of {data.wastage.length} entries</span>
                <div className="flex gap-2">
                  <button type="button" onClick={() => setWstLimit((n) => n + 100)} className="font-semibold text-teal-700 hover:underline cursor-pointer">Show More (+100)</button>
                  <button type="button" onClick={() => setWstLimit(data.wastage.length)} className="font-medium text-slate-600 hover:underline cursor-pointer">Show All</button>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  // ==================== VENDOR PAYMENTS ====================
  if (activeTab === 'vendor_payments') {
    const currentOut = vpVendor ? vendorOutstanding(vpVendor, data) : 0;

    const handlePay = async (e: React.FormEvent) => {
      e.preventDefault();
      const amt = Number(vpAmount || 0);
      if (!vpVendor || amt <= 0) {
        notify('error', 'Select Vendor and positive Payment Amount.');
        return;
      }
      await saveSubdoc(wsId, 'vendorTransactions', generateId('vtx'), {
        legacyId: nextLegacyId(data.vendorTransactions),
        dt: vpDt,
        payTime: clampStr(vpTime || nowTimeHm(), 20),
        vendor: vpVendor,
        type: 'PAYMENT',
        payMode: clampStr(vpPayMode || 'CASH', 40),
        reference: clampStr(vpRef, 120),
        amount: amt,
        note: clampStr(vpNote, 300),
      });
      notify(
        'success',
        `Payment ${formatINR(amt)} (${vpPayMode} · ${vpDt} ${vpTime || nowTimeHm()}) recorded for ${vpVendor}.`
      );
      setVpAmount('');
      setVpRef('');
      setVpNote('');
      setVpTime(nowTimeHm());
      await onReload();
    };

    return (
      <div className="space-y-6">
        {confirmDialog}
        <SectionHeader title="Vendor Payments" subtitle="Settle credit invoices and track supplier outstanding balances." />
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <form onSubmit={handlePay} className="bg-white border border-slate-200 rounded-lg p-5 h-fit space-y-3">
            <h2 className="text-sm font-semibold text-slate-900">Record Payment</h2>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className={labelCls}>Payment Date *</label>
                <input type="date" className={inputCls} value={vpDt} onChange={(e) => setVpDt(e.target.value)} />
              </div>
              <div>
                <label className={labelCls}>Payment Time *</label>
                <input type="time" className={`${inputCls} num`} value={vpTime} onChange={(e) => setVpTime(e.target.value)} />
              </div>
            </div>
            <div>
              <label className={labelCls}>Payment Mode *</label>
              <select className={selectCls} value={vpPayMode} onChange={(e) => setVpPayMode(e.target.value)}>
                <option value="CASH">CASH</option>
                <option value="UPI">UPI</option>
                <option value="NET BANKING">NET BANKING</option>
                <option value="CARD">CARD</option>
                <option value="CHEQUE">CHEQUE</option>
              </select>
            </div>
            <div>
              <label className={labelCls}>Vendor *</label>
              <select className={selectCls} value={vpVendor} onChange={(e) => setVpVendor(e.target.value)}>
                <option value="">Select Vendor</option>
                {sortedVendors.map((v) => <option key={v.id} value={v.name}>{v.name}</option>)}
              </select>
            </div>
            {vpVendor ? (
              <div className="flex items-center justify-between bg-slate-50 border border-slate-200 rounded px-3 py-2 text-xs">
                <span>Outstanding: <strong className="num text-amber-700">{formatINR(currentOut)}</strong></span>
                {currentOut > 0 ? (
                  <button
                    type="button"
                    onClick={() => setVpAmount(currentOut.toFixed(2))}
                    className="font-semibold text-teal-700 hover:underline cursor-pointer"
                  >
                    Pay Full
                  </button>
                ) : null}
              </div>
            ) : null}
            <div>
              <label className={labelCls}>Amount (₹) *</label>
              <input type="number" step="0.01" className={`${inputCls} num`} value={vpAmount} onChange={(e) => setVpAmount(e.target.value)} />
            </div>
            <div>
              <label className={labelCls}>UTR / Cheque / Reference</label>
              <input type="text" className={inputCls} value={vpRef} onChange={(e) => setVpRef(e.target.value)} />
            </div>
            <div>
              <label className={labelCls}>Note</label>
              <input type="text" className={inputCls} value={vpNote} onChange={(e) => setVpNote(e.target.value)} />
            </div>
            <button type="submit" className={btnPrimaryCls}>
              <CheckCircle2 className="w-4 h-4" /> Save Payment
            </button>
          </form>

          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 text-sm font-semibold text-slate-900">
              Payment History ({data.vendorTransactions.length})
            </div>
            <div className="overflow-x-auto max-h-[500px]">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600 sticky top-0">
                  <tr>
                    <th className="px-3.5 py-2">Date &amp; Time</th>
                    <th className="px-3.5 py-2">Vendor</th>
                    <th className="px-3.5 py-2">Payment Mode</th>
                    <th className="px-3.5 py-2">Reference</th>
                    <th className="px-3.5 py-2 text-right">Amount</th>
                    <th className="px-3.5 py-2 text-right">Delete</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {[...data.vendorTransactions]
                    .sort((a, b) =>
                      a.dt !== b.dt
                        ? a.dt > b.dt
                          ? -1
                          : 1
                        : (b.payTime || '').localeCompare(a.payTime || '')
                    )
                    .slice(0, vpLimit)
                    .map((t) => (
                      <tr key={t.id}>
                        <td className="px-3.5 py-2 num text-slate-600 whitespace-nowrap">
                          <span>{t.dt}</span>
                          {t.payTime ? (
                            <span className="ml-1.5 text-xs text-slate-400">{t.payTime}</span>
                          ) : null}
                        </td>
                        <td className="px-3.5 py-2 font-medium text-slate-900">{t.vendor}</td>
                        <td className="px-3.5 py-2 text-xs font-medium text-slate-700">
                          {t.payMode || '-'}
                        </td>
                        <td className="px-3.5 py-2 text-xs text-slate-600">{t.reference || t.note || '-'}</td>
                        <td className="px-3.5 py-2 text-right num font-semibold text-emerald-700">{formatINR(t.amount)}</td>
                        <td className="px-3.5 py-2 text-right">
                          <button
                            type="button"
                            onClick={() =>
                              setConfirmState({
                                open: true,
                                title: 'Delete Payment',
                                message: `Delete payment ${formatINR(t.amount)} to ${t.vendor}?`,
                                onConfirm: async () => {
                                  setConfirmState((s) => ({ ...s, open: false }));
                                  const ok = await requireAdminApproval('Delete Vendor Payment', t.vendor);
                                  if (!ok) return;
                                  await removeSubdoc(wsId, 'vendorTransactions', t.id);
                                  notify('success', 'Payment deleted.');
                                  await onReload();
                                },
                              })
                            }
                            className={btnDangerCls}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
            {data.vendorTransactions.length > vpLimit ? (
              <div className="px-4 py-2.5 border-t border-slate-200 bg-slate-50 flex items-center justify-between text-xs text-slate-600">
                <span>Showing {Math.min(vpLimit, data.vendorTransactions.length)} of {data.vendorTransactions.length} payments</span>
                <div className="flex gap-2">
                  <button type="button" onClick={() => setVpLimit((n) => n + 100)} className="font-semibold text-teal-700 hover:underline cursor-pointer">Show More (+100)</button>
                  <button type="button" onClick={() => setVpLimit(data.vendorTransactions.length)} className="font-medium text-slate-600 hover:underline cursor-pointer">Show All</button>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  // ==================== EXPENSES ====================
  const EXPENSE_PRESETS = [
    'GAS',
    'ICE',
    'CHARCOAL',
    'TRANSPORT CHARGES',
    'DELIVERY CHARGES',
    'DJ & EVENTS',
    'ELECTRICITY',
    'RENT',
    'SALARIES & WAGES',
    'REPAIRS & MAINTENANCE',
    'INTERNET & SOFTWARE',
    'MISC EXPENSES',
    'CUSTOM',
  ];

  const grnTransportRows = useMemo(
    () =>
      vendorInvoiceGroups(data)
        .filter((g) => Number(g.charge?.transport || 0) > 0)
        .map((g) => ({
          id: `grn_t_${g.invoice}_${g.supplier}_${g.dt}`,
          dt: g.dt,
          category: 'TRANSPORT CHARGES',
          department: 'STORE / GRN',
          description: `GRN ${g.grnNo || ''} · Inv ${g.invoice} (${g.supplier})`.trim(),
          amount: Number(g.charge?.transport || 0),
          isGrnTransport: true as const,
        })),
    [data.purchases, data.purchaseCharges]
  );

  const combinedExpenseRows = useMemo(() => {
    const manual = data.expenses.map((ex) => ({
      id: ex.id,
      dt: ex.dt,
      category: ex.category,
      department: ex.department || '',
      description: ex.description || '',
      amount: ex.amount,
      isGrnTransport: false as const,
    }));
    return [...manual, ...grnTransportRows].sort((a, b) => (a.dt > b.dt ? -1 : 1));
  }, [data.expenses, grnTransportRows]);

  const attendancePayrollInRange = useMemo(
    () =>
      data.attendanceLogs
        .filter((l) => (!exFromDt || l.dt >= exFromDt) && (!exToDt || l.dt <= exToDt))
        .filter((l) => exFilterDept === 'ALL' || normKey(l.department) === normKey(exFilterDept))
        .reduce((s, l) => s + Number(l.dailyEarned || 0), 0),
    [data.attendanceLogs, exFromDt, exToDt, exFilterDept]
  );

  const filteredExpenseRows = useMemo(() => {
    const q = exFilterSearch.trim().toLowerCase();
    return combinedExpenseRows.filter((row) => {
      if (exFromDt && row.dt < exFromDt) return false;
      if (exToDt && row.dt > exToDt) return false;
      if (exFilterDept !== 'ALL' && normKey(row.department || 'GENERAL') !== normKey(exFilterDept))
        return false;
      if (q) {
        const hay = `${row.category} ${row.department} ${row.description}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [combinedExpenseRows, exFromDt, exToDt, exFilterDept, exFilterSearch]);

  const manualExpTotal = filteredExpenseRows
    .filter((r) => !r.isGrnTransport)
    .reduce((s, e) => s + Number(e.amount || 0), 0);
  const grnTransportTotal = filteredExpenseRows
    .filter((r) => r.isGrnTransport)
    .reduce((s, r) => s + Number(r.amount || 0), 0);

  const resetExpenseForm = () => {
    setEditingExpId(null);
    setExDt(today);
    setExCat('TRANSPORT CHARGES');
    setExCustomCat('');
    setExDept('');
    setExDesc('');
    setExAmt('');
  };

  const handleEditExpense = (ex: {
    id: string;
    dt: string;
    category: string;
    department: string;
    description: string;
    amount: number;
  }) => {
    setEditingExpId(ex.id);
    setExDt(ex.dt);
    const upperCat = (ex.category || '').trim().toUpperCase();
    if (EXPENSE_PRESETS.includes(upperCat) && upperCat !== 'CUSTOM') {
      setExCat(upperCat);
      setExCustomCat('');
    } else {
      setExCat('CUSTOM');
      setExCustomCat(upperCat);
    }
    setExDept(ex.department || '');
    setExDesc(ex.description || '');
    setExAmt(String(ex.amount));
  };

  const handleSaveExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    const resolvedCat = (exCat === 'CUSTOM' ? exCustomCat : exCat).trim().toUpperCase();
    const amt = Number(exAmt || 0);
    if (!resolvedCat || amt <= 0) {
      notify('error', 'Category and positive Amount required.');
      return;
    }
    if (editingExpId) {
      const ok = await requireAdminApproval('Edit Expense', `${resolvedCat} (${formatINR(amt)})`);
      if (!ok) return;
      await saveSubdoc(
        wsId,
        'expenses',
        editingExpId,
        {
          dt: clampStr(exDt, 25),
          category: clampStr(resolvedCat, 120),
          department: clampStr(exDept, 120),
          description: clampStr(exDesc, 300),
          amount: Number(amt.toFixed(2)),
        },
        true
      );
      notify('success', `Expense updated: ${formatINR(amt)} (${resolvedCat}).`);
      resetExpenseForm();
      await onReload();
      return;
    }
    await saveSubdoc(wsId, 'expenses', generateId('exp'), {
      legacyId: nextLegacyId(data.expenses),
      dt: clampStr(exDt, 25),
      category: clampStr(resolvedCat, 120),
      department: clampStr(exDept, 120),
      description: clampStr(exDesc, 300),
      amount: Number(amt.toFixed(2)),
    });
    notify('success', `Expense ${formatINR(amt)} (${resolvedCat}) recorded.`);
    setExDesc('');
    setExAmt('');
    if (exCat === 'CUSTOM') setExCustomCat('');
    await onReload();
  };

  return (
    <div className="space-y-6">
      {confirmDialog}
      <SectionHeader
        title="Operating Expenses"
        subtitle="Track Transport Charges, Delivery Charges, utilities, salaries, gas, rent, and store overheads for Profit & Loss."
      />

      {/* Info strip linking GRN Transport & Attendance Salaries */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <div className="text-xs text-slate-500">Manual Operating Expenses (Filtered)</div>
          <div className="mt-1 text-lg font-bold text-slate-900 num">{formatINR(manualExpTotal)}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <div className="text-xs text-slate-500">GRN Transport / Delivery Charges</div>
          <div className="mt-1 text-lg font-bold text-rose-700 num">{formatINR(grnTransportTotal)}</div>
        </div>
        <div className="bg-teal-50/70 border border-teal-200 rounded-lg p-3.5">
          <div className="text-xs text-teal-800">
            Staff Attendance Payroll (Auto-synced to P&amp;L)
          </div>
          <div className="mt-1 text-lg font-bold text-teal-900 num">
            {formatINR(attendancePayrollInRange)}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <form onSubmit={handleSaveExpense} className="bg-white border border-slate-200 rounded-lg p-5 h-fit space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">
              {editingExpId ? 'Edit Expense' : 'Add Expense'}
            </h2>
            {editingExpId ? (
              <button
                type="button"
                onClick={resetExpenseForm}
                className="text-xs text-slate-500 hover:text-slate-800 flex items-center gap-1"
              >
                <X className="w-3.5 h-3.5" /> Cancel
              </button>
            ) : null}
          </div>
          <div>
            <label className={labelCls}>Date</label>
            <input type="date" className={inputCls} value={exDt} onChange={(e) => setExDt(e.target.value)} />
          </div>
          <div>
            <label className={labelCls}>Expense Category *</label>
            <select className={selectCls} value={exCat} onChange={(e) => setExCat(e.target.value)}>
              {EXPENSE_PRESETS.map((p) => (
                <option key={p} value={p}>
                  {p === 'CUSTOM' ? 'Custom Expense Category...' : p}
                </option>
              ))}
            </select>
          </div>
          {exCat === 'CUSTOM' ? (
            <div>
              <label className={labelCls}>Custom Category Name *</label>
              <input
                type="text"
                className={inputCls}
                value={exCustomCat}
                onChange={(e) => setExCustomCat(e.target.value)}
                placeholder="e.g. LOADING / UNLOADING, PORTER..."
              />
            </div>
          ) : null}
          <div>
            <label className={labelCls}>Department</label>
            <select className={selectCls} value={exDept} onChange={(e) => setExDept(e.target.value)}>
              <option value="">General</option>
              {sortedDepts.map((d) => <option key={d.id} value={d.name}>{d.name}</option>)}
            </select>
          </div>
          <div>
            <label className={labelCls}>Description</label>
            <input
              type="text"
              className={inputCls}
              value={exDesc}
              onChange={(e) => setExDesc(e.target.value)}
              placeholder="e.g. Auto / Tempo delivery from market"
            />
          </div>
          <div>
            <label className={labelCls}>Amount (₹) *</label>
            <input type="number" step="0.01" className={`${inputCls} num`} value={exAmt} onChange={(e) => setExAmt(e.target.value)} />
          </div>
          <button type="submit" className={`${btnPrimaryCls} w-full`}>
            {editingExpId ? 'Update Expense' : 'Save Expense'}
          </button>
        </form>

        <div className="lg:col-span-2 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-semibold text-slate-900">
                Expenses ({filteredExpenseRows.length})
              </span>
              <span className="text-xs text-slate-600">
                Total Filtered:{' '}
                <strong className="num text-teal-800">{formatINR(manualExpTotal + grnTransportTotal)}</strong>
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <input
                type="date"
                className={`${inputCls} text-xs py-1`}
                value={exFromDt}
                onChange={(e) => setExFromDt(e.target.value)}
                title="From Date"
              />
              <input
                type="date"
                className={`${inputCls} text-xs py-1`}
                value={exToDt}
                onChange={(e) => setExToDt(e.target.value)}
                title="To Date"
              />
              <select
                className={`${selectCls} text-xs py-1`}
                value={exFilterDept}
                onChange={(e) => setExFilterDept(e.target.value)}
              >
                <option value="ALL">All Departments</option>
                <option value="GENERAL">General</option>
                <option value="STORE / GRN">STORE / GRN</option>
                {sortedDepts.map((d) => (
                  <option key={d.id} value={d.name}>
                    {d.name}
                  </option>
                ))}
              </select>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
                <input
                  type="text"
                  className={`${inputCls} text-xs py-1 pl-7`}
                  placeholder="Search category/note..."
                  value={exFilterSearch}
                  onChange={(e) => setExFilterSearch(e.target.value)}
                />
              </div>
            </div>
          </div>
          <div className="overflow-x-auto max-h-[500px]">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600 sticky top-0">
                <tr>
                  <th className="px-3.5 py-2">Date</th>
                  <th className="px-3.5 py-2">Category</th>
                  <th className="px-3.5 py-2">Department</th>
                  <th className="px-3.5 py-2">Description</th>
                  <th className="px-3.5 py-2 text-right">Amount</th>
                  <th className="px-3.5 py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredExpenseRows.slice(0, expLimit).map((ex) => (
                  <tr key={ex.id} className={editingExpId === ex.id ? 'bg-amber-50/60' : ''}>
                    <td className="px-3.5 py-2 num text-slate-600">{ex.dt}</td>
                    <td className="px-3.5 py-2 font-medium text-slate-900">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span>{ex.category}</span>
                        {ex.isGrnTransport ? (
                          <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-rose-50 text-rose-700 border border-rose-200 rounded">
                            GRN
                          </span>
                        ) : null}
                      </div>
                    </td>
                    <td className="px-3.5 py-2 text-xs text-slate-600">{ex.department || '-'}</td>
                    <td className="px-3.5 py-2 text-xs text-slate-600">{ex.description || '-'}</td>
                    <td className="px-3.5 py-2 text-right num font-semibold">{formatINR(ex.amount)}</td>
                    <td className="px-3.5 py-2 text-right">
                      {ex.isGrnTransport ? (
                        <span className="text-[11px] text-slate-400">From GRN</span>
                      ) : (
                        <div className="flex justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleEditExpense(ex)}
                            className="px-2 py-1 text-xs border border-slate-200 rounded hover:bg-slate-50 text-slate-700"
                            title="Edit Expense"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setConfirmState({
                                open: true,
                                title: 'Delete Expense',
                                message: `Delete expense ${ex.category} (${formatINR(ex.amount)})?`,
                                onConfirm: async () => {
                                  setConfirmState((s) => ({ ...s, open: false }));
                                  const ok = await requireAdminApproval('Delete Expense', ex.category);
                                  if (!ok) return;
                                  await removeSubdoc(wsId, 'expenses', ex.id);
                                  if (editingExpId === ex.id) resetExpenseForm();
                                  notify('success', 'Expense deleted.');
                                  await onReload();
                                },
                              })
                            }
                            className={btnDangerCls}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
                {filteredExpenseRows.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-slate-400">
                      No expenses match the selected filters.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
          {filteredExpenseRows.length > expLimit ? (
            <div className="px-4 py-2.5 border-t border-slate-200 bg-slate-50 flex items-center justify-between text-xs text-slate-600">
              <span>Showing {Math.min(expLimit, filteredExpenseRows.length)} of {filteredExpenseRows.length} expenses</span>
              <div className="flex gap-2">
                <button type="button" onClick={() => setExpLimit((n) => n + 100)} className="font-semibold text-teal-700 hover:underline cursor-pointer">Show More (+100)</button>
                <button type="button" onClick={() => setExpLimit(filteredExpenseRows.length)} className="font-medium text-slate-600 hover:underline cursor-pointer">Show All</button>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
