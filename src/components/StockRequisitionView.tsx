import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  Check,
  ChefHat,
  ClipboardList,
  Layers,
  Plus,
  Printer,
  Search,
  Send,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import {
  getStaffDisplayName,
  ROLE_LABELS,
  resolveStaffDepartments,
  type ConsolidatedRequisitionBreakdown,
  type StaffSession,
  type StockRequisitionDoc,
  type StockRequisitionLine,
  type StockRequisitionStatus,
  UOM_OPTIONS,
  type WorkspaceData,
} from '../types/inventory';
import {
  batchWriteSubdocs,
  clampStr,
  removeSubdoc,
  saveSubdoc,
} from '../services/firestoreService';
import {
  computeAllStockSummaries,
  computeItemStockSummary,
  formatQty,
  generateId,
  nextLegacyId,
  nextSequenceNo,
  normKey,
  nowDateTimeStr,
  packToBaseQty,
  resolveReqLineMeasure,
  todayStr,
} from '../utils/fifo';
import {
  canChefApproveRequisition,
  canUserApproveDepartmentReq,
  classifyItemNature,
  getDepartmentApproverMeta,
  getDepartmentGroup,
  hasPendingMandatoryApprovals,
  isExpenseCategoryName,
  isKitchenPerishableIndent,
  isMainKitchenDepartment,
  itemNatureLabel,
  type ItemNature,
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
import { rankItemMatches, SearchableItemSelect } from './SearchableItemSelect';

const STATUS_FILTERS: ('ALL' | StockRequisitionStatus)[] = [
  'ALL',
  'PENDING',
  'APPROVED',
  'PARTIAL',
  'ISSUED',
  'REJECTED',
];

function statusBadgeCls(status: StockRequisitionStatus): string {
  switch (status) {
    case 'ISSUED':
      return 'text-emerald-700 bg-emerald-50 border-emerald-200';
    case 'APPROVED':
      return 'text-teal-800 bg-teal-50 border-teal-200';
    case 'PARTIAL':
      return 'text-sky-700 bg-sky-50 border-sky-200';
    case 'REJECTED':
      return 'text-red-700 bg-red-50 border-red-200';
    case 'PENDING':
    default:
      return 'text-amber-800 bg-amber-50 border-amber-200';
  }
}

export function StockRequisitionView({
  data,
  staffSession,
  canViewStoreStock = true,
  requireAdminApproval,
  notify,
  onReload,
  onIssueRequisition,
  onRaisePoFromRequisition,
}: {
  data: WorkspaceData;
  staffSession: StaffSession;
  canViewStoreStock?: boolean;
  requireAdminApproval: (action: string, detail?: string) => Promise<boolean>;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
  onReload: () => Promise<void>;
  onIssueRequisition: (req: StockRequisitionDoc) => void;
  onRaisePoFromRequisition?: (req: StockRequisitionDoc) => void;
}) {
  const wsId = data.workspace.workspaceId;
  const staffDisplayName = useMemo(
    () => getStaffDisplayName(staffSession) || 'STAFF',
    [staffSession]
  );
  const assignedDepts = useMemo(
    () => resolveStaffDepartments(staffSession),
    [staffSession]
  );
  const assignedDeptKeys = useMemo(
    () => new Set(assignedDepts.map((d) => normKey(d))),
    [assignedDepts]
  );
  const isDeptScoped =
    assignedDepts.length > 0 &&
    staffSession.role !== 'ADMIN' &&
    staffSession.role !== 'STORE';
  const canChefAct = canChefApproveRequisition(staffSession.role);
  const isSingleLockedDept =
    isDeptScoped && assignedDepts.length === 1 && !canChefAct;
  const canFulfillStore =
    staffSession.role === 'ADMIN' ||
    staffSession.role === 'STORE' ||
    (staffSession.role === 'MANAGER' && !isDeptScoped);
  const canSeeKitchenConsolidation =
    canChefAct &&
    (!isDeptScoped ||
      assignedDepts.some(
        (d) => isMainKitchenDepartment(d) || getDepartmentGroup(d) === 'KITCHEN'
      ));

  const sortedDepts = useMemo(() => {
    const map = new Map<string, string>();
    for (const d of data.departments) {
      if (d.name) map.set(normKey(d.name), d.name);
    }
    for (const ad of assignedDepts) {
      if (!map.has(normKey(ad))) map.set(normKey(ad), ad);
    }
    const allowMainKitchenFallback = !isDeptScoped || canChefAct;
    if (allowMainKitchenFallback) {
      const hasMain = Array.from(map.values()).some((n) => isMainKitchenDepartment(n));
      if (!hasMain) map.set('MAIN KITCHEN', 'MAIN KITCHEN');
    }
    const all = Array.from(map.values()).sort((a, b) => a.localeCompare(b));
    if (isDeptScoped && !canChefAct) {
      return all.filter((name) => assignedDeptKeys.has(normKey(name)));
    }
    if (isDeptScoped && canChefAct) {
      return all.filter(
        (name) => assignedDeptKeys.has(normKey(name)) || isMainKitchenDepartment(name)
      );
    }
    return all;
  }, [data.departments, assignedDepts, isDeptScoped, assignedDeptKeys, canChefAct]);

  const sortedItems = useMemo(
    () => [...data.items].sort((a, b) => a.name.localeCompare(b.name)),
    [data.items]
  );

  const stockMap = useMemo(() => computeAllStockSummaries(data), [data]);

  // ==================== NEW REQUISITION FORM ====================
  const [dt, setDt] = useState(todayStr());
  const [neededBy, setNeededBy] = useState('');
  const [department, setDepartment] = useState(() =>
    isDeptScoped ? assignedDepts[0] || '' : ''
  );
  const [priority, setPriority] = useState<'NORMAL' | 'URGENT'>('NORMAL');
  const [notes, setNotes] = useState('');

  const [itemSearch, setItemSearch] = useState('');
  const [itemNatureFilter, setItemNatureFilter] = useState<'ALL' | ItemNature>('ALL');
  const [item, setItem] = useState('');
  const [qty, setQty] = useState('');
  const [uom, setUom] = useState('KG');
  const [packQty, setPackQty] = useState('1');
  const [packCapacityUom, setPackCapacityUom] = useState('KG');
  const [lineNote, setLineNote] = useState('');
  const [cart, setCart] = useState<StockRequisitionLine[]>([]);
  const cartItemSet = useMemo(
    () => new Set(cart.map((c) => normKey(c.item)).filter(Boolean)),
    [cart]
  );
  const [saving, setSaving] = useState(false);

  // ==================== REGISTER & MODALS ====================
  const [statusFilter, setStatusFilter] = useState<'ALL' | StockRequisitionStatus>('ALL');
  const [deptFilter, setDeptFilter] = useState('ALL');
  const [search, setSearch] = useState('');
  const [printReq, setPrintReq] = useState<StockRequisitionDoc | null>(null);
  const [rejectTarget, setRejectTarget] = useState<StockRequisitionDoc | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [selectedConsolidateIds, setSelectedConsolidateIds] = useState<Record<string, boolean>>({});
  const [chefQtyOverrides, setChefQtyOverrides] = useState<Record<string, string>>({});
  const [consolidating, setConsolidating] = useState(false);

  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    title: string;
    message: string;
    onConfirm: () => void;
  }>({ open: false, title: '', message: '', onConfirm: () => {} });

  const effectiveDepartment = isSingleLockedDept
    ? assignedDepts[0]
    : isDeptScoped && !canChefAct
    ? assignedDeptKeys.has(normKey(department))
      ? department
      : sortedDepts[0] || ''
    : isDeptScoped && canChefAct
    ? assignedDeptKeys.has(normKey(department)) || isMainKitchenDepartment(department)
      ? department
      : sortedDepts[0] || 'MAIN KITCHEN'
    : department;
  const effectiveDeptFilter = isSingleLockedDept
    ? assignedDepts[0]
    : isDeptScoped &&
      !canChefAct &&
      deptFilter !== 'ALL' &&
      !assignedDeptKeys.has(normKey(deptFilter))
    ? 'ALL'
    : deptFilter;

  const isCurrentMainKitchen = isMainKitchenDepartment(effectiveDepartment);
  const effectiveDeptGroup = getDepartmentGroup(effectiveDepartment);
  const effectiveApproverMeta = getDepartmentApproverMeta(effectiveDepartment);
  const isKitchenSubDept = effectiveDeptGroup === 'KITCHEN' && !isCurrentMainKitchen;
  const canSelfApproveCurrentDept = Boolean(
    effectiveDepartment && canUserApproveDepartmentReq(staffSession, effectiveDepartment)
  );

  const filteredSelectItems = useMemo(() => {
    const natureFiltered =
      itemNatureFilter === 'ALL'
        ? sortedItems
        : sortedItems.filter(
            (i) => classifyItemNature(i, undefined, data.categories) === itemNatureFilter
          );
    return rankItemMatches(natureFiltered, itemSearch, (i) => [
      i.category,
      i.subCategory,
      i.brand,
      i.hsnCode,
    ]);
  }, [sortedItems, itemSearch, itemNatureFilter, data.categories]);

  const selectedMaster = useMemo(
    () => sortedItems.find((i) => normKey(i.name) === normKey(item)) || null,
    [sortedItems, item]
  );

  const selectedNature = useMemo(
    () =>
      selectedMaster
        ? classifyItemNature(selectedMaster, undefined, data.categories)
        : null,
    [selectedMaster, data.categories]
  );

  const selectedStock = useMemo(
    () => (item ? computeItemStockSummary(item, data) : null),
    [item, data]
  );

  const cartNatureSummary = useMemo(() => {
    let hasPerishable = false;
    let hasDry = false;
    let hasGeneral = false;
    for (const ln of cart) {
      const m = sortedItems.find((i) => normKey(i.name) === normKey(ln.item));
      const nat = classifyItemNature(m, ln.category, data.categories);
      if (nat === 'PERISHABLE') hasPerishable = true;
      else if (nat === 'DRY_GROCERY') hasDry = true;
      else hasGeneral = true;
    }
    return { hasPerishable, hasDry, hasGeneral, isMixedPerishable: hasPerishable && (hasDry || hasGeneral) };
  }, [cart, sortedItems, data.categories]);

  const handleSelectItem = (name: string) => {
    setItem(name);
    const it = sortedItems.find((i) => normKey(i.name) === normKey(name));
    if (it) {
      const baseU = it.uom || 'NOS';
      const hasMasterPack = Boolean(it.packSize && normKey(it.packSize) !== 'LOOSE');
      const defaultUom = hasMasterPack ? it.packSize : baseU;
      setUom(defaultUom);
      setPackQty(
        hasMasterPack
          ? String(Number(it.packQty || 1) > 0 ? it.packQty : 1)
          : '1'
      );
      setPackCapacityUom(hasMasterPack ? it.packCapacityUom || baseU : baseU);
    }
  };

  const handleReqUomChange = (newUom: string) => {
    setUom(newUom);
    if (!selectedMaster) {
      if (normKey(newUom) === 'LOOSE') {
        setPackQty('1');
      }
      return;
    }
    const baseU = selectedMaster.uom || newUom;
    const nk = normKey(newUom);
    const bk = normKey(baseU);
    if (nk === 'LOOSE' || nk === bk) {
      setPackQty('1');
      setPackCapacityUom(baseU);
    } else if (
      (nk === 'KG' && bk === 'G') ||
      (nk === 'G' && bk === 'KG') ||
      (nk === 'LTR' && bk === 'ML') ||
      (nk === 'ML' && bk === 'LTR')
    ) {
      setPackQty('1');
      setPackCapacityUom(newUom);
    } else if (
      selectedMaster.packSize &&
      nk === normKey(selectedMaster.packSize)
    ) {
      setPackQty(
        String(Number(selectedMaster.packQty || 1) > 0 ? selectedMaster.packQty : 1)
      );
      setPackCapacityUom(selectedMaster.packCapacityUom || baseU);
    } else if (!packCapacityUom || normKey(packCapacityUom) === nk) {
      setPackCapacityUom(baseU);
    }
  };

  const handleAddLine = () => {
    if (!effectiveDepartment) {
      notify('error', 'Select your Department first before adding items.');
      return;
    }
    const q = Number(qty || 0);
    if (!item || !Number.isFinite(q) || q <= 0) {
      notify('error', 'Select an item and enter a positive request quantity.');
      return;
    }
    const itMaster = sortedItems.find((i) => normKey(i.name) === normKey(item));
    const nature = classifyItemNature(itMaster, undefined, data.categories);
    if (isKitchenSubDept && cart.length > 0) {
      if (
        (nature === 'PERISHABLE' && (cartNatureSummary.hasDry || cartNatureSummary.hasGeneral)) ||
        (nature !== 'PERISHABLE' && cartNatureSummary.hasPerishable)
      ) {
        notify(
          'error',
          'Submit Perishable items separately from Dry Grocery / Provisions so Main Kitchen Chef can consolidate perishables.'
        );
        return;
      }
    }
    const baseU = itMaster?.uom || packCapacityUom || uom || 'NOS';
    const effPackQty = Math.max(0.0001, Number(packQty || 1) || 1);
    const effCapUom = packCapacityUom || baseU;
    const nk = normKey(uom);
    const bk = normKey(baseU);
    const isWeightVolumeDirect =
      ((nk === 'KG' && bk === 'G') ||
        (nk === 'G' && bk === 'KG') ||
        (nk === 'LTR' && bk === 'ML') ||
        (nk === 'ML' && bk === 'LTR')) &&
      Math.abs(effPackQty - 1) < 1e-9 &&
      normKey(effCapUom) === nk;
    const isDirectLoose =
      nk === 'LOOSE' ||
      isWeightVolumeDirect ||
      (nk === bk &&
        Math.abs(effPackQty - 1) < 1e-9 &&
        normKey(effCapUom) === bk);

    const savePackSize = isDirectLoose ? 'LOOSE' : clampStr(uom || baseU, 40);
    const savePackQty = isDirectLoose ? 1 : effPackQty;
    const savePackCapUom = isDirectLoose
      ? nk === 'LOOSE'
        ? baseU
        : uom || baseU
      : effCapUom;
    const computedBaseQty = Number(
      packToBaseQty(q, savePackQty, savePackCapUom, baseU).toFixed(4)
    );

    setCart((prev) => {
      const existingIdx = prev.findIndex(
        (ln) =>
          normKey(ln.item) === normKey(item) &&
          normKey(ln.uom) === normKey(uom) &&
          Math.abs(Number(ln.packQty || 1) - savePackQty) < 1e-6 &&
          normKey(ln.packCapacityUom || baseU) === normKey(savePackCapUom)
      );
      if (existingIdx >= 0) {
        return prev.map((ln, idx) =>
          idx === existingIdx
            ? {
                ...ln,
                requestedQty: Number((ln.requestedQty + q).toFixed(3)),
                baseQty: Number(
                  ((ln.baseQty || 0) + computedBaseQty).toFixed(4)
                ),
                note: clampStr(lineNote || ln.note || '', 200),
              }
            : ln
        );
      }
      return [
        ...prev,
        {
          item,
          category: itMaster?.category || '',
          subCategory: itMaster?.subCategory || '',
          uom: clampStr(uom || baseU || 'NOS', 40),
          packSize: savePackSize,
          packQty: savePackQty,
          packCapacityUom: savePackCapUom,
          baseQty: computedBaseQty,
          baseUom: baseU,
          requestedQty: q,
          issuedQty: 0,
          note: clampStr(lineNote, 200),
        },
      ];
    });
    setItem('');
    setQty('');
    setPackQty('1');
    setLineNote('');
  };

  const handleSubmitRequisition = async () => {
    if (!effectiveDepartment) {
      notify('error', 'Select your Department before submitting requisition.');
      return;
    }
    if (!cart.length) {
      notify('error', 'Add at least one item to the requisition list.');
      return;
    }
    const isMainK = isMainKitchenDepartment(effectiveDepartment);
    const deptGroup = getDepartmentGroup(effectiveDepartment);
    const approverMeta = getDepartmentApproverMeta(effectiveDepartment);
    const isKitchenDept = deptGroup === 'KITCHEN';
    const isKitchenSub = isKitchenDept && !isMainK;
    const hasPerishable = cartNatureSummary.hasPerishable;
    const hasDry = cartNatureSummary.hasDry;

    if (isKitchenSub && cartNatureSummary.isMixedPerishable) {
      notify(
        'error',
        'Please submit Perishable items and Dry Grocery / Provisions in separate requisitions.'
      );
      return;
    }

    const reqKind = isMainK
      ? hasPerishable
        ? 'PERISHABLE_MAIN_KITCHEN'
        : hasDry
        ? 'DRY_GROCERY'
        : 'GENERAL'
      : isKitchenSub && hasPerishable
      ? 'PERISHABLE_DEPT_INDENT'
      : hasDry
      ? 'DRY_GROCERY'
      : 'GENERAL';

    const nowStamp = nowDateTimeStr();
    const canSelfApprove = canUserApproveDepartmentReq(staffSession, effectiveDepartment);

    let initialStatus: StockRequisitionStatus = 'PENDING';
    let workflowStage: StockRequisitionDoc['workflowStage'] = isKitchenDept
      ? 'CHEF_REVIEW'
      : 'DEPT_REVIEW';
    let requiresApproval = true;

    if (reqKind === 'PERISHABLE_DEPT_INDENT') {
      // Individual kitchen perishable indents route to Main Kitchen Chef review & consolidation
      initialStatus = 'PENDING';
      workflowStage = 'CHEF_REVIEW';
      requiresApproval = true;
    } else if (canSelfApprove) {
      // Requisition raised directly by that Department's Head / Manager (e.g. Bar Manager for Bar)
      initialStatus = 'APPROVED';
      workflowStage = 'STORE_QUEUE';
      requiresApproval = false;
    } else {
      // Staff login (e.g. Kishore in Bar) -> must be approved by their own Dept Manager
      initialStatus = 'PENDING';
      workflowStage = isKitchenDept ? 'CHEF_REVIEW' : 'DEPT_REVIEW';
      requiresApproval = true;
    }

    setSaving(true);
    try {
      const reqNo = nextSequenceNo(
        'REQ',
        data.stockRequisitions.map((r) => r.reqNo)
      );
      const payload: Record<string, unknown> = {
        legacyId: nextLegacyId(data.stockRequisitions),
        reqNo,
        dt: clampStr(dt || todayStr(), 25),
        neededBy: clampStr(neededBy, 25),
        department: clampStr(effectiveDepartment, 120),
        requestedBy: clampStr(staffDisplayName, 120),
        priority,
        status: initialStatus,
        notes: clampStr(notes, 400),
        storeRemarks: '',
        linkedIssueNos: [],
        requisitionKind: reqKind,
        workflowStage,
        requiresChefHeadApproval: requiresApproval,
        lines: cart.slice(0, 120),
      };
      if (canSelfApprove && reqKind !== 'PERISHABLE_DEPT_INDENT') {
        payload.autoApprovedReason = clampStr(
          `Submitted by ${approverMeta.approverRoleTitle} (${staffDisplayName})`,
          160
        );
        payload.deptHeadApprovedBy = clampStr(staffDisplayName, 120);
        payload.deptHeadApprovedAt = nowStamp;
        if (isKitchenDept) {
          payload.chefApprovedBy = clampStr(staffDisplayName, 120);
          payload.chefApprovedAt = nowStamp;
          payload.sousChefApprovedBy = clampStr(staffDisplayName, 120);
          payload.sousChefApprovedAt = nowStamp;
        }
      }
      await saveSubdoc(wsId, 'stockRequisitions', generateId('req'), payload);
      notify(
        'success',
        reqKind === 'PERISHABLE_DEPT_INDENT'
          ? `Perishable Indent ${reqNo} sent to Main Kitchen Chef for review & total consolidation.`
          : canSelfApprove
          ? `Requisition ${reqNo} approved by ${approverMeta.approverRoleTitle} & sent straight to Store.`
          : `Requisition ${reqNo} sent to ${approverMeta.approverRoleTitle} for approval.`
      );
      setCart([]);
      setNotes('');
      setNeededBy('');
      setPriority('NORMAL');
      await onReload();
    } finally {
      setSaving(false);
    }
  };

  // Single-click Department Head / Manager Approval (Bar -> Bar Manager, Service -> Service Manager, Kitchen -> Chef)
  const handleChefApproveSingle = async (req: StockRequisitionDoc) => {
    const reqApproverMeta = getDepartmentApproverMeta(req.department);
    if (!canUserApproveDepartmentReq(staffSession, req.department)) {
      notify(
        'error',
        `Only ${reqApproverMeta.approverRoleTitle} (${req.department}) or Admin can approve ${req.department} requisitions.`
      );
      return;
    }
    setUpdatingId(req.id);
    try {
      const nowStamp = nowDateTimeStr();
      const approver = clampStr(staffDisplayName, 120);
      const isKitchenDept = getDepartmentGroup(req.department) === 'KITCHEN';
      const updateFields: Record<string, unknown> = {
        status: 'APPROVED',
        workflowStage: 'STORE_QUEUE',
        deptHeadApprovedBy: approver,
        deptHeadApprovedAt: nowStamp,
      };
      if (isKitchenDept) {
        updateFields.chefApprovedBy = approver;
        updateFields.chefApprovedAt = nowStamp;
        updateFields.sousChefApprovedBy = approver;
        updateFields.sousChefApprovedAt = nowStamp;
      }
      await saveSubdoc(wsId, 'stockRequisitions', req.id, updateFields, true);
      notify('success', `${req.reqNo} approved by ${approver} (${reqApproverMeta.approverRoleTitle}) & sent to Store.`);
      await onReload();
    } finally {
      setUpdatingId(null);
    }
  };

  // Pending Perishable Indents waiting in Main Kitchen Chef Review Queue (strictly Kitchen depts)
  const pendingPerishableIndents = useMemo(() => {
    return data.stockRequisitions
      .filter(
        (r) =>
          isKitchenPerishableIndent(r) &&
          r.status === 'PENDING' &&
          !r.consolidatedIntoReqNo
      )
      .sort((a, b) => (a.dt > b.dt ? -1 : a.dt < b.dt ? 1 : (b.legacyId || 0) - (a.legacyId || 0)));
  }, [data.stockRequisitions]);

  const effectiveSelectedIndentIds = useMemo(() => {
    const out: string[] = [];
    for (const r of pendingPerishableIndents) {
      if (selectedConsolidateIds[r.id] !== false) {
        out.push(r.id);
      }
    }
    return out;
  }, [pendingPerishableIndents, selectedConsolidateIds]);

  const getAdjustedLineQty = (reqId: string, lineIdx: number, fallbackQty: number): number => {
    const raw = chefQtyOverrides[`${reqId}::${lineIdx}`];
    if (raw === undefined) return fallbackQty;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : fallbackQty;
  };

  const consolidationPreview = useMemo(() => {
    const selectedReqs = pendingPerishableIndents.filter((r) =>
      effectiveSelectedIndentIds.includes(r.id)
    );
    const aggMap = new Map<
      string,
      {
        item: string;
        category: string;
        subCategory: string;
        uom: string;
        packSize: string;
        packQty: number;
        packCapacityUom: string;
        baseUom: string;
        isPack: boolean;
        measureText: string;
        totalBase: number;
        totalQty: number;
        parts: { department: string; reqNo: string; qty: number }[];
      }
    >();
    const breakdown: ConsolidatedRequisitionBreakdown[] = [];

    for (const r of selectedReqs) {
      r.lines.forEach((ln, idx) => {
        const adjQty = getAdjustedLineQty(r.id, idx, ln.requestedQty);
        if (adjQty <= 0) return;
        const m = sortedItems.find((i) => normKey(i.name) === normKey(ln.item));
        const res = resolveReqLineMeasure({ ...ln, requestedQty: adjQty }, m);
        const key = `${normKey(ln.item)}::${normKey(ln.uom)}::${res.packQty}::${normKey(res.packCapacityUom)}`;
        const existing = aggMap.get(key);
        if (existing) {
          existing.totalQty = Number((existing.totalQty + adjQty).toFixed(3));
          existing.totalBase = Number((existing.totalBase + res.totalBase).toFixed(4));
          existing.parts.push({ department: r.department, reqNo: r.reqNo, qty: adjQty });
        } else {
          aggMap.set(key, {
            item: ln.item,
            category: ln.category || '',
            subCategory: ln.subCategory || '',
            uom: ln.uom,
            packSize: res.packLabel,
            packQty: res.packQty,
            packCapacityUom: res.packCapacityUom,
            baseUom: res.baseUom,
            isPack: res.isPack,
            measureText: res.measureText,
            totalBase: res.totalBase,
            totalQty: Number(adjQty.toFixed(3)),
            parts: [{ department: r.department, reqNo: r.reqNo, qty: adjQty }],
          });
        }
        breakdown.push({
          department: r.department,
          reqNo: r.reqNo,
          item: ln.item,
          qty: adjQty,
          uom: ln.uom,
          packSize: res.packLabel,
          packQty: res.packQty,
          packCapacityUom: res.packCapacityUom,
        });
      });
    }

    return {
      selectedReqs,
      totals: Array.from(aggMap.values()).sort((a, b) => a.item.localeCompare(b.item)),
      breakdown,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingPerishableIndents, effectiveSelectedIndentIds, chefQtyOverrides, sortedItems]);

  const handleConsolidateAndSendToStore = async () => {
    if (!canChefAct) {
      notify('error', 'Only Sous Chef or Kitchen Executive Chef can consolidate & approve.');
      return;
    }
    const { selectedReqs, totals, breakdown } = consolidationPreview;
    if (!selectedReqs.length || !totals.length) {
      notify('error', 'Select at least one department requisition with positive quantities.');
      return;
    }

    setConsolidating(true);
    try {
      const nowStamp = nowDateTimeStr();
      const approver = clampStr(staffDisplayName, 120);
      const consolidatedReqNo = nextSequenceNo(
        'REQ',
        data.stockRequisitions.map((r) => r.reqNo)
      );
      const consolidatedLines: StockRequisitionLine[] = totals.slice(0, 120).map((t) => ({
        item: t.item,
        category: t.category,
        subCategory: t.subCategory,
        uom: t.uom,
        packSize: t.packSize,
        packQty: t.packQty,
        packCapacityUom: t.packCapacityUom,
        baseQty: t.totalBase,
        baseUom: t.baseUom,
        requestedQty: t.totalQty,
        issuedQty: 0,
        note: clampStr(
          t.parts.map((p) => `${p.department}: ${formatQty(p.qty)} ${t.uom}`).join(' + '),
          200
        ),
      }));

      const deptListStr = Array.from(new Set(selectedReqs.map((r) => r.department))).join(', ');
      const anyUrgent = selectedReqs.some((r) => r.priority === 'URGENT');

      const ops: {
        sub: 'stockRequisitions';
        docId: string;
        data: Record<string, unknown>;
      }[] = [
        {
          sub: 'stockRequisitions',
          docId: generateId('req'),
          data: {
            legacyId: nextLegacyId(data.stockRequisitions),
            reqNo: consolidatedReqNo,
            dt: todayStr(),
            neededBy: selectedReqs.find((r) => r.neededBy)?.neededBy || '',
            department: 'MAIN KITCHEN',
            requestedBy: approver,
            priority: anyUrgent ? 'URGENT' : 'NORMAL',
            status: 'APPROVED',
            notes: clampStr(
              `Consolidated Perishables (${selectedReqs.map((r) => r.reqNo).join(', ')}) for: ${deptListStr}`,
              400
            ),
            storeRemarks: '',
            linkedIssueNos: [],
            requisitionKind: 'PERISHABLE_MAIN_KITCHEN',
            workflowStage: 'STORE_QUEUE',
            sourceReqNos: selectedReqs.map((r) => r.reqNo).slice(0, 60),
            consolidatedBreakdown: breakdown.slice(0, 250),
            chefApprovedBy: approver,
            chefApprovedAt: nowStamp,
            sousChefApprovedBy: approver,
            sousChefApprovedAt: nowStamp,
            deptHeadApprovedBy: approver,
            deptHeadApprovedAt: nowStamp,
            requiresChefHeadApproval: false,
            lines: consolidatedLines,
          },
        },
      ];

      for (const src of selectedReqs) {
        let wasAdjusted = false;
        const updatedSrcLines: StockRequisitionLine[] = src.lines.map((ln, idx) => {
          const adjQty = getAdjustedLineQty(src.id, idx, ln.requestedQty);
          if (Math.abs(adjQty - ln.requestedQty) > 1e-6) {
            wasAdjusted = true;
            const m = sortedItems.find((i) => normKey(i.name) === normKey(ln.item));
            const res = resolveReqLineMeasure({ ...ln, requestedQty: adjQty }, m);
            return {
              ...ln,
              chefOriginalQty: ln.chefOriginalQty ?? ln.requestedQty,
              requestedQty: adjQty,
              baseQty: res.totalBase,
            };
          }
          return ln;
        });

        const { id: srcDocId, ...restSrc } = src;
        const srcPayload: Record<string, unknown> = {
          ...restSrc,
          status: 'APPROVED',
          workflowStage: 'MAIN_KITCHEN_DIST',
          consolidatedIntoReqNo: consolidatedReqNo,
          chefApprovedBy: approver,
          chefApprovedAt: nowStamp,
          sousChefApprovedBy: approver,
          sousChefApprovedAt: nowStamp,
          deptHeadApprovedBy: approver,
          deptHeadApprovedAt: nowStamp,
          lines: updatedSrcLines,
        };
        if (wasAdjusted) {
          srcPayload.chefAdjustedBy = approver;
        }
        ops.push({
          sub: 'stockRequisitions',
          docId: srcDocId,
          data: srcPayload,
        });
      }

      await batchWriteSubdocs(wsId, ops);
      setChefQtyOverrides({});
      setSelectedConsolidateIds({});
      notify(
        'success',
        `Consolidated ${selectedReqs.length} kitchen indent(s) into ${consolidatedReqNo} (${totals.length} total item(s)) & sent to Store.`
      );
      await onReload();
    } finally {
      setConsolidating(false);
    }
  };

  // Main Kitchen -> Department Distribution Queue (approved indents linked to a Main Kitchen consolidated req)
  const mainKitchenDistQueue = useMemo(() => {
    return data.stockRequisitions
      .filter(
        (r) =>
          isKitchenPerishableIndent(r) &&
          r.workflowStage === 'MAIN_KITCHEN_DIST' &&
          r.status !== 'REJECTED'
      )
      .sort((a, b) => (a.dt > b.dt ? -1 : a.dt < b.dt ? 1 : (b.legacyId || 0) - (a.legacyId || 0)));
  }, [data.stockRequisitions]);

  const reqByNoMap = useMemo(() => {
    const map = new Map<string, StockRequisitionDoc>();
    for (const r of data.stockRequisitions) {
      map.set(normKey(r.reqNo), r);
    }
    return map;
  }, [data.stockRequisitions]);

  const handleMarkDistributedToDept = async (req: StockRequisitionDoc) => {
    if (!canChefAct) return;
    setUpdatingId(req.id);
    try {
      const doneLines = req.lines.map((ln) => ({
        ...ln,
        issuedQty: ln.requestedQty,
      }));
      await saveSubdoc(
        wsId,
        'stockRequisitions',
        req.id,
        {
          status: 'ISSUED',
          workflowStage: 'COMPLETED',
          kitchenHandedOverBy: clampStr(staffDisplayName, 120),
          kitchenHandedOverAt: nowDateTimeStr(),
          lines: doneLines,
        },
        true
      );
      notify('success', `Marked ${req.reqNo} handed over from Main Kitchen to ${req.department}.`);
      await onReload();
    } finally {
      setUpdatingId(null);
    }
  };

  const handleApprove = async (req: StockRequisitionDoc) => {
    const reqMeta = getDepartmentApproverMeta(req.department);
    if (hasPendingMandatoryApprovals(req)) {
      notify(
        'error',
        `${req.reqNo} requires ${reqMeta.approverRoleTitle} approval first.`
      );
      return;
    }
    if (!canFulfillStore && !canUserApproveDepartmentReq(staffSession, req.department)) {
      notify(
        'error',
        `Only ${reqMeta.approverRoleTitle} or Store Manager can approve this requisition.`
      );
      return;
    }
    setUpdatingId(req.id);
    try {
      await saveSubdoc(
        wsId,
        'stockRequisitions',
        req.id,
        { status: 'APPROVED', workflowStage: 'STORE_QUEUE' },
        true
      );
      notify('success', `${req.reqNo} marked Approved for store issue.`);
      await onReload();
    } finally {
      setUpdatingId(null);
    }
  };

  const linkedPoMap = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const po of data.purchaseOrders) {
      for (const rn of po.linkedReqNos || []) {
        const key = normKey(rn);
        const list = map.get(key) || [];
        list.push(po.poNo);
        map.set(key, list);
      }
    }
    return map;
  }, [data.purchaseOrders]);

  const handleStoreReceive = async (req: StockRequisitionDoc, openPoAfter = false) => {
    if (!canFulfillStore) {
      notify('error', 'Only Store team or Admin can receive requisitions in Store.');
      return;
    }
    setUpdatingId(req.id);
    try {
      const stamp = nowDateTimeStr();
      const receiver = clampStr(staffDisplayName, 120);
      await saveSubdoc(
        wsId,
        'stockRequisitions',
        req.id,
        {
          storeReceivedBy: receiver,
          storeReceivedAt: stamp,
        },
        true
      );
      await onReload();
      if (openPoAfter && onRaisePoFromRequisition) {
        onRaisePoFromRequisition({
          ...req,
          storeReceivedBy: receiver,
          storeReceivedAt: stamp,
        });
      } else {
        notify(
          'success',
          `${req.reqNo} (${req.department}) received in Store — ready for Issue Stock or PO.`
        );
      }
    } finally {
      setUpdatingId(null);
    }
  };

  const handleConfirmReject = async () => {
    if (!rejectTarget) return;
    setUpdatingId(rejectTarget.id);
    try {
      await saveSubdoc(
        wsId,
        'stockRequisitions',
        rejectTarget.id,
        {
          status: 'REJECTED',
          workflowStage: 'REJECTED',
          storeRemarks: clampStr(rejectReason.trim() || 'Rejected', 400),
        },
        true
      );
      notify('info', `${rejectTarget.reqNo} rejected.`);
      setRejectTarget(null);
      setRejectReason('');
      await onReload();
    } finally {
      setUpdatingId(null);
    }
  };

  const scopedRequisitions = useMemo(() => {
    return data.stockRequisitions.filter((r) => {
      if (
        staffSession.role === 'ADMIN' ||
        staffSession.role === 'STORE' ||
        (staffSession.role === 'MANAGER' && !isDeptScoped)
      ) {
        // Full visibility across departments
      } else if (canChefAct) {
        const allowAllKitchen =
          assignedDepts.length === 0 ||
          assignedDepts.some((d) => isMainKitchenDepartment(d));
        const inAssigned = assignedDeptKeys.has(normKey(r.department));
        const isKitchenReq = getDepartmentGroup(r.department) === 'KITCHEN';
        if (!inAssigned && !(allowAllKitchen && isKitchenReq)) {
          return false;
        }
      } else if (staffSession.role === 'BAR_MANAGER') {
        const match =
          assignedDepts.length > 0
            ? assignedDeptKeys.has(normKey(r.department))
            : getDepartmentGroup(r.department) === 'BAR';
        if (!match) return false;
      } else if (staffSession.role === 'SERVICE_MANAGER') {
        const g = getDepartmentGroup(r.department);
        const match =
          assignedDepts.length > 0
            ? assignedDeptKeys.has(normKey(r.department))
            : g === 'SERVICE' || g === 'HOUSEKEEPING';
        if (!match) return false;
      } else if (isDeptScoped && !assignedDeptKeys.has(normKey(r.department))) {
        return false;
      }
      if (effectiveDeptFilter !== 'ALL' && normKey(r.department) !== normKey(effectiveDeptFilter)) {
        return false;
      }
      return true;
    });
  }, [
    data.stockRequisitions,
    staffSession.role,
    effectiveDeptFilter,
    isDeptScoped,
    assignedDepts,
    assignedDeptKeys,
    canChefAct,
  ]);

  const statusCounts = useMemo(() => {
    const counts: Record<'ALL' | StockRequisitionStatus, number> = {
      ALL: scopedRequisitions.length,
      PENDING: 0,
      APPROVED: 0,
      PARTIAL: 0,
      ISSUED: 0,
      REJECTED: 0,
    };
    for (const r of scopedRequisitions) {
      counts[r.status] = (counts[r.status] || 0) + 1;
    }
    return counts;
  }, [scopedRequisitions]);

  const filteredRequisitions = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...scopedRequisitions]
      .filter((r) => {
        if (statusFilter !== 'ALL' && r.status !== statusFilter) return false;
        if (!q) return true;
        return (
          r.reqNo.toLowerCase().includes(q) ||
          r.department.toLowerCase().includes(q) ||
          r.requestedBy.toLowerCase().includes(q) ||
          (r.notes || '').toLowerCase().includes(q) ||
          r.lines.some((l) => l.item.toLowerCase().includes(q))
        );
      })
      .sort((a, b) =>
        a.dt > b.dt
          ? -1
          : a.dt < b.dt
          ? 1
          : (b.legacyId || 0) - (a.legacyId || 0)
      );
  }, [scopedRequisitions, statusFilter, search]);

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

      {/* Rejection Remarks Modal */}
      {rejectTarget ? (
        <div className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4 no-print">
          <div className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-5 space-y-3 shadow-lg">
            <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
              <h3 className="text-base font-semibold text-slate-900">
                Reject Requisition · {rejectTarget.reqNo}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setRejectTarget(null);
                  setRejectReason('');
                }}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600">
              Department: <strong>{rejectTarget.department}</strong> · Requested by {rejectTarget.requestedBy}
            </p>
            <div>
              <label className={labelCls}>Store Remarks / Rejection Reason</label>
              <input
                type="text"
                className={inputCls}
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                placeholder="e.g. Out of stock / Use alternate item"
                maxLength={400}
                autoFocus
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setRejectTarget(null);
                  setRejectReason('');
                }}
                className={btnSecondaryCls}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={updatingId === rejectTarget.id}
                onClick={() => void handleConfirmReject()}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-red-600 rounded-md hover:bg-red-700 cursor-pointer disabled:opacity-50"
              >
                Confirm Reject
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Printable Requisition Slip */}
      {printReq ? (
        <div className="bg-white border border-slate-300 rounded-lg p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 border-b border-slate-200 pb-4">
            <div>
              <h2 className="text-lg font-bold text-slate-900">{data.workspace.restaurantName}</h2>
              <p className="text-sm font-semibold text-slate-700">
                DEPARTMENT STOCK REQUISITION · {printReq.reqNo}
              </p>
              <p className="text-xs text-slate-600 mt-1">
                Department: <strong>{printReq.department}</strong> · Date:{' '}
                <span className="num">{printReq.dt}</span>
                {printReq.neededBy ? (
                  <>
                    {' '}
                    · Needed By: <span className="num">{printReq.neededBy}</span>
                  </>
                ) : null}
                {' · '}Requested By: <strong>{printReq.requestedBy}</strong> · Priority:{' '}
                <strong>{printReq.priority}</strong> · Status: <strong>{printReq.status}</strong>
              </p>
              {printReq.autoApprovedReason ? (
                <p className="text-xs text-emerald-700 mt-1 font-medium">
                  Approval: {printReq.autoApprovedReason}
                </p>
              ) : printReq.requiresChefHeadApproval ? (
                getDepartmentGroup(printReq.department) === 'KITCHEN' ? (
                  <p className="text-xs text-slate-700 mt-1">
                    Sous Chef Approval:{' '}
                    <strong>{printReq.sousChefApprovedBy || 'Pending'}</strong> · Dept Head Approval:{' '}
                    <strong>{printReq.deptHeadApprovedBy || 'Pending'}</strong>
                  </p>
                ) : (
                  <p className="text-xs text-slate-700 mt-1">
                    {getDepartmentApproverMeta(printReq.department).approverRoleTitle} Approval:{' '}
                    <strong>{printReq.deptHeadApprovedBy || 'Pending'}</strong>
                  </p>
                )
              ) : null}
              {printReq.notes ? (
                <p className="text-xs text-slate-600 mt-1">Notes: {printReq.notes}</p>
              ) : null}
              {printReq.storeRemarks ? (
                <p className="text-xs text-red-700 mt-1">Store Remarks: {printReq.storeRemarks}</p>
              ) : null}
            </div>
            <div className="flex items-center gap-2 no-print">
              <button type="button" onClick={() => window.print()} className={btnPrimaryCls}>
                <Printer className="w-4 h-4" /> Print Slip
              </button>
              <button type="button" onClick={() => setPrintReq(null)} className={btnSecondaryCls}>
                Close
              </button>
            </div>
          </div>

          <table className="w-full text-sm text-left border-collapse border border-slate-300">
            <thead className="bg-slate-100 text-xs">
              <tr>
                <th className="border border-slate-300 px-3 py-2">#</th>
                <th className="border border-slate-300 px-3 py-2">Item</th>
                <th className="border border-slate-300 px-3 py-2">Category</th>
                <th className="border border-slate-300 px-3 py-2 text-right">Requested Qty</th>
                <th className="border border-slate-300 px-3 py-2">Pack / Total Measure</th>
                <th className="border border-slate-300 px-3 py-2 text-right">Issued Qty</th>
                <th className="border border-slate-300 px-3 py-2">Note</th>
              </tr>
            </thead>
            <tbody>
              {printReq.lines.map((l, idx) => {
                const m = sortedItems.find((i) => normKey(i.name) === normKey(l.item));
                const res = resolveReqLineMeasure(l, m);
                return (
                  <tr key={idx}>
                    <td className="border border-slate-300 px-3 py-1.5 num">{idx + 1}</td>
                    <td className="border border-slate-300 px-3 py-1.5 font-medium">{l.item}</td>
                    <td className="border border-slate-300 px-3 py-1.5 text-xs text-slate-600">
                      {l.category ? `${l.category}${l.subCategory ? ` · ${l.subCategory}` : ''}` : '-'}
                    </td>
                    <td className="border border-slate-300 px-3 py-1.5 text-right num font-semibold">
                      {formatQty(l.requestedQty)} {l.uom}
                    </td>
                    <td className="border border-slate-300 px-3 py-1.5 text-xs num">
                      {res.isPack ? (
                        <span>
                          {res.measureText} · Total: <strong>{formatQty(res.totalBase)} {res.baseUom}</strong>
                        </span>
                      ) : Math.abs(res.totalBase - l.requestedQty) > 1e-6 ? (
                        <span>Total: {formatQty(res.totalBase)} {res.baseUom}</span>
                      ) : (
                        <span className="text-slate-500">LOOSE ({l.uom})</span>
                      )}
                    </td>
                    <td className="border border-slate-300 px-3 py-1.5 text-right num">
                      {formatQty(l.issuedQty || 0)} {l.uom}
                    </td>
                    <td className="border border-slate-300 px-3 py-1.5 text-xs">{l.note || ''}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}

      <div className="no-print space-y-6">
        <SectionHeader
          title="Department Stock Requisition"
          subtitle={
            isDeptScoped
              ? `Submit and track stock requisitions for ${assignedDepts.join(', ')}.`
              : 'Departments request raw materials and supplies; Store team approves and issues stock directly to Dispatch.'
          }
        />

        {/* Create Requisition Form */}
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
              <ClipboardList className="w-4 h-4 text-teal-700" />
              New Stock Requisition
            </h2>
            <div className="text-xs text-slate-500">
              Requested By: <strong className="text-slate-700">{staffDisplayName}</strong>
              {assignedDepts.length > 0 ? ` · ${assignedDepts.join(', ')}` : ''}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div>
              <label className={labelCls}>Requisition Date *</label>
              <input
                type="date"
                className={inputCls}
                value={dt}
                onChange={(e) => setDt(e.target.value)}
              />
            </div>
            <div>
              <label className={labelCls}>Needed By Date</label>
              <input
                type="date"
                className={inputCls}
                value={neededBy}
                onChange={(e) => setNeededBy(e.target.value)}
              />
            </div>
            <div>
              <label className={labelCls}>Department *</label>
              <select
                className={selectCls}
                value={effectiveDepartment}
                disabled={isSingleLockedDept}
                onChange={(e) => setDepartment(e.target.value)}
              >
                {!isDeptScoped ? <option value="">Select Department</option> : null}
                {sortedDepts.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Priority</label>
              <select
                className={selectCls}
                value={priority}
                onChange={(e) => setPriority(e.target.value as 'NORMAL' | 'URGENT')}
              >
                <option value="NORMAL">NORMAL</option>
                <option value="URGENT">URGENT</option>
              </select>
            </div>
            <div>
              <label className={labelCls}>Requisition Remarks</label>
              <input
                type="text"
                className={inputCls}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Shift, event, or store note"
                maxLength={400}
              />
            </div>
          </div>

          <div className="bg-slate-50 border border-slate-200 rounded-md px-3 py-2 text-xs text-slate-700 flex flex-wrap items-center justify-between gap-2">
            <div>
              {isCurrentMainKitchen ? (
                <span>
                  <strong className="text-emerald-800">Main Kitchen Direct / Urgent Mode:</strong>{' '}
                  Consolidated Perishables &amp; Urgent Top-up requests from{' '}
                  <strong>MAIN KITCHEN</strong> go directly to <strong>Store Manager</strong>.
                </span>
              ) : effectiveDepartment && isKitchenSubDept ? (
                <span>
                  <strong className="text-teal-800">Kitchen Department Mode ({effectiveDepartment}):</strong>{' '}
                  <strong>Perishable items</strong> route to{' '}
                  <strong>Main Kitchen Chef</strong> for consolidation; <strong>Provisions / Dry Grocery</strong> require{' '}
                  <strong>Sous Chef / Executive Chef approval</strong> before reaching Store.
                </span>
              ) : effectiveDepartment ? (
                <span>
                  <strong className="text-teal-800">{effectiveDepartment} Department Mode:</strong>{' '}
                  {canSelfApproveCurrentDept ? (
                    <>
                      Submitted by <strong>{effectiveApproverMeta.approverRoleTitle}</strong> — auto-approved and goes straight to <strong>Store Manager</strong>.
                    </>
                  ) : (
                    <>
                      Requisitions from <strong>{effectiveDepartment}</strong> strictly require{' '}
                      <strong>{effectiveApproverMeta.approverRoleTitle} approval</strong> before reaching Store.
                    </>
                  )}
                </span>
              ) : (
                <span>
                  <strong>Workflow:</strong> Each department&apos;s requisition is approved by its own{' '}
                  <strong>Department Manager / Head</strong> (Bar -&gt; Bar Manager, Service -&gt; Service Manager, Kitchen -&gt; Chef).
                </span>
              )}
            </div>
            <div className="flex items-center gap-1">
              {(['ALL', 'PERISHABLE', 'DRY_GROCERY', 'GENERAL'] as const).map((nat) => (
                <button
                  key={nat}
                  type="button"
                  onClick={() => setItemNatureFilter(nat)}
                  className={`px-2 py-0.5 rounded text-[11px] font-medium border cursor-pointer ${
                    itemNatureFilter === nat
                      ? 'bg-teal-700 text-white border-teal-700'
                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  {nat === 'ALL' ? 'All Items' : itemNatureLabel(nat)}
                </button>
              ))}
            </div>
          </div>

          <div className="border-t border-slate-100 pt-4 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2.5 items-end">
              <div className="lg:col-span-5">
                <label className={labelCls}>Item * (Type any words to search)</label>
                <SearchableItemSelect
                  items={filteredSelectItems}
                  value={item}
                  onSelect={(nm) => {
                    setItemSearch('');
                    handleSelectItem(nm);
                  }}
                  addedSet={cartItemSet}
                  placeholder="Type any words to search item..."
                  getRightMeta={(it) => {
                    const natTag = itemNatureLabel(
                      classifyItemNature(it, undefined, data.categories),
                      {
                        category: it.category,
                        subCategory: it.subCategory,
                        categoriesMaster: data.categories,
                      }
                    );
                    const packInfo =
                      it.packSize && normKey(it.packSize) !== 'LOOSE' && Number(it.packQty || 0) > 0
                        ? `1 ${it.packSize}=${formatQty(it.packQty)} ${it.packCapacityUom || it.uom}`
                        : '';
                    if (canViewStoreStock) {
                      const avail = stockMap.get(normKey(it.name))?.closing || 0;
                      return `${natTag}${packInfo ? ` · ${packInfo}` : ''} · Store: ${formatQty(avail)} ${it.uom}`;
                    }
                    return `${natTag}${packInfo ? ` · ${packInfo}` : ` · ${it.uom}`}`;
                  }}
                />
              </div>
              <div className="lg:col-span-2">
                <label className={labelCls}>Request UOM</label>
                <select
                  className={selectCls}
                  value={uom}
                  onChange={(e) => handleReqUomChange(e.target.value)}
                >
                  {UOM_OPTIONS.map((u) => (
                    <option key={u} value={u}>
                      {u}
                    </option>
                  ))}
                </select>
              </div>
              <div className="lg:col-span-3">
                <label className={labelCls}>
                  Pack / Tin Size (1 {uom || 'UOM'} =)
                </label>
                <div className="flex gap-1.5">
                  <input
                    type="number"
                    step="any"
                    min="0.0001"
                    className={`${inputCls} num w-24`}
                    value={packQty}
                    onChange={(e) => setPackQty(e.target.value)}
                    title="Measure per UOM (e.g. 380 G per TIN)"
                  />
                  <select
                    className={`${selectCls} flex-1`}
                    value={packCapacityUom}
                    onChange={(e) => setPackCapacityUom(e.target.value)}
                    title="Pack content unit (e.g. G, ML, KG, LTR)"
                  >
                    {UOM_OPTIONS.map((u) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="lg:col-span-2">
                <label className={labelCls}>Request Qty *</label>
                <input
                  type="number"
                  step="any"
                  min="0.001"
                  className={`${inputCls} num`}
                  value={qty}
                  onChange={(e) => setQty(e.target.value)}
                  placeholder="0"
                />
              </div>
            </div>

            {(() => {
              const qVal = Number(qty || 0);
              const curPackQty = Math.max(0.0001, Number(packQty || 1) || 1);
              const baseU = selectedMaster?.uom || packCapacityUom || uom;
              const effCapUom = packCapacityUom || baseU;
              const isPackActive =
                normKey(uom) !== 'LOOSE' &&
                (normKey(uom) !== normKey(baseU) ||
                  Math.abs(curPackQty - 1) > 1e-6 ||
                  normKey(effCapUom) !== normKey(baseU));
              const totalBasePreview =
                qVal > 0 ? packToBaseQty(qVal, curPackQty, effCapUom, baseU) : 0;

              const mPackQty = Number(selectedMaster?.packQty || 1) || 1;
              const mCapUom = selectedMaster?.packCapacityUom || selectedMaster?.uom || '';
              const hasMasterPack = Boolean(
                selectedMaster?.packSize && normKey(selectedMaster.packSize) !== 'LOOSE'
              );
              const isCustomPack = Boolean(
                selectedMaster &&
                  isPackActive &&
                  (!hasMasterPack ||
                    normKey(uom) !== normKey(selectedMaster.packSize) ||
                    Math.abs(curPackQty - mPackQty) > 1e-6 ||
                    normKey(effCapUom) !== normKey(mCapUom))
              );
              const approxPackAvail =
                canViewStoreStock && selectedStock && isPackActive && curPackQty > 0
                  ? selectedStock.closing / Math.max(1e-9, packToBaseQty(1, curPackQty, effCapUom, baseU))
                  : 0;

              if (!selectedMaster && qVal <= 0) return null;

              return (
                <div
                  className={`text-xs border rounded-md px-3 py-2 flex flex-wrap items-center justify-between gap-3 ${
                    isCustomPack
                      ? 'bg-amber-50 border-amber-200 text-amber-950'
                      : 'bg-slate-50 border-slate-200 text-slate-700'
                  }`}
                >
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                    {selectedMaster ? (
                      <>
                        <span>
                          Category:{' '}
                          <strong className="text-slate-900">
                            {selectedMaster.category}
                            {selectedMaster.subCategory ? ` / ${selectedMaster.subCategory}` : ''}
                          </strong>
                        </span>
                        <span>
                          Type:{' '}
                          <strong
                            className={
                              selectedNature === 'PERISHABLE'
                                ? 'text-emerald-800'
                                : selectedNature === 'GENERAL'
                                ? isExpenseCategoryName(
                                    selectedMaster.category,
                                    data.categories,
                                    selectedMaster.subCategory
                                  )
                                  ? 'text-rose-800'
                                  : 'text-indigo-800'
                                : 'text-amber-800'
                            }
                          >
                            {selectedNature
                              ? itemNatureLabel(selectedNature, {
                                  category: selectedMaster.category,
                                  subCategory: selectedMaster.subCategory,
                                  categoriesMaster: data.categories,
                                })
                              : 'Provision (Food & Bev)'}
                          </strong>
                        </span>
                        <span>
                          Master Pack:{' '}
                          <strong className="text-slate-900 num">
                            {hasMasterPack
                              ? `1 ${selectedMaster.packSize} = ${formatQty(mPackQty)} ${mCapUom}`
                              : `LOOSE (${selectedMaster.uom})`}
                          </strong>
                        </span>
                      </>
                    ) : null}
                    {isPackActive ? (
                      <span className="font-semibold text-teal-900 num">
                        Measure: 1 {uom} = {formatQty(curPackQty)} {effCapUom}
                        {qVal > 0 ? (
                          <>
                            {' '}
                            → Total: <strong>{formatQty(totalBasePreview)} {baseU}</strong>
                          </>
                        ) : null}
                        {isCustomPack ? (
                          <span className="ml-1.5 text-amber-800">(Custom Pack Size)</span>
                        ) : null}
                      </span>
                    ) : qVal > 0 ? (
                      <span className="font-semibold text-teal-900 num">
                        Total Req: {formatQty(qVal)} {uom}
                        {normKey(uom) !== normKey(baseU)
                          ? ` = ${formatQty(totalBasePreview)} ${baseU}`
                          : ''}
                      </span>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    {canViewStoreStock && selectedMaster && selectedStock ? (
                      <span>
                        Store Available:{' '}
                        <strong
                          className={`num ${
                            selectedStock.closing <= 0 ? 'text-red-700' : 'text-teal-800'
                          }`}
                        >
                          {formatQty(selectedStock.closing)} {selectedMaster.uom}
                          {isPackActive && selectedStock.closing > 0
                            ? ` (≈ ${formatQty(approxPackAvail)} ${uom})`
                            : ''}
                        </strong>
                      </span>
                    ) : null}
                    {selectedNature === 'PERISHABLE' && isKitchenSubDept ? (
                      <span className="font-semibold text-emerald-800">
                        Routes to Main Kitchen Chef for qty check &amp; Store consolidation.
                      </span>
                    ) : null}
                  </div>
                </div>
              );
            })()}

            <div className="flex flex-col sm:flex-row items-stretch sm:items-end gap-2.5">
              <div className="flex-1">
                <label className={labelCls}>Line Note (Brand / Tin Size / Usage Note)</label>
                <input
                  type="text"
                  className={inputCls}
                  value={lineNote}
                  onChange={(e) => setLineNote(e.target.value)}
                  placeholder="Optional note for store"
                  maxLength={200}
                />
              </div>
              <button
                type="button"
                onClick={handleAddLine}
                className={`${btnPrimaryCls} whitespace-nowrap shrink-0`}
              >
                <Plus className="w-4 h-4" /> Add Item
              </button>
            </div>
          </div>

          {cart.length > 0 ? (
            <div className="border border-slate-200 rounded-md overflow-hidden">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                  <tr>
                    <th className="px-3 py-2">Item</th>
                    <th className="px-3 py-2">Category</th>
                    <th className="px-3 py-2 text-right">Requested Qty &amp; Measure</th>
                    {canViewStoreStock ? (
                      <th className="px-3 py-2 text-right">Store Stock Now</th>
                    ) : null}
                    <th className="px-3 py-2">Line Note</th>
                    <th className="px-3 py-2 text-right">Remove</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {cart.map((l, idx) => {
                    const master = sortedItems.find((i) => normKey(i.name) === normKey(l.item));
                    const storeSum = canViewStoreStock ? stockMap.get(normKey(l.item)) : undefined;
                    const res = resolveReqLineMeasure(l, master);
                    return (
                      <tr key={idx}>
                        <td className="px-3 py-2 font-medium text-slate-900">{l.item}</td>
                        <td className="px-3 py-2 text-xs text-slate-600">
                          {l.category ? `${l.category}${l.subCategory ? ` · ${l.subCategory}` : ''}` : '-'}
                        </td>
                        <td className="px-3 py-2 text-right num">
                          <div className="font-semibold text-slate-900">
                            {formatQty(l.requestedQty)} {l.uom}
                          </div>
                          {res.isPack ? (
                            <div className="text-[11px] text-teal-800 font-medium">
                              {res.measureText} · Total: {formatQty(res.totalBase)} {res.baseUom}
                            </div>
                          ) : Math.abs(res.totalBase - l.requestedQty) > 1e-6 ? (
                            <div className="text-[11px] text-slate-500">
                              Total: {formatQty(res.totalBase)} {res.baseUom}
                            </div>
                          ) : null}
                        </td>
                        {canViewStoreStock ? (
                          <td
                            className={`px-3 py-2 text-right num text-xs ${
                              (storeSum?.closing || 0) <= 0 ? 'text-red-600 font-semibold' : 'text-slate-600'
                            }`}
                          >
                            {formatQty(storeSum?.closing || 0)} {master?.uom || l.uom}
                          </td>
                        ) : null}
                        <td className="px-3 py-2 text-xs text-slate-600">{l.note || '-'}</td>
                        <td className="px-3 py-2 text-right">
                          <button
                            type="button"
                            onClick={() => setCart((p) => p.filter((_, i) => i !== idx))}
                            className="text-red-600 hover:underline text-xs cursor-pointer"
                          >
                            Remove
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <div className="px-4 py-3 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-medium text-slate-700">
                  <span className="num">
                    {cart.length} item(s) ready for {effectiveDepartment || 'Department'}
                  </span>
                  {isKitchenSubDept && cartNatureSummary.isMixedPerishable ? (
                    <span className="ml-2 text-red-700 font-semibold">
                      · Separate Perishables from Dry Grocery / Provisions before submitting!
                    </span>
                  ) : isKitchenSubDept && cartNatureSummary.hasPerishable ? (
                    <span className="ml-2 text-emerald-800 font-semibold">
                      · Sends to Main Kitchen (Sous Chef / Exec Chef) for consolidation
                    </span>
                  ) : canSelfApproveCurrentDept ? (
                    <span className="ml-2 text-emerald-700 font-semibold">
                      · {effectiveApproverMeta.approvedLabel} on submit — goes straight to Store
                    </span>
                  ) : (
                    <span className="ml-2 text-amber-800 font-semibold">
                      · Requires {effectiveApproverMeta.approverRoleTitle} approval
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  disabled={saving || (isKitchenSubDept && cartNatureSummary.isMixedPerishable)}
                  onClick={() => void handleSubmitRequisition()}
                  className={btnPrimaryCls}
                >
                  <ClipboardList className="w-4 h-4" />
                  {saving ? 'Submitting...' : 'Submit Stock Requisition'}
                </button>
              </div>
            </div>
          ) : null}
        </div>

        {/* Main Kitchen Chef Review & Consolidation Panel */}
        {canSeeKitchenConsolidation ? (
          <div className="bg-white border border-emerald-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-emerald-100 pb-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                  <ChefHat className="w-4 h-4 text-emerald-700" />
                  Main Kitchen Chef Review &amp; Perishable Consolidation ({pendingPerishableIndents.length} Pending)
                </h2>
                <p className="text-xs text-slate-600 mt-0.5">
                  Review individual kitchen Perishable requests, increase or decrease quantities if needed, and combine into ONE total requisition for Store.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setDepartment('MAIN KITCHEN');
                  setPriority('URGENT');
                  setItemNatureFilter('PERISHABLE');
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                  notify('info', 'Ready for Main Kitchen Urgent Requisition to Store.');
                }}
                className={`${btnSecondaryCls} whitespace-nowrap shrink-0 text-xs`}
              >
                <Plus className="w-3.5 h-3.5 text-amber-700" />
                Urgent Store Requisition
              </button>
            </div>

            {pendingPerishableIndents.length === 0 ? (
              <div className="text-xs text-slate-500 py-3">
                No pending kitchen Perishable indents right now. When kitchens like INDIAN or SOUTH INDIAN submit Perishables, they appear here for review &amp; consolidation.
              </div>
            ) : (
              <div className="space-y-4">
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                  {pendingPerishableIndents.map((r) => {
                    const checked = selectedConsolidateIds[r.id] !== false;
                    return (
                      <div
                        key={r.id}
                        className={`border rounded-md p-3.5 space-y-2.5 ${
                          checked ? 'border-emerald-300 bg-emerald-50/30' : 'border-slate-200 bg-slate-50/40 opacity-75'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <label className="flex items-center gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) =>
                                setSelectedConsolidateIds((prev) => ({
                                  ...prev,
                                  [r.id]: e.target.checked,
                                }))
                              }
                            />
                            <span className="font-semibold text-sm text-slate-900">{r.department}</span>
                            <span className="text-xs text-slate-500 num">· {r.reqNo}</span>
                            {r.priority === 'URGENT' ? (
                              <span className="text-[10px] font-bold text-red-700 uppercase">URGENT</span>
                            ) : null}
                          </label>
                          <button
                            type="button"
                            onClick={() => {
                              setRejectTarget(r);
                              setRejectReason('');
                            }}
                            className="text-xs text-red-600 hover:underline cursor-pointer"
                          >
                            Reject
                          </button>
                        </div>
                        <div className="text-[11px] text-slate-500">
                          By: {r.requestedBy} · {r.dt} {r.notes ? `· ${r.notes}` : ''}
                        </div>
                        <div className="space-y-1.5">
                          {r.lines.map((ln, idx) => {
                            const key = `${r.id}::${idx}`;
                            const rawVal =
                              chefQtyOverrides[key] !== undefined
                                ? chefQtyOverrides[key]
                                : String(ln.requestedQty);
                            const changed =
                              Math.abs((Number(rawVal) || 0) - ln.requestedQty) > 1e-6;
                            const m = sortedItems.find((i) => normKey(i.name) === normKey(ln.item));
                            const res = resolveReqLineMeasure(ln, m);
                            return (
                              <div
                                key={idx}
                                className="flex items-center justify-between gap-2 bg-white border border-slate-200 rounded px-2.5 py-1.5 text-xs"
                              >
                                <div className="min-w-0">
                                  <span className="font-medium text-slate-900">{ln.item}</span>
                                  {res.isPack ? (
                                    <span className="ml-1.5 text-[10px] text-teal-700 font-medium num">
                                      ({res.measureText})
                                    </span>
                                  ) : null}
                                  {changed ? (
                                    <span className="ml-1.5 text-[10px] text-amber-700 font-semibold num">
                                      (Dept asked {formatQty(ln.requestedQty)})
                                    </span>
                                  ) : null}
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <input
                                    type="number"
                                    step="any"
                                    min="0"
                                    aria-label={`Adjust qty for ${ln.item} (${r.department})`}
                                    value={rawVal}
                                    onChange={(e) =>
                                      setChefQtyOverrides((prev) => ({
                                        ...prev,
                                        [key]: e.target.value,
                                      }))
                                    }
                                    className="w-20 px-2 py-1 border border-slate-300 rounded text-right num text-xs font-semibold text-slate-900 focus:outline-none focus:border-teal-700"
                                  />
                                  <span className="text-slate-600 w-10 text-[11px]">{ln.uom}</span>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {consolidationPreview.totals.length > 0 ? (
                  <div className="border border-teal-200 bg-teal-50/40 rounded-md p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-xs font-semibold text-teal-900 flex items-center gap-1.5">
                        <Layers className="w-4 h-4 text-teal-700" />
                        Consolidated Single Store Requisition Preview ({consolidationPreview.totals.length} Total Item(s) from {consolidationPreview.selectedReqs.length} Dept Indent(s))
                      </div>
                      <button
                        type="button"
                        disabled={consolidating}
                        onClick={() => void handleConsolidateAndSendToStore()}
                        className={`${btnPrimaryCls} whitespace-nowrap shrink-0`}
                      >
                        <Send className="w-4 h-4" />
                        {consolidating
                          ? 'Consolidating...'
                          : 'Approve & Send Consolidated Total to Store'}
                      </button>
                    </div>
                    <div className="overflow-x-auto bg-white border border-slate-200 rounded">
                      <table className="w-full text-xs text-left">
                        <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                          <tr>
                            <th className="px-3 py-2 font-semibold">Item</th>
                            <th className="px-3 py-2 font-semibold">Department Split</th>
                            <th className="px-3 py-2 font-semibold text-right">Total Store Qty</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {consolidationPreview.totals.map((t, idx) => (
                            <tr key={idx}>
                              <td className="px-3 py-2 font-medium text-slate-900">{t.item}</td>
                              <td className="px-3 py-2 text-slate-600">
                                {t.parts.map((p) => `${p.department}: ${formatQty(p.qty)} ${t.uom}`).join(' + ')}
                              </td>
                              <td className="px-3 py-2 text-right num font-bold text-teal-800">
                                <div>{formatQty(t.totalQty)} {t.uom}</div>
                                {t.isPack ? (
                                  <div className="text-[10px] font-medium text-slate-600">
                                    {t.measureText} · {formatQty(t.totalBase)} {t.baseUom}
                                  </div>
                                ) : null}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : null}
              </div>
            )}

            {/* Main Kitchen -> Department Distribution Queue */}
            {mainKitchenDistQueue.length > 0 ? (
              <div className="border-t border-emerald-100 pt-4 space-y-2.5">
                <div className="text-xs font-semibold text-slate-900 uppercase tracking-wider">
                  Main Kitchen -&gt; Kitchen Departments Handover Queue ({mainKitchenDistQueue.length})
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {mainKitchenDistQueue.map((r) => {
                    const parentConsolidated = r.consolidatedIntoReqNo
                      ? reqByNoMap.get(normKey(r.consolidatedIntoReqNo))
                      : undefined;
                    const storeDelivered =
                      parentConsolidated &&
                      (parentConsolidated.status === 'ISSUED' ||
                        parentConsolidated.status === 'PARTIAL');
                    return (
                      <div
                        key={r.id}
                        className="border border-slate-200 rounded-md p-3 bg-slate-50/70 space-y-2 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <span className="font-semibold text-slate-900">{r.department}</span>{' '}
                            <span className="num text-slate-500">({r.reqNo})</span>
                            {r.consolidatedIntoReqNo ? (
                              <div className="text-[11px] text-teal-800 num mt-0.5">
                                Store Req: <strong>{r.consolidatedIntoReqNo}</strong> · Store Status:{' '}
                                <strong>{parentConsolidated?.status || 'APPROVED'}</strong>
                              </div>
                            ) : null}
                          </div>
                          <button
                            type="button"
                            disabled={updatingId === r.id}
                            onClick={() => void handleMarkDistributedToDept(r)}
                            className={`px-2.5 py-1 rounded text-[11px] font-semibold cursor-pointer whitespace-nowrap shrink-0 ${
                              storeDelivered
                                ? 'bg-emerald-700 text-white hover:bg-emerald-800'
                                : 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-100'
                            }`}
                          >
                            <Check className="w-3 h-3 inline mr-1" />
                            Mark Handed Over to {r.department}
                          </button>
                        </div>
                        <div className="text-slate-700 space-y-0.5">
                          {r.lines.map((ln, idx) => {
                            const m = sortedItems.find((i) => normKey(i.name) === normKey(ln.item));
                            const res = resolveReqLineMeasure(ln, m);
                            return (
                              <div key={idx} className="flex justify-between gap-2">
                                <span>{ln.item}</span>
                                <span className="num font-semibold text-right">
                                  {res.summaryText}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Requisitions Queue */}
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <span className="text-sm font-semibold text-slate-900">
                Stock Requisitions Register ({filteredRequisitions.length})
              </span>
              <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2">
                {!isSingleLockedDept ? (
                  <select
                    className={`${selectCls} w-full sm:w-44`}
                    value={effectiveDeptFilter}
                    onChange={(e) => setDeptFilter(e.target.value)}
                  >
                    <option value="ALL">
                      {isDeptScoped ? 'All Assigned Depts' : 'All Departments'}
                    </option>
                    {sortedDepts.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                ) : null}
                <div className="relative w-full sm:w-60">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3 sm:top-2.5" />
                  <input
                    type="text"
                    className={`${inputCls} pl-9`}
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search REQ no, item, dept..."
                  />
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg w-full sm:w-fit overflow-x-auto">
              {STATUS_FILTERS.map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                    statusFilter === st
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {st} <span className="num text-slate-500">({statusCounts[st]})</span>
                </button>
              ))}
            </div>
          </div>

          {filteredRequisitions.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              No stock requisitions match the selected filters yet. Use the form above to submit a requisition.
            </div>
          ) : (
            <div className="overflow-x-auto max-h-[540px]">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600 sticky top-0">
                  <tr>
                    <th className="px-3.5 py-2.5">Req No / Date</th>
                    <th className="px-3.5 py-2.5">Department / User</th>
                    <th className="px-3.5 py-2.5">Requested Items</th>
                    <th className="px-3.5 py-2.5">Status</th>
                    <th className="px-3.5 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredRequisitions.map((r) => {
                    const isKitchenIndent = isKitchenPerishableIndent(r);
                    const isConsolidatedChild = Boolean(r.consolidatedIntoReqNo);
                    const reqGroup = getDepartmentGroup(r.department);
                    const reqApproverMeta = getDepartmentApproverMeta(r.department);
                    const pendingApproval =
                      !isKitchenIndent &&
                      r.status === 'PENDING' &&
                      hasPendingMandatoryApprovals(r);
                    const canApproveThis =
                      pendingApproval &&
                      canUserApproveDepartmentReq(staffSession, r.department);
                    const canIssue =
                      canFulfillStore &&
                      !isKitchenIndent &&
                      !isConsolidatedChild &&
                      !hasPendingMandatoryApprovals(r) &&
                      (r.status === 'APPROVED' || r.status === 'PARTIAL');
                    const canStoreApproveGeneral =
                      canFulfillStore &&
                      !isKitchenIndent &&
                      !hasPendingMandatoryApprovals(r) &&
                      r.status === 'PENDING';
                    const canReject =
                      (canFulfillStore ||
                        canUserApproveDepartmentReq(staffSession, r.department)) &&
                      r.status === 'PENDING';
                    const canDelete =
                      r.status === 'PENDING' || staffSession.role === 'ADMIN';
                    const approverPerson =
                      reqGroup === 'KITCHEN'
                        ? r.chefApprovedBy || r.deptHeadApprovedBy
                        : r.deptHeadApprovedBy || r.chefApprovedBy;
                    const linkedPoNos = linkedPoMap.get(normKey(r.reqNo)) || [];
                    return (
                      <tr key={r.id} className="hover:bg-slate-50/70 align-top">
                        <td className="px-3.5 py-2.5 whitespace-nowrap">
                          <div className="font-semibold text-slate-900 num flex items-center gap-1.5">
                            <span>{r.reqNo}</span>
                            {r.priority === 'URGENT' ? (
                              <span className="text-[10px] font-bold text-red-700 uppercase">
                                URGENT
                              </span>
                            ) : null}
                          </div>
                          <div className="text-xs text-slate-500 num">
                            {r.dt}
                            {r.neededBy ? ` · Need: ${r.neededBy}` : ''}
                          </div>
                        </td>
                        <td className="px-3.5 py-2.5">
                          <div className="font-medium text-slate-900">{r.department}</div>
                          <div className="text-xs text-slate-500">By: {r.requestedBy}</div>
                          {r.requisitionKind === 'PERISHABLE_MAIN_KITCHEN' ? (
                            <span className="inline-block mt-0.5 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded">
                              {r.sourceReqNos && r.sourceReqNos.length > 0
                                ? `Consolidated Main Kitchen (${r.sourceReqNos.length} Depts)`
                                : 'Main Kitchen Perishables'}
                            </span>
                          ) : isKitchenIndent ? (
                            <span className="inline-block mt-0.5 px-1.5 py-0.5 text-[10px] font-semibold text-teal-800 bg-teal-50 border border-teal-200 rounded">
                              Dept Perishable Indent
                            </span>
                          ) : r.requisitionKind === 'DRY_GROCERY' ? (
                            <span className="inline-block mt-0.5 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded">
                              Non-Perishable
                            </span>
                          ) : null}
                          {r.consolidatedIntoReqNo ? (
                            <div className="text-[11px] font-semibold text-teal-700 num mt-0.5">
                              Consolidated into {r.consolidatedIntoReqNo}
                            </div>
                          ) : null}
                          {r.notes ? (
                            <div className="text-[11px] text-slate-500 mt-0.5 max-w-xs truncate">
                              {r.notes}
                            </div>
                          ) : null}
                        </td>
                        <td className="px-3.5 py-2.5">
                          <div className="space-y-0.5 text-xs">
                            {r.lines.slice(0, 4).map((l, idx) => {
                              const m = sortedItems.find((i) => normKey(i.name) === normKey(l.item));
                              const res = resolveReqLineMeasure(l, m);
                              return (
                                <div key={idx} className="text-slate-700">
                                  <span className="font-medium text-slate-900">{l.item}</span>{' '}
                                  <span className="num text-slate-600">
                                    · {formatQty(l.requestedQty)} {l.uom}
                                    {res.isPack ? (
                                      <span className="text-teal-800 font-medium">
                                        {' '}({res.measureText} · Total: {formatQty(res.totalBase)} {res.baseUom})
                                      </span>
                                    ) : Math.abs(res.totalBase - l.requestedQty) > 1e-6 ? (
                                      <span className="text-slate-500">
                                        {' '}({formatQty(res.totalBase)} {res.baseUom})
                                      </span>
                                    ) : null}
                                    {l.chefOriginalQty !== undefined &&
                                    Math.abs(l.chefOriginalQty - l.requestedQty) > 1e-6
                                      ? ` (Chef adj from ${formatQty(l.chefOriginalQty)})`
                                      : ''}
                                    {(l.issuedQty || 0) > 0
                                      ? ` (Issued: ${formatQty(l.issuedQty || 0)})`
                                      : ''}
                                  </span>
                                  {l.note && r.sourceReqNos && r.sourceReqNos.length > 0 ? (
                                    <div className="text-[10px] text-slate-500">{l.note}</div>
                                  ) : null}
                                </div>
                              );
                            })}
                            {r.lines.length > 4 ? (
                              <div className="text-[11px] text-slate-500">
                                +{r.lines.length - 4} more item(s)
                              </div>
                            ) : null}
                          </div>
                          {r.linkedIssueNos && r.linkedIssueNos.length > 0 ? (
                            <div className="text-[11px] text-teal-700 num mt-1">
                              Slips: {r.linkedIssueNos.join(', ')}
                            </div>
                          ) : null}
                          {linkedPoNos.length > 0 ? (
                            <div className="text-[11px] text-indigo-700 font-semibold num mt-0.5">
                              Store PO: {linkedPoNos.join(', ')}
                            </div>
                          ) : null}
                          {r.storeRemarks ? (
                            <div className="text-[11px] text-red-700 mt-0.5">
                              Note: {r.storeRemarks}
                            </div>
                          ) : null}
                        </td>
                        <td className="px-3.5 py-2.5 whitespace-nowrap">
                          <span
                            className={`inline-block px-2 py-0.5 text-[11px] font-semibold border rounded ${statusBadgeCls(
                              r.status
                            )}`}
                          >
                            {r.status}
                          </span>
                          {r.status === 'PENDING' &&
                          (r.workflowStage === 'CHEF_REVIEW' ||
                            r.workflowStage === 'DEPT_REVIEW' ||
                            hasPendingMandatoryApprovals(r)) ? (
                            <div className="text-[10px] font-semibold text-amber-700 mt-1">
                              {isKitchenIndent
                                ? 'Awaiting Main Kitchen Consolidation'
                                : reqApproverMeta.awaitingLabel}
                            </div>
                          ) : r.workflowStage === 'MAIN_KITCHEN_DIST' ? (
                            <div className="text-[10px] font-semibold text-sky-700 mt-1">
                              Main Kitchen Distribution
                            </div>
                          ) : r.workflowStage === 'COMPLETED' && r.kitchenHandedOverBy ? (
                            <div className="text-[10px] font-semibold text-emerald-700 mt-1">
                              Handed Over ({r.kitchenHandedOverBy})
                            </div>
                          ) : null}
                          {approverPerson && !isKitchenIndent ? (
                            <div className="text-[10px] font-semibold text-emerald-700 mt-0.5">
                              {reqApproverMeta.approvedLabel}: {approverPerson}
                            </div>
                          ) : null}
                          {r.storeReceivedBy ? (
                            <div className="text-[10px] font-semibold text-teal-800 mt-0.5">
                              Store Received: {r.storeReceivedBy}
                            </div>
                          ) : !isKitchenIndent &&
                            !isConsolidatedChild &&
                            !hasPendingMandatoryApprovals(r) &&
                            (r.status === 'APPROVED' || r.status === 'PARTIAL') ? (
                            <div className="text-[10px] font-semibold text-slate-500 mt-0.5">
                              Awaiting Store Receive
                            </div>
                          ) : null}
                        </td>
                        <td className="px-3.5 py-2.5 text-right whitespace-nowrap space-x-2">
                          <button
                            type="button"
                            onClick={() => setPrintReq(r)}
                            className="text-xs font-medium text-slate-700 hover:underline cursor-pointer"
                          >
                            Slip
                          </button>
                          {canApproveThis ? (
                            <button
                              type="button"
                              disabled={updatingId === r.id}
                              onClick={() => void handleChefApproveSingle(r)}
                              className="inline-flex items-center gap-0.5 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 bg-emerald-50 border border-emerald-300 rounded hover:bg-emerald-100 cursor-pointer disabled:opacity-50"
                            >
                              <Check className="w-3 h-3" /> {reqApproverMeta.approveBtnLabel}
                            </button>
                          ) : null}
                          {canStoreApproveGeneral && !canApproveThis ? (
                            <button
                              type="button"
                              disabled={updatingId === r.id}
                              onClick={() => void handleApprove(r)}
                              className="inline-flex items-center gap-0.5 text-xs font-semibold text-emerald-700 hover:underline cursor-pointer disabled:opacity-50"
                            >
                              <Check className="w-3.5 h-3.5" /> Approve
                            </button>
                          ) : null}
                          {canReject ? (
                            <button
                              type="button"
                              disabled={updatingId === r.id}
                              onClick={() => {
                                setRejectTarget(r);
                                setRejectReason('');
                              }}
                              className="inline-flex items-center gap-0.5 text-xs font-semibold text-red-600 hover:underline cursor-pointer disabled:opacity-50"
                            >
                              <XCircle className="w-3.5 h-3.5" /> Reject
                            </button>
                          ) : null}
                          {canIssue ? (
                            <span className="inline-flex flex-wrap items-center justify-end gap-1.5">
                              {!r.storeReceivedBy ? (
                                <button
                                  type="button"
                                  disabled={updatingId === r.id}
                                  onClick={() => void handleStoreReceive(r, false)}
                                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-amber-900 bg-amber-50 border border-amber-300 rounded hover:bg-amber-100 cursor-pointer disabled:opacity-50"
                                >
                                  <Check className="w-3 h-3" /> Receive
                                </button>
                              ) : null}
                              <button
                                type="button"
                                onClick={() => onIssueRequisition(r)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-white bg-teal-700 rounded hover:bg-teal-800 cursor-pointer"
                              >
                                Issue Stock <ArrowRight className="w-3.5 h-3.5" />
                              </button>
                              {onRaisePoFromRequisition ? (
                                <button
                                  type="button"
                                  disabled={updatingId === r.id}
                                  onClick={() => {
                                    if (!r.storeReceivedBy) {
                                      void handleStoreReceive(r, true);
                                    } else {
                                      onRaisePoFromRequisition(r);
                                    }
                                  }}
                                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-indigo-800 bg-indigo-50 border border-indigo-300 rounded hover:bg-indigo-100 cursor-pointer disabled:opacity-50"
                                >
                                  <Send className="w-3 h-3" />{' '}
                                  {r.storeReceivedBy ? 'Raise PO' : 'Receive & PO'}
                                </button>
                              ) : null}
                            </span>
                          ) : canFulfillStore && isKitchenIndent && !r.consolidatedIntoReqNo ? (
                            <span className="inline-block text-[10px] font-semibold text-amber-700">
                              Awaiting Main Kitchen
                            </span>
                          ) : canFulfillStore && hasPendingMandatoryApprovals(r) && r.status === 'PENDING' ? (
                            <span className="inline-block text-[10px] font-semibold text-amber-700">
                              {reqApproverMeta.awaitingLabel}
                            </span>
                          ) : null}
                          {canDelete ? (
                            <button
                              type="button"
                              onClick={() =>
                                setConfirmState({
                                  open: true,
                                  title: 'Delete Stock Requisition',
                                  message: `Delete requisition ${r.reqNo} from ${r.department}?`,
                                  onConfirm: async () => {
                                    setConfirmState((s) => ({ ...s, open: false }));
                                    const isOwner =
                                      normKey(r.requestedBy) === normKey(staffSession.username) ||
                                      normKey(r.requestedBy) === normKey(staffDisplayName);
                                    const needApproval =
                                      staffSession.role !== 'ADMIN' && !isOwner;
                                    if (needApproval) {
                                      const ok = await requireAdminApproval(
                                        'Delete Stock Requisition',
                                        r.reqNo
                                      );
                                      if (!ok) return;
                                    }
                                    await removeSubdoc(wsId, 'stockRequisitions', r.id);
                                    notify('success', `Deleted ${r.reqNo}.`);
                                    await onReload();
                                  },
                                })
                              }
                              className={btnDangerCls}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
