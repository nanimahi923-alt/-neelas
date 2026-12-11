import type { ItemDoc, StaffRole, StockRequisitionDoc } from '../types/inventory';

export type ItemNature = 'PERISHABLE' | 'DRY_GROCERY' | 'GENERAL';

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
  'HERB',
  'FLOWER',
  'CHEESE',
  'FROZEN',
  'BAKERY',
  'BREAD',
  'PERISHABLE',
];

const GENERAL_CAT_KEYWORDS = [
  'HK MATERIAL',
  'PACKING',
  'STATIONERY',
  'LIQUOR',
  'ALCOHOL',
  'SPIRIT',
  'WINE',
  'BEER',
  'CLEANING',
  'DISPOSABLE',
];

export function classifyItemNature(
  item?: Pick<ItemDoc, 'category' | 'itemNature'> | null,
  fallbackCategory?: string
): ItemNature {
  if (
    item?.itemNature === 'PERISHABLE' ||
    item?.itemNature === 'DRY_GROCERY' ||
    item?.itemNature === 'GENERAL'
  ) {
    return item.itemNature;
  }
  const cat = (item?.category || fallbackCategory || '').trim().toUpperCase();
  if (!cat) return 'DRY_GROCERY';
  if (PERISHABLE_CAT_KEYWORDS.some((kw) => cat.includes(kw))) {
    return 'PERISHABLE';
  }
  if (GENERAL_CAT_KEYWORDS.some((kw) => cat.includes(kw))) {
    return 'GENERAL';
  }
  return 'DRY_GROCERY';
}

export function itemNatureLabel(nature: ItemNature): string {
  if (nature === 'PERISHABLE') return 'Perishable';
  if (nature === 'GENERAL') return 'General / Non-Kitchen';
  return 'Dry Grocery';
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

export function isDepartmentHeadRole(role: StaffRole): boolean {
  return (
    role === 'ADMIN' ||
    role === 'KITCHEN_HEAD' ||
    role === 'BAR_MANAGER' ||
    role === 'SERVICE_MANAGER'
  );
}

export function canGiveDeptHeadApproval(role: StaffRole): boolean {
  return (
    role === 'ADMIN' ||
    role === 'KITCHEN_HEAD' ||
    role === 'BAR_MANAGER' ||
    role === 'SERVICE_MANAGER' ||
    role === 'MANAGER'
  );
}

export function canGiveSousChefApproval(role: StaffRole): boolean {
  return role === 'ADMIN' || role === 'SOUS_CHEF';
}

export function needsSousChefApproval(req: StockRequisitionDoc): boolean {
  return Boolean(req.requiresChefHeadApproval) && !req.sousChefApprovedBy;
}

export function needsDeptHeadApproval(req: StockRequisitionDoc): boolean {
  return Boolean(req.requiresChefHeadApproval) && !req.deptHeadApprovedBy;
}

export function hasPendingMandatoryApprovals(req: StockRequisitionDoc): boolean {
  return needsSousChefApproval(req) || needsDeptHeadApproval(req);
}
