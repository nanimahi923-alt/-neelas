import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ClipboardList,
  Copy,
  CreditCard,
  Edit3,
  FileUp,
  Link2,
  Mail,
  MessageCircle,
  Plus,
  Printer,
  RotateCcw,
  Send,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import type {
  ItemDoc,
  ItemVendorDoc,
  PurchaseOrderDoc,
  PurchaseOrderLine,
  StockRequisitionDoc,
  SupplierDoc,
  TabKey,
  WorkspaceData,
} from '../types/inventory';
import { PACK_TYPES, UOM_OPTIONS } from '../types/inventory';
import { batchDeleteSubdocs, batchWriteSubdocs, clampStr, removeSubdoc, saveSubdoc } from '../services/firestoreService';
import {
  collectItemBrands,
  computeItemStockSummary,
  formatINR,
  formatQty,
  generateId,
  issueBaseQty,
  nextLegacyId,
  nextSequenceNo,
  normKey,
  nowDateTimeStr,
  nowTimeHm,
  packToBaseQty,
  parseBrandTokens,
  resolveReqLineMeasure,
  sanitizeDocId,
  todayStr,
  vendorInvoiceGroups,
} from '../utils/fifo';
import { buildWhatsappHref } from '../utils/nonMovingAlerts';
import {
  classifyItemNature,
  hasPendingMandatoryApprovals,
  isExpenseCategoryName,
  isMainKitchenDepartment,
  itemNatureLabel,
  resolveStandardCategoryTarget,
  STANDARD_HOTEL_TAXONOMY,
  STANDARD_PRIMARY_CATEGORIES,
  STANDARD_SUBCAT_LOOKUP,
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
import {
  matchesMultiWordQuery,
  rankItemMatches,
  SearchableItemSelect,
} from './SearchableItemSelect';
import { InvoiceUploadModal, type InvoiceApplyPayload } from './InvoiceUploadModal';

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

function extractReadableError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || 'Operation failed.');
  try {
    const parsed = JSON.parse(raw) as { error?: string; path?: string };
    if (parsed && typeof parsed.error === 'string' && parsed.error.trim()) {
      return parsed.path ? `${parsed.error} (${parsed.path})` : parsed.error;
    }
  } catch {
    // not JSON
  }
  return raw;
}

export function PurchaseView({
  activeTab,
  data,
  isAdmin = false,
  canEditGrnPaymentMode = false,
  canRaisePo = true,
  currentUser = 'ADMIN',
  pendingReqForPo = null,
  onClearPendingReqForPo,
  requireAdminApproval,
  notify,
  onReload,
}: {
  activeTab: TabKey;
  data: WorkspaceData;
  isAdmin?: boolean;
  canEditGrnPaymentMode?: boolean;
  canRaisePo?: boolean;
  currentUser?: string;
  pendingReqForPo?: StockRequisitionDoc | null;
  onClearPendingReqForPo?: () => void;
  requireAdminApproval: (action: string, detail?: string) => Promise<boolean>;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
  onReload: () => Promise<void>;
}) {
  const wsId = data.workspace.workspaceId;
  const today = todayStr();
  const hasGrnPaymentEditAccess = isAdmin || canEditGrnPaymentMode;

  const [localCreatedItems, setLocalCreatedItems] = useState<ItemDoc[]>([]);
  const [localCreatedVendors, setLocalCreatedVendors] = useState<SupplierDoc[]>([]);
  const [localCreatedMappings, setLocalCreatedMappings] = useState<ItemVendorDoc[]>([]);
  const [localRemovedMappingIds, setLocalRemovedMappingIds] = useState<string[]>([]);

  const sortedVendors = useMemo(() => {
    const byKey = new Map<string, SupplierDoc>();
    for (const v of data.suppliers) byKey.set(normKey(v.name), v);
    for (const v of localCreatedVendors) {
      if (!byKey.has(normKey(v.name))) byKey.set(normKey(v.name), v);
    }
    return Array.from(byKey.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [data.suppliers, localCreatedVendors]);

  const sortedItems = useMemo(() => {
    const byKey = new Map<string, ItemDoc>();
    for (const it of data.items) byKey.set(normKey(it.name), it);
    for (const it of localCreatedItems) {
      if (!byKey.has(normKey(it.name))) byKey.set(normKey(it.name), it);
    }
    return Array.from(byKey.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [data.items, localCreatedItems]);

  const effectiveItemVendors = useMemo(() => {
    const removedSet = new Set(localRemovedMappingIds);
    const byPair = new Map<string, ItemVendorDoc>();
    for (const iv of data.itemVendors) {
      if (removedSet.has(iv.id)) continue;
      byPair.set(`${normKey(iv.item)}__${normKey(iv.vendor)}`, iv);
    }
    for (const iv of localCreatedMappings) {
      if (removedSet.has(iv.id)) continue;
      byPair.set(`${normKey(iv.item)}__${normKey(iv.vendor)}`, iv);
    }
    return Array.from(byPair.values());
  }, [data.itemVendors, localCreatedMappings, localRemovedMappingIds]);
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
  const [poBrand, setPoBrand] = useState('');
  const [poLineVendor, setPoLineVendor] = useState('');
  const [poQty, setPoQty] = useState('');
  const [poRate, setPoRate] = useState('');
  const [poGst, setPoGst] = useState('0');
  const [poRateSource, setPoRateSource] = useState('');
  const [poLines, setPoLines] = useState<PurchaseOrderLine[]>([]);
  const [poLinkedReqNos, setPoLinkedReqNos] = useState<string[]>([]);
  const [poDispatchChannel, setPoDispatchChannel] = useState<'WHATSAPP' | 'EMAIL' | 'BOTH' | 'NONE'>('WHATSAPP');
  const [poDispatchResult, setPoDispatchResult] = useState<{
    pos: PurchaseOrderDoc[];
    channel: 'WHATSAPP' | 'EMAIL' | 'BOTH' | 'NONE';
  } | null>(null);
  const [poCopiedKey, setPoCopiedKey] = useState('');
  const [savingPo, setSavingPo] = useState(false);
  const [printPo, setPrintPo] = useState<PurchaseOrderDoc | null>(null);

  // ==================== PURCHASE ENTRY STATE ====================
  const [dt, setDt] = useState(today);
  const [supplier, setSupplier] = useState('');
  const [invoice, setInvoice] = useState('');
  const [purchaseType, setPurchaseType] = useState<'CREDIT' | 'CASH'>('CREDIT');
  const [payMode, setPayMode] = useState('CASH');
  const [payDate, setPayDate] = useState(today);
  const [payTime, setPayTime] = useState(() => nowTimeHm());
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
  const [lineDirectIssue, setLineDirectIssue] = useState<'YES' | 'NO' | 'SPLIT'>('NO');
  const [lineDirectDept, setLineDirectDept] = useState('');
  const [lineDirectSplits, setLineDirectSplits] = useState<
    { department: string; qty: string }[]
  >([{ department: '', qty: '' }]);
  const [splitModalIdx, setSplitModalIdx] = useState<number | null>(null);
  const [splitModalRows, setSplitModalRows] = useState<{ department: string; qty: string }[]>([]);

  const [cart, setCart] = useState<DraftPurchaseLine[]>([]);
  const [cartBulkDept, setCartBulkDept] = useState('');
  const [grnLinkedReqs, setGrnLinkedReqs] = useState<
    { id: string; reqNo: string; department: string }[]
  >([]);
  const [discountType, setDiscountType] = useState<'AMOUNT' | 'PERCENT'>('AMOUNT');
  const [discountVal, setDiscountVal] = useState('0');
  const [discountGst, setDiscountGst] = useState('0');
  const [transport, setTransport] = useState('0');
  const [transportGst, setTransportGst] = useState('0');
  const [roundOff, setRoundOff] = useState('0');
  const [savingGrn, setSavingGrn] = useState(false);
  const [invSearch, setInvSearch] = useState('');
  const [poVisibleLimit, setPoVisibleLimit] = useState(80);
  const [bulkVisibleLimit, setBulkVisibleLimit] = useState(80);
  const [editingGrn, setEditingGrn] = useState<{
    grnNo: string;
    originalPurchaseIds: string[];
    originalChargeId?: string;
    originalDirectIssueIds: string[];
  } | null>(null);
  const [payEditTarget, setPayEditTarget] = useState<
    ReturnType<typeof vendorInvoiceGroups>[number] | null
  >(null);
  const [editPayPurchaseType, setEditPayPurchaseType] = useState<'CREDIT' | 'CASH'>('CREDIT');
  const [editPayMode, setEditPayMode] = useState('CASH');
  const [editPayDate, setEditPayDate] = useState('');
  const [editPayTime, setEditPayTime] = useState('');
  const [editPayRef, setEditPayRef] = useState('');
  const [editPayNote, setEditPayNote] = useState('');
  const [savingPayEdit, setSavingPayEdit] = useState(false);

  const duplicateGrnMatch = useMemo(() => {
    const supK = normKey(supplier);
    const invK = String(invoice || '').trim().replace(/\s+/g, '').toUpperCase();
    if (!supK || !invK) return null;
    const origIdSet = new Set(editingGrn?.originalPurchaseIds || []);
    const matches = data.purchases.filter(
      (p) =>
        !origIdSet.has(p.id) &&
        normKey(p.supplier) === supK &&
        String(p.invoice || '').trim().replace(/\s+/g, '').toUpperCase() === invK
    );
    if (matches.length === 0) return null;
    const first = matches[0];
    return {
      grnNo: first.grnNo || '',
      dt: first.dt || '',
      invoice: first.invoice || invoice.trim(),
      supplier: first.supplier || supplier,
      lineCount: matches.length,
    };
  }, [supplier, invoice, data.purchases, editingGrn]);

  // ==================== IN-GRN MULTI-ITEM BULK ADD & REQUISITION LOADER ====================
  const [bulkAddOpen, setBulkAddOpen] = useState(false);
  const [bulkSearch, setBulkSearch] = useState('');
  const [bulkCatFilter, setBulkCatFilter] = useState('');
  const [bulkVendorOnly, setBulkVendorOnly] = useState(false);
  const [bulkDirectIssue, setBulkDirectIssue] = useState<'YES' | 'NO'>('NO');
  const [bulkDirectDept, setBulkDirectDept] = useState('');
  const [bulkDrafts, setBulkDrafts] = useState<
    Record<string, { qty: string; rate: string; gst: string; uom: string }>
  >({});

  const [reqLoadOpen, setReqLoadOpen] = useState(false);
  const [reqLoadSearch, setReqLoadSearch] = useState('');
  const [reqLoadAutoDirect, setReqLoadAutoDirect] = useState(true);
  const [invoiceUploadOpen, setInvoiceUploadOpen] = useState(false);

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

  const quickPrimaryCategories = useMemo(() => {
    const order = ['PERISHABLE', 'PROVISION', 'EXPENSES'];
    const map = new Map<string, string>();
    for (const grp of STANDARD_HOTEL_TAXONOMY) {
      map.set(normKey(grp.primaryName), grp.primaryName);
    }
    for (const c of sortedCats) {
      if (!c.parentCategory && !STANDARD_SUBCAT_LOOKUP.has(normKey(c.name))) {
        map.set(normKey(c.name), c.name);
      } else if (c.parentCategory) {
        map.set(normKey(c.parentCategory), c.parentCategory);
      }
    }
    return Array.from(map.values()).sort((a, b) => {
      const ia = order.indexOf(normKey(a));
      const ib = order.indexOf(normKey(b));
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.localeCompare(b);
    });
  }, [sortedCats]);

  const quickSubCategoryOptionsFor = (mainCatName: string) => {
    const catKey = normKey(mainCatName);
    const out = new Set<string>();
    for (const grp of STANDARD_HOTEL_TAXONOMY) {
      if (!catKey || normKey(grp.primaryName) === catKey) {
        for (const sub of grp.subCategories) {
          out.add(sub.name);
        }
      }
    }
    for (const c of sortedCats) {
      const ck = normKey(c.name);
      if (STANDARD_PRIMARY_CATEGORIES.has(ck)) continue;
      if (c.parentCategory && (!catKey || normKey(c.parentCategory) === catKey)) {
        out.add(c.name);
      }
    }
    return Array.from(out).sort((a, b) => a.localeCompare(b));
  };

  const quickSubCategorySuggestions = useMemo(
    () => quickSubCategoryOptionsFor(quickEffectiveCategory),
    [sortedCats, quickEffectiveCategory]
  );

  const allSubCategoryFilterOptions = useMemo(
    () => quickSubCategoryOptionsFor(''),
    [sortedCats]
  );

  // ==================== IN-GRN QUICK CREATE VENDOR & MAP ITEMS ====================
  const [quickVendorOpen, setQuickVendorOpen] = useState(false);
  const [nvName, setNvName] = useState('');
  const [nvPhone, setNvPhone] = useState('');
  const [nvEmail, setNvEmail] = useState('');
  const [nvOpenBal, setNvOpenBal] = useState('0');
  const [nvOpenDate, setNvOpenDate] = useState(todayStr());
  const [nvCats, setNvCats] = useState<string[]>([]);
  const [nvMappedItems, setNvMappedItems] = useState<string[]>([]);
  const [nvItemSearch, setNvItemSearch] = useState('');
  const [nvAutoSelectGrn, setNvAutoSelectGrn] = useState(true);
  const [savingQuickVendor, setSavingQuickVendor] = useState(false);

  const openQuickNewVendorModal = () => {
    setNvName('');
    setNvPhone('');
    setNvEmail('');
    setNvOpenBal('0');
    setNvOpenDate(todayStr());
    setNvCats([]);
    setNvMappedItems(lineItem ? [lineItem] : []);
    setNvItemSearch('');
    setNvAutoSelectGrn(true);
    setQuickVendorOpen(true);
  };

  const nvFilteredItems = useMemo(() => {
    return rankItemMatches(sortedItems, nvItemSearch, (it) => [
      it.category,
      it.subCategory,
      it.brand,
      it.hsnCode,
    ]);
  }, [sortedItems, nvItemSearch]);

  const handleSaveQuickNewVendor = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = clampStr(nvName, 160);
    if (!cleanName) {
      notify('error', 'Vendor Name is required.');
      return;
    }
    if (sortedVendors.some((v) => normKey(v.name) === normKey(cleanName))) {
      notify('error', `Vendor "${cleanName}" already exists in Vendor Master.`);
      return;
    }
    const openBal = Number(nvOpenBal || 0);
    if (!Number.isFinite(openBal)) {
      notify('error', 'Opening balance must be a valid number.');
      return;
    }

    setSavingQuickVendor(true);
    try {
      const supDocId = sanitizeDocId(`sup_${normKey(cleanName)}`);
      const cleanCats = Array.from(new Set(nvCats.map((c) => c.trim()).filter(Boolean))).slice(0, 50);
      const ops: {
        sub: 'suppliers' | 'itemVendors';
        docId: string;
        data: Record<string, unknown>;
      }[] = [
        {
          sub: 'suppliers',
          docId: supDocId,
          data: {
            legacyId: nextLegacyId(data.suppliers),
            name: cleanName,
            phone: clampStr(nvPhone, 40),
            email: clampStr(nvEmail, 160),
            openingBalance: openBal,
            openingDate: clampStr(nvOpenDate, 20),
            categories: cleanCats,
          },
        },
      ];

      let ivLeg = nextLegacyId(data.itemVendors);
      const createdMappings: ItemVendorDoc[] = [];
      const uniqueItems = Array.from(
        new Set(nvMappedItems.map((n) => n.trim()).filter(Boolean))
      );
      for (const itemName of uniqueItems) {
        const it = sortedItems.find((x) => normKey(x.name) === normKey(itemName));
        const variation =
          it && it.packSize && it.packSize !== 'LOOSE'
            ? `1 ${it.packSize} = ${formatQty(it.packQty)} ${it.packCapacityUom || it.uom}`
            : `LOOSE (${it?.uom || 'NOS'})`;
        const ivId = generateId('iv');
        const ivPayload: Record<string, unknown> = {
          legacyId: ivLeg++,
          item: itemName,
          vendor: cleanName,
          brand: clampStr(it?.brand || '', 120),
          variation,
          vendorItemCode: '',
        };
        ops.push({ sub: 'itemVendors', docId: ivId, data: ivPayload });
        createdMappings.push({
          id: ivId,
          workspaceId: wsId,
          item: itemName,
          vendor: cleanName,
          brand: clampStr(it?.brand || '', 120),
          variation,
          vendorItemCode: '',
        });
      }

      await batchWriteSubdocs(wsId, ops);

      const newVendorLocal: SupplierDoc = {
        id: supDocId,
        workspaceId: wsId,
        name: cleanName,
        phone: clampStr(nvPhone, 40),
        email: clampStr(nvEmail, 160),
        openingBalance: openBal,
        openingDate: clampStr(nvOpenDate, 20),
        categories: cleanCats,
      };
      setLocalCreatedVendors((prev) => [
        ...prev.filter((v) => normKey(v.name) !== normKey(cleanName)),
        newVendorLocal,
      ]);
      if (createdMappings.length > 0) {
        setLocalCreatedMappings((prev) => [...prev, ...createdMappings]);
      }

      setQuickVendorOpen(false);
      await onReload();

      if (nvAutoSelectGrn) {
        setSupplier(cleanName);
        if (lineItem) {
          const contract = findContractRate(cleanName, lineItem, dt);
          if (contract) {
            setLineRate(String(contract.rate));
            const qVal = Number(lineQty || 0);
            if (qVal > 0) setLineTaxable((qVal * contract.rate).toFixed(2));
          }
        }
      }
      if (quickItemOpen && !niPrimaryVendor) {
        setNiPrimaryVendor(cleanName);
      }
      if (quickMapOpen) {
        if (qmMode === 'BY_VENDOR') {
          setQmVendor(cleanName);
          const nextChecked: Record<string, boolean> = {};
          for (const itemName of uniqueItems) {
            nextChecked[normKey(itemName)] = true;
          }
          setQmCheckedKeys(nextChecked);
          setQmCodes({});
          setQmRates({});
        } else if (qmItem && uniqueItems.some((x) => normKey(x) === normKey(qmItem))) {
          setQmCheckedKeys((prev) => ({ ...prev, [normKey(cleanName)]: true }));
        }
      }

      notify(
        'success',
        `Created Vendor "${cleanName}"${
          uniqueItems.length ? ` & mapped ${uniqueItems.length} item(s)` : ''
        } — ready in your current GRN!`
      );
    } catch (err) {
      notify('error', `Failed to save vendor: ${extractReadableError(err)}`);
    } finally {
      setSavingQuickVendor(false);
    }
  };

  // ==================== IN-GRN QUICK ITEM <-> VENDOR MAPPING ====================
  const [quickMapOpen, setQuickMapOpen] = useState(false);
  const [qmMode, setQmMode] = useState<'BY_VENDOR' | 'BY_ITEM'>('BY_VENDOR');
  const [qmVendor, setQmVendor] = useState('');
  const [qmItem, setQmItem] = useState('');
  const [qmSearch, setQmSearch] = useState('');
  const [qmFilter, setQmFilter] = useState<'ALL' | 'MAPPED' | 'UNMAPPED'>('ALL');
  const [qmCheckedKeys, setQmCheckedKeys] = useState<Record<string, boolean>>({});
  const [qmCodes, setQmCodes] = useState<Record<string, string>>({});
  const [qmRates, setQmRates] = useState<Record<string, string>>({});
  const [qmItemDept, setQmItemDept] = useState('');
  const [savingQuickMap, setSavingQuickMap] = useState(false);

  const loadMapSelectionsForVendor = (vendorName: string) => {
    const vk = normKey(vendorName);
    const checked: Record<string, boolean> = {};
    const codes: Record<string, string> = {};
    const rates: Record<string, string> = {};
    if (vk) {
      for (const iv of effectiveItemVendors) {
        if (normKey(iv.vendor) === vk) {
          const ik = normKey(iv.item);
          checked[ik] = true;
          if (iv.vendorItemCode) codes[ik] = iv.vendorItemCode;
        }
      }
      for (const vc of data.vendorContracts) {
        if (vc.active && normKey(vc.vendor) === vk) {
          rates[normKey(vc.item)] = String(vc.rate);
        }
      }
    }
    setQmCheckedKeys(checked);
    setQmCodes(codes);
    setQmRates(rates);
  };

  const loadMapSelectionsForItem = (itemName: string) => {
    const ik = normKey(itemName);
    const it = sortedItems.find((x) => normKey(x.name) === ik);
    setQmItemDept(it?.department || '');
    const checked: Record<string, boolean> = {};
    const codes: Record<string, string> = {};
    const rates: Record<string, string> = {};
    if (ik) {
      for (const iv of effectiveItemVendors) {
        if (normKey(iv.item) === ik) {
          const vk = normKey(iv.vendor);
          checked[vk] = true;
          if (iv.vendorItemCode) codes[vk] = iv.vendorItemCode;
        }
      }
      for (const vc of data.vendorContracts) {
        if (vc.active && normKey(vc.item) === ik) {
          rates[normKey(vc.vendor)] = String(vc.rate);
        }
      }
    }
    setQmCheckedKeys(checked);
    setQmCodes(codes);
    setQmRates(rates);
  };

  const openQuickMappingModal = (preferredMode?: 'BY_VENDOR' | 'BY_ITEM') => {
    const defaultVendor = supplier || sortedVendors[0]?.name || '';
    const defaultItem = lineItem || sortedItems[0]?.name || '';
    const mode =
      preferredMode || (lineItem && !supplier ? 'BY_ITEM' : 'BY_VENDOR');
    setQmMode(mode);
    setQmVendor(defaultVendor);
    setQmItem(defaultItem);
    setQmSearch('');
    setQmFilter('ALL');
    if (mode === 'BY_VENDOR') {
      loadMapSelectionsForVendor(defaultVendor);
    } else {
      loadMapSelectionsForItem(defaultItem);
    }
    setQuickMapOpen(true);
  };

  const handleSaveQuickMapping = async (e: React.FormEvent) => {
    e.preventDefault();
    if (qmMode === 'BY_VENDOR' && !qmVendor) {
      notify('error', 'Select a Vendor first.');
      return;
    }
    if (qmMode === 'BY_ITEM' && !qmItem) {
      notify('error', 'Select an Item first.');
      return;
    }

    setSavingQuickMap(true);
    try {
      const writeOps: {
        sub: 'itemVendors' | 'vendorContracts' | 'items';
        docId: string;
        data: Record<string, unknown>;
      }[] = [];
      const deleteIds: string[] = [];
      const newLocalMappings: ItemVendorDoc[] = [];
      let ivLeg = nextLegacyId(data.itemVendors);
      let vcLeg = nextLegacyId(data.vendorContracts);
      let addedCount = 0;
      let removedCount = 0;
      let contractCount = 0;

      if (qmMode === 'BY_VENDOR') {
        const targetVendor = sortedVendors.find((v) => normKey(v.name) === normKey(qmVendor));
        const vendorName = targetVendor?.name || qmVendor;
        const vk = normKey(vendorName);
        const existingByItem = new Map<string, ItemVendorDoc>();
        for (const iv of effectiveItemVendors) {
          if (normKey(iv.vendor) === vk) existingByItem.set(normKey(iv.item), iv);
        }

        for (const it of sortedItems) {
          const ik = normKey(it.name);
          const wantMapped = Boolean(qmCheckedKeys[ik]);
          const existingIv = existingByItem.get(ik);
          const codeVal = clampStr(qmCodes[ik] || '', 80);
          const rateVal = Number(qmRates[ik] || 0);

          if (wantMapped && !existingIv) {
            const ivId = generateId('iv');
            const variation =
              it.packSize && it.packSize !== 'LOOSE'
                ? `1 ${it.packSize} = ${formatQty(it.packQty)} ${it.packCapacityUom || it.uom}`
                : `LOOSE (${it.uom})`;
            writeOps.push({
              sub: 'itemVendors',
              docId: ivId,
              data: {
                legacyId: ivLeg++,
                item: it.name,
                vendor: clampStr(vendorName, 160),
                brand: clampStr(it.brand || '', 120),
                variation,
                vendorItemCode: codeVal,
              },
            });
            newLocalMappings.push({
              id: ivId,
              workspaceId: wsId,
              item: it.name,
              vendor: vendorName,
              brand: it.brand || '',
              variation,
              vendorItemCode: codeVal,
            });
            addedCount++;
          } else if (wantMapped && existingIv && codeVal !== (existingIv.vendorItemCode || '')) {
            writeOps.push({
              sub: 'itemVendors',
              docId: existingIv.id,
              data: {
                item: existingIv.item,
                vendor: existingIv.vendor,
                vendorItemCode: codeVal,
              },
            });
          } else if (!wantMapped && existingIv) {
            deleteIds.push(existingIv.id);
            removedCount++;
          }

          if (wantMapped && Number.isFinite(rateVal) && rateVal > 0) {
            const existingContract = data.vendorContracts.find(
              (vc) => vc.active && normKey(vc.vendor) === vk && normKey(vc.item) === ik
            );
            if (!existingContract || Math.abs(existingContract.rate - rateVal) > 1e-4) {
              writeOps.push({
                sub: 'vendorContracts',
                docId: existingContract ? existingContract.id : generateId('vc'),
                data: existingContract
                  ? {
                      vendor: existingContract.vendor,
                      item: existingContract.item,
                      rate: rateVal,
                      active: true,
                    }
                  : {
                      legacyId: vcLeg++,
                      vendor: clampStr(vendorName, 160),
                      item: it.name,
                      rate: rateVal,
                      validFrom: todayStr(),
                      validTo: '',
                      active: true,
                      notes: 'Mapped from GRN',
                    },
              });
              contractCount++;
            }
          }
        }
      } else {
        const targetItem = sortedItems.find((x) => normKey(x.name) === normKey(qmItem));
        const itemName = targetItem?.name || qmItem;
        const ik = normKey(itemName);
        const existingByVendor = new Map<string, ItemVendorDoc>();
        for (const iv of effectiveItemVendors) {
          if (normKey(iv.item) === ik) existingByVendor.set(normKey(iv.vendor), iv);
        }

        if (targetItem && clampStr(qmItemDept, 120) !== (targetItem.department || '')) {
          writeOps.push({
            sub: 'items',
            docId: targetItem.id,
            data: { department: clampStr(qmItemDept, 120) },
          });
        }

        for (const v of sortedVendors) {
          const vk = normKey(v.name);
          const wantMapped = Boolean(qmCheckedKeys[vk]);
          const existingIv = existingByVendor.get(vk);
          const codeVal = clampStr(qmCodes[vk] || '', 80);
          const rateVal = Number(qmRates[vk] || 0);

          if (wantMapped && !existingIv) {
            const ivId = generateId('iv');
            const variation =
              targetItem && targetItem.packSize && targetItem.packSize !== 'LOOSE'
                ? `1 ${targetItem.packSize} = ${formatQty(targetItem.packQty)} ${targetItem.packCapacityUom || targetItem.uom}`
                : `LOOSE (${targetItem?.uom || 'NOS'})`;
            writeOps.push({
              sub: 'itemVendors',
              docId: ivId,
              data: {
                legacyId: ivLeg++,
                item: itemName,
                vendor: clampStr(v.name, 160),
                brand: clampStr(targetItem?.brand || '', 120),
                variation,
                vendorItemCode: codeVal,
              },
            });
            newLocalMappings.push({
              id: ivId,
              workspaceId: wsId,
              item: itemName,
              vendor: v.name,
              brand: targetItem?.brand || '',
              variation,
              vendorItemCode: codeVal,
            });
            addedCount++;
          } else if (wantMapped && existingIv && codeVal !== (existingIv.vendorItemCode || '')) {
            writeOps.push({
              sub: 'itemVendors',
              docId: existingIv.id,
              data: {
                item: existingIv.item,
                vendor: existingIv.vendor,
                vendorItemCode: codeVal,
              },
            });
          } else if (!wantMapped && existingIv) {
            deleteIds.push(existingIv.id);
            removedCount++;
          }

          if (wantMapped && Number.isFinite(rateVal) && rateVal > 0) {
            const existingContract = data.vendorContracts.find(
              (vc) => vc.active && normKey(vc.vendor) === vk && normKey(vc.item) === ik
            );
            if (!existingContract || Math.abs(existingContract.rate - rateVal) > 1e-4) {
              writeOps.push({
                sub: 'vendorContracts',
                docId: existingContract ? existingContract.id : generateId('vc'),
                data: existingContract
                  ? {
                      vendor: existingContract.vendor,
                      item: existingContract.item,
                      rate: rateVal,
                      active: true,
                    }
                  : {
                      legacyId: vcLeg++,
                      vendor: clampStr(v.name, 160),
                      item: itemName,
                      rate: rateVal,
                      validFrom: todayStr(),
                      validTo: '',
                      active: true,
                      notes: 'Mapped from GRN',
                    },
              });
              contractCount++;
            }
          }
        }
      }

      if (writeOps.length === 0 && deleteIds.length === 0) {
        notify('info', 'No mapping changes to save.');
        setQuickMapOpen(false);
        return;
      }

      if (writeOps.length > 0) {
        await batchWriteSubdocs(wsId, writeOps);
      }
      if (deleteIds.length > 0) {
        await batchDeleteSubdocs(
          wsId,
          deleteIds.map((id) => ({ sub: 'itemVendors' as const, docId: id }))
        );
        setLocalRemovedMappingIds((prev) => Array.from(new Set([...prev, ...deleteIds])));
      }
      if (newLocalMappings.length > 0) {
        setLocalCreatedMappings((prev) => [...prev, ...newLocalMappings]);
      }

      setQuickMapOpen(false);
      await onReload();

      if (supplier && lineItem) {
        const activeRateInput =
          qmMode === 'BY_VENDOR' && normKey(qmVendor) === normKey(supplier)
            ? Number(qmRates[normKey(lineItem)] || 0)
            : qmMode === 'BY_ITEM' && normKey(qmItem) === normKey(lineItem)
            ? Number(qmRates[normKey(supplier)] || 0)
            : 0;
        if (activeRateInput > 0) {
          setLineRate(String(activeRateInput));
          const qVal = Number(lineQty || 0);
          if (qVal > 0) setLineTaxable((qVal * activeRateInput).toFixed(2));
        }
      }

      notify(
        'success',
        `Saved mapping (${addedCount} added, ${removedCount} removed${
          contractCount ? `, ${contractCount} contract rate(s) updated` : ''
        }) — GRN draft kept intact!`
      );
    } catch (err) {
      notify('error', `Failed to save mapping: ${extractReadableError(err)}`);
    } finally {
      setSavingQuickMap(false);
    }
  };

  const openQuickNewItemModal = () => {
    const sup = sortedVendors.find((v) => normKey(v.name) === normKey(supplier));
    const supRawCat = sup?.categories && sup.categories[0];
    const resolvedSup = supRawCat ? resolveStandardCategoryTarget(supRawCat) : null;
    const defaultMain =
      resolvedSup?.category ||
      (supRawCat && STANDARD_PRIMARY_CATEGORIES.has(normKey(supRawCat))
        ? normKey(supRawCat)
        : 'PROVISION');
    const defaultSub =
      resolvedSup?.subCategory ||
      (supRawCat && !STANDARD_PRIMARY_CATEGORIES.has(normKey(supRawCat))
        ? supRawCat
        : defaultMain === 'PROVISION'
        ? 'GROCERY'
        : quickSubCategoryOptionsFor(defaultMain)[0] || '');
    setNiName('');
    setNiCategory(defaultMain);
    setNiNewCategoryName('');
    setNiSubCategory(defaultSub);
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
      notify('error', 'Item Name, Main Category, and Stock Base UOM are required.');
      return;
    }
    if (
      cleanSubCat &&
      (normKey(cleanSubCat) === normKey(cleanCat) ||
        STANDARD_PRIMARY_CATEGORIES.has(normKey(cleanSubCat)))
    ) {
      notify(
        'error',
        'Sub-Category cannot be PERISHABLE, PROVISION, or EXPENSES — pick a specific Sub-Category.'
      );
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

      let nextCatLeg = nextLegacyId(data.categories);
      const existingCat = data.categories.find((c) => normKey(c.name) === normKey(cleanCat));
      if (!existingCat) {
        ops.push({
          sub: 'categories',
          docId: sanitizeDocId(`cat_${normKey(cleanCat)}`),
          data: {
            legacyId: nextCatLeg++,
            name: cleanCat,
            parentCategory: '',
            itemNature: resolvedNature,
          },
        });
      }
      if (cleanSubCat) {
        const existingSubCat = data.categories.find(
          (c) => normKey(c.name) === normKey(cleanSubCat)
        );
        if (!existingSubCat) {
          ops.push({
            sub: 'categories',
            docId: sanitizeDocId(`cat_${normKey(cleanSubCat)}`),
            data: {
              legacyId: nextCatLeg++,
              name: cleanSubCat,
              parentCategory: cleanCat,
              itemNature: resolvedNature,
            },
          });
        }
      }

      const parsedQuickBrands = parseBrandTokens(niBrand).slice(0, 40);
      const primaryQuickBrand = clampStr(parsedQuickBrands[0] || '', 120);
      const itemDocId = sanitizeDocId(`item_${normKey(cleanName)}`);
      const itemPayload: Record<string, unknown> = {
        legacyId: nextLegacyId(data.items),
        name: cleanName,
        department: clampStr(niDepartment, 120),
        brand: primaryQuickBrand,
        brands: parsedQuickBrands,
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
      const createdItemMappings: ItemVendorDoc[] = [];
      for (const vendorName of assignedVendors) {
        const ivId = generateId('iv');
        const variation =
          cleanPack !== 'LOOSE'
            ? `1 ${cleanPack} = ${formatQty(packQty)} ${cleanCapUom}`
            : `LOOSE (${cleanUom})`;
        const vendorCode =
          normKey(vendorName) === normKey(niPrimaryVendor)
            ? clampStr(niVendorCode, 80)
            : '';
        ops.push({
          sub: 'itemVendors',
          docId: ivId,
          data: {
            legacyId: ivLeg++,
            item: cleanName,
            vendor: clampStr(vendorName, 160),
            brand: primaryQuickBrand,
            variation,
            vendorItemCode: vendorCode,
          },
        });
        createdItemMappings.push({
          id: ivId,
          workspaceId: wsId,
          item: cleanName,
          vendor: clampStr(vendorName, 160),
          brand: primaryQuickBrand,
          variation,
          vendorItemCode: vendorCode,
        });

        if (niSyncVendorCat) {
          const vendorCatTag = cleanSubCat || cleanCat;
          const supDoc = sortedVendors.find((s) => normKey(s.name) === normKey(vendorName));
          if (
            supDoc &&
            Array.isArray(supDoc.categories) &&
            supDoc.categories.length > 0 &&
            !supDoc.categories.some((c) => normKey(c) === normKey(vendorCatTag))
          ) {
            supplierUpdates.push(
              saveSubdoc(
                wsId,
                'suppliers',
                supDoc.id,
                {
                  name: supDoc.name,
                  openingBalance: supDoc.openingBalance,
                  categories: [...supDoc.categories, vendorCatTag].slice(0, 50),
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
      if (createdItemMappings.length > 0) {
        setLocalCreatedMappings((prev) => [...prev, ...createdItemMappings]);
      }

      const newItemLocal: ItemDoc = {
        id: itemDocId,
        workspaceId: wsId,
        name: cleanName,
        department: clampStr(niDepartment, 120),
        brand: primaryQuickBrand,
        brands: parsedQuickBrands,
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
        setLineBrand(primaryQuickBrand);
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
    } catch (err) {
      notify('error', `Failed to save item: ${extractReadableError(err)}`);
    } finally {
      setSavingQuickItem(false);
    }
  };

  // Indexed contract lookup (O(1) per vendor+item)
  const contractsByVendorItem = useMemo(() => {
    const map = new Map<string, typeof data.vendorContracts>();
    for (const vc of data.vendorContracts) {
      if (!vc.active) continue;
      const key = `${normKey(vc.vendor)}__${normKey(vc.item)}`;
      const list = map.get(key);
      if (list) list.push(vc);
      else map.set(key, [vc]);
    }
    return map;
  }, [data.vendorContracts]);

  const activeContractsByItem = useMemo(() => {
    const map = new Map<string, typeof data.vendorContracts>();
    for (const vc of data.vendorContracts) {
      if (!vc.active) continue;
      const ik = normKey(vc.item);
      const list = map.get(ik);
      if (list) list.push(vc);
      else map.set(ik, [vc]);
    }
    return map;
  }, [data.vendorContracts]);

  // Active contract rate lookup
  const findContractRate = (vendorName: string, itemName: string, onDate: string) => {
    const list = contractsByVendorItem.get(`${normKey(vendorName)}__${normKey(itemName)}`);
    if (!list) return null;
    for (const vc of list) {
      if ((!vc.validFrom || vc.validFrom <= onDate) && (!vc.validTo || vc.validTo >= onDate)) {
        return vc;
      }
    }
    return null;
  };

  // Vendor mapped items & supplied categories filter
  const selectedSupplierMappedSet = useMemo(() => {
    const set = new Set<string>();
    if (!supplier) return set;
    const vk = normKey(supplier);
    for (const iv of effectiveItemVendors) {
      if (normKey(iv.vendor) === vk) set.add(normKey(iv.item));
    }
    return set;
  }, [effectiveItemVendors, supplier]);

  const vendorFilteredItems = useMemo(() => {
    const sup = sortedVendors.find((v) => normKey(v.name) === normKey(supplier));
    const catSet = new Set((sup?.categories || []).map((c) => normKey(c)));
    let baseList = sortedItems;
    if (catSet.size > 0) {
      const filtered = sortedItems.filter(
        (i) =>
          catSet.has(normKey(i.category)) ||
          catSet.has(normKey(i.subCategory || '')) ||
          selectedSupplierMappedSet.has(normKey(i.name))
      );
      if (filtered.length > 0) baseList = filtered;
    }
    if (selectedSupplierMappedSet.size === 0) return baseList;
    const mapped: ItemDoc[] = [];
    const others: ItemDoc[] = [];
    for (const it of baseList) {
      if (selectedSupplierMappedSet.has(normKey(it.name))) mapped.push(it);
      else others.push(it);
    }
    return [...mapped, ...others];
  }, [sortedVendors, sortedItems, supplier, selectedSupplierMappedSet]);

  const vendorPrioritizedItems = useMemo(() => {
    const sup = sortedVendors.find((v) => normKey(v.name) === normKey(supplier));
    const catSet = new Set((sup?.categories || []).map((c) => normKey(c)));
    if (selectedSupplierMappedSet.size === 0 && catSet.size === 0) return sortedItems;
    const mapped: ItemDoc[] = [];
    const catMatched: ItemDoc[] = [];
    const others: ItemDoc[] = [];
    for (const it of sortedItems) {
      if (selectedSupplierMappedSet.has(normKey(it.name))) mapped.push(it);
      else if (catSet.has(normKey(it.category)) || catSet.has(normKey(it.subCategory || ''))) catMatched.push(it);
      else others.push(it);
    }
    return [...mapped, ...catMatched, ...others];
  }, [sortedVendors, sortedItems, supplier, selectedSupplierMappedSet]);

  const cartItemSet = useMemo(
    () => new Set(cart.map((c) => normKey(c.item)).filter(Boolean)),
    [cart]
  );

  const poCartItemSet = useMemo(
    () => new Set(poLines.map((c) => normKey(c.item)).filter(Boolean)),
    [poLines]
  );

  const lastPurchaseRateMap = useMemo(() => {
    const byVendorItem = new Map<string, number>();
    const byItem = new Map<string, number>();
    const latestVendorByItem = new Map<string, string>();
    const sorted = [...data.purchases].sort((a, b) =>
      a.dt > b.dt ? -1 : a.dt < b.dt ? 1 : (b.legacyId || 0) - (a.legacyId || 0)
    );
    for (const p of sorted) {
      const ik = normKey(p.item);
      if (ik && p.supplier && !latestVendorByItem.has(ik)) {
        latestVendorByItem.set(ik, p.supplier);
      }
      if (!(p.rate > 0)) continue;
      if (!byItem.has(ik)) byItem.set(ik, p.rate);
      const vk = `${normKey(p.supplier)}__${ik}`;
      if (!byVendorItem.has(vk)) byVendorItem.set(vk, p.rate);
    }
    return { byVendorItem, byItem, latestVendorByItem };
  }, [data.purchases]);

  const suggestItemRate = (vendorName: string, itemName: string, onDate: string): number => {
    if (vendorName) {
      const contract = findContractRate(vendorName, itemName, onDate);
      if (contract && contract.rate > 0) return contract.rate;
      const vRate = lastPurchaseRateMap.byVendorItem.get(
        `${normKey(vendorName)}__${normKey(itemName)}`
      );
      if (vRate && vRate > 0) return vRate;
    }
    return lastPurchaseRateMap.byItem.get(normKey(itemName)) || 0;
  };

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
        if (r.workflowStage === 'CHEF_REVIEW' || r.workflowStage === 'DEPT_REVIEW') return false;
        if (r.consolidatedIntoReqNo) return false;
        if (hasPendingMandatoryApprovals(r)) return false;
        return r.status === 'APPROVED' || r.status === 'PARTIAL';
      })
      .sort((a, b) => {
        const aRecv = a.storeReceivedBy ? 1 : 0;
        const bRecv = b.storeReceivedBy ? 1 : 0;
        if (aRecv !== bRecv) return bRecv - aRecv;
        return a.dt > b.dt ? -1 : a.dt < b.dt ? 1 : (b.legacyId || 0) - (a.legacyId || 0);
      });
  }, [data.stockRequisitions]);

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

  const firstMappedVendorByItem = useMemo(() => {
    const map = new Map<string, string>();
    for (const iv of effectiveItemVendors) {
      const ik = normKey(iv.item);
      if (ik && iv.vendor && !map.has(ik)) map.set(ik, iv.vendor);
    }
    return map;
  }, [effectiveItemVendors]);

  // ==================== PO LOGIC ====================
  const resolvePreferredVendorForItem = (itemName: string): string => {
    const ik = normKey(itemName);
    if (!ik) return '';
    const contracts = activeContractsByItem.get(ik);
    if (contracts) {
      const activeContract = contracts.find(
        (vc) => (!vc.validFrom || vc.validFrom <= poDt) && (!vc.validTo || vc.validTo >= poDt)
      );
      if (activeContract?.vendor) return activeContract.vendor;
    }
    const mapped = firstMappedVendorByItem.get(ik);
    if (mapped) return mapped;
    return lastPurchaseRateMap.latestVendorByItem.get(ik) || '';
  };

  const buildPoOrderMessage = (po: PurchaseOrderDoc) => {
    const totalAmt = po.lines.reduce((s, l) => s + Number(l.amount || 0), 0);
    const linesText = po.lines
      .map(
        (l, idx) =>
          `${idx + 1}. ${l.item}${l.brand ? ` [${l.brand}]` : ''} - ${formatQty(l.qty)} ${l.uom} @ ${formatINR(l.rate)}${
            l.gst ? ` (+${l.gst}% GST)` : ''
          } = ${formatINR(l.amount)}`
      )
      .join('\n');
    return [
      `*PURCHASE ORDER: ${po.poNo}*`,
      `Outlet: ${data.workspace.restaurantName}`,
      `Vendor: ${po.supplier}`,
      `PO Date: ${po.dt}${po.expectedDate ? ` | Delivery By: ${po.expectedDate}` : ''}`,
      po.linkedReqNos && po.linkedReqNos.length ? `Requisitions: ${po.linkedReqNos.join(', ')}` : '',
      '',
      '*Items Ordered:*',
      linesText,
      '',
      `*Estimated Total: ${formatINR(totalAmt)}*`,
      po.notes ? `Notes: ${po.notes}` : '',
      'Please confirm delivery availability.',
    ]
      .filter((line, idx, arr) => !(line === '' && (idx === 0 || arr[idx - 1] === '')))
      .join('\n');
  };

  const getVendorByName = (vendorName: string): SupplierDoc | undefined =>
    sortedVendors.find((v) => normKey(v.name) === normKey(vendorName));

  const buildPoWhatsappLink = (po: PurchaseOrderDoc) => {
    const vendor = getVendorByName(po.supplier);
    const text = buildPoOrderMessage(po);
    return buildWhatsappHref(vendor?.phone || '', text);
  };

  const buildPoMailtoLink = (po: PurchaseOrderDoc) => {
    const vendor = getVendorByName(po.supplier);
    const subject = `Purchase Order ${po.poNo} - ${data.workspace.restaurantName} (${po.dt})`;
    const body = buildPoOrderMessage(po).replace(/\*/g, '');
    const emailTo = (vendor?.email || '').trim();
    return `mailto:${emailTo ? encodeURIComponent(emailTo) : ''}?subject=${encodeURIComponent(
      subject
    )}&body=${encodeURIComponent(body)}`;
  };

  const triggerExternalAnchor = (href: string, newTab: boolean) => {
    try {
      const a = document.createElement('a');
      a.href = href;
      if (newTab) {
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
      }
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => a.remove(), 250);
    } catch {
      // Fallback handled cleanly inside PO Dispatch modal buttons
    }
  };

  const markPoDispatched = async (po: PurchaseOrderDoc, via: 'WHATSAPP' | 'EMAIL') => {
    const prev = po.sentVia || '';
    const nextVia =
      prev && prev !== via ? 'BOTH' : via;
    try {
      await saveSubdoc(
        wsId,
        'purchaseOrders',
        po.id,
        {
          sentVia: nextVia,
          sentAt: nowDateTimeStr(),
        },
        true
      );
      await onReload();
    } catch {
      // ignore non-blocking status tag error
    }
  };

  const handlePoSupplierChange = (vendorName: string) => {
    setPoSupplier(vendorName);
    if (!poLineVendor && vendorName) setPoLineVendor(vendorName);
    if (!vendorName) return;
    if (poItem) {
      const targetVendor = poLineVendor || vendorName;
      const contract = findContractRate(targetVendor, poItem, poDt);
      if (contract) {
        setPoRate(String(contract.rate));
        setPoRateSource('CONTRACT');
      } else {
        const lastR = suggestItemRate(targetVendor, poItem, poDt);
        if (lastR > 0 && !poRate) {
          setPoRate(String(lastR));
          setPoRateSource('LAST RATE');
        }
      }
    }
    setPoLines((prev) =>
      prev.map((ln) => {
        const v = ln.vendor || vendorName;
        if (ln.rate > 0 && ln.vendor) return ln;
        const contract = findContractRate(v, ln.item, poDt);
        const nextRate = ln.rate > 0 ? ln.rate : contract ? contract.rate : 0;
        const nextAmt = ln.qty * nextRate * (1 + (ln.gst || 0) / 100);
        return {
          ...ln,
          vendor: v,
          rate: nextRate,
          amount: nextAmt,
          rateSource: ln.rate > 0 ? ln.rateSource : contract ? 'CONTRACT' : '',
        };
      })
    );
  };

  const handlePoLineVendorChange = (vendorName: string) => {
    setPoLineVendor(vendorName);
    if (!poItem || !vendorName) return;
    const contract = findContractRate(vendorName, poItem, poDt);
    if (contract) {
      setPoRate(String(contract.rate));
      setPoRateSource('CONTRACT');
    } else {
      const sug = suggestItemRate(vendorName, poItem, poDt);
      if (sug > 0) {
        setPoRate(String(sug));
        setPoRateSource('LAST RATE');
      }
    }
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
        const res = resolveReqLineMeasure({ ...ln, requestedQty: qtyToOrder }, it);
        const gst = Number(it?.gst || 0);
        const assignedVendor = poSupplier || resolvePreferredVendorForItem(ln.item);
        const contract = assignedVendor ? findContractRate(assignedVendor, ln.item, poDt) : null;
        const rate = contract
          ? contract.rate
          : assignedVendor
          ? suggestItemRate(assignedVendor, ln.item, poDt)
          : 0;
        const existingIdx = next.findIndex((p) => normKey(p.item) === normKey(ln.item));
        if (existingIdx >= 0) {
          const ex = next[existingIdx];
          const updatedQty = Number((ex.qty + qtyToOrder).toFixed(3));
          const effVendor = ex.vendor || assignedVendor;
          const effRate = ex.rate > 0 ? ex.rate : rate;
          next[existingIdx] = {
            ...ex,
            vendor: effVendor,
            qty: updatedQty,
            rate: effRate,
            amount: updatedQty * effRate * (1 + (ex.gst || 0) / 100),
          };
        } else {
          next.push({
            item: ln.item,
            vendor: assignedVendor,
            category: ln.category || it?.category || '',
            packSize: res.isPack ? res.packLabel : it?.packSize || 'LOOSE',
            packQty: res.isPack ? res.packQty : it?.packQty || 1,
            uom: ln.uom || it?.uom || 'NOS',
            qty: qtyToOrder,
            rate,
            gst,
            amount: qtyToOrder * rate * (1 + gst / 100),
            rateSource: contract ? 'CONTRACT' : rate > 0 ? 'LAST RATE' : '',
          });
        }
      }
      return next;
    });
    setPoLinkedReqNos((prev) => (prev.includes(req.reqNo) ? prev : [...prev, req.reqNo]));
    setPoNotes((prev) =>
      prev.trim() ? prev : `Against ${req.reqNo} (${req.department})`
    );
    notify('info', `Loaded ${req.reqNo} (${req.department}) — review/assign vendor per material below.`);
  };

  const handleStoreReceiveReqForPo = async (req: StockRequisitionDoc, loadAfter: boolean) => {
    if (!canRaisePo) {
      notify('error', 'Only Store team / Admin can receive requisitions and raise POs.');
      return;
    }
    const stamp = nowDateTimeStr();
    const receiver = clampStr(currentUser || 'STORE', 120);
    await saveSubdoc(
      wsId,
      'stockRequisitions',
      req.id,
      { storeReceivedBy: receiver, storeReceivedAt: stamp },
      true
    );
    await onReload();
    if (loadAfter) {
      loadRequisitionIntoPo({ ...req, storeReceivedBy: receiver, storeReceivedAt: stamp });
    } else {
      notify('success', `${req.reqNo} (${req.department}) marked Received in Store.`);
    }
  };

  useEffect(() => {
    if (activeTab !== 'purchase_orders' || !pendingReqForPo) return;
    loadRequisitionIntoPo(pendingReqForPo);
    onClearPendingReqForPo?.();
    // Load once when navigating from Stock Requisition / Stock Out with a requisition
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, pendingReqForPo?.id]);

  const poItemBrandChoices = useMemo(
    () => (poItem ? collectItemBrands(poItem, { ...data, items: sortedItems, itemVendors: effectiveItemVendors }) : []),
    [poItem, data, sortedItems, effectiveItemVendors]
  );

  const handlePoItemSelect = (name: string) => {
    setPoItem(name);
    const it = sortedItems.find((i) => normKey(i.name) === normKey(name));
    if (it) setPoGst(String(it.gst || 0));
    const autoVendor = poSupplier || resolvePreferredVendorForItem(name);
    if (autoVendor) setPoLineVendor(autoVendor);
    const mappedBrand = autoVendor
      ? effectiveItemVendors.find(
          (iv) => normKey(iv.item) === normKey(name) && normKey(iv.vendor) === normKey(autoVendor)
        )?.brand || ''
      : '';
    setPoBrand(mappedBrand || it?.brand || '');
    const contract = autoVendor ? findContractRate(autoVendor, name, poDt) : null;
    if (contract) {
      setPoRate(String(contract.rate));
      setPoRateSource('CONTRACT');
    } else {
      const sug = autoVendor ? suggestItemRate(autoVendor, name, poDt) : suggestItemRate('', name, poDt);
      setPoRate(sug > 0 ? String(sug) : '');
      setPoRateSource(sug > 0 ? 'LAST RATE' : '');
    }
  };

  const addPoLine = () => {
    const qty = Number(poQty || 0);
    const rate = Number(poRate || 0);
    const gst = Number(poGst || 0);
    const targetVendor = (poLineVendor || poSupplier || '').trim();
    if (!poItem || qty <= 0 || rate < 0) {
      notify('error', 'Select Item and enter positive Qty.');
      return;
    }
    if (!targetVendor) {
      notify('error', 'Select which Vendor this material should go to.');
      return;
    }
    const it = sortedItems.find((i) => normKey(i.name) === normKey(poItem));
    const amount = qty * rate * (1 + gst / 100);
    setPoLines((prev) => [
      ...prev,
      {
        item: poItem,
        vendor: targetVendor,
        brand: clampStr(poBrand, 120),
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
    setPoBrand('');
    setPoQty('');
    setPoRate('');
    setPoRateSource('');
    if (!poSupplier) setPoLineVendor('');
  };

  const handleUpdateDraftPoLineVendor = (idx: number, nextVendor: string) => {
    setPoLines((prev) =>
      prev.map((ln, i) => {
        if (i !== idx) return ln;
        const contract = nextVendor ? findContractRate(nextVendor, ln.item, poDt) : null;
        const sug = nextVendor ? suggestItemRate(nextVendor, ln.item, poDt) : ln.rate;
        const nextRate = contract ? contract.rate : sug > 0 ? sug : ln.rate;
        return {
          ...ln,
          vendor: nextVendor,
          rate: nextRate,
          amount: ln.qty * nextRate * (1 + (ln.gst || 0) / 100),
          rateSource: contract ? 'CONTRACT' : sug > 0 ? 'LAST RATE' : ln.rateSource,
        };
      })
    );
  };

  const handleSavePo = async () => {
    if (!canRaisePo) {
      notify('error', 'Departments cannot raise POs directly. Only Store team / Admin can raise POs for Store-received requisitions.');
      return;
    }
    if (!poLines.length) {
      notify('error', 'Add at least one material line item to raise a Purchase Order.');
      return;
    }
    const unassignedLines = poLines.filter((l) => !(l.vendor || poSupplier || '').trim());
    if (unassignedLines.length > 0) {
      notify(
        'error',
        `Please select a Vendor for: ${unassignedLines.map((u) => u.item).join(', ')}`
      );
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

    // Group items by assigned vendor so each vendor receives their own PO
    const groupedByVendor = new Map<string, { vendorName: string; lines: PurchaseOrderLine[] }>();
    for (const ln of poLines) {
      const vName = (ln.vendor || poSupplier).trim();
      const vk = normKey(vName);
      let bucket = groupedByVendor.get(vk);
      if (!bucket) {
        bucket = { vendorName: vName, lines: [] };
        groupedByVendor.set(vk, bucket);
      }
      bucket.lines.push({
        item: ln.item,
        brand: clampStr(ln.brand || '', 120),
        category: ln.category || '',
        packSize: ln.packSize || 'LOOSE',
        packQty: ln.packQty || 1,
        uom: ln.uom,
        qty: ln.qty,
        rate: ln.rate,
        gst: ln.gst || 0,
        amount: ln.amount,
        rateSource: ln.rateSource || '',
      });
    }

    setSavingPo(true);
    try {
      const existingPoNos = data.purchaseOrders.map((p) => p.poNo);
      let legId = nextLegacyId(data.purchaseOrders);
      const sentStamp = nowDateTimeStr();
      const createdPos: PurchaseOrderDoc[] = [];
      const ops: { sub: 'purchaseOrders'; docId: string; data: Record<string, unknown> }[] = [];

      for (const bucket of groupedByVendor.values()) {
        const poNo = nextSequenceNo('PO', existingPoNos);
        existingPoNos.push(poNo);
        const docId = generateId('po');
        const poPayload: Record<string, unknown> = {
          legacyId: legId++,
          poNo,
          dt: poDt,
          supplier: clampStr(bucket.vendorName, 160),
          expectedDate: clampStr(poExpected, 25),
          status: 'OPEN',
          notes: clampStr(poNotes, 400),
          linkedReqNos: poLinkedReqNos.slice(0, 50),
          lines: bucket.lines.slice(0, 150),
        };
        if (poDispatchChannel !== 'NONE') {
          poPayload.sentVia = poDispatchChannel;
          poPayload.sentAt = sentStamp;
        }
        ops.push({ sub: 'purchaseOrders', docId, data: poPayload });
        createdPos.push({
          id: docId,
          workspaceId: wsId,
          legacyId: legId - 1,
          poNo,
          dt: poDt,
          supplier: bucket.vendorName,
          expectedDate: poExpected,
          status: 'OPEN',
          notes: poNotes,
          sentVia: poDispatchChannel !== 'NONE' ? poDispatchChannel : undefined,
          sentAt: poDispatchChannel !== 'NONE' ? sentStamp : undefined,
          linkedReqNos: poLinkedReqNos.slice(0, 50),
          lines: bucket.lines.slice(0, 150),
        });
      }

      await batchWriteSubdocs(wsId, ops);
      notify(
        'success',
        createdPos.length === 1
          ? `Purchase Order ${createdPos[0].poNo} created for ${createdPos[0].supplier}.`
          : `Created ${createdPos.length} vendor-wise Purchase Orders (${createdPos
              .map((p) => `${p.poNo}: ${p.supplier}`)
              .join(', ')}).`
      );

      setPoLines([]);
      setPoLinkedReqNos([]);
      setPoNotes('');
      setPoLineVendor(poSupplier || '');
      await onReload();

      if (poDispatchChannel !== 'NONE' && createdPos.length > 0) {
        if (createdPos.length === 1 && poDispatchChannel === 'WHATSAPP') {
          triggerExternalAnchor(buildPoWhatsappLink(createdPos[0]), true);
        } else if (createdPos.length === 1 && poDispatchChannel === 'EMAIL') {
          triggerExternalAnchor(buildPoMailtoLink(createdPos[0]), false);
        }
        setPoDispatchResult({ pos: createdPos, channel: poDispatchChannel });
      }
    } catch (err) {
      notify('error', `Failed to save Purchase Order: ${extractReadableError(err)}`);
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
        brand: l.brand || it?.brand || '',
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

  const grnItemBrandChoices = useMemo(
    () =>
      lineItem
        ? collectItemBrands(lineItem, {
            ...data,
            items: sortedItems,
            itemVendors: effectiveItemVendors,
          })
        : [],
    [lineItem, data, sortedItems, effectiveItemVendors]
  );

  const handleSelectPurchaseItem = (name: string) => {
    setLineItem(name);
    const it = sortedItems.find((i) => normKey(i.name) === normKey(name));
    const vendorMappedBrand = supplier
      ? effectiveItemVendors.find(
          (iv) => normKey(iv.item) === normKey(name) && normKey(iv.vendor) === normKey(supplier)
        )?.brand || ''
      : '';
    if (it) {
      setLineCategory(it.category);
      setLineBrand(vendorMappedBrand || it.brand || '');
      setLineHsn(it.hsnCode || '');
      const defaultUom = it.packSize && it.packSize !== 'LOOSE' ? it.packSize : it.uom;
      setLineUom(defaultUom);
      setLinePackQty(String(Number(it.packQty || 1) > 0 ? it.packQty : 1));
      setLinePackCapacityUom(it.packCapacityUom || it.uom || defaultUom);
      setLineGst(String(it.gst || 0));
    } else if (vendorMappedBrand) {
      setLineBrand(vendorMappedBrand);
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
    if (q > 0 && lineRate !== '' && r >= 0) {
      setLineTaxable((q * r).toFixed(2));
    } else if (!val || q <= 0) {
      setLineTaxable('');
    }
  };

  const handleRateChange = (val: string) => {
    setLineRate(val);
    const q = Number(lineQty || 0);
    const r = Number(val || 0);
    if (q > 0 && val !== '' && r >= 0) {
      setLineTaxable((q * r).toFixed(2));
    } else if (!val) {
      setLineTaxable('');
    }
  };

  const handleTaxableChange = (val: string) => {
    setLineTaxable(val);
    const q = Number(lineQty || 0);
    const t = Number(val || 0);
    if (q > 0 && val !== '' && t >= 0) {
      setLineRate((t / q).toFixed(4));
    } else if (!val) {
      setLineRate('');
    }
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

    let splits: { department: string; qty: number }[] = [];
    if (lineDirectIssue === 'YES' && lineDirectDept) {
      splits = [{ department: lineDirectDept, qty }];
    } else if (lineDirectIssue === 'SPLIT') {
      const merged = new Map<string, { department: string; qty: number }>();
      for (const row of lineDirectSplits) {
        const d = row.department.trim();
        const sq = Number(row.qty || 0);
        if (!d || sq <= 0) continue;
        const k = normKey(d);
        const existing = merged.get(k);
        if (existing) existing.qty += sq;
        else merged.set(k, { department: d, qty: sq });
      }
      splits = Array.from(merged.values());
      if (splits.length === 0) {
        notify('error', 'Add at least one Department with positive qty in Multi-Dept Split, or switch to Store.');
        return;
      }
      const splitTotal = splits.reduce((s, sp) => s + sp.qty, 0);
      if (splitTotal > qty + 1e-6) {
        notify(
          'error',
          `Total split issue qty (${formatQty(splitTotal)}) cannot exceed purchased qty (${formatQty(qty)}).`
        );
        return;
      }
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

    // Keep lineDirectIssue & lineDirectDept sticky for single-dept bulk entry; clear split qtys so next item starts fresh.
    if (lineDirectIssue === 'SPLIT') {
      setLineDirectSplits((prev) =>
        prev.some((r) => r.department)
          ? prev.map((r) => ({ ...r, qty: '' }))
          : [{ department: '', qty: '' }]
      );
    }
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
  };

  const applyDirectIssueToAllCart = (targetDept: string) => {
    const cleanDept = targetDept.trim();
    setCart((prev) =>
      prev.map((ln) =>
        cleanDept
          ? {
              ...ln,
              directIssue: 'YES',
              directSplits: [{ department: cleanDept, qty: ln.qty }],
            }
          : {
              ...ln,
              directIssue: 'NO',
              directSplits: [],
            }
      )
    );
    if (cleanDept) {
      setLineDirectIssue('YES');
      setLineDirectDept(cleanDept);
      notify('success', `All ${cart.length} cart line(s) set to Direct Issue → ${cleanDept}.`);
    } else {
      setLineDirectIssue('NO');
      setLineDirectDept('');
      notify('info', `All ${cart.length} cart line(s) set to Keep in Store.`);
    }
  };

  const openBulkAddModal = () => {
    const mainKitchen =
      sortedDepts.find((d) => isMainKitchenDepartment(d.name))?.name ||
      sortedDepts[0]?.name ||
      '';
    setBulkSearch('');
    setBulkCatFilter('');
    const sup = sortedVendors.find((v) => normKey(v.name) === normKey(supplier));
    const hasVendorFilter =
      Boolean(supplier) &&
      (selectedSupplierMappedSet.size > 0 || (sup?.categories?.length || 0) > 0);
    setBulkVendorOnly(hasVendorFilter);
    setBulkDirectIssue(lineDirectIssue === 'NO' ? 'NO' : 'YES');
    setBulkDirectDept(
      lineDirectIssue !== 'NO' ? lineDirectDept || mainKitchen : lineDirectDept || mainKitchen
    );
    setBulkDrafts({});
    setBulkVisibleLimit(80);
    setBulkAddOpen(true);
  };

  const bulkFilteredItems = useMemo(() => {
    const base = bulkVendorOnly && supplier ? vendorFilteredItems : sortedItems;
    const catMatched = bulkCatFilter
      ? base.filter(
          (it) =>
            normKey(it.category) === normKey(bulkCatFilter) ||
            normKey(it.subCategory || '') === normKey(bulkCatFilter)
        )
      : base;
    return rankItemMatches(catMatched, bulkSearch, (it) => [
      it.category,
      it.subCategory,
      it.brand,
      it.hsnCode,
    ]);
  }, [bulkVendorOnly, supplier, vendorFilteredItems, sortedItems, bulkSearch, bulkCatFilter]);

  const handleBulkQtyChange = (it: ItemDoc, qtyStr: string) => {
    const key = normKey(it.name);
    const defaultUom = it.packSize && it.packSize !== 'LOOSE' ? it.packSize : it.uom;
    setBulkDrafts((prev) => {
      const existing = prev[key];
      const autoRate =
        existing?.rate !== undefined
          ? existing.rate
          : (() => {
              const r = suggestItemRate(supplier, it.name, dt);
              return r > 0 ? String(r) : '';
            })();
      return {
        ...prev,
        [key]: {
          qty: qtyStr,
          rate: autoRate,
          gst: existing?.gst ?? String(it.gst || 0),
          uom: existing?.uom ?? defaultUom,
        },
      };
    });
  };

  const handleConfirmBulkAdd = (e: React.FormEvent) => {
    e.preventDefault();
    if (bulkDirectIssue === 'YES' && !bulkDirectDept) {
      notify('error', 'Select Direct Dept / Store or switch Direct Issue to NO (Keep in Store).');
      return;
    }
    const newLines: DraftPurchaseLine[] = [];
    for (const it of sortedItems) {
      const draft = bulkDrafts[normKey(it.name)];
      if (!draft) continue;
      const qty = Number(draft.qty || 0);
      if (!(qty > 0)) continue;
      const rate = Math.max(0, Number(draft.rate || 0));
      const gst = Math.min(100, Math.max(0, Number(draft.gst || 0)));
      const purchaseUom = draft.uom || (it.packSize && it.packSize !== 'LOOSE' ? it.packSize : it.uom);
      const baseU = it.uom || purchaseUom;
      const matchesMasterPack =
        it.packSize && it.packSize !== 'LOOSE' && normKey(purchaseUom) === normKey(it.packSize);
      const effPackQty = matchesMasterPack ? Math.max(0.0001, Number(it.packQty || 1)) : 1;
      const effPackCapUom = matchesMasterPack ? it.packCapacityUom || baseU : baseU;
      const isDirectLoose =
        normKey(purchaseUom) === 'LOOSE' ||
        (normKey(purchaseUom) === normKey(baseU) &&
          Math.abs(effPackQty - 1) < 1e-9 &&
          normKey(effPackCapUom) === normKey(baseU));
      const splits =
        bulkDirectIssue === 'YES' && bulkDirectDept
          ? [{ department: bulkDirectDept, qty }]
          : [];
      newLines.push({
        item: it.name,
        brand: it.brand || '',
        hsnCode: it.hsnCode || '',
        category: it.category || 'GENERAL',
        packSize: isDirectLoose ? 'LOOSE' : purchaseUom,
        packQty: isDirectLoose ? 1 : effPackQty,
        packCapacityUom: effPackCapUom,
        uom: purchaseUom || baseU || 'NOS',
        qty,
        rate,
        gst,
        expiryDate: '',
        directIssue: splits.length ? 'YES' : 'NO',
        directSplits: splits,
      });
    }
    if (newLines.length === 0) {
      notify('error', 'Enter Qty (> 0) for at least one item.');
      return;
    }
    setCart((prev) => [...prev, ...newLines]);
    if (bulkDirectIssue === 'YES' && bulkDirectDept) {
      setLineDirectIssue('YES');
      setLineDirectDept(bulkDirectDept);
      setCartBulkDept(bulkDirectDept);
    }
    setBulkAddOpen(false);
    notify(
      'success',
      `Added ${newLines.length} item(s) to GRN cart${
        bulkDirectIssue === 'YES' && bulkDirectDept ? ` (Direct Issue → ${bulkDirectDept})` : ''
      }.`
    );
  };

  const loadRequisitionIntoGrn = (req: StockRequisitionDoc) => {
    const newLines: DraftPurchaseLine[] = [];
    for (const ln of req.lines) {
      const remQty = Math.max(
        0,
        Number(ln.requestedQty || 0) - Number(ln.issuedQty || 0)
      );
      const qtyToBuy = remQty > 0 ? remQty : Number(ln.requestedQty || 0);
      if (qtyToBuy <= 0) continue;
      const it = sortedItems.find((x) => normKey(x.name) === normKey(ln.item));
      const baseU = it?.uom || ln.uom || 'NOS';
      const purchaseUom = ln.uom || (it?.packSize && it.packSize !== 'LOOSE' ? it.packSize : baseU);
      const res = resolveReqLineMeasure(
        { ...ln, uom: purchaseUom, requestedQty: qtyToBuy },
        it
      );
      const effPackQty = res.isPack ? Math.max(0.0001, res.packQty) : 1;
      const effPackCapUom = res.isPack ? res.packCapacityUom : purchaseUom;
      const isDirectLoose =
        !res.isPack ||
        normKey(purchaseUom) === 'LOOSE' ||
        (normKey(purchaseUom) === normKey(baseU) &&
          Math.abs(effPackQty - 1) < 1e-9 &&
          normKey(effPackCapUom) === normKey(baseU));
      const suggestedRate = suggestItemRate(supplier, ln.item, dt);
      const directDept = reqLoadAutoDirect ? req.department : '';
      newLines.push({
        item: ln.item,
        brand: it?.brand || '',
        hsnCode: it?.hsnCode || '',
        category: ln.category || it?.category || 'GENERAL',
        packSize: isDirectLoose ? 'LOOSE' : purchaseUom,
        packQty: isDirectLoose ? 1 : effPackQty,
        packCapacityUom: isDirectLoose ? baseU : effPackCapUom,
        uom: purchaseUom,
        qty: qtyToBuy,
        rate: suggestedRate,
        gst: Number(it?.gst || 0),
        expiryDate: '',
        directIssue: directDept ? 'YES' : 'NO',
        directSplits: directDept ? [{ department: directDept, qty: qtyToBuy }] : [],
      });
    }
    if (newLines.length === 0) {
      notify('info', `${req.reqNo} has no remaining quantity to purchase.`);
      return;
    }
    setCart((prev) => [...prev, ...newLines]);
    setGrnLinkedReqs((prev) =>
      prev.some((x) => x.id === req.id)
        ? prev
        : [...prev, { id: req.id, reqNo: req.reqNo, department: req.department }]
    );
    if (reqLoadAutoDirect && req.department) {
      setLineDirectIssue('YES');
      setLineDirectDept(req.department);
      setCartBulkDept(req.department);
    }
    setReqLoadOpen(false);
    notify(
      'success',
      `Loaded ${newLines.length} item(s) from ${req.reqNo} (${req.department})${
        reqLoadAutoDirect ? ` with Direct Issue → ${req.department}` : ''
      }. Enter/verify rates in the cart below!`
    );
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
    setGrnLinkedReqs([]);
    setCartBulkDept('');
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
    setLineDirectSplits([{ department: '', qty: '' }]);
    setSplitModalIdx(null);
    setPayMode('CASH');
    setPayDate(todayStr());
    setPayTime(nowTimeHm());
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
      setPayDate(g.charge.payDate || g.dt || todayStr());
      setPayTime(g.charge.payTime || nowTimeHm());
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
      setPayDate(g.dt || todayStr());
      setPayTime(nowTimeHm());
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

  const openGrnPaymentEdit = (g: ReturnType<typeof vendorInvoiceGroups>[number]) => {
    if (!hasGrnPaymentEditAccess) {
      notify(
        'error',
        'Only Admin, Store Manager, or Admin-authorized operators can edit GRN Payment Mode.'
      );
      return;
    }
    setPayEditTarget(g);
    setEditPayPurchaseType(g.purchaseType);
    setEditPayMode(g.charge?.payMode || 'CASH');
    setEditPayDate(g.charge?.payDate || g.dt || todayStr());
    setEditPayTime(g.charge?.payTime || nowTimeHm());
    setEditPayRef(g.charge?.payRef || '');
    setEditPayNote(g.charge?.payNote || '');
  };

  const handleSaveGrnPaymentEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payEditTarget || savingPayEdit) return;
    if (!hasGrnPaymentEditAccess) {
      notify(
        'error',
        'Only Admin, Store Manager, or Admin-authorized operators can edit GRN Payment Mode.'
      );
      return;
    }
    setSavingPayEdit(true);
    try {
      const target = payEditTarget;
      const isCash = editPayPurchaseType === 'CASH';
      const nextPayMode = isCash ? clampStr(editPayMode || 'CASH', 40) : '';
      const nextPayDate = isCash ? clampStr(editPayDate || target.dt || todayStr(), 25) : '';
      const nextPayTime = isCash ? clampStr(editPayTime || nowTimeHm(), 20) : '';
      const nextPayRef = isCash ? clampStr(editPayRef, 120) : '';
      const nextPayNote = isCash ? clampStr(editPayNote, 240) : '';

      await Promise.all(
        target.lines.map((line) =>
          saveSubdoc(
            wsId,
            'purchases',
            line.id,
            { purchaseType: editPayPurchaseType },
            true
          )
        )
      );

      if (target.charge?.id) {
        await saveSubdoc(
          wsId,
          'purchaseCharges',
          target.charge.id,
          {
            payMode: nextPayMode,
            payDate: nextPayDate,
            payTime: nextPayTime,
            payRef: nextPayRef,
            payNote: nextPayNote,
          },
          true
        );
      } else {
        await saveSubdoc(
          wsId,
          'purchaseCharges',
          generateId('pchg'),
          {
            legacyId: nextLegacyId(data.purchaseCharges),
            dt: target.dt,
            supplier: clampStr(target.supplier, 160),
            invoice: clampStr(target.invoice, 100),
            discountType: 'AMOUNT',
            discountValue: 0,
            discountAmount: 0,
            discountGst: 0,
            transport: 0,
            transportGst: 0,
            roundOff: 0,
            total: Number.isFinite(target.total) && target.total >= 0 ? target.total : 0,
            payMode: nextPayMode,
            payDate: nextPayDate,
            payTime: nextPayTime,
            payRef: nextPayRef,
            payNote: nextPayNote,
          },
          false
        );
      }

      try {
        await saveSubdoc(wsId, 'auditLogs', generateId('payedit'), {
          kind: 'APPROVAL',
          dt: nowDateTimeStr(),
          user: currentUser,
          approvedBy: currentUser,
          action: 'Edit GRN Payment Mode',
          detail: `${target.invoice} (${target.grnNo || 'GRN'}) · ${target.supplier} · ${target.purchaseType} -> ${editPayPurchaseType}${isCash ? ` (${nextPayMode})` : ''}`,
          result: 'APPROVED',
        });
      } catch {
        // non-critical audit log failure
      }

      setPayEditTarget(null);
      notify(
        'success',
        `Updated payment mode for ${target.invoice} (${target.grnNo || 'GRN'}) to ${
          isCash ? `CASH (${nextPayMode})` : 'CREDIT (Vendor Ledger)'
        }.`
      );
      await onReload();
    } catch (err) {
      notify(
        'error',
        `Failed to update GRN Payment Mode: ${extractReadableError(err)}`
      );
    } finally {
      setSavingPayEdit(false);
    }
  };

  const handleSavePurchaseInvoice = async () => {
    if (savingGrn) return;
    if (editingGrn && !isAdmin) {
      notify('error', 'Only ADMIN users can edit saved Purchase GRNs.');
      return;
    }
    if (!supplier || !invoice.trim() || !cart.length) {
      notify('error', 'Vendor, Invoice No, and at least one item line are required.');
      return;
    }
    if (duplicateGrnMatch) {
      notify(
        'error',
        `Duplicate GRN blocked: Invoice "${duplicateGrnMatch.invoice}" for ${duplicateGrnMatch.supplier} is already saved (${duplicateGrnMatch.grnNo || 'GRN'} on ${duplicateGrnMatch.dt}). Edit that GRN or use a different Invoice No.`
      );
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

      // Collect brand updates to sync non-blockingly AFTER saving the GRN
      const brandSyncUpdates: { docId: string; brand: string; brands: string[] }[] = [];
      const newBrandsByItemKey = new Map<string, string[]>();
      for (const ln of cart) {
        const cleanBrand = clampStr(ln.brand || '', 120).trim();
        if (!cleanBrand) continue;
        const ik = normKey(ln.item);
        const list = newBrandsByItemKey.get(ik) || [];
        if (!list.some((b) => normKey(b) === normKey(cleanBrand))) {
          list.push(cleanBrand);
          newBrandsByItemKey.set(ik, list);
        }
      }
      for (const [ik, cartBrands] of newBrandsByItemKey.entries()) {
        const itMaster = sortedItems.find((x) => normKey(x.name) === ik);
        if (!itMaster || !itMaster.id) continue;
        const existingMasterBrands = [
          ...(itMaster.brand ? [itMaster.brand] : []),
          ...(itMaster.brands || []),
        ]
          .map((b) => b.trim())
          .filter(Boolean);
        const mergedMap = new Map<string, string>();
        for (const b of existingMasterBrands) {
          if (!mergedMap.has(normKey(b))) mergedMap.set(normKey(b), b);
        }
        let addedBrand = false;
        for (const b of cartBrands) {
          if (!mergedMap.has(normKey(b))) {
            mergedMap.set(normKey(b), b);
            addedBrand = true;
          }
        }
        const mergedList = Array.from(mergedMap.values()).slice(0, 40);
        const needsArraySync =
          mergedList.length > 0 &&
          ((itMaster.brands || []).length !== mergedList.length || !itMaster.brand);
        if (addedBrand || needsArraySync) {
          const primaryBrand = clampStr(itMaster.brand || mergedList[0] || '', 120);
          brandSyncUpdates.push({
            docId: itMaster.id,
            brand: primaryBrand,
            brands: mergedList,
          });
        }
      }

      for (const ln of cart) {
        const pDocId = generateId('pur');
        const safePackQty = Number.isFinite(Number(ln.packQty)) && Number(ln.packQty) > 0 ? Number(ln.packQty) : 1;
        const safeQty = Number.isFinite(Number(ln.qty)) && Number(ln.qty) > 0 ? Number(ln.qty) : 0;
        const safeRate = Number.isFinite(Number(ln.rate)) && Number(ln.rate) >= 0 ? Number(ln.rate) : 0;
        const safeGst = Number.isFinite(Number(ln.gst)) ? Math.min(100, Math.max(0, Number(ln.gst))) : 0;
        const safePackSize = clampStr(ln.packSize || 'LOOSE', 40) || 'LOOSE';
        const safeUom = clampStr(ln.uom || 'NOS', 40) || 'NOS';
        const safeCapUom = clampStr(ln.packCapacityUom || safeUom, 40) || safeUom;
        ops.push({
          sub: 'purchases',
          docId: pDocId,
          data: {
            legacyId: pLeg++,
            dt,
            supplier: clampStr(supplier, 160),
            invoice: clampStr(invoice, 100),
            grnNo: clampStr(grnNo, 60),
            item: clampStr(ln.item, 180),
            brand: clampStr(ln.brand, 120),
            hsnCode: clampStr(ln.hsnCode, 30),
            category: clampStr(ln.category, 120),
            packSize: safePackSize,
            packQty: safePackQty,
            packCapacityUom: safeCapUom,
            uom: safeUom,
            qty: safeQty,
            rate: safeRate,
            gst: safeGst,
            expiryDate: clampStr(ln.expiryDate, 25),
            purchaseType,
            purchaseDepartment: clampStr(ln.directSplits[0]?.department || '', 120),
            directIssue: ln.directIssue === 'YES' ? 'YES' : 'NO',
          },
        });

        for (const sp of ln.directSplits) {
          const spQty = Number(sp.qty || 0);
          const spDept = clampStr(sp.department, 120);
          if (spQty <= 0 || !spDept) continue;
          const itMaster = sortedItems.find((x) => normKey(x.name) === normKey(ln.item));
          const effectiveMaster = itMaster
            ? {
                ...itMaster,
                packSize: safePackSize,
                packQty: safePackQty,
                packCapacityUom: safeCapUom,
              }
            : undefined;
          const rawBaseQty = issueBaseQty(effectiveMaster, spQty, safeUom);
          const baseQty = Number.isFinite(rawBaseQty) && rawBaseQty >= 0 ? rawBaseQty : spQty;
          const baseInLot = packToBaseQty(safeQty, safePackQty, safeCapUom, itMaster?.uom || safeUom);
          const lotCost = safeQty * safeRate;
          const rawUnitRate = baseInLot > 0 ? lotCost / baseInLot : safeRate;
          const unitRate = Number.isFinite(rawUnitRate) && rawUnitRate >= 0 ? rawUnitRate : 0;
          const rawIssCost = baseQty * unitRate;
          const issCost = Number.isFinite(rawIssCost) && rawIssCost >= 0 ? rawIssCost : 0;
          const baseUnit = clampStr(itMaster?.uom || safeUom, 40) || safeUom;
          ops.push({
            sub: 'issues',
            docId: generateId('iss'),
            data: {
              legacyId: iLeg++,
              dt,
              issueNo: clampStr(grnNo, 60),
              department: spDept,
              item: clampStr(ln.item, 180),
              brand: clampStr(ln.brand, 120),
              qty: spQty,
              unit: baseUnit,
              packSize: safePackSize,
              packQty: safePackQty,
              uom: baseUnit,
              issueUom: safeUom,
              issueQtyBase: baseQty,
              note: clampStr(`Direct Issue (${grnNo})`, 300),
              priceBreakup: clampStr(`${formatQty(baseQty)} @ ₹${unitRate.toFixed(2)}`, 500),
              issueCost: issCost,
              avgRate: unitRate,
            },
          });
        }
      }

      const safeGrand = Number.isFinite(totals.grand) && totals.grand >= 0 ? totals.grand : 0;
      ops.push({
        sub: 'purchaseCharges',
        docId: generateId('pchg'),
        data: {
          legacyId: nextLegacyId(data.purchaseCharges),
          dt,
          supplier: clampStr(supplier, 160),
          invoice: clampStr(invoice, 100),
          discountType,
          discountValue: Number.isFinite(Number(discountVal || 0)) ? Number(discountVal || 0) : 0,
          discountAmount: Number.isFinite(totals.discountAmount) ? totals.discountAmount : 0,
          discountGst: Number.isFinite(Number(discountGst || 0)) ? Number(discountGst || 0) : 0,
          transport: Number.isFinite(totals.transp) ? totals.transp : 0,
          transportGst: Number.isFinite(Number(transportGst || 0)) ? Number(transportGst || 0) : 0,
          roundOff: Number.isFinite(totals.rOff) ? totals.rOff : 0,
          total: safeGrand,
          payMode: purchaseType === 'CASH' ? clampStr(payMode, 40) : '',
          payDate: purchaseType === 'CASH' ? clampStr(payDate || dt || todayStr(), 25) : '',
          payTime: purchaseType === 'CASH' ? clampStr(payTime || nowTimeHm(), 20) : '',
          payRef: purchaseType === 'CASH' ? clampStr(payRef, 120) : '',
          payNote: purchaseType === 'CASH' ? clampStr(payNote, 240) : '',
        },
      });

      await batchWriteSubdocs(wsId, ops);

      // Sync newly entered brand names onto master items without blocking or breaking GRN saves
      if (brandSyncUpdates.length > 0) {
        await Promise.all(
          brandSyncUpdates.map((bu) =>
            saveSubdoc(
              wsId,
              'items',
              bu.docId,
              { brand: bu.brand, brands: bu.brands },
              true
            ).catch(() => {
              // non-critical brand auto-memory failure should not block GRN save
            })
          )
        );
      }

      // Update linked Stock Requisitions when items were directly issued in this GRN
      if (!editingGrn && grnLinkedReqs.length > 0) {
        const directIssuedBaseByDeptItem = new Map<string, number>();
        for (const ln of cart) {
          const itMaster = sortedItems.find((x) => normKey(x.name) === normKey(ln.item));
          const eff = itMaster
            ? {
                ...itMaster,
                packSize: ln.packSize,
                packQty: ln.packQty,
                packCapacityUom: ln.packCapacityUom,
              }
            : undefined;
          for (const sp of ln.directSplits) {
            if (sp.qty <= 0 || !sp.department) continue;
            const k = `${normKey(sp.department)}__${normKey(ln.item)}`;
            const baseQ = issueBaseQty(eff, sp.qty, ln.uom);
            directIssuedBaseByDeptItem.set(
              k,
              (directIssuedBaseByDeptItem.get(k) || 0) + baseQ
            );
          }
        }

        for (const lr of grnLinkedReqs) {
          const reqDoc = data.stockRequisitions.find((r) => r.id === lr.id);
          if (!reqDoc) continue;
          const deptKey = normKey(reqDoc.department);
          let changed = false;
          const updatedLines = reqDoc.lines.map((rl) => {
            const k = `${deptKey}__${normKey(rl.item)}`;
            const availBase = directIssuedBaseByDeptItem.get(k) || 0;
            if (availBase <= 0) return rl;
            const itMaster = sortedItems.find((x) => normKey(x.name) === normKey(rl.item));
            const targetUom = rl.uom || itMaster?.uom || 'NOS';
            const perUnitBase = Math.max(1e-9, issueBaseQty(itMaster, 1, targetUom));
            const addInReqUom = availBase / perUnitBase;
            directIssuedBaseByDeptItem.set(k, 0);
            changed = true;
            return {
              ...rl,
              issuedQty: Number(((rl.issuedQty || 0) + addInReqUom).toFixed(3)),
            };
          });
          if (!changed) continue;
          const allIssued = updatedLines.every(
            (rl) => (rl.issuedQty || 0) >= rl.requestedQty - 1e-6
          );
          const anyIssued = updatedLines.some((rl) => (rl.issuedQty || 0) > 1e-6);
          const nextStatus = allIssued
            ? 'ISSUED'
            : anyIssued
            ? 'PARTIAL'
            : reqDoc.status;
          const isConsolidatedMainKitchen =
            reqDoc.requisitionKind === 'PERISHABLE_MAIN_KITCHEN' &&
            ((reqDoc.sourceReqNos?.length || 0) > 0 ||
              (reqDoc.consolidatedBreakdown?.length || 0) > 0);
          const nextWorkflowStage = isConsolidatedMainKitchen
            ? anyIssued
              ? 'MAIN_KITCHEN_DIST'
              : reqDoc.workflowStage || 'STORE_QUEUE'
            : allIssued
            ? 'COMPLETED'
            : reqDoc.workflowStage || 'STORE_QUEUE';
          const nextLinked = Array.from(
            new Set([...(reqDoc.linkedIssueNos || []), grnNo])
          ).slice(-30);
          try {
            await saveSubdoc(
              wsId,
              'stockRequisitions',
              reqDoc.id,
              {
                status: nextStatus,
                workflowStage: nextWorkflowStage,
                linkedIssueNos: nextLinked,
                lines: updatedLines,
              },
              true
            );
          } catch {
            // keep GRN saved even if requisition sync is blocked
          }
        }
      }

      if (editingGrn) {
        const deleteOps: Array<{ sub: 'purchases' | 'purchaseCharges' | 'issues'; docId: string }> = [
          ...editingGrn.originalPurchaseIds.map((pid) => ({ sub: 'purchases' as const, docId: pid })),
          ...(editingGrn.originalChargeId
            ? [{ sub: 'purchaseCharges' as const, docId: editingGrn.originalChargeId }]
            : []),
          ...editingGrn.originalDirectIssueIds.map((iid) => ({ sub: 'issues' as const, docId: iid })),
        ];
        if (deleteOps.length > 0) {
          await batchDeleteSubdocs(wsId, deleteOps);
        }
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
    } catch (err) {
      notify('error', `Failed to save Purchase Invoice (GRN): ${extractReadableError(err)}`);
    } finally {
      setSavingGrn(false);
    }
  };

  const handleApplyUploadedInvoice = async (payload: InvoiceApplyPayload) => {
    let touchedMasters = false;
    let finalVendorName = payload.vendorName.trim();

    // 1. Create new vendor in Vendor Master if user confirmed a new vendor
    if (
      payload.createNewVendor &&
      finalVendorName &&
      !sortedVendors.some((v) => normKey(v.name) === normKey(finalVendorName))
    ) {
      const supDocId = sanitizeDocId(`sup_${normKey(finalVendorName)}`);
      const supLegacyId = nextLegacyId(data.suppliers);
      await saveSubdoc(wsId, 'suppliers', supDocId, {
        legacyId: supLegacyId,
        name: clampStr(finalVendorName, 160),
        phone: clampStr(payload.newVendorPhone || '', 40),
        email: '',
        openingBalance: 0,
        openingDate: payload.invoiceDate || dt || todayStr(),
        categories: [],
      });
      setLocalCreatedVendors((prev) => [
        ...prev,
        {
          id: supDocId,
          workspaceId: wsId,
          legacyId: supLegacyId,
          name: clampStr(finalVendorName, 160),
          phone: clampStr(payload.newVendorPhone || '', 40),
          email: '',
          openingBalance: 0,
          openingDate: payload.invoiceDate || dt || todayStr(),
          categories: [],
        },
      ]);
      touchedMasters = true;
    } else if (finalVendorName) {
      const existingSup = sortedVendors.find((v) => normKey(v.name) === normKey(finalVendorName));
      if (existingSup) finalVendorName = existingSup.name;
    }

    // 2. Create any unmapped new items in Item Master so GRN saves cleanly
    let nextItemLeg = nextLegacyId(data.items);
    const createdItemsList: ItemDoc[] = [];
    for (const ni of payload.createNewItems) {
      if (sortedItems.some((x) => normKey(x.name) === normKey(ni.name))) continue;
      const itemDocId = sanitizeDocId(`item_${normKey(ni.name)}`);
      const safeName = clampStr(ni.name, 180);
      const safeBrand = clampStr(ni.brand || '', 120);
      const safePack = clampStr(ni.packSize || 'LOOSE', 40) || 'LOOSE';
      const safeUom = clampStr(ni.uom || 'NOS', 40) || 'NOS';
      const safeCapUom = clampStr(ni.packCapacityUom || safeUom, 40) || safeUom;
      const itemPayload = {
        legacyId: nextItemLeg++,
        name: safeName,
        department: '',
        brand: safeBrand,
        brands: safeBrand ? [safeBrand] : [],
        hsnCode: clampStr(ni.hsnCode || '', 30),
        category: '',
        subCategory: '',
        packSize: safePack,
        packQty: ni.packQty > 0 ? ni.packQty : 1,
        packCapacityUom: safeCapUom,
        uom: safeUom,
        unit: safeUom,
        gst: Math.min(100, Math.max(0, Number(ni.gst || 0))),
        minStock: 0,
        minStockUnit: safeUom,
      };
      await saveSubdoc(wsId, 'items', itemDocId, itemPayload);
      createdItemsList.push({
        id: itemDocId,
        workspaceId: wsId,
        ...itemPayload,
      });
      touchedMasters = true;
    }
    if (createdItemsList.length > 0) {
      setLocalCreatedItems((prev) => [...prev, ...createdItemsList]);
    }

    // 3. Update primary brand on matched Item Master docs ONLY when user checked "Update Brand in Item Master".
    // Existing historical purchases / FIFO lots are NEVER modified.
    if (payload.brandUpdates.length > 0) {
      await Promise.all(
        payload.brandUpdates.map(async (bu) => {
          const itMaster = sortedItems.find((x) => x.id === bu.itemId);
          const mergedMap = new Map<string, string>();
          mergedMap.set(normKey(bu.newBrand), bu.newBrand);
          if (itMaster?.brand) {
            const k = normKey(itMaster.brand);
            if (!mergedMap.has(k)) mergedMap.set(k, itMaster.brand);
          }
          for (const existingB of itMaster?.brands || []) {
            const clean = existingB.trim();
            if (!clean) continue;
            const k = normKey(clean);
            if (!mergedMap.has(k)) mergedMap.set(k, clean);
          }
          await saveSubdoc(
            wsId,
            'items',
            bu.itemId,
            {
              brand: clampStr(bu.newBrand, 120),
              brands: Array.from(mergedMap.values()).slice(0, 40),
            },
            true
          );
        })
      );
      touchedMasters = true;
    }

    // 4. Apply extracted header & lines straight into existing GRN form state
    if (finalVendorName) setSupplier(finalVendorName);
    if (payload.invoiceNo) setInvoice(payload.invoiceNo);
    if (payload.invoiceDate) setDt(payload.invoiceDate);
    setPurchaseType(payload.purchaseType);
    if (payload.purchaseType === 'CASH') {
      setPayDate(payload.invoiceDate || dt || todayStr());
      setPayTime(nowTimeHm());
    }
    if (payload.discountAmount > 0 || payload.replaceExistingLines) {
      setDiscountType('AMOUNT');
      setDiscountVal(String(payload.discountAmount || 0));
    }
    if (payload.transportAmount > 0 || payload.replaceExistingLines) {
      setTransport(String(payload.transportAmount || 0));
    }
    if (payload.roundOff !== 0 || payload.replaceExistingLines) {
      setRoundOff(String(payload.roundOff || 0));
    }

    const mappedLines: DraftPurchaseLine[] = payload.lines.map((ln) => ({
      item: ln.item,
      brand: ln.brand,
      hsnCode: ln.hsnCode,
      category: ln.category,
      packSize: ln.packSize || 'LOOSE',
      packQty: ln.packQty > 0 ? ln.packQty : 1,
      packCapacityUom: ln.packCapacityUom || ln.uom,
      uom: ln.uom || 'NOS',
      qty: ln.qty,
      rate: ln.rate,
      gst: ln.gst,
      expiryDate: ln.expiryDate || '',
      directIssue: 'NO',
      directSplits: [],
    }));

    setCart((prev) => (payload.replaceExistingLines ? mappedLines : [...prev, ...mappedLines]));

    if (touchedMasters) {
      await onReload();
    }

    const extraNotes: string[] = [];
    if (payload.brandUpdates.length > 0) {
      extraNotes.push(`${payload.brandUpdates.length} brand(s) updated in Item Master`);
    }
    if (createdItemsList.length > 0) {
      extraNotes.push(`${createdItemsList.length} new item(s) added`);
    }
    if (payload.createNewVendor && finalVendorName) {
      extraNotes.push(`vendor "${finalVendorName}" added`);
    }
    notify(
      'success',
      `Loaded ${mappedLines.length} invoice line(s) into GRN as ${payload.purchaseType}${
        extraNotes.length ? ` (${extraNotes.join(', ')})` : ''
      }. Review & click Save GRN.`
    );
  };

  const allSortedInvoiceGroups = useMemo(
    () =>
      [...vendorInvoiceGroups(data)].sort((a, b) => (a.dt > b.dt ? -1 : 1)),
    [data.purchases, data.purchaseCharges]
  );

  const recentInvoices = useMemo(() => {
    const q = invSearch.trim().toLowerCase();
    const filtered = q
      ? allSortedInvoiceGroups.filter(
          (g) =>
            g.supplier.toLowerCase().includes(q) ||
            g.invoice.toLowerCase().includes(q) ||
            g.grnNo.toLowerCase().includes(q) ||
            g.lines.some((l) => (l.hsnCode || '').toLowerCase().includes(q))
        )
      : allSortedInvoiceGroups;
    return filtered.slice(0, 60);
  }, [allSortedInvoiceGroups, invSearch]);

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
    const distinctDraftVendors = Array.from(
      new Set(poLines.map((l) => (l.vendor || poSupplier || '').trim()).filter(Boolean))
    );

    return (
      <div className="space-y-6">
        {confirmDialog}
        <SectionHeader
          title="Purchase Orders (PO)"
          subtitle="Assign each material to its vendor, auto-split vendor POs, and dispatch directly via WhatsApp or Email."
        />

        {poDispatchResult ? (
          <div className="fixed inset-0 z-50 bg-slate-900/55 flex items-center justify-center p-4 no-print">
            <div className="bg-white border border-slate-200 rounded-xl shadow-2xl max-w-2xl w-full max-h-[90vh] flex flex-col overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 bg-gradient-to-r from-emerald-50 via-white to-sky-50 flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                    <Send className="w-4 h-4 text-emerald-700" />
                    PO Created &amp; Ready to Send ({poDispatchResult.pos.length} Vendor PO{poDispatchResult.pos.length > 1 ? 's' : ''})
                  </h3>
                  <p className="text-xs text-slate-600 mt-0.5">
                    Click WhatsApp or Email below to dispatch each vendor&apos;s order immediately.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setPoDispatchResult(null)}
                  className="p-1 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="p-5 overflow-y-auto space-y-3">
                {poDispatchResult.pos.map((po) => {
                  const vendorObj = getVendorByName(po.supplier);
                  const tot = po.lines.reduce((s, l) => s + Number(l.amount || 0), 0);
                  const waHref = buildPoWhatsappLink(po);
                  const mailHref = buildPoMailtoLink(po);
                  const msg = buildPoOrderMessage(po);
                  return (
                    <div key={po.id} className="border border-slate-200 rounded-lg p-3.5 bg-slate-50/70 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="text-sm font-bold text-slate-900 num">
                            {po.poNo} · {po.supplier}
                          </div>
                          <div className="text-xs text-slate-500 num">
                            {po.lines.length} item(s) · Total {formatINR(tot)} · Phone:{' '}
                            {vendorObj?.phone || 'Not set'} · Email: {vendorObj?.email || 'Not set'}
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <a
                            href={waHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={() => void markPoDispatched(po, 'WHATSAPP')}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold"
                          >
                            <MessageCircle className="w-3.5 h-3.5" />
                            Send WhatsApp
                          </a>
                          <a
                            href={mailHref}
                            onClick={() => void markPoDispatched(po, 'EMAIL')}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold"
                          >
                            <Mail className="w-3.5 h-3.5" />
                            Send Email
                          </a>
                          <button
                            type="button"
                            onClick={() => {
                              void navigator.clipboard?.writeText(msg).then(() => {
                                setPoCopiedKey(po.poNo);
                                setTimeout(() => setPoCopiedKey(''), 2000);
                              });
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-300 bg-white text-slate-700 text-xs font-medium hover:bg-slate-100 cursor-pointer"
                          >
                            {poCopiedKey === po.poNo ? (
                              <>
                                <Check className="w-3.5 h-3.5 text-emerald-600" />
                                Copied
                              </>
                            ) : (
                              <>
                                <Copy className="w-3.5 h-3.5" />
                                Copy
                              </>
                            )}
                          </button>
                        </div>
                      </div>
                      <div className="text-xs text-slate-700 bg-white border border-slate-200 rounded p-2 whitespace-pre-line font-mono max-h-32 overflow-y-auto">
                        {msg}
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex justify-end">
                <button
                  type="button"
                  onClick={() => setPoDispatchResult(null)}
                  className={btnPrimaryCls}
                >
                  Done
                </button>
              </div>
            </div>
          </div>
        ) : null}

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
                <div className="mt-2 flex flex-wrap gap-2 justify-end no-print">
                  <a
                    href={buildPoWhatsappLink(printPo)}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => void markPoDispatched(printPo, 'WHATSAPP')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold"
                  >
                    <MessageCircle className="w-3.5 h-3.5" /> WhatsApp
                  </a>
                  <a
                    href={buildPoMailtoLink(printPo)}
                    onClick={() => void markPoDispatched(printPo, 'EMAIL')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold"
                  >
                    <Mail className="w-3.5 h-3.5" /> Email
                  </a>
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

        {!canRaisePo ? (
          <div className="bg-amber-50 border border-amber-300 rounded-lg p-4 text-sm text-amber-950 no-print">
            <strong>Store Access Only:</strong> Departments only submit Stock Requisitions to Store. Only the <strong>Store team / Admin</strong> can raise Purchase Orders after receiving requisitions in Store.
          </div>
        ) : null}

        {/* Requisitions Received & Ready for Purchase Order */}
        <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3 no-print">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <ClipboardList className="w-4 h-4 text-teal-700" />
              Store Requisitions Ready for PO ({readyRequisitionsForPo.length})
            </div>
            <span className="text-xs text-slate-500">
              Only Store receives department requisitions &amp; raises vendor POs
            </span>
          </div>
          {readyRequisitionsForPo.length === 0 ? (
            <p className="text-xs text-slate-500">
              No pending approved requisitions in Store right now. Departments submit requisitions first; Store receives them and raises POs here.
            </p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5 max-h-60 overflow-y-auto">
              {readyRequisitionsForPo.map((r) => {
                const isMain = isMainKitchenDepartment(r.department);
                const linkedPos = linkedReqPoLookup.get(normKey(r.reqNo)) || [];
                const alreadyInDraft = poLinkedReqNos.includes(r.reqNo);
                const sourceCount = r.sourceReqNos?.length || 0;
                const isStoreReceived = Boolean(r.storeReceivedBy);
                return (
                  <div
                    key={r.id}
                    className={`border rounded-md p-2.5 flex flex-col justify-between gap-2 text-xs ${
                      isStoreReceived
                        ? 'border-teal-300 bg-teal-50/35'
                        : 'border-slate-200 bg-slate-50/70'
                    }`}
                  >
                    <div>
                      <div className="flex items-center justify-between gap-1 flex-wrap">
                        <span className="font-semibold text-slate-900 num">{r.reqNo}</span>
                        <div className="flex items-center gap-1 flex-wrap">
                          {isStoreReceived ? (
                            <span className="px-1.5 py-0.5 text-[10px] font-semibold rounded border text-emerald-800 bg-emerald-50 border-emerald-200">
                              Store Received
                            </span>
                          ) : (
                            <span className="px-1.5 py-0.5 text-[10px] font-semibold rounded border text-amber-800 bg-amber-50 border-amber-200">
                              Pending Receive
                            </span>
                          )}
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
                        {r.storeReceivedBy ? ` · Recv: ${r.storeReceivedBy}` : ''}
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
                            return `${l.item} (${formatQty(rem > 0 ? rem : l.requestedQty)} ${l.uom}${
                              res.isPack ? ` · ${res.measureText}` : ''
                            })${l.note ? ` [${l.note}]` : ''}`;
                          })
                          .join(', ')}
                      </div>
                      {linkedPos.length > 0 ? (
                        <div className="text-[10px] font-semibold text-sky-700 mt-1 num">
                          PO Placed: {linkedPos.join(', ')}
                        </div>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {!isStoreReceived ? (
                        <>
                          <button
                            type="button"
                            disabled={!canRaisePo}
                            onClick={() => void handleStoreReceiveReqForPo(r, false)}
                            className={`${btnSecondaryCls} py-1 px-2 text-xs disabled:opacity-50`}
                          >
                            Receive
                          </button>
                          <button
                            type="button"
                            disabled={!canRaisePo}
                            onClick={() => void handleStoreReceiveReqForPo(r, true)}
                            className={`${btnPrimaryCls} py-1 text-xs flex-1 disabled:opacity-50`}
                          >
                            Receive &amp; Load PO
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          disabled={!canRaisePo}
                          onClick={() => loadRequisitionIntoPo(r)}
                          className={`${
                            alreadyInDraft ? btnSecondaryCls : btnPrimaryCls
                          } py-1 text-xs w-full disabled:opacity-50`}
                        >
                          {alreadyInDraft ? 'Loaded in PO Draft' : 'Load Received Req into PO'}
                        </button>
                      )}
                    </div>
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
              <label className={labelCls}>Default Vendor (Optional — or select per Material below)</label>
              <select className={selectCls} value={poSupplier} onChange={(e) => handlePoSupplierChange(e.target.value)}>
                <option value="">Multi-Vendor / Auto-Map per Item</option>
                {sortedVendors.map((v) => (
                  <option key={v.id} value={v.name}>{v.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Item / Material *</label>
              <SearchableItemSelect
                items={sortedItems}
                value={poItem}
                onSelect={handlePoItemSelect}
                addedSet={poCartItemSet}
                placeholder="Type any words to search item..."
                getRightMeta={(it) =>
                  itemNatureLabel(classifyItemNature(it, undefined, data.categories), {
                    category: it.category,
                    subCategory: it.subCategory,
                    categoriesMaster: data.categories,
                  })
                }
              />
              {selectedPoItemMissingMainReq ? (
                <p className="text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1 mt-1">
                  Perishable item — no active MAIN KITCHEN Stock Requisition found. Raise a Main Kitchen requisition before saving PO.
                </p>
              ) : null}
            </div>
            <div>
              <label className={labelCls}>Brand (Optional)</label>
              <input
                type="text"
                list="po-brand-list"
                className={inputCls}
                value={poBrand}
                onChange={(e) => setPoBrand(e.target.value)}
                placeholder="e.g. AMUL, MILKY MIST"
                maxLength={120}
              />
              <datalist id="po-brand-list">
                {poItemBrandChoices.map((b) => (
                  <option key={b} value={b} />
                ))}
              </datalist>
              {poItemBrandChoices.length > 0 ? (
                <div className="flex flex-wrap gap-1 mt-1">
                  {poItemBrandChoices.map((b) => (
                    <button
                      key={b}
                      type="button"
                      onClick={() => setPoBrand(b)}
                      className={`px-1.5 py-0.5 text-[10px] font-medium rounded border cursor-pointer ${
                        normKey(poBrand) === normKey(b)
                          ? 'bg-teal-700 text-white border-teal-700'
                          : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {b}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
            <div>
              <label className={labelCls}>Send This Material To Vendor *</label>
              <select
                className={selectCls}
                value={poLineVendor}
                onChange={(e) => handlePoLineVendorChange(e.target.value)}
              >
                <option value="">Select Vendor for This Item</option>
                {sortedVendors.map((v) => (
                  <option key={v.id} value={v.name}>
                    {v.name}
                    {v.phone ? ` (${v.phone})` : ''}
                  </option>
                ))}
              </select>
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
              <Plus className="w-4 h-4" /> Add Material to PO Basket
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
              <div className="space-y-1.5">
                {distinctDraftVendors.length > 1 ? (
                  <div className="text-[11px] font-semibold text-indigo-800 bg-indigo-50 border border-indigo-200 rounded px-2.5 py-1.5">
                    Auto-Split: {distinctDraftVendors.length} Vendors selected — saving creates {distinctDraftVendors.length} separate POs &amp; dispatches to each vendor.
                  </div>
                ) : null}
                <div className="border border-slate-200 rounded-md divide-y divide-slate-100 max-h-60 overflow-y-auto">
                  {poLines.map((l, idx) => (
                    <div key={idx} className="px-2.5 py-2 space-y-1.5 text-xs bg-white">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900 truncate">
                          {l.item}{l.brand ? ` (${l.brand})` : ''} · {formatQty(l.qty)} {l.uom} @ {formatINR(l.rate)}
                        </span>
                        <button
                          type="button"
                          onClick={() => setPoLines((prev) => prev.filter((_, i) => i !== idx))}
                          className="text-red-600 shrink-0 cursor-pointer"
                          title="Remove item"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <select
                        className={`w-full px-2 py-1 text-[11px] border rounded ${
                          !(l.vendor || poSupplier)
                            ? 'border-red-400 bg-red-50 text-red-900'
                            : 'border-slate-200 bg-slate-50 text-slate-800'
                        }`}
                        value={l.vendor || poSupplier || ''}
                        onChange={(e) => handleUpdateDraftPoLineVendor(idx, e.target.value)}
                      >
                        <option value="">Select Vendor for this item *</option>
                        {sortedVendors.map((v) => (
                          <option key={v.id} value={v.name}>
                            {v.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            <div>
              <label className={labelCls}>Notes</label>
              <input type="text" className={inputCls} value={poNotes} onChange={(e) => setPoNotes(e.target.value)} maxLength={400} />
            </div>

            <div>
              <label className={labelCls}>Auto-Send PO Order to Vendor(s)</label>
              <select
                className={selectCls}
                value={poDispatchChannel}
                onChange={(e) =>
                  setPoDispatchChannel(e.target.value as 'WHATSAPP' | 'EMAIL' | 'BOTH' | 'NONE')
                }
              >
                <option value="WHATSAPP">WhatsApp Automatically on Save</option>
                <option value="EMAIL">Email Automatically on Save</option>
                <option value="BOTH">Both WhatsApp &amp; Email</option>
                <option value="NONE">Save Only (No Auto Dispatch)</option>
              </select>
            </div>

            <button type="button" disabled={savingPo} onClick={() => void handleSavePo()} className={`${btnPrimaryCls} w-full`}>
              <Send className="w-4 h-4" />
              {savingPo
                ? 'Creating PO...'
                : poDispatchChannel === 'NONE'
                ? 'Save Purchase Order(s)'
                : `Save & Send PO (${poDispatchChannel})`}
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
                    <th className="px-4 py-2.5 text-right">Actions &amp; Send</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {[...data.purchaseOrders]
                    .sort((a, b) => (a.dt !== b.dt ? (a.dt > b.dt ? -1 : 1) : (b.poNo || '').localeCompare(a.poNo || '')))
                    .slice(0, poVisibleLimit)
                    .map((po) => {
                      const tot = po.lines.reduce((s, l) => s + Number(l.amount || 0), 0);
                      return (
                        <tr key={po.id} className="hover:bg-slate-50/70">
                          <td className="px-4 py-2.5 font-semibold num text-slate-900">
                            <div>{po.poNo}</div>
                            {po.sentVia ? (
                              <span className="inline-block mt-0.5 px-1.5 py-0.5 text-[10px] font-semibold rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
                                Sent · {po.sentVia}
                              </span>
                            ) : null}
                          </td>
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
                            <a
                              href={buildPoWhatsappLink(po)}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={() => void markPoDispatched(po, 'WHATSAPP')}
                              className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 hover:underline"
                              title="Send PO via WhatsApp"
                            >
                              <MessageCircle className="w-3.5 h-3.5" /> WA
                            </a>
                            <a
                              href={buildPoMailtoLink(po)}
                              onClick={() => void markPoDispatched(po, 'EMAIL')}
                              className="inline-flex items-center gap-1 text-xs font-semibold text-sky-700 hover:underline"
                              title="Send PO via Email"
                            >
                              <Mail className="w-3.5 h-3.5" /> Mail
                            </a>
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
            {data.purchaseOrders.length > poVisibleLimit ? (
              <div className="px-4 py-2.5 border-t border-slate-200 bg-slate-50 flex items-center justify-between text-xs text-slate-600">
                <span>
                  Showing {Math.min(poVisibleLimit, data.purchaseOrders.length)} of {data.purchaseOrders.length} POs
                </span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setPoVisibleLimit((n) => n + 80)}
                    className="font-semibold text-teal-700 hover:underline cursor-pointer"
                  >
                    Show More (+80)
                  </button>
                  <button
                    type="button"
                    onClick={() => setPoVisibleLimit(data.purchaseOrders.length)}
                    className="font-medium text-slate-600 hover:underline cursor-pointer"
                  >
                    Show All
                  </button>
                </div>
              </div>
            ) : null}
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
            <div className="flex items-center justify-between gap-1.5 mb-1">
              <label className="text-xs font-medium text-slate-600">Vendor *</label>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => openQuickMappingModal('BY_VENDOR')}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[11px] font-semibold text-indigo-800 bg-indigo-50 border border-indigo-200 rounded hover:bg-indigo-100 cursor-pointer"
                  title="Map / Assign existing items to Vendor without losing GRN entries"
                >
                  <Link2 className="w-3 h-3" />
                  Map Items
                </button>
                <button
                  type="button"
                  onClick={openQuickNewVendorModal}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[11px] font-semibold text-teal-800 bg-teal-50 border border-teal-300 rounded hover:bg-teal-100 cursor-pointer"
                  title="Create New Vendor & Map Items without losing GRN entries"
                >
                  <UserPlus className="w-3 h-3" />
                  New Vendor
                </button>
              </div>
            </div>
            <select
              className={selectCls}
              value={supplier}
              onChange={(e) => {
                const nextSup = e.target.value;
                setSupplier(nextSup);
                if (nextSup && lineItem) {
                  const contract = findContractRate(nextSup, lineItem, dt);
                  if (contract) {
                    setLineRate(String(contract.rate));
                    const qVal = Number(lineQty || 0);
                    if (qVal > 0) setLineTaxable((qVal * contract.rate).toFixed(2));
                  }
                }
              }}
            >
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
              className={`${inputCls} ${
                duplicateGrnMatch ? 'border-red-500 bg-red-50/40 text-red-900 focus:border-red-600' : ''
              }`}
              value={invoice}
              onChange={(e) => setInvoice(e.target.value)}
              placeholder="INV-2026-01"
              maxLength={100}
            />
            {duplicateGrnMatch ? (
              <div className="mt-1 text-[11px] font-semibold text-red-700">
                Duplicate GRN: Already saved as{' '}
                <span className="num">{duplicateGrnMatch.grnNo || 'GRN'}</span> on{' '}
                <span className="num">{duplicateGrnMatch.dt}</span> ({duplicateGrnMatch.lineCount} line(s)).
              </div>
            ) : null}
          </div>
          <div>
            <label className={labelCls}>Purchase Type</label>
            <select
              className={selectCls}
              value={purchaseType}
              onChange={(e) => {
                const nextType = e.target.value as 'CREDIT' | 'CASH';
                setPurchaseType(nextType);
                if (nextType === 'CASH') {
                  if (!payDate) setPayDate(dt || todayStr());
                  if (!payTime) setPayTime(nowTimeHm());
                }
              }}
            >
              <option value="CREDIT">CREDIT (Vendor Ledger)</option>
              <option value="CASH">CASH / UPI / BANK</option>
            </select>
          </div>
        </div>

        {purchaseType === 'CASH' ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 bg-slate-50 border border-slate-200 rounded-md p-3">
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
              <label className={labelCls}>Payment Date</label>
              <input
                type="date"
                className={inputCls}
                value={payDate}
                onChange={(e) => setPayDate(e.target.value)}
              />
            </div>
            <div>
              <label className={labelCls}>Payment Time</label>
              <input
                type="time"
                className={`${inputCls} num`}
                value={payTime}
                onChange={(e) => setPayTime(e.target.value)}
              />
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
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Add Invoice Line Item
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setInvoiceUploadOpen(true)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold text-white bg-emerald-700 border border-emerald-700 rounded-md hover:bg-emerald-800 cursor-pointer"
                title="Upload Vendor Invoice (Photo or PDF) to auto-fill GRN items, pack size, brand, GST & Cash/Credit"
              >
                <FileUp className="w-3.5 h-3.5" />
                Upload Invoice (Excel / Photo / PDF)
              </button>
              <button
                type="button"
                onClick={() => {
                  setReqLoadSearch('');
                  setReqLoadAutoDirect(true);
                  setReqLoadOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold text-emerald-900 bg-emerald-50 border border-emerald-300 rounded-md hover:bg-emerald-100 cursor-pointer"
                title="Load all items from a Main Kitchen or Approved Requisition directly into this GRN"
              >
                <ClipboardList className="w-3.5 h-3.5" />
                Load Requisition ({readyRequisitionsForPo.length})
              </button>
              <button
                type="button"
                onClick={openBulkAddModal}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold text-teal-900 bg-teal-50 border border-teal-300 rounded-md hover:bg-teal-100 cursor-pointer"
                title="Enter Qty & Rate for multiple vegetables/items at once and add all in 1 click"
              >
                <Plus className="w-3.5 h-3.5" />
                Multi-Item Bulk Add
              </button>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
            <div className="lg:col-span-2">
              <div className="flex items-center justify-between gap-2 mb-1">
                <label className="text-xs font-medium text-slate-600">Item *</label>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => openQuickMappingModal(lineItem ? 'BY_ITEM' : 'BY_VENDOR')}
                    className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold text-indigo-800 bg-indigo-50 border border-indigo-200 rounded hover:bg-indigo-100 cursor-pointer"
                    title="Map this Item to Vendors & Rates without losing current GRN entries"
                  >
                    <Link2 className="w-3 h-3" />
                    Map Vendor
                  </button>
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
              </div>
              <SearchableItemSelect
                items={vendorPrioritizedItems}
                value={lineItem}
                onSelect={handleSelectPurchaseItem}
                mappedSet={selectedSupplierMappedSet}
                addedSet={cartItemSet}
                placeholder="Type any words to search item (e.g. fresh cream 250)..."
              />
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
                list="grn-line-brand-list"
                className={inputCls}
                value={lineBrand}
                onChange={(e) => setLineBrand(e.target.value)}
                placeholder="Pick or type brand"
                maxLength={120}
              />
              <datalist id="grn-line-brand-list">
                {grnItemBrandChoices.map((b) => (
                  <option key={b} value={b} />
                ))}
              </datalist>
              {grnItemBrandChoices.length > 0 ? (
                <div className="flex flex-wrap gap-1 mt-1">
                  {grnItemBrandChoices.map((b) => (
                    <button
                      key={b}
                      type="button"
                      onClick={() => setLineBrand(b)}
                      className={`px-1.5 py-0.5 text-[10px] font-medium rounded border cursor-pointer ${
                        normKey(lineBrand) === normKey(b)
                          ? 'bg-teal-700 text-white border-teal-700'
                          : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {b}
                    </button>
                  ))}
                </div>
              ) : null}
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
                  const nextVal = e.target.value as 'YES' | 'NO' | 'SPLIT';
                  setLineDirectIssue(nextVal);
                  if (nextVal === 'NO') {
                    setLineDirectDept('');
                  } else if (nextVal === 'SPLIT') {
                    setLineDirectSplits((prev) => {
                      if (prev.length >= 2) return prev;
                      const firstDept = prev[0]?.department || lineDirectDept || '';
                      return [
                        { department: firstDept, qty: prev[0]?.qty || '' },
                        { department: '', qty: '' },
                      ];
                    });
                  }
                }}
              >
                <option value="NO">NO (Keep in Store)</option>
                <option value="YES">YES (Single Dept)</option>
                <option value="SPLIT">SPLIT (Multiple Depts)</option>
              </select>
            </div>
            <div>
              <label className={labelCls}>Direct Dept / Store</label>
              {lineDirectIssue === 'SPLIT' ? (
                <div className="px-2.5 py-2 text-xs font-medium rounded-md border border-indigo-200 bg-indigo-50 text-indigo-900">
                  Multi-Dept ({lineDirectSplits.filter((s) => s.department && Number(s.qty || 0) > 0).length} selected)
                </div>
              ) : (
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
              )}
            </div>
          </div>

          {lineDirectIssue === 'SPLIT' ? (
            (() => {
              const pQty = Math.max(0, Number(lineQty || 0));
              const splitSum = lineDirectSplits.reduce(
                (s, r) => s + (r.department ? Math.max(0, Number(r.qty || 0)) : 0),
                0
              );
              const remStore = Math.max(0, pQty - splitSum);
              const over = splitSum > pQty + 1e-6;
              return (
                <div className="mt-3 p-3 rounded-lg border border-indigo-200 bg-indigo-50/60 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="font-semibold text-indigo-950">
                        Split Single Item Across Multiple Departments
                      </span>
                      <span className="text-slate-700 num">
                        Purchased: <strong>{formatQty(pQty)} {lineUom}</strong>
                      </span>
                      <span className={`num font-semibold ${over ? 'text-red-700' : 'text-indigo-900'}`}>
                        Direct Issued: {formatQty(splitSum)} {lineUom}
                      </span>
                      <span className="text-emerald-900 num">
                        Left in Store: <strong>{formatQty(remStore)} {lineUom}</strong>
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setLineDirectSplits((prev) => [...prev, { department: '', qty: '' }])
                        }
                        className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-indigo-900 bg-white border border-indigo-300 rounded hover:bg-indigo-100 cursor-pointer"
                      >
                        <Plus className="w-3 h-3" />
                        Add Dept
                      </button>
                      <button
                        type="button"
                        onClick={() => setLineDirectSplits([{ department: '', qty: '' }])}
                        className="px-2 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-100 cursor-pointer"
                      >
                        Clear
                      </button>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                    {lineDirectSplits.map((row, rIdx) => (
                      <div
                        key={rIdx}
                        className="flex items-center gap-1.5 bg-white p-1.5 rounded border border-indigo-100"
                      >
                        <select
                          className="flex-1 min-w-0 px-2 py-1 text-xs border border-slate-300 rounded bg-white text-slate-800"
                          value={row.department}
                          onChange={(e) => {
                            const val = e.target.value;
                            setLineDirectSplits((prev) =>
                              prev.map((x, i) => (i === rIdx ? { ...x, department: val } : x))
                            );
                          }}
                        >
                          <option value="">Select Dept...</option>
                          {sortedDepts.map((d) => (
                            <option key={d.id} value={d.name}>
                              {d.name}
                            </option>
                          ))}
                        </select>
                        <input
                          type="number"
                          step="any"
                          min="0"
                          placeholder="Qty"
                          className="w-20 px-2 py-1 text-right text-xs border border-slate-300 rounded num bg-white"
                          value={row.qty}
                          onChange={(e) => {
                            const val = e.target.value;
                            setLineDirectSplits((prev) =>
                              prev.map((x, i) => (i === rIdx ? { ...x, qty: val } : x))
                            );
                          }}
                        />
                        {lineDirectSplits.length > 1 ? (
                          <button
                            type="button"
                            onClick={() =>
                              setLineDirectSplits((prev) => prev.filter((_, i) => i !== rIdx))
                            }
                            className="p-1 text-slate-400 hover:text-red-600 cursor-pointer"
                            title="Remove department row"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        ) : null}
                      </div>
                    ))}
                  </div>
                  {over ? (
                    <div className="text-[11px] font-medium text-red-700">
                      Split quantities exceed purchased quantity ({formatQty(pQty)} {lineUom}). Reduce split quantities to match or keep extra in Store.
                    </div>
                  ) : null}
                </div>
              );
            })()
          ) : null}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs flex flex-wrap items-center gap-2">
              {(() => {
                const q = Number(lineQty || 0);
                const r = Number(lineRate || 0);
                const gstPct = Math.min(100, Math.max(0, Number(lineGst || 0)));
                const taxable = lineTaxable !== '' ? Math.max(0, Number(lineTaxable || 0)) : Math.max(0, q * r);
                const gstAmt = (taxable * gstPct) / 100;
                const lineTotal = taxable + gstAmt;
                if (q > 0 || taxable > 0) {
                  return (
                    <span className="inline-flex items-center gap-2 px-2.5 py-1 rounded bg-slate-100 border border-slate-200 text-slate-800 num">
                      <span>Taxable: <strong>{formatINR(taxable)}</strong></span>
                      <span className="text-slate-400">+</span>
                      <span>GST ({formatQty(gstPct)}%): <strong>{formatINR(gstAmt)}</strong></span>
                      <span className="text-slate-400">=</span>
                      <span className="text-teal-800 font-semibold">Line Total: {formatINR(lineTotal)}</span>
                    </span>
                  );
                }
                return null;
              })()}
              {lineDirectIssue === 'YES' && lineDirectDept ? (
                <span className="inline-flex items-center gap-2 px-2.5 py-1 rounded bg-emerald-50 border border-emerald-200 text-emerald-900">
                  Direct Issue stays ON for next lines: <strong>{lineDirectDept}</strong>
                  <button
                    type="button"
                    onClick={() => {
                      setLineDirectIssue('NO');
                      setLineDirectDept('');
                    }}
                    className="underline text-emerald-700 hover:text-emerald-950 cursor-pointer"
                  >
                    Switch to Store
                  </button>
                </span>
              ) : (
                <span className="text-slate-500">
                  Tip: Use <strong>Load Requisition</strong> or <strong>Multi-Item Bulk Add</strong> to add many items &amp; Direct Issue at once.
                </span>
              )}
            </div>
            <button type="button" onClick={addPurchaseLine} className={btnPrimaryCls}>
              <Plus className="w-4 h-4" /> Add Line
            </button>
          </div>
        </div>

        {/* Cart Table */}
        {cart.length > 0 ? (
          <div className="border border-slate-200 rounded-md overflow-hidden">
            <div className="px-3.5 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-semibold text-slate-800">
                  Invoice Cart ({cart.length} item{cart.length > 1 ? 's' : ''})
                </span>
                {grnLinkedReqs.length > 0 ? (
                  <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-900 font-medium">
                    Linked Req: {grnLinkedReqs.map((r) => `${r.reqNo} (${r.department})`).join(', ')}
                    <button
                      type="button"
                      onClick={() => setGrnLinkedReqs([])}
                      className="text-emerald-700 hover:text-emerald-950 underline cursor-pointer"
                    >
                      Clear
                    </button>
                  </span>
                ) : null}
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className="text-slate-600 font-medium">Bulk Direct Issue All:</span>
                <select
                  className="px-2 py-1 text-xs border border-slate-300 rounded bg-white text-slate-800"
                  value={
                    cartBulkDept ||
                    lineDirectDept ||
                    sortedDepts.find((d) => isMainKitchenDepartment(d.name))?.name ||
                    sortedDepts[0]?.name ||
                    ''
                  }
                  onChange={(e) => setCartBulkDept(e.target.value)}
                >
                  {sortedDepts.map((d) => (
                    <option key={d.id} value={d.name}>
                      {d.name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => {
                    const target =
                      cartBulkDept ||
                      lineDirectDept ||
                      sortedDepts.find((d) => isMainKitchenDepartment(d.name))?.name ||
                      sortedDepts[0]?.name ||
                      '';
                    if (!target) {
                      notify('error', 'No Department / Store found.');
                      return;
                    }
                    applyDirectIssueToAllCart(target);
                  }}
                  className="px-2.5 py-1 text-xs font-semibold rounded bg-emerald-600 text-white hover:bg-emerald-700 cursor-pointer"
                >
                  Issue All to Dept
                </button>
                <button
                  type="button"
                  onClick={() => applyDirectIssueToAllCart('')}
                  className="px-2 py-1 text-xs font-medium rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 cursor-pointer"
                >
                  All Keep in Store
                </button>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                  <tr>
                    <th className="px-3 py-2">Item</th>
                    <th className="px-3 py-2">HSN</th>
                    <th className="px-3 py-2 text-right">Qty</th>
                    <th className="px-3 py-2">UOM</th>
                    <th className="px-3 py-2">Pack Size</th>
                    <th className="px-3 py-2 text-right">Rate (₹)</th>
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
                    const currentSingleDept =
                      l.directIssue === 'YES' && l.directSplits.length === 1
                        ? l.directSplits[0].department
                        : '';
                    return (
                      <tr key={idx}>
                        <td className="px-3 py-2 font-medium text-slate-900">
                          <div>{l.item}</div>
                          <div className="mt-0.5 flex items-center gap-1">
                            <input
                              type="text"
                              className="w-32 px-1.5 py-0.5 text-[11px] font-normal border border-slate-200 rounded bg-slate-50 text-slate-700 focus:bg-white focus:border-teal-500"
                              value={l.brand}
                              onChange={(e) => updateCartLine({ brand: e.target.value })}
                              placeholder="Brand (optional)"
                              maxLength={120}
                            />
                          </div>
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
                          <input
                            type="number"
                            step="any"
                            min={0.001}
                            className="w-20 px-1.5 py-1 text-right text-xs border border-slate-300 rounded num bg-white"
                            value={l.qty}
                            onChange={(e) =>
                              updateCartLine({ qty: Math.max(0, Number(e.target.value || 0)) })
                            }
                          />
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
                          <input
                            type="number"
                            step="0.0001"
                            min={0}
                            className="w-24 px-1.5 py-1 text-right text-xs border border-slate-300 rounded num bg-white"
                            value={l.rate}
                            onChange={(e) =>
                              updateCartLine({ rate: Math.max(0, Number(e.target.value || 0)) })
                            }
                          />
                        </td>
                        <td className="px-3 py-2 text-right num">
                          <input
                            type="number"
                            step="0.01"
                            min={0}
                            max={100}
                            className="w-16 px-1.5 py-1 text-right text-xs border border-slate-300 rounded num bg-white"
                            value={l.gst}
                            onChange={(e) =>
                              updateCartLine({
                                gst: Math.min(100, Math.max(0, Number(e.target.value || 0))),
                              })
                            }
                          />
                        </td>
                        <td className="px-3 py-2 text-right num font-semibold">{formatINR(lt)}</td>
                        <td className="px-3 py-2 text-xs text-slate-600">
                          {(() => {
                            const splitTotal = l.directSplits.reduce((s, sp) => s + Number(sp.qty || 0), 0);
                            const remStore = Math.max(0, l.qty - splitTotal);
                            const openCartSplitModal = () => {
                              setSplitModalIdx(idx);
                              setSplitModalRows(
                                l.directSplits.length > 0
                                  ? l.directSplits.map((s) => ({
                                      department: s.department,
                                      qty: String(s.qty),
                                    }))
                                  : [
                                      { department: '', qty: '' },
                                      { department: '', qty: '' },
                                    ]
                              );
                            };
                            if (l.directSplits.length > 1 || (l.directSplits.length === 1 && remStore > 1e-6)) {
                              return (
                                <div className="space-y-1">
                                  <div className="flex flex-wrap gap-1">
                                    {l.directSplits.map((s, si) => (
                                      <span
                                        key={si}
                                        className="inline-flex items-center px-1.5 py-0.5 rounded bg-indigo-50 border border-indigo-200 text-indigo-900 font-medium num"
                                      >
                                        {s.department}: {formatQty(s.qty)}
                                      </span>
                                    ))}
                                    {remStore > 1e-6 ? (
                                      <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-700 num">
                                        Store: {formatQty(remStore)}
                                      </span>
                                    ) : null}
                                  </div>
                                  <div className="flex items-center gap-2">
                                    <button
                                      type="button"
                                      onClick={openCartSplitModal}
                                      className="text-[11px] font-semibold text-indigo-700 hover:underline cursor-pointer"
                                    >
                                      Edit Split
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => updateCartLine({ directIssue: 'NO', directSplits: [] })}
                                      className="text-[11px] text-teal-700 hover:underline cursor-pointer"
                                    >
                                      Store
                                    </button>
                                  </div>
                                </div>
                              );
                            }
                            return (
                              <div className="flex items-center gap-1.5">
                                <select
                                  className={`px-2 py-1 text-xs border rounded ${
                                    l.directIssue === 'YES' && currentSingleDept
                                      ? 'border-emerald-300 bg-emerald-50 text-emerald-900 font-medium'
                                      : 'border-slate-300 bg-white text-slate-700'
                                  }`}
                                  value={currentSingleDept}
                                  onChange={(e) => {
                                    const dept = e.target.value;
                                    if (dept) {
                                      updateCartLine({
                                        directIssue: 'YES',
                                        directSplits: [{ department: dept, qty: l.qty }],
                                      });
                                    } else {
                                      updateCartLine({ directIssue: 'NO', directSplits: [] });
                                    }
                                  }}
                                >
                                  <option value="">Keep in Store</option>
                                  {sortedDepts.map((d) => (
                                    <option key={d.id} value={d.name}>
                                      → {d.name}
                                    </option>
                                  ))}
                                </select>
                                <button
                                  type="button"
                                  onClick={openCartSplitModal}
                                  className="px-2 py-1 text-[11px] font-semibold text-indigo-800 bg-indigo-50 border border-indigo-200 rounded hover:bg-indigo-100 cursor-pointer shrink-0"
                                  title="Issue this item across multiple departments"
                                >
                                  Split
                                </button>
                              </div>
                            );
                          })()}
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
            </div>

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
                <label className={labelCls}>Transport / Delivery (₹) → Expenses</label>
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
                <th className="px-4 py-2.5 text-right">
                  {hasGrnPaymentEditAccess ? 'Actions' : 'Delete'}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {recentInvoices.map((g, i) => (
                <tr key={i} className="hover:bg-slate-50/70">
                  <td className="px-4 py-2 num text-slate-600">{g.dt}</td>
                  <td className="px-4 py-2 num font-medium text-slate-800">{g.grnNo || '-'}</td>
                  <td className="px-4 py-2 font-medium text-slate-900">{g.invoice}</td>
                  <td className="px-4 py-2 text-slate-700">{g.supplier}</td>
                  <td className="px-4 py-2 text-xs font-medium">
                    <div>{g.purchaseType}</div>
                    {g.purchaseType === 'CASH' && g.charge?.payMode ? (
                      <div className="text-[11px] font-normal text-slate-500 num">
                        {g.charge.payMode}
                        {g.charge.payDate || g.charge.payTime
                          ? ` · ${[g.charge.payDate, g.charge.payTime].filter(Boolean).join(' ')}`
                          : ''}
                      </div>
                    ) : null}
                  </td>
                  <td className="px-4 py-2 text-right num">{g.lines.length}</td>
                  <td className="px-4 py-2 text-right num font-semibold">{formatINR(g.total)}</td>
                  <td className="px-4 py-2 text-right whitespace-nowrap space-x-2">
                    {hasGrnPaymentEditAccess ? (
                      <button
                        type="button"
                        onClick={() => openGrnPaymentEdit(g)}
                        title="Edit Payment Mode (Cash ↔ Credit) without changing items or FIFO"
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-amber-900 bg-amber-50 border border-amber-200 rounded-md hover:bg-amber-100 cursor-pointer"
                      >
                        <CreditCard className="w-3.5 h-3.5" />
                        Payment Mode
                      </button>
                    ) : null}
                    {isAdmin ? (
                      <button
                        type="button"
                        onClick={() => startEditGrn(g)}
                        title="Edit Full Purchase GRN (Admin Only)"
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
                            const deleteOps: Array<{
                              sub: 'purchases' | 'issues' | 'purchaseCharges';
                              docId: string;
                            }> = [
                              ...g.lines.map((l) => ({ sub: 'purchases' as const, docId: l.id })),
                              ...linkedDirectIssues.map((iss) => ({ sub: 'issues' as const, docId: iss.id })),
                              ...(g.charge ? [{ sub: 'purchaseCharges' as const, docId: g.charge.id }] : []),
                            ];
                            if (deleteOps.length > 0) {
                              await batchDeleteSubdocs(wsId, deleteOps);
                            }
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
        <div className="fixed inset-0 z-50 bg-slate-900/55 flex items-center justify-center p-4 no-print">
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
                  <label className={labelCls}>Category (Main) *</label>
                  <select
                    className={selectCls}
                    value={niCategory}
                    onChange={(e) => {
                      const nextMain = e.target.value;
                      setNiCategory(nextMain);
                      if (nextMain === '__NEW__') {
                        setNiSubCategory('');
                      } else {
                        const subs = quickSubCategoryOptionsFor(nextMain);
                        setNiSubCategory(subs[0] || '');
                      }
                    }}
                  >
                    <option value="">Select Main Category</option>
                    {quickPrimaryCategories.map((pName) => (
                      <option key={pName} value={pName}>
                        {pName}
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
                      placeholder="Enter new main category name"
                      maxLength={120}
                    />
                  ) : null}
                </div>

                <div>
                  <label className={labelCls}>Sub-Category *</label>
                  <select
                    className={selectCls}
                    value={
                      quickSubCategorySuggestions.some((sc) => normKey(sc) === normKey(niSubCategory))
                        ? niSubCategory
                        : niSubCategory
                        ? '__CUSTOM__'
                        : ''
                    }
                    onChange={(e) => {
                      if (e.target.value === '__CUSTOM__') {
                        setNiSubCategory('');
                      } else {
                        setNiSubCategory(e.target.value);
                      }
                    }}
                  >
                    <option value="">Select Sub-Category</option>
                    {quickSubCategorySuggestions.map((sc) => (
                      <option key={sc} value={sc}>
                        {sc}
                      </option>
                    ))}
                    <option value="__CUSTOM__">+ Custom Sub-Category...</option>
                  </select>
                  {!quickSubCategorySuggestions.some((sc) => normKey(sc) === normKey(niSubCategory)) && (
                    <input
                      type="text"
                      className={`${inputCls} mt-1.5`}
                      value={niSubCategory}
                      onChange={(e) => setNiSubCategory(e.target.value)}
                      placeholder="Type custom Sub-Category (e.g. POULTRY)"
                      maxLength={120}
                    />
                  )}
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
                        ),
                        {
                          category: quickEffectiveCategory,
                          subCategory: niSubCategory,
                          categoriesMaster: data.categories,
                        }
                      )}
                      )
                    </option>
                    <option value="PERISHABLE">Perishable (Poultry, Meat, Sea Food, Cheese & Frozen, Veg, Fruits)</option>
                    <option value="DRY_GROCERY">Provision — Food & Beverages (Grocery, Beverages)</option>
                    <option value="GENERAL">Provision General Store (HK, Stationery, Packaging) / Expenses (Gas, Ice, Charcoal, Charges)</option>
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
                  <label className={labelCls}>Brand(s) (comma separated)</label>
                  <input
                    type="text"
                    className={inputCls}
                    value={niBrand}
                    onChange={(e) => setNiBrand(e.target.value)}
                    placeholder="e.g. AMUL, MILKY MIST"
                    maxLength={240}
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
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <label className="text-xs font-medium text-slate-600">Assign Primary Vendor</label>
                      <button
                        type="button"
                        onClick={openQuickNewVendorModal}
                        className="text-[11px] font-semibold text-teal-800 hover:underline cursor-pointer"
                      >
                        + New Vendor
                      </button>
                    </div>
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

      {quickVendorOpen ? (
        <div className="fixed inset-0 z-[60] bg-slate-900/55 flex items-center justify-center p-4 no-print">
          <div className="bg-white border border-slate-200 rounded-xl shadow-2xl max-w-2xl w-full max-h-[92vh] flex flex-col overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 bg-gradient-to-r from-teal-50 via-white to-indigo-50 flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Create New Vendor &amp; Map Items (In Current GRN)
                </h3>
                <p className="text-xs text-slate-600 mt-0.5">
                  Create a new Vendor and optionally map existing items right away. Your current GRN entries stay untouched.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setQuickVendorOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
                aria-label="Close new vendor modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={(e) => void handleSaveQuickNewVendor(e)} className="overflow-y-auto p-5 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Vendor Name *</label>
                  <input
                    type="text"
                    required
                    autoFocus
                    className={inputCls}
                    value={nvName}
                    onChange={(e) => setNvName(e.target.value)}
                    placeholder="e.g. SRI BALAJI TRADERS"
                    maxLength={160}
                  />
                </div>
                <div>
                  <label className={labelCls}>Phone / WhatsApp (Optional)</label>
                  <input
                    type="text"
                    className={inputCls}
                    value={nvPhone}
                    onChange={(e) => setNvPhone(e.target.value)}
                    placeholder="e.g. 9876543210"
                    maxLength={40}
                  />
                </div>
                <div>
                  <label className={labelCls}>Email (For PO Dispatch, Optional)</label>
                  <input
                    type="email"
                    className={inputCls}
                    value={nvEmail}
                    onChange={(e) => setNvEmail(e.target.value)}
                    placeholder="orders@vendor.com"
                    maxLength={160}
                  />
                </div>
                <div>
                  <label className={labelCls}>Opening Balance (₹)</label>
                  <input
                    type="number"
                    step="0.01"
                    className={`${inputCls} num`}
                    value={nvOpenBal}
                    onChange={(e) => setNvOpenBal(e.target.value)}
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className={labelCls}>Opening Date</label>
                  <input
                    type="date"
                    className={inputCls}
                    value={nvOpenDate}
                    onChange={(e) => setNvOpenDate(e.target.value)}
                  />
                </div>
              </div>

              {sortedCats.length > 0 ? (
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-medium text-slate-600">
                      Supplied Categories Filter (Optional — leave unchecked for All Items)
                    </label>
                    {nvCats.length > 0 ? (
                      <button
                        type="button"
                        onClick={() => setNvCats([])}
                        className="text-[11px] text-slate-500 hover:text-slate-800 cursor-pointer"
                      >
                        Clear ({nvCats.length})
                      </button>
                    ) : null}
                  </div>
                  <div className="max-h-40 overflow-y-auto bg-slate-50 border border-slate-200 rounded p-2.5 space-y-2">
                    {(['PERISHABLE', 'PROVISION', 'EXPENSES', 'OTHER'] as const).map((grpName) => {
                      const groupCats = sortedCats.filter((c) => {
                        const ck = normKey(c.name);
                        if (
                          (ck === 'PERISHABLE' || ck === 'PROVISION' || ck === 'EXPENSES' || ck === 'NON-PERISHABLE') &&
                          !data.items.some((i) => normKey(i.category) === ck)
                        ) {
                          return false;
                        }
                        const std = STANDARD_SUBCAT_LOOKUP.get(ck);
                        const pUp = normKey(c.parentCategory || '');
                        const bucket =
                          std?.primaryName ||
                          (pUp === 'PERISHABLE' || pUp === 'PROVISION' || pUp === 'EXPENSES'
                            ? pUp
                            : isExpenseCategoryName(c.name, data.categories)
                            ? 'EXPENSES'
                            : classifyItemNature({ category: c.name, itemNature: c.itemNature }, undefined, data.categories) === 'PERISHABLE'
                            ? 'PERISHABLE'
                            : 'PROVISION');
                        return bucket === grpName;
                      });
                      if (!groupCats.length) return null;
                      return (
                        <div key={grpName} className="space-y-1">
                          <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 border-b border-slate-200 pb-0.5">
                            {grpName}
                          </div>
                          <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                            {groupCats.map((c) => {
                              const checked = nvCats.some((x) => normKey(x) === normKey(c.name));
                              return (
                                <label
                                  key={c.id}
                                  className="flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer truncate"
                                >
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={(e) =>
                                      setNvCats((prev) =>
                                        e.target.checked
                                          ? Array.from(new Set([...prev, c.name]))
                                          : prev.filter((x) => normKey(x) !== normKey(c.name))
                                      )
                                    }
                                  />
                                  <span className="truncate">{c.name}</span>
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold uppercase tracking-wider text-slate-700">
                    Map Items to This Vendor ({nvMappedItems.length} selected)
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setNvMappedItems((prev) =>
                          Array.from(new Set([...prev, ...nvFilteredItems.map((i) => i.name)]))
                        )
                      }
                      className="text-[11px] font-medium text-teal-700 hover:underline cursor-pointer"
                    >
                      Select Visible
                    </button>
                    {nvMappedItems.length > 0 ? (
                      <button
                        type="button"
                        onClick={() => setNvMappedItems([])}
                        className="text-[11px] font-medium text-slate-500 hover:underline cursor-pointer"
                      >
                        Clear All
                      </button>
                    ) : null}
                  </div>
                </div>

                <input
                  type="text"
                  className={inputCls}
                  value={nvItemSearch}
                  onChange={(e) => setNvItemSearch(e.target.value)}
                  placeholder="Search items by name, category, or brand..."
                />

                <div className="max-h-44 overflow-y-auto bg-white border border-slate-200 rounded divide-y divide-slate-100">
                  {nvFilteredItems.length === 0 ? (
                    <div className="p-3 text-xs text-slate-400 text-center">
                      No matching items found. You can also create a new item using "+ New Item &amp; Assign".
                    </div>
                  ) : (
                    nvFilteredItems.slice(0, 150).map((it) => {
                      const checked = nvMappedItems.some((x) => normKey(x) === normKey(it.name));
                      return (
                        <label
                          key={it.id}
                          className="flex items-center justify-between gap-2 px-3 py-1.5 text-xs hover:bg-slate-50 cursor-pointer"
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) =>
                                setNvMappedItems((prev) =>
                                  e.target.checked
                                    ? [...prev.filter((x) => normKey(x) !== normKey(it.name)), it.name]
                                    : prev.filter((x) => normKey(x) !== normKey(it.name))
                                )
                              }
                            />
                            <span className="font-medium text-slate-800 truncate">{it.name}</span>
                          </span>
                          <span className="text-[11px] text-slate-500 shrink-0">
                            {it.category}{it.subCategory ? ` · ${it.subCategory}` : ''} · {it.uom}
                          </span>
                        </label>
                      );
                    })
                  )}
                </div>

                <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={nvAutoSelectGrn}
                    onChange={(e) => setNvAutoSelectGrn(e.target.checked)}
                  />
                  Auto-select this vendor in current GRN after save
                </label>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setQuickVendorOpen(false)}
                  className={btnSecondaryCls}
                >
                  Cancel
                </button>
                <button type="submit" disabled={savingQuickVendor} className={btnPrimaryCls}>
                  <UserPlus className="w-4 h-4" />
                  {savingQuickVendor ? 'Creating Vendor...' : 'Create Vendor & Return to GRN'}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      {quickMapOpen ? (
        <div className="fixed inset-0 z-50 bg-slate-900/55 flex items-center justify-center p-4 no-print">
          <div className="bg-white border border-slate-200 rounded-xl shadow-2xl max-w-3xl w-full max-h-[92vh] flex flex-col overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 bg-gradient-to-r from-indigo-50 via-white to-teal-50 flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Item ↔ Vendor Mapping &amp; Contract Rates (In Current GRN)
                </h3>
                <p className="text-xs text-slate-600 mt-0.5">
                  Link items with vendors, set vendor item codes or contract rates, and return directly to your active GRN.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setQuickMapOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
                aria-label="Close mapping modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={(e) => void handleSaveQuickMapping(e)} className="overflow-y-auto p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex rounded-md border border-slate-200 bg-slate-100 p-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      setQmMode('BY_VENDOR');
                      loadMapSelectionsForVendor(qmVendor);
                    }}
                    className={`px-3 py-1.5 text-xs font-semibold rounded cursor-pointer ${
                      qmMode === 'BY_VENDOR'
                        ? 'bg-white text-indigo-800 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    1. Map Items to Vendor
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setQmMode('BY_ITEM');
                      loadMapSelectionsForItem(qmItem);
                    }}
                    className={`px-3 py-1.5 text-xs font-semibold rounded cursor-pointer ${
                      qmMode === 'BY_ITEM'
                        ? 'bg-white text-indigo-800 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    2. Map Vendors to Item
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={openQuickNewVendorModal}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-teal-800 bg-teal-50 border border-teal-200 rounded hover:bg-teal-100 cursor-pointer"
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    New Vendor
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setQuickMapOpen(false);
                      openQuickNewItemModal();
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-teal-800 bg-teal-50 border border-teal-200 rounded hover:bg-teal-100 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    New Item
                  </button>
                </div>
              </div>

              {qmMode === 'BY_VENDOR' ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className={labelCls}>Target Vendor *</label>
                    <select
                      className={selectCls}
                      value={qmVendor}
                      onChange={(e) => {
                        setQmVendor(e.target.value);
                        loadMapSelectionsForVendor(e.target.value);
                      }}
                    >
                      <option value="">Select Vendor</option>
                      {sortedVendors.map((v) => (
                        <option key={v.id} value={v.name}>{v.name}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className={labelCls}>Search &amp; Filter Items</label>
                    <input
                      type="text"
                      className={inputCls}
                      value={qmSearch}
                      onChange={(e) => setQmSearch(e.target.value)}
                      placeholder="Filter by item name or category..."
                    />
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className={labelCls}>Target Item *</label>
                    <SearchableItemSelect
                      items={sortedItems}
                      value={qmItem}
                      onSelect={(name) => {
                        setQmItem(name);
                        if (name) loadMapSelectionsForItem(name);
                      }}
                      placeholder="Type item name to search..."
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Item Assigned Dept</label>
                    <select
                      className={selectCls}
                      value={qmItemDept}
                      onChange={(e) => setQmItemDept(e.target.value)}
                    >
                      <option value="">Any / Shared</option>
                      {sortedDepts.map((d) => (
                        <option key={d.id} value={d.name}>{d.name}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className={labelCls}>Search Vendors</label>
                    <input
                      type="text"
                      className={inputCls}
                      value={qmSearch}
                      onChange={(e) => setQmSearch(e.target.value)}
                      placeholder="Filter by vendor name..."
                    />
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-1.5">
                  {(['ALL', 'MAPPED', 'UNMAPPED'] as const).map((flt) => (
                    <button
                      key={flt}
                      type="button"
                      onClick={() => setQmFilter(flt)}
                      className={`px-2.5 py-1 rounded border text-[11px] font-medium cursor-pointer ${
                        qmFilter === flt
                          ? 'bg-indigo-50 border-indigo-300 text-indigo-800'
                          : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      {flt === 'ALL'
                        ? `All (${qmMode === 'BY_VENDOR' ? sortedItems.length : sortedVendors.length})`
                        : flt === 'MAPPED'
                        ? `Mapped (${Object.values(qmCheckedKeys).filter(Boolean).length})`
                        : 'Unmapped'}
                    </button>
                  ))}
                </div>
                <span className="text-[11px] text-slate-500">
                  Tip: Enter optional SKU Code or Contract Rate (₹) on checked rows.
                </span>
              </div>

              <div className="border border-slate-200 rounded-lg overflow-hidden max-h-72 overflow-y-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 sticky top-0">
                    <tr>
                      <th className="px-3 py-2 w-10">Map</th>
                      <th className="px-3 py-2">{qmMode === 'BY_VENDOR' ? 'Item' : 'Vendor'}</th>
                      <th className="px-3 py-2">{qmMode === 'BY_VENDOR' ? 'Category / Pack' : 'Phone'}</th>
                      <th className="px-3 py-2 w-32">Vendor SKU Code</th>
                      <th className="px-3 py-2 w-32 text-right">Contract Rate (₹)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {qmMode === 'BY_VENDOR'
                      ? rankItemMatches(
                          sortedItems.filter((it) => {
                            const isMapped = Boolean(qmCheckedKeys[normKey(it.name)]);
                            if (qmFilter === 'MAPPED') return isMapped;
                            if (qmFilter === 'UNMAPPED') return !isMapped;
                            return true;
                          }),
                          qmSearch,
                          (it) => [it.category, it.subCategory, it.brand]
                        )
                          .slice(0, 200)
                          .map((it) => {
                            const key = normKey(it.name);
                            const isMapped = Boolean(qmCheckedKeys[key]);
                            return (
                              <tr key={it.id} className={isMapped ? 'bg-indigo-50/30' : 'hover:bg-slate-50'}>
                                <td className="px-3 py-1.5">
                                  <input
                                    type="checkbox"
                                    checked={isMapped}
                                    onChange={(e) =>
                                      setQmCheckedKeys((prev) => ({ ...prev, [key]: e.target.checked }))
                                    }
                                  />
                                </td>
                                <td className="px-3 py-1.5 font-medium text-slate-900">{it.name}</td>
                                <td className="px-3 py-1.5 text-slate-500">
                                  {it.category} · {it.packSize !== 'LOOSE' ? `${it.packSize} (${formatQty(it.packQty)} ${it.packCapacityUom || it.uom})` : it.uom}
                                </td>
                                <td className="px-3 py-1.5">
                                  <input
                                    type="text"
                                    disabled={!isMapped}
                                    className="w-full px-2 py-1 text-xs border border-slate-200 rounded disabled:bg-slate-50"
                                    value={qmCodes[key] || ''}
                                    onChange={(e) =>
                                      setQmCodes((prev) => ({ ...prev, [key]: e.target.value }))
                                    }
                                    placeholder="Optional"
                                    maxLength={80}
                                  />
                                </td>
                                <td className="px-3 py-1.5 text-right">
                                  <input
                                    type="number"
                                    step="0.01"
                                    min="0"
                                    disabled={!isMapped}
                                    className="w-full px-2 py-1 text-xs text-right border border-slate-200 rounded num disabled:bg-slate-50"
                                    value={qmRates[key] || ''}
                                    onChange={(e) =>
                                      setQmRates((prev) => ({ ...prev, [key]: e.target.value }))
                                    }
                                    placeholder="0.00"
                                  />
                                </td>
                              </tr>
                            );
                          })
                      : sortedVendors
                          .filter((v) => {
                            const q = qmSearch.trim().toLowerCase();
                            const matchQ =
                              !q ||
                              v.name.toLowerCase().includes(q) ||
                              (v.phone || '').toLowerCase().includes(q);
                            if (!matchQ) return false;
                            const isMapped = Boolean(qmCheckedKeys[normKey(v.name)]);
                            if (qmFilter === 'MAPPED') return isMapped;
                            if (qmFilter === 'UNMAPPED') return !isMapped;
                            return true;
                          })
                          .slice(0, 200)
                          .map((v) => {
                            const key = normKey(v.name);
                            const isMapped = Boolean(qmCheckedKeys[key]);
                            return (
                              <tr key={v.id} className={isMapped ? 'bg-indigo-50/30' : 'hover:bg-slate-50'}>
                                <td className="px-3 py-1.5">
                                  <input
                                    type="checkbox"
                                    checked={isMapped}
                                    onChange={(e) =>
                                      setQmCheckedKeys((prev) => ({ ...prev, [key]: e.target.checked }))
                                    }
                                  />
                                </td>
                                <td className="px-3 py-1.5 font-medium text-slate-900">{v.name}</td>
                                <td className="px-3 py-1.5 text-slate-500">{v.phone || '-'}</td>
                                <td className="px-3 py-1.5">
                                  <input
                                    type="text"
                                    disabled={!isMapped}
                                    className="w-full px-2 py-1 text-xs border border-slate-200 rounded disabled:bg-slate-50"
                                    value={qmCodes[key] || ''}
                                    onChange={(e) =>
                                      setQmCodes((prev) => ({ ...prev, [key]: e.target.value }))
                                    }
                                    placeholder="Optional"
                                    maxLength={80}
                                  />
                                </td>
                                <td className="px-3 py-1.5 text-right">
                                  <input
                                    type="number"
                                    step="0.01"
                                    min="0"
                                    disabled={!isMapped}
                                    className="w-full px-2 py-1 text-xs text-right border border-slate-200 rounded num disabled:bg-slate-50"
                                    value={qmRates[key] || ''}
                                    onChange={(e) =>
                                      setQmRates((prev) => ({ ...prev, [key]: e.target.value }))
                                    }
                                    placeholder="0.00"
                                  />
                                </td>
                              </tr>
                            );
                          })}
                  </tbody>
                </table>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setQuickMapOpen(false)}
                  className={btnSecondaryCls}
                >
                  Cancel
                </button>
                <button type="submit" disabled={savingQuickMap} className={btnPrimaryCls}>
                  <Link2 className="w-4 h-4" />
                  {savingQuickMap ? 'Saving Mappings...' : 'Save Mapping & Return to GRN'}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      {/* ==================== MULTI-ITEM BULK ADD MODAL ==================== */}
      {bulkAddOpen ? (
        <div className="fixed inset-0 z-50 bg-slate-900/55 flex items-center justify-center p-4 no-print">
          <div className="bg-white border border-slate-200 rounded-xl shadow-2xl max-w-4xl w-full max-h-[92vh] flex flex-col overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 bg-gradient-to-r from-teal-50 via-white to-emerald-50 flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Multi-Item Quick Add (In Current GRN)
                </h3>
                <p className="text-xs text-slate-600 mt-0.5">
                  Enter Qty &amp; Rate across multiple items (e.g. all Vegetables for Main Kitchen) and add them all in one click.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setBulkAddOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
                aria-label="Close bulk add modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleConfirmBulkAdd} className="flex-1 flex flex-col overflow-hidden p-5 space-y-3">
              {/* Direct Issue bar for ALL entered items */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-emerald-50/70 border border-emerald-200 rounded-lg p-3">
                <div>
                  <label className={labelCls}>Direct Issue for ALL Entered Items</label>
                  <select
                    className={selectCls}
                    value={bulkDirectIssue}
                    onChange={(e) => {
                      const nextVal = e.target.value as 'YES' | 'NO';
                      setBulkDirectIssue(nextVal);
                      if (nextVal === 'YES' && !bulkDirectDept) {
                        const mk =
                          sortedDepts.find((d) => isMainKitchenDepartment(d.name))?.name ||
                          sortedDepts[0]?.name ||
                          '';
                        setBulkDirectDept(mk);
                      }
                    }}
                  >
                    <option value="NO">NO (Keep All in Store)</option>
                    <option value="YES">YES (Direct Issue All to Dept)</option>
                  </select>
                </div>
                <div>
                  <label className={labelCls}>Direct Issue Dept / Store</label>
                  <select
                    className={`${selectCls} ${
                      bulkDirectIssue !== 'YES' ? 'bg-slate-100 text-slate-400 cursor-not-allowed' : ''
                    }`}
                    disabled={bulkDirectIssue !== 'YES'}
                    value={bulkDirectIssue === 'YES' ? bulkDirectDept : ''}
                    onChange={(e) => setBulkDirectDept(e.target.value)}
                  >
                    <option value="">{bulkDirectIssue === 'YES' ? 'Select Dept' : ''}</option>
                    {sortedDepts.map((d) => (
                      <option key={d.id} value={d.name}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Filter & Search Row */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-center">
                <input
                  type="text"
                  autoFocus
                  className={inputCls}
                  value={bulkSearch}
                  onChange={(e) => setBulkSearch(e.target.value)}
                  placeholder="Search item name, category..."
                />
                <select
                  className={selectCls}
                  value={bulkCatFilter}
                  onChange={(e) => setBulkCatFilter(e.target.value)}
                >
                  <option value="">All Categories</option>
                  <optgroup label="Main Categories">
                    {quickPrimaryCategories.map((pName) => (
                      <option key={`bulk_p_${pName}`} value={pName}>
                        {pName}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label="Sub-Categories">
                    {allSubCategoryFilterOptions.map((sc) => (
                      <option key={`bulk_s_${sc}`} value={sc}>
                        {sc}
                      </option>
                    ))}
                  </optgroup>
                </select>
                {supplier ? (
                  <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={bulkVendorOnly}
                      onChange={(e) => setBulkVendorOnly(e.target.checked)}
                    />
                    <span>Filter by Vendor ({supplier}) items first</span>
                  </label>
                ) : (
                  <div className="text-xs text-slate-500">
                    Tip: Select a Vendor in GRN header for ★ mapped items &amp; contract rates.
                  </div>
                )}
              </div>

              {/* Multi-item scrollable entry table */}
              <div className="flex-1 min-h-0 border border-slate-200 rounded-lg overflow-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 sticky top-0 z-10">
                    <tr>
                      <th className="px-3 py-2">Item</th>
                      <th className="px-3 py-2 w-24">UOM</th>
                      <th className="px-3 py-2 w-28 text-right">Qty *</th>
                      <th className="px-3 py-2 w-28 text-right">Rate (₹)</th>
                      <th className="px-3 py-2 w-20 text-right">GST %</th>
                      <th className="px-3 py-2 w-28 text-right">Est. Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {bulkFilteredItems.slice(0, bulkVisibleLimit).map((it) => {
                      const key = normKey(it.name);
                      const draft = bulkDrafts[key];
                      const defaultUom =
                        it.packSize && it.packSize !== 'LOOSE' ? it.packSize : it.uom;
                      const suggestedRate = suggestItemRate(supplier, it.name, dt);
                      const qtyNum = Number(draft?.qty || 0);
                      const rateNum = Number(draft?.rate ?? (suggestedRate > 0 ? suggestedRate : 0));
                      const gstNum = Number(draft?.gst ?? (it.gst || 0));
                      const estTot = qtyNum > 0 ? qtyNum * rateNum * (1 + gstNum / 100) : 0;
                      const isMapped = selectedSupplierMappedSet.has(key);
                      return (
                        <tr
                          key={it.id}
                          className={qtyNum > 0 ? 'bg-teal-50/60' : 'hover:bg-slate-50'}
                        >
                          <td className="px-3 py-1.5">
                            <div className="font-medium text-slate-900">
                              {isMapped ? '★ ' : ''}
                              {it.name}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {it.category}{it.subCategory ? ` · ${it.subCategory}` : ''}
                            </div>
                          </td>
                          <td className="px-3 py-1.5">
                            <select
                              className="w-full px-1.5 py-1 text-xs border border-slate-200 rounded bg-white"
                              value={draft?.uom ?? defaultUom}
                              onChange={(e) =>
                                setBulkDrafts((prev) => ({
                                  ...prev,
                                  [key]: {
                                    qty: prev[key]?.qty || '',
                                    rate:
                                      prev[key]?.rate ??
                                      (suggestedRate > 0 ? String(suggestedRate) : ''),
                                    gst: prev[key]?.gst ?? String(it.gst || 0),
                                    uom: e.target.value,
                                  },
                                }))
                              }
                            >
                              {UOM_OPTIONS.map((u) => (
                                <option key={u} value={u}>
                                  {u}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="px-3 py-1.5 text-right">
                            <input
                              type="number"
                              step="any"
                              min="0"
                              className="w-full px-2 py-1 text-right text-xs border border-slate-300 rounded num bg-white"
                              value={draft?.qty ?? ''}
                              onChange={(e) => handleBulkQtyChange(it, e.target.value)}
                              placeholder="0"
                            />
                          </td>
                          <td className="px-3 py-1.5 text-right">
                            <input
                              type="number"
                              step="0.0001"
                              min="0"
                              className="w-full px-2 py-1 text-right text-xs border border-slate-200 rounded num bg-white"
                              value={
                                draft?.rate !== undefined
                                  ? draft.rate
                                  : suggestedRate > 0
                                  ? String(suggestedRate)
                                  : ''
                              }
                              onChange={(e) =>
                                setBulkDrafts((prev) => ({
                                  ...prev,
                                  [key]: {
                                    qty: prev[key]?.qty || '',
                                    rate: e.target.value,
                                    gst: prev[key]?.gst ?? String(it.gst || 0),
                                    uom: prev[key]?.uom ?? defaultUom,
                                  },
                                }))
                              }
                              placeholder="0.00"
                            />
                          </td>
                          <td className="px-3 py-1.5 text-right">
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              max="100"
                              className="w-full px-1.5 py-1 text-right text-xs border border-slate-200 rounded num bg-white"
                              value={draft?.gst ?? String(it.gst || 0)}
                              onChange={(e) =>
                                setBulkDrafts((prev) => ({
                                  ...prev,
                                  [key]: {
                                    qty: prev[key]?.qty || '',
                                    rate:
                                      prev[key]?.rate ??
                                      (suggestedRate > 0 ? String(suggestedRate) : ''),
                                    gst: e.target.value,
                                    uom: prev[key]?.uom ?? defaultUom,
                                  },
                                }))
                              }
                            />
                          </td>
                          <td className="px-3 py-1.5 text-right num font-semibold text-slate-800">
                            {estTot > 0 ? formatINR(estTot) : '-'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {bulkFilteredItems.length > bulkVisibleLimit && (
                  <div className="flex items-center justify-between gap-2 px-3 py-2 bg-slate-50 border-t border-slate-200 text-xs">
                    <span className="text-slate-500">
                      Showing {bulkVisibleLimit} of {bulkFilteredItems.length} items (search narrows instantly)
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setBulkVisibleLimit((v) => v + 80)}
                        className="px-2.5 py-1 rounded border border-teal-300 bg-white text-teal-800 font-medium hover:bg-teal-50"
                      >
                        Show More (+80)
                      </button>
                      <button
                        type="button"
                        onClick={() => setBulkVisibleLimit(bulkFilteredItems.length)}
                        className="px-2.5 py-1 rounded border border-slate-300 bg-white text-slate-700 font-medium hover:bg-slate-100"
                      >
                        Show All ({bulkFilteredItems.length})
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {(() => {
                let count = 0;
                let totalEst = 0;
                for (const it of sortedItems) {
                  const d = bulkDrafts[normKey(it.name)];
                  if (!d) continue;
                  const q = Number(d.qty || 0);
                  if (!(q > 0)) continue;
                  count++;
                  totalEst += q * Number(d.rate || 0) * (1 + Number(d.gst || 0) / 100);
                }
                return (
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200">
                    <div className="text-xs text-slate-700">
                      Entered: <strong className="num text-teal-800">{count} item(s)</strong> · Est. Total:{' '}
                      <strong className="num text-slate-900">{formatINR(totalEst)}</strong>
                      {bulkDirectIssue === 'YES' && bulkDirectDept ? (
                        <span className="ml-2 text-emerald-800 font-semibold">
                          · Direct Issue → {bulkDirectDept}
                        </span>
                      ) : null}
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setBulkAddOpen(false)}
                        className={btnSecondaryCls}
                      >
                        Cancel
                      </button>
                      <button type="submit" disabled={count === 0} className={btnPrimaryCls}>
                        <Plus className="w-4 h-4" />
                        Add {count || ''} Item{count === 1 ? '' : 's'} to GRN Cart
                      </button>
                    </div>
                  </div>
                );
              })()}
            </form>
          </div>
        </div>
      ) : null}

      {/* ==================== LOAD REQUISITION INTO GRN MODAL ==================== */}
      {reqLoadOpen ? (
        <div className="fixed inset-0 z-50 bg-slate-900/55 flex items-center justify-center p-4 no-print">
          <div className="bg-white border border-slate-200 rounded-xl shadow-2xl max-w-3xl w-full max-h-[92vh] flex flex-col overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 bg-gradient-to-r from-emerald-50 via-white to-teal-50 flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Load Requisition directly into GRN
                </h3>
                <p className="text-xs text-slate-600 mt-0.5">
                  Load Main Kitchen &amp; Approved Requisition items in 1 click — automatically fills qty, rates, and Direct Issue!
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReqLoadOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
                aria-label="Close requisition loader modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 flex-1 flex flex-col overflow-hidden space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-emerald-50/70 border border-emerald-200 rounded-lg p-3">
                <label className="inline-flex items-center gap-2 text-xs font-semibold text-emerald-950 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={reqLoadAutoDirect}
                    onChange={(e) => setReqLoadAutoDirect(e.target.checked)}
                  />
                  Auto-set Direct Issue = YES to Requisition Department (e.g. MAIN KITCHEN) &amp; mark issued on GRN Save
                </label>
                <input
                  type="text"
                  className={`${inputCls} sm:w-56`}
                  value={reqLoadSearch}
                  onChange={(e) => setReqLoadSearch(e.target.value)}
                  placeholder="Search Req No, Dept, Item..."
                />
              </div>

              <div className="flex-1 min-h-0 overflow-y-auto space-y-2.5">
                {(() => {
                  const filtered = readyRequisitionsForPo.filter((r) =>
                    matchesMultiWordQuery(
                      reqLoadSearch,
                      r.reqNo,
                      r.department,
                      r.requestedBy,
                      ...r.lines.map((l) => l.item),
                    ),
                  );
                  if (filtered.length === 0) {
                    return (
                      <div className="text-center py-8 text-xs text-slate-500 border border-dashed border-slate-200 rounded-lg">
                        No open Main Kitchen Perishable or Approved Requisitions found.
                      </div>
                    );
                  }
                  return filtered.map((r) => {
                    const isMain = isMainKitchenDepartment(r.department);
                    const alreadyLinked = grnLinkedReqs.some((x) => x.id === r.id);
                    return (
                      <div
                        key={r.id}
                        className="border border-slate-200 rounded-lg p-3 bg-slate-50/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-bold text-slate-900 num text-sm">{r.reqNo}</span>
                            <span
                              className={`px-2 py-0.5 text-[11px] font-semibold rounded border ${
                                isMain
                                  ? 'text-emerald-900 bg-emerald-100 border-emerald-300'
                                  : 'text-teal-900 bg-teal-50 border-teal-200'
                              }`}
                            >
                              {r.department}
                            </span>
                            <span className="text-xs text-slate-500 num">
                              {r.dt} · {r.lines.length} item(s) · {r.status}
                            </span>
                          </div>
                          <div className="text-xs text-slate-700">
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
                                return `${l.item} (${formatQty(rem > 0 ? rem : l.requestedQty)} ${l.uom}${
                                  res.isPack ? ` · ${res.measureText}` : ''
                                })`;
                              })
                              .join(', ')}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => loadRequisitionIntoGrn(r)}
                          className={
                            alreadyLinked ? `${btnSecondaryCls} shrink-0` : `${btnPrimaryCls} shrink-0`
                          }
                        >
                          <ClipboardList className="w-4 h-4" />
                          {alreadyLinked ? 'Loaded (Add Again)' : 'Load into GRN'}
                        </button>
                      </div>
                    );
                  });
                })()}
              </div>

              <div className="flex justify-end pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setReqLoadOpen(false)}
                  className={btnSecondaryCls}
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {/* ==================== SPLIT SINGLE ITEM ACROSS MULTIPLE DEPTS MODAL ==================== */}
      {splitModalIdx !== null && cart[splitModalIdx] ? (
        (() => {
          const targetLine = cart[splitModalIdx];
          const purchasedQty = Number(targetLine.qty || 0);
          const issuedSum = splitModalRows.reduce(
            (s, r) => s + (r.department ? Math.max(0, Number(r.qty || 0)) : 0),
            0
          );
          const remainingStore = Math.max(0, purchasedQty - issuedSum);
          const isOver = issuedSum > purchasedQty + 1e-6;

          const applySplitToCartLine = (e: React.FormEvent) => {
            e.preventDefault();
            const merged = new Map<string, { department: string; qty: number }>();
            for (const row of splitModalRows) {
              const d = row.department.trim();
              const sq = Number(row.qty || 0);
              if (!d || sq <= 0) continue;
              const k = normKey(d);
              const ex = merged.get(k);
              if (ex) ex.qty += sq;
              else merged.set(k, { department: d, qty: sq });
            }
            const nextSplits = Array.from(merged.values());
            const nextSum = nextSplits.reduce((s, sp) => s + sp.qty, 0);
            if (nextSum > purchasedQty + 1e-6) {
              notify(
                'error',
                `Split qty (${formatQty(nextSum)}) exceeds purchased qty (${formatQty(purchasedQty)}).`
              );
              return;
            }
            setCart((prev) =>
              prev.map((row, i) =>
                i === splitModalIdx
                  ? {
                      ...row,
                      directIssue: nextSplits.length > 0 ? 'YES' : 'NO',
                      directSplits: nextSplits,
                    }
                  : row
              )
            );
            setSplitModalIdx(null);
          };

          const distributeEqually = () => {
            const validIdx = splitModalRows
              .map((r, i) => (r.department.trim() ? i : -1))
              .filter((i) => i >= 0);
            if (!validIdx.length) {
              notify('error', 'Select at least one department first.');
              return;
            }
            const each = Number((purchasedQty / validIdx.length).toFixed(3));
            let running = 0;
            setSplitModalRows((prev) =>
              prev.map((r, i) => {
                if (!r.department.trim()) return r;
                const pos = validIdx.indexOf(i);
                const val =
                  pos === validIdx.length - 1
                    ? Number(Math.max(0, purchasedQty - running).toFixed(3))
                    : each;
                running += val;
                return { ...r, qty: String(val) };
              })
            );
          };

          return (
            <div className="fixed inset-0 z-50 bg-slate-900/55 flex items-center justify-center p-4 no-print">
              <div className="bg-white border border-slate-200 rounded-xl shadow-2xl max-w-xl w-full max-h-[90vh] flex flex-col overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between bg-slate-50">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">
                      Split Direct Issue — {targetLine.item}
                    </h3>
                    <p className="text-xs text-slate-500 num">
                      Purchased: {formatQty(purchasedQty)} {targetLine.uom} · Any unissued balance stays in Store.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSplitModalIdx(null)}
                    className="p-1.5 text-slate-400 hover:text-slate-700 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <form onSubmit={applySplitToCartLine} className="p-5 flex-1 min-h-0 flex flex-col gap-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-slate-50 border border-slate-200 text-xs">
                    <div className="flex flex-wrap items-center gap-3">
                      <span>
                        Total Purchased: <strong className="num">{formatQty(purchasedQty)} {targetLine.uom}</strong>
                      </span>
                      <span className={`num font-semibold ${isOver ? 'text-red-700' : 'text-indigo-800'}`}>
                        Direct Issued: {formatQty(issuedSum)} {targetLine.uom}
                      </span>
                      <span className="text-emerald-800 num">
                        Remaining in Store: <strong>{formatQty(remainingStore)} {targetLine.uom}</strong>
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={distributeEqually}
                        className="px-2 py-1 text-[11px] font-semibold text-indigo-800 bg-white border border-indigo-200 rounded hover:bg-indigo-50 cursor-pointer"
                      >
                        Equal Split
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setSplitModalRows((prev) => [...prev, { department: '', qty: '' }])
                        }
                        className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-teal-800 bg-white border border-teal-200 rounded hover:bg-teal-50 cursor-pointer"
                      >
                        <Plus className="w-3 h-3" /> Add Dept
                      </button>
                    </div>
                  </div>

                  <div className="flex-1 min-h-0 overflow-y-auto space-y-2">
                    {splitModalRows.map((row, rIdx) => (
                      <div key={rIdx} className="flex items-center gap-2">
                        <select
                          className={`${selectCls} flex-1`}
                          value={row.department}
                          onChange={(e) => {
                            const val = e.target.value;
                            setSplitModalRows((prev) =>
                              prev.map((x, i) => (i === rIdx ? { ...x, department: val } : x))
                            );
                          }}
                        >
                          <option value="">Select Department...</option>
                          {sortedDepts.map((d) => (
                            <option key={d.id} value={d.name}>
                              {d.name}
                            </option>
                          ))}
                        </select>
                        <input
                          type="number"
                          step="any"
                          min="0"
                          placeholder={`Qty (${targetLine.uom})`}
                          className={`${inputCls} w-28 text-right num`}
                          value={row.qty}
                          onChange={(e) => {
                            const val = e.target.value;
                            setSplitModalRows((prev) =>
                              prev.map((x, i) => (i === rIdx ? { ...x, qty: val } : x))
                            );
                          }}
                        />
                        {remainingStore > 1e-6 && row.department ? (
                          <button
                            type="button"
                            onClick={() => {
                              const cur = Number(row.qty || 0);
                              const nextVal = Number((cur + remainingStore).toFixed(3));
                              setSplitModalRows((prev) =>
                                prev.map((x, i) =>
                                  i === rIdx ? { ...x, qty: String(nextVal) } : x
                                )
                              );
                            }}
                            className="px-2 py-1.5 text-[11px] font-medium text-slate-700 bg-slate-100 border border-slate-200 rounded hover:bg-slate-200 cursor-pointer shrink-0"
                            title="Add remaining qty to this department"
                          >
                            +Rem
                          </button>
                        ) : null}
                        {splitModalRows.length > 1 ? (
                          <button
                            type="button"
                            onClick={() =>
                              setSplitModalRows((prev) => prev.filter((_, i) => i !== rIdx))
                            }
                            className="p-1.5 text-slate-400 hover:text-red-600 cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        ) : null}
                      </div>
                    ))}
                  </div>

                  {isOver ? (
                    <div className="text-xs font-medium text-red-700">
                      Total split qty ({formatQty(issuedSum)}) exceeds purchased qty ({formatQty(purchasedQty)}).
                    </div>
                  ) : null}

                  <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
                    <button
                      type="button"
                      onClick={() => setSplitModalIdx(null)}
                      className={btnSecondaryCls}
                    >
                      Cancel
                    </button>
                    <button type="submit" disabled={isOver} className={btnPrimaryCls}>
                      <Check className="w-4 h-4" />
                      Apply Split
                    </button>
                  </div>
                </form>
              </div>
            </div>
          );
        })()
      ) : null}

      {/* Edit GRN Payment Mode Modal (Admin / Store Manager / Authorized) */}
      {payEditTarget ? (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 no-print">
          <div className="bg-white border border-slate-200 rounded-xl max-w-lg w-full shadow-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Edit GRN Payment Mode
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Switch between Cash &amp; Credit without changing items, quantities, or FIFO stock.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPayEditTarget(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveGrnPaymentEdit} className="p-5 space-y-4">
              <div className="bg-slate-50 border border-slate-200 rounded-md p-3 text-xs space-y-1">
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500">Vendor</span>
                  <span className="font-semibold text-slate-900">{payEditTarget.supplier}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500">Invoice / GRN</span>
                  <span className="font-medium text-slate-800 num">
                    {payEditTarget.invoice}
                    {payEditTarget.grnNo ? ` (${payEditTarget.grnNo})` : ''} · {payEditTarget.dt}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500">Invoice Total</span>
                  <span className="font-semibold text-slate-900 num">
                    {formatINR(payEditTarget.total)} ({payEditTarget.lines.length} line(s))
                  </span>
                </div>
              </div>

              <div>
                <label className={labelCls}>Purchase Payment Type</label>
                <select
                  className={selectCls}
                  value={editPayPurchaseType}
                  onChange={(e) => {
                    const next = e.target.value as 'CREDIT' | 'CASH';
                    setEditPayPurchaseType(next);
                    if (next === 'CASH') {
                      if (!editPayDate) setEditPayDate(payEditTarget.dt || todayStr());
                      if (!editPayTime) setEditPayTime(nowTimeHm());
                      if (!editPayMode) setEditPayMode('CASH');
                    }
                  }}
                >
                  <option value="CREDIT">CREDIT (Vendor Ledger / Outstanding)</option>
                  <option value="CASH">CASH / UPI / BANK (Paid Immediately)</option>
                </select>
              </div>

              {editPayPurchaseType === 'CASH' ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-amber-50/50 border border-amber-200 rounded-md p-3">
                  <div>
                    <label className={labelCls}>Cash Payment Mode</label>
                    <select
                      className={selectCls}
                      value={editPayMode}
                      onChange={(e) => setEditPayMode(e.target.value)}
                    >
                      <option value="CASH">CASH</option>
                      <option value="UPI">UPI</option>
                      <option value="NET BANKING">NET BANKING</option>
                      <option value="CARD">CARD</option>
                    </select>
                  </div>
                  <div>
                    <label className={labelCls}>Payment Date</label>
                    <input
                      type="date"
                      className={inputCls}
                      value={editPayDate}
                      onChange={(e) => setEditPayDate(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Payment Time</label>
                    <input
                      type="time"
                      className={`${inputCls} num`}
                      value={editPayTime}
                      onChange={(e) => setEditPayTime(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>UTR / Ref No</label>
                    <input
                      type="text"
                      className={inputCls}
                      value={editPayRef}
                      onChange={(e) => setEditPayRef(e.target.value)}
                      maxLength={120}
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className={labelCls}>Payment Note</label>
                    <input
                      type="text"
                      className={inputCls}
                      value={editPayNote}
                      onChange={(e) => setEditPayNote(e.target.value)}
                      maxLength={240}
                    />
                  </div>
                </div>
              ) : (
                <div className="text-xs text-teal-800 bg-teal-50 border border-teal-200 rounded-md px-3 py-2">
                  Switching to <strong>CREDIT</strong> moves this invoice total ({formatINR(payEditTarget.total)}) to the Vendor Ledger &amp; Vendor Outstanding report.
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setPayEditTarget(null)}
                  className={btnSecondaryCls}
                  disabled={savingPayEdit}
                >
                  Cancel
                </button>
                <button type="submit" disabled={savingPayEdit} className={btnPrimaryCls}>
                  <Check className="w-4 h-4" />
                  {savingPayEdit ? 'Saving...' : 'Update Payment Mode'}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      <InvoiceUploadModal
        open={invoiceUploadOpen}
        items={sortedItems}
        suppliers={sortedVendors}
        purchases={data.purchases}
        existingCartCount={cart.length}
        onClose={() => setInvoiceUploadOpen(false)}
        onApply={handleApplyUploadedInvoice}
      />
    </div>
  );
}
