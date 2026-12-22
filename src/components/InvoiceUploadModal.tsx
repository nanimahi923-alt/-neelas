import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  ArrowRight,
  Camera,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FileUp,
  Loader2,
  RotateCcw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { ItemDoc, PurchaseDoc, SupplierDoc } from '../types/inventory';
import { PACK_TYPES, UOM_OPTIONS } from '../types/inventory';
import { formatINR, formatQty, normKey } from '../utils/fifo';
import {
  applyUnitConversion,
  buildReviewLinesFromParsed,
  computeExTaxRate,
  fileToUploadPayload,
  findBestVendor,
  remapLineToExistingItem,
  revertUnitConversion,
  type ParsedInvoiceResult,
  type ReviewInvoiceLine,
} from '../utils/invoiceMatch';
import {
  downloadSampleInvoiceTemplate,
  parseInvoiceSpreadsheetFile,
} from '../utils/invoiceExcelParser';
import { SearchableItemSelect } from './SearchableItemSelect';
import { btnPrimaryCls, btnSecondaryCls, inputCls, labelCls, selectCls } from './UiPrimitives';

export interface InvoiceBrandUpdate {
  itemId: string;
  itemName: string;
  oldBrand: string;
  newBrand: string;
}

export interface InvoiceApplyPayload {
  vendorName: string;
  createNewVendor: boolean;
  newVendorPhone: string;
  invoiceNo: string;
  invoiceDate: string;
  purchaseType: 'CASH' | 'CREDIT';
  discountAmount: number;
  transportAmount: number;
  roundOff: number;
  replaceExistingLines: boolean;
  lines: Array<{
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
    isNewItem: boolean;
  }>;
  brandUpdates: InvoiceBrandUpdate[];
  createNewItems: Array<{
    name: string;
    brand: string;
    hsnCode: string;
    packSize: string;
    packQty: number;
    packCapacityUom: string;
    uom: string;
    gst: number;
  }>;
}

export function InvoiceUploadModal({
  open,
  items,
  suppliers,
  purchases = [],
  existingCartCount,
  onClose,
  onApply,
}: {
  open: boolean;
  items: ItemDoc[];
  suppliers: SupplierDoc[];
  purchases?: PurchaseDoc[];
  existingCartCount: number;
  onClose: () => void;
  onApply: (payload: InvoiceApplyPayload) => Promise<void>;
}) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const excelInputRef = useRef<HTMLInputElement | null>(null);

  const [step, setStep] = useState<'UPLOAD' | 'REVIEW'>('UPLOAD');
  const [parsing, setParsing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState('');
  const [fileName, setFileName] = useState('');

  const [parsed, setParsed] = useState<ParsedInvoiceResult | null>(null);
  const [selectedVendor, setSelectedVendor] = useState('');
  const [createNewVendor, setCreateNewVendor] = useState(false);
  const [vendorMatchConfidence, setVendorMatchConfidence] = useState<'EXACT' | 'STRONG' | 'NONE'>('NONE');
  const [invoiceNo, setInvoiceNo] = useState('');
  const [invoiceDate, setInvoiceDate] = useState('');
  const [purchaseType, setPurchaseType] = useState<'CASH' | 'CREDIT' | ''>('');
  const [rateIncludesTax, setRateIncludesTax] = useState(false);
  const [discountAmount, setDiscountAmount] = useState('0');
  const [transportAmount, setTransportAmount] = useState('0');
  const [roundOff, setRoundOff] = useState('0');
  const [lines, setLines] = useState<ReviewInvoiceLine[]>([]);
  const [openSplitIds, setOpenSplitIds] = useState<Record<string, boolean>>({});
  const [replaceExistingLines, setReplaceExistingLines] = useState(existingCartCount === 0);

  const resetModal = () => {
    setStep('UPLOAD');
    setParsing(false);
    setApplying(false);
    setError('');
    setFileName('');
    setParsed(null);
    setSelectedVendor('');
    setCreateNewVendor(false);
    setVendorMatchConfidence('NONE');
    setInvoiceNo('');
    setInvoiceDate('');
    setPurchaseType('');
    setRateIncludesTax(false);
    setDiscountAmount('0');
    setTransportAmount('0');
    setRoundOff('0');
    setLines([]);
    setOpenSplitIds({});
    setReplaceExistingLines(existingCartCount === 0);
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (cameraInputRef.current) cameraInputRef.current.value = '';
    if (excelInputRef.current) excelInputRef.current.value = '';
  };

  const handleClose = () => {
    if (parsing || applying) return;
    resetModal();
    onClose();
  };

  const handleFileChosen = async (file: File | null | undefined) => {
    if (!file) return;
    setError('');
    setFileName(file.name);
    setParsing(true);
    try {
      const lowerName = file.name.toLowerCase();
      const isSpreadsheet =
        lowerName.endsWith('.xlsx') ||
        lowerName.endsWith('.xls') ||
        lowerName.endsWith('.csv') ||
        file.type === 'text/csv' ||
        file.type.includes('spreadsheet') ||
        file.type.includes('ms-excel');

      let inv: ParsedInvoiceResult;
      if (isSpreadsheet) {
        // 100% browser-side offline parsing — ZERO API key needed, works on Vercel & AI Studio!
        inv = await parseInvoiceSpreadsheetFile(file);
      } else {
        const payload = await fileToUploadPayload(file);
        const res = await fetch('/api/invoice/parse', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const json = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          error?: string;
          invoice?: ParsedInvoiceResult;
        };
        if (!res.ok || !json.invoice) {
          throw new Error(json.error || 'Could not read invoice. Please upload a clearer photo or PDF.');
        }
        inv = json.invoice;
      }

      setParsed(inv);
      const vMatch = findBestVendor(inv.vendorName, suppliers);
      setVendorMatchConfidence(vMatch.confidence);
      if (vMatch.supplier) {
        setSelectedVendor(vMatch.supplier.name);
        setCreateNewVendor(false);
      } else {
        setSelectedVendor(inv.vendorName.trim());
        setCreateNewVendor(Boolean(inv.vendorName.trim()));
      }
      setInvoiceNo(inv.invoiceNo || '');
      setInvoiceDate(inv.invoiceDate || '');
      // Always ask explicitly when ambiguous; pre-highlight only when clearly marked on invoice
      setPurchaseType(inv.paymentMode === 'CASH' || inv.paymentMode === 'CREDIT' ? inv.paymentMode : '');
      setRateIncludesTax(inv.rateIncludesTax);
      setDiscountAmount(String(inv.discountAmount || 0));
      setTransportAmount(String(inv.transportAmount || 0));
      setRoundOff(String(inv.roundOff || 0));
      setLines(buildReviewLinesFromParsed(inv, items, purchases));
      setReplaceExistingLines(existingCartCount === 0);
      setStep('REVIEW');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to upload invoice.');
    } finally {
      setParsing(false);
    }
  };

  const handleToggleRateMode = (inclusive: boolean) => {
    setRateIncludesTax(inclusive);
    setLines((prev) =>
      prev.map((ln) => {
        const nextOrigRate = computeExTaxRate(ln.origRawRate, ln.gst, inclusive);
        if (ln.isConverted && ln.convertFactor > 0) {
          return {
            ...ln,
            origRate: nextOrigRate,
            rate: Number((nextOrigRate / ln.convertFactor).toFixed(4)),
          };
        }
        return {
          ...ln,
          origRate: nextOrigRate,
          rate: nextOrigRate,
        };
      })
    );
  };

  const updateLine = (id: string, patch: Partial<ReviewInvoiceLine>) => {
    setLines((prev) => prev.map((ln) => (ln.id === id ? { ...ln, ...patch } : ln)));
  };

  const handleMapExistingItem = (id: string, itemName: string) => {
    const it = items.find((x) => normKey(x.name) === normKey(itemName)) || null;
    setLines((prev) =>
      prev.map((ln) => (ln.id === id ? remapLineToExistingItem(ln, it, purchases) : ln))
    );
  };

  const handleApplyConversion = (id: string, factor: number, targetUom: string, targetPackSize?: string) => {
    if (!Number.isFinite(factor) || factor <= 0) return;
    setLines((prev) =>
      prev.map((ln) =>
        ln.id === id ? applyUnitConversion(ln, factor, targetUom, targetPackSize) : ln
      )
    );
  };

  const handleRevertConversion = (id: string) => {
    setLines((prev) =>
      prev.map((ln) => (ln.id === id ? revertUnitConversion(ln) : ln))
    );
  };

  const summary = useMemo(() => {
    const active = lines.filter((l) => l.include);
    const taxable = active.reduce((s, l) => s + Number(l.qty || 0) * Number(l.rate || 0), 0);
    const gstTotal = active.reduce(
      (s, l) => s + (Number(l.qty || 0) * Number(l.rate || 0) * Number(l.gst || 0)) / 100,
      0
    );
    const disc = Math.max(0, Number(discountAmount || 0));
    const transp = Math.max(0, Number(transportAmount || 0));
    const rOff = Number(roundOff || 0);
    const grnTotal = Math.max(0, taxable + gstTotal - disc + transp + rOff);
    const invTotal = parsed?.grandTotal || 0;
    const diff = invTotal > 0 ? grnTotal - invTotal : 0;
    const brandChangeCount = active.filter((l) => l.matchedItemName && l.brandChanged && l.updateMasterBrand).length;
    const newItemCount = active.filter((l) => !l.matchedItemName).length;
    return { activeCount: active.length, taxable, gstTotal, disc, transp, rOff, grnTotal, invTotal, diff, brandChangeCount, newItemCount };
  }, [lines, discountAmount, transportAmount, roundOff, parsed]);

  const canApply =
    !applying &&
    summary.activeCount > 0 &&
    (purchaseType === 'CASH' || purchaseType === 'CREDIT') &&
    lines
      .filter((l) => l.include)
      .every((l) => (l.matchedItemName || l.customItemName.trim()) && l.qty > 0);

  const handleConfirmApply = async () => {
    if (!canApply || !purchaseType) return;
    setError('');
    setApplying(true);
    try {
      const active = lines.filter((l) => l.include);
      const brandUpdates: InvoiceBrandUpdate[] = [];
      const seenItemIds = new Set<string>();
      const newItemsMap = new Map<string, InvoiceApplyPayload['createNewItems'][number]>();

      for (const ln of active) {
        if (ln.matchedItemName) {
          const it = items.find((x) => normKey(x.name) === normKey(ln.matchedItemName));
          if (it && ln.brandChanged && ln.updateMasterBrand && ln.brand.trim() && !seenItemIds.has(it.id)) {
            seenItemIds.add(it.id);
            brandUpdates.push({
              itemId: it.id,
              itemName: it.name,
              oldBrand: it.brand || '',
              newBrand: ln.brand.trim(),
            });
          }
        } else {
          const cleanName = ln.customItemName.trim().toUpperCase();
          const key = normKey(cleanName);
          if (key && !newItemsMap.has(key)) {
            newItemsMap.set(key, {
              name: cleanName,
              brand: ln.brand.trim(),
              hsnCode: ln.hsnCode.trim(),
              packSize: ln.packSize || 'LOOSE',
              packQty: ln.packQty > 0 ? ln.packQty : 1,
              packCapacityUom: ln.packCapacityUom || ln.uom,
              uom: ln.uom || 'NOS',
              gst: ln.gst || 0,
            });
          }
        }
      }

      await onApply({
        vendorName: selectedVendor.trim(),
        createNewVendor: createNewVendor && Boolean(selectedVendor.trim()),
        newVendorPhone: parsed?.vendorPhone || '',
        invoiceNo: invoiceNo.trim(),
        invoiceDate: invoiceDate.trim(),
        purchaseType,
        discountAmount: Math.max(0, Number(discountAmount || 0)),
        transportAmount: Math.max(0, Number(transportAmount || 0)),
        roundOff: Number(roundOff || 0),
        replaceExistingLines,
        lines: active.map((ln) => ({
          item: ln.matchedItemName || ln.customItemName.trim().toUpperCase(),
          brand: ln.brand.trim(),
          hsnCode: ln.hsnCode.trim(),
          category: ln.category.trim(),
          packSize: ln.packSize || 'LOOSE',
          packQty: ln.packQty > 0 ? ln.packQty : 1,
          packCapacityUom: ln.packCapacityUom || ln.uom,
          uom: ln.uom || 'NOS',
          qty: Number(ln.qty || 0),
          rate: Number(ln.rate || 0),
          gst: Number(ln.gst || 0),
          expiryDate: ln.expiryDate.trim(),
          isNewItem: !ln.matchedItemName,
        })),
        brandUpdates,
        createNewItems: Array.from(newItemsMap.values()),
      });

      resetModal();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to apply invoice to GRN.');
    } finally {
      setApplying(false);
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-2 sm:p-4">
      <div className="bg-white border border-slate-200 rounded-lg shadow-xl w-full max-w-6xl max-h-[94vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-slate-200 bg-slate-50">
          <div className="flex items-center gap-2 min-w-0">
            <Sparkles className="w-5 h-5 text-emerald-700 shrink-0" />
            <div className="min-w-0">
              <h3 className="text-sm sm:text-base font-bold text-slate-900 truncate">
                Upload Invoice (Excel / CSV / Photo / PDF) to GRN
              </h3>
              <p className="text-[11px] text-slate-600 truncate">
                Excel/CSV works anywhere with no API key. Auto-matches items, BTL/PKT, BOX/BAG split, brand changes &amp; GST.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            disabled={parsing || applying}
            className="p-1.5 rounded-md text-slate-500 hover:bg-slate-200 hover:text-slate-800 cursor-pointer disabled:opacity-50"
            aria-label="Close invoice upload modal"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-3 sm:p-4 space-y-4">
          {error ? (
            <div className="flex items-start gap-2 p-3 rounded-md bg-red-50 border border-red-200 text-red-800 text-xs sm:text-sm">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          ) : null}

          {step === 'UPLOAD' ? (
            <div className="py-6 sm:py-10 px-4 border-2 border-dashed border-slate-300 rounded-lg bg-slate-50/70 text-center space-y-5">
              {parsing ? (
                <div className="flex flex-col items-center gap-3 py-6">
                  <Loader2 className="w-9 h-9 text-emerald-700 animate-spin" />
                  <div className="text-sm font-semibold text-slate-900">
                    Reading invoice details...
                  </div>
                  <div className="text-xs text-slate-600 max-w-md">
                    Extracting vendor, invoice number, items, pack sizes, brands, GST, and payment type from{' '}
                    <span className="font-medium text-slate-800">{fileName}</span>.
                  </div>
                </div>
              ) : (
                <>
                  <div className="mx-auto w-14 h-14 rounded-full bg-emerald-100 text-emerald-800 flex items-center justify-center">
                    <FileUp className="w-7 h-7" />
                  </div>
                  <div className="space-y-1">
                    <div className="text-base font-bold text-slate-900">
                      Upload Vendor Invoice
                    </div>
                    <p className="text-xs sm:text-sm text-slate-600 max-w-lg mx-auto">
                      Upload an <strong>Excel / CSV</strong> bill (works everywhere with zero API key &amp; offline), or take a photo / choose a PDF bill.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
                    <button
                      type="button"
                      onClick={() => excelInputRef.current?.click()}
                      className="inline-flex items-center gap-2 px-4 py-2.5 rounded-md bg-teal-700 text-white text-sm font-semibold hover:bg-teal-800 cursor-pointer"
                    >
                      <FileSpreadsheet className="w-4 h-4" />
                      Upload Excel / CSV
                    </button>
                    <button
                      type="button"
                      onClick={() => cameraInputRef.current?.click()}
                      className="inline-flex items-center gap-2 px-4 py-2.5 rounded-md bg-emerald-700 text-white text-sm font-semibold hover:bg-emerald-800 cursor-pointer"
                    >
                      <Camera className="w-4 h-4" />
                      Take Photo
                    </button>
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex items-center gap-2 px-4 py-2.5 rounded-md bg-white border border-slate-300 text-slate-800 text-sm font-semibold hover:bg-slate-100 cursor-pointer"
                    >
                      <FileUp className="w-4 h-4" />
                      Choose Photo / PDF
                    </button>
                  </div>
                  <div>
                    <button
                      type="button"
                      onClick={downloadSampleInvoiceTemplate}
                      className="inline-flex items-center gap-1.5 text-xs font-semibold text-teal-800 hover:underline cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Download Sample Excel Invoice Template (.xlsx)
                    </button>
                  </div>
                  <input
                    ref={excelInputRef}
                    type="file"
                    accept=".xlsx,.xls,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
                    className="hidden"
                    onChange={(e) => handleFileChosen(e.target.files?.[0])}
                  />
                  <input
                    ref={cameraInputRef}
                    type="file"
                    accept="image/*"
                    capture="environment"
                    className="hidden"
                    onChange={(e) => handleFileChosen(e.target.files?.[0])}
                  />
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".xlsx,.xls,.csv,image/jpeg,image/png,image/webp,application/pdf,image/*"
                    className="hidden"
                    onChange={(e) => handleFileChosen(e.target.files?.[0])}
                  />
                  <p className="text-[11px] text-slate-500">
                    <strong>Excel / CSV</strong> works offline &amp; on Vercel with no API key needed. Photo / PDF uses server-side reading.
                  </p>
                </>
              )}
            </div>
          ) : (
            <>
              {/* Header Info + Mandatory Cash / Credit Prompt */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 p-3 rounded-lg bg-slate-50 border border-slate-200">
                <div className="lg:col-span-4">
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <label className="text-xs font-semibold text-slate-700">Vendor Name</label>
                    {vendorMatchConfidence !== 'NONE' && !createNewVendor ? (
                      <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800">
                        Matched Existing
                      </span>
                    ) : createNewVendor ? (
                      <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">
                        New Vendor
                      </span>
                    ) : null}
                  </div>
                  {createNewVendor ? (
                    <div className="space-y-1.5">
                      <input
                        type="text"
                        className={inputCls}
                        value={selectedVendor}
                        onChange={(e) => setSelectedVendor(e.target.value)}
                        placeholder="New Vendor Name"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          setCreateNewVendor(false);
                          setSelectedVendor('');
                        }}
                        className="text-[11px] font-semibold text-teal-800 hover:underline cursor-pointer"
                      >
                        Pick from existing vendors instead
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      <select
                        className={selectCls}
                        value={selectedVendor}
                        onChange={(e) => setSelectedVendor(e.target.value)}
                      >
                        <option value="">Select Vendor</option>
                        {suppliers.map((s) => (
                          <option key={s.id} value={s.name}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                      {parsed?.vendorName && !suppliers.some((s) => normKey(s.name) === normKey(parsed.vendorName)) ? (
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedVendor(parsed.vendorName);
                            setCreateNewVendor(true);
                          }}
                          className="text-[11px] font-semibold text-amber-800 hover:underline cursor-pointer"
                        >
                          Use invoice vendor &quot;{parsed.vendorName}&quot; as new
                        </button>
                      ) : null}
                    </div>
                  )}
                </div>

                <div className="lg:col-span-2">
                  <label className={labelCls}>Invoice No</label>
                  <input
                    type="text"
                    className={inputCls}
                    value={invoiceNo}
                    onChange={(e) => setInvoiceNo(e.target.value)}
                    placeholder="INV-001"
                  />
                </div>

                <div className="lg:col-span-2">
                  <label className={labelCls}>Invoice Date</label>
                  <input
                    type="date"
                    className={inputCls}
                    value={invoiceDate}
                    onChange={(e) => setInvoiceDate(e.target.value)}
                  />
                </div>

                <div className="lg:col-span-4">
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <label className="text-xs font-bold text-slate-900">
                      Cash or Credit? <span className="text-red-600">*</span>
                    </label>
                    {parsed?.paymentHint ? (
                      <span className="text-[10px] text-slate-600 truncate max-w-[160px]" title={parsed.paymentHint}>
                        Bill says: {parsed.paymentHint}
                      </span>
                    ) : null}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setPurchaseType('CASH')}
                      className={`px-3 py-2 text-xs font-bold rounded-md border cursor-pointer transition ${
                        purchaseType === 'CASH'
                          ? 'bg-emerald-700 text-white border-emerald-700'
                          : 'bg-white text-slate-700 border-slate-300 hover:bg-emerald-50'
                      }`}
                    >
                      CASH / UPI
                    </button>
                    <button
                      type="button"
                      onClick={() => setPurchaseType('CREDIT')}
                      className={`px-3 py-2 text-xs font-bold rounded-md border cursor-pointer transition ${
                        purchaseType === 'CREDIT'
                          ? 'bg-indigo-700 text-white border-indigo-700'
                          : 'bg-white text-slate-700 border-slate-300 hover:bg-indigo-50'
                      }`}
                    >
                      CREDIT (Ledger)
                    </button>
                  </div>
                  {!purchaseType ? (
                    <div className="mt-1 text-[11px] font-semibold text-amber-800">
                      Please select CASH or CREDIT to continue.
                    </div>
                  ) : null}
                </div>
              </div>

              {/* Tax Mode + Existing Cart Option */}
              <div className="flex flex-wrap items-center justify-between gap-3 px-1">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-semibold text-slate-700">Invoice Rate Type:</span>
                  <button
                    type="button"
                    onClick={() => handleToggleRateMode(false)}
                    className={`px-2.5 py-1 rounded-md border font-semibold cursor-pointer ${
                      !rateIncludesTax
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                    }`}
                  >
                    Excl. GST (Standard)
                  </button>
                  <button
                    type="button"
                    onClick={() => handleToggleRateMode(true)}
                    className={`px-2.5 py-1 rounded-md border font-semibold cursor-pointer ${
                      rateIncludesTax
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                    }`}
                  >
                    Incl. GST (Auto-Split)
                  </button>
                </div>

                {existingCartCount > 0 ? (
                  <div className="flex flex-wrap items-center gap-3 text-xs bg-amber-50 border border-amber-200 rounded-md px-2.5 py-1.5">
                    <span className="font-semibold text-amber-900">
                      {existingCartCount} item(s) already in GRN:
                    </span>
                    <label className="inline-flex items-center gap-1 cursor-pointer text-slate-800">
                      <input
                        type="radio"
                        checked={replaceExistingLines}
                        onChange={() => setReplaceExistingLines(true)}
                      />
                      Replace
                    </label>
                    <label className="inline-flex items-center gap-1 cursor-pointer text-slate-800">
                      <input
                        type="radio"
                        checked={!replaceExistingLines}
                        onChange={() => setReplaceExistingLines(false)}
                      />
                      Append
                    </label>
                  </div>
                ) : null}
              </div>

              {/* Line Items Review */}
              <div className="space-y-3">
                {lines.map((ln, idx) => {
                  const lineTaxable = Number(ln.qty || 0) * Number(ln.rate || 0);
                  const lineTotal = lineTaxable * (1 + Number(ln.gst || 0) / 100);
                  return (
                    <div
                      key={ln.id}
                      className={`rounded-lg border p-3 transition ${
                        ln.include
                          ? ln.brandChanged
                            ? 'border-amber-300 bg-amber-50/20'
                            : 'border-slate-200 bg-white'
                          : 'border-slate-200 bg-slate-50 opacity-60'
                      }`}
                    >
                      {/* Top row: include, raw description, match status, delete */}
                      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 mb-2 border-b border-slate-100">
                        <div className="flex items-center gap-2 min-w-0">
                          <input
                            type="checkbox"
                            className="w-4 h-4 accent-emerald-700 cursor-pointer"
                            checked={ln.include}
                            onChange={(e) => updateLine(ln.id, { include: e.target.checked })}
                          />
                          <span className="text-xs font-bold text-slate-500 num">#{idx + 1}</span>
                          <span className="text-xs font-semibold text-slate-800 truncate">
                            {ln.rawDescription}
                          </span>
                          {ln.matchedItemName ? (
                            <span
                              className={`text-[10px] font-bold px-1.5 py-0.5 rounded shrink-0 ${
                                ln.matchConfidence === 'EXACT'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : ln.matchConfidence === 'STRONG'
                                    ? 'bg-teal-100 text-teal-800'
                                    : 'bg-amber-100 text-amber-800'
                              }`}
                            >
                              {ln.matchConfidence === 'EXACT'
                                ? 'Matched Item'
                                : ln.matchConfidence === 'STRONG'
                                  ? 'Strong Match'
                                  : 'Check Match'}
                            </span>
                          ) : (
                            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-sky-100 text-sky-800 shrink-0">
                              New Item
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-3">
                          <div className="text-xs font-bold text-slate-900 num">
                            {formatINR(lineTotal)}
                          </div>
                          <button
                            type="button"
                            onClick={() => setLines((prev) => prev.filter((x) => x.id !== ln.id))}
                            className="text-slate-400 hover:text-red-600 cursor-pointer p-0.5"
                            title="Remove line"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>

                      {/* Item Match + Brand */}
                      <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-end">
                        <div className="md:col-span-5">
                          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                            Match Existing Item (No duplicate created)
                          </label>
                          <SearchableItemSelect
                            items={items}
                            value={ln.matchedItemName}
                            onSelect={(name) => handleMapExistingItem(ln.id, name)}
                            placeholder="Search existing item master..."
                          />
                          {!ln.matchedItemName ? (
                            <input
                              type="text"
                              className={`${inputCls} mt-1.5 text-xs`}
                              value={ln.customItemName}
                              onChange={(e) => updateLine(ln.id, { customItemName: e.target.value })}
                              placeholder="New item name to create"
                            />
                          ) : null}
                        </div>

                        <div className="md:col-span-4">
                          <div className="flex items-center justify-between gap-1 mb-1">
                            <label className="text-[11px] font-semibold text-slate-600">Brand</label>
                            {ln.brandChanged ? (
                              <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-amber-900 bg-amber-100 px-1.5 py-0.5 rounded">
                                {ln.oldMasterBrand || 'None'}
                                <ArrowRight className="w-2.5 h-2.5" />
                                {ln.invoiceBrand}
                              </span>
                            ) : null}
                          </div>
                          <input
                            type="text"
                            className={inputCls}
                            value={ln.brand}
                            onChange={(e) => {
                              const nextBrand = e.target.value;
                              const changed =
                                Boolean(ln.matchedItemName) &&
                                Boolean(nextBrand.trim()) &&
                                normKey(ln.oldMasterBrand) !== normKey(nextBrand);
                              updateLine(ln.id, {
                                brand: nextBrand,
                                brandChanged: changed,
                                updateMasterBrand: changed ? ln.updateMasterBrand || true : false,
                              });
                            }}
                            placeholder="Brand from invoice"
                          />
                          {ln.brandChanged ? (
                            <label className="mt-1 inline-flex items-center gap-1.5 text-[11px] font-medium text-amber-900 cursor-pointer">
                              <input
                                type="checkbox"
                                className="accent-amber-700"
                                checked={ln.updateMasterBrand}
                                onChange={(e) =>
                                  updateLine(ln.id, { updateMasterBrand: e.target.checked })
                                }
                              />
                              Update Brand in Item Master (old FIFO unchanged)
                            </label>
                          ) : null}
                        </div>

                        <div className="md:col-span-3">
                          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                            HSN Code
                          </label>
                          <input
                            type="text"
                            className={`${inputCls} num`}
                            value={ln.hsnCode}
                            onChange={(e) => updateLine(ln.id, { hsnCode: e.target.value })}
                            placeholder="Optional"
                          />
                        </div>
                      </div>

                      {/* Pack, Qty, Rate, GST */}
                      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2 mt-2.5 items-end">
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                            Pack Type
                          </label>
                          <select
                            className={selectCls}
                            value={ln.packSize}
                            onChange={(e) => updateLine(ln.id, { packSize: e.target.value })}
                          >
                            {PACK_TYPES.map((p) => (
                              <option key={p} value={p}>
                                {p}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                            Pack Size
                          </label>
                          <input
                            type="number"
                            step="any"
                            min="0.001"
                            className={`${inputCls} num`}
                            value={ln.packQty}
                            onChange={(e) =>
                              updateLine(ln.id, { packQty: Math.max(0.001, Number(e.target.value) || 1) })
                            }
                          />
                        </div>

                        <div>
                          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                            Pack Unit
                          </label>
                          <select
                            className={selectCls}
                            value={ln.packCapacityUom}
                            onChange={(e) => updateLine(ln.id, { packCapacityUom: e.target.value })}
                          >
                            {UOM_OPTIONS.map((u) => (
                              <option key={u} value={u}>
                                {u}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                            Qty
                          </label>
                          <input
                            type="number"
                            step="any"
                            min="0.001"
                            className={`${inputCls} num font-semibold`}
                            value={ln.qty}
                            onChange={(e) => {
                              const nextQ = Math.max(0, Number(e.target.value) || 0);
                              updateLine(
                                ln.id,
                                ln.isConverted ? { qty: nextQ } : { qty: nextQ, origQty: nextQ }
                              );
                            }}
                          />
                        </div>

                        <div>
                          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                            Purchase UOM
                          </label>
                          <select
                            className={selectCls}
                            value={ln.uom}
                            onChange={(e) => {
                              const nextU = e.target.value;
                              updateLine(
                                ln.id,
                                ln.isConverted ? { uom: nextU } : { uom: nextU, origUom: nextU }
                              );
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
                          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                            Rate (Ex-GST)
                          </label>
                          <input
                            type="number"
                            step="any"
                            min="0"
                            className={`${inputCls} num`}
                            value={ln.rate}
                            onChange={(e) => {
                              const r = Math.max(0, Number(e.target.value) || 0);
                              updateLine(
                                ln.id,
                                ln.isConverted
                                  ? { rate: r, rawRate: r }
                                  : { rate: r, rawRate: r, origRate: r, origRawRate: r }
                              );
                            }}
                          />
                        </div>

                        <div>
                          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                            GST %
                          </label>
                          <input
                            type="number"
                            step="any"
                            min="0"
                            max="100"
                            className={`${inputCls} num`}
                            value={ln.gst}
                            onChange={(e) => {
                              const g = Math.min(100, Math.max(0, Number(e.target.value) || 0));
                              const nextOrigRate = rateIncludesTax
                                ? computeExTaxRate(ln.origRawRate, g, true)
                                : ln.origRate;
                              updateLine(ln.id, {
                                gst: g,
                                origRate: nextOrigRate,
                                rate:
                                  ln.isConverted && ln.convertFactor > 0
                                    ? Number((nextOrigRate / ln.convertFactor).toFixed(4))
                                    : nextOrigRate,
                              });
                            }}
                          />
                        </div>
                      </div>

                      {/* Box / Bag -> Individual / Base Unit Converter */}
                      {ln.isConverted ? (
                        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-md border border-emerald-200 bg-emerald-50/70 px-2.5 py-2 text-[11px]">
                          <div className="flex flex-wrap items-center gap-1.5 text-emerald-950">
                            <ArrowLeftRight className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                            <span className="font-bold">Converted:</span>
                            <span className="num">
                              {formatQty(ln.origQty)} {ln.origUom}
                            </span>
                            <span>×</span>
                            <input
                              type="number"
                              step="any"
                              min="0.001"
                              className="w-16 px-1.5 py-0.5 bg-white border border-emerald-300 rounded text-xs font-bold num text-slate-900"
                              value={ln.convertFactor}
                              onChange={(e) => {
                                const f = Number(e.target.value);
                                if (Number.isFinite(f) && f > 0) {
                                  handleApplyConversion(ln.id, f, ln.convertTargetUom, ln.convertTargetPackSize);
                                } else {
                                  updateLine(ln.id, { convertFactor: 1 });
                                }
                              }}
                              title="Units or KG per BOX/BAG"
                            />
                            <select
                              className="px-1.5 py-0.5 bg-white border border-emerald-300 rounded text-xs font-bold text-slate-900"
                              value={ln.convertTargetUom}
                              onChange={(e) =>
                                handleApplyConversion(ln.id, ln.convertFactor, e.target.value)
                              }
                            >
                              {UOM_OPTIONS.map((u) => (
                                <option key={u} value={u}>
                                  {u}
                                </option>
                              ))}
                            </select>
                            <ArrowRight className="w-3 h-3 text-emerald-700" />
                            <span className="font-bold num text-emerald-900">
                              {formatQty(ln.qty)} {ln.uom} @ {formatINR(ln.rate)}/{ln.uom}
                            </span>
                            <span className="text-emerald-700">(Total exact)</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleRevertConversion(ln.id)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-emerald-300 bg-white text-[11px] font-semibold text-emerald-900 hover:bg-emerald-100 cursor-pointer"
                          >
                            <RotateCcw className="w-3 h-3" />
                            Undo (Keep {ln.origUom})
                          </button>
                        </div>
                      ) : ln.isBulkOuter || openSplitIds[ln.id] ? (
                        <div className="mt-2.5 space-y-1.5">
                          {ln.conversionHint ? (
                            <div className="flex items-center gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[11px] font-semibold text-amber-900">
                              <AlertTriangle className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                              <span>{ln.conversionHint}</span>
                            </div>
                          ) : null}
                          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-indigo-200 bg-indigo-50/60 px-2.5 py-2 text-[11px]">
                            <div className="flex flex-wrap items-center gap-1.5 text-indigo-950">
                              <ArrowLeftRight className="w-3.5 h-3.5 text-indigo-700 shrink-0" />
                              <span className="font-bold">
                                Split {formatQty(ln.origQty)} {ln.origUom} into individual/base units:
                              </span>
                              <input
                                type="number"
                                step="any"
                                min="0.001"
                                className="w-16 px-1.5 py-0.5 bg-white border border-indigo-300 rounded text-xs font-bold num text-slate-900"
                                value={ln.convertFactor}
                                onChange={(e) =>
                                  updateLine(ln.id, {
                                    convertFactor: Math.max(0.001, Number(e.target.value) || 1),
                                  })
                                }
                                placeholder="e.g. 16"
                                title="How many individual pieces / LTR / KG inside 1 BOX or BAG?"
                              />
                              <select
                                className="px-1.5 py-0.5 bg-white border border-indigo-300 rounded text-xs font-bold text-slate-900"
                                value={ln.convertTargetUom}
                                onChange={(e) =>
                                  updateLine(ln.id, {
                                    convertTargetUom: e.target.value,
                                    convertTargetPackSize:
                                      ['KG', 'G', 'LTR', 'ML'].includes(e.target.value)
                                        ? 'LOOSE'
                                        : e.target.value,
                                  })
                                }
                              >
                                {UOM_OPTIONS.map((u) => (
                                  <option key={u} value={u}>
                                    {u}
                                  </option>
                                ))}
                              </select>
                              {ln.convertFactor > 1 ? (
                                <span className="text-indigo-800 num">
                                  → {formatQty(ln.origQty * ln.convertFactor)} {ln.convertTargetUom} @{' '}
                                  {formatINR(ln.origRate / ln.convertFactor)}/{ln.convertTargetUom}
                                </span>
                              ) : (
                                <span className="text-indigo-700">
                                  (Enter units per {ln.origUom}, e.g. 16 or 50)
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  handleApplyConversion(
                                    ln.id,
                                    ln.convertFactor,
                                    ln.convertTargetUom,
                                    ln.convertTargetPackSize
                                  )
                                }
                                disabled={ln.convertFactor <= 1}
                                className="px-2.5 py-1 rounded bg-indigo-700 text-white text-[11px] font-bold hover:bg-indigo-800 cursor-pointer disabled:opacity-40"
                              >
                                Convert
                              </button>
                              {!ln.isBulkOuter ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setOpenSplitIds((prev) => ({ ...prev, [ln.id]: false }))
                                  }
                                  className="px-1.5 py-1 text-indigo-700 hover:text-indigo-950 cursor-pointer"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              ) : null}
                            </div>
                          </div>
                        </div>
                      ) : null}

                      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                        <div className="flex flex-wrap items-center gap-2">
                          <span>
                            GRN Stock Unit:{' '}
                            <strong className="text-slate-700">
                              {formatQty(ln.qty)} {ln.uom}
                            </strong>
                            {ln.packSize !== 'LOOSE' ? ` (${ln.packQty} ${ln.packCapacityUom} each)` : ''}
                          </span>
                          {ln.lastGrnSummary ? (
                            <span className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-700 font-medium text-[10px] num">
                              {ln.lastGrnSummary}
                            </span>
                          ) : null}
                          {ln.inheritedFromMaster ? (
                            <span className="px-1.5 py-0.5 rounded bg-teal-50 border border-teal-200 text-teal-800 font-semibold text-[10px]">
                              From Item Master: {ln.packSize === 'LOOSE' ? ln.uom : ln.packSize}
                            </span>
                          ) : null}
                          {!ln.isConverted && !ln.isBulkOuter && !openSplitIds[ln.id] ? (
                            <button
                              type="button"
                              onClick={() =>
                                setOpenSplitIds((prev) => ({ ...prev, [ln.id]: true }))
                              }
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-slate-200 bg-slate-50 text-indigo-700 hover:bg-indigo-50 font-semibold text-[10px] cursor-pointer"
                            >
                              <ArrowLeftRight className="w-3 h-3" />
                              Split BOX / BAG
                            </button>
                          ) : null}
                        </div>
                        <span className="num">
                          Taxable: {formatINR(lineTaxable)} + GST ({ln.gst}%):{' '}
                          {formatINR((lineTaxable * ln.gst) / 100)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Extra Charges & GST Reconciliation */}
              <div className="grid grid-cols-1 md:grid-cols-12 gap-3 p-3 rounded-lg bg-slate-50 border border-slate-200">
                <div className="md:col-span-5 grid grid-cols-3 gap-2">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">Discount</label>
                    <input
                      type="number"
                      step="any"
                      min="0"
                      className={`${inputCls} num`}
                      value={discountAmount}
                      onChange={(e) => setDiscountAmount(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">Transport</label>
                    <input
                      type="number"
                      step="any"
                      min="0"
                      className={`${inputCls} num`}
                      value={transportAmount}
                      onChange={(e) => setTransportAmount(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">Round Off</label>
                    <input
                      type="number"
                      step="any"
                      className={`${inputCls} num`}
                      value={roundOff}
                      onChange={(e) => setRoundOff(e.target.value)}
                    />
                  </div>
                </div>

                <div className="md:col-span-7 flex flex-wrap items-center justify-between gap-3 bg-white border border-slate-200 rounded-md px-3 py-2">
                  <div className="text-xs space-y-0.5">
                    <div className="text-slate-600">
                      Taxable: <strong className="num text-slate-900">{formatINR(summary.taxable)}</strong>
                      {' · '}GST: <strong className="num text-slate-900">{formatINR(summary.gstTotal)}</strong>
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {summary.activeCount} line(s)
                      {summary.brandChangeCount > 0 ? ` · ${summary.brandChangeCount} brand update(s)` : ''}
                      {summary.newItemCount > 0 ? ` · ${summary.newItemCount} new item(s)` : ''}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-sm font-bold text-slate-900 num">
                      GRN Total: {formatINR(summary.grnTotal)}
                    </div>
                    {summary.invTotal > 0 ? (
                      <div
                        className={`text-[11px] font-semibold num inline-flex items-center gap-1 ${
                          Math.abs(summary.diff) <= 1 ? 'text-emerald-700' : 'text-amber-700'
                        }`}
                      >
                        {Math.abs(summary.diff) <= 1 ? (
                          <CheckCircle2 className="w-3.5 h-3.5" />
                        ) : (
                          <AlertTriangle className="w-3.5 h-3.5" />
                        )}
                        Invoice Total: {formatINR(summary.invTotal)}
                        {Math.abs(summary.diff) > 1
                          ? ` (Diff ${summary.diff > 0 ? '+' : ''}${summary.diff.toFixed(2)})`
                          : ' (Matched)'}
                      </div>
                    ) : null}
                  </div>
                </div>
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-t border-slate-200 bg-slate-50">
          <div>
            {step === 'REVIEW' ? (
              <button
                type="button"
                onClick={() => {
                  setError('');
                  setStep('UPLOAD');
                  if (fileInputRef.current) fileInputRef.current.value = '';
                  if (cameraInputRef.current) cameraInputRef.current.value = '';
                }}
                disabled={applying}
                className={btnSecondaryCls}
              >
                Upload Another
              </button>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleClose}
              disabled={parsing || applying}
              className={btnSecondaryCls}
            >
              Cancel
            </button>
            {step === 'REVIEW' ? (
              <button
                type="button"
                onClick={handleConfirmApply}
                disabled={!canApply}
                className={`${btnPrimaryCls} inline-flex items-center gap-1.5`}
              >
                {applying ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                {applying ? 'Applying...' : 'Apply to GRN'}
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
