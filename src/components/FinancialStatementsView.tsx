import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Download,
  Printer,
  Scale,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import type { TabKey, WorkspaceData } from '../types/inventory';
import {
  computeItemStockSummary,
  formatINR,
  lotBaseAndRate,
  normKey,
  todayStr,
  vendorInvoiceGroups,
  vendorOutstanding,
} from '../utils/fifo';
import { exportRowsToExcel } from '../utils/sqliteBridge';
import {
  btnPrimaryCls,
  btnSecondaryCls,
  inputCls,
  labelCls,
  SectionHeader,
  selectCls,
} from './UiPrimitives';

function prevDateStr(dateStr: string): string {
  const parts = String(dateStr || '').slice(0, 10).split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return '';
  const d = new Date(parts[0], parts[1] - 1, parts[2]);
  d.setDate(d.getDate() - 1);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function FinancialStatementsView({
  data,
  onNavigate,
  notify,
}: {
  data: WorkspaceData;
  onNavigate: (tab: TabKey) => void;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
}) {
  const today = todayStr();
  const thisMonthPrefix = today.slice(0, 7);

  const [periodMode, setPeriodMode] = useState<'THIS_MONTH' | 'ALL' | 'CUSTOM'>('ALL');
  const [fromDt, setFromDt] = useState(`${thisMonthPrefix}-01`);
  const [toDt, setToDt] = useState(today);
  const [viewTab, setViewTab] = useState<'BOTH' | 'PNL' | 'BS'>('BOTH');

  const activeRange = useMemo(() => {
    if (periodMode === 'THIS_MONTH') {
      const [y, m] = thisMonthPrefix.split('-').map(Number);
      const lastDay = new Date(y, m, 0).getDate();
      return {
        from: `${thisMonthPrefix}-01`,
        to: today < `${thisMonthPrefix}-${String(lastDay).padStart(2, '0')}`
          ? today
          : `${thisMonthPrefix}-${String(lastDay).padStart(2, '0')}`,
        label: `Month ${thisMonthPrefix}`,
      };
    }
    if (periodMode === 'CUSTOM') {
      return {
        from: fromDt || '1900-01-01',
        to: toDt || today,
        label: `${fromDt || 'Start'} to ${toDt || today}`,
      };
    }
    return {
      from: '',
      to: today,
      label: `All Books Up To ${today}`,
    };
  }, [periodMode, fromDt, toDt, today, thisMonthPrefix]);

  const financials = useMemo(() => {
    const asOfDt = activeRange.to || today;
    const isPeriodFiltered = Boolean(activeRange.from);
    const inPeriod = (dt?: string) => {
      const s = String(dt || '').slice(0, 10);
      if (!s) return false;
      if (s > asOfDt) return false;
      if (isPeriodFiltered && s < activeRange.from) return false;
      return true;
    };
    const upToAsOf = (dt?: string) => {
      const s = String(dt || '').slice(0, 10);
      return !s || s <= asOfDt;
    };

    const itemsByName = new Map(data.items.map((i) => [normKey(i.name), i]));

    // Helper: Stock value of openingStock lots introduced in a date predicate
    const sumOpeningLotsValue = (pred: (dt: string, legacyId: number, itemName: string) => boolean) => {
      let total = 0;
      for (const op of data.openingStock) {
        const d = String(op.dt || '').slice(0, 10);
        if (!pred(d, Number(op.legacyId || 0), op.item)) continue;
        const itemMaster = itemsByName.get(normKey(op.item));
        const baseu = itemMaster?.uom || itemMaster?.unit || '';
        const { base, unitRate } = lotBaseAndRate(
          op.qty,
          op.rate,
          op.packQty || 1,
          op.packCapacityUom || op.uom || op.unit,
          op.uom || op.unit,
          op.packSize || 'LOOSE',
          baseu
        );
        if (unitRate > 0 && base > 0) total += base * unitRate;
      }
      return total;
    };

    const baselineByItem = new Map(data.stockBaselines.map((b) => [normKey(b.item), b]));
    const isOpeningActive = (d: string, legacyId: number, itemName: string) => {
      const bm = baselineByItem.get(normKey(itemName));
      const baseDt = bm?.baselineDt || '';
      const openCut = Number(bm?.openingCutoffId || 0);
      if (baseDt && openCut > 0 && legacyId <= openCut) return false;
      if (baseDt && d < baseDt) return false;
      return true;
    };

    // 1. Closing stock as on asOfDt
    let closingStockValue = 0;
    for (const it of data.items) {
      closingStockValue += computeItemStockSummary(it.name, data, asOfDt).value;
    }

    // 2. Period Opening Stock
    let periodOpeningStock = 0;
    if (isPeriodFiltered) {
      const dayBefore = prevDateStr(activeRange.from);
      if (dayBefore) {
        for (const it of data.items) {
          periodOpeningStock += computeItemStockSummary(it.name, data, dayBefore).value;
        }
      }
      // Add any opening stock dated inside [from..to]
      periodOpeningStock += sumOpeningLotsValue(
        (d, leg, name) => isOpeningActive(d, leg, name) && d >= activeRange.from && d <= asOfDt
      );
    } else {
      periodOpeningStock = sumOpeningLotsValue(
        (d, leg, name) => isOpeningActive(d, leg, name) && d <= asOfDt
      );
    }

    // 3. Period Purchases (Excl. GST) + Net Invoice Charges (Transport - Discounts + RoundOff)
    const periodPurchases = data.purchases.filter((p) => inPeriod(p.dt));
    const periodPurchaseLotCost = periodPurchases.reduce(
      (s, p) => s + Number(p.qty || 0) * Number(p.rate || 0),
      0
    );
    const periodCharges = vendorInvoiceGroups(data).filter((g) => inPeriod(g.dt));
    const periodPurchaseDiscounts = periodCharges.reduce(
      (s, g) => s + Number(g.charge?.discountAmount || 0),
      0
    );
    const periodPurchaseTransport = periodCharges.reduce(
      (s, g) => s + Number(g.charge?.transport || 0),
      0
    );
    const periodPurchaseRoundOff = periodCharges.reduce(
      (s, g) => s + Number(g.charge?.roundOff || 0),
      0
    );
    const periodNetPurchaseCharges = periodPurchaseRoundOff - periodPurchaseDiscounts;

    // 4. Period Revenue (POS Paid Bills, Excl. GST)
    const periodPaidBills = data.posBills.filter((b) => b.status === 'PAID' && inPeriod(b.dt));
    const periodFoodSalesNet = periodPaidBills.reduce(
      (s, b) => s + Math.max(0, Number(b.subtotal || 0) - Number(b.discountAmount || 0)),
      0
    );
    const periodServiceCharges = periodPaidBills.reduce(
      (s, b) => s + Number(b.serviceCharge || 0) + Number(b.roundOff || 0),
      0
    );
    const periodOutputGst = periodPaidBills.reduce((s, b) => s + Number(b.gstAmount || 0), 0);
    const periodTotalRevenue = periodFoodSalesNet + periodServiceCharges;

    // 5. Period Kitchen FIFO Issues (info), Wastage, & COGS (no double-counting of wastage)
    const periodIssuesCost = data.issues
      .filter((i) => inPeriod(i.dt))
      .reduce((s, i) => s + Number(i.issueCost || 0), 0);
    const periodWastage = data.wastage
      .filter((w) => inPeriod(w.dt))
      .reduce((s, w) => s + Number(w.amount || 0), 0);

    const periodGrossConsumption = Math.max(
      0,
      periodOpeningStock + periodPurchaseLotCost - closingStockValue
    );
    // Separate wastage from material consumption so Net Profit reconciles without double counting
    const periodMaterialCogs = periodGrossConsumption - periodWastage + periodNetPurchaseCharges;
    const grossProfit = periodTotalRevenue - periodMaterialCogs;
    const grossMarginPct = periodTotalRevenue > 0 ? (grossProfit / periodTotalRevenue) * 100 : 0;

    // 6. Period Operating Expenses grouped by category (including GRN Transport / Delivery charges)
    const expCatMap = new Map<string, number>();
    let periodExpensesTotal = 0;
    for (const ex of data.expenses) {
      if (!inPeriod(ex.dt)) continue;
      const amt = Number(ex.amount || 0);
      const cat = String(ex.category || 'GENERAL').trim().toUpperCase() || 'GENERAL';
      expCatMap.set(cat, (expCatMap.get(cat) || 0) + amt);
      periodExpensesTotal += amt;
    }
    if (periodPurchaseTransport > 0.005) {
      expCatMap.set(
        'TRANSPORT CHARGES (GRN)',
        (expCatMap.get('TRANSPORT CHARGES (GRN)') || 0) + periodPurchaseTransport
      );
      periodExpensesTotal += periodPurchaseTransport;
    }
    const expenseBreakdown = Array.from(expCatMap.entries())
      .map(([category, amount]) => ({ category, amount }))
      .sort((a, b) => b.amount - a.amount);

    const netProfit = grossProfit - periodWastage - periodExpensesTotal;
    const netMarginPct = periodTotalRevenue > 0 ? (netProfit / periodTotalRevenue) * 100 : 0;

    // ==================== CUMULATIVE BALANCE SHEET AS ON asOfDt ====================
    const allOpeningStockVal = sumOpeningLotsValue(
      (d, leg, name) => isOpeningActive(d, leg, name) && d <= asOfDt
    );
    const allPurchasesUpTo = data.purchases.filter((p) => upToAsOf(p.dt));
    const allPurchaseLotCost = allPurchasesUpTo.reduce(
      (s, p) => s + Number(p.qty || 0) * Number(p.rate || 0),
      0
    );
    const allGroupsUpTo = vendorInvoiceGroups(data).filter((g) => upToAsOf(g.dt));
    const allNetPurchaseCharges = allGroupsUpTo.reduce(
      (s, g) =>
        s +
        Number(g.charge?.transport || 0) -
        Number(g.charge?.discountAmount || 0) +
        Number(g.charge?.roundOff || 0),
      0
    );

    const allPaidBills = data.posBills.filter((b) => b.status === 'PAID' && upToAsOf(b.dt));
    const allSalesNet = allPaidBills.reduce(
      (s, b) =>
        s +
        Math.max(0, Number(b.subtotal || 0) - Number(b.discountAmount || 0)) +
        Number(b.serviceCharge || 0) +
        Number(b.roundOff || 0),
      0
    );
    const allOutputGst = allPaidBills.reduce((s, b) => s + Number(b.gstAmount || 0), 0);

    // Input GST up to asOfDt
    const allInputGst = allGroupsUpTo.reduce((s, g) => {
      const lineSub = g.lines.reduce((x, l) => x + Number(l.qty || 0) * Number(l.rate || 0), 0);
      const lineGst = g.lines.reduce(
        (x, l) => x + (Number(l.qty || 0) * Number(l.rate || 0) * Number(l.gst || 0)) / 100,
        0
      );
      const ch = g.charge;
      if (!ch) return s + lineGst;
      const tGst = (Number(ch.transport || 0) * Number(ch.transportGst || 0)) / 100;
      let itemGst = 0;
      if (ch.discountGst === undefined || ch.discountGst === null) {
        const disc = Number(ch.discountAmount || 0);
        for (const l of g.lines) {
          const lb = Number(l.qty || 0) * Number(l.rate || 0);
          const share = lineSub > 0 ? lb / lineSub : 0;
          itemGst += (Math.max(0, lb - disc * share) * Number(l.gst || 0)) / 100;
        }
      } else {
        itemGst = lineGst - (Number(ch.discountAmount || 0) * Number(ch.discountGst || 0)) / 100;
      }
      return s + itemGst + tGst;
    }, 0);

    const netGstDiff = allOutputGst - allInputGst; // >= 0 => GST Payable, < 0 => GST Input Credit

    // Cash & Bank flow
    const posCashReceipts = allPaidBills.reduce((s, b) => s + Number(b.cashAmount || 0), 0);
    const posBankReceipts = allPaidBills.reduce(
      (s, b) => s + Number(b.upiAmount || 0) + Number(b.cardAmount || 0),
      0
    );
    const posDueReceivables = allPaidBills
      .filter((b) => b.paymentMode === 'DUE')
      .reduce((s, b) => s + Number(b.grandTotal || 0), 0);

    const cashPurchasesPaid = allGroupsUpTo
      .filter((g) => g.purchaseType === 'CASH')
      .reduce((s, g) => s + g.total, 0);
    const vendorPaymentsPaid = data.vendorTransactions
      .filter((t) => normKey(t.type) === 'PAYMENT' && upToAsOf(t.dt))
      .reduce((s, t) => s + Number(t.amount || 0), 0);
    const operatingExpensesPaid = data.expenses
      .filter((e) => upToAsOf(e.dt))
      .reduce((s, e) => s + Number(e.amount || 0), 0);

    const netCashPool =
      posCashReceipts +
      posBankReceipts -
      (cashPurchasesPaid + vendorPaymentsPaid + operatingExpensesPaid);

    // Liabilities: Sundry Creditors
    const vendorPayableRows = data.suppliers
      .map((sup) => ({
        name: sup.name,
        outstanding: vendorOutstanding(sup.name, data, asOfDt),
      }))
      .filter((v) => Math.abs(v.outstanding) > 0.01)
      .sort((a, b) => b.outstanding - a.outstanding);

    const sundryCreditorsTotal = data.suppliers.reduce(
      (s, sup) => s + vendorOutstanding(sup.name, data, asOfDt),
      0
    );

    const supplierOpeningTotal = data.suppliers
      .filter((sup) => !sup.openingDate || String(sup.openingDate).slice(0, 10) <= asOfDt)
      .reduce((s, sup) => s + Number(sup.openingBalance || 0), 0);

    const openingNetCapital = allOpeningStockVal - supplierOpeningTotal;
    const allExpensesTotal = data.expenses
      .filter((e) => upToAsOf(e.dt))
      .reduce((s, e) => s + Number(e.amount || 0), 0);
    const cumulativeCogs =
      allOpeningStockVal + allPurchaseLotCost + allNetPurchaseCharges - closingStockValue;
    const cumulativeRetainedEarnings = allSalesNet - cumulativeCogs - allExpensesTotal;

    const totalAssets =
      closingStockValue +
      (netCashPool >= 0 ? netCashPool : 0) +
      posDueReceivables +
      (netGstDiff < 0 ? Math.abs(netGstDiff) : 0);

    const totalLiabilitiesAndEquity =
      sundryCreditorsTotal +
      (netGstDiff >= 0 ? netGstDiff : 0) +
      (netCashPool < 0 ? Math.abs(netCashPool) : 0) +
      openingNetCapital +
      cumulativeRetainedEarnings;

    const reconciliationDiff = Number((totalAssets - totalLiabilitiesAndEquity).toFixed(2));

    return {
      asOfDt,
      paidBillCount: periodPaidBills.length,
      periodFoodSalesNet,
      periodServiceCharges,
      periodOutputGst,
      periodTotalRevenue,
      periodOpeningStock,
      periodPurchaseLotCost,
      periodPurchaseDiscounts,
      periodPurchaseTransport,
      periodPurchaseRoundOff,
      periodNetPurchaseCharges,
      closingStockValue,
      periodIssuesCost,
      periodWastage,
      periodMaterialCogs,
      grossProfit,
      grossMarginPct,
      expenseBreakdown,
      periodExpensesTotal,
      netProfit,
      netMarginPct,
      // Balance Sheet
      posCashReceipts,
      posBankReceipts,
      cashPurchasesPaid,
      vendorPaymentsPaid,
      operatingExpensesPaid,
      netCashPool,
      posDueReceivables,
      allInputGst,
      allOutputGst,
      netGstDiff,
      sundryCreditorsTotal,
      vendorPayableRows,
      openingNetCapital,
      cumulativeRetainedEarnings,
      totalAssets,
      totalLiabilitiesAndEquity,
      reconciliationDiff,
    };
  }, [data, activeRange, today]);

  const handleExportStatements = () => {
    const cols = ['Statement', 'Section', 'Particulars', 'Amount (INR)'];
    const rows: (string | number)[][] = [
      ['PROFIT & LOSS', 'Header', `Period: ${activeRange.label}`, ''],
      ['PROFIT & LOSS', 'Income', 'POS Food & Beverage Sales (Excl. GST)', Number(financials.periodFoodSalesNet.toFixed(2))],
      ['PROFIT & LOSS', 'Income', 'Packaging & Service Charges', Number(financials.periodServiceCharges.toFixed(2))],
      ['PROFIT & LOSS', 'Income', 'Total Operating Revenue', Number(financials.periodTotalRevenue.toFixed(2))],
      ['PROFIT & LOSS', 'COGS', 'Opening Stock (FIFO)', Number(financials.periodOpeningStock.toFixed(2))],
      ['PROFIT & LOSS', 'COGS', 'Purchases (Taxable)', Number(financials.periodPurchaseLotCost.toFixed(2))],
      ['PROFIT & LOSS', 'COGS', 'Invoice Round-Off Less Discounts', Number(financials.periodNetPurchaseCharges.toFixed(2))],
      ['PROFIT & LOSS', 'COGS', 'Less: Closing Stock (FIFO)', Number((-financials.closingStockValue).toFixed(2))],
      ['PROFIT & LOSS', 'COGS', 'Cost of Goods Sold (Net of Wastage)', Number(financials.periodMaterialCogs.toFixed(2))],
      ['PROFIT & LOSS', 'Summary', 'GROSS PROFIT / (LOSS)', Number(financials.grossProfit.toFixed(2))],
      ['PROFIT & LOSS', 'Expense', 'Stock Wastage & Expiry Loss', Number(financials.periodWastage.toFixed(2))],
      ...financials.expenseBreakdown.map((e) => [
        'PROFIT & LOSS',
        'Expense',
        `Operating Expense: ${e.category}`,
        Number(e.amount.toFixed(2)),
      ]),
      ['PROFIT & LOSS', 'Summary', 'NET PROFIT / (LOSS)', Number(financials.netProfit.toFixed(2))],
      ['', '', '', ''],
      ['BALANCE SHEET', 'Header', `As On Date: ${financials.asOfDt}`, ''],
      ['BALANCE SHEET', 'Assets', 'Closing Inventory / Stock in Hand (FIFO)', Number(financials.closingStockValue.toFixed(2))],
      ['BALANCE SHEET', 'Assets', 'Cash & Bank Balance (Net POS Collections)', financials.netCashPool >= 0 ? Number(financials.netCashPool.toFixed(2)) : 0],
      ['BALANCE SHEET', 'Assets', 'Customer Receivables (POS Due Bills)', Number(financials.posDueReceivables.toFixed(2))],
      ['BALANCE SHEET', 'Assets', 'Input GST Tax Credit Receivable', financials.netGstDiff < 0 ? Number(Math.abs(financials.netGstDiff).toFixed(2)) : 0],
      ['BALANCE SHEET', 'Assets', 'TOTAL ASSETS', Number(financials.totalAssets.toFixed(2))],
      ['BALANCE SHEET', 'Liabilities & Equity', 'Sundry Creditors (Vendor Payables)', Number(financials.sundryCreditorsTotal.toFixed(2))],
      ['BALANCE SHEET', 'Liabilities & Equity', 'Net Output GST Payable', financials.netGstDiff >= 0 ? Number(financials.netGstDiff.toFixed(2)) : 0],
      ['BALANCE SHEET', 'Liabilities & Equity', 'Owner Cash Funding / Working Capital Utilized', financials.netCashPool < 0 ? Number(Math.abs(financials.netCashPool).toFixed(2)) : 0],
      ['BALANCE SHEET', 'Liabilities & Equity', 'Opening Net Capital', Number(financials.openingNetCapital.toFixed(2))],
      ['BALANCE SHEET', 'Liabilities & Equity', 'Retained Earnings (Cumulative Net Profit/Loss)', Number(financials.cumulativeRetainedEarnings.toFixed(2))],
      ['BALANCE SHEET', 'Liabilities & Equity', 'TOTAL LIABILITIES & EQUITY', Number(financials.totalLiabilitiesAndEquity.toFixed(2))],
    ];
    exportRowsToExcel(
      `PnL_Balance_Sheet_${data.workspace.restaurantName.replace(/\s+/g, '_')}_${financials.asOfDt}.xlsx`,
      cols,
      rows
    );
    notify('success', 'Exported Profit & Loss and Balance Sheet to Excel.');
  };

  return (
    <div className="space-y-6">
      <div className="no-print">
        <SectionHeader
          title="Profit & Loss Statement and Balance Sheet"
          subtitle="Live Trading Account, Net Profit & Loss, and Asset/Liability Balance Sheet calculated directly from POS sales, FIFO inventory, vendor ledgers, GST, and expenses."
          actions={
            <div className="flex flex-wrap items-end gap-2">
              <div>
                <label className={labelCls}>Period</label>
                <select
                  className={selectCls}
                  value={periodMode}
                  onChange={(e) => setPeriodMode(e.target.value as 'THIS_MONTH' | 'ALL' | 'CUSTOM')}
                >
                  <option value="ALL">All Dates (Overall Books)</option>
                  <option value="THIS_MONTH">Current Month ({thisMonthPrefix})</option>
                  <option value="CUSTOM">Custom Date Range</option>
                </select>
              </div>
              {periodMode === 'CUSTOM' ? (
                <>
                  <div>
                    <label className={labelCls}>From</label>
                    <input
                      type="date"
                      className={inputCls}
                      value={fromDt}
                      onChange={(e) => setFromDt(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>To</label>
                    <input
                      type="date"
                      className={inputCls}
                      value={toDt}
                      onChange={(e) => setToDt(e.target.value)}
                    />
                  </div>
                </>
              ) : null}
              <button
                type="button"
                onClick={handleExportStatements}
                className={btnSecondaryCls}
              >
                <Download className="w-4 h-4" />
                Export Excel
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className={btnPrimaryCls}
              >
                <Printer className="w-4 h-4" />
                Print Statement
              </button>
            </div>
          }
        />
      </div>

      {/* Print-only Header */}
      <div className="hidden print:block border-b border-slate-300 pb-3 mb-4">
        <div className="text-lg font-bold text-slate-900">
          {data.workspace.restaurantName} — Financial Statements (P&amp;L &amp; Balance Sheet)
        </div>
        <div className="text-xs text-slate-600 mt-1">
          Period: {activeRange.label} · Balance Sheet As On: {financials.asOfDt}
        </div>
      </div>

      {/* View Switcher (No-Print) */}
      <div className="flex flex-wrap items-center justify-between gap-3 no-print">
        <div className="inline-flex rounded-md border border-slate-200 p-0.5 bg-white text-xs">
          {(
            [
              { key: 'BOTH', label: 'Combined View (P&L + Balance Sheet)' },
              { key: 'PNL', label: 'Profit & Loss Only' },
              { key: 'BS', label: 'Balance Sheet Only' },
            ] as const
          ).map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setViewTab(t.key)}
              className={`px-3 py-1.5 rounded font-medium cursor-pointer ${
                viewTab === t.key
                  ? 'bg-teal-700 text-white'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-3 text-xs text-slate-500">
          <span>
            {financials.paidBillCount === 0
              ? 'Note: Enter customer bills in POS Customer Billing to record food sales revenue.'
              : `${financials.paidBillCount} paid POS customer bills included in revenue.`}
          </span>
          <button
            type="button"
            onClick={() => onNavigate('pos_billing')}
            className="text-teal-700 font-medium hover:underline cursor-pointer"
          >
            Open POS Billing →
          </button>
        </div>
      </div>

      {/* Top 4 Executive Financial KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs font-medium text-slate-500 uppercase tracking-wider">
            Net Sales Revenue
          </div>
          <div className="mt-1.5 text-2xl font-semibold text-slate-900 num">
            {formatINR(financials.periodTotalRevenue)}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            Excl. GST · Output GST {formatINR(financials.periodOutputGst)}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs font-medium text-slate-500 uppercase tracking-wider">
            Gross Profit
          </div>
          <div
            className={`mt-1.5 text-2xl font-semibold num ${
              financials.grossProfit >= 0 ? 'text-slate-900' : 'text-red-700'
            }`}
          >
            {formatINR(financials.grossProfit)}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            Gross Margin: <span className="num font-medium">{financials.grossMarginPct.toFixed(1)}%</span>
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs font-medium text-slate-500 uppercase tracking-wider flex items-center justify-between">
            <span>Net Profit / (Loss)</span>
            {financials.netProfit >= 0 ? (
              <TrendingUp className="w-4 h-4 text-emerald-600" />
            ) : (
              <TrendingDown className="w-4 h-4 text-red-600" />
            )}
          </div>
          <div
            className={`mt-1.5 text-2xl font-bold num ${
              financials.netProfit >= 0 ? 'text-emerald-700' : 'text-red-700'
            }`}
          >
            {formatINR(financials.netProfit)}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            Net Margin: <span className="num font-medium">{financials.netMarginPct.toFixed(1)}%</span> · Exp+Waste {formatINR(financials.periodExpensesTotal + financials.periodWastage)}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs font-medium text-slate-500 uppercase tracking-wider flex items-center justify-between">
            <span>Balance Sheet Footing</span>
            <Scale className="w-4 h-4 text-teal-700" />
          </div>
          <div className="mt-1.5 text-2xl font-semibold text-teal-900 num">
            {formatINR(financials.totalAssets)}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            As on {financials.asOfDt} · Payables {formatINR(financials.sundryCreditorsTotal)}
          </div>
        </div>
      </div>

      {/* SECTION 1: TRADING & PROFIT AND LOSS STATEMENT */}
      {viewTab === 'BOTH' || viewTab === 'PNL' ? (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Trading &amp; Profit and Loss Account
              </h2>
              <div className="text-xs text-slate-500">
                Period: {activeRange.label} · All amounts excluding GST
              </div>
            </div>
            <div className="text-xs font-medium text-slate-600">
              Kitchen FIFO Issues in Period:{' '}
              <span className="num font-semibold text-slate-900">
                {formatINR(financials.periodIssuesCost)}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
            {/* LEFT: Cost of Goods Sold & Expenses */}
            <div className="p-4 space-y-3">
              <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Dr. — Cost of Materials &amp; Operating Expenses
              </div>
              <table className="w-full text-xs">
                <tbody className="divide-y divide-slate-100">
                  <tr>
                    <td className="py-2 text-slate-700">Opening Stock (FIFO Valuation)</td>
                    <td className="py-2 text-right num font-medium text-slate-900">
                      {formatINR(financials.periodOpeningStock)}
                    </td>
                  </tr>
                  <tr>
                    <td className="py-2 text-slate-700">(+) Purchases (Excl. GST)</td>
                    <td className="py-2 text-right num font-medium text-slate-900">
                      {formatINR(financials.periodPurchaseLotCost)}
                    </td>
                  </tr>
                  {Math.abs(financials.periodNetPurchaseCharges) > 0.01 ? (
                    <tr>
                      <td className="py-2 text-slate-600">
                        (+) Purchase Round-Off Less Discounts
                      </td>
                      <td className="py-2 text-right num text-slate-800">
                        {formatINR(financials.periodNetPurchaseCharges)}
                      </td>
                    </tr>
                  ) : null}
                  <tr>
                    <td className="py-2 text-slate-700">(-) Closing Stock (FIFO As On {financials.asOfDt})</td>
                    <td className="py-2 text-right num font-medium text-teal-800">
                      -{formatINR(financials.closingStockValue)}
                    </td>
                  </tr>
                  <tr className="bg-slate-50 font-semibold">
                    <td className="py-2 px-2 text-slate-900">
                      Cost of Goods Sold (COGS, Net of Wastage)
                    </td>
                    <td className="py-2 px-2 text-right num text-slate-900">
                      {formatINR(financials.periodMaterialCogs)}
                    </td>
                  </tr>

                  <tr>
                    <td className="py-2 pt-3 text-slate-700 font-medium">
                      Stock Wastage &amp; Expiry Loss
                    </td>
                    <td className="py-2 pt-3 text-right num text-red-700 font-medium">
                      {formatINR(financials.periodWastage)}
                    </td>
                  </tr>

                  {financials.expenseBreakdown.map((ex) => (
                    <tr key={ex.category}>
                      <td className="py-2 text-slate-700">Expense · {ex.category}</td>
                      <td className="py-2 text-right num text-slate-800">
                        {formatINR(ex.amount)}
                      </td>
                    </tr>
                  ))}
                  {financials.expenseBreakdown.length === 0 ? (
                    <tr>
                      <td className="py-2 text-slate-400">
                        Operating Expenses (Rent, Salaries, Gas, Power)
                      </td>
                      <td className="py-2 text-right num text-slate-400">{formatINR(0)}</td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>

            {/* RIGHT: Revenue & Profit Summary */}
            <div className="p-4 flex flex-col justify-between space-y-4">
              <div className="space-y-3">
                <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Cr. — Sales Revenue &amp; Profit Summary
                </div>
                <table className="w-full text-xs">
                  <tbody className="divide-y divide-slate-100">
                    <tr>
                      <td className="py-2 text-slate-700">
                        Customer POS Food &amp; Beverage Sales (Excl. GST)
                      </td>
                      <td className="py-2 text-right num font-semibold text-slate-900">
                        {formatINR(financials.periodFoodSalesNet)}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2 text-slate-700">Packaging / Service Charges</td>
                      <td className="py-2 text-right num text-slate-800">
                        {formatINR(financials.periodServiceCharges)}
                      </td>
                    </tr>
                    <tr className="bg-slate-50 font-semibold">
                      <td className="py-2 px-2 text-slate-900">Total Operating Income</td>
                      <td className="py-2 px-2 text-right num text-slate-900">
                        {formatINR(financials.periodTotalRevenue)}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2 pt-3 text-slate-700 font-medium">Gross Profit (Income - COGS)</td>
                      <td
                        className={`py-2 pt-3 text-right num font-semibold ${
                          financials.grossProfit >= 0 ? 'text-slate-900' : 'text-red-700'
                        }`}
                      >
                        {formatINR(financials.grossProfit)}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2 text-slate-700">
                        Less: Indirect Expenses &amp; Stock Wastage
                      </td>
                      <td className="py-2 text-right num text-red-700">
                        -{formatINR(financials.periodExpensesTotal + financials.periodWastage)}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>

              <div
                className={`p-4 rounded-lg border flex items-center justify-between ${
                  financials.netProfit >= 0
                    ? 'border-emerald-200 bg-emerald-50/50'
                    : 'border-red-200 bg-red-50/40'
                }`}
              >
                <div>
                  <div className="text-xs font-semibold uppercase tracking-wider text-slate-600">
                    {financials.netProfit >= 0 ? 'Net Profit for Period' : 'Net Loss for Period'}
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    After COGS, Wastage, and Operating Expenses
                  </div>
                </div>
                <div
                  className={`text-2xl font-bold num ${
                    financials.netProfit >= 0 ? 'text-emerald-800' : 'text-red-700'
                  }`}
                >
                  {formatINR(financials.netProfit)}
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {/* SECTION 2: BALANCE SHEET */}
      {viewTab === 'BOTH' || viewTab === 'BS' ? (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Balance Sheet (Statement of Financial Position)
              </h2>
              <div className="text-xs text-slate-500">
                As on {financials.asOfDt} · {data.workspace.restaurantName}
              </div>
            </div>
            <div className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
              <CheckCircle2 className="w-4 h-4" />
              {Math.abs(financials.reconciliationDiff) < 1
                ? 'Assets = Liabilities & Equity (Balanced)'
                : `Variance: ${formatINR(financials.reconciliationDiff)}`}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
            {/* LEFT: LIABILITIES & OWNER'S EQUITY */}
            <div className="p-4 flex flex-col justify-between space-y-4">
              <div className="space-y-3">
                <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Liabilities &amp; Owner&apos;s Equity
                </div>
                <table className="w-full text-xs">
                  <tbody className="divide-y divide-slate-100">
                    <tr>
                      <td className="py-2 font-medium text-slate-800">
                        Sundry Creditors (Vendor Payables)
                        <div className="text-[11px] font-normal text-slate-500">
                          {financials.vendorPayableRows.length} vendor(s) with balance
                        </div>
                      </td>
                      <td className="py-2 text-right num font-semibold text-slate-900 align-top">
                        {formatINR(financials.sundryCreditorsTotal)}
                      </td>
                    </tr>

                    {financials.netGstDiff >= 0 ? (
                      <tr>
                        <td className="py-2 text-slate-700">
                          Net GST Payable (Output GST {formatINR(financials.allOutputGst)} - Input GST{' '}
                          {formatINR(financials.allInputGst)})
                        </td>
                        <td className="py-2 text-right num font-medium text-slate-900">
                          {formatINR(financials.netGstDiff)}
                        </td>
                      </tr>
                    ) : null}

                    {financials.netCashPool < 0 ? (
                      <tr>
                        <td className="py-2 text-slate-700">
                          Owner Cash Funding / Working Capital Utilized
                          <div className="text-[11px] text-slate-500">
                            Outflows paid ({formatINR(financials.cashPurchasesPaid + financials.vendorPaymentsPaid + financials.operatingExpensesPaid)}) − POS Cash/UPI/Card ({formatINR(financials.posCashReceipts + financials.posBankReceipts)})
                          </div>
                        </td>
                        <td className="py-2 text-right num font-medium text-slate-900 align-top">
                          {formatINR(Math.abs(financials.netCashPool))}
                        </td>
                      </tr>
                    ) : null}

                    <tr>
                      <td className="py-2 text-slate-700">
                        Opening Net Capital (Opening Stock − Opening Payables)
                      </td>
                      <td className="py-2 text-right num font-medium text-slate-900">
                        {formatINR(financials.openingNetCapital)}
                      </td>
                    </tr>

                    <tr>
                      <td className="py-2 text-slate-700">
                        Retained Earnings (Cumulative Net Profit / Loss)
                      </td>
                      <td
                        className={`py-2 text-right num font-semibold ${
                          financials.cumulativeRetainedEarnings >= 0
                            ? 'text-emerald-700'
                            : 'text-red-700'
                        }`}
                      >
                        {formatINR(financials.cumulativeRetainedEarnings)}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>

              <div className="pt-3 border-t border-slate-300 flex items-center justify-between text-sm font-bold text-slate-900">
                <span>TOTAL LIABILITIES &amp; EQUITY</span>
                <span className="num text-base">{formatINR(financials.totalLiabilitiesAndEquity)}</span>
              </div>
            </div>

            {/* RIGHT: ASSETS */}
            <div className="p-4 flex flex-col justify-between space-y-4">
              <div className="space-y-3">
                <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Assets
                </div>
                <table className="w-full text-xs">
                  <tbody className="divide-y divide-slate-100">
                    <tr>
                      <td className="py-2 font-medium text-slate-800">
                        Closing Inventory / Stock in Hand (FIFO)
                        <div className="text-[11px] font-normal text-slate-500">
                          {data.items.length} master items valued as on {financials.asOfDt}
                        </div>
                      </td>
                      <td className="py-2 text-right num font-semibold text-slate-900 align-top">
                        {formatINR(financials.closingStockValue)}
                      </td>
                    </tr>

                    <tr>
                      <td className="py-2 text-slate-700">
                        Cash &amp; Bank / UPI / Card Balance
                        <div className="text-[11px] text-slate-500">
                          POS Cash {formatINR(financials.posCashReceipts)} · UPI/Card{' '}
                          {formatINR(financials.posBankReceipts)} − Outflows Paid
                        </div>
                      </td>
                      <td className="py-2 text-right num font-medium text-slate-900 align-top">
                        {formatINR(financials.netCashPool >= 0 ? financials.netCashPool : 0)}
                      </td>
                    </tr>

                    <tr>
                      <td className="py-2 text-slate-700">
                        Customer Receivables (Unpaid / Credit POS Bills)
                      </td>
                      <td className="py-2 text-right num font-medium text-slate-900">
                        {formatINR(financials.posDueReceivables)}
                      </td>
                    </tr>

                    {financials.netGstDiff < 0 ? (
                      <tr>
                        <td className="py-2 text-slate-700">
                          Input GST Tax Credit Receivable
                          <div className="text-[11px] text-slate-500">
                            Input GST {formatINR(financials.allInputGst)} − Output GST{' '}
                            {formatINR(financials.allOutputGst)}
                          </div>
                        </td>
                        <td className="py-2 text-right num font-medium text-teal-800 align-top">
                          {formatINR(Math.abs(financials.netGstDiff))}
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>

                {financials.vendorPayableRows.length > 0 ? (
                  <div className="pt-3 border-t border-slate-100">
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        Top Vendor Payables Breakdown
                      </span>
                      <button
                        type="button"
                        onClick={() => onNavigate('vendor_payments')}
                        className="text-[11px] font-medium text-teal-700 hover:underline cursor-pointer no-print"
                      >
                        Settle Vendor →
                      </button>
                    </div>
                    <div className="space-y-1 max-h-36 overflow-y-auto">
                      {financials.vendorPayableRows.slice(0, 8).map((v) => (
                        <div key={v.name} className="flex justify-between text-xs text-slate-600">
                          <span className="truncate pr-2">{v.name}</span>
                          <span className="num font-medium text-slate-800 shrink-0">
                            {formatINR(v.outstanding)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>

              <div className="pt-3 border-t border-slate-300 flex items-center justify-between text-sm font-bold text-slate-900">
                <span>TOTAL ASSETS</span>
                <span className="num text-base text-teal-900">{formatINR(financials.totalAssets)}</span>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
