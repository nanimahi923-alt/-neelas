import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, ClipboardList, Plus, Printer, Trash2, Truck, X } from 'lucide-react';
import type {
  DispatchDoc,
  IssueDoc,
  StockRequisitionDoc,
  WorkspaceData,
} from '../types/inventory';
import { UOM_OPTIONS } from '../types/inventory';
import { batchWriteSubdocs, clampStr, removeSubdoc, saveSubdoc } from '../services/firestoreService';
import {
  collectItemBrands,
  computeItemBrandBreakdown,
  computeItemStockSummary,
  fifoPreviewCost,
  formatINR,
  formatQty,
  generateId,
  issueBaseQty,
  nextLegacyId,
  nextSequenceNo,
  normKey,
  nowDateTimeStr,
  nowTimeHm,
  todayStr,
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

interface DraftIssueLine {
  item: string;
  brand: string;
  qty: number;
  issueUom: string;
  baseQty: number;
  cost: number;
  avgRate: number;
  breakup: string;
  note: string;
}

export function DispatchView({
  data,
  currentUser,
  pendingRequisition = null,
  onClearPendingRequisition,
  requireAdminApproval,
  notify,
  onReload,
}: {
  data: WorkspaceData;
  currentUser: string;
  pendingRequisition?: StockRequisitionDoc | null;
  onClearPendingRequisition?: () => void;
  requireAdminApproval: (action: string, detail?: string) => Promise<boolean>;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
  onReload: () => Promise<void>;
}) {
  const wsId = data.workspace.workspaceId;
  const isCentral = data.workspace.mode === 'CENTRAL_STORE';
  const [dt, setDt] = useState(todayStr());
  const [department, setDepartment] = useState('');
  const [vehicleNo, setVehicleNo] = useState('');
  const [driver, setDriver] = useState('');
  const [driverPhone, setDriverPhone] = useState('');
  const [dispatchTime, setDispatchTime] = useState(nowTimeHm());
  const [remarks, setRemarks] = useState('');

  const [item, setItem] = useState('');
  const [brand, setBrand] = useState('');
  const [qty, setQty] = useState('');
  const [issueUom, setIssueUom] = useState('KG');
  const [note, setNote] = useState('');
  const [cart, setCart] = useState<DraftIssueLine[]>([]);
  const cartItemSet = useMemo(
    () => new Set(cart.map((c) => normKey(c.item)).filter(Boolean)),
    [cart]
  );
  const [saving, setSaving] = useState(false);

  const [search, setSearch] = useState('');
  const [challanNo, setChallanNo] = useState<string | null>(null);
  const [challanShowAmounts, setChallanShowAmounts] = useState(true);
  const [receiveTarget, setReceiveTarget] = useState<DispatchDoc | null>(null);
  const [recvBy, setRecvBy] = useState('');
  const [recvNote, setRecvNote] = useState('');

  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    title: string;
    message: string;
    onConfirm: () => void;
  }>({ open: false, title: '', message: '', onConfirm: () => {} });

  const sortedDepts = useMemo(
    () => [...data.departments].sort((a, b) => a.name.localeCompare(b.name)),
    [data.departments]
  );
  const sortedItems = useMemo(
    () => [...data.items].sort((a, b) => a.name.localeCompare(b.name)),
    [data.items]
  );

  const selectedMaster = useMemo(
    () => sortedItems.find((i) => normKey(i.name) === normKey(item)),
    [sortedItems, item]
  );

  const liveStockSummary = useMemo(
    () => (item ? computeItemStockSummary(item, data) : null),
    [item, data]
  );

  const asOfStockSummary = useMemo(
    () => (item && dt ? computeItemStockSummary(item, data, dt) : liveStockSummary),
    [item, dt, data, liveStockSummary]
  );

  const livePreview = useMemo(() => {
    const q = Number(qty || 0);
    if (!item || q <= 0) return { baseQty: 0, cost: 0, avgRate: 0, breakup: '' };
    const baseQty = issueBaseQty(selectedMaster, q, issueUom);
    const prev = fifoPreviewCost(item, baseQty, dt, data);
    return { baseQty, ...prev };
  }, [item, qty, issueUom, dt, selectedMaster, data]);

  const itemBrandChoices = useMemo(
    () => (item ? collectItemBrands(item, data) : []),
    [item, data]
  );

  const itemBrandBreakdown = useMemo(
    () => (item ? computeItemBrandBreakdown(item, data, dt || undefined) : []),
    [item, data, dt]
  );

  const handleSelectItem = (name: string) => {
    setItem(name);
    const it = sortedItems.find((i) => normKey(i.name) === normKey(name));
    if (it) setIssueUom(it.uom || 'NOS');
    const choices = collectItemBrands(name, data);
    setBrand(choices.length === 1 ? choices[0] : '');
  };

  useEffect(() => {
    if (!pendingRequisition) return;
    setDepartment(pendingRequisition.department);
    setRemarks(
      clampStr(
        `Against ${pendingRequisition.reqNo}${
          pendingRequisition.notes ? ` · ${pendingRequisition.notes}` : ''
        }`,
        300
      )
    );
    const prefilled: DraftIssueLine[] = [];
    const warnings: string[] = [];
    const consumedByItem = new Map<string, number>();

    for (const ln of pendingRequisition.lines) {
      const rem = Number((ln.requestedQty - (ln.issuedQty || 0)).toFixed(3));
      if (rem <= 1e-6) continue;
      const itMaster = sortedItems.find((x) => normKey(x.name) === normKey(ln.item));
      const ik = normKey(ln.item);
      const overallAvail = computeItemStockSummary(ln.item, data).closing;
      const dateAvail = dt ? computeItemStockSummary(ln.item, data, dt).closing : overallAvail;
      const alreadyTaken = consumedByItem.get(ik) || 0;
      const effectiveAvail = Math.max(0, Math.min(overallAvail, dateAvail) - alreadyTaken);
      if (effectiveAvail <= 1e-6) {
        warnings.push(`${ln.item} (0 avail)`);
        continue;
      }
      const reqUom = ln.uom || itMaster?.uom || 'NOS';
      const reqBase = issueBaseQty(itMaster, rem, reqUom);
      let issueQtyVal = rem;
      let issueUomVal = reqUom;
      let baseQtyVal = reqBase;
      if (reqBase > effectiveAvail + 1e-6) {
        issueQtyVal = Number(effectiveAvail.toFixed(3));
        issueUomVal = itMaster?.uom || reqUom;
        baseQtyVal = effectiveAvail;
        warnings.push(`${ln.item} capped to ${formatQty(effectiveAvail)} ${issueUomVal}`);
      }
      consumedByItem.set(ik, alreadyTaken + baseQtyVal);
      const prev = fifoPreviewCost(ln.item, baseQtyVal, dt, data);
      prefilled.push({
        item: ln.item,
        brand: itMaster?.brand || '',
        qty: issueQtyVal,
        issueUom: issueUomVal,
        baseQty: baseQtyVal,
        cost: prev.cost,
        avgRate: prev.avgRate,
        breakup: prev.breakup,
        note: clampStr(ln.note || `Req ${pendingRequisition.reqNo}`, 300),
      });
    }
    setCart(prefilled);
    if (warnings.length) {
      notify(
        'info',
        `Loaded ${pendingRequisition.reqNo} with stock adjustments: ${warnings.join('; ')}.`
      );
    } else if (prefilled.length) {
      notify('info', `Loaded ${pendingRequisition.reqNo} (${prefilled.length} item(s)) for issue.`);
    }
    // Only prefill when switching to a different requisition id
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingRequisition?.id]);

  const addLine = () => {
    const q = Number(qty || 0);
    if (!item || q <= 0) {
      notify('error', 'Select Item and enter positive quantity.');
      return;
    }
    const baseQty = issueBaseQty(selectedMaster, q, issueUom);
    const alreadyInCart = cart
      .filter((c) => normKey(c.item) === normKey(item))
      .reduce((s, c) => s + c.baseQty, 0);
    const overallAvail = liveStockSummary?.closing || 0;
    const dateAvail = asOfStockSummary?.closing ?? overallAvail;
    const effectiveAvail = Math.min(overallAvail, dateAvail);
    const uomLabel = selectedMaster?.uom || '';
    if (effectiveAvail <= 1e-6) {
      notify(
        'error',
        `No available stock for ${item} (Closing: ${formatQty(overallAvail)} ${uomLabel}${
          dateAvail < overallAvail - 1e-6 ? `, As on ${dt}: ${formatQty(dateAvail)} ${uomLabel}` : ''
        }). Enter Opening Stock or Purchase GRN first.`
      );
      return;
    }
    if (baseQty + alreadyInCart > effectiveAvail + 1e-6) {
      const remainingAllow = Math.max(0, effectiveAvail - alreadyInCart);
      notify(
        'error',
        `Insufficient stock for ${item}. Max allowed: ${formatQty(remainingAllow)} ${uomLabel} (Overall Closing: ${formatQty(overallAvail)}${
          dateAvail < overallAvail - 1e-6 ? `, As on ${dt}: ${formatQty(dateAvail)}` : ''
        }).`
      );
      return;
    }
    setCart((prev) => [
      ...prev,
      {
        item,
        brand: clampStr(brand, 120),
        qty: q,
        issueUom,
        baseQty,
        cost: livePreview.cost,
        avgRate: livePreview.avgRate,
        breakup: livePreview.breakup,
        note,
      },
    ]);
    setItem('');
    setBrand('');
    setQty('');
    setNote('');
  };

  const handleSaveDispatch = async () => {
    if (!department || !cart.length) {
      notify('error', 'Select Destination Department/Store and add at least one item.');
      return;
    }
    if (isCentral && !vehicleNo.trim()) {
      notify('error', 'Vehicle No is required for Central Store Dispatch.');
      return;
    }
    const totalByItem = new Map<string, { itemName: string; baseQty: number; uom: string }>();
    for (const ln of cart) {
      const ik = normKey(ln.item);
      const itMaster = sortedItems.find((x) => normKey(x.name) === ik);
      const prev = totalByItem.get(ik);
      totalByItem.set(ik, {
        itemName: ln.item,
        baseQty: (prev?.baseQty || 0) + ln.baseQty,
        uom: itMaster?.uom || ln.issueUom,
      });
    }
    for (const req of totalByItem.values()) {
      const overallAvail = computeItemStockSummary(req.itemName, data).closing;
      const dateAvail = computeItemStockSummary(req.itemName, data, dt).closing;
      const effectiveAvail = Math.min(overallAvail, dateAvail);
      if (req.baseQty > effectiveAvail + 1e-6) {
        notify(
          'error',
          `Cannot save Stock Out: ${req.itemName} needs ${formatQty(req.baseQty)} ${req.uom}, but available stock is ${formatQty(Math.max(0, effectiveAvail))} ${req.uom}${
            dateAvail < overallAvail - 1e-6 ? ` as on ${dt}` : ''
          }.`
        );
        return;
      }
    }
    setSaving(true);
    try {
      const prefix = isCentral ? 'DSP' : 'ISS';
      const issueNo = nextSequenceNo(prefix, [
        ...data.issues.map((i) => i.issueNo),
        ...data.dispatches.map((d) => d.dispatchNo),
      ]);
      const ops: { sub: 'issues' | 'dispatches'; docId: string; data: Record<string, unknown> }[] = [];
      let iLeg = nextLegacyId(data.issues);

      for (const ln of cart) {
        const itMaster = sortedItems.find((x) => normKey(x.name) === normKey(ln.item));
        ops.push({
          sub: 'issues',
          docId: generateId('iss'),
          data: {
            legacyId: iLeg++,
            dt,
            issueNo,
            department,
            item: ln.item,
            brand: ln.brand,
            qty: ln.qty,
            unit: itMaster?.uom || ln.issueUom,
            packSize: itMaster?.packSize || 'LOOSE',
            packQty: itMaster?.packQty || 1,
            uom: itMaster?.uom || ln.issueUom,
            issueUom: ln.issueUom,
            issueQtyBase: ln.baseQty,
            note: clampStr(ln.note, 300),
            priceBreakup: clampStr(ln.breakup, 500),
            issueCost: ln.cost,
            avgRate: ln.avgRate,
          },
        });
      }

      if (isCentral || vehicleNo.trim()) {
        ops.push({
          sub: 'dispatches',
          docId: generateId('dsp'),
          data: {
            legacyId: nextLegacyId(data.dispatches),
            dispatchNo: issueNo,
            dt,
            dispatchTime: clampStr(dispatchTime || nowTimeHm(), 20),
            store: department,
            vehicleNo: clampStr(vehicleNo.toUpperCase(), 60),
            driver: clampStr(driver, 120),
            driverPhone: clampStr(driverPhone, 40),
            remarks: clampStr(remarks, 300),
            status: 'DISPATCHED',
            createdBy: currentUser,
          },
        });
      }

      await batchWriteSubdocs(wsId, ops);

      if (pendingRequisition) {
        const issuedInBatchByItem = new Map<string, number>();
        for (const ln of cart) {
          const ik = normKey(ln.item);
          const itMaster = sortedItems.find((x) => normKey(x.name) === ik);
          const matchingReqLine = pendingRequisition.lines.find(
            (rl) => normKey(rl.item) === ik
          );
          const targetUom = matchingReqLine?.uom || itMaster?.uom || ln.issueUom;
          let addInReqUom = ln.qty;
          if (normKey(targetUom) !== normKey(ln.issueUom)) {
            const perUnitBase = Math.max(
              1e-9,
              issueBaseQty(itMaster, 1, targetUom)
            );
            addInReqUom = ln.baseQty / perUnitBase;
          }
          issuedInBatchByItem.set(ik, (issuedInBatchByItem.get(ik) || 0) + addInReqUom);
        }

        const updatedLines = pendingRequisition.lines.map((rl) => {
          const ik = normKey(rl.item);
          const added = issuedInBatchByItem.get(ik) || 0;
          if (added <= 0) return rl;
          issuedInBatchByItem.set(ik, 0);
          return {
            ...rl,
            issuedQty: Number(((rl.issuedQty || 0) + added).toFixed(3)),
          };
        });
        const allIssued = updatedLines.every(
          (rl) => (rl.issuedQty || 0) >= rl.requestedQty - 1e-6
        );
        const anyIssued = updatedLines.some((rl) => (rl.issuedQty || 0) > 1e-6);
        const nextStatus = allIssued
          ? 'ISSUED'
          : anyIssued
          ? 'PARTIAL'
          : pendingRequisition.status;
        const isConsolidatedMainKitchen =
          pendingRequisition.requisitionKind === 'PERISHABLE_MAIN_KITCHEN' &&
          (pendingRequisition.sourceReqNos?.length || 0) > 0;
        const nextWorkflowStage = isConsolidatedMainKitchen
          ? anyIssued
            ? 'MAIN_KITCHEN_DIST'
            : pendingRequisition.workflowStage || 'STORE_QUEUE'
          : allIssued
          ? 'COMPLETED'
          : pendingRequisition.workflowStage || 'STORE_QUEUE';
        const nextLinked = Array.from(
          new Set([...(pendingRequisition.linkedIssueNos || []), issueNo])
        ).slice(-30);

        await saveSubdoc(
          wsId,
          'stockRequisitions',
          pendingRequisition.id,
          {
            status: nextStatus,
            workflowStage: nextWorkflowStage,
            linkedIssueNos: nextLinked,
            lines: updatedLines,
          },
          true
        );
        onClearPendingRequisition?.();
      }

      notify('success', `${issueNo} saved for ${department}.`);
      setCart([]);
      setRemarks('');
      setDispatchTime(nowTimeHm());
      setChallanNo(issueNo);
      await onReload();
    } finally {
      setSaving(false);
    }
  };

  const handleMarkReceived = async () => {
    if (!receiveTarget || !recvBy.trim()) {
      notify('error', 'Enter Receiver name.');
      return;
    }
    await saveSubdoc(
      wsId,
      'dispatches',
      receiveTarget.id,
      {
        status: 'RECEIVED',
        receivedAt: nowDateTimeStr(),
        receivedBy: clampStr(recvBy, 120),
        receivedNote: clampStr(recvNote, 300),
      },
      true
    );
    notify('success', `${receiveTarget.dispatchNo} marked RECEIVED.`);
    setReceiveTarget(null);
    setRecvBy('');
    setRecvNote('');
    await onReload();
  };

  const groupedIssues = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...data.issues]
      .filter((i) => {
        if (!q) return true;
        return (
          (i.issueNo || '').toLowerCase().includes(q) ||
          i.department.toLowerCase().includes(q) ||
          i.item.toLowerCase().includes(q) ||
          i.dt.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => (a.dt > b.dt ? -1 : a.dt < b.dt ? 1 : (b.legacyId || 0) - (a.legacyId || 0)))
      .slice(0, 100);
  }, [data.issues, search]);

  const challanData = useMemo(() => {
    if (!challanNo) return null;
    const lines = data.issues.filter((i) => i.issueNo === challanNo);
    const header = data.dispatches.find((d) => d.dispatchNo === challanNo);
    return { challanNo, lines, header };
  }, [challanNo, data.issues, data.dispatches]);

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

      {/* Printable Challan View */}
      {challanData ? (
        <div className="bg-white border border-slate-300 rounded-lg p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 border-b border-slate-200 pb-4">
            <div>
              <h2 className="text-lg font-bold text-slate-900">{data.workspace.restaurantName}</h2>
              <p className="text-sm font-semibold text-slate-700">
                DELIVERY CHALLAN / STOCK SLIP · {challanData.challanNo}
              </p>
              <p className="text-xs text-slate-600 mt-1">
                To: <strong>{challanData.header?.store || challanData.lines[0]?.department || '-'}</strong> ·
                Date: <span className="num">{challanData.header?.dt || challanData.lines[0]?.dt}</span>{' '}
                {challanData.header?.dispatchTime ? `(${challanData.header.dispatchTime})` : ''}
              </p>
              {challanData.header?.vehicleNo ? (
                <p className="text-xs text-slate-600">
                  Vehicle: <strong>{challanData.header.vehicleNo}</strong> · Driver:{' '}
                  {challanData.header.driver || '-'} {challanData.header.driverPhone || ''}
                </p>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2 no-print">
              <label className="flex items-center gap-1.5 text-xs text-slate-700 mr-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={challanShowAmounts}
                  onChange={(e) => setChallanShowAmounts(e.target.checked)}
                />
                Show Amounts
              </label>
              <button type="button" onClick={() => window.print()} className={btnPrimaryCls}>
                <Printer className="w-4 h-4" /> Print Challan
              </button>
              <button type="button" onClick={() => setChallanNo(null)} className={btnSecondaryCls}>
                Close
              </button>
            </div>
          </div>

          <table className="w-full text-sm text-left border-collapse border border-slate-300">
            <thead className="bg-slate-100 text-xs">
              <tr>
                <th className="border border-slate-300 px-3 py-2">#</th>
                <th className="border border-slate-300 px-3 py-2">Item</th>
                <th className="border border-slate-300 px-3 py-2 text-right">Qty</th>
                <th className="border border-slate-300 px-3 py-2">UOM</th>
                {challanShowAmounts ? (
                  <>
                    <th className="border border-slate-300 px-3 py-2 text-right">FIFO Rate</th>
                    <th className="border border-slate-300 px-3 py-2 text-right">Amount</th>
                  </>
                ) : null}
                <th className="border border-slate-300 px-3 py-2">Note</th>
              </tr>
            </thead>
            <tbody>
              {challanData.lines.map((l, idx) => (
                <tr key={l.id}>
                  <td className="border border-slate-300 px-3 py-1.5 num">{idx + 1}</td>
                  <td className="border border-slate-300 px-3 py-1.5">{l.item}</td>
                  <td className="border border-slate-300 px-3 py-1.5 text-right num">{formatQty(l.qty)}</td>
                  <td className="border border-slate-300 px-3 py-1.5">{l.issueUom || l.uom}</td>
                  {challanShowAmounts ? (
                    <>
                      <td className="border border-slate-300 px-3 py-1.5 text-right num">
                        {formatINR(l.avgRate || 0)}
                      </td>
                      <td className="border border-slate-300 px-3 py-1.5 text-right num">
                        {formatINR(l.issueCost || 0)}
                      </td>
                    </>
                  ) : null}
                  <td className="border border-slate-300 px-3 py-1.5 text-xs">{l.note || ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {/* Receive Modal */}
      {receiveTarget ? (
        <div className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4 no-print">
          <div className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-5 space-y-3">
            <h3 className="text-base font-semibold text-slate-900">
              Mark Dispatch Received · {receiveTarget.dispatchNo}
            </h3>
            <div>
              <label className={labelCls}>Received By (Name) *</label>
              <input type="text" className={inputCls} value={recvBy} onChange={(e) => setRecvBy(e.target.value)} />
            </div>
            <div>
              <label className={labelCls}>Shortage / Damage Note</label>
              <input type="text" className={inputCls} value={recvNote} onChange={(e) => setRecvNote(e.target.value)} />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setReceiveTarget(null)} className={btnSecondaryCls}>
                Cancel
              </button>
              <button type="button" onClick={() => void handleMarkReceived()} className={btnPrimaryCls}>
                Confirm Received
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <div className="no-print space-y-6">
        <SectionHeader
          title={isCentral ? 'Central Store Dispatch & Challans' : 'Stock Out / Department Transfer'}
          subtitle="Issue stock with live FIFO cost calculation, delivery vehicle tracking, and printable challans."
        />

        {pendingRequisition ? (
          <div className="bg-teal-50 border border-teal-200 rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2.5 text-sm text-teal-900">
              <ClipboardList className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
              <div>
                <span>
                  Fulfilling Requisition <strong className="num">{pendingRequisition.reqNo}</strong> for{' '}
                  <strong>{pendingRequisition.department}</strong> (Requested by {pendingRequisition.requestedBy})
                </span>
                {pendingRequisition.sourceReqNos && pendingRequisition.sourceReqNos.length > 0 ? (
                  <div className="text-xs text-teal-800 mt-0.5 num">
                    Consolidated Store Total covering Kitchen Indents: {pendingRequisition.sourceReqNos.join(', ')}
                  </div>
                ) : null}
              </div>
            </div>
            <button
              type="button"
              onClick={() => onClearPendingRequisition?.()}
              className="text-xs font-medium text-teal-800 hover:underline cursor-pointer"
            >
              Clear Requisition Link
            </button>
          </div>
        ) : null}

        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div>
              <label className={labelCls}>Date *</label>
              <input type="date" className={inputCls} value={dt} onChange={(e) => setDt(e.target.value)} />
            </div>
            <div>
              <label className={labelCls}>{isCentral ? 'Receiving Store *' : 'Department *'}</label>
              <select className={selectCls} value={department} onChange={(e) => setDepartment(e.target.value)}>
                <option value="">Select...</option>
                {pendingRequisition &&
                !sortedDepts.some((d) => normKey(d.name) === normKey(pendingRequisition.department)) ? (
                  <option value={pendingRequisition.department}>{pendingRequisition.department}</option>
                ) : null}
                {sortedDepts.map((d) => (
                  <option key={d.id} value={d.name}>{d.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Vehicle No {isCentral ? '*' : '(Optional)'}</label>
              <input
                type="text"
                className={inputCls}
                value={vehicleNo}
                onChange={(e) => setVehicleNo(e.target.value)}
                placeholder="TS09..."
                maxLength={60}
              />
            </div>
            <div>
              <label className={labelCls}>Driver Name / Phone</label>
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  type="text"
                  className={inputCls}
                  value={driver}
                  onChange={(e) => setDriver(e.target.value)}
                  placeholder="Driver"
                />
                <input
                  type="text"
                  className={inputCls}
                  value={driverPhone}
                  onChange={(e) => setDriverPhone(e.target.value)}
                  placeholder="Phone"
                />
              </div>
            </div>
            <div>
              <label className={labelCls}>Dispatch Time / Remarks</label>
              <div className="grid grid-cols-3 gap-1.5">
                <input
                  type="text"
                  className={`${inputCls} num`}
                  value={dispatchTime}
                  onChange={(e) => setDispatchTime(e.target.value)}
                />
                <input
                  type="text"
                  className={`${inputCls} col-span-2`}
                  value={remarks}
                  onChange={(e) => setRemarks(e.target.value)}
                  placeholder="Remarks"
                />
              </div>
            </div>
          </div>

          <div className="border-t border-slate-100 pt-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-3 items-end">
            <div className="lg:col-span-2">
              <label className={labelCls}>Item *</label>
              <SearchableItemSelect
                items={sortedItems}
                value={item}
                onSelect={handleSelectItem}
                addedSet={cartItemSet}
                placeholder="Type any words to search item..."
              />
            </div>
            <div>
              <label className={labelCls}>Brand (Optional)</label>
              <input
                type="text"
                list="dispatch-brand-list"
                className={inputCls}
                value={brand}
                onChange={(e) => setBrand(e.target.value)}
                placeholder="Any / pick brand"
                maxLength={120}
              />
              <datalist id="dispatch-brand-list">
                {itemBrandChoices.map((b) => (
                  <option key={b} value={b} />
                ))}
              </datalist>
            </div>
            <div>
              <label className={labelCls}>Qty *</label>
              <input type="number" step="any" className={`${inputCls} num`} value={qty} onChange={(e) => setQty(e.target.value)} />
            </div>
            <div>
              <label className={labelCls}>Issue UOM</label>
              <select className={selectCls} value={issueUom} onChange={(e) => setIssueUom(e.target.value)}>
                {UOM_OPTIONS.map((u) => (
                  <option key={u} value={u}>{u}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Line Note</label>
              <input type="text" className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} />
            </div>
            <button type="button" onClick={addLine} className={btnPrimaryCls}>
              <Plus className="w-4 h-4" /> Add Item
            </button>
          </div>

          {item && liveStockSummary ? (
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-2.5">
              {(() => {
                const uom = selectedMaster?.uom || '';
                const inCartQty = cart
                  .filter((c) => normKey(c.item) === normKey(item))
                  .reduce((s, c) => s + c.baseQty, 0);
                const netAvailable = liveStockSummary.closing - inCartQty;
                return (
                  <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-5 gap-2.5">
                    <div className="bg-white border border-slate-200 rounded-md px-3 py-2">
                      <div className="text-[11px] font-medium text-slate-500 uppercase tracking-wide">
                        Opening Qty
                      </div>
                      <div className="text-sm font-semibold text-slate-900 num mt-0.5">
                        {formatQty(liveStockSummary.opening)} {uom}
                      </div>
                    </div>
                    <div className="bg-white border border-slate-200 rounded-md px-3 py-2">
                      <div className="text-[11px] font-medium text-slate-500 uppercase tracking-wide">
                        Purchase Qty
                      </div>
                      <div className="text-sm font-semibold text-emerald-700 num mt-0.5">
                        +{formatQty(liveStockSummary.purchased)} {uom}
                      </div>
                    </div>
                    <div className="bg-white border border-slate-200 rounded-md px-3 py-2">
                      <div className="text-[11px] font-medium text-slate-500 uppercase tracking-wide">
                        Stock Out Qty
                      </div>
                      <div className="text-sm font-semibold text-amber-700 num mt-0.5">
                        -{formatQty(liveStockSummary.issued)} {uom}
                      </div>
                    </div>
                    {liveStockSummary.wastage > 0 ? (
                      <div className="bg-white border border-slate-200 rounded-md px-3 py-2">
                        <div className="text-[11px] font-medium text-slate-500 uppercase tracking-wide">
                          Wastage Qty
                        </div>
                        <div className="text-sm font-semibold text-rose-700 num mt-0.5">
                          -{formatQty(liveStockSummary.wastage)} {uom}
                        </div>
                      </div>
                    ) : null}
                    <div
                      className={`bg-white border rounded-md px-3 py-2 ${
                        netAvailable <= 0 ? 'border-red-300 bg-red-50/40' : 'border-teal-300 bg-teal-50/40'
                      }`}
                    >
                      <div className="text-[11px] font-medium text-slate-500 uppercase tracking-wide">
                        Closing Qty
                      </div>
                      <div
                        className={`text-sm font-bold num mt-0.5 ${
                          netAvailable <= 0 ? 'text-red-700' : 'text-teal-800'
                        }`}
                      >
                        {formatQty(liveStockSummary.closing)} {uom}
                      </div>
                      {inCartQty > 0 ? (
                        <div className="text-[10px] text-slate-500 num">
                          In Cart: -{formatQty(inCartQty)} · Bal: {formatQty(netAvailable)}
                        </div>
                      ) : null}
                    </div>
                  </div>
                );
              })()}

              {liveStockSummary.closing < -1e-6 ? (
                <div className="rounded-md bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-800">
                  <strong>Stock Deficit ({formatQty(liveStockSummary.closing)} {selectedMaster?.uom}):</strong>{' '}
                  Previous Stock Out / Wastage exceeds Opening + Purchases. Add the missing Opening Stock or Purchase GRN (or remove extra Stock Out lines) before issuing further.
                </div>
              ) : asOfStockSummary && asOfStockSummary.closing < liveStockSummary.closing - 1e-6 ? (
                <div className="rounded-md bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-900">
                  Stock as on <span className="num font-semibold">{dt}</span>:{' '}
                  <strong className="num">{formatQty(asOfStockSummary.closing)} {selectedMaster?.uom}</strong>{' '}
                  (remaining stock was added after {dt}).
                </div>
              ) : null}

              {itemBrandBreakdown.length > 0 &&
              (itemBrandBreakdown.length > 1 ||
                itemBrandBreakdown[0].brand !== 'Unspecified / General') ? (
                <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-slate-200/80 text-xs">
                  <span className="text-[11px] font-semibold text-slate-600">
                    Stock by Brand (click to select):
                  </span>
                  {itemBrandBreakdown.map((br) => {
                    const isGeneral = br.brand === 'Unspecified / General';
                    const active = !isGeneral && normKey(brand) === normKey(br.brand);
                    return (
                      <button
                        key={br.brand}
                        type="button"
                        onClick={() => setBrand(isGeneral ? '' : br.brand)}
                        className={`px-2 py-0.5 rounded border text-[11px] font-medium num cursor-pointer ${
                          active
                            ? 'bg-teal-700 text-white border-teal-700'
                            : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                        }`}
                      >
                        {br.brand}: <strong>{formatQty(br.closing)}</strong> {selectedMaster?.uom || ''}
                      </button>
                    );
                  })}
                </div>
              ) : null}

              {Number(qty || 0) > 0 ? (
                <div className="text-xs flex flex-wrap items-center gap-4 pt-1 border-t border-slate-200/80 text-slate-700">
                  <span>
                    Base Deduction:{' '}
                    <strong className="num">
                      {formatQty(livePreview.baseQty)} {selectedMaster?.uom}
                    </strong>
                  </span>
                  <span>
                    Estimated FIFO Cost:{' '}
                    <strong className="num text-teal-800">{formatINR(livePreview.cost)}</strong>
                  </span>
                  <span>
                    Balance After Out:{' '}
                    <strong className="num text-slate-900">
                      {formatQty(
                        liveStockSummary.closing -
                          cart
                            .filter((c) => normKey(c.item) === normKey(item))
                            .reduce((s, c) => s + c.baseQty, 0) -
                          livePreview.baseQty
                      )}{' '}
                      {selectedMaster?.uom}
                    </strong>
                  </span>
                  {livePreview.breakup ? (
                    <span className="text-slate-500">Lots: {livePreview.breakup}</span>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}

          {cart.length > 0 ? (
            <div className="border border-slate-200 rounded-md overflow-hidden">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                  <tr>
                    <th className="px-3 py-2">Item</th>
                    <th className="px-3 py-2 text-right">Issue Qty</th>
                    <th className="px-3 py-2 text-right">Base Qty</th>
                    <th className="px-3 py-2 text-right">FIFO Cost</th>
                    <th className="px-3 py-2 text-right">Remove</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {cart.map((l, idx) => (
                    <tr key={idx}>
                      <td className="px-3 py-2 font-medium text-slate-900">
                        <div>{l.item}</div>
                        {l.brand ? (
                          <div className="text-[11px] font-normal text-slate-500">{l.brand}</div>
                        ) : null}
                      </td>
                      <td className="px-3 py-2 text-right num">
                        {formatQty(l.qty)} {l.issueUom}
                      </td>
                      <td className="px-3 py-2 text-right num text-slate-600">{formatQty(l.baseQty)}</td>
                      <td className="px-3 py-2 text-right num font-semibold">{formatINR(l.cost)}</td>
                      <td className="px-3 py-2 text-right">
                        <button
                          type="button"
                          onClick={() => setCart((p) => p.filter((_, i) => i !== idx))}
                          className="text-red-600"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="px-4 py-3 bg-slate-50 border-t border-slate-200 flex items-center justify-between">
                <span className="text-sm font-semibold text-slate-900 num">
                  Total FIFO Value: {formatINR(cart.reduce((s, c) => s + c.cost, 0))}
                </span>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSaveDispatch()}
                  className={btnPrimaryCls}
                >
                  <Truck className="w-4 h-4" />
                  {saving ? 'Saving...' : isCentral ? 'Save Dispatch & Print Challan' : 'Save Stock Out'}
                </button>
              </div>
            </div>
          ) : null}
        </div>

        {/* Central Store Dispatches */}
        {data.dispatches.length > 0 ? (
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 text-sm font-semibold text-slate-900">
              Dispatch Challans ({data.dispatches.length})
            </div>
            <div className="overflow-x-auto max-h-72">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600 sticky top-0">
                  <tr>
                    <th className="px-4 py-2">Dispatch No</th>
                    <th className="px-4 py-2">Date / Time</th>
                    <th className="px-4 py-2">Store</th>
                    <th className="px-4 py-2">Vehicle / Driver</th>
                    <th className="px-4 py-2">Status</th>
                    <th className="px-4 py-2 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {[...data.dispatches]
                    .sort((a, b) => (a.dt > b.dt ? -1 : 1))
                    .map((d) => (
                      <tr key={d.id}>
                        <td className="px-4 py-2 font-semibold num text-slate-900">{d.dispatchNo}</td>
                        <td className="px-4 py-2 num text-xs text-slate-600">
                          {d.dt} {d.dispatchTime}
                        </td>
                        <td className="px-4 py-2 text-slate-800">{d.store}</td>
                        <td className="px-4 py-2 text-xs text-slate-600">
                          {d.vehicleNo || '-'} {d.driver ? `· ${d.driver}` : ''}
                        </td>
                        <td className="px-4 py-2 text-xs font-semibold">
                          <span className={d.status === 'RECEIVED' ? 'text-emerald-700' : 'text-amber-700'}>
                            {d.status}
                          </span>
                        </td>
                        <td className="px-4 py-2 text-right whitespace-nowrap space-x-2">
                          <button
                            type="button"
                            onClick={() => setChallanNo(d.dispatchNo)}
                            className="text-xs font-medium text-teal-700 hover:underline cursor-pointer"
                          >
                            Print Challan
                          </button>
                          {d.status !== 'RECEIVED' ? (
                            <button
                              type="button"
                              onClick={() => setReceiveTarget(d)}
                              className="text-xs font-medium text-emerald-700 hover:underline cursor-pointer inline-flex items-center gap-1"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" /> Receive
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : null}

        {/* Issue Lines History */}
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <span className="text-sm font-semibold text-slate-900">Stock Out / Dispatch Log</span>
            <input
              type="text"
              className={`${inputCls} sm:w-64`}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search slip no, item, store..."
            />
          </div>
          <div className="overflow-x-auto max-h-96">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600 sticky top-0">
                <tr>
                  <th className="px-3.5 py-2">Date</th>
                  <th className="px-3.5 py-2">Slip No</th>
                  <th className="px-3.5 py-2">Department / Store</th>
                  <th className="px-3.5 py-2">Item</th>
                  <th className="px-3.5 py-2 text-right">Qty</th>
                  <th className="px-3.5 py-2 text-right">FIFO Cost</th>
                  <th className="px-3.5 py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {groupedIssues.map((iss: IssueDoc) => (
                  <tr key={iss.id} className="hover:bg-slate-50/70">
                    <td className="px-3.5 py-2 num text-slate-600">{iss.dt}</td>
                    <td className="px-3.5 py-2 num text-xs font-medium text-slate-800">
                      {iss.issueNo || '-'}
                    </td>
                    <td className="px-3.5 py-2 text-slate-700">{iss.department}</td>
                    <td className="px-3.5 py-2 font-medium text-slate-900">{iss.item}</td>
                    <td className="px-3.5 py-2 text-right num">
                      {formatQty(iss.qty)} {iss.issueUom || iss.uom}
                    </td>
                    <td className="px-3.5 py-2 text-right num font-semibold">
                      {formatINR(iss.issueCost || 0)}
                    </td>
                    <td className="px-3.5 py-2 text-right whitespace-nowrap space-x-2">
                      {iss.issueNo ? (
                        <button
                          type="button"
                          onClick={() => setChallanNo(iss.issueNo || null)}
                          className="text-xs font-medium text-teal-700 hover:underline cursor-pointer"
                        >
                          Slip
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={() =>
                          setConfirmState({
                            open: true,
                            title: 'Delete Stock Out Line',
                            message: `Delete issue of ${iss.item} (${iss.qty}) to ${iss.department}?`,
                            onConfirm: async () => {
                              setConfirmState((s) => ({ ...s, open: false }));
                              const ok = await requireAdminApproval('Delete Stock Out', iss.item);
                              if (!ok) return;
                              await removeSubdoc(wsId, 'issues', iss.id);
                              notify('success', 'Deleted stock out entry.');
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
        </div>
      </div>
    </div>
  );
}
