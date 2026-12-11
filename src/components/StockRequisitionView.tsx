import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  Check,
  ClipboardList,
  Plus,
  Printer,
  Search,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import {
  ROLE_LABELS,
  resolveStaffDepartments,
  type StaffSession,
  type StockRequisitionDoc,
  type StockRequisitionLine,
  type StockRequisitionStatus,
  UOM_OPTIONS,
  type WorkspaceData,
} from '../types/inventory';
import { clampStr, removeSubdoc, saveSubdoc } from '../services/firestoreService';
import {
  computeAllStockSummaries,
  computeItemStockSummary,
  formatQty,
  generateId,
  nextLegacyId,
  nextSequenceNo,
  normKey,
  nowDateTimeStr,
  todayStr,
} from '../utils/fifo';
import {
  canGiveDeptHeadApproval,
  canGiveSousChefApproval,
  classifyItemNature,
  hasPendingMandatoryApprovals,
  isDepartmentHeadRole,
  isMainKitchenDepartment,
  itemNatureLabel,
  needsDeptHeadApproval,
  needsSousChefApproval,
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
}: {
  data: WorkspaceData;
  staffSession: StaffSession;
  canViewStoreStock?: boolean;
  requireAdminApproval: (action: string, detail?: string) => Promise<boolean>;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
  onReload: () => Promise<void>;
  onIssueRequisition: (req: StockRequisitionDoc) => void;
}) {
  const wsId = data.workspace.workspaceId;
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
  const isSingleLockedDept =
    isDeptScoped && assignedDepts.length === 1 && staffSession.role !== 'SOUS_CHEF';
  const canFulfillStore =
    staffSession.role === 'ADMIN' ||
    staffSession.role === 'STORE' ||
    (staffSession.role === 'MANAGER' && !isDeptScoped);
  const isDeptHead = isDepartmentHeadRole(staffSession.role);

  const sortedDepts = useMemo(() => {
    const map = new Map<string, string>();
    for (const d of data.departments) {
      if (d.name) map.set(normKey(d.name), d.name);
    }
    for (const ad of assignedDepts) {
      if (!map.has(normKey(ad))) map.set(normKey(ad), ad);
    }
    const allowMainKitchenFallback =
      !isDeptScoped || staffSession.role === 'SOUS_CHEF';
    if (allowMainKitchenFallback) {
      const hasMain = Array.from(map.values()).some((n) => isMainKitchenDepartment(n));
      if (!hasMain) map.set('MAIN KITCHEN', 'MAIN KITCHEN');
    }
    const all = Array.from(map.values()).sort((a, b) => a.localeCompare(b));
    if (isDeptScoped) {
      return all.filter(
        (name) =>
          assignedDeptKeys.has(normKey(name)) ||
          (staffSession.role === 'SOUS_CHEF' && isMainKitchenDepartment(name))
      );
    }
    return all;
  }, [data.departments, assignedDepts, isDeptScoped, assignedDeptKeys, staffSession.role]);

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
  const [lineNote, setLineNote] = useState('');
  const [cart, setCart] = useState<StockRequisitionLine[]>([]);
  const [saving, setSaving] = useState(false);

  // ==================== REGISTER & MODALS ====================
  const [statusFilter, setStatusFilter] = useState<'ALL' | StockRequisitionStatus>('ALL');
  const [deptFilter, setDeptFilter] = useState('ALL');
  const [search, setSearch] = useState('');
  const [printReq, setPrintReq] = useState<StockRequisitionDoc | null>(null);
  const [rejectTarget, setRejectTarget] = useState<StockRequisitionDoc | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [updatingId, setUpdatingId] = useState<string | null>(null);

  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    title: string;
    message: string;
    onConfirm: () => void;
  }>({ open: false, title: '', message: '', onConfirm: () => {} });

  const effectiveDepartment = isSingleLockedDept
    ? assignedDepts[0]
    : isDeptScoped
    ? assignedDeptKeys.has(normKey(department)) ||
      (staffSession.role === 'SOUS_CHEF' && isMainKitchenDepartment(department))
      ? department
      : sortedDepts[0] || ''
    : department;
  const effectiveDeptFilter = isSingleLockedDept
    ? assignedDepts[0]
    : isDeptScoped &&
      deptFilter !== 'ALL' &&
      !assignedDeptKeys.has(normKey(deptFilter)) &&
      !(staffSession.role === 'SOUS_CHEF' && isMainKitchenDepartment(deptFilter))
    ? 'ALL'
    : deptFilter;

  const isCurrentMainKitchen = isMainKitchenDepartment(effectiveDepartment);

  const filteredSelectItems = useMemo(() => {
    const q = itemSearch.trim().toLowerCase();
    return sortedItems.filter((i) => {
      if (itemNatureFilter !== 'ALL' && classifyItemNature(i) !== itemNatureFilter) {
        return false;
      }
      if (!q) return true;
      return (
        i.name.toLowerCase().includes(q) ||
        (i.category || '').toLowerCase().includes(q) ||
        (i.hsnCode || '').toLowerCase().includes(q)
      );
    });
  }, [sortedItems, itemSearch, itemNatureFilter]);

  const selectedMaster = useMemo(
    () => sortedItems.find((i) => normKey(i.name) === normKey(item)) || null,
    [sortedItems, item]
  );

  const selectedNature = useMemo(
    () => (selectedMaster ? classifyItemNature(selectedMaster) : null),
    [selectedMaster]
  );

  const selectedStock = useMemo(
    () => (item ? computeItemStockSummary(item, data) : null),
    [item, data]
  );

  const cartHasInvalidPerishables = useMemo(() => {
    if (isCurrentMainKitchen) return false;
    return cart.some((ln) => {
      const m = sortedItems.find((i) => normKey(i.name) === normKey(ln.item));
      return classifyItemNature(m, ln.category) === 'PERISHABLE';
    });
  }, [cart, isCurrentMainKitchen, sortedItems]);

  const handleSelectItem = (name: string) => {
    setItem(name);
    const it = sortedItems.find((i) => normKey(i.name) === normKey(name));
    if (it) setUom(it.uom || 'NOS');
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
    const nature = classifyItemNature(itMaster);
    if (nature === 'PERISHABLE' && !isMainKitchenDepartment(effectiveDepartment)) {
      notify(
        'error',
        `${item} is a Perishable item. Perishable items can only be requisitioned from MAIN KITCHEN.`
      );
      return;
    }
    setCart((prev) => {
      const existingIdx = prev.findIndex(
        (ln) => normKey(ln.item) === normKey(item) && normKey(ln.uom) === normKey(uom)
      );
      if (existingIdx >= 0) {
        return prev.map((ln, idx) =>
          idx === existingIdx
            ? {
                ...ln,
                requestedQty: Number((ln.requestedQty + q).toFixed(3)),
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
          uom: clampStr(uom || itMaster?.uom || 'NOS', 40),
          requestedQty: q,
          issuedQty: 0,
          note: clampStr(lineNote, 200),
        },
      ];
    });
    setItem('');
    setQty('');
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
    const badPerishables = cart.filter((ln) => {
      const m = sortedItems.find((i) => normKey(i.name) === normKey(ln.item));
      return classifyItemNature(m, ln.category) === 'PERISHABLE';
    });
    if (badPerishables.length > 0 && !isMainK) {
      notify(
        'error',
        `Perishable items (${badPerishables.map((x) => x.item).join(', ')}) can only be requisitioned from MAIN KITCHEN.`
      );
      return;
    }

    const hasPerishable = badPerishables.length > 0;
    const hasDry = cart.some((ln) => {
      const m = sortedItems.find((i) => normKey(i.name) === normKey(ln.item));
      return classifyItemNature(m, ln.category) === 'DRY_GROCERY';
    });
    const reqKind =
      hasPerishable && isMainK
        ? 'PERISHABLE_MAIN_KITCHEN'
        : hasDry
        ? 'DRY_GROCERY'
        : 'GENERAL';

    const submittedByHead = isDepartmentHeadRole(staffSession.role);
    const needsDualApproval = !submittedByHead && reqKind === 'DRY_GROCERY';
    const initialStatus: StockRequisitionStatus = submittedByHead ? 'APPROVED' : 'PENDING';
    const nowStamp = nowDateTimeStr();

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
        requestedBy: clampStr(staffSession.username || 'STAFF', 120),
        priority,
        status: initialStatus,
        notes: clampStr(notes, 400),
        storeRemarks: '',
        linkedIssueNos: [],
        requisitionKind: reqKind,
        requiresChefHeadApproval: needsDualApproval,
        lines: cart.slice(0, 120),
      };
      if (submittedByHead) {
        payload.autoApprovedReason = clampStr(
          `Submitted by ${ROLE_LABELS[staffSession.role] || staffSession.role} (No approval required)`,
          160
        );
        payload.deptHeadApprovedBy = clampStr(staffSession.username || 'HEAD', 120);
        payload.deptHeadApprovedAt = nowStamp;
      }
      await saveSubdoc(wsId, 'stockRequisitions', generateId('req'), payload);
      notify(
        'success',
        submittedByHead
          ? `Requisition ${reqNo} submitted & Auto-Approved (Department Head).`
          : needsDualApproval
          ? `Requisition ${reqNo} submitted — awaiting Sous Chef & Department Head approval.`
          : `Requisition ${reqNo} submitted for ${effectiveDepartment}.`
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

  const handleSousChefApprove = async (req: StockRequisitionDoc) => {
    setUpdatingId(req.id);
    try {
      const bothDone = Boolean(req.deptHeadApprovedBy);
      const patch: Record<string, unknown> = {
        sousChefApprovedBy: clampStr(staffSession.username || 'SOUS_CHEF', 120),
        sousChefApprovedAt: nowDateTimeStr(),
      };
      if (bothDone) patch.status = 'APPROVED';
      await saveSubdoc(wsId, 'stockRequisitions', req.id, patch, true);
      notify(
        'success',
        bothDone
          ? `${req.reqNo} approved by Sous Chef & ready for Store / PO.`
          : `${req.reqNo} approved by Sous Chef. Waiting for Department Head approval.`
      );
      await onReload();
    } finally {
      setUpdatingId(null);
    }
  };

  const handleDeptHeadApprove = async (req: StockRequisitionDoc) => {
    setUpdatingId(req.id);
    try {
      const bothDone = Boolean(req.sousChefApprovedBy);
      const patch: Record<string, unknown> = {
        deptHeadApprovedBy: clampStr(staffSession.username || 'DEPT_HEAD', 120),
        deptHeadApprovedAt: nowDateTimeStr(),
      };
      if (bothDone) patch.status = 'APPROVED';
      await saveSubdoc(wsId, 'stockRequisitions', req.id, patch, true);
      notify(
        'success',
        bothDone
          ? `${req.reqNo} approved by Department Head & ready for Store / PO.`
          : `${req.reqNo} approved by Department Head. Waiting for Sous Chef approval.`
      );
      await onReload();
    } finally {
      setUpdatingId(null);
    }
  };

  const handleApprove = async (req: StockRequisitionDoc) => {
    if (hasPendingMandatoryApprovals(req)) {
      notify(
        'error',
        `${req.reqNo} requires both Sous Chef and Department Head approval first.`
      );
      return;
    }
    setUpdatingId(req.id);
    try {
      await saveSubdoc(
        wsId,
        'stockRequisitions',
        req.id,
        { status: 'APPROVED' },
        true
      );
      notify('success', `${req.reqNo} marked Approved for store issue.`);
      await onReload();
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
          storeRemarks: clampStr(rejectReason.trim() || 'Rejected by Store', 400),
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
        isDeptScoped &&
        !assignedDeptKeys.has(normKey(r.department)) &&
        !(staffSession.role === 'SOUS_CHEF' && isMainKitchenDepartment(r.department))
      ) {
        return false;
      }
      if (effectiveDeptFilter !== 'ALL' && normKey(r.department) !== normKey(effectiveDeptFilter)) {
        return false;
      }
      return true;
    });
  }, [data.stockRequisitions, effectiveDeptFilter, isDeptScoped, assignedDeptKeys, staffSession.role]);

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
                <p className="text-xs text-slate-700 mt-1">
                  Sous Chef Approval:{' '}
                  <strong>{printReq.sousChefApprovedBy || 'Pending'}</strong> · Dept Head Approval:{' '}
                  <strong>{printReq.deptHeadApprovedBy || 'Pending'}</strong>
                </p>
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
                <th className="border border-slate-300 px-3 py-2 text-right">Issued Qty</th>
                <th className="border border-slate-300 px-3 py-2">UOM</th>
                <th className="border border-slate-300 px-3 py-2">Note</th>
              </tr>
            </thead>
            <tbody>
              {printReq.lines.map((l, idx) => (
                <tr key={idx}>
                  <td className="border border-slate-300 px-3 py-1.5 num">{idx + 1}</td>
                  <td className="border border-slate-300 px-3 py-1.5 font-medium">{l.item}</td>
                  <td className="border border-slate-300 px-3 py-1.5 text-xs text-slate-600">
                    {l.category || '-'}
                  </td>
                  <td className="border border-slate-300 px-3 py-1.5 text-right num">
                    {formatQty(l.requestedQty)}
                  </td>
                  <td className="border border-slate-300 px-3 py-1.5 text-right num">
                    {formatQty(l.issuedQty || 0)}
                  </td>
                  <td className="border border-slate-300 px-3 py-1.5">{l.uom}</td>
                  <td className="border border-slate-300 px-3 py-1.5 text-xs">{l.note || ''}</td>
                </tr>
              ))}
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
              Requested By: <strong className="text-slate-700">{staffSession.username}</strong>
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
                  <strong className="text-emerald-800">Main Kitchen Mode:</strong> You can requisition{' '}
                  <strong>Perishable items</strong> (Vegetables, Meat, Seafood, Dairy, Herbs) and Dry Grocery.
                </span>
              ) : effectiveDepartment ? (
                <span>
                  <strong className="text-amber-800">Department Kitchen Mode ({effectiveDepartment}):</strong>{' '}
                  Dry Grocery &amp; General items only (Perishable items must come from <strong>MAIN KITCHEN</strong>).{' '}
                  {isDeptHead ? (
                    <strong className="text-emerald-700">Dept Head login — requisitions are auto-approved.</strong>
                  ) : (
                    <span>Requires <strong>Sous Chef &amp; Department Head approval</strong>.</span>
                  )}
                </span>
              ) : (
                <span>
                  <strong>Rule:</strong> Perishable items require <strong>MAIN KITCHEN</strong>; Dry Grocery from individual departments requires <strong>Sous Chef &amp; Department Head approval</strong> (unless submitted by a Department Head).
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
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-2.5 items-end">
              <div>
                <label className={labelCls}>Filter Items</label>
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
                  <input
                    type="text"
                    className={`${inputCls} pl-8`}
                    value={itemSearch}
                    onChange={(e) => setItemSearch(e.target.value)}
                    placeholder="Type item name..."
                  />
                </div>
              </div>
              <div className="lg:col-span-2">
                <label className={labelCls}>Item *</label>
                <select
                  className={selectCls}
                  value={item}
                  onChange={(e) => handleSelectItem(e.target.value)}
                >
                  <option value="">Select Item ({filteredSelectItems.length})</option>
                  {filteredSelectItems.map((it) => {
                    const sum = canViewStoreStock ? stockMap.get(normKey(it.name)) : undefined;
                    const avail = sum ? sum.closing : 0;
                    const natTag = itemNatureLabel(classifyItemNature(it));
                    return (
                      <option key={it.id} value={it.name}>
                        {canViewStoreStock
                          ? `${it.name} [${natTag}] · Store: ${formatQty(avail)} ${it.uom}`
                          : `${it.name} [${natTag}] (${it.uom})`}
                      </option>
                    );
                  })}
                </select>
              </div>
              <div>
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
              <div>
                <label className={labelCls}>UOM</label>
                <select
                  className={selectCls}
                  value={uom}
                  onChange={(e) => setUom(e.target.value)}
                >
                  {UOM_OPTIONS.map((u) => (
                    <option key={u} value={u}>
                      {u}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Line Note</label>
                <input
                  type="text"
                  className={inputCls}
                  value={lineNote}
                  onChange={(e) => setLineNote(e.target.value)}
                  placeholder="Optional"
                  maxLength={200}
                />
              </div>
              <button type="button" onClick={handleAddLine} className={btnPrimaryCls}>
                <Plus className="w-4 h-4" /> Add Item
              </button>
            </div>

            {selectedMaster && (canViewStoreStock ? selectedStock : true) ? (
              <div
                className={`text-xs border rounded-md px-3 py-2 flex flex-wrap items-center gap-4 ${
                  selectedNature === 'PERISHABLE' && effectiveDepartment && !isCurrentMainKitchen
                    ? 'bg-red-50 border-red-300 text-red-900'
                    : 'bg-slate-50 border-slate-200 text-slate-700'
                }`}
              >
                <span>
                  Category: <strong className="text-slate-900">{selectedMaster.category}</strong>
                </span>
                <span>
                  Type:{' '}
                  <strong
                    className={
                      selectedNature === 'PERISHABLE'
                        ? 'text-emerald-800'
                        : selectedNature === 'GENERAL'
                        ? 'text-slate-800'
                        : 'text-amber-800'
                    }
                  >
                    {selectedNature ? itemNatureLabel(selectedNature) : 'Dry Grocery'}
                  </strong>
                </span>
                <span>
                  Base UOM: <strong className="text-slate-900">{selectedMaster.uom}</strong>
                </span>
                {canViewStoreStock && selectedStock ? (
                  <>
                    <span>
                      Store Available:{' '}
                      <strong
                        className={`num ${
                          selectedStock.closing <= 0 ? 'text-red-700' : 'text-teal-800'
                        }`}
                      >
                        {formatQty(selectedStock.closing)} {selectedMaster.uom}
                      </strong>
                    </span>
                    {staffSession.role === 'ADMIN' || staffSession.role === 'STORE' ? (
                      <span className="text-slate-500 num">
                        Opening {formatQty(selectedStock.opening)} · Purchase +{formatQty(selectedStock.purchased)} · Issued -{formatQty(selectedStock.issued)}
                      </span>
                    ) : null}
                  </>
                ) : null}
                {selectedNature === 'PERISHABLE' && effectiveDepartment && !isCurrentMainKitchen ? (
                  <span className="font-semibold text-red-700">
                    Perishable items can only be requisitioned from MAIN KITCHEN.
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>

          {cart.length > 0 ? (
            <div className="border border-slate-200 rounded-md overflow-hidden">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                  <tr>
                    <th className="px-3 py-2">Item</th>
                    <th className="px-3 py-2">Category</th>
                    <th className="px-3 py-2 text-right">Requested Qty</th>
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
                    return (
                      <tr key={idx}>
                        <td className="px-3 py-2 font-medium text-slate-900">{l.item}</td>
                        <td className="px-3 py-2 text-xs text-slate-600">{l.category || '-'}</td>
                        <td className="px-3 py-2 text-right num font-semibold">
                          {formatQty(l.requestedQty)} {l.uom}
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
                  {cartHasInvalidPerishables ? (
                    <span className="ml-2 text-red-700 font-semibold">
                      · Perishable items require MAIN KITCHEN department!
                    </span>
                  ) : isDeptHead ? (
                    <span className="ml-2 text-emerald-700 font-semibold">
                      · Auto-Approved on submit (Department Head)
                    </span>
                  ) : !isCurrentMainKitchen &&
                    cart.some((ln) => {
                      const m = sortedItems.find((i) => normKey(i.name) === normKey(ln.item));
                      return classifyItemNature(m, ln.category) === 'DRY_GROCERY';
                    }) ? (
                    <span className="ml-2 text-amber-800 font-semibold">
                      · Requires Sous Chef &amp; Dept Head approval
                    </span>
                  ) : null}
                </div>
                <button
                  type="button"
                  disabled={saving || cartHasInvalidPerishables}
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
                    const pendingSous = needsSousChefApproval(r);
                    const pendingHead = needsDeptHeadApproval(r);
                    const blockedByMandatory = hasPendingMandatoryApprovals(r);
                    const canSousApprove =
                      pendingSous &&
                      canGiveSousChefApproval(staffSession.role) &&
                      r.status !== 'REJECTED' &&
                      r.status !== 'ISSUED';
                    const canHeadApprove =
                      pendingHead &&
                      canGiveDeptHeadApproval(staffSession.role) &&
                      r.status !== 'REJECTED' &&
                      r.status !== 'ISSUED';
                    const canIssue =
                      canFulfillStore &&
                      !blockedByMandatory &&
                      (r.status === 'PENDING' ||
                        r.status === 'APPROVED' ||
                        r.status === 'PARTIAL');
                    const canStoreApprove =
                      canFulfillStore &&
                      r.status === 'PENDING' &&
                      !r.requiresChefHeadApproval;
                    const canReject =
                      (canFulfillStore ||
                        canGiveSousChefApproval(staffSession.role) ||
                        canGiveDeptHeadApproval(staffSession.role)) &&
                      r.status === 'PENDING';
                    const canDelete =
                      r.status === 'PENDING' || staffSession.role === 'ADMIN';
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
                              Main Kitchen Perishables
                            </span>
                          ) : r.requisitionKind === 'DRY_GROCERY' ? (
                            <span className="inline-block mt-0.5 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded">
                              Dry Grocery Indent
                            </span>
                          ) : null}
                          {r.notes ? (
                            <div className="text-[11px] text-slate-500 mt-0.5 max-w-xs truncate">
                              {r.notes}
                            </div>
                          ) : null}
                        </td>
                        <td className="px-3.5 py-2.5">
                          <div className="space-y-0.5 text-xs">
                            {r.lines.slice(0, 4).map((l, idx) => (
                              <div key={idx} className="text-slate-700">
                                <span className="font-medium text-slate-900">{l.item}</span>{' '}
                                <span className="num text-slate-600">
                                  · {formatQty(l.requestedQty)} {l.uom}
                                  {(l.issuedQty || 0) > 0
                                    ? ` (Issued: ${formatQty(l.issuedQty || 0)})`
                                    : ''}
                                </span>
                              </div>
                            ))}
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
                          {r.autoApprovedReason ? (
                            <div className="text-[10px] font-semibold text-emerald-700 mt-1">
                              Auto-Approved (Dept Head)
                            </div>
                          ) : r.requiresChefHeadApproval ? (
                            <div className="mt-1 space-y-0.5 text-[10px]">
                              <div className={r.sousChefApprovedBy ? 'text-emerald-700 font-semibold' : 'text-amber-700 font-semibold'}>
                                Sous Chef: {r.sousChefApprovedBy ? `✓ ${r.sousChefApprovedBy}` : 'Pending'}
                              </div>
                              <div className={r.deptHeadApprovedBy ? 'text-emerald-700 font-semibold' : 'text-amber-700 font-semibold'}>
                                Dept Head: {r.deptHeadApprovedBy ? `✓ ${r.deptHeadApprovedBy}` : 'Pending'}
                              </div>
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
                          {canSousApprove ? (
                            <button
                              type="button"
                              disabled={updatingId === r.id}
                              onClick={() => void handleSousChefApprove(r)}
                              className="inline-flex items-center gap-0.5 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 bg-emerald-50 border border-emerald-300 rounded hover:bg-emerald-100 cursor-pointer disabled:opacity-50"
                            >
                              <Check className="w-3 h-3" /> Sous Chef Approve
                            </button>
                          ) : null}
                          {canHeadApprove ? (
                            <button
                              type="button"
                              disabled={updatingId === r.id}
                              onClick={() => void handleDeptHeadApprove(r)}
                              className="inline-flex items-center gap-0.5 px-2 py-0.5 text-[11px] font-semibold text-teal-800 bg-teal-50 border border-teal-300 rounded hover:bg-teal-100 cursor-pointer disabled:opacity-50"
                            >
                              <Check className="w-3 h-3" /> Dept Head Approve
                            </button>
                          ) : null}
                          {canStoreApprove ? (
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
                            <button
                              type="button"
                              onClick={() => onIssueRequisition(r)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-white bg-teal-700 rounded hover:bg-teal-800 cursor-pointer"
                            >
                              Issue Stock <ArrowRight className="w-3.5 h-3.5" />
                            </button>
                          ) : canFulfillStore && blockedByMandatory && r.status === 'PENDING' ? (
                            <span className="inline-block text-[10px] font-semibold text-amber-700">
                              Awaiting Approvals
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
                                    const needApproval =
                                      staffSession.role !== 'ADMIN' &&
                                      normKey(r.requestedBy) !== normKey(staffSession.username);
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
