import React, { useMemo, useState } from 'react';
import {
  Ban,
  Banknote,
  BarChart3,
  Calculator,
  CheckCircle2,
  ChefHat,
  CreditCard,
  Download,
  FileText,
  Gift,
  Minus,
  Percent,
  Plus,
  Printer,
  QrCode,
  Receipt,
  RotateCcw,
  Search,
  ShoppingBag,
  Sparkles,
  Trash2,
  Truck,
  Utensils,
  X,
} from 'lucide-react';
import type {
  PosBillDoc,
  PosBillLine,
  PosBillStatus,
  PosCancelledLine,
  PosOrderType,
  PosPaymentMode,
  RecipeDoc,
  TabKey,
  WorkspaceData,
} from '../types/inventory';
import {
  batchWriteSubdocs,
  clampStr,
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
  nowTimeHm,
  sanitizeDocId,
  todayStr,
} from '../utils/fifo';
import { exportRowsToExcel } from '../utils/sqliteBridge';
import {
  btnDangerCls,
  btnPrimaryCls,
  btnSecondaryCls,
  inputCls,
  labelCls,
  SectionHeader,
  selectCls,
} from './UiPrimitives';

const QUICK_TABLES = ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8', 'T9', 'T10'];
const GST_OPTIONS = [0, 5, 12, 18];
const NC_REASONS = [
  'Owner / Management',
  'VIP Guest Hospitality',
  'Guest Recovery / Complaint',
  'Staff Meal',
  'Food Trial / Tasting',
];
const DISCOUNT_REASONS = [
  'Regular Guest',
  'Manager / Owner Discount',
  'Complaint / Service Delay',
  'Happy Hour / Offer',
  'Staff Discount',
];
const ITEM_CANCEL_REASONS = [
  'Customer Cancelled',
  'Wrong KOT / Punch Error',
  'Item Out of Stock (86)',
  'Kitchen Delay',
  'Guest Dissatisfied',
];
const BILL_CANCEL_REASONS = [
  'Wrong Bill / Duplicate',
  'Customer Cancelled Order',
  'Test / Practice Entry',
  'Guest Walked Out',
];

function computeBillTotals(
  lineList: PosBillLine[],
  discountType: 'PCT' | 'AMT',
  discountValue: string | number,
  serviceCharge: string | number,
  autoRoundOff: boolean
) {
  const subtotal = lineList.reduce((s, l) => s + Number(l.qty || 0) * Number(l.rate || 0), 0);
  const rawDiscVal = Math.max(0, Number(discountValue || 0));
  const discountAmount = Math.min(
    subtotal,
    discountType === 'PCT' ? (subtotal * Math.min(100, rawDiscVal)) / 100 : rawDiscVal
  );
  const ratio = subtotal > 0 ? Math.max(0, subtotal - discountAmount) / subtotal : 0;
  const gstAmount = lineList.reduce((s, l) => {
    const lineSub = Number(l.qty || 0) * Number(l.rate || 0);
    return s + (lineSub * ratio * Math.max(0, Number(l.gstPct || 0))) / 100;
  }, 0);
  const svc = Math.max(0, Number(serviceCharge || 0));
  const exactTotal = Math.max(0, subtotal - discountAmount) + gstAmount + svc;
  const roundedTotal = autoRoundOff ? Math.round(exactTotal) : Number(exactTotal.toFixed(2));
  const roundOff = Number((roundedTotal - exactTotal).toFixed(2));
  return {
    subtotal: Number(subtotal.toFixed(2)),
    discountAmount: Number(discountAmount.toFixed(2)),
    gstAmount: Number(gstAmount.toFixed(2)),
    serviceCharge: Number(svc.toFixed(2)),
    roundOff,
    grandTotal: Number(roundedTotal.toFixed(2)),
  };
}

interface PrintPayload {
  mode: 'BILL' | 'KOT';
  kotBannerTitle?: string;
  billNo: string;
  kotNo: string;
  dt: string;
  billTime: string;
  orderType: PosOrderType;
  tableNo: string;
  customerName: string;
  customerPhone: string;
  lines: PosBillLine[];
  subtotal: number;
  discountAmount: number;
  discountReason?: string;
  ncAmount?: number;
  ncReason?: string;
  ncApprovedBy?: string;
  gstAmount: number;
  serviceCharge: number;
  roundOff: number;
  grandTotal: number;
  paymentMode: PosPaymentMode;
  cashAmount?: number;
  upiAmount?: number;
  cardAmount?: number;
  amountTendered?: number;
  changeDue?: number;
  status: PosBillStatus;
  cashier: string;
}

export function PosBillingView({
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
  const today = todayStr();

  // Sub-view mode: Counter vs Running KOTs & History vs POS Reports
  const [subView, setSubView] = useState<'COUNTER' | 'HISTORY' | 'REPORTS'>('COUNTER');

  // Menu filters
  const [menuSearch, setMenuSearch] = useState('');
  const [deptFilter, setDeptFilter] = useState('ALL');
  const [defaultGstPct, setDefaultGstPct] = useState<number>(5);

  // Active Bill State
  const [editingBillId, setEditingBillId] = useState<string | null>(null);
  const [billNo, setBillNo] = useState(() =>
    nextSequenceNo(
      'BILL',
      data.posBills.map((b) => b.billNo)
    )
  );
  const [kotNo, setKotNo] = useState(() =>
    nextSequenceNo(
      'KOT',
      data.posBills.map((b) => b.kotNo)
    )
  );
  const [dt, setDt] = useState(today);
  const [orderType, setOrderType] = useState<PosOrderType>('DINE_IN');
  const [tableNo, setTableNo] = useState('T1');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [department, setDepartment] = useState('MAIN KITCHEN');
  const [lines, setLines] = useState<PosBillLine[]>([]);
  const [cancelledLines, setCancelledLines] = useState<PosCancelledLine[]>([]);
  const [discountType, setDiscountType] = useState<'PCT' | 'AMT'>('PCT');
  const [discountValue, setDiscountValue] = useState('0');
  const [discountReason, setDiscountReason] = useState('');
  const [discountApprovedBy, setDiscountApprovedBy] = useState('');
  const [serviceCharge, setServiceCharge] = useState('0');
  const [autoRoundOff, setAutoRoundOff] = useState(true);
  const [alreadyStockDeducted, setAlreadyStockDeducted] = useState(false);
  const [existingIssueNo, setExistingIssueNo] = useState('');

  // Custom / Ad-hoc dish line inputs
  const [customDishOpen, setCustomDishOpen] = useState(false);
  const [customName, setCustomName] = useState('');
  const [customRate, setCustomRate] = useState('');
  const [customGst, setCustomGst] = useState('5');
  const [customDept, setCustomDept] = useState('KITCHEN');
  const [saveToMenuMaster, setSaveToMenuMaster] = useState(true);
  const [savingMenuDish, setSavingMenuDish] = useState(false);

  // Settle Payment Modal (including NC Non-Chargeable)
  const [settleOpen, setSettleOpen] = useState(false);
  const [paymentMode, setPaymentMode] = useState<PosPaymentMode>('CASH');
  const [settlePayDt, setSettlePayDt] = useState(today);
  const [settlePayTime, setSettlePayTime] = useState(() => nowTimeHm());
  const [cashTendered, setCashTendered] = useState('');
  const [splitCash, setSplitCash] = useState('0');
  const [splitUpi, setSplitUpi] = useState('0');
  const [splitCard, setSplitCard] = useState('0');
  const [ncReason, setNcReason] = useState('Owner / Management');
  const [ncApprovedBy, setNcApprovedBy] = useState(currentUser);
  const [deductStockOnSettle, setDeductStockOnSettle] = useState(true);
  const [savingBill, setSavingBill] = useState(false);

  // Item Cancel / Void Modal & Full Bill Cancel Modal
  const [cancelItemModal, setCancelItemModal] = useState<{
    lineIdx: number;
    itemName: string;
    category?: string;
    currentQty: number;
    cancelQty: string;
    rate: number;
    hadKotSent: boolean;
    reason: string;
  } | null>(null);
  const [cancelBillModal, setCancelBillModal] = useState<{
    bill: PosBillDoc;
    reason: string;
  } | null>(null);

  // Receipt Preview / Print
  const [receiptPreview, setReceiptPreview] = useState<PrintPayload | null>(null);
  const [printTarget, setPrintTarget] = useState<PrintPayload | null>(null);

  // History filters
  const [histStatus, setHistStatus] = useState<'ALL' | PosBillStatus>('ALL');
  const [histDateMode, setHistDateMode] = useState<'TODAY' | 'ALL'>('TODAY');
  const [histSearch, setHistSearch] = useState('');

  // POS Reports state
  const [reportTab, setReportTab] = useState<'NC' | 'DISCOUNT' | 'CANCELLED' | 'SUMMARY'>('NC');
  const [repFromDt, setRepFromDt] = useState(`${today.slice(0, 7)}-01`);
  const [repToDt, setRepToDt] = useState(today);
  const [repDeptFilter, setRepDeptFilter] = useState('ALL');
  const [repSearch, setRepSearch] = useState('');
  const [cancelScopeFilter, setCancelScopeFilter] = useState<'ALL' | 'ITEM_VOID' | 'FULL_BILL'>('ALL');

  const menuRecipes = useMemo(
    () =>
      data.recipes
        .filter((r) => r.recipeType === 'MENU')
        .sort((a, b) => a.name.localeCompare(b.name)),
    [data.recipes]
  );

  const menuDepts = useMemo(() => {
    const s = new Set<string>();
    for (const r of menuRecipes) {
      if (r.department) s.add(r.department.trim().toUpperCase());
    }
    return Array.from(s).sort();
  }, [menuRecipes]);

  const kitchenDepts = useMemo(() => {
    const s = new Set<string>(['MAIN KITCHEN', 'RESTAURANT', 'BAR / BEVERAGE']);
    for (const d of data.departments) {
      if (d.name) s.add(d.name);
    }
    return Array.from(s).sort();
  }, [data.departments]);

  const filteredMenu = useMemo(() => {
    const q = menuSearch.trim().toLowerCase();
    return menuRecipes.filter((r) => {
      if (deptFilter !== 'ALL' && normKey(r.department) !== normKey(deptFilter)) return false;
      if (!q) return true;
      return (
        r.name.toLowerCase().includes(q) ||
        (r.department || '').toLowerCase().includes(q)
      );
    });
  }, [menuRecipes, menuSearch, deptFilter]);

  // Open KOT lookup per table for fast table switching
  const openKotByTable = useMemo(() => {
    const map = new Map<string, PosBillDoc>();
    for (const b of data.posBills) {
      if (b.status === 'OPEN_KOT' && b.orderType === 'DINE_IN' && b.tableNo) {
        map.set(normKey(b.tableNo), b);
      }
    }
    return map;
  }, [data.posBills]);

  const openKotBills = useMemo(
    () =>
      data.posBills
        .filter((b) => b.status === 'OPEN_KOT')
        .sort((a, b) => (a.billNo > b.billNo ? -1 : 1)),
    [data.posBills]
  );

  // Totals math
  const totals = useMemo(
    () => computeBillTotals(lines, discountType, discountValue, serviceCharge, autoRoundOff),
    [lines, discountType, discountValue, serviceCharge, autoRoundOff]
  );

  // Recipe ingredient expansion preview for automatic stock deduction on settlement
  const linkedRecipeCosting = useMemo(() => {
    const recipeMenuLines = lines
      .filter((l) => l.qty > 0 && data.recipes.some((r) => normKey(r.name) === normKey(l.itemName) && r.lines.length > 0))
      .map((l) => ({
        recipeName: l.itemName,
        portionsPerGuest: l.qty,
        sellingPrice: l.rate,
      }));
    if (recipeMenuLines.length === 0) return null;
    const breakdown = computePartyCostBreakdown(recipeMenuLines, [], 1, dt, data);
    const itemsByName = new Map(data.items.map((i) => [normKey(i.name), i]));
    const issuable = breakdown.ingredients
      .map((ing) => {
        const master = itemsByName.get(normKey(ing.item));
        if (!master) return null;
        const issueQty = Math.min(ing.requiredBaseQty, ing.availableBaseQty);
        if (issueQty <= 1e-6) return null;
        return {
          master,
          item: master.name,
          qty: issueQty,
          uom: master.uom || master.unit || ing.baseUom,
        };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));
    return {
      totalRecipeLines: recipeMenuLines.length,
      totalCost: breakdown.totalIngredientCost,
      issuable,
    };
  }, [lines, data, dt]);

  const resetActiveBill = (nextTable?: string, nextOrderType?: PosOrderType) => {
    setEditingBillId(null);
    setBillNo(
      nextSequenceNo(
        'BILL',
        data.posBills.map((b) => b.billNo)
      )
    );
    setKotNo(
      nextSequenceNo(
        'KOT',
        data.posBills.map((b) => b.kotNo)
      )
    );
    setDt(todayStr());
    if (nextOrderType) setOrderType(nextOrderType);
    if (nextTable !== undefined) setTableNo(nextTable);
    setCustomerName('');
    setCustomerPhone('');
    setLines([]);
    setCancelledLines([]);
    setDiscountType('PCT');
    setDiscountValue('0');
    setDiscountReason('');
    setDiscountApprovedBy('');
    setServiceCharge('0');
    setAlreadyStockDeducted(false);
    setExistingIssueNo('');
  };

  // Track incremental "small adding" add-on KOT quantities
  const hasSentKotBefore = useMemo(
    () => lines.some((l) => (l.kotSentQty || 0) > 0),
    [lines]
  );

  const deltaKotLines = useMemo(
    () =>
      lines
        .filter((l) => l.qty > (l.kotSentQty || 0) + 1e-6)
        .map((l) => ({
          ...l,
          qty: Number((l.qty - (l.kotSentQty || 0)).toFixed(3)),
        })),
    [lines]
  );

  const deltaItemQtyCount = useMemo(
    () => deltaKotLines.reduce((s, l) => s + l.qty, 0),
    [deltaKotLines]
  );

  const loadBillIntoCounter = (b: PosBillDoc) => {
    setEditingBillId(b.id);
    setBillNo(b.billNo);
    setKotNo(
      b.kotNo ||
        nextSequenceNo(
          'KOT',
          data.posBills.map((x) => x.kotNo)
        )
    );
    setDt(b.dt);
    setOrderType(b.orderType);
    setTableNo(b.tableNo || 'T1');
    setCustomerName(b.customerName || '');
    setCustomerPhone(b.customerPhone || '');
    setDepartment(b.department || 'MAIN KITCHEN');
    setLines(
      (b.lines || []).map((l) => ({
        ...l,
        kotSentQty: l.kotSentQty !== undefined ? l.kotSentQty : l.qty,
      }))
    );
    setCancelledLines(b.cancelledLines || []);
    setDiscountType(b.discountType || 'AMT');
    setDiscountValue(String(b.discountValue ?? b.discountAmount ?? 0));
    setDiscountReason(b.discountReason || '');
    setDiscountApprovedBy(b.discountApprovedBy || '');
    setServiceCharge(String(b.serviceCharge ?? 0));
    setAlreadyStockDeducted(Boolean(b.stockDeducted));
    setExistingIssueNo(b.postedIssueNo || '');
    setSubView('COUNTER');
  };

  const handleSelectTable = (tbl: string) => {
    const existingKot = openKotByTable.get(normKey(tbl));
    if (existingKot) {
      loadBillIntoCounter(existingKot);
      notify('info', `Loaded open order for ${tbl} (${existingKot.billNo}).`);
    } else {
      if (editingBillId) {
        resetActiveBill(tbl, 'DINE_IN');
      } else {
        setOrderType('DINE_IN');
        setTableNo(tbl);
      }
    }
  };

  const addDishToBill = (recipe: RecipeDoc) => {
    const rate = Math.max(0, Number(recipe.sellingPrice || 0));
    setLines((prev) => {
      const idx = prev.findIndex((l) => normKey(l.itemName) === normKey(recipe.name));
      if (idx >= 0) {
        return prev.map((l, i) => (i === idx ? { ...l, qty: l.qty + 1 } : l));
      }
      return [
        ...prev,
        {
          recipeId: recipe.id,
          itemName: recipe.name,
          category: recipe.department || 'MENU',
          qty: 1,
          rate,
          gstPct: defaultGstPct,
        },
      ];
    });
  };

  const handleAddCustomOrMenuDish = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = clampStr(customName.toUpperCase(), 160);
    const rateNum = Math.max(0, Number(customRate || 0));
    const gstNum = Math.max(0, Math.min(100, Number(customGst || 0)));
    if (!clean) {
      notify('error', 'Enter a dish or item name.');
      return;
    }
    if (rateNum <= 0) {
      notify('error', 'Enter a valid selling price (₹).');
      return;
    }

    let createdRecipeId: string | undefined;
    if (saveToMenuMaster) {
      const existing = data.recipes.find((r) => normKey(r.name) === normKey(clean));
      if (!existing) {
        setSavingMenuDish(true);
        try {
          const recId = sanitizeDocId(`rec_${normKey(clean)}`);
          await saveSubdoc(wsId, 'recipes', recId, {
            legacyId: nextLegacyId(data.recipes),
            name: clean,
            department: clampStr(customDept.toUpperCase() || 'KITCHEN', 120),
            sellingPrice: rateNum,
            recipeType: 'MENU',
            lines: [],
          });
          createdRecipeId = recId;
          await onReload();
          notify('success', `Saved "${clean}" (${formatINR(rateNum)}) to Menu & Recipe Master.`);
        } finally {
          setSavingMenuDish(false);
        }
      } else {
        createdRecipeId = existing.id;
      }
    }

    setLines((prev) => [
      ...prev,
      {
        recipeId: createdRecipeId,
        itemName: clean,
        category: clampStr(customDept.toUpperCase() || 'MENU', 120),
        qty: 1,
        rate: rateNum,
        gstPct: gstNum,
      },
    ]);
    setCustomName('');
    setCustomRate('');
    setCustomDishOpen(false);
  };

  const updateLine = (idx: number, patch: Partial<PosBillLine>) => {
    setLines((prev) =>
      prev
        .map((l, i) => (i === idx ? { ...l, ...patch } : l))
        .filter((l) => l.qty > 0)
    );
  };

  const handleRequestLineVoid = (idx: number, removeFullLine: boolean) => {
    const ln = lines[idx];
    if (!ln) return;
    const sentQty = Number(ln.kotSentQty || 0);
    const isSavedOrSent = Boolean(editingBillId) || sentQty > 0;
    if (!isSavedOrSent && !removeFullLine) {
      updateLine(idx, { qty: ln.qty - 1 });
      return;
    }
    if (!isSavedOrSent && removeFullLine) {
      setLines((prev) => prev.filter((_, i) => i !== idx));
      return;
    }
    setCancelItemModal({
      lineIdx: idx,
      itemName: ln.itemName,
      category: ln.category,
      currentQty: ln.qty,
      cancelQty: removeFullLine ? String(ln.qty) : '1',
      rate: ln.rate,
      hadKotSent: sentQty > 0,
      reason: 'Customer Cancelled',
    });
  };

  const handleConfirmVoidLine = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancelItemModal) return;
    const ln = lines[cancelItemModal.lineIdx];
    if (!ln) {
      setCancelItemModal(null);
      return;
    }
    const voidQty = Math.min(ln.qty, Math.max(0.001, Number(cancelItemModal.cancelQty || 0)));
    if (voidQty <= 0) {
      notify('error', 'Enter a valid quantity to cancel.');
      return;
    }
    const cleanReason = clampStr(cancelItemModal.reason || 'Customer Cancelled', 200);
    const voidEntry: PosCancelledLine = {
      itemName: clampStr(ln.itemName, 160),
      ...(ln.category ? { category: clampStr(ln.category, 120) } : {}),
      qty: Number(voidQty.toFixed(3)),
      rate: Number(ln.rate.toFixed(2)),
      amount: Number((voidQty * ln.rate).toFixed(2)),
      reason: cleanReason,
      cancelledAt: `${todayStr()} ${nowTimeHm()}`,
      cancelledBy: clampStr(currentUser, 120),
      ...(kotNo ? { kotNo: clampStr(kotNo, 60) } : {}),
      hadKotSent: cancelItemModal.hadKotSent,
    };

    const remainingQty = Number((ln.qty - voidQty).toFixed(3));
    const updatedLines = lines
      .map((item, i) => {
        if (i !== cancelItemModal.lineIdx) return item;
        const nextSent =
          item.kotSentQty !== undefined ? Math.min(remainingQty, Number(item.kotSentQty || 0)) : 0;
        return {
          ...item,
          qty: remainingQty,
          kotSentQty: Number(nextSent.toFixed(3)),
        };
      })
      .filter((item) => item.qty > 1e-6);

    const updatedCancelled = [...cancelledLines, voidEntry].slice(-100);
    setLines(updatedLines);
    setCancelledLines(updatedCancelled);
    setCancelItemModal(null);

    if (editingBillId) {
      const nextTotals = computeBillTotals(
        updatedLines,
        discountType,
        discountValue,
        serviceCharge,
        autoRoundOff
      );
      await saveSubdoc(
        wsId,
        'posBills',
        editingBillId,
        {
          lines: updatedLines,
          cancelledLines: updatedCancelled,
          subtotal: nextTotals.subtotal,
          discountAmount: nextTotals.discountAmount,
          gstAmount: nextTotals.gstAmount,
          serviceCharge: nextTotals.serviceCharge,
          roundOff: nextTotals.roundOff,
          grandTotal: nextTotals.grandTotal,
        },
        true
      );
      await onReload();
    }
    notify(
      'info',
      `Cancelled ${formatQty(voidQty)} × ${ln.itemName} (${formatINR(voidEntry.amount)}). Logged to Item Cancelled Report.`
    );
  };

  const buildPrintPayload = (
    bill: {
      billNo: string;
      kotNo: string;
      dt: string;
      billTime: string;
      orderType: PosOrderType;
      tableNo: string;
      customerName: string;
      customerPhone: string;
      lines: PosBillLine[];
      subtotal: number;
      discountAmount: number;
      discountReason?: string;
      ncAmount?: number;
      ncReason?: string;
      ncApprovedBy?: string;
      gstAmount: number;
      serviceCharge: number;
      roundOff: number;
      grandTotal: number;
      paymentMode: PosPaymentMode;
      cashAmount?: number;
      upiAmount?: number;
      cardAmount?: number;
      amountTendered?: number;
      changeDue?: number;
      status: PosBillStatus;
      createdBy?: string;
    },
    mode: 'BILL' | 'KOT',
    kotBannerTitle?: string
  ): PrintPayload => ({
    mode,
    kotBannerTitle,
    billNo: bill.billNo,
    kotNo: bill.kotNo,
    dt: bill.dt,
    billTime: bill.billTime,
    orderType: bill.orderType,
    tableNo: bill.tableNo,
    customerName: bill.customerName,
    customerPhone: bill.customerPhone,
    lines: bill.lines,
    subtotal: bill.subtotal,
    discountAmount: bill.discountAmount,
    discountReason: bill.discountReason,
    ncAmount: bill.ncAmount,
    ncReason: bill.ncReason,
    ncApprovedBy: bill.ncApprovedBy,
    gstAmount: bill.gstAmount,
    serviceCharge: bill.serviceCharge,
    roundOff: bill.roundOff,
    grandTotal: bill.grandTotal,
    paymentMode: bill.paymentMode,
    cashAmount: bill.cashAmount,
    upiAmount: bill.upiAmount,
    cardAmount: bill.cardAmount,
    amountTendered: bill.amountTendered,
    changeDue: bill.changeDue,
    status: bill.status,
    cashier: bill.createdBy || currentUser,
  });

  const triggerThermalPrint = (payload: PrintPayload) => {
    setPrintTarget(payload);
    setTimeout(() => {
      window.print();
    }, 80);
  };

  const handleSaveKot = async (printMode: 'NONE' | 'SMART' | 'FULL' = 'NONE') => {
    if (lines.length === 0) {
      notify('error', 'Add at least one food item to save a KOT.');
      return;
    }
    setSavingBill(true);
    try {
      const targetId = editingBillId || generateId('bill');
      const timeNow = nowTimeHm();
      const isAddOnPrint = printMode === 'SMART' && hasSentKotBefore && deltaKotLines.length > 0;
      const usedKotNo = isAddOnPrint
        ? nextSequenceNo('KOT', [...data.posBills.map((b) => b.kotNo), kotNo])
        : kotNo;

      // Mark quantities as sent to kitchen when printing KOT; preserve prior kotSentQty if saving without print
      const shouldMarkSent = printMode !== 'NONE';
      const cleanLines: PosBillLine[] = lines.slice(0, 100).map((l) => ({
        ...(l.recipeId ? { recipeId: l.recipeId } : {}),
        itemName: clampStr(l.itemName, 160),
        ...(l.category ? { category: clampStr(l.category, 120) } : {}),
        qty: Number(Number(l.qty).toFixed(3)),
        kotSentQty: shouldMarkSent
          ? Number(Number(l.qty).toFixed(3))
          : Number(Number(l.kotSentQty || 0).toFixed(3)),
        rate: Number(Number(l.rate).toFixed(2)),
        gstPct: Number(Number(l.gstPct).toFixed(2)),
        ...(l.notes ? { notes: clampStr(l.notes, 200) } : {}),
      }));

      const payload: Record<string, unknown> = {
        billNo: clampStr(billNo, 60),
        kotNo: clampStr(usedKotNo, 60),
        dt,
        billTime: timeNow,
        orderType,
        tableNo: orderType === 'DINE_IN' ? clampStr(tableNo || 'T1', 40) : orderType,
        customerName: clampStr(customerName, 160),
        customerPhone: clampStr(customerPhone, 40),
        department: clampStr(department || 'MAIN KITCHEN', 120),
        lines: cleanLines,
        ...(cancelledLines.length > 0 ? { cancelledLines: cancelledLines.slice(-100) } : {}),
        subtotal: totals.subtotal,
        discountType,
        discountValue: Math.max(0, Number(discountValue || 0)),
        discountAmount: totals.discountAmount,
        ...(totals.discountAmount > 0 && discountReason.trim()
          ? { discountReason: clampStr(discountReason, 200) }
          : {}),
        ...(totals.discountAmount > 0 && discountApprovedBy.trim()
          ? { discountApprovedBy: clampStr(discountApprovedBy, 120) }
          : {}),
        gstAmount: totals.gstAmount,
        serviceCharge: totals.serviceCharge,
        roundOff: totals.roundOff,
        grandTotal: totals.grandTotal,
        paymentMode: 'CASH',
        status: 'OPEN_KOT',
        stockDeducted: alreadyStockDeducted,
        postedIssueNo: existingIssueNo,
        createdBy: clampStr(currentUser, 120),
      };
      if (!editingBillId) payload.legacyId = nextLegacyId(data.posBills);

      await saveSubdoc(wsId, 'posBills', targetId, payload, Boolean(editingBillId));
      setEditingBillId(targetId);
      setKotNo(usedKotNo);
      setLines(cleanLines);

      notify(
        'success',
        isAddOnPrint
          ? `Add-On ${usedKotNo} saved (${deltaKotLines.length} new item line(s)) for ${
              orderType === 'DINE_IN' ? tableNo : orderType
            }.`
          : `Saved ${usedKotNo} for ${orderType === 'DINE_IN' ? tableNo : orderType} (${formatINR(
              totals.grandTotal
            )}).`
      );

      if (printMode !== 'NONE') {
        const linesToPrint = isAddOnPrint ? deltaKotLines : cleanLines;
        const bannerTitle = isAddOnPrint
          ? 'ADD-ON KOT (NEW ITEMS ONLY)'
          : printMode === 'FULL' && hasSentKotBefore
          ? 'FULL TABLE KOT (REPRINT)'
          : 'KITCHEN ORDER TICKET (KOT)';
        triggerThermalPrint(
          buildPrintPayload(
            {
              billNo,
              kotNo: usedKotNo,
              dt,
              billTime: timeNow,
              orderType,
              tableNo: orderType === 'DINE_IN' ? tableNo || 'T1' : orderType,
              customerName,
              customerPhone,
              lines: linesToPrint,
              subtotal: totals.subtotal,
              discountAmount: totals.discountAmount,
              discountReason: discountReason.trim() || undefined,
              gstAmount: totals.gstAmount,
              serviceCharge: totals.serviceCharge,
              roundOff: totals.roundOff,
              grandTotal: totals.grandTotal,
              paymentMode: 'CASH',
              status: 'OPEN_KOT',
            },
            'KOT',
            bannerTitle
          )
        );
      }
      await onReload();
    } finally {
      setSavingBill(false);
    }
  };

  const openSettleModal = () => {
    if (lines.length === 0) {
      notify('error', 'Add at least one dish to settle customer bill.');
      return;
    }
    setPaymentMode('CASH');
    setSettlePayDt(dt || todayStr());
    setSettlePayTime(nowTimeHm());
    setCashTendered(String(totals.grandTotal));
    setSplitCash(String(totals.grandTotal));
    setSplitUpi('0');
    setSplitCard('0');
    setNcReason('Owner / Management');
    setNcApprovedBy(currentUser);
    setDeductStockOnSettle(
      !alreadyStockDeducted && Boolean(linkedRecipeCosting && linkedRecipeCosting.issuable.length > 0)
    );
    setSettleOpen(true);
  };

  const handleConfirmSettleBill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (lines.length === 0) return;

    const isNc = paymentMode === 'NC';
    let cashAmt = 0;
    let upiAmt = 0;
    let cardAmt = 0;
    let tendered = isNc ? 0 : totals.grandTotal;
    let changeDue = 0;

    if (isNc) {
      if (!ncReason.trim()) {
        notify('error', 'Enter a reason for Non-Chargeable (NC) complimentary bill.');
        return;
      }
    } else if (paymentMode === 'CASH') {
      cashAmt = totals.grandTotal;
      tendered = Math.max(0, Number(cashTendered || 0));
      if (tendered < totals.grandTotal - 0.01) {
        notify('error', 'Cash tendered cannot be less than Grand Total.');
        return;
      }
      changeDue = Number(Math.max(0, tendered - totals.grandTotal).toFixed(2));
    } else if (paymentMode === 'UPI') {
      upiAmt = totals.grandTotal;
    } else if (paymentMode === 'CARD') {
      cardAmt = totals.grandTotal;
    } else if (paymentMode === 'SPLIT') {
      cashAmt = Math.max(0, Number(splitCash || 0));
      upiAmt = Math.max(0, Number(splitUpi || 0));
      cardAmt = Math.max(0, Number(splitCard || 0));
      const sum = cashAmt + upiAmt + cardAmt;
      if (Math.abs(sum - totals.grandTotal) > 0.5) {
        notify(
          'error',
          `Split total (${formatINR(sum)}) must match Grand Total (${formatINR(totals.grandTotal)}).`
        );
        return;
      }
    }

    setSavingBill(true);
    try {
      const targetId = editingBillId || generateId('bill');
      const payDt = clampStr(settlePayDt || dt || todayStr(), 25);
      const timeNow = clampStr(settlePayTime || nowTimeHm(), 20);
      const cleanLines = lines.slice(0, 100).map((l) => ({
        ...(l.recipeId ? { recipeId: l.recipeId } : {}),
        itemName: clampStr(l.itemName, 160),
        ...(l.category ? { category: clampStr(l.category, 120) } : {}),
        qty: Number(Number(l.qty).toFixed(3)),
        kotSentQty: Number(Number(l.qty).toFixed(3)),
        rate: Number(Number(l.rate).toFixed(2)),
        gstPct: Number(Number(l.gstPct).toFixed(2)),
        ...(l.notes ? { notes: clampStr(l.notes, 200) } : {}),
      }));

      let finalStockDeducted = alreadyStockDeducted;
      let finalIssueNo = existingIssueNo;
      const ops: { sub: 'issues' | 'posBills'; docId: string; data: Record<string, unknown> }[] = [];

      if (
        deductStockOnSettle &&
        !alreadyStockDeducted &&
        linkedRecipeCosting &&
        linkedRecipeCosting.issuable.length > 0
      ) {
        const targetDept = clampStr(department || 'MAIN KITCHEN', 120);
        const issNo = billNo;
        let iLeg = nextLegacyId(data.issues);
        for (const ln of linkedRecipeCosting.issuable) {
          const baseQty = issueBaseQty(ln.master, ln.qty, ln.uom);
          const fifo = fifoPreviewCost(ln.item, baseQty, payDt, data);
          ops.push({
            sub: 'issues',
            docId: generateId('iss'),
            data: {
              legacyId: iLeg++,
              dt: payDt,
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
              note: clampStr(`POS ${isNc ? 'NC ' : ''}Bill ${billNo} (${orderType})`, 300),
              priceBreakup: clampStr(fifo.breakup, 500),
              issueCost: Number(fifo.cost.toFixed(2)),
              avgRate: Number(fifo.avgRate.toFixed(4)),
            },
          });
        }
        finalStockDeducted = true;
        finalIssueNo = issNo;
      }

      const ncVal = isNc ? Number(totals.subtotal.toFixed(2)) : 0;
      const cleanStatus: PosBillStatus = isNc ? 'NC' : 'PAID';

      const billPayload: Record<string, unknown> = {
        billNo: clampStr(billNo, 60),
        kotNo: clampStr(kotNo, 60),
        dt: payDt,
        billTime: timeNow,
        orderType,
        tableNo: orderType === 'DINE_IN' ? clampStr(tableNo || 'T1', 40) : orderType,
        customerName: clampStr(customerName, 160),
        customerPhone: clampStr(customerPhone, 40),
        department: clampStr(department || 'MAIN KITCHEN', 120),
        lines: cleanLines,
        ...(cancelledLines.length > 0 ? { cancelledLines: cancelledLines.slice(-100) } : {}),
        subtotal: totals.subtotal,
        discountType,
        discountValue: isNc ? 0 : Math.max(0, Number(discountValue || 0)),
        discountAmount: isNc ? 0 : totals.discountAmount,
        ...(!isNc && totals.discountAmount > 0 && discountReason.trim()
          ? { discountReason: clampStr(discountReason, 200) }
          : {}),
        ...(!isNc && totals.discountAmount > 0 && discountApprovedBy.trim()
          ? { discountApprovedBy: clampStr(discountApprovedBy, 120) }
          : {}),
        ...(isNc
          ? {
              ncAmount: ncVal,
              ncReason: clampStr(ncReason, 200),
              ncApprovedBy: clampStr(ncApprovedBy || currentUser, 120),
            }
          : {}),
        gstAmount: isNc ? 0 : totals.gstAmount,
        serviceCharge: isNc ? 0 : totals.serviceCharge,
        roundOff: isNc ? 0 : totals.roundOff,
        grandTotal: isNc ? 0 : totals.grandTotal,
        paymentMode,
        cashAmount: cashAmt,
        upiAmount: upiAmt,
        cardAmount: cardAmt,
        amountTendered: tendered,
        changeDue,
        status: cleanStatus,
        stockDeducted: finalStockDeducted,
        postedIssueNo: finalIssueNo,
        createdBy: clampStr(currentUser, 120),
      };
      if (!editingBillId) billPayload.legacyId = nextLegacyId(data.posBills);

      if (ops.length > 0) {
        ops.push({ sub: 'posBills', docId: targetId, data: billPayload });
        await batchWriteSubdocs(wsId, ops);
      } else {
        await saveSubdoc(wsId, 'posBills', targetId, billPayload, Boolean(editingBillId));
      }

      const preview = buildPrintPayload(
        {
          billNo,
          kotNo,
          dt: payDt,
          billTime: timeNow,
          orderType,
          tableNo: orderType === 'DINE_IN' ? tableNo || 'T1' : orderType,
          customerName,
          customerPhone,
          lines: cleanLines,
          subtotal: totals.subtotal,
          discountAmount: isNc ? 0 : totals.discountAmount,
          discountReason: !isNc && discountReason.trim() ? discountReason.trim() : undefined,
          ncAmount: isNc ? ncVal : undefined,
          ncReason: isNc ? ncReason.trim() : undefined,
          ncApprovedBy: isNc ? (ncApprovedBy.trim() || currentUser) : undefined,
          gstAmount: isNc ? 0 : totals.gstAmount,
          serviceCharge: isNc ? 0 : totals.serviceCharge,
          roundOff: isNc ? 0 : totals.roundOff,
          grandTotal: isNc ? 0 : totals.grandTotal,
          paymentMode,
          cashAmount: cashAmt,
          upiAmount: upiAmt,
          cardAmount: cardAmt,
          amountTendered: tendered,
          changeDue,
          status: cleanStatus,
        },
        'BILL'
      );

      setSettleOpen(false);
      setReceiptPreview(preview);
      notify(
        'success',
        isNc
          ? `NC Bill ${billNo} saved (Complimentary Value ${formatINR(ncVal)} · Payable ₹0).${
              finalStockDeducted && !alreadyStockDeducted ? ' Kitchen stock deducted.' : ''
            }`
          : `Bill ${billNo} settled via ${paymentMode} (${formatINR(totals.grandTotal)})${
              finalStockDeducted && !alreadyStockDeducted ? ' · Kitchen stock deducted.' : '.'
            }`
      );
      await onReload();
      resetActiveBill();
    } finally {
      setSavingBill(false);
    }
  };

  const handleCancelBill = (bill: PosBillDoc) => {
    setCancelBillModal({
      bill,
      reason: 'Wrong Bill / Duplicate',
    });
  };

  const handleConfirmCancelBill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancelBillModal) return;
    const { bill, reason } = cancelBillModal;
    setCancelBillModal(null);
    const cleanReason = clampStr(reason || 'Bill Cancelled', 200);
    const ok = await requireAdminApproval(
      'Cancel POS Bill',
      `${bill.billNo} (${formatINR(bill.grandTotal)}) · ${cleanReason}`
    );
    if (!ok) return;
    await saveSubdoc(
      wsId,
      'posBills',
      bill.id,
      {
        status: 'CANCELLED',
        cancelReason: cleanReason,
        cancelledBy: clampStr(currentUser, 120),
        cancelledAt: `${todayStr()} ${nowTimeHm()}`,
      },
      true
    );
    notify('info', `Marked ${bill.billNo} as CANCELLED (${cleanReason}).`);
    await onReload();
  };

  // Daily POS analytics
  const posStats = useMemo(() => {
    const paidToday = data.posBills.filter((b) => b.dt === today && b.status === 'PAID');
    const ncTodayList = data.posBills.filter((b) => b.dt === today && b.status === 'NC');
    const revenueToday = paidToday.reduce((s, b) => s + Number(b.grandTotal || 0), 0);
    const gstToday = paidToday.reduce((s, b) => s + Number(b.gstAmount || 0), 0);
    const cashToday = paidToday.reduce((s, b) => s + Number(b.cashAmount || 0), 0);
    const upiToday = paidToday.reduce((s, b) => s + Number(b.upiAmount || 0), 0);
    const cardToday = paidToday.reduce((s, b) => s + Number(b.cardAmount || 0), 0);
    const dueToday = paidToday
      .filter((b) => b.paymentMode === 'DUE')
      .reduce((s, b) => s + Number(b.grandTotal || 0), 0);
    const discountToday = paidToday.reduce((s, b) => s + Number(b.discountAmount || 0), 0);
    const ncTodayVal = ncTodayList.reduce(
      (s, b) => s + Number(b.ncAmount ?? b.subtotal ?? 0),
      0
    );
    let cancelledTodayCount = 0;
    let cancelledTodayVal = 0;
    for (const b of data.posBills) {
      for (const cl of b.cancelledLines || []) {
        if (String(cl.cancelledAt || b.dt).slice(0, 10) === today) {
          cancelledTodayCount += 1;
          cancelledTodayVal += Number(cl.amount || 0);
        }
      }
      if (b.status === 'CANCELLED' && String(b.cancelledAt || b.dt).slice(0, 10) === today) {
        for (const l of b.lines || []) {
          cancelledTodayCount += 1;
          cancelledTodayVal += Number(l.qty || 0) * Number(l.rate || 0);
        }
      }
    }
    return {
      paidCount: paidToday.length,
      openKotCount: openKotBills.length,
      revenueToday,
      gstToday,
      cashToday,
      upiToday,
      cardToday,
      dueToday,
      discountToday,
      ncCount: ncTodayList.length,
      ncTodayVal,
      cancelledTodayCount,
      cancelledTodayVal,
    };
  }, [data.posBills, today, openKotBills.length]);

  const filteredHistory = useMemo(() => {
    const q = histSearch.trim().toLowerCase();
    return [...data.posBills]
      .filter((b) => {
        if (histDateMode === 'TODAY' && b.dt !== today) return false;
        if (histStatus !== 'ALL' && b.status !== histStatus) return false;
        if (!q) return true;
        return (
          b.billNo.toLowerCase().includes(q) ||
          (b.kotNo || '').toLowerCase().includes(q) ||
          (b.tableNo || '').toLowerCase().includes(q) ||
          (b.customerName || '').toLowerCase().includes(q) ||
          (b.customerPhone || '').toLowerCase().includes(q) ||
          (b.ncReason || '').toLowerCase().includes(q) ||
          (b.discountReason || '').toLowerCase().includes(q) ||
          (b.cancelReason || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        if (a.dt !== b.dt) return a.dt > b.dt ? -1 : 1;
        return (b.billNo || '').localeCompare(a.billNo || '');
      });
  }, [data.posBills, histDateMode, histStatus, histSearch, today]);

  const [histLimit, setHistLimit] = useState(100);

  // Comprehensive POS Reports Data (NC, Discount, Item Cancelled, Summary)
  const posReports = useMemo(() => {
    const inRepRange = (dStr?: string) => {
      const s = String(dStr || '').slice(0, 10);
      return (!repFromDt || s >= repFromDt) && (!repToDt || s <= repToDt);
    };
    const matchDept = (deptVal?: string) =>
      repDeptFilter === 'ALL' || normKey(deptVal) === normKey(repDeptFilter);
    const q = repSearch.trim().toLowerCase();
    const matchSearch = (...parts: (string | number | undefined)[]) =>
      !q || parts.some((p) => String(p ?? '').toLowerCase().includes(q));

    // 1. NC (Non-Chargeable) Report rows
    const ncBills = data.posBills
      .filter((b) => {
        if (b.status !== 'NC' && b.paymentMode !== 'NC') return false;
        if (!inRepRange(b.dt) || !matchDept(b.department)) return false;
        const itemText = (b.lines || []).map((l) => l.itemName).join(' ');
        return matchSearch(
          b.billNo,
          b.kotNo,
          b.tableNo,
          b.customerName,
          b.ncReason,
          b.ncApprovedBy,
          b.createdBy,
          itemText
        );
      })
      .sort((a, b) => (a.dt !== b.dt ? (a.dt > b.dt ? -1 : 1) : (b.billNo || '').localeCompare(a.billNo || '')));

    const ncTotalValue = ncBills.reduce(
      (s, b) => s + Number(b.ncAmount ?? b.subtotal ?? 0),
      0
    );

    // 2. Discount Report rows
    const discountBills = data.posBills
      .filter((b) => {
        if (b.status === 'CANCELLED' || b.status === 'NC' || b.paymentMode === 'NC') return false;
        if (Number(b.discountAmount || 0) <= 0.005) return false;
        if (!inRepRange(b.dt) || !matchDept(b.department)) return false;
        const itemText = (b.lines || []).map((l) => l.itemName).join(' ');
        return matchSearch(
          b.billNo,
          b.kotNo,
          b.tableNo,
          b.customerName,
          b.discountReason,
          b.discountApprovedBy,
          b.createdBy,
          itemText
        );
      })
      .sort((a, b) => (a.dt !== b.dt ? (a.dt > b.dt ? -1 : 1) : (b.billNo || '').localeCompare(a.billNo || '')));

    const discountSubtotalSum = discountBills.reduce((s, b) => s + Number(b.subtotal || 0), 0);
    const discountTotalGiven = discountBills.reduce((s, b) => s + Number(b.discountAmount || 0), 0);
    const discountNetBilled = discountBills.reduce((s, b) => s + Number(b.grandTotal || 0), 0);

    // 3. Item Cancelled Report rows (Item Voids + Full Cancelled Bill Items)
    interface CancelledRow {
      kind: 'ITEM_VOID' | 'FULL_BILL';
      dt: string;
      dtTime: string;
      billNo: string;
      kotNo: string;
      tableRef: string;
      department: string;
      itemName: string;
      qty: number;
      rate: number;
      amount: number;
      reason: string;
      cancelledBy: string;
    }
    const cancelledRows: CancelledRow[] = [];
    for (const b of data.posBills) {
      if (!matchDept(b.department)) continue;
      const tblRef = b.orderType === 'DINE_IN' ? b.tableNo || 'Dine-In' : b.orderType;
      for (const cl of b.cancelledLines || []) {
        const dtOnly = String(cl.cancelledAt || b.dt).slice(0, 10);
        if (!inRepRange(dtOnly)) continue;
        if (cancelScopeFilter === 'FULL_BILL') continue;
        if (
          !matchSearch(
            b.billNo,
            cl.kotNo || b.kotNo,
            tblRef,
            cl.itemName,
            cl.reason,
            cl.cancelledBy
          )
        ) {
          continue;
        }
        cancelledRows.push({
          kind: 'ITEM_VOID',
          dt: dtOnly,
          dtTime: cl.cancelledAt || `${b.dt} ${b.billTime || ''}`.trim(),
          billNo: b.billNo,
          kotNo: cl.kotNo || b.kotNo || '-',
          tableRef: tblRef,
          department: b.department || 'MAIN KITCHEN',
          itemName: cl.itemName,
          qty: Number(cl.qty || 0),
          rate: Number(cl.rate || 0),
          amount: Number(cl.amount || Number(cl.qty || 0) * Number(cl.rate || 0)),
          reason: cl.reason || 'Item Cancelled',
          cancelledBy: cl.cancelledBy || b.createdBy || '-',
        });
      }

      if (b.status === 'CANCELLED' && cancelScopeFilter !== 'ITEM_VOID') {
        const dtOnly = String(b.cancelledAt || b.dt).slice(0, 10);
        if (!inRepRange(dtOnly)) continue;
        for (const ln of b.lines || []) {
          if (
            !matchSearch(
              b.billNo,
              b.kotNo,
              tblRef,
              ln.itemName,
              b.cancelReason,
              b.cancelledBy || b.createdBy
            )
          ) {
            continue;
          }
          const amt = Number(ln.qty || 0) * Number(ln.rate || 0);
          cancelledRows.push({
            kind: 'FULL_BILL',
            dt: dtOnly,
            dtTime: b.cancelledAt || `${b.dt} ${b.billTime || ''}`.trim(),
            billNo: b.billNo,
            kotNo: b.kotNo || '-',
            tableRef: tblRef,
            department: b.department || 'MAIN KITCHEN',
            itemName: ln.itemName,
            qty: Number(ln.qty || 0),
            rate: Number(ln.rate || 0),
            amount: Number(amt.toFixed(2)),
            reason: b.cancelReason || 'Full Bill Cancelled',
            cancelledBy: b.cancelledBy || b.createdBy || '-',
          });
        }
      }
    }
    cancelledRows.sort((a, b) => (a.dtTime > b.dtTime ? -1 : a.dtTime < b.dtTime ? 1 : 0));
    const cancelledQtyTotal = cancelledRows.reduce((s, r) => s + r.qty, 0);
    const cancelledValueTotal = cancelledRows.reduce((s, r) => s + r.amount, 0);

    // 4. Daily POS Summary (Paid Sales + Discounts + NC + Cancelled)
    const dayMap = new Map<
      string,
      {
        dt: string;
        paidBills: number;
        grossSubtotal: number;
        discountAmt: number;
        gstAmt: number;
        netPaid: number;
        ncBills: number;
        ncVal: number;
        cancelledVal: number;
      }
    >();
    const ensureDay = (d: string) => {
      let cur = dayMap.get(d);
      if (!cur) {
        cur = {
          dt: d,
          paidBills: 0,
          grossSubtotal: 0,
          discountAmt: 0,
          gstAmt: 0,
          netPaid: 0,
          ncBills: 0,
          ncVal: 0,
          cancelledVal: 0,
        };
        dayMap.set(d, cur);
      }
      return cur;
    };
    for (const b of data.posBills) {
      if (!matchDept(b.department)) continue;
      if (inRepRange(b.dt)) {
        if (b.status === 'PAID') {
          const cur = ensureDay(b.dt);
          cur.paidBills += 1;
          cur.grossSubtotal += Number(b.subtotal || 0);
          cur.discountAmt += Number(b.discountAmount || 0);
          cur.gstAmt += Number(b.gstAmount || 0);
          cur.netPaid += Number(b.grandTotal || 0);
        } else if (b.status === 'NC' || b.paymentMode === 'NC') {
          const cur = ensureDay(b.dt);
          cur.ncBills += 1;
          cur.ncVal += Number(b.ncAmount ?? b.subtotal ?? 0);
        }
      }
    }
    for (const cr of cancelledRows) {
      ensureDay(cr.dt).cancelledVal += cr.amount;
    }
    const summaryRows = Array.from(dayMap.values()).sort((a, b) => (a.dt > b.dt ? -1 : 1));
    const paidNetTotal = summaryRows.reduce((s, r) => s + r.netPaid, 0);
    const paidBillTotal = summaryRows.reduce((s, r) => s + r.paidBills, 0);

    return {
      ncBills,
      ncTotalValue,
      discountBills,
      discountSubtotalSum,
      discountTotalGiven,
      discountNetBilled,
      cancelledRows,
      cancelledQtyTotal,
      cancelledValueTotal,
      summaryRows,
      paidNetTotal,
      paidBillTotal,
    };
  }, [data.posBills, repFromDt, repToDt, repDeptFilter, repSearch, cancelScopeFilter]);

  const handleExportActiveReportExcel = () => {
    if (reportTab === 'NC') {
      const cols = [
        'Date & Time',
        'Bill No',
        'KOT No',
        'Table / Type',
        'Guest / Dept',
        'Items',
        'Menu Value (₹)',
        'Payable (₹)',
        'NC Reason',
        'Approved By',
        'Cashier',
        'Stock Deducted',
      ];
      const rows = posReports.ncBills.map((b) => [
        `${b.dt} ${b.billTime || ''}`.trim(),
        b.billNo,
        b.kotNo || '',
        b.orderType === 'DINE_IN' ? b.tableNo || 'Dine-In' : b.orderType,
        [b.customerName, b.department].filter(Boolean).join(' · '),
        (b.lines || []).map((l) => `${l.itemName} x${l.qty}`).join(', '),
        Number(Number(b.ncAmount ?? b.subtotal ?? 0).toFixed(2)),
        0,
        b.ncReason || '',
        b.ncApprovedBy || '',
        b.createdBy || '',
        b.stockDeducted ? 'YES' : 'NO',
      ]);
      exportRowsToExcel(`POS_NC_Report_${today}.xlsx`, cols, rows);
      notify('success', `Exported ${rows.length} NC bill(s) to Excel.`);
      return;
    }
    if (reportTab === 'DISCOUNT') {
      const cols = [
        'Date & Time',
        'Bill No',
        'Table / Type',
        'Customer',
        'Subtotal (₹)',
        'Discount Mode',
        'Discount (₹)',
        'GST (₹)',
        'Net Total (₹)',
        'Payment Mode',
        'Discount Reason',
        'Approved By / Cashier',
      ];
      const rows = posReports.discountBills.map((b) => [
        `${b.dt} ${b.billTime || ''}`.trim(),
        b.billNo,
        b.orderType === 'DINE_IN' ? b.tableNo || 'Dine-In' : b.orderType,
        b.customerName || 'Walk-in',
        Number((b.subtotal || 0).toFixed(2)),
        b.discountType === 'PCT' ? `${b.discountValue || 0}%` : `Flat ₹${b.discountValue || 0}`,
        Number((b.discountAmount || 0).toFixed(2)),
        Number((b.gstAmount || 0).toFixed(2)),
        Number((b.grandTotal || 0).toFixed(2)),
        b.paymentMode,
        b.discountReason || '',
        b.discountApprovedBy || b.createdBy || '',
      ]);
      exportRowsToExcel(`POS_Discount_Report_${today}.xlsx`, cols, rows);
      notify('success', `Exported ${rows.length} discounted bill(s) to Excel.`);
      return;
    }
    if (reportTab === 'CANCELLED') {
      const cols = [
        'Date & Time',
        'Cancel Type',
        'Bill No',
        'KOT No',
        'Table / Type',
        'Item Name',
        'Qty',
        'Rate (₹)',
        'Cancelled Value (₹)',
        'Reason',
        'Cancelled By',
      ];
      const rows = posReports.cancelledRows.map((r) => [
        r.dtTime,
        r.kind === 'ITEM_VOID' ? 'ITEM VOID (KOT)' : 'FULL BILL CANCELLED',
        r.billNo,
        r.kotNo,
        r.tableRef,
        r.itemName,
        Number(r.qty.toFixed(3)),
        Number(r.rate.toFixed(2)),
        Number(r.amount.toFixed(2)),
        r.reason,
        r.cancelledBy,
      ]);
      exportRowsToExcel(`POS_Item_Cancelled_Report_${today}.xlsx`, cols, rows);
      notify('success', `Exported ${rows.length} cancelled item row(s) to Excel.`);
      return;
    }
    const cols = [
      'Date',
      'Paid Bills',
      'Gross Sales (₹)',
      'Discounts (₹)',
      'GST (₹)',
      'Net Paid Sales (₹)',
      'NC Bills',
      'NC Menu Value (₹)',
      'Cancelled Value (₹)',
    ];
    const rows = posReports.summaryRows.map((r) => [
      r.dt,
      r.paidBills,
      Number(r.grossSubtotal.toFixed(2)),
      Number(r.discountAmt.toFixed(2)),
      Number(r.gstAmt.toFixed(2)),
      Number(r.netPaid.toFixed(2)),
      r.ncBills,
      Number(r.ncVal.toFixed(2)),
      Number(r.cancelledVal.toFixed(2)),
    ]);
    exportRowsToExcel(`POS_Sales_Exceptions_Summary_${today}.xlsx`, cols, rows);
    notify('success', `Exported ${rows.length} day summary row(s) to Excel.`);
  };

  const handleExportBillsExcel = () => {
    const cols = [
      'Date',
      'Time',
      'Bill No',
      'KOT No',
      'Type',
      'Table / Ref',
      'Customer',
      'Phone',
      'Items',
      'Subtotal (₹)',
      'Discount (₹)',
      'Discount Reason',
      'NC Value (₹)',
      'NC / Cancel Reason',
      'GST (₹)',
      'Service/Pkg (₹)',
      'Grand Total (₹)',
      'Payment Mode',
      'Status',
    ];
    const rows = filteredHistory.map((b) => [
      b.dt,
      b.billTime || '',
      b.billNo,
      b.kotNo || '',
      b.orderType,
      b.tableNo || '',
      b.customerName || '',
      b.customerPhone || '',
      (b.lines || []).map((l) => `${l.itemName} x${l.qty}`).join(', '),
      Number((b.subtotal || 0).toFixed(2)),
      Number((b.discountAmount || 0).toFixed(2)),
      b.discountReason || '',
      Number((b.ncAmount || 0).toFixed(2)),
      b.ncReason || b.cancelReason || '',
      Number((b.gstAmount || 0).toFixed(2)),
      Number((b.serviceCharge || 0).toFixed(2)),
      Number((b.grandTotal || 0).toFixed(2)),
      b.paymentMode,
      b.status,
    ]);
    exportRowsToExcel(`POS_Bills_${today}.xlsx`, cols, rows);
    notify('success', `Exported ${rows.length} customer bill(s) to Excel.`);
  };

  return (
    <>
      <div className="space-y-5 no-print">
        {/* Void / Cancel Item Reason Modal */}
        {cancelItemModal ? (
          <div className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4">
            <form
              onSubmit={handleConfirmVoidLine}
              className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-5 shadow-xl space-y-4"
            >
              <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <div className="flex items-center gap-2 text-red-700">
                  <Ban className="w-4 h-4" />
                  <h3 className="text-base font-semibold">Cancel / Void POS Item</h3>
                </div>
                <button
                  type="button"
                  onClick={() => setCancelItemModal(null)}
                  className="text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="bg-red-50/60 border border-red-200 rounded-md p-3 text-xs space-y-1">
                <div className="font-semibold text-slate-900">{cancelItemModal.itemName}</div>
                <div className="text-slate-600 num">
                  Active Qty: {formatQty(cancelItemModal.currentQty)} · Rate: {formatINR(cancelItemModal.rate)}
                  {cancelItemModal.hadKotSent ? ' · KOT Already Sent' : ''}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Qty to Cancel *</label>
                  <input
                    type="number"
                    step="0.001"
                    min={0.001}
                    max={cancelItemModal.currentQty}
                    className={`${inputCls} num font-semibold`}
                    value={cancelItemModal.cancelQty}
                    onChange={(e) =>
                      setCancelItemModal((m) => (m ? { ...m, cancelQty: e.target.value } : null))
                    }
                  />
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-md px-3 py-2">
                  <div className="text-[11px] text-slate-500">Cancelled Value</div>
                  <div className="text-sm font-bold text-red-700 num">
                    {formatINR(
                      Math.min(
                        cancelItemModal.currentQty,
                        Math.max(0, Number(cancelItemModal.cancelQty || 0))
                      ) * cancelItemModal.rate
                    )}
                  </div>
                </div>
              </div>

              <div>
                <label className={labelCls}>Cancellation Reason *</label>
                <div className="flex flex-wrap gap-1.5 mb-2">
                  {ITEM_CANCEL_REASONS.map((r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() =>
                        setCancelItemModal((m) => (m ? { ...m, reason: r } : null))
                      }
                      className={`px-2 py-1 rounded text-[11px] font-medium border cursor-pointer ${
                        cancelItemModal.reason === r
                          ? 'bg-red-700 text-white border-red-700'
                          : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {r}
                    </button>
                  ))}
                </div>
                <input
                  type="text"
                  required
                  className={inputCls}
                  value={cancelItemModal.reason}
                  onChange={(e) =>
                    setCancelItemModal((m) => (m ? { ...m, reason: e.target.value } : null))
                  }
                  placeholder="Enter reason for cancelling item..."
                  maxLength={200}
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setCancelItemModal(null)}
                  className={btnSecondaryCls}
                >
                  Keep Item
                </button>
                <button type="submit" className={btnDangerCls}>
                  Confirm Cancel Item
                </button>
              </div>
            </form>
          </div>
        ) : null}

        {/* Cancel Full Bill Modal */}
        {cancelBillModal ? (
          <div className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4">
            <form
              onSubmit={handleConfirmCancelBill}
              className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-5 shadow-xl space-y-4"
            >
              <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <div className="flex items-center gap-2 text-red-700">
                  <Ban className="w-4 h-4" />
                  <h3 className="text-base font-semibold">
                    Cancel Bill {cancelBillModal.bill.billNo}?
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setCancelBillModal(null)}
                  className="text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <p className="text-xs text-slate-600">
                Mark <strong>{cancelBillModal.bill.billNo}</strong> (
                <span className="num font-semibold">
                  {formatINR(
                    cancelBillModal.bill.status === 'NC'
                      ? cancelBillModal.bill.ncAmount ?? cancelBillModal.bill.subtotal
                      : cancelBillModal.bill.grandTotal
                  )}
                </span>
                ) as CANCELLED? Cancelled bills and items stay logged in the POS Item Cancelled Report.
              </p>
              <div>
                <label className={labelCls}>Cancellation Reason *</label>
                <div className="flex flex-wrap gap-1.5 mb-2">
                  {BILL_CANCEL_REASONS.map((r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() =>
                        setCancelBillModal((m) => (m ? { ...m, reason: r } : null))
                      }
                      className={`px-2 py-1 rounded text-[11px] font-medium border cursor-pointer ${
                        cancelBillModal.reason === r
                          ? 'bg-red-700 text-white border-red-700'
                          : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {r}
                    </button>
                  ))}
                </div>
                <input
                  type="text"
                  required
                  className={inputCls}
                  value={cancelBillModal.reason}
                  onChange={(e) =>
                    setCancelBillModal((m) => (m ? { ...m, reason: e.target.value } : null))
                  }
                  placeholder="Reason for bill cancellation..."
                  maxLength={200}
                />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setCancelBillModal(null)}
                  className={btnSecondaryCls}
                >
                  Back
                </button>
                <button type="submit" className={btnDangerCls}>
                  Cancel Bill
                </button>
              </div>
            </form>
          </div>
        ) : null}

        {/* Quick Add Dish Modal */}
        {customDishOpen ? (
          <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
            <form
              onSubmit={handleAddCustomOrMenuDish}
              className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-5 shadow-lg space-y-4"
            >
              <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <h3 className="text-base font-semibold text-slate-900">Add Menu Dish / Custom Item</h3>
                <button
                  type="button"
                  onClick={() => setCustomDishOpen(false)}
                  className="text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div>
                <label className={labelCls}>Dish / Food Item Name *</label>
                <input
                  type="text"
                  autoFocus
                  className={inputCls}
                  value={customName}
                  onChange={(e) => setCustomName(e.target.value)}
                  placeholder="e.g. CHICKEN DUM BIRYANI"
                  maxLength={160}
                />
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className={labelCls}>Selling Price (₹) *</label>
                  <input
                    type="number"
                    step="0.01"
                    min={1}
                    className={`${inputCls} num`}
                    value={customRate}
                    onChange={(e) => setCustomRate(e.target.value)}
                    placeholder="260"
                  />
                </div>
                <div>
                  <label className={labelCls}>GST %</label>
                  <select
                    className={selectCls}
                    value={customGst}
                    onChange={(e) => setCustomGst(e.target.value)}
                  >
                    {GST_OPTIONS.map((g) => (
                      <option key={g} value={String(g)}>
                        {g}%
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className={labelCls}>Category / Dept</label>
                  <input
                    type="text"
                    className={inputCls}
                    value={customDept}
                    onChange={(e) => setCustomDept(e.target.value)}
                    placeholder="KITCHEN"
                    maxLength={120}
                  />
                </div>
              </div>
              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={saveToMenuMaster}
                  onChange={(e) => setSaveToMenuMaster(e.target.checked)}
                />
                <span>Save permanently to Menu &amp; Recipe Master for future bills</span>
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCustomDishOpen(false)}
                  className={btnSecondaryCls}
                >
                  Cancel
                </button>
                <button type="submit" disabled={savingMenuDish} className={btnPrimaryCls}>
                  <Plus className="w-4 h-4" />
                  {savingMenuDish ? 'Saving...' : 'Add to Bill'}
                </button>
              </div>
            </form>
          </div>
        ) : null}

        {/* Settle & Pay Modal */}
        {settleOpen ? (
          <div className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4">
            <form
              onSubmit={handleConfirmSettleBill}
              className="bg-white border border-slate-200 rounded-lg max-w-lg w-full p-5 shadow-xl space-y-4"
            >
              <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <div>
                  <h3 className="text-base font-semibold text-slate-900">
                    Settle Customer Bill · {billNo}
                  </h3>
                  <div className="text-xs text-slate-500 mt-0.5">
                    {orderType === 'DINE_IN' ? `Table ${tableNo}` : orderType}
                    {customerName ? ` · ${customerName}` : ''} · {lines.length} item(s)
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setSettleOpen(false)}
                  className="text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {paymentMode === 'NC' ? (
                <div className="bg-violet-50 border border-violet-200 rounded-md p-3.5 flex items-center justify-between">
                  <div>
                    <div className="text-sm font-semibold text-violet-900">
                      Non-Chargeable (NC) · Payable ₹0.00
                    </div>
                    <div className="text-xs text-violet-700 mt-0.5 num">
                      Complimentary Menu Value: {formatINR(totals.subtotal)} (excluded from revenue &amp; cash)
                    </div>
                  </div>
                  <span className="text-2xl font-bold text-violet-800 num">₹0</span>
                </div>
              ) : (
                <div className="bg-slate-50 border border-slate-200 rounded-md p-3.5 flex items-center justify-between">
                  <span className="text-sm font-medium text-slate-600">Payable Grand Total</span>
                  <span className="text-2xl font-bold text-teal-800 num">
                    {formatINR(totals.grandTotal)}
                  </span>
                </div>
              )}

              <div>
                <label className={labelCls}>Payment / Settlement Mode</label>
                <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
                  {(
                    [
                      { key: 'CASH', label: 'Cash', icon: Banknote },
                      { key: 'UPI', label: 'UPI / QR', icon: QrCode },
                      { key: 'CARD', label: 'Card', icon: CreditCard },
                      { key: 'SPLIT', label: 'Split', icon: Calculator },
                      { key: 'DUE', label: 'Credit/Due', icon: FileText },
                      { key: 'NC', label: 'NC (Free)', icon: Gift },
                    ] as const
                  ).map((m) => {
                    const Icon = m.icon;
                    const active = paymentMode === m.key;
                    return (
                      <button
                        key={m.key}
                        type="button"
                        onClick={() => setPaymentMode(m.key)}
                        className={`flex flex-col items-center justify-center gap-1 py-2.5 px-2 rounded-md border text-xs font-medium cursor-pointer transition-colors ${
                          active
                            ? m.key === 'NC'
                              ? 'bg-violet-700 text-white border-violet-700'
                              : 'bg-teal-700 text-white border-teal-700'
                            : m.key === 'NC'
                            ? 'bg-violet-50/40 text-violet-800 border-violet-200 hover:bg-violet-50'
                            : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        <Icon className="w-4 h-4" />
                        <span>{m.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Settlement Date</label>
                  <input
                    type="date"
                    className={inputCls}
                    value={settlePayDt}
                    onChange={(e) => setSettlePayDt(e.target.value)}
                  />
                </div>
                <div>
                  <label className={labelCls}>Settlement Time</label>
                  <input
                    type="time"
                    className={`${inputCls} num`}
                    value={settlePayTime}
                    onChange={(e) => setSettlePayTime(e.target.value)}
                  />
                </div>
              </div>

              {paymentMode === 'NC' ? (
                <div className="space-y-3 bg-violet-50/50 border border-violet-200 rounded-md p-3">
                  <div>
                    <label className={labelCls}>NC Complimentary Reason *</label>
                    <div className="flex flex-wrap gap-1.5 mb-2">
                      {NC_REASONS.map((r) => (
                        <button
                          key={r}
                          type="button"
                          onClick={() => setNcReason(r)}
                          className={`px-2 py-1 rounded text-[11px] font-medium border cursor-pointer ${
                            ncReason === r
                              ? 'bg-violet-700 text-white border-violet-700'
                              : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                          }`}
                        >
                          {r}
                        </button>
                      ))}
                    </div>
                    <input
                      type="text"
                      required
                      className={inputCls}
                      value={ncReason}
                      onChange={(e) => setNcReason(e.target.value)}
                      placeholder="e.g. Owner / VIP Guest / Recovery"
                      maxLength={200}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>NC Approved By *</label>
                    <input
                      type="text"
                      required
                      className={inputCls}
                      value={ncApprovedBy}
                      onChange={(e) => setNcApprovedBy(e.target.value)}
                      placeholder="Manager / Owner / Chef name"
                      maxLength={120}
                    />
                  </div>
                </div>
              ) : null}

              {paymentMode === 'CASH' ? (
                <div className="space-y-2.5">
                  <div className="grid grid-cols-2 gap-3 items-end">
                    <div>
                      <label className={labelCls}>Cash Received (₹)</label>
                      <input
                        type="number"
                        step="0.01"
                        min={0}
                        className={`${inputCls} num font-semibold`}
                        value={cashTendered}
                        onChange={(e) => setCashTendered(e.target.value)}
                      />
                    </div>
                    <div className="bg-emerald-50 border border-emerald-200 rounded-md px-3 py-2">
                      <div className="text-[11px] font-medium text-emerald-700">Change to Return</div>
                      <div className="text-base font-bold text-emerald-900 num">
                        {formatINR(Math.max(0, Number(cashTendered || 0) - totals.grandTotal))}
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {[
                      { label: 'Exact', val: totals.grandTotal },
                      { label: '₹200', val: 200 },
                      { label: '₹500', val: 500 },
                      { label: '₹1000', val: 1000 },
                      { label: '₹2000', val: 2000 },
                    ].map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => setCashTendered(String(preset.val))}
                        className="px-2.5 py-1 text-xs font-medium bg-slate-100 hover:bg-slate-200 text-slate-700 rounded cursor-pointer num"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              {paymentMode === 'SPLIT' ? (
                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <label className={labelCls}>Cash (₹)</label>
                    <input
                      type="number"
                      step="0.01"
                      min={0}
                      className={`${inputCls} num`}
                      value={splitCash}
                      onChange={(e) => setSplitCash(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>UPI (₹)</label>
                    <input
                      type="number"
                      step="0.01"
                      min={0}
                      className={`${inputCls} num`}
                      value={splitUpi}
                      onChange={(e) => setSplitUpi(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Card (₹)</label>
                    <input
                      type="number"
                      step="0.01"
                      min={0}
                      className={`${inputCls} num`}
                      value={splitCard}
                      onChange={(e) => setSplitCard(e.target.value)}
                    />
                  </div>
                </div>
              ) : null}

              {!alreadyStockDeducted && linkedRecipeCosting && linkedRecipeCosting.issuable.length > 0 ? (
                <label className="flex items-start gap-2.5 p-3 rounded-md border border-teal-200 bg-teal-50/40 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={deductStockOnSettle}
                    onChange={(e) => setDeductStockOnSettle(e.target.checked)}
                  />
                  <div>
                    <div className="font-semibold text-teal-900">
                      Auto-Deduct Recipe Ingredients from FIFO Stock ({linkedRecipeCosting.issuable.length} raw items)
                    </div>
                    <div className="text-slate-600 mt-0.5">
                      Posts consumption to <strong>{department}</strong> (Est. FIFO cost{' '}
                      <span className="num font-medium">{formatINR(linkedRecipeCosting.totalCost)}</span>).
                    </div>
                  </div>
                </label>
              ) : null}

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setSettleOpen(false)}
                  className={btnSecondaryCls}
                >
                  Back
                </button>
                <button type="submit" disabled={savingBill} className={btnPrimaryCls}>
                  <CheckCircle2 className="w-4 h-4" />
                  {savingBill
                    ? 'Saving...'
                    : paymentMode === 'NC'
                    ? `Save NC Bill (Value ${formatINR(totals.subtotal)})`
                    : `Complete Payment (${formatINR(totals.grandTotal)})`}
                </button>
              </div>
            </form>
          </div>
        ) : null}

        {/* Customer Receipt Preview Modal */}
        {receiptPreview ? (
          <div className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4">
            <div className="bg-white border border-slate-200 rounded-lg max-w-sm w-full p-5 shadow-xl space-y-4">
              <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
                <span className="text-sm font-semibold text-slate-900">
                  {receiptPreview.status === 'NC' ? 'NC Bill Saved' : 'Bill Settled'} ·{' '}
                  {receiptPreview.billNo}
                </span>
                <button
                  type="button"
                  onClick={() => setReceiptPreview(null)}
                  className="text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Clean Receipt Preview */}
              <div className="border border-dashed border-slate-300 rounded-md p-3.5 text-xs space-y-2 bg-slate-50/50">
                <div className="text-center border-b border-dashed border-slate-300 pb-2">
                  <div className="font-bold text-sm text-slate-900">
                    {data.workspace.restaurantName}
                  </div>
                  {receiptPreview.status === 'NC' ? (
                    <div className="text-[11px] font-bold text-violet-700 uppercase mt-0.5">
                      NON-CHARGEABLE (NC) COMPLIMENTARY
                    </div>
                  ) : null}
                  <div className="text-slate-500">
                    {receiptPreview.billNo} · {receiptPreview.dt} {receiptPreview.billTime}
                  </div>
                  <div className="text-slate-600 font-medium">
                    {receiptPreview.orderType === 'DINE_IN'
                      ? `Dine-In (${receiptPreview.tableNo})`
                      : receiptPreview.orderType}
                    {receiptPreview.customerName ? ` · ${receiptPreview.customerName}` : ''}
                  </div>
                </div>
                <div className="space-y-1">
                  {receiptPreview.lines.map((l, idx) => (
                    <div key={idx} className="flex justify-between gap-2">
                      <span className="text-slate-800">
                        {l.itemName} <span className="text-slate-500 num">×{formatQty(l.qty)}</span>
                      </span>
                      <span className="num font-medium text-slate-900">
                        {formatINR(l.qty * l.rate)}
                      </span>
                    </div>
                  ))}
                </div>
                <div className="border-t border-dashed border-slate-300 pt-2 space-y-0.5">
                  <div className="flex justify-between text-slate-600">
                    <span>{receiptPreview.status === 'NC' ? 'Menu Value' : 'Subtotal'}</span>
                    <span className="num">{formatINR(receiptPreview.subtotal)}</span>
                  </div>
                  {receiptPreview.status === 'NC' ? (
                    <div className="flex justify-between text-violet-700 font-medium">
                      <span>NC Adjustment ({receiptPreview.ncReason || 'Complimentary'})</span>
                      <span className="num">
                        -{formatINR(receiptPreview.ncAmount ?? receiptPreview.subtotal)}
                      </span>
                    </div>
                  ) : null}
                  {receiptPreview.discountAmount > 0 ? (
                    <div className="flex justify-between text-emerald-700">
                      <span>Discount</span>
                      <span className="num">-{formatINR(receiptPreview.discountAmount)}</span>
                    </div>
                  ) : null}
                  {receiptPreview.gstAmount > 0 ? (
                    <div className="flex justify-between text-slate-600">
                      <span>GST (CGST + SGST)</span>
                      <span className="num">{formatINR(receiptPreview.gstAmount)}</span>
                    </div>
                  ) : null}
                  {receiptPreview.serviceCharge > 0 ? (
                    <div className="flex justify-between text-slate-600">
                      <span>Packaging / Service</span>
                      <span className="num">{formatINR(receiptPreview.serviceCharge)}</span>
                    </div>
                  ) : null}
                  <div className="flex justify-between font-bold text-sm text-slate-900 pt-1 border-t border-slate-200">
                    <span>GRAND TOTAL</span>
                    <span className="num">{formatINR(receiptPreview.grandTotal)}</span>
                  </div>
                  <div className="flex justify-between text-slate-500 pt-1">
                    <span>
                      {receiptPreview.status === 'NC'
                        ? `NC Approved: ${receiptPreview.ncApprovedBy || receiptPreview.cashier}`
                        : `Paid via ${receiptPreview.paymentMode} (${receiptPreview.dt} ${receiptPreview.billTime})`}
                    </span>
                    {receiptPreview.changeDue ? (
                      <span className="num">Change: {formatINR(receiptPreview.changeDue)}</span>
                    ) : null}
                  </div>
                </div>
              </div>

              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => triggerThermalPrint(receiptPreview)}
                  className={`${btnPrimaryCls} flex-1`}
                >
                  <Printer className="w-4 h-4" />
                  Print {receiptPreview.status === 'NC' ? 'NC Slip' : 'Customer Bill'}
                </button>
                <button
                  type="button"
                  onClick={() => setReceiptPreview(null)}
                  className={btnSecondaryCls}
                >
                  New Order
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {/* Page Header & Today's Collection Summary */}
        <SectionHeader
          title="Restaurant POS & Customer Food Billing"
          subtitle="Take Dine-In table orders (KOT), Takeaway or Delivery bills, settle Cash/UPI/Card/NC, and view NC, Discount & Item Cancelled reports."
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex flex-wrap rounded-md border border-slate-200 p-0.5 bg-white text-xs">
                <button
                  type="button"
                  onClick={() => setSubView('COUNTER')}
                  className={`px-3 py-1.5 rounded font-medium cursor-pointer ${
                    subView === 'COUNTER'
                      ? 'bg-teal-700 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Billing Counter
                </button>
                <button
                  type="button"
                  onClick={() => setSubView('HISTORY')}
                  className={`px-3 py-1.5 rounded font-medium cursor-pointer ${
                    subView === 'HISTORY'
                      ? 'bg-teal-700 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Running Tables &amp; Bills ({openKotBills.length} open · {data.posBills.length})
                </button>
                <button
                  type="button"
                  onClick={() => setSubView('REPORTS')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded font-medium cursor-pointer ${
                    subView === 'REPORTS'
                      ? 'bg-teal-700 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <BarChart3 className="w-3.5 h-3.5" />
                  POS Reports (NC · Discount · Cancelled)
                </button>
              </div>
              <button
                type="button"
                onClick={() => setCustomDishOpen(true)}
                className={btnSecondaryCls}
              >
                <Plus className="w-4 h-4" />
                Add Menu Dish
              </button>
            </div>
          }
        />

        {/* Today's Live Collection Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
          <div className="bg-white border border-slate-200 rounded-lg px-4 py-3">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Today&apos;s Paid Sales ({posStats.paidCount})
            </div>
            <div className="mt-1 text-xl font-bold text-slate-900 num">
              {formatINR(posStats.revenueToday)}
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg px-4 py-3">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Cash · UPI · Card
            </div>
            <div className="mt-1 text-xs font-medium text-slate-700 num">
              {formatINR(posStats.cashToday)} · {formatINR(posStats.upiToday)} · {formatINR(posStats.cardToday)}
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5 num">
              Credit Due: {formatINR(posStats.dueToday)}
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg px-4 py-3">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Today&apos;s Discounts · GST
            </div>
            <div className="mt-1 text-lg font-semibold text-emerald-700 num">
              {formatINR(posStats.discountToday)}
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5 num">
              GST: {formatINR(posStats.gstToday)}
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg px-4 py-3">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Running Open Tables / KOT
            </div>
            <div className="mt-1 text-xl font-semibold text-amber-700 num">
              {posStats.openKotCount}
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              setReportTab(posStats.cancelledTodayCount > 0 && posStats.ncCount === 0 ? 'CANCELLED' : 'NC');
              setSubView('REPORTS');
            }}
            className="text-left bg-white border border-slate-200 hover:border-violet-400 rounded-lg px-4 py-3 cursor-pointer transition-colors"
          >
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Today NC · Cancelled
            </div>
            <div className="mt-1 text-sm font-semibold text-violet-800 num">
              NC: {formatINR(posStats.ncTodayVal)} ({posStats.ncCount})
            </div>
            <div className="text-[11px] text-red-600 font-medium mt-0.5 num">
              Cancelled: {formatINR(posStats.cancelledTodayVal)} ({posStats.cancelledTodayCount})
            </div>
          </button>
        </div>

        {subView === 'COUNTER' ? (
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
            {/* LEFT 7 COLS: Order Mode, Tables & Menu Catalog */}
            <div className="xl:col-span-7 space-y-4">
              {/* Order Type + Table Selector */}
              <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="inline-flex rounded-md border border-slate-200 p-0.5 bg-slate-50 text-xs">
                    {(
                      [
                        { key: 'DINE_IN', label: 'Dine-In Table', icon: Utensils },
                        { key: 'TAKEAWAY', label: 'Takeaway / Parcel', icon: ShoppingBag },
                        { key: 'DELIVERY', label: 'Delivery', icon: Truck },
                      ] as const
                    ).map((t) => {
                      const Icon = t.icon;
                      return (
                        <button
                          key={t.key}
                          type="button"
                          onClick={() => setOrderType(t.key)}
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded font-medium cursor-pointer ${
                            orderType === t.key
                              ? 'bg-white text-teal-800 shadow-xs border border-slate-200'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          <Icon className="w-3.5 h-3.5" />
                          {t.label}
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex items-center gap-2 text-xs">
                    <span className="text-slate-500">Default GST:</span>
                    <select
                      className="px-2 py-1 border border-slate-300 rounded bg-white text-slate-800 num"
                      value={defaultGstPct}
                      onChange={(e) => setDefaultGstPct(Number(e.target.value))}
                    >
                      {GST_OPTIONS.map((g) => (
                        <option key={g} value={g}>
                          {g}% GST
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {orderType === 'DINE_IN' ? (
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {QUICK_TABLES.map((tbl) => {
                        const isSelected = normKey(tableNo) === normKey(tbl);
                        const runningKot = openKotByTable.get(normKey(tbl));
                        return (
                          <button
                            key={tbl}
                            type="button"
                            onClick={() => handleSelectTable(tbl)}
                            className={`px-2.5 py-1.5 rounded-md border text-xs font-semibold cursor-pointer transition-colors ${
                              isSelected
                                ? 'bg-teal-700 text-white border-teal-700'
                                : runningKot
                                ? 'bg-amber-50 text-amber-900 border-amber-300 hover:bg-amber-100'
                                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                            }`}
                          >
                            {tbl}
                            {runningKot ? ` · ${formatINR(runningKot.grandTotal)}` : ''}
                          </button>
                        );
                      })}
                      <input
                        type="text"
                        className="w-24 px-2.5 py-1.5 text-xs border border-slate-300 rounded-md text-slate-900"
                        value={tableNo}
                        onChange={(e) => setTableNo(e.target.value.toUpperCase())}
                        placeholder="Custom T#"
                        maxLength={40}
                      />
                    </div>
                  </div>
                ) : null}

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div>
                    <label className={labelCls}>Customer Name</label>
                    <input
                      type="text"
                      className={inputCls}
                      value={customerName}
                      onChange={(e) => setCustomerName(e.target.value)}
                      placeholder="Walk-in Guest"
                      maxLength={160}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Customer Phone</label>
                    <input
                      type="text"
                      className={`${inputCls} num`}
                      value={customerPhone}
                      onChange={(e) => setCustomerPhone(e.target.value)}
                      placeholder="Mobile (optional)"
                      maxLength={40}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Kitchen / Counter Dept</label>
                    <select
                      className={selectCls}
                      value={department}
                      onChange={(e) => setDepartment(e.target.value)}
                    >
                      {kitchenDepts.map((d) => (
                        <option key={d} value={d}>
                          {d}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>

              {/* Menu Catalog */}
              <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="relative flex-1 min-w-[200px]">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                    <input
                      type="text"
                      className={`${inputCls} pl-9`}
                      value={menuSearch}
                      onChange={(e) => setMenuSearch(e.target.value)}
                      placeholder="Search menu dishes (e.g. Biryani, Naan, Coffee)..."
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigate('masters_recipes')}
                    className="text-xs font-medium text-teal-700 hover:underline cursor-pointer"
                  >
                    Manage Recipe Master →
                  </button>
                </div>

                {menuDepts.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => setDeptFilter('ALL')}
                      className={`px-2.5 py-1 rounded text-xs font-medium border cursor-pointer ${
                        deptFilter === 'ALL'
                          ? 'bg-teal-700 text-white border-teal-700'
                          : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      All ({menuRecipes.length})
                    </button>
                    {menuDepts.map((d) => (
                      <button
                        key={d}
                        type="button"
                        onClick={() => setDeptFilter(d)}
                        className={`px-2.5 py-1 rounded text-xs font-medium border cursor-pointer ${
                          deptFilter === d
                            ? 'bg-teal-700 text-white border-teal-700'
                            : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        {d}
                      </button>
                    ))}
                  </div>
                ) : null}

                {filteredMenu.length === 0 ? (
                  <div className="border border-dashed border-slate-300 rounded-lg p-8 text-center space-y-3">
                    <ChefHat className="w-8 h-8 text-slate-400 mx-auto" />
                    <div>
                      <div className="text-sm font-semibold text-slate-800">
                        {menuRecipes.length === 0
                          ? 'No Selling Menu Dishes Added Yet'
                          : 'No dishes match your search'}
                      </div>
                      <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
                        Add menu items with selling prices right here to start billing customers immediately, or link full ingredient recipes in Recipe Master.
                      </p>
                    </div>
                    <div className="flex justify-center gap-2">
                      <button
                        type="button"
                        onClick={() => setCustomDishOpen(true)}
                        className={btnPrimaryCls}
                      >
                        <Plus className="w-4 h-4" />
                        Add First Menu Dish
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 max-h-[480px] overflow-y-auto pr-0.5">
                    {filteredMenu.map((rec) => {
                      const inCart = lines.find((l) => normKey(l.itemName) === normKey(rec.name));
                      return (
                        <button
                          key={rec.id}
                          type="button"
                          onClick={() => addDishToBill(rec)}
                          className={`text-left p-3 rounded-lg border transition-colors cursor-pointer flex flex-col justify-between gap-2 ${
                            inCart
                              ? 'border-teal-600 bg-teal-50/40'
                              : 'border-slate-200 bg-white hover:border-teal-500 hover:bg-slate-50/60'
                          }`}
                        >
                          <div>
                            <div className="text-sm font-semibold text-slate-900 leading-snug line-clamp-2">
                              {rec.name}
                            </div>
                            <div className="text-[11px] text-slate-500 mt-0.5 truncate">
                              {rec.department || 'MENU'}
                              {rec.lines.length > 0 ? ` · ${rec.lines.length} ingr.` : ''}
                            </div>
                          </div>
                          <div className="flex items-center justify-between pt-1 border-t border-slate-100">
                            <span className="text-sm font-bold text-teal-800 num">
                              {formatINR(rec.sellingPrice || 0)}
                            </span>
                            {inCart ? (
                              <span className="text-xs font-bold text-teal-700 num">
                                ×{formatQty(inCart.qty)}
                              </span>
                            ) : (
                              <span className="text-[11px] font-medium text-slate-400">+ Add</span>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            {/* RIGHT 5 COLS: Live Bill / KOT Panel */}
            <div className="xl:col-span-5 bg-white border border-slate-200 rounded-lg overflow-hidden sticky top-18">
              <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                    <Receipt className="w-4 h-4 text-teal-700" />
                    <span>{editingBillId ? `Editing ${billNo}` : billNo}</span>
                    <span className="text-xs font-normal text-slate-500">· {kotNo}</span>
                  </div>
                  <div className="text-xs text-slate-500 mt-0.5">
                    {orderType === 'DINE_IN' ? `Dine-In · ${tableNo || 'T1'}` : orderType} · {dt}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => resetActiveBill()}
                  title="Clear & start fresh bill"
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-600 bg-white border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  New
                </button>
              </div>

              {/* Cart Items */}
              <div className="max-h-[340px] overflow-y-auto divide-y divide-slate-100">
                {lines.length === 0 ? (
                  <div className="p-8 text-center text-xs text-slate-500">
                    Tap dishes on the left to add them to this customer&apos;s bill, or click{' '}
                    <strong>Add Menu Dish</strong> to enter a custom item.
                  </div>
                ) : (
                  lines.map((ln, idx) => {
                    const sentQty = Number(ln.kotSentQty || 0);
                    const addOnQty = Math.max(0, Number((ln.qty - sentQty).toFixed(3)));
                    return (
                    <div key={`${ln.itemName}_${idx}`} className="px-4 py-2.5 space-y-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="text-sm font-medium text-slate-900 truncate">
                            {ln.itemName}
                          </div>
                          {sentQty > 0 || (editingBillId && addOnQty > 0) ? (
                            <div className="text-[11px] mt-0.5 num">
                              {sentQty > 0 && addOnQty > 0 ? (
                                <span className="text-amber-700 font-semibold">
                                  Sent: {formatQty(sentQty)} · Add-On: +{formatQty(addOnQty)}
                                </span>
                              ) : sentQty === 0 && addOnQty > 0 ? (
                                <span className="text-amber-700 font-semibold">
                                  New Add-On: +{formatQty(addOnQty)}
                                </span>
                              ) : (
                                <span className="text-slate-500">
                                  Sent to Kitchen: {formatQty(sentQty)}
                                </span>
                              )}
                            </div>
                          ) : null}
                          <div className="flex items-center gap-2 mt-1">
                            <span className="text-[11px] text-slate-500">Rate ₹</span>
                            <input
                              type="number"
                              step="0.01"
                              min={0}
                              className="w-20 px-1.5 py-0.5 text-xs border border-slate-200 rounded num text-slate-800"
                              value={ln.rate}
                              onChange={(e) =>
                                updateLine(idx, { rate: Math.max(0, Number(e.target.value || 0)) })
                              }
                            />
                            <span className="text-[11px] text-slate-500">GST</span>
                            <select
                              className="px-1 py-0.5 text-xs border border-slate-200 rounded num bg-white text-slate-800"
                              value={ln.gstPct}
                              onChange={(e) =>
                                updateLine(idx, { gstPct: Number(e.target.value) })
                              }
                            >
                              {GST_OPTIONS.map((g) => (
                                <option key={g} value={g}>
                                  {g}%
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <div className="inline-flex items-center border border-slate-300 rounded-md bg-white">
                            <button
                              type="button"
                              onClick={() => handleRequestLineVoid(idx, false)}
                              title={sentQty > 0 || editingBillId ? 'Cancel 1 qty (logs to Item Cancelled Report)' : 'Decrease qty'}
                              className="p-1 text-slate-600 hover:bg-slate-100 cursor-pointer"
                            >
                              <Minus className="w-3.5 h-3.5" />
                            </button>
                            <span className="px-2 text-xs font-semibold num text-slate-900">
                              {formatQty(ln.qty)}
                            </span>
                            <button
                              type="button"
                              onClick={() => updateLine(idx, { qty: ln.qty + 1 })}
                              className="p-1 text-slate-600 hover:bg-slate-100 cursor-pointer"
                            >
                              <Plus className="w-3.5 h-3.5" />
                            </button>
                          </div>

                          <div className="w-20 text-right text-sm font-semibold text-slate-900 num">
                            {formatINR(ln.qty * ln.rate)}
                          </div>

                          <button
                            type="button"
                            onClick={() => handleRequestLineVoid(idx, true)}
                            title={sentQty > 0 || editingBillId ? 'Cancel / Void item' : 'Remove item'}
                            className="text-slate-400 hover:text-red-600 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                      <input
                        type="text"
                        className="w-full px-2 py-1 text-[11px] border border-slate-100 bg-slate-50 rounded text-slate-700 placeholder:text-slate-400"
                        value={ln.notes || ''}
                        onChange={(e) => updateLine(idx, { notes: e.target.value })}
                        placeholder="Kitchen note (optional, e.g. Less spicy, Extra raita)"
                        maxLength={200}
                      />
                    </div>
                    );
                  })
                )}
              </div>

              {cancelledLines.length > 0 ? (
                <div className="px-4 py-2 bg-red-50/70 border-t border-red-200 text-[11px] text-red-800 flex items-center justify-between gap-2">
                  <span>
                    <strong>{cancelledLines.length}</strong> cancelled item void(s) logged on this order
                  </span>
                  <span className="num font-semibold">
                    {formatINR(cancelledLines.reduce((s, c) => s + Number(c.amount || 0), 0))}
                  </span>
                </div>
              ) : null}

              {/* Discount, GST, Packaging & Grand Total */}
              <div className="p-4 border-t border-slate-200 bg-slate-50/50 space-y-2.5 text-xs">
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="text-[11px] font-medium text-slate-600 block mb-1">
                      Discount
                    </label>
                    <div className="flex gap-1">
                      <select
                        className="px-2 py-1 border border-slate-300 rounded bg-white text-slate-700"
                        value={discountType}
                        onChange={(e) => setDiscountType(e.target.value as 'PCT' | 'AMT')}
                      >
                        <option value="PCT">%</option>
                        <option value="AMT">₹</option>
                      </select>
                      <input
                        type="number"
                        step="0.5"
                        min={0}
                        className="w-full px-2 py-1 border border-slate-300 rounded bg-white num"
                        value={discountValue}
                        onChange={(e) => setDiscountValue(e.target.value)}
                      />
                    </div>
                  </div>
                  <div>
                    <label className="text-[11px] font-medium text-slate-600 block mb-1">
                      Packaging / Service (₹)
                    </label>
                    <input
                      type="number"
                      step="1"
                      min={0}
                      className="w-full px-2 py-1 border border-slate-300 rounded bg-white num"
                      value={serviceCharge}
                      onChange={(e) => setServiceCharge(e.target.value)}
                    />
                  </div>
                </div>

                {totals.discountAmount > 0 ? (
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <div>
                      <input
                        type="text"
                        list="pos-discount-reasons"
                        className="w-full px-2 py-1 text-[11px] border border-emerald-200 bg-white rounded text-slate-800 placeholder:text-slate-400"
                        value={discountReason}
                        onChange={(e) => setDiscountReason(e.target.value)}
                        placeholder="Discount reason (e.g. Regular Guest)"
                        maxLength={200}
                      />
                      <datalist id="pos-discount-reasons">
                        {DISCOUNT_REASONS.map((r) => (
                          <option key={r} value={r} />
                        ))}
                      </datalist>
                    </div>
                    <div>
                      <input
                        type="text"
                        className="w-full px-2 py-1 text-[11px] border border-emerald-200 bg-white rounded text-slate-800 placeholder:text-slate-400"
                        value={discountApprovedBy}
                        onChange={(e) => setDiscountApprovedBy(e.target.value)}
                        placeholder="Approved by (optional)"
                        maxLength={120}
                      />
                    </div>
                  </div>
                ) : null}

                <div className="space-y-1 pt-2 border-t border-slate-200">
                  <div className="flex justify-between text-slate-600">
                    <span>Subtotal</span>
                    <span className="num">{formatINR(totals.subtotal)}</span>
                  </div>
                  {totals.discountAmount > 0 ? (
                    <div className="flex justify-between text-emerald-700">
                      <span>Discount</span>
                      <span className="num">-{formatINR(totals.discountAmount)}</span>
                    </div>
                  ) : null}
                  <div className="flex justify-between text-slate-600">
                    <span>GST (CGST + SGST)</span>
                    <span className="num">{formatINR(totals.gstAmount)}</span>
                  </div>
                  {totals.serviceCharge > 0 ? (
                    <div className="flex justify-between text-slate-600">
                      <span>Packaging / Service Charge</span>
                      <span className="num">{formatINR(totals.serviceCharge)}</span>
                    </div>
                  ) : null}
                  <div className="flex items-center justify-between text-slate-500">
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={autoRoundOff}
                        onChange={(e) => setAutoRoundOff(e.target.checked)}
                      />
                      <span>Round Off</span>
                    </label>
                    <span className="num">
                      {totals.roundOff >= 0 ? '+' : ''}
                      {totals.roundOff.toFixed(2)}
                    </span>
                  </div>
                  <div className="flex justify-between items-center pt-2 border-t border-slate-300 text-base font-bold text-slate-900">
                    <span>Grand Total</span>
                    <span className="text-xl text-teal-800 num">{formatINR(totals.grandTotal)}</span>
                  </div>
                </div>

                {/* Action Buttons */}
                <div className="flex flex-wrap gap-2 pt-2">
                  <button
                    type="button"
                    disabled={savingBill || lines.length === 0}
                    onClick={() => void handleSaveKot('NONE')}
                    className={`${btnSecondaryCls} flex-1`}
                  >
                    <Sparkles className="w-4 h-4 text-amber-600" />
                    {editingBillId ? 'Update Table' : 'Save Open KOT'}
                  </button>
                  <button
                    type="button"
                    disabled={savingBill || lines.length === 0}
                    onClick={() => void handleSaveKot('SMART')}
                    className={`${btnSecondaryCls} flex-1`}
                  >
                    <Printer className="w-4 h-4" />
                    {hasSentKotBefore && deltaKotLines.length > 0
                      ? `Add-On KOT (+${formatQty(deltaItemQtyCount)})`
                      : hasSentKotBefore
                      ? 'Reprint KOT'
                      : 'Save & Print KOT'}
                  </button>
                  {hasSentKotBefore && deltaKotLines.length > 0 ? (
                    <button
                      type="button"
                      disabled={savingBill || lines.length === 0}
                      onClick={() => void handleSaveKot('FULL')}
                      title="Print complete table KOT with all items"
                      className={btnSecondaryCls}
                    >
                      Full KOT
                    </button>
                  ) : null}
                </div>
                <button
                  type="button"
                  disabled={savingBill || lines.length === 0}
                  onClick={openSettleModal}
                  className={`${btnPrimaryCls} w-full py-2.5 text-sm font-semibold`}
                >
                  <CheckCircle2 className="w-4 h-4" />
                  Settle &amp; Pay Bill ({formatINR(totals.grandTotal)})
                </button>
              </div>
            </div>
          </div>
        ) : subView === 'HISTORY' ? (
          /* RUNNING TABLES & BILLS REGISTER */
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                  <input
                    type="text"
                    className={`${inputCls} pl-9 w-56`}
                    value={histSearch}
                    onChange={(e) => setHistSearch(e.target.value)}
                    placeholder="Bill #, Table, Guest, Reason..."
                  />
                </div>
                <select
                  className={`${selectCls} w-36`}
                  value={histDateMode}
                  onChange={(e) => setHistDateMode(e.target.value as 'TODAY' | 'ALL')}
                >
                  <option value="TODAY">Today ({today})</option>
                  <option value="ALL">All Dates</option>
                </select>
                <select
                  className={`${selectCls} w-44`}
                  value={histStatus}
                  onChange={(e) => setHistStatus(e.target.value as 'ALL' | PosBillStatus)}
                >
                  <option value="ALL">All Statuses</option>
                  <option value="OPEN_KOT">Open KOTs</option>
                  <option value="PAID">Paid Bills</option>
                  <option value="NC">NC (Complimentary)</option>
                  <option value="CANCELLED">Cancelled Bills</option>
                </select>
              </div>
              <button
                type="button"
                onClick={handleExportBillsExcel}
                className={btnSecondaryCls}
              >
                <Download className="w-4 h-4" />
                Export Excel (.xlsx)
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Bill / KOT</th>
                    <th className="px-4 py-2.5 font-semibold">Date &amp; Time</th>
                    <th className="px-4 py-2.5 font-semibold">Table / Type</th>
                    <th className="px-4 py-2.5 font-semibold">Customer</th>
                    <th className="px-4 py-2.5 font-semibold">Items</th>
                    <th className="px-4 py-2.5 font-semibold text-right">Disc / GST</th>
                    <th className="px-4 py-2.5 font-semibold text-right">Grand Total</th>
                    <th className="px-4 py-2.5 font-semibold">Payment / Status</th>
                    <th className="px-4 py-2.5 font-semibold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredHistory.slice(0, histLimit).map((b) => (
                    <tr key={b.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5">
                        <div className="font-semibold text-slate-900">{b.billNo}</div>
                        {b.kotNo ? (
                          <div className="text-[11px] text-slate-500">{b.kotNo}</div>
                        ) : null}
                      </td>
                      <td className="px-4 py-2.5 num text-slate-600">
                        {b.dt} {b.billTime || ''}
                      </td>
                      <td className="px-4 py-2.5 text-slate-800 font-medium">
                        {b.orderType === 'DINE_IN' ? b.tableNo || 'Dine-In' : b.orderType}
                      </td>
                      <td className="px-4 py-2.5 text-slate-700">
                        {b.customerName || 'Walk-in'}
                        {b.customerPhone ? (
                          <span className="text-slate-500 num"> · {b.customerPhone}</span>
                        ) : null}
                      </td>
                      <td className="px-4 py-2.5 text-slate-600 max-w-xs">
                        <div className="truncate">
                          {(b.lines || []).length} items:{' '}
                          {(b.lines || [])
                            .slice(0, 2)
                            .map((l) => `${l.itemName} ×${formatQty(l.qty)}`)
                            .join(', ')}
                          {(b.lines || []).length > 2 ? '...' : ''}
                        </div>
                        {(b.cancelledLines || []).length > 0 ? (
                          <div className="text-[11px] text-red-600 font-medium">
                            {b.cancelledLines!.length} item void(s) logged
                          </div>
                        ) : null}
                      </td>
                      <td className="px-4 py-2.5 text-right num text-slate-600">
                        {Number(b.discountAmount || 0) > 0 ? (
                          <div className="text-emerald-700">-{formatINR(b.discountAmount)}</div>
                        ) : null}
                        <div>{formatINR(b.gstAmount || 0)}</div>
                      </td>
                      <td className="px-4 py-2.5 text-right num font-bold text-slate-900">
                        {b.status === 'NC' ? (
                          <div>
                            <div className="text-violet-700">₹0 (NC)</div>
                            <div className="text-[11px] font-normal text-slate-500">
                              Val {formatINR(b.ncAmount ?? b.subtotal ?? 0)}
                            </div>
                          </div>
                        ) : (
                          formatINR(b.grandTotal || 0)
                        )}
                      </td>
                      <td className="px-4 py-2.5">
                        <span
                          className={`font-semibold ${
                            b.status === 'PAID'
                              ? 'text-emerald-700'
                              : b.status === 'NC'
                              ? 'text-violet-700'
                              : b.status === 'OPEN_KOT'
                              ? 'text-amber-700'
                              : 'text-red-600'
                          }`}
                        >
                          {b.status === 'PAID'
                            ? `PAID · ${b.paymentMode}`
                            : b.status === 'NC'
                            ? 'NC (FREE)'
                            : b.status === 'OPEN_KOT'
                            ? 'OPEN KOT'
                            : 'CANCELLED'}
                        </span>
                        {b.ncReason ? (
                          <div className="text-[11px] text-violet-700 truncate max-w-[160px]">
                            {b.ncReason}
                          </div>
                        ) : null}
                        {b.cancelReason ? (
                          <div className="text-[11px] text-red-600 truncate max-w-[160px]">
                            {b.cancelReason}
                          </div>
                        ) : null}
                        {b.stockDeducted ? (
                          <div className="text-[11px] text-teal-700">Stock Deducted</div>
                        ) : null}
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap space-x-2">
                        {b.status === 'OPEN_KOT' ? (
                          <button
                            type="button"
                            onClick={() => loadBillIntoCounter(b)}
                            className="font-medium text-teal-700 hover:underline cursor-pointer"
                          >
                            Resume / Pay
                          </button>
                        ) : null}
                        <button
                          type="button"
                          onClick={() =>
                            triggerThermalPrint(
                              buildPrintPayload(
                                {
                                  billNo: b.billNo,
                                  kotNo: b.kotNo || '',
                                  dt: b.dt,
                                  billTime: b.billTime || '',
                                  orderType: b.orderType,
                                  tableNo: b.tableNo || '',
                                  customerName: b.customerName || '',
                                  customerPhone: b.customerPhone || '',
                                  lines: b.lines || [],
                                  subtotal: b.subtotal,
                                  discountAmount: b.discountAmount,
                                  discountReason: b.discountReason,
                                  ncAmount: b.ncAmount,
                                  ncReason: b.ncReason,
                                  ncApprovedBy: b.ncApprovedBy,
                                  gstAmount: b.gstAmount,
                                  serviceCharge: b.serviceCharge || 0,
                                  roundOff: b.roundOff || 0,
                                  grandTotal: b.grandTotal,
                                  paymentMode: b.paymentMode,
                                  cashAmount: b.cashAmount,
                                  upiAmount: b.upiAmount,
                                  cardAmount: b.cardAmount,
                                  amountTendered: b.amountTendered,
                                  changeDue: b.changeDue,
                                  status: b.status,
                                  createdBy: b.createdBy,
                                },
                                'BILL'
                              )
                            )
                          }
                          className="font-medium text-slate-700 hover:underline cursor-pointer"
                        >
                          Print
                        </button>
                        {b.status !== 'CANCELLED' ? (
                          <button
                            type="button"
                            onClick={() => handleCancelBill(b)}
                            className={btnDangerCls}
                          >
                            Cancel
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                  {filteredHistory.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="px-4 py-10 text-center text-slate-400">
                        No POS bills found for this filter.
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
            {filteredHistory.length > histLimit ? (
              <div className="px-4 py-2.5 border-t border-slate-200 bg-slate-50 flex items-center justify-between text-xs text-slate-600">
                <span>
                  Showing {Math.min(histLimit, filteredHistory.length)} of {filteredHistory.length} bills
                </span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setHistLimit((n) => n + 100)}
                    className="font-semibold text-teal-700 hover:underline cursor-pointer"
                  >
                    Show More (+100)
                  </button>
                  <button
                    type="button"
                    onClick={() => setHistLimit(filteredHistory.length)}
                    className="font-medium text-slate-600 hover:underline cursor-pointer"
                  >
                    Show All
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        ) : (
          /* POS REPORTS SUB-VIEW: NC, DISCOUNT, ITEM CANCELLED, SUMMARY */
          <div className="space-y-4">
            {/* Filters & Export Bar */}
            <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="inline-flex flex-wrap rounded-md border border-slate-200 p-0.5 bg-slate-50 text-xs">
                  {(
                    [
                      { key: 'NC', label: `NC Report (${posReports.ncBills.length})`, icon: Gift },
                      {
                        key: 'DISCOUNT',
                        label: `Discount Report (${posReports.discountBills.length})`,
                        icon: Percent,
                      },
                      {
                        key: 'CANCELLED',
                        label: `Item Cancelled Report (${posReports.cancelledRows.length})`,
                        icon: Ban,
                      },
                      {
                        key: 'SUMMARY',
                        label: 'POS Sales & Exceptions Summary',
                        icon: BarChart3,
                      },
                    ] as const
                  ).map((tab) => {
                    const Icon = tab.icon;
                    const active = reportTab === tab.key;
                    return (
                      <button
                        key={tab.key}
                        type="button"
                        onClick={() => setReportTab(tab.key)}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded font-medium cursor-pointer ${
                          active
                            ? 'bg-teal-700 text-white'
                            : 'text-slate-700 hover:text-slate-900'
                        }`}
                      >
                        <Icon className="w-3.5 h-3.5" />
                        {tab.label}
                      </button>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleExportActiveReportExcel}
                    className={btnSecondaryCls}
                  >
                    <Download className="w-4 h-4" />
                    Export Excel (.xlsx)
                  </button>
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className={btnPrimaryCls}
                  >
                    <Printer className="w-4 h-4" />
                    Print
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 pt-2 border-t border-slate-100">
                <div>
                  <label className={labelCls}>From Date</label>
                  <input
                    type="date"
                    className={inputCls}
                    value={repFromDt}
                    onChange={(e) => setRepFromDt(e.target.value)}
                  />
                </div>
                <div>
                  <label className={labelCls}>To Date</label>
                  <input
                    type="date"
                    className={inputCls}
                    value={repToDt}
                    onChange={(e) => setRepToDt(e.target.value)}
                  />
                </div>
                <div>
                  <label className={labelCls}>Department</label>
                  <select
                    className={selectCls}
                    value={repDeptFilter}
                    onChange={(e) => setRepDeptFilter(e.target.value)}
                  >
                    <option value="ALL">All Departments</option>
                    {kitchenDepts.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </div>
                {reportTab === 'CANCELLED' ? (
                  <div>
                    <label className={labelCls}>Cancel Scope</label>
                    <select
                      className={selectCls}
                      value={cancelScopeFilter}
                      onChange={(e) =>
                        setCancelScopeFilter(
                          e.target.value as 'ALL' | 'ITEM_VOID' | 'FULL_BILL'
                        )
                      }
                    >
                      <option value="ALL">Item Voids + Full Bill Cancels</option>
                      <option value="ITEM_VOID">Item Voids Only (KOT)</option>
                      <option value="FULL_BILL">Full Bill Cancels Only</option>
                    </select>
                  </div>
                ) : null}
                <div className={reportTab === 'CANCELLED' ? '' : 'lg:col-span-2'}>
                  <label className={labelCls}>Search</label>
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
                    <input
                      type="text"
                      className={`${inputCls} pl-8`}
                      value={repSearch}
                      onChange={(e) => setRepSearch(e.target.value)}
                      placeholder="Bill #, Item, Guest, Reason, Staff..."
                    />
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className="text-slate-500 font-medium mr-1">Quick Range:</span>
                <button
                  type="button"
                  onClick={() => {
                    setRepFromDt(today);
                    setRepToDt(today);
                  }}
                  className={`px-2.5 py-1 rounded border font-medium cursor-pointer ${
                    repFromDt === today && repToDt === today
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  Today
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRepFromDt(`${today.slice(0, 7)}-01`);
                    setRepToDt(today);
                  }}
                  className={`px-2.5 py-1 rounded border font-medium cursor-pointer ${
                    repFromDt === `${today.slice(0, 7)}-01` && repToDt === today
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  This Month
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRepFromDt('');
                    setRepToDt('');
                  }}
                  className={`px-2.5 py-1 rounded border font-medium cursor-pointer ${
                    !repFromDt && !repToDt
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  All Dates
                </button>
              </div>
            </div>

            {/* Period KPI Summary Cards */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="bg-white border border-violet-200 rounded-lg px-4 py-3">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-violet-700">
                  NC Complimentary ({posReports.ncBills.length} bills)
                </div>
                <div className="mt-1 text-xl font-bold text-violet-900 num">
                  {formatINR(posReports.ncTotalValue)}
                </div>
              </div>
              <div className="bg-white border border-emerald-200 rounded-lg px-4 py-3">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-emerald-700">
                  Discounts Given ({posReports.discountBills.length} bills)
                </div>
                <div className="mt-1 text-xl font-bold text-emerald-900 num">
                  {formatINR(posReports.discountTotalGiven)}
                </div>
              </div>
              <div className="bg-white border border-red-200 rounded-lg px-4 py-3">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-red-700">
                  Items Cancelled ({formatQty(posReports.cancelledQtyTotal)} qty)
                </div>
                <div className="mt-1 text-xl font-bold text-red-800 num">
                  {formatINR(posReports.cancelledValueTotal)}
                </div>
              </div>
              <div className="bg-white border border-slate-200 rounded-lg px-4 py-3">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Net Paid POS Sales ({posReports.paidBillTotal} bills)
                </div>
                <div className="mt-1 text-xl font-bold text-slate-900 num">
                  {formatINR(posReports.paidNetTotal)}
                </div>
              </div>
            </div>

            {/* Report Table Area */}
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              {reportTab === 'NC' ? (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <tr>
                        <th className="px-4 py-2.5 font-semibold">Date &amp; Time</th>
                        <th className="px-4 py-2.5 font-semibold">Bill / KOT</th>
                        <th className="px-4 py-2.5 font-semibold">Table / Type</th>
                        <th className="px-4 py-2.5 font-semibold">Guest / Dept</th>
                        <th className="px-4 py-2.5 font-semibold">Complimentary Items</th>
                        <th className="px-4 py-2.5 font-semibold text-right">Menu Value (₹)</th>
                        <th className="px-4 py-2.5 font-semibold">NC Reason</th>
                        <th className="px-4 py-2.5 font-semibold">Approved By</th>
                        <th className="px-4 py-2.5 font-semibold">Cashier</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {posReports.ncBills.map((b) => (
                        <tr key={b.id} className="hover:bg-slate-50/70">
                          <td className="px-4 py-2.5 num text-slate-600">
                            {b.dt} {b.billTime || ''}
                          </td>
                          <td className="px-4 py-2.5 font-semibold text-slate-900">
                            {b.billNo}
                            {b.kotNo ? (
                              <span className="text-slate-400 font-normal"> · {b.kotNo}</span>
                            ) : null}
                          </td>
                          <td className="px-4 py-2.5 text-slate-700">
                            {b.orderType === 'DINE_IN' ? b.tableNo || 'Dine-In' : b.orderType}
                          </td>
                          <td className="px-4 py-2.5 text-slate-700">
                            {b.customerName || 'Walk-in'}
                            {b.department ? (
                              <div className="text-[11px] text-slate-500">{b.department}</div>
                            ) : null}
                          </td>
                          <td className="px-4 py-2.5 text-slate-700 max-w-xs">
                            {(b.lines || [])
                              .map((l) => `${l.itemName} ×${formatQty(l.qty)}`)
                              .join(', ')}
                          </td>
                          <td className="px-4 py-2.5 text-right num font-bold text-violet-800">
                            {formatINR(Number(b.ncAmount ?? b.subtotal ?? 0))}
                          </td>
                          <td className="px-4 py-2.5 text-violet-800 font-medium">
                            {b.ncReason || '-'}
                          </td>
                          <td className="px-4 py-2.5 text-slate-700">{b.ncApprovedBy || '-'}</td>
                          <td className="px-4 py-2.5 text-slate-500">{b.createdBy || '-'}</td>
                        </tr>
                      ))}
                      {posReports.ncBills.length === 0 ? (
                        <tr>
                          <td colSpan={9} className="px-4 py-10 text-center text-slate-400">
                            No Non-Chargeable (NC) bills recorded in this period.
                          </td>
                        </tr>
                      ) : null}
                    </tbody>
                    {posReports.ncBills.length > 0 ? (
                      <tfoot className="bg-violet-50/70 border-t border-violet-200 font-semibold text-violet-950">
                        <tr>
                          <td colSpan={5} className="px-4 py-2.5 text-right">
                            Total NC Bills ({posReports.ncBills.length}):
                          </td>
                          <td className="px-4 py-2.5 text-right num font-bold">
                            {formatINR(posReports.ncTotalValue)}
                          </td>
                          <td colSpan={3} />
                        </tr>
                      </tfoot>
                    ) : null}
                  </table>
                </div>
              ) : reportTab === 'DISCOUNT' ? (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <tr>
                        <th className="px-4 py-2.5 font-semibold">Date &amp; Time</th>
                        <th className="px-4 py-2.5 font-semibold">Bill No</th>
                        <th className="px-4 py-2.5 font-semibold">Table / Customer</th>
                        <th className="px-4 py-2.5 font-semibold text-right">Subtotal (₹)</th>
                        <th className="px-4 py-2.5 font-semibold text-right">Disc % / Flat</th>
                        <th className="px-4 py-2.5 font-semibold text-right">Discount Amt (₹)</th>
                        <th className="px-4 py-2.5 font-semibold text-right">Net Total (₹)</th>
                        <th className="px-4 py-2.5 font-semibold">Reason</th>
                        <th className="px-4 py-2.5 font-semibold">Approved / Cashier</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {posReports.discountBills.map((b) => {
                        const pctEff =
                          Number(b.subtotal || 0) > 0
                            ? (Number(b.discountAmount || 0) / Number(b.subtotal || 1)) * 100
                            : 0;
                        return (
                          <tr key={b.id} className="hover:bg-slate-50/70">
                            <td className="px-4 py-2.5 num text-slate-600">
                              {b.dt} {b.billTime || ''}
                            </td>
                            <td className="px-4 py-2.5 font-semibold text-slate-900">
                              {b.billNo}
                            </td>
                            <td className="px-4 py-2.5 text-slate-700">
                              {b.orderType === 'DINE_IN' ? b.tableNo || 'Dine-In' : b.orderType}
                              {b.customerName ? ` · ${b.customerName}` : ''}
                            </td>
                            <td className="px-4 py-2.5 text-right num text-slate-700">
                              {formatINR(b.subtotal || 0)}
                            </td>
                            <td className="px-4 py-2.5 text-right num text-slate-600">
                              {b.discountType === 'PCT'
                                ? `${Number(b.discountValue || 0).toFixed(1)}%`
                                : `${pctEff.toFixed(1)}% (Flat)`}
                            </td>
                            <td className="px-4 py-2.5 text-right num font-bold text-emerald-700">
                              -{formatINR(b.discountAmount || 0)}
                            </td>
                            <td className="px-4 py-2.5 text-right num font-semibold text-slate-900">
                              {formatINR(b.grandTotal || 0)}
                            </td>
                            <td className="px-4 py-2.5 text-slate-700">
                              {b.discountReason || '-'}
                            </td>
                            <td className="px-4 py-2.5 text-slate-600">
                              {b.discountApprovedBy
                                ? `${b.discountApprovedBy} (${b.createdBy || ''})`
                                : b.createdBy || '-'}
                            </td>
                          </tr>
                        );
                      })}
                      {posReports.discountBills.length === 0 ? (
                        <tr>
                          <td colSpan={9} className="px-4 py-10 text-center text-slate-400">
                            No discounted bills found in this period.
                          </td>
                        </tr>
                      ) : null}
                    </tbody>
                    {posReports.discountBills.length > 0 ? (
                      <tfoot className="bg-emerald-50/70 border-t border-emerald-200 font-semibold text-emerald-950">
                        <tr>
                          <td colSpan={3} className="px-4 py-2.5 text-right">
                            Totals ({posReports.discountBills.length} bills):
                          </td>
                          <td className="px-4 py-2.5 text-right num">
                            {formatINR(posReports.discountSubtotalSum)}
                          </td>
                          <td className="px-4 py-2.5 text-right num">
                            {posReports.discountSubtotalSum > 0
                              ? `${(
                                  (posReports.discountTotalGiven /
                                    posReports.discountSubtotalSum) *
                                  100
                                ).toFixed(1)}%`
                              : '0%'}
                          </td>
                          <td className="px-4 py-2.5 text-right num font-bold">
                            -{formatINR(posReports.discountTotalGiven)}
                          </td>
                          <td className="px-4 py-2.5 text-right num">
                            {formatINR(posReports.discountNetBilled)}
                          </td>
                          <td colSpan={2} />
                        </tr>
                      </tfoot>
                    ) : null}
                  </table>
                </div>
              ) : reportTab === 'CANCELLED' ? (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <tr>
                        <th className="px-4 py-2.5 font-semibold">Cancelled At</th>
                        <th className="px-4 py-2.5 font-semibold">Type</th>
                        <th className="px-4 py-2.5 font-semibold">Bill / KOT</th>
                        <th className="px-4 py-2.5 font-semibold">Table / Dept</th>
                        <th className="px-4 py-2.5 font-semibold">Item Name</th>
                        <th className="px-4 py-2.5 font-semibold text-right">Qty</th>
                        <th className="px-4 py-2.5 font-semibold text-right">Rate (₹)</th>
                        <th className="px-4 py-2.5 font-semibold text-right">Cancelled Amt (₹)</th>
                        <th className="px-4 py-2.5 font-semibold">Reason</th>
                        <th className="px-4 py-2.5 font-semibold">Cancelled By</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {posReports.cancelledRows.map((r, idx) => (
                        <tr key={`${r.billNo}_${r.itemName}_${idx}`} className="hover:bg-slate-50/70">
                          <td className="px-4 py-2.5 num text-slate-600">{r.dtTime}</td>
                          <td className="px-4 py-2.5">
                            <span
                              className={`font-semibold ${
                                r.kind === 'ITEM_VOID' ? 'text-amber-700' : 'text-red-700'
                              }`}
                            >
                              {r.kind === 'ITEM_VOID' ? 'ITEM VOID (KOT)' : 'FULL BILL'}
                            </span>
                          </td>
                          <td className="px-4 py-2.5 font-semibold text-slate-900">
                            {r.billNo}
                            {r.kotNo && r.kotNo !== '-' ? (
                              <span className="text-slate-400 font-normal"> · {r.kotNo}</span>
                            ) : null}
                          </td>
                          <td className="px-4 py-2.5 text-slate-700">
                            {r.tableRef} · {r.department}
                          </td>
                          <td className="px-4 py-2.5 font-medium text-slate-900">{r.itemName}</td>
                          <td className="px-4 py-2.5 text-right num font-semibold text-slate-800">
                            {formatQty(r.qty)}
                          </td>
                          <td className="px-4 py-2.5 text-right num text-slate-600">
                            {formatINR(r.rate)}
                          </td>
                          <td className="px-4 py-2.5 text-right num font-bold text-red-700">
                            {formatINR(r.amount)}
                          </td>
                          <td className="px-4 py-2.5 text-slate-700">{r.reason}</td>
                          <td className="px-4 py-2.5 text-slate-600">{r.cancelledBy}</td>
                        </tr>
                      ))}
                      {posReports.cancelledRows.length === 0 ? (
                        <tr>
                          <td colSpan={10} className="px-4 py-10 text-center text-slate-400">
                            No cancelled items or cancelled bills recorded in this period.
                          </td>
                        </tr>
                      ) : null}
                    </tbody>
                    {posReports.cancelledRows.length > 0 ? (
                      <tfoot className="bg-red-50/70 border-t border-red-200 font-semibold text-red-950">
                        <tr>
                          <td colSpan={5} className="px-4 py-2.5 text-right">
                            Total Cancelled ({posReports.cancelledRows.length} rows):
                          </td>
                          <td className="px-4 py-2.5 text-right num">
                            {formatQty(posReports.cancelledQtyTotal)}
                          </td>
                          <td />
                          <td className="px-4 py-2.5 text-right num font-bold">
                            {formatINR(posReports.cancelledValueTotal)}
                          </td>
                          <td colSpan={2} />
                        </tr>
                      </tfoot>
                    ) : null}
                  </table>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <tr>
                        <th className="px-4 py-2.5 font-semibold">Date</th>
                        <th className="px-4 py-2.5 font-semibold text-right">Paid Bills</th>
                        <th className="px-4 py-2.5 font-semibold text-right">Gross Sales (₹)</th>
                        <th className="px-4 py-2.5 font-semibold text-right">Discounts (₹)</th>
                        <th className="px-4 py-2.5 font-semibold text-right">GST (₹)</th>
                        <th className="px-4 py-2.5 font-semibold text-right">Net Paid (₹)</th>
                        <th className="px-4 py-2.5 font-semibold text-right">NC Bills</th>
                        <th className="px-4 py-2.5 font-semibold text-right">NC Value (₹)</th>
                        <th className="px-4 py-2.5 font-semibold text-right">Cancelled (₹)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {posReports.summaryRows.map((r) => (
                        <tr key={r.dt} className="hover:bg-slate-50/70">
                          <td className="px-4 py-2.5 font-medium text-slate-900 num">{r.dt}</td>
                          <td className="px-4 py-2.5 text-right num text-slate-700">
                            {r.paidBills}
                          </td>
                          <td className="px-4 py-2.5 text-right num text-slate-700">
                            {formatINR(r.grossSubtotal)}
                          </td>
                          <td className="px-4 py-2.5 text-right num text-emerald-700">
                            {formatINR(r.discountAmt)}
                          </td>
                          <td className="px-4 py-2.5 text-right num text-slate-600">
                            {formatINR(r.gstAmt)}
                          </td>
                          <td className="px-4 py-2.5 text-right num font-bold text-slate-900">
                            {formatINR(r.netPaid)}
                          </td>
                          <td className="px-4 py-2.5 text-right num text-violet-700">
                            {r.ncBills}
                          </td>
                          <td className="px-4 py-2.5 text-right num text-violet-800">
                            {formatINR(r.ncVal)}
                          </td>
                          <td className="px-4 py-2.5 text-right num text-red-700">
                            {formatINR(r.cancelledVal)}
                          </td>
                        </tr>
                      ))}
                      {posReports.summaryRows.length === 0 ? (
                        <tr>
                          <td colSpan={9} className="px-4 py-10 text-center text-slate-400">
                            No POS transactions found in this date range.
                          </td>
                        </tr>
                      ) : null}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Print-Only Thermal / A5 Receipt & KOT Layout */}
      {printTarget ? (
        <div className="hidden print:block max-w-[340px] mx-auto p-4 text-xs text-black font-mono">
          <div className="text-center border-b border-dashed border-black pb-2 mb-2">
            <div className="text-base font-bold uppercase">{data.workspace.restaurantName}</div>
            <div className="font-semibold mt-0.5">
              {printTarget.mode === 'KOT'
                ? printTarget.kotBannerTitle || 'KITCHEN ORDER TICKET (KOT)'
                : printTarget.status === 'NC'
                ? 'NON-CHARGEABLE (NC) SLIP'
                : 'CUSTOMER TAX INVOICE'}
            </div>
            <div className="mt-1">
              {printTarget.mode === 'KOT' ? printTarget.kotNo : printTarget.billNo} ·{' '}
              {printTarget.dt} {printTarget.billTime}
            </div>
            <div>
              {printTarget.orderType === 'DINE_IN'
                ? `Table: ${printTarget.tableNo}`
                : printTarget.orderType}
              {printTarget.customerName ? ` | ${printTarget.customerName}` : ''}
              {printTarget.customerPhone ? ` (${printTarget.customerPhone})` : ''}
            </div>
            <div>Cashier: {printTarget.cashier}</div>
          </div>

          <table className="w-full text-left border-b border-dashed border-black pb-2 mb-2">
            <thead>
              <tr className="border-b border-black">
                <th className="py-1">Item</th>
                <th className="py-1 text-right">Qty</th>
                {printTarget.mode === 'BILL' ? (
                  <>
                    <th className="py-1 text-right">Rate</th>
                    <th className="py-1 text-right">Amt</th>
                  </>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {printTarget.lines.map((l, i) => (
                <tr key={i}>
                  <td className="py-1 pr-2">
                    <div>{l.itemName}</div>
                    {l.notes ? <div className="text-[10px]">Note: {l.notes}</div> : null}
                  </td>
                  <td className="py-1 text-right">{formatQty(l.qty)}</td>
                  {printTarget.mode === 'BILL' ? (
                    <>
                      <td className="py-1 text-right">{l.rate.toFixed(0)}</td>
                      <td className="py-1 text-right">{(l.qty * l.rate).toFixed(2)}</td>
                    </>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>

          {printTarget.mode === 'BILL' ? (
            <div className="space-y-1">
              <div className="flex justify-between">
                <span>{printTarget.status === 'NC' ? 'Menu Value' : 'Subtotal'}</span>
                <span>{formatINR(printTarget.subtotal)}</span>
              </div>
              {printTarget.status === 'NC' ? (
                <div className="flex justify-between">
                  <span>NC ({printTarget.ncReason || 'Complimentary'})</span>
                  <span>-{formatINR(printTarget.ncAmount ?? printTarget.subtotal)}</span>
                </div>
              ) : null}
              {printTarget.discountAmount > 0 ? (
                <div className="flex justify-between">
                  <span>Discount</span>
                  <span>-{formatINR(printTarget.discountAmount)}</span>
                </div>
              ) : null}
              {printTarget.gstAmount > 0 ? (
                <>
                  <div className="flex justify-between">
                    <span>CGST</span>
                    <span>{formatINR(printTarget.gstAmount / 2)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>SGST</span>
                    <span>{formatINR(printTarget.gstAmount / 2)}</span>
                  </div>
                </>
              ) : null}
              {printTarget.serviceCharge > 0 ? (
                <div className="flex justify-between">
                  <span>Packaging / Service</span>
                  <span>{formatINR(printTarget.serviceCharge)}</span>
                </div>
              ) : null}
              {Math.abs(printTarget.roundOff) > 0.001 ? (
                <div className="flex justify-between">
                  <span>Round Off</span>
                  <span>{printTarget.roundOff.toFixed(2)}</span>
                </div>
              ) : null}
              <div className="flex justify-between font-bold text-sm border-t border-b border-black py-1 my-1">
                <span>GRAND TOTAL</span>
                <span>{formatINR(printTarget.grandTotal)}</span>
              </div>
              <div className="flex justify-between">
                <span>{printTarget.status === 'NC' ? 'Approved By' : 'Payment Mode'}</span>
                <span>
                  {printTarget.status === 'NC'
                    ? printTarget.ncApprovedBy || printTarget.cashier
                    : printTarget.status === 'OPEN_KOT'
                    ? 'UNPAID (OPEN)'
                    : printTarget.paymentMode}
                </span>
              </div>
              <div className="text-center pt-3 border-t border-dashed border-black mt-2">
                {printTarget.status === 'NC'
                  ? '*** NON-CHARGEABLE COMPLIMENTARY ***'
                  : 'Thank you for dining with us! Visit again.'}
              </div>
            </div>
          ) : (
            <div className="text-center pt-2">*** PREPARE IMMEDIATELY ***</div>
          )}
        </div>
      ) : null}
    </>
  );
}
