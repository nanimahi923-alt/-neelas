import React, { useMemo, useState } from 'react';
import {
  ArrowRightLeft,
  CalendarDays,
  Download,
  IndianRupee,
  Layers,
  Package,
  Pencil,
  Plus,
  Printer,
  Search,
  Trash2,
  TrendingUp,
  X,
} from 'lucide-react';
import {
  resolveStaffDepartments,
  type DepartmentSaleDoc,
  type IssueDoc,
  type StaffSession,
  type WorkspaceData,
} from '../types/inventory';
import { clampStr, removeSubdoc, saveSubdoc } from '../services/firestoreService';
import { formatINR, formatQty, generateId, nextLegacyId, normKey, todayStr } from '../utils/fifo';
import { exportRowsToExcel } from '../utils/sqliteBridge';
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

type ViewMode = 'SUMMARY' | 'DAY_BY_DAY';
type SalePayMode = 'CASH' | 'UPI' | 'CARD' | 'DUE' | 'SPLIT';

interface DeptCostBucket {
  key: string;
  dt: string;
  department: string;
  posSalesNet: number;
  directSalesNet: number;
  directSalesGst: number;
  totalRevenue: number;
  materialsCost: number;
  materialsCount: number;
  staffSalaryCost: number;
  deptExpenseCost: number;
  totalCost: number;
  netProfit: number;
  materialCostPct: number;
  marginPct: number;
  issueItems: IssueDoc[];
}

function shiftDateStr(baseDt: string, deltaDays: number): string {
  const parts = String(baseDt || '').slice(0, 10).split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return baseDt;
  const d = new Date(parts[0], parts[1] - 1, parts[2]);
  d.setDate(d.getDate() + deltaDays);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function DepartmentCostingView({
  wsId,
  data,
  staffSession,
  notify,
  onReload,
  requireAdminApproval,
}: {
  wsId: string;
  data: WorkspaceData;
  staffSession?: StaffSession;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
  onReload: () => Promise<void>;
  requireAdminApproval: (action: string, detail?: string) => Promise<boolean>;
}) {
  const today = todayStr();
  const [fromDt, setFromDt] = useState(`${today.slice(0, 7)}-01`);
  const [toDt, setToDt] = useState(today);
  const [viewMode, setViewMode] = useState<ViewMode>('DAY_BY_DAY');
  const [deptFilter, setDeptFilter] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  // Quick Add / Edit Direct Dept Sale form
  const [showSaleForm, setShowSaleForm] = useState(false);
  const [editingSaleId, setEditingSaleId] = useState<string | null>(null);
  const [dsDt, setDsDt] = useState(today);
  const [dsDept, setDsDept] = useState(() => data.departments[0]?.name || 'MAIN KITCHEN');
  const [dsNet, setDsNet] = useState('');
  const [dsGst, setDsGst] = useState('0');
  const [dsPayMode, setDsPayMode] = useState<SalePayMode>('CASH');
  const [dsCash, setDsCash] = useState('');
  const [dsUpi, setDsUpi] = useState('');
  const [dsCard, setDsCard] = useState('');
  const [dsDue, setDsDue] = useState('');
  const [dsNotes, setDsNotes] = useState('');

  // Drilldown modal for Materials Taken by Dept / Date
  const [drilldown, setDrilldown] = useState<{
    title: string;
    issues: IssueDoc[];
  } | null>(null);

  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    title: string;
    message: string;
    onConfirm: () => void;
  }>({ open: false, title: '', message: '', onConfirm: () => {} });

  const assignedDepts = useMemo(() => resolveStaffDepartments(staffSession), [staffSession]);
  const isDeptScoped =
    assignedDepts.length > 0 &&
    staffSession?.role !== 'ADMIN' &&
    staffSession?.role !== 'STORE' &&
    staffSession?.role !== 'ACCOUNTS' &&
    staffSession?.role !== 'MANAGER';
  const assignedDeptKeys = useMemo(
    () => new Set(assignedDepts.map((d) => normKey(d))),
    [assignedDepts]
  );

  // Canonical department name lookup
  const deptOptions = useMemo(() => {
    const map = new Map<string, string>();
    const add = (val?: string) => {
      const clean = (val || '').trim();
      if (!clean) return;
      const k = normKey(clean);
      if (!map.has(k)) map.set(k, clean.toUpperCase());
    };
    data.departments.forEach((d) => add(d.name));
    data.issues.forEach((i) => add(i.department));
    data.departmentSales.forEach((s) => add(s.department));
    data.attendanceLogs.forEach((a) => add(a.department));
    data.expenses.forEach((e) => add(e.department));
    data.recipes.forEach((r) => add(r.department));
    add('GENERAL / UNASSIGNED');
    return Array.from(map.values())
      .filter((d) => !isDeptScoped || assignedDeptKeys.has(normKey(d)))
      .sort((a, b) => a.localeCompare(b));
  }, [
    data.departments,
    data.issues,
    data.departmentSales,
    data.attendanceLogs,
    data.expenses,
    data.recipes,
    isDeptScoped,
    assignedDeptKeys,
  ]);

  // Recipe maps to attribute POS bill lines accurately to departments
  const recipeById = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of data.recipes) {
      if (r.id && r.department) m.set(r.id, r.department.trim().toUpperCase());
    }
    return m;
  }, [data.recipes]);

  const recipeByName = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of data.recipes) {
      if (r.name && r.department) m.set(normKey(r.name), r.department.trim().toUpperCase());
    }
    return m;
  }, [data.recipes]);

  const canonicalDept = (raw?: string): string => {
    const clean = (raw || '').trim().toUpperCase();
    return clean || 'GENERAL / UNASSIGNED';
  };

  // Build Day × Department buckets for [fromDt, toDt]
  const dayDeptBuckets = useMemo(() => {
    const bucketMap = new Map<string, DeptCostBucket>();
    const getOrCreate = (dt: string, rawDept?: string): DeptCostBucket => {
      const dept = canonicalDept(rawDept);
      const key = `${dt}__${normKey(dept)}`;
      let b = bucketMap.get(key);
      if (!b) {
        b = {
          key,
          dt,
          department: dept,
          posSalesNet: 0,
          directSalesNet: 0,
          directSalesGst: 0,
          totalRevenue: 0,
          materialsCost: 0,
          materialsCount: 0,
          staffSalaryCost: 0,
          deptExpenseCost: 0,
          totalCost: 0,
          netProfit: 0,
          materialCostPct: 0,
          marginPct: 0,
          issueItems: [],
        };
        bucketMap.set(key, b);
      }
      return b;
    };

    // 1. POS Paid Bills attributed by line recipe department -> bill.department -> GENERAL
    for (const bill of data.posBills) {
      if (bill.status !== 'PAID') continue;
      if (bill.dt < fromDt || bill.dt > toDt) continue;
      const billNet =
        Math.max(0, Number(bill.subtotal || 0) - Number(bill.discountAmount || 0)) +
        Number(bill.serviceCharge || 0) +
        Number(bill.roundOff || 0);
      if (billNet <= 0 && Number(bill.grandTotal || 0) <= 0) continue;

      const fallbackDept = canonicalDept(bill.department);
      if (!bill.lines || bill.lines.length === 0) {
        getOrCreate(bill.dt, fallbackDept).posSalesNet += billNet;
        continue;
      }

      const lineDeptTotals = new Map<string, number>();
      let lineSum = 0;
      for (const ln of bill.lines) {
        const lineAmt = Math.max(0, Number(ln.qty || 0) * Number(ln.rate || 0));
        const dept =
          (ln.recipeId && recipeById.get(ln.recipeId)) ||
          recipeByName.get(normKey(ln.itemName)) ||
          fallbackDept;
        lineDeptTotals.set(dept, (lineDeptTotals.get(dept) || 0) + lineAmt);
        lineSum += lineAmt;
      }
      if (lineSum <= 0) {
        getOrCreate(bill.dt, fallbackDept).posSalesNet += billNet;
      } else {
        for (const [dept, amt] of lineDeptTotals.entries()) {
          const share = amt / lineSum;
          getOrCreate(bill.dt, dept).posSalesNet += billNet * share;
        }
      }
    }

    // 2. Direct Department Counter Sales
    for (const ds of data.departmentSales) {
      if (ds.dt < fromDt || ds.dt > toDt) continue;
      const b = getOrCreate(ds.dt, ds.department);
      b.directSalesNet += Number(ds.salesNet || 0);
      b.directSalesGst += Number(ds.gstAmount || 0);
    }

    // 3. Materials Taken (Issues incl. Direct Issue & Requisition Dispatch)
    for (const iss of data.issues) {
      if (iss.dt < fromDt || iss.dt > toDt) continue;
      const b = getOrCreate(iss.dt, iss.department);
      b.materialsCost += Number(iss.issueCost || 0);
      b.materialsCount += 1;
      b.issueItems.push(iss);
    }

    // 4. Staff Salaries from Daily Attendance
    for (const att of data.attendanceLogs) {
      if (att.dt < fromDt || att.dt > toDt) continue;
      const b = getOrCreate(att.dt, att.department);
      b.staffSalaryCost += Number(att.dailyEarned || 0);
    }

    // 5. Operating Expenses tagged to Departments
    for (const ex of data.expenses) {
      if (ex.dt < fromDt || ex.dt > toDt) continue;
      const b = getOrCreate(ex.dt, ex.department);
      b.deptExpenseCost += Number(ex.amount || 0);
    }

    const q = searchQuery.trim().toLowerCase();
    return Array.from(bucketMap.values())
      .filter((b) => {
        if (isDeptScoped && !assignedDeptKeys.has(normKey(b.department))) return false;
        if (deptFilter !== 'ALL' && normKey(b.department) !== normKey(deptFilter)) return false;
        if (q && !`${b.dt} ${b.department}`.toLowerCase().includes(q)) return false;
        return true;
      })
      .map((b) => {
        const totalRevenue = b.posSalesNet + b.directSalesNet;
        const totalCost = b.materialsCost + b.staffSalaryCost + b.deptExpenseCost;
        const netProfit = totalRevenue - totalCost;
        return {
          ...b,
          totalRevenue,
          totalCost,
          netProfit,
          materialCostPct: totalRevenue > 0 ? (b.materialsCost / totalRevenue) * 100 : 0,
          marginPct: totalRevenue > 0 ? (netProfit / totalRevenue) * 100 : 0,
        };
      })
      .sort((a, b) =>
        a.dt !== b.dt ? (a.dt > b.dt ? -1 : 1) : a.department.localeCompare(b.department)
      );
  }, [
    data.posBills,
    data.departmentSales,
    data.issues,
    data.attendanceLogs,
    data.expenses,
    fromDt,
    toDt,
    recipeById,
    recipeByName,
    isDeptScoped,
    assignedDeptKeys,
    deptFilter,
    searchQuery,
  ]);

  // Aggregated Department Summary across the period
  const deptSummaryRows = useMemo(() => {
    const map = new Map<string, DeptCostBucket>();
    for (const b of dayDeptBuckets) {
      const k = normKey(b.department);
      let agg = map.get(k);
      if (!agg) {
        agg = {
          ...b,
          key: k,
          dt: `${fromDt}..${toDt}`,
          issueItems: [...b.issueItems],
        };
        map.set(k, agg);
      } else {
        agg.posSalesNet += b.posSalesNet;
        agg.directSalesNet += b.directSalesNet;
        agg.directSalesGst += b.directSalesGst;
        agg.materialsCost += b.materialsCost;
        agg.materialsCount += b.materialsCount;
        agg.staffSalaryCost += b.staffSalaryCost;
        agg.deptExpenseCost += b.deptExpenseCost;
        agg.issueItems.push(...b.issueItems);
      }
    }
    return Array.from(map.values())
      .map((b) => {
        const totalRevenue = b.posSalesNet + b.directSalesNet;
        const totalCost = b.materialsCost + b.staffSalaryCost + b.deptExpenseCost;
        const netProfit = totalRevenue - totalCost;
        return {
          ...b,
          totalRevenue,
          totalCost,
          netProfit,
          materialCostPct: totalRevenue > 0 ? (b.materialsCost / totalRevenue) * 100 : 0,
          marginPct: totalRevenue > 0 ? (netProfit / totalRevenue) * 100 : 0,
        };
      })
      .sort((a, b) => b.totalRevenue - a.totalRevenue || b.totalCost - a.totalCost);
  }, [dayDeptBuckets, fromDt, toDt]);

  const kpiTotals = useMemo(() => {
    let posSales = 0;
    let directSales = 0;
    let materials = 0;
    let salary = 0;
    let expenses = 0;
    for (const b of deptSummaryRows) {
      posSales += b.posSalesNet;
      directSales += b.directSalesNet;
      materials += b.materialsCost;
      salary += b.staffSalaryCost;
      expenses += b.deptExpenseCost;
    }
    const revenue = posSales + directSales;
    const totalCost = materials + salary + expenses;
    const netProfit = revenue - totalCost;
    return {
      posSales,
      directSales,
      revenue,
      materials,
      salary,
      expenses,
      totalCost,
      netProfit,
      matPct: revenue > 0 ? (materials / revenue) * 100 : 0,
    };
  }, [deptSummaryRows]);

  const filteredDirectSales = useMemo(
    () =>
      [...data.departmentSales]
        .filter((s) => {
          if (s.dt < fromDt || s.dt > toDt) return false;
          if (isDeptScoped && !assignedDeptKeys.has(normKey(s.department))) return false;
          if (deptFilter !== 'ALL' && normKey(s.department) !== normKey(deptFilter)) return false;
          return true;
        })
        .sort((a, b) => (a.dt !== b.dt ? (a.dt > b.dt ? -1 : 1) : a.department.localeCompare(b.department))),
    [data.departmentSales, fromDt, toDt, isDeptScoped, assignedDeptKeys, deptFilter]
  );

  // ==================== DIRECT DEPT SALE HANDLERS ====================
  const resetSaleForm = () => {
    setEditingSaleId(null);
    setDsDt(today);
    setDsDept(deptOptions[0] || 'MAIN KITCHEN');
    setDsNet('');
    setDsGst('0');
    setDsPayMode('CASH');
    setDsCash('');
    setDsUpi('');
    setDsCard('');
    setDsDue('');
    setDsNotes('');
  };

  const handleEditDirectSale = (ds: DepartmentSaleDoc) => {
    setShowSaleForm(true);
    setEditingSaleId(ds.id);
    setDsDt(ds.dt);
    setDsDept(ds.department);
    setDsNet(String(ds.salesNet));
    setDsGst(String(ds.gstAmount || 0));
    const c = Number(ds.cashAmount || 0);
    const u = Number(ds.upiAmount || 0);
    const k = Number(ds.cardAmount || 0);
    const d = Number(ds.dueAmount || 0);
    const nonZeroModes = [c > 0, u > 0, k > 0, d > 0].filter(Boolean).length;
    if (nonZeroModes > 1) {
      setDsPayMode('SPLIT');
    } else if (u > 0) {
      setDsPayMode('UPI');
    } else if (k > 0) {
      setDsPayMode('CARD');
    } else if (d > 0) {
      setDsPayMode('DUE');
    } else {
      setDsPayMode('CASH');
    }
    setDsCash(c ? String(c) : '');
    setDsUpi(u ? String(u) : '');
    setDsCard(k ? String(k) : '');
    setDsDue(d ? String(d) : '');
    setDsNotes(ds.notes || '');
  };

  const handleSaveDirectSale = async (e: React.FormEvent) => {
    e.preventDefault();
    const net = Math.max(0, Number(dsNet || 0));
    const gst = Math.max(0, Number(dsGst || 0));
    const gross = Number((net + gst).toFixed(2));
    const cleanDept = (dsDept || '').trim().toUpperCase();
    if (!cleanDept || gross <= 0) {
      notify('error', 'Department and positive Sales amount required.');
      return;
    }

    let cashAmount = 0;
    let upiAmount = 0;
    let cardAmount = 0;
    let dueAmount = 0;

    if (dsPayMode === 'CASH') cashAmount = gross;
    else if (dsPayMode === 'UPI') upiAmount = gross;
    else if (dsPayMode === 'CARD') cardAmount = gross;
    else if (dsPayMode === 'DUE') dueAmount = gross;
    else {
      cashAmount = Math.max(0, Number(dsCash || 0));
      upiAmount = Math.max(0, Number(dsUpi || 0));
      cardAmount = Math.max(0, Number(dsCard || 0));
      dueAmount = Math.max(0, Number(dsDue || 0));
      const splitSum = Number((cashAmount + upiAmount + cardAmount + dueAmount).toFixed(2));
      if (Math.abs(splitSum - gross) > 0.05) {
        notify(
          'error',
          `Split payments (${formatINR(splitSum)}) must equal Gross Total (${formatINR(gross)}).`
        );
        return;
      }
    }

    if (editingSaleId) {
      const ok = await requireAdminApproval('Edit Department Sale', `${cleanDept} · ${dsDt}`);
      if (!ok) return;
      await saveSubdoc(
        wsId,
        'departmentSales',
        editingSaleId,
        {
          dt: clampStr(dsDt, 25),
          department: clampStr(cleanDept, 120),
          salesNet: Number(net.toFixed(2)),
          gstAmount: Number(gst.toFixed(2)),
          cashAmount: Number(cashAmount.toFixed(2)),
          upiAmount: Number(upiAmount.toFixed(2)),
          cardAmount: Number(cardAmount.toFixed(2)),
          dueAmount: Number(dueAmount.toFixed(2)),
          notes: clampStr(dsNotes, 300),
          createdBy: clampStr(staffSession?.username || 'ADMIN', 120),
        },
        true
      );
      notify('success', `Department Sale updated for ${cleanDept} (${formatINR(net)}).`);
      resetSaleForm();
      setShowSaleForm(false);
      await onReload();
      return;
    }

    await saveSubdoc(wsId, 'departmentSales', generateId('dsale'), {
      legacyId: nextLegacyId(data.departmentSales),
      dt: clampStr(dsDt, 25),
      department: clampStr(cleanDept, 120),
      salesNet: Number(net.toFixed(2)),
      gstAmount: Number(gst.toFixed(2)),
      cashAmount: Number(cashAmount.toFixed(2)),
      upiAmount: Number(upiAmount.toFixed(2)),
      cardAmount: Number(cardAmount.toFixed(2)),
      dueAmount: Number(dueAmount.toFixed(2)),
      notes: clampStr(dsNotes, 300),
      createdBy: clampStr(staffSession?.username || 'ADMIN', 120),
    });
    notify('success', `Direct Sale ${formatINR(net)} saved for ${cleanDept} (${dsDt}).`);
    resetSaleForm();
    setShowSaleForm(false);
    await onReload();
  };

  // Aggregated item list for Materials Drilldown modal
  const drilldownAggItems = useMemo(() => {
    if (!drilldown) return [];
    const map = new Map<
      string,
      { item: string; unit: string; qty: number; cost: number; lines: number }
    >();
    for (const iss of drilldown.issues) {
      const unitLabel = iss.unit || iss.uom || '';
      const k = `${normKey(iss.item)}__${normKey(unitLabel)}`;
      const cur = map.get(k) || {
        item: iss.item,
        unit: unitLabel,
        qty: 0,
        cost: 0,
        lines: 0,
      };
      cur.qty += Number(iss.qty || 0);
      cur.cost += Number(iss.issueCost || 0);
      cur.lines += 1;
      map.set(k, cur);
    }
    return Array.from(map.values()).sort((a, b) => b.cost - a.cost);
  }, [drilldown]);

  const activeRows = viewMode === 'DAY_BY_DAY' ? dayDeptBuckets : deptSummaryRows;

  const handleExportExcel = () => {
    const cols = [
      'Date / Period',
      'Department',
      'POS Sales Net (₹)',
      'Direct Dept Sales Net (₹)',
      'Total Revenue (₹)',
      'Materials Taken FIFO (₹)',
      'Material Cost %',
      'Staff Salary Cost (₹)',
      'Dept Expenses (₹)',
      'Total Dept Cost (₹)',
      'Net Dept Profit (₹)',
      'Margin %',
    ];
    const rows = activeRows.map((b) => [
      b.dt,
      b.department,
      Number(b.posSalesNet.toFixed(2)),
      Number(b.directSalesNet.toFixed(2)),
      Number(b.totalRevenue.toFixed(2)),
      Number(b.materialsCost.toFixed(2)),
      Number(b.materialCostPct.toFixed(2)),
      Number(b.staffSalaryCost.toFixed(2)),
      Number(b.deptExpenseCost.toFixed(2)),
      Number(b.totalCost.toFixed(2)),
      Number(b.netProfit.toFixed(2)),
      Number(b.marginPct.toFixed(2)),
    ]);
    exportRowsToExcel(`Dept_Costing_${viewMode}_${fromDt}_to_${toDt}.xlsx`, cols, rows);
  };

  return (
    <div className="space-y-6">
      <ConfirmDialog
        open={confirmState.open}
        title={confirmState.title}
        message={confirmState.message}
        destructive
        confirmLabel="Delete"
        onConfirm={confirmState.onConfirm}
        onCancel={() => setConfirmState((s) => ({ ...s, open: false }))}
      />

      {/* Materials Taken Drilldown Modal */}
      {drilldown ? (
        <div className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4 no-print">
          <div className="bg-white border border-slate-200 rounded-lg max-w-3xl w-full max-h-[85vh] flex flex-col shadow-xl">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">{drilldown.title}</h3>
                <p className="text-xs text-slate-500">
                  {drilldown.issues.length} dispatch/direct-issue entries · Total FIFO Cost:{' '}
                  <strong className="num text-teal-800">
                    {formatINR(drilldownAggItems.reduce((s, x) => s + x.cost, 0))}
                  </strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDrilldown(null)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="overflow-y-auto flex-1">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600 sticky top-0">
                  <tr>
                    <th className="px-4 py-2">Material / Item</th>
                    <th className="px-4 py-2 text-right">Issues</th>
                    <th className="px-4 py-2 text-right">Total Qty Taken</th>
                    <th className="px-4 py-2 text-right">FIFO Cost</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {drilldownAggItems.map((it) => (
                    <tr key={`${it.item}_${it.unit}`}>
                      <td className="px-4 py-2 font-medium text-slate-900">{it.item}</td>
                      <td className="px-4 py-2 text-right num text-xs text-slate-500">{it.lines}</td>
                      <td className="px-4 py-2 text-right num">
                        {formatQty(it.qty)} {it.unit}
                      </td>
                      <td className="px-4 py-2 text-right num font-semibold text-teal-800">
                        {formatINR(it.cost)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : null}

      <SectionHeader
        title="Day-to-Day Department Sales, Materials Taken & Costing"
        subtitle="Compare daily & period department revenue (POS + Direct Sales) against FIFO materials taken, attendance payroll, and department expenses."
        actions={
          <div className="flex flex-wrap gap-2 no-print">
            <button
              type="button"
              onClick={() => {
                if (showSaleForm) {
                  resetSaleForm();
                  setShowSaleForm(false);
                } else {
                  setShowSaleForm(true);
                }
              }}
              className={`${btnPrimaryCls} flex items-center gap-1.5`}
            >
              <Plus className="w-4 h-4" />
              {showSaleForm ? 'Hide Dept Sale Entry' : 'Add Daily Dept Sale'}
            </button>
            <button
              type="button"
              onClick={handleExportExcel}
              className={`${btnSecondaryCls} flex items-center gap-1.5`}
            >
              <Download className="w-4 h-4" />
              Export Excel
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className={`${btnSecondaryCls} flex items-center gap-1.5`}
            >
              <Printer className="w-4 h-4" />
              Print
            </button>
          </div>
        }
      />

      {/* KPI Strip */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <div className="text-[11px] text-slate-500 flex items-center gap-1">
            <IndianRupee className="w-3.5 h-3.5 text-teal-700" />
            Total Dept Revenue
          </div>
          <div className="mt-1 text-lg font-bold text-slate-900 num">{formatINR(kpiTotals.revenue)}</div>
          <div className="text-[10px] text-slate-500 num">
            POS: {formatINR(kpiTotals.posSales)} · Direct: {formatINR(kpiTotals.directSales)}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <div className="text-[11px] text-slate-500 flex items-center gap-1">
            <Package className="w-3.5 h-3.5 text-amber-700" />
            Materials Taken (FIFO)
          </div>
          <div className="mt-1 text-lg font-bold text-amber-800 num">{formatINR(kpiTotals.materials)}</div>
          <div className="text-[10px] text-slate-500 num">
            Mat Cost %: {kpiTotals.matPct.toFixed(1)}%
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <div className="text-[11px] text-slate-500">Staff Salary (Attendance)</div>
          <div className="mt-1 text-lg font-bold text-slate-900 num">{formatINR(kpiTotals.salary)}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <div className="text-[11px] text-slate-500">Dept Direct Expenses</div>
          <div className="mt-1 text-lg font-bold text-slate-900 num">{formatINR(kpiTotals.expenses)}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <div className="text-[11px] text-slate-500">Total Dept Cost</div>
          <div className="mt-1 text-lg font-bold text-rose-700 num">{formatINR(kpiTotals.totalCost)}</div>
        </div>
        <div
          className={`border rounded-lg p-3.5 ${
            kpiTotals.netProfit >= 0
              ? 'bg-emerald-50 border-emerald-200'
              : 'bg-rose-50 border-rose-200'
          }`}
        >
          <div className="text-[11px] text-slate-600 flex items-center gap-1">
            <TrendingUp className="w-3.5 h-3.5 text-emerald-700" />
            Net Dept Profit / Loss
          </div>
          <div
            className={`mt-1 text-lg font-bold num ${
              kpiTotals.netProfit >= 0 ? 'text-emerald-800' : 'text-rose-800'
            }`}
          >
            {formatINR(kpiTotals.netProfit)}
          </div>
        </div>
      </div>

      {/* Add / Edit Daily Direct Department Sale Form */}
      {showSaleForm ? (
        <form
          onSubmit={handleSaveDirectSale}
          className="bg-white border border-teal-200 rounded-lg p-5 space-y-4 no-print"
        >
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                {editingSaleId ? 'Edit Daily Department Sale' : 'Record Daily Department Sale (Counter / Banquet / Bar / Kitchen)'}
              </h2>
              <p className="text-xs text-slate-500">
                Syncs directly with Department Costing, P&amp;L Revenue, Output GST, and Cash/Bank/Receivables in Balance Sheet.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                resetSaleForm();
                setShowSaleForm(false);
              }}
              className="text-xs text-slate-500 hover:text-slate-800 flex items-center gap-1"
            >
              <X className="w-4 h-4" /> Close
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div>
              <label className={labelCls}>Sale Date *</label>
              <input
                type="date"
                className={inputCls}
                value={dsDt}
                onChange={(e) => setDsDt(e.target.value)}
              />
            </div>
            <div>
              <label className={labelCls}>Department *</label>
              <select
                className={selectCls}
                value={dsDept}
                onChange={(e) => setDsDept(e.target.value)}
              >
                {deptOptions.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Net Sale Excl. GST (₹) *</label>
              <input
                type="number"
                step="0.01"
                min="0"
                className={`${inputCls} num`}
                value={dsNet}
                onChange={(e) => setDsNet(e.target.value)}
                placeholder="0.00"
              />
            </div>
            <div>
              <label className={labelCls}>GST Amount (₹)</label>
              <input
                type="number"
                step="0.01"
                min="0"
                className={`${inputCls} num`}
                value={dsGst}
                onChange={(e) => setDsGst(e.target.value)}
                placeholder="0.00"
              />
            </div>
            <div>
              <label className={labelCls}>Collection Mode</label>
              <select
                className={selectCls}
                value={dsPayMode}
                onChange={(e) => setDsPayMode(e.target.value as SalePayMode)}
              >
                <option value="CASH">CASH</option>
                <option value="UPI">UPI</option>
                <option value="CARD">CARD</option>
                <option value="DUE">CREDIT / DUE</option>
                <option value="SPLIT">SPLIT (Multi-Mode)</option>
              </select>
            </div>
          </div>

          {dsPayMode === 'SPLIT' ? (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-slate-50 border border-slate-200 rounded-md p-3">
              <div>
                <label className={labelCls}>Cash (₹)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  className={`${inputCls} num`}
                  value={dsCash}
                  onChange={(e) => setDsCash(e.target.value)}
                />
              </div>
              <div>
                <label className={labelCls}>UPI (₹)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  className={`${inputCls} num`}
                  value={dsUpi}
                  onChange={(e) => setDsUpi(e.target.value)}
                />
              </div>
              <div>
                <label className={labelCls}>Card (₹)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  className={`${inputCls} num`}
                  value={dsCard}
                  onChange={(e) => setDsCard(e.target.value)}
                />
              </div>
              <div>
                <label className={labelCls}>Credit / Due (₹)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  className={`${inputCls} num`}
                  value={dsDue}
                  onChange={(e) => setDsDue(e.target.value)}
                />
              </div>
            </div>
          ) : null}

          <div className="flex flex-wrap items-end gap-3">
            <div className="flex-1 min-w-[220px]">
              <label className={labelCls}>Notes / Counter Shift</label>
              <input
                type="text"
                className={inputCls}
                value={dsNotes}
                onChange={(e) => setDsNotes(e.target.value)}
                placeholder="e.g. Evening counter sale, Banquet event..."
              />
            </div>
            <div className="text-xs text-slate-600 pb-2">
              Gross Total:{' '}
              <strong className="num text-teal-800">
                {formatINR(Number(dsNet || 0) + Number(dsGst || 0))}
              </strong>
            </div>
            <button type="submit" className={btnPrimaryCls}>
              {editingSaleId ? 'Update Dept Sale' : 'Save Dept Sale'}
            </button>
          </div>
        </form>
      ) : null}

      {/* Filter & View Mode Bar */}
      <div className="bg-white border border-slate-200 rounded-lg p-3.5 space-y-3 no-print">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => {
                setFromDt(today);
                setToDt(today);
              }}
              className={btnSecondaryCls}
            >
              Today
            </button>
            <button
              type="button"
              onClick={() => {
                const y = shiftDateStr(today, -1);
                setFromDt(y);
                setToDt(y);
              }}
              className={btnSecondaryCls}
            >
              Yesterday
            </button>
            <button
              type="button"
              onClick={() => {
                setFromDt(shiftDateStr(today, -6));
                setToDt(today);
              }}
              className={btnSecondaryCls}
            >
              Last 7 Days
            </button>
            <button
              type="button"
              onClick={() => {
                setFromDt(`${today.slice(0, 7)}-01`);
                setToDt(today);
              }}
              className={btnSecondaryCls}
            >
              This Month
            </button>
          </div>
          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={() => setViewMode('DAY_BY_DAY')}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold border flex items-center gap-1.5 cursor-pointer ${
                viewMode === 'DAY_BY_DAY'
                  ? 'bg-teal-700 text-white border-teal-700'
                  : 'bg-white text-slate-700 border-slate-200'
              }`}
            >
              <CalendarDays className="w-3.5 h-3.5" />
              Day-by-Day (Date × Dept)
            </button>
            <button
              type="button"
              onClick={() => setViewMode('SUMMARY')}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold border flex items-center gap-1.5 cursor-pointer ${
                viewMode === 'SUMMARY'
                  ? 'bg-teal-700 text-white border-teal-700'
                  : 'bg-white text-slate-700 border-slate-200'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              Department Summary
            </button>
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
          <div>
            <label className={labelCls}>From Date</label>
            <input
              type="date"
              className={inputCls}
              value={fromDt}
              onChange={(e) => setFromDt(e.target.value)}
            />
          </div>
          <div>
            <label className={labelCls}>To Date</label>
            <input
              type="date"
              className={inputCls}
              value={toDt}
              onChange={(e) => setToDt(e.target.value)}
            />
          </div>
          <div>
            <label className={labelCls}>Department</label>
            <select
              className={selectCls}
              value={deptFilter}
              onChange={(e) => setDeptFilter(e.target.value)}
            >
              <option value="ALL">All Departments</option>
              {deptOptions.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelCls}>Search</label>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                className={`${inputCls} pl-8`}
                placeholder="Date or department..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Main Department Costing Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900">
            {viewMode === 'DAY_BY_DAY'
              ? `Day-by-Day Department Costing (${activeRows.length} rows)`
              : `Department Costing Summary (${activeRows.length} departments)`}
          </h2>
          <span className="text-xs text-slate-500">
            Click any &quot;Items&quot; button in Materials Taken to inspect exact ingredients/goods issued.
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
              <tr>
                <th className="px-3.5 py-2">{viewMode === 'DAY_BY_DAY' ? 'Date' : 'Period'}</th>
                <th className="px-3.5 py-2">Department</th>
                <th className="px-3.5 py-2 text-right">POS Sales</th>
                <th className="px-3.5 py-2 text-right">Direct Sales</th>
                <th className="px-3.5 py-2 text-right">Total Revenue</th>
                <th className="px-3.5 py-2 text-right">Materials Taken</th>
                <th className="px-3.5 py-2 text-right">Mat %</th>
                <th className="px-3.5 py-2 text-right">Staff Salary</th>
                <th className="px-3.5 py-2 text-right">Dept Exp</th>
                <th className="px-3.5 py-2 text-right">Total Cost</th>
                <th className="px-3.5 py-2 text-right">Net Profit</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {activeRows.map((b) => (
                <tr key={b.key}>
                  <td className="px-3.5 py-2 num text-xs text-slate-600 whitespace-nowrap">{b.dt}</td>
                  <td className="px-3.5 py-2 font-semibold text-slate-900">{b.department}</td>
                  <td className="px-3.5 py-2 text-right num text-slate-700">
                    {formatINR(b.posSalesNet)}
                  </td>
                  <td className="px-3.5 py-2 text-right num text-slate-700">
                    {formatINR(b.directSalesNet)}
                  </td>
                  <td className="px-3.5 py-2 text-right num font-semibold text-teal-900">
                    {formatINR(b.totalRevenue)}
                  </td>
                  <td className="px-3.5 py-2 text-right num">
                    <div className="flex items-center justify-end gap-1.5">
                      <span className="font-semibold text-amber-800">
                        {formatINR(b.materialsCost)}
                      </span>
                      {b.issueItems.length > 0 ? (
                        <button
                          type="button"
                          onClick={() =>
                            setDrilldown({
                              title: `Materials Taken · ${b.department} (${b.dt})`,
                              issues: b.issueItems,
                            })
                          }
                          className="px-1.5 py-0.5 text-[10px] font-semibold bg-amber-50 text-amber-800 border border-amber-200 rounded hover:bg-amber-100 cursor-pointer no-print"
                        >
                          {b.issueItems.length} items
                        </button>
                      ) : null}
                    </div>
                  </td>
                  <td className="px-3.5 py-2 text-right num text-xs text-slate-600">
                    {b.totalRevenue > 0 ? `${b.materialCostPct.toFixed(1)}%` : '-'}
                  </td>
                  <td className="px-3.5 py-2 text-right num text-slate-700">
                    {formatINR(b.staffSalaryCost)}
                  </td>
                  <td className="px-3.5 py-2 text-right num text-slate-700">
                    {formatINR(b.deptExpenseCost)}
                  </td>
                  <td className="px-3.5 py-2 text-right num font-semibold text-rose-700">
                    {formatINR(b.totalCost)}
                  </td>
                  <td
                    className={`px-3.5 py-2 text-right num font-bold ${
                      b.netProfit >= 0 ? 'text-emerald-800' : 'text-rose-700'
                    }`}
                  >
                    {formatINR(b.netProfit)}
                  </td>
                </tr>
              ))}
              {activeRows.length === 0 ? (
                <tr>
                  <td colSpan={11} className="px-4 py-8 text-center text-slate-400">
                    No department sales, issues, attendance, or expenses found in this date range.
                  </td>
                </tr>
              ) : (
                <tr className="bg-slate-100 font-bold text-slate-900 border-t-2 border-slate-300">
                  <td colSpan={2} className="px-3.5 py-2.5">
                    TOTAL
                  </td>
                  <td className="px-3.5 py-2.5 text-right num">{formatINR(kpiTotals.posSales)}</td>
                  <td className="px-3.5 py-2.5 text-right num">{formatINR(kpiTotals.directSales)}</td>
                  <td className="px-3.5 py-2.5 text-right num text-teal-900">
                    {formatINR(kpiTotals.revenue)}
                  </td>
                  <td className="px-3.5 py-2.5 text-right num text-amber-900">
                    {formatINR(kpiTotals.materials)}
                  </td>
                  <td className="px-3.5 py-2.5 text-right num text-xs">
                    {kpiTotals.revenue > 0 ? `${kpiTotals.matPct.toFixed(1)}%` : '-'}
                  </td>
                  <td className="px-3.5 py-2.5 text-right num">{formatINR(kpiTotals.salary)}</td>
                  <td className="px-3.5 py-2.5 text-right num">{formatINR(kpiTotals.expenses)}</td>
                  <td className="px-3.5 py-2.5 text-right num text-rose-800">
                    {formatINR(kpiTotals.totalCost)}
                  </td>
                  <td
                    className={`px-3.5 py-2.5 text-right num ${
                      kpiTotals.netProfit >= 0 ? 'text-emerald-800' : 'text-rose-800'
                    }`}
                  >
                    {formatINR(kpiTotals.netProfit)}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Recorded Direct Department Sales Register */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <ArrowRightLeft className="w-4 h-4 text-teal-700" />
            <h2 className="text-sm font-semibold text-slate-900">
              Recorded Direct Department Sales ({filteredDirectSales.length})
            </h2>
          </div>
          <span className="text-xs text-slate-600">
            Net Excl. GST:{' '}
            <strong className="num text-teal-800">
              {formatINR(filteredDirectSales.reduce((s, d) => s + Number(d.salesNet || 0), 0))}
            </strong>
          </span>
        </div>
        <div className="overflow-x-auto max-h-[340px]">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600 sticky top-0">
              <tr>
                <th className="px-3.5 py-2">Date</th>
                <th className="px-3.5 py-2">Department</th>
                <th className="px-3.5 py-2 text-right">Net Sale</th>
                <th className="px-3.5 py-2 text-right">GST</th>
                <th className="px-3.5 py-2 text-right">Gross Total</th>
                <th className="px-3.5 py-2">Collection Split</th>
                <th className="px-3.5 py-2">Notes</th>
                <th className="px-3.5 py-2 text-right no-print">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredDirectSales.map((ds) => {
                const gross = Number(ds.salesNet || 0) + Number(ds.gstAmount || 0);
                const splitParts = [
                  ds.cashAmount ? `Cash ${formatINR(ds.cashAmount)}` : '',
                  ds.upiAmount ? `UPI ${formatINR(ds.upiAmount)}` : '',
                  ds.cardAmount ? `Card ${formatINR(ds.cardAmount)}` : '',
                  ds.dueAmount ? `Due ${formatINR(ds.dueAmount)}` : '',
                ]
                  .filter(Boolean)
                  .join(' · ');
                return (
                  <tr key={ds.id}>
                    <td className="px-3.5 py-2 num text-xs text-slate-600">{ds.dt}</td>
                    <td className="px-3.5 py-2 font-semibold text-slate-900">{ds.department}</td>
                    <td className="px-3.5 py-2 text-right num">{formatINR(ds.salesNet)}</td>
                    <td className="px-3.5 py-2 text-right num text-slate-500">
                      {formatINR(ds.gstAmount)}
                    </td>
                    <td className="px-3.5 py-2 text-right num font-semibold text-teal-800">
                      {formatINR(gross)}
                    </td>
                    <td className="px-3.5 py-2 text-xs text-slate-600">{splitParts || 'Cash'}</td>
                    <td className="px-3.5 py-2 text-xs text-slate-500">{ds.notes || '-'}</td>
                    <td className="px-3.5 py-2 text-right no-print">
                      <div className="flex justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleEditDirectSale(ds)}
                          className="px-2 py-1 text-xs border border-slate-200 rounded hover:bg-slate-50 text-slate-700"
                          title="Edit Sale"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setConfirmState({
                              open: true,
                              title: 'Delete Department Sale',
                              message: `Delete direct sale ${formatINR(ds.salesNet)} for ${ds.department} (${ds.dt})?`,
                              onConfirm: async () => {
                                setConfirmState((s) => ({ ...s, open: false }));
                                const ok = await requireAdminApproval(
                                  'Delete Department Sale',
                                  `${ds.department} · ${ds.dt}`
                                );
                                if (!ok) return;
                                await removeSubdoc(wsId, 'departmentSales', ds.id);
                                notify('success', 'Department sale deleted.');
                                await onReload();
                              },
                            })
                          }
                          className={btnDangerCls}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {filteredDirectSales.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-6 text-center text-slate-400">
                    No direct department sales logged in this range. Click &quot;Add Daily Dept Sale&quot; above if counters record separate daily sales outside POS.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
