import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import { collection, limit, onSnapshot, orderBy, query } from 'firebase/firestore';
import {
  Bell,
  Check,
  ClipboardList,
  Clock,
  Copy,
  MessageCircle,
  Settings,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { auth, db, googleProvider } from './firebase';
import tirumalaBg from './assets/images/tirumala_temple_hills_theme_1796967682774.jpg';
import {
  ensureWorkspace,
  getStaffAccessForUid,
  isPlatformPartnerEmail,
  listAccessibleWorkspaces,
  loadBootMetaSync,
  loadCachedStaffAccess,
  loadCachedWorkspaceList,
  loadLocalWorkspaceBackup,
  loadLocalWorkspaceBackupAsync,
  loadWorkspaceBootHeader,
  loadWorkspaceData,
  loadWorkspaceFromFirestoreCacheOnly,
  reloadDirtyWorkspaceData,
  saveSubdoc,
  updateWorkspaceMeta,
} from './services/firestoreService';
import type {
  StaffSession,
  StaffUserDoc,
  StockRequisitionDoc,
  TabKey,
  WorkspaceData,
  WorkspaceDoc,
  WorkspaceMode,
  WorkspaceTheme,
} from './types/inventory';
import {
  ALL_TAB_LABELS,
  canSessionEditGrnPaymentMode,
  DEPARTMENT_LANDING_ROLES,
  getStaffDisplayName,
  resolveStaffDepartments,
  ROLE_DEFAULT_TABS,
} from './types/inventory';
import {
  deriveStaffAuthSecret,
  MAX_STAFF_AUTH_SLOTS,
  STAFF_AUTH_EMAIL_DOMAIN,
  toStaffAuthEmail,
} from './utils/crypto';
import {
  isRequisitionSoundMuted,
  playRequisitionAlertSound,
  setRequisitionSoundMuted,
  unlockRequisitionAudio,
} from './utils/alertSound';
import {
  formatINR,
  formatQty,
  generateId,
  normKey,
  nowDateTimeStr,
  resolveReqLineMeasure,
  todayStr,
} from './utils/fifo';
import {
  canUserApproveDepartmentReq,
  getDepartmentApproverMeta,
  hasPendingMandatoryApprovals,
} from './utils/itemClassification';
import {
  buildNonMovingWhatsappText,
  buildWhatsappHref,
  computeNonMovingItems,
  getWorkspaceNonMovingThreshold,
  normalizeWhatsappNumber,
} from './utils/nonMovingAlerts';
import { AdminApprovalModal, type ApprovalRequest } from './components/AdminApprovalModal';
import { AuthGate } from './components/AuthGate';
import { DashboardView } from './components/DashboardView';
import { ErrorBoundary } from './components/ErrorBoundary';
import { OfflineIndicator } from './components/PWAInstallButton';
import { QuickItemLookupModal } from './components/QuickItemLookupModal';
import { SidebarLayout } from './components/SidebarLayout';
import { StaffSwitchModal } from './components/StaffSwitchModal';
import { ToastStack, type ToastMessage } from './components/UiPrimitives';

function isDynamicImportError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return (
    /Failed to fetch dynamically imported module/i.test(msg) ||
    /Importing a module script failed/i.test(msg) ||
    /Loading chunk [\d]+ failed/i.test(msg) ||
    /error loading dynamically imported module/i.test(msg)
  );
}

function lazyWithRetry<T extends React.ComponentType<any>>(
  factory: () => Promise<{ default: T }>,
  moduleKey: string
) {
  return lazy(async () => {
    try {
      const mod = await factory();
      try {
        sessionStorage.removeItem(`lazy_retry_${moduleKey}`);
      } catch {
        // ignore storage errors
      }
      return mod;
    } catch (err) {
      if (!isDynamicImportError(err)) throw err;
      // First retry after a brief pause (handles dev-server restart or brief mobile hiccup)
      await new Promise((r) => setTimeout(r, 350));
      try {
        const mod = await factory();
        try {
          sessionStorage.removeItem(`lazy_retry_${moduleKey}`);
        } catch {
          // ignore storage errors
        }
        return mod;
      } catch (retryErr) {
        // One-time hard reload to clear stale module/dep hashes after deploy or restart
        try {
          const flag = `lazy_retry_${moduleKey}`;
          if (!sessionStorage.getItem(flag)) {
            sessionStorage.setItem(flag, '1');
            window.location.reload();
            return await new Promise<{ default: T }>(() => {});
          }
          sessionStorage.removeItem(flag);
        } catch {
          // ignore storage errors
        }
        throw retryErr;
      }
    }
  });
}

const AttendancePayrollView = lazyWithRetry(
  () =>
    import('./components/AttendancePayrollView').then((m) => ({
      default: m.AttendancePayrollView,
    })),
  'AttendancePayrollView'
);
const CurrentStockView = lazyWithRetry(
  () => import('./components/CurrentStockView').then((m) => ({ default: m.CurrentStockView })),
  'CurrentStockView'
);
const DataSyncUsersView = lazyWithRetry(
  () => import('./components/DataSyncUsersView').then((m) => ({ default: m.DataSyncUsersView })),
  'DataSyncUsersView'
);
const DepartmentCostingView = lazyWithRetry(
  () =>
    import('./components/DepartmentCostingView').then((m) => ({
      default: m.DepartmentCostingView,
    })),
  'DepartmentCostingView'
);
const DispatchView = lazyWithRetry(
  () => import('./components/DispatchView').then((m) => ({ default: m.DispatchView })),
  'DispatchView'
);
const FinancialStatementsView = lazyWithRetry(
  () =>
    import('./components/FinancialStatementsView').then((m) => ({
      default: m.FinancialStatementsView,
    })),
  'FinancialStatementsView'
);
const MastersView = lazyWithRetry(
  () => import('./components/MastersView').then((m) => ({ default: m.MastersView })),
  'MastersView'
);
const OpeningWastageExpensesView = lazyWithRetry(
  () =>
    import('./components/OpeningWastageExpensesView').then((m) => ({
      default: m.OpeningWastageExpensesView,
    })),
  'OpeningWastageExpensesView'
);
const PartyCostingView = lazyWithRetry(
  () => import('./components/PartyCostingView').then((m) => ({ default: m.PartyCostingView })),
  'PartyCostingView'
);
const PosBillingView = lazyWithRetry(
  () => import('./components/PosBillingView').then((m) => ({ default: m.PosBillingView })),
  'PosBillingView'
);
const PurchaseView = lazyWithRetry(
  () => import('./components/PurchaseView').then((m) => ({ default: m.PurchaseView })),
  'PurchaseView'
);
const ReportsView = lazyWithRetry(
  () => import('./components/ReportsView').then((m) => ({ default: m.ReportsView })),
  'ReportsView'
);
const StockRequisitionView = lazyWithRetry(
  () =>
    import('./components/StockRequisitionView').then((m) => ({ default: m.StockRequisitionView })),
  'StockRequisitionView'
);

function resolveAllowedTabs(session: StaffSession): Set<TabKey> {
  const allKeys = ALL_TAB_LABELS.map((t) => t.key);
  if (session.role === 'ADMIN') return new Set(allKeys);
  if (session.allowedTabs && session.allowedTabs.length > 0) {
    const valid = session.allowedTabs.filter((k): k is TabKey =>
      allKeys.includes(k as TabKey)
    );
    if (valid.length > 0) return new Set(valid);
  }
  const rule = ROLE_DEFAULT_TABS[session.role] || 'ALL';
  if (rule === 'ALL') return new Set(allKeys);
  if (rule === 'ALL_EXCEPT_USERS') {
    const isDeptScopedManager =
      session.role === 'MANAGER' && resolveStaffDepartments(session).length > 0;
    return new Set(
      allKeys.filter(
        (k) => k !== 'users' && (!isDeptScopedManager || k !== 'purchase_orders')
      )
    );
  }
  return new Set(rule);
}

function InventoryAppInner() {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(() => auth.currentUser);
  const [authLoading, setAuthLoading] = useState(() => !auth.currentUser);
  const [authError, setAuthError] = useState('');

  const [lockedSiteId, setLockedSiteId] = useState<string | null>(() => {
    try {
      const q = new URLSearchParams(window.location.search).get('site')?.trim();
      if (q) {
        localStorage.setItem('sp_locked_site_id', q);
        return q;
      }
      return localStorage.getItem('sp_locked_site_id') || null;
    } catch {
      return null;
    }
  });
  const [lockedSiteDenied, setLockedSiteDenied] = useState(false);

  const [workspaces, setWorkspaces] = useState<WorkspaceDoc[]>([]);
  const [wsLoading, setWsLoading] = useState(false);
  const [selectedWsId, setSelectedWsId] = useState<string | null>(() => {
    try {
      const q = new URLSearchParams(window.location.search).get('site')?.trim();
      if (q) return null;
      return localStorage.getItem('sp_workspace_id');
    } catch {
      return null;
    }
  });
  const selectedWsIdRef = useRef<string | null>(selectedWsId);
  useEffect(() => {
    selectedWsIdRef.current = selectedWsId;
  }, [selectedWsId]);

  const clearLockedSiteUrl = useCallback(() => {
    setLockedSiteId(null);
    setLockedSiteDenied(false);
    try {
      localStorage.removeItem('sp_locked_site_id');
      const url = new URL(window.location.href);
      if (url.searchParams.has('site')) {
        url.searchParams.delete('site');
        window.history.replaceState({}, '', url.pathname + url.search);
      }
    } catch {
      // ignore
    }
  }, []);

  const [wsData, setWsData] = useState<WorkspaceData | null>(null);
  const wsDataRef = useRef<WorkspaceData | null>(null);
  useEffect(() => {
    wsDataRef.current = wsData;
  }, [wsData]);
  const [bootHeader, setBootHeader] = useState<{
    workspace: WorkspaceDoc;
    staffUsers: StaffUserDoc[];
  } | null>(null);
  const [loadingData, setLoadingData] = useState(false);
  const [slowLoadingHint, setSlowLoadingHint] = useState(false);
  const [syncError, setSyncError] = useState('');
  const [activeTab, setActiveTab] = useState<TabKey>('dashboard');
  const hydratedWsRef = useRef<string | null>(null);
  const wasOfflineRef = useRef<boolean>(
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );

  const [operatorSession, setOperatorSession] = useState<StaffSession | null>(null);
  const [staffSwitchOpen, setStaffSwitchOpen] = useState(false);
  const [approvalReq, setApprovalReq] = useState<ApprovalRequest | null>(null);
  const [pendingRequisitionForIssue, setPendingRequisitionForIssue] =
    useState<StockRequisitionDoc | null>(null);
  const [pendingRequisitionForPo, setPendingRequisitionForPo] =
    useState<StockRequisitionDoc | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [reqAlert, setReqAlert] = useState<{
    title: string;
    subtitle: string;
    reqs: StockRequisitionDoc[];
  } | null>(null);
  const [soundMuted, setSoundMuted] = useState<boolean>(() => isRequisitionSoundMuted());
  const [nonMovingModalOpen, setNonMovingModalOpen] = useState(false);
  const [nonMovingCopied, setNonMovingCopied] = useState(false);
  const [itemSearchOpen, setItemSearchOpen] = useState(false);
  const lastNonMovingTriggerRef = useRef<string>('');
  const seenReqStateRef = useRef<Map<string, string>>(new Map());
  const initialReqSyncDoneRef = useRef<boolean>(false);

  const toggleSoundMute = useCallback(() => {
    setSoundMuted((prev) => {
      const next = !prev;
      setRequisitionSoundMuted(next);
      if (!next) {
        unlockRequisitionAudio();
        playRequisitionAlertSound();
      }
      return next;
    });
  }, []);

  const notify = useCallback((kind: 'success' | 'error' | 'info', text: string) => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev, { id, kind, text }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  // Dynamic canonical & og:url for SEO
  useEffect(() => {
    try {
      const canonicalUrl = `${window.location.origin}${window.location.pathname}`;
      let link = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
      if (!link) {
        link = document.createElement('link');
        link.rel = 'canonical';
        document.head.appendChild(link);
      }
      link.href = canonicalUrl;
      let ogUrl = document.querySelector<HTMLMetaElement>('meta[property="og:url"]');
      if (!ogUrl) {
        ogUrl = document.createElement('meta');
        ogUrl.setAttribute('property', 'og:url');
        document.head.appendChild(ogUrl);
      }
      ogUrl.content = canonicalUrl;
    } catch {
      // ignore DOM errors
    }
  }, []);

  // Auth listener with 5s cold-wake safety valve so overnight token refresh can never hang boot
  useEffect(() => {
    let resolved = Boolean(auth.currentUser);
    const guardTimer = setTimeout(() => {
      if (!resolved) {
        setAuthLoading(false);
      }
    }, 5000);

    const unsub = onAuthStateChanged(auth, (user) => {
      resolved = true;
      clearTimeout(guardTimer);
      setFirebaseUser(user);
      setAuthLoading(false);
      if (!user) {
        setWorkspaces([]);
        setWsData(null);
        setBootHeader(null);
        setOperatorSession(null);
      }
    });
    return () => {
      clearTimeout(guardTimer);
      unsub();
    };
  }, []);

  // Fetch accessible workspaces after Cloud Sign-In (cache-first so Outlets Directory opens in 0ms)
  const refreshWorkspaces = useCallback(async (user: User) => {
    const emailLower = (user.email || '').trim().toLowerCase();
    const isDirectStaff = emailLower.endsWith(`@${STAFF_AUTH_EMAIL_DOMAIN}`);
    if (isDirectStaff) {
      const storedSite = (() => {
        try {
          return localStorage.getItem('sp_workspace_id');
        } catch {
          return null;
        }
      })();
      const targetWsId = lockedSiteId || selectedWsIdRef.current || storedSite;
      if (!targetWsId) {
        await signOut(auth);
        setWorkspaces([]);
        setSelectedWsId(null);
        return;
      }

      // Instant cache hydration for Direct Staff link before server verification finishes
      const cachedAccess = loadCachedStaffAccess(targetWsId, user.uid);
      if (cachedAccess && cachedAccess.active) {
        const cachedDepts =
          cachedAccess.assignedDepartments && cachedAccess.assignedDepartments.length > 0
            ? cachedAccess.assignedDepartments
            : cachedAccess.department
            ? [cachedAccess.department]
            : [];
        const cachedSess: StaffSession = {
          username: cachedAccess.username,
          displayName: (cachedAccess.displayName || '').trim() || cachedAccess.username,
          role: cachedAccess.role,
          department: cachedAccess.department || cachedDepts[0] || '',
          assignedDepartments: cachedDepts,
          location: cachedAccess.location || targetWsId,
          allowedTabs: cachedAccess.allowedTabs || [],
          canEditGrnPaymentMode: cachedAccess.canEditGrnPaymentMode,
        };
        setOperatorSession((prev) => prev || cachedSess);
        setLockedSiteDenied(false);
        setSelectedWsId((prev) => prev || targetWsId);
      } else {
        setWsLoading(true);
      }

      try {
        const access = await getStaffAccessForUid(targetWsId, user.uid);
        if (!access || !access.active) {
          setAuthError('This staff login is disabled or revoked by the Outlet Admin.');
          await signOut(auth);
          setWorkspaces([]);
          setSelectedWsId(null);
          setOperatorSession(null);
          return;
        }
        const directDepts =
          access.assignedDepartments && access.assignedDepartments.length > 0
            ? access.assignedDepartments
            : access.department
            ? [access.department]
            : [];
        const directSess: StaffSession = {
          username: access.username,
          displayName: (access.displayName || '').trim() || access.username,
          role: access.role,
          department: access.department || directDepts[0] || '',
          assignedDepartments: directDepts,
          location: access.location || targetWsId,
          allowedTabs: access.allowedTabs || [],
          canEditGrnPaymentMode: access.canEditGrnPaymentMode,
        };
        setOperatorSession(directSess);
        try {
          sessionStorage.setItem(`sp_operator_${targetWsId}`, JSON.stringify(directSess));
          localStorage.setItem(`sp_operator_persist_${targetWsId}`, JSON.stringify(directSess));
          localStorage.setItem('sp_workspace_id', targetWsId);
        } catch {
          // ignore
        }
        setLockedSiteDenied(false);
        setSelectedWsId(targetWsId);
      } catch (err) {
        if (!cachedAccess) {
          setAuthError(err instanceof Error ? err.message : 'Failed to verify staff login.');
        }
      } finally {
        setWsLoading(false);
      }
      return;
    }

    // Standard Google account: hydrate immediately from cached workspace list if present
    const cachedList = loadCachedWorkspaceList(user.uid);
    const isPartner = isPlatformPartnerEmail(emailLower);
    if (lockedSiteId && (isPartner || loadBootMetaSync(lockedSiteId))) {
      setLockedSiteDenied(false);
      setSelectedWsId((prev) => prev || lockedSiteId);
    }
    if (cachedList && cachedList.length > 0) {
      setWorkspaces(cachedList);
      if (lockedSiteId) {
        const match = cachedList.find((w) => w.id === lockedSiteId);
        if (match) {
          setLockedSiteDenied(false);
          setSelectedWsId((prev) => prev || match.id);
        }
      } else if (cachedList.length === 1 && !selectedWsIdRef.current && !isPartner) {
        setSelectedWsId(cachedList[0].id);
      }
    } else if (!lockedSiteId || !isPartner) {
      setWsLoading(true);
    }

    try {
      const list = await listAccessibleWorkspaces(user.uid, user.email || '');
      setWorkspaces(list);
      if (lockedSiteId) {
        const match = list.find((w) => w.id === lockedSiteId);
        if (match) {
          setLockedSiteDenied(false);
          setSelectedWsId(match.id);
        } else {
          setLockedSiteDenied(true);
          setSelectedWsId(null);
        }
      } else if (list.length === 1 && !selectedWsIdRef.current && !isPartner) {
        setSelectedWsId(list[0].id);
      }
    } catch (err) {
      if (!cachedList || cachedList.length === 0) {
        setAuthError(err instanceof Error ? err.message : 'Failed to load sites & outlets.');
      }
    } finally {
      setWsLoading(false);
    }
  }, [lockedSiteId]);

  useEffect(() => {
    if (firebaseUser) {
      void refreshWorkspaces(firebaseUser);
    }
  }, [firebaseUser, refreshWorkspaces]);

  const hydrateOperatorFromStorage = useCallback(
    (wsId: string, staffUsers: StaffUserDoc[]) => {
      try {
        const rawSess =
          sessionStorage.getItem(`sp_operator_${wsId}`) ||
          localStorage.getItem(`sp_operator_persist_${wsId}`);
        if (!rawSess) return false;
        const parsed = JSON.parse(rawSess) as StaffSession;
        const matchedStaff = staffUsers.find(
          (u) => u.active && normKey(u.username) === normKey(parsed.username)
        );
        const stillActive = staffUsers.length === 0 || Boolean(matchedStaff);
        if (stillActive) {
          const merged: StaffSession = matchedStaff
            ? {
                ...parsed,
                displayName: (matchedStaff.displayName || '').trim() || parsed.displayName || matchedStaff.username,
                role: matchedStaff.role,
                allowedTabs: matchedStaff.allowedTabs || [],
                canEditGrnPaymentMode: matchedStaff.canEditGrnPaymentMode,
              }
            : parsed;
          setOperatorSession((prev) => prev || merged);
          return true;
        }
      } catch {
        // ignore storage errors
      }
      return false;
    },
    []
  );

  const reloadWorkspaceData = useCallback(async (forceFull = false) => {
    if (!selectedWsId || !firebaseUser) return;
    const targetWsId = selectedWsId;
    const isDirectStaff = (firebaseUser.email || '')
      .trim()
      .toLowerCase()
      .endsWith(`@${STAFF_AUTH_EMAIL_DOMAIN}`);

    // Fast path: after a save/edit/delete, only reload subcollections that changed
    const currentSnapshot = wsDataRef.current;
    if (!forceFull && currentSnapshot && currentSnapshot.workspace.workspaceId === targetWsId) {
      setLoadingData(true);
      setSyncError('');
      try {
        const partial = await reloadDirtyWorkspaceData(targetWsId, currentSnapshot);
        if (partial && selectedWsIdRef.current === targetWsId) {
          setWsData(partial);
          if (
            partial.workspace !== currentSnapshot.workspace ||
            partial.staffUsers !== currentSnapshot.staffUsers
          ) {
            setBootHeader({ workspace: partial.workspace, staffUsers: partial.staffUsers });
          }
          setLoadingData(false);
          return;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to sync changes.';
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          notify('info', 'Offline Mode — saved locally in device cache.');
        } else {
          notify('error', `Sync delayed: ${msg}`);
        }
        setLoadingData(false);
        return;
      }
    }

    let hasHydratedLocal = Boolean(
      currentSnapshot && currentSnapshot.workspace.workspaceId === targetWsId
    );

    // 1. Synchronous instant boot hydration (<5ms) so Stage 3 Login & legacy cache appear immediately
    if (hydratedWsRef.current !== targetWsId) {
      hydratedWsRef.current = targetWsId;
      const bootMeta = loadBootMetaSync(targetWsId);
      if (bootMeta) {
        setBootHeader(bootMeta);
        if (!isDirectStaff) {
          hydrateOperatorFromStorage(targetWsId, bootMeta.staffUsers);
        }
      }
      const syncCached = loadLocalWorkspaceBackup(targetWsId);
      if (syncCached && syncCached.workspace?.workspaceId === targetWsId) {
        hasHydratedLocal = true;
        setWsData((prev) => (prev && prev.workspace.workspaceId === targetWsId ? prev : syncCached));
        if (!isDirectStaff) {
          hydrateOperatorFromStorage(targetWsId, syncCached.staffUsers);
        }
      }
    }

    setLoadingData(true);
    setSlowLoadingHint(false);
    setSyncError('');

    // 2. Fast async IndexedDB + Firestore cache hydration (<150ms) so large outlets never block on network
    if (!hasHydratedLocal && selectedWsIdRef.current === targetWsId) {
      try {
        const idbCached =
          (await loadLocalWorkspaceBackupAsync(targetWsId)) ||
          (await loadWorkspaceFromFirestoreCacheOnly(targetWsId));
        if (
          idbCached &&
          idbCached.workspace?.workspaceId === targetWsId &&
          selectedWsIdRef.current === targetWsId
        ) {
          hasHydratedLocal = true;
          setWsData((prev) => (prev && prev.workspace.workspaceId === targetWsId ? prev : idbCached));
          setBootHeader({ workspace: idbCached.workspace, staffUsers: idbCached.staffUsers });
          if (!isDirectStaff) {
            hydrateOperatorFromStorage(targetWsId, idbCached.staffUsers);
          }
        }
      } catch {
        // ignore cache lookup errors
      }
    }

    // 3. On a brand-new device with zero local cache, fetch lightweight boot header (~400ms) first
    if (!hasHydratedLocal && !isDirectStaff && selectedWsIdRef.current === targetWsId) {
      void loadWorkspaceBootHeader(targetWsId).then((hdr) => {
        if (hdr && selectedWsIdRef.current === targetWsId) {
          setBootHeader(hdr);
          hydrateOperatorFromStorage(targetWsId, hdr.staffUsers);
        }
      });
    }

    const slowTimer = setTimeout(() => {
      setSlowLoadingHint(true);
    }, 3000);

    // 4. Full background Cloud Sync (uses 25s budget on cold devices, 8s when local cache is ready)
    try {
      const loaded = await loadWorkspaceData(targetWsId, { hasLocalCache: hasHydratedLocal });
      if (selectedWsIdRef.current !== targetWsId) return;
      setWsData(loaded);
      setBootHeader({ workspace: loaded.workspace, staffUsers: loaded.staffUsers });

      if (isDirectStaff) {
        const access = await getStaffAccessForUid(targetWsId, firebaseUser.uid);
        if (!access || !access.active) {
          setAuthError('This staff login has been disabled by the Outlet Admin.');
          await signOut(auth);
          setSelectedWsId(null);
          setWsData(null);
          setBootHeader(null);
          setOperatorSession(null);
          return;
        }
        const forcedDepts =
          access.assignedDepartments && access.assignedDepartments.length > 0
            ? access.assignedDepartments
            : access.department
            ? [access.department]
            : [];
        const forcedSess: StaffSession = {
          username: access.username,
          displayName: (access.displayName || '').trim() || access.username,
          role: access.role,
          department: access.department || forcedDepts[0] || '',
          assignedDepartments: forcedDepts,
          location: access.location || loaded.workspace.restaurantName,
          allowedTabs: access.allowedTabs || [],
          canEditGrnPaymentMode: access.canEditGrnPaymentMode,
        };
        setOperatorSession(forcedSess);
        try {
          sessionStorage.setItem(`sp_operator_${targetWsId}`, JSON.stringify(forcedSess));
          localStorage.setItem(`sp_operator_persist_${targetWsId}`, JSON.stringify(forcedSess));
          localStorage.setItem('sp_workspace_id', targetWsId);
        } catch {
          // ignore
        }
        return;
      }

      try {
        localStorage.setItem('sp_workspace_id', targetWsId);
        const rawSess =
          sessionStorage.getItem(`sp_operator_${targetWsId}`) ||
          localStorage.getItem(`sp_operator_persist_${targetWsId}`);
        if (rawSess) {
          const parsed = JSON.parse(rawSess) as StaffSession;
          const matchedStaff = loaded.staffUsers.find(
            (u) => u.active && normKey(u.username) === normKey(parsed.username)
          );
          const stillActive = loaded.staffUsers.length === 0 || Boolean(matchedStaff);
          if (stillActive) {
            const mergedSess: StaffSession = matchedStaff
              ? {
                  ...parsed,
                  displayName:
                    (matchedStaff.displayName || '').trim() ||
                    parsed.displayName ||
                    matchedStaff.username,
                  role: matchedStaff.role,
                  allowedTabs: matchedStaff.allowedTabs || [],
                  canEditGrnPaymentMode: matchedStaff.canEditGrnPaymentMode,
                }
              : parsed;
            const mergedStr = JSON.stringify(mergedSess);
            setOperatorSession(mergedSess);
            sessionStorage.setItem(`sp_operator_${targetWsId}`, mergedStr);
            localStorage.setItem(`sp_operator_persist_${targetWsId}`, mergedStr);
          } else {
            sessionStorage.removeItem(`sp_operator_${targetWsId}`);
            localStorage.removeItem(`sp_operator_persist_${targetWsId}`);
            setOperatorSession(null);
          }
        } else {
          setOperatorSession(null);
        }
      } catch {
        // ignore storage errors
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to sync workspace.';
      if (!hasHydratedLocal) {
        setSyncError(msg);
      }
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        notify('info', 'Offline Mode — working from local device cache.');
      } else {
        notify(
          'error',
          hasHydratedLocal ? 'Cloud sync delayed on slow WiFi — showing local data.' : msg
        );
      }
    } finally {
      clearTimeout(slowTimer);
      setLoadingData(false);
      setSlowLoadingHint(false);
    }
  }, [selectedWsId, firebaseUser, notify, hydrateOperatorFromStorage]);

  useEffect(() => {
    if (selectedWsId && firebaseUser) {
      void reloadWorkspaceData();
    }
  }, [selectedWsId, firebaseUser, reloadWorkspaceData]);

  // Automatically sync pending offline Firestore queue ONLY on genuine offline -> online transitions
  useEffect(() => {
    if (!selectedWsId || !firebaseUser) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const handleOffline = () => {
      wasOfflineRef.current = true;
    };
    const handleBackOnline = () => {
      if (!wasOfflineRef.current) return;
      wasOfflineRef.current = false;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        void reloadWorkspaceData(true).then(() => {
          notify('success', 'Internet restored — offline entries synced to Cloud.');
        });
      }, 1500);
    };
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleBackOnline);
    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleBackOnline);
      if (timer) clearTimeout(timer);
    };
  }, [selectedWsId, firebaseUser, reloadWorkspaceData, notify]);

  const staffSession: StaffSession = useMemo(
    () =>
      operatorSession || {
        username: 'ADMIN',
        role: 'ADMIN',
        location: 'Main Store',
        allowedTabs: [],
        canEditGrnPaymentMode: true,
      },
    [operatorSession]
  );

  const staffSessionRef = useRef<StaffSession>(staffSession);
  useEffect(() => {
    staffSessionRef.current = staffSession;
  }, [staffSession]);

  const soundMutedRef = useRef<boolean>(soundMuted);
  useEffect(() => {
    soundMutedRef.current = soundMuted;
  }, [soundMuted]);

  const nonMovingThreshold = useMemo(
    () => (wsData ? getWorkspaceNonMovingThreshold(wsData) : 15),
    [wsData?.workspace.nonMovingThresholdDays]
  );

  const nonMovingItems = useMemo(
    () => (wsData ? computeNonMovingItems(wsData, nonMovingThreshold) : []),
    [
      wsData?.items,
      wsData?.openingStock,
      wsData?.purchases,
      wsData?.issues,
      wsData?.wastage,
      wsData?.stockBaselines,
      nonMovingThreshold,
    ]
  );

  const nonMovingTotalValue = useMemo(
    () => nonMovingItems.reduce((sum, item) => sum + item.stockValue, 0),
    [nonMovingItems]
  );

  useEffect(() => {
    if (!wsData || !operatorSession) return;
    const eligibleRoles = ['ADMIN', 'STORE', 'MANAGER', 'KITCHEN_HEAD', 'SOUS_CHEF'];
    if (!eligibleRoles.includes(operatorSession.role)) return;
    if (nonMovingItems.length === 0) return;

    const today = todayStr();
    const ackKey = `sp_nonmoving_ack_${wsData.workspace.workspaceId}_${today}_${operatorSession.username}`;
    if (lastNonMovingTriggerRef.current === ackKey) return;

    let alreadyAcked = false;
    try {
      alreadyAcked = localStorage.getItem(ackKey) === '1';
    } catch {
      alreadyAcked = false;
    }
    lastNonMovingTriggerRef.current = ackKey;
    if (alreadyAcked) return;

    setNonMovingModalOpen(true);
    if (!soundMutedRef.current) {
      playRequisitionAlertSound();
    }
  }, [wsData, operatorSession, nonMovingItems.length]);

  const dismissNonMovingForToday = useCallback(() => {
    if (wsData && operatorSession) {
      const today = todayStr();
      const ackKey = `sp_nonmoving_ack_${wsData.workspace.workspaceId}_${today}_${operatorSession.username}`;
      try {
        localStorage.setItem(ackKey, '1');
      } catch {
        // ignore storage errors
      }
    }
    setNonMovingModalOpen(false);
  }, [wsData, operatorSession]);

  const markNonMovingWhatsappSent = useCallback(
    async (recipientLabel: string) => {
      if (!wsData) return;
      const today = todayStr();
      setWsData((prev) =>
        prev
          ? {
              ...prev,
              workspace: { ...prev.workspace, nonMovingLastSentDate: today },
            }
          : prev
      );
      try {
        await updateWorkspaceMeta(wsData.workspace.workspaceId, {
          nonMovingLastSentDate: today,
        });
      } catch {
        // non-critical sync delay
      }
      notify('success', `WhatsApp alert opened for ${recipientLabel}.`);
    },
    [wsData, notify]
  );

  // Unlock Web Audio on first user interaction for instant alert chimes
  useEffect(() => {
    const handleUnlock = () => {
      unlockRequisitionAudio();
    };
    window.addEventListener('pointerdown', handleUnlock, { passive: true });
    window.addEventListener('keydown', handleUnlock, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', handleUnlock);
      window.removeEventListener('keydown', handleUnlock);
    };
  }, []);

  // Real-time listener on latest stockRequisitions for live Store / Chef popup & sound alerts
  useEffect(() => {
    seenReqStateRef.current.clear();
    initialReqSyncDoneRef.current = false;
    setReqAlert(null);

    if (!selectedWsId || !firebaseUser) return;

    const reqQuery = query(
      collection(db, 'workspaces', selectedWsId, 'stockRequisitions'),
      orderBy('dt', 'desc'),
      limit(60)
    );

    const unsub = onSnapshot(
      reqQuery,
      (snap) => {
        const liveDocs = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<StockRequisitionDoc, 'id'>),
        })) as StockRequisitionDoc[];

        setWsData((prev) => {
          if (!prev || prev.workspace.workspaceId !== selectedWsId) return prev;
          const liveMap = new Map(liveDocs.map((docItem) => [docItem.id, docItem]));
          const preservedOlder = prev.stockRequisitions.filter((oldDoc) => !liveMap.has(oldDoc.id));
          const merged = [...liveDocs, ...preservedOlder];
          if (merged.length === prev.stockRequisitions.length) {
            const prevById = new Map(prev.stockRequisitions.map((d) => [d.id, d]));
            let identical = true;
            for (const item of merged) {
              const old = prevById.get(item.id);
              if (
                !old ||
                old.status !== item.status ||
                old.workflowStage !== item.workflowStage ||
                old.consolidatedIntoReqNo !== item.consolidatedIntoReqNo ||
                old.storeReceivedBy !== item.storeReceivedBy ||
                old.lines.length !== item.lines.length ||
                (old.linkedIssueNos?.length || 0) !== (item.linkedIssueNos?.length || 0) ||
                old.lines.some(
                  (ol, i) =>
                    ol.issuedQty !== item.lines[i]?.issuedQty ||
                    ol.requestedQty !== item.lines[i]?.requestedQty ||
                    ol.item !== item.lines[i]?.item
                )
              ) {
                identical = false;
                break;
              }
            }
            if (identical) return prev;
          }
          return {
            ...prev,
            stockRequisitions: merged,
          };
        });

        const seen = seenReqStateRef.current;
        if (!initialReqSyncDoneRef.current) {
          for (const docItem of liveDocs) {
            seen.set(
              docItem.id,
              `${docItem.status}|${docItem.workflowStage || ''}|${docItem.consolidatedIntoReqNo || ''}`
            );
          }
          initialReqSyncDoneRef.current = true;
          return;
        }

        const newlyAlertable: StockRequisitionDoc[] = [];
        const sess = staffSessionRef.current;
        const sessDepts = resolveStaffDepartments(sess);
        const isStoreReceiver =
          sess.role === 'STORE' ||
          sess.role === 'ADMIN' ||
          (sess.role === 'MANAGER' && sessDepts.length === 0);
        const selfNames = new Set(
          [normKey(sess.username), normKey(getStaffDisplayName(sess))].filter(Boolean)
        );

        for (const docItem of liveDocs) {
          const prevSig = seen.get(docItem.id);
          const nextSig = `${docItem.status}|${docItem.workflowStage || ''}|${docItem.consolidatedIntoReqNo || ''}`;
          seen.set(docItem.id, nextSig);

          if (docItem.status === 'REJECTED' || docItem.status === 'ISSUED') continue;

          const isNew = !prevSig;
          const prevStage = prevSig ? prevSig.split('|')[1] || '' : '';
          const currStage = docItem.workflowStage || '';
          const promotedToStore =
            Boolean(prevSig) && prevStage !== 'STORE_QUEUE' && currStage === 'STORE_QUEUE';

          const isPendingDeptApproval =
            docItem.status === 'PENDING' &&
            (currStage === 'CHEF_REVIEW' ||
              currStage === 'DEPT_REVIEW' ||
              hasPendingMandatoryApprovals(docItem));

          const isStoreQueueReq =
            !isPendingDeptApproval &&
            (currStage === 'STORE_QUEUE' ||
              docItem.requisitionKind === 'PERISHABLE_MAIN_KITCHEN' ||
              docItem.status === 'APPROVED' ||
              docItem.status === 'PENDING');

          if (
            isNew &&
            isPendingDeptApproval &&
            canUserApproveDepartmentReq(sess, docItem.department)
          ) {
            if (!selfNames.has(normKey(docItem.requestedBy)) || sess.role === 'ADMIN') {
              newlyAlertable.push(docItem);
              continue;
            }
          }

          if (isStoreReceiver && ((isNew && isStoreQueueReq) || promotedToStore)) {
            if (
              !selfNames.has(normKey(docItem.requestedBy)) ||
              sess.role === 'STORE' ||
              sess.role === 'ADMIN'
            ) {
              newlyAlertable.push(docItem);
            }
          }
        }

        if (newlyAlertable.length > 0) {
          const hasConsolidated = newlyAlertable.some(
            (r) => r.requisitionKind === 'PERISHABLE_MAIN_KITCHEN' && (r.sourceReqNos?.length || 0) > 0
          );
          const firstPendingApproval = newlyAlertable.find(
            (r) =>
              r.status === 'PENDING' &&
              (r.workflowStage === 'CHEF_REVIEW' ||
                r.workflowStage === 'DEPT_REVIEW' ||
                hasPendingMandatoryApprovals(r))
          );
          const approverMeta = firstPendingApproval
            ? getDepartmentApproverMeta(firstPendingApproval.department)
            : null;
          const title = hasConsolidated
            ? 'Consolidated Main Kitchen Requisition Received'
            : firstPendingApproval && (!isStoreReceiver || sess.role !== 'STORE')
            ? `New ${firstPendingApproval.department} Requisition Needs ${approverMeta?.approverRoleTitle || 'Department Manager'} Approval`
            : 'New Stock Requisition Received';
          const subtitle = hasConsolidated
            ? 'Main Kitchen Chef consolidated department perishables into a single total Store requisition.'
            : isStoreReceiver && !firstPendingApproval
            ? 'Department requisition is ready for Store issue / Purchase Order.'
            : 'Review requested items and approve for your department before Store issue.';

          setReqAlert((prev) => {
            const merged = prev
              ? [
                  ...newlyAlertable,
                  ...prev.reqs.filter((oldR) => !newlyAlertable.some((n) => n.id === oldR.id)),
                ].slice(0, 8)
              : newlyAlertable.slice(0, 8);
            return { title, subtitle, reqs: merged };
          });

          if (!soundMutedRef.current) {
            playRequisitionAlertSound();
          }
        }
      },
      (err) => {
        console.warn('Live requisition listener paused:', err);
      }
    );

    return () => {
      unsub();
    };
  }, [selectedWsId, firebaseUser]);

  const allowedTabs = useMemo(() => resolveAllowedTabs(staffSession), [staffSession]);
  const lastDeptLandedUserRef = useRef<string>('');

  useEffect(() => {
    if (operatorSession && DEPARTMENT_LANDING_ROLES.includes(operatorSession.role)) {
      const deptsKey = (operatorSession.assignedDepartments || []).join('|');
      const marker = `${operatorSession.username}:${operatorSession.role}:${deptsKey}`;
      if (lastDeptLandedUserRef.current !== marker) {
        lastDeptLandedUserRef.current = marker;
        if (resolveAllowedTabs(operatorSession).has('stock_requisition')) {
          setActiveTab('stock_requisition');
        }
      }
    } else if (!operatorSession) {
      lastDeptLandedUserRef.current = '';
    }
  }, [operatorSession]);

  useEffect(() => {
    if (!allowedTabs.has(activeTab)) {
      const first = ALL_TAB_LABELS.find((t) => allowedTabs.has(t.key))?.key || 'dashboard';
      setActiveTab(first);
    }
  }, [allowedTabs, activeTab]);

  const canUseItemLookup = useMemo(
    () =>
      staffSession.role === 'ADMIN' ||
      allowedTabs.has('current_stock') ||
      allowedTabs.has('reports') ||
      allowedTabs.has('purchase_entry') ||
      allowedTabs.has('purchase_orders') ||
      allowedTabs.has('masters_items') ||
      allowedTabs.has('stock_out'),
    [staffSession.role, allowedTabs]
  );

  useEffect(() => {
    if (!wsData || !canUseItemLookup) return;
    const onGlobalKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setItemSearchOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onGlobalKey);
    return () => window.removeEventListener('keydown', onGlobalKey);
  }, [wsData, canUseItemLookup]);

  const handleNavigateTab = useCallback(
    (tab: TabKey) => {
      if (!allowedTabs.has(tab)) {
        notify('info', 'This module is not assigned to your user access.');
        return;
      }
      setActiveTab(tab);
    },
    [allowedTabs, notify]
  );

  const requireAdminApproval = useCallback(
    (action: string, detail?: string): Promise<boolean> => {
      if (staffSession.role === 'ADMIN') return Promise.resolve(true);
      if (!wsData) return Promise.resolve(false);
      return new Promise((resolve) => {
        setApprovalReq({
          action,
          detail,
          resolve: async (approvedBy) => {
            if (approvedBy) {
              try {
                await saveSubdoc(wsData.workspace.workspaceId, 'auditLogs', generateId('appr'), {
                  kind: 'APPROVAL',
                  dt: nowDateTimeStr(),
                  user: staffSession.username,
                  approvedBy,
                  action,
                  detail: detail || '',
                  result: 'APPROVED',
                });
              } catch {
                // ignore audit write failure
              }
              resolve(true);
            } else {
              resolve(false);
            }
          },
        });
      });
    },
    [staffSession, wsData]
  );

  const handleGoogleSignIn = async (pendingCreate?: {
    name: string;
    mode: WorkspaceMode;
    adminUser: string;
    adminPass: string;
  }) => {
    setAuthError('');
    try {
      const prevUid = firebaseUser?.uid;
      const cred = await signInWithPopup(auth, googleProvider);
      if (cred.user && prevUid && cred.user.uid !== prevUid) {
        setSelectedWsId(null);
        setWsData(null);
        setOperatorSession(null);
      }
      if (pendingCreate && cred.user && cred.user.email) {
        const wsId = `ws_${Date.now()}_${cred.user.uid.slice(0, 6)}`;
        const created = await ensureWorkspace(
          wsId,
          pendingCreate.name,
          pendingCreate.mode,
          cred.user.uid,
          cred.user.email,
          pendingCreate.adminUser,
          pendingCreate.adminPass,
          []
        );
        setWorkspaces((prev) =>
          prev.some((w) => w.id === created.id) ? prev : [...prev, created]
        );
        setOperatorSession(null);
        setSelectedWsId(created.id);
      }
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/popup-blocked') {
        setAuthError(
          'Google sign-in popup was blocked by this browser. Please allow popups in the address bar and click Sign In again.'
        );
      } else if (code === 'auth/unauthorized-domain') {
        setAuthError(
          `Add "${window.location.hostname}" to Firebase Console -> Authentication -> Settings -> Authorized domains for Google Sign-In.`
        );
      } else if (code === 'auth/network-request-failed') {
        setAuthError('Network error while connecting to Google Sign-In. Check internet and retry.');
      } else {
        setAuthError(err instanceof Error ? err.message : 'Cloud login failed.');
      }
    }
  };

  const handleDirectStaffSignIn = async (
    siteId: string,
    staffUsername: string,
    staffPassword: string
  ): Promise<string | null> => {
    setAuthError('');
    const slotKey = `sp_staff_slot_${siteId}_${staffUsername.trim().toLowerCase()}`;
    let preferredSlot = 1;
    try {
      const savedSlot = Number(localStorage.getItem(slotKey) || '1');
      if (Number.isFinite(savedSlot) && savedSlot >= 1 && savedSlot <= MAX_STAFF_AUTH_SLOTS) {
        preferredSlot = Math.floor(savedSlot);
      }
    } catch {
      preferredSlot = 1;
    }

    const candidateSlots = [preferredSlot];
    for (let s = 1; s <= MAX_STAFF_AUTH_SLOTS; s += 1) {
      if (s !== preferredSlot) candidateSlots.push(s);
    }

    let sawRevokedMatch = false;
    try {
      try {
        localStorage.setItem('sp_workspace_id', siteId);
      } catch {
        // ignore
      }
      const staffSecret = await deriveStaffAuthSecret(siteId, staffUsername, staffPassword);

      for (const slot of candidateSlots) {
        const staffEmail = await toStaffAuthEmail(siteId, staffUsername, slot);
        try {
          const cred = await signInWithEmailAndPassword(auth, staffEmail, staffSecret);
          const access = await getStaffAccessForUid(siteId, cred.user.uid);
          if (!access || !access.active) {
            await signOut(auth);
            sawRevokedMatch = true;
            continue;
          }
          try {
            localStorage.setItem(slotKey, String(slot));
          } catch {
            // ignore
          }
          try {
            await saveSubdoc(
              siteId,
              'staffUsers',
              access.staffDocId,
              { lastLogin: nowDateTimeStr() },
              true
            );
            await saveSubdoc(siteId, 'auditLogs', generateId('login'), {
              kind: 'LOGIN',
              dt: nowDateTimeStr(),
              user: getStaffDisplayName(access) || access.username,
              location: access.location || siteId,
              device: 'Direct Outlet Link (No Gmail)',
              result: 'OK',
            });
          } catch {
            // non-critical log failure
          }
          return null;
        } catch (err) {
          const code = (err as { code?: string })?.code || '';
          if (code === 'auth/operation-not-allowed' || code === 'auth/admin-restricted-operation') {
            return 'Direct Username/Password login is not enabled yet in Firebase Console (Authentication -> Sign-in method -> Email/Password -> Enable).';
          }
          if (code === 'auth/too-many-requests') {
            return 'Too many login attempts right now. Please wait 1 minute and try again.';
          }
          if (code === 'auth/network-request-failed') {
            return 'Network error while signing in. Check internet connection and try again.';
          }
          if (
            code === 'auth/user-not-found' ||
            code === 'auth/invalid-credential' ||
            code === 'auth/wrong-password'
          ) {
            continue;
          }
          return err instanceof Error ? err.message : 'Staff login failed.';
        }
      }

      if (sawRevokedMatch) {
        return 'This staff login is disabled or revoked by the Outlet Admin.';
      }
      return 'Invalid Username or Password — or Direct Login is not activated yet for this user (Admin: open Users & Access -> Edit user -> enter password -> Update Operator once).';
    } catch (err) {
      return err instanceof Error ? err.message : 'Staff login failed.';
    }
  };

  const handleGoogleSignOut = async () => {
    if (selectedWsId) {
      try {
        sessionStorage.removeItem(`sp_operator_${selectedWsId}`);
        localStorage.removeItem(`sp_operator_persist_${selectedWsId}`);
      } catch {
        // ignore
      }
    }
    await signOut(auth);
    hydratedWsRef.current = null;
    setSelectedWsId(null);
    setWsData(null);
    setBootHeader(null);
    setOperatorSession(null);
    try {
      localStorage.removeItem('sp_workspace_id');
    } catch {
      // ignore
    }
  };

  const handleOperatorLogout = () => {
    const isDirectStaff = (firebaseUser?.email || '')
      .trim()
      .toLowerCase()
      .endsWith(`@${STAFF_AUTH_EMAIL_DOMAIN}`);
    if (isDirectStaff) {
      void handleGoogleSignOut();
      return;
    }
    if (selectedWsId) {
      try {
        sessionStorage.removeItem(`sp_operator_${selectedWsId}`);
        localStorage.removeItem(`sp_operator_persist_${selectedWsId}`);
      } catch {
        // ignore
      }
    }
    setOperatorSession(null);
    setPendingRequisitionForIssue(null);
    setPendingRequisitionForPo(null);
  };

  const handleOperatorLogin = async (sess: StaffSession, matchedUserId?: string) => {
    const targetWsId =
      wsData?.workspace.workspaceId || bootHeader?.workspace.workspaceId || selectedWsId;
    if (!targetWsId) return;
    setOperatorSession(sess);
    setPendingRequisitionForIssue(null);
    setPendingRequisitionForPo(null);
    if (
      DEPARTMENT_LANDING_ROLES.includes(sess.role) &&
      resolveAllowedTabs(sess).has('stock_requisition')
    ) {
      setActiveTab('stock_requisition');
    }
    try {
      sessionStorage.setItem(`sp_operator_${targetWsId}`, JSON.stringify(sess));
      localStorage.setItem(`sp_operator_persist_${targetWsId}`, JSON.stringify(sess));
    } catch {
      // ignore
    }
    if (matchedUserId) {
      void saveSubdoc(
        targetWsId,
        'staffUsers',
        matchedUserId,
        { lastLogin: nowDateTimeStr() },
        true
      ).catch(() => {});
    }
    void saveSubdoc(targetWsId, 'auditLogs', generateId('login'), {
      kind: 'LOGIN',
      dt: nowDateTimeStr(),
      user: getStaffDisplayName(sess) || sess.username,
      location: sess.location,
      device: 'Web Browser (Online)',
      result: 'OK',
    }).catch(() => {});
  };

  const handleCreateWorkspace = async (
    name: string,
    mode: WorkspaceMode,
    adminUser: string,
    adminPass: string,
    clientEmails: string[],
    backgroundTheme: WorkspaceTheme = 'STANDARD'
  ) => {
    if (!firebaseUser || !firebaseUser.email) return;
    const wsId = `ws_${Date.now()}_${firebaseUser.uid.slice(0, 6)}`;
    const created = await ensureWorkspace(
      wsId,
      name,
      mode,
      firebaseUser.uid,
      firebaseUser.email,
      adminUser,
      adminPass,
      clientEmails,
      backgroundTheme
    );
    try {
      localStorage.setItem(
        `sp_theme_${created.id}`,
        created.backgroundTheme === 'TIRUMALA' ? 'TIRUMALA' : 'STANDARD'
      );
    } catch {
      // ignore
    }
    setWorkspaces((prev) => [...prev, created]);
    setOperatorSession(null);
    setSelectedWsId(created.id);
  };

  const handleRenameWorkspace = async (wsId: string, newName: string) => {
    await updateWorkspaceMeta(wsId, { restaurantName: newName });
    setWorkspaces((prev) =>
      prev.map((w) => (w.id === wsId ? { ...w, restaurantName: newName } : w))
    );
  };

  const handleUpdateWorkspaceEmails = async (wsId: string, allowedEmails: string[]) => {
    await updateWorkspaceMeta(wsId, { allowedEmails });
    setWorkspaces((prev) =>
      prev.map((w) => (w.id === wsId ? { ...w, allowedEmails } : w))
    );
  };

  const handleUpdateWorkspaceTheme = async (wsId: string, theme: WorkspaceTheme) => {
    try {
      await updateWorkspaceMeta(wsId, { backgroundTheme: theme });
      setWorkspaces((prev) =>
        prev.map((w) => (w.id === wsId ? { ...w, backgroundTheme: theme } : w))
      );
      setBootHeader((prev) =>
        prev && prev.workspace.workspaceId === wsId
          ? { ...prev, workspace: { ...prev.workspace, backgroundTheme: theme } }
          : prev
      );
      setWsData((prev) =>
        prev && prev.workspace.workspaceId === wsId
          ? { ...prev, workspace: { ...prev.workspace, backgroundTheme: theme } }
          : prev
      );
      notify(
        'success',
        theme === 'TIRUMALA'
          ? 'Tirumala Seven Hills & Temple theme enabled for this outlet.'
          : 'Switched outlet to Standard Clean theme.'
      );
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Could not update outlet theme.');
    }
  };

  const effectiveWorkspace = wsData?.workspace || bootHeader?.workspace || null;
  const effectiveStaffUsers = wsData ? wsData.staffUsers : bootHeader?.staffUsers ?? null;

  useEffect(() => {
    if (!effectiveWorkspace) return;
    try {
      localStorage.setItem(
        `sp_theme_${effectiveWorkspace.workspaceId}`,
        effectiveWorkspace.backgroundTheme === 'TIRUMALA' ? 'TIRUMALA' : 'STANDARD'
      );
    } catch {
      // ignore
    }
  }, [effectiveWorkspace]);

  const loadingOutletHasTirumala = useMemo(() => {
    if (effectiveWorkspace?.backgroundTheme) {
      return effectiveWorkspace.backgroundTheme === 'TIRUMALA';
    }
    if (!selectedWsId) return false;
    try {
      return localStorage.getItem(`sp_theme_${selectedWsId}`) === 'TIRUMALA';
    } catch {
      return false;
    }
  }, [effectiveWorkspace, selectedWsId]);

  if (!firebaseUser || !selectedWsId || !wsData || !operatorSession) {
    if (
      firebaseUser &&
      selectedWsId &&
      !wsData &&
      (loadingData || syncError) &&
      (operatorSession !== null || !effectiveWorkspace || effectiveStaffUsers === null)
    ) {
      return (
        <div
          className={`min-h-screen relative flex items-center justify-center p-6 ${
            loadingOutletHasTirumala ? 'bg-transparent' : 'bg-slate-50'
          }`}
        >
          {loadingOutletHasTirumala ? (
            <div className="fixed inset-0 pointer-events-none z-0 overflow-hidden tirumala-bg-layer">
              <img
                src={tirumalaBg}
                alt=""
                className="w-full h-full object-cover object-[center_45%] opacity-100"
              />
              <div className="absolute inset-0 bg-gradient-to-b from-amber-950/15 via-transparent to-amber-950/20" />
            </div>
          ) : null}
          <div
            className={`relative z-10 max-w-sm w-full rounded-xl p-6 text-center shadow-md space-y-3 ${
              loadingOutletHasTirumala
                ? 'bg-[#fffdf7]/95 border border-amber-300/80'
                : 'bg-white border border-slate-200'
            }`}
          >
            {loadingData ? (
              <div className="w-8 h-8 border-2 border-teal-700 border-t-transparent rounded-full animate-spin mx-auto" />
            ) : null}
            <div className="text-sm font-semibold text-slate-800">
              {syncError ? 'Could not load outlet database' : 'Loading outlet database...'}
            </div>
            <p className="text-xs text-slate-500">
              {syncError
                ? 'Please check internet connection on this system and retry.'
                : 'Downloading outlet records & preparing local offline store.'}
            </p>
            {syncError || slowLoadingHint ? (
              <div className="pt-2 space-y-2.5">
                {syncError ? (
                  <p className="text-[11px] text-red-700 bg-red-50 border border-red-200 rounded-md px-2.5 py-1.5 break-words">
                    {syncError}
                  </p>
                ) : (
                  <p className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-md px-2.5 py-1.5">
                    First-time sync on a new computer may take a few seconds.
                  </p>
                )}
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => void reloadWorkspaceData(true)}
                    className="px-3 py-1.5 rounded-md bg-teal-700 text-white text-xs font-medium hover:bg-teal-800 cursor-pointer"
                  >
                    Retry Sync
                  </button>
                  {isPlatformPartnerEmail(firebaseUser.email) || workspaces.length > 1 ? (
                    <button
                      type="button"
                      onClick={() => {
                        clearLockedSiteUrl();
                        hydratedWsRef.current = null;
                        setSelectedWsId(null);
                        setWsData(null);
                        setBootHeader(null);
                        setOperatorSession(null);
                        setSyncError('');
                        setLoadingData(false);
                        try {
                          localStorage.removeItem('sp_workspace_id');
                        } catch {
                          // ignore
                        }
                      }}
                      className="px-3 py-1.5 rounded-md border border-slate-300 bg-white text-slate-700 text-xs font-medium hover:bg-slate-50 cursor-pointer"
                    >
                      All Outlets
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => void handleGoogleSignOut()}
                    className="px-3 py-1.5 rounded-md border border-slate-300 bg-white text-slate-600 text-xs font-medium hover:bg-slate-50 cursor-pointer"
                  >
                    Sign Out
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      );
    }
    return (
      <>
        <OfflineIndicator />
        <AuthGate
          firebaseUser={firebaseUser}
          authLoading={authLoading}
          workspaces={workspaces}
          wsLoading={wsLoading}
          selectedWorkspace={effectiveWorkspace}
          staffUsers={effectiveStaffUsers}
          onGoogleSignIn={handleGoogleSignIn}
          onDirectStaffSignIn={handleDirectStaffSignIn}
          onGoogleSignOut={handleGoogleSignOut}
          onSelectWorkspace={(id) => {
            setOperatorSession(null);
            setBootHeader(null);
            setSelectedWsId(id);
          }}
          onBackToWorkspaces={() => {
            clearLockedSiteUrl();
            if (selectedWsId) {
              try {
                localStorage.removeItem(`sp_operator_persist_${selectedWsId}`);
              } catch {
                // ignore
              }
            }
            hydratedWsRef.current = null;
            setSelectedWsId(null);
            setWsData(null);
            setBootHeader(null);
            setOperatorSession(null);
            try {
              localStorage.removeItem('sp_workspace_id');
            } catch {
              // ignore
            }
          }}
          onCreateWorkspace={handleCreateWorkspace}
          onRenameWorkspace={handleRenameWorkspace}
          onUpdateWorkspaceEmails={handleUpdateWorkspaceEmails}
          onUpdateWorkspaceTheme={handleUpdateWorkspaceTheme}
          onOperatorLogin={handleOperatorLogin}
          authError={authError}
          lockedSiteId={lockedSiteId}
          lockedSiteDenied={lockedSiteDenied}
          onClearLockedSite={clearLockedSiteUrl}
        />
      </>
    );
  }

  const isDirectStaffAccount = (firebaseUser.email || '')
    .trim()
    .toLowerCase()
    .endsWith(`@${STAFF_AUTH_EMAIL_DOMAIN}`);
  const isPartnerAccount = isPlatformPartnerEmail(firebaseUser.email);
  const canSwitchWorkspace =
    !isDirectStaffAccount && (isPartnerAccount || (!lockedSiteId && workspaces.length > 1));

  return (
    <>
      <OfflineIndicator />
      <ToastStack
        toasts={toasts}
        onDismiss={(id) => setToasts((p) => p.filter((t) => t.id !== id))}
      />

      {reqAlert && reqAlert.reqs.length > 0 ? (
        <div className="fixed inset-0 z-50 bg-slate-900/55 flex items-center justify-center p-4 no-print">
          <div className="bg-white border-2 border-amber-400 rounded-xl max-w-lg w-full shadow-2xl overflow-hidden">
            <div className="bg-gradient-to-r from-amber-50 via-teal-50 to-amber-50 px-5 py-3.5 border-b border-amber-200 flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 rounded-full bg-amber-100 border border-amber-300 text-amber-800 flex items-center justify-center shrink-0 animate-bounce">
                  <Bell className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">{reqAlert.title}</h3>
                  <p className="text-xs text-slate-600 mt-0.5">{reqAlert.subtitle}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setReqAlert(null)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
                aria-label="Close requisition alert"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 space-y-2.5 max-h-72 overflow-y-auto bg-white">
              {reqAlert.reqs.map((r) => (
                <div
                  key={r.id}
                  className="border border-slate-200 rounded-lg p-3 bg-slate-50/80 space-y-1.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-sm text-slate-900 num">{r.reqNo}</span>
                      <span className="px-2 py-0.5 text-[11px] font-semibold rounded bg-teal-100 text-teal-900 border border-teal-200">
                        {r.department}
                      </span>
                      {r.priority !== 'NORMAL' ? (
                        <span className="px-2 py-0.5 text-[11px] font-bold rounded bg-red-100 text-red-800 border border-red-200">
                          {r.priority}
                        </span>
                      ) : null}
                    </div>
                    <span className="text-[11px] text-slate-500 num">
                      By {r.requestedBy} · {r.dt}
                    </span>
                  </div>
                  {r.sourceReqNos && r.sourceReqNos.length > 0 ? (
                    <div className="text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1 num">
                      Consolidated Total from: {r.sourceReqNos.join(', ')}
                    </div>
                  ) : null}
                  <div className="text-xs text-slate-700">
                    {r.lines
                      .slice(0, 5)
                      .map((l) => {
                        const m = (wsData?.items || []).find(
                          (x) => normKey(x.name) === normKey(l.item)
                        );
                        const res = resolveReqLineMeasure(l, m);
                        return `${l.item}: ${res.summaryText}`;
                      })
                      .join(' · ')}
                    {r.lines.length > 5 ? ` (+${r.lines.length - 5} more)` : ''}
                  </div>
                </div>
              ))}
            </div>

            <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={toggleSoundMute}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-100 cursor-pointer"
              >
                {soundMuted ? (
                  <>
                    <VolumeX className="w-3.5 h-3.5 text-red-600" />
                    Sound Muted (Unmute)
                  </>
                ) : (
                  <>
                    <Volume2 className="w-3.5 h-3.5 text-teal-700" />
                    Bell Sound On (Mute)
                  </>
                )}
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setReqAlert(null)}
                  className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-100 cursor-pointer"
                >
                  Dismiss
                </button>
                {allowedTabs.has('stock_requisition') ? (
                  <button
                    type="button"
                    onClick={() => {
                      setActiveTab('stock_requisition');
                      setReqAlert(null);
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-teal-700 rounded-md hover:bg-teal-800 cursor-pointer"
                  >
                    <ClipboardList className="w-3.5 h-3.5" />
                    View in Stock Requisition
                  </button>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {nonMovingModalOpen && nonMovingItems.length > 0 ? (
        (() => {
          const today = todayStr();
          const sentToday = wsData.workspace.nonMovingLastSentDate === today;
          const hasChefPhone = Boolean(normalizeWhatsappNumber(wsData.workspace.execChefWhatsapp));
          const hasStorePhone = Boolean(
            normalizeWhatsappNumber(wsData.workspace.storeManagerWhatsapp)
          );
          const chefText = buildNonMovingWhatsappText(
            wsData.workspace.restaurantName,
            nonMovingThreshold,
            nonMovingItems,
            'Executive Chef'
          );
          const storeText = buildNonMovingWhatsappText(
            wsData.workspace.restaurantName,
            nonMovingThreshold,
            nonMovingItems,
            'Store Manager'
          );
          const combinedText = buildNonMovingWhatsappText(
            wsData.workspace.restaurantName,
            nonMovingThreshold,
            nonMovingItems,
            'Executive Chef & Store Manager'
          );
          const chefHref = buildWhatsappHref(wsData.workspace.execChefWhatsapp, chefText);
          const storeHref = buildWhatsappHref(wsData.workspace.storeManagerWhatsapp, storeText);

          return (
            <div className="fixed inset-0 z-50 bg-slate-900/55 flex items-center justify-center p-4 no-print">
              <div className="bg-white border-2 border-amber-400 rounded-xl max-w-2xl w-full shadow-2xl overflow-hidden">
                <div className="bg-gradient-to-r from-amber-50 via-orange-50 to-amber-50 px-5 py-3.5 border-b border-amber-200 flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <div className="w-9 h-9 rounded-full bg-amber-100 border border-amber-300 text-amber-800 flex items-center justify-center shrink-0">
                      <Clock className="w-5 h-5" />
                    </div>
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-base font-bold text-slate-900">
                          Daily Non-Moving Stock Alert ({nonMovingItems.length} Items)
                        </h3>
                        {sentToday ? (
                          <span className="px-2 py-0.5 text-[10px] font-bold rounded bg-emerald-100 text-emerald-800 border border-emerald-200">
                            WhatsApp Sent Today
                          </span>
                        ) : null}
                      </div>
                      <p className="text-xs text-slate-600 mt-0.5">
                        Items in stock with no issue or wastage movement for{' '}
                        <span className="font-semibold text-amber-900">
                          ≥ {nonMovingThreshold} days
                        </span>
                        . Locked stock value:{' '}
                        <span className="font-bold text-slate-900 num">
                          {formatINR(nonMovingTotalValue)}
                        </span>
                        .
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={dismissNonMovingForToday}
                    className="p-1 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
                    aria-label="Close daily non-moving stock alert"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {!hasChefPhone || !hasStorePhone ? (
                  <div className="px-5 py-2 bg-amber-50/70 border-b border-amber-200 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900">
                    <span>
                      {!hasChefPhone && !hasStorePhone
                        ? 'Executive Chef & Store Manager WhatsApp numbers are not saved yet — click below to pick contact in WhatsApp or save numbers in Site Settings.'
                        : !hasChefPhone
                        ? 'Executive Chef WhatsApp number is not saved yet (Store Manager number is configured).'
                        : 'Store Manager WhatsApp number is not saved yet (Executive Chef number is configured).'}
                    </span>
                    {allowedTabs.has('users') ? (
                      <button
                        type="button"
                        onClick={() => {
                          setActiveTab('users');
                          setNonMovingModalOpen(false);
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-white border border-amber-300 text-amber-900 font-semibold hover:bg-amber-100 cursor-pointer shrink-0"
                      >
                        <Settings className="w-3 h-3" />
                        Configure Numbers
                      </button>
                    ) : null}
                  </div>
                ) : null}

                <div className="p-4 space-y-2 max-h-72 overflow-y-auto bg-white">
                  {nonMovingItems.map((entry) => (
                    <div
                      key={entry.item.id}
                      className="border border-slate-200 rounded-lg px-3 py-2.5 bg-slate-50/80 flex flex-wrap items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-sm text-slate-900">
                            {entry.item.name}
                          </span>
                          <span className="px-2 py-0.5 text-[10px] font-semibold rounded bg-slate-200/80 text-slate-700">
                            {entry.item.category || 'GENERAL'}
                          </span>
                        </div>
                        <div className="text-xs text-slate-600 mt-0.5 num">
                          Closing: <span className="font-semibold text-slate-800">{formatQty(entry.closingQty)} {entry.uom}</span>
                          {entry.stockValue > 0 ? (
                            <> · Value: <span className="font-semibold text-slate-800">{formatINR(entry.stockValue)}</span></>
                          ) : null}
                          {entry.earliestExpiry ? (
                            <> · Exp: <span className="text-amber-700 font-medium">{entry.earliestExpiry}</span></>
                          ) : null}
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <span className="inline-block px-2 py-0.5 text-xs font-bold rounded bg-amber-100 text-amber-900 border border-amber-200 num">
                          {entry.daysIdle}d Idle
                        </span>
                        <div className="text-[11px] text-slate-500 mt-0.5 num">
                          {entry.lastIssueDate ? `Last Issue: ${entry.lastIssueDate}` : 'Never Issued'}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 space-y-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      href={chefHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => void markNonMovingWhatsappSent('Executive Chef')}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-emerald-600 rounded-md hover:bg-emerald-700 transition-colors"
                    >
                      <MessageCircle className="w-3.5 h-3.5" />
                      WhatsApp Executive Chef
                    </a>
                    <a
                      href={storeHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => void markNonMovingWhatsappSent('Store Manager')}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-teal-700 rounded-md hover:bg-teal-800 transition-colors"
                    >
                      <MessageCircle className="w-3.5 h-3.5" />
                      WhatsApp Store Manager
                    </a>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard
                          ?.writeText(combinedText)
                          .then(() => {
                            setNonMovingCopied(true);
                            notify('success', 'Non-moving stock WhatsApp message copied.');
                            setTimeout(() => setNonMovingCopied(false), 2500);
                          })
                          .catch(() => {
                            notify('error', 'Could not copy to clipboard.');
                          });
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-100 cursor-pointer"
                    >
                      {nonMovingCopied ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          Copy Report
                        </>
                      )}
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-200/80">
                    <div className="text-[11px] text-slate-500">
                      Executive Chef:{' '}
                      <span className="font-medium text-slate-700 num">
                        {wsData.workspace.execChefWhatsapp || 'Not set'}
                      </span>{' '}
                      · Store Manager:{' '}
                      <span className="font-medium text-slate-700 num">
                        {wsData.workspace.storeManagerWhatsapp || 'Not set'}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      {allowedTabs.has('current_stock') ? (
                        <button
                          type="button"
                          onClick={() => {
                            setActiveTab('current_stock');
                            dismissNonMovingForToday();
                          }}
                          className="px-3 py-1.5 text-xs font-semibold text-teal-800 bg-teal-50 border border-teal-200 rounded-md hover:bg-teal-100 cursor-pointer"
                        >
                          View in Current Stock
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={dismissNonMovingForToday}
                        className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-100 cursor-pointer"
                      >
                        Dismiss Today
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          );
        })()
      ) : null}

      <AdminApprovalModal
        request={approvalReq}
        staffUsers={wsData.staffUsers}
        currentUser={staffSession.username}
        canOwnerApproveFallback={
          !wsData.staffUsers.some((u) => u.active && u.role === 'ADMIN') &&
          !isDirectStaffAccount &&
          (normKey(firebaseUser.email || '') === normKey(wsData.workspace.ownerEmail) ||
            isPlatformPartnerEmail(firebaseUser.email))
        }
        ownerLabel={firebaseUser.email || ''}
        onClose={() => setApprovalReq(null)}
      />

      <StaffSwitchModal
        open={staffSwitchOpen}
        staffUsers={wsData.staffUsers}
        onSwitch={async (newSess) => {
          setOperatorSession(newSess);
          try {
            sessionStorage.setItem(
              `sp_operator_${wsData.workspace.workspaceId}`,
              JSON.stringify(newSess)
            );
          } catch {
            // ignore
          }
          notify('success', `Switched operator to ${newSess.username} (${newSess.role}).`);
          try {
            await saveSubdoc(wsData.workspace.workspaceId, 'auditLogs', generateId('login'), {
              kind: 'LOGIN',
              dt: nowDateTimeStr(),
              user: newSess.username,
              location: newSess.location,
              device: 'Web Browser (Online)',
              result: 'OK',
            });
          } catch {
            // ignore
          }
        }}
        onClose={() => setStaffSwitchOpen(false)}
      />

      <QuickItemLookupModal
        open={itemSearchOpen}
        data={wsData}
        canOpenReports={allowedTabs.has('reports')}
        onNavigate={handleNavigateTab}
        onClose={() => setItemSearchOpen(false)}
      />

      <SidebarLayout
        workspace={wsData.workspace}
        activeTab={activeTab}
        allowedTabs={allowedTabs}
        staffSession={staffSession}
        userEmail={isDirectStaffAccount ? 'Direct Outlet Login' : firebaseUser.email || ''}
        refreshing={loadingData}
        soundMuted={soundMuted}
        nonMovingCount={nonMovingItems.length}
        onOpenNonMovingAlert={() => setNonMovingModalOpen(true)}
        onOpenItemSearch={canUseItemLookup ? () => setItemSearchOpen(true) : undefined}
        onToggleSoundMute={toggleSoundMute}
        onToggleTheme={(nextTheme) =>
          void handleUpdateWorkspaceTheme(wsData.workspace.workspaceId, nextTheme)
        }
        canSwitchWorkspace={canSwitchWorkspace}
        canSwitchStaff={!isDirectStaffAccount}
        onSelectTab={setActiveTab}
        onRefresh={() => void reloadWorkspaceData(true)}
        onSwitchWorkspace={() => {
          clearLockedSiteUrl();
          hydratedWsRef.current = null;
          setSelectedWsId(null);
          setWsData(null);
          setOperatorSession(null);
          try {
            localStorage.removeItem('sp_workspace_id');
          } catch {
            // ignore
          }
        }}
        onOpenStaffSwitch={() => setStaffSwitchOpen(true)}
        onSignOut={handleOperatorLogout}
      >
        {activeTab === 'dashboard' ? (
          <DashboardView
            data={wsData}
            onNavigate={handleNavigateTab}
            notify={notify}
            onReload={reloadWorkspaceData}
          />
        ) : (
          <Suspense
            fallback={
              <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
                Loading module...
              </div>
            }
          >
            {activeTab === 'current_stock' ? (
              <CurrentStockView
                data={wsData}
                requireAdminApproval={requireAdminApproval}
                notify={notify}
                onReload={reloadWorkspaceData}
              />
            ) : activeTab.startsWith('masters_') ? (
              <MastersView
                activeTab={activeTab}
                data={wsData}
                requireAdminApproval={requireAdminApproval}
                notify={notify}
                onReload={reloadWorkspaceData}
              />
            ) : activeTab === 'purchase_orders' || activeTab === 'purchase_entry' ? (
              <PurchaseView
                activeTab={activeTab}
                data={wsData}
                isAdmin={staffSession.role === 'ADMIN'}
                canEditGrnPaymentMode={canSessionEditGrnPaymentMode(staffSession)}
                canRaisePo={
                  staffSession.role === 'ADMIN' ||
                  staffSession.role === 'STORE' ||
                  (staffSession.role === 'MANAGER' &&
                    resolveStaffDepartments(staffSession).length === 0)
                }
                currentUser={getStaffDisplayName(staffSession) || staffSession.username}
                pendingReqForPo={pendingRequisitionForPo}
                onClearPendingReqForPo={() => setPendingRequisitionForPo(null)}
                requireAdminApproval={requireAdminApproval}
                notify={notify}
                onReload={reloadWorkspaceData}
              />
            ) : activeTab === 'stock_requisition' ? (
              <StockRequisitionView
                data={wsData}
                staffSession={staffSession}
                requireAdminApproval={requireAdminApproval}
                notify={notify}
                onReload={reloadWorkspaceData}
                onIssueRequisition={(req) => {
                  setPendingRequisitionForIssue(req);
                  setActiveTab('stock_out');
                }}
                onRaisePoFromRequisition={(req) => {
                  setPendingRequisitionForPo(req);
                  setActiveTab('purchase_orders');
                }}
              />
            ) : activeTab === 'stock_out' ? (
              <DispatchView
                data={wsData}
                currentUser={getStaffDisplayName(staffSession) || staffSession.username}
                pendingRequisition={pendingRequisitionForIssue}
                onSelectRequisition={(req) => setPendingRequisitionForIssue(req)}
                onClearPendingRequisition={() => setPendingRequisitionForIssue(null)}
                onRaisePoFromRequisition={(req) => {
                  setPendingRequisitionForPo(req);
                  setActiveTab('purchase_orders');
                }}
                requireAdminApproval={requireAdminApproval}
                notify={notify}
                onReload={reloadWorkspaceData}
              />
            ) : activeTab === 'pos_billing' ? (
              <PosBillingView
                data={wsData}
                currentUser={staffSession.username}
                requireAdminApproval={requireAdminApproval}
                onNavigate={setActiveTab}
                notify={notify}
                onReload={reloadWorkspaceData}
              />
            ) : activeTab === 'party_costing' ? (
              <PartyCostingView
                data={wsData}
                currentUser={staffSession.username}
                requireAdminApproval={requireAdminApproval}
                onNavigate={setActiveTab}
                notify={notify}
                onReload={reloadWorkspaceData}
              />
            ) : activeTab === 'dept_costing' ? (
              <DepartmentCostingView
                wsId={wsData.workspace.workspaceId}
                data={wsData}
                staffSession={staffSession}
                requireAdminApproval={requireAdminApproval}
                notify={notify}
                onReload={reloadWorkspaceData}
              />
            ) : activeTab === 'employees_attendance' ? (
              <AttendancePayrollView
                wsId={wsData.workspace.workspaceId}
                data={wsData}
                requireAdminApproval={requireAdminApproval}
                notify={notify}
                onReload={reloadWorkspaceData}
              />
            ) : activeTab === 'opening_stock' ||
              activeTab === 'wastage' ||
              activeTab === 'vendor_payments' ||
              activeTab === 'expenses' ? (
              <OpeningWastageExpensesView
                activeTab={activeTab}
                data={wsData}
                staffSession={staffSession}
                requireAdminApproval={requireAdminApproval}
                notify={notify}
                onReload={reloadWorkspaceData}
              />
            ) : activeTab === 'financials' ? (
              <FinancialStatementsView
                data={wsData}
                onNavigate={setActiveTab}
                notify={notify}
              />
            ) : activeTab === 'reports' ? (
              <ReportsView data={wsData} staffSession={staffSession} />
            ) : (
              <DataSyncUsersView
                activeTab={activeTab}
                data={wsData}
                isAdmin={
                  staffSession.role === 'ADMIN' ||
                  (!isDirectStaffAccount &&
                    (normKey(firebaseUser.email || '') === normKey(wsData.workspace.ownerEmail) ||
                      isPlatformPartnerEmail(firebaseUser.email)))
                }
                notify={notify}
                onReload={reloadWorkspaceData}
              />
            )}
          </Suspense>
        )}
      </SidebarLayout>
    </>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <InventoryAppInner />
    </ErrorBoundary>
  );
}
