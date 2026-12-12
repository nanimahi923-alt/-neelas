import React, { useMemo, useState } from 'react';
import { CheckCircle2, ClipboardList, Edit3, Plus, Printer, RotateCcw, Trash2, X } from 'lucide-react';
import type {
  ItemDoc,
  PurchaseOrderDoc,
  PurchaseOrderLine,
  StockRequisitionDoc,
  TabKey,
  WorkspaceData,
} from '../types/inventory';
import { PACK_TYPES, UOM_OPTIONS } from '../types/inventory';
import { batchWriteSubdocs, clampStr, removeSubdoc, saveSubdoc } from '../services/firestoreService';
import {
  computeItemStockSummary,
  formatINR,
  formatQty,
  generateId,
  issueBaseQty,
  nextLegacyId,
  nextSequenceNo,
  normKey,
  nowDateTimeStr,
  packToBaseQty,
  sanitizeDocId,
  todayStr,
  vendorInvoiceGroups,
} from '../utils/fifo';
import {
  classifyItemNature,
  hasPendingMandatoryApprovals,
  isMainKitchenDepartment,
  itemNatureLabel,
  STANDARD_HOTEL_TAXONOMY,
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

interface DraftPurchaseLine {
  item: string;
  brand: string;
  hsnCode: string;
  category: string;
  packSize: string;
  packQty: number;
  packCapacityUom: string;
  uom: string;
  qty: number;
  rate: number;
  gst: number;
  expiryDate: string;
  directIssue: 'YES' | 'NO';
  directSplits: { department: string; qty: number }[];
}

export function PurchaseView({
  activeTab,
  data,
  isAdmin = false,
  currentUser = 'ADMIN',
  requireAdminApproval,
  notify,
  onReload,
}: {
  activeTab: TabKey;
  data: WorkspaceData;
  isAdmin?: boolean;
  currentUser?: string;
  requireAdminApproval: (action: string, detail?: string) => Promise<boolean>;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
  onReload: () => Promise<void>;
}) {
  const wsId = data.workspace.workspaceId;
  const today = todayStr();

  const [localCreatedItems, setLocalCreatedItems] = useState<ItemDoc[]>([]);

  const sortedVendors = useMemo(
    () => [...data.suppliers].sort((a, b) => a.name.localeCompare(b.name)),
    [data.suppliers]
  );
  const sortedItems = useMemo(() => {
    const byKey = new Map<string, ItemDoc>();
    for (const it of data.items) byKey.set(normKey(it.name), it);
    for (const it of localCreatedItems) {
      if (!byKey.has(normKey(it.name))) byKey.set(normKey(it.name), it);
    }
    return Array.from(byKey.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [data.items, localCreatedItems]);
  const sortedCats = useMemo(
    () =>
      [...data.categories]
        .filter((c) => normKey(c.name) !== 'UNCATEGORIZED')
        .sort((a, b) => a.name.localeCompare(b.name)),
    [data.categories]
  );
  const sortedDepts = useMemo(
    () => [...data.departments].sort((a, b) => a.name.localeCompare(b.name)),
    [data.departments]
  );

  // ==================== PURCHASE ORDER STATE ====================
  const [poDt, setPoDt] = useState(today);
  const [poSupplier, setPoSupplier] = useState('');
  const [poExpected, setPoExpected] = useState('');
  const [poNotes, setPoNotes] = useState('');
  const [poItem, setPoItem] = useState('');
  const [poQty, setPoQty] = useState('');
  const [poRate, setPoRate] = useState('');
  const [poGst, setPoGst] = useState('0');
  const [poRateSource, setPoRateSource] = useState('');
  const [poLines, setPoLines] = useState<PurchaseOrderLine[]>([]);
  const [poLinkedReqNos, setPoLinkedReqNos] = useState<string[]>([]);
  const [savingPo, setSavingPo] = useState(false);
  const [printPo, setPrintPo] = useState<PurchaseOrderDoc | null>(null);

  // ==================== PURCHASE ENTRY STATE ====================
  const [dt, setDt] = useState(today);
  const [supplier, setSupplier] = useState('');
  const [invoice, setInvoice] = useState('');
  const [purchaseType, setPurchaseType] = useState<'CREDIT' | 'CASH'>('CREDIT');
  const [payMode, setPayMode] = useState('CASH');
  const [payRef, setPayRef] = useState('');
  const [payNote, setPayNote] = useState('');

  // Line input
  const [lineItem, setLineItem] = useState('');
  const [lineBrand, setLineBrand] = useState('');
  const [lineHsn, setLineHsn] = useState('');
  const [lineCategory, setLineCategory] = useState('');
  const [lineUom, setLineUom] = useState('KG');
  const [linePackQty, setLinePackQty] = useState('1');
  const [linePackCapacityUom, setLinePackCapacityUom] = useState('KG');
  const [lineQty, setLineQty] = useState('');
  const [lineRate, setLineRate] = useState('');
  const [lineTaxable, setLineTaxable] = useState('');
  const [lineGst, setLineGst] = useState('0');
  const [lineExpiry, setLineExpiry] = useState('');
  const [lineDirectIssue, setLineDirectIssue] = useState<'YES' | 'NO'>('NO');
  const [lineDirectDept, setLineDirectDept] = useState('');

  const [cart, setCart] = useState<DraftPurchaseLine[]>([]);
  const [discountType, setDiscountType] = useState<'AMOUNT' | 'PERCENT'>('AMOUNT');
  const [discountVal, setDiscountVal] = useState('0');
  const [discountGst, setDiscountGst] = useState('0');
  const [transport, setTransport] = useState('0');
  const [transportGst, setTransportGst] = useState('0');
  const [roundOff, setRoundOff] = useState('0');
  const [savingGrn, setSavingGrn] = useState(false);
  const [invSearch, setInvSearch] = useState('');
  const [editingGrn, setEditingGrn] = useState<{
    grnNo: string;
    originalPurchaseIds: string[];
    originalChargeId?: string;
    originalDirectIssueIds: string[];
  } | null>(null);

  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    title: string;
    message: string;
    onConfirm: () => void;
  }>({ open: false, title: '', message: '', onConfirm: () => {} });

  // ==================== IN-GRN QUICK CREATE & ASSIGN NEW ITEM ====================
  const [quickItemOpen, setQuickItemOpen] = useState(false);
  const [niName, setNiName] = useState('');
  const [niCategory, setNiCategory] = useState('');
  const [niNewCategoryName, setNiNewCategoryName] = useState('');
  const [niSubCategory, setNiSubCategory] = useState('');
  const [niNature, setNiNature] = useState<'' | ItemNature>('');
  const [niBrand, setNiBrand] = useState('');
  const [niHsn, setNiHsn] = useState('');
  const [niPackSize, setNiPackSize] = useState('LOOSE');
  const [niPackQty, setNiPackQty] = useState('1');
  const [niUom, setNiUom] = useState('KG');
  const [niPackCapUom, setNiPackCapUom] = useState('KG');
  const [niGst, setNiGst] = useState('0');
  const [niMinStock, setNiMinStock] = useState('0');
  const [niDepartment, setNiDepartment] = useState('');
  const [niPrimaryVendor, setNiPrimaryVendor] = useState('');
  const [niExtraVendors, setNiExtraVendors] = useState<string[]>([]);
  const [niVendorCode, setNiVendorCode] = useState('');
  const [niContractRate, setNiContractRate] = useState('');
  const [niSyncVendorCat, setNiSyncVendorCat] = useState(true);
  const [niAutoSelectGrn, setNiAutoSelectGrn] = useState(true);
  const [savingQuickItem, setSavingQuickItem] = useState(false);

  const quickEffectiveCategory =
    niCategory === '__NEW__' ? niNewCategoryName.trim().toUpperCase() : niCategory;

  const quickSubCategorySuggestions = useMemo(() => {
    const catKey = normKey(quickEffectiveCategory);
    const out = new Set<string>();
    for (const c of sortedCats) {
      if (!catKey || (c.parentCategory && normKey(c.parentCategory) === catKey)) {
        out.add(c.name);
      }
    }
    for (const grp of STANDARD_HOTEL_TAXONOMY) {
      if (!catKey || normKey(grp.primaryName) === catKey) {
        for (const sub of grp.subCategories) {
          out.add(sub.name);
        }
      }
    }
    return Array.from(out).sort((a, b) => a.localeCompare(b));
  }, [sortedCats, quickEffectiveCategory]);

  const openQuickNewItemModal = () => {
    const sup = sortedVendors.find((v) => normKey(v.name) === normKey(supplier));
    const defaultCat = (sup?.categories && sup.categories[0]) || sortedCats[0]?.name || 'GROCERY';
    setNiName('');
    setNiCategory(defaultCat);
    setNiNewCategoryName('');
    setNiSubCategory('');
    setNiNature('');
    setNiBrand('');
    setNiHsn('');
    setNiPackSize('LOOSE');
    setNiPackQty('1');
    setNiUom('KG');
    setNiPackCapUom('KG');
    setNiGst('0');
    setNiMinStock('0');
    setNiDepartment('');
    setNiPrimaryVendor(supplier || '');
    setNiExtraVendors([]);
    setNiVendorCode('');
    setNiContractRate('');
    setNiSyncVendorCat(true);
    setNiAutoSelectGrn(true);
    setQuickItemOpen(true);
  };

  const handleSaveQuickNewItem = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = clampStr(niName.trim(), 180);
    const rawCat = niCategory === '__NEW__' ? niNewCategoryName : niCategory;
    const cleanCat = clampStr(rawCat.trim().toUpperCase(), 120);
    const cleanSubCat = clampStr(niSubCategory.trim().toUpperCase(), 120);
    const cleanUom = clampStr(niUom.trim().toUpperCase(), 40);
    const cleanPack = clampStr((niPackSize || 'LOOSE').trim().toUpperCase(), 40);
    const cleanCapUom = clampStr((niPackCapUom || cleanUom).trim().toUpperCase(), 40);
    const packQty = Number(niPackQty || 1);
    const gst = Number(niGst || 0);
    const minStock = Math.max(0, Number(niMinStock || 0));
    const contractRate = Number(niContractRate || 0);

    if (!cleanName || !cleanCat || cleanCat === 'UNCATEGORIZED' || !cleanUom) {
      notify('error', 'Item Name, Category, and Stock Base UOM are required.');
      return;
    }
    if (!Number.isFinite(packQty) || packQty <= 0) {
      notify('error', 'Conversion Qty must be greater than 0.');
      return;
    }
    if (!Number.isFinite(gst) || gst < 0 || gst > 100) {
      notify('error', 'GST % must be between 0 and 100.');
      return;
    }
    if (
      sortedItems.some((x) => normKey(x.name) === normKey(cleanName))
    ) {
      notify('error', `Item "${cleanName}" already exists in Item Master.`);
      return;
    }

    setSavingQuickItem(true);
    try {
      const resolvedNature =
        niNature ||
        classifyItemNature(
          { category: cleanCat, subCategory: cleanSubCat },
          undefined,
          data.categories
        );

      const ops: {
        sub: 'categories' | 'items' | 'itemVendors' | 'vendorContracts';
        docId: string;
        data: Record<string, unknown>;
      }[] = [];

      const existingCat = data.categories.find((c) => normKey(c.name) === normKey(cleanCat));
      if (!existingCat) {
        const parentCat =
          resolvedNature === 'PERISHABLE'
            ? 'PERISHABLE'
            : resolvedNature === 'GENERAL'
            ? 'GENERAL / NON-KITCHEN'
            : 'NON-PERISHABLE / PROVISIONS';
        ops.push({
          sub: 'categories',
          docId: sanitizeDocId(`cat_${normKey(cleanCat)}`),
          data: {
            legacyId: nextLegacyId(data.categories),
            name: cleanCat,
            parentCategory: parentCat,
            itemNature: resolvedNature,
          },
        });
      }

      const itemDocId = sanitizeDocId(`item_${normKey(cleanName)}`);
      const itemPayload: Record<string, unknown> = {
        legacyId: nextLegacyId(data.items),
        name: cleanName,
        department: clampStr(niDepartment, 120),
        brand: clampStr(niBrand, 120),
        hsnCode: clampStr(niHsn, 30),
        category: cleanCat,
        subCategory: cleanSubCat,
        packSize: cleanPack,
        packQty,
        packCapacityUom: cleanCapUom,
        uom: cleanUom,
        unit: cleanUom,
        gst,
        minStock,
        minStockUnit: cleanUom,
        itemNature: resolvedNature,
      };
      ops.push({
        sub: 'items',
        docId: itemDocId,
        data: itemPayload,
      });

      const assignedVendors = Array.from(
        new Set(
          [niPrimaryVendor, ...niExtraVendors]
            .map((v) => v.trim())
            .filter(Boolean)
        )
      );

      let ivLeg = nextLegacyId(data.itemVendors);
      const supplierUpdates: Promise<void>[] = [];
      for (const vendorName of assignedVendors) {
        ops.push({
          sub: 'itemVendors',
          docId: generateId('iv'),
          data: {
            legacyId: ivLeg++,
            item: cleanName,
            vendor: clampStr(vendorName, 160),
            brand: clampStr(niBrand, 120),
            variation:
              cleanPack !== 'LOOSE'
                ? `1 ${cleanPack} = ${formatQty(packQty)} ${cleanCapUom}`
                : `LOOSE (${cleanUom})`,
            vendorItemCode:
              normKey(vendorName) === normKey(niPrimaryVendor)
                ? clampStr(niVendorCode, 80)
                : '',
          },
        });

        if (niSyncVendorCat) {
          const supDoc = data.suppliers.find((s) => normKey(s.name) === normKey(vendorName));
          if (
            supDoc &&
            Array.isArray(supDoc.categories) &&
            supDoc.categories.length > 0 &&
            !supDoc.categories.some((c) => normKey(c) === normKey(cleanCat))
          ) {
            supplierUpdates.push(
              saveSubdoc(
                wsId,
                'suppliers',
                supDoc.id,
                {
                  name: supDoc.name,
                  openingBalance: supDoc.openingBalance,
                  categories: [...supDoc.categories, cleanCat].slice(0, 50),
                },
                true
              )
            );
          }
        }
      }

      if (niPrimaryVendor.trim() && Number.isFinite(contractRate) && contractRate > 0) {
        ops.push({
          sub: 'vendorContracts',
          docId: generateId('vc'),
          data: {
            legacyId: nextLegacyId(data.vendorContracts),
            vendor: clampStr(niPrimaryVendor, 160),
            item: cleanName,
            rate: contractRate,
            validFrom: todayStr(),
            validTo: '',
            active: true,
            notes: 'Created from GRN New Item',
          },
        });
      }

      await batchWriteSubdocs(wsId, ops);
      if (supplierUpdates.length > 0) {
        await Promise.all(supplierUpdates);
      }

      const newItemLocal: ItemDoc = {
        id: itemDocId,
        workspaceId: wsId,
        name: cleanName,
        department: clampStr(niDepartment, 120),
        brand: clampStr(niBrand, 120),
        hsnCode: clampStr(niHsn, 30),
        category: cleanCat,
        subCategory: cleanSubCat,
        packSize: cleanPack,
        packQty,
        packCapacityUom: cleanCapUom,
        uom: cleanUom,
        unit: cleanUom,
        gst,
        minStock,
        minStockUnit: cleanUom,
        itemNature: resolvedNature,
      };
      setLocalCreatedItems((prev) => [
        ...prev.filter((x) => normKey(x.name) !== normKey(cleanName)),
        newItemLocal,
      ]);

      setQuickItemOpen(false);
      await onReload();

      if (niAutoSelectGrn) {
        if (!supplier && niPrimaryVendor.trim()) {
          setSupplier(niPrimaryVendor.trim());
        }
        setLineItem(cleanName);
        setLineCategory(cleanCat);
        setLineBrand(clampStr(niBrand, 120));
        setLineHsn(clampStr(niHsn, 30));
        const defaultUom = cleanPack !== 'LOOSE' ? cleanPack : cleanUom;
        setLineUom(defaultUom);
        setLinePackQty(String(packQty));
        setLinePackCapacityUom(cleanCapUom);
        setLineGst(String(gst));
        if (Number.isFinite(contractRate) && contractRate > 0) {
          setLineRate(String(contractRate));
          const qVal = Number(lineQty || 0);
          if (qVal > 0) setLineTaxable((qVal * contractRate).toFixed(2));
        }
      }

      const assignParts: string[] = [];
      if (niDepartment) assignParts.push(`Dept: ${niDepartment}`);
      if (assignedVendors.length) assignParts.push(`Vendor: ${assignedVendors.join(', ')}`);
      notify(
        'success',
        `Created "${cleanName}"${
          assignParts.length ? ` (${assignParts.join(' · ')})` : ''
        } — ready in your current GRN!`
      );
    } finally {
      setSavingQuickItem(false);
    }
  };

  // Active contract rate lookup
  const findContractRate = (vendorName: string, itemName: string, onDate: string) => {
    const vk = normKey(vendorName);
    const ik = normKey(itemName);
    const c = data.vendorContracts.find(
      (vc) =>
        vc.active &&
        normKey(vc.vendor) === vk &&
        normKey(vc.item) === ik &&
        (!vc.validFrom || vc.validFrom <= onDate) &&
        (!vc.validTo || vc.validTo >= onDate)
    );
    return c || null;
  };

  // Vendor supplied categories filter
  const vendorFilteredItems = useMemo(() => {
    const sup = sortedVendors.find((v) => normKey(v.name) === normKey(supplier));
    const cats = (sup?.categories || []).map((c) => normKey(c));
    if (!cats.length) return sortedItems;
    const filtered = sortedItems.filter((i) => cats.includes(normKey(i.category)));
    return filtered.length ? filtered : sortedItems;
  }, [sortedVendors, sortedItems, supplier]);

  // ==================== REQUISITION -> PO ENFORCEMENT & QUEUE ====================
  const activeMainKitchenPerishableSet = useMemo(() => {
    const set = new Set<string>();
    for (const r of data.stockRequisitions) {
      if (r.status === 'REJECTED') continue;
      if (r.workflowStage === 'CHEF_REVIEW') continue;
      if (r.requisitionKind === 'PERISHABLE_DEPT_INDENT') continue;
      if (!isMainKitchenDepartment(r.department)) continue;
      for (const ln of r.lines) {
        set.add(normKey(ln.item));
      }
    }
    return set;
  }, [data.stockRequisitions]);

  const linkedReqPoLookup = useMemo(() => {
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

  const readyRequisitionsForPo = useMemo(() => {
    return [...data.stockRequisitions]
      .filter((r) => {
        if (r.status === 'REJECTED' || r.status === 'ISSUED') return false;
        if (r.requisitionKind === 'PERISHABLE_DEPT_INDENT') return false;
        if (r.workflowStage === 'CHEF_REVIEW') return false;
        if (hasPendingMandatoryApprovals(r)) return false;
        const isMain = isMainKitchenDepartment(r.department);
        const hasPerishable = r.lines.some((ln) => {
          const it = sortedItems.find((x) => normKey(x.name) === normKey(ln.item));
          return classifyItemNature(it, ln.category, data.categories) === 'PERISHABLE';
        });
        if (isMain && hasPerishable) return true;
        return r.status === 'APPROVED' || r.status === 'PARTIAL';
      })
      .sort((a, b) => (a.dt > b.dt ? -1 : a.dt < b.dt ? 1 : (b.legacyId || 0) - (a.legacyId || 0)));
  }, [data.stockRequisitions, sortedItems, data.categories]);

  const selectedPoItemMaster = useMemo(
    () => sortedItems.find((i) => normKey(i.name) === normKey(poItem)) || null,
    [sortedItems, poItem]
  );

  const selectedPoItemMissingMainReq = useMemo(() => {
    if (!selectedPoItemMaster) return false;
    return (
      classifyItemNature(selectedPoItemMaster, undefined, data.categories) === 'PERISHABLE' &&
      !activeMainKitchenPerishableSet.has(normKey(selectedPoItemMaster.name))
    );
  }, [selectedPoItemMaster, activeMainKitchenPerishableSet, data.categories]);

  const poDraftMissingPerishables = useMemo(() => {
    const missing: string[] = [];
    for (const ln of poLines) {
      const it = sortedItems.find((x) => normKey(x.name) === normKey(ln.item));
      if (classifyItemNature(it, ln.category, data.categories) === 'PERISHABLE') {
        if (!activeMainKitchenPerishableSet.has(normKey(ln.item))) {
          missing.push(ln.item);
        }
      }
    }
    return Array.from(new Set(missing));
  }, [poLines, sortedItems, activeMainKitchenPerishableSet, data.categories]);

  // ==================== PO LOGIC ====================
  const handlePoSupplierChange = (vendorName: string) => {
    setPoSupplier(vendorName);
    if (!vendorName) return;
    setPoLines((prev) =>
      prev.map((ln) => {
        if (ln.rate > 0) return ln;
        const contract = findContractRate(vendorName, ln.item, poDt);
        if (!contract) return ln;
        const nextAmt = ln.qty * contract.rate * (1 + (ln.gst || 0) / 100);
        return {
          ...ln,
          rate: contract.rate,
          amount: nextAmt,
          rateSource: 'CONTRACT',
        };
      })
    );
  };

  const loadRequisitionIntoPo = (req: StockRequisitionDoc) => {
    setPoLines((prev) => {
      const next = [...prev];
      for (const ln of req.lines) {
        const remQty = Math.max(
          0,
          Number(ln.requestedQty || 0) - Number(ln.issuedQty || 0)
        );
        const qtyToOrder = remQty > 0 ? remQty : Number(ln.requestedQty || 0);
        if (qtyToOrder <= 0) continue;
        const it = sortedItems.find((x) => normKey(x.name) === normKey(ln.item));
        const gst = Number(it?.gst || 0);
        const contract = poSupplier ? findContractRate(poSupplier, ln.item, poDt) : null;
        const rate = contract ? contract.rate : 0;
        const existingIdx = next.findIndex((p) => normKey(p.item) === normKey(ln.item));
        if (existingIdx >= 0) {
          const ex = next[existingIdx];
          const updatedQty = Number((ex.qty + qtyToOrder).toFixed(3));
          const effRate = ex.rate > 0 ? ex.rate : rate;
          next[existingIdx] = {
            ...ex,
            qty: updatedQty,
            rate: effRate,
            amount: updatedQty * effRate * (1 + (ex.gst || 0) / 100),
          };
        } else {
          next.push({
            item: ln.item,
            category: ln.category || it?.category || '',
            packSize: it?.packSize || 'LOOSE',
            packQty: it?.packQty || 1,
            uom: ln.uom || it?.uom || 'NOS',
            qty: qtyToOrder,
            rate,
            gst,
            amount: qtyToOrder * rate * (1 + gst / 100),
            rateSource: contract ? 'CONTRACT' : '',
          });
        }
      }
      return next;
    });
    setPoLinkedReqNos((prev) => (prev.includes(req.reqNo) ? prev : [...prev, req.reqNo]));
    setPoNotes((prev) =>
      prev.trim() ? prev : `Against ${req.reqNo} (${req.department})`
    );
    notify('info', `Loaded ${req.reqNo} (${req.department}) into Purchase Order draft.`);
  };

  const handlePoItemSelect = (name: string) => {
    setPoItem(name);
    const it = sortedItems.find((i) => normKey(i.name) === normKey(name));
    if (it) setPoGst(String(it.gst || 0));
    const contract = poSupplier ? findContractRate(poSupplier, name, poDt) : null;
    if (contract) {
      setPoRate(String(contract.rate));
      setPoRateSource('CONTRACT');
    } else {
      setPoRateSource('');
    }
  };

  const addPoLine = () => {
    const qty = Number(poQty || 0);
    const rate = Number(poRate || 0);
    const gst = Number(poGst || 0);
    if (!poItem || qty <= 0 || rate < 0) {
      notify('error', 'Select Item and enter positive Qty.');
      return;
    }
    const it = sortedItems.find((i) => normKey(i.name) === normKey(poItem));
    const amount = qty * rate * (1 + gst / 100);
    setPoLines((prev) => [
      ...prev,
      {
        item: poItem,
        category: it?.category || '',
        packSize: it?.packSize || 'LOOSE',
        packQty: it?.packQty || 1,
        uom: it?.packSize && it.packSize !== 'LOOSE' ? it.packSize : it?.uom || 'NOS',
        qty,
        rate,
        gst,
        amount,
        rateSource: poRateSource,
      },
    ]);
    setPoItem('');
    setPoQty('');
    setPoRate('');
    setPoRateSource('');
  };

  const handleSavePo = async () => {
    if (!poSupplier || !poLines.length) {
      notify('error', 'Select Vendor and add at least one line item.');
      return;
    }
    if (poDraftMissingPerishables.length > 0) {
      const msg = `Perishable item(s) (${poDraftMissingPerishables.join(', ')}) require a Stock Requisition from MAIN KITCHEN before placing a Purchase Order.`;
      if (!isAdmin) {
        notify('error', msg);
        return;
      }
      const ok = await requireAdminApproval(
        'Emergency PO Without Main Kitchen Requisition',
        poDraftMissingPerishables.join(', ')
      );
      if (!ok) {
        notify('error', msg);
        return;
      }
    }
    setSavingPo(true);
    try {
      const poNo = nextSequenceNo('PO', data.purchaseOrders.map((p) => p.poNo));
      await saveSubdoc(wsId, 'purchaseOrders', generateId('po'), {
        legacyId: nextLegacyId(data.purchaseOrders),
        poNo,
        dt: poDt,
        supplier: clampStr(poSupplier, 160),
        expectedDate: clampStr(poExpected, 25),
        status: 'OPEN',
        notes: clampStr(poNotes, 400),
        linkedReqNos: poLinkedReqNos.slice(0, 50),
        lines: poLines.slice(0, 150),
      });
      notify('success', `Purchase Order ${poNo} created.`);
      setPoLines([]);
      setPoLinkedReqNos([]);
      setPoNotes('');
      await onReload();
    } finally {
      setSavingPo(false);
    }
  };

  const convertPoToPurchase = (po: PurchaseOrderDoc) => {
    setSupplier(po.supplier);
    setDt(today);
    setInvoice(po.poNo);
    const drafted: DraftPurchaseLine[] = po.lines.map((l) => {
      const it = sortedItems.find((x) => normKey(x.name) === normKey(l.item));
      return {
        item: l.item,
        brand: it?.brand || '',
        hsnCode: it?.hsnCode || '',
        category: l.category || it?.category || 'GENERAL',
        packSize: it?.packSize || l.packSize || 'LOOSE',
        packQty: it?.packQty || l.packQty || 1,
        packCapacityUom: it?.packCapacityUom || it?.uom || l.uom,
        uom: l.uom || it?.uom || 'NOS',
        qty: l.qty,
        rate: l.rate,
        gst: l.gst || 0,
        expiryDate: '',
        directIssue: 'NO',
        directSplits: [],
      };
    });
    setCart(drafted);
    notify('info', `Loaded ${po.poNo} into Purchase Entry draft below.`);
  };

  // ==================== PURCHASE ENTRY LOGIC ====================
  const selectedMasterItem = useMemo(
    () => sortedItems.find((i) => normKey(i.name) === normKey(lineItem)) || null,
    [sortedItems, lineItem]
  );

  const handleSelectPurchaseItem = (name: string) => {
    setLineItem(name);
    const it = sortedItems.find((i) => normKey(i.name) === normKey(name));
    if (it) {
      setLineCategory(it.category);
      setLineBrand(it.brand || '');
      setLineHsn(it.hsnCode || '');
      const defaultUom = it.packSize && it.packSize !== 'LOOSE' ? it.packSize : it.uom;
      setLineUom(defaultUom);
      setLinePackQty(String(Number(it.packQty || 1) > 0 ? it.packQty : 1));
      setLinePackCapacityUom(it.packCapacityUom || it.uom || defaultUom);
      setLineGst(String(it.gst || 0));
    }
    const contract = supplier ? findContractRate(supplier, name, dt) : null;
    if (contract) {
      setLineRate(String(contract.rate));
      const q = Number(lineQty || 0);
      if (q > 0) setLineTaxable((q * contract.rate).toFixed(2));
    }
  };

  const handlePurchaseUomChange = (newUom: string) => {
    setLineUom(newUom);
    if (!selectedMasterItem) return;
    const baseU = selectedMasterItem.uom || newUom;
    if (normKey(newUom) === 'LOOSE' || normKey(newUom) === normKey(baseU)) {
      setLinePackQty('1');
      setLinePackCapacityUom(baseU);
    } else if (
      selectedMasterItem.packSize &&
      normKey(newUom) === normKey(selectedMasterItem.packSize)
    ) {
      setLinePackQty(String(Number(selectedMasterItem.packQty || 1) > 0 ? selectedMasterItem.packQty : 1));
      setLinePackCapacityUom(selectedMasterItem.packCapacityUom || baseU);
    }
  };

  const handleQtyChange = (val: string) => {
    setLineQty(val);
    const q = Number(val || 0);
    const r = Number(lineRate || 0);
    if (q > 0 && r > 0) setLineTaxable((q * r).toFixed(2));
  };

  const handleRateChange = (val: string) => {
    setLineRate(val);
    const q = Number(lineQty || 0);
    const r = Number(val || 0);
    if (q > 0 && r >= 0) setLineTaxable((q * r).toFixed(2));
  };

  const handleTaxableChange = (val: string) => {
    setLineTaxable(val);
    const q = Number(lineQty || 0);
    const t = Number(val || 0);
    if (q > 0 && t >= 0) setLineRate((t / q).toFixed(4));
  };

  const addPurchaseLine = () => {
    const qty = Number(lineQty || 0);
    const rate = Number(lineRate || 0);
    const gst = Math.min(100, Math.max(0, Number(lineGst || 0)));
    if (!lineItem || qty <= 0) {
      notify('error', 'Select Item and enter positive quantity.');
      return;
    }
    if (lineDirectIssue === 'YES' && !lineDirectDept) {
      notify('error', 'Select Direct Dept / Store or switch Direct Issue to NO (Keep in Store).');
      return;
    }
    const it = sortedItems.find((i) => normKey(i.name) === normKey(lineItem));
    const cat = lineCategory || it?.category || 'GENERAL';
    const baseU = it?.uom || linePackCapacityUom || lineUom;
    const effPackQty = Math.max(0.0001, Number(linePackQty || 1) || 1);
    const effPackCapUom = linePackCapacityUom || baseU;
    const isDirectLoose =
      normKey(lineUom) === 'LOOSE' ||
      (normKey(lineUom) === normKey(baseU) &&
        Math.abs(effPackQty - 1) < 1e-9 &&
        normKey(effPackCapUom) === normKey(baseU));
    const splits =
      lineDirectIssue === 'YES' && lineDirectDept
        ? [{ department: lineDirectDept, qty }]
        : [];

    setCart((prev) => [
      ...prev,
      {
        item: lineItem,
        brand: lineBrand,
        hsnCode: clampStr(lineHsn, 30),
        category: cat,
        packSize: isDirectLoose ? 'LOOSE' : lineUom,
        packQty: isDirectLoose ? 1 : effPackQty,
        packCapacityUom: effPackCapUom,
        uom: lineUom || baseU || 'NOS',
        qty,
        rate: Math.max(0, rate),
        gst,
        expiryDate: lineExpiry,
        directIssue: splits.length ? 'YES' : 'NO',
        directSplits: splits,
      },
    ]);

    setLineItem('');
    setLineBrand('');
    setLineHsn('');
    setLineCategory('');
    setLineUom('KG');
    setLinePackQty('1');
    setLinePackCapacityUom('KG');
    setLineQty('');
    setLineRate('');
    setLineTaxable('');
    setLineGst('0');
    setLineExpiry('');
    setLineDirectIssue('NO');
    setLineDirectDept('');
  };

  const totals = useMemo(() => {
    const subtotal = cart.reduce((s, l) => s + l.qty * l.rate, 0);
    const dv = Number(discountVal || 0);
    const discountAmount = Math.min(
      subtotal,
      Math.max(0, discountType === 'PERCENT' ? (subtotal * dv) / 100 : dv)
    );
    const dGst = Number(discountGst || 0);
    const transp = Number(transport || 0);
    const tGst = Number(transportGst || 0);
    const rOff = Number(roundOff || 0);
    const lineGst = cart.reduce((s, l) => s + (l.qty * l.rate * l.gst) / 100, 0);
    const netGst = lineGst - (discountAmount * dGst) / 100;
    const tGstAmt = (transp * tGst) / 100;
    const grand = Math.max(0, subtotal - discountAmount) + transp + netGst + tGstAmt + rOff;
    return { subtotal, discountAmount, transp, netGst, tGstAmt, rOff, grand };
  }, [cart, discountType, discountVal, discountGst, transport, transportGst, roundOff]);

  const resetGrnForm = () => {
    setEditingGrn(null);
    setDt(todayStr());
    setSupplier('');
    setCart([]);
    setInvoice('');
    setPurchaseType('CREDIT');
    setLineItem('');
    setLineBrand('');
    setLineHsn('');
    setLineCategory('');
    setLineUom('KG');
    setLinePackQty('1');
    setLinePackCapacityUom('KG');
    setLineQty('');
    setLineRate('');
    setLineTaxable('');
    setLineGst('0');
    setLineExpiry('');
    setLineDirectIssue('NO');
    setLineDirectDept('');
    setPayMode('CASH');
    setPayRef('');
    setPayNote('');
    setDiscountType('AMOUNT');
    setDiscountVal('0');
    setDiscountGst('0');
    setTransport('0');
    setTransportGst('0');
    setRoundOff('0');
  };

  const startEditGrn = (g: ReturnType<typeof vendorInvoiceGroups>[number]) => {
    if (!isAdmin) {
      notify('error', 'Only ADMIN users can edit saved Purchase GRNs.');
      return;
    }
    const matchingDirectIssues = g.grnNo
      ? data.issues.filter(
          (iss) =>
            iss.issueNo === g.grnNo &&
            (iss.note || '').toLowerCase().includes('direct issue')
        )
      : [];

    setEditingGrn({
      grnNo: g.grnNo || '',
      originalPurchaseIds: g.lines.map((l) => l.id),
      originalChargeId: g.charge?.id,
      originalDirectIssueIds: matchingDirectIssues.map((i) => i.id),
    });

    setDt(g.dt);
    setSupplier(g.supplier);
    setInvoice(g.invoice);
    setPurchaseType(g.purchaseType);
    if (g.charge) {
      setPayMode(g.charge.payMode || 'CASH');
      setPayRef(g.charge.payRef || '');
      setPayNote(g.charge.payNote || '');
      setDiscountType(g.charge.discountType === 'PERCENT' ? 'PERCENT' : 'AMOUNT');
      setDiscountVal(String(g.charge.discountValue ?? g.charge.discountAmount ?? 0));
      setDiscountGst(String(g.charge.discountGst ?? 0));
      setTransport(String(g.charge.transport ?? 0));
      setTransportGst(String(g.charge.transportGst ?? 0));
      setRoundOff(String(g.charge.roundOff ?? 0));
    } else {
      setPayMode('CASH');
      setPayRef('');
      setPayNote('');
      setDiscountType('AMOUNT');
      setDiscountVal('0');
      setDiscountGst('0');
      setTransport('0');
      setTransportGst('0');
      setRoundOff('0');
    }

    setCart(
      g.lines.map((l) => {
        const it = sortedItems.find((x) => normKey(x.name) === normKey(l.item));
        const itemIssues = matchingDirectIssues.filter((iss) => normKey(iss.item) === normKey(l.item));
        const directSplits =
          itemIssues.length > 0
            ? itemIssues.map((iss) => ({ department: iss.department, qty: iss.qty }))
            : l.directIssue === 'YES' && l.purchaseDepartment
            ? [{ department: l.purchaseDepartment, qty: l.qty }]
            : [];
        return {
          item: l.item,
          brand: l.brand || it?.brand || '',
          hsnCode: l.hsnCode || it?.hsnCode || '',
          category: l.category || it?.category || 'GENERAL',
          packSize: l.packSize || it?.packSize || 'LOOSE',
          packQty: l.packQty || it?.packQty || 1,
          packCapacityUom: l.packCapacityUom || it?.packCapacityUom || it?.uom || l.uom || 'NOS',
          uom: l.uom || it?.uom || 'NOS',
          qty: Number(l.qty || 0),
          rate: Number(l.rate || 0),
          gst: Number(l.gst || 0),
          expiryDate: l.expiryDate || '',
          directIssue: directSplits.length > 0 ? 'YES' : 'NO',
          directSplits,
        };
      })
    );

    notify('info', `Loaded ${g.invoice} (${g.grnNo || 'GRN'}) for Admin editing.`);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSavePurchaseInvoice = async () => {
    if (editingGrn && !isAdmin) {
      notify('error', 'Only ADMIN users can edit saved Purchase GRNs.');
      return;
    }
    if (!supplier || !invoice.trim() || !cart.length) {
      notify('error', 'Vendor, Invoice No, and at least one item line are required.');
      return;
    }
    if (cart.some((l) => Number(l.qty || 0) <= 0)) {
      notify('error', 'Every item line quantity must be greater than 0.');
      return;
    }
    for (const ln of cart) {
      const splitSum = ln.directSplits.reduce((s, sp) => s + Number(sp.qty || 0), 0);
      if (splitSum > ln.qty + 1e-6) {
        notify('error', `Direct Issue qty (${formatQty(splitSum)}) for ${ln.item} cannot exceed purchased qty (${formatQty(ln.qty)}).`);
        return;
      }
    }
    if (editingGrn) {
      const origIdSet = new Set(editingGrn.originalPurchaseIds);
      const origIssSet = new Set(editingGrn.originalDirectIssueIds);
      const affectedItems = new Set<string>();
      for (const p of data.purchases) {
        if (origIdSet.has(p.id)) affectedItems.add(p.item);
      }
      for (const ln of cart) affectedItems.add(ln.item);

      const simPurchases = [
        ...data.purchases.filter((p) => !origIdSet.has(p.id)),
        ...cart.map((ln, idx) => ({
          id: `sim_p_${idx}`,
          workspaceId: wsId,
          legacyId: 999999 + idx,
          dt,
          supplier,
          invoice,
          grnNo: editingGrn.grnNo,
          item: ln.item,
          brand: ln.brand,
          hsnCode: clampStr(ln.hsnCode, 30),
          category: ln.category,
          packSize: ln.packSize,
          packQty: ln.packQty,
          packCapacityUom: ln.packCapacityUom,
          uom: ln.uom,
          qty: ln.qty,
          rate: ln.rate,
          gst: ln.gst,
          expiryDate: ln.expiryDate,
          purchaseType,
          purchaseDepartment: ln.directSplits[0]?.department || '',
          directIssue: ln.directIssue,
        })),
      ];
      const simDirectIssues = cart.flatMap((ln, idx) => {
        const itMaster = sortedItems.find((x) => normKey(x.name) === normKey(ln.item));
        const eff = itMaster
          ? { ...itMaster, packSize: ln.packSize, packQty: ln.packQty, packCapacityUom: ln.packCapacityUom }
          : undefined;
        return ln.directSplits
          .filter((sp) => sp.qty > 0 && sp.department)
          .map((sp, sIdx) => ({
            id: `sim_i_${idx}_${sIdx}`,
            workspaceId: wsId,
            legacyId: 999999 + idx * 10 + sIdx,
            dt,
            issueNo: editingGrn.grnNo,
            department: sp.department,
            item: ln.item,
            qty: sp.qty,
            unit: itMaster?.uom || ln.uom,
            packSize: ln.packSize,
            packQty: ln.packQty,
            uom: itMaster?.uom || ln.uom,
            issueUom: ln.uom,
            issueQtyBase: issueBaseQty(eff, sp.qty, ln.uom),
          }));
      });
      const simData: WorkspaceData = {
        ...data,
        purchases: simPurchases,
        issues: [...data.issues.filter((iss) => !origIssSet.has(iss.id)), ...simDirectIssues],
      };
      for (const itemName of affectedItems) {
        const beforeSum = computeItemStockSummary(itemName, data);
        const simSum = computeItemStockSummary(itemName, simData);
        if (simSum.closing < -1e-6 && simSum.closing < beforeSum.closing - 1e-6) {
          const itMaster = sortedItems.find((x) => normKey(x.name) === normKey(itemName));
          notify(
            'error',
            `Cannot reduce/remove ${itemName}: stock has already been issued/consumed. Updating this GRN would drop closing stock to ${formatQty(simSum.closing)} ${itMaster?.uom || ''}.`
          );
          return;
        }
      }
    }
    setSavingGrn(true);
    try {
      const grnNo =
        editingGrn?.grnNo || nextSequenceNo('GRN', data.purchases.map((p) => p.grnNo));
      const ops: { sub: 'purchases' | 'purchaseCharges' | 'issues'; docId: string; data: Record<string, unknown> }[] = [];
      let pLeg = nextLegacyId(data.purchases);
      let iLeg = nextLegacyId(data.issues);

      for (const ln of cart) {
        const pDocId = generateId('pur');
        ops.push({
          sub: 'purchases',
          docId: pDocId,
          data: {
            legacyId: pLeg++,
            dt,
            supplier: clampStr(supplier, 160),
            invoice: clampStr(invoice, 100),
            grnNo,
            item: ln.item,
            brand: clampStr(ln.brand, 120),
            hsnCode: clampStr(ln.hsnCode, 30),
            category: clampStr(ln.category, 120),
            packSize: ln.packSize,
            packQty: ln.packQty,
            packCapacityUom: ln.packCapacityUom,
            uom: ln.uom,
            qty: ln.qty,
            rate: ln.rate,
            gst: ln.gst,
            expiryDate: clampStr(ln.expiryDate, 25),
            purchaseType,
            purchaseDepartment: ln.directSplits[0]?.department || '',
            directIssue: ln.directIssue,
          },
        });

        for (const sp of ln.directSplits) {
          if (sp.qty <= 0 || !sp.department) continue;
          const itMaster = sortedItems.find((x) => normKey(x.name) === normKey(ln.item));
          const effectiveMaster = itMaster
            ? {
                ...itMaster,
                packSize: ln.packSize,
                packQty: ln.packQty,
                packCapacityUom: ln.packCapacityUom,
              }
            : undefined;
          const baseQty = issueBaseQty(effectiveMaster, sp.qty, ln.uom);
          const baseInLot = packToBaseQty(ln.qty, ln.packQty, ln.packCapacityUom, itMaster?.uom || ln.uom);
          const lotCost = ln.qty * ln.rate;
          const unitRate = baseInLot > 0 ? lotCost / baseInLot : ln.rate;
          const issCost = baseQty * unitRate;
          ops.push({
            sub: 'issues',
            docId: generateId('iss'),
            data: {
              legacyId: iLeg++,
              dt,
              issueNo: grnNo,
              department: sp.department,
              item: ln.item,
              brand: clampStr(ln.brand, 120),
              qty: sp.qty,
              unit: itMaster?.uom || ln.uom,
              packSize: ln.packSize,
              packQty: ln.packQty,
              uom: itMaster?.uom || ln.uom,
              issueUom: ln.uom,
              issueQtyBase: baseQty,
              note: `Direct Issue (${grnNo})`,
              priceBreakup: `${formatQty(baseQty)} @ ₹${unitRate.toFixed(2)}`,
              issueCost: issCost,
              avgRate: unitRate,
            },
          });
        }
      }

      ops.push({
        sub: 'purchaseCharges',
        docId: generateId('pchg'),
        data: {
          legacyId: nextLegacyId(data.purchaseCharges),
          dt,
          supplier: clampStr(supplier, 160),
          invoice: clampStr(invoice, 100),
          discountType,
          discountValue: Number(discountVal || 0),
          discountAmount: totals.discountAmount,
          discountGst: Number(discountGst || 0),
          transport: totals.transp,
          transportGst: Number(transportGst || 0),
          roundOff: totals.rOff,
          total: totals.grand,
          payMode: purchaseType === 'CASH' ? payMode : '',
          payRef: purchaseType === 'CASH' ? clampStr(payRef, 120) : '',
          payNote: purchaseType === 'CASH' ? clampStr(payNote, 240) : '',
        },
      });

      await batchWriteSubdocs(wsId, ops);

      if (editingGrn) {
        const removals: Promise<void>[] = [];
        for (const pid of editingGrn.originalPurchaseIds) {
          removals.push(removeSubdoc(wsId, 'purchases', pid));
        }
        if (editingGrn.originalChargeId) {
          removals.push(removeSubdoc(wsId, 'purchaseCharges', editingGrn.originalChargeId));
        }
        for (const iid of editingGrn.originalDirectIssueIds) {
          removals.push(removeSubdoc(wsId, 'issues', iid));
        }
        await Promise.all(removals);
        try {
          await saveSubdoc(wsId, 'auditLogs', generateId('edit'), {
            kind: 'APPROVAL',
            dt: nowDateTimeStr(),
            user: currentUser,
            approvedBy: currentUser,
            action: 'Edit Purchase GRN',
            detail: `${invoice} (${grnNo}) · ${supplier} · ${formatINR(totals.grand)}`,
            result: 'APPROVED',
          });
        } catch {
          // non-critical audit failure
        }
        notify('success', `Updated Purchase Invoice ${invoice} (${grnNo}) · ${formatINR(totals.grand)}.`);
      } else {
        notify('success', `Saved Purchase Invoice ${invoice} (${grnNo}) · ${formatINR(totals.grand)}.`);
      }

      resetGrnForm();
      await onReload();
    } finally {
      setSavingGrn(false);
    }
  };

  const recentInvoices = useMemo(() => {
    const q = invSearch.trim().toLowerCase();
    return vendorInvoiceGroups(data)
      .filter(
        (g) =>
          !q ||
          g.supplier.toLowerCase().includes(q) ||
          g.invoice.toLowerCase().includes(q) ||
          g.grnNo.toLowerCase().includes(q) ||
          g.lines.some((l) => (l.hsnCode || '').toLowerCase().includes(q))
      )
      .sort((a, b) => (a.dt > b.dt ? -1 : 1))
      .slice(0, 60);
  }, [data, invSearch]);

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

  // ==================== RENDER PURCHASE ORDERS ====================
  if (activeTab === 'purchase_orders') {
    return (
      <div className="space-y-6">
        {confirmDialog}
        <SectionHeader
          title="Purchase Orders (PO)"
          subtitle="Create vendor POs with automatic contract rates, print POs, or convert to Purchase Entry."
        />

        {printPo ? (
          <div className="bg-white border border-slate-300 rounded-lg p-6 space-y-4">
            <div className="flex items-start justify-between border-b border-slate-200 pb-4">
              <div>
                <h2 className="text-lg font-bold text-slate-900">{data.workspace.restaurantName}</h2>
                <p className="text-sm font-semibold text-slate-700">PURCHASE ORDER · {printPo.poNo}</p>
                <p className="text-xs text-slate-500">
                  Date: {printPo.dt} · Expected: {printPo.expectedDate || 'Immediate'}
                  {printPo.linkedReqNos && printPo.linkedReqNos.length > 0
                    ? ` · Requisitions: ${printPo.linkedReqNos.join(', ')}`
                    : ''}
                </p>
              </div>
              <div className="text-right">
                <div className="text-sm font-semibold text-slate-900">Vendor: {printPo.supplier}</div>
                <div className="mt-2 flex gap-2 justify-end no-print">
                  <button type="button" onClick={() => window.print()} className={btnPrimaryCls}>
                    <Printer className="w-4 h-4" /> Print
                  </button>
                  <button type="button" onClick={() => setPrintPo(null)} className={btnSecondaryCls}>
                    Close
                  </button>
                </div>
              </div>
            </div>
            <table className="w-full text-sm text-left border-collapse border border-slate-300">
              <thead className="bg-slate-100 text-xs">
                <tr>
                  <th className="border border-slate-300 px-3 py-2">#</th>
                  <th className="border border-slate-300 px-3 py-2">Item</th>
                  <th className="border border-slate-300 px-3 py-2 text-right">Qty</th>
                  <th className="border border-slate-300 px-3 py-2">UOM</th>
                  <th className="border border-slate-300 px-3 py-2 text-right">Rate</th>
                  <th className="border border-slate-300 px-3 py-2 text-right">GST %</th>
                  <th className="border border-slate-300 px-3 py-2 text-right">Amount</th>
                </tr>
              </thead>
              <tbody>
                {printPo.lines.map((l, idx) => (
                  <tr key={idx}>
                    <td className="border border-slate-300 px-3 py-1.5 num">{idx + 1}</td>
                    <td className="border border-slate-300 px-3 py-1.5">{l.item}</td>
                    <td className="border border-slate-300 px-3 py-1.5 text-right num">{formatQty(l.qty)}</td>
                    <td className="border border-slate-300 px-3 py-1.5">{l.uom}</td>
                    <td className="border border-slate-300 px-3 py-1.5 text-right num">{formatINR(l.rate)}</td>
                    <td className="border border-slate-300 px-3 py-1.5 text-right num">{l.gst || 0}%</td>
                    <td className="border border-slate-300 px-3 py-1.5 text-right num">{formatINR(l.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}

        {/* Requisitions Ready for Purchase Order */}
        <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3 no-print">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <ClipboardList className="w-4 h-4 text-teal-700" />
              Requisitions Ready for PO ({readyRequisitionsForPo.length})
            </div>
            <span className="text-xs text-slate-500">
              Main Kitchen Perishables &amp; Approved Dry Grocery Indents
            </span>
          </div>
          {readyRequisitionsForPo.length === 0 ? (
            <p className="text-xs text-slate-500">
              No pending Main Kitchen Perishable or Approved Dry Grocery requisitions right now. Perishable items require a Main Kitchen requisition before placing a PO.
            </p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5 max-h-52 overflow-y-auto">
              {readyRequisitionsForPo.map((r) => {
                const isMain = isMainKitchenDepartment(r.department);
                const linkedPos = linkedReqPoLookup.get(normKey(r.reqNo)) || [];
                const alreadyInDraft = poLinkedReqNos.includes(r.reqNo);
                const sourceCount = r.sourceReqNos?.length || 0;
                return (
                  <div
                    key={r.id}
                    className="border border-slate-200 rounded-md p-2.5 bg-slate-50/70 flex flex-col justify-between gap-2 text-xs"
                  >
                    <div>
                      <div className="flex items-center justify-between gap-1 flex-wrap">
                        <span className="font-semibold text-slate-900 num">{r.reqNo}</span>
                        <div className="flex items-center gap-1">
                          {sourceCount > 0 ? (
                            <span className="px-1.5 py-0.5 text-[10px] font-semibold rounded border text-amber-800 bg-amber-50 border-amber-200 num">
                              Consolidated ({sourceCount} Dept{sourceCount > 1 ? 's' : ''})
                            </span>
                          ) : null}
                          <span
                            className={`px-1.5 py-0.5 text-[10px] font-semibold rounded border ${
                              isMain
                                ? 'text-emerald-800 bg-emerald-50 border-emerald-200'
                                : 'text-teal-800 bg-teal-50 border-teal-200'
                            }`}
                          >
                            {isMain ? 'Main Kitchen' : r.department}
                          </span>
                        </div>
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5 num">
                        {r.dt} · {r.lines.length} item(s) · {r.status}
                        {r.autoApprovedReason ? ' · Chef/Head' : ''}
                      </div>
                      <div className="text-[11px] text-slate-700 mt-1 line-clamp-2">
                        {r.lines
                          .map(
                            (l) =>
                              `${l.item} (${formatQty(l.requestedQty)} ${l.uom})${
                                l.note ? ` [${l.note}]` : ''
                              }`
                          )
                          .join(', ')}
                      </div>
                      {linkedPos.length > 0 ? (
                        <div className="text-[10px] font-semibold text-sky-700 mt-1 num">
                          PO Placed: {linkedPos.join(', ')}
                        </div>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      onClick={() => loadRequisitionIntoPo(r)}
                      className={alreadyInDraft ? `${btnSecondaryCls} py-1 text-xs` : `${btnPrimaryCls} py-1 text-xs`}
                    >
                      {alreadyInDraft ? 'Loaded in Draft' : 'Load Total into PO'}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-3 gap-6 no-print">
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3.5 h-fit">
            <h2 className="text-sm font-semibold text-slate-900">New Purchase Order</h2>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>PO Date</label>
                <input type="date" className={inputCls} value={poDt} onChange={(e) => setPoDt(e.target.value)} />
              </div>
              <div>
                <label className={labelCls}>Expected Date</label>
                <input type="date" className={inputCls} value={poExpected} onChange={(e) => setPoExpected(e.target.value)} />
              </div>
            </div>
            <div>
              <label className={labelCls}>Vendor *</label>
              <select className={selectCls} value={poSupplier} onChange={(e) => handlePoSupplierChange(e.target.value)}>
                <option value="">Select Vendor</option>
                {sortedVendors.map((v) => (
                  <option key={v.id} value={v.name}>{v.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Item *</label>
              <select className={selectCls} value={poItem} onChange={(e) => handlePoItemSelect(e.target.value)}>
                <option value="">Select Item</option>
                {sortedItems.map((it) => (
                  <option key={it.id} value={it.name}>
                    {it.name} [{itemNatureLabel(classifyItemNature(it, undefined, data.categories))}]
                  </option>
                ))}
              </select>
              {selectedPoItemMissingMainReq ? (
                <p className="text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1 mt-1">
                  Perishable item — no active MAIN KITCHEN Stock Requisition found. Raise a Main Kitchen requisition before saving PO.
                </p>
              ) : null}
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className={labelCls}>Qty</label>
                <input type="number" step="any" className={`${inputCls} num`} value={poQty} onChange={(e) => setPoQty(e.target.value)} />
              </div>
              <div>
                <label className={labelCls}>Rate {poRateSource ? `(${poRateSource})` : ''}</label>
                <input type="number" step="0.01" className={`${inputCls} num`} value={poRate} onChange={(e) => setPoRate(e.target.value)} />
              </div>
              <div>
                <label className={labelCls}>GST %</label>
                <input type="number" step="0.01" className={`${inputCls} num`} value={poGst} onChange={(e) => setPoGst(e.target.value)} />
              </div>
            </div>
            <button type="button" onClick={addPoLine} className={`${btnSecondaryCls} w-full`}>
              <Plus className="w-4 h-4" /> Add Line to PO
            </button>

            {poLinkedReqNos.length > 0 ? (
              <div className="text-xs bg-teal-50 border border-teal-200 text-teal-900 rounded px-2.5 py-1.5 flex items-center justify-between gap-2">
                <span className="num">Linked Reqs: {poLinkedReqNos.join(', ')}</span>
                <button
                  type="button"
                  onClick={() => setPoLinkedReqNos([])}
                  className="text-[11px] underline cursor-pointer"
                >
                  Clear
                </button>
              </div>
            ) : null}

            {poDraftMissingPerishables.length > 0 ? (
              <div className="text-xs bg-red-50 border border-red-200 text-red-800 rounded px-2.5 py-1.5">
                Missing Main Kitchen Requisition for Perishable item(s):{' '}
                <strong>{poDraftMissingPerishables.join(', ')}</strong>
              </div>
            ) : null}

            {poLines.length > 0 ? (
              <div className="border border-slate-200 rounded-md divide-y divide-slate-100 max-h-44 overflow-y-auto">
                {poLines.map((l, idx) => (
                  <div key={idx} className="px-3 py-1.5 flex items-center justify-between text-xs">
                    <span>
                      <strong>{l.item}</strong> · {formatQty(l.qty)} {l.uom} @ {formatINR(l.rate)}
                    </span>
                    <button
                      type="button"
                      onClick={() => setPoLines((prev) => prev.filter((_, i) => i !== idx))}
                      className="text-red-600"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            ) : null}

            <div>
              <label className={labelCls}>Notes</label>
              <input type="text" className={inputCls} value={poNotes} onChange={(e) => setPoNotes(e.target.value)} maxLength={400} />
            </div>
            <button type="button" disabled={savingPo} onClick={() => void handleSavePo()} className={`${btnPrimaryCls} w-full`}>
              Save Purchase Order
            </button>
          </div>

          <div className="xl:col-span-2 bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 text-sm font-semibold text-slate-900">
              Purchase Orders ({data.purchaseOrders.length})
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                  <tr>
                    <th className="px-4 py-2.5">PO No</th>
                    <th className="px-4 py-2.5">Date</th>
                    <th className="px-4 py-2.5">Vendor</th>
                    <th className="px-4 py-2.5">Items</th>
                    <th className="px-4 py-2.5 text-right">Total</th>
                    <th className="px-4 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {[...data.purchaseOrders]
                    .sort((a, b) => (a.dt > b.dt ? -1 : 1))
                    .map((po) => {
                      const tot = po.lines.reduce((s, l) => s + Number(l.amount || 0), 0);
                      return (
                        <tr key={po.id} className="hover:bg-slate-50/70">
                          <td className="px-4 py-2.5 font-semibold num text-slate-900">{po.poNo}</td>
                          <td className="px-4 py-2.5 num text-slate-600">{po.dt}</td>
                          <td className="px-4 py-2.5 text-slate-800">{po.supplier}</td>
                          <td className="px-4 py-2.5 text-xs text-slate-600">
                            <div>{po.lines.length} line(s)</div>
                            {po.linkedReqNos && po.linkedReqNos.length > 0 ? (
                              <div className="text-[11px] text-teal-700 num">
                                Req: {po.linkedReqNos.join(', ')}
                              </div>
                            ) : null}
                          </td>
                          <td className="px-4 py-2.5 text-right num font-semibold">{formatINR(tot)}</td>
                          <td className="px-4 py-2.5 text-right whitespace-nowrap space-x-2">
                            <button
                              type="button"
                              onClick={() => setPrintPo(po)}
                              className="text-xs font-medium text-slate-700 hover:underline cursor-pointer"
                            >
                              Print
                            </button>
                            <button
                              type="button"
                              onClick={() => convertPoToPurchase(po)}
                              className="text-xs font-medium text-teal-700 hover:underline cursor-pointer"
                            >
                              Use in GRN
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setConfirmState({
                                  open: true,
                                  title: 'Delete PO',
                                  message: `Delete Purchase Order ${po.poNo}?`,
                                  onConfirm: async () => {
                                    setConfirmState((s) => ({ ...s, open: false }));
                                    const ok = await requireAdminApproval('Delete PO', po.poNo);
                                    if (!ok) return;
                                    await removeSubdoc(wsId, 'purchaseOrders', po.id);
                                    notify('success', `Deleted ${po.poNo}.`);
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
                      );
                    })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ==================== RENDER PURCHASE ENTRY (GRN) ====================
  return (
    <div className="space-y-6">
      {confirmDialog}
      <SectionHeader
        title="Purchase Entry (GRN)"
        subtitle="Record Credit/Cash vendor invoices with automatic GRN numbering, contract rate lookup, GST, and direct department issue."
      />

      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-5">
        {editingGrn ? (
          <div className="flex flex-wrap items-center justify-between gap-2 bg-amber-50 border border-amber-300 rounded-md px-3.5 py-2.5 text-xs text-amber-950">
            <div>
              <strong>Admin Edit Mode:</strong> Modifying Invoice{' '}
              <strong>{invoice}</strong> ({editingGrn.grnNo || 'GRN'}) — adjust header, quantities, rates, GST, or charges below and click <strong>Update Purchase Invoice</strong>.
            </div>
            <button
              type="button"
              onClick={resetGrnForm}
              className="px-2.5 py-1 rounded border border-amber-400 bg-white text-amber-900 font-medium hover:bg-amber-100 cursor-pointer"
            >
              Cancel Edit
            </button>
          </div>
        ) : dt !== todayStr() || supplier || invoice || cart.length > 0 || lineItem ? (
          <div className="flex flex-wrap items-center justify-between gap-2 pb-1 border-b border-slate-100">
            <span className="text-xs text-slate-500">
              Purchase Date: <strong className="text-slate-700 num">{dt}</strong>
              {supplier ? (
                <>
                  {' '}· Vendor: <strong className="text-slate-700">{supplier}</strong>
                </>
              ) : null}
            </span>
            <button
              type="button"
              onClick={resetGrnForm}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 rounded-md hover:bg-teal-100 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              New / Fresh GRN (Today)
            </button>
          </div>
        ) : null}

        {/* Invoice Header */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
          <div>
            <label className={labelCls}>Purchase Date *</label>
            <input type="date" className={inputCls} value={dt} onChange={(e) => setDt(e.target.value)} />
          </div>
          <div>
            <label className={labelCls}>Vendor *</label>
            <select className={selectCls} value={supplier} onChange={(e) => setSupplier(e.target.value)}>
              <option value="">Select Vendor</option>
              {sortedVendors.map((v) => (
                <option key={v.id} value={v.name}>{v.name}</option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelCls}>Invoice No *</label>
            <input
              type="text"
              className={inputCls}
              value={invoice}
              onChange={(e) => setInvoice(e.target.value)}
              placeholder="INV-2026-01"
              maxLength={100}
            />
          </div>
          <div>
            <label className={labelCls}>Purchase Type</label>
            <select
              className={selectCls}
              value={purchaseType}
              onChange={(e) => setPurchaseType(e.target.value as 'CREDIT' | 'CASH')}
            >
              <option value="CREDIT">CREDIT (Vendor Ledger)</option>
              <option value="CASH">CASH / UPI / BANK</option>
            </select>
          </div>
        </div>

        {purchaseType === 'CASH' ? (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-slate-50 border border-slate-200 rounded-md p-3">
            <div>
              <label className={labelCls}>Cash Payment Mode</label>
              <select className={selectCls} value={payMode} onChange={(e) => setPayMode(e.target.value)}>
                <option value="CASH">CASH</option>
                <option value="UPI">UPI</option>
                <option value="NET BANKING">NET BANKING</option>
                <option value="CARD">CARD</option>
              </select>
            </div>
            <div>
              <label className={labelCls}>UTR / Ref No</label>
              <input type="text" className={inputCls} value={payRef} onChange={(e) => setPayRef(e.target.value)} maxLength={120} />
            </div>
            <div>
              <label className={labelCls}>Payment Note</label>
              <input type="text" className={inputCls} value={payNote} onChange={(e) => setPayNote(e.target.value)} maxLength={240} />
            </div>
          </div>
        ) : null}

        {/* Add Line Form */}
        <div className="border-t border-slate-100 pt-4">
          <div className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-3">
            Add Invoice Line Item
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
            <div className="lg:col-span-2">
              <div className="flex items-center justify-between gap-2 mb-1">
                <label className="text-xs font-medium text-slate-600">Item *</label>
                <button
                  type="button"
                  onClick={openQuickNewItemModal}
                  className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold text-teal-800 bg-teal-50 border border-teal-300 rounded hover:bg-teal-100 cursor-pointer"
                  title="Create & Assign a New Item without losing your current GRN entries"
                >
                  <Plus className="w-3 h-3" />
                  New Item &amp; Assign
                </button>
              </div>
              <select
                className={selectCls}
                value={lineItem}
                onChange={(e) => handleSelectPurchaseItem(e.target.value)}
              >
                <option value="">Select Item</option>
                {vendorFilteredItems.map((it) => {
                  const packDesc =
                    it.packSize && it.packSize !== 'LOOSE'
                      ? `1 ${it.packSize} = ${formatQty(it.packQty)} ${it.packCapacityUom || it.uom}`
                      : `LOOSE (${it.uom})`;
                  return (
                    <option key={it.id} value={it.name}>
                      {it.name} ({it.category}) · {packDesc}
                    </option>
                  );
                })}
                {lineItem &&
                !vendorFilteredItems.some((it) => normKey(it.name) === normKey(lineItem)) ? (
                  <option value={lineItem}>{lineItem}</option>
                ) : null}
              </select>
            </div>
            <div>
              <label className={labelCls}>Purchase UOM</label>
              <select
                className={selectCls}
                value={lineUom}
                onChange={(e) => handlePurchaseUomChange(e.target.value)}
              >
                {UOM_OPTIONS.map((u) => (
                  <option key={u} value={u}>{u}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Pack Size / Conv.</label>
              <div className="flex gap-1.5">
                <input
                  type="number"
                  step="any"
                  min="0.0001"
                  className={`${inputCls} num w-20`}
                  value={linePackQty}
                  onChange={(e) => setLinePackQty(e.target.value)}
                  title="Quantity per Purchase UOM (e.g. 500 or 750)"
                />
                <select
                  className={`${selectCls} w-24`}
                  value={linePackCapacityUom}
                  onChange={(e) => setLinePackCapacityUom(e.target.value)}
                  title="Pack content unit (e.g. ML, G, KG, LTR)"
                >
                  {UOM_OPTIONS.map((u) => (
                    <option key={u} value={u}>{u}</option>
                  ))}
                </select>
              </div>
            </div>
            <div>
              <label className={labelCls}>Qty *</label>
              <input
                type="number"
                step="any"
                className={`${inputCls} num`}
                value={lineQty}
                onChange={(e) => handleQtyChange(e.target.value)}
              />
            </div>
            <div>
              <label className={labelCls}>Rate / UOM (₹)</label>
              <input
                type="number"
                step="0.0001"
                className={`${inputCls} num`}
                value={lineRate}
                onChange={(e) => handleRateChange(e.target.value)}
              />
            </div>
          </div>

          {selectedMasterItem ? (
            (() => {
              const mPackQty = Number(selectedMasterItem.packQty || 1) || 1;
              const mCapUom = selectedMasterItem.packCapacityUom || selectedMasterItem.uom;
              const curPackQty = Number(linePackQty || 1) || 1;
              const isOverridden =
                Math.abs(curPackQty - mPackQty) > 1e-6 ||
                normKey(linePackCapacityUom) !== normKey(mCapUom);
              const qVal = Number(lineQty || 0);
              const previewBase =
                qVal > 0
                  ? packToBaseQty(qVal, curPackQty, linePackCapacityUom, selectedMasterItem.uom)
                  : 0;
              return (
                <div
                  className={`mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-1.5 text-xs ${
                    isOverridden
                      ? 'bg-amber-50 border-amber-200 text-amber-900'
                      : 'bg-teal-50/70 border-teal-100 text-teal-900'
                  }`}
                >
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span>
                      Master Pack:{' '}
                      <strong className="num">
                        {selectedMasterItem.packSize && selectedMasterItem.packSize !== 'LOOSE'
                          ? `1 ${selectedMasterItem.packSize} = ${formatQty(mPackQty)} ${mCapUom}`
                          : `LOOSE (${selectedMasterItem.uom})`}
                      </strong>
                    </span>
                    <span className="text-slate-400">·</span>
                    <span>
                      This GRN:{' '}
                      <strong className="num">
                        1 {lineUom} = {formatQty(curPackQty)} {linePackCapacityUom}
                      </strong>
                    </span>
                    {isOverridden ? (
                      <span className="font-semibold text-amber-800">
                        (Pack Size Updated for this Invoice)
                      </span>
                    ) : null}
                  </div>
                  <div className="num font-medium">
                    {qVal > 0
                      ? `Stock Added: ${formatQty(previewBase)} ${selectedMasterItem.uom}`
                      : `Stock Base Unit: ${selectedMasterItem.uom}`}
                  </div>
                </div>
              );
            })()
          ) : null}

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-2.5 items-end mt-3">
            <div>
              <label className={labelCls}>HSN Code</label>
              <input
                type="text"
                className={`${inputCls} num`}
                value={lineHsn}
                onChange={(e) => setLineHsn(e.target.value)}
                placeholder="e.g. 1006"
                maxLength={30}
              />
            </div>
            <div>
              <label className={labelCls}>Taxable Amount (₹)</label>
              <input
                type="number"
                step="0.01"
                className={`${inputCls} num`}
                value={lineTaxable}
                onChange={(e) => handleTaxableChange(e.target.value)}
              />
            </div>
            <div>
              <label className={labelCls}>GST %</label>
              <input
                type="number"
                step="0.01"
                className={`${inputCls} num`}
                value={lineGst}
                onChange={(e) => setLineGst(e.target.value)}
              />
            </div>
            <div>
              <label className={labelCls}>Brand</label>
              <input
                type="text"
                className={inputCls}
                value={lineBrand}
                onChange={(e) => setLineBrand(e.target.value)}
              />
            </div>
            <div>
              <label className={labelCls}>Expiry Date</label>
              <input
                type="date"
                className={inputCls}
                value={lineExpiry}
                onChange={(e) => setLineExpiry(e.target.value)}
              />
            </div>
            <div>
              <label className={labelCls}>Direct Issue?</label>
              <select
                className={selectCls}
                value={lineDirectIssue}
                onChange={(e) => {
                  const nextVal = e.target.value as 'YES' | 'NO';
                  setLineDirectIssue(nextVal);
                  if (nextVal === 'NO') {
                    setLineDirectDept('');
                  }
                }}
              >
                <option value="NO">NO (Keep in Store)</option>
                <option value="YES">YES (Issue Directly)</option>
              </select>
            </div>
            <div>
              <label className={labelCls}>Direct Dept / Store</label>
              <select
                className={`${selectCls} ${
                  lineDirectIssue !== 'YES' ? 'bg-slate-100 text-slate-400 cursor-not-allowed' : ''
                }`}
                disabled={lineDirectIssue !== 'YES'}
                value={lineDirectIssue === 'YES' ? lineDirectDept : ''}
                onChange={(e) => setLineDirectDept(e.target.value)}
              >
                <option value="">{lineDirectIssue === 'YES' ? 'Select Dept' : ''}</option>
                {sortedDepts.map((d) => (
                  <option key={d.id} value={d.name}>{d.name}</option>
                ))}
              </select>
            </div>
          </div>
          <div className="mt-3 flex justify-end">
            <button type="button" onClick={addPurchaseLine} className={btnPrimaryCls}>
              <Plus className="w-4 h-4" /> Add Line
            </button>
          </div>
        </div>

        {/* Cart Table */}
        {cart.length > 0 ? (
          <div className="border border-slate-200 rounded-md overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                <tr>
                  <th className="px-3 py-2">Item</th>
                  <th className="px-3 py-2">HSN</th>
                  <th className="px-3 py-2 text-right">Qty</th>
                  <th className="px-3 py-2">UOM</th>
                  <th className="px-3 py-2">Pack Size</th>
                  <th className="px-3 py-2 text-right">Rate</th>
                  <th className="px-3 py-2 text-right">GST %</th>
                  <th className="px-3 py-2 text-right">Line Total</th>
                  <th className="px-3 py-2">Direct Issue</th>
                  <th className="px-3 py-2 text-right">Remove</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {cart.map((l, idx) => {
                  const lt = l.qty * l.rate * (1 + l.gst / 100);
                  const itMaster = sortedItems.find((x) => normKey(x.name) === normKey(l.item));
                  const baseStockUnit = itMaster?.uom || l.packCapacityUom || l.uom;
                  const baseAdded = packToBaseQty(l.qty, l.packQty, l.packCapacityUom, baseStockUnit);
                  const updateCartLine = (patch: Partial<DraftPurchaseLine>) => {
                    setCart((prev) =>
                      prev.map((row, rIdx) => {
                        if (rIdx !== idx) return row;
                        const updated = { ...row, ...patch };
                        if (patch.packQty !== undefined || patch.packCapacityUom !== undefined) {
                          const isDirectLoose =
                            normKey(updated.uom) === 'LOOSE' ||
                            (normKey(updated.uom) === normKey(baseStockUnit) &&
                              Math.abs(updated.packQty - 1) < 1e-9 &&
                              normKey(updated.packCapacityUom) === normKey(baseStockUnit));
                          updated.packSize = isDirectLoose ? 'LOOSE' : updated.uom;
                        }
                        if (patch.qty !== undefined && updated.directIssue === 'YES' && updated.directSplits.length === 1) {
                          updated.directSplits = [{ ...updated.directSplits[0], qty: updated.qty }];
                        }
                        return updated;
                      })
                    );
                  };
                  return (
                    <tr key={idx}>
                      <td className="px-3 py-2 font-medium text-slate-900">
                        <div>{l.item}</div>
                        {l.brand ? (
                          <div className="text-[11px] font-normal text-slate-500">{l.brand}</div>
                        ) : null}
                      </td>
                      <td className="px-3 py-2 text-xs num text-slate-600">
                        {editingGrn ? (
                          <input
                            type="text"
                            maxLength={30}
                            className="w-24 px-1.5 py-1 text-xs border border-slate-300 rounded num"
                            value={l.hsnCode}
                            onChange={(e) => updateCartLine({ hsnCode: e.target.value })}
                            placeholder="HSN"
                          />
                        ) : (
                          l.hsnCode || '-'
                        )}
                      </td>
                      <td className="px-3 py-2 text-right num">
                        {editingGrn ? (
                          <input
                            type="number"
                            step="any"
                            min={0.001}
                            className="w-20 px-1.5 py-1 text-right text-xs border border-slate-300 rounded num"
                            value={l.qty}
                            onChange={(e) =>
                              updateCartLine({ qty: Math.max(0, Number(e.target.value || 0)) })
                            }
                          />
                        ) : (
                          formatQty(l.qty)
                        )}
                      </td>
                      <td className="px-3 py-2">{l.uom}</td>
                      <td className="px-3 py-2 text-xs">
                        {editingGrn ? (
                          <div className="flex items-center gap-1">
                            <input
                              type="number"
                              step="any"
                              min={0.0001}
                              className="w-16 px-1.5 py-1 text-right text-xs border border-slate-300 rounded num"
                              value={l.packQty}
                              onChange={(e) =>
                                updateCartLine({
                                  packQty: Math.max(0.0001, Number(e.target.value || 1)),
                                })
                              }
                            />
                            <select
                              className="px-1.5 py-1 text-xs border border-slate-300 rounded bg-white"
                              value={l.packCapacityUom}
                              onChange={(e) =>
                                updateCartLine({ packCapacityUom: e.target.value })
                              }
                            >
                              {UOM_OPTIONS.map((u) => (
                                <option key={u} value={u}>{u}</option>
                              ))}
                            </select>
                          </div>
                        ) : (
                          <div>
                            <div className="font-medium text-slate-800 num">
                              {l.packSize === 'LOOSE' && normKey(l.uom) === normKey(l.packCapacityUom)
                                ? `LOOSE (${l.uom})`
                                : `1 ${l.uom} = ${formatQty(l.packQty)} ${l.packCapacityUom}`}
                            </div>
                            <div className="text-[11px] text-slate-500 num">
                              Total: {formatQty(baseAdded)} {baseStockUnit}
                            </div>
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2 text-right num">
                        {editingGrn ? (
                          <input
                            type="number"
                            step="0.0001"
                            min={0}
                            className="w-24 px-1.5 py-1 text-right text-xs border border-slate-300 rounded num"
                            value={l.rate}
                            onChange={(e) =>
                              updateCartLine({ rate: Math.max(0, Number(e.target.value || 0)) })
                            }
                          />
                        ) : (
                          formatINR(l.rate)
                        )}
                      </td>
                      <td className="px-3 py-2 text-right num">
                        {editingGrn ? (
                          <input
                            type="number"
                            step="0.01"
                            min={0}
                            max={100}
                            className="w-16 px-1.5 py-1 text-right text-xs border border-slate-300 rounded num"
                            value={l.gst}
                            onChange={(e) =>
                              updateCartLine({
                                gst: Math.min(100, Math.max(0, Number(e.target.value || 0))),
                              })
                            }
                          />
                        ) : (
                          `${l.gst}%`
                        )}
                      </td>
                      <td className="px-3 py-2 text-right num font-semibold">{formatINR(lt)}</td>
                      <td className="px-3 py-2 text-xs text-slate-600">
                        {l.directIssue === 'YES'
                          ? l.directSplits.map((s) => `${s.department} (${s.qty})`).join(', ')
                          : 'Store'}
                      </td>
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

            {/* Invoice Charges & Grand Total */}
            <div className="bg-slate-50 p-4 border-t border-slate-200 grid grid-cols-2 sm:grid-cols-6 gap-3 items-end">
              <div>
                <label className={labelCls}>Discount Type</label>
                <select
                  className={selectCls}
                  value={discountType}
                  onChange={(e) => setDiscountType(e.target.value as 'AMOUNT' | 'PERCENT')}
                >
                  <option value="AMOUNT">₹ Amount</option>
                  <option value="PERCENT">% Percent</option>
                </select>
              </div>
              <div>
                <label className={labelCls}>Discount Value</label>
                <input type="number" step="0.01" className={`${inputCls} num`} value={discountVal} onChange={(e) => setDiscountVal(e.target.value)} />
              </div>
              <div>
                <label className={labelCls}>Discount GST %</label>
                <input type="number" step="0.01" className={`${inputCls} num`} value={discountGst} onChange={(e) => setDiscountGst(e.target.value)} />
              </div>
              <div>
                <label className={labelCls}>Transport (₹)</label>
                <input type="number" step="0.01" className={`${inputCls} num`} value={transport} onChange={(e) => setTransport(e.target.value)} />
              </div>
              <div>
                <label className={labelCls}>Transport GST %</label>
                <input type="number" step="0.01" className={`${inputCls} num`} value={transportGst} onChange={(e) => setTransportGst(e.target.value)} />
              </div>
              <div>
                <label className={labelCls}>Round Off (₹)</label>
                <input type="number" step="0.01" className={`${inputCls} num`} value={roundOff} onChange={(e) => setRoundOff(e.target.value)} />
              </div>
            </div>

            <div className="px-4 py-3 bg-white border-t border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="text-xs text-slate-600 space-x-3">
                <span>Items: <strong className="num">{formatINR(totals.subtotal)}</strong></span>
                <span>Discount: <strong className="num">{formatINR(totals.discountAmount)}</strong></span>
                <span>Net GST: <strong className="num">{formatINR(totals.netGst + totals.tGstAmt)}</strong></span>
                <span className="text-sm text-slate-900">
                  Grand Total: <strong className="num text-teal-800">{formatINR(totals.grand)}</strong>
                </span>
              </div>
              <div className="flex items-center gap-2">
                {editingGrn ? (
                  <button type="button" onClick={resetGrnForm} className={btnSecondaryCls}>
                    Cancel Edit
                  </button>
                ) : null}
                <button
                  type="button"
                  disabled={savingGrn}
                  onClick={() => void handleSavePurchaseInvoice()}
                  className={btnPrimaryCls}
                >
                  <CheckCircle2 className="w-4 h-4" />
                  {savingGrn
                    ? editingGrn
                      ? 'Updating GRN...'
                      : 'Saving GRN...'
                    : editingGrn
                    ? 'Update Purchase Invoice (GRN)'
                    : 'Save Purchase Invoice (GRN)'}
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </div>

      {/* Saved Invoices Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <span className="text-sm font-semibold text-slate-900">Recent Purchase Invoices</span>
          <input
            type="text"
            className={`${inputCls} sm:w-64`}
            value={invSearch}
            onChange={(e) => setInvSearch(e.target.value)}
            placeholder="Filter by vendor, invoice, GRN..."
          />
        </div>
        <div className="overflow-x-auto max-h-96">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600 sticky top-0">
              <tr>
                <th className="px-4 py-2.5">Date</th>
                <th className="px-4 py-2.5">GRN No</th>
                <th className="px-4 py-2.5">Invoice</th>
                <th className="px-4 py-2.5">Vendor</th>
                <th className="px-4 py-2.5">Type</th>
                <th className="px-4 py-2.5 text-right">Lines</th>
                <th className="px-4 py-2.5 text-right">Total</th>
                <th className="px-4 py-2.5 text-right">{isAdmin ? 'Actions' : 'Delete'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {recentInvoices.map((g, i) => (
                <tr key={i} className="hover:bg-slate-50/70">
                  <td className="px-4 py-2 num text-slate-600">{g.dt}</td>
                  <td className="px-4 py-2 num font-medium text-slate-800">{g.grnNo || '-'}</td>
                  <td className="px-4 py-2 font-medium text-slate-900">{g.invoice}</td>
                  <td className="px-4 py-2 text-slate-700">{g.supplier}</td>
                  <td className="px-4 py-2 text-xs font-medium">{g.purchaseType}</td>
                  <td className="px-4 py-2 text-right num">{g.lines.length}</td>
                  <td className="px-4 py-2 text-right num font-semibold">{formatINR(g.total)}</td>
                  <td className="px-4 py-2 text-right whitespace-nowrap space-x-2">
                    {isAdmin ? (
                      <button
                        type="button"
                        onClick={() => startEditGrn(g)}
                        title="Edit Purchase GRN (Admin Only)"
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 rounded-md hover:bg-teal-100 cursor-pointer"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        Edit
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() =>
                        setConfirmState({
                          open: true,
                          title: 'Delete Purchase Invoice',
                          message: `Delete invoice ${g.invoice} (${g.supplier}) with ${g.lines.length} line(s)?`,
                          onConfirm: async () => {
                            setConfirmState((s) => ({ ...s, open: false }));
                            const lineIds = new Set(g.lines.map((l) => l.id));
                            const linkedDirectIssues = g.grnNo
                              ? data.issues.filter(
                                  (iss) =>
                                    iss.issueNo === g.grnNo &&
                                    (iss.note || '').toLowerCase().includes('direct issue')
                                )
                              : [];
                            const linkedIssueIds = new Set(linkedDirectIssues.map((i) => i.id));
                            const simData = {
                              ...data,
                              purchases: data.purchases.filter((p) => !lineIds.has(p.id)),
                              issues: data.issues.filter((iss) => !linkedIssueIds.has(iss.id)),
                            };
                            const distinctItems = Array.from(new Set(g.lines.map((l) => l.item)));
                            for (const itemName of distinctItems) {
                              const beforeSum = computeItemStockSummary(itemName, data);
                              const simSum = computeItemStockSummary(itemName, simData);
                              if (simSum.closing < -1e-6 && simSum.closing < beforeSum.closing - 1e-6) {
                                const itMaster = sortedItems.find((x) => normKey(x.name) === normKey(itemName));
                                notify(
                                  'error',
                                  `Cannot delete invoice ${g.invoice}: ${itemName} stock has already been issued/consumed (would drop closing stock to ${formatQty(simSum.closing)} ${itMaster?.uom || ''}). Delete related Stock Out entries first.`
                                );
                                return;
                              }
                            }
                            const ok = await requireAdminApproval('Delete Purchase Invoice', `${g.invoice} · ${g.supplier}`);
                            if (!ok) return;
                            for (const l of g.lines) {
                              await removeSubdoc(wsId, 'purchases', l.id);
                            }
                            for (const iss of linkedDirectIssues) {
                              await removeSubdoc(wsId, 'issues', iss.id);
                            }
                            if (g.charge) await removeSubdoc(wsId, 'purchaseCharges', g.charge.id);
                            notify('success', `Deleted invoice ${g.invoice}.`);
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

      {quickItemOpen ? (
        <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-[2px] flex items-center justify-center p-4 no-print">
          <div className="bg-white border border-slate-200 rounded-xl shadow-2xl max-w-2xl w-full max-h-[92vh] flex flex-col overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 bg-gradient-to-r from-teal-50 via-white to-amber-50 flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Create &amp; Assign New Item (In Current GRN)
                </h3>
                <p className="text-xs text-slate-600 mt-0.5">
                  Your current GRN Date, Vendor, Invoice &amp; Cart lines will stay intact and this new item will be ready to add immediately.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setQuickItemOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
                aria-label="Close new item modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={(e) => void handleSaveQuickNewItem(e)} className="overflow-y-auto p-5 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="sm:col-span-2">
                  <label className={labelCls}>Item Name *</label>
                  <input
                    type="text"
                    required
                    autoFocus
                    className={inputCls}
                    value={niName}
                    onChange={(e) => setNiName(e.target.value)}
                    placeholder="e.g. SAFFRON STRANDS 1G"
                    maxLength={180}
                  />
                </div>

                <div>
                  <label className={labelCls}>Category *</label>
                  <select
                    className={selectCls}
                    value={niCategory}
                    onChange={(e) => {
                      setNiCategory(e.target.value);
                      setNiSubCategory('');
                    }}
                  >
                    <option value="">Select Category</option>
                    {sortedCats.map((c) => (
                      <option key={c.id} value={c.name}>
                        {c.parentCategory ? `${c.parentCategory} → ${c.name}` : c.name}
                      </option>
                    ))}
                    <option value="__NEW__">+ Create New Category...</option>
                  </select>
                  {niCategory === '__NEW__' ? (
                    <input
                      type="text"
                      className={`${inputCls} mt-1.5`}
                      value={niNewCategoryName}
                      onChange={(e) => setNiNewCategoryName(e.target.value)}
                      placeholder="Enter new category name"
                      maxLength={120}
                    />
                  ) : null}
                </div>

                <div>
                  <label className={labelCls}>Sub-Category (Level 2)</label>
                  <input
                    type="text"
                    list="quick-item-subcat-list"
                    className={inputCls}
                    value={niSubCategory}
                    onChange={(e) => setNiSubCategory(e.target.value)}
                    placeholder="e.g. GROCERY, SPICES"
                    maxLength={120}
                  />
                  <datalist id="quick-item-subcat-list">
                    {quickSubCategorySuggestions.map((sc) => (
                      <option key={sc} value={sc} />
                    ))}
                  </datalist>
                </div>

                <div className="sm:col-span-2">
                  <label className={labelCls}>Requisition / PO Classification</label>
                  <select
                    className={selectCls}
                    value={niNature}
                    onChange={(e) => setNiNature(e.target.value as '' | ItemNature)}
                  >
                    <option value="">
                      Auto from Category (
                      {itemNatureLabel(
                        classifyItemNature(
                          { category: quickEffectiveCategory, subCategory: niSubCategory },
                          undefined,
                          data.categories
                        )
                      )}
                      )
                    </option>
                    <option value="DRY_GROCERY">Non-Perishable / Provisions</option>
                    <option value="PERISHABLE">Perishable (Main Kitchen Requisition)</option>
                    <option value="GENERAL">General / Non-Kitchen</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                <div>
                  <label className={labelCls}>Purchase UOM</label>
                  <select
                    className={selectCls}
                    value={niPackSize}
                    onChange={(e) => setNiPackSize(e.target.value)}
                  >
                    {PACK_TYPES.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className={labelCls}>Conv. Qty</label>
                  <input
                    type="number"
                    step="any"
                    min="0.0001"
                    className={`${inputCls} num`}
                    value={niPackQty}
                    onChange={(e) => setNiPackQty(e.target.value)}
                  />
                </div>
                <div>
                  <label className={labelCls}>Stock Base UOM *</label>
                  <select
                    className={selectCls}
                    value={niUom}
                    onChange={(e) => {
                      setNiUom(e.target.value);
                      setNiPackCapUom(e.target.value);
                    }}
                  >
                    {UOM_OPTIONS.map((u) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className={labelCls}>Brand</label>
                  <input
                    type="text"
                    className={inputCls}
                    value={niBrand}
                    onChange={(e) => setNiBrand(e.target.value)}
                    placeholder="Optional"
                    maxLength={120}
                  />
                </div>
                <div>
                  <label className={labelCls}>HSN Code</label>
                  <input
                    type="text"
                    className={`${inputCls} num`}
                    value={niHsn}
                    onChange={(e) => setNiHsn(e.target.value)}
                    placeholder="e.g. 0910"
                    maxLength={30}
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className={labelCls}>GST %</label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      max="100"
                      className={`${inputCls} num`}
                      value={niGst}
                      onChange={(e) => setNiGst(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Min Stock</label>
                    <input
                      type="number"
                      step="any"
                      min="0"
                      className={`${inputCls} num`}
                      value={niMinStock}
                      onChange={(e) => setNiMinStock(e.target.value)}
                    />
                  </div>
                </div>
              </div>

              <div className="text-xs text-teal-800 bg-teal-50/70 border border-teal-100 rounded px-3 py-1.5 num">
                Conversion: <strong>1 {niPackSize} = {niPackQty || 1} {niPackCapUom || niUom}</strong> (Stock tracked in {niUom})
              </div>

              {/* Item Assignment Section inside Create */}
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-3">
                <div className="text-xs font-bold uppercase tracking-wider text-slate-700">
                  Assign Item (Department, Vendor &amp; Rate)
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className={labelCls}>Assign to Department</label>
                    <select
                      className={selectCls}
                      value={niDepartment}
                      onChange={(e) => setNiDepartment(e.target.value)}
                    >
                      <option value="">Any / Shared (All Departments)</option>
                      {sortedDepts.map((d) => (
                        <option key={d.id} value={d.name}>
                          {d.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className={labelCls}>Assign Primary Vendor</label>
                    <select
                      className={selectCls}
                      value={niPrimaryVendor}
                      onChange={(e) => setNiPrimaryVendor(e.target.value)}
                    >
                      <option value="">Select Vendor (Optional)</option>
                      {sortedVendors.map((v) => (
                        <option key={v.id} value={v.name}>
                          {v.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  {niPrimaryVendor ? (
                    <>
                      <div>
                        <label className={labelCls}>Vendor Item Code (Optional)</label>
                        <input
                          type="text"
                          className={inputCls}
                          value={niVendorCode}
                          onChange={(e) => setNiVendorCode(e.target.value)}
                          placeholder="e.g. SKU-102"
                          maxLength={80}
                        />
                      </div>
                      <div>
                        <label className={labelCls}>Contract Rate / UOM (₹ Optional)</label>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          className={`${inputCls} num`}
                          value={niContractRate}
                          onChange={(e) => setNiContractRate(e.target.value)}
                          placeholder="Auto-fills GRN rate"
                        />
                      </div>
                    </>
                  ) : null}
                </div>

                {sortedVendors.length > 1 ? (
                  <div>
                    <label className={labelCls}>Also Assign to Additional Vendors (Optional)</label>
                    <div className="max-h-24 overflow-y-auto bg-white border border-slate-200 rounded p-2 grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                      {sortedVendors
                        .filter((v) => normKey(v.name) !== normKey(niPrimaryVendor))
                        .map((v) => {
                          const checked = niExtraVendors.includes(v.name);
                          return (
                            <label
                              key={v.id}
                              className="flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer truncate"
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={(e) =>
                                  setNiExtraVendors((prev) =>
                                    e.target.checked
                                      ? [...prev, v.name]
                                      : prev.filter((x) => x !== v.name)
                                  )
                                }
                              />
                              <span className="truncate">{v.name}</span>
                            </label>
                          );
                        })}
                    </div>
                  </div>
                ) : null}

                <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-5 text-xs text-slate-700 pt-0.5">
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={niSyncVendorCat}
                      onChange={(e) => setNiSyncVendorCat(e.target.checked)}
                    />
                    Include this category in assigned vendor(s) filter
                  </label>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={niAutoSelectGrn}
                      onChange={(e) => setNiAutoSelectGrn(e.target.checked)}
                    />
                    Auto-select in current GRN line after save
                  </label>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setQuickItemOpen(false)}
                  className={btnSecondaryCls}
                >
                  Cancel
                </button>
                <button type="submit" disabled={savingQuickItem} className={btnPrimaryCls}>
                  <Plus className="w-4 h-4" />
                  {savingQuickItem ? 'Creating & Assigning...' : 'Create, Assign & Return to GRN'}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </div>
  );
}
