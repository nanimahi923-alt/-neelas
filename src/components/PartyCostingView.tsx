import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChefHat,
  Copy,
  Download,
  PackageMinus,
  Plus,
  Printer,
  Save,
  Trash2,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import type {
  PartyEventDoc,
  PartyExtraItem,
  PartyMenuLine,
  TabKey,
  WorkspaceData,
} from '../types/inventory';
import { UOM_OPTIONS } from '../types/inventory';
import {
  batchWriteSubdocs,
  clampStr,
  removeSubdoc,
  saveSubdoc,
} from '../services/firestoreService';
import {
  computePartyCostBreakdown,
  fifoPreviewCost,
  formatINR,
  formatQty,
  generateId,
  issueBaseQty,
  nextLegacyId,
  nextSequenceNo,
  normKey,
  todayStr,
} from '../utils/fifo';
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

const GUEST_PRESETS = [100, 250, 320, 500, 1000];

export function PartyCostingView({
  data,
  currentUser,
  requireAdminApproval,
  onNavigate,
  notify,
  onReload,
}: {
  data: WorkspaceData;
  currentUser: string;
  requireAdminApproval: (action: string, detail?: string) => Promise<boolean>;
  onNavigate: (tab: TabKey) => void;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
  onReload: () => Promise<void>;
}) {
  const wsId = data.workspace.workspaceId;

  const [editingId, setEditingId] = useState<string | null>(null);
  const [partyNo, setPartyNo] = useState(() =>
    nextSequenceNo(
      'PTY',
      data.partyEvents.map((p) => p.partyNo)
    )
  );
  const [dt, setDt] = useState(todayStr());
  const [partyName, setPartyName] = useState('');
  const [clientName, setClientName] = useState('');
  const [department, setDepartment] = useState('BANQUET KITCHEN');
  const [guestCount, setGuestCount] = useState('320');
  const [sellingRatePerPlate, setSellingRatePerPlate] = useState('0');
  const [wastagePct, setWastagePct] = useState('5');
  const [overheadCost, setOverheadCost] = useState('0');
  const [notes, setNotes] = useState('');
  const [status, setStatus] = useState<'PLANNED' | 'ISSUED'>('PLANNED');
  const [postedIssueNo, setPostedIssueNo] = useState('');

  const [menuLines, setMenuLines] = useState<PartyMenuLine[]>([]);
  const [pickRecipe, setPickRecipe] = useState('');
  const [pickPortions, setPickPortions] = useState('1');

  const [extraItems, setExtraItems] = useState<PartyExtraItem[]>([]);
  const [pickExtraItem, setPickExtraItem] = useState('');
  const [pickExtraQty, setPickExtraQty] = useState('');
  const [pickExtraUom, setPickExtraUom] = useState('KG');
  const [pickExtraRate, setPickExtraRate] = useState('');

  const [saving, setSaving] = useState(false);
  const [issuing, setIssuing] = useState(false);
  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    title: string;
    message: string;
    destructive?: boolean;
    confirmLabel?: string;
    onConfirm: () => void;
  }>({ open: false, title: '', message: '', onConfirm: () => {} });

  const sortedRecipes = useMemo(
    () =>
      [...data.recipes].sort((a, b) => {
        if (a.recipeType !== b.recipeType) return a.recipeType === 'MENU' ? -1 : 1;
        return a.name.localeCompare(b.name);
      }),
    [data.recipes]
  );

  const sortedItems = useMemo(
    () => [...data.items].sort((a, b) => a.name.localeCompare(b.name)),
    [data.items]
  );

  const deptSuggestions = useMemo(() => {
    const names = new Set<string>(['BANQUET KITCHEN', 'PARTY / CATERING', 'MAIN KITCHEN']);
    for (const d of data.departments) {
      if (d.name) names.add(d.name);
    }
    return Array.from(names).sort();
  }, [data.departments]);

  const paxNum = Math.max(0, Number(guestCount || 0));
  const sellingRateNum = Math.max(0, Number(sellingRatePerPlate || 0));
  const bufferPctNum = Math.max(0, Math.min(100, Number(wastagePct || 0)));
  const overheadNum = Math.max(0, Number(overheadCost || 0));

  const costing = useMemo(
    () => computePartyCostBreakdown(menuLines, extraItems, paxNum, dt, data),
    [menuLines, extraItems, paxNum, dt, data]
  );

  const bufferAmount = (costing.totalIngredientCost * bufferPctNum) / 100;
  const totalPartyCost = costing.totalIngredientCost + bufferAmount + overheadNum;
  const costPerPlate = paxNum > 0 ? totalPartyCost / paxNum : 0;
  const projectedRevenue = paxNum * sellingRateNum;
  const grossProfit = projectedRevenue - totalPartyCost;
  const foodCostPct = projectedRevenue > 0 ? (totalPartyCost / projectedRevenue) * 100 : 0;

  const issuableLines = useMemo(() => {
    return costing.ingredients
      .map((ing) => {
        const master = sortedItems.find((i) => normKey(i.name) === normKey(ing.item));
        if (!master) return null;
        const issueQty = Math.min(ing.requiredBaseQty, ing.availableBaseQty);
        if (issueQty <= 1e-6) return null;
        return {
          master,
          item: master.name,
          qty: issueQty,
          uom: master.uom || master.unit || ing.baseUom,
          required: ing.requiredBaseQty,
        };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));
  }, [costing.ingredients, sortedItems]);

  const resetForm = (nextNo?: string) => {
    setEditingId(null);
    setPartyNo(
      nextNo ||
        nextSequenceNo(
          'PTY',
          data.partyEvents.map((p) => p.partyNo)
        )
    );
    setDt(todayStr());
    setPartyName('');
    setClientName('');
    setDepartment('BANQUET KITCHEN');
    setGuestCount('320');
    setSellingRatePerPlate('0');
    setWastagePct('5');
    setOverheadCost('0');
    setNotes('');
    setStatus('PLANNED');
    setPostedIssueNo('');
    setMenuLines([]);
    setExtraItems([]);
  };

  const loadPartyIntoForm = (ev: PartyEventDoc, asDuplicate = false) => {
    setEditingId(asDuplicate ? null : ev.id);
    setPartyNo(
      asDuplicate
        ? nextSequenceNo(
            'PTY',
            data.partyEvents.map((p) => p.partyNo)
          )
        : ev.partyNo
    );
    setDt(asDuplicate ? todayStr() : ev.dt);
    setPartyName(asDuplicate ? `${ev.partyName} (COPY)` : ev.partyName);
    setClientName(ev.clientName || '');
    setDepartment(ev.department || 'BANQUET KITCHEN');
    setGuestCount(String(ev.guestCount || 320));
    setSellingRatePerPlate(String(ev.sellingRatePerPlate ?? 0));
    setWastagePct(String(ev.wastagePct ?? 5));
    setOverheadCost(String(ev.overheadCost ?? 0));
    setNotes(ev.notes || '');
    setStatus(asDuplicate ? 'PLANNED' : ev.status || 'PLANNED');
    setPostedIssueNo(asDuplicate ? '' : ev.postedIssueNo || '');
    setMenuLines(ev.menuLines || []);
    setExtraItems(ev.extraItems || []);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleAddDish = () => {
    if (!pickRecipe) {
      notify('error', 'Select a dish from Recipe Master.');
      return;
    }
    const mult = Number(pickPortions || 0);
    if (!Number.isFinite(mult) || mult <= 0) {
      notify('error', 'Enter valid portions per guest (e.g. 1).');
      return;
    }
    const rec = sortedRecipes.find((r) => normKey(r.name) === normKey(pickRecipe));
    setMenuLines((prev) => {
      const idx = prev.findIndex((p) => normKey(p.recipeName) === normKey(pickRecipe));
      if (idx >= 0) {
        return prev.map((p, i) =>
          i === idx ? { ...p, portionsPerGuest: p.portionsPerGuest + mult } : p
        );
      }
      return [
        ...prev,
        {
          recipeId: rec?.id,
          recipeName: rec?.name || pickRecipe,
          portionsPerGuest: mult,
          sellingPrice: rec?.sellingPrice || 0,
        },
      ];
    });
    setPickRecipe('');
    setPickPortions('1');
  };

  const handleSelectExtraItem = (name: string) => {
    setPickExtraItem(name);
    const it = sortedItems.find((i) => normKey(i.name) === normKey(name));
    if (it) setPickExtraUom(it.uom || it.unit || 'KG');
  };

  const handleAddExtraItem = () => {
    const cleanName = clampStr(pickExtraItem, 180);
    const q = Number(pickExtraQty || 0);
    if (!cleanName || !Number.isFinite(q) || q <= 0) {
      notify('error', 'Select or enter an ingredient name and positive quantity.');
      return;
    }
    const estRate = Number(pickExtraRate || 0);
    setExtraItems((prev) => [
      ...prev,
      {
        item: cleanName,
        qty: q,
        uom: pickExtraUom || 'KG',
        estimatedRate: Number.isFinite(estRate) && estRate > 0 ? estRate : undefined,
      },
    ]);
    setPickExtraItem('');
    setPickExtraQty('');
    setPickExtraRate('');
  };

  const buildPartyPayload = (
    overrideStatus?: 'PLANNED' | 'ISSUED',
    overrideIssueNo?: string
  ): Record<string, unknown> => ({
    partyNo: clampStr(partyNo || 'PTY-0001', 60),
    dt,
    partyName: clampStr(partyName || `${paxNum} PAX PARTY`, 160),
    clientName: clampStr(clientName, 160),
    department: clampStr(department || 'BANQUET KITCHEN', 120),
    guestCount: paxNum,
    sellingRatePerPlate: sellingRateNum,
    wastagePct: bufferPctNum,
    overheadCost: overheadNum,
    menuLines: menuLines.slice(0, 80),
    extraItems: extraItems.slice(0, 100),
    notes: clampStr(notes, 400),
    totalIngredientCost: Number(costing.totalIngredientCost.toFixed(2)),
    totalPartyCost: Number(totalPartyCost.toFixed(2)),
    costPerPlate: Number(costPerPlate.toFixed(2)),
    status: overrideStatus || status,
    postedIssueNo: clampStr(overrideIssueNo ?? postedIssueNo, 60),
    createdBy: clampStr(currentUser, 120),
  });

  const handleSaveParty = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (paxNum <= 0) {
      notify('error', 'Enter guest count (e.g. 320 or 500 members).');
      return;
    }
    if (!partyName.trim()) {
      notify('error', 'Enter a Party / Event Name.');
      return;
    }
    if (menuLines.length === 0 && extraItems.length === 0) {
      notify('error', 'Add at least one menu dish or raw ingredient to cost this party.');
      return;
    }

    setSaving(true);
    try {
      const targetId = editingId || generateId('pty');
      const payload = buildPartyPayload();
      if (!editingId) payload.legacyId = nextLegacyId(data.partyEvents);
      await saveSubdoc(wsId, 'partyEvents', targetId, payload, Boolean(editingId));
      setEditingId(targetId);
      notify(
        'success',
        `Saved ${partyNo} (${paxNum} guests · Cost/Plate ${formatINR(costPerPlate)}).`
      );
      await onReload();
    } finally {
      setSaving(false);
    }
  };

  const executeIssueToKitchen = async () => {
    if (issuableLines.length === 0) {
      notify('error', 'No available in-stock ingredients from Item Master to deduct.');
      return;
    }
    setIssuing(true);
    try {
      const targetDept = clampStr(department || 'BANQUET KITCHEN', 120);
      const issNo =
        postedIssueNo ||
        nextSequenceNo(
          'ISS',
          data.issues.map((i) => i.issueNo)
        );
      let iLeg = nextLegacyId(data.issues);
      const ops: { sub: 'issues' | 'partyEvents'; docId: string; data: Record<string, unknown> }[] =
        [];
      const noteText = clampStr(`PARTY ${partyNo}: ${partyName} (${paxNum} pax)`, 300);

      for (const ln of issuableLines) {
        const baseQty = issueBaseQty(ln.master, ln.qty, ln.uom);
        const fifo = fifoPreviewCost(ln.item, baseQty, dt, data);
        ops.push({
          sub: 'issues',
          docId: generateId('iss'),
          data: {
            legacyId: iLeg++,
            dt,
            issueNo: issNo,
            department: targetDept,
            item: ln.item,
            brand: ln.master.brand || '',
            qty: Number(ln.qty.toFixed(3)),
            unit: ln.master.uom || ln.uom,
            packSize: ln.master.packSize || 'LOOSE',
            packQty: ln.master.packQty || 1,
            uom: ln.master.uom || ln.uom,
            issueUom: ln.uom,
            issueQtyBase: Number(baseQty.toFixed(3)),
            note: noteText,
            priceBreakup: clampStr(fifo.breakup, 500),
            issueCost: Number(fifo.cost.toFixed(2)),
            avgRate: Number(fifo.avgRate.toFixed(4)),
          },
        });
      }

      const targetPartyId = editingId || generateId('pty');
      const partyPayload = buildPartyPayload('ISSUED', issNo);
      if (!editingId) partyPayload.legacyId = nextLegacyId(data.partyEvents);
      ops.push({
        sub: 'partyEvents',
        docId: targetPartyId,
        data: partyPayload,
      });

      await batchWriteSubdocs(wsId, ops);
      setEditingId(targetPartyId);
      setStatus('ISSUED');
      setPostedIssueNo(issNo);
      notify(
        'success',
        `Issued ${issuableLines.length} party ingredients to ${targetDept} (${issNo}).`
      );
      await onReload();
    } finally {
      setIssuing(false);
    }
  };

  const handleRequestIssueToKitchen = () => {
    if (issuableLines.length === 0) {
      notify(
        'error',
        'Available stock is 0 for these ingredients. Enter Purchase GRN first or use this sheet as a Purchase Indent.'
      );
      return;
    }
    const alreadyIssuedWarn =
      status === 'ISSUED' && postedIssueNo
        ? ` Note: Stock was already issued once under ${postedIssueNo}. Confirm only if issuing an additional batch.`
        : '';
    setConfirmState({
      open: true,
      title: 'Issue Party Ingredients to Kitchen',
      confirmLabel: 'Deduct Stock & Post Issue',
      message: `Post ${issuableLines.length} available ingredient(s) for "${partyName || partyNo}" (${paxNum} guests) to "${department}" using live FIFO costing?${alreadyIssuedWarn}`,
      onConfirm: async () => {
        setConfirmState((s) => ({ ...s, open: false }));
        const ok = await requireAdminApproval(
          'Post Party Kitchen Issue',
          `${partyNo} (${paxNum} pax)`
        );
        if (!ok) return;
        await executeIssueToKitchen();
      },
    });
  };

  const handleExportIndentExcel = () => {
    if (costing.ingredients.length === 0) {
      notify('error', 'Add dishes or items before exporting.');
      return;
    }
    const rows = costing.ingredients.map((r) => [
      partyNo,
      partyName || `${paxNum} PAX PARTY`,
      paxNum,
      r.item,
      Number(r.requiredBaseQty.toFixed(3)),
      r.baseUom,
      Number(r.availableBaseQty.toFixed(3)),
      Number(r.shortageBaseQty.toFixed(3)),
      Number(r.unitRate.toFixed(2)),
      Number(r.totalCost.toFixed(2)),
      r.rateSource,
      r.sources.join(', '),
    ]);
    rows.push([
      '',
      'BUFFER / WASTAGE',
      `${bufferPctNum}%`,
      '',
      '',
      '',
      '',
      '',
      '',
      Number(bufferAmount.toFixed(2)),
      '',
      '',
    ]);
    rows.push([
      '',
      'FUEL / OVERHEADS',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      Number(overheadNum.toFixed(2)),
      '',
      '',
    ]);
    rows.push([
      '',
      'TOTAL PARTY COST',
      paxNum,
      'COST PER PLATE',
      Number(costPerPlate.toFixed(2)),
      '',
      '',
      '',
      '',
      Number(totalPartyCost.toFixed(2)),
      '',
      '',
    ]);
    exportRowsToExcel(
      `Party_Costing_${partyNo}_${paxNum}pax.xlsx`,
      [
        'Party No',
        'Event Name',
        'Guests',
        'Ingredient',
        'Required Qty',
        'UOM',
        'In Stock',
        'To Purchase (Shortage)',
        'Rate / Unit (INR)',
        'Total Cost (INR)',
        'Cost Source',
        'Used In',
      ],
      rows
    );
    notify('success', 'Downloaded Party Costing & Kitchen Indent Excel.');
  };

  const sortedSavedEvents = useMemo(
    () =>
      [...data.partyEvents].sort((a, b) => {
        if (a.dt !== b.dt) return a.dt > b.dt ? -1 : 1;
        return (b.partyNo || '').localeCompare(a.partyNo || '');
      }),
    [data.partyEvents]
  );

  return (
    <div className="space-y-6">
      <ConfirmDialog
        open={confirmState.open}
        title={confirmState.title}
        message={confirmState.message}
        destructive={confirmState.destructive}
        confirmLabel={confirmState.confirmLabel || 'Confirm'}
        onConfirm={confirmState.onConfirm}
        onCancel={() => setConfirmState((s) => ({ ...s, open: false }))}
      />

      <div className="no-print">
        <SectionHeader
          title="Party & Event Menu Costing (Kitchen Bulk Indent)"
          subtitle="Plan special party menus for 320, 500, or custom guests — scale Recipe Master ingredients, calculate real FIFO food cost per plate, spot purchase shortages, and issue stock directly to Kitchen."
          actions={
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={handleExportIndentExcel}
                className={btnSecondaryCls}
              >
                <Download className="w-4 h-4" />
                Export Indent (.xlsx)
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className={btnSecondaryCls}
              >
                <Printer className="w-4 h-4" />
                Print Cost Sheet
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSaveParty()}
                className={btnPrimaryCls}
              >
                <Save className="w-4 h-4" />
                {saving ? 'Saving...' : editingId ? 'Update Party Plan' : 'Save Party Plan'}
              </button>
            </div>
          }
        />
      </div>

      {/* Print-only Event Header */}
      <div className="hidden print:block border-b border-slate-300 pb-3 mb-4">
        <div className="text-lg font-bold text-slate-900">
          {data.workspace.restaurantName} — Party Kitchen Cost Sheet &amp; Indent
        </div>
        <div className="text-xs text-slate-600 mt-1">
          Ref: {partyNo} · Date: {dt} · Event: {partyName || 'Bulk Party'} · Client:{' '}
          {clientName || '-'} · Guests: {paxNum} Pax · Kitchen: {department}
        </div>
      </div>

      {/* Live Costing KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs font-medium text-slate-500 uppercase tracking-wider">
            Guest Count (Pax)
          </div>
          <div className="mt-1 text-2xl font-semibold text-slate-900 num">{paxNum}</div>
          <div className="text-xs text-slate-500 mt-0.5">
            {menuLines.length} dish(es) · {costing.ingredients.length} raw items
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs font-medium text-slate-500 uppercase tracking-wider">
            Raw Food Cost (FIFO)
          </div>
          <div className="mt-1 text-2xl font-semibold text-slate-900 num">
            {formatINR(costing.totalIngredientCost)}
          </div>
          <div className="text-xs text-slate-500 mt-0.5">
            +{formatINR(bufferAmount + overheadNum)} buffer &amp; overheads
          </div>
        </div>
        <div className="bg-white border border-teal-200 bg-teal-50/30 rounded-lg p-4">
          <div className="text-xs font-semibold text-teal-800 uppercase tracking-wider">
            Total Party Cost
          </div>
          <div className="mt-1 text-2xl font-bold text-teal-900 num">
            {formatINR(totalPartyCost)}
          </div>
          <div className="text-xs text-teal-700 mt-0.5">
            All ingredients + {bufferPctNum}% buffer + overheads
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs font-medium text-slate-500 uppercase tracking-wider">
            Cost Per Plate
          </div>
          <div className="mt-1 text-2xl font-bold text-slate-900 num">
            {formatINR(costPerPlate)}
          </div>
          <div className="text-xs text-slate-500 mt-0.5">
            {sellingRateNum > 0
              ? `Quote: ${formatINR(sellingRateNum)}/plate`
              : 'Enter plate quote to view margin'}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs font-medium text-slate-500 uppercase tracking-wider">
            Est. Profit / Margin
          </div>
          <div
            className={`mt-1 text-2xl font-semibold num ${
              sellingRateNum <= 0
                ? 'text-slate-400'
                : grossProfit >= 0
                ? 'text-emerald-700'
                : 'text-red-700'
            }`}
          >
            {sellingRateNum > 0 ? formatINR(grossProfit) : '—'}
          </div>
          <div className="text-xs text-slate-500 mt-0.5">
            {sellingRateNum > 0
              ? `Food Cost: ${foodCostPct.toFixed(1)}% · Rev: ${formatINR(projectedRevenue)}`
              : 'Set Selling Rate / Plate'}
          </div>
        </div>
      </div>

      {/* Event Form & Menu Builder */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 no-print">
        {/* Left: Event Details */}
        <div className="xl:col-span-5 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <UtensilsCrossed className="w-4 h-4 text-teal-700" />
              {editingId ? `Editing ${partyNo}` : '1. Party / Event Details'}
            </div>
            {editingId ? (
              <button
                type="button"
                onClick={() => resetForm()}
                className="text-xs font-medium text-teal-700 hover:underline cursor-pointer"
              >
                + New Party
              </button>
            ) : null}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>Party Ref No</label>
              <input
                type="text"
                className={inputCls}
                value={partyNo}
                onChange={(e) => setPartyNo(e.target.value)}
                maxLength={60}
              />
            </div>
            <div>
              <label className={labelCls}>Event Date</label>
              <input
                type="date"
                className={inputCls}
                value={dt}
                onChange={(e) => setDt(e.target.value)}
              />
            </div>
          </div>

          <div>
            <label className={labelCls}>Party / Event Name *</label>
            <input
              type="text"
              className={inputCls}
              value={partyName}
              onChange={(e) => setPartyName(e.target.value)}
              placeholder="e.g. 320 Member Wedding Reception / Corporate Party"
              maxLength={160}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>Host / Client Name</label>
              <input
                type="text"
                className={inputCls}
                value={clientName}
                onChange={(e) => setClientName(e.target.value)}
                placeholder="Optional"
                maxLength={160}
              />
            </div>
            <div>
              <label className={labelCls}>Kitchen / Department</label>
              <select
                className={selectCls}
                value={department}
                onChange={(e) => setDepartment(e.target.value)}
              >
                {deptSuggestions.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className={labelCls}>No. of Members / Guests (Pax) *</label>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="number"
                min={1}
                max={100000}
                className={`${inputCls} w-28 num font-semibold`}
                value={guestCount}
                onChange={(e) => setGuestCount(e.target.value)}
              />
              {GUEST_PRESETS.map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => setGuestCount(String(n))}
                  className={`px-2.5 py-1.5 text-xs font-medium rounded-md border cursor-pointer ${
                    Number(guestCount) === n
                      ? 'bg-teal-700 text-white border-teal-700'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  {n} Pax
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className={labelCls}>Quote / Plate (₹)</label>
              <input
                type="number"
                step="0.01"
                min={0}
                className={`${inputCls} num`}
                value={sellingRatePerPlate}
                onChange={(e) => setSellingRatePerPlate(e.target.value)}
              />
            </div>
            <div>
              <label className={labelCls}>Buffer / Waste %</label>
              <input
                type="number"
                step="0.5"
                min={0}
                max={100}
                className={`${inputCls} num`}
                value={wastagePct}
                onChange={(e) => setWastagePct(e.target.value)}
              />
            </div>
            <div>
              <label className={labelCls}>Fuel / Labour (₹)</label>
              <input
                type="number"
                step="1"
                min={0}
                className={`${inputCls} num`}
                value={overheadCost}
                onChange={(e) => setOverheadCost(e.target.value)}
              />
            </div>
          </div>

          <div>
            <label className={labelCls}>Kitchen Notes / Service Instructions</label>
            <input
              type="text"
              className={inputCls}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Live counter at 7:30 PM, separate Veg & Non-Veg service"
              maxLength={400}
            />
          </div>
        </div>

        {/* Right: Special Menu Builder & Ad-hoc Raw Items */}
        <div className="xl:col-span-7 space-y-6">
          {/* Pick Dishes from Recipe Master */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <ChefHat className="w-4 h-4 text-teal-700" />
                2. Select Special Kitchen Party Menu (Scaled × {paxNum} Pax)
              </div>
              <button
                type="button"
                onClick={() => onNavigate('masters_recipes')}
                className="text-xs font-medium text-teal-700 hover:underline cursor-pointer"
              >
                + Manage Recipe Master
              </button>
            </div>

            {sortedRecipes.length === 0 ? (
              <div className="p-3 rounded-md bg-slate-50 border border-slate-200 text-xs text-slate-600">
                No dishes found in Recipe Master yet. Click <strong>+ Manage Recipe Master</strong>{' '}
                above to create standardized dish recipes, or add raw party ingredients directly in
                Section 3 below.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
                <div className="sm:col-span-6">
                  <label className={labelCls}>Dish / Recipe</label>
                  <select
                    className={selectCls}
                    value={pickRecipe}
                    onChange={(e) => setPickRecipe(e.target.value)}
                  >
                    <option value="">Select dish or sub-recipe...</option>
                    {sortedRecipes.map((r) => (
                      <option key={r.id} value={r.name}>
                        {r.name} ({r.recipeType})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="sm:col-span-3">
                  <label className={labelCls}>Portions / Guest</label>
                  <input
                    type="number"
                    step="0.1"
                    min={0.05}
                    className={`${inputCls} num`}
                    value={pickPortions}
                    onChange={(e) => setPickPortions(e.target.value)}
                    placeholder="1"
                  />
                </div>
                <div className="sm:col-span-3">
                  <button type="button" onClick={handleAddDish} className={`${btnPrimaryCls} w-full`}>
                    <Plus className="w-4 h-4" />
                    Add Dish
                  </button>
                </div>
              </div>
            )}

            {menuLines.length > 0 ? (
              <div className="border border-slate-200 rounded-md overflow-hidden">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <tr>
                      <th className="px-3 py-2">Dish</th>
                      <th className="px-3 py-2 text-right">Per Guest</th>
                      <th className="px-3 py-2 text-right">Total Portions</th>
                      <th className="px-3 py-2 text-right">Cost / Portion</th>
                      <th className="px-3 py-2 text-right">Dish Total Cost</th>
                      <th className="px-3 py-2 text-right">Remove</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {menuLines.map((ln, idx) => {
                      const costRow = costing.dishCosts.find(
                        (d) => normKey(d.recipeName) === normKey(ln.recipeName)
                      );
                      return (
                        <tr key={`${ln.recipeName}_${idx}`}>
                          <td className="px-3 py-2 font-medium text-slate-900">{ln.recipeName}</td>
                          <td className="px-3 py-2 text-right">
                            <input
                              type="number"
                              step="0.1"
                              min={0.05}
                              className="w-16 px-1.5 py-0.5 text-right border border-slate-200 rounded num"
                              value={ln.portionsPerGuest}
                              onChange={(e) => {
                                const val = Math.max(0.05, Number(e.target.value || 0));
                                setMenuLines((prev) =>
                                  prev.map((x, i) =>
                                    i === idx ? { ...x, portionsPerGuest: val } : x
                                  )
                                );
                              }}
                            />
                          </td>
                          <td className="px-3 py-2 text-right num text-slate-700">
                            {formatQty(paxNum * ln.portionsPerGuest)}
                          </td>
                          <td className="px-3 py-2 text-right num text-slate-700">
                            {formatINR(costRow?.costPerPortion || 0)}
                          </td>
                          <td className="px-3 py-2 text-right num font-semibold text-slate-900">
                            {formatINR(costRow?.ingredientCost || 0)}
                          </td>
                          <td className="px-3 py-2 text-right">
                            <button
                              type="button"
                              onClick={() =>
                                setMenuLines((prev) => prev.filter((_, i) => i !== idx))
                              }
                              className="text-red-600 hover:text-red-800 cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5 inline" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : null}
          </div>

          {/* Add Extra / Special Party Raw Materials Directly */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="text-sm font-semibold text-slate-900 border-b border-slate-100 pb-2.5">
              3. Special / Ad-hoc Party Items (Bulk Raw Material, Packaging, Gas)
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
              <div className="sm:col-span-5">
                <label className={labelCls}>Item (Master or Custom)</label>
                <input
                  type="text"
                  list="party-item-list"
                  className={inputCls}
                  value={pickExtraItem}
                  onChange={(e) => handleSelectExtraItem(e.target.value)}
                  placeholder="Select or type item..."
                />
                <datalist id="party-item-list">
                  {sortedItems.map((it) => (
                    <option key={it.id} value={it.name} />
                  ))}
                </datalist>
              </div>
              <div className="sm:col-span-2">
                <label className={labelCls}>Total Qty</label>
                <input
                  type="number"
                  step="any"
                  className={`${inputCls} num`}
                  value={pickExtraQty}
                  onChange={(e) => setPickExtraQty(e.target.value)}
                  placeholder="e.g. 50"
                />
              </div>
              <div className="sm:col-span-2">
                <label className={labelCls}>UOM</label>
                <select
                  className={selectCls}
                  value={pickExtraUom}
                  onChange={(e) => setPickExtraUom(e.target.value)}
                >
                  {UOM_OPTIONS.map((u) => (
                    <option key={u} value={u}>
                      {u}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-3">
                <label className={labelCls}>Override Rate (Optional)</label>
                <div className="flex gap-1.5">
                  <input
                    type="number"
                    step="0.01"
                    className={`${inputCls} num`}
                    value={pickExtraRate}
                    onChange={(e) => setPickExtraRate(e.target.value)}
                    placeholder="Auto"
                  />
                  <button
                    type="button"
                    onClick={handleAddExtraItem}
                    className={`${btnSecondaryCls} shrink-0`}
                  >
                    <Plus className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>

            {extraItems.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {extraItems.map((ex, idx) => (
                  <div
                    key={`${ex.item}_${idx}`}
                    className="inline-flex items-center gap-2 px-2.5 py-1.5 rounded-md border border-slate-200 bg-slate-50 text-xs"
                  >
                    <span className="font-medium text-slate-800">{ex.item}</span>
                    <span className="text-slate-600 num">
                      {formatQty(ex.qty)} {ex.uom}
                      {ex.estimatedRate ? ` @ ${formatINR(ex.estimatedRate)}` : ''}
                    </span>
                    <button
                      type="button"
                      onClick={() => setExtraItems((prev) => prev.filter((_, i) => i !== idx))}
                      className="text-red-600 hover:text-red-800 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {/* Consolidated Ingredient & FIFO Cost Sheet */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Consolidated Kitchen Indent &amp; FIFO Cost Sheet ({costing.ingredients.length} items)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Combines all recipes, sub-recipes, and special items for <strong>{paxNum} guests</strong>
              {costing.shortageCount > 0 ? (
                <span className="text-amber-700 font-medium">
                  {' '}
                  · {costing.shortageCount} item(s) have stock shortage to purchase
                </span>
              ) : null}
              {costing.missingRateCount > 0 ? (
                <span className="text-red-700 font-medium">
                  {' '}
                  · {costing.missingRateCount} item(s) missing purchase rate
                </span>
              ) : null}
            </p>
          </div>
          <div className="flex items-center gap-2 no-print">
            {status === 'ISSUED' && postedIssueNo ? (
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded px-2.5 py-1.5">
                <CheckCircle2 className="w-3.5 h-3.5" />
                Issued ({postedIssueNo})
              </span>
            ) : null}
            <button
              type="button"
              disabled={issuing || issuableLines.length === 0}
              onClick={handleRequestIssueToKitchen}
              className={btnPrimaryCls}
            >
              <PackageMinus className="w-4 h-4" />
              {issuing ? 'Posting Issue...' : `Issue Stock to ${department}`}
            </button>
          </div>
        </div>

        {costing.ingredients.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            Select dishes from your Recipe Master or add bulk items above to calculate exact party
            quantities and per-plate costing.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">Ingredient</th>
                  <th className="px-4 py-2.5 font-semibold">Used In</th>
                  <th className="px-4 py-2.5 font-semibold text-right">Required</th>
                  <th className="px-4 py-2.5 font-semibold text-right">In Stock</th>
                  <th className="px-4 py-2.5 font-semibold text-right">Shortage</th>
                  <th className="px-4 py-2.5 font-semibold text-right">Rate / Unit</th>
                  <th className="px-4 py-2.5 font-semibold">Cost Basis</th>
                  <th className="px-4 py-2.5 font-semibold text-right">Total Cost</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {costing.ingredients.map((r) => (
                  <tr key={r.item} className="hover:bg-slate-50/60">
                    <td className="px-4 py-2.5 font-medium text-slate-900">{r.item}</td>
                    <td className="px-4 py-2.5 text-slate-500 max-w-xs truncate">
                      {r.sources.join(', ')}
                    </td>
                    <td className="px-4 py-2.5 text-right num font-semibold text-slate-900">
                      {formatQty(r.requiredBaseQty)} {r.baseUom}
                    </td>
                    <td className="px-4 py-2.5 text-right num text-slate-600">
                      {formatQty(r.availableBaseQty)} {r.baseUom}
                    </td>
                    <td className="px-4 py-2.5 text-right num">
                      {r.shortageBaseQty > 1e-6 ? (
                        <span className="inline-flex items-center gap-1 font-semibold text-amber-700">
                          <AlertTriangle className="w-3 h-3" />
                          {formatQty(r.shortageBaseQty)} {r.baseUom}
                        </span>
                      ) : (
                        <span className="text-emerald-700 font-medium">OK</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right num text-slate-700">
                      {r.unitRate > 0 ? `${formatINR(r.unitRate)}/${r.baseUom}` : '—'}
                    </td>
                    <td className="px-4 py-2.5 text-slate-500 font-medium">{r.rateSource}</td>
                    <td className="px-4 py-2.5 text-right num font-semibold text-slate-900">
                      {formatINR(r.totalCost)}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="bg-slate-50 border-t border-slate-200 text-xs">
                <tr>
                  <td colSpan={7} className="px-4 py-2 text-right font-medium text-slate-600">
                    Ingredient Subtotal
                  </td>
                  <td className="px-4 py-2 text-right num font-semibold text-slate-900">
                    {formatINR(costing.totalIngredientCost)}
                  </td>
                </tr>
                <tr>
                  <td colSpan={7} className="px-4 py-2 text-right font-medium text-slate-600">
                    Buffer / Wastage ({bufferPctNum}%) + Kitchen Overheads
                  </td>
                  <td className="px-4 py-2 text-right num font-semibold text-slate-900">
                    {formatINR(bufferAmount + overheadNum)}
                  </td>
                </tr>
                <tr className="bg-teal-50/50">
                  <td colSpan={7} className="px-4 py-2.5 text-right font-bold text-teal-900">
                    Total Party Cost ({paxNum} Pax · {formatINR(costPerPlate)} / plate)
                  </td>
                  <td className="px-4 py-2.5 text-right num font-bold text-teal-900">
                    {formatINR(totalPartyCost)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>

      {/* Saved Party Costing History */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden no-print">
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
          <span className="text-sm font-semibold text-slate-900">
            Saved Party &amp; Banquet Plans ({sortedSavedEvents.length})
          </span>
        </div>
        {sortedSavedEvents.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500">
            No saved party plans yet. Click <strong>Save Party Plan</strong> above to keep a record
            of any 320-member or 500-member party costing.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">Party No</th>
                  <th className="px-4 py-2.5 font-semibold">Date</th>
                  <th className="px-4 py-2.5 font-semibold">Event Name</th>
                  <th className="px-4 py-2.5 font-semibold text-right">Guests</th>
                  <th className="px-4 py-2.5 font-semibold text-right">Cost / Plate</th>
                  <th className="px-4 py-2.5 font-semibold text-right">Total Cost</th>
                  <th className="px-4 py-2.5 font-semibold">Status</th>
                  <th className="px-4 py-2.5 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {sortedSavedEvents.map((ev) => (
                  <tr key={ev.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5 font-semibold text-slate-900">{ev.partyNo}</td>
                    <td className="px-4 py-2.5 num text-slate-600">{ev.dt}</td>
                    <td className="px-4 py-2.5 text-slate-900 font-medium">
                      {ev.partyName}
                      {ev.clientName ? (
                        <span className="text-slate-500 font-normal"> · {ev.clientName}</span>
                      ) : null}
                    </td>
                    <td className="px-4 py-2.5 text-right num font-semibold">{ev.guestCount}</td>
                    <td className="px-4 py-2.5 text-right num text-slate-700">
                      {formatINR(ev.costPerPlate)}
                    </td>
                    <td className="px-4 py-2.5 text-right num font-semibold text-slate-900">
                      {formatINR(ev.totalPartyCost)}
                    </td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`font-semibold ${
                          ev.status === 'ISSUED' ? 'text-emerald-700' : 'text-teal-700'
                        }`}
                      >
                        {ev.status}
                        {ev.postedIssueNo ? ` (${ev.postedIssueNo})` : ''}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-right space-x-2">
                      <button
                        type="button"
                        onClick={() => loadPartyIntoForm(ev, false)}
                        className="text-teal-700 hover:underline font-medium cursor-pointer"
                      >
                        Open
                      </button>
                      <button
                        type="button"
                        onClick={() => loadPartyIntoForm(ev, true)}
                        className="text-slate-600 hover:text-slate-900 inline-flex items-center gap-0.5 cursor-pointer"
                        title="Duplicate menu for another guest count (e.g. 500 Pax)"
                      >
                        <Copy className="w-3 h-3" />
                        Copy
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setConfirmState({
                            open: true,
                            title: 'Delete Party Plan',
                            destructive: true,
                            confirmLabel: 'Delete',
                            message: `Delete saved party plan ${ev.partyNo} (${ev.partyName})? Stock already issued will remain in Stock Out history.`,
                            onConfirm: async () => {
                              setConfirmState((s) => ({ ...s, open: false }));
                              const ok = await requireAdminApproval(
                                'Delete Party Plan',
                                ev.partyNo
                              );
                              if (!ok) return;
                              await removeSubdoc(wsId, 'partyEvents', ev.id);
                              if (editingId === ev.id) resetForm();
                              notify('success', `Deleted ${ev.partyNo}.`);
                              await onReload();
                            },
                          })
                        }
                        className={btnDangerCls}
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
