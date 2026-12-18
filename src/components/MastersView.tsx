import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Edit3,
  Layers,
  Plus,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  ItemDoc,
  ItemVendorDoc,
  RecipeDoc,
  RecipeLine,
  SupplierDoc,
  TabKey,
  VendorContractDoc,
  WorkspaceData,
} from '../types/inventory';
import { PACK_TYPES, UOM_OPTIONS } from '../types/inventory';
import { batchWriteSubdocs, clampStr, removeSubdoc, saveSubdoc } from '../services/firestoreService';
import {
  buildAllItemBrandsMap,
  collectItemBrands,
  computeAllVendorOutstandings,
  formatINR,
  formatQty,
  generateId,
  nextLegacyId,
  normKey,
  parseBrandTokens,
  sanitizeDocId,
  todayStr,
  vendorInvoiceGroups,
  vendorOutstanding,
} from '../utils/fifo';
import {
  classifyItemNature,
  detectDuplicateCategories,
  detectMisclassifiedItems,
  findEquivalentCategory,
  isExpenseCategoryName,
  itemNatureLabel,
  resolveStandardCategoryTarget,
  STANDARD_HOTEL_TAXONOMY,
  STANDARD_PRIMARY_CATEGORIES,
  STANDARD_SUBCAT_LOOKUP,
  suggestItemAudit,
  type DuplicateCategoryGroup,
  type ItemAuditSuggestion,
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
import {
  buildPresetRecipePlan,
  STANDARD_RECIPE_PRESETS,
  type StandardRecipePreset,
} from '../utils/starterCatalog';

interface MastersProps {
  activeTab: TabKey;
  data: WorkspaceData;
  requireAdminApproval: (action: string, detail?: string) => Promise<boolean>;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
  onReload: () => Promise<void>;
}

const CATEGORY_ALIASES: Record<string, string> = {
  VEGETABLE: 'VEGETABLES',
  'HERBS & FLOWERS': 'VEGETABLES',
  'HERBS AND FLOWERS': 'VEGETABLES',
  'LEMON, GINGER & PEELED GARLIC': 'VEGETABLES',
  FRUITS: 'FRUITS',
  FRUIT: 'FRUITS',
  'FRESH FRUITS': 'FRUITS',
  'SEA FOODS': 'SEA FOOD',
  SEAFOOD: 'SEA FOOD',
  SEAFOODS: 'SEA FOOD',
  FISH: 'SEA FOOD',
  PRAWNS: 'SEA FOOD',
  LOBSTER: 'SEA FOOD',
  'CHEESE & FROZEN ITEMS': 'CHEESE & FROZEN ITEMS',
  'CHEESE AND FROZEN ITEMS': 'CHEESE & FROZEN ITEMS',
  'CHEESE & FROZEN': 'CHEESE & FROZEN ITEMS',
  'FROZEN & CHEESE': 'CHEESE & FROZEN ITEMS',
  'FROZEN ITEMS': 'CHEESE & FROZEN ITEMS',
  CHEESE: 'CHEESE & FROZEN ITEMS',
  POULTRY: 'POULTRY',
  'POULTRY & EGGS': 'POULTRY',
  CHICKEN: 'POULTRY',
  'CHICKEN PRODUCTS': 'POULTRY',
  EGGS: 'POULTRY',
  EGG: 'POULTRY',
  'MUTTON & MEAT': 'MEAT',
  MUTTON: 'MEAT',
  LAMB: 'MEAT',
  PORK: 'MEAT',
  BEVERAGE: 'BEVERAGES',
  JUICE: 'BEVERAGES',
  JUICES: 'BEVERAGES',
  'JUICE S': 'BEVERAGES',
  SYRUP: 'BEVERAGES',
  SYRUPS: 'BEVERAGES',
  SYPUS: 'BEVERAGES',
  'JUICES & SYRUPS': 'BEVERAGES',
  'JUICES AND SYRUPS': 'BEVERAGES',
  'SOFT DRINK': 'BEVERAGES',
  'SOFT DRINKS': 'BEVERAGES',
  'COLD DRINK': 'BEVERAGES',
  'COLD DRINKS': 'BEVERAGES',
  GROCERIES: 'GROCERY',
  'OTHER GROCERY': 'GROCERY',
  'OTHER GROCERIES': 'GROCERY',
  DAL: 'GROCERY',
  DALL: 'GROCERY',
  DAIRYPRODUCTS: 'GROCERY',
  DAIRY: 'GROCERY',
  'DAIRY PRODUCTS': 'GROCERY',
  BAKERY: 'GROCERY',
  'BAKERY & BREAD': 'GROCERY',
  'NON-PERISHABLE': 'GROCERY',
  'DRY FRUITS AND NUTS': 'GROCERY',
  'DRY FRUITS & NUTS': 'GROCERY',
  'DAIRY FRUITS AND NUTS': 'GROCERY',
  'DAIRY FRUITS& NUTS': 'GROCERY',
  'DRY FRUITS& NUTS': 'GROCERY',
  'RICE, DAL & GRAINS': 'GROCERY',
  'SAUCES AND CONDIMENTS': 'GROCERY',
  'SAUCES, CONDIMENTS & VINEGAR': 'GROCERY',
  'SUGAR, SALT & DRY BEVERAGES': 'GROCERY',
  'CANNED FOODS': 'GROCERY',
  'CANNED FOOD TINS': 'GROCERY',
  'TINNED & CANNED GOODS': 'GROCERY',
  OILS: 'GROCERY',
  'EDIBLE OILS': 'GROCERY',
  'COOKING OILS & GHEE': 'GROCERY',
  SPICES: 'GROCERY',
  'SPICES & MASALAS': 'GROCERY',
  'SPICES AND MASALAS': 'GROCERY',
  'HK MATERIALS': 'HK MATERIAL',
  HOUSEKEEPING: 'HK MATERIAL',
  'PACKING MATERIAL': 'PACKAGING MATERIAL',
  'PACKING MATERIALS': 'PACKAGING MATERIAL',
  'PACKAGING MATERIALS': 'PACKAGING MATERIAL',
  'PACKAING MATERIAL': 'PACKAGING MATERIAL',
  'STATIONERY & MISC': 'STATIONERY',
  STATIONARY: 'STATIONERY',
  'GAS / FUEL': 'GAS',
  LPG: 'GAS',
  'CHAR COAL': 'CHARCOAL',
  TRANSPORT: 'TRANSPORT CHARGES',
  FREIGHT: 'TRANSPORT CHARGES',
  DELIVERY: 'DELIVERY CHARGES',
  DJ: 'DJ & EVENTS',
  'OTHER EXPENSE': 'OTHER EXPENSES',
};

export function MastersView({
  activeTab,
  data,
  requireAdminApproval,
  notify,
  onReload,
}: MastersProps) {
  const wsId = data.workspace.workspaceId;
  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    title: string;
    message: string;
    onConfirm: () => void;
  }>({ open: false, title: '', message: '', onConfirm: () => {} });

  // ==================== DEPARTMENTS / STORES ====================
  const [deptName, setDeptName] = useState('');
  const [editingDeptId, setEditingDeptId] = useState<string | null>(null);
  const [savingDept, setSavingDept] = useState(false);

  // ==================== CATEGORIES ====================
  const [catName, setCatName] = useState('');
  const [catParent, setCatParent] = useState('');
  const [catNature, setCatNature] = useState<'' | ItemNature>('');
  const [editingCatId, setEditingCatId] = useState<string | null>(null);
  const [savingCat, setSavingCat] = useState(false);
  const [seedingTax, setSeedingTax] = useState(false);
  const [mergeModalOpen, setMergeModalOpen] = useState(false);
  const [mergeChecked, setMergeChecked] = useState<Record<string, boolean>>({});
  const [mergeTargets, setMergeTargets] = useState<Record<string, string>>({});
  const [mergingCats, setMergingCats] = useState(false);
  const [manualFromCat, setManualFromCat] = useState('');
  const [manualToCat, setManualToCat] = useState('');

  // ==================== VENDORS ====================
  const [vendorSearch, setVendorSearch] = useState('');
  const [editingVendorId, setEditingVendorId] = useState<string | null>(null);
  const [vName, setVName] = useState('');
  const [vPhone, setVPhone] = useState('');
  const [vEmail, setVEmail] = useState('');
  const [vOpenBal, setVOpenBal] = useState('0');
  const [vOpenDate, setVOpenDate] = useState(todayStr());
  const [vCats, setVCats] = useState<string[]>([]);
  const [selectedLedgerVendor, setSelectedLedgerVendor] = useState<string>('');
  const [savingVendor, setSavingVendor] = useState(false);

  // ==================== ITEMS & VARIATIONS ====================
  const [itemSearch, setItemSearch] = useState('');
  const [itemCatFilter, setItemCatFilter] = useState('ALL');
  const [itemNatureFilter, setItemNatureFilter] = useState<'ALL' | ItemNature>('ALL');
  const [selectedItemIds, setSelectedItemIds] = useState<Record<string, boolean>>({});
  const [bulkCategory, setBulkCategory] = useState('');
  const [bulkSubCategory, setBulkSubCategory] = useState('');
  const [bulkNature, setBulkNature] = useState<'' | ItemNature>('');
  const [bulkUpdating, setBulkUpdating] = useState(false);
  const [auditModalOpen, setAuditModalOpen] = useState(false);
  const [auditChecked, setAuditChecked] = useState<Record<string, boolean>>({});
  const [auditEdits, setAuditEdits] = useState<
    Record<string, { category: string; subCategory: string; nature: ItemNature }>
  >({});
  const [fixingAudit, setFixingAudit] = useState(false);
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [iName, setIName] = useState('');
  const [iCategory, setICategory] = useState('');
  const [iSubCategory, setISubCategory] = useState('');
  const [iDept, setIDept] = useState('');
  const [iBrand, setIBrand] = useState('');
  const [iBrands, setIBrands] = useState<string[]>([]);
  const [iBrandInput, setIBrandInput] = useState('');
  const [iHsnCode, setIHsnCode] = useState('');
  const [iPackSize, setIPackSize] = useState('LOOSE');
  const [iPackQty, setIPackQty] = useState('1');
  const [iPackCapUom, setIPackCapUom] = useState('KG');
  const [iUom, setIUom] = useState('KG');
  const [iGst, setIGst] = useState('0');
  const [iMinStock, setIMinStock] = useState('0');
  const [iMinStockUnit, setIMinStockUnit] = useState('KG');
  const [iNature, setINature] = useState<'' | ItemNature>('');
  const [iAssignVendors, setIAssignVendors] = useState<string[]>([]);
  const [savingItem, setSavingItem] = useState(false);

  const [ivItem, setIvItem] = useState('');
  const [ivVendor, setIvVendor] = useState('');
  const [ivBrand, setIvBrand] = useState('');
  const [ivVariation, setIvVariation] = useState('');
  const [ivCode, setIvCode] = useState('');
  const [savingIv, setSavingIv] = useState(false);

  // ==================== VENDOR CONTRACTS ====================
  const [editingContractId, setEditingContractId] = useState<string | null>(null);
  const [cVendor, setCVendor] = useState('');
  const [cItem, setCItem] = useState('');
  const [cRate, setCRate] = useState('');
  const [cFrom, setCFrom] = useState(todayStr());
  const [cTo, setCTo] = useState('');
  const [cActive, setCActive] = useState(true);
  const [cNotes, setCNotes] = useState('');
  const [savingContract, setSavingContract] = useState(false);

  // ==================== RECIPES ====================
  const [editingRecipeId, setEditingRecipeId] = useState<string | null>(null);
  const [rName, setRName] = useState('');
  const [rType, setRType] = useState<'MENU' | 'SUB'>('MENU');
  const [rDept, setRDept] = useState('');
  const [rPrice, setRPrice] = useState('0');
  const [rYieldQty, setRYieldQty] = useState('1');
  const [rYieldUom, setRYieldUom] = useState('KG');
  const [rLines, setRLines] = useState<RecipeLine[]>([]);
  const [rlLineType, setRlLineType] = useState<'ITEM' | 'SUB_RECIPE'>('ITEM');
  const [rlItem, setRlItem] = useState('');
  const [rlQty, setRlQty] = useState('');
  const [rlUom, setRlUom] = useState('G');
  const [savingRecipe, setSavingRecipe] = useState(false);
  const [presetPrice, setPresetPrice] = useState('320');
  const [presetDept, setPresetDept] = useState('');
  const [presetCreateItems, setPresetCreateItems] = useState(true);
  const [savingPresetKey, setSavingPresetKey] = useState<string | null>(null);

  const apolloPreset = STANDARD_RECIPE_PRESETS[0];
  const apolloPresetPlan = useMemo(() => {
    if (activeTab !== 'masters_recipes') return null;
    return buildPresetRecipePlan(apolloPreset, data.items, data.recipes);
  }, [activeTab, apolloPreset, data.items, data.recipes]);

  const sortedDepts = useMemo(
    () => [...data.departments].sort((a, b) => a.name.localeCompare(b.name)),
    [data.departments]
  );

  const sortedCats = useMemo(
    () =>
      [...data.categories]
        .filter((c) => normKey(c.name) !== 'UNCATEGORIZED')
        .sort((a, b) => a.name.localeCompare(b.name)),
    [data.categories]
  );

  const sortedVendors = useMemo(
    () => [...data.suppliers].sort((a, b) => a.name.localeCompare(b.name)),
    [data.suppliers]
  );

  const filteredVendors = useMemo(() => {
    const q = vendorSearch.trim().toLowerCase();
    return sortedVendors.filter(
      (v) =>
        !q ||
        v.name.toLowerCase().includes(q) ||
        (v.phone || '').toLowerCase().includes(q) ||
        (v.categories || []).some((c) => c.toLowerCase().includes(q))
    );
  }, [sortedVendors, vendorSearch]);

  const sortedItems = useMemo(
    () => [...data.items].sort((a, b) => a.name.localeCompare(b.name)),
    [data.items]
  );

  const itemBrandsMap = useMemo(
    () => buildAllItemBrandsMap(data),
    [data.items, data.openingStock, data.purchases, data.itemVendors]
  );

  const filteredItems = useMemo(() => {
    const preFiltered = sortedItems.filter((it) => {
      if (
        itemCatFilter !== 'ALL' &&
        normKey(it.category) !== normKey(itemCatFilter) &&
        normKey(it.subCategory || '') !== normKey(itemCatFilter)
      ) {
        return false;
      }
      if (
        itemNatureFilter !== 'ALL' &&
        classifyItemNature(it, undefined, data.categories) !== itemNatureFilter
      ) {
        return false;
      }
      return true;
    });
    return rankItemMatches(preFiltered, itemSearch, (it) => [
      it.hsnCode,
      it.brand,
      ...(itemBrandsMap.get(normKey(it.name)) || []),
      it.category,
      it.subCategory,
    ]);
  }, [sortedItems, itemSearch, itemCatFilter, itemNatureFilter, data.categories, itemBrandsMap]);

  const [visibleItemLimit, setVisibleItemLimit] = useState(120);
  const [visibleVendorLimit, setVisibleVendorLimit] = useState(120);
  useEffect(() => {
    setVisibleItemLimit(120);
  }, [itemSearch, itemCatFilter, itemNatureFilter]);

  const visibleItems = useMemo(
    () => filteredItems.slice(0, visibleItemLimit),
    [filteredItems, visibleItemLimit]
  );

  const misclassifiedItems: ItemAuditSuggestion[] = useMemo(
    () =>
      activeTab === 'masters_items'
        ? detectMisclassifiedItems(sortedItems, data.categories)
        : [],
    [activeTab, sortedItems, data.categories]
  );

  const duplicateCategoryGroups: DuplicateCategoryGroup[] = useMemo(
    () =>
      activeTab === 'masters_categories' || activeTab === 'masters_items'
        ? detectDuplicateCategories(sortedCats, data.items)
        : [],
    [activeTab, sortedCats, data.items]
  );

  const vendorOutstandingMap = useMemo(
    () =>
      activeTab === 'masters_vendors'
        ? computeAllVendorOutstandings(data)
        : new Map<string, number>(),
    [activeTab, data.suppliers, data.purchases, data.purchaseCharges, data.vendorTransactions]
  );

  const allCategoryNamesForMerge = useMemo(() => {
    const set = new Map<string, string>();
    for (const c of sortedCats) set.set(normKey(c.name), c.name);
    for (const it of data.items) {
      const clean = (it.category || '').trim();
      if (clean && normKey(clean) !== 'UNCATEGORIZED' && !set.has(normKey(clean))) {
        set.set(normKey(clean), clean);
      }
    }
    return Array.from(set.values()).sort((a, b) => a.localeCompare(b));
  }, [sortedCats, data.items]);

  const selectedItemCount = useMemo(
    () => filteredItems.filter((it) => selectedItemIds[it.id]).length,
    [filteredItems, selectedItemIds]
  );

  const primaryCategoryNames = useMemo(() => {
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

  const subCategoryOptionsFor = (mainCatName: string) => {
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

  const subCategorySuggestions = useMemo(
    () => subCategoryOptionsFor(iCategory),
    [sortedCats, iCategory]
  );

  const bulkSubCategorySuggestions = useMemo(
    () => subCategoryOptionsFor(bulkCategory),
    [sortedCats, bulkCategory]
  );

  const allSubCategoryNames = useMemo(() => subCategoryOptionsFor(''), [sortedCats]);

  // ==================== HANDLERS: DEPARTMENTS ====================
  const handleSaveDepartment = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = clampStr(deptName.toUpperCase(), 120);
    if (!clean) {
      notify('error', 'Enter a department or store name.');
      return;
    }
    const dup = data.departments.find(
      (d) => normKey(d.name) === normKey(clean) && d.id !== editingDeptId
    );
    if (dup) {
      notify('error', `"${clean}" already exists.`);
      return;
    }
    if (editingDeptId) {
      const ok = await requireAdminApproval('Rename Department/Store', clean);
      if (!ok) return;
    }
    setSavingDept(true);
    try {
      const docId = editingDeptId || sanitizeDocId(`dept_${normKey(clean)}`);
      const payload: Record<string, unknown> = { name: clean };
      if (!editingDeptId) payload.legacyId = nextLegacyId(data.departments);
      await saveSubdoc(wsId, 'departments', docId, payload, Boolean(editingDeptId));
      notify('success', editingDeptId ? `Updated "${clean}".` : `Created "${clean}".`);
      setDeptName('');
      setEditingDeptId(null);
      await onReload();
    } finally {
      setSavingDept(false);
    }
  };

  // ==================== HANDLERS: CATEGORIES ====================
  const resetCatForm = () => {
    setCatName('');
    setCatParent('');
    setCatNature('');
    setEditingCatId(null);
  };

  const handleSaveCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = clampStr(catName.toUpperCase(), 120);
    const cleanParent = clampStr(catParent.toUpperCase(), 120);
    if (!clean || clean === 'UNCATEGORIZED') {
      notify('error', 'Enter a valid category or sub-category name.');
      return;
    }
    if (cleanParent && normKey(cleanParent) === normKey(clean)) {
      notify('error', 'Parent Category cannot be the same as Category Name.');
      return;
    }
    const dup = data.categories.find(
      (c) => normKey(c.name) === normKey(clean) && c.id !== editingCatId
    );
    if (dup) {
      notify('error', `Category "${clean}" already exists.`);
      return;
    }
    if (editingCatId) {
      const ok = await requireAdminApproval('Update Category', clean);
      if (!ok) return;
    }
    setSavingCat(true);
    try {
      const docId = editingCatId || sanitizeDocId(`cat_${normKey(clean)}`);
      const resolvedNature =
        catNature ||
        classifyItemNature(
          { category: cleanParent || clean, subCategory: cleanParent ? clean : '' },
          cleanParent || clean,
          data.categories
        );
      const payload: Record<string, unknown> = {
        name: clean,
        parentCategory: cleanParent,
        itemNature: resolvedNature,
      };
      if (!editingCatId) payload.legacyId = nextLegacyId(data.categories);
      await saveSubdoc(wsId, 'categories', docId, payload, Boolean(editingCatId));
      notify(
        'success',
        editingCatId
          ? `Updated category "${clean}".`
          : cleanParent
          ? `Created sub-category "${clean}" under ${cleanParent}.`
          : `Created primary category "${clean}".`
      );
      resetCatForm();
      await onReload();
    } finally {
      setSavingCat(false);
    }
  };

  const handleSeedStandardTaxonomy = async () => {
    setSeedingTax(true);
    try {
      let nextLeg = nextLegacyId(data.categories);
      const existingByKey = new Map(data.categories.map((c) => [normKey(c.name), c]));
      const ops: { sub: 'categories'; docId: string; data: Record<string, unknown> }[] = [];
      const queuedIds = new Set<string>();

      const queueCatUpdate = (
        docId: string,
        legacyId: number | undefined,
        name: string,
        parentCategory: string,
        itemNature: ItemNature
      ) => {
        if (queuedIds.has(docId)) return;
        queuedIds.add(docId);
        ops.push({
          sub: 'categories',
          docId,
          data: {
            legacyId,
            name,
            parentCategory,
            itemNature,
          },
        });
      };

      // Repair existing category docs to align with PERISHABLE / PROVISION / EXPENSES
      for (const c of data.categories) {
        const key = normKey(c.name);
        const std = STANDARD_SUBCAT_LOOKUP.get(key);
        if (std) {
          if (normKey(c.parentCategory || '') !== normKey(std.primaryName) || c.itemNature !== std.nature) {
            queueCatUpdate(c.id, c.legacyId, c.name, std.primaryName, std.nature);
          }
          continue;
        }
        const resolved = resolveStandardCategoryTarget(c.name);
        if (resolved) {
          if (
            normKey(c.parentCategory || '') !== normKey(resolved.parentCategory) ||
            c.itemNature !== resolved.nature
          ) {
            queueCatUpdate(c.id, c.legacyId, c.name, resolved.parentCategory, resolved.nature);
          }
        }
      }

      for (const grp of STANDARD_HOTEL_TAXONOMY) {
        const pKey = normKey(grp.primaryName);
        const existingPrimary = existingByKey.get(pKey);
        if (!existingPrimary) {
          const docId = sanitizeDocId(`cat_${pKey}`);
          if (!queuedIds.has(docId)) {
            queuedIds.add(docId);
            ops.push({
              sub: 'categories',
              docId,
              data: {
                legacyId: nextLeg++,
                name: grp.primaryName,
                parentCategory: '',
                itemNature: grp.nature,
              },
            });
          }
        } else if (existingPrimary.itemNature !== grp.nature) {
          queueCatUpdate(
            existingPrimary.id,
            existingPrimary.legacyId,
            existingPrimary.name,
            existingPrimary.parentCategory || '',
            grp.nature
          );
        }

        for (const sub of grp.subCategories) {
          const sKey = normKey(sub.name);
          const subNature = sub.nature || grp.nature;
          const existingSub =
            existingByKey.get(sKey) || findEquivalentCategory(sub.name, data.categories);
          if (!existingSub) {
            const docId = sanitizeDocId(`cat_${sKey}`);
            if (!queuedIds.has(docId)) {
              queuedIds.add(docId);
              ops.push({
                sub: 'categories',
                docId,
                data: {
                  legacyId: nextLeg++,
                  name: sub.name,
                  parentCategory: grp.primaryName,
                  itemNature: subNature,
                },
              });
            }
          } else if (
            normKey(existingSub.parentCategory || '') !== normKey(grp.primaryName) ||
            existingSub.itemNature !== subNature
          ) {
            queueCatUpdate(
              existingSub.id,
              existingSub.legacyId,
              existingSub.name,
              grp.primaryName,
              subNature
            );
          }
        }
      }

      if (!ops.length) {
        notify('info', 'All standard Perishable, Provision & Expenses categories are already loaded.');
        return;
      }

      await batchWriteSubdocs(wsId, ops);
      notify('success', `Loaded/updated ${ops.length} category entries across Perishable, Provision & Expenses.`);
      await onReload();
    } finally {
      setSeedingTax(false);
    }
  };

  const handleStandardizeAllCategoriesAndItems = async () => {
    setSeedingTax(true);
    try {
      let nextLeg = nextLegacyId(data.categories);
      const existingByKey = new Map(data.categories.map((c) => [normKey(c.name), c]));
      const ops: {
        sub: 'categories' | 'items' | 'purchases' | 'openingStock' | 'suppliers' | 'stockRequisitions';
        docId: string;
        data: Record<string, unknown>;
      }[] = [];
      const standardNamesSet = new Set<string>();

      for (const grp of STANDARD_HOTEL_TAXONOMY) {
        const pKey = normKey(grp.primaryName);
        standardNamesSet.add(pKey);
        const existingPrimary = existingByKey.get(pKey);
        if (!existingPrimary) {
          ops.push({
            sub: 'categories',
            docId: sanitizeDocId(`cat_${pKey}`),
            data: {
              legacyId: nextLeg++,
              name: grp.primaryName,
              parentCategory: '',
              itemNature: grp.nature,
            },
          });
        } else if (existingPrimary.itemNature !== grp.nature || existingPrimary.parentCategory) {
          ops.push({
            sub: 'categories',
            docId: existingPrimary.id,
            data: {
              name: grp.primaryName,
              parentCategory: '',
              itemNature: grp.nature,
            },
          });
        }

        for (const sub of grp.subCategories) {
          const sKey = normKey(sub.name);
          const subNature = sub.nature || grp.nature;
          standardNamesSet.add(sKey);
          const existingSub = existingByKey.get(sKey);
          if (!existingSub) {
            ops.push({
              sub: 'categories',
              docId: sanitizeDocId(`cat_${sKey}`),
              data: {
                legacyId: nextLeg++,
                name: sub.name,
                parentCategory: grp.primaryName,
                itemNature: subNature,
              },
            });
          } else if (
            normKey(existingSub.parentCategory || '') !== pKey ||
            existingSub.itemNature !== subNature
          ) {
            ops.push({
              sub: 'categories',
              docId: existingSub.id,
              data: {
                name: sub.name,
                parentCategory: grp.primaryName,
                itemNature: subNature,
              },
            });
          }
        }
      }

      const mapToHierarchy = (
        raw?: string,
        itemName?: string
      ): { category: string; subCategory?: string; nature?: ItemNature } | null => {
        const clean = (raw || '').trim();
        if (!clean || normKey(clean) === 'UNCATEGORIZED') return null;
        const ck = normKey(clean);
        if (STANDARD_PRIMARY_CATEGORIES.has(ck)) {
          const grp = STANDARD_HOTEL_TAXONOMY.find((g) => g.primaryName === ck);
          return { category: ck, nature: grp?.nature };
        }
        const res = resolveStandardCategoryTarget(clean, itemName);
        if (res) {
          return { category: res.category, subCategory: res.subCategory, nature: res.nature };
        }
        const std = STANDARD_SUBCAT_LOOKUP.get(ck);
        if (std) {
          return { category: std.primaryName, subCategory: std.name, nature: std.nature };
        }
        const alias = CATEGORY_ALIASES[ck];
        if (alias) {
          const aliasStd = STANDARD_SUBCAT_LOOKUP.get(normKey(alias));
          if (aliasStd) {
            return {
              category: aliasStd.primaryName,
              subCategory: aliasStd.name,
              nature: aliasStd.nature,
            };
          }
        }
        return null;
      };

      let movedItems = 0;
      for (const it of data.items) {
        const audit = suggestItemAudit(it, data.categories);
        const mappedFromCat = mapToHierarchy(it.category, it.name);
        const mappedFromSub = it.subCategory ? mapToHierarchy(it.subCategory, it.name) : null;
        const nextCat =
          audit?.suggestedCategory ||
          mappedFromCat?.category ||
          mappedFromSub?.category ||
          it.category;
        const rawSub =
          audit?.suggestedSubCategory ||
          mappedFromCat?.subCategory ||
          mappedFromSub?.subCategory ||
          (STANDARD_PRIMARY_CATEGORIES.has(normKey(it.subCategory || '')) ? '' : it.subCategory || '');
        const nextSub = STANDARD_PRIMARY_CATEGORIES.has(normKey(rawSub)) ? '' : rawSub;
        const stdMeta = STANDARD_SUBCAT_LOOKUP.get(normKey(nextSub));
        const nextNature =
          audit?.suggestedNature ||
          stdMeta?.nature ||
          mappedFromCat?.nature ||
          mappedFromSub?.nature ||
          classifyItemNature({ category: nextCat, subCategory: nextSub }, undefined, data.categories);

        if (
          normKey(nextCat) !== normKey(it.category) ||
          normKey(nextSub) !== normKey(it.subCategory || '') ||
          it.itemNature !== nextNature
        ) {
          movedItems++;
          ops.push({
            sub: 'items',
            docId: it.id,
            data: {
              category: nextCat,
              subCategory: nextSub,
              itemNature: nextNature,
            },
          });
        }
      }

      let movedTxns = 0;
      for (const pu of data.purchases) {
        const mapped = mapToHierarchy(pu.category, pu.item);
        if (mapped && normKey(mapped.category) !== normKey(pu.category)) {
          movedTxns++;
          ops.push({ sub: 'purchases', docId: pu.id, data: { category: mapped.category } });
        }
      }
      for (const op of data.openingStock) {
        const mapped = mapToHierarchy(op.category, op.item);
        if (mapped && normKey(mapped.category) !== normKey(op.category)) {
          movedTxns++;
          ops.push({ sub: 'openingStock', docId: op.id, data: { category: mapped.category } });
        }
      }

      for (const sup of data.suppliers) {
        if (!sup.categories || sup.categories.length === 0) continue;
        let changed = false;
        const nextList: string[] = [];
        const seen = new Set<string>();
        for (const cName of sup.categories) {
          const mapped = mapToHierarchy(cName);
          const finalName = mapped ? mapped.subCategory || mapped.category : cName;
          if (mapped && normKey(finalName) !== normKey(cName)) changed = true;
          const k = normKey(finalName);
          if (k && !seen.has(k)) {
            seen.add(k);
            nextList.push(finalName);
          }
        }
        if (changed) {
          ops.push({
            sub: 'suppliers',
            docId: sup.id,
            data: { categories: nextList.slice(0, 50) },
          });
        }
      }

      for (const req of data.stockRequisitions) {
        let reqChanged = false;
        const nextLines = req.lines.map((ln) => {
          const mapped = mapToHierarchy(ln.subCategory || ln.category, ln.item);
          if (!mapped) return ln;
          const nextCat = mapped.category;
          const nextSub = mapped.subCategory || (STANDARD_PRIMARY_CATEGORIES.has(normKey(ln.subCategory || '')) ? '' : ln.subCategory || '');
          if (normKey(nextCat) === normKey(ln.category) && normKey(nextSub) === normKey(ln.subCategory || '')) {
            return ln;
          }
          reqChanged = true;
          return {
            ...ln,
            category: nextCat,
            subCategory: nextSub,
          };
        });
        if (reqChanged) {
          ops.push({
            sub: 'stockRequisitions',
            docId: req.id,
            data: { lines: nextLines },
          });
        }
      }

      const deleteOps: Promise<void>[] = [];
      let deletedCats = 0;
      for (const c of data.categories) {
        const ck = normKey(c.name);
        if (standardNamesSet.has(ck)) continue;
        const mapped = mapToHierarchy(c.name);
        if (mapped) {
          deletedCats++;
          deleteOps.push(removeSubdoc(wsId, 'categories', c.id));
        }
      }

      if (ops.length === 0 && deleteOps.length === 0) {
        notify('info', 'All Categories and Items already match Perishable / Provision / Expenses structure (FIFO unchanged).');
        return;
      }

      if (ops.length > 0) {
        await batchWriteSubdocs(wsId, ops);
      }
      if (deleteOps.length > 0) {
        await Promise.all(deleteOps);
      }

      notify(
        'success',
        `Standardized ${movedItems} item(s), ${movedTxns} stock/purchase category tag(s), and cleaned ${deletedCats} legacy category doc(s) — FIFO stock & rates 100% unchanged.`
      );
      await onReload();
    } finally {
      setSeedingTax(false);
    }
  };

  const handleQuickUpdateCategoryNature = async (
    catId: string,
    catLabel: string,
    parentCat: string,
    newNature: ItemNature
  ) => {
    const labelKey = normKey(catLabel);
    const isExpenseCat = isExpenseCategoryName(catLabel, data.categories);
    const newParent =
      newNature === 'PERISHABLE'
        ? parentCat &&
          normKey(parentCat) !== 'NON-PERISHABLE' &&
          normKey(parentCat) !== 'NON-PERISHABLE / PROVISIONS' &&
          normKey(parentCat) !== 'PROVISION' &&
          normKey(parentCat) !== 'EXPENSES'
          ? parentCat
          : labelKey === 'PERISHABLE'
          ? ''
          : 'PERISHABLE'
        : newNature === 'DRY_GROCERY'
        ? labelKey === 'PROVISION'
          ? ''
          : 'PROVISION'
        : isExpenseCat
        ? labelKey === 'EXPENSES'
          ? ''
          : 'EXPENSES'
        : labelKey === 'PROVISION'
        ? ''
        : 'PROVISION';
    await saveSubdoc(
      wsId,
      'categories',
      catId,
      {
        name: catLabel,
        parentCategory: newParent,
        itemNature: newNature,
      },
      true
    );
    notify('success', `Updated "${catLabel}" -> ${itemNatureLabel(newNature)}.`);
    await onReload();
  };


  const openMergeModal = () => {
    const checked: Record<string, boolean> = {};
    const targets: Record<string, string> = {};
    for (const grp of duplicateCategoryGroups) {
      checked[grp.groupKey] = true;
      targets[grp.groupKey] = grp.suggestedTarget;
    }
    setMergeChecked(checked);
    setMergeTargets(targets);
    setManualFromCat('');
    setManualToCat('');
    setMergeModalOpen(true);
  };

  const executeCategoryMerges = async (
    merges: {
      sourceNames: string[];
      targetName: string;
      targetParent?: string;
      targetNature?: ItemNature;
    }[]
  ) => {
    const sourceToTarget = new Map<
      string,
      { targetName: string; targetNature: ItemNature; targetParent: string }
    >();

    const catOps: { sub: 'categories'; docId: string; data: Record<string, unknown> }[] = [];
    const seenTargetKeys = new Set<string>();
    let nextCatLeg = nextLegacyId(data.categories);

    for (const m of merges) {
      const cleanTarget = clampStr(m.targetName.trim().toUpperCase(), 120);
      if (!cleanTarget) continue;
      const targetKey = normKey(cleanTarget);
      const existingTargetCat = data.categories.find((c) => normKey(c.name) === targetKey);
      const resolvedNature =
        m.targetNature ||
        existingTargetCat?.itemNature ||
        classifyItemNature({ category: cleanTarget }, undefined, data.categories);
      const resolvedParent =
        m.targetParent ||
        existingTargetCat?.parentCategory ||
        (resolvedNature === 'PERISHABLE'
          ? 'PERISHABLE'
          : isExpenseCategoryName(cleanTarget, data.categories)
          ? 'EXPENSES'
          : 'PROVISION');

      if (!seenTargetKeys.has(targetKey)) {
        seenTargetKeys.add(targetKey);
        if (!existingTargetCat) {
          catOps.push({
            sub: 'categories',
            docId: sanitizeDocId(`cat_${targetKey}`),
            data: {
              legacyId: nextCatLeg++,
              name: cleanTarget,
              parentCategory: resolvedParent,
              itemNature: resolvedNature,
            },
          });
        } else if (!existingTargetCat.parentCategory || !existingTargetCat.itemNature) {
          catOps.push({
            sub: 'categories',
            docId: existingTargetCat.id,
            data: {
              name: existingTargetCat.name,
              parentCategory: resolvedParent,
              itemNature: resolvedNature,
            },
          });
        }
      }

      for (const src of m.sourceNames) {
        const srcKey = normKey(src);
        if (!srcKey || srcKey === targetKey) continue;
        sourceToTarget.set(srcKey, {
          targetName: cleanTarget,
          targetNature: resolvedNature,
          targetParent: resolvedParent,
        });
      }
    }

    if (sourceToTarget.size === 0) {
      notify('error', 'No source categories selected to merge.');
      return;
    }

    setMergingCats(true);
    try {
      const updateOps: {
        sub: 'categories' | 'items' | 'purchases' | 'openingStock' | 'suppliers' | 'stockRequisitions';
        docId: string;
        data: Record<string, unknown>;
      }[] = [...catOps];

      let movedItems = 0;
      let movedTxns = 0;

      for (const it of data.items) {
        const catMap = sourceToTarget.get(normKey(it.category));
        const subMap = it.subCategory ? sourceToTarget.get(normKey(it.subCategory)) : undefined;
        if (catMap || subMap) {
          movedItems++;
          const activeMap = subMap || catMap!;
          const nextCat = activeMap.targetParent || (catMap ? catMap.targetName : it.category);
          const nextSub = activeMap.targetName;
          const nextNature =
            activeMap.targetNature ||
            it.itemNature ||
            classifyItemNature({ category: nextCat, subCategory: nextSub }, undefined, data.categories);
          updateOps.push({
            sub: 'items',
            docId: it.id,
            data: {
              category: nextCat,
              subCategory: nextSub,
              itemNature: nextNature,
            },
          });
        }
      }

      for (const pu of data.purchases) {
        const mapped = pu.category ? sourceToTarget.get(normKey(pu.category)) : undefined;
        if (mapped) {
          movedTxns++;
          updateOps.push({
            sub: 'purchases',
            docId: pu.id,
            data: { category: mapped.targetName },
          });
        }
      }

      for (const op of data.openingStock) {
        const mapped = op.category ? sourceToTarget.get(normKey(op.category)) : undefined;
        if (mapped) {
          movedTxns++;
          updateOps.push({
            sub: 'openingStock',
            docId: op.id,
            data: { category: mapped.targetName },
          });
        }
      }

      for (const sup of data.suppliers) {
        if (!sup.categories || sup.categories.length === 0) continue;
        let changed = false;
        const nextList: string[] = [];
        const seen = new Set<string>();
        for (const cName of sup.categories) {
          const mapped = sourceToTarget.get(normKey(cName));
          const finalName = mapped ? mapped.targetName : cName;
          if (mapped) changed = true;
          const k = normKey(finalName);
          if (k && !seen.has(k)) {
            seen.add(k);
            nextList.push(finalName);
          }
        }
        if (changed) {
          updateOps.push({
            sub: 'suppliers',
            docId: sup.id,
            data: { categories: nextList.slice(0, 50) },
          });
        }
      }

      for (const req of data.stockRequisitions) {
        let reqChanged = false;
        const nextLines = req.lines.map((ln) => {
          const catMap = ln.category ? sourceToTarget.get(normKey(ln.category)) : undefined;
          const subMap = ln.subCategory ? sourceToTarget.get(normKey(ln.subCategory)) : undefined;
          if (!catMap && !subMap) return ln;
          reqChanged = true;
          return {
            ...ln,
            category: catMap ? catMap.targetName : ln.category,
            subCategory: subMap ? subMap.targetName : ln.subCategory,
          };
        });
        if (reqChanged) {
          updateOps.push({
            sub: 'stockRequisitions',
            docId: req.id,
            data: { lines: nextLines },
          });
        }
      }

      if (updateOps.length > 0) {
        await batchWriteSubdocs(wsId, updateOps);
      }

      const deletePromises: Promise<void>[] = [];
      let deletedCats = 0;
      for (const catDoc of data.categories) {
        if (sourceToTarget.has(normKey(catDoc.name))) {
          deletedCats++;
          deletePromises.push(removeSubdoc(wsId, 'categories', catDoc.id));
        }
      }
      if (deletePromises.length > 0) {
        await Promise.all(deletePromises);
      }

      notify(
        'success',
        `Merged ${deletedCats} duplicate category doc(s) -> unified ${movedItems} item(s) & ${movedTxns} stock/purchase record(s) safely with zero stock loss.`
      );
      setMergeModalOpen(false);
      await onReload();
    } finally {
      setMergingCats(false);
    }
  };

  const handleMergeCheckedDuplicates = async () => {
    const merges: {
      sourceNames: string[];
      targetName: string;
      targetParent?: string;
      targetNature?: ItemNature;
    }[] = [];
    for (const grp of duplicateCategoryGroups) {
      if (!mergeChecked[grp.groupKey]) continue;
      const targetName = (mergeTargets[grp.groupKey] || grp.suggestedTarget).trim().toUpperCase();
      if (!targetName) continue;
      const sourceNames = grp.members
        .map((m) => m.name)
        .filter((n) => normKey(n) !== normKey(targetName));
      if (sourceNames.length > 0) {
        merges.push({
          sourceNames,
          targetName,
          targetParent: grp.suggestedParent,
          targetNature: grp.suggestedNature,
        });
      }
    }
    if (!merges.length) {
      notify('error', 'Select at least one duplicate group to merge.');
      return;
    }
    await executeCategoryMerges(merges);
  };

  const handleManualCategoryMerge = async () => {
    if (!manualFromCat || !manualToCat) {
      notify('error', 'Select both Duplicate (Remove) and Target (Keep) categories.');
      return;
    }
    if (normKey(manualFromCat) === normKey(manualToCat)) {
      notify('error', 'Source and Target category cannot be the same.');
      return;
    }
    await executeCategoryMerges([
      {
        sourceNames: [manualFromCat],
        targetName: manualToCat,
      },
    ]);
    setManualFromCat('');
    setManualToCat('');
  };

  const openAuditModal = () => {
    const checked: Record<string, boolean> = {};
    const edits: Record<string, { category: string; subCategory: string; nature: ItemNature }> = {};
    for (const s of misclassifiedItems) {
      checked[s.item.id] = true;
      edits[s.item.id] = {
        category: s.suggestedCategory,
        subCategory: s.suggestedSubCategory,
        nature: s.suggestedNature,
      };
    }
    setAuditChecked(checked);
    setAuditEdits(edits);
    setAuditModalOpen(true);
  };

  const handleApplyAuditFixes = async () => {
    const ops: { sub: 'items'; docId: string; data: Record<string, unknown> }[] = [];
    for (const s of misclassifiedItems) {
      if (!auditChecked[s.item.id]) continue;
      const ed = auditEdits[s.item.id];
      const finalCat = clampStr((ed?.category || s.suggestedCategory).toUpperCase(), 120) || s.item.category;
      const finalSub = clampStr((ed?.subCategory ?? s.suggestedSubCategory).toUpperCase(), 120);
      const finalNature = ed?.nature || s.suggestedNature;
      ops.push({
        sub: 'items',
        docId: s.item.id,
        data: {
          category: finalCat,
          subCategory: finalSub,
          itemNature: finalNature,
        },
      });
    }
    if (!ops.length) {
      notify('error', 'Select at least one item to update.');
      return;
    }
    setFixingAudit(true);
    try {
      await batchWriteSubdocs(wsId, ops);
      notify('success', `Fixed category & classification for ${ops.length} item(s).`);
      setAuditModalOpen(false);
      await onReload();
    } finally {
      setFixingAudit(false);
    }
  };

  const handleBulkApplyItems = async () => {
    const targets = filteredItems.filter((it) => selectedItemIds[it.id]);
    if (!targets.length) {
      notify('error', 'Select at least one item checkbox first.');
      return;
    }
    if (!bulkCategory && !bulkSubCategory.trim() && !bulkNature) {
      notify('error', 'Choose a Category, Sub-Category, or Classification to apply.');
      return;
    }
    setBulkUpdating(true);
    try {
      const cleanCat = bulkCategory ? clampStr(bulkCategory.toUpperCase(), 120) : '';
      const cleanSub = bulkSubCategory.trim() ? clampStr(bulkSubCategory.toUpperCase(), 120) : '';
      const ops = targets.map((it) => {
        const nextCat = cleanCat || it.category;
        const nextSub = cleanSub || it.subCategory || '';
        const nextNature =
          bulkNature ||
          classifyItemNature(
            { category: nextCat, subCategory: nextSub },
            undefined,
            data.categories
          );
        return {
          sub: 'items' as const,
          docId: it.id,
          data: {
            category: nextCat,
            subCategory: nextSub,
            itemNature: nextNature,
          },
        };
      });
      await batchWriteSubdocs(wsId, ops);
      notify('success', `Bulk-updated ${ops.length} item(s).`);
      setSelectedItemIds({});
      setBulkCategory('');
      setBulkSubCategory('');
      setBulkNature('');
      await onReload();
    } finally {
      setBulkUpdating(false);
    }
  };

  // ==================== HANDLERS: VENDORS ====================
  const resetVendorForm = () => {
    setEditingVendorId(null);
    setVName('');
    setVPhone('');
    setVEmail('');
    setVOpenBal('0');
    setVOpenDate(todayStr());
    setVCats([]);
  };

  const startEditVendor = (v: SupplierDoc) => {
    setEditingVendorId(v.id);
    setVName(v.name);
    setVPhone(v.phone || '');
    setVEmail(v.email || '');
    setVOpenBal(String(v.openingBalance ?? 0));
    setVOpenDate(v.openingDate || todayStr());
    setVCats(v.categories || []);
  };

  const handleSaveVendor = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = clampStr(vName, 160);
    if (!cleanName) {
      notify('error', 'Vendor name is required.');
      return;
    }
    const dup = data.suppliers.find(
      (s) => normKey(s.name) === normKey(cleanName) && s.id !== editingVendorId
    );
    if (dup) {
      notify('error', `Vendor "${cleanName}" already exists.`);
      return;
    }
    const openBal = Number(vOpenBal || 0);
    if (!Number.isFinite(openBal)) {
      notify('error', 'Opening balance must be a valid number.');
      return;
    }
    if (editingVendorId) {
      const ok = await requireAdminApproval('Edit Vendor Master', cleanName);
      if (!ok) return;
    }

    setSavingVendor(true);
    try {
      const docId = editingVendorId || sanitizeDocId(`sup_${normKey(cleanName)}`);
      const payload: Record<string, unknown> = {
        name: cleanName,
        phone: clampStr(vPhone, 40),
        email: clampStr(vEmail, 160),
        openingBalance: openBal,
        openingDate: clampStr(vOpenDate, 20),
        categories: vCats.slice(0, 50),
      };
      if (!editingVendorId) payload.legacyId = nextLegacyId(data.suppliers);
      await saveSubdoc(wsId, 'suppliers', docId, payload, Boolean(editingVendorId));
      notify('success', editingVendorId ? `Updated vendor "${cleanName}".` : `Created vendor "${cleanName}".`);
      resetVendorForm();
      await onReload();
    } finally {
      setSavingVendor(false);
    }
  };

  // ==================== HANDLERS: ITEMS ====================
  const resetItemForm = () => {
    setEditingItemId(null);
    setIName('');
    setICategory(primaryCategoryNames[1] || primaryCategoryNames[0] || 'PROVISION');
    setISubCategory('GROCERY');
    setIDept('');
    setIBrand('');
    setIBrands([]);
    setIBrandInput('');
    setIHsnCode('');
    setIPackSize('LOOSE');
    setIPackQty('1');
    setIPackCapUom('KG');
    setIUom('KG');
    setIGst('0');
    setIMinStock('0');
    setIMinStockUnit('KG');
    setINature('');
    setIAssignVendors([]);
  };

  const startEditItem = (it: ItemDoc) => {
    setEditingItemId(it.id);
    setIName(it.name);
    const catUp = normKey(it.category);
    const subUp = normKey(it.subCategory || '');
    if (!STANDARD_PRIMARY_CATEGORIES.has(catUp)) {
      const resolved = resolveStandardCategoryTarget(it.category, it.name);
      if (resolved) {
        setICategory(resolved.category);
        setISubCategory(resolved.subCategory);
      } else {
        setICategory(STANDARD_PRIMARY_CATEGORIES.has(subUp) ? it.subCategory! : it.category);
        setISubCategory(STANDARD_PRIMARY_CATEGORIES.has(subUp) ? it.category : it.subCategory || '');
      }
    } else {
      setICategory(it.category);
      setISubCategory(STANDARD_PRIMARY_CATEGORIES.has(subUp) ? '' : it.subCategory || '');
    }
    setIDept(it.department || '');
    setIBrand(it.brand || '');
    setIBrands(collectItemBrands(it.name, data));
    setIBrandInput('');
    setIHsnCode(it.hsnCode || '');
    setIPackSize(it.packSize || 'LOOSE');
    setIPackQty(String(it.packQty || 1));
    setIPackCapUom(it.packCapacityUom || it.uom);
    setIUom(it.uom);
    setIGst(String(it.gst ?? 0));
    setIMinStock(String(it.minStock ?? 0));
    setIMinStockUnit(it.minStockUnit || it.uom);
    setINature(it.itemNature || '');
    const mappedVendors = Array.from(
      new Set(
        data.itemVendors
          .filter((iv) => normKey(iv.item) === normKey(it.name))
          .map((iv) => iv.vendor)
      )
    );
    setIAssignVendors(mappedVendors);
  };

  const handleSaveItem = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = clampStr(iName, 180);
    const cleanCat = clampStr(iCategory.toUpperCase(), 120);
    const cleanSubCat = clampStr(iSubCategory.toUpperCase(), 120);
    const cleanUom = clampStr(iUom.toUpperCase(), 40);
    const cleanPack = clampStr(iPackSize.toUpperCase() || 'LOOSE', 40);
    const packQty = Number(iPackQty || 1);
    const gst = Number(iGst || 0);
    const minStock = Number(iMinStock || 0);

    if (!cleanName || !cleanCat || !cleanUom) {
      notify('error', 'Item Name, Main Category, and Stock UOM are required.');
      return;
    }
    if (cleanSubCat && (normKey(cleanSubCat) === normKey(cleanCat) || STANDARD_PRIMARY_CATEGORIES.has(normKey(cleanSubCat)))) {
      notify('error', 'Sub-Category cannot be PERISHABLE, PROVISION, or EXPENSES — choose a specific Sub-Category like POULTRY, MEAT, GROCERY, STATIONERY, GAS.');
      return;
    }
    if (!Number.isFinite(packQty) || packQty <= 0) {
      notify('error', 'Conversion Qty (Pack Qty) must be greater than 0.');
      return;
    }
    if (!Number.isFinite(gst) || gst < 0 || gst > 100) {
      notify('error', 'GST % must be between 0 and 100.');
      return;
    }
    const dup = data.items.find(
      (x) => normKey(x.name) === normKey(cleanName) && x.id !== editingItemId
    );
    if (dup) {
      notify('error', `Item "${cleanName}" already exists in Item Master.`);
      return;
    }
    if (editingItemId) {
      const ok = await requireAdminApproval('Update Item Master', cleanName);
      if (!ok) return;
    }

    setSavingItem(true);
    try {
      const docId = editingItemId || sanitizeDocId(`item_${normKey(cleanName)}`);
      const resolvedNature =
        iNature ||
        classifyItemNature(
          { category: cleanCat, subCategory: cleanSubCat },
          undefined,
          data.categories
        );
      const mergedBrands = parseBrandTokens(
        iBrand,
        [...iBrands, ...parseBrandTokens(iBrandInput)]
      )
        .map((b) => clampStr(b, 80))
        .slice(0, 40);
      const primaryBrand = clampStr(iBrand.trim() || mergedBrands[0] || '', 120);
      const payload: Record<string, unknown> = {
        name: cleanName,
        department: clampStr(iDept, 120),
        brand: primaryBrand,
        brands: mergedBrands,
        hsnCode: clampStr(iHsnCode, 30),
        category: cleanCat,
        subCategory: cleanSubCat,
        packSize: cleanPack,
        packQty,
        packCapacityUom: clampStr(iPackCapUom || cleanUom, 40).toUpperCase(),
        uom: cleanUom,
        unit: cleanUom,
        gst,
        minStock: Math.max(0, minStock),
        minStockUnit: clampStr(iMinStockUnit || cleanUom, 40).toUpperCase(),
        itemNature: resolvedNature,
      };
      if (!editingItemId) payload.legacyId = nextLegacyId(data.items);
      await saveSubdoc(wsId, 'items', docId, payload, Boolean(editingItemId));

      if (iAssignVendors.length > 0) {
        const cleanCapUom = clampStr(iPackCapUom || cleanUom, 40).toUpperCase();
        const ivOps: { sub: 'itemVendors'; docId: string; data: Record<string, unknown> }[] = [];
        const supUpdates: Promise<void>[] = [];
        let ivLeg = nextLegacyId(data.itemVendors);
        for (const vNameAssign of iAssignVendors) {
          const alreadyMapped = data.itemVendors.some(
            (iv) => normKey(iv.item) === normKey(cleanName) && normKey(iv.vendor) === normKey(vNameAssign)
          );
          if (!alreadyMapped) {
            ivOps.push({
              sub: 'itemVendors',
              docId: generateId('iv'),
              data: {
                legacyId: ivLeg++,
                item: cleanName,
                vendor: clampStr(vNameAssign, 160),
                brand: clampStr(iBrand, 120),
                variation:
                  cleanPack !== 'LOOSE'
                    ? `1 ${cleanPack} = ${formatQty(packQty)} ${cleanCapUom}`
                    : `LOOSE (${cleanUom})`,
                vendorItemCode: '',
              },
            });
          }
          const vendorCatTag = cleanSubCat || cleanCat;
          const supDoc = data.suppliers.find((s) => normKey(s.name) === normKey(vNameAssign));
          if (
            supDoc &&
            Array.isArray(supDoc.categories) &&
            supDoc.categories.length > 0 &&
            !supDoc.categories.some((c) => normKey(c) === normKey(vendorCatTag))
          ) {
            supUpdates.push(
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
        if (ivOps.length > 0) {
          await batchWriteSubdocs(wsId, ivOps);
        }
        if (supUpdates.length > 0) {
          await Promise.all(supUpdates);
        }
      }

      notify('success', editingItemId ? `Updated "${cleanName}".` : `Created item "${cleanName}".`);
      resetItemForm();
      await onReload();
    } finally {
      setSavingItem(false);
    }
  };

  const handleSaveItemVendor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ivItem || !ivVendor) {
      notify('error', 'Select both Item and Vendor.');
      return;
    }
    setSavingIv(true);
    try {
      const docId = generateId('iv');
      await saveSubdoc(wsId, 'itemVendors', docId, {
        legacyId: nextLegacyId(data.itemVendors),
        item: clampStr(ivItem, 180),
        vendor: clampStr(ivVendor, 160),
        brand: clampStr(ivBrand, 120),
        variation: clampStr(ivVariation, 160),
        vendorItemCode: clampStr(ivCode, 80),
      });
      notify('success', 'Vendor brand variation saved.');
      setIvBrand('');
      setIvVariation('');
      setIvCode('');
      await onReload();
    } finally {
      setSavingIv(false);
    }
  };

  // ==================== HANDLERS: CONTRACTS ====================
  const resetContractForm = () => {
    setEditingContractId(null);
    setCVendor('');
    setCItem('');
    setCRate('');
    setCFrom(todayStr());
    setCTo('');
    setCActive(true);
    setCNotes('');
  };

  const startEditContract = (c: VendorContractDoc) => {
    setEditingContractId(c.id);
    setCVendor(c.vendor);
    setCItem(c.item);
    setCRate(String(c.rate));
    setCFrom(c.validFrom || '');
    setCTo(c.validTo || '');
    setCActive(c.active);
    setCNotes(c.notes || '');
  };

  const handleSaveContract = async (e: React.FormEvent) => {
    e.preventDefault();
    const rate = Number(cRate || 0);
    if (!cVendor || !cItem || !Number.isFinite(rate) || rate <= 0) {
      notify('error', 'Vendor, Item, and positive Rate are required.');
      return;
    }
    if (cFrom && cTo && cTo < cFrom) {
      notify('error', 'Valid To date cannot be earlier than Valid From.');
      return;
    }
    if (editingContractId) {
      const ok = await requireAdminApproval('Edit Vendor Contract', `${cVendor} · ${cItem}`);
      if (!ok) return;
    }
    setSavingContract(true);
    try {
      const docId = editingContractId || generateId('vc');
      const payload: Record<string, unknown> = {
        vendor: clampStr(cVendor, 160),
        item: clampStr(cItem, 180),
        rate,
        validFrom: clampStr(cFrom, 20),
        validTo: clampStr(cTo, 20),
        active: cActive,
        notes: clampStr(cNotes, 300),
      };
      if (!editingContractId) payload.legacyId = nextLegacyId(data.vendorContracts);
      await saveSubdoc(wsId, 'vendorContracts', docId, payload, Boolean(editingContractId));
      notify('success', 'Vendor contract rate saved.');
      resetContractForm();
      await onReload();
    } finally {
      setSavingContract(false);
    }
  };

  // ==================== HANDLERS: RECIPES ====================
  const resetRecipeForm = () => {
    setEditingRecipeId(null);
    setRName('');
    setRType('MENU');
    setRDept('');
    setRPrice('0');
    setRYieldQty('1');
    setRYieldUom('KG');
    setRLines([]);
    setRlItem('');
    setRlQty('');
  };

  const startEditRecipe = (r: RecipeDoc) => {
    setEditingRecipeId(r.id);
    setRName(r.name);
    setRType(r.recipeType);
    setRDept(r.department || '');
    setRPrice(String(r.sellingPrice ?? 0));
    setRYieldQty(String(r.yieldQty ?? 1));
    setRYieldUom(r.yieldUom || 'KG');
    setRLines(r.lines || []);
  };

  const addRecipeIngredient = () => {
    const qty = Number(rlQty || 0);
    if (!rlItem || !Number.isFinite(qty) || qty <= 0) {
      notify('error', 'Select ingredient and enter positive quantity.');
      return;
    }
    setRLines((prev) => [
      ...prev,
      { item: rlItem, qty, uom: rlUom || 'G', lineType: rlLineType },
    ]);
    setRlItem('');
    setRlQty('');
  };

  const handleSaveRecipe = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = clampStr(rName, 160);
    if (!cleanName || rLines.length === 0) {
      notify('error', 'Recipe name and at least one ingredient line are required.');
      return;
    }
    if (editingRecipeId) {
      const ok = await requireAdminApproval('Edit Recipe', cleanName);
      if (!ok) return;
    }
    setSavingRecipe(true);
    try {
      const docId = editingRecipeId || sanitizeDocId(`rec_${normKey(cleanName)}`);
      const payload: Record<string, unknown> = {
        name: cleanName,
        department: clampStr(rDept, 120),
        sellingPrice: Number(rPrice || 0),
        recipeType: rType,
        yieldQty: Number(rYieldQty || 0),
        yieldUom: clampStr(rYieldUom, 40),
        lines: rLines.slice(0, 100),
      };
      if (!editingRecipeId) payload.legacyId = nextLegacyId(data.recipes);
      await saveSubdoc(wsId, 'recipes', docId, payload, Boolean(editingRecipeId));
      notify('success', `Recipe "${cleanName}" saved.`);
      resetRecipeForm();
      await onReload();
    } finally {
      setSavingRecipe(false);
    }
  };

  const handleLoadRecipePresetToForm = (preset: StandardRecipePreset) => {
    const plan = buildPresetRecipePlan(preset, data.items, data.recipes);
    setEditingRecipeId(plan.existingRecipe ? plan.existingRecipe.id : null);
    setRName(preset.name);
    setRType(preset.recipeType);
    setRDept(presetDept || plan.existingRecipe?.department || '');
    setRPrice(
      presetPrice && Number(presetPrice) > 0
        ? presetPrice
        : String(plan.existingRecipe?.sellingPrice ?? preset.defaultSellingPrice)
    );
    setRYieldQty(String(preset.yieldQty));
    setRYieldUom(preset.yieldUom);
    setRLines(plan.lines);
    notify(
      'success',
      `Loaded "${preset.name}" (${plan.lines.length} ingredients) into editor. Click Save Recipe when ready.`
    );
  };

  const handleQuickSaveRecipePreset = async (preset: StandardRecipePreset) => {
    const plan = buildPresetRecipePlan(preset, data.items, data.recipes);
    if (plan.existingRecipe) {
      const ok = await requireAdminApproval('Edit Recipe', preset.name);
      if (!ok) return;
    }
    setSavingPresetKey(preset.key);
    try {
      let createdItemsCount = 0;
      if (presetCreateItems && plan.missingItemOps.length > 0) {
        await batchWriteSubdocs(wsId, plan.missingItemOps);
        createdItemsCount = plan.missingItemOps.length;
      }
      const docId = plan.existingRecipe
        ? plan.existingRecipe.id
        : sanitizeDocId(`rec_${normKey(preset.name)}`);
      const sellingPriceNum = Number(presetPrice || preset.defaultSellingPrice || 0);
      const payload: Record<string, unknown> = {
        name: clampStr(preset.name, 160),
        department: clampStr(presetDept || plan.existingRecipe?.department || '', 120),
        sellingPrice: Number.isFinite(sellingPriceNum) && sellingPriceNum >= 0 ? sellingPriceNum : preset.defaultSellingPrice,
        recipeType: preset.recipeType,
        yieldQty: preset.yieldQty,
        yieldUom: clampStr(preset.yieldUom, 40),
        lines: plan.lines.slice(0, 100),
      };
      if (!plan.existingRecipe) payload.legacyId = nextLegacyId(data.recipes);
      await saveSubdoc(wsId, 'recipes', docId, payload, Boolean(plan.existingRecipe));
      notify(
        'success',
        createdItemsCount > 0
          ? `Added "${preset.name}" to Recipe Master & created ${createdItemsCount} raw item(s) in Item Master.`
          : `${plan.existingRecipe ? 'Updated' : 'Added'} "${preset.name}" (${plan.lines.length} ingredients) in Recipe Master.`
      );
      await onReload();
    } finally {
      setSavingPresetKey(null);
    }
  };

  const requestDelete = (
    title: string,
    sub: Parameters<typeof removeSubdoc>[1],
    docId: string,
    label: string
  ) => {
    setConfirmState({
      open: true,
      title,
      message: `Are you sure you want to delete "${label}"? Historical transactions remain intact.`,
      onConfirm: async () => {
        setConfirmState((s) => ({ ...s, open: false }));
        const ok = await requireAdminApproval(title, label);
        if (!ok) return;
        await removeSubdoc(wsId, sub, docId);
        notify('success', `Deleted "${label}".`);
        await onReload();
      },
    });
  };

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

  const mergeCheckedCount = duplicateCategoryGroups.filter((g) => mergeChecked[g.groupKey]).length;
  const mergeDuplicatesModal = mergeModalOpen ? (
    <div className="fixed inset-0 z-50 bg-slate-900/55 flex items-center justify-center p-4 no-print">
      <div className="bg-white border border-slate-200 rounded-xl shadow-2xl max-w-4xl w-full max-h-[90vh] flex flex-col overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-3 bg-gradient-to-r from-amber-50 via-white to-teal-50">
          <div>
            <h3 className="text-base font-bold text-slate-900">
              Merge Duplicate Categories ({duplicateCategoryGroups.length} Group
              {duplicateCategoryGroups.length === 1 ? '' : 's'} Detected)
            </h3>
            <p className="text-xs text-slate-600 mt-0.5">
              Unifies duplicate categories (like MEAT + MUTTON &amp; MEAT, DAIRY FRUITS AND NUTS + DRY FRUITS &amp; NUTS) across Items, Purchases, Opening Stock, Vendors &amp; Requisitions with <strong>zero stock loss</strong>.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setMergeModalOpen(false)}
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
            aria-label="Close duplicate merge modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="overflow-y-auto flex-1 p-5 space-y-5">
          {duplicateCategoryGroups.length === 0 ? (
            <div className="p-6 text-center text-sm text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg">
              No automatic duplicate category pairs detected! You can still manually merge any two categories below.
            </div>
          ) : (
            <div className="border border-slate-200 rounded-lg overflow-hidden">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="px-3 py-2.5 w-8">
                      <input
                        type="checkbox"
                        checked={
                          duplicateCategoryGroups.length > 0 &&
                          mergeCheckedCount === duplicateCategoryGroups.length
                        }
                        onChange={(e) => {
                          const next: Record<string, boolean> = {};
                          for (const g of duplicateCategoryGroups) {
                            next[g.groupKey] = e.target.checked;
                          }
                          setMergeChecked(next);
                        }}
                      />
                    </th>
                    <th className="px-3 py-2.5 font-semibold">Duplicate Categories Found</th>
                    <th className="px-3 py-2.5 font-semibold">Reason</th>
                    <th className="px-3 py-2.5 font-semibold">Keep Final Category Name</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {duplicateCategoryGroups.map((grp) => {
                    const selectedTarget = mergeTargets[grp.groupKey] || grp.suggestedTarget;
                    return (
                      <tr key={grp.groupKey} className="hover:bg-slate-50/70">
                        <td className="px-3 py-2.5">
                          <input
                            type="checkbox"
                            checked={Boolean(mergeChecked[grp.groupKey])}
                            onChange={(e) =>
                              setMergeChecked((prev) => ({
                                ...prev,
                                [grp.groupKey]: e.target.checked,
                              }))
                            }
                          />
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="flex flex-wrap gap-1.5">
                            {grp.members.map((m) => (
                              <span
                                key={m.name}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-200 bg-slate-50 text-slate-800 font-medium"
                              >
                                {m.name}
                                <span className="text-[10px] font-bold text-teal-700 num">
                                  ({m.itemCount} item{m.itemCount === 1 ? '' : 's'})
                                </span>
                              </span>
                            ))}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-amber-800">{grp.reason}</td>
                        <td className="px-3 py-2.5">
                          <select
                            className={`${selectCls} py-1 text-xs w-56`}
                            value={selectedTarget}
                            onChange={(e) =>
                              setMergeTargets((prev) => ({
                                ...prev,
                                [grp.groupKey]: e.target.value,
                              }))
                            }
                          >
                            {!grp.members.some(
                              (m) => normKey(m.name) === normKey(grp.suggestedTarget)
                            ) ? (
                              <option value={grp.suggestedTarget}>
                                {grp.suggestedTarget} (Standard)
                              </option>
                            ) : null}
                            {grp.members.map((m) => (
                              <option key={m.name} value={m.name}>
                                {m.name} ({m.itemCount} items)
                              </option>
                            ))}
                          </select>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* Manual Merge Any 2 Categories */}
          <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-3">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-700">
              Manual Merge (Combine Any Two Categories)
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
              <div>
                <label className={labelCls}>Duplicate Category (Remove)</label>
                <select
                  className={selectCls}
                  value={manualFromCat}
                  onChange={(e) => setManualFromCat(e.target.value)}
                >
                  <option value="">Select Category to Merge</option>
                  {allCategoryNamesForMerge.map((cName) => {
                    const cnt = data.items.filter((i) => normKey(i.category) === normKey(cName)).length;
                    return (
                      <option key={`from_${cName}`} value={cName}>
                        {cName} ({cnt} items)
                      </option>
                    );
                  })}
                </select>
              </div>
              <div>
                <label className={labelCls}>Merge Into Target Category (Keep)</label>
                <select
                  className={selectCls}
                  value={manualToCat}
                  onChange={(e) => setManualToCat(e.target.value)}
                >
                  <option value="">Select Final Category</option>
                  {allCategoryNamesForMerge
                    .filter((cName) => normKey(cName) !== normKey(manualFromCat))
                    .map((cName) => {
                      const cnt = data.items.filter((i) => normKey(i.category) === normKey(cName)).length;
                      return (
                        <option key={`to_${cName}`} value={cName}>
                          {cName} ({cnt} items)
                        </option>
                      );
                    })}
                </select>
              </div>
              <button
                type="button"
                disabled={mergingCats || !manualFromCat || !manualToCat}
                onClick={() => void handleManualCategoryMerge()}
                className={btnSecondaryCls}
              >
                <Layers className="w-4 h-4" />
                {mergingCats ? 'Merging...' : 'Merge These Two'}
              </button>
            </div>
          </div>
        </div>

        <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-between gap-3">
          <span className="text-xs text-slate-600">
            {mergeCheckedCount} duplicate group(s) selected
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setMergeModalOpen(false)}
              className={btnSecondaryCls}
            >
              Close
            </button>
            {duplicateCategoryGroups.length > 0 ? (
              <button
                type="button"
                disabled={mergingCats || mergeCheckedCount === 0}
                onClick={() => void handleMergeCheckedDuplicates()}
                className={btnPrimaryCls}
              >
                <Check className="w-4 h-4" />
                {mergingCats
                  ? 'Merging Categories...'
                  : `Merge ${mergeCheckedCount} Duplicate Group(s)`}
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  ) : null;

  // ==================== RENDER DEPARTMENTS ====================
  if (activeTab === 'masters_departments') {
    const isStore = data.workspace.mode === 'CENTRAL_STORE';
    return (
      <div>
        {confirmDialog}
        <SectionHeader
          title={isStore ? 'Internal Stores Master' : 'Departments Master'}
          subtitle="Create departments or branch stores used in Stock Out, Purchase Entry, and Recipes."
        />
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <form
            onSubmit={handleSaveDepartment}
            className="bg-white border border-slate-200 rounded-lg p-5 h-fit space-y-4"
          >
            <h2 className="text-sm font-semibold text-slate-900">
              {editingDeptId ? 'Edit Department / Store' : 'Create Department / Store'}
            </h2>
            <div>
              <label className={labelCls}>Name *</label>
              <input
                type="text"
                className={inputCls}
                value={deptName}
                onChange={(e) => setDeptName(e.target.value)}
                placeholder={isStore ? 'e.g. JUBILEE HILLS BRANCH' : 'e.g. INDIAN KITCHEN'}
                maxLength={120}
              />
            </div>
            <div className="flex gap-2">
              <button type="submit" disabled={savingDept} className={btnPrimaryCls}>
                <Plus className="w-4 h-4" />
                {editingDeptId ? 'Update' : 'Create'}
              </button>
              {editingDeptId ? (
                <button
                  type="button"
                  onClick={() => {
                    setEditingDeptId(null);
                    setDeptName('');
                  }}
                  className={btnSecondaryCls}
                >
                  Cancel
                </button>
              ) : null}
            </div>
          </form>

          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
              <span className="text-sm font-semibold text-slate-900">
                Registered ({sortedDepts.length})
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Name</th>
                    <th className="px-4 py-2.5 font-semibold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {sortedDepts.map((d) => (
                    <tr key={d.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5 font-medium text-slate-800">{d.name}</td>
                      <td className="px-4 py-2.5 text-right space-x-2">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingDeptId(d.id);
                            setDeptName(d.name);
                          }}
                          className="text-xs font-medium text-teal-700 hover:underline cursor-pointer"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            requestDelete('Delete Department', 'departments', d.id, d.name)
                          }
                          className="text-xs font-medium text-red-600 hover:underline cursor-pointer"
                        >
                          Delete
                        </button>
                      </td>
                    </tr>
                  ))}
                  {!sortedDepts.length ? (
                    <tr>
                      <td colSpan={2} className="px-4 py-8 text-center text-slate-400">
                        No departments yet. Create your first department on the left.
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ==================== RENDER CATEGORIES ====================
  if (activeTab === 'masters_categories') {
    return (
      <div className="space-y-6">
        {confirmDialog}
        {mergeDuplicatesModal}
        <SectionHeader
          title="Category & Sub-Category Master"
          subtitle="3 Main Groups: Perishable, Provision, and Expenses — zero impact on FIFO stock or batch rates."
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={seedingTax}
                onClick={() => void handleStandardizeAllCategoriesAndItems()}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-teal-700 rounded-md hover:bg-teal-800 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
              >
                <Sparkles className="w-4 h-4" />
                {seedingTax ? 'Standardizing...' : 'Standardize All Categories (Zero FIFO Change)'}
              </button>
              <button
                type="button"
                onClick={openMergeModal}
                className={`${
                  duplicateCategoryGroups.length > 0
                    ? 'inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-amber-600 rounded-md hover:bg-amber-700 cursor-pointer'
                    : btnSecondaryCls
                } whitespace-nowrap shrink-0`}
              >
                <Layers className="w-4 h-4" />
                {duplicateCategoryGroups.length > 0
                  ? `Merge Duplicates (${duplicateCategoryGroups.length})`
                  : 'Merge Categories'}
              </button>
              <button
                type="button"
                disabled={seedingTax}
                onClick={() => void handleSeedStandardTaxonomy()}
                className={`${btnSecondaryCls} whitespace-nowrap shrink-0`}
              >
                Load Standard Categories
              </button>
            </div>
          }
        />

        {duplicateCategoryGroups.length > 0 ? (
          <div className="bg-amber-50 border border-amber-300 rounded-lg px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-xs text-amber-950 space-y-0.5">
              <div className="font-bold flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
                Found {duplicateCategoryGroups.length} Legacy / Duplicate Categor
                {duplicateCategoryGroups.length === 1 ? 'y' : 'ies'}!
              </div>
              <p className="text-amber-900">
                Groups:{' '}
                <strong>
                  {duplicateCategoryGroups
                    .slice(0, 4)
                    .map((g) => g.members.map((m) => m.name).join(' + '))
                    .join(' · ')}
                  {duplicateCategoryGroups.length > 4
                    ? ` (+${duplicateCategoryGroups.length - 4} more)`
                    : ''}
                </strong>
                . Click &quot;Standardize All Categories (Zero FIFO Change)&quot; to cleanly align Perishable, Provision &amp; Expenses without changing any FIFO stock.
              </p>
            </div>
            <button
              type="button"
              onClick={openMergeModal}
              className="px-3.5 py-2 text-xs font-semibold text-white bg-amber-600 rounded-md hover:bg-amber-700 whitespace-nowrap shrink-0 cursor-pointer"
            >
              Review &amp; Merge Duplicates
            </button>
          </div>
        ) : null}

        {/* Standard Perishable, Provision & Expenses Guide */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {STANDARD_HOTEL_TAXONOMY.map((grp) => {
            const borderTone =
              grp.primaryName === 'PERISHABLE'
                ? 'border-emerald-200 bg-emerald-50/50'
                : grp.primaryName === 'EXPENSES'
                ? 'border-rose-200 bg-rose-50/50'
                : 'border-amber-200 bg-amber-50/50';
            const titleTone =
              grp.primaryName === 'PERISHABLE'
                ? 'text-emerald-900'
                : grp.primaryName === 'EXPENSES'
                ? 'text-rose-900'
                : 'text-amber-900';
            return (
              <div key={grp.primaryName} className={`border rounded-lg p-4 space-y-2 ${borderTone}`}>
                <div className={`text-xs font-bold uppercase tracking-wider ${titleTone}`}>
                  {grp.primaryName}
                </div>
                <p className="text-[11px] text-slate-600 leading-relaxed">{grp.description}</p>
                <div className="space-y-1 pt-1 border-t border-slate-200/70">
                  {grp.subCategories.map((sub) => (
                    <div key={sub.name} className="text-[11px] leading-snug">
                      <span className="font-semibold text-slate-800">{sub.name}:</span>{' '}
                      <span className="text-slate-600">{sub.examples}</span>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <form
            onSubmit={handleSaveCategory}
            className="bg-white border border-slate-200 rounded-lg p-5 h-fit space-y-4"
          >
            <h2 className="text-sm font-semibold text-slate-900">
              {editingCatId ? 'Edit Category / Sub-Category' : 'Create Category / Sub-Category'}
            </h2>
            <div>
              <label className={labelCls}>Main / Primary Category (Level 1)</label>
              <select
                className={selectCls}
                value={catParent}
                onChange={(e) => {
                  const p = e.target.value;
                  setCatParent(p);
                  if (p) {
                    setCatNature(
                      classifyItemNature({ category: p }, p, data.categories)
                    );
                  }
                }}
              >
                <option value="">Primary Top-Level Category (None)</option>
                {primaryCategoryNames.map((pName) => (
                  <option key={pName} value={pName}>
                    Under: {pName}
                  </option>
                ))}
              </select>
              <p className="text-[11px] text-slate-500 mt-1">
                Leave empty for Level 1 (e.g. PERISHABLE), or pick a parent to create a Level 2 Sub-Category.
              </p>
            </div>
            <div>
              <label className={labelCls}>Category / Sub-Category Name *</label>
              <input
                type="text"
                className={inputCls}
                value={catName}
                onChange={(e) => setCatName(e.target.value)}
                placeholder="e.g. VEGETABLES, SEA FOODS, SPICES & MASALAS"
                maxLength={120}
              />
            </div>
            <div>
              <label className={labelCls}>Item Classification *</label>
              <select
                className={selectCls}
                value={catNature}
                onChange={(e) => setCatNature(e.target.value as '' | ItemNature)}
              >
                <option value="">
                  Auto ({itemNatureLabel(
                    classifyItemNature({ category: catParent || catName, subCategory: catParent ? catName : '' }, catParent, data.categories),
                    { category: catParent || catName, subCategory: catParent ? catName : '', categoriesMaster: data.categories }
                  )})
                </option>
                <option value="PERISHABLE">Perishable (Poultry, Meat, Sea Food, Cheese &amp; Frozen, Veg, Fruits)</option>
                <option value="DRY_GROCERY">Provision — Food &amp; Bev (Grocery, Beverages)</option>
                <option value="GENERAL">Provision General Store (HK, Stationery, Packaging) / Expenses (Gas, Ice, Charcoal, Charges)</option>
              </select>
            </div>
            <div className="flex gap-2">
              <button type="submit" disabled={savingCat} className={btnPrimaryCls}>
                <Plus className="w-4 h-4" />
                {editingCatId ? 'Update' : 'Create'}
              </button>
              {editingCatId ? (
                <button
                  type="button"
                  onClick={resetCatForm}
                  className={btnSecondaryCls}
                >
                  Cancel
                </button>
              ) : null}
            </div>
          </form>

          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200">
              <span className="text-sm font-semibold text-slate-900">
                Categories &amp; Sub-Categories ({sortedCats.length})
              </span>
            </div>
            <div className="overflow-x-auto max-h-[560px]">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600 sticky top-0">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Category / Sub-Category Name</th>
                    <th className="px-4 py-2.5 font-semibold">Main Category</th>
                    <th className="px-4 py-2.5 font-semibold">Nature</th>
                    <th className="px-4 py-2.5 font-semibold text-right">Items</th>
                    <th className="px-4 py-2.5 font-semibold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {sortedCats.map((c) => {
                    const isPrimary = !c.parentCategory;
                    const count = data.items.filter((i) =>
                      isPrimary
                        ? normKey(i.category) === normKey(c.name)
                        : normKey(i.subCategory || '') === normKey(c.name) ||
                          (!i.subCategory && normKey(i.category) === normKey(c.name))
                    ).length;
                    const nat = classifyItemNature(
                      {
                        category: c.parentCategory || c.name,
                        subCategory: c.parentCategory ? c.name : '',
                        itemNature: c.itemNature,
                      },
                      c.parentCategory,
                      data.categories
                    );
                    const isExpCat = isExpenseCategoryName(
                      c.parentCategory || c.name,
                      data.categories,
                      c.parentCategory ? c.name : ''
                    );
                    const natCls =
                      nat === 'PERISHABLE'
                        ? 'text-emerald-800 bg-emerald-50 border-emerald-200'
                        : nat === 'GENERAL'
                        ? isExpCat
                          ? 'text-rose-800 bg-rose-50 border-rose-200'
                          : 'text-indigo-800 bg-indigo-50 border-indigo-200'
                        : 'text-amber-800 bg-amber-50 border-amber-200';
                    return (
                      <tr key={c.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-2.5 font-medium text-slate-800">{c.name}</td>
                        <td className="px-4 py-2.5 text-xs text-slate-600">
                          {c.parentCategory ? (
                            <span className="font-semibold text-slate-700">{c.parentCategory}</span>
                          ) : (
                            <span className="text-teal-700 font-semibold">Main Category (Level 1)</span>
                          )}
                        </td>
                        <td className="px-4 py-2.5">
                          <select
                            aria-label={`Classification for ${c.name}`}
                            value={nat}
                            onChange={(e) =>
                              void handleQuickUpdateCategoryNature(
                                c.id,
                                c.name,
                                c.parentCategory || '',
                                e.target.value as ItemNature
                              )
                            }
                            className={`px-2 py-0.5 text-[11px] font-semibold border rounded cursor-pointer ${natCls}`}
                          >
                            <option value="PERISHABLE">Perishable</option>
                            <option value="DRY_GROCERY">Provision (Food &amp; Bev)</option>
                            <option value="GENERAL">{isExpCat ? 'Expenses' : 'Provision (General Store)'}</option>
                          </select>
                        </td>
                        <td className="px-4 py-2.5 text-right num text-slate-600">{count}</td>
                        <td className="px-4 py-2.5 text-right whitespace-nowrap space-x-2">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingCatId(c.id);
                              setCatName(c.name);
                              setCatParent(c.parentCategory || '');
                              setCatNature(c.itemNature || '');
                            }}
                            className="text-xs font-medium text-teal-700 hover:underline cursor-pointer"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              requestDelete('Delete Category', 'categories', c.id, c.name)
                            }
                            className="text-xs font-medium text-red-600 hover:underline cursor-pointer"
                          >
                            Delete
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                  {!sortedCats.length ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-8 text-center text-slate-400">
                        No categories found. Click &quot;Load Standard 2-Level Categories&quot; above to seed Perishable &amp; Provisions categories.
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ==================== RENDER VENDORS ====================
  if (activeTab === 'masters_vendors') {
    const ledgerInvoices = selectedLedgerVendor
      ? vendorInvoiceGroups(data, selectedLedgerVendor)
      : [];
    const ledgerPayments = selectedLedgerVendor
      ? data.vendorTransactions.filter(
          (t) => normKey(t.vendor) === normKey(selectedLedgerVendor)
        )
      : [];

    return (
      <div>
        {confirmDialog}
        <SectionHeader
          title="Vendor Master & Ledger"
          subtitle="Create suppliers, assign supplied categories, set opening balance as-on date, and inspect full vendor ledgers."
        />
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
          <form
            onSubmit={handleSaveVendor}
            className="bg-white border border-slate-200 rounded-lg p-5 h-fit space-y-4"
          >
            <h2 className="text-sm font-semibold text-slate-900">
              {editingVendorId ? 'Edit Vendor' : 'Create New Vendor'}
            </h2>
            <div>
              <label className={labelCls}>Vendor Name *</label>
              <input
                type="text"
                className={inputCls}
                value={vName}
                onChange={(e) => setVName(e.target.value)}
                placeholder="e.g. SRI VENKATESWARA TRADERS"
                maxLength={160}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Phone / WhatsApp</label>
                <input
                  type="text"
                  className={inputCls}
                  value={vPhone}
                  onChange={(e) => setVPhone(e.target.value)}
                  placeholder="98480..."
                  maxLength={40}
                />
              </div>
              <div>
                <label className={labelCls}>Email (For PO Dispatch)</label>
                <input
                  type="email"
                  className={inputCls}
                  value={vEmail}
                  onChange={(e) => setVEmail(e.target.value)}
                  placeholder="orders@vendor.com"
                  maxLength={160}
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Opening Balance (₹)</label>
                <input
                  type="number"
                  step="0.01"
                  className={`${inputCls} num`}
                  value={vOpenBal}
                  onChange={(e) => setVOpenBal(e.target.value)}
                />
              </div>
              <div>
                <label className={labelCls}>Opening Balance As-On Date</label>
                <input
                  type="date"
                  className={inputCls}
                  value={vOpenDate}
                  onChange={(e) => setVOpenDate(e.target.value)}
                />
              </div>
            </div>
            <div>
              <label className={labelCls}>Supplied Categories (filters items in Purchase Entry)</label>
              <div className="max-h-48 overflow-y-auto border border-slate-200 rounded-md p-2 space-y-2 bg-slate-50/50">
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
                      {groupCats.map((c) => {
                        const checked = vCats.some((x) => normKey(x) === normKey(c.name));
                        return (
                          <label
                            key={c.id}
                            className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer py-0.5"
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  setVCats((prev) => Array.from(new Set([...prev, c.name])));
                                } else {
                                  setVCats((prev) => prev.filter((x) => normKey(x) !== normKey(c.name)));
                                }
                              }}
                            />
                            <span>{c.name}</span>
                          </label>
                        );
                      })}
                    </div>
                  );
                })}
                {!sortedCats.length ? (
                  <span className="text-xs text-slate-400">Create Item Categories first.</span>
                ) : null}
              </div>
            </div>
            <div className="flex gap-2">
              <button type="submit" disabled={savingVendor} className={btnPrimaryCls}>
                <Plus className="w-4 h-4" />
                {editingVendorId ? 'Save Changes' : 'Create Vendor'}
              </button>
              {editingVendorId ? (
                <button type="button" onClick={resetVendorForm} className={btnSecondaryCls}>
                  Cancel
                </button>
              ) : null}
            </div>
          </form>

          <div className="xl:col-span-2 space-y-6">
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <span className="text-sm font-semibold text-slate-900">
                  Vendors ({filteredVendors.length})
                </span>
                <div className="relative w-full sm:w-64">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                  <input
                    type="text"
                    className={`${inputCls} pl-9`}
                    value={vendorSearch}
                    onChange={(e) => setVendorSearch(e.target.value)}
                    placeholder="Search vendor, phone, category..."
                  />
                </div>
              </div>
              <div className="overflow-x-auto max-h-[420px]">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600 sticky top-0">
                    <tr>
                      <th className="px-4 py-2.5 font-semibold">Vendor</th>
                      <th className="px-4 py-2.5 font-semibold">Categories</th>
                      <th className="px-4 py-2.5 font-semibold text-right">Opening</th>
                      <th className="px-4 py-2.5 font-semibold text-right">Outstanding</th>
                      <th className="px-4 py-2.5 font-semibold text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredVendors.slice(0, visibleVendorLimit).map((v) => {
                      const out = vendorOutstandingMap.get(normKey(v.name)) || 0;
                      return (
                        <tr key={v.id} className="hover:bg-slate-50/70">
                          <td className="px-4 py-2.5">
                            <div className="font-medium text-slate-900">{v.name}</div>
                            {v.phone || v.email ? (
                              <div className="text-xs text-slate-500 num">
                                {[v.phone, v.email].filter(Boolean).join(' · ')}
                              </div>
                            ) : null}
                          </td>
                          <td className="px-4 py-2.5 text-xs text-slate-600 max-w-[200px] truncate">
                            {(v.categories || []).length ? v.categories!.join(', ') : 'All Categories'}
                          </td>
                          <td className="px-4 py-2.5 text-right num text-slate-600">
                            {formatINR(v.openingBalance)}
                          </td>
                          <td
                            className={`px-4 py-2.5 text-right num font-semibold ${
                              out > 0.01 ? 'text-amber-700' : 'text-emerald-700'
                            }`}
                          >
                            {formatINR(out)}
                          </td>
                          <td className="px-4 py-2.5 text-right whitespace-nowrap space-x-2">
                            <button
                              type="button"
                              onClick={() => setSelectedLedgerVendor(v.name)}
                              className="text-xs font-medium text-slate-700 hover:underline cursor-pointer"
                            >
                              Ledger
                            </button>
                            <button
                              type="button"
                              onClick={() => startEditVendor(v)}
                              className="text-xs font-medium text-teal-700 hover:underline cursor-pointer"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                requestDelete('Delete Vendor', 'suppliers', v.id, v.name)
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
              {filteredVendors.length > visibleVendorLimit ? (
                <div className="px-4 py-2.5 border-t border-slate-200 bg-slate-50 flex items-center justify-between text-xs text-slate-600">
                  <span>
                    Showing {Math.min(visibleVendorLimit, filteredVendors.length)} of {filteredVendors.length} vendors
                  </span>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => setVisibleVendorLimit((n) => n + 120)}
                      className="font-semibold text-teal-700 hover:underline cursor-pointer"
                    >
                      Show More (+120)
                    </button>
                    <button
                      type="button"
                      onClick={() => setVisibleVendorLimit(filteredVendors.length)}
                      className="font-medium text-slate-600 hover:underline cursor-pointer"
                    >
                      Show All
                    </button>
                  </div>
                </div>
              ) : null}
            </div>

            {selectedLedgerVendor ? (
              <div className="bg-white border border-slate-200 rounded-lg p-4">
                <div className="flex items-center justify-between border-b border-slate-100 pb-3 mb-3">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">
                      Ledger · {selectedLedgerVendor}
                    </h3>
                    <p className="text-xs text-slate-500">
                      Current Outstanding:{' '}
                      <span className="num font-semibold text-slate-900">
                        {formatINR(vendorOutstanding(selectedLedgerVendor, data))}
                      </span>
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedLedgerVendor('')}
                    className="text-xs text-slate-500 hover:text-slate-800"
                  >
                    Close
                  </button>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                  <div>
                    <div className="font-semibold text-slate-700 mb-2">
                      Invoices ({ledgerInvoices.length})
                    </div>
                    <div className="max-h-48 overflow-y-auto border border-slate-200 rounded">
                      <table className="w-full text-left">
                        <thead className="bg-slate-50 border-b border-slate-200">
                          <tr>
                            <th className="px-2.5 py-1.5">Date</th>
                            <th className="px-2.5 py-1.5">Invoice / GRN</th>
                            <th className="px-2.5 py-1.5">Mode</th>
                            <th className="px-2.5 py-1.5 text-right">Total</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {ledgerInvoices.map((inv, idx) => (
                            <tr key={idx}>
                              <td className="px-2.5 py-1.5 num">{inv.dt}</td>
                              <td className="px-2.5 py-1.5">
                                {inv.invoice} {inv.grnNo ? `· ${inv.grnNo}` : ''}
                              </td>
                              <td className="px-2.5 py-1.5">{inv.purchaseType}</td>
                              <td className="px-2.5 py-1.5 text-right num">
                                {formatINR(inv.total)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                  <div>
                    <div className="font-semibold text-slate-700 mb-2">
                      Payments ({ledgerPayments.length})
                    </div>
                    <div className="max-h-48 overflow-y-auto border border-slate-200 rounded">
                      <table className="w-full text-left">
                        <thead className="bg-slate-50 border-b border-slate-200">
                          <tr>
                            <th className="px-2.5 py-1.5">Date</th>
                            <th className="px-2.5 py-1.5">Reference</th>
                            <th className="px-2.5 py-1.5 text-right">Amount</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {ledgerPayments.map((p) => (
                            <tr key={p.id}>
                              <td className="px-2.5 py-1.5 num">{p.dt}</td>
                              <td className="px-2.5 py-1.5">{p.reference || p.note || 'Payment'}</td>
                              <td className="px-2.5 py-1.5 text-right num font-medium text-emerald-700">
                                {formatINR(p.amount)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  // ==================== RENDER ITEM MASTER & VARIATIONS ====================
  if (activeTab === 'masters_items') {
    const allFilteredChecked =
      filteredItems.length > 0 && filteredItems.every((it) => Boolean(selectedItemIds[it.id]));
    const auditCheckedCount = misclassifiedItems.filter((s) => auditChecked[s.item.id]).length;

    return (
      <div className="space-y-6">
        {confirmDialog}
        {mergeDuplicatesModal}
        <SectionHeader
          title="Item Master & Brand Variations"
          subtitle="Create inventory items with 2-level Categories (Perishable vs Provisions / Grocery), Purchase UOM, GST %, and Minimum Stock alerts."
          actions={
            <div className="flex flex-wrap items-center gap-2">
              {duplicateCategoryGroups.length > 0 || misclassifiedItems.length > 0 ? (
                <button
                  type="button"
                  disabled={seedingTax}
                  onClick={() => void handleStandardizeAllCategoriesAndItems()}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-teal-700 rounded-md hover:bg-teal-800 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                >
                  <Sparkles className="w-4 h-4" />
                  {seedingTax ? 'Standardizing...' : 'Standardize Categories (Zero FIFO Change)'}
                </button>
              ) : null}
              {duplicateCategoryGroups.length > 0 ? (
                <button
                  type="button"
                  onClick={openMergeModal}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-amber-600 rounded-md hover:bg-amber-700 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Layers className="w-4 h-4" />
                  Merge Duplicate Categories ({duplicateCategoryGroups.length})
                </button>
              ) : null}
              <button
                type="button"
                onClick={openAuditModal}
                className={`${
                  misclassifiedItems.length > 0 ? btnPrimaryCls : btnSecondaryCls
                } whitespace-nowrap shrink-0`}
              >
                <AlertTriangle className="w-4 h-4" />
                {misclassifiedItems.length > 0
                  ? `Audit & Fix Wrong Categories (${misclassifiedItems.length})`
                  : 'Audit Categories (All OK)'}
              </button>
            </div>
          }
        />
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
          <form
            onSubmit={handleSaveItem}
            className="bg-white border border-slate-200 rounded-lg p-5 h-fit space-y-3.5"
          >
            <h2 className="text-sm font-semibold text-slate-900">
              {editingItemId ? 'Edit Item Master' : 'Create New Item'}
            </h2>
            <div>
              <label className={labelCls}>Item Name *</label>
              <input
                type="text"
                className={inputCls}
                value={iName}
                onChange={(e) => setIName(e.target.value)}
                placeholder="e.g. BASMATI RICE"
                maxLength={180}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Category (Main) *</label>
                <select
                  className={selectCls}
                  value={iCategory}
                  onChange={(e) => {
                    const nextMain = e.target.value;
                    setICategory(nextMain);
                    const nextSubs = subCategoryOptionsFor(nextMain);
                    setISubCategory(nextSubs[0] || '');
                  }}
                >
                  <option value="">Select Main Category</option>
                  {primaryCategoryNames.map((pName) => (
                    <option key={pName} value={pName}>
                      {pName}
                    </option>
                  ))}
                  {iCategory && !primaryCategoryNames.some((p) => normKey(p) === normKey(iCategory)) ? (
                    <option value={iCategory}>{iCategory} (Legacy)</option>
                  ) : null}
                </select>
              </div>
              <div>
                <label className={labelCls}>Sub-Category *</label>
                <select
                  className={selectCls}
                  value={subCategorySuggestions.some((sc) => normKey(sc) === normKey(iSubCategory)) ? iSubCategory : iSubCategory ? '__CUSTOM__' : ''}
                  onChange={(e) => {
                    if (e.target.value === '__CUSTOM__') {
                      setISubCategory('');
                    } else {
                      setISubCategory(e.target.value);
                    }
                  }}
                >
                  <option value="">Select Sub-Category</option>
                  {subCategorySuggestions.map((sc) => (
                    <option key={sc} value={sc}>
                      {sc}
                    </option>
                  ))}
                  <option value="__CUSTOM__">+ Custom Sub-Category...</option>
                </select>
                {!subCategorySuggestions.some((sc) => normKey(sc) === normKey(iSubCategory)) && (
                  <input
                    type="text"
                    className={`${inputCls} mt-1.5`}
                    value={iSubCategory}
                    onChange={(e) => setISubCategory(e.target.value)}
                    placeholder="Type custom Sub-Category (e.g. POULTRY)"
                    maxLength={120}
                  />
                )}
              </div>
            </div>
            <div>
              <label className={labelCls}>Default Brand (Optional)</label>
              <input
                type="text"
                className={inputCls}
                value={iBrand}
                onChange={(e) => setIBrand(e.target.value)}
                placeholder="e.g. AMUL (or leave blank if any)"
                maxLength={120}
              />
            </div>
            <div>
              <label className={labelCls}>Multiple Allowed Brands (for this single item)</label>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  className={inputCls}
                  value={iBrandInput}
                  onChange={(e) => setIBrandInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ',') {
                      e.preventDefault();
                      const tokens = parseBrandTokens(iBrandInput);
                      if (tokens.length) {
                        setIBrands((prev) => parseBrandTokens('', [...prev, ...tokens]));
                        setIBrandInput('');
                      }
                    }
                  }}
                  placeholder="Add brand e.g. MILKY MIST, AMUL..."
                  maxLength={120}
                />
                <button
                  type="button"
                  onClick={() => {
                    const tokens = parseBrandTokens(iBrandInput);
                    if (!tokens.length) return;
                    setIBrands((prev) => parseBrandTokens('', [...prev, ...tokens]));
                    setIBrandInput('');
                  }}
                  className={`${btnSecondaryCls} shrink-0`}
                >
                  <Plus className="w-3.5 h-3.5" /> Add
                </button>
              </div>
              {iBrands.length > 0 ? (
                <div className="flex flex-wrap gap-1.5 mt-1.5">
                  {iBrands.map((b) => (
                    <span
                      key={b}
                      className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium bg-indigo-50 border border-indigo-200 text-indigo-900 rounded"
                    >
                      {b}
                      <button
                        type="button"
                        onClick={() =>
                          setIBrands((prev) => prev.filter((x) => normKey(x) !== normKey(b)))
                        }
                        className="text-indigo-500 hover:text-red-600 cursor-pointer"
                        title={`Remove ${b}`}
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                </div>
              ) : (
                <p className="text-[11px] text-slate-400 mt-1">
                  Keep 1 item (e.g. FRESH CREAM) and list all brands here — new GRN brands auto-add too.
                </p>
              )}
            </div>
            <div className="grid grid-cols-3 gap-2.5">
              <div>
                <label className={labelCls}>Purchase UOM</label>
                <select
                  className={selectCls}
                  value={iPackSize}
                  onChange={(e) => setIPackSize(e.target.value)}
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
                  value={iPackQty}
                  onChange={(e) => setIPackQty(e.target.value)}
                />
              </div>
              <div>
                <label className={labelCls}>Stock Base UOM *</label>
                <select
                  className={selectCls}
                  value={iUom}
                  onChange={(e) => {
                    setIUom(e.target.value);
                    setIPackCapUom(e.target.value);
                    setIMinStockUnit(e.target.value);
                  }}
                >
                  {UOM_OPTIONS.map((u) => (
                    <option key={u} value={u}>
                      {u}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="text-xs text-teal-800 bg-teal-50/70 border border-teal-100 rounded px-2.5 py-1.5">
              Conversion: <span className="font-semibold num">1 {iPackSize} = {iPackQty || 1} {iPackCapUom || iUom}</span> (Stock tracked in {iUom})
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className={labelCls}>HSN Code</label>
                <input
                  type="text"
                  className={`${inputCls} num`}
                  value={iHsnCode}
                  onChange={(e) => setIHsnCode(e.target.value)}
                  placeholder="e.g. 1006"
                  maxLength={30}
                />
              </div>
              <div>
                <label className={labelCls}>GST %</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  max="100"
                  className={`${inputCls} num`}
                  value={iGst}
                  onChange={(e) => setIGst(e.target.value)}
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className={labelCls}>Min Stock</label>
                <input
                  type="number"
                  step="any"
                  min="0"
                  className={`${inputCls} num`}
                  value={iMinStock}
                  onChange={(e) => setIMinStock(e.target.value)}
                />
              </div>
              <div>
                <label className={labelCls}>Department</label>
                <select
                  className={selectCls}
                  value={iDept}
                  onChange={(e) => setIDept(e.target.value)}
                >
                  <option value="">Any / Shared</option>
                  {sortedDepts.map((d) => (
                    <option key={d.id} value={d.name}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div>
              <label className={labelCls}>Requisition / PO Classification</label>
              <select
                className={selectCls}
                value={iNature}
                onChange={(e) => setINature(e.target.value as '' | ItemNature)}
              >
                <option value="">
                  Auto from Category ({itemNatureLabel(
                    classifyItemNature({ category: iCategory, subCategory: iSubCategory }, undefined, data.categories),
                    { category: iCategory, subCategory: iSubCategory, categoriesMaster: data.categories }
                  )})
                </option>
                <option value="PERISHABLE">Perishable (Poultry, Meat, Sea Food, Cheese &amp; Frozen, Veg, Fruits)</option>
                <option value="DRY_GROCERY">Provision — Food &amp; Bev (Grocery, Beverages)</option>
                <option value="GENERAL">Provision General Store (HK, Stationery, Packaging) / Expenses (Gas, Ice, Charcoal, Charges)</option>
              </select>
            </div>
            {sortedVendors.length > 0 ? (
              <div>
                <label className={labelCls}>
                  Assign to Vendor(s) ({iAssignVendors.length} selected)
                </label>
                <div className="max-h-24 overflow-y-auto border border-slate-200 rounded-md p-2 bg-slate-50/70 grid grid-cols-2 gap-1.5">
                  {sortedVendors.map((v) => {
                    const checked = iAssignVendors.includes(v.name);
                    return (
                      <label
                        key={v.id}
                        className="flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer truncate"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setIAssignVendors((prev) =>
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
            <div className="flex gap-2 pt-1">
              <button type="submit" disabled={savingItem} className={btnPrimaryCls}>
                <Plus className="w-4 h-4" />
                {editingItemId ? 'Update Item' : 'Create Item'}
              </button>
              {editingItemId ? (
                <button type="button" onClick={resetItemForm} className={btnSecondaryCls}>
                  Cancel
                </button>
              ) : null}
            </div>
          </form>

          <div className="xl:col-span-2 bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex flex-col gap-2.5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <span className="text-sm font-semibold text-slate-900">
                  Items ({filteredItems.length})
                </span>
                <div className="flex flex-wrap gap-2">
                  <select
                    className={`${selectCls} w-44`}
                    value={itemNatureFilter}
                    onChange={(e) => setItemNatureFilter(e.target.value as 'ALL' | ItemNature)}
                  >
                    <option value="ALL">All Types (Nature)</option>
                    <option value="PERISHABLE">Perishable Only</option>
                    <option value="DRY_GROCERY">Provision (Food &amp; Bev)</option>
                    <option value="GENERAL">General Store &amp; Expenses</option>
                  </select>
                  <select
                    className={`${selectCls} w-48`}
                    value={itemCatFilter}
                    onChange={(e) => setItemCatFilter(e.target.value)}
                  >
                    <option value="ALL">All Categories</option>
                    <optgroup label="Main Categories">
                      {primaryCategoryNames.map((pName) => (
                        <option key={`flt_main_${pName}`} value={pName}>
                          {pName}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="Sub-Categories">
                      {allSubCategoryNames.map((sc) => (
                        <option key={`flt_sub_${sc}`} value={sc}>
                          {sc}
                        </option>
                      ))}
                    </optgroup>
                  </select>
                  <div className="relative w-52">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                    <input
                      type="text"
                      className={`${inputCls} pl-9`}
                      value={itemSearch}
                      onChange={(e) => setItemSearch(e.target.value)}
                      placeholder="Search item, category..."
                    />
                  </div>
                </div>
              </div>

              {selectedItemCount > 0 ? (
                <div className="bg-amber-50 border border-amber-200 rounded-md p-2.5 flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold text-amber-900 mr-1">
                    {selectedItemCount} selected:
                  </span>
                  <select
                    className={`${selectCls} w-40 text-xs py-1`}
                    value={bulkCategory}
                    onChange={(e) => {
                      const nextMain = e.target.value;
                      setBulkCategory(nextMain);
                      const subs = subCategoryOptionsFor(nextMain);
                      if (bulkSubCategory && !subs.some((s) => normKey(s) === normKey(bulkSubCategory))) {
                        setBulkSubCategory(subs[0] || '');
                      }
                    }}
                  >
                    <option value="">Keep Main Category</option>
                    {primaryCategoryNames.map((pName) => (
                      <option key={`prim_${pName}`} value={pName}>
                        {pName}
                      </option>
                    ))}
                  </select>
                  <select
                    className={`${selectCls} w-44 text-xs py-1`}
                    value={bulkSubCategory}
                    onChange={(e) => setBulkSubCategory(e.target.value)}
                  >
                    <option value="">Keep Sub-Category</option>
                    {bulkSubCategorySuggestions.map((sc) => (
                      <option key={`bulk_sc_${sc}`} value={sc}>
                        {sc}
                      </option>
                    ))}
                  </select>
                  <select
                    className={`${selectCls} w-44 text-xs py-1`}
                    value={bulkNature}
                    onChange={(e) => setBulkNature(e.target.value as '' | ItemNature)}
                  >
                    <option value="">Auto Nature</option>
                    <option value="DRY_GROCERY">Provision (Food &amp; Bev)</option>
                    <option value="PERISHABLE">Perishable</option>
                    <option value="GENERAL">General Store / Expenses</option>
                  </select>
                  <button
                    type="button"
                    disabled={bulkUpdating}
                    onClick={() => void handleBulkApplyItems()}
                    className={`${btnPrimaryCls} py-1 px-3 text-xs`}
                  >
                    <Check className="w-3.5 h-3.5" />
                    {bulkUpdating ? 'Saving...' : `Apply to ${selectedItemCount}`}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedItemIds({})}
                    className="text-xs text-slate-600 hover:underline ml-auto cursor-pointer"
                  >
                    Clear Selection
                  </button>
                </div>
              ) : null}
            </div>

            <div className="overflow-x-auto max-h-[500px]">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600 sticky top-0">
                  <tr>
                    <th className="px-3 py-2.5 w-8">
                      <input
                        type="checkbox"
                        title="Select all visible items for bulk category update"
                        checked={allFilteredChecked}
                        onChange={(e) => {
                          const next: Record<string, boolean> = { ...selectedItemIds };
                          for (const it of filteredItems) {
                            if (e.target.checked) next[it.id] = true;
                            else delete next[it.id];
                          }
                          setSelectedItemIds(next);
                        }}
                      />
                    </th>
                    <th className="px-3 py-2.5 font-semibold">Item Name</th>
                    <th className="px-3 py-2.5 font-semibold">Category</th>
                    <th className="px-3 py-2.5 font-semibold">HSN</th>
                    <th className="px-3 py-2.5 font-semibold">Pack / Conversion</th>
                    <th className="px-3 py-2.5 font-semibold text-right">GST</th>
                    <th className="px-3 py-2.5 font-semibold text-right">Min Stock</th>
                    <th className="px-3 py-2.5 font-semibold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {visibleItems.map((it) => (
                    <tr key={it.id} className="hover:bg-slate-50/70">
                      <td className="px-3 py-2.5">
                        <input
                          type="checkbox"
                          checked={Boolean(selectedItemIds[it.id])}
                          onChange={(e) =>
                            setSelectedItemIds((prev) => ({
                              ...prev,
                              [it.id]: e.target.checked,
                            }))
                          }
                        />
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="font-medium text-slate-900">{it.name}</div>
                        {(() => {
                          const allBrands = itemBrandsMap.get(normKey(it.name)) || [];
                          if (!allBrands.length) return null;
                          return (
                            <div className="flex flex-wrap gap-1 mt-0.5">
                              {allBrands.map((b) => (
                                <span
                                  key={b}
                                  className="px-1.5 py-0.5 text-[10px] font-medium rounded bg-indigo-50 border border-indigo-100 text-indigo-800"
                                >
                                  {b}
                                </span>
                              ))}
                            </div>
                          );
                        })()}
                      </td>
                      <td className="px-3 py-2.5 text-slate-600">
                        <div className="font-semibold text-slate-800">{it.category}</div>
                        {it.subCategory ? (
                          <div className="text-[11px] text-slate-600">Sub: {it.subCategory}</div>
                        ) : null}
                        {(() => {
                          const nat = classifyItemNature(it, undefined, data.categories);
                          const isExpIt =
                            nat === 'GENERAL' &&
                            isExpenseCategoryName(it.category, data.categories, it.subCategory);
                          const badgeCls =
                            nat === 'PERISHABLE'
                              ? 'text-emerald-800 bg-emerald-50 border-emerald-200'
                              : nat === 'GENERAL'
                              ? isExpIt
                                ? 'text-rose-800 bg-rose-50 border-rose-200'
                                : 'text-indigo-800 bg-indigo-50 border-indigo-200'
                              : 'text-amber-800 bg-amber-50 border-amber-200';
                          return (
                            <span
                              className={`inline-block mt-0.5 px-1.5 py-0.5 text-[10px] font-semibold border rounded ${badgeCls}`}
                            >
                              {itemNatureLabel(nat, {
                                category: it.category,
                                subCategory: it.subCategory,
                                categoriesMaster: data.categories,
                              })}
                            </span>
                          );
                        })()}
                      </td>
                      <td className="px-3 py-2.5 text-xs text-slate-600 num">
                        {it.hsnCode || '-'}
                      </td>
                      <td className="px-3 py-2.5 text-xs text-slate-700 num">
                        1 {it.packSize} = {formatQty(it.packQty)} {it.uom}
                      </td>
                      <td className="px-3 py-2.5 text-right num">{it.gst}%</td>
                      <td className="px-3 py-2.5 text-right num">
                        {formatQty(it.minStock)} {it.minStockUnit || it.uom}
                      </td>
                      <td className="px-3 py-2.5 text-right whitespace-nowrap space-x-2">
                        <button
                          type="button"
                          onClick={() => startEditItem(it)}
                          className="text-xs font-medium text-teal-700 hover:underline cursor-pointer"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            requestDelete('Delete Item', 'items', it.id, it.name)
                          }
                          className="text-xs font-medium text-red-600 hover:underline cursor-pointer"
                        >
                          Delete
                        </button>
                      </td>
                    </tr>
                  ))}
                  {filteredItems.length > visibleItems.length ? (
                    <tr className="bg-slate-50/90">
                      <td colSpan={8} className="px-4 py-2.5 text-center text-xs text-slate-600">
                        Showing <strong>{visibleItems.length}</strong> of <strong>{filteredItems.length}</strong> items.{' '}
                        <button
                          type="button"
                          onClick={() => setVisibleItemLimit((n) => n + 120)}
                          className="ml-2 px-2.5 py-1 rounded border border-teal-600 text-teal-700 font-semibold hover:bg-teal-50 cursor-pointer"
                        >
                          Show 120 More
                        </button>
                        <button
                          type="button"
                          onClick={() => setVisibleItemLimit(filteredItems.length)}
                          className="ml-2 px-2.5 py-1 rounded border border-slate-300 text-slate-700 font-medium hover:bg-slate-100 cursor-pointer"
                        >
                          Show All ({filteredItems.length})
                        </button>
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Smart Item Category & Perishable Audit Modal */}
        {auditModalOpen ? (
          <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
            <div className="bg-white border border-slate-200 rounded-xl shadow-2xl max-w-5xl w-full max-h-[88vh] flex flex-col overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3 bg-slate-50">
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    Category &amp; Perishable Audit ({misclassifiedItems.length} suggestion{misclassifiedItems.length === 1 ? '' : 's'})
                  </h3>
                  <p className="text-xs text-slate-600 mt-0.5">
                    Review Bakery / Gel Color / Dry Grocery / Ghee / Powder / Packing items that appear misclassified, adjust if needed, and fix all checked items in one click.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setAuditModalOpen(false)}
                  className="p-1.5 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="overflow-y-auto flex-1">
                {misclassifiedItems.length === 0 ? (
                  <div className="p-10 text-center text-sm text-slate-500">
                    No obvious Bakery / Gel Color / Ghee / Dry Provision misclassifications detected! You can also select items using the checkboxes in the table above to bulk-move any category or sub-category.
                  </div>
                ) : (
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 sticky top-0">
                      <tr>
                        <th className="px-3 py-2.5 w-8">
                          <input
                            type="checkbox"
                            checked={
                              misclassifiedItems.length > 0 &&
                              auditCheckedCount === misclassifiedItems.length
                            }
                            onChange={(e) => {
                              const next: Record<string, boolean> = {};
                              for (const s of misclassifiedItems) {
                                next[s.item.id] = e.target.checked;
                              }
                              setAuditChecked(next);
                            }}
                          />
                        </th>
                        <th className="px-3 py-2.5 font-semibold">Item &amp; Current</th>
                        <th className="px-3 py-2.5 font-semibold">Why Flagged</th>
                        <th className="px-3 py-2.5 font-semibold">New Category</th>
                        <th className="px-3 py-2.5 font-semibold">New Sub-Category</th>
                        <th className="px-3 py-2.5 font-semibold">New Nature</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {misclassifiedItems.map((s) => {
                        const ed = auditEdits[s.item.id] || {
                          category: s.suggestedCategory,
                          subCategory: s.suggestedSubCategory,
                          nature: s.suggestedNature,
                        };
                        return (
                          <tr key={s.item.id} className="hover:bg-slate-50/60">
                            <td className="px-3 py-2">
                              <input
                                type="checkbox"
                                checked={Boolean(auditChecked[s.item.id])}
                                onChange={(e) =>
                                  setAuditChecked((prev) => ({
                                    ...prev,
                                    [s.item.id]: e.target.checked,
                                  }))
                                }
                              />
                            </td>
                            <td className="px-3 py-2">
                              <div className="font-semibold text-slate-900">{s.item.name}</div>
                              <div className="text-[11px] text-slate-500">
                                Was: {s.item.category}
                                {s.item.subCategory ? ` / ${s.item.subCategory}` : ''} ({itemNatureLabel(s.currentNature, { category: s.item.category, subCategory: s.item.subCategory, categoriesMaster: data.categories })})
                              </div>
                            </td>
                            <td className="px-3 py-2 text-[11px] text-amber-800 max-w-[220px]">
                              {s.reason}
                            </td>
                            <td className="px-3 py-2">
                              <input
                                type="text"
                                className={`${inputCls} py-1 text-xs w-44`}
                                value={ed.category}
                                onChange={(e) =>
                                  setAuditEdits((prev) => ({
                                    ...prev,
                                    [s.item.id]: { ...ed, category: e.target.value },
                                  }))
                                }
                              />
                            </td>
                            <td className="px-3 py-2">
                              <input
                                type="text"
                                className={`${inputCls} py-1 text-xs w-36`}
                                value={ed.subCategory}
                                onChange={(e) =>
                                  setAuditEdits((prev) => ({
                                    ...prev,
                                    [s.item.id]: { ...ed, subCategory: e.target.value },
                                  }))
                                }
                              />
                            </td>
                            <td className="px-3 py-2">
                              <select
                                className={`${selectCls} py-1 text-xs w-40`}
                                value={ed.nature}
                                onChange={(e) =>
                                  setAuditEdits((prev) => ({
                                    ...prev,
                                    [s.item.id]: {
                                      ...ed,
                                      nature: e.target.value as ItemNature,
                                    },
                                  }))
                                }
                              >
                                <option value="DRY_GROCERY">Provision (Food &amp; Bev)</option>
                                <option value="PERISHABLE">Perishable</option>
                                <option value="GENERAL">
                                  {isExpenseCategoryName(ed.category, data.categories, ed.subCategory)
                                    ? 'Expenses'
                                    : 'Provision (General Store)'}
                                </option>
                              </select>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>

              <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-between gap-3">
                <span className="text-xs text-slate-600">
                  {auditCheckedCount} item(s) checked for update
                </span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setAuditModalOpen(false)}
                    className={btnSecondaryCls}
                  >
                    Close
                  </button>
                  {misclassifiedItems.length > 0 ? (
                    <button
                      type="button"
                      disabled={fixingAudit || auditCheckedCount === 0}
                      onClick={() => void handleApplyAuditFixes()}
                      className={btnPrimaryCls}
                    >
                      <Check className="w-4 h-4" />
                      {fixingAudit ? 'Updating...' : `Fix ${auditCheckedCount} Item(s)`}
                    </button>
                  ) : null}
                </div>
              </div>
            </div>
          </div>
        ) : null}

        {/* Item-Vendor Brand Variations */}
        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <h2 className="text-sm font-semibold text-slate-900 mb-3">
            Item-Vendor Brand & Variation Mapping ({data.itemVendors.length})
          </h2>
          <form
            onSubmit={handleSaveItemVendor}
            className="grid grid-cols-1 sm:grid-cols-6 gap-3 items-end mb-4"
          >
            <div className="sm:col-span-2">
              <label className={labelCls}>Item *</label>
              <SearchableItemSelect
                items={sortedItems}
                value={ivItem}
                onSelect={setIvItem}
                placeholder="Type any words to search item..."
              />
            </div>
            <div>
              <label className={labelCls}>Vendor *</label>
              <select className={selectCls} value={ivVendor} onChange={(e) => setIvVendor(e.target.value)}>
                <option value="">Select Vendor</option>
                {sortedVendors.map((v) => (
                  <option key={v.id} value={v.name}>
                    {v.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Brand</label>
              <input
                type="text"
                className={inputCls}
                value={ivBrand}
                onChange={(e) => setIvBrand(e.target.value)}
                placeholder="e.g. Daawat"
              />
            </div>
            <div>
              <label className={labelCls}>Variation / Code</label>
              <input
                type="text"
                className={inputCls}
                value={ivVariation}
                onChange={(e) => setIvVariation(e.target.value)}
                placeholder="e.g. 25KG Bag"
              />
            </div>
            <button type="submit" disabled={savingIv} className={btnPrimaryCls}>
              <Plus className="w-4 h-4" />
              Add Mapping
            </button>
          </form>

          {data.itemVendors.length > 0 ? (
            <div className="overflow-x-auto max-h-64 border border-slate-200 rounded-md">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200">
                  <tr>
                    <th className="px-3 py-2">Item</th>
                    <th className="px-3 py-2">Vendor</th>
                    <th className="px-3 py-2">Brand</th>
                    <th className="px-3 py-2">Variation</th>
                    <th className="px-3 py-2 text-right">Remove</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.itemVendors.map((iv: ItemVendorDoc) => (
                    <tr key={iv.id}>
                      <td className="px-3 py-2 font-medium text-slate-800">{iv.item}</td>
                      <td className="px-3 py-2 text-slate-600">{iv.vendor}</td>
                      <td className="px-3 py-2 text-slate-600">{iv.brand || '-'}</td>
                      <td className="px-3 py-2 text-slate-600">{iv.variation || '-'}</td>
                      <td className="px-3 py-2 text-right">
                        <button
                          type="button"
                          onClick={() =>
                            requestDelete('Remove Brand Mapping', 'itemVendors', iv.id, `${iv.item} · ${iv.vendor}`)
                          }
                          className="text-red-600 hover:underline cursor-pointer"
                        >
                          Delete
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  // ==================== RENDER VENDOR CONTRACTS ====================
  if (activeTab === 'masters_contracts') {
    const today = todayStr();
    return (
      <div>
        {confirmDialog}
        <SectionHeader
          title="Vendor Contract Rates"
          subtitle="Lock agreed contract prices per vendor & item. Active contracts automatically populate Purchase Orders."
        />
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <form
            onSubmit={handleSaveContract}
            className="bg-white border border-slate-200 rounded-lg p-5 h-fit space-y-3.5"
          >
            <h2 className="text-sm font-semibold text-slate-900">
              {editingContractId ? 'Edit Contract' : 'Create Contract Rate'}
            </h2>
            <div>
              <label className={labelCls}>Vendor *</label>
              <select className={selectCls} value={cVendor} onChange={(e) => setCVendor(e.target.value)}>
                <option value="">Select Vendor</option>
                {sortedVendors.map((v) => (
                  <option key={v.id} value={v.name}>
                    {v.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Item *</label>
              <SearchableItemSelect
                items={sortedItems}
                value={cItem}
                onSelect={setCItem}
                placeholder="Type any words to search item..."
              />
            </div>
            <div>
              <label className={labelCls}>Agreed Rate per Purchase UOM (₹) *</label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                className={`${inputCls} num`}
                value={cRate}
                onChange={(e) => setCRate(e.target.value)}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Valid From</label>
                <input type="date" className={inputCls} value={cFrom} onChange={(e) => setCFrom(e.target.value)} />
              </div>
              <div>
                <label className={labelCls}>Valid To</label>
                <input type="date" className={inputCls} value={cTo} onChange={(e) => setCTo(e.target.value)} />
              </div>
            </div>
            <div>
              <label className={labelCls}>Notes</label>
              <input
                type="text"
                className={inputCls}
                value={cNotes}
                onChange={(e) => setCNotes(e.target.value)}
                maxLength={300}
              />
            </div>
            <label className="flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
              <input type="checkbox" checked={cActive} onChange={(e) => setCActive(e.target.checked)} />
              <span>Contract Active</span>
            </label>
            <div className="flex gap-2">
              <button type="submit" disabled={savingContract} className={btnPrimaryCls}>
                <Check className="w-4 h-4" />
                {editingContractId ? 'Update' : 'Save Contract'}
              </button>
              {editingContractId ? (
                <button type="button" onClick={resetContractForm} className={btnSecondaryCls}>
                  Cancel
                </button>
              ) : null}
            </div>
          </form>

          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200">
              <span className="text-sm font-semibold text-slate-900">
                Contracts ({data.vendorContracts.length})
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Vendor</th>
                    <th className="px-4 py-2.5 font-semibold">Item</th>
                    <th className="px-4 py-2.5 font-semibold text-right">Rate</th>
                    <th className="px-4 py-2.5 font-semibold">Validity</th>
                    <th className="px-4 py-2.5 font-semibold">Status</th>
                    <th className="px-4 py-2.5 font-semibold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.vendorContracts.map((c) => {
                    const statusLabel = !c.active
                      ? 'PAUSED'
                      : c.validFrom && c.validFrom > today
                      ? 'UPCOMING'
                      : c.validTo && c.validTo < today
                      ? 'EXPIRED'
                      : 'ACTIVE';
                    return (
                      <tr key={c.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-2.5 font-medium text-slate-800">{c.vendor}</td>
                        <td className="px-4 py-2.5 text-slate-700">{c.item}</td>
                        <td className="px-4 py-2.5 text-right num font-semibold">{formatINR(c.rate)}</td>
                        <td className="px-4 py-2.5 text-xs num text-slate-500">
                          {c.validFrom || 'Start'} → {c.validTo || 'Open'}
                        </td>
                        <td className="px-4 py-2.5 text-xs font-semibold">
                          <span
                            className={
                              statusLabel === 'ACTIVE'
                                ? 'text-emerald-700'
                                : statusLabel === 'EXPIRED'
                                ? 'text-red-600'
                                : 'text-amber-700'
                            }
                          >
                            {statusLabel}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-right space-x-2">
                          <button
                            type="button"
                            onClick={() => startEditContract(c)}
                            className="text-xs font-medium text-teal-700 hover:underline cursor-pointer"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              requestDelete('Delete Contract', 'vendorContracts', c.id, `${c.vendor} · ${c.item}`)
                            }
                            className="text-xs font-medium text-red-600 hover:underline cursor-pointer"
                          >
                            Delete
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                  {!data.vendorContracts.length ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-slate-400">
                        No vendor contracts created yet.
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ==================== RENDER RECIPES ====================
  return (
    <div>
      {confirmDialog}
      <SectionHeader
        title="Recipe Master (Menu & Sub-Recipes)"
        subtitle="Define standardized dish recipes and prep sub-recipes with ingredient quantities and yields."
      />
      {apolloPresetPlan ? (
        <div className="mb-6 bg-amber-50/80 border border-amber-200 rounded-lg p-4">
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Sparkles className="w-4 h-4 text-amber-700" />
                <span className="text-sm font-semibold text-slate-900">
                  Standard Recipe Preset: {apolloPreset.name}
                </span>
                <span
                  className={`px-2 py-0.5 text-[11px] font-semibold rounded border ${
                    apolloPresetPlan.existingRecipe
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      : 'bg-white border-amber-300 text-amber-900'
                  }`}
                >
                  {apolloPresetPlan.existingRecipe ? 'Saved in Software' : 'Ready to Add (1-Click)'}
                </span>
              </div>
              <p className="text-xs text-slate-700">{apolloPreset.subtitle}</p>
              <p className="text-xs text-slate-600">
                <strong className="text-slate-800">{apolloPresetPlan.lines.length} ingredients</strong> ·{' '}
                {apolloPresetPlan.matchedCount} matched in Item Master
                {apolloPresetPlan.missingItemNames.length > 0
                  ? ` · ${apolloPresetPlan.missingItemNames.length} new raw item(s): ${apolloPresetPlan.missingItemNames.slice(0, 5).join(', ')}${apolloPresetPlan.missingItemNames.length > 5 ? '...' : ''}`
                  : ' · All raw items already exist in Item Master'}
              </p>
              {apolloPresetPlan.missingItemNames.length > 0 ? (
                <label className="inline-flex items-center gap-2 pt-1 text-xs text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={presetCreateItems}
                    onChange={(e) => setPresetCreateItems(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Auto-create {apolloPresetPlan.missingItemNames.length} missing raw ingredient(s) in Item Master (for stock &amp; FIFO costing)
                </label>
              ) : null}
            </div>
            <div className="flex flex-wrap items-end gap-2.5 shrink-0">
              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">Department</label>
                <select
                  className={`${selectCls} bg-white h-9 text-xs min-w-[140px]`}
                  value={presetDept}
                  onChange={(e) => setPresetDept(e.target.value)}
                >
                  <option value="">Kitchen / Any</option>
                  {sortedDepts.map((d) => (
                    <option key={d.id} value={d.name}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">Selling Price (₹)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  className={`${inputCls} bg-white h-9 text-xs w-24 num`}
                  value={presetPrice}
                  onChange={(e) => setPresetPrice(e.target.value)}
                />
              </div>
              <button
                type="button"
                onClick={() => handleLoadRecipePresetToForm(apolloPreset)}
                className={btnSecondaryCls}
              >
                Load into Editor
              </button>
              <button
                type="button"
                disabled={savingPresetKey === apolloPreset.key}
                onClick={() => handleQuickSaveRecipePreset(apolloPreset)}
                className={btnPrimaryCls}
              >
                <Plus className="w-4 h-4" />
                {savingPresetKey === apolloPreset.key
                  ? 'Saving...'
                  : apolloPresetPlan.existingRecipe
                  ? 'Update Preset in Software'
                  : 'Add APOLLO FISH STARTER Now'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        <form
          onSubmit={handleSaveRecipe}
          className="bg-white border border-slate-200 rounded-lg p-5 h-fit space-y-3.5"
        >
          <h2 className="text-sm font-semibold text-slate-900">
            {editingRecipeId ? 'Edit Recipe' : 'Create Recipe'}
          </h2>
          <div>
            <label className={labelCls}>Recipe Name *</label>
            <input
              type="text"
              className={inputCls}
              value={rName}
              onChange={(e) => setRName(e.target.value)}
              placeholder="e.g. CHICKEN DUM BIRYANI"
              maxLength={160}
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>Recipe Type</label>
              <select
                className={selectCls}
                value={rType}
                onChange={(e) => setRType(e.target.value as 'MENU' | 'SUB')}
              >
                <option value="MENU">MENU (Selling Dish)</option>
                <option value="SUB">SUB (Prep Batch)</option>
              </select>
            </div>
            <div>
              <label className={labelCls}>Department</label>
              <select className={selectCls} value={rDept} onChange={(e) => setRDept(e.target.value)}>
                <option value="">Kitchen / Any</option>
                {sortedDepts.map((d) => (
                  <option key={d.id} value={d.name}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {rType === 'MENU' ? (
            <div>
              <label className={labelCls}>Selling Price (₹)</label>
              <input
                type="number"
                step="0.01"
                className={`${inputCls} num`}
                value={rPrice}
                onChange={(e) => setRPrice(e.target.value)}
              />
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Batch Yield Qty</label>
                <input
                  type="number"
                  step="any"
                  className={`${inputCls} num`}
                  value={rYieldQty}
                  onChange={(e) => setRYieldQty(e.target.value)}
                />
              </div>
              <div>
                <label className={labelCls}>Yield UOM</label>
                <select
                  className={selectCls}
                  value={rYieldUom}
                  onChange={(e) => setRYieldUom(e.target.value)}
                >
                  {UOM_OPTIONS.map((u) => (
                    <option key={u} value={u}>
                      {u}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}

          <div className="border-t border-slate-100 pt-3">
            <div className="text-xs font-semibold text-slate-700 mb-2">Add Ingredient</div>
            <div className="grid grid-cols-2 gap-2 mb-2">
              <select
                className={selectCls}
                value={rlLineType}
                onChange={(e) => setRlLineType(e.target.value as 'ITEM' | 'SUB_RECIPE')}
              >
                <option value="ITEM">Raw Item</option>
                <option value="SUB_RECIPE">Sub-Recipe</option>
              </select>
              {rlLineType === 'ITEM' ? (
                <SearchableItemSelect
                  items={sortedItems}
                  value={rlItem}
                  onSelect={setRlItem}
                  placeholder="Type any words to search item..."
                />
              ) : (
                <select className={selectCls} value={rlItem} onChange={(e) => setRlItem(e.target.value)}>
                  <option value="">Select Sub-Recipe...</option>
                  {data.recipes
                    .filter((r) => r.recipeType === 'SUB')
                    .map((r) => (
                      <option key={r.id} value={r.name}>
                        {r.name}
                      </option>
                    ))}
                </select>
              )}
            </div>
            <div className="flex gap-2">
              <input
                type="number"
                step="any"
                placeholder="Qty"
                className={`${inputCls} num`}
                value={rlQty}
                onChange={(e) => setRlQty(e.target.value)}
              />
              <select
                className={`${selectCls} w-28`}
                value={rlUom}
                onChange={(e) => setRlUom(e.target.value)}
              >
                {UOM_OPTIONS.map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </select>
              <button type="button" onClick={addRecipeIngredient} className={btnSecondaryCls}>
                Add
              </button>
            </div>
          </div>

          {rLines.length > 0 ? (
            <div className="border border-slate-200 rounded-md divide-y divide-slate-100 max-h-44 overflow-y-auto">
              {rLines.map((ln, idx) => (
                <div key={idx} className="px-3 py-1.5 flex items-center justify-between text-xs">
                  <span>
                    <span className="font-medium text-slate-800">{ln.item}</span>{' '}
                    <span className="text-slate-500 num">
                      ({ln.qty} {ln.uom})
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setRLines((prev) => prev.filter((_, i) => i !== idx))}
                    className="text-red-600 hover:text-red-800"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          ) : null}

          <div className="flex gap-2 pt-1">
            <button type="submit" disabled={savingRecipe} className={btnPrimaryCls}>
              <Plus className="w-4 h-4" />
              {editingRecipeId ? 'Update Recipe' : 'Save Recipe'}
            </button>
            {editingRecipeId ? (
              <button type="button" onClick={resetRecipeForm} className={btnSecondaryCls}>
                Cancel
              </button>
            ) : null}
          </div>
        </form>

        <div className="xl:col-span-2 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200">
            <span className="text-sm font-semibold text-slate-900">
              Saved Recipes ({data.recipes.length})
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">Recipe</th>
                  <th className="px-4 py-2.5 font-semibold">Type</th>
                  <th className="px-4 py-2.5 font-semibold">Ingredients</th>
                  <th className="px-4 py-2.5 font-semibold text-right">Price / Yield</th>
                  <th className="px-4 py-2.5 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.recipes.map((r) => (
                  <tr key={r.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5">
                      <div className="font-medium text-slate-900">{r.name}</div>
                      {r.department ? (
                        <div className="text-xs text-slate-500">{r.department}</div>
                      ) : null}
                    </td>
                    <td className="px-4 py-2.5 text-xs font-medium text-slate-700">
                      {r.recipeType}
                    </td>
                    <td className="px-4 py-2.5 text-xs text-slate-600">
                      {r.lines.length} line(s):{' '}
                      {r.lines
                        .slice(0, 3)
                        .map((l) => `${l.item} ${l.qty}${l.uom}`)
                        .join(', ')}
                      {r.lines.length > 3 ? '...' : ''}
                    </td>
                    <td className="px-4 py-2.5 text-right num">
                      {r.recipeType === 'MENU'
                        ? formatINR(r.sellingPrice || 0)
                        : `${r.yieldQty || 0} ${r.yieldUom || ''}`}
                    </td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap space-x-2">
                      <button
                        type="button"
                        onClick={() => startEditRecipe(r)}
                        className="text-xs font-medium text-teal-700 hover:underline cursor-pointer inline-flex items-center gap-1"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => requestDelete('Delete Recipe', 'recipes', r.id, r.name)}
                        className="text-xs font-medium text-red-600 hover:underline cursor-pointer inline-flex items-center gap-1"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Delete
                      </button>
                    </td>
                  </tr>
                ))}
                {!data.recipes.length ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-slate-400">
                      No recipes saved yet.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
