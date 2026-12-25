export type WorkspaceMode = 'RESTAURANT' | 'CENTRAL_STORE';
export type WorkspaceTheme = 'STANDARD' | 'TIRUMALA';

export type StaffRole =
  | 'ADMIN'
  | 'MANAGER'
  | 'KITCHEN_HEAD'
  | 'SOUS_CHEF'
  | 'BAR_MANAGER'
  | 'SERVICE_MANAGER'
  | 'CASHIER'
  | 'STORE'
  | 'ACCOUNTS'
  | 'VIEWER'
  | 'VIEW_ALL'
  | 'DEPARTMENT';

export const STAFF_ROLES: StaffRole[] = [
  'ADMIN',
  'MANAGER',
  'KITCHEN_HEAD',
  'SOUS_CHEF',
  'BAR_MANAGER',
  'SERVICE_MANAGER',
  'STORE',
  'CASHIER',
  'ACCOUNTS',
  'DEPARTMENT',
  'VIEWER',
  'VIEW_ALL',
];

export const ROLE_LABELS: Record<StaffRole, string> = {
  ADMIN: 'Admin (Full Access)',
  MANAGER: 'Manager (Operations / Assigned Depts)',
  KITCHEN_HEAD: 'Executive Chef / Kitchen Head (Approves Kitchen Requisitions)',
  SOUS_CHEF: 'Sous Chef (Approves Kitchen Requisitions + Main Kitchen)',
  BAR_MANAGER: 'Bar Manager / Head (Approves Bar Requisitions)',
  SERVICE_MANAGER: 'Service Manager / Head (Approves Service / HK Requisitions)',
  STORE: 'Store Keeper (GRN + Dispatch + Requisition)',
  CASHIER: 'Cashier (POS Billing)',
  ACCOUNTS: 'Accounts & Finance',
  DEPARTMENT: 'Department Login (Stock Requisition)',
  VIEWER: 'Viewer (Read-Only)',
  VIEW_ALL: 'View All (All Except Users)',
};

export type TabKey =
  | 'dashboard'
  | 'current_stock'
  | 'pos_billing'
  | 'purchase_orders'
  | 'purchase_entry'
  | 'stock_requisition'
  | 'stock_out'
  | 'party_costing'
  | 'dept_costing'
  | 'opening_stock'
  | 'wastage'
  | 'masters_items'
  | 'masters_vendors'
  | 'masters_categories'
  | 'masters_departments'
  | 'masters_contracts'
  | 'masters_recipes'
  | 'vendor_payments'
  | 'expenses'
  | 'employees_attendance'
  | 'financials'
  | 'reports'
  | 'data_sync'
  | 'users';

export const ALL_TAB_LABELS: { key: TabKey; label: string; group: 'OPS' | 'MASTERS' | 'FINANCE' | 'ADMIN' }[] = [
  { key: 'dashboard', label: 'Dashboard', group: 'OPS' },
  { key: 'pos_billing', label: 'POS Customer Billing', group: 'OPS' },
  { key: 'current_stock', label: 'Current Stock', group: 'OPS' },
  { key: 'purchase_orders', label: 'Purchase Order', group: 'OPS' },
  { key: 'purchase_entry', label: 'Purchase Entry (GRN)', group: 'OPS' },
  { key: 'stock_requisition', label: 'Stock Requisition', group: 'OPS' },
  { key: 'stock_out', label: 'Stock Out / Dispatch', group: 'OPS' },
  { key: 'party_costing', label: 'Party & Event Costing', group: 'OPS' },
  { key: 'dept_costing', label: 'Dept Costing & Sales', group: 'OPS' },
  { key: 'opening_stock', label: 'Opening Stock', group: 'OPS' },
  { key: 'wastage', label: 'Wastage', group: 'OPS' },
  { key: 'masters_items', label: 'Item Master', group: 'MASTERS' },
  { key: 'masters_vendors', label: 'Vendor Master', group: 'MASTERS' },
  { key: 'masters_categories', label: 'Item Categories', group: 'MASTERS' },
  { key: 'masters_departments', label: 'Departments / Stores', group: 'MASTERS' },
  { key: 'masters_contracts', label: 'Vendor Contracts', group: 'MASTERS' },
  { key: 'masters_recipes', label: 'Recipe Master', group: 'MASTERS' },
  { key: 'vendor_payments', label: 'Vendor Payments', group: 'FINANCE' },
  { key: 'expenses', label: 'Expenses', group: 'FINANCE' },
  { key: 'employees_attendance', label: 'Staff Attendance & Payroll', group: 'FINANCE' },
  { key: 'financials', label: 'P&L & Balance Sheet', group: 'FINANCE' },
  { key: 'reports', label: 'Reports', group: 'FINANCE' },
  { key: 'data_sync', label: 'SQLite & Excel Sync', group: 'ADMIN' },
  { key: 'users', label: 'Users & Access', group: 'ADMIN' },
];

export const ROLE_DEFAULT_TABS: Record<StaffRole, TabKey[] | 'ALL' | 'ALL_EXCEPT_USERS'> = {
  ADMIN: 'ALL',
  MANAGER: 'ALL_EXCEPT_USERS',
  KITCHEN_HEAD: ['stock_requisition'],
  SOUS_CHEF: ['stock_requisition'],
  BAR_MANAGER: ['stock_requisition'],
  SERVICE_MANAGER: ['stock_requisition'],
  CASHIER: ['dashboard', 'pos_billing', 'reports'],
  STORE: [
    'dashboard',
    'current_stock',
    'masters_items',
    'purchase_orders',
    'purchase_entry',
    'stock_requisition',
    'stock_out',
    'party_costing',
    'dept_costing',
    'opening_stock',
    'wastage',
  ],
  ACCOUNTS: [
    'dashboard',
    'pos_billing',
    'dept_costing',
    'masters_vendors',
    'vendor_payments',
    'expenses',
    'employees_attendance',
    'financials',
    'reports',
  ],
  DEPARTMENT: ['stock_requisition'],
  VIEWER: ['dashboard', 'current_stock', 'reports'],
  VIEW_ALL: 'ALL_EXCEPT_USERS',
};

export const UOM_OPTIONS = [
  'KG',
  'G',
  'LTR',
  'ML',
  'NOS',
  'PCS',
  'PKT',
  'BOX',
  'BTL',
  'TIN',
  'CAN',
  'JAR',
  'BAG',
  'CRT',
  'DOZ',
  'ROLL',
  'BUNDLE',
  'TRAY',
  'LOOSE',
];

export const PACK_TYPES = [
  'LOOSE',
  'PKT',
  'BOX',
  'BTL',
  'TIN',
  'CAN',
  'JAR',
  'BAG',
  'CRT',
  'TRAY',
  'ROLL',
  'BUNDLE',
  'NOS',
];

export interface WorkspaceDoc {
  id: string;
  workspaceId: string;
  restaurantName: string;
  mode: WorkspaceMode;
  ownerUid: string;
  ownerEmail: string;
  allowedEmails: string[];
  backgroundTheme?: WorkspaceTheme;
  nonMovingThresholdDays?: number;
  execChefWhatsapp?: string;
  storeManagerWhatsapp?: string;
  nonMovingLastSentDate?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface DepartmentDoc {
  id: string;
  workspaceId: string;
  legacyId?: number;
  name: string;
  updatedAt?: unknown;
}

export interface CategoryDoc {
  id: string;
  workspaceId: string;
  legacyId?: number;
  name: string;
  parentCategory?: string;
  itemNature?: 'PERISHABLE' | 'DRY_GROCERY' | 'GENERAL';
  updatedAt?: unknown;
}

export interface SupplierDoc {
  id: string;
  workspaceId: string;
  legacyId?: number;
  name: string;
  phone?: string;
  email?: string;
  openingBalance: number;
  openingDate?: string;
  categories?: string[];
  updatedAt?: unknown;
}

export interface ItemDoc {
  id: string;
  workspaceId: string;
  legacyId?: number;
  name: string;
  department?: string;
  brand?: string;
  brands?: string[];
  hsnCode?: string;
  category: string;
  subCategory?: string;
  packSize: string;
  packQty: number;
  packCapacityUom?: string;
  uom: string;
  unit?: string;
  gst: number;
  minStock: number;
  minStockUnit?: string;
  itemNature?: 'PERISHABLE' | 'DRY_GROCERY' | 'GENERAL';
  updatedAt?: unknown;
}

export interface ItemVendorDoc {
  id: string;
  workspaceId: string;
  legacyId?: number;
  item: string;
  vendor: string;
  brand?: string;
  variation?: string;
  vendorItemCode?: string;
  updatedAt?: unknown;
}

export interface VendorContractDoc {
  id: string;
  workspaceId: string;
  legacyId?: number;
  vendor: string;
  item: string;
  rate: number;
  validFrom?: string;
  validTo?: string;
  active: boolean;
  notes?: string;
  updatedAt?: unknown;
}

export interface RecipeLine {
  item: string;
  qty: number;
  uom: string;
  lineType?: 'ITEM' | 'SUB_RECIPE';
}

export interface RecipeDoc {
  id: string;
  workspaceId: string;
  legacyId?: number;
  name: string;
  department?: string;
  sellingPrice?: number;
  recipeType: 'MENU' | 'SUB';
  yieldQty?: number;
  yieldUom?: string;
  lines: RecipeLine[];
  updatedAt?: unknown;
}

export interface PurchaseOrderLine {
  item: string;
  vendor?: string;
  brand?: string;
  category?: string;
  packSize?: string;
  packQty?: number;
  uom: string;
  qty: number;
  rate: number;
  gst?: number;
  amount: number;
  rateSource?: string;
}

export interface PurchaseOrderDoc {
  id: string;
  workspaceId: string;
  legacyId?: number;
  poNo: string;
  dt: string;
  supplier: string;
  expectedDate?: string;
  status: string;
  notes?: string;
  sentVia?: string;
  sentAt?: string;
  linkedReqNos?: string[];
  lines: PurchaseOrderLine[];
  updatedAt?: unknown;
}

export interface PurchaseDoc {
  id: string;
  workspaceId: string;
  legacyId?: number;
  dt: string;
  supplier: string;
  invoice: string;
  grnNo?: string;
  item: string;
  brand?: string;
  hsnCode?: string;
  category?: string;
  packSize?: string;
  packQty?: number;
  packCapacityUom?: string;
  uom?: string;
  qty: number;
  rate: number;
  gst?: number;
  expiryDate?: string;
  purchaseType: 'CREDIT' | 'CASH';
  purchaseDepartment?: string;
  directIssue?: 'YES' | 'NO';
  updatedAt?: unknown;
}

export interface PurchaseChargeDoc {
  id: string;
  workspaceId: string;
  legacyId?: number;
  dt: string;
  supplier: string;
  invoice: string;
  discountType?: string;
  discountValue?: number;
  discountAmount?: number;
  discountGst?: number;
  transport?: number;
  transportGst?: number;
  roundOff?: number;
  total: number;
  payMode?: string;
  payDate?: string;
  payTime?: string;
  payRef?: string;
  payNote?: string;
  updatedAt?: unknown;
}

export interface IssueDoc {
  id: string;
  workspaceId: string;
  legacyId?: number;
  dt: string;
  issueNo?: string;
  department: string;
  item: string;
  brand?: string;
  qty: number;
  unit?: string;
  packSize?: string;
  packQty?: number;
  uom?: string;
  issueUom?: string;
  issueQtyBase: number;
  note?: string;
  priceBreakup?: string;
  issueCost?: number;
  avgRate?: number;
  updatedAt?: unknown;
}

export interface DispatchDoc {
  id: string;
  workspaceId: string;
  legacyId?: number;
  dispatchNo: string;
  dt: string;
  dispatchTime?: string;
  store: string;
  vehicleNo?: string;
  driver?: string;
  driverPhone?: string;
  remarks?: string;
  status: 'DISPATCHED' | 'RECEIVED';
  receivedAt?: string;
  receivedBy?: string;
  receivedNote?: string;
  createdBy?: string;
  updatedAt?: unknown;
}

export interface OpeningStockDoc {
  id: string;
  workspaceId: string;
  legacyId?: number;
  dt: string;
  item: string;
  brand?: string;
  category?: string;
  packSize?: string;
  packQty?: number;
  packCapacityUom?: string;
  uom?: string;
  unit?: string;
  qty: number;
  rate: number;
  gst?: number;
  expiryDate?: string;
  updatedAt?: unknown;
}

export interface StockBaselineDoc {
  id: string;
  workspaceId: string;
  item: string;
  baselineDt: string;
  openingCutoffId?: number;
  purchaseCutoffId?: number;
  issueCutoffId?: number;
  wastageCutoffId?: number;
  updatedAt?: unknown;
}

export interface WastageDoc {
  id: string;
  workspaceId: string;
  legacyId?: number;
  dt: string;
  item: string;
  qty: number;
  unit: string;
  reason?: string;
  amount: number;
  updatedAt?: unknown;
}

export interface VendorTransactionDoc {
  id: string;
  workspaceId: string;
  legacyId?: number;
  dt: string;
  vendor: string;
  type: string;
  payMode?: string;
  payTime?: string;
  reference?: string;
  amount: number;
  note?: string;
  updatedAt?: unknown;
}

export interface ExpenseDoc {
  id: string;
  workspaceId: string;
  legacyId?: number;
  dt: string;
  category: string;
  department?: string;
  description?: string;
  amount: number;
  updatedAt?: unknown;
}

export interface StaffUserDoc {
  id: string;
  workspaceId: string;
  legacyId?: number;
  username: string;
  displayName?: string;
  email?: string;
  pwHash: string;
  authUid?: string;
  authEmail?: string;
  role: StaffRole;
  department?: string;
  assignedDepartments?: string[];
  location?: string;
  allowedTabs?: string[];
  canEditGrnPaymentMode?: boolean;
  active: boolean;
  createdAt?: string;
  lastLogin?: string;
  updatedAt?: unknown;
}

export interface StaffAccessDoc {
  id: string;
  workspaceId: string;
  staffDocId: string;
  username: string;
  displayName?: string;
  role: StaffRole;
  department?: string;
  assignedDepartments?: string[];
  location?: string;
  allowedTabs?: string[];
  canEditGrnPaymentMode?: boolean;
  active: boolean;
  updatedAt?: unknown;
}

export interface AuditLogDoc {
  id: string;
  workspaceId: string;
  kind: 'LOGIN' | 'APPROVAL';
  dt: string;
  user: string;
  approvedBy?: string;
  location?: string;
  device?: string;
  action?: string;
  detail?: string;
  result?: string;
}

export interface PartyMenuLine {
  recipeId?: string;
  recipeName: string;
  portionsPerGuest: number;
  sellingPrice?: number;
}

export interface PartyExtraItem {
  item: string;
  qty: number;
  uom: string;
  estimatedRate?: number;
}

export interface PartyEventDoc {
  id: string;
  workspaceId: string;
  legacyId?: number;
  partyNo: string;
  dt: string;
  partyName: string;
  clientName?: string;
  department?: string;
  guestCount: number;
  sellingRatePerPlate: number;
  wastagePct: number;
  overheadCost: number;
  menuLines: PartyMenuLine[];
  extraItems: PartyExtraItem[];
  notes?: string;
  totalIngredientCost: number;
  totalPartyCost: number;
  costPerPlate: number;
  status: 'PLANNED' | 'ISSUED';
  postedIssueNo?: string;
  createdBy?: string;
  updatedAt?: unknown;
}

export type PosOrderType = 'DINE_IN' | 'TAKEAWAY' | 'DELIVERY';
export type PosPaymentMode = 'CASH' | 'UPI' | 'CARD' | 'SPLIT' | 'DUE' | 'NC';
export type PosBillStatus = 'OPEN_KOT' | 'PAID' | 'NC' | 'CANCELLED';

export interface PosBillLine {
  recipeId?: string;
  itemName: string;
  category?: string;
  qty: number;
  kotSentQty?: number;
  rate: number;
  gstPct: number;
  notes?: string;
}

export interface PosCancelledLine {
  itemName: string;
  category?: string;
  qty: number;
  rate: number;
  amount: number;
  reason?: string;
  cancelledAt: string;
  cancelledBy: string;
  kotNo?: string;
  hadKotSent?: boolean;
}

export interface PosBillDoc {
  id: string;
  workspaceId: string;
  legacyId?: number;
  billNo: string;
  kotNo?: string;
  dt: string;
  billTime?: string;
  orderType: PosOrderType;
  tableNo?: string;
  customerName?: string;
  customerPhone?: string;
  department?: string;
  lines: PosBillLine[];
  cancelledLines?: PosCancelledLine[];
  subtotal: number;
  discountType?: 'PCT' | 'AMT';
  discountValue?: number;
  discountAmount: number;
  discountReason?: string;
  discountApprovedBy?: string;
  ncAmount?: number;
  ncReason?: string;
  ncApprovedBy?: string;
  cancelReason?: string;
  cancelledBy?: string;
  cancelledAt?: string;
  gstAmount: number;
  serviceCharge?: number;
  roundOff?: number;
  grandTotal: number;
  paymentMode: PosPaymentMode;
  cashAmount?: number;
  upiAmount?: number;
  cardAmount?: number;
  amountTendered?: number;
  changeDue?: number;
  status: PosBillStatus;
  stockDeducted?: boolean;
  postedIssueNo?: string;
  createdBy?: string;
  updatedAt?: unknown;
}

export type StockRequisitionStatus = 'PENDING' | 'APPROVED' | 'PARTIAL' | 'ISSUED' | 'REJECTED';

export interface StockRequisitionLine {
  item: string;
  category?: string;
  subCategory?: string;
  uom: string;
  packSize?: string;
  packQty?: number;
  packCapacityUom?: string;
  baseQty?: number;
  baseUom?: string;
  requestedQty: number;
  chefOriginalQty?: number;
  issuedQty?: number;
  note?: string;
}

export interface ConsolidatedRequisitionBreakdown {
  department: string;
  reqNo: string;
  item: string;
  qty: number;
  issuedQty?: number;
  uom: string;
  packSize?: string;
  packQty?: number;
  packCapacityUom?: string;
}

export type RequisitionWorkflowStage =
  | 'CHEF_REVIEW'
  | 'DEPT_REVIEW'
  | 'STORE_QUEUE'
  | 'MAIN_KITCHEN_DIST'
  | 'COMPLETED'
  | 'REJECTED';

export interface StockRequisitionDoc {
  id: string;
  workspaceId: string;
  legacyId?: number;
  reqNo: string;
  dt: string;
  neededBy?: string;
  department: string;
  requestedBy: string;
  priority: 'NORMAL' | 'URGENT';
  status: StockRequisitionStatus;
  notes?: string;
  storeRemarks?: string;
  linkedIssueNos?: string[];
  requisitionKind?: 'PERISHABLE_MAIN_KITCHEN' | 'PERISHABLE_DEPT_INDENT' | 'DRY_GROCERY' | 'GENERAL';
  workflowStage?: RequisitionWorkflowStage;
  consolidatedIntoReqNo?: string;
  sourceReqNos?: string[];
  consolidatedBreakdown?: ConsolidatedRequisitionBreakdown[];
  chefAdjustedBy?: string;
  chefApprovedBy?: string;
  chefApprovedAt?: string;
  kitchenHandedOverBy?: string;
  kitchenHandedOverAt?: string;
  requiresChefHeadApproval?: boolean;
  autoApprovedReason?: string;
  sousChefApprovedBy?: string;
  sousChefApprovedAt?: string;
  deptHeadApprovedBy?: string;
  deptHeadApprovedAt?: string;
  storeReceivedBy?: string;
  storeReceivedAt?: string;
  lines: StockRequisitionLine[];
  updatedAt?: unknown;
}

export type EmployeePayType = 'MONTHLY' | 'DAILY';
export type AttendanceStatus = 'PRESENT' | 'HALF_DAY' | 'ABSENT' | 'WEEKLY_OFF' | 'PAID_LEAVE';

export interface EmployeeDoc {
  id: string;
  workspaceId: string;
  legacyId?: number;
  name: string;
  phone?: string;
  email?: string;
  department: string;
  designation?: string;
  payType: EmployeePayType;
  monthlySalary: number;
  dailyWage: number;
  shiftHours: number;
  joinedDate?: string;
  active: boolean;
  updatedAt?: unknown;
}

export interface AttendanceLogDoc {
  id: string;
  workspaceId: string;
  legacyId?: number;
  dt: string;
  employeeId: string;
  employeeName: string;
  department: string;
  status: AttendanceStatus;
  overtimeHours?: number;
  deductionAmount?: number;
  dailyEarned: number;
  notes?: string;
  updatedAt?: unknown;
}

export interface SalaryPaymentDoc {
  id: string;
  workspaceId: string;
  legacyId?: number;
  dt: string;
  payTime?: string;
  employeeId: string;
  employeeName: string;
  department: string;
  payMode: string;
  amount: number;
  reference?: string;
  note?: string;
  updatedAt?: unknown;
}

export interface DepartmentSaleDoc {
  id: string;
  workspaceId: string;
  legacyId?: number;
  dt: string;
  department: string;
  salesNet: number;
  gstAmount: number;
  cashAmount?: number;
  upiAmount?: number;
  cardAmount?: number;
  dueAmount?: number;
  notes?: string;
  createdBy?: string;
  updatedAt?: unknown;
}

export interface DepartmentOpeningStockDoc {
  id: string;
  workspaceId: string;
  legacyId?: number;
  dt: string;
  department: string;
  item: string;
  brand?: string;
  category?: string;
  packSize?: string;
  packQty?: number;
  packCapacityUom?: string;
  uom?: string;
  unit?: string;
  qty: number;
  rate: number;
  gst?: number;
  expiryDate?: string;
  notes?: string;
  createdBy?: string;
  updatedAt?: unknown;
}

export interface WorkspaceData {
  workspace: WorkspaceDoc;
  departments: DepartmentDoc[];
  categories: CategoryDoc[];
  suppliers: SupplierDoc[];
  items: ItemDoc[];
  itemVendors: ItemVendorDoc[];
  vendorContracts: VendorContractDoc[];
  recipes: RecipeDoc[];
  purchaseOrders: PurchaseOrderDoc[];
  purchases: PurchaseDoc[];
  purchaseCharges: PurchaseChargeDoc[];
  issues: IssueDoc[];
  dispatches: DispatchDoc[];
  openingStock: OpeningStockDoc[];
  stockBaselines: StockBaselineDoc[];
  wastage: WastageDoc[];
  vendorTransactions: VendorTransactionDoc[];
  expenses: ExpenseDoc[];
  staffUsers: StaffUserDoc[];
  auditLogs: AuditLogDoc[];
  partyEvents: PartyEventDoc[];
  posBills: PosBillDoc[];
  stockRequisitions: StockRequisitionDoc[];
  employees: EmployeeDoc[];
  attendanceLogs: AttendanceLogDoc[];
  salaryPayments: SalaryPaymentDoc[];
  departmentSales: DepartmentSaleDoc[];
  departmentOpeningStock: DepartmentOpeningStockDoc[];
}

export interface StaffSession {
  username: string;
  displayName?: string;
  role: StaffRole;
  department?: string;
  assignedDepartments?: string[];
  location: string;
  allowedTabs: string[];
  canEditGrnPaymentMode?: boolean;
}

export function canSessionEditGrnPaymentMode(
  staff?: { role?: StaffRole; canEditGrnPaymentMode?: boolean } | null
): boolean {
  if (!staff) return false;
  if (staff.role === 'ADMIN') return true;
  if (typeof staff.canEditGrnPaymentMode === 'boolean') return staff.canEditGrnPaymentMode;
  return staff.role === 'STORE';
}

export function getStaffDisplayName(
  staff?: { displayName?: string | null; username?: string | null } | null
): string {
  if (!staff) return '';
  return (staff.displayName || '').trim() || (staff.username || '').trim();
}

export function resolveStaffDepartments(
  session?: Pick<StaffSession, 'department' | 'assignedDepartments'> | null
): string[] {
  if (!session) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (val?: string) => {
    const clean = (val || '').trim();
    if (!clean) return;
    const key = clean.toUpperCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  };
  if (Array.isArray(session.assignedDepartments)) {
    session.assignedDepartments.forEach(add);
  }
  if (out.length === 0 && session.department) {
    add(session.department);
  }
  return out;
}

export const DEPARTMENT_LANDING_ROLES: StaffRole[] = [
  'DEPARTMENT',
  'KITCHEN_HEAD',
  'SOUS_CHEF',
  'BAR_MANAGER',
  'SERVICE_MANAGER',
];

