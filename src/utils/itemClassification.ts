import {
  resolveStaffDepartments,
  type CategoryDoc,
  type ItemDoc,
  type StaffRole,
  type StaffSession,
  type StockRequisitionDoc,
} from '../types/inventory';

export type ItemNature = 'PERISHABLE' | 'DRY_GROCERY' | 'GENERAL';

export interface StandardTaxonomySubCategory {
  name: string;
  nature?: ItemNature;
  examples: string;
}

export interface StandardTaxonomyGroup {
  primaryName: string;
  nature: ItemNature;
  description: string;
  subCategories: StandardTaxonomySubCategory[];
}

export const STANDARD_HOTEL_TAXONOMY: StandardTaxonomyGroup[] = [
  {
    primaryName: 'PERISHABLE',
    nature: 'PERISHABLE',
    description:
      'Only Meat, Sea Food, Cheese & Frozen Items, Vegetables, and Fruits — daily fresh kitchen items.',
    subCategories: [
      {
        name: 'MEAT',
        nature: 'PERISHABLE',
        examples: 'Chicken, Mutton, Poultry, Eggs, Lamb',
      },
      {
        name: 'SEA FOOD',
        nature: 'PERISHABLE',
        examples: 'Fish Fillet, Prawns, Pomfret, Crab',
      },
      {
        name: 'CHEESE & FROZEN ITEMS',
        nature: 'PERISHABLE',
        examples: 'Mozzarella, Cheddar, Cream Cheese, Frozen Peas, French Fries, Sweet Corn',
      },
      {
        name: 'VEGETABLES',
        nature: 'PERISHABLE',
        examples: 'Tomato, Onion, Potato, Herbs, Lemon, Ginger, Peeled Garlic',
      },
      {
        name: 'FRUITS',
        nature: 'PERISHABLE',
        examples: 'Apple, Orange, Banana, Watermelon, Mango, Fresh Fruits',
      },
    ],
  },
  {
    primaryName: 'PROVISION',
    nature: 'DRY_GROCERY',
    description:
      'Grocery (Canned Food Tins, Edible Oils, Dry Fruits & Nuts, Spices, Rice/Dal), HK Material, Stationery, Packaging Material, and Beverages (Juices & Syrups, Soft Drinks).',
    subCategories: [
      {
        name: 'GROCERY',
        nature: 'DRY_GROCERY',
        examples:
          'Canned Food Tins, Edible Oils & Ghee, Dry Fruits & Nuts, Rice, Dal, Spices & Masalas, Sauces, Sugar & Salt, Baking Goods, Dairy',
      },
      {
        name: 'HK MATERIAL',
        nature: 'GENERAL',
        examples: 'Floor Cleaner, Dishwash Liquid, Tissues, Garbage Bags, Plates',
      },
      {
        name: 'STATIONERY',
        nature: 'GENERAL',
        examples: 'Billing Rolls, A4/A3 Paper, Pens, Registers, Stationery & Misc',
      },
      {
        name: 'PACKAGING MATERIAL',
        nature: 'GENERAL',
        examples: 'Food Containers, Biodegradable Bowls, Butter Paper, Foil, Plasto Pack, Carry Bags',
      },
      {
        name: 'BEVERAGES',
        nature: 'DRY_GROCERY',
        examples: 'Juices & Syrups, Soft Drinks, Soda, Water, Mixers, Tea & Coffee',
      },
    ],
  },
  {
    primaryName: 'EXPENSES',
    nature: 'GENERAL',
    description:
      'Gas, Ice, Charcoal, Transport & Delivery Charges, DJ & Events tracked under Operating Expenses (without affecting FIFO stock).',
    subCategories: [
      {
        name: 'GAS',
        nature: 'GENERAL',
        examples: '19 Kg / 47.5 Kg Commercial LPG Cylinders, Gas & Fuel',
      },
      {
        name: 'ICE',
        nature: 'GENERAL',
        examples: 'Ice Cubes, Ice Blocks',
      },
      {
        name: 'CHARCOAL',
        nature: 'GENERAL',
        examples: 'Char Coal, Tandoor Charcoal',
      },
      {
        name: 'TRANSPORT CHARGES',
        nature: 'GENERAL',
        examples: 'Auto / Tempo Freight, Porter, Loading & Unloading, Vendor Transport',
      },
      {
        name: 'DELIVERY CHARGES',
        nature: 'GENERAL',
        examples: 'Courier Charges, Local Delivery Fees, Shipping / Dispatch Fees',
      },
      {
        name: 'DJ & EVENTS',
        nature: 'GENERAL',
        examples: 'DJ Charges, Sound & Lighting, Event Overheads',
      },
    ],
  },
];

export const STANDARD_SUBCAT_LOOKUP = new Map<
  string,
  { name: string; primaryName: string; nature: ItemNature }
>();
for (const grp of STANDARD_HOTEL_TAXONOMY) {
  for (const sub of grp.subCategories) {
    STANDARD_SUBCAT_LOOKUP.set(sub.name.trim().toUpperCase(), {
      name: sub.name,
      primaryName: grp.primaryName,
      nature: sub.nature || grp.nature,
    });
  }
}

const NON_PERISHABLE_CAT_KEYWORDS = [
  'NON-PERISHABLE',
  'NON PERISHABLE',
  'NON_PERISHABLE',
  'PROVISION',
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
  'FRUIT',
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
  'HK MATERIAL',
  'HOUSEKEEPING',
  'PACKING',
  'PACKAGING',
  'PACKAING',
  'STATIONERY',
  'STATIONARY',
  'EXPENSE',
  'TRANSPORT',
  'DELIVERY CHARGE',
  'FREIGHT',
  'COURIER',
  'CHARCOAL',
  'CHAR COAL',
  'LPG',
  'CYLINDER',
  'LIQUOR',
  'ALCOHOL',
  'SPIRIT',
  'WINE',
  'BEER',
  'CLEANING',
  'DISPOSABLE',
  'GENERAL',
];

function matchesGeneralToken(textUp: string): boolean {
  if (!textUp) return false;
  if (GENERAL_CAT_KEYWORDS.some((kw) => textUp.includes(kw))) return true;
  if (/\bGAS\b/.test(textUp) || /\bICE\b/.test(textUp) || /\bDJ\b/.test(textUp)) return true;
  return false;
}

export function isExpenseCategoryName(
  catName?: string | null,
  categoriesMaster?: CategoryDoc[]
): boolean {
  const up = (catName || '').trim().toUpperCase();
  if (!up) return false;
  if (
    up === 'EXPENSES' ||
    up === 'GAS' ||
    up === 'GAS / FUEL' ||
    up === 'ICE' ||
    up === 'CHARCOAL' ||
    up === 'CHAR COAL' ||
    up === 'TRANSPORT CHARGES' ||
    up === 'DELIVERY CHARGES' ||
    up === 'DJ' ||
    up === 'DJ & EVENTS' ||
    up.includes('TRANSPORT') ||
    up.includes('DELIVERY CHARGE') ||
    up.includes('CHARCOAL') ||
    up.includes('CHAR COAL') ||
    /\bGAS\b/.test(up) ||
    /\bICE\b/.test(up) ||
    /\bDJ\b/.test(up)
  ) {
    return true;
  }
  if (categoriesMaster && categoriesMaster.length > 0) {
    const matched = categoriesMaster.find((c) => c.name.trim().toUpperCase() === up);
    if (matched && (matched.parentCategory || '').trim().toUpperCase() === 'EXPENSES') {
      return true;
    }
  }
  return false;
}

export function classifyItemNature(
  item?: Pick<ItemDoc, 'category' | 'subCategory' | 'itemNature'> | null,
  fallbackCategory?: string,
  categoriesMaster?: CategoryDoc[]
): ItemNature {
  const catClean = (item?.category || fallbackCategory || '').trim().toUpperCase();
  const subClean = (item?.subCategory || '').trim().toUpperCase();

  // Explicit Perishable Standard Sub-Categories (excluding CHEESE & CREAM confusion)
  const isStandardPerishableCat =
    catClean === 'PERISHABLE' ||
    catClean === 'MEAT' ||
    catClean === 'SEA FOOD' ||
    catClean === 'SEA FOODS' ||
    catClean === 'CHEESE & FROZEN ITEMS' ||
    catClean === 'CHEESE AND FROZEN ITEMS' ||
    catClean === 'FROZEN & CHEESE' ||
    catClean === 'VEGETABLES' ||
    catClean === 'FRUITS' ||
    catClean === 'FRESH FRUITS';

  // Provision / Non-Perishable / Beverages forced non-perishable guard
  const isLegacyNonPerishableForced =
    catClean === 'GROCERY' ||
    catClean === 'DAIRY PRODUCTS' ||
    catClean === 'BEVERAGES' ||
    catClean === 'SYRUPS' ||
    catClean === 'JUICES' ||
    catClean === 'SOFT DRINKS' ||
    catClean === 'CANNED FOODS' ||
    catClean === 'TINNED & CANNED GOODS' ||
    catClean === 'OILS' ||
    catClean === 'EDIBLE OILS' ||
    catClean === 'DRY FRUITS AND NUTS' ||
    catClean === 'DRY FRUITS & NUTS' ||
    subClean === 'DAIRY PRODUCTS' ||
    subClean === 'BEVERAGES' ||
    subClean === 'GROCERY';

  if (
    item?.itemNature === 'PERISHABLE' ||
    item?.itemNature === 'DRY_GROCERY' ||
    item?.itemNature === 'GENERAL'
  ) {
    if (isLegacyNonPerishableForced && item.itemNature === 'PERISHABLE') {
      return 'DRY_GROCERY';
    }
    if (isExpenseCategoryName(catClean, categoriesMaster)) {
      return 'GENERAL';
    }
    return item.itemNature;
  }

  if (isStandardPerishableCat) {
    return 'PERISHABLE';
  }
  if (isExpenseCategoryName(catClean, categoriesMaster)) {
    return 'GENERAL';
  }

  if (categoriesMaster && categoriesMaster.length > 0) {
    const matchedSub = subClean
      ? categoriesMaster.find((c) => c.name.trim().toUpperCase() === subClean)
      : undefined;
    const matchedCat = catClean
      ? categoriesMaster.find((c) => c.name.trim().toUpperCase() === catClean)
      : undefined;
    const matched = matchedCat || matchedSub;

    if (matched) {
      const mName = matched.name.trim().toUpperCase();
      const std = STANDARD_SUBCAT_LOOKUP.get(mName);
      if (std) return std.nature;

      const isLegacyWrongPerishable =
        (mName === 'BAKERY' ||
          mName === 'DAIRY PRODUCTS' ||
          mName === 'BEVERAGES' ||
          mName === 'SYRUPS' ||
          mName === 'JUICES' ||
          mName === 'SOFT DRINKS' ||
          mName === 'GROCERY') &&
        matched.itemNature === 'PERISHABLE';
      if (isLegacyWrongPerishable) {
        return 'DRY_GROCERY';
      }
      if (matched.itemNature) {
        return matched.itemNature;
      }
      if (matched.parentCategory) {
        const pCat = matched.parentCategory.trim().toUpperCase();
        if (pCat === 'EXPENSES') return 'GENERAL';
        if (pCat === 'PERISHABLE') return 'PERISHABLE';
        if (pCat === 'PROVISION' || pCat === 'NON-PERISHABLE') {
          if (matchesGeneralToken(mName)) return 'GENERAL';
          return 'DRY_GROCERY';
        }
      }
    }
  }

  const stdCat = STANDARD_SUBCAT_LOOKUP.get(catClean);
  if (stdCat) return stdCat.nature;

  if (matchesGeneralToken(catClean) || matchesGeneralToken(subClean)) {
    return 'GENERAL';
  }

  if (subClean) {
    if (NON_PERISHABLE_CAT_KEYWORDS.some((kw) => subClean.includes(kw))) return 'DRY_GROCERY';
    if (PERISHABLE_CAT_KEYWORDS.some((kw) => subClean.includes(kw))) return 'PERISHABLE';
  }

  const combined = `${catClean} ${subClean}`.trim();
  if (!combined) return 'DRY_GROCERY';
  if (
    combined.includes('CHEESE') ||
    combined.includes('FROZEN') ||
    combined.includes('MEAT') ||
    combined.includes('POULTRY') ||
    combined.includes('SEA FOOD') ||
    combined.includes('SEAFOOD') ||
    combined.includes('VEGETABLE') ||
    combined.includes('FRUIT')
  ) {
    if (!combined.includes('DRY FRUIT') && !combined.includes('DAIRY FRUIT')) {
      return 'PERISHABLE';
    }
  }
  if (NON_PERISHABLE_CAT_KEYWORDS.some((kw) => combined.includes(kw))) {
    return 'DRY_GROCERY';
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
  'BIODEGRADABLE BOWL',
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

const GAS_ITEM_TOKENS = ['LPG CYLINDER', 'PACKED LPG', 'COMMERCIAL LPG', 'GAS CYLINDER'];
const ICE_ITEM_TOKENS = ['ICE CUBE', 'ICE BLOCK', 'CRUSHED ICE'];
const CHARCOAL_ITEM_TOKENS = ['CHARCOAL', 'CHAR COAL', 'TANDOOR COAL'];

function includesAny(text: string, tokens: string[]): boolean {
  return tokens.some((tk) => text.includes(tk));
}

export function resolveStandardCategoryTarget(rawCatName: string): {
  category: string;
  subCategory?: string;
  parentCategory: string;
  nature: ItemNature;
  reason: string;
} | null {
  const up = (rawCatName || '').trim().toUpperCase();
  if (!up || up === 'UNCATEGORIZED') return null;

  const fam = getCategoryFamilyDescriptor(up);
  const target = fam.standardName;
  if (!target) return null;

  const stdMeta = STANDARD_SUBCAT_LOOKUP.get(target);
  if (!stdMeta) return null;

  let preservedSub: string | undefined;
  if (target === 'GROCERY') {
    if (up.includes('CAN') || up.includes('TINNED')) preservedSub = 'CANNED FOOD TINS';
    else if (up.includes('OIL') || up.includes('GHEE')) preservedSub = 'EDIBLE OILS';
    else if (up.includes('DRY FRUIT') || up.includes('DAIRY FRUIT') || up.includes('NUT'))
      preservedSub = 'DRY FRUITS AND NUTS';
    else if (up.includes('SPICE') || up.includes('MASALA')) preservedSub = 'SPICES & MASALAS';
    else if (up.includes('SAUCE') || up.includes('CONDIMENT') || up.includes('VINEGAR'))
      preservedSub = 'SAUCES & CONDIMENTS';
    else if (up.includes('RICE') || up.includes('DAL') || up.includes('GRAIN'))
      preservedSub = 'RICE, DAL & GRAINS';
    else if (up.includes('SUGAR') || up.includes('SALT'))
      preservedSub = 'SUGAR, SALT & DRY BEVERAGES';
    else if (up.includes('DAIRY')) preservedSub = 'DAIRY PRODUCTS';
  } else if (target === 'BEVERAGES') {
    if (up.includes('SOFT DRINK') || up.includes('COLD DRINK')) preservedSub = 'SOFT DRINKS';
    else if (up.includes('JUICE') || up.includes('SYRUP') || up.includes('SYPUS'))
      preservedSub = 'JUICES AND SYRUPS';
  } else if (target === 'MEAT') {
    if (up.includes('POULTRY') || up.includes('CHICKEN') || up.includes('EGG'))
      preservedSub = 'POULTRY & EGGS';
  }

  return {
    category: stdMeta.name,
    subCategory: preservedSub,
    parentCategory: stdMeta.primaryName,
    nature: stdMeta.nature,
    reason: fam.reason,
  };
}

export function suggestItemAudit(
  it: ItemDoc,
  categoriesMaster?: CategoryDoc[]
): ItemAuditSuggestion | null {
  const nameUp = (it.name || '').trim().toUpperCase();
  const catUp = (it.category || '').trim().toUpperCase();
  const subUp = (it.subCategory || '').trim().toUpperCase();
  const currentNature = classifyItemNature(it, undefined, categoriesMaster);

  // 0a. Gas, Ice, Charcoal, DJ, Transport/Delivery -> EXPENSES
  if (
    (includesAny(nameUp, GAS_ITEM_TOKENS) || catUp === 'GAS' || catUp === 'GAS / FUEL' || catUp === 'LPG') &&
    (catUp !== 'GAS' || currentNature !== 'GENERAL')
  ) {
    return {
      item: it,
      currentNature,
      suggestedCategory: 'GAS',
      suggestedSubCategory: 'EXPENSES',
      suggestedNature: 'GENERAL',
      reason: 'Gas / LPG cylinder belongs under EXPENSES -> GAS',
    };
  }

  if (
    (includesAny(nameUp, ICE_ITEM_TOKENS) || nameUp === 'ICE' || catUp === 'ICE' || catUp === 'ICE CUBES') &&
    (catUp !== 'ICE' || currentNature !== 'GENERAL')
  ) {
    return {
      item: it,
      currentNature,
      suggestedCategory: 'ICE',
      suggestedSubCategory: 'EXPENSES',
      suggestedNature: 'GENERAL',
      reason: 'Ice belongs under EXPENSES -> ICE',
    };
  }

  if (
    (includesAny(nameUp, CHARCOAL_ITEM_TOKENS) || catUp === 'CHARCOAL' || catUp === 'CHAR COAL') &&
    (catUp !== 'CHARCOAL' || currentNature !== 'GENERAL')
  ) {
    return {
      item: it,
      currentNature,
      suggestedCategory: 'CHARCOAL',
      suggestedSubCategory: 'EXPENSES',
      suggestedNature: 'GENERAL',
      reason: 'Charcoal belongs under EXPENSES -> CHARCOAL',
    };
  }

  if (
    (/\bDJ\b/.test(nameUp) || catUp === 'DJ' || catUp === 'DJ & EVENTS') &&
    (catUp !== 'DJ & EVENTS' || currentNature !== 'GENERAL')
  ) {
    return {
      item: it,
      currentNature,
      suggestedCategory: 'DJ & EVENTS',
      suggestedSubCategory: 'EXPENSES',
      suggestedNature: 'GENERAL',
      reason: 'DJ / Event overhead belongs under EXPENSES -> DJ & EVENTS',
    };
  }

  // 0b. Transport / Delivery / Freight charge items -> EXPENSES
  if (
    (includesAny(nameUp, EXPENSE_CHARGE_TOKENS) ||
      catUp.includes('TRANSPORT') ||
      catUp.includes('DELIVERY')) &&
    catUp !== 'TRANSPORT CHARGES' &&
    catUp !== 'DELIVERY CHARGES'
  ) {
    const isDelivery =
      nameUp.includes('DELIVERY') || nameUp.includes('COURIER') || nameUp.includes('SHIPPING');
    return {
      item: it,
      currentNature,
      suggestedCategory: isDelivery ? 'DELIVERY CHARGES' : 'TRANSPORT CHARGES',
      suggestedSubCategory: 'EXPENSES',
      suggestedNature: 'GENERAL',
      reason: 'Transport / Delivery charge should be tracked under EXPENSES',
    };
  }

  // 1. Packing / HK accidentally marked wrong
  if (includesAny(nameUp, PACKING_NAME_TOKENS) && (catUp !== 'PACKAGING MATERIAL' || currentNature !== 'GENERAL')) {
    return {
      item: it,
      currentNature,
      suggestedCategory: 'PACKAGING MATERIAL',
      suggestedSubCategory: 'PROVISION',
      suggestedNature: 'GENERAL',
      reason: 'Packaging material belongs in PROVISION -> PACKAGING MATERIAL',
    };
  }

  // 2. Non-standard / legacy category names -> map cleanly to standard 16 categories
  const mappedCat = resolveStandardCategoryTarget(catUp);
  if (mappedCat && (catUp !== mappedCat.category || currentNature !== mappedCat.nature)) {
    return {
      item: it,
      currentNature,
      suggestedCategory: mappedCat.category,
      suggestedSubCategory: mappedCat.subCategory || it.subCategory || mappedCat.parentCategory,
      suggestedNature: mappedCat.nature,
      reason: mappedCat.reason,
    };
  }

  // 3. Ghee accidentally marked Perishable -> PROVISION -> GROCERY (EDIBLE OILS)
  if (
    (nameUp === 'GHEE' || /\bGHEE\b/.test(nameUp)) &&
    (currentNature === 'PERISHABLE' || catUp.includes('DAIRY'))
  ) {
    return {
      item: it,
      currentNature,
      suggestedCategory: 'GROCERY',
      suggestedSubCategory: 'EDIBLE OILS',
      suggestedNature: 'DRY_GROCERY',
      reason: 'Ghee / Edible Oils belong in PROVISION -> GROCERY',
    };
  }

  // 4. Dry bakery / gel color / chocolate / baking -> PROVISION -> GROCERY
  if (includesAny(nameUp, DRY_BAKERY_GROCERY_TOKENS)) {
    if (currentNature !== 'DRY_GROCERY' || catUp !== 'GROCERY') {
      return {
        item: it,
        currentNature,
        suggestedCategory: 'GROCERY',
        suggestedSubCategory: subUp || 'GROCERY',
        suggestedNature: 'DRY_GROCERY',
        reason: 'Dry bakery / grocery item belongs in PROVISION -> GROCERY',
      };
    }
  }

  // 5. Dry spice powders -> PROVISION -> GROCERY
  if (includesAny(nameUp, DRY_SPICE_OR_POWDER_TOKENS) && currentNature === 'PERISHABLE') {
    return {
      item: it,
      currentNature,
      suggestedCategory: 'GROCERY',
      suggestedSubCategory: 'SPICES & MASALAS',
      suggestedNature: 'DRY_GROCERY',
      reason: 'Dry powder / masala belongs in PROVISION -> GROCERY',
    };
  }

  // 6. Tinned / Canned / Vinegar / Syrups accidentally marked Perishable
  if (includesAny(nameUp, CANNED_AND_CONDIMENT_TOKENS) && currentNature === 'PERISHABLE') {
    const isBeverageSyrup = nameUp.includes('ELDER FLOWER') || nameUp.includes('SYRUP');
    return {
      item: it,
      currentNature,
      suggestedCategory: isBeverageSyrup ? 'BEVERAGES' : 'GROCERY',
      suggestedSubCategory: isBeverageSyrup ? 'JUICES AND SYRUPS' : 'CANNED FOOD TINS',
      suggestedNature: 'DRY_GROCERY',
      reason: isBeverageSyrup
        ? 'Syrup / drink belongs in PROVISION -> BEVERAGES'
        : 'Canned food / condiment belongs in PROVISION -> GROCERY',
    };
  }

  // 7. Standard category item saved with wrong itemNature
  const stdCat = STANDARD_SUBCAT_LOOKUP.get(catUp);
  if (stdCat && it.itemNature !== stdCat.nature) {
    return {
      item: it,
      currentNature,
      suggestedCategory: stdCat.name,
      suggestedSubCategory: it.subCategory || stdCat.primaryName,
      suggestedNature: stdCat.nature,
      reason: `${stdCat.name} under ${stdCat.primaryName} uses ${itemNatureLabel(stdCat.nature)} classification`,
    };
  }

  // 8. Bakery items still marked PERISHABLE (except fresh daily bread/buns/pav)
  if (
    (catUp.includes('BAKERY') || subUp.includes('BAKERY')) &&
    currentNature === 'PERISHABLE' &&
    !includesAny(nameUp, FRESH_BAKERY_BREAD_TOKENS)
  ) {
    return {
      item: it,
      currentNature,
      suggestedCategory: 'GROCERY',
      suggestedSubCategory: 'GROCERY',
      suggestedNature: 'DRY_GROCERY',
      reason: 'Bakery dry item belongs in PROVISION -> GROCERY',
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
  return 'Provision (Non-Perishable)';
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

export function getCategoryFamilyDescriptor(rawName: string): {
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

  // Primary group containers themselves are never sub-categories to merge into MEAT etc.
  if (clean === 'PERISHABLE' || clean === 'PROVISION' || clean === 'EXPENSES') {
    return {
      key: `PRIMARY_${clean}`,
      reason: 'Primary category group',
    };
  }

  // 1. PERISHABLE -> MEAT (Meat, Mutton, Chicken, Poultry, Eggs)
  if (
    clean === 'MEAT' ||
    clean === 'MEATS' ||
    clean === 'MUTTON' ||
    clean === 'MUTTON AND MEAT' ||
    clean === 'MEAT AND MUTTON' ||
    clean === 'LAMB' ||
    clean === 'POULTRY' ||
    clean === 'CHICKEN' ||
    clean === 'EGGS' ||
    clean === 'EGG' ||
    clean === 'POULTRY AND EGGS' ||
    clean === 'CHICKEN AND EGGS'
  ) {
    return {
      key: 'FAM_MEAT',
      standardName: 'MEAT',
      reason: 'Meat, Mutton, Poultry & Eggs unified under PERISHABLE -> MEAT',
    };
  }

  // 2. PERISHABLE -> SEA FOOD
  if (
    clean === 'SEA FOOD' ||
    clean === 'SEA FOODS' ||
    clean === 'SEAFOOD' ||
    clean === 'SEAFOODS' ||
    clean === 'FISH'
  ) {
    return {
      key: 'FAM_SEA_FOOD',
      standardName: 'SEA FOOD',
      reason: 'Sea Food unified under PERISHABLE -> SEA FOOD',
    };
  }

  // 3. PERISHABLE -> CHEESE & FROZEN ITEMS
  if (
    clean === 'FROZEN AND CHEESE' ||
    clean === 'CHEESE AND FROZEN' ||
    clean === 'CHEESE AND FROZEN ITEMS' ||
    clean === 'FROZEN AND CHEESE ITEMS' ||
    clean === 'FROZEN ITEMS' ||
    clean === 'FROZEN' ||
    clean === 'CHEESE'
  ) {
    return {
      key: 'FAM_CHEESE_FROZEN',
      standardName: 'CHEESE & FROZEN ITEMS',
      reason: 'Cheese & Frozen Items unified under PERISHABLE -> CHEESE & FROZEN ITEMS',
    };
  }

  // 4. PERISHABLE -> VEGETABLES
  if (
    clean === 'VEGETABLE' ||
    clean === 'VEGETABLES' ||
    clean === 'FRESH VEGETABLES' ||
    clean === 'HERBS AND FLOWERS' ||
    clean === 'HERB AND FLOWER' ||
    clean === 'HERBS' ||
    clean === 'LEMON GINGER AND PEELED GARLIC' ||
    clean === 'LEMON GINGER GARLIC' ||
    clean === 'GINGER GARLIC LEMON'
  ) {
    return {
      key: 'FAM_VEGETABLES',
      standardName: 'VEGETABLES',
      reason: 'Vegetables, Herbs & Fresh Aromatics unified under PERISHABLE -> VEGETABLES',
    };
  }

  // 5. PERISHABLE -> FRUITS
  if (clean === 'FRUIT' || clean === 'FRUITS' || clean === 'FRESH FRUIT' || clean === 'FRESH FRUITS') {
    return {
      key: 'FAM_FRUITS',
      standardName: 'FRUITS',
      reason: 'Fruits unified under PERISHABLE -> FRUITS',
    };
  }

  // 6. PROVISION -> GROCERY (includes Canned Food Tins, Edible Oils, Dry Fruits & Nuts, Spices, Sauces, Rice/Dal, Dairy, Bakery)
  if (
    clean === 'GROCERY' ||
    clean === 'NON PERISHABLE' ||
    clean === 'DRY GROCERY' ||
    clean === 'RICE DAL AND GRAINS' ||
    clean === 'RICE DAL GRAINS' ||
    clean === 'RICE AND GRAINS' ||
    clean === 'GRAINS' ||
    clean === 'SUGAR SALT AND DRY BEVERAGES' ||
    clean === 'SUGAR AND SALT' ||
    clean === 'SAUCES AND CONDIMENTS' ||
    clean === 'SAUCES CONDIMENTS AND VINEGAR' ||
    clean === 'SAUCES' ||
    clean === 'CONDIMENTS' ||
    clean === 'BAKERY' ||
    clean === 'BAKERY AND BREAD' ||
    clean === 'DAIRY' ||
    clean === 'DAIRY PRODUCT' ||
    clean === 'DAIRY PRODUCTS' ||
    clean === 'DARIY PRODUCTS' ||
    compact === 'DAIRYPRODUCTS' ||
    clean.includes('DRY FRUIT') ||
    clean.includes('DAIRY FRUIT') ||
    compact.includes('DRYFRUIT') ||
    compact.includes('DAIRYFRUIT') ||
    clean === 'SPICE' ||
    clean === 'SPICES' ||
    clean === 'MASALA' ||
    clean === 'MASALAS' ||
    clean === 'SPICES AND MASALAS' ||
    clean === 'OIL' ||
    clean === 'OILS' ||
    clean === 'EDIBLE OIL' ||
    clean === 'EDIBLE OILS' ||
    clean === 'COOKING OIL' ||
    clean === 'COOKING OILS' ||
    clean === 'OILS AND GHEE' ||
    clean === 'COOKING OILS AND GHEE' ||
    clean === 'TINNED' ||
    clean === 'CANNED' ||
    clean === 'CANNED FOOD' ||
    clean === 'CANNED FOODS' ||
    clean === 'CANNED FOOD TIN' ||
    clean === 'CANNED FOOD TINS' ||
    clean === 'TINNED GOODS' ||
    clean === 'CANNED GOODS' ||
    clean === 'TINNED AND CANNED GOODS'
  ) {
    return {
      key: 'FAM_GROCERY',
      standardName: 'GROCERY',
      reason: 'Grocery (Canned Food Tins, Edible Oils, Dry Fruits & Nuts, Spices, Rice/Dal, Sauces) unified under PROVISION -> GROCERY',
    };
  }

  // 7. PROVISION -> BEVERAGES (includes Juices & Syrups, Soft Drinks)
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
    clean === 'SYRUPS' ||
    clean === 'JUICES AND SYRUPS' ||
    clean === 'JUICE AND SYRUP'
  ) {
    return {
      key: 'FAM_BEVERAGES',
      standardName: 'BEVERAGES',
      reason: 'Juices, Syrups & Soft Drinks unified under PROVISION -> BEVERAGES',
    };
  }

  // 8. PROVISION -> PACKAGING MATERIAL
  if (
    clean === 'PACKING' ||
    clean === 'PACKING MATERIAL' ||
    clean === 'PACKING MATERIALS' ||
    clean === 'PACKAGING' ||
    clean === 'PACKAGING MATERIAL' ||
    clean === 'PACKAGING MATERIALS' ||
    clean === 'PACKAING MATERIAL' ||
    clean === 'PACKAING MATERIALS'
  ) {
    return {
      key: 'FAM_PACKAGING_MATERIAL',
      standardName: 'PACKAGING MATERIAL',
      reason: 'Packaging Material unified under PROVISION -> PACKAGING MATERIAL',
    };
  }

  // 9. PROVISION -> HK MATERIAL
  if (
    clean === 'HK' ||
    clean === 'HK MATERIAL' ||
    clean === 'HK MATERIALS' ||
    clean === 'HOUSEKEEPING' ||
    clean === 'HOUSE KEEPING' ||
    clean === 'HOUSEKEEPING MATERIALS'
  ) {
    return {
      key: 'FAM_HK_MATERIAL',
      standardName: 'HK MATERIAL',
      reason: 'HK Material unified under PROVISION -> HK MATERIAL',
    };
  }

  // 10. PROVISION -> STATIONERY
  if (
    clean === 'STATIONERY' ||
    clean === 'STATIONARY' ||
    clean === 'STATIONERY AND MISC' ||
    clean === 'STATIONARY AND MISC'
  ) {
    return {
      key: 'FAM_STATIONERY',
      standardName: 'STATIONERY',
      reason: 'Stationery unified under PROVISION -> STATIONERY',
    };
  }

  // 11. EXPENSES -> GAS, ICE, CHARCOAL, TRANSPORT CHARGES, DELIVERY CHARGES, DJ & EVENTS
  if (clean === 'GAS' || clean === 'GAS FUEL' || clean === 'LPG' || clean === 'LPG CYLINDER') {
    return {
      key: 'FAM_EXP_GAS',
      standardName: 'GAS',
      reason: 'Gas / LPG unified under EXPENSES -> GAS',
    };
  }

  if (clean === 'ICE' || clean === 'ICE CUBE' || clean === 'ICE CUBES' || clean === 'ICE BLOCK') {
    return {
      key: 'FAM_EXP_ICE',
      standardName: 'ICE',
      reason: 'Ice unified under EXPENSES -> ICE',
    };
  }

  if (clean === 'CHARCOAL' || clean === 'CHAR COAL' || clean === 'TANDOOR COAL') {
    return {
      key: 'FAM_EXP_CHARCOAL',
      standardName: 'CHARCOAL',
      reason: 'Charcoal unified under EXPENSES -> CHARCOAL',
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
      reason: 'Transport Charges unified under EXPENSES -> TRANSPORT CHARGES',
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
      reason: 'Delivery Charges unified under EXPENSES -> DELIVERY CHARGES',
    };
  }

  if (clean === 'DJ' || clean === 'DJ CHARGES' || clean === 'DJ AND EVENTS' || clean === 'DJ EVENT') {
    return {
      key: 'FAM_EXP_DJ',
      standardName: 'DJ & EVENTS',
      reason: 'DJ & Events unified under EXPENSES -> DJ & EVENTS',
    };
  }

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
    const hasNonStandard =
      bucket.standardName &&
      bucket.members.some((m) => m.name.trim().toUpperCase() !== bucket.standardName);
    if (bucket.members.length < 2 && !hasNonStandard) continue;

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
        : isExpenseCategoryName(suggestedTarget, categoriesMaster)
        ? 'EXPENSES'
        : 'PROVISION');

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
