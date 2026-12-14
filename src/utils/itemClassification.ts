import {
  resolveStaffDepartments,
  type CategoryDoc,
  type ItemDoc,
  type StaffRole,
  type StaffSession,
  type StockRequisitionDoc,
} from '../types/inventory';

export type ItemNature = 'PERISHABLE' | 'DRY_GROCERY' | 'GENERAL';

export interface StandardTaxonomyGroup {
  primaryName: string;
  nature: ItemNature;
  description: string;
  subCategories: { name: string; examples: string }[];
}

export const STANDARD_HOTEL_TAXONOMY: StandardTaxonomyGroup[] = [
  {
    primaryName: 'PROVISION',
    nature: 'GENERAL',
    description:
      'Housekeeping, stationery, and packaging materials.',
    subCategories: [
      { name: 'HK MATERIAL', examples: 'Floor Cleaner, Dishwash Liquid, Tissues, Garbage Bags' },
      { name: 'STATIONERY', examples: 'Billing Rolls, A4 Paper, Cash Vouchers, Pens, Registers' },
      {
        name: 'PACKAGING MATERIAL',
        examples: 'Food Containers, Butter Paper, Foil, Cling Wrap, Plasto Pack, Carry Bags',
      },
    ],
  },
  {
    primaryName: 'NON-PERISHABLE',
    nature: 'DRY_GROCERY',
    description:
      'Shelf-stable grocery (incl. Canned/Tins & Oils), dairy products, and beverages — kitchen requisitions approved by Sous Chef / Executive Chef.',
    subCategories: [
      {
        name: 'GROCERY',
        examples:
          'Rice, Dal, Spices, Cooking Oils & Ghee, Canned Foods / Tins, Sauces, Dry Fruits & Nuts, Baking Goods, Gel Color, Sugar & Salt',
      },
      {
        name: 'DAIRY PRODUCTS',
        examples: 'Milk, Curd, Paneer, Fresh Cream, Butter, Condensed Milk',
      },
      {
        name: 'BEVERAGES',
        examples: 'Soft Drinks, Juices, Syrups, Water, Soda, Mixers, Tea & Coffee',
      },
    ],
  },
  {
    primaryName: 'PERISHABLE',
    nature: 'PERISHABLE',
    description:
      'Daily fresh kitchen items — requested by kitchens -> consolidated by Main Kitchen Chef -> total qty to Store.',
    subCategories: [
      { name: 'POULTRY', examples: 'Chicken Curry Cut, Boneless Chicken, Whole Chicken, Eggs' },
      { name: 'MEAT', examples: 'Mutton Boneless, Mutton Curry Cut, Lamb' },
      { name: 'SEA FOOD', examples: 'Fish Fillet, Prawns, Pomfret, Crab' },
      {
        name: 'FROZEN & CHEESE',
        examples: 'Mozzarella, Cheddar, Cream Cheese, Frozen Peas, French Fries, Sweet Corn',
      },
      {
        name: 'VEGETABLES',
        examples: 'Local Tomato, Onion, Potato, Herbs, Lemon, Ginger, Peeled Garlic, Fresh Fruits',
      },
    ],
  },
  {
    primaryName: 'EXPENSES',
    nature: 'GENERAL',
    description:
      'Transport, freight, delivery, and overhead charges tracked under Operating Expenses.',
    subCategories: [
      { name: 'TRANSPORT CHARGES', examples: 'Auto / Tempo Freight, Porter, Loading & Unloading, Vendor Transport' },
      { name: 'DELIVERY CHARGES', examples: 'Courier Charges, Local Delivery Fees, Shipping / Dispatch Fees' },
    ],
  },
];

const NON_PERISHABLE_CAT_KEYWORDS = [
  'NON-PERISHABLE',
  'NON PERISHABLE',
  'NON_PERISHABLE',
  'DRY GROCERY',
  'GROCERY',
  'DAIRY',
  'MILK',
  'CURD',
  'PANEER',
  'CREAM',
  'FRESH BUTTER',
  'BEVERAGE',
  'SOFT DRINK',
  'COLD DRINK',
  'JUICE',
  'SYRUP',
  'BAKERY',
  'BAKING',
  'CONFECTIONERY',
  'CHOCOLATE',
  'FONDANT',
  'GEL COLOR',
  'FOOD COLOR',
  'GELATIN',
  'COCOA',
  'ESSENCE',
  'PREMIX',
  'GLAZE',
  'SPRINKLE',
  'CRUMB',
  'SPICE',
  'MASALA',
  'DAL',
  'RICE',
  'GRAIN',
  'FLOUR',
  'OIL',
  'GHEE',
  'DRY FRUIT',
  'NUT',
  'SAUCE',
  'CONDIMENT',
  'TINNED',
  'CANNED',
  'SUGAR',
  'SALT',
  'VINEGAR',
];

const PERISHABLE_CAT_KEYWORDS = [
  'PERISHABLE',
  'VEGETABLE',
  'FRESH FRUIT',
  'CHICKEN',
  'MUTTON',
  'SEA FOOD',
  'SEAFOOD',
  'FISH',
  'PRAWN',
  'MEAT',
  'POULTRY',
  'EGG',
  'HERB',
  'FRESH FLOWER',
  'LEMON',
  'FRESH GINGER',
  'PEELED GARLIC',
  'CHEESE',
  'FROZEN',
  'FRESH BREAD',
  'BREAD & BUN',
  'BREAD AND BUN',
  'PAV',
  'CROISSANT',
];

const GENERAL_CAT_KEYWORDS = [
  'PROVISION',
  'HK MATERIAL',
  'HOUSEKEEPING',
  'PACKING',
  'PACKAGING',
  'STATIONERY',
  'EXPENSE',
  'TRANSPORT',
  'DELIVERY CHARGE',
  'FREIGHT',
  'COURIER',
  'LIQUOR',
  'ALCOHOL',
  'SPIRIT',
  'WINE',
  'BEER',
  'CLEANING',
  'DISPOSABLE',
  'GENERAL',
];

export function classifyItemNature(
  item?: Pick<ItemDoc, 'category' | 'subCategory' | 'itemNature'> | null,
  fallbackCategory?: string,
  categoriesMaster?: CategoryDoc[]
): ItemNature {
  const catClean = (item?.category || fallbackCategory || '').trim().toUpperCase();
  const subClean = (item?.subCategory || '').trim().toUpperCase();

  // Guard legacy items whose category was explicitly moved to NON-PERISHABLE (DAIRY PRODUCTS / BEVERAGES) or PROVISION / EXPENSES
  const isLegacyNonPerishableForced =
    catClean === 'DAIRY PRODUCTS' ||
    catClean === 'BEVERAGES' ||
    catClean === 'SYRUPS' ||
    catClean === 'JUICES' ||
    catClean === 'SOFT DRINKS' ||
    subClean === 'DAIRY PRODUCTS' ||
    subClean === 'BEVERAGES';

  if (
    item?.itemNature === 'PERISHABLE' ||
    item?.itemNature === 'DRY_GROCERY' ||
    item?.itemNature === 'GENERAL'
  ) {
    if (isLegacyNonPerishableForced && item.itemNature === 'PERISHABLE') {
      return 'DRY_GROCERY';
    }
    return item.itemNature;
  }

  if (categoriesMaster && categoriesMaster.length > 0) {
    // Always check explicit Level-2 Sub-Category first before falling back to Level-1 Category
    const matchedSub = subClean
      ? categoriesMaster.find((c) => c.name.trim().toUpperCase() === subClean)
      : undefined;
    const matchedCat = catClean
      ? categoriesMaster.find((c) => c.name.trim().toUpperCase() === catClean)
      : undefined;
    const matched = matchedSub || matchedCat;

    if (matched) {
      const mName = matched.name.trim().toUpperCase();
      // Guard legacy stale rows saved with wrong itemNature
      const isLegacyWrongPerishable =
        (mName === 'BAKERY' ||
          mName === 'DAIRY PRODUCTS' ||
          mName === 'BEVERAGES' ||
          mName === 'SYRUPS' ||
          mName === 'JUICES' ||
          mName === 'SOFT DRINKS') &&
        matched.itemNature === 'PERISHABLE';
      if (isLegacyWrongPerishable) {
        return 'DRY_GROCERY';
      }
      if (matched.itemNature) {
        return matched.itemNature;
      }
      if (matched.parentCategory) {
        const pCat = matched.parentCategory.trim().toUpperCase();
        if (NON_PERISHABLE_CAT_KEYWORDS.some((kw) => pCat.includes(kw))) return 'DRY_GROCERY';
        if (PERISHABLE_CAT_KEYWORDS.some((kw) => pCat.includes(kw))) return 'PERISHABLE';
        if (GENERAL_CAT_KEYWORDS.some((kw) => pCat.includes(kw))) return 'GENERAL';
      }
    }
  }

  // Check subCategory keywords first if present
  if (subClean) {
    if (NON_PERISHABLE_CAT_KEYWORDS.some((kw) => subClean.includes(kw))) return 'DRY_GROCERY';
    if (GENERAL_CAT_KEYWORDS.some((kw) => subClean.includes(kw))) return 'GENERAL';
    if (PERISHABLE_CAT_KEYWORDS.some((kw) => subClean.includes(kw))) return 'PERISHABLE';
  }

  const combined = `${catClean} ${subClean}`.trim();
  if (!combined) return 'DRY_GROCERY';
  if (NON_PERISHABLE_CAT_KEYWORDS.some((kw) => combined.includes(kw))) {
    return 'DRY_GROCERY';
  }
  if (GENERAL_CAT_KEYWORDS.some((kw) => combined.includes(kw))) {
    return 'GENERAL';
  }
  if (PERISHABLE_CAT_KEYWORDS.some((kw) => combined.includes(kw))) {
    return 'PERISHABLE';
  }
  return 'DRY_GROCERY';
}

export interface ItemAuditSuggestion {
  item: ItemDoc;
  currentNature: ItemNature;
  suggestedCategory: string;
  suggestedSubCategory: string;
  suggestedNature: ItemNature;
  reason: string;
}

const PACKING_NAME_TOKENS = [
  'BUTTER PAPER',
  'ALUMINIUM FOIL',
  'ALUMINUM FOIL',
  'CLING WRAP',
  'PLASTO PACK',
  'CARRY BAG',
  'GARBAGE BAG',
  'FOOD CONTAINER',
  'TISSUE',
];

const DRY_BAKERY_GROCERY_TOKENS = [
  'GEL COLOR',
  'GEL COLOUR',
  'FOOD COLOR',
  'FOOD COLOUR',
  'LIQUID COLOR',
  'POWDER COLOR',
  'ICING COLOR',
  'BAKING POWDER',
  'BAKING SODA',
  'COCOA',
  'CHOCOLATE',
  'CHOCALTE',
  'CHOCO CHIP',
  'COMPOUND',
  'FONDANT',
  'GUM PASTE',
  'CAKE GEL',
  'CAKE PREMIX',
  'PREMIX',
  'SPRINKLE',
  'VERMICELLI',
  'NEUTRAL GLAZE',
  'MIRROR GLAZE',
  'GLAZE',
  'GELATIN',
  'GELATINE',
  'AGAR',
  'ISOMALT',
  'GLUCOSE SYRUP',
  'INVERT SUGAR',
  'CORN SYRUP',
  'LECTIN',
  'PECTIN',
  'XANTHAN',
  'YEAST',
  'VANILLA',
  'VANILA',
  'ESSENCE',
  'CUSTARD',
  'CORNFLOUR',
  'CORN FLOUR',
  'MAIDA',
  'MAIDHA',
  'BREAD CRUMB',
  'CRUMB',
  'ICING SUGAR',
  'CASTOR SUGAR',
  'MARGARINE',
  'SHORTENING',
  'WHIPPING POWDER',
  'MOUSSE MIX',
  'MALT',
  'CARAMEL',
  'PRALINE',
  'TRUFFLE',
];

const DRY_SPICE_OR_POWDER_TOKENS = [
  'GARLIC POWDER',
  'GINGER POWDER',
  'DRY GINGER',
  'SONTH',
  'ONION POWDER',
  'LEMON POWDER',
  'TOMATO POWDER',
  'MANGO POWDER',
  'AMCHOOR',
  'COCONUT POWDER',
  'MILK POWDER',
  'CHEESE POWDER',
  'SEASONING POWDER',
  'MASALA',
  'OREGANO',
  'CHILLI FLAKES',
];

const CANNED_AND_CONDIMENT_TOKENS = [
  'MANGO PULP',
  'TOMATO PUREE',
  'COCONUT MILK',
  'BAKED BEANS',
  'OLIVE',
  'CAPER',
  'JALAPENO',
  'GHERKIN',
  'BAMBOO SHOOT',
  'RED CHERRY',
  'MARASCHINO',
  'VINEGAR',
  'SAUCE',
  'KETCHUP',
  'MAYONNAISE',
  'ELDER FLOWER',
  'ROSE WATER',
  'KEORA WATER',
];

const FRESH_BAKERY_BREAD_TOKENS = [
  'BURGER BUN',
  'HOT DOG BUN',
  'BUNS',
  'PAV',
  'SANDWICH BREAD',
  'BROWN BREAD',
  'WHITE BREAD',
  'GARLIC BREAD',
  'FOCACCIA',
  'BAGUETTE',
  'SOURDOUGH',
  'CROISSANT',
  'MUFFIN',
  'DANISH',
];

function includesAny(text: string, tokens: string[]): boolean {
  return tokens.some((tk) => text.includes(tk));
}

const EXPENSE_CHARGE_TOKENS = [
  'TRANSPORT CHARGE',
  'TRANSPORTATION',
  'DELIVERY CHARGE',
  'FREIGHT CHARGE',
  'AUTO CHARGE',
  'PORTER CHARGE',
  'COURIER CHARGE',
  'SHIPPING CHARGE',
  'LOADING CHARGE',
  'UNLOADING CHARGE',
];

export function suggestItemAudit(
  it: ItemDoc,
  categoriesMaster?: CategoryDoc[]
): ItemAuditSuggestion | null {
  const nameUp = (it.name || '').trim().toUpperCase();
  const catUp = (it.category || '').trim().toUpperCase();
  const subUp = (it.subCategory || '').trim().toUpperCase();
  const currentNature = classifyItemNature(it, undefined, categoriesMaster);

  // 0. Transport / Delivery / Freight charge items belong under EXPENSES
  if (
    (includesAny(nameUp, EXPENSE_CHARGE_TOKENS) ||
      catUp.includes('TRANSPORT') ||
      catUp.includes('DELIVERY')) &&
    catUp !== 'EXPENSES' &&
    catUp !== 'TRANSPORT CHARGES' &&
    catUp !== 'DELIVERY CHARGES'
  ) {
    const isDelivery = nameUp.includes('DELIVERY') || nameUp.includes('COURIER') || nameUp.includes('SHIPPING');
    return {
      item: it,
      currentNature,
      suggestedCategory: 'EXPENSES',
      suggestedSubCategory: isDelivery ? 'DELIVERY CHARGES' : 'TRANSPORT CHARGES',
      suggestedNature: 'GENERAL',
      reason: 'Transport / Delivery charge should be tracked under EXPENSES category',
    };
  }

  // 1. Packing / HK accidentally marked perishable or non-perishable (e.g. BUTTER PAPER matching BUTTER)
  if (includesAny(nameUp, PACKING_NAME_TOKENS) && currentNature !== 'GENERAL') {
    return {
      item: it,
      currentNature,
      suggestedCategory: 'PROVISION',
      suggestedSubCategory: 'PACKAGING MATERIAL',
      suggestedNature: 'GENERAL',
      reason: 'Packaging material belongs in PROVISION -> PACKAGING MATERIAL (not Perishable)',
    };
  }

  // 2. Ghee accidentally under DAIRY PRODUCTS / Perishable -> Grocery
  if (
    (nameUp === 'GHEE' || /\bGHEE\b/.test(nameUp)) &&
    (currentNature === 'PERISHABLE' || catUp.includes('DAIRY'))
  ) {
    return {
      item: it,
      currentNature,
      suggestedCategory: 'NON-PERISHABLE',
      suggestedSubCategory: 'GROCERY',
      suggestedNature: 'DRY_GROCERY',
      reason: 'Ghee is shelf-stable Grocery under NON-PERISHABLE, not Dairy/Perishable',
    };
  }

  // 3. Syrups, Juices, Soft Drinks not yet unified into BEVERAGES
  if (
    catUp === 'SYRUPS' ||
    catUp === 'SYRUP' ||
    catUp === 'SYPUS' ||
    catUp === 'JUICES' ||
    catUp === 'JUICE' ||
    catUp === 'JUICE S' ||
    catUp === 'SOFT DRINKS' ||
    catUp === 'SOFT DRINK'
  ) {
    return {
      item: it,
      currentNature,
      suggestedCategory: 'BEVERAGES',
      suggestedSubCategory: 'BEVERAGES',
      suggestedNature: 'DRY_GROCERY',
      reason: 'Syrups, Juices & Soft Drinks unify into single BEVERAGES category under NON-PERISHABLE',
    };
  }

  // 4. Gel Color, Baking Powder, Cocoa, Chocolate, Fondant, Gelatine, Bread Crumbs, Essence, etc.
  if (includesAny(nameUp, DRY_BAKERY_GROCERY_TOKENS)) {
    const needsNatureFix = currentNature !== 'DRY_GROCERY';
    const needsBakeryFix =
      catUp === 'BAKERY' ||
      catUp === 'BAKERY & BREAD' ||
      subUp === 'BAKERY' ||
      subUp === 'BAKERY & BREAD' ||
      !subUp;
    if (needsNatureFix || needsBakeryFix) {
      return {
        item: it,
        currentNature,
        suggestedCategory: 'NON-PERISHABLE',
        suggestedSubCategory: 'GROCERY',
        suggestedNature: 'DRY_GROCERY',
        reason: 'Dry bakery / gel color / grocery item belongs in NON-PERISHABLE -> GROCERY',
      };
    }
  }

  // 5. Dry spice powders (Garlic Powder, Ginger Powder, Onion Powder, etc.)
  if (includesAny(nameUp, DRY_SPICE_OR_POWDER_TOKENS) && currentNature === 'PERISHABLE') {
    return {
      item: it,
      currentNature,
      suggestedCategory: 'NON-PERISHABLE',
      suggestedSubCategory: 'GROCERY',
      suggestedNature: 'DRY_GROCERY',
      reason: 'Dry powder / masala is Non-Perishable Grocery (not fresh perishable)',
    };
  }

  // 6. Tinned / Canned / Vinegar / Syrups accidentally marked Perishable (e.g. Coconut Milk, Mango Pulp, Elder Flower Syrup)
  if (includesAny(nameUp, CANNED_AND_CONDIMENT_TOKENS) && currentNature === 'PERISHABLE') {
    const isBeverageSyrup = nameUp.includes('ELDER FLOWER') || nameUp.includes('SYRUP');
    return {
      item: it,
      currentNature,
      suggestedCategory: isBeverageSyrup ? 'BEVERAGES' : 'NON-PERISHABLE',
      suggestedSubCategory: isBeverageSyrup ? 'BEVERAGES' : 'GROCERY',
      suggestedNature: 'DRY_GROCERY',
      reason: isBeverageSyrup
        ? 'Syrup / drink belongs in NON-PERISHABLE -> BEVERAGES'
        : 'Tinned / canned / condiment item belongs in NON-PERISHABLE -> GROCERY',
    };
  }

  // 7. Any other item sitting in BAKERY / BAKERY & BREAD still marked PERISHABLE (except fresh daily bread/buns/pav)
  if (
    (catUp.includes('BAKERY') || subUp.includes('BAKERY')) &&
    currentNature === 'PERISHABLE' &&
    !includesAny(nameUp, FRESH_BAKERY_BREAD_TOKENS)
  ) {
    return {
      item: it,
      currentNature,
      suggestedCategory: 'NON-PERISHABLE',
      suggestedSubCategory: 'GROCERY',
      suggestedNature: 'DRY_GROCERY',
      reason: 'Bakery category item is NON-PERISHABLE -> GROCERY, not Perishable',
    };
  }

  // 8. Dairy Products items still explicitly saved with itemNature === 'PERISHABLE'
  if (
    it.itemNature === 'PERISHABLE' &&
    (catUp.includes('DAIRY') || subUp.includes('DAIRY'))
  ) {
    return {
      item: it,
      currentNature: 'PERISHABLE',
      suggestedCategory: it.category || 'DAIRY PRODUCTS',
      suggestedSubCategory: 'DAIRY PRODUCTS',
      suggestedNature: 'DRY_GROCERY',
      reason: 'Dairy Products belong under NON-PERISHABLE category',
    };
  }

  // 9. Items whose category/subCategory is explicitly dry grocery / non-perishable but saved itemNature === 'PERISHABLE'
  if (
    it.itemNature === 'PERISHABLE' &&
    (NON_PERISHABLE_CAT_KEYWORDS.some((kw) => catUp.includes(kw) || subUp.includes(kw)) &&
      !includesAny(nameUp, FRESH_BAKERY_BREAD_TOKENS))
  ) {
    return {
      item: it,
      currentNature,
      suggestedCategory: catUp.includes('BAKERY') ? 'NON-PERISHABLE' : it.category,
      suggestedSubCategory: it.subCategory || 'GROCERY',
      suggestedNature: 'DRY_GROCERY',
      reason: 'Category indicates Non-Perishable, but item was saved as Perishable',
    };
  }

  return null;
}

export function detectMisclassifiedItems(
  items: ItemDoc[],
  categoriesMaster?: CategoryDoc[]
): ItemAuditSuggestion[] {
  const out: ItemAuditSuggestion[] = [];
  for (const it of items) {
    const s = suggestItemAudit(it, categoriesMaster);
    if (s) out.push(s);
  }
  return out.sort((a, b) => a.item.name.localeCompare(b.item.name));
}

export function itemNatureLabel(nature: ItemNature): string {
  if (nature === 'PERISHABLE') return 'Perishable';
  if (nature === 'GENERAL') return 'Provision / Expenses';
  return 'Non-Perishable';
}

export function isMainKitchenDepartment(deptName?: string | null): boolean {
  const clean = (deptName || '').trim().toUpperCase().replace(/\s+/g, ' ');
  if (!clean) return false;
  return (
    clean === 'MAIN KITCHEN' ||
    clean === 'MAIN_KITCHEN' ||
    clean === 'CENTRAL KITCHEN' ||
    clean === 'CENTRAL_KITCHEN' ||
    clean.includes('MAIN KITCHEN')
  );
}

export type DepartmentGroup = 'BAR' | 'SERVICE' | 'HOUSEKEEPING' | 'KITCHEN' | 'OTHER';

export interface DepartmentApproverMeta {
  group: DepartmentGroup;
  approverRoleTitle: string;
  awaitingLabel: string;
  approvedLabel: string;
  approveBtnLabel: string;
}

export function getDepartmentGroup(deptName?: string | null): DepartmentGroup {
  const clean = (deptName || '').trim().toUpperCase().replace(/\s+/g, ' ');
  if (!clean) return 'OTHER';
  if (
    (/\bBAR\b/.test(clean) ||
      clean.includes('LIQUOR') ||
      clean.includes('MOCKTAIL') ||
      clean.includes('LOUNGE') ||
      clean.includes('PUB')) &&
    !clean.includes('BARBEQ') &&
    !clean.includes('KITCHEN')
  ) {
    return 'BAR';
  }
  if (
    clean.includes('HOUSEKEEP') ||
    clean.includes('HOUSE KEEP') ||
    /\bHK\b/.test(clean) ||
    clean.includes('LAUNDRY')
  ) {
    return 'HOUSEKEEPING';
  }
  if (
    isMainKitchenDepartment(clean) ||
    clean.includes('KITCHEN') ||
    clean.includes('CHEF') ||
    clean.includes('INDIAN') ||
    clean.includes('TANDOOR') ||
    clean.includes('CHINESE') ||
    clean.includes('CONTINENTAL') ||
    clean.includes('CONTI') ||
    clean.includes('BAKERY') ||
    clean.includes('PASTRY') ||
    clean.includes('BIRYANI') ||
    clean.includes('PANTRY') ||
    clean.includes('PREP') ||
    clean.includes('HALWAI') ||
    clean.includes('CHAAT') ||
    /\bCHAT\b/.test(clean) ||
    clean.includes('BUTCHERY') ||
    clean.includes('CURRY') ||
    clean.includes('GRILL') ||
    clean.includes('COMMISSARY') ||
    clean.includes('SOUTH') ||
    clean.includes('NORTH')
  ) {
    return 'KITCHEN';
  }
  if (
    clean.includes('SERVICE') ||
    clean.includes('STEWARD') ||
    clean.includes('DINING') ||
    clean.includes('BANQUET') ||
    clean.includes('CAPTAIN') ||
    clean.includes('F&B') ||
    clean.includes('F & B') ||
    clean.includes('FRONT OFFICE') ||
    clean.includes('RECEPTION') ||
    clean.includes('WAITER') ||
    clean.includes('COUNTER')
  ) {
    return 'SERVICE';
  }
  return 'OTHER';
}

export function getDepartmentApproverMeta(deptName?: string | null): DepartmentApproverMeta {
  const group = getDepartmentGroup(deptName);
  switch (group) {
    case 'BAR':
      return {
        group,
        approverRoleTitle: 'Bar Manager',
        awaitingLabel: 'Awaiting Bar Manager Approval',
        approvedLabel: 'Bar Manager Approved',
        approveBtnLabel: 'Bar Manager Approve',
      };
    case 'SERVICE':
      return {
        group,
        approverRoleTitle: 'Service Manager',
        awaitingLabel: 'Awaiting Service Manager Approval',
        approvedLabel: 'Service Manager Approved',
        approveBtnLabel: 'Service Manager Approve',
      };
    case 'HOUSEKEEPING':
      return {
        group,
        approverRoleTitle: 'HK / Service Manager',
        awaitingLabel: 'Awaiting HK Manager Approval',
        approvedLabel: 'HK Manager Approved',
        approveBtnLabel: 'HK Manager Approve',
      };
    case 'KITCHEN':
      return {
        group,
        approverRoleTitle: 'Sous Chef / Executive Chef',
        awaitingLabel: 'Awaiting Chef Approval',
        approvedLabel: 'Chef Approved',
        approveBtnLabel: 'Chef Approve',
      };
    case 'OTHER':
    default:
      return {
        group: 'OTHER',
        approverRoleTitle: 'Department Manager',
        awaitingLabel: 'Awaiting Dept Manager Approval',
        approvedLabel: 'Dept Manager Approved',
        approveBtnLabel: 'Dept Manager Approve',
      };
  }
}

export function isNonKitchenDepartment(deptName?: string | null): boolean {
  const clean = (deptName || '').trim();
  if (!clean) return false;
  return getDepartmentGroup(clean) !== 'KITCHEN';
}

export function canChefApproveRequisition(role: StaffRole): boolean {
  return role === 'ADMIN' || role === 'SOUS_CHEF' || role === 'KITCHEN_HEAD';
}

export function isDepartmentHeadRole(role: StaffRole): boolean {
  return (
    role === 'ADMIN' ||
    role === 'KITCHEN_HEAD' ||
    role === 'SOUS_CHEF' ||
    role === 'BAR_MANAGER' ||
    role === 'SERVICE_MANAGER'
  );
}

export function canGiveDeptHeadApproval(role: StaffRole): boolean {
  return (
    role === 'ADMIN' ||
    role === 'KITCHEN_HEAD' ||
    role === 'SOUS_CHEF' ||
    role === 'BAR_MANAGER' ||
    role === 'SERVICE_MANAGER' ||
    role === 'MANAGER'
  );
}

export function canGiveSousChefApproval(role: StaffRole): boolean {
  return role === 'ADMIN' || role === 'SOUS_CHEF' || role === 'KITCHEN_HEAD';
}

/**
 * Strictly enforces department-level requisition approval:
 * - ADMIN can approve any department.
 * - BAR_MANAGER can approve BAR departments (and only their assigned departments if scoped).
 * - SERVICE_MANAGER can approve SERVICE / HOUSEKEEPING departments (and only assigned if scoped).
 * - SOUS_CHEF / KITCHEN_HEAD can ONLY approve KITCHEN departments (never BAR / SERVICE / HK).
 * - MANAGER can approve their assigned departments (or any if unassigned).
 * - Regular DEPARTMENT / STORE / CASHIER / ACCOUNTS / VIEWER roles cannot approve.
 */
export function canUserApproveDepartmentReq(
  session: Pick<StaffSession, 'role' | 'department' | 'assignedDepartments'>,
  reqDepartment?: string | null
): boolean {
  if (session.role === 'ADMIN') return true;
  const targetUp = (reqDepartment || '').trim().toUpperCase();
  if (!targetUp) return false;

  const group = getDepartmentGroup(targetUp);
  const assigned = resolveStaffDepartments(session).map((d) => d.trim().toUpperCase());

  if (session.role === 'BAR_MANAGER') {
    if (assigned.length > 0) {
      return assigned.includes(targetUp);
    }
    return group === 'BAR';
  }

  if (session.role === 'SERVICE_MANAGER') {
    if (assigned.length > 0) {
      return assigned.includes(targetUp);
    }
    return group === 'SERVICE' || group === 'HOUSEKEEPING';
  }

  if (session.role === 'SOUS_CHEF' || session.role === 'KITCHEN_HEAD') {
    if (group === 'BAR' || group === 'SERVICE' || group === 'HOUSEKEEPING') {
      return false;
    }
    if (group === 'KITCHEN') {
      if (assigned.length === 0 || assigned.some((d) => isMainKitchenDepartment(d))) {
        return true;
      }
      return assigned.includes(targetUp);
    }
    return assigned.includes(targetUp);
  }

  if (session.role === 'MANAGER') {
    if (assigned.length > 0) {
      return assigned.includes(targetUp);
    }
    return true;
  }

  return false;
}

export function needsSousChefApproval(req: StockRequisitionDoc): boolean {
  if (getDepartmentGroup(req.department) !== 'KITCHEN') return false;
  return Boolean(req.requiresChefHeadApproval) && !req.sousChefApprovedBy;
}

export function needsDeptHeadApproval(req: StockRequisitionDoc): boolean {
  return Boolean(req.requiresChefHeadApproval) && !req.deptHeadApprovedBy;
}

export function isKitchenPerishableIndent(req: StockRequisitionDoc): boolean {
  return (
    req.requisitionKind === 'PERISHABLE_DEPT_INDENT' &&
    getDepartmentGroup(req.department) === 'KITCHEN'
  );
}

export function hasPendingMandatoryApprovals(req: StockRequisitionDoc): boolean {
  if (isKitchenPerishableIndent(req) && !req.consolidatedIntoReqNo) {
    return true;
  }
  if (req.workflowStage === 'CHEF_REVIEW' || req.workflowStage === 'DEPT_REVIEW') {
    return true;
  }
  return needsSousChefApproval(req) || needsDeptHeadApproval(req);
}

export interface DuplicateCategoryCandidate {
  id: string;
  name: string;
  itemCount: number;
  isStandard: boolean;
}

export interface DuplicateCategoryGroup {
  groupKey: string;
  suggestedTarget: string;
  suggestedNature: ItemNature;
  suggestedParent: string;
  members: DuplicateCategoryCandidate[];
  reason: string;
}

const STANDARD_SUBCAT_LOOKUP = new Map<
  string,
  { name: string; primaryName: string; nature: ItemNature }
>();
for (const grp of STANDARD_HOTEL_TAXONOMY) {
  for (const sub of grp.subCategories) {
    STANDARD_SUBCAT_LOOKUP.set(sub.name.trim().toUpperCase(), {
      name: sub.name,
      primaryName: grp.primaryName,
      nature: grp.nature,
    });
  }
}

function getCategoryFamilyDescriptor(rawName: string): {
  key: string;
  standardName?: string;
  reason: string;
} {
  const clean = (rawName || '')
    .trim()
    .toUpperCase()
    .replace(/&/g, ' AND ')
    .replace(/[,/\\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const compact = clean.replace(/\bAND\b/g, '').replace(/\s+/g, '');

  if (
    clean === 'MEAT' ||
    clean === 'MEATS' ||
    clean === 'MUTTON' ||
    clean === 'MUTTON AND MEAT' ||
    clean === 'MEAT AND MUTTON' ||
    clean === 'LAMB'
  ) {
    return {
      key: 'FAM_MUTTON_MEAT',
      standardName: 'MEAT',
      reason: 'Meat / Mutton duplicate',
    };
  }

  if (
    clean.includes('DRY FRUIT') ||
    clean.includes('DAIRY FRUIT') ||
    compact.includes('DRYFRUIT') ||
    compact.includes('DAIRYFRUIT')
  ) {
    return {
      key: 'FAM_DRY_FRUITS_NUTS',
      standardName: 'GROCERY',
      reason: 'Dry Fruits & Nuts duplicate -> Grocery',
    };
  }

  if (clean === 'VEGETABLE' || clean === 'VEGETABLES' || clean === 'FRESH VEGETABLES') {
    return {
      key: 'FAM_VEGETABLES',
      standardName: 'VEGETABLES',
      reason: 'Singular/plural Vegetable duplicate',
    };
  }

  if (clean === 'FRUIT' || clean === 'FRUITS' || clean === 'FRESH FRUIT' || clean === 'FRESH FRUITS') {
    return {
      key: 'FAM_FRESH_FRUITS',
      standardName: 'FRESH FRUITS',
      reason: 'Fruits duplicate',
    };
  }

  if (
    clean === 'SEA FOOD' ||
    clean === 'SEA FOODS' ||
    clean === 'SEAFOOD' ||
    clean === 'SEAFOODS' ||
    clean === 'FISH'
  ) {
    return {
      key: 'FAM_SEA_FOODS',
      standardName: 'SEA FOOD',
      reason: 'Sea Food spacing / plural duplicate',
    };
  }

  if (
    clean === 'POULTRY' ||
    clean === 'CHICKEN' ||
    clean === 'EGGS' ||
    clean === 'EGG' ||
    clean === 'POULTRY AND EGGS' ||
    clean === 'CHICKEN AND EGGS'
  ) {
    return {
      key: 'FAM_POULTRY_EGGS',
      standardName: 'POULTRY',
      reason: 'Poultry / Chicken / Eggs duplicate',
    };
  }

  if (
    clean === 'DAIRY' ||
    clean === 'DAIRY PRODUCT' ||
    clean === 'DAIRY PRODUCTS' ||
    clean === 'DARIY PRODUCTS' ||
    compact === 'DAIRYPRODUCTS'
  ) {
    return {
      key: 'FAM_DAIRY_PRODUCTS',
      standardName: 'DAIRY PRODUCTS',
      reason: 'Dairy Products duplicate',
    };
  }

  if (
    clean === 'FROZEN AND CHEESE' ||
    clean === 'CHEESE AND FROZEN' ||
    clean === 'CHEESE AND FROZEN ITEMS' ||
    clean === 'FROZEN AND CHEESE ITEMS' ||
    clean === 'FROZEN ITEMS' ||
    clean === 'CHEESE'
  ) {
    return {
      key: 'FAM_CHEESE_FROZEN',
      standardName: 'FROZEN & CHEESE',
      reason: 'Frozen & Cheese duplicate',
    };
  }

  if (
    clean === 'BEVERAGE' ||
    clean === 'BEVERAGES' ||
    clean === 'SOFT DRINK' ||
    clean === 'SOFT DRINKS' ||
    clean === 'COLD DRINK' ||
    clean === 'COLD DRINKS' ||
    clean === 'JUICE' ||
    clean === 'JUICE S' ||
    clean === 'JUICES' ||
    clean === 'SYPUS' ||
    clean === 'SYRUP' ||
    clean === 'SYRUPS'
  ) {
    return {
      key: 'FAM_BEVERAGES',
      standardName: 'BEVERAGES',
      reason: 'Syrups, Juices & Soft Drinks unified into BEVERAGES',
    };
  }

  if (clean === 'HERBS AND FLOWERS' || clean === 'HERB AND FLOWER' || clean === 'HERBS') {
    return {
      key: 'FAM_HERBS_FLOWERS',
      standardName: 'HERBS & FLOWERS',
      reason: 'Herbs & Flowers duplicate',
    };
  }

  if (
    clean === 'LEMON GINGER AND PEELED GARLIC' ||
    clean === 'LEMON GINGER GARLIC' ||
    clean === 'GINGER GARLIC LEMON'
  ) {
    return {
      key: 'FAM_LEMON_GINGER_GARLIC',
      standardName: 'LEMON, GINGER & PEELED GARLIC',
      reason: 'Lemon, Ginger & Garlic duplicate',
    };
  }

  if (
    clean === 'SPICE' ||
    clean === 'SPICES' ||
    clean === 'MASALA' ||
    clean === 'MASALAS' ||
    clean === 'SPICES AND MASALAS'
  ) {
    return {
      key: 'FAM_SPICES_MASALAS',
      standardName: 'GROCERY',
      reason: 'Spices & Masalas -> Grocery',
    };
  }

  if (
    clean === 'OIL' ||
    clean === 'OILS' ||
    clean === 'COOKING OIL' ||
    clean === 'COOKING OILS' ||
    clean === 'OILS AND GHEE' ||
    clean === 'COOKING OILS AND GHEE'
  ) {
    return {
      key: 'FAM_OILS_GHEE',
      standardName: 'GROCERY',
      reason: 'Cooking Oils & Ghee -> Grocery',
    };
  }

  if (
    clean === 'TINNED' ||
    clean === 'CANNED' ||
    clean === 'CANNED FOOD' ||
    clean === 'CANNED FOODS' ||
    clean === 'TINNED GOODS' ||
    clean === 'CANNED GOODS' ||
    clean === 'TINNED AND CANNED GOODS'
  ) {
    return {
      key: 'FAM_TINNED_CANNED',
      standardName: 'GROCERY',
      reason: 'Canned Foods & Tins -> Grocery',
    };
  }

  if (
    clean === 'PACKING' ||
    clean === 'PACKING MATERIAL' ||
    clean === 'PACKING MATERIALS' ||
    clean === 'PACKAGING' ||
    clean === 'PACKAGING MATERIAL' ||
    clean === 'PACKAGING MATERIALS'
  ) {
    return {
      key: 'FAM_PACKING_MATERIALS',
      standardName: 'PACKAGING MATERIAL',
      reason: 'Packaging Material duplicate',
    };
  }

  if (
    clean === 'HK' ||
    clean === 'HK MATERIAL' ||
    clean === 'HK MATERIALS' ||
    clean === 'HOUSEKEEPING' ||
    clean === 'HOUSE KEEPING' ||
    clean === 'HOUSEKEEPING MATERIALS'
  ) {
    return {
      key: 'FAM_HK_MATERIALS',
      standardName: 'HK MATERIAL',
      reason: 'HK Material duplicate',
    };
  }

  if (
    clean === 'TRANSPORT' ||
    clean === 'TRANSPORT CHARGE' ||
    clean === 'TRANSPORT CHARGES' ||
    clean === 'FREIGHT' ||
    clean === 'FREIGHT CHARGES'
  ) {
    return {
      key: 'FAM_TRANSPORT_CHARGES',
      standardName: 'TRANSPORT CHARGES',
      reason: 'Transport Charges -> Expenses',
    };
  }

  if (
    clean === 'DELIVERY' ||
    clean === 'DELIVERY CHARGE' ||
    clean === 'DELIVERY CHARGES' ||
    clean === 'COURIER' ||
    clean === 'COURIER CHARGES'
  ) {
    return {
      key: 'FAM_DELIVERY_CHARGES',
      standardName: 'DELIVERY CHARGES',
      reason: 'Delivery Charges -> Expenses',
    };
  }

  // Generic skeleton (strips punctuation, AND/&, spaces, trailing S)
  const skeleton = clean
    .replace(/\bAND\b/g, '')
    .replace(/\s+/g, '')
    .replace(/S$/, '');
  return {
    key: `SKELETON_${skeleton}`,
    reason: 'Duplicate punctuation, spacing, or plural spelling',
  };
}

export function findEquivalentCategory(
  targetName: string,
  categoriesMaster: CategoryDoc[]
): CategoryDoc | undefined {
  const targetUp = targetName.trim().toUpperCase();
  const exact = categoriesMaster.find((c) => c.name.trim().toUpperCase() === targetUp);
  if (exact) return exact;
  const targetFam = getCategoryFamilyDescriptor(targetUp).key;
  return categoriesMaster.find((c) => getCategoryFamilyDescriptor(c.name).key === targetFam);
}

export function detectDuplicateCategories(
  categoriesMaster: CategoryDoc[],
  items: ItemDoc[]
): DuplicateCategoryGroup[] {
  const itemCounts = new Map<string, number>();
  const allNamesMap = new Map<string, { id: string; name: string }>();

  for (const c of categoriesMaster) {
    const up = c.name.trim().toUpperCase();
    if (!up || up === 'UNCATEGORIZED') continue;
    allNamesMap.set(up, { id: c.id, name: c.name.trim() });
  }
  for (const it of items) {
    const up = (it.category || '').trim().toUpperCase();
    if (!up || up === 'UNCATEGORIZED') continue;
    itemCounts.set(up, (itemCounts.get(up) || 0) + 1);
    if (!allNamesMap.has(up)) {
      allNamesMap.set(up, { id: '', name: it.category.trim() });
    }
  }

  const buckets = new Map<
    string,
    {
      reason: string;
      standardName?: string;
      members: DuplicateCategoryCandidate[];
    }
  >();

  for (const [up, entry] of allNamesMap.entries()) {
    const desc = getCategoryFamilyDescriptor(up);
    const stdMatch =
      STANDARD_SUBCAT_LOOKUP.has(up) || (desc.standardName && desc.standardName === up);
    const bucket = buckets.get(desc.key) || {
      reason: desc.reason,
      standardName: desc.standardName,
      members: [],
    };
    bucket.members.push({
      id: entry.id,
      name: entry.name,
      itemCount: itemCounts.get(up) || 0,
      isStandard: Boolean(stdMatch),
    });
    buckets.set(desc.key, bucket);
  }

  const groups: DuplicateCategoryGroup[] = [];
  for (const [groupKey, bucket] of buckets.entries()) {
    if (bucket.members.length < 2) continue;
    // Sort members: highest item count first, then standard name first, then alphabetical
    const sortedMembers = [...bucket.members].sort((a, b) => {
      if (b.itemCount !== a.itemCount) return b.itemCount - a.itemCount;
      if (a.isStandard !== b.isStandard) return a.isStandard ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    const stdMeta = bucket.standardName
      ? STANDARD_SUBCAT_LOOKUP.get(bucket.standardName)
      : undefined;
    const preferredMember =
      sortedMembers.find((m) => m.isStandard && m.itemCount > 0) ||
      sortedMembers.find((m) => m.itemCount > 0) ||
      sortedMembers.find((m) => m.isStandard) ||
      sortedMembers[0];

    const suggestedTarget = bucket.standardName || preferredMember.name;
    const suggestedNature =
      stdMeta?.nature ||
      classifyItemNature({ category: suggestedTarget }, undefined, categoriesMaster);
    const suggestedParent =
      stdMeta?.primaryName ||
      (suggestedNature === 'PERISHABLE'
        ? 'PERISHABLE'
        : suggestedNature === 'GENERAL'
        ? suggestedTarget === 'TRANSPORT CHARGES' || suggestedTarget === 'DELIVERY CHARGES'
          ? 'EXPENSES'
          : 'PROVISION'
        : 'NON-PERISHABLE');

    groups.push({
      groupKey,
      suggestedTarget,
      suggestedNature,
      suggestedParent,
      members: sortedMembers,
      reason: bucket.reason,
    });
  }

  return groups.sort((a, b) => a.suggestedTarget.localeCompare(b.suggestedTarget));
}

