import type { CategoryDoc, ItemDoc, StaffRole, StockRequisitionDoc } from '../types/inventory';

export type ItemNature = 'PERISHABLE' | 'DRY_GROCERY' | 'GENERAL';

export interface StandardTaxonomyGroup {
  primaryName: string;
  nature: ItemNature;
  description: string;
  subCategories: { name: string; examples: string }[];
}

export const STANDARD_HOTEL_TAXONOMY: StandardTaxonomyGroup[] = [
  {
    primaryName: 'PERISHABLE',
    nature: 'PERISHABLE',
    description:
      'Daily fresh items — requested by kitchens -> consolidated by Main Kitchen Chef -> total qty to Store.',
    subCategories: [
      { name: 'VEGETABLES', examples: 'Local Tomato, Onion, Potato, Carrot, Beans, Capsicum' },
      { name: 'LEMON, GINGER & PEELED GARLIC', examples: 'Lemon, Fresh Ginger, Peeled Garlic' },
      { name: 'HERBS & FLOWERS', examples: 'Coriander, Mint, Curry Leaves, Basil, Garnish Herbs' },
      { name: 'FRESH FRUITS', examples: 'Apple, Orange, Pineapple, Watermelon, Banana' },
      { name: 'POULTRY & EGGS', examples: 'Chicken Curry Cut, Boneless Chicken, Eggs' },
      { name: 'MUTTON & MEAT', examples: 'Mutton Boneless, Mutton Curry Cut, Lamb' },
      { name: 'SEA FOODS', examples: 'Fish Fillet, Prawns, Pomfret, Crab' },
      { name: 'DAIRY PRODUCTS', examples: 'Fresh Milk, Curd, Paneer, Fresh Cream, Fresh Butter' },
      { name: 'CHEESE & FROZEN ITEMS', examples: 'Mozzarella, Cheddar, Frozen Peas, French Fries, Sweet Corn' },
      { name: 'FRESH BREAD & BUNS', examples: 'Fresh Pav, Burger Buns, Sandwich Bread, Fresh Croissant' },
    ],
  },
  {
    primaryName: 'NON-PERISHABLE / PROVISIONS',
    nature: 'DRY_GROCERY',
    description:
      'Shelf-stable provisions, grocery & dry bakery goods — kitchen requisitions approved by Sous Chef / Executive Chef.',
    subCategories: [
      {
        name: 'GROCERY',
        examples:
          'Gel Color, Baking Powder, Baking Soda, Cocoa, Chocolate, Veg Gelatine, Yeast, Bread Crumbs, Cornflour, Pasta, Noodles, Papad',
      },
      {
        name: 'BAKERY & CONFECTIONERY',
        examples:
          'Fondant, Cake Gel, Cake Premix, Sprinkles, Glaze, Vanilla Essence, Isomalt, Glucose Syrup, Whipping Powder',
      },
      { name: 'RICE, DAL & GRAINS', examples: 'Basmati Rice, Sona Masoori, Toor Dal, Maida, Besan, Atta' },
      { name: 'SPICES & MASALAS', examples: 'Turmeric, Chilli Powder, Jeera, Garam Masala, Pepper, Cardamom' },
      { name: 'COOKING OILS & GHEE', examples: 'Sunflower Oil, Refined Oil, Groundnut Oil, Tinned Ghee' },
      { name: 'DRY FRUITS & NUTS', examples: 'Cashew, Almonds, Raisins, Pistachio, Melon Seeds' },
      { name: 'SAUCES, CONDIMENTS & VINEGAR', examples: 'Soy Sauce, Tomato Ketchup, Vinegar, Mayo, Chilli Paste' },
      { name: 'TINNED & CANNED GOODS', examples: 'Coconut Milk Tin, Mango Pulp, Olives, Jalapenos, Baked Beans' },
      { name: 'SUGAR, SALT & DRY BEVERAGES', examples: 'Sugar, Iodized Salt, Tea Dust, Coffee Powder, Honey' },
    ],
  },
  {
    primaryName: 'GENERAL / NON-KITCHEN',
    nature: 'GENERAL',
    description: 'Housekeeping, Packing, Bar Liquor, and Stationery materials.',
    subCategories: [
      { name: 'HK MATERIALS', examples: 'Floor Cleaner, Dishwash Liquid, Tissues, Garbage Bags' },
      { name: 'PACKING MATERIALS', examples: 'Food Containers, Butter Paper, Foil, Cling Wrap, Carry Bags' },
      { name: 'BAR & LIQUOR', examples: 'Spirits, Wines, Beers, Mixers, Syrups' },
      { name: 'STATIONERY & MISC', examples: 'Billing Rolls, Pens, Registers' },
    ],
  },
];

const NON_PERISHABLE_CAT_KEYWORDS = [
  'NON-PERISHABLE',
  'NON PERISHABLE',
  'NON_PERISHABLE',
  'PROVISION',
  'DRY GROCERY',
  'GROCERY',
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
  'SYRUP',
  'BEVERAGE',
  'JUICE',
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
  'DAIRY',
  'MILK',
  'PANEER',
  'CURD',
  'CREAM',
  'FRESH BUTTER',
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
  'HK MATERIAL',
  'HOUSEKEEPING',
  'PACKING',
  'STATIONERY',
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
  if (
    item?.itemNature === 'PERISHABLE' ||
    item?.itemNature === 'DRY_GROCERY' ||
    item?.itemNature === 'GENERAL'
  ) {
    return item.itemNature;
  }

  const catClean = (item?.category || fallbackCategory || '').trim().toUpperCase();
  const subClean = (item?.subCategory || '').trim().toUpperCase();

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
      // Guard legacy stale 'BAKERY' category rows that were wrongly saved as PERISHABLE
      const isLegacyWrongBakery =
        mName === 'BAKERY' &&
        matched.itemNature === 'PERISHABLE';
      if (!isLegacyWrongBakery && matched.itemNature) {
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

export function suggestItemAudit(
  it: ItemDoc,
  categoriesMaster?: CategoryDoc[]
): ItemAuditSuggestion | null {
  const nameUp = (it.name || '').trim().toUpperCase();
  const catUp = (it.category || '').trim().toUpperCase();
  const subUp = (it.subCategory || '').trim().toUpperCase();
  const currentNature = classifyItemNature(it, undefined, categoriesMaster);

  // 1. Packing / HK accidentally marked perishable (e.g. BUTTER PAPER matching BUTTER)
  if (includesAny(nameUp, PACKING_NAME_TOKENS) && currentNature !== 'GENERAL') {
    return {
      item: it,
      currentNature,
      suggestedCategory: 'GENERAL / NON-KITCHEN',
      suggestedSubCategory: 'PACKING MATERIALS',
      suggestedNature: 'GENERAL',
      reason: 'Packing material should be General / Non-Kitchen (not Perishable)',
    };
  }

  // 2. Ghee accidentally under DAIRY PRODUCTS / Perishable
  if (
    (nameUp === 'GHEE' || /\bGHEE\b/.test(nameUp)) &&
    (currentNature === 'PERISHABLE' || catUp.includes('DAIRY'))
  ) {
    return {
      item: it,
      currentNature,
      suggestedCategory: 'NON-PERISHABLE / PROVISIONS',
      suggestedSubCategory: 'COOKING OILS & GHEE',
      suggestedNature: 'DRY_GROCERY',
      reason: 'Ghee is shelf-stable Provisions (Cooking Oils & Ghee), not Perishable Dairy',
    };
  }

  // 3. Gel Color, Baking Powder, Cocoa, Chocolate, Fondant, Gelatine, Bread Crumbs, Essence, etc.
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
        suggestedCategory: 'NON-PERISHABLE / PROVISIONS',
        suggestedSubCategory: 'GROCERY',
        suggestedNature: 'DRY_GROCERY',
        reason: 'Dry bakery / gel color / grocery item belongs in Provision -> Sub-Category: GROCERY',
      };
    }
  }

  // 4. Dry spice powders (Garlic Powder, Ginger Powder, Onion Powder, etc.)
  if (includesAny(nameUp, DRY_SPICE_OR_POWDER_TOKENS) && currentNature === 'PERISHABLE') {
    return {
      item: it,
      currentNature,
      suggestedCategory: 'NON-PERISHABLE / PROVISIONS',
      suggestedSubCategory: 'SPICES & MASALAS',
      suggestedNature: 'DRY_GROCERY',
      reason: 'Dry powder / masala is Non-Perishable Provisions (not fresh perishable)',
    };
  }

  // 5. Tinned / Canned / Vinegar / Syrups accidentally marked Perishable (e.g. Coconut Milk, Mango Pulp, Elder Flower Syrup)
  if (includesAny(nameUp, CANNED_AND_CONDIMENT_TOKENS) && currentNature === 'PERISHABLE') {
    const isTin =
      nameUp.includes('PULP') ||
      nameUp.includes('PUREE') ||
      nameUp.includes('COCONUT MILK') ||
      nameUp.includes('OLIVE') ||
      nameUp.includes('CAPER') ||
      nameUp.includes('BEAN') ||
      nameUp.includes('CHERRY') ||
      nameUp.includes('BAMBOO');
    return {
      item: it,
      currentNature,
      suggestedCategory: 'NON-PERISHABLE / PROVISIONS',
      suggestedSubCategory: isTin ? 'TINNED & CANNED GOODS' : 'SAUCES, CONDIMENTS & VINEGAR',
      suggestedNature: 'DRY_GROCERY',
      reason: 'Tinned / syrup / condiment item belongs in Non-Perishable Provisions',
    };
  }

  // 6. Any other item sitting in BAKERY / BAKERY & BREAD still marked PERISHABLE (except fresh daily bread/buns/pav)
  if (
    (catUp.includes('BAKERY') || subUp.includes('BAKERY')) &&
    currentNature === 'PERISHABLE' &&
    !includesAny(nameUp, FRESH_BAKERY_BREAD_TOKENS)
  ) {
    return {
      item: it,
      currentNature,
      suggestedCategory: 'NON-PERISHABLE / PROVISIONS',
      suggestedSubCategory: 'GROCERY',
      suggestedNature: 'DRY_GROCERY',
      reason: 'Bakery category item is Provisions (Sub-Category: GROCERY), not Perishable',
    };
  }

  // 7. Items whose category/subCategory is explicitly dry grocery / provisions but saved itemNature === 'PERISHABLE'
  if (
    it.itemNature === 'PERISHABLE' &&
    (NON_PERISHABLE_CAT_KEYWORDS.some((kw) => catUp.includes(kw) || subUp.includes(kw)) &&
      !includesAny(nameUp, FRESH_BAKERY_BREAD_TOKENS))
  ) {
    return {
      item: it,
      currentNature,
      suggestedCategory: catUp.includes('BAKERY') ? 'NON-PERISHABLE / PROVISIONS' : it.category,
      suggestedSubCategory: it.subCategory || (catUp.includes('BAKERY') ? 'GROCERY' : 'GROCERY'),
      suggestedNature: 'DRY_GROCERY',
      reason: 'Category indicates Non-Perishable / Provisions, but item was saved as Perishable',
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
  if (nature === 'GENERAL') return 'General / Non-Kitchen';
  return 'Non-Perishable / Provisions';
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

export function isNonKitchenDepartment(deptName?: string | null): boolean {
  const clean = (deptName || '').trim().toUpperCase();
  if (!clean) return false;
  return (
    clean.includes('BAR') ||
    clean.includes('SERVICE') ||
    clean.includes('STEWARD') ||
    clean.includes('HOUSEKEEP') ||
    clean.includes('HK') ||
    clean.includes('FRONT OFFICE')
  );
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

export function needsSousChefApproval(req: StockRequisitionDoc): boolean {
  return Boolean(req.requiresChefHeadApproval) && !req.sousChefApprovedBy;
}

export function needsDeptHeadApproval(req: StockRequisitionDoc): boolean {
  return Boolean(req.requiresChefHeadApproval) && !req.deptHeadApprovedBy;
}

export function hasPendingMandatoryApprovals(req: StockRequisitionDoc): boolean {
  if (req.requisitionKind === 'PERISHABLE_DEPT_INDENT' && !req.consolidatedIntoReqNo) {
    return true;
  }
  if (req.workflowStage === 'CHEF_REVIEW') {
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
      standardName: 'MUTTON & MEAT',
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
      standardName: 'DRY FRUITS & NUTS',
      reason: 'Dry Fruits & Nuts spelling / spacing duplicate',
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
      standardName: 'SEA FOODS',
      reason: 'Sea Foods spacing / plural duplicate',
    };
  }

  if (
    clean === 'POULTRY' ||
    clean === 'CHICKEN' ||
    clean === 'EGGS' ||
    clean === 'POULTRY AND EGGS' ||
    clean === 'CHICKEN AND EGGS'
  ) {
    return {
      key: 'FAM_POULTRY_EGGS',
      standardName: 'POULTRY & EGGS',
      reason: 'Poultry / Chicken / Eggs duplicate',
    };
  }

  if (clean === 'DAIRY' || clean === 'DAIRY PRODUCT' || clean === 'DAIRY PRODUCTS' || compact === 'DAIRYPRODUCTS') {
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
      standardName: 'CHEESE & FROZEN ITEMS',
      reason: 'Cheese & Frozen Items duplicate',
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
      standardName: 'SPICES & MASALAS',
      reason: 'Spices & Masalas duplicate',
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
      standardName: 'COOKING OILS & GHEE',
      reason: 'Cooking Oils & Ghee duplicate',
    };
  }

  if (
    clean === 'RICE' ||
    clean === 'RICE AND DAL' ||
    clean === 'RICE DAL AND GRAINS' ||
    clean === 'GRAINS' ||
    clean === 'PULSES' ||
    clean === 'DAL AND PULSES'
  ) {
    return {
      key: 'FAM_RICE_DAL_GRAINS',
      standardName: 'RICE, DAL & GRAINS',
      reason: 'Rice, Dal & Grains duplicate',
    };
  }

  if (
    clean === 'SAUCE' ||
    clean === 'SAUCES' ||
    clean === 'CONDIMENTS' ||
    clean === 'SAUCES AND CONDIMENTS' ||
    clean === 'SAUCES CONDIMENTS AND VINEGAR'
  ) {
    return {
      key: 'FAM_SAUCES_CONDIMENTS',
      standardName: 'SAUCES, CONDIMENTS & VINEGAR',
      reason: 'Sauces & Condiments duplicate',
    };
  }

  if (
    clean === 'TINNED' ||
    clean === 'CANNED' ||
    clean === 'TINNED GOODS' ||
    clean === 'CANNED GOODS' ||
    clean === 'TINNED AND CANNED GOODS'
  ) {
    return {
      key: 'FAM_TINNED_CANNED',
      standardName: 'TINNED & CANNED GOODS',
      reason: 'Tinned & Canned Goods duplicate',
    };
  }

  if (clean === 'PACKING' || clean === 'PACKING MATERIAL' || clean === 'PACKING MATERIALS') {
    return {
      key: 'FAM_PACKING_MATERIALS',
      standardName: 'PACKING MATERIALS',
      reason: 'Packing Materials duplicate',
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
      standardName: 'HK MATERIALS',
      reason: 'Housekeeping / HK Materials duplicate',
    };
  }

  if (clean === 'JUICE' || clean === 'JUICE S' || clean === 'JUICES') {
    return { key: 'FAM_JUICES', standardName: 'JUICES', reason: 'Juices spacing/typo duplicate' };
  }

  if (clean === 'SYPUS' || clean === 'SYRUP' || clean === 'SYRUPS') {
    return { key: 'FAM_SYRUPS', standardName: 'SYRUPS', reason: 'Syrups typo/plural duplicate' };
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
        ? 'GENERAL / NON-KITCHEN'
        : 'NON-PERISHABLE / PROVISIONS');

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

