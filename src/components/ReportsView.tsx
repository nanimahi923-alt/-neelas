import React, { useEffect, useMemo, useState } from 'react';
import { Download, Printer, Search, X } from 'lucide-react';
import { resolveStaffDepartments, type StaffSession, type WorkspaceData } from '../types/inventory';
import {
  computeAllStockLedgersForPeriod,
  computeAllVendorPeriodSummaries,
  formatINR,
  formatQty,
  normKey,
  todayStr,
  vendorInvoiceGroups,
} from '../utils/fifo';
import {
  isExpenseCategoryName,
  STANDARD_HOTEL_TAXONOMY,
  STANDARD_PRIMARY_CATEGORIES,
  STANDARD_SUBCAT_LOOKUP,
} from '../utils/itemClassification';
import { exportRowsToExcel } from '../utils/sqliteBridge';
import { btnPrimaryCls, btnSecondaryCls, inputCls, labelCls, SectionHeader, selectCls } from './UiPrimitives';

type ReportType =
  | 'STOCK_LEDGER'
  | 'POS_SALES'
  | 'POS_NC'
  | 'POS_DISCOUNT'
  | 'POS_ITEM_CANCELLED'
  | 'DEPT_COSTING'
  | 'PURCHASE_REGISTER'
  | 'PURCHASE_ITEM_WISE'
  | 'STOCK_OUT_DEPT'
  | 'VENDOR_OUTSTANDING'
  | 'WASTAGE'
  | 'ATTENDANCE_PAYROLL'
  | 'EXPENSES';

export function ReportsView({
  data,
  staffSession,
}: {
  data: WorkspaceData;
  staffSession?: StaffSession;
}) {
  const today = todayStr();
  const [reportType, setReportType] = useState<ReportType>('STOCK_LEDGER');
  const [fromDt, setFromDt] = useState(`${today.slice(0, 7)}-01`);
  const [toDt, setToDt] = useState(today);
  const [deptFilter, setDeptFilter] = useState('ALL');
  const [catFilter, setCatFilter] = useState('ALL');
  const [vendorFilter, setVendorFilter] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [visibleLimit, setVisibleLimit] = useState(150);

  useEffect(() => {
    setVisibleLimit(150);
  }, [reportType, fromDt, toDt, deptFilter, catFilter, vendorFilter, searchQuery]);

  useEffect(() => {
    const onBeforePrint = () => setVisibleLimit(Number.MAX_SAFE_INTEGER);
    window.addEventListener('beforeprint', onBeforePrint);
    return () => window.removeEventListener('beforeprint', onBeforePrint);
  }, []);

  const assignedDepts = useMemo(
    () => resolveStaffDepartments(staffSession),
    [staffSession]
  );
  const isDeptScoped =
    assignedDepts.length > 0 &&
    staffSession?.role !== 'ADMIN' &&
    staffSession?.role !== 'STORE';
  const assignedDeptKeys = useMemo(
    () => new Set(assignedDepts.map((d) => normKey(d))),
    [assignedDepts]
  );
  const visibleDepts = useMemo(
    () =>
      isDeptScoped
        ? data.departments.filter((d) => assignedDeptKeys.has(normKey(d.name)))
        : data.departments,
    [data.departments, isDeptScoped, assignedDeptKeys]
  );
  const effectiveDeptFilter =
    isDeptScoped && deptFilter !== 'ALL' && !assignedDeptKeys.has(normKey(deptFilter))
      ? 'ALL'
      : deptFilter;
  const matchesDept = (deptVal?: string) => {
    const dk = normKey(deptVal);
    if (effectiveDeptFilter !== 'ALL') return dk === normKey(effectiveDeptFilter);
    if (isDeptScoped) return Boolean(dk) && assignedDeptKeys.has(dk);
    return true;
  };

  const vendorOptions = useMemo(() => {
    const names = new Map<string, string>();
    for (const s of data.suppliers) {
      if (s.name) names.set(normKey(s.name), s.name.trim());
    }
    for (const p of data.purchases) {
      if (p.supplier && !names.has(normKey(p.supplier))) {
        names.set(normKey(p.supplier), p.supplier.trim());
      }
    }
    return Array.from(names.values()).sort((a, b) => a.localeCompare(b));
  }, [data.suppliers, data.purchases]);

  const itemVendorMap = useMemo(() => {
    const map = new Map<string, { primary: string; all: Set<string> }>();
    const ensure = (itemName: string) => {
      const k = normKey(itemName);
      let entry = map.get(k);
      if (!entry) {
        entry = { primary: '', all: new Set<string>() };
        map.set(k, entry);
      }
      return entry;
    };

    const sortedPurchases = [...data.purchases].sort((a, b) => (a.dt > b.dt ? -1 : a.dt < b.dt ? 1 : 0));
    for (const p of sortedPurchases) {
      if (!p.item || !p.supplier) continue;
      const entry = ensure(p.item);
      if (!entry.primary) entry.primary = p.supplier.trim();
      entry.all.add(normKey(p.supplier));
    }
    for (const iv of data.itemVendors) {
      if (!iv.item || !iv.vendor) continue;
      const entry = ensure(iv.item);
      if (!entry.primary) entry.primary = iv.vendor.trim();
      entry.all.add(normKey(iv.vendor));
    }
    for (const vc of data.vendorContracts) {
      if (!vc.item || !vc.vendor) continue;
      const entry = ensure(vc.item);
      if (!entry.primary) entry.primary = vc.vendor.trim();
      entry.all.add(normKey(vc.vendor));
    }
    return map;
  }, [data.purchases, data.itemVendors, data.vendorContracts]);

  const itemCatMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const i of data.items) {
      if (i.name) map.set(normKey(i.name), i.category || '');
    }
    return map;
  }, [data.items]);

  const itemSubCatMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const i of data.items) {
      if (i.name && i.subCategory) map.set(normKey(i.name), i.subCategory);
    }
    return map;
  }, [data.items]);

  const matchesCategoryFilter = (cat?: string, subCat?: string) => {
    if (catFilter === 'ALL') return true;
    const fk = normKey(catFilter);
    return normKey(cat || '') === fk || normKey(subCat || '') === fk;
  };

  const itemHsnMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const i of data.items) {
      if (i.name && i.hsnCode) map.set(normKey(i.name), i.hsnCode);
    }
    return map;
  }, [data.items]);

  const inRange = (dt: string) => {
    const s = String(dt || '').slice(0, 10);
    return (!fromDt || s >= fromDt) && (!toDt || s <= toDt);
  };

  const report = useMemo<{ columns: string[]; rows: (string | number)[][] }>(() => {
    if (reportType === 'STOCK_LEDGER') {
      const summaryMap = computeAllStockLedgersForPeriod(data, fromDt || undefined, toDt || undefined);
      const cols = ['Item', 'Category', 'Vendor', 'UOM', 'Opening', 'Purchased', 'Issued', 'Wastage', 'Closing', 'Value (₹)'];
      const rows = [...data.items]
        .filter((i) => {
          if (!matchesCategoryFilter(i.category, i.subCategory)) return false;
          if (effectiveDeptFilter !== 'ALL' && normKey(i.department) !== normKey(effectiveDeptFilter)) return false;
          if (isDeptScoped && i.department && !assignedDeptKeys.has(normKey(i.department))) return false;
          if (vendorFilter !== 'ALL') {
            const vInfo = itemVendorMap.get(normKey(i.name));
            if (!vInfo || !vInfo.all.has(normKey(vendorFilter))) return false;
          }
          return true;
        })
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((i) => {
          const s = summaryMap.get(normKey(i.name)) || {
            opening: 0,
            purchased: 0,
            issued: 0,
            wastage: 0,
            closing: 0,
            value: 0,
          };
          const vInfo = itemVendorMap.get(normKey(i.name));
          const displayVendor = vendorFilter !== 'ALL' ? vendorFilter : vInfo?.primary || '-';
          return [
            i.name,
            i.subCategory ? `${i.category} · ${i.subCategory}` : i.category,
            displayVendor,
            i.uom,
            Number(s.opening.toFixed(3)),
            Number(s.purchased.toFixed(3)),
            Number(s.issued.toFixed(3)),
            Number(s.wastage.toFixed(3)),
            Number(s.closing.toFixed(3)),
            Number(s.value.toFixed(2)),
          ];
        });
      return { columns: cols, rows };
    }

    if (reportType === 'POS_SALES') {
      const cols = [
        'Date',
        'Bill No',
        'Type',
        'Table / Customer',
        'Payment',
        'Subtotal (₹)',
        'Discount (₹)',
        'GST (₹)',
        'Grand Total (₹)',
      ];
      const rows = data.posBills
        .filter(
          (b) =>
            b.status === 'PAID' &&
            inRange(b.dt) &&
            matchesDept(b.department)
        )
        .sort((a, b) => (a.dt !== b.dt ? (a.dt > b.dt ? -1 : 1) : (b.billNo || '').localeCompare(a.billNo || '')))
        .map((b) => [
          `${b.dt}${b.billTime ? ` ${b.billTime}` : ''}`,
          b.billNo,
          b.orderType,
          `${b.tableNo || '-'}${b.customerName ? ` · ${b.customerName}` : ''}`,
          b.paymentMode,
          Number((b.subtotal || 0).toFixed(2)),
          Number((b.discountAmount || 0).toFixed(2)),
          Number((b.gstAmount || 0).toFixed(2)),
          Number((b.grandTotal || 0).toFixed(2)),
        ]);
      return { columns: cols, rows };
    }

    if (reportType === 'POS_NC') {
      const cols = [
        'Date & Time',
        'Bill No',
        'Type',
        'Table / Customer',
        'Items',
        'NC Reason',
        'Approved By',
        'Menu Value (₹)',
      ];
      const rows = data.posBills
        .filter(
          (b) =>
            (b.status === 'NC' || b.paymentMode === 'NC') &&
            inRange(b.dt) &&
            matchesDept(b.department)
        )
        .sort((a, b) => (a.dt !== b.dt ? (a.dt > b.dt ? -1 : 1) : (b.billNo || '').localeCompare(a.billNo || '')))
        .map((b) => [
          `${b.dt}${b.billTime ? ` ${b.billTime}` : ''}`,
          b.billNo,
          b.orderType,
          `${b.tableNo || '-'}${b.customerName ? ` · ${b.customerName}` : ''}`,
          (b.lines || []).map((l) => `${l.itemName} x${l.qty}`).join(', '),
          b.ncReason || 'Complimentary / NC',
          b.ncApprovedBy || b.createdBy || '-',
          Number(Number(b.ncAmount ?? b.subtotal ?? 0).toFixed(2)),
        ]);
      return { columns: cols, rows };
    }

    if (reportType === 'POS_DISCOUNT') {
      const cols = [
        'Date & Time',
        'Bill No',
        'Table / Customer',
        'Subtotal (₹)',
        'Net Total (₹)',
        'Discount Reason',
        'Approved By',
        'Discount (₹)',
      ];
      const rows = data.posBills
        .filter(
          (b) =>
            b.status !== 'CANCELLED' &&
            b.status !== 'NC' &&
            b.paymentMode !== 'NC' &&
            Number(b.discountAmount || 0) > 0.005 &&
            inRange(b.dt) &&
            matchesDept(b.department)
        )
        .sort((a, b) => (a.dt !== b.dt ? (a.dt > b.dt ? -1 : 1) : (b.billNo || '').localeCompare(a.billNo || '')))
        .map((b) => [
          `${b.dt}${b.billTime ? ` ${b.billTime}` : ''}`,
          b.billNo,
          `${b.tableNo || b.orderType}${b.customerName ? ` · ${b.customerName}` : ''}`,
          Number((b.subtotal || 0).toFixed(2)),
          Number((b.grandTotal || 0).toFixed(2)),
          b.discountReason || (b.discountType === 'PCT' ? `${b.discountValue || 0}% Discount` : 'Bill Discount'),
          b.discountApprovedBy || b.createdBy || '-',
          Number((b.discountAmount || 0).toFixed(2)),
        ]);
      return { columns: cols, rows };
    }

    if (reportType === 'POS_ITEM_CANCELLED') {
      const cols = [
        'Date & Time',
        'Cancel Type',
        'Bill No',
        'KOT No',
        'Table / Dept',
        'Item Name',
        'Reason',
        'Cancelled By',
        'Qty',
        'Rate (₹)',
        'Cancelled Value (₹)',
      ];
      const rows: (string | number)[][] = [];
      for (const b of data.posBills) {
        if (!matchesDept(b.department)) continue;
        const tblRef = `${b.orderType === 'DINE_IN' ? b.tableNo || 'Dine-In' : b.orderType}${
          b.department ? ` · ${b.department}` : ''
        }`;
        for (const cl of b.cancelledLines || []) {
          const dtOnly = String(cl.cancelledAt || b.dt).slice(0, 10);
          if (!inRange(dtOnly)) continue;
          const amt = Number(cl.amount ?? Number(cl.qty || 0) * Number(cl.rate || 0));
          rows.push([
            cl.cancelledAt || `${b.dt}${b.billTime ? ` ${b.billTime}` : ''}`,
            'ITEM VOID (KOT)',
            b.billNo,
            cl.kotNo || b.kotNo || '-',
            tblRef,
            cl.itemName,
            cl.reason || 'Item Cancelled',
            cl.cancelledBy || b.createdBy || '-',
            Number(Number(cl.qty || 0).toFixed(3)),
            Number(Number(cl.rate || 0).toFixed(2)),
            Number(amt.toFixed(2)),
          ]);
        }
        if (b.status === 'CANCELLED') {
          const dtOnly = String(b.cancelledAt || b.dt).slice(0, 10);
          if (!inRange(dtOnly)) continue;
          for (const ln of b.lines || []) {
            const amt = Number(ln.qty || 0) * Number(ln.rate || 0);
            rows.push([
              b.cancelledAt || `${b.dt}${b.billTime ? ` ${b.billTime}` : ''}`,
              'FULL BILL CANCELLED',
              b.billNo,
              b.kotNo || '-',
              tblRef,
              ln.itemName,
              b.cancelReason || 'Full Bill Cancelled',
              b.cancelledBy || b.createdBy || '-',
              Number(Number(ln.qty || 0).toFixed(3)),
              Number(Number(ln.rate || 0).toFixed(2)),
              Number(amt.toFixed(2)),
            ]);
          }
        }
      }
      rows.sort((a, b) => (String(a[0]) > String(b[0]) ? -1 : String(a[0]) < String(b[0]) ? 1 : 0));
      return { columns: cols, rows };
    }

    if (reportType === 'PURCHASE_REGISTER') {
      const cols = ['Date', 'GRN No', 'Invoice', 'Vendor', 'Mode', 'Lines', 'Taxable (₹)', 'GST Input (₹)', 'Invoice Total (₹)'];
      const groups = vendorInvoiceGroups(data)
        .filter((g) => {
          if (!inRange(g.dt)) return false;
          if (vendorFilter !== 'ALL' && normKey(g.supplier) !== normKey(vendorFilter)) return false;
          if (
            effectiveDeptFilter !== 'ALL' &&
            !g.lines.some((l) => normKey(l.purchaseDepartment) === normKey(effectiveDeptFilter))
          ) {
            return false;
          }
          if (
            catFilter !== 'ALL' &&
            !g.lines.some((l) =>
              matchesCategoryFilter(
                itemCatMap.get(normKey(l.item)) || l.category,
                itemSubCatMap.get(normKey(l.item))
              )
            )
          ) {
            return false;
          }
          return true;
        })
        .sort((a, b) => (a.dt > b.dt ? -1 : 1));
      const rows = groups.map((g) => {
        const taxable = g.lines.reduce((s, l) => s + Number(l.qty || 0) * Number(l.rate || 0), 0);
        const gstAmt = g.lines.reduce(
          (s, l) => s + (Number(l.qty || 0) * Number(l.rate || 0) * Number(l.gst || 0)) / 100,
          0
        );
        const modeDesc =
          g.purchaseType === 'CASH' && g.charge?.payMode
            ? `CASH (${g.charge.payMode}${
                g.charge.payDate || g.charge.payTime
                  ? ` · ${[g.charge.payDate, g.charge.payTime].filter(Boolean).join(' ')}`
                  : ''
              })`
            : g.purchaseType;
        return [
          g.dt,
          g.grnNo || '-',
          g.invoice,
          g.supplier,
          modeDesc,
          g.lines.length,
          Number(taxable.toFixed(2)),
          Number(gstAmt.toFixed(2)),
          Number(g.total.toFixed(2)),
        ];
      });
      return { columns: cols, rows };
    }

    if (reportType === 'PURCHASE_ITEM_WISE') {
      const cols = ['Date', 'GRN No', 'Invoice', 'Vendor', 'Mode', 'Item', 'HSN', 'Category', 'Qty', 'UOM', 'Rate (₹)', 'GST %', 'Line Total (₹)'];
      const rows = data.purchases
        .filter((p) => {
          if (!inRange(p.dt)) return false;
          if (vendorFilter !== 'ALL' && normKey(p.supplier) !== normKey(vendorFilter)) return false;
          if (effectiveDeptFilter !== 'ALL' && normKey(p.purchaseDepartment) !== normKey(effectiveDeptFilter)) return false;
          const cat = itemCatMap.get(normKey(p.item)) || p.category || '';
          const subCat = itemSubCatMap.get(normKey(p.item)) || '';
          if (!matchesCategoryFilter(cat, subCat)) return false;
          return true;
        })
        .sort((a, b) => (a.dt > b.dt ? -1 : a.dt < b.dt ? 1 : (b.invoice || '').localeCompare(a.invoice || '')))
        .map((p) => {
          const base = Number(p.qty || 0) * Number(p.rate || 0);
          const tot = base * (1 + Number(p.gst || 0) / 100);
          const mode = (p.purchaseType || 'CREDIT').toUpperCase();
          const cat = itemCatMap.get(normKey(p.item)) || p.category || '-';
          const subCat = itemSubCatMap.get(normKey(p.item)) || '';
          return [
            p.dt,
            p.grnNo || '-',
            p.invoice,
            p.supplier,
            mode,
            p.item,
            p.hsnCode || itemHsnMap.get(normKey(p.item)) || '-',
            subCat ? `${cat} · ${subCat}` : cat,
            Number(Number(p.qty || 0).toFixed(3)),
            p.uom || p.packSize || '',
            Number(Number(p.rate || 0).toFixed(2)),
            Number(Number(p.gst || 0).toFixed(2)),
            Number(tot.toFixed(2)),
          ];
        });
      return { columns: cols, rows };
    }

    if (reportType === 'STOCK_OUT_DEPT') {
      const summaryMap = computeAllStockLedgersForPeriod(data, fromDt || undefined, toDt || undefined);
      const cols = [
        'Date',
        'Slip No',
        'Department / Store',
        'Item',
        'Vendor',
        'Slip Qty',
        'UOM',
        'Opening',
        'Purchase',
        'Stock Out',
        'Closing',
        'FIFO Cost (₹)',
      ];
      const rows = data.issues
        .filter((i) => {
          if (!inRange(i.dt)) return false;
          if (!matchesDept(i.department)) return false;
          if (!matchesCategoryFilter(itemCatMap.get(normKey(i.item)), itemSubCatMap.get(normKey(i.item)))) return false;
          if (vendorFilter !== 'ALL') {
            const vInfo = itemVendorMap.get(normKey(i.item));
            if (!vInfo || !vInfo.all.has(normKey(vendorFilter))) return false;
          }
          return true;
        })
        .sort((a, b) => (a.dt > b.dt ? -1 : 1))
        .map((i) => {
          const vInfo = itemVendorMap.get(normKey(i.item));
          const s = summaryMap.get(normKey(i.item));
          return [
            i.dt,
            i.issueNo || '-',
            i.department,
            i.item,
            vendorFilter !== 'ALL' ? vendorFilter : vInfo?.primary || '-',
            Number(i.qty.toFixed(3)),
            i.issueUom || i.uom || '',
            Number((s?.opening || 0).toFixed(3)),
            Number((s?.purchased || 0).toFixed(3)),
            Number((s?.issued || 0).toFixed(3)),
            Number((s?.closing || 0).toFixed(3)),
            Number((i.issueCost || 0).toFixed(2)),
          ];
        });
      return { columns: cols, rows };
    }

    if (reportType === 'VENDOR_OUTSTANDING') {
      const hasRange = Boolean(fromDt || toDt);
      const periodMap = computeAllVendorPeriodSummaries(
        data,
        fromDt || undefined,
        toDt || undefined
      );
      const supplierByKey = new Map(data.suppliers.map((s) => [normKey(s.name), s]));
      const cols = [
        'Vendor',
        'Phone',
        'Opening Balance (₹)',
        'Cash GRNs (₹)',
        'Credit GRNs (₹)',
        'Total Purchase (₹)',
        'Settled / Paid (₹)',
        'Total Paid (₹)',
        'Closing Balance (₹)',
      ];

      const entries = Array.from(periodMap.entries())
        .map(([vk, summary]) => ({
          vk,
          sup: supplierByKey.get(vk),
          summary,
        }))
        .filter(
          ({ vk, summary }) =>
            (vendorFilter === 'ALL' || vk === normKey(vendorFilter)) &&
            (!hasRange ||
              Math.abs(summary.opening) > 0.005 ||
              Math.abs(summary.cashGrns) > 0.005 ||
              Math.abs(summary.creditGrns) > 0.005 ||
              Math.abs(summary.settlements) > 0.005 ||
              Math.abs(summary.netOutstanding) > 0.005 ||
              vendorFilter !== 'ALL')
        )
        .sort((a, b) => a.summary.vendorName.localeCompare(b.summary.vendorName));

      const rows = entries.map(({ sup, summary }) => [
        summary.vendorName,
        sup?.phone || '',
        Number(summary.opening.toFixed(2)),
        Number(summary.cashGrns.toFixed(2)),
        Number(summary.creditGrns.toFixed(2)),
        Number((summary.cashGrns + summary.creditGrns).toFixed(2)),
        Number(summary.settlements.toFixed(2)),
        Number((summary.cashGrns + summary.settlements).toFixed(2)),
        Number(summary.netOutstanding.toFixed(2)),
      ]);
      return { columns: cols, rows };
    }

    if (reportType === 'WASTAGE') {
      const cols = ['Date', 'Item', 'Vendor', 'Qty', 'Unit', 'Reason', 'Loss Value (₹)'];
      const rows = data.wastage
        .filter((w) => {
          if (!inRange(w.dt)) return false;
          if (!matchesCategoryFilter(itemCatMap.get(normKey(w.item)), itemSubCatMap.get(normKey(w.item)))) return false;
          if (vendorFilter !== 'ALL') {
            const vInfo = itemVendorMap.get(normKey(w.item));
            if (!vInfo || !vInfo.all.has(normKey(vendorFilter))) return false;
          }
          return true;
        })
        .sort((a, b) => (a.dt > b.dt ? -1 : 1))
        .map((w) => {
          const vInfo = itemVendorMap.get(normKey(w.item));
          return [
            w.dt,
            w.item,
            vendorFilter !== 'ALL' ? vendorFilter : vInfo?.primary || '-',
            Number(w.qty.toFixed(3)),
            w.unit,
            w.reason || '',
            Number(w.amount.toFixed(2)),
          ];
        });
      return { columns: cols, rows };
    }

    if (reportType === 'DEPT_COSTING') {
      const recipeDeptById = new Map<string, string>();
      const recipeDeptByName = new Map<string, string>();
      for (const r of data.recipes) {
        if (r.department) {
          const d = r.department.trim().toUpperCase();
          if (r.id) recipeDeptById.set(r.id, d);
          if (r.name) recipeDeptByName.set(normKey(r.name), d);
        }
      }
      const bucketMap = new Map<
        string,
        {
          dt: string;
          dept: string;
          posSales: number;
          directSales: number;
          materials: number;
          salary: number;
          expenses: number;
        }
      >();
      const getBucket = (dt: string, rawDept?: string) => {
        const dept = (rawDept || '').trim().toUpperCase() || 'GENERAL / UNASSIGNED';
        const k = `${dt}__${normKey(dept)}`;
        let b = bucketMap.get(k);
        if (!b) {
          b = { dt, dept, posSales: 0, directSales: 0, materials: 0, salary: 0, expenses: 0 };
          bucketMap.set(k, b);
        }
        return b;
      };
      for (const bill of data.posBills) {
        if (bill.status !== 'PAID' || !inRange(bill.dt)) continue;
        const net =
          Math.max(0, Number(bill.subtotal || 0) - Number(bill.discountAmount || 0)) +
          Number(bill.serviceCharge || 0) +
          Number(bill.roundOff || 0);
        if (!bill.lines?.length) {
          getBucket(bill.dt, bill.department).posSales += net;
        } else {
          const map = new Map<string, number>();
          let sum = 0;
          for (const ln of bill.lines) {
            const amt = Math.max(0, Number(ln.qty || 0) * Number(ln.rate || 0));
            const d =
              (ln.recipeId && recipeDeptById.get(ln.recipeId)) ||
              recipeDeptByName.get(normKey(ln.itemName)) ||
              bill.department ||
              'GENERAL / UNASSIGNED';
            map.set(d, (map.get(d) || 0) + amt);
            sum += amt;
          }
          if (sum <= 0) getBucket(bill.dt, bill.department).posSales += net;
          else {
            for (const [d, amt] of map.entries()) {
              getBucket(bill.dt, d).posSales += net * (amt / sum);
            }
          }
        }
      }
      for (const ds of data.departmentSales) {
        if (!inRange(ds.dt)) continue;
        getBucket(ds.dt, ds.department).directSales += Number(ds.salesNet || 0);
      }
      for (const iss of data.issues) {
        if (!inRange(iss.dt)) continue;
        getBucket(iss.dt, iss.department).materials += Number(iss.issueCost || 0);
      }
      for (const att of data.attendanceLogs) {
        if (!inRange(att.dt)) continue;
        getBucket(att.dt, att.department).salary += Number(att.dailyEarned || 0);
      }
      for (const ex of data.expenses) {
        if (!inRange(ex.dt)) continue;
        getBucket(ex.dt, ex.department).expenses += Number(ex.amount || 0);
      }

      const cols = [
        'Date',
        'Department',
        'POS Sales (₹)',
        'Direct Sales (₹)',
        'Total Revenue (₹)',
        'Materials Taken (₹)',
        'Staff Salary (₹)',
        'Dept Expenses (₹)',
        'Net Profit / Loss (₹)',
      ];
      const rows = Array.from(bucketMap.values())
        .filter((b) => matchesDept(b.dept))
        .sort((a, b) => (a.dt !== b.dt ? (a.dt > b.dt ? -1 : 1) : a.dept.localeCompare(b.dept)))
        .map((b) => {
          const rev = b.posSales + b.directSales;
          const net = rev - (b.materials + b.salary + b.expenses);
          return [
            b.dt,
            b.dept,
            Number(b.posSales.toFixed(2)),
            Number(b.directSales.toFixed(2)),
            Number(rev.toFixed(2)),
            Number(b.materials.toFixed(2)),
            Number(b.salary.toFixed(2)),
            Number(b.expenses.toFixed(2)),
            Number(net.toFixed(2)),
          ];
        });
      return { columns: cols, rows };
    }

    if (reportType === 'ATTENDANCE_PAYROLL') {
      const cols = [
        'Date',
        'Employee',
        'Department',
        'Status',
        'OT Hours',
        'Deduction (₹)',
        'Daily Earned (₹)',
      ];
      const rows = data.attendanceLogs
        .filter((l) => inRange(l.dt) && matchesDept(l.department))
        .sort((a, b) => (a.dt !== b.dt ? (a.dt > b.dt ? -1 : 1) : a.employeeName.localeCompare(b.employeeName)))
        .map((l) => [
          l.dt,
          l.employeeName,
          l.department,
          l.status,
          Number((l.overtimeHours || 0).toFixed(2)),
          Number((l.deductionAmount || 0).toFixed(2)),
          Number(l.dailyEarned.toFixed(2)),
        ]);
      return { columns: cols, rows };
    }

    const cols = ['Date', 'Category', 'Department', 'Description', 'Amount (₹)'];
    const manualRows = data.expenses
      .filter(
        (e) =>
          inRange(e.dt) &&
          matchesDept(e.department) &&
          (catFilter === 'ALL' || normKey(e.category) === normKey(catFilter))
      )
      .map((e) => ({
        dt: e.dt,
        row: [
          e.dt,
          e.category,
          e.department || '',
          e.description || '',
          Number(e.amount.toFixed(2)),
        ] as (string | number)[],
      }));

    const attendanceRows =
      catFilter === 'ALL' ||
      normKey(catFilter) === 'SALARIES & WAGES' ||
      normKey(catFilter) === 'STAFF SALARIES & WAGES' ||
      normKey(catFilter) === 'EXPENSES'
        ? (() => {
            const grp = new Map<string, { dt: string; dept: string; count: number; amt: number }>();
            for (const l of data.attendanceLogs) {
              if (!inRange(l.dt) || !matchesDept(l.department)) continue;
              const k = `${l.dt}__${normKey(l.department)}`;
              const cur = grp.get(k) || { dt: l.dt, dept: l.department, count: 0, amt: 0 };
              cur.count += 1;
              cur.amt += Number(l.dailyEarned || 0);
              grp.set(k, cur);
            }
            return Array.from(grp.values()).map((g) => ({
              dt: g.dt,
              row: [
                g.dt,
                'STAFF SALARIES (ATTENDANCE)',
                g.dept,
                `Daily attendance payroll (${g.count} staff)`,
                Number(g.amt.toFixed(2)),
              ] as (string | number)[],
            }));
          })()
        : [];

    const grnTransportRows =
      !isDeptScoped &&
      (effectiveDeptFilter === 'ALL' || effectiveDeptFilter === 'STORE / GRN') &&
      (catFilter === 'ALL' ||
        normKey(catFilter) === 'TRANSPORT CHARGES' ||
        normKey(catFilter) === 'DELIVERY CHARGES' ||
        normKey(catFilter) === 'EXPENSES')
        ? vendorInvoiceGroups(data)
            .filter(
              (g) =>
                inRange(g.dt) &&
                Number(g.charge?.transport || 0) > 0 &&
                (vendorFilter === 'ALL' || normKey(g.supplier) === normKey(vendorFilter))
            )
            .map((g) => ({
              dt: g.dt,
              row: [
                g.dt,
                'TRANSPORT CHARGES',
                'STORE / GRN',
                `GRN ${g.grnNo || ''} · Inv ${g.invoice} (${g.supplier})`.trim(),
                Number(Number(g.charge?.transport || 0).toFixed(2)),
              ] as (string | number)[],
            }))
        : [];

    const grnExpenseLineRows = !isDeptScoped
      ? data.purchases
          .filter((p) => {
            if (!inRange(p.dt)) return false;
            const rawCat = itemCatMap.get(normKey(p.item)) || p.category;
            const rawSub = itemSubCatMap.get(normKey(p.item)) || '';
            if (!isExpenseCategoryName(rawCat, data.categories, rawSub)) return false;
            if (!matchesCategoryFilter(rawCat, rawSub)) return false;
            if (vendorFilter !== 'ALL' && normKey(p.supplier) !== normKey(vendorFilter)) return false;
            return effectiveDeptFilter === 'ALL' || effectiveDeptFilter === 'STORE / GRN';
          })
          .map((p) => {
            const rawCat = itemCatMap.get(normKey(p.item)) || p.category || 'EXPENSES';
            const rawSub = itemSubCatMap.get(normKey(p.item)) || '';
            return {
              dt: p.dt,
              row: [
                p.dt,
                rawSub || rawCat,
                'STORE / GRN',
                `${p.item} · Inv ${p.invoice} (${p.supplier})`,
                Number((Number(p.qty || 0) * Number(p.rate || 0)).toFixed(2)),
              ] as (string | number)[],
            };
          })
      : [];

    const rows = [...manualRows, ...attendanceRows, ...grnTransportRows, ...grnExpenseLineRows]
      .sort((a, b) => (a.dt > b.dt ? -1 : 1))
      .map((x) => x.row);
    return { columns: cols, rows };
  }, [reportType, data, fromDt, toDt, effectiveDeptFilter, isDeptScoped, assignedDeptKeys, catFilter, vendorFilter, itemVendorMap, itemCatMap, itemSubCatMap, itemHsnMap]);

  const filteredRows = useMemo(() => {
    const tokens = searchQuery
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    if (tokens.length === 0) return report.rows;
    return report.rows.filter((row) => {
      const rowText = row.map((cell) => String(cell ?? '')).join(' ').toLowerCase();
      return tokens.every((t) => rowText.includes(t));
    });
  }, [report.rows, searchQuery]);

  const visibleRows = useMemo(
    () => filteredRows.slice(0, visibleLimit),
    [filteredRows, visibleLimit]
  );

  const numericTotal = useMemo(() => {
    const lastIdx = report.columns.length - 1;
    if (!report.columns[lastIdx]?.includes('₹')) return null;
    return filteredRows.reduce((s, r) => s + Number(r[lastIdx] || 0), 0);
  }, [report.columns, filteredRows]);

  const cashCreditSummary = useMemo(() => {
    if (reportType === 'VENDOR_OUTSTANDING') {
      let col2 = 0;
      let cash = 0;
      let credit = 0;
      let paid = 0;
      let outstanding = 0;
      for (const r of filteredRows) {
        col2 += Number(r[2] || 0);
        cash += Number(r[3] || 0);
        credit += Number(r[4] || 0);
        paid += Number(r[6] || 0);
        outstanding += Number(r[8] || 0);
      }
      return {
        kind: 'VENDOR' as const,
        col2,
        cash,
        credit,
        paid,
        outstanding,
        totalPurchase: cash + credit,
        totalPaid: cash + paid,
      };
    }
    if (reportType === 'PURCHASE_REGISTER' || reportType === 'PURCHASE_ITEM_WISE') {
      const totalIdx = report.columns.length - 1;
      let cash = 0;
      let credit = 0;
      let taxable = 0;
      let gst = 0;
      for (const r of filteredRows) {
        const mode = String(r[4] || '').toUpperCase();
        const amt = Number(r[totalIdx] || 0);
        if (mode.startsWith('CASH')) cash += amt;
        else credit += amt;
        if (reportType === 'PURCHASE_REGISTER') {
          taxable += Number(r[6] || 0);
          gst += Number(r[7] || 0);
        }
      }
      return { kind: 'PURCHASE' as const, cash, credit, taxable, gst, total: cash + credit };
    }
    return null;
  }, [reportType, filteredRows, report.columns.length]);

  const closingColIdx = useMemo(
    () => report.columns.findIndex((c) => c.toLowerCase().includes('closing')),
    [report.columns]
  );

  const negativeLedgerCount = useMemo(() => {
    if (reportType !== 'STOCK_LEDGER' || closingColIdx < 0) return 0;
    return filteredRows.filter((r) => Number(r[closingColIdx] || 0) < -1e-6).length;
  }, [reportType, closingColIdx, filteredRows]);

  return (
    <div className="space-y-4">
      <SectionHeader
        title="Reports & Registers"
        subtitle="Generate Stock Ledgers, Purchase Registers, Dispatch Costs, Vendor Outstanding, and Export to Excel or Print."
        actions={
          <div className="flex gap-2 no-print">
            <button
              type="button"
              onClick={() => exportRowsToExcel(`${reportType}_${todayStr()}.xlsx`, report.columns, filteredRows)}
              className={btnSecondaryCls}
            >
              <Download className="w-4 h-4" /> Export Excel
            </button>
            <button
              type="button"
              onClick={() => {
                if (visibleRows.length < filteredRows.length) {
                  setVisibleLimit(filteredRows.length);
                  requestAnimationFrame(() => requestAnimationFrame(() => window.print()));
                } else {
                  window.print();
                }
              }}
              className={btnPrimaryCls}
            >
              <Printer className="w-4 h-4" /> Print Report
            </button>
          </div>
        }
      />

      <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3 no-print">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
          <div>
            <label className={labelCls}>Report Type</label>
            <select className={selectCls} value={reportType} onChange={(e) => setReportType(e.target.value as ReportType)}>
              <option value="STOCK_LEDGER">Stock Ledger (Opening + Purchase - Issue)</option>
              <option value="DEPT_COSTING">Day-by-Day Dept Sales, Materials &amp; Costing</option>
              <option value="ATTENDANCE_PAYROLL">Staff Attendance &amp; Daily Salary Register</option>
              <option value="POS_SALES">Customer POS Sales &amp; GST Register</option>
              <option value="POS_NC">POS Non-Chargeable (NC) Report</option>
              <option value="POS_DISCOUNT">POS Discount Report</option>
              <option value="POS_ITEM_CANCELLED">POS Item &amp; Bill Cancelled Report</option>
              <option value="PURCHASE_REGISTER">Purchase Register (Invoice-Wise)</option>
              <option value="PURCHASE_ITEM_WISE">Purchase Register (Item-Wise)</option>
              <option value="STOCK_OUT_DEPT">Stock Out / Dispatch Cost</option>
              <option value="VENDOR_OUTSTANDING">Vendor Outstanding</option>
              <option value="WASTAGE">Wastage Report</option>
              <option value="EXPENSES">Expenses Report (Manual, GRN &amp; Salaries)</option>
            </select>
          </div>
          <div>
            <label className={labelCls}>From Date</label>
            <input type="date" className={inputCls} value={fromDt} onChange={(e) => setFromDt(e.target.value)} />
          </div>
          <div>
            <label className={labelCls}>To Date</label>
            <input type="date" className={inputCls} value={toDt} onChange={(e) => setToDt(e.target.value)} />
          </div>
          <div>
            <label className={labelCls}>Department</label>
            <select className={selectCls} value={effectiveDeptFilter} onChange={(e) => setDeptFilter(e.target.value)}>
              <option value="ALL">
                {isDeptScoped ? 'All Assigned Departments' : 'All Departments'}
              </option>
              {visibleDepts.map((d) => <option key={d.id} value={d.name}>{d.name}</option>)}
            </select>
          </div>
          <div>
            <label className={labelCls}>Category</label>
            <select className={selectCls} value={catFilter} onChange={(e) => setCatFilter(e.target.value)}>
              <option value="ALL">All Categories</option>
              <optgroup label="Main Categories">
                {STANDARD_HOTEL_TAXONOMY.map((g) => (
                  <option key={`rep_m_${g.primaryName}`} value={g.primaryName}>
                    {g.primaryName}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Sub-Categories">
                {Array.from(
                  new Set([
                    ...STANDARD_HOTEL_TAXONOMY.flatMap((g) => g.subCategories.map((s) => s.name)),
                    ...data.categories
                      .map((c) => c.name)
                      .filter((n) => !STANDARD_PRIMARY_CATEGORIES.has(normKey(n)) && normKey(n) !== 'UNCATEGORIZED'),
                  ])
                )
                  .filter((n) => STANDARD_SUBCAT_LOOKUP.has(normKey(n)) || data.categories.some((c) => normKey(c.name) === normKey(n)))
                  .sort((a, b) => a.localeCompare(b))
                  .map((sc) => (
                    <option key={`rep_s_${sc}`} value={sc}>
                      {sc}
                    </option>
                  ))}
              </optgroup>
            </select>
          </div>
          <div>
            <label className={labelCls}>Vendor</label>
            <select className={selectCls} value={vendorFilter} onChange={(e) => setVendorFilter(e.target.value)}>
              <option value="ALL">All Vendors</option>
              {vendorOptions.map((v) => <option key={v} value={v}>{v}</option>)}
            </select>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-slate-500 font-medium mr-1">Date Scope:</span>
            <button
              type="button"
              onClick={() => {
                setFromDt('');
                setToDt('');
              }}
              className={`px-2.5 py-1 rounded border font-medium cursor-pointer transition-colors ${
                !fromDt && !toDt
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
              className={`px-2.5 py-1 rounded border font-medium cursor-pointer transition-colors ${
                fromDt === `${today.slice(0, 7)}-01` && toDt === today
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
              className={`px-2.5 py-1 rounded border font-medium cursor-pointer transition-colors ${
                fromDt === today && toDt === today
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
              }`}
            >
              Today
            </button>
          </div>
          <span className="text-slate-500">
            {reportType === 'STOCK_LEDGER'
              ? !fromDt && !toDt
                ? 'Showing Overall Stock Ledger (Opening + All Purchases - All Issues)'
                : `Period Stock Ledger (${fromDt || 'Start'} to ${toDt || 'Today'})`
              : !fromDt && !toDt
              ? 'Showing Overall Books (Opening + All GRNs - All Settlements)'
              : `Showing ${fromDt || 'Start'} to ${toDt || 'Today'}`}
          </span>
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 py-2.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600 bg-slate-50/70">
          <span>
            {data.workspace.restaurantName} · {reportType.replace(/_/g, ' ')} ({filteredRows.length}
            {filteredRows.length !== report.rows.length ? ` of ${report.rows.length}` : ''} rows)
          </span>
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative w-64 sm:w-72 no-print">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                className="w-full pl-8 pr-7 py-1.5 text-xs bg-white border border-slate-300 rounded-md text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-teal-600"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search item, vendor, invoice, GRN, bill..."
              />
              {searchQuery ? (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                  aria-label="Clear search"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              ) : null}
            </div>
            {cashCreditSummary ? (
              <>
                <span className="text-emerald-700">
                  Cash: <strong className="num">{formatINR(cashCreditSummary.cash)}</strong>
                </span>
                <span className="text-sky-700">
                  Credit: <strong className="num">{formatINR(cashCreditSummary.credit)}</strong>
                </span>
                <span className="text-slate-800">
                  Total Purchase:{' '}
                  <strong className="num">
                    {formatINR(
                      cashCreditSummary.kind === 'VENDOR'
                        ? cashCreditSummary.totalPurchase
                        : cashCreditSummary.total
                    )}
                  </strong>
                </span>
                {cashCreditSummary.kind === 'VENDOR' ? (
                  <>
                    <span className="text-teal-700">
                      Settled / Paid:{' '}
                      <strong className="num">{formatINR(cashCreditSummary.paid)}</strong>
                    </span>
                    <span className="text-emerald-800">
                      Total Paid:{' '}
                      <strong className="num">{formatINR(cashCreditSummary.totalPaid)}</strong>
                    </span>
                  </>
                ) : null}
              </>
            ) : null}
            {reportType === 'VENDOR_OUTSTANDING' ? (
              <span>
                Opening:{' '}
                <strong className="num text-slate-700">
                  {formatINR(filteredRows.reduce((s, r) => s + Number(r[2] || 0), 0))}
                </strong>
              </span>
            ) : null}
            {numericTotal !== null ? (
              <span>
                {reportType === 'VENDOR_OUTSTANDING' ? 'Closing Balance:' : 'Total:'}{' '}
                <strong className="num text-slate-900">{formatINR(numericTotal)}</strong>
              </span>
            ) : null}
          </div>
        </div>
        {cashCreditSummary ? (
          <div
            className={`px-4 py-2.5 bg-slate-50/90 border-b border-slate-200 grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs ${
              cashCreditSummary.kind === 'VENDOR' ? 'xl:grid-cols-7' : 'lg:grid-cols-5'
            }`}
          >
            {cashCreditSummary.kind === 'VENDOR' ? (
              <>
                <div className="bg-white border border-slate-200 rounded-md px-3 py-2">
                  <div className="text-[11px] font-medium text-slate-600">Opening Balance</div>
                  <div className="text-sm font-bold text-slate-900 num mt-0.5">
                    {formatINR(cashCreditSummary.col2)}
                  </div>
                  <div className="text-[10px] text-slate-400 mt-0.5">Previous due</div>
                </div>
                <div className="bg-white border border-emerald-200 rounded-md px-3 py-2">
                  <div className="text-[11px] font-medium text-emerald-700">Cash Purchases (GRNs)</div>
                  <div className="text-sm font-bold text-emerald-900 num mt-0.5">
                    {formatINR(cashCreditSummary.cash)}
                  </div>
                  <div className="text-[10px] text-emerald-600 mt-0.5">Paid on bill</div>
                </div>
                <div className="bg-white border border-sky-200 rounded-md px-3 py-2">
                  <div className="text-[11px] font-medium text-sky-700">Credit Purchases (GRNs)</div>
                  <div className="text-sm font-bold text-sky-900 num mt-0.5">
                    {formatINR(cashCreditSummary.credit)}
                  </div>
                  <div className="text-[10px] text-sky-600 mt-0.5">Added to balance</div>
                </div>
                <div className="bg-slate-900 border border-slate-900 rounded-md px-3 py-2 text-white">
                  <div className="text-[11px] font-medium text-slate-300">Total Purchase</div>
                  <div className="text-sm font-bold text-white num mt-0.5">
                    {formatINR(cashCreditSummary.totalPurchase)}
                  </div>
                  <div className="text-[10px] text-slate-300 mt-0.5">Cash + Credit GRNs</div>
                </div>
                <div className="bg-white border border-teal-200 rounded-md px-3 py-2">
                  <div className="text-[11px] font-medium text-teal-700">Settled / Paid</div>
                  <div className="text-sm font-bold text-teal-900 num mt-0.5">
                    {formatINR(cashCreditSummary.paid)}
                  </div>
                  <div className="text-[10px] text-teal-600 mt-0.5">Paid vs Credit/Open</div>
                </div>
                <div className="bg-emerald-50 border border-emerald-300 rounded-md px-3 py-2">
                  <div className="text-[11px] font-semibold text-emerald-800">Total Paid Out</div>
                  <div className="text-sm font-bold text-emerald-950 num mt-0.5">
                    {formatINR(cashCreditSummary.totalPaid)}
                  </div>
                  <div className="text-[10px] text-emerald-700 mt-0.5">Cash GRN + Settled</div>
                </div>
                <div className="bg-white border border-amber-300 rounded-md px-3 py-2">
                  <div className="text-[11px] font-medium text-amber-700">Closing Balance</div>
                  <div className="text-sm font-bold text-amber-900 num mt-0.5">
                    {formatINR(cashCreditSummary.outstanding)}
                  </div>
                  <div className="text-[10px] text-amber-600 mt-0.5">Open + Credit − Settled</div>
                </div>
              </>
            ) : (
              <>
                <div className="bg-white border border-emerald-200 rounded-md px-3 py-2">
                  <div className="text-[11px] font-medium text-emerald-700">Cash Purchases (GRNs)</div>
                  <div className="text-sm font-bold text-emerald-900 num mt-0.5">
                    {formatINR(cashCreditSummary.cash)}
                  </div>
                </div>
                <div className="bg-white border border-sky-200 rounded-md px-3 py-2">
                  <div className="text-[11px] font-medium text-sky-700">Credit Purchases (GRNs)</div>
                  <div className="text-sm font-bold text-sky-900 num mt-0.5">
                    {formatINR(cashCreditSummary.credit)}
                  </div>
                </div>
                <div className="bg-white border border-slate-200 rounded-md px-3 py-2">
                  <div className="text-[11px] font-medium text-slate-600">Total (Cash + Credit)</div>
                  <div className="text-sm font-bold text-slate-900 num mt-0.5">
                    {formatINR(cashCreditSummary.total)}
                  </div>
                </div>
                {reportType === 'PURCHASE_REGISTER' ? (
                  <>
                    <div className="bg-white border border-slate-200 rounded-md px-3 py-2">
                      <div className="text-[11px] font-medium text-slate-600">Taxable Value</div>
                      <div className="text-sm font-bold text-slate-900 num mt-0.5">
                        {formatINR(cashCreditSummary.taxable)}
                      </div>
                    </div>
                    <div className="bg-white border border-teal-200 rounded-md px-3 py-2">
                      <div className="text-[11px] font-medium text-teal-700">GST Input</div>
                      <div className="text-sm font-bold text-teal-900 num mt-0.5">
                        {formatINR(cashCreditSummary.gst)}
                      </div>
                    </div>
                  </>
                ) : null}
              </>
            )}
          </div>
        ) : null}
        {negativeLedgerCount > 0 ? (
          <div className="px-4 py-2 bg-red-50 border-b border-red-200 text-xs text-red-900">
            <strong>
              {negativeLedgerCount} item{negativeLedgerCount > 1 ? 's' : ''} with Negative Closing Stock:
            </strong>{' '}
            Issued + Wastage up to To-Date exceeded Opening + Purchases (from earlier imports or missing Opening Stock / Purchase GRNs). Open <strong>Current Stock &rarr; Negative Stock Only</strong> to reconcile, or delete duplicate Stock Out entries.
          </div>
        ) : null}
        <div className="overflow-x-auto max-h-[580px]">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600 sticky top-0">
              <tr>
                {report.columns.map((c) => (
                  <th key={c} className={`px-3.5 py-2.5 font-semibold ${typeof filteredRows[0]?.[report.columns.indexOf(c)] === 'number' ? 'text-right' : ''}`}>
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visibleRows.map((r, ridx) => (
                <tr key={ridx} className="hover:bg-slate-50/70">
                  {r.map((cell, cidx) => {
                    const isNegClosing =
                      cidx === closingColIdx && typeof cell === 'number' && cell < -1e-6;
                    return (
                      <td
                        key={cidx}
                        className={`px-3.5 py-2 ${
                          typeof cell === 'number'
                            ? `text-right num font-medium ${
                                isNegClosing ? 'text-red-700 font-bold bg-red-50/70' : 'text-slate-800'
                              }`
                            : 'text-slate-700'
                        }`}
                      >
                        {typeof cell === 'number'
                          ? report.columns[cidx]?.includes('₹')
                            ? formatINR(cell)
                            : formatQty(cell)
                          : cell}
                      </td>
                    );
                  })}
                </tr>
              ))}
              {filteredRows.length > visibleRows.length ? (
                <tr className="bg-slate-50/90 no-print">
                  <td colSpan={report.columns.length} className="px-4 py-2.5 text-center text-xs text-slate-600">
                    Showing <strong>{visibleRows.length}</strong> of <strong>{filteredRows.length}</strong> rows.{' '}
                    <button
                      type="button"
                      onClick={() => setVisibleLimit((n) => n + 150)}
                      className="ml-2 px-2.5 py-1 rounded border border-teal-600 text-teal-700 font-semibold hover:bg-teal-50 cursor-pointer"
                    >
                      Show 150 More
                    </button>
                    <button
                      type="button"
                      onClick={() => setVisibleLimit(filteredRows.length)}
                      className="ml-2 px-2.5 py-1 rounded border border-slate-300 text-slate-700 font-medium hover:bg-slate-100 cursor-pointer"
                    >
                      Show All ({filteredRows.length})
                    </button>
                  </td>
                </tr>
              ) : null}
              {!filteredRows.length ? (
                <tr>
                  <td colSpan={report.columns.length} className="px-4 py-8 text-center text-slate-400">
                    No records match your filters.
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
