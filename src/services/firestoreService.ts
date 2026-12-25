import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromCache,
  getDocs,
  getDocsFromCache,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type DocumentData,
  type DocumentReference,
  type DocumentSnapshot,
  type Query,
  type QuerySnapshot,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import type {
  AttendanceLogDoc,
  AuditLogDoc,
  CategoryDoc,
  DepartmentDoc,
  DepartmentOpeningStockDoc,
  DepartmentSaleDoc,
  DispatchDoc,
  EmployeeDoc,
  ExpenseDoc,
  IssueDoc,
  ItemDoc,
  ItemVendorDoc,
  OpeningStockDoc,
  PartyEventDoc,
  PosBillDoc,
  PurchaseChargeDoc,
  PurchaseDoc,
  PurchaseOrderDoc,
  RecipeDoc,
  SalaryPaymentDoc,
  StaffAccessDoc,
  StaffRole,
  StaffUserDoc,
  StockBaselineDoc,
  StockRequisitionDoc,
  SupplierDoc,
  VendorContractDoc,
  VendorTransactionDoc,
  WastageDoc,
  WorkspaceData,
  WorkspaceDoc,
  WorkspaceMode,
  WorkspaceTheme,
} from '../types/inventory';
import { hashPassword } from '../utils/crypto';
import { nowDateTimeStr, sanitizeDocId } from '../utils/fifo';
import {
  idbLoadWorkspace,
  idbSaveWorkspace,
  loadBootMetaSync,
  saveBootMetaSync,
} from './localCacheDb';

export { loadBootMetaSync };

export const COLLECTION_KEYS = [
  'departments',
  'categories',
  'suppliers',
  'items',
  'itemVendors',
  'vendorContracts',
  'recipes',
  'purchaseOrders',
  'purchases',
  'purchaseCharges',
  'issues',
  'dispatches',
  'openingStock',
  'stockBaselines',
  'wastage',
  'vendorTransactions',
  'expenses',
  'staffUsers',
  'auditLogs',
  'partyEvents',
  'posBills',
  'stockRequisitions',
  'employees',
  'attendanceLogs',
  'salaryPayments',
  'departmentSales',
  'departmentOpeningStock',
] as const;

export type SubcollectionName = (typeof COLLECTION_KEYS)[number];

export function stripUndefined<T extends Record<string, unknown>>(obj: T): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

export function clampStr(val: unknown, maxLen: number): string {
  return String(val ?? '').trim().slice(0, maxLen);
}

const OFFLINE_WRITE_TIMEOUT_MS = 3500;
const OFFLINE_IMMEDIATE_WAIT_MS = 220;
const WARM_DOC_TIMEOUT_MS = 12000;
const COLD_DOC_TIMEOUT_MS = 20000;
const WARM_READ_TIMEOUT_MS = 20000;
const COLD_READ_TIMEOUT_MS = 30000;
const CACHE_READ_TIMEOUT_MS = 8000;

async function runWithConcurrency<T>(
  tasks: (() => Promise<T>)[],
  concurrency = 14
): Promise<T[]> {
  const results = new Array<T>(tasks.length);
  let nextIdx = 0;
  const workers = Array.from({ length: Math.min(concurrency, tasks.length) }, async () => {
    while (nextIdx < tasks.length) {
      const idx = nextIdx++;
      results[idx] = await tasks[idx]();
    }
  });
  await Promise.all(workers);
  return results;
}

type DirtyKey = SubcollectionName | '__workspace';
const dirtySubcollectionsMap = new Map<string, Set<DirtyKey>>();

export function markWorkspaceDirty(workspaceId: string, key: DirtyKey): void {
  if (!workspaceId) return;
  let set = dirtySubcollectionsMap.get(workspaceId);
  if (!set) {
    set = new Set<DirtyKey>();
    dirtySubcollectionsMap.set(workspaceId, set);
  }
  set.add(key);
}

export function clearWorkspaceDirty(workspaceId: string): void {
  dirtySubcollectionsMap.delete(workspaceId);
}

function isOfflineError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  const code = (err as { code?: string })?.code || '';
  return (
    code === 'unavailable' ||
    code === 'failed-precondition' ||
    msg.includes('offline') ||
    msg.includes('network') ||
    msg.includes('timeout') ||
    msg.includes('failed to get document')
  );
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timeout (${ms}ms)`));
    }, ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function awaitOfflineSafe(opPromise: Promise<unknown>): Promise<void> {
  const isOffline = typeof navigator !== 'undefined' && !navigator.onLine;
  const waitMs = isOffline ? OFFLINE_IMMEDIATE_WAIT_MS : OFFLINE_WRITE_TIMEOUT_MS;
  let settled = false;
  opPromise.catch((err) => {
    if (settled) {
      console.warn('Queued offline Firestore sync error:', err);
    }
  });
  await Promise.race([
    opPromise.then(() => {
      settled = true;
    }),
    new Promise<void>((resolve) => {
      setTimeout(() => {
        settled = true;
        resolve();
      }, waitMs);
    }),
  ]);
}

async function getDocOfflineAware(
  ref: DocumentReference<DocumentData>,
  timeoutMs = COLD_DOC_TIMEOUT_MS
): Promise<DocumentSnapshot<DocumentData>> {
  const isOffline = typeof navigator !== 'undefined' && !navigator.onLine;
  if (isOffline) {
    try {
      return await withTimeout(getDocFromCache(ref), CACHE_READ_TIMEOUT_MS, 'cache doc read');
    } catch {
      return await withTimeout(getDoc(ref), 3000, 'offline doc read');
    }
  }
  try {
    return await withTimeout(getDoc(ref), timeoutMs, 'network doc read');
  } catch (err) {
    if (isOfflineError(err)) {
      return await withTimeout(getDocFromCache(ref), CACHE_READ_TIMEOUT_MS, 'cache doc fallback');
    }
    throw err;
  }
}

async function getDocsOfflineAware(
  q: Query<DocumentData>,
  opts: { timeoutMs?: number; allowEmptyCacheFallback?: boolean } = {}
): Promise<QuerySnapshot<DocumentData>> {
  const timeoutMs = opts.timeoutMs ?? COLD_READ_TIMEOUT_MS;
  const allowEmptyCache = opts.allowEmptyCacheFallback ?? false;
  const isOffline = typeof navigator !== 'undefined' && !navigator.onLine;
  if (isOffline) {
    try {
      return await withTimeout(getDocsFromCache(q), CACHE_READ_TIMEOUT_MS, 'cache list read');
    } catch {
      return await withTimeout(getDocs(q), 4000, 'offline list read');
    }
  }
  try {
    return await withTimeout(getDocs(q), timeoutMs, 'network list read');
  } catch (err) {
    if (isOfflineError(err)) {
      try {
        const cachedSnap = await withTimeout(
          getDocsFromCache(q),
          CACHE_READ_TIMEOUT_MS,
          'cache list fallback'
        );
        if (allowEmptyCache || !cachedSnap.empty) {
          return cachedSnap;
        }
      } catch {
        // Fall through to throw original offline/timeout error
      }
    }
    throw err;
  }
}

export async function loadLocalWorkspaceBackupAsync(
  workspaceId: string
): Promise<WorkspaceData | null> {
  return idbLoadWorkspace(workspaceId);
}

export function loadLocalWorkspaceBackup(workspaceId: string): WorkspaceData | null {
  try {
    const raw = localStorage.getItem(`sp_ws_cache_${workspaceId}`);
    if (!raw) return null;
    return JSON.parse(raw) as WorkspaceData;
  } catch {
    return null;
  }
}

export function loadCachedWorkspaceList(uid: string): WorkspaceDoc[] | null {
  try {
    const raw = localStorage.getItem(`sp_ws_list_${uid}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as WorkspaceDoc[];
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function loadCachedStaffAccess(workspaceId: string, uid: string): StaffAccessDoc | null {
  try {
    const safeWs = sanitizeDocId(workspaceId);
    const safeUid = sanitizeDocId(uid);
    const raw = localStorage.getItem(`sp_staff_access_${safeWs}_${safeUid}`);
    if (!raw) return null;
    return JSON.parse(raw) as StaffAccessDoc;
  } catch {
    return null;
  }
}

export const PLATFORM_PARTNER_EMAIL = 'nanimahi923@gmail.com';

export function isPlatformPartnerEmail(email?: string | null): boolean {
  return (email || '').trim().toLowerCase() === PLATFORM_PARTNER_EMAIL;
}

export async function listAccessibleWorkspaces(uid: string, email: string): Promise<WorkspaceDoc[]> {
  const colRef = collection(db, 'workspaces');
  const results = new Map<string, WorkspaceDoc>();
  const trimmedEmail = email.trim();
  const lowerEmail = trimmedEmail.toLowerCase();
  const cacheKey = `sp_ws_list_${uid}`;
  try {
    if (isPlatformPartnerEmail(lowerEmail)) {
      const qAll = query(colRef, limit(50));
      const sAll = await getDocsOfflineAware(qAll);
      sAll.forEach((d) => results.set(d.id, { id: d.id, ...(d.data() as Omit<WorkspaceDoc, 'id'>) }));
      const out = Array.from(results.values());
      try {
        localStorage.setItem(cacheKey, JSON.stringify(out));
      } catch {
        // ignore
      }
      return out;
    }

    const queries: Query<DocumentData>[] = [query(colRef, where('ownerUid', '==', uid), limit(25))];
    if (lowerEmail) {
      const emailCandidates =
        trimmedEmail && trimmedEmail !== lowerEmail ? [lowerEmail, trimmedEmail] : [lowerEmail];
      for (const candidate of emailCandidates) {
        queries.push(query(colRef, where('ownerEmail', '==', candidate), limit(25)));
        queries.push(query(colRef, where('allowedEmails', 'array-contains', candidate), limit(25)));
      }
    }

    const snaps = await Promise.all(
      queries.map((q) => getDocsOfflineAware(q).catch(() => null))
    );
    let anySuccess = false;
    for (const snap of snaps) {
      if (!snap) continue;
      anySuccess = true;
      snap.forEach((d) => results.set(d.id, { id: d.id, ...(d.data() as Omit<WorkspaceDoc, 'id'>) }));
    }

    if (!anySuccess) {
      const cached = loadCachedWorkspaceList(uid);
      if (cached) return cached;
      throw new Error('Could not reach cloud outlets list.');
    }

    const out = Array.from(results.values());
    try {
      localStorage.setItem(cacheKey, JSON.stringify(out));
    } catch {
      // ignore
    }
    return out;
  } catch (error) {
    const cached = loadCachedWorkspaceList(uid);
    if (cached) return cached;
    handleFirestoreError(error, OperationType.LIST, 'workspaces');
  }
}

export async function ensureWorkspace(
  workspaceId: string,
  restaurantName: string,
  mode: WorkspaceMode,
  uid: string,
  email: string,
  initialAdminUsername = 'ADMIN',
  initialAdminPassword = 'admin123',
  extraAllowedEmails: string[] = [],
  backgroundTheme: WorkspaceTheme = 'STANDARD'
): Promise<WorkspaceDoc> {
  const safeId = sanitizeDocId(workspaceId);
  const wsPath = `workspaces/${safeId}`;
  const wsRef = doc(db, 'workspaces', safeId);
  const normalizedOwnerEmail = email.trim().toLowerCase();
  try {
    const snap = await getDoc(wsRef);
    if (snap.exists()) {
      return { id: snap.id, ...(snap.data() as Omit<WorkspaceDoc, 'id'>) };
    }
    const mergedEmails = Array.from(
      new Set(
        [normalizedOwnerEmail, ...extraAllowedEmails]
          .map((e) => e.trim().toLowerCase())
          .filter((e) => e.length >= 3 && e.includes('@'))
      )
    ).slice(0, 25);

    const payload: Record<string, unknown> = {
      workspaceId: safeId,
      restaurantName: clampStr(restaurantName || 'KARRSN FOOD BEVERAGE', 160),
      mode,
      ownerUid: uid,
      ownerEmail: normalizedOwnerEmail,
      allowedEmails: mergedEmails,
      backgroundTheme: backgroundTheme === 'TIRUMALA' ? 'TIRUMALA' : 'STANDARD',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    await setDoc(wsRef, payload);

    // Seed initial Admin staff profile for this site/outlet
    const adminStaffRef = doc(db, 'workspaces', safeId, 'staffUsers', 'admin_owner');
    const cleanAdminUser = clampStr(initialAdminUsername || 'ADMIN', 80).toUpperCase() || 'ADMIN';
    const cleanAdminPass = initialAdminPassword.trim().length >= 4 ? initialAdminPassword.trim() : 'admin123';
    const defaultHash = await hashPassword(cleanAdminPass);
    await setDoc(adminStaffRef, {
      workspaceId: safeId,
      legacyId: 1,
      username: cleanAdminUser,
      email,
      pwHash: defaultHash,
      role: 'ADMIN',
      location: clampStr(restaurantName || 'Main Site', 120),
      allowedTabs: [],
      active: true,
      createdAt: nowDateTimeStr(),
      lastLogin: nowDateTimeStr(),
      updatedAt: serverTimestamp(),
    });

    const created = await getDoc(wsRef);
    return { id: created.id, ...(created.data() as Omit<WorkspaceDoc, 'id'>) };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, wsPath);
  }
}

export async function updateWorkspaceMeta(
  workspaceId: string,
  updates: {
    restaurantName?: string;
    mode?: WorkspaceMode;
    allowedEmails?: string[];
    backgroundTheme?: WorkspaceTheme;
    nonMovingThresholdDays?: number;
    execChefWhatsapp?: string;
    storeManagerWhatsapp?: string;
    nonMovingLastSentDate?: string;
  }
): Promise<void> {
  const wsPath = `workspaces/${workspaceId}`;
  try {
    const clean: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (updates.restaurantName !== undefined) {
      clean.restaurantName = clampStr(updates.restaurantName, 160) || 'RESTAURANT INVENTORY';
    }
    if (updates.mode !== undefined) {
      clean.mode = updates.mode;
    }
    if (updates.allowedEmails !== undefined) {
      clean.allowedEmails = Array.from(
        new Set(
          updates.allowedEmails
            .map((e) => e.trim().toLowerCase())
            .filter((e) => e.length >= 3 && e.includes('@'))
        )
      ).slice(0, 25);
    }
    if (updates.backgroundTheme !== undefined) {
      clean.backgroundTheme = updates.backgroundTheme === 'TIRUMALA' ? 'TIRUMALA' : 'STANDARD';
      try {
        localStorage.setItem(`sp_theme_${workspaceId}`, String(clean.backgroundTheme));
      } catch {
        // ignore storage errors
      }
    }
    if (updates.nonMovingThresholdDays !== undefined) {
      const days = Math.round(Number(updates.nonMovingThresholdDays) || 15);
      clean.nonMovingThresholdDays = Math.min(365, Math.max(1, days));
    }
    if (updates.execChefWhatsapp !== undefined) {
      clean.execChefWhatsapp = clampStr(updates.execChefWhatsapp, 30);
    }
    if (updates.storeManagerWhatsapp !== undefined) {
      clean.storeManagerWhatsapp = clampStr(updates.storeManagerWhatsapp, 30);
    }
    if (updates.nonMovingLastSentDate !== undefined) {
      clean.nonMovingLastSentDate = clampStr(updates.nonMovingLastSentDate, 20);
    }
    await updateDoc(doc(db, 'workspaces', workspaceId), clean);
    markWorkspaceDirty(workspaceId, '__workspace');
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, wsPath);
  }
}

async function fetchSubcollection<T>(
  workspaceId: string,
  sub: SubcollectionName,
  opts: {
    timeoutMs?: number;
    allowEmptyCacheFallback?: boolean;
    optional?: boolean;
    hasBackup?: boolean;
  } = {}
): Promise<T[]> {
  const path = `workspaces/${workspaceId}/${sub}`;
  const maxDocs = sub === 'auditLogs' ? 200 : 3500;
  try {
    const q = query(
      collection(db, 'workspaces', workspaceId, sub),
      where('workspaceId', '==', workspaceId),
      limit(maxDocs)
    );
    const snap = await getDocsOfflineAware(q, opts);
    return snap.docs.map((d) => ({ id: d.id, ...(d.data() as DocumentData) }) as T);
  } catch (error) {
    if (sub === 'auditLogs' || opts.optional) {
      return [];
    }
    if (opts.hasBackup && isOfflineError(error)) {
      throw error;
    }
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

async function fetchSubcollectionCacheOnly<T>(
  workspaceId: string,
  sub: SubcollectionName
): Promise<T[]> {
  const maxDocs = sub === 'auditLogs' ? 200 : 3500;
  try {
    const q = query(
      collection(db, 'workspaces', workspaceId, sub),
      where('workspaceId', '==', workspaceId),
      limit(maxDocs)
    );
    const snap = await withTimeout(getDocsFromCache(q), 4500, `cache ${sub}`);
    return snap.docs.map((d) => ({ id: d.id, ...(d.data() as DocumentData) }) as T);
  } catch {
    return [];
  }
}

export async function loadWorkspaceFromFirestoreCacheOnly(
  workspaceId: string
): Promise<WorkspaceData | null> {
  try {
    const wsSnap = await withTimeout(
      getDocFromCache(doc(db, 'workspaces', workspaceId)),
      2200,
      'cache ws'
    );
    if (!wsSnap.exists()) return null;
    const workspace = { id: wsSnap.id, ...(wsSnap.data() as Omit<WorkspaceDoc, 'id'>) };

    const [
      departments,
      categories,
      suppliers,
      items,
      itemVendors,
      vendorContracts,
      recipes,
      purchaseOrders,
      purchases,
      purchaseCharges,
      issues,
      dispatches,
      openingStock,
      stockBaselines,
      wastage,
      vendorTransactions,
      expenses,
      staffUsers,
      auditLogs,
      partyEvents,
      posBills,
      stockRequisitions,
      employees,
      attendanceLogs,
      salaryPayments,
      departmentSales,
      departmentOpeningStock,
    ] = await Promise.all([
      fetchSubcollectionCacheOnly<DepartmentDoc>(workspaceId, 'departments'),
      fetchSubcollectionCacheOnly<CategoryDoc>(workspaceId, 'categories'),
      fetchSubcollectionCacheOnly<SupplierDoc>(workspaceId, 'suppliers'),
      fetchSubcollectionCacheOnly<ItemDoc>(workspaceId, 'items'),
      fetchSubcollectionCacheOnly<ItemVendorDoc>(workspaceId, 'itemVendors'),
      fetchSubcollectionCacheOnly<VendorContractDoc>(workspaceId, 'vendorContracts'),
      fetchSubcollectionCacheOnly<RecipeDoc>(workspaceId, 'recipes'),
      fetchSubcollectionCacheOnly<PurchaseOrderDoc>(workspaceId, 'purchaseOrders'),
      fetchSubcollectionCacheOnly<PurchaseDoc>(workspaceId, 'purchases'),
      fetchSubcollectionCacheOnly<PurchaseChargeDoc>(workspaceId, 'purchaseCharges'),
      fetchSubcollectionCacheOnly<IssueDoc>(workspaceId, 'issues'),
      fetchSubcollectionCacheOnly<DispatchDoc>(workspaceId, 'dispatches'),
      fetchSubcollectionCacheOnly<OpeningStockDoc>(workspaceId, 'openingStock'),
      fetchSubcollectionCacheOnly<StockBaselineDoc>(workspaceId, 'stockBaselines'),
      fetchSubcollectionCacheOnly<WastageDoc>(workspaceId, 'wastage'),
      fetchSubcollectionCacheOnly<VendorTransactionDoc>(workspaceId, 'vendorTransactions'),
      fetchSubcollectionCacheOnly<ExpenseDoc>(workspaceId, 'expenses'),
      fetchSubcollectionCacheOnly<StaffUserDoc>(workspaceId, 'staffUsers'),
      fetchSubcollectionCacheOnly<AuditLogDoc>(workspaceId, 'auditLogs'),
      fetchSubcollectionCacheOnly<PartyEventDoc>(workspaceId, 'partyEvents'),
      fetchSubcollectionCacheOnly<PosBillDoc>(workspaceId, 'posBills'),
      fetchSubcollectionCacheOnly<StockRequisitionDoc>(workspaceId, 'stockRequisitions'),
      fetchSubcollectionCacheOnly<EmployeeDoc>(workspaceId, 'employees'),
      fetchSubcollectionCacheOnly<AttendanceLogDoc>(workspaceId, 'attendanceLogs'),
      fetchSubcollectionCacheOnly<SalaryPaymentDoc>(workspaceId, 'salaryPayments'),
      fetchSubcollectionCacheOnly<DepartmentSaleDoc>(workspaceId, 'departmentSales'),
      fetchSubcollectionCacheOnly<DepartmentOpeningStockDoc>(workspaceId, 'departmentOpeningStock'),
    ]);

    const hasMeaningfulCache =
      items.length > 0 ||
      staffUsers.length > 0 ||
      purchases.length > 0 ||
      openingStock.length > 0 ||
      suppliers.length > 0;
    if (!hasMeaningfulCache) return null;

    return {
      workspace,
      departments,
      categories,
      suppliers,
      items,
      itemVendors,
      vendorContracts,
      recipes,
      purchaseOrders,
      purchases,
      purchaseCharges,
      issues,
      dispatches,
      openingStock,
      stockBaselines,
      wastage,
      vendorTransactions,
      expenses,
      staffUsers,
      auditLogs,
      partyEvents,
      posBills,
      stockRequisitions,
      employees,
      attendanceLogs,
      salaryPayments,
      departmentSales,
      departmentOpeningStock,
    };
  } catch {
    return null;
  }
}

export async function loadWorkspaceBootHeader(
  workspaceId: string
): Promise<{ workspace: WorkspaceDoc; staffUsers: StaffUserDoc[] } | null> {
  try {
    const [wsSnap, staffUsers] = await Promise.all([
      getDocOfflineAware(doc(db, 'workspaces', workspaceId), WARM_DOC_TIMEOUT_MS),
      fetchSubcollection<StaffUserDoc>(workspaceId, 'staffUsers', {
        timeoutMs: WARM_DOC_TIMEOUT_MS,
        allowEmptyCacheFallback: true,
        hasBackup: true,
      }),
    ]);
    if (!wsSnap.exists()) return null;
    const workspace = { id: wsSnap.id, ...(wsSnap.data() as Omit<WorkspaceDoc, 'id'>) };
    saveBootMetaSync(workspaceId, workspace, staffUsers);
    return { workspace, staffUsers };
  } catch {
    return loadBootMetaSync(workspaceId);
  }
}

const pendingIdbTimers = new Map<string, ReturnType<typeof setTimeout>>();

function scheduleIdbSave(workspaceId: string, data: WorkspaceData): void {
  saveBootMetaSync(workspaceId, data.workspace, data.staffUsers);
  const existing = pendingIdbTimers.get(workspaceId);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(() => {
    pendingIdbTimers.delete(workspaceId);
    const run = () => {
      void idbSaveWorkspace(workspaceId, data);
    };
    const ric = (globalThis as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number })
      .requestIdleCallback;
    if (typeof ric === 'function') {
      ric(run, { timeout: 1500 });
    } else {
      run();
    }
  }, 400);
  pendingIdbTimers.set(workspaceId, timer);
}

const inFlightLoads = new Map<string, Promise<WorkspaceData>>();

export async function loadWorkspaceData(
  workspaceId: string,
  options: { hasLocalCache?: boolean } = {}
): Promise<WorkspaceData> {
  const existing = inFlightLoads.get(workspaceId);
  if (existing) return existing;

  const isWarm = Boolean(options.hasLocalCache);
  const docTimeout = isWarm ? WARM_DOC_TIMEOUT_MS : COLD_DOC_TIMEOUT_MS;
  const listOpts = {
    timeoutMs: isWarm ? WARM_READ_TIMEOUT_MS : COLD_READ_TIMEOUT_MS,
    allowEmptyCacheFallback: isWarm,
    hasBackup: isWarm,
  };

  const task = (async (): Promise<WorkspaceData> => {
    const wsPath = `workspaces/${workspaceId}`;
    let workspace: WorkspaceDoc;
    try {
      const wsSnap = await getDocOfflineAware(doc(db, 'workspaces', workspaceId), docTimeout);
      if (!wsSnap.exists()) throw new Error('Workspace does not exist.');
      workspace = { id: wsSnap.id, ...(wsSnap.data() as Omit<WorkspaceDoc, 'id'>) };
    } catch (error) {
      const idbBackup = await idbLoadWorkspace(workspaceId);
      if (idbBackup) return idbBackup;
      const backup = loadLocalWorkspaceBackup(workspaceId);
      if (backup) return backup;
      handleFirestoreError(error, OperationType.GET, wsPath);
    }

    try {
      const [
        departments,
        categories,
        suppliers,
        items,
        itemVendors,
        vendorContracts,
        recipes,
        purchaseOrders,
        purchases,
        purchaseCharges,
        issues,
        dispatches,
        openingStock,
        stockBaselines,
        wastage,
        vendorTransactions,
        expenses,
        staffUsers,
        auditLogs,
        partyEvents,
        posBills,
        stockRequisitions,
        employees,
        attendanceLogs,
        salaryPayments,
        departmentSales,
        departmentOpeningStock,
      ] = (await runWithConcurrency<unknown[]>(
        [
          () => fetchSubcollection<DepartmentDoc>(workspaceId, 'departments', listOpts),
          () => fetchSubcollection<CategoryDoc>(workspaceId, 'categories', listOpts),
          () => fetchSubcollection<SupplierDoc>(workspaceId, 'suppliers', listOpts),
          () => fetchSubcollection<ItemDoc>(workspaceId, 'items', listOpts),
          () => fetchSubcollection<ItemVendorDoc>(workspaceId, 'itemVendors', { ...listOpts, optional: true }),
          () => fetchSubcollection<VendorContractDoc>(workspaceId, 'vendorContracts', { ...listOpts, optional: true }),
          () => fetchSubcollection<RecipeDoc>(workspaceId, 'recipes', { ...listOpts, optional: true }),
          () => fetchSubcollection<PurchaseOrderDoc>(workspaceId, 'purchaseOrders', { ...listOpts, optional: true }),
          () => fetchSubcollection<PurchaseDoc>(workspaceId, 'purchases', listOpts),
          () => fetchSubcollection<PurchaseChargeDoc>(workspaceId, 'purchaseCharges', { ...listOpts, optional: true }),
          () => fetchSubcollection<IssueDoc>(workspaceId, 'issues', listOpts),
          () => fetchSubcollection<DispatchDoc>(workspaceId, 'dispatches', { ...listOpts, optional: true }),
          () => fetchSubcollection<OpeningStockDoc>(workspaceId, 'openingStock', listOpts),
          () => fetchSubcollection<StockBaselineDoc>(workspaceId, 'stockBaselines', { ...listOpts, optional: true }),
          () => fetchSubcollection<WastageDoc>(workspaceId, 'wastage', listOpts),
          () => fetchSubcollection<VendorTransactionDoc>(workspaceId, 'vendorTransactions', listOpts),
          () => fetchSubcollection<ExpenseDoc>(workspaceId, 'expenses', listOpts),
          () => fetchSubcollection<StaffUserDoc>(workspaceId, 'staffUsers', listOpts),
          () => fetchSubcollection<AuditLogDoc>(workspaceId, 'auditLogs', { ...listOpts, optional: true }),
          () => fetchSubcollection<PartyEventDoc>(workspaceId, 'partyEvents', { ...listOpts, optional: true }),
          () => fetchSubcollection<PosBillDoc>(workspaceId, 'posBills', { ...listOpts, optional: true }),
          () => fetchSubcollection<StockRequisitionDoc>(workspaceId, 'stockRequisitions', { ...listOpts, optional: true }),
          () => fetchSubcollection<EmployeeDoc>(workspaceId, 'employees', { ...listOpts, optional: true }),
          () => fetchSubcollection<AttendanceLogDoc>(workspaceId, 'attendanceLogs', { ...listOpts, optional: true }),
          () => fetchSubcollection<SalaryPaymentDoc>(workspaceId, 'salaryPayments', { ...listOpts, optional: true }),
          () => fetchSubcollection<DepartmentSaleDoc>(workspaceId, 'departmentSales', { ...listOpts, optional: true }),
          () => fetchSubcollection<DepartmentOpeningStockDoc>(workspaceId, 'departmentOpeningStock', { ...listOpts, optional: true }),
        ],
        14
      )) as unknown as [
        DepartmentDoc[],
        CategoryDoc[],
        SupplierDoc[],
        ItemDoc[],
        ItemVendorDoc[],
        VendorContractDoc[],
        RecipeDoc[],
        PurchaseOrderDoc[],
        PurchaseDoc[],
        PurchaseChargeDoc[],
        IssueDoc[],
        DispatchDoc[],
        OpeningStockDoc[],
        StockBaselineDoc[],
        WastageDoc[],
        VendorTransactionDoc[],
        ExpenseDoc[],
        StaffUserDoc[],
        AuditLogDoc[],
        PartyEventDoc[],
        PosBillDoc[],
        StockRequisitionDoc[],
        EmployeeDoc[],
        AttendanceLogDoc[],
        SalaryPaymentDoc[],
        DepartmentSaleDoc[],
        DepartmentOpeningStockDoc[],
      ];

      const result: WorkspaceData = {
        workspace,
        departments,
        categories,
        suppliers,
        items,
        itemVendors,
        vendorContracts,
        recipes,
        purchaseOrders,
        purchases,
        purchaseCharges,
        issues,
        dispatches,
        openingStock,
        stockBaselines,
        wastage,
        vendorTransactions,
        expenses,
        staffUsers,
        auditLogs,
        partyEvents,
        posBills,
        stockRequisitions,
        employees,
        attendanceLogs,
        salaryPayments,
        departmentSales,
        departmentOpeningStock,
      };
      clearWorkspaceDirty(workspaceId);
      scheduleIdbSave(workspaceId, result);
      return result;
    } catch (error) {
      const idbBackup = await idbLoadWorkspace(workspaceId);
      if (idbBackup) return idbBackup;
      const backup = loadLocalWorkspaceBackup(workspaceId);
      if (backup) return backup;
      throw error;
    }
  })();

  inFlightLoads.set(workspaceId, task);
  try {
    return await task;
  } finally {
    if (inFlightLoads.get(workspaceId) === task) {
      inFlightLoads.delete(workspaceId);
    }
  }
}

export async function saveSubdoc<T extends Record<string, unknown>>(
  workspaceId: string,
  sub: SubcollectionName,
  docId: string,
  data: T,
  isUpdate = false
): Promise<void> {
  const safeId = sanitizeDocId(docId);
  const path = `workspaces/${workspaceId}/${sub}/${safeId}`;
  try {
    const ref = doc(db, 'workspaces', workspaceId, sub, safeId);
    const payload = stripUndefined({ ...data });
    if (sub !== 'auditLogs') {
      payload.updatedAt = serverTimestamp();
    }
    if (isUpdate) {
      delete payload.id;
      delete payload.workspaceId;
      delete payload.legacyId;
      await awaitOfflineSafe(updateDoc(ref, payload));
    } else {
      delete payload.id;
      payload.workspaceId = workspaceId;
      await awaitOfflineSafe(setDoc(ref, payload));
    }
    markWorkspaceDirty(workspaceId, sub);
  } catch (error) {
    handleFirestoreError(error, isUpdate ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function removeSubdoc(
  workspaceId: string,
  sub: SubcollectionName,
  docId: string
): Promise<void> {
  const safeId = sanitizeDocId(docId);
  const path = `workspaces/${workspaceId}/${sub}/${safeId}`;
  try {
    await awaitOfflineSafe(deleteDoc(doc(db, 'workspaces', workspaceId, sub, safeId)));
    markWorkspaceDirty(workspaceId, sub);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function batchWriteSubdocs(
  workspaceId: string,
  ops: { sub: SubcollectionName; docId: string; data: Record<string, unknown> }[],
  onProgress?: (done: number, total: number) => void
): Promise<void> {
  const CHUNK = 320;
  for (let i = 0; i < ops.length; i += CHUNK) {
    const slice = ops.slice(i, i + CHUNK);
    const batch = writeBatch(db);
    for (const op of slice) {
      const safeId = sanitizeDocId(op.docId);
      const ref = doc(db, 'workspaces', workspaceId, op.sub, safeId);
      const payload = stripUndefined({ ...op.data, workspaceId });
      delete payload.id;
      if (op.sub !== 'auditLogs') {
        payload.updatedAt = serverTimestamp();
      }
      batch.set(ref, payload, { merge: true });
    }
    try {
      await awaitOfflineSafe(batch.commit());
      for (const op of slice) {
        markWorkspaceDirty(workspaceId, op.sub);
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `workspaces/${workspaceId}/batch`);
    }
    if (onProgress) onProgress(Math.min(i + slice.length, ops.length), ops.length);
  }
}

export async function batchDeleteSubdocs(
  workspaceId: string,
  ops: { sub: SubcollectionName; docId: string }[]
): Promise<void> {
  if (!ops.length) return;
  const CHUNK = 320;
  for (let i = 0; i < ops.length; i += CHUNK) {
    const slice = ops.slice(i, i + CHUNK);
    const batch = writeBatch(db);
    for (const op of slice) {
      const safeId = sanitizeDocId(op.docId);
      batch.delete(doc(db, 'workspaces', workspaceId, op.sub, safeId));
    }
    try {
      await awaitOfflineSafe(batch.commit());
      for (const op of slice) {
        markWorkspaceDirty(workspaceId, op.sub);
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `workspaces/${workspaceId}/batchDelete`);
    }
  }
}

const OPTIONAL_SUBS = new Set<SubcollectionName>([
  'itemVendors',
  'vendorContracts',
  'recipes',
  'purchaseOrders',
  'purchaseCharges',
  'dispatches',
  'stockBaselines',
  'auditLogs',
  'partyEvents',
  'posBills',
  'stockRequisitions',
  'employees',
  'attendanceLogs',
  'salaryPayments',
  'departmentSales',
  'departmentOpeningStock',
]);

export async function reloadDirtyWorkspaceData(
  workspaceId: string,
  currentData: WorkspaceData
): Promise<WorkspaceData | null> {
  const dirty = dirtySubcollectionsMap.get(workspaceId);
  if (!dirty || dirty.size === 0) return null;
  const keys = Array.from(dirty);
  dirty.clear();

  const listOpts = {
    timeoutMs: WARM_READ_TIMEOUT_MS,
    allowEmptyCacheFallback: true,
    hasBackup: true,
  };

  try {
    const next: WorkspaceData = { ...currentData };
    await runWithConcurrency(
      keys.map((key) => async () => {
        if (key === '__workspace') {
          const wsSnap = await getDocOfflineAware(
            doc(db, 'workspaces', workspaceId),
            WARM_DOC_TIMEOUT_MS
          );
          if (wsSnap.exists()) {
            next.workspace = { id: wsSnap.id, ...(wsSnap.data() as Omit<WorkspaceDoc, 'id'>) };
          }
          return;
        }
        const rows = await fetchSubcollection(workspaceId, key, {
          ...listOpts,
          optional: OPTIONAL_SUBS.has(key),
        });
        (next as unknown as Record<string, unknown>)[key] = rows;
      }),
      10
    );
    scheduleIdbSave(workspaceId, next);
    return next;
  } catch (err) {
    for (const k of keys) markWorkspaceDirty(workspaceId, k);
    throw err;
  }
}

export async function getStaffAccessForUid(
  workspaceId: string,
  uid: string
): Promise<StaffAccessDoc | null> {
  const safeWs = sanitizeDocId(workspaceId);
  const safeUid = sanitizeDocId(uid);
  const path = `workspaces/${safeWs}/staffAccess/${safeUid}`;
  const cacheKey = `sp_staff_access_${safeWs}_${safeUid}`;
  try {
    const snap = await getDocOfflineAware(doc(db, 'workspaces', safeWs, 'staffAccess', safeUid));
    if (!snap.exists()) return null;
    const accessDoc = { id: snap.id, ...(snap.data() as Omit<StaffAccessDoc, 'id'>) };
    try {
      localStorage.setItem(cacheKey, JSON.stringify(accessDoc));
    } catch {
      // ignore
    }
    return accessDoc;
  } catch (error) {
    try {
      const raw = localStorage.getItem(cacheKey);
      if (raw) return JSON.parse(raw) as StaffAccessDoc;
    } catch {
      // ignore
    }
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function upsertStaffAccess(
  workspaceId: string,
  authUid: string,
  input: {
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
  }
): Promise<void> {
  const safeWs = sanitizeDocId(workspaceId);
  const safeUid = sanitizeDocId(authUid);
  const path = `workspaces/${safeWs}/staffAccess/${safeUid}`;
  try {
    const cleanDepts = (input.assignedDepartments || [])
      .map((d) => clampStr(d, 120))
      .filter(Boolean)
      .slice(0, 30);
    const cleanDisplayName = clampStr(input.displayName || '', 120);
    const accessPayload: Record<string, unknown> = {
      workspaceId: safeWs,
      staffDocId: clampStr(input.staffDocId, 128),
      username: clampStr(input.username, 80),
      role: input.role,
      department: clampStr(input.department || cleanDepts[0] || '', 120),
      assignedDepartments: cleanDepts,
      location: clampStr(input.location || '', 120),
      allowedTabs: (input.allowedTabs || []).slice(0, 30),
      ...(typeof input.canEditGrnPaymentMode === 'boolean'
        ? { canEditGrnPaymentMode: input.canEditGrnPaymentMode }
        : {}),
      active: Boolean(input.active),
      updatedAt: serverTimestamp(),
    };
    if (cleanDisplayName) {
      accessPayload.displayName = cleanDisplayName;
    }
    await setDoc(doc(db, 'workspaces', safeWs, 'staffAccess', safeUid), accessPayload);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function removeStaffAccess(workspaceId: string, authUid: string): Promise<void> {
  if (!authUid) return;
  const safeWs = sanitizeDocId(workspaceId);
  const safeUid = sanitizeDocId(authUid);
  const path = `workspaces/${safeWs}/staffAccess/${safeUid}`;
  try {
    await deleteDoc(doc(db, 'workspaces', safeWs, 'staffAccess', safeUid));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function listStaffAccessDocs(workspaceId: string): Promise<StaffAccessDoc[]> {
  const safeWs = sanitizeDocId(workspaceId);
  const q = query(
    collection(db, 'workspaces', safeWs, 'staffAccess'),
    where('workspaceId', '==', safeWs),
    limit(200)
  );
  const snap = await getDocsOfflineAware(q, { allowEmptyCacheFallback: true });
  return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<StaffAccessDoc, 'id'>) }));
}

export async function cleanupStaffAccessForUser(
  workspaceId: string,
  opts: {
    authUid?: string;
    staffDocId?: string;
    username?: string;
    keepAuthUid?: string;
  }
): Promise<number> {
  const safeWs = sanitizeDocId(workspaceId);
  const targetUserNorm = (opts.username || '').trim().toUpperCase();
  const targetDocId = (opts.staffDocId || '').trim();
  const keepUid = (opts.keepAuthUid || '').trim();
  const deleteIds = new Set<string>();

  if (opts.authUid && opts.authUid !== keepUid) {
    deleteIds.add(sanitizeDocId(opts.authUid));
  }

  try {
    const allAccess = await listStaffAccessDocs(safeWs);
    for (const acc of allAccess) {
      if (keepUid && acc.id === keepUid) continue;
      const sameDoc = Boolean(targetDocId && acc.staffDocId === targetDocId);
      const sameUser = Boolean(
        targetUserNorm && (acc.username || '').trim().toUpperCase() === targetUserNorm
      );
      if (sameDoc || sameUser) {
        deleteIds.add(acc.id);
      }
    }
  } catch {
    // Fall back to deleting known authUid directly if list fails
  }

  let deletedCount = 0;
  for (const uid of deleteIds) {
    try {
      await removeStaffAccess(safeWs, uid);
      deletedCount += 1;
    } catch {
      // ignore individual cleanup errors
    }
  }
  return deletedCount;
}
