import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  MessageCircle,
  Send,
  Store,
  X,
} from 'lucide-react';
import type { PurchaseOrderDoc, PurchaseOrderLine, WorkspaceData } from '../types/inventory';
import { batchWriteSubdocs, clampStr, saveSubdoc } from '../services/firestoreService';
import {
  formatINR,
  formatQty,
  generateId,
  nextLegacyId,
  nextSequenceNo,
  normKey,
  nowDateTimeStr,
  todayStr,
} from '../utils/fifo';
import { buildWhatsappHref, normalizeWhatsappNumber } from '../utils/nonMovingAlerts';
import { btnPrimaryCls, btnSecondaryCls, inputCls, labelCls, selectCls } from './UiPrimitives';

export interface RequisitionPoCandidate {
  key: string;
  item: string;
  category: string;
  subCategory: string;
  uom: string;
  packSize: string;
  packQty: number;
  packCapacityUom: string;
  totalRequired: number;
  shortageQty: number;
  defaultOrderQty: number;
  storeStock: number;
  deptSplitText: string;
  sourceReqNos: string[];
  isFreshVendorItem: boolean;
}

interface DraftRowState {
  selected: boolean;
  vendor: string;
  orderQty: string;
  rate: string;
}

export function ReqVendorPoModal({
  open,
  data,
  candidates,
  onClose,
  onCreated,
  notify,
}: {
  open: boolean;
  data: WorkspaceData;
  candidates: RequisitionPoCandidate[];
  onClose: () => void;
  onCreated: () => Promise<void>;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
}) {
  const wsId = data.workspace.workspaceId;
  const [rows, setRows] = useState<Record<string, DraftRowState>>({});
  const [bulkVendor, setBulkVendor] = useState('');
  const [poDt, setPoDt] = useState(todayStr());
  const [expectedDt, setExpectedDt] = useState('');
  const [notes, setNotes] = useState('');
  const [vendorPhoneOverride, setVendorPhoneOverride] = useState<Record<string, string>>({});
  const [creating, setCreating] = useState(false);
  const [createdPos, setCreatedPos] = useState<PurchaseOrderDoc[]>([]);
  const [copiedPoId, setCopiedPoId] = useState<string | null>(null);

  const sortedVendors = useMemo(
    () => [...data.suppliers].sort((a, b) => a.name.localeCompare(b.name)),
    [data.suppliers]
  );

  const vendorByKey = useMemo(() => {
    const map = new Map<string, (typeof data.suppliers)[number]>();
    for (const s of data.suppliers) {
      map.set(normKey(s.name), s);
    }
    return map;
  }, [data.suppliers]);

  const suggestVendorForItem = (itemName: string): string => {
    const k = normKey(itemName);
    const activeContract = data.vendorContracts
      .filter((vc) => vc.active !== false && normKey(vc.item) === k && vc.vendor)
      .sort((a, b) => String(b.validFrom || '').localeCompare(String(a.validFrom || '')))[0];
    if (activeContract?.vendor) return activeContract.vendor;

    const mapped = data.itemVendors.find((iv) => normKey(iv.item) === k && iv.vendor);
    if (mapped?.vendor) return mapped.vendor;

    const lastPur = data.purchases
      .filter((p) => normKey(p.item) === k && p.supplier)
      .sort((a, b) => String(b.dt || '').localeCompare(String(a.dt || '')))[0];
    return lastPur?.supplier || '';
  };

  const suggestRateForItem = (vendorName: string, itemName: string): number => {
    const ik = normKey(itemName);
    const vk = normKey(vendorName);
    if (vk) {
      const vc = data.vendorContracts
        .filter((c) => c.active !== false && normKey(c.vendor) === vk && normKey(c.item) === ik)
        .sort((a, b) => String(b.validFrom || '').localeCompare(String(a.validFrom || '')))[0];
      if (vc && Number(vc.rate || 0) > 0) return Number(vc.rate);
      const last = data.purchases
        .filter((p) => normKey(p.supplier) === vk && normKey(p.item) === ik && Number(p.rate || 0) > 0)
        .sort((a, b) => String(b.dt || '').localeCompare(String(a.dt || '')))[0];
      if (last) return Number(last.rate);
    }
    const anyLast = data.purchases
      .filter((p) => normKey(p.item) === ik && Number(p.rate || 0) > 0)
      .sort((a, b) => String(b.dt || '').localeCompare(String(a.dt || '')))[0];
    return anyLast ? Number(anyLast.rate) : 0;
  };

  useEffect(() => {
    if (!open) return;
    const init: Record<string, DraftRowState> = {};
    for (const c of candidates) {
      const v = suggestVendorForItem(c.item);
      const r = suggestRateForItem(v, c.item);
      init[c.key] = {
        selected: true,
        vendor: v,
        orderQty: String(Number(c.defaultOrderQty.toFixed(3))),
        rate: r > 0 ? String(Number(r.toFixed(2))) : '',
      };
    }
    setRows(init);
    setBulkVendor('');
    setPoDt(todayStr());
    setExpectedDt('');
    setNotes('');
    setCreatedPos([]);
    setCopiedPoId(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, candidates]);

  const selectedCandidates = useMemo(
    () =>
      candidates.filter((c) => {
        const st = rows[c.key];
        return st?.selected && Number(st.orderQty || 0) > 0;
      }),
    [candidates, rows]
  );

  const missingVendorItems = useMemo(
    () => selectedCandidates.filter((c) => !(rows[c.key]?.vendor || '').trim()),
    [selectedCandidates, rows]
  );

  const vendorGroups = useMemo(() => {
    const map = new Map<string, { vendor: string; items: { c: RequisitionPoCandidate; st: DraftRowState }[] }>();
    for (const c of selectedCandidates) {
      const st = rows[c.key];
      const vName = (st?.vendor || '').trim();
      if (!vName) continue;
      const vk = normKey(vName);
      let grp = map.get(vk);
      if (!grp) {
        grp = { vendor: vName, items: [] };
        map.set(vk, grp);
      }
      grp.items.push({ c, st });
    }
    return Array.from(map.values()).sort((a, b) => a.vendor.localeCompare(b.vendor));
  }, [selectedCandidates, rows]);

  const applyBulkVendor = (vendorName: string) => {
    setBulkVendor(vendorName);
    if (!vendorName) return;
    setRows((prev) => {
      const next = { ...prev };
      for (const c of candidates) {
        const cur = next[c.key];
        if (cur?.selected) {
          const r = suggestRateForItem(vendorName, c.item);
          next[c.key] = {
            ...cur,
            vendor: vendorName,
            rate: r > 0 ? String(Number(r.toFixed(2))) : cur.rate,
          };
        }
      }
      return next;
    });
  };

  const buildWhatsappTextForPo = (po: PurchaseOrderDoc, deptSplitByItem?: Map<string, string>) => {
    const lines: string[] = [
      `*${data.workspace.restaurantName}*`,
      `*PURCHASE REQUISITION / PO: ${po.poNo}*`,
      `Date: ${po.dt}${po.expectedDate ? ` | Expected: ${po.expectedDate}` : ''}`,
      `Vendor: ${po.supplier}`,
      '',
      '*Items Required:*',
    ];
    po.lines.forEach((ln, idx) => {
      const split = deptSplitByItem?.get(normKey(ln.item));
      lines.push(
        `${idx + 1}. *${ln.item}* — *${formatQty(ln.qty)} ${ln.uom}*${split ? ` (${split})` : ''}`
      );
    });
    if (po.notes) {
      lines.push('', `Note: ${po.notes}`);
    }
    lines.push('', 'Please confirm availability & delivery time. Thank you!');
    return lines.join('\n');
  };

  const deptSplitLookup = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of candidates) {
      if (c.deptSplitText) map.set(normKey(c.item), c.deptSplitText);
    }
    return map;
  }, [candidates]);

  const handleCreatePos = async () => {
    if (!selectedCandidates.length) {
      notify('error', 'Select at least one item with positive order quantity.');
      return;
    }
    if (missingVendorItems.length > 0) {
      notify(
        'error',
        `Please select a Vendor for: ${missingVendorItems
          .slice(0, 3)
          .map((m) => m.item)
          .join(', ')}${missingVendorItems.length > 3 ? ` (+${missingVendorItems.length - 3} more)` : ''}.`
      );
      return;
    }

    setCreating(true);
    try {
      const existingPoNos = data.purchaseOrders.map((p) => p.poNo);
      let legId = nextLegacyId(data.purchaseOrders);
      const ops: { sub: 'purchaseOrders'; docId: string; data: Record<string, unknown> }[] = [];
      const created: PurchaseOrderDoc[] = [];

      for (const grp of vendorGroups) {
        const poNo = nextSequenceNo('PO', existingPoNos);
        existingPoNos.push(poNo);
        const docId = generateId('po');
        const linkedReqSet = new Set<string>();
        const poLines: PurchaseOrderLine[] = grp.items.map(({ c, st }) => {
          for (const rn of c.sourceReqNos) linkedReqSet.add(rn);
          const q = Math.max(0.001, Number(st.orderQty || 0));
          const r = Math.max(0, Number(st.rate || 0));
          const master = data.items.find((i) => normKey(i.name) === normKey(c.item));
          const gst = Number(master?.gst || 0);
          return {
            item: c.item,
            vendor: grp.vendor,
            category: c.category || master?.category || '',
            packSize: c.packSize || master?.packSize || 'LOOSE',
            packQty: c.packQty || master?.packQty || 1,
            uom: c.uom,
            qty: Number(q.toFixed(3)),
            rate: Number(r.toFixed(2)),
            gst,
            amount: Number((q * r * (1 + gst / 100)).toFixed(2)),
          };
        });
        const payload: Record<string, unknown> = {
          legacyId: legId++,
          poNo,
          dt: poDt || todayStr(),
          supplier: clampStr(grp.vendor, 160),
          expectedDate: clampStr(expectedDt, 25),
          status: 'OPEN',
          notes: clampStr(
            notes.trim() || `From Store Requisition (${Array.from(linkedReqSet).slice(0, 8).join(', ')})`,
            400
          ),
          linkedReqNos: Array.from(linkedReqSet).slice(0, 50),
          lines: poLines.slice(0, 150),
        };
        ops.push({ sub: 'purchaseOrders', docId, data: payload });
        created.push({
          id: docId,
          workspaceId: wsId,
          ...(payload as Omit<PurchaseOrderDoc, 'id' | 'workspaceId'>),
        });
      }

      await batchWriteSubdocs(wsId, ops);
      setCreatedPos(created);
      notify(
        'success',
        `Created ${created.length} Vendor PO(s). Click WhatsApp below to send requisition directly to each vendor.`
      );
      await onCreated();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to create PO.');
    } finally {
      setCreating(false);
    }
  };

  const markPoSentWhatsapp = async (po: PurchaseOrderDoc) => {
    try {
      await saveSubdoc(
        wsId,
        'purchaseOrders',
        po.id,
        {
          sentVia: po.sentVia && po.sentVia !== 'WHATSAPP' ? 'BOTH' : 'WHATSAPP',
          sentAt: nowDateTimeStr(),
        },
        true
      );
    } catch {
      // non-blocking
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/55 flex items-center justify-center p-3 sm:p-5 no-print">
      <div className="bg-white border border-slate-200 rounded-xl shadow-2xl w-full max-w-5xl max-h-[90vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50 flex items-start justify-between gap-3 shrink-0">
          <div>
            <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Store className="w-4 h-4 text-teal-700" />
              {createdPos.length > 0
                ? 'Vendor POs Ready — Send Requisition on WhatsApp'
                : 'Raise Vendor PO & Send Requisition (WhatsApp)'}
            </h3>
            <p className="text-xs text-slate-600 mt-0.5">
              {createdPos.length > 0
                ? 'Each vendor has a separate PO with combined quantities. Tap Send WhatsApp to dispatch directly.'
                : 'Select the Vendor for each item (Veg, Chicken, Sea Food, Mutton, Fruits, Lemon, Ginger, etc.). Multiple vendors auto-split into separate POs & WhatsApp messages.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-700 cursor-pointer"
            aria-label="Close PO modal"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {createdPos.length > 0 ? (
            <div className="space-y-3">
              {createdPos.map((po) => {
                const vRec = vendorByKey.get(normKey(po.supplier));
                const rawPhone =
                  vendorPhoneOverride[normKey(po.supplier)] ?? vRec?.phone ?? '';
                const cleanPhone = normalizeWhatsappNumber(rawPhone);
                const msgText = buildWhatsappTextForPo(po, deptSplitLookup);
                const waHref = buildWhatsappHref(rawPhone, msgText);
                return (
                  <div
                    key={po.id}
                    className="border border-emerald-200 bg-emerald-50/40 rounded-lg p-4 space-y-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-bold text-sm text-slate-900">{po.supplier}</span>
                          <span className="px-2 py-0.5 text-[11px] font-semibold bg-white border border-slate-300 rounded num text-slate-700">
                            {po.poNo}
                          </span>
                          <span className="text-xs text-slate-500">
                            {po.lines.length} item(s)
                          </span>
                        </div>
                        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                          <label className="text-slate-600 font-medium">Vendor WhatsApp:</label>
                          <input
                            type="text"
                            value={rawPhone}
                            onChange={(e) =>
                              setVendorPhoneOverride((prev) => ({
                                ...prev,
                                [normKey(po.supplier)]: e.target.value,
                              }))
                            }
                            placeholder="10-digit mobile (optional)"
                            className="px-2.5 py-1 border border-slate-300 rounded bg-white text-slate-900 num w-44 text-xs"
                          />
                          {!cleanPhone ? (
                            <span className="text-[11px] text-amber-700">
                              No phone saved — WhatsApp will let you pick contact
                            </span>
                          ) : null}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <a
                          href={waHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={() => void markPoSentWhatsapp(po)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-emerald-600 rounded-md hover:bg-emerald-700"
                        >
                          <MessageCircle className="w-4 h-4" />
                          Send on WhatsApp
                        </a>
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard?.writeText(msgText).then(() => {
                              setCopiedPoId(po.id);
                              notify('success', `Copied ${po.poNo} requisition message.`);
                              setTimeout(() => setCopiedPoId(null), 2000);
                            });
                          }}
                          className="inline-flex items-center gap-1 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
                        >
                          {copiedPoId === po.id ? (
                            <>
                              <Check className="w-3.5 h-3.5 text-emerald-600" /> Copied
                            </>
                          ) : (
                            <>
                              <Copy className="w-3.5 h-3.5" /> Copy
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                    <pre className="text-xs bg-white border border-slate-200 rounded-md p-3 whitespace-pre-wrap font-sans text-slate-700">
                      {msgText.replace(/\*/g, '')}
                    </pre>
                  </div>
                );
              })}
            </div>
          ) : (
            <>
              {/* Quick Settings & Bulk Vendor Assign */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 bg-slate-50 border border-slate-200 rounded-lg p-3.5">
                <div>
                  <label className={labelCls}>Set Same Vendor for All Selected</label>
                  <select
                    className={selectCls}
                    value={bulkVendor}
                    onChange={(e) => applyBulkVendor(e.target.value)}
                  >
                    <option value="">-- Assign individually below --</option>
                    {sortedVendors.map((v) => (
                      <option key={v.id} value={v.name}>
                        {v.name} {v.phone ? `(${v.phone})` : ''}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className={labelCls}>PO Date</label>
                  <input
                    type="date"
                    className={inputCls}
                    value={poDt}
                    onChange={(e) => setPoDt(e.target.value)}
                  />
                </div>
                <div>
                  <label className={labelCls}>Expected Delivery</label>
                  <input
                    type="date"
                    className={inputCls}
                    value={expectedDt}
                    onChange={(e) => setExpectedDt(e.target.value)}
                  />
                </div>
                <div>
                  <label className={labelCls}>Note to Vendor</label>
                  <input
                    type="text"
                    className={inputCls}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="e.g. Morning fresh delivery by 8 AM"
                    maxLength={250}
                  />
                </div>
              </div>

              {/* Items Table with Mandatory Vendor Picker */}
              <div className="border border-slate-200 rounded-lg overflow-hidden">
                <div className="overflow-x-auto max-h-80">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 sticky top-0">
                      <tr>
                        <th className="px-3 py-2 w-8">Use</th>
                        <th className="px-3 py-2 font-semibold">Item &amp; Dept Split</th>
                        <th className="px-3 py-2 font-semibold text-right">Order Qty</th>
                        <th className="px-3 py-2 font-semibold w-56">Vendor * (Required)</th>
                        <th className="px-3 py-2 font-semibold text-right w-28">Est. Rate (₹)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {candidates.map((c) => {
                        const st = rows[c.key] || {
                          selected: true,
                          vendor: '',
                          orderQty: String(c.defaultOrderQty),
                          rate: '',
                        };
                        const missingV = st.selected && !(st.vendor || '').trim();
                        return (
                          <tr
                            key={c.key}
                            className={
                              !st.selected
                                ? 'opacity-50 bg-slate-50'
                                : missingV
                                ? 'bg-amber-50/60'
                                : 'hover:bg-slate-50/70'
                            }
                          >
                            <td className="px-3 py-2">
                              <input
                                type="checkbox"
                                checked={st.selected}
                                onChange={(e) =>
                                  setRows((prev) => ({
                                    ...prev,
                                    [c.key]: { ...st, selected: e.target.checked },
                                  }))
                                }
                              />
                            </td>
                            <td className="px-3 py-2">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-semibold text-slate-900">{c.item}</span>
                                {c.isFreshVendorItem ? (
                                  <span className="px-1.5 py-0.5 text-[10px] font-semibold rounded bg-emerald-100 text-emerald-800 border border-emerald-200">
                                    Fresh / Vendor PO
                                  </span>
                                ) : null}
                              </div>
                              {c.deptSplitText ? (
                                <div className="text-[11px] text-teal-800 font-medium mt-0.5">
                                  {c.deptSplitText} = <strong>Total {formatQty(c.totalRequired)} {c.uom}</strong>
                                </div>
                              ) : (
                                <div className="text-[11px] text-slate-500 mt-0.5 num">
                                  Req: {formatQty(c.totalRequired)} {c.uom} · Store: {formatQty(c.storeStock)} {c.uom}
                                </div>
                              )}
                            </td>
                            <td className="px-3 py-2 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1">
                                <input
                                  type="number"
                                  step="any"
                                  min="0.001"
                                  value={st.orderQty}
                                  disabled={!st.selected}
                                  onChange={(e) =>
                                    setRows((prev) => ({
                                      ...prev,
                                      [c.key]: { ...st, orderQty: e.target.value },
                                    }))
                                  }
                                  className="w-20 px-2 py-1 border border-slate-300 rounded text-right num font-semibold bg-white"
                                />
                                <span className="text-slate-600 font-medium">{c.uom}</span>
                              </div>
                            </td>
                            <td className="px-3 py-2">
                              <select
                                value={st.vendor}
                                disabled={!st.selected}
                                onChange={(e) => {
                                  const vName = e.target.value;
                                  const r = vName ? suggestRateForItem(vName, c.item) : 0;
                                  setRows((prev) => ({
                                    ...prev,
                                    [c.key]: {
                                      ...st,
                                      vendor: vName,
                                      rate: r > 0 ? String(Number(r.toFixed(2))) : st.rate,
                                    },
                                  }));
                                }}
                                className={`w-full px-2 py-1.5 rounded border text-xs bg-white ${
                                  missingV
                                    ? 'border-amber-500 ring-1 ring-amber-300 font-semibold text-amber-900'
                                    : 'border-slate-300 text-slate-900'
                                }`}
                              >
                                <option value="">-- Select Vendor * --</option>
                                {sortedVendors.map((v) => (
                                  <option key={v.id} value={v.name}>
                                    {v.name} {v.phone ? `(${v.phone})` : ''}
                                  </option>
                                ))}
                              </select>
                            </td>
                            <td className="px-3 py-2 text-right">
                              <input
                                type="number"
                                step="0.01"
                                min="0"
                                value={st.rate}
                                disabled={!st.selected}
                                onChange={(e) =>
                                  setRows((prev) => ({
                                    ...prev,
                                    [c.key]: { ...st, rate: e.target.value },
                                  }))
                                }
                                placeholder="0"
                                className="w-24 px-2 py-1 border border-slate-300 rounded text-right num bg-white"
                              />
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Grouped Vendor Summary */}
              {vendorGroups.length > 0 ? (
                <div className="text-xs bg-teal-50/60 border border-teal-200 rounded-lg px-3.5 py-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-teal-950">
                  <span className="font-semibold">
                    Auto-Split into {vendorGroups.length} Vendor PO(s):
                  </span>
                  {vendorGroups.map((g) => {
                    const est = g.items.reduce(
                      (s, { st }) => s + Number(st.orderQty || 0) * Number(st.rate || 0),
                      0
                    );
                    return (
                      <span key={g.vendor} className="font-medium">
                        <strong>{g.vendor}</strong> ({g.items.length} item{g.items.length > 1 ? 's' : ''}
                        {est > 0 ? ` · ~${formatINR(est)}` : ''})
                      </span>
                    );
                  })}
                </div>
              ) : null}

              {missingVendorItems.length > 0 ? (
                <div className="text-xs font-semibold text-amber-900 bg-amber-50 border border-amber-300 rounded-lg px-3.5 py-2">
                  Please choose a Vendor for {missingVendorItems.length} highlighted item(s) before creating PO &amp; sending WhatsApp.
                </div>
              ) : null}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-2 shrink-0">
          <div className="text-xs text-slate-600">
            {createdPos.length > 0
              ? 'All POs are also saved in Purchase Order tab.'
              : `${selectedCandidates.length} item(s) selected`}
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className={btnSecondaryCls}>
              {createdPos.length > 0 ? 'Done' : 'Cancel'}
            </button>
            {createdPos.length === 0 ? (
              <button
                type="button"
                disabled={creating || selectedCandidates.length === 0}
                onClick={() => void handleCreatePos()}
                className={`${btnPrimaryCls} disabled:opacity-50`}
              >
                <Send className="w-4 h-4" />
                {creating
                  ? 'Creating PO...'
                  : `Create PO${vendorGroups.length > 1 ? `s (${vendorGroups.length})` : ''} & Ready WhatsApp`}
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
