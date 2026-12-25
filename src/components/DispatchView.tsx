import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, ClipboardList, Plus, Printer, Search, Send, Trash2, Truck, X } from 'lucide-react';
import type {
  DispatchDoc,
  IssueDoc,
  ItemDoc,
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
  resolveReqLineMeasure,
  todayStr,
} from '../utils/fifo';
import {
  hasPendingMandatoryApprovals,
  isKitchenPerishableIndent,
} from '../utils/itemClassification';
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

interface RequisitionIssueRow {
  lineIndex: number;
  item: string;
  category: string;
  brand: string;
  reqQty: number;
  alreadyIssued: number;
  balanceReqQty: number;
  reqUom: string;
  packSize?: string;
  packQty?: number;
  packCapacityUom?: string;
  issueQty: string;
  issueUom: string;
  note: string;
}

function getEffectiveReqMaster(
  itMaster: ItemDoc | undefined,
  reqUom: string,
  packSize?: string,
  packQty?: number,
  packCapacityUom?: string
): ItemDoc | undefined {
  if (!itMaster) return undefined;
  const pq = Number(packQty || 0);
  const hasPack =
    pq > 0 &&
    ((Boolean(packSize) && normKey(packSize) !== 'LOOSE') ||
      (normKey(reqUom) !== 'LOOSE' && normKey(reqUom) !== normKey(itMaster.uom)));
  if (!hasPack) return itMaster;
  const effPack = packSize && normKey(packSize) !== 'LOOSE' ? packSize : reqUom;
  return {
    ...itMaster,
    packSize: effPack,
    packQty: pq,
    packCapacityUom: packCapacityUom || itMaster.packCapacityUom || itMaster.uom,
  };
}

export function DispatchView({
  data,
  currentUser,
  pendingRequisition = null,
  onSelectRequisition,
  onClearPendingRequisition,
  onRaisePoFromRequisition,
  requireAdminApproval,
  notify,
  onReload,
}: {
  data: WorkspaceData;
  currentUser: string;
  pendingRequisition?: StockRequisitionDoc | null;
  onSelectRequisition?: (req: StockRequisitionDoc) => void;
  onClearPendingRequisition?: () => void;
  onRaisePoFromRequisition?: (req: StockRequisitionDoc) => void;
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
  const [reqIssueRows, setReqIssueRows] = useState<RequisitionIssueRow[]>([]);
  const [reqPickerSearch, setReqPickerSearch] = useState('');
  const [localSelectedReq, setLocalSelectedReq] = useState<StockRequisitionDoc | null>(null);
  const cartItemSet = useMemo(
    () =>
      new Set(
        [...cart.map((c) => normKey(c.item)), ...reqIssueRows.map((r) => normKey(r.item))].filter(
          Boolean
        )
      ),
    [cart, reqIssueRows]
  );
  const [saving, setSaving] = useState(false);

  const activeRequisition = pendingRequisition ?? localSelectedReq;
  const handleChooseRequisition = (req: StockRequisitionDoc) => {
    if (onSelectRequisition) onSelectRequisition(req);
    else setLocalSelectedReq(req);
  };
  const handleResetSelectedRequisition = () => {
    setLocalSelectedReq(null);
    setReqIssueRows([]);
    onClearPendingRequisition?.();
  };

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
    [item, data.items, data.openingStock, data.purchases, data.issues, data.wastage, data.stockBaselines]
  );

  const asOfStockSummary = useMemo(
    () => (item && dt ? computeItemStockSummary(item, data, dt) : liveStockSummary),
    [item, dt, liveStockSummary, data.items, data.openingStock, data.purchases, data.issues, data.wastage, data.stockBaselines]
  );

  const laterStockDates = useMemo(() => {
    if (!item || !dt) return [] as string[];
    const ik = normKey(item);
    const dates = new Set<string>();
    for (const p of data.purchases) {
      if (normKey(p.item) === ik && String(p.dt || '').slice(0, 10) > dt) {
        dates.add(String(p.dt).slice(0, 10));
      }
    }
    for (const o of data.openingStock) {
      if (normKey(o.item) === ik && String(o.dt || '').slice(0, 10) > dt) {
        dates.add(String(o.dt).slice(0, 10));
      }
    }
    return Array.from(dates).sort();
  }, [item, dt, data.purchases, data.openingStock]);

  const livePreview = useMemo(() => {
    const q = Number(qty || 0);
    if (!item || q <= 0) return { baseQty: 0, cost: 0, avgRate: 0, breakup: '' };
    const baseQty = issueBaseQty(selectedMaster, q, issueUom);
    const prev = fifoPreviewCost(item, baseQty, dt, data);
    return { baseQty, ...prev };
  }, [item, qty, issueUom, dt, selectedMaster, data.items, data.openingStock, data.purchases, data.issues, data.wastage, data.stockBaselines]);

  const itemBrandChoices = useMemo(
    () => (item ? collectItemBrands(item, data) : []),
    [item, data.items, data.openingStock, data.purchases, data.itemVendors]
  );

  const itemBrandBreakdown = useMemo(
    () => (item ? computeItemBrandBreakdown(item, data, dt || undefined) : []),
    [item, dt, data.items, data.openingStock, data.purchases, data.issues, data.wastage, data.stockBaselines]
  );

  const handleSelectItem = (name: string) => {
    setItem(name);
    const it = sortedItems.find((i) => normKey(i.name) === normKey(name));
    if (it) setIssueUom(it.uom || 'NOS');
    const choices = collectItemBrands(name, data);
    setBrand(choices.length === 1 ? choices[0] : '');
  };

  const openRequisitionsForIssue = useMemo(() => {
    const q = reqPickerSearch.trim().toLowerCase();
    return [...data.stockRequisitions]
      .filter((r) => {
        if (isKitchenPerishableIndent(r)) return false;
        if (r.consolidatedIntoReqNo) return false;
        if (hasPendingMandatoryApprovals(r)) return false;
        if (r.status !== 'APPROVED' && r.status !== 'PARTIAL') return false;
        if (!q) return true;
        return (
          r.reqNo.toLowerCase().includes(q) ||
          r.department.toLowerCase().includes(q) ||
          r.requestedBy.toLowerCase().includes(q) ||
          r.lines.some((l) => l.item.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => {
        const aRecv = a.storeReceivedBy ? 1 : 0;
        const bRecv = b.storeReceivedBy ? 1 : 0;
        if (aRecv !== bRecv) return bRecv - aRecv;
        return a.dt > b.dt ? -1 : a.dt < b.dt ? 1 : (b.legacyId || 0) - (a.legacyId || 0);
      });
  }, [data.stockRequisitions, reqPickerSearch]);

  useEffect(() => {
    if (!activeRequisition) {
      setReqIssueRows([]);
      return;
    }
    setDepartment(activeRequisition.department);
    setRemarks(
      clampStr(
        `Against ${activeRequisition.reqNo}${
          activeRequisition.notes ? ` · ${activeRequisition.notes}` : ''
        }`,
        300
      )
    );
    const consumedByItem = new Map<string, number>();
    const rows: RequisitionIssueRow[] = [];

    activeRequisition.lines.forEach((ln, idx) => {
      const alreadyIssued = Number((ln.issuedQty || 0).toFixed(3));
      const balanceReqQty = Math.max(
        0,
        Number((Number(ln.requestedQty || 0) - alreadyIssued).toFixed(3))
      );
      const itMaster = sortedItems.find((x) => normKey(x.name) === normKey(ln.item));
      const reqUom = ln.uom || itMaster?.uom || 'NOS';
      const res = resolveReqLineMeasure(ln, itMaster);
      const effectiveMaster = getEffectiveReqMaster(
        itMaster,
        reqUom,
        res.packLabel,
        res.packQty,
        res.packCapacityUom
      );
      const ik = normKey(ln.item);
      const overallAvail = computeItemStockSummary(ln.item, data).closing;
      const alreadyTaken = consumedByItem.get(ik) || 0;
      const effectiveAvailBase = Math.max(0, overallAvail - alreadyTaken);
      const perReqUnitBase = Math.max(1e-9, issueBaseQty(effectiveMaster, 1, reqUom));
      const maxInReqUom = Math.max(0, Number((effectiveAvailBase / perReqUnitBase).toFixed(3)));

      let defaultIssue = 0;
      if (balanceReqQty > 0 && effectiveAvailBase > 1e-6) {
        defaultIssue = Math.min(balanceReqQty, maxInReqUom);
        defaultIssue = Number(defaultIssue.toFixed(3));
      }
      if (defaultIssue > 0) {
        consumedByItem.set(
          ik,
          alreadyTaken + issueBaseQty(effectiveMaster, defaultIssue, reqUom)
        );
      }

      const choices = collectItemBrands(ln.item, data);
      rows.push({
        lineIndex: idx,
        item: ln.item,
        category: ln.category || itMaster?.category || '',
        brand: choices.length === 1 ? choices[0] : itMaster?.brand || '',
        reqQty: Number(ln.requestedQty || 0),
        alreadyIssued,
        balanceReqQty,
        reqUom,
        packSize: res.packLabel,
        packQty: res.packQty,
        packCapacityUom: res.packCapacityUom,
        issueQty: defaultIssue > 0 ? String(defaultIssue) : '0',
        issueUom: reqUom,
        note: clampStr(ln.note || `Req ${activeRequisition.reqNo}`, 300),
      });
    });

    setReqIssueRows(rows);
    setCart([]);
    notify(
      'info',
      `Opened ${activeRequisition.reqNo} (${activeRequisition.department} · ${rows.length} material(s)). Review Requisition vs Issue Stock column below.`
    );
    // Only initialize when switching to a different requisition id
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeRequisition?.id]);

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
    const effectiveAvail = Math.max(0, overallAvail);
    const uomLabel = selectedMaster?.uom || '';
    if (effectiveAvail <= 1e-6) {
      notify(
        'error',
        `No available stock for ${item} (Closing: ${formatQty(overallAvail)} ${uomLabel}). Enter Opening Stock or Purchase GRN first.`
      );
      return;
    }
    if (baseQty + alreadyInCart > effectiveAvail + 1e-6) {
      const remainingAllow = Math.max(0, effectiveAvail - alreadyInCart);
      notify(
        'error',
        `Insufficient stock for ${item}. Max allowed: ${formatQty(remainingAllow)} ${uomLabel} (Closing: ${formatQty(overallAvail)} ${uomLabel}).`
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

  const sortedItemByKey = useMemo(
    () => new Map(sortedItems.map((x) => [normKey(x.name), x])),
    [sortedItems]
  );

  const reqStaticMetaByLine = useMemo(() => {
    const map = new Map<
      number,
      {
        itMaster: ItemDoc | undefined;
        effectiveMaster: ItemDoc | undefined;
        res: ReturnType<typeof resolveReqLineMeasure>;
        overallAvail: number;
        asOfAvail: number;
        effectiveAvailBase: number;
        maxInReqUom: number;
        brandChoices: string[];
      }
    >();
    if (!activeRequisition) return map;
    activeRequisition.lines.forEach((ln, lineIndex) => {
      const itMaster = sortedItemByKey.get(normKey(ln.item));
      const reqUom = ln.uom || itMaster?.uom || 'NOS';
      const res = resolveReqLineMeasure(ln, itMaster);
      const effectiveMaster = getEffectiveReqMaster(
        itMaster,
        reqUom,
        res.packLabel,
        res.packQty,
        res.packCapacityUom
      );
      const overallAvail = computeItemStockSummary(ln.item, data).closing;
      const asOfAvail = dt ? computeItemStockSummary(ln.item, data, dt).closing : overallAvail;
      const effectiveAvailBase = Math.max(0, overallAvail);
      const perReqUnitBase = Math.max(1e-9, issueBaseQty(effectiveMaster, 1, reqUom));
      const maxInReqUom = Math.max(0, Number((effectiveAvailBase / perReqUnitBase).toFixed(3)));
      const brandChoices = collectItemBrands(ln.item, data);
      map.set(lineIndex, {
        itMaster,
        effectiveMaster,
        res,
        overallAvail,
        asOfAvail,
        effectiveAvailBase,
        maxInReqUom,
        brandChoices,
      });
    });
    return map;
  }, [
    activeRequisition,
    sortedItemByKey,
    dt,
    data.items,
    data.openingStock,
    data.purchases,
    data.issues,
    data.wastage,
    data.stockBaselines,
    data.itemVendors,
  ]);

  const computedReqIssueRows = useMemo(() => {
    return reqIssueRows.map((row) => {
      const meta = reqStaticMetaByLine.get(row.lineIndex);
      const itMaster = meta?.itMaster ?? sortedItemByKey.get(normKey(row.item));
      const effectiveMaster =
        meta?.effectiveMaster ??
        getEffectiveReqMaster(
          itMaster,
          row.reqUom,
          row.packSize,
          row.packQty,
          row.packCapacityUom
        );
      const res =
        meta?.res ??
        resolveReqLineMeasure(
          {
            uom: row.reqUom,
            requestedQty: row.reqQty,
            packSize: row.packSize,
            packQty: row.packQty,
            packCapacityUom: row.packCapacityUom,
          },
          itMaster
        );
      const overallAvail = meta?.overallAvail ?? computeItemStockSummary(row.item, data).closing;
      const asOfAvail = meta?.asOfAvail ?? (dt ? computeItemStockSummary(row.item, data, dt).closing : overallAvail);
      const effectiveAvailBase = meta?.effectiveAvailBase ?? Math.max(0, overallAvail);
      const qNum = Math.max(0, Number(row.issueQty || 0));
      const baseQty = qNum > 0 ? issueBaseQty(effectiveMaster, qNum, row.issueUom) : 0;
      const prev =
        baseQty > 0
          ? fifoPreviewCost(row.item, baseQty, dt, data)
          : { cost: 0, avgRate: 0, breakup: '' };
      const maxInReqUom =
        meta?.maxInReqUom ??
        Math.max(
          0,
          Number((effectiveAvailBase / Math.max(1e-9, issueBaseQty(effectiveMaster, 1, row.reqUom))).toFixed(3))
        );
      const brandChoices = meta?.brandChoices ?? collectItemBrands(row.item, data);
      const exceedsStock = baseQty > effectiveAvailBase + 1e-6;
      return {
        ...row,
        itMaster,
        effectiveMaster,
        baseUom: itMaster?.uom || row.reqUom,
        reqIsPack: res.isPack,
        reqMeasureText: res.measureText,
        reqTotalBase: res.totalBase,
        overallAvail,
        asOfAvail,
        effectiveAvailBase,
        maxInReqUom,
        qNum,
        baseQty,
        cost: prev.cost,
        avgRate: prev.avgRate,
        breakup: prev.breakup,
        brandChoices,
        exceedsStock,
      };
    });
  }, [reqIssueRows, reqStaticMetaByLine, sortedItemByKey, data, dt]);

  const handleFillAllAvailableReqRows = () => {
    setReqIssueRows((prev) =>
      prev.map((row) => {
        if (row.balanceReqQty <= 0) return { ...row, issueQty: '0' };
        const itMaster = sortedItems.find((x) => normKey(x.name) === normKey(row.item));
        const effectiveMaster = getEffectiveReqMaster(
          itMaster,
          row.reqUom,
          row.packSize,
          row.packQty,
          row.packCapacityUom
        );
        const overallAvail = computeItemStockSummary(row.item, data).closing;
        const effectiveAvailBase = Math.max(0, overallAvail);
        const perIssueUnitBase = Math.max(1e-9, issueBaseQty(effectiveMaster, 1, row.issueUom));
        const maxInIssueUom = Math.max(0, Number((effectiveAvailBase / perIssueUnitBase).toFixed(3)));
        const reqBalBase = issueBaseQty(effectiveMaster, row.balanceReqQty, row.reqUom);
        const targetInIssueUom = Number((reqBalBase / perIssueUnitBase).toFixed(3));
        const fill = Math.min(targetInIssueUom, maxInIssueUom);
        return {
          ...row,
          issueQty: fill > 0 ? String(Number(fill.toFixed(3))) : '0',
        };
      })
    );
  };

  const handleZeroAllReqRows = () => {
    setReqIssueRows((prev) => prev.map((row) => ({ ...row, issueQty: '0' })));
  };

  const handleSaveDispatch = async () => {
    const positiveReqRows = computedReqIssueRows.filter((r) => r.qNum > 0);
    const combinedLines: {
      lineIndex?: number;
      item: string;
      brand: string;
      qty: number;
      issueUom: string;
      packSize?: string;
      packQty?: number;
      baseQty: number;
      cost: number;
      avgRate: number;
      breakup: string;
      note: string;
    }[] = [
      ...positiveReqRows.map((r) => ({
        lineIndex: r.lineIndex,
        item: r.item,
        brand: clampStr(r.brand, 120),
        qty: r.qNum,
        issueUom: r.issueUom,
        packSize: r.packSize,
        packQty: r.packQty,
        baseQty: r.baseQty,
        cost: r.cost,
        avgRate: r.avgRate,
        breakup: r.breakup,
        note: clampStr(r.note, 300),
      })),
      ...cart,
    ];

    if (!department || !combinedLines.length) {
      notify(
        'error',
        activeRequisition
          ? 'Enter positive Issue Stock quantity for at least one requisition material (or add an item).'
          : 'Select Destination Department/Store and add at least one item.'
      );
      return;
    }
    if (isCentral && !vehicleNo.trim()) {
      notify('error', 'Vehicle No is required for Central Store Dispatch.');
      return;
    }
    const totalByItem = new Map<string, { itemName: string; baseQty: number; uom: string }>();
    for (const ln of combinedLines) {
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
      if (req.baseQty > overallAvail + 1e-6) {
        notify(
          'error',
          `Cannot save Stock Out: ${req.itemName} needs ${formatQty(req.baseQty)} ${req.uom}, but available Closing Stock is ${formatQty(Math.max(0, overallAvail))} ${req.uom}.`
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

      for (const ln of combinedLines) {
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
            packSize: ln.packSize || itMaster?.packSize || 'LOOSE',
            packQty: ln.packQty || itMaster?.packQty || 1,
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

      if (activeRequisition) {
        const issuedByIndex = new Map<number, number>();
        const issuedInCartByItem = new Map<string, number>();
        for (const ln of combinedLines) {
          const itMaster = sortedItems.find((x) => normKey(x.name) === normKey(ln.item));
          if (ln.lineIndex !== undefined) {
            const rl = activeRequisition.lines[ln.lineIndex];
            const targetUom = rl?.uom || itMaster?.uom || ln.issueUom;
            const effectiveMaster = getEffectiveReqMaster(
              itMaster,
              targetUom,
              rl?.packSize,
              rl?.packQty,
              rl?.packCapacityUom
            );
            let addInReqUom = ln.qty;
            if (normKey(targetUom) !== normKey(ln.issueUom)) {
              const perUnitBase = Math.max(1e-9, issueBaseQty(effectiveMaster, 1, targetUom));
              addInReqUom = ln.baseQty / perUnitBase;
            }
            issuedByIndex.set(
              ln.lineIndex,
              (issuedByIndex.get(ln.lineIndex) || 0) + addInReqUom
            );
          } else {
            const ik = normKey(ln.item);
            const matchingReqLine = activeRequisition.lines.find(
              (rl) => normKey(rl.item) === ik
            );
            const targetUom = matchingReqLine?.uom || itMaster?.uom || ln.issueUom;
            const effectiveMaster = getEffectiveReqMaster(
              itMaster,
              targetUom,
              matchingReqLine?.packSize,
              matchingReqLine?.packQty,
              matchingReqLine?.packCapacityUom
            );
            let addInReqUom = ln.qty;
            if (normKey(targetUom) !== normKey(ln.issueUom)) {
              const perUnitBase = Math.max(1e-9, issueBaseQty(effectiveMaster, 1, targetUom));
              addInReqUom = ln.baseQty / perUnitBase;
            }
            issuedInCartByItem.set(ik, (issuedInCartByItem.get(ik) || 0) + addInReqUom);
          }
        }

        const updatedLines = activeRequisition.lines.map((rl, idx) => {
          const idxAdded = issuedByIndex.get(idx) || 0;
          const ik = normKey(rl.item);
          const cartAdded = issuedInCartByItem.get(ik) || 0;
          if (cartAdded > 0) issuedInCartByItem.set(ik, 0);
          const totalAdded = idxAdded + cartAdded;
          if (totalAdded <= 0) return rl;
          return {
            ...rl,
            issuedQty: Number(((rl.issuedQty || 0) + totalAdded).toFixed(3)),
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
          : activeRequisition.status;
        const isConsolidatedMainKitchen =
          activeRequisition.requisitionKind === 'PERISHABLE_MAIN_KITCHEN' &&
          ((activeRequisition.sourceReqNos?.length || 0) > 0 ||
            (activeRequisition.consolidatedBreakdown?.length || 0) > 0);
        const nextWorkflowStage = isConsolidatedMainKitchen
          ? anyIssued
            ? 'MAIN_KITCHEN_DIST'
            : activeRequisition.workflowStage || 'STORE_QUEUE'
          : allIssued
          ? 'COMPLETED'
          : activeRequisition.workflowStage || 'STORE_QUEUE';
        const nextLinked = Array.from(
          new Set([...(activeRequisition.linkedIssueNos || []), issueNo])
        ).slice(-30);

        const reqUpdatePayload: Record<string, unknown> = {
          status: nextStatus,
          workflowStage: nextWorkflowStage,
          linkedIssueNos: nextLinked,
          lines: updatedLines,
        };
        if (!activeRequisition.storeReceivedBy) {
          reqUpdatePayload.storeReceivedBy = clampStr(currentUser || 'STORE', 120);
          reqUpdatePayload.storeReceivedAt = nowDateTimeStr();
        }

        await saveSubdoc(
          wsId,
          'stockRequisitions',
          activeRequisition.id,
          reqUpdatePayload,
          true
        );
        handleResetSelectedRequisition();
      }

      notify('success', `${issueNo} saved for ${department}.`);
      setCart([]);
      setReqIssueRows([]);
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

        {/* In-Page Requisition Browser: Open any Department Requisition right inside Stock Out */}
        <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <ClipboardList className="w-4 h-4 text-teal-700" />
              Open Department Requisition to Issue ({openRequisitionsForIssue.length})
            </div>
            <div className="relative w-full sm:w-64">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                className="w-full pl-8 pr-7 py-1.5 text-xs bg-white border border-slate-300 rounded-md text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-teal-600"
                value={reqPickerSearch}
                onChange={(e) => setReqPickerSearch(e.target.value)}
                placeholder="Search dept (e.g. BAR), REQ no, item..."
              />
              {reqPickerSearch ? (
                <button
                  type="button"
                  onClick={() => setReqPickerSearch('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              ) : null}
            </div>
          </div>

          {openRequisitionsForIssue.length === 0 ? (
            <p className="text-xs text-slate-500">
              No pending approved department requisitions waiting for Stock Out right now. You can still issue stock manually below.
            </p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5 max-h-56 overflow-y-auto">
              {openRequisitionsForIssue.map((r) => {
                const isSelected = activeRequisition?.id === r.id;
                return (
                  <div
                    key={r.id}
                    className={`border rounded-md p-2.5 flex flex-col justify-between gap-2 text-xs transition-colors ${
                      isSelected
                        ? 'border-teal-600 bg-teal-50/70 ring-1 ring-teal-500/30'
                        : 'border-slate-200 bg-slate-50/60 hover:bg-slate-50'
                    }`}
                  >
                    <div>
                      <div className="flex items-center justify-between gap-1.5 flex-wrap">
                        <span className="font-bold text-slate-900 num">
                          {r.reqNo} · {r.department}
                        </span>
                        <div className="flex items-center gap-1">
                          {r.storeReceivedBy ? (
                            <span className="px-1.5 py-0.5 text-[10px] font-semibold rounded bg-emerald-50 text-emerald-800 border border-emerald-200">
                              Store Received
                            </span>
                          ) : null}
                          <span
                            className={`px-1.5 py-0.5 text-[10px] font-semibold rounded border ${
                              r.status === 'PARTIAL'
                                ? 'bg-sky-50 text-sky-800 border-sky-200'
                                : 'bg-teal-50 text-teal-800 border-teal-200'
                            }`}
                          >
                            {r.status}
                          </span>
                        </div>
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5 num">
                        {r.dt} · By: {r.requestedBy} · {r.lines.length} material(s)
                      </div>
                      <div className="text-[11px] text-slate-700 mt-1 line-clamp-2">
                        {r.lines
                          .map((l) => {
                            const rem = Math.max(
                              0,
                              Number(l.requestedQty || 0) - Number(l.issuedQty || 0)
                            );
                            const m = sortedItems.find((x) => normKey(x.name) === normKey(l.item));
                            const res = resolveReqLineMeasure(
                              { ...l, requestedQty: rem > 0 ? rem : l.requestedQty },
                              m
                            );
                            return `${l.item} (${res.isPack ? `${formatQty(rem > 0 ? rem : l.requestedQty)} ${l.uom} · ${res.measureText}` : `${formatQty(rem > 0 ? rem : l.requestedQty)} ${l.uom}`})`;
                          })
                          .join(', ')}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleChooseRequisition(r)}
                      className={`${
                        isSelected ? btnSecondaryCls : btnPrimaryCls
                      } py-1 text-xs w-full`}
                    >
                      {isSelected ? 'Opened Below (Reload)' : 'Open Requisition Materials'}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {activeRequisition ? (
          <div className="bg-teal-50 border border-teal-200 rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2.5 text-sm text-teal-900">
              <ClipboardList className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
              <div>
                <span>
                  Opened Requisition <strong className="num">{activeRequisition.reqNo}</strong> for{' '}
                  <strong>{activeRequisition.department}</strong> (Requested by {activeRequisition.requestedBy})
                </span>
                {activeRequisition.sourceReqNos && activeRequisition.sourceReqNos.length > 0 ? (
                  <div className="text-xs text-teal-800 mt-0.5 num">
                    Consolidated Store Total covering Kitchen Indents: {activeRequisition.sourceReqNos.join(', ')}
                  </div>
                ) : null}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {onRaisePoFromRequisition ? (
                <button
                  type="button"
                  onClick={() => onRaisePoFromRequisition(activeRequisition)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-indigo-800 bg-white border border-indigo-300 rounded hover:bg-indigo-50 cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" /> Raise PO for Short / Balance
                </button>
              ) : null}
              <button
                type="button"
                onClick={handleResetSelectedRequisition}
                className="text-xs font-medium text-teal-800 hover:underline cursor-pointer"
              >
                Close Requisition
              </button>
            </div>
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
                {activeRequisition &&
                !sortedDepts.some((d) => normKey(d.name) === normKey(activeRequisition.department)) ? (
                  <option value={activeRequisition.department}>{activeRequisition.department}</option>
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

          {/* Opened Requisition Materials: Requisition Qty + Side-by-Side Issue Stock Column */}
          {activeRequisition && computedReqIssueRows.length > 0 ? (
            <div className="border border-teal-300 rounded-lg overflow-hidden bg-teal-50/20">
              <div className="px-4 py-2.5 bg-teal-50 border-b border-teal-200 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-bold text-teal-950 num">
                    {activeRequisition.reqNo} · {activeRequisition.department} Requested Materials ({computedReqIssueRows.length})
                  </div>
                  <div className="text-xs text-teal-800">
                    Enter or verify quantity in the <strong>Issue Stock</strong> column beside each <strong>Requisition Qty</strong>.
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleFillAllAvailableReqRows}
                    className="px-2.5 py-1 text-xs font-semibold text-teal-900 bg-white border border-teal-300 rounded hover:bg-teal-100 cursor-pointer"
                  >
                    Fill Available Stock
                  </button>
                  <button
                    type="button"
                    onClick={handleZeroAllReqRows}
                    className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-100 cursor-pointer"
                  >
                    Zero All
                  </button>
                </div>
              </div>
              <div className="overflow-x-auto bg-white">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                    <tr>
                      <th className="px-3 py-2">#</th>
                      <th className="px-3 py-2">Material / Item</th>
                      <th className="px-3 py-2 text-right">Requisition Qty</th>
                      <th className="px-3 py-2 text-right">Store Stock</th>
                      <th className="px-3 py-2 bg-teal-50/80 text-teal-900 font-bold">
                        Issue Stock *
                      </th>
                      <th className="px-3 py-2 text-right">FIFO Cost</th>
                      <th className="px-3 py-2">Note</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {computedReqIssueRows.map((row, idx) => {
                      const outOfStock = row.effectiveAvailBase <= 1e-6;
                      return (
                        <tr
                          key={row.lineIndex}
                          className={
                            row.exceedsStock
                              ? 'bg-red-50/40'
                              : row.balanceReqQty <= 0
                              ? 'bg-slate-50/60 opacity-75'
                              : 'hover:bg-slate-50/60'
                          }
                        >
                          <td className="px-3 py-2.5 text-xs text-slate-500 num">{idx + 1}</td>
                          <td className="px-3 py-2.5 min-w-[200px]">
                            <div className="font-semibold text-slate-900">{row.item}</div>
                            {row.category ? (
                              <div className="text-[11px] text-slate-500">{row.category}</div>
                            ) : null}
                            {row.brandChoices.length > 0 ? (
                              <select
                                className="mt-1 px-2 py-0.5 text-[11px] border border-slate-200 rounded bg-slate-50 text-slate-700"
                                value={row.brand}
                                onChange={(e) => {
                                  const nextBrand = e.target.value;
                                  setReqIssueRows((prev) =>
                                    prev.map((p) =>
                                      p.lineIndex === row.lineIndex ? { ...p, brand: nextBrand } : p
                                    )
                                  );
                                }}
                              >
                                <option value="">Any Brand (FIFO)</option>
                                {row.brandChoices.map((b) => (
                                  <option key={b} value={b}>
                                    {b}
                                  </option>
                                ))}
                              </select>
                            ) : null}
                          </td>
                          <td className="px-3 py-2.5 text-right whitespace-nowrap">
                            <div className="font-bold text-slate-900 num text-sm">
                              {formatQty(row.reqQty)} {row.reqUom}
                            </div>
                            {row.reqIsPack ? (
                              <div className="text-[11px] text-teal-800 font-medium num">
                                {row.reqMeasureText} · Total: {formatQty(row.reqTotalBase)} {row.baseUom}
                              </div>
                            ) : Math.abs(row.reqTotalBase - row.reqQty) > 1e-6 ? (
                              <div className="text-[11px] text-slate-600 num">
                                Total: {formatQty(row.reqTotalBase)} {row.baseUom}
                              </div>
                            ) : null}
                            {row.alreadyIssued > 0 ? (
                              <div className="text-[11px] text-sky-700 num">
                                Issued: {formatQty(row.alreadyIssued)} · Bal:{' '}
                                <strong>{formatQty(row.balanceReqQty)}</strong> {row.reqUom}
                              </div>
                            ) : null}
                          </td>
                          <td className="px-3 py-2.5 text-right whitespace-nowrap num">
                            {(() => {
                              const differsFromDate =
                                Math.abs(row.overallAvail - row.asOfAvail) > 1e-6;
                              const shownOnDate = differsFromDate
                                ? Math.max(0, row.asOfAvail)
                                : row.effectiveAvailBase;
                              return (
                                <div className="space-y-0.5">
                                  <span
                                    className={`inline-block font-semibold text-xs px-2 py-0.5 rounded border ${
                                      shownOnDate <= 1e-6
                                        ? 'text-red-700 bg-red-50 border-red-200'
                                        : row.maxInReqUom < row.balanceReqQty
                                        ? 'text-amber-800 bg-amber-50 border-amber-200'
                                        : 'text-emerald-800 bg-emerald-50 border-emerald-200'
                                    }`}
                                  >
                                    {formatQty(shownOnDate)} {row.baseUom}
                                    {differsFromDate ? ` (on ${dt})` : ''}
                                  </span>
                                  {differsFromDate ? (
                                    <div className="text-[10px] font-medium text-teal-800">
                                      Total Closing: {formatQty(row.effectiveAvailBase)} {row.baseUom}
                                    </div>
                                  ) : null}
                                </div>
                              );
                            })()}
                          </td>
                          <td className="px-3 py-2.5 bg-teal-50/35 whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              <input
                                type="number"
                                step="any"
                                min={0}
                                aria-label={`Issue stock for ${row.item}`}
                                className={`w-24 px-2.5 py-1.5 border rounded-md text-right num font-bold text-sm focus:outline-none ${
                                  row.exceedsStock
                                    ? 'border-red-500 bg-red-50 text-red-900'
                                    : 'border-teal-400 bg-white text-slate-900 focus:border-teal-700'
                                }`}
                                value={row.issueQty}
                                onChange={(e) => {
                                  const nextVal = e.target.value;
                                  setReqIssueRows((prev) =>
                                    prev.map((p) =>
                                      p.lineIndex === row.lineIndex ? { ...p, issueQty: nextVal } : p
                                    )
                                  );
                                }}
                              />
                              <select
                                className="px-2 py-1.5 border border-slate-300 rounded-md text-xs font-medium bg-white text-slate-800"
                                value={row.issueUom}
                                onChange={(e) => {
                                  const nextUom = e.target.value;
                                  setReqIssueRows((prev) =>
                                    prev.map((p) =>
                                      p.lineIndex === row.lineIndex ? { ...p, issueUom: nextUom } : p
                                    )
                                  );
                                }}
                              >
                                {UOM_OPTIONS.map((u) => (
                                  <option key={u} value={u}>
                                    {u}
                                  </option>
                                ))}
                              </select>
                              <button
                                type="button"
                                onClick={() => {
                                  const fill = Math.min(row.balanceReqQty, row.maxInReqUom);
                                  setReqIssueRows((prev) =>
                                    prev.map((p) =>
                                      p.lineIndex === row.lineIndex
                                        ? {
                                            ...p,
                                            issueUom: row.reqUom,
                                            issueQty: fill > 0 ? String(Number(fill.toFixed(3))) : '0',
                                          }
                                        : p
                                    )
                                  );
                                }}
                                className="px-1.5 py-1 text-[10px] font-semibold bg-white border border-slate-300 rounded text-slate-700 hover:bg-slate-100 cursor-pointer"
                                title="Fill max available up to requisition balance"
                              >
                                Full
                              </button>
                            </div>
                            {row.qNum > 0 && (row.reqIsPack || normKey(row.issueUom) !== normKey(row.baseUom)) ? (
                              <div className="text-[11px] font-medium text-teal-800 num mt-0.5">
                                Issuing: {formatQty(row.baseQty)} {row.baseUom}
                              </div>
                            ) : null}
                            {row.exceedsStock ? (
                              <div className="text-[10px] font-semibold text-red-700 mt-0.5">
                                Exceeds available stock!
                              </div>
                            ) : outOfStock && row.balanceReqQty > 0 ? (
                              <div className="text-[10px] font-semibold text-red-700 mt-0.5">
                                Out of stock in Store
                              </div>
                            ) : null}
                          </td>
                          <td className="px-3 py-2.5 text-right num font-semibold text-slate-900 whitespace-nowrap">
                            {row.qNum > 0 ? formatINR(row.cost) : '₹0.00'}
                          </td>
                          <td className="px-3 py-2.5 min-w-[140px]">
                            <input
                              type="text"
                              className="w-full px-2 py-1 text-xs border border-slate-200 rounded bg-white text-slate-700"
                              value={row.note}
                              onChange={(e) => {
                                const nextNote = e.target.value;
                                setReqIssueRows((prev) =>
                                  prev.map((p) =>
                                    p.lineIndex === row.lineIndex ? { ...p, note: nextNote } : p
                                  )
                                );
                              }}
                              placeholder="Note"
                              maxLength={300}
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="px-4 py-3 bg-teal-50/70 border-t border-teal-200 flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-slate-800 space-y-0.5">
                  <div className="font-semibold num">
                    Issuing {computedReqIssueRows.filter((r) => r.qNum > 0).length} of{' '}
                    {computedReqIssueRows.length} Requisition Material(s) · Req FIFO Value:{' '}
                    <span className="text-teal-900 font-bold">
                      {formatINR(computedReqIssueRows.reduce((s, r) => s + r.cost, 0))}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSaveDispatch()}
                  className={btnPrimaryCls}
                >
                  <Truck className="w-4 h-4" />
                  {saving
                    ? 'Saving...'
                    : isCentral
                    ? 'Save Requisition Dispatch & Print Challan'
                    : 'Save Requisition Stock Out'}
                </button>
              </div>
            </div>
          ) : null}

          <div className="border-t border-slate-100 pt-4">
            {activeRequisition ? (
              <div className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">
                Add Extra / Unrequested Material to Same Slip (Optional)
              </div>
            ) : null}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-3 items-end">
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
          </div>

          {item && liveStockSummary ? (
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-2.5">
              {(() => {
                const uom = selectedMaster?.uom || '';
                const dateSum = asOfStockSummary || liveStockSummary;
                const inCartQty = cart
                  .filter((c) => normKey(c.item) === normKey(item))
                  .reduce((s, c) => s + c.baseQty, 0);
                const dateClosingNet = dateSum.closing - inCartQty;
                const totalClosingNet = liveStockSummary.closing - inCartQty;
                const hasLaterChange =
                  Boolean(dt) &&
                  (Math.abs(liveStockSummary.closing - dateSum.closing) > 1e-6 ||
                    Math.abs(liveStockSummary.purchased - dateSum.purchased) > 1e-6 ||
                    Math.abs(liveStockSummary.issued - dateSum.issued) > 1e-6 ||
                    Math.abs(liveStockSummary.wastage - dateSum.wastage) > 1e-6);

                return (
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
                    <div className="bg-white border border-slate-200 rounded-md px-3 py-2">
                      <div className="text-[11px] font-medium text-slate-500 uppercase tracking-wide">
                        Opening{dt ? ` (till ${dt})` : ''}
                      </div>
                      <div className="text-sm font-semibold text-slate-900 num mt-0.5">
                        {formatQty(dateSum.opening)} {uom}
                      </div>
                    </div>
                    <div className="bg-white border border-slate-200 rounded-md px-3 py-2">
                      <div className="text-[11px] font-medium text-slate-500 uppercase tracking-wide">
                        Purchase{dt ? ` (till ${dt})` : ''}
                      </div>
                      <div className="text-sm font-semibold text-emerald-700 num mt-0.5">
                        +{formatQty(dateSum.purchased)} {uom}
                      </div>
                    </div>
                    <div className="bg-white border border-slate-200 rounded-md px-3 py-2">
                      <div className="text-[11px] font-medium text-slate-500 uppercase tracking-wide">
                        Stock Out{dt ? ` (till ${dt})` : ''}
                      </div>
                      <div className="text-sm font-semibold text-amber-700 num mt-0.5">
                        -{formatQty(dateSum.issued)} {uom}
                      </div>
                    </div>
                    {dateSum.wastage > 0 ? (
                      <div className="bg-white border border-slate-200 rounded-md px-3 py-2">
                        <div className="text-[11px] font-medium text-slate-500 uppercase tracking-wide">
                          Wastage{dt ? ` (till ${dt})` : ''}
                        </div>
                        <div className="text-sm font-semibold text-rose-700 num mt-0.5">
                          -{formatQty(dateSum.wastage)} {uom}
                        </div>
                      </div>
                    ) : null}
                    <div
                      className={`bg-white border rounded-md px-3 py-2 ${
                        dateClosingNet <= 1e-6
                          ? 'border-red-300 bg-red-50/40'
                          : 'border-teal-300 bg-teal-50/40'
                      }`}
                    >
                      <div className="text-[11px] font-medium text-slate-500 uppercase tracking-wide">
                        Closing on {dt || 'Date'}
                      </div>
                      <div
                        className={`text-sm font-bold num mt-0.5 ${
                          dateClosingNet <= 1e-6 ? 'text-red-700' : 'text-teal-800'
                        }`}
                      >
                        {formatQty(dateSum.closing)} {uom}
                      </div>
                      {inCartQty > 0 ? (
                        <div className="text-[10px] text-slate-500 num">
                          In Cart: -{formatQty(inCartQty)} · Bal: {formatQty(dateClosingNet)}
                        </div>
                      ) : null}
                    </div>
                    {hasLaterChange ? (
                      <div
                        className={`bg-white border rounded-md px-3 py-2 ${
                          totalClosingNet <= 1e-6
                            ? 'border-red-300 bg-red-50/40'
                            : 'border-sky-300 bg-sky-50/50'
                        }`}
                      >
                        <div className="text-[11px] font-medium text-sky-800 uppercase tracking-wide">
                          Current Closing (All Dates)
                        </div>
                        <div
                          className={`text-sm font-bold num mt-0.5 ${
                            totalClosingNet <= 1e-6 ? 'text-red-700' : 'text-sky-900'
                          }`}
                        >
                          {formatQty(liveStockSummary.closing)} {uom}
                        </div>
                        <div className="text-[10px] text-slate-600 num">
                          {laterStockDates.length > 0
                            ? `Later GRN: ${laterStockDates.join(', ')}`
                            : `Incl. entries after ${dt}`}
                        </div>
                      </div>
                    ) : null}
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
                  <strong>Note for {dt}:</strong> Stock as on <span className="num font-semibold">{dt}</span> is{' '}
                  <strong className="num">{formatQty(asOfStockSummary.closing)} {selectedMaster?.uom}</strong>
                  {laterStockDates.length > 0 ? (
                    <>
                      {' '}
                      — stock was purchased/added later on{' '}
                      <span className="num font-semibold">{laterStockDates.join(', ')}</span> (Current Closing:{' '}
                      <strong className="num">{formatQty(liveStockSummary.closing)} {selectedMaster?.uom}</strong>).
                    </>
                  ) : (
                    <>
                      {' '}
                      — remaining stock was added after {dt} (Current Closing:{' '}
                      <strong className="num">{formatQty(liveStockSummary.closing)} {selectedMaster?.uom}</strong>).
                    </>
                  )}{' '}
                  Change Date above if issuing on the purchase date, or FIFO will issue from later stock.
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
                  {(() => {
                    const inCartQty = cart
                      .filter((c) => normKey(c.item) === normKey(item))
                      .reduce((s, c) => s + c.baseQty, 0);
                    const dateClosing = (asOfStockSummary || liveStockSummary).closing;
                    const dateAfter = dateClosing - inCartQty - livePreview.baseQty;
                    const totalAfter = liveStockSummary.closing - inCartQty - livePreview.baseQty;
                    const differs = Math.abs(liveStockSummary.closing - dateClosing) > 1e-6;
                    return (
                      <>
                        <span>
                          Balance on {dt || 'Date'}:{' '}
                          <strong className={`num ${dateAfter < -1e-6 ? 'text-red-700' : 'text-slate-900'}`}>
                            {formatQty(dateAfter)} {selectedMaster?.uom}
                          </strong>
                        </span>
                        {differs ? (
                          <span>
                            Current Total Balance:{' '}
                            <strong className="num text-sky-900">
                              {formatQty(totalAfter)} {selectedMaster?.uom}
                            </strong>
                          </span>
                        ) : null}
                      </>
                    );
                  })()}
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
