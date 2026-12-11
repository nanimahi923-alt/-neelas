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
    description: 'Daily fresh items — requested by kitchens -> consolidated by Main Kitchen Chef -> total qty to Store.',
    subCategories: [
      { name: 'VEGETABLES', examples: 'Local Tomato, Onion, Potato, Carrot, Beans, Capsicum' },
      { name: 'LEMON, GINGER & PEELED GARLIC', examples: 'Lemon, Fresh Ginger, Peeled Garlic' },
      { name: 'HERBS & FLOWERS', examples: 'Coriander, Mint, Curry Leaves, Basil, Garnish Herbs' },
      { name: 'FRESH FRUITS', examples: 'Apple, Orange, Pineapple, Watermelon, Banana' },
      { name: 'POULTRY & EGGS', examples: 'Chicken Curry Cut, Boneless Chicken, Eggs' },
      { name: 'MUTTON & MEAT', examples: 'Mutton Boneless, Mutton Curry Cut, Lamb' },
      { name: 'SEA FOODS', examples: 'Fish Fillet, Prawns, Pomfret, Crab' },
      { name: 'DAIRY PRODUCTS', examples: 'Fresh Milk, Curd, Paneer, Fresh Cream, Butter' },
      { name: 'CHEESE & FROZEN ITEMS', examples: 'Mozzarella, Cheddar, Frozen Peas, French Fries, Sweet Corn' },
      { name: 'BAKERY & BREAD', examples: 'Pav, Burger Buns, Sandwich Bread, Croissant' },
    ],
  },
  {
    primaryName: 'NON-PERISHABLE / PROVISIONS',
    nature: 'DRY_GROCERY',
    description: 'Shelf-stable dry provisions & groceries — kitchen requisitions approved by Sous Chef / Executive Chef.',
    subCategories: [
      { name: 'RICE, DAL & GRAINS', examples: 'Basmati Rice, Sona Masoori, Toor Dal, Maida, Besan, Atta' },
      { name: 'SPICES & MASALAS', examples: 'Turmeric, Chilli Powder, Jeera, Garam Masala, Pepper, Cardamom' },
      { name: 'COOKING OILS & GHEE', examples: 'Sunflower Oil, Refined Oil, Groundnut Oil, Tinned Ghee' },
      { name: 'DRY FRUITS & NUTS', examples: 'Cashew, Almonds, Raisins, Pistachio, Melon Seeds' },
      { name: 'SAUCES, CONDIMENTS & VINEGAR', examples: 'Soy Sauce, Tomato Ketchup, Vinegar, Mayo, Chilli Paste' },
      { name: 'TINNED & CANNED GOODS', examples: 'Coconut Milk Tin, Olives, Jalapenos, Baked Beans' },
      { name: 'SUGAR, SALT & DRY BEVERAGES', examples: 'Sugar, Iodized Salt, Tea Dust, Coffee Powder' },
    ],
  },
  {
    primaryName: 'GENERAL / NON-KITCHEN',
    nature: 'GENERAL',
    description: 'Housekeeping, Packing, Bar Liquor, and Stationery materials.',
    subCategories: [
      { name: 'HK MATERIALS', examples: 'Floor Cleaner, Dishwash Liquid, Tissues, Garbage Bags' },
      { name: 'PACKING MATERIALS', examples: 'Food Containers, Foil, Cling Wrap, Carry Bags' },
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
  'SPICE',
  'MASALA',
  'DAL',
  'RICE',
  'GRAIN',
  'FLOUR',
  'OIL',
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
  'DAIRY',
  'MILK',
  'PANEER',
  'CURD',
  'CREAM',
  'BUTTER',
  'HERB',
  'FLOWER',
  'LEMON',
  'GINGER',
  'GARLIC',
  'PEELED',
  'CHEESE',
  'FROZEN',
  'BAKERY',
  'BREAD',
  'PERISHABLE',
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
    const matched = categoriesMaster.find(
      (c) =>
        (subClean && c.name.trim().toUpperCase() === subClean) ||
        (catClean && c.name.trim().toUpperCase() === catClean)
    );
    if (matched?.itemNature) {
      return matched.itemNature;
    }
    if (matched?.parentCategory) {
      const pCat = matched.parentCategory.trim().toUpperCase();
      if (NON_PERISHABLE_CAT_KEYWORDS.some((kw) => pCat.includes(kw))) return 'DRY_GROCERY';
      if (PERISHABLE_CAT_KEYWORDS.some((kw) => pCat.includes(kw))) return 'PERISHABLE';
      if (GENERAL_CAT_KEYWORDS.some((kw) => pCat.includes(kw))) return 'GENERAL';
    }
  }

  const combined = `${catClean} ${subClean}`.trim();
  if (!combined) return 'DRY_GROCERY';
  if (NON_PERISHABLE_CAT_KEYWORDS.some((kw) => combined.includes(kw))) {
    return 'DRY_GROCERY';
  }
  if (PERISHABLE_CAT_KEYWORDS.some((kw) => combined.includes(kw))) {
    return 'PERISHABLE';
  }
  if (GENERAL_CAT_KEYWORDS.some((kw) => combined.includes(kw))) {
    return 'GENERAL';
  }
  return 'DRY_GROCERY';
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
