import initSqlJs, { type QueryExecResult, type SqlJsDatabase } from 'sql.js';
import { deleteField } from 'firebase/firestore';
import * as XLSX from 'xlsx';
import type {
  PurchaseOrderLine,
  RecipeLine,
  StaffRole,
  WorkspaceData,
} from '../types/inventory';
import { STAFF_ROLES } from '../types/inventory';
import { hashPassword } from './crypto';
import { clampStr, SubcollectionName } from '../services/firestoreService';
import { normKey, nowDateTimeStr, sanitizeDocId, todayStr } from './fifo';

let sqlModulePromise: ReturnType<typeof initSqlJs> | null = null;

function getSqlJs() {
  if (!sqlModulePromise) {
    sqlModulePromise = initSqlJs({
      locateFile: () => '/sql-wasm.wasm',
    });
  }
  return sqlModulePromise;
}

function queryRows(db: SqlJsDatabase, sql: string): Record<string, unknown>[] {
  try {
    const res: QueryExecResult[] = db.exec(sql);
    if (!res.length) return [];
    const { columns, values } = res[0];
    return values.map((row) => {
      const obj: Record<string, unknown> = {};
      columns.forEach((c, idx) => {
        obj[c] = row[idx];
      });
      return obj;
    });
  } catch {
    return [];
  }
}

function tableExists(db: SqlJsDatabase, name: string): boolean {
  const rows = queryRows(
    db,
    `SELECT name FROM sqlite_master WHERE type='table' AND name='${name.replace(/'/g, "''")}'`
  );
  return rows.length > 0;
}

export interface SqliteImportSummary {
  restaurantName: string;
  isCentralStore: boolean;
  counts: Record<string, number>;
  ops: { sub: SubcollectionName; docId: string; data: Record<string, unknown> }[];
}

function safeDate(raw: unknown, fallback = todayStr()): string {
  const s = String(raw || '').trim();
  if (s.length >= 8) return s.slice(0, 25);
  return fallback;
}

export async function parseSqliteDatabaseFile(
  fileBuffer: ArrayBuffer,
  existingData: WorkspaceData | null
): Promise<SqliteImportSummary> {
  const SQL = await getSqlJs();
  const sqlDb = new SQL.Database(new Uint8Array(fileBuffer));

  try {
    let restaurantName = '';
    if (tableExists(sqlDb, 'app_settings')) {
      const settings = queryRows(sqlDb, 'SELECT key, value FROM app_settings');
      const r = settings.find((s) => String(s.key) === 'restaurant_name');
      if (r && r.value) restaurantName = clampStr(r.value, 160);
    }

    const isCentralStore = tableExists(sqlDb, 'dispatches');
    const ops: { sub: SubcollectionName; docId: string; data: Record<string, unknown> }[] = [];
    const counts: Record<string, number> = {};

    const bump = (label: string) => {
      counts[label] = (counts[label] || 0) + 1;
    };

    // Existing name/id lookup sets so re-imports never duplicate records or erase data
    const existingDeptNames = new Set((existingData?.departments || []).map((d) => normKey(d.name)));
    const existingCatNames = new Set((existingData?.categories || []).map((c) => normKey(c.name)));
    const existingSupNames = new Set((existingData?.suppliers || []).map((s) => normKey(s.name)));
    const existingItemNames = new Set((existingData?.items || []).map((i) => normKey(i.name)));

    // 1. Departments
    if (tableExists(sqlDb, 'departments')) {
      for (const r of queryRows(sqlDb, 'SELECT id, name FROM departments')) {
        const name = clampStr(r.name, 120);
        if (!name) continue;
        const docId = existingDeptNames.has(normKey(name))
          ? existingData!.departments.find((d) => normKey(d.name) === normKey(name))!.id
          : sanitizeDocId(`dept_${r.id ?? name}`);
        ops.push({
          sub: 'departments',
          docId,
          data: { legacyId: Number(r.id || 0), name },
        });
        bump('departments');
      }
    }

    // 2. Categories
    if (tableExists(sqlDb, 'categories')) {
      for (const r of queryRows(sqlDb, 'SELECT id, name FROM categories')) {
        const name = clampStr(r.name, 120);
        if (!name) continue;
        const docId = existingCatNames.has(normKey(name))
          ? existingData!.categories.find((c) => normKey(c.name) === normKey(name))!.id
          : sanitizeDocId(`cat_${r.id ?? name}`);
        ops.push({
          sub: 'categories',
          docId,
          data: { legacyId: Number(r.id || 0), name },
        });
        bump('categories');
      }
    }

    // 3. Vendor Categories + Suppliers
    const vendorCatMap = new Map<string, string[]>();
    if (tableExists(sqlDb, 'vendor_categories')) {
      for (const vc of queryRows(sqlDb, 'SELECT vendor, category FROM vendor_categories')) {
        const v = normKey(String(vc.vendor || ''));
        const cat = clampStr(vc.category, 120);
        if (v && cat) {
          const arr = vendorCatMap.get(v) || [];
          if (!arr.includes(cat)) arr.push(cat);
          vendorCatMap.set(v, arr);
        }
      }
    }

    if (tableExists(sqlDb, 'suppliers')) {
      for (const r of queryRows(sqlDb, 'SELECT * FROM suppliers')) {
        const name = clampStr(r.name, 160);
        if (!name) continue;
        const docId = existingSupNames.has(normKey(name))
          ? existingData!.suppliers.find((s) => normKey(s.name) === normKey(name))!.id
          : sanitizeDocId(`sup_${r.id ?? name}`);
        const cats = (vendorCatMap.get(normKey(name)) || []).slice(0, 50);
        ops.push({
          sub: 'suppliers',
          docId,
          data: {
            legacyId: Number(r.id || 0),
            name,
            phone: clampStr(r.phone, 40),
            openingBalance: Number(r.opening_balance || 0),
            openingDate: clampStr(r.opening_date, 20),
            categories: cats,
          },
        });
        bump('suppliers');
      }
    }

    // 4. Items
    if (tableExists(sqlDb, 'items')) {
      for (const r of queryRows(sqlDb, 'SELECT * FROM items')) {
        const name = clampStr(r.name, 180);
        if (!name) continue;
        const uom = clampStr(r.uom || r.unit || 'NOS', 40).toUpperCase() || 'NOS';
        const packQtyNum = Number(r.pack_qty || 1);
        const docId = existingItemNames.has(normKey(name))
          ? existingData!.items.find((i) => normKey(i.name) === normKey(name))!.id
          : sanitizeDocId(`item_${r.id ?? name}`);
        ops.push({
          sub: 'items',
          docId,
          data: {
            legacyId: Number(r.id || 0),
            name,
            department: clampStr(r.department, 120),
            brand: clampStr(r.brand, 120),
            hsnCode: clampStr(r.hsn_code ?? r.hsn, 30),
            category: clampStr(r.category || 'GENERAL', 120) || 'GENERAL',
            packSize: clampStr(r.pack_size || 'LOOSE', 40) || 'LOOSE',
            packQty: packQtyNum > 0 ? packQtyNum : 1,
            packCapacityUom: clampStr(r.pack_capacity_uom || uom, 40).toUpperCase() || uom,
            uom,
            unit: clampStr(r.unit || uom, 40).toUpperCase() || uom,
            gst: Math.min(100, Math.max(0, Number(r.gst || 0))),
            minStock: Math.max(0, Number(r.min_stock || 0)),
            minStockUnit: clampStr(r.min_stock_unit || uom, 40).toUpperCase() || uom,
          },
        });
        bump('items');
      }
    }

    // 5. Item-Vendor Variations
    if (tableExists(sqlDb, 'item_vendors')) {
      for (const r of queryRows(sqlDb, 'SELECT * FROM item_vendors')) {
        const item = clampStr(r.item, 180);
        const vendor = clampStr(r.vendor, 160);
        if (!item || !vendor) continue;
        ops.push({
          sub: 'itemVendors',
          docId: sanitizeDocId(`iv_${r.id ?? `${item}_${vendor}`}`),
          data: {
            legacyId: Number(r.id || 0),
            item,
            vendor,
            brand: clampStr(r.brand, 120),
            variation: clampStr(r.variation, 160),
            vendorItemCode: clampStr(r.vendor_item_code, 80),
          },
        });
        bump('itemVendors');
      }
    }

    // 6. Vendor Contracts
    if (tableExists(sqlDb, 'vendor_contracts')) {
      for (const r of queryRows(sqlDb, 'SELECT * FROM vendor_contracts')) {
        const vendor = clampStr(r.vendor, 160);
        const item = clampStr(r.item, 180);
        const rate = Number(r.rate || 0);
        if (!vendor || !item || rate <= 0) continue;
        ops.push({
          sub: 'vendorContracts',
          docId: sanitizeDocId(`vc_${r.id ?? `${vendor}_${item}`}`),
          data: {
            legacyId: Number(r.id || 0),
            vendor,
            item,
            rate,
            validFrom: clampStr(r.valid_from, 20),
            validTo: clampStr(r.valid_to, 20),
            active: Number(r.active ?? 1) === 1,
            notes: clampStr(r.notes, 300),
          },
        });
        bump('vendorContracts');
      }
    }

    // 7. Recipes + Recipe Lines
    if (tableExists(sqlDb, 'recipes')) {
      const recipeLines = tableExists(sqlDb, 'recipe_lines')
        ? queryRows(sqlDb, 'SELECT * FROM recipe_lines')
        : [];
      const linesByRecipe = new Map<number, RecipeLine[]>();
      for (const l of recipeLines) {
        const rid = Number(l.recipe_id || 0);
        const arr = linesByRecipe.get(rid) || [];
        arr.push({
          item: clampStr(l.item, 180),
          qty: Number(l.qty || 0),
          uom: clampStr(l.uom || 'NOS', 40),
          lineType: String(l.line_type || 'ITEM').toUpperCase() === 'SUB_RECIPE' ? 'SUB_RECIPE' : 'ITEM',
        });
        linesByRecipe.set(rid, arr);
      }

      for (const r of queryRows(sqlDb, 'SELECT * FROM recipes')) {
        const name = clampStr(r.name, 160);
        if (!name) continue;
        const rid = Number(r.id || 0);
        const rType = String(r.recipe_type || 'MENU').toUpperCase() === 'SUB' ? 'SUB' : 'MENU';
        ops.push({
          sub: 'recipes',
          docId: sanitizeDocId(`rec_${rid || name}`),
          data: {
            legacyId: rid,
            name,
            department: clampStr(r.department, 120),
            sellingPrice: Number(r.selling_price || 0),
            recipeType: rType,
            yieldQty: Number(r.yield_qty || 0),
            yieldUom: clampStr(r.yield_uom, 40),
            lines: (linesByRecipe.get(rid) || []).slice(0, 100),
          },
        });
        bump('recipes');
      }
    }

    // 8. Purchase Orders + PO Lines
    if (tableExists(sqlDb, 'po_headers')) {
      const poLines = tableExists(sqlDb, 'po_lines') ? queryRows(sqlDb, 'SELECT * FROM po_lines') : [];
      const linesByPo = new Map<number, PurchaseOrderLine[]>();
      for (const l of poLines) {
        const pid = Number(l.po_id || 0);
        const arr = linesByPo.get(pid) || [];
        arr.push({
          item: clampStr(l.item, 180),
          category: clampStr(l.category, 120),
          packSize: clampStr(l.pack_size, 40),
          packQty: Number(l.pack_qty || 1),
          uom: clampStr(l.uom || 'NOS', 40),
          qty: Number(l.qty || 0),
          rate: Number(l.rate || 0),
          gst: Number(l.gst || 0),
          amount: Number(l.amount || 0),
          rateSource: clampStr(l.rate_source, 60),
        });
        linesByPo.set(pid, arr);
      }
      for (const r of queryRows(sqlDb, 'SELECT * FROM po_headers')) {
        const poNo = clampStr(r.po_no, 60);
        const supplier = clampStr(r.supplier, 160);
        if (!poNo || !supplier) continue;
        const pid = Number(r.id || 0);
        ops.push({
          sub: 'purchaseOrders',
          docId: sanitizeDocId(`po_${pid || poNo}`),
          data: {
            legacyId: pid,
            poNo,
            dt: safeDate(r.dt),
            supplier,
            expectedDate: clampStr(r.expected_date, 25),
            status: clampStr(r.status || 'OPEN', 40) || 'OPEN',
            notes: clampStr(r.notes, 400),
            lines: (linesByPo.get(pid) || []).slice(0, 150),
          },
        });
        bump('purchaseOrders');
      }
    }

    // 9. Purchases
    if (tableExists(sqlDb, 'purchases')) {
      for (const r of queryRows(sqlDb, 'SELECT * FROM purchases')) {
        const supplier = clampStr(r.supplier, 160);
        const invoice = clampStr(r.invoice || 'INV', 100);
        const item = clampStr(r.item, 180);
        const qty = Number(r.qty || 0);
        if (!supplier || !item || qty <= 0) continue;
        const pt = String(r.purchase_type || 'CREDIT').toUpperCase() === 'CASH' ? 'CASH' : 'CREDIT';
        const di = String(r.direct_issue || 'NO').toUpperCase() === 'YES' ? 'YES' : 'NO';
        ops.push({
          sub: 'purchases',
          docId: sanitizeDocId(`pur_${r.id}`),
          data: {
            legacyId: Number(r.id || 0),
            dt: safeDate(r.dt),
            supplier,
            invoice,
            grnNo: clampStr(r.grn_no, 60),
            item,
            brand: clampStr(r.brand, 120),
            hsnCode: clampStr(r.hsn_code ?? r.hsn, 30),
            category: clampStr(r.category, 120),
            packSize: clampStr(r.pack_size || 'LOOSE', 40),
            packQty: Number(r.pack_qty || 1) || 1,
            packCapacityUom: clampStr(r.pack_capacity_uom || r.uom, 40),
            uom: clampStr(r.uom, 40),
            qty,
            rate: Math.max(0, Number(r.rate || 0)),
            gst: Math.max(0, Number(r.gst || 0)),
            expiryDate: clampStr(r.expiry_date, 25),
            purchaseType: pt,
            purchaseDepartment: clampStr(r.purchase_department, 120),
            directIssue: di,
          },
        });
        bump('purchases');
      }
    }

    // 10. Purchase Invoice Charges
    if (tableExists(sqlDb, 'purchase_invoice_charges')) {
      for (const r of queryRows(sqlDb, 'SELECT * FROM purchase_invoice_charges')) {
        const supplier = clampStr(r.supplier, 160);
        const invoice = clampStr(r.invoice, 100);
        if (!supplier || !invoice) continue;
        const hasDiscountGst =
          r.discount_gst !== null &&
          r.discount_gst !== undefined &&
          String(r.discount_gst).trim() !== '';
        ops.push({
          sub: 'purchaseCharges',
          docId: sanitizeDocId(`pchg_${r.id}`),
          data: {
            legacyId: Number(r.id || 0),
            dt: safeDate(r.dt),
            supplier,
            invoice,
            discountType: clampStr(r.discount_type || 'AMOUNT', 20),
            discountValue: Number(r.discount_value || 0),
            discountAmount: Number(r.discount_amount || 0),
            discountGst: hasDiscountGst ? Number(r.discount_gst) : deleteField(),
            transport: Number(r.transport || 0),
            transportGst: Number(r.transport_gst || 0),
            roundOff: Number(r.round_off || 0),
            total: Math.max(0, Number(r.total || 0)),
            payMode: clampStr(r.pay_mode, 40),
            payRef: clampStr(r.pay_ref, 120),
            payNote: clampStr(r.pay_note, 240),
          },
        });
        bump('purchaseCharges');
      }
    }

    // 11. Issues / Stock Out
    if (tableExists(sqlDb, 'issues')) {
      for (const r of queryRows(sqlDb, 'SELECT * FROM issues')) {
        const department = clampStr(r.department || 'KITCHEN', 120);
        const item = clampStr(r.item, 180);
        const qty = Number(r.qty || 0);
        if (!item || qty <= 0) continue;
        ops.push({
          sub: 'issues',
          docId: sanitizeDocId(`iss_${r.id}`),
          data: {
            legacyId: Number(r.id || 0),
            dt: safeDate(r.dt),
            issueNo: clampStr(r.issue_no, 60),
            department,
            item,
            brand: clampStr(r.brand, 120),
            qty,
            unit: clampStr(r.unit, 40),
            packSize: clampStr(r.pack_size, 40),
            packQty: Number(r.pack_qty || 1),
            uom: clampStr(r.uom, 40),
            issueUom: clampStr(r.issue_uom || r.uom || r.unit, 40),
            issueQtyBase: Math.max(0, Number(r.issue_qty_base || qty)),
            note: clampStr(r.note, 300),
            priceBreakup: clampStr(r.price_breakup, 500),
            issueCost: Number(r.issue_cost || 0),
            avgRate: Number(r.avg_rate || 0),
          },
        });
        bump('issues');
      }
    }

    // 12. Central Store Dispatches
    if (tableExists(sqlDb, 'dispatches')) {
      for (const r of queryRows(sqlDb, 'SELECT * FROM dispatches')) {
        const dispatchNo = clampStr(r.dispatch_no, 60);
        const store = clampStr(r.store || 'STORE', 120);
        if (!dispatchNo) continue;
        const st = String(r.status || 'DISPATCHED').toUpperCase() === 'RECEIVED' ? 'RECEIVED' : 'DISPATCHED';
        ops.push({
          sub: 'dispatches',
          docId: sanitizeDocId(`dsp_${r.id ?? dispatchNo}`),
          data: {
            legacyId: Number(r.id || 0),
            dispatchNo,
            dt: safeDate(r.dt),
            dispatchTime: clampStr(r.dispatch_time, 20),
            store,
            vehicleNo: clampStr(r.vehicle_no, 60),
            driver: clampStr(r.driver, 120),
            driverPhone: clampStr(r.driver_phone, 40),
            remarks: clampStr(r.remarks, 300),
            status: st,
            receivedAt: clampStr(r.received_at, 40),
            receivedBy: clampStr(r.received_by, 120),
            receivedNote: clampStr(r.received_note, 300),
            createdBy: clampStr(r.created_by, 120),
          },
        });
        bump('dispatches');
      }
    }

    // 13. Opening Stock
    if (tableExists(sqlDb, 'opening_stock')) {
      for (const r of queryRows(sqlDb, 'SELECT * FROM opening_stock')) {
        const item = clampStr(r.item, 180);
        const qty = Number(r.qty || 0);
        if (!item || qty <= 0) continue;
        ops.push({
          sub: 'openingStock',
          docId: sanitizeDocId(`op_${r.id}`),
          data: {
            legacyId: Number(r.id || 0),
            dt: safeDate(r.dt),
            item,
            brand: clampStr(r.brand, 120),
            category: clampStr(r.category, 120),
            packSize: clampStr(r.pack_size || 'LOOSE', 40),
            packQty: Number(r.pack_qty || 1) || 1,
            packCapacityUom: clampStr(r.pack_capacity_uom || r.uom || r.unit, 40),
            uom: clampStr(r.uom || r.unit, 40),
            unit: clampStr(r.unit || r.uom, 40),
            qty,
            rate: Math.max(0, Number(r.rate || 0)),
            gst: Math.max(0, Number(r.gst || 0)),
            expiryDate: clampStr(r.expiry_date, 25),
          },
        });
        bump('openingStock');
      }
    }

    // 14. Stock Baselines
    if (tableExists(sqlDb, 'stock_baselines')) {
      for (const r of queryRows(sqlDb, 'SELECT * FROM stock_baselines')) {
        const item = clampStr(r.item, 180);
        if (!item) continue;
        ops.push({
          sub: 'stockBaselines',
          docId: sanitizeDocId(`base_${normKey(item)}`),
          data: {
            item,
            baselineDt: safeDate(r.baseline_dt),
            openingCutoffId: Number(r.opening_cutoff_id || 0),
            purchaseCutoffId: Number(r.purchase_cutoff_id || 0),
            issueCutoffId: Number(r.issue_cutoff_id || 0),
            wastageCutoffId: Number(r.wastage_cutoff_id || 0),
          },
        });
        bump('stockBaselines');
      }
    }

    // 15. Wastage
    if (tableExists(sqlDb, 'wastage')) {
      for (const r of queryRows(sqlDb, 'SELECT * FROM wastage')) {
        const item = clampStr(r.item, 180);
        const qty = Number(r.qty || 0);
        if (!item || qty <= 0) continue;
        ops.push({
          sub: 'wastage',
          docId: sanitizeDocId(`wst_${r.id}`),
          data: {
            legacyId: Number(r.id || 0),
            dt: safeDate(r.dt),
            item,
            qty,
            unit: clampStr(r.unit || 'NOS', 40) || 'NOS',
            reason: clampStr(r.reason, 300),
            amount: Math.max(0, Number(r.amount || 0)),
          },
        });
        bump('wastage');
      }
    }

    // 16. Vendor Transactions
    if (tableExists(sqlDb, 'vendor_transactions')) {
      for (const r of queryRows(sqlDb, 'SELECT * FROM vendor_transactions')) {
        const vendor = clampStr(r.vendor, 160);
        if (!vendor) continue;
        ops.push({
          sub: 'vendorTransactions',
          docId: sanitizeDocId(`vtx_${r.id}`),
          data: {
            legacyId: Number(r.id || 0),
            dt: safeDate(r.dt),
            vendor,
            type: clampStr(r.type || 'PAYMENT', 40) || 'PAYMENT',
            reference: clampStr(r.reference, 120),
            amount: Math.max(0, Number(r.amount || 0)),
            note: clampStr(r.note, 300),
          },
        });
        bump('vendorTransactions');
      }
    }

    // 17. Expenses
    if (tableExists(sqlDb, 'expenses')) {
      for (const r of queryRows(sqlDb, 'SELECT * FROM expenses')) {
        const category = clampStr(r.category || 'GENERAL', 120);
        const amount = Number(r.amount || 0);
        if (amount <= 0) continue;
        ops.push({
          sub: 'expenses',
          docId: sanitizeDocId(`exp_${r.id}`),
          data: {
            legacyId: Number(r.id || 0),
            dt: safeDate(r.dt),
            category,
            department: clampStr(r.department, 120),
            description: clampStr(r.description, 300),
            amount,
          },
        });
        bump('expenses');
      }
    }

    // 18. Staff Users (preserving exact PBKDF2 password hashes!)
    if (tableExists(sqlDb, 'app_users')) {
      for (const r of queryRows(sqlDb, 'SELECT * FROM app_users')) {
        const username = clampStr(r.username, 80);
        const pwHash = clampStr(r.pw_hash, 300);
        if (!username || !pwHash) continue;
        const rawRole = String(r.role || 'STORE').toUpperCase() as StaffRole;
        const role: StaffRole = STAFF_ROLES.includes(rawRole) ? rawRole : 'STORE';
        const tabsRaw = String(r.allowed_tabs || '').trim();
        const allowedTabs = tabsRaw
          ? tabsRaw.split(',').map((t) => t.trim()).filter(Boolean).slice(0, 30)
          : [];
        const deptsRaw = String(r.assigned_departments || '').trim();
        const assignedDepartments = deptsRaw
          ? deptsRaw.split(',').map((d) => clampStr(d, 120)).filter(Boolean).slice(0, 30)
          : r.department
          ? [clampStr(r.department, 120)].filter(Boolean)
          : [];
        ops.push({
          sub: 'staffUsers',
          docId: sanitizeDocId(`staff_${r.id ?? username}`),
          data: {
            legacyId: Number(r.id || 0),
            username,
            pwHash,
            role,
            department: clampStr(r.department || assignedDepartments[0] || '', 120),
            assignedDepartments,
            location: clampStr(r.location, 120),
            allowedTabs,
            active: Number(r.active ?? 1) === 1,
            createdAt: clampStr(r.created_at, 40),
            lastLogin: clampStr(r.last_login, 40),
          },
        });
        bump('staffUsers');
      }
    }

    return {
      restaurantName: restaurantName || existingData?.workspace.restaurantName || 'RESTAURANT INVENTORY',
      isCentralStore,
      counts,
      ops,
    };
  } finally {
    sqlDb.close();
  }
}

export async function exportWorkspaceToSqliteBlob(data: WorkspaceData): Promise<Uint8Array> {
  const SQL = await getSqlJs();
  const db = new SQL.Database();
  try {
    db.run(`
      CREATE TABLE IF NOT EXISTS departments(id INTEGER PRIMARY KEY,name TEXT UNIQUE);
      CREATE TABLE IF NOT EXISTS categories(id INTEGER PRIMARY KEY,name TEXT UNIQUE);
      CREATE TABLE IF NOT EXISTS items(id INTEGER PRIMARY KEY,name TEXT UNIQUE,department TEXT,category TEXT,unit TEXT,brand TEXT DEFAULT '',hsn_code TEXT DEFAULT '',pack_size TEXT DEFAULT '',pack_capacity_uom TEXT DEFAULT '',uom TEXT DEFAULT '',gst REAL DEFAULT 0,min_stock REAL DEFAULT 0,min_stock_unit TEXT DEFAULT '',pack_qty REAL DEFAULT 1);
      CREATE TABLE IF NOT EXISTS item_vendors(id INTEGER PRIMARY KEY,item TEXT NOT NULL,vendor TEXT NOT NULL,brand TEXT DEFAULT '',variation TEXT DEFAULT '',vendor_item_code TEXT DEFAULT '');
      CREATE TABLE IF NOT EXISTS vendor_contracts(id INTEGER PRIMARY KEY,vendor TEXT NOT NULL,item TEXT NOT NULL,rate REAL NOT NULL,valid_from TEXT DEFAULT '',valid_to TEXT DEFAULT '',active INTEGER DEFAULT 1,notes TEXT DEFAULT '');
      CREATE TABLE IF NOT EXISTS suppliers(id INTEGER PRIMARY KEY,name TEXT UNIQUE,phone TEXT,opening_balance REAL DEFAULT 0,opening_date TEXT DEFAULT '');
      CREATE TABLE IF NOT EXISTS vendor_categories(vendor TEXT NOT NULL,category TEXT NOT NULL,UNIQUE(vendor,category));
      CREATE TABLE IF NOT EXISTS vendor_transactions(id INTEGER PRIMARY KEY,dt TEXT,vendor TEXT,type TEXT,reference TEXT,amount REAL DEFAULT 0,note TEXT);
      CREATE TABLE IF NOT EXISTS app_settings(key TEXT PRIMARY KEY,value TEXT);
      CREATE TABLE IF NOT EXISTS stock_baselines(item TEXT PRIMARY KEY,baseline_dt TEXT NOT NULL,opening_cutoff_id INTEGER DEFAULT 0,purchase_cutoff_id INTEGER DEFAULT 0,issue_cutoff_id INTEGER DEFAULT 0,wastage_cutoff_id INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS purchases(id INTEGER PRIMARY KEY,dt TEXT,supplier TEXT,invoice TEXT,grn_no TEXT DEFAULT '',item TEXT,brand TEXT DEFAULT '',hsn_code TEXT DEFAULT '',category TEXT,pack_size TEXT DEFAULT '',pack_qty REAL DEFAULT 1,pack_capacity_uom TEXT DEFAULT '',uom TEXT DEFAULT '',qty REAL,rate REAL,gst REAL,expiry_date TEXT,purchase_type TEXT DEFAULT 'CREDIT',purchase_department TEXT DEFAULT '',direct_issue TEXT DEFAULT 'NO');
      CREATE TABLE IF NOT EXISTS purchase_invoice_charges(id INTEGER PRIMARY KEY,dt TEXT,supplier TEXT,invoice TEXT,discount_type TEXT DEFAULT 'AMOUNT',discount_value REAL DEFAULT 0,discount_amount REAL DEFAULT 0,discount_gst REAL DEFAULT 0,transport REAL DEFAULT 0,transport_gst REAL DEFAULT 0,round_off REAL DEFAULT 0,total REAL DEFAULT 0,pay_mode TEXT DEFAULT '',pay_ref TEXT DEFAULT '',pay_note TEXT DEFAULT '');
      CREATE TABLE IF NOT EXISTS po_headers(id INTEGER PRIMARY KEY,po_no TEXT UNIQUE,dt TEXT,supplier TEXT,expected_date TEXT,status TEXT DEFAULT 'OPEN',notes TEXT DEFAULT '');
      CREATE TABLE IF NOT EXISTS po_lines(id INTEGER PRIMARY KEY,po_id INTEGER,item TEXT,category TEXT,pack_size TEXT DEFAULT '',pack_qty REAL DEFAULT 1,uom TEXT DEFAULT '',qty REAL,rate REAL,gst REAL DEFAULT 0,amount REAL DEFAULT 0,rate_source TEXT DEFAULT '');
      CREATE TABLE IF NOT EXISTS issues(id INTEGER PRIMARY KEY,dt TEXT,issue_no TEXT DEFAULT '',department TEXT,item TEXT,brand TEXT DEFAULT '',qty REAL,unit TEXT,pack_size TEXT DEFAULT '',pack_qty REAL DEFAULT 1,uom TEXT DEFAULT '',issue_uom TEXT DEFAULT '',issue_qty_base REAL DEFAULT 0,note TEXT,price_breakup TEXT DEFAULT '',issue_cost REAL DEFAULT 0,avg_rate REAL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS dispatches(id INTEGER PRIMARY KEY,dispatch_no TEXT UNIQUE,dt TEXT,dispatch_time TEXT DEFAULT '',store TEXT DEFAULT '',vehicle_no TEXT DEFAULT '',driver TEXT DEFAULT '',driver_phone TEXT DEFAULT '',remarks TEXT DEFAULT '',status TEXT DEFAULT 'DISPATCHED',received_at TEXT DEFAULT '',received_by TEXT DEFAULT '',received_note TEXT DEFAULT '',created_by TEXT DEFAULT '');
      CREATE TABLE IF NOT EXISTS opening_stock(id INTEGER PRIMARY KEY,dt TEXT,item TEXT,brand TEXT DEFAULT '',category TEXT DEFAULT '',pack_size TEXT DEFAULT '',pack_qty REAL DEFAULT 1,pack_capacity_uom TEXT DEFAULT '',uom TEXT DEFAULT '',unit TEXT,qty REAL,rate REAL DEFAULT 0,gst REAL DEFAULT 0,expiry_date TEXT);
      CREATE TABLE IF NOT EXISTS wastage(id INTEGER PRIMARY KEY,dt TEXT,item TEXT,qty REAL,unit TEXT,reason TEXT,amount REAL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS expenses(id INTEGER PRIMARY KEY,dt TEXT,category TEXT,department TEXT DEFAULT '',description TEXT DEFAULT '',amount REAL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS recipes(id INTEGER PRIMARY KEY,name TEXT UNIQUE,department TEXT,selling_price REAL DEFAULT 0,recipe_type TEXT DEFAULT 'MENU',yield_qty REAL DEFAULT 0,yield_uom TEXT DEFAULT '');
      CREATE TABLE IF NOT EXISTS recipe_lines(id INTEGER PRIMARY KEY,recipe_id INTEGER,item TEXT,qty REAL,uom TEXT,line_type TEXT DEFAULT 'ITEM');
      CREATE TABLE IF NOT EXISTS app_users(id INTEGER PRIMARY KEY,username TEXT UNIQUE COLLATE NOCASE,pw_hash TEXT NOT NULL,role TEXT NOT NULL DEFAULT 'STORE',department TEXT DEFAULT '',assigned_departments TEXT DEFAULT '',location TEXT DEFAULT '',allowed_tabs TEXT DEFAULT '',active INTEGER DEFAULT 1,created_at TEXT,last_login TEXT);
    `);

    db.run('INSERT OR REPLACE INTO app_settings(key,value) VALUES(?,?)', [
      'restaurant_name',
      data.workspace.restaurantName,
    ]);

    data.departments.forEach((d, idx) =>
      db.run('INSERT OR IGNORE INTO departments(id,name) VALUES(?,?)', [d.legacyId || idx + 1, d.name])
    );
    data.categories.forEach((c, idx) =>
      db.run('INSERT OR IGNORE INTO categories(id,name) VALUES(?,?)', [c.legacyId || idx + 1, c.name])
    );
    data.suppliers.forEach((s, idx) => {
      db.run(
        'INSERT OR IGNORE INTO suppliers(id,name,phone,opening_balance,opening_date) VALUES(?,?,?,?,?)',
        [s.legacyId || idx + 1, s.name, s.phone || '', s.openingBalance || 0, s.openingDate || '']
      );
      (s.categories || []).forEach((cat) =>
        db.run('INSERT OR IGNORE INTO vendor_categories(vendor,category) VALUES(?,?)', [s.name, cat])
      );
    });
    data.items.forEach((i, idx) =>
      db.run(
        'INSERT OR IGNORE INTO items(id,name,department,category,unit,brand,hsn_code,pack_size,pack_capacity_uom,uom,gst,min_stock,min_stock_unit,pack_qty) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        [
          i.legacyId || idx + 1,
          i.name,
          i.department || '',
          i.category,
          i.unit || i.uom,
          i.brand || '',
          i.hsnCode || '',
          i.packSize || 'LOOSE',
          i.packCapacityUom || i.uom,
          i.uom,
          i.gst || 0,
          i.minStock || 0,
          i.minStockUnit || i.uom,
          i.packQty || 1,
        ]
      )
    );
    data.itemVendors.forEach((iv, idx) =>
      db.run(
        'INSERT OR IGNORE INTO item_vendors(id,item,vendor,brand,variation,vendor_item_code) VALUES(?,?,?,?,?,?)',
        [iv.legacyId || idx + 1, iv.item, iv.vendor, iv.brand || '', iv.variation || '', iv.vendorItemCode || '']
      )
    );
    data.vendorContracts.forEach((vc, idx) =>
      db.run(
        'INSERT OR IGNORE INTO vendor_contracts(id,vendor,item,rate,valid_from,valid_to,active,notes) VALUES(?,?,?,?,?,?,?,?)',
        [
          vc.legacyId || idx + 1,
          vc.vendor,
          vc.item,
          vc.rate,
          vc.validFrom || '',
          vc.validTo || '',
          vc.active ? 1 : 0,
          vc.notes || '',
        ]
      )
    );
    data.openingStock.forEach((o, idx) =>
      db.run(
        'INSERT OR IGNORE INTO opening_stock(id,dt,item,brand,category,pack_size,pack_qty,pack_capacity_uom,uom,unit,qty,rate,gst,expiry_date) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        [
          o.legacyId || idx + 1,
          o.dt,
          o.item,
          o.brand || '',
          o.category || '',
          o.packSize || 'LOOSE',
          o.packQty || 1,
          o.packCapacityUom || o.uom || o.unit || '',
          o.uom || o.unit || '',
          o.unit || o.uom || '',
          o.qty,
          o.rate,
          o.gst || 0,
          o.expiryDate || '',
        ]
      )
    );
    data.purchases.forEach((p, idx) =>
      db.run(
        'INSERT OR IGNORE INTO purchases(id,dt,supplier,invoice,grn_no,item,brand,hsn_code,category,pack_size,pack_qty,pack_capacity_uom,uom,qty,rate,gst,expiry_date,purchase_type,purchase_department,direct_issue) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        [
          p.legacyId || idx + 1,
          p.dt,
          p.supplier,
          p.invoice,
          p.grnNo || '',
          p.item,
          p.brand || '',
          p.hsnCode || '',
          p.category || '',
          p.packSize || 'LOOSE',
          p.packQty || 1,
          p.packCapacityUom || p.uom || '',
          p.uom || '',
          p.qty,
          p.rate,
          p.gst || 0,
          p.expiryDate || '',
          p.purchaseType || 'CREDIT',
          p.purchaseDepartment || '',
          p.directIssue || 'NO',
        ]
      )
    );
    data.purchaseCharges.forEach((c, idx) =>
      db.run(
        'INSERT OR IGNORE INTO purchase_invoice_charges(id,dt,supplier,invoice,discount_type,discount_value,discount_amount,discount_gst,transport,transport_gst,round_off,total,pay_mode,pay_ref,pay_note) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        [
          c.legacyId || idx + 1,
          c.dt,
          c.supplier,
          c.invoice,
          c.discountType || 'AMOUNT',
          c.discountValue || 0,
          c.discountAmount || 0,
          c.discountGst ?? null,
          c.transport || 0,
          c.transportGst || 0,
          c.roundOff || 0,
          c.total || 0,
          c.payMode || '',
          c.payRef || '',
          c.payNote || '',
        ]
      )
    );
    data.issues.forEach((i, idx) =>
      db.run(
        'INSERT OR IGNORE INTO issues(id,dt,issue_no,department,item,brand,qty,unit,pack_size,pack_qty,uom,issue_uom,issue_qty_base,note,price_breakup,issue_cost,avg_rate) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        [
          i.legacyId || idx + 1,
          i.dt,
          i.issueNo || '',
          i.department,
          i.item,
          i.brand || '',
          i.qty,
          i.unit || i.uom || '',
          i.packSize || 'LOOSE',
          i.packQty || 1,
          i.uom || '',
          i.issueUom || i.uom || '',
          i.issueQtyBase || i.qty,
          i.note || '',
          i.priceBreakup || '',
          i.issueCost || 0,
          i.avgRate || 0,
        ]
      )
    );
    data.dispatches.forEach((d, idx) =>
      db.run(
        'INSERT OR IGNORE INTO dispatches(id,dispatch_no,dt,dispatch_time,store,vehicle_no,driver,driver_phone,remarks,status,received_at,received_by,received_note,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        [
          d.legacyId || idx + 1,
          d.dispatchNo,
          d.dt,
          d.dispatchTime || '',
          d.store,
          d.vehicleNo || '',
          d.driver || '',
          d.driverPhone || '',
          d.remarks || '',
          d.status,
          d.receivedAt || '',
          d.receivedBy || '',
          d.receivedNote || '',
          d.createdBy || '',
        ]
      )
    );
    data.wastage.forEach((w, idx) =>
      db.run('INSERT OR IGNORE INTO wastage(id,dt,item,qty,unit,reason,amount) VALUES(?,?,?,?,?,?,?)', [
        w.legacyId || idx + 1,
        w.dt,
        w.item,
        w.qty,
        w.unit,
        w.reason || '',
        w.amount || 0,
      ])
    );
    data.vendorTransactions.forEach((t, idx) =>
      db.run(
        'INSERT OR IGNORE INTO vendor_transactions(id,dt,vendor,type,reference,amount,note) VALUES(?,?,?,?,?,?,?)',
        [t.legacyId || idx + 1, t.dt, t.vendor, t.type, t.reference || '', t.amount || 0, t.note || '']
      )
    );
    data.expenses.forEach((e, idx) =>
      db.run(
        'INSERT OR IGNORE INTO expenses(id,dt,category,department,description,amount) VALUES(?,?,?,?,?,?)',
        [e.legacyId || idx + 1, e.dt, e.category, e.department || '', e.description || '', e.amount || 0]
      )
    );
    data.stockBaselines.forEach((b) =>
      db.run(
        'INSERT OR REPLACE INTO stock_baselines(item,baseline_dt,opening_cutoff_id,purchase_cutoff_id,issue_cutoff_id,wastage_cutoff_id) VALUES(?,?,?,?,?,?)',
        [
          b.item,
          b.baselineDt,
          b.openingCutoffId || 0,
          b.purchaseCutoffId || 0,
          b.issueCutoffId || 0,
          b.wastageCutoffId || 0,
        ]
      )
    );
    data.recipes.forEach((r, idx) => {
      const rid = r.legacyId || idx + 1;
      db.run(
        'INSERT OR IGNORE INTO recipes(id,name,department,selling_price,recipe_type,yield_qty,yield_uom) VALUES(?,?,?,?,?,?,?)',
        [rid, r.name, r.department || '', r.sellingPrice || 0, r.recipeType, r.yieldQty || 0, r.yieldUom || '']
      );
      (r.lines || []).forEach((ln, lidx) =>
        db.run(
          'INSERT OR IGNORE INTO recipe_lines(id,recipe_id,item,qty,uom,line_type) VALUES(?,?,?,?,?,?)',
          [rid * 1000 + lidx + 1, rid, ln.item, ln.qty, ln.uom, ln.lineType || 'ITEM']
        )
      );
    });
    data.purchaseOrders.forEach((po, idx) => {
      const pid = po.legacyId || idx + 1;
      db.run(
        'INSERT OR IGNORE INTO po_headers(id,po_no,dt,supplier,expected_date,status,notes) VALUES(?,?,?,?,?,?,?)',
        [pid, po.poNo, po.dt, po.supplier, po.expectedDate || '', po.status, po.notes || '']
      );
      (po.lines || []).forEach((ln, lidx) =>
        db.run(
          'INSERT OR IGNORE INTO po_lines(id,po_id,item,category,pack_size,pack_qty,uom,qty,rate,gst,amount,rate_source) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
          [
            pid * 1000 + lidx + 1,
            pid,
            ln.item,
            ln.category || '',
            ln.packSize || '',
            ln.packQty || 1,
            ln.uom,
            ln.qty,
            ln.rate,
            ln.gst || 0,
            ln.amount,
            ln.rateSource || '',
          ]
        )
      );
    });
    data.staffUsers.forEach((u, idx) => {
      const deptList =
        u.assignedDepartments && u.assignedDepartments.length > 0
          ? u.assignedDepartments
          : u.department
          ? [u.department]
          : [];
      db.run(
        'INSERT OR IGNORE INTO app_users(id,username,pw_hash,role,department,assigned_departments,location,allowed_tabs,active,created_at,last_login) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
        [
          u.legacyId || idx + 1,
          u.username,
          u.pwHash,
          u.role,
          u.department || deptList[0] || '',
          deptList.join(','),
          u.location || '',
          (u.allowedTabs || []).join(','),
          u.active ? 1 : 0,
          u.createdAt || nowDateTimeStr(),
          u.lastLogin || '',
        ]
      );
    });

    return db.export();
  } finally {
    db.close();
  }
}

export async function parseExcelMasterOrStock(
  fileBuffer: ArrayBuffer,
  mode: 'ITEMS' | 'OPENING'
): Promise<{ sub: SubcollectionName; docId: string; data: Record<string, unknown> }[]> {
  const wb = XLSX.read(fileBuffer, { type: 'array' });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  if (!sheet) return [];
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' });
  const ops: { sub: SubcollectionName; docId: string; data: Record<string, unknown> }[] = [];

  const pick = (r: Record<string, unknown>, keys: string[]): string => {
    for (const k of keys) {
      for (const rk of Object.keys(r)) {
        if (rk.trim().toLowerCase() === k.toLowerCase() && String(r[rk] ?? '').trim() !== '') {
          return String(r[rk]).trim();
        }
      }
    }
    return '';
  };

  const seenCats = new Set<string>();
  rows.forEach((r, idx) => {
    const name = clampStr(pick(r, ['item', 'item name', 'name', 'material']), 180);
    if (!name) return;
    const category = clampStr(pick(r, ['category', 'cat']) || 'GENERAL', 120) || 'GENERAL';
    const uom = clampStr(pick(r, ['stock uom', 'uom', 'base uom', 'unit']) || 'NOS', 40).toUpperCase();
    const packSize = clampStr(pick(r, ['purchase uom', 'pack size', 'pack']) || 'LOOSE', 40).toUpperCase();
    const packQty = Number(pick(r, ['conversion qty', 'pack qty', 'pack_qty']) || 1) || 1;
    const gst = Math.min(100, Math.max(0, Number(pick(r, ['gst', 'gst %', 'tax']) || 0)));
    const minStock = Math.max(0, Number(pick(r, ['min stock', 'min_stock', 'reorder']) || 0));

    if (!seenCats.has(normKey(category))) {
      seenCats.add(normKey(category));
      ops.push({
        sub: 'categories',
        docId: sanitizeDocId(`cat_${normKey(category)}`),
        data: { name: category },
      });
    }

    ops.push({
      sub: 'items',
      docId: sanitizeDocId(`item_${normKey(name)}`),
      data: {
        name,
        department: clampStr(pick(r, ['department', 'dept']), 120),
        brand: clampStr(pick(r, ['brand']), 120),
        hsnCode: clampStr(pick(r, ['hsn', 'hsn code', 'hsn_code']), 30),
        category,
        packSize,
        packQty,
        packCapacityUom: uom,
        uom,
        unit: uom,
        gst,
        minStock,
        minStockUnit: uom,
      },
    });

    if (mode === 'OPENING') {
      const qty = Number(pick(r, ['qty', 'quantity', 'opening qty', 'closing stock', 'stock']) || 0);
      const rate = Math.max(0, Number(pick(r, ['rate', 'price', 'unit rate']) || 0));
      if (qty > 0) {
        ops.push({
          sub: 'openingStock',
          docId: sanitizeDocId(`op_xl_${Date.now()}_${idx}`),
          data: {
            dt: safeDate(pick(r, ['date', 'dt']) || todayStr()),
            item: name,
            brand: clampStr(pick(r, ['brand']), 120),
            category,
            packSize,
            packQty,
            packCapacityUom: uom,
            uom,
            unit: uom,
            qty,
            rate,
            gst,
            expiryDate: clampStr(pick(r, ['expiry', 'expiry date']), 25),
          },
        });
      }
    }
  });

  // Also ensure admin default user hash helper stays unused-warning-free if needed
  void hashPassword;
  return ops;
}

export function exportRowsToExcel(filename: string, columns: string[], rows: (string | number)[][]) {
  const wsData = [columns, ...rows];
  const ws = XLSX.utils.aoa_to_sheet(wsData);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Report');
  XLSX.writeFile(wb, filename.endsWith('.xlsx') ? filename : `${filename}.xlsx`);
}
