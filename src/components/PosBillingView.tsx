import React, { useMemo, useState } from 'react';
import {
  Banknote,
  Calculator,
  CheckCircle2,
  ChefHat,
  CreditCard,
  Download,
  FileText,
  Minus,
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
  ConfirmDialog,
  inputCls,
  labelCls,
  SectionHeader,
  selectCls,
} from './UiPrimitives';

const QUICK_TABLES = ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8', 'T9', 'T10'];
const GST_OPTIONS = [0, 5, 12, 18];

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

  // Sub-view mode: Counter vs Running KOTs & History
  const [subView, setSubView] = useState<'COUNTER' | 'HISTORY'>('COUNTER');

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
  const [discountType, setDiscountType] = useState<'PCT' | 'AMT'>('PCT');
  const [discountValue, setDiscountValue] = useState('0');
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

  // Settle Payment Modal
  const [settleOpen, setSettleOpen] = useState(false);
  const [paymentMode, setPaymentMode] = useState<PosPaymentMode>('CASH');
  const [settlePayDt, setSettlePayDt] = useState(today);
  const [settlePayTime, setSettlePayTime] = useState(() => nowTimeHm());
  const [cashTendered, setCashTendered] = useState('');
  const [splitCash, setSplitCash] = useState('0');
  const [splitUpi, setSplitUpi] = useState('0');
  const [splitCard, setSplitCard] = useState('0');
  const [deductStockOnSettle, setDeductStockOnSettle] = useState(true);
  const [savingBill, setSavingBill] = useState(false);

  // Receipt Preview / Print
  const [receiptPreview, setReceiptPreview] = useState<PrintPayload | null>(null);
  const [printTarget, setPrintTarget] = useState<PrintPayload | null>(null);

  // History filters
  const [histStatus, setHistStatus] = useState<'ALL' | PosBillStatus>('ALL');
  const [histDateMode, setHistDateMode] = useState<'TODAY' | 'ALL'>('TODAY');
  const [histSearch, setHistSearch] = useState('');

  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    title: string;
    message: string;
    destructive?: boolean;
    confirmLabel?: string;
    onConfirm: () => void;
  }>({ open: false, title: '', message: '', onConfirm: () => {} });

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
  const totals = useMemo(() => {
    const subtotal = lines.reduce((s, l) => s + Number(l.qty || 0) * Number(l.rate || 0), 0);
    const rawDiscVal = Math.max(0, Number(discountValue || 0));
    const discountAmount = Math.min(
      subtotal,
      discountType === 'PCT' ? (subtotal * Math.min(100, rawDiscVal)) / 100 : rawDiscVal
    );
    const ratio = subtotal > 0 ? Math.max(0, subtotal - discountAmount) / subtotal : 0;
    const gstAmount = lines.reduce((s, l) => {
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
  }, [lines, discountType, discountValue, serviceCharge, autoRoundOff]);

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
    setDiscountType('PCT');
    setDiscountValue('0');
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
    setDiscountType(b.discountType || 'AMT');
    setDiscountValue(String(b.discountValue ?? b.discountAmount ?? 0));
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
        subtotal: totals.subtotal,
        discountType,
        discountValue: Math.max(0, Number(discountValue || 0)),
        discountAmount: totals.discountAmount,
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
    setDeductStockOnSettle(
      !alreadyStockDeducted && Boolean(linkedRecipeCosting && linkedRecipeCosting.issuable.length > 0)
    );
    setSettleOpen(true);
  };

  const handleConfirmSettleBill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (lines.length === 0) return;

    let cashAmt = 0;
    let upiAmt = 0;
    let cardAmt = 0;
    let tendered = totals.grandTotal;
    let changeDue = 0;

    if (paymentMode === 'CASH') {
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
              note: clampStr(`POS Bill ${billNo} (${orderType})`, 300),
              priceBreakup: clampStr(fifo.breakup, 500),
              issueCost: Number(fifo.cost.toFixed(2)),
              avgRate: Number(fifo.avgRate.toFixed(4)),
            },
          });
        }
        finalStockDeducted = true;
        finalIssueNo = issNo;
      }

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
        subtotal: totals.subtotal,
        discountType,
        discountValue: Math.max(0, Number(discountValue || 0)),
        discountAmount: totals.discountAmount,
        gstAmount: totals.gstAmount,
        serviceCharge: totals.serviceCharge,
        roundOff: totals.roundOff,
        grandTotal: totals.grandTotal,
        paymentMode,
        cashAmount: cashAmt,
        upiAmount: upiAmt,
        cardAmount: cardAmt,
        amountTendered: tendered,
        changeDue,
        status: 'PAID',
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
          discountAmount: totals.discountAmount,
          gstAmount: totals.gstAmount,
          serviceCharge: totals.serviceCharge,
          roundOff: totals.roundOff,
          grandTotal: totals.grandTotal,
          paymentMode,
          cashAmount: cashAmt,
          upiAmount: upiAmt,
          cardAmount: cardAmt,
          amountTendered: tendered,
          changeDue,
          status: 'PAID',
        },
        'BILL'
      );

      setSettleOpen(false);
      setReceiptPreview(preview);
      notify(
        'success',
        `Bill ${billNo} settled via ${paymentMode} (${formatINR(totals.grandTotal)})${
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
    setConfirmState({
      open: true,
      title: `Cancel Bill ${bill.billNo}?`,
      destructive: true,
      confirmLabel: 'Cancel Bill',
      message: `Mark ${bill.billNo} (${formatINR(bill.grandTotal)}) as CANCELLED? Note: Cancelled bills stay in the register for audit and are excluded from sales revenue.`,
      onConfirm: async () => {
        setConfirmState((s) => ({ ...s, open: false }));
        const ok = await requireAdminApproval('Cancel POS Bill', `${bill.billNo} (${formatINR(bill.grandTotal)})`);
        if (!ok) return;
        await saveSubdoc(wsId, 'posBills', bill.id, { status: 'CANCELLED' }, true);
        notify('info', `Marked ${bill.billNo} as CANCELLED.`);
        await onReload();
      },
    });
  };

  // Daily POS analytics
  const posStats = useMemo(() => {
    const paidToday = data.posBills.filter((b) => b.dt === today && b.status === 'PAID');
    const revenueToday = paidToday.reduce((s, b) => s + Number(b.grandTotal || 0), 0);
    const gstToday = paidToday.reduce((s, b) => s + Number(b.gstAmount || 0), 0);
    const cashToday = paidToday.reduce((s, b) => s + Number(b.cashAmount || 0), 0);
    const upiToday = paidToday.reduce((s, b) => s + Number(b.upiAmount || 0), 0);
    const cardToday = paidToday.reduce((s, b) => s + Number(b.cardAmount || 0), 0);
    const dueToday = paidToday
      .filter((b) => b.paymentMode === 'DUE')
      .reduce((s, b) => s + Number(b.grandTotal || 0), 0);
    return {
      paidCount: paidToday.length,
      openKotCount: openKotBills.length,
      revenueToday,
      gstToday,
      cashToday,
      upiToday,
      cardToday,
      dueToday,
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
          (b.customerPhone || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        if (a.dt !== b.dt) return a.dt > b.dt ? -1 : 1;
        return (b.billNo || '').localeCompare(a.billNo || '');
      });
  }, [data.posBills, histDateMode, histStatus, histSearch, today]);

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
        <ConfirmDialog
          open={confirmState.open}
          title={confirmState.title}
          message={confirmState.message}
          destructive={confirmState.destructive}
          confirmLabel={confirmState.confirmLabel || 'Confirm'}
          onConfirm={confirmState.onConfirm}
          onCancel={() => setConfirmState((s) => ({ ...s, open: false }))}
        />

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

              <div className="bg-slate-50 border border-slate-200 rounded-md p-3.5 flex items-center justify-between">
                <span className="text-sm font-medium text-slate-600">Payable Grand Total</span>
                <span className="text-2xl font-bold text-teal-800 num">
                  {formatINR(totals.grandTotal)}
                </span>
              </div>

              <div>
                <label className={labelCls}>Payment Mode</label>
                <div className="grid grid-cols-5 gap-2">
                  {(
                    [
                      { key: 'CASH', label: 'Cash', icon: Banknote },
                      { key: 'UPI', label: 'UPI / QR', icon: QrCode },
                      { key: 'CARD', label: 'Card', icon: CreditCard },
                      { key: 'SPLIT', label: 'Split', icon: Calculator },
                      { key: 'DUE', label: 'Credit/Due', icon: FileText },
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
                            ? 'bg-teal-700 text-white border-teal-700'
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
                  <label className={labelCls}>Payment Date</label>
                  <input
                    type="date"
                    className={inputCls}
                    value={settlePayDt}
                    onChange={(e) => setSettlePayDt(e.target.value)}
                  />
                </div>
                <div>
                  <label className={labelCls}>Payment Time</label>
                  <input
                    type="time"
                    className={`${inputCls} num`}
                    value={settlePayTime}
                    onChange={(e) => setSettlePayTime(e.target.value)}
                  />
                </div>
              </div>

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
                  {savingBill ? 'Settling...' : `Complete Payment (${formatINR(totals.grandTotal)})`}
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
                  Bill Settled · {receiptPreview.billNo}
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
                    <span>Subtotal</span>
                    <span className="num">{formatINR(receiptPreview.subtotal)}</span>
                  </div>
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
                      Paid via {receiptPreview.paymentMode} ({receiptPreview.dt} {receiptPreview.billTime})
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
                  Print Customer Bill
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
          subtitle="Take Dine-In table orders (KOT), Takeaway or Delivery bills, print GST customer receipts, collect Cash/UPI/Card, and auto-sync kitchen stock."
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-md border border-slate-200 p-0.5 bg-white text-xs">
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
                  Running Tables &amp; Bills ({openKotBills.length} open · {data.posBills.length} total)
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
              Today&apos;s Sales ({posStats.paidCount} bills)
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
            <div className="text-[11px] text-slate-400 mt-0.5">Today&apos;s collections</div>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg px-4 py-3">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              GST Collected Today
            </div>
            <div className="mt-1 text-xl font-semibold text-slate-900 num">
              {formatINR(posStats.gstToday)}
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
          <div className="bg-white border border-slate-200 rounded-lg px-4 py-3">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Customer Credit / Due
            </div>
            <div className="mt-1 text-xl font-semibold text-slate-900 num">
              {formatINR(posStats.dueToday)}
            </div>
          </div>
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
                              onClick={() => updateLine(idx, { qty: ln.qty - 1 })}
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
                            onClick={() => setLines((prev) => prev.filter((_, i) => i !== idx))}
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
        ) : (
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
                    placeholder="Bill #, Table, Guest..."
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
                  className={`${selectCls} w-40`}
                  value={histStatus}
                  onChange={(e) => setHistStatus(e.target.value as 'ALL' | PosBillStatus)}
                >
                  <option value="ALL">All Statuses</option>
                  <option value="OPEN_KOT">Open KOTs</option>
                  <option value="PAID">Paid Bills</option>
                  <option value="CANCELLED">Cancelled</option>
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
                    <th className="px-4 py-2.5 font-semibold text-right">GST</th>
                    <th className="px-4 py-2.5 font-semibold text-right">Grand Total</th>
                    <th className="px-4 py-2.5 font-semibold">Payment / Status</th>
                    <th className="px-4 py-2.5 font-semibold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredHistory.map((b) => (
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
                      <td className="px-4 py-2.5 text-slate-600 max-w-xs truncate">
                        {(b.lines || []).length} items:{' '}
                        {(b.lines || [])
                          .slice(0, 2)
                          .map((l) => `${l.itemName} ×${formatQty(l.qty)}`)
                          .join(', ')}
                        {(b.lines || []).length > 2 ? '...' : ''}
                      </td>
                      <td className="px-4 py-2.5 text-right num text-slate-600">
                        {formatINR(b.gstAmount || 0)}
                      </td>
                      <td className="px-4 py-2.5 text-right num font-bold text-slate-900">
                        {formatINR(b.grandTotal || 0)}
                      </td>
                      <td className="px-4 py-2.5">
                        <span
                          className={`font-semibold ${
                            b.status === 'PAID'
                              ? 'text-emerald-700'
                              : b.status === 'OPEN_KOT'
                              ? 'text-amber-700'
                              : 'text-red-600'
                          }`}
                        >
                          {b.status === 'PAID'
                            ? `PAID · ${b.paymentMode}`
                            : b.status === 'OPEN_KOT'
                            ? 'OPEN KOT'
                            : 'CANCELLED'}
                        </span>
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
                <span>Subtotal</span>
                <span>{formatINR(printTarget.subtotal)}</span>
              </div>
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
                <span>Payment Mode</span>
                <span>
                  {printTarget.status === 'OPEN_KOT' ? 'UNPAID (OPEN)' : printTarget.paymentMode}
                </span>
              </div>
              <div className="text-center pt-3 border-t border-dashed border-black mt-2">
                Thank you for dining with us! Visit again.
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
