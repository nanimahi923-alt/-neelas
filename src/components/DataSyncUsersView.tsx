import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Database,
  Download,
  ExternalLink,
  FileSpreadsheet,
  Globe,
  Link2,
  Plus,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  StaffRole,
  StaffUserDoc,
  TabKey,
  WorkspaceData,
  WorkspaceMode,
  WorkspaceTheme,
} from '../types/inventory';
import {
  ALL_TAB_LABELS,
  canSessionEditGrnPaymentMode,
  ROLE_DEFAULT_TABS,
  ROLE_LABELS,
  STAFF_ROLES,
} from '../types/inventory';
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  updatePassword,
} from 'firebase/auth';
import { firebaseProjectId, getSecondaryAuth } from '../firebase';
import {
  batchWriteSubdocs,
  clampStr,
  cleanupStaffAccessForUser,
  removeSubdoc,
  saveSubdoc,
  updateWorkspaceMeta,
  upsertStaffAccess,
} from '../services/firestoreService';
import {
  deriveStaffAuthSecret,
  hashPassword,
  MAX_STAFF_AUTH_SLOTS,
  toStaffAuthEmail,
} from '../utils/crypto';
import { generateId, nextLegacyId, normKey, nowDateTimeStr, todayStr } from '../utils/fifo';
import {
  exportWorkspaceToSqliteBlob,
  parseExcelMasterOrStock,
  parseSqliteDatabaseFile,
  type SqliteImportSummary,
} from '../utils/sqliteBridge';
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

export function DataSyncUsersView({
  activeTab,
  data,
  isAdmin = true,
  notify,
  onReload,
}: {
  activeTab: TabKey;
  data: WorkspaceData;
  isAdmin?: boolean;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
  onReload: () => Promise<void>;
}) {
  const wsId = data.workspace.workspaceId;

  // ==================== SQLITE & EXCEL SYNC STATE ====================
  const [sqlitePreview, setSqlitePreview] = useState<SqliteImportSummary | null>(null);
  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [exportingDb, setExportingDb] = useState(false);

  // ==================== WORKSPACE SETTINGS & EMAIL ACCESS ====================
  const [wsName, setWsName] = useState(data.workspace.restaurantName);
  const [wsMode, setWsMode] = useState<WorkspaceMode>(data.workspace.mode);
  const [wsTheme, setWsTheme] = useState<WorkspaceTheme>(data.workspace.backgroundTheme || 'STANDARD');
  const [wsThresholdDays, setWsThresholdDays] = useState(
    String(data.workspace.nonMovingThresholdDays || 15)
  );
  const [wsExecChefWa, setWsExecChefWa] = useState(data.workspace.execChefWhatsapp || '');
  const [wsStoreMgrWa, setWsStoreMgrWa] = useState(data.workspace.storeManagerWhatsapp || '');
  const [newAllowedEmail, setNewAllowedEmail] = useState('');
  const [savingWs, setSavingWs] = useState(false);

  useEffect(() => {
    setWsName(data.workspace.restaurantName);
    setWsMode(data.workspace.mode);
    setWsTheme(data.workspace.backgroundTheme || 'STANDARD');
    setWsThresholdDays(String(data.workspace.nonMovingThresholdDays || 15));
    setWsExecChefWa(data.workspace.execChefWhatsapp || '');
    setWsStoreMgrWa(data.workspace.storeManagerWhatsapp || '');
  }, [
    data.workspace.workspaceId,
    data.workspace.restaurantName,
    data.workspace.mode,
    data.workspace.backgroundTheme,
    data.workspace.nonMovingThresholdDays,
    data.workspace.execChefWhatsapp,
    data.workspace.storeManagerWhatsapp,
  ]);

  // ==================== STAFF USERS ====================
  const [sDisplayName, setSDisplayName] = useState('');
  const [sUsername, setSUsername] = useState('');
  const [sPassword, setSPassword] = useState('');
  const [sOldPassword, setSOldPassword] = useState('');
  const [sRole, setSRole] = useState<StaffRole>('STORE');
  const [sAssignedDepts, setSAssignedDepts] = useState<string[]>([]);
  const [sLocation, setSLocation] = useState('Main Store');
  const [sAllowedTabs, setSAllowedTabs] = useState<string[]>([]);
  const [sCanEditGrnPayMode, setSCanEditGrnPayMode] = useState(true);
  const [editingStaffId, setEditingStaffId] = useState<string | null>(null);
  const [savingStaff, setSavingStaff] = useState(false);
  const [emailAuthNeedsConsole, setEmailAuthNeedsConsole] = useState(false);
  const [copiedOutletUrl, setCopiedOutletUrl] = useState(false);

  const sortedDepts = useMemo(
    () => [...data.departments].sort((a, b) => a.name.localeCompare(b.name)),
    [data.departments]
  );

  const matchDeptsByKeywords = (keywords: string[]) =>
    sortedDepts
      .filter((d) => keywords.some((kw) => d.name.toUpperCase().includes(kw)))
      .map((d) => d.name);

  const suggestDeptsForRole = (role: StaffRole): string[] => {
    if (role === 'SOUS_CHEF') {
      return matchDeptsByKeywords([
        'MAIN KITCHEN',
        'CENTRAL KITCHEN',
        'KITCHEN',
        'TANDOOR',
        'INDIAN',
        'CHINESE',
        'CONTINENTAL',
        'BAKERY',
        'CONTI',
        'BIRYANI',
        'PANTRY',
        'PREP',
      ]);
    }
    if (role === 'KITCHEN_HEAD') {
      return matchDeptsByKeywords([
        'KITCHEN',
        'TANDOOR',
        'INDIAN',
        'CHINESE',
        'CONTINENTAL',
        'BAKERY',
        'CONTI',
        'BIRYANI',
        'PANTRY',
        'PREP',
      ]);
    }
    if (role === 'BAR_MANAGER') {
      return matchDeptsByKeywords(['BAR', 'LIQUOR', 'MOCKTAIL', 'BEVERAGE']);
    }
    if (role === 'SERVICE_MANAGER') {
      return matchDeptsByKeywords([
        'SERVICE',
        'STEWARD',
        'DINING',
        'BANQUET',
        'CAPTAIN',
        'HK',
        'F&B',
      ]);
    }
    return [];
  };

  const getUserDepts = (u: StaffUserDoc): string[] => {
    if (u.assignedDepartments && u.assignedDepartments.length > 0) {
      return u.assignedDepartments;
    }
    return u.department ? [u.department] : [];
  };

  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    title: string;
    message: string;
    onConfirm: () => void;
  }>({ open: false, title: '', message: '', onConfirm: () => {} });

  // ==================== SQLITE HANDLERS ====================
  const handleSqliteFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const buf = await file.arrayBuffer();
      const summary = await parseSqliteDatabaseFile(buf, data);
      setSqlitePreview(summary);
      notify('info', `Parsed ${summary.ops.length} records from ${file.name}. Review and click Upload to Cloud.`);
    } catch (err) {
      notify('error', `Could not read SQLite file: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      e.target.value = '';
    }
  };

  const confirmSqliteImport = async () => {
    if (!sqlitePreview) return;
    setImporting(true);
    setProgress({ done: 0, total: sqlitePreview.ops.length });
    try {
      const curName = (data.workspace.restaurantName || '').trim().toUpperCase();
      const shouldUpdateName =
        Boolean(sqlitePreview.restaurantName) && (!curName || curName === 'RESTAURANT INVENTORY');
      if (shouldUpdateName || sqlitePreview.isCentralStore) {
        await updateWorkspaceMeta(wsId, {
          restaurantName: shouldUpdateName
            ? sqlitePreview.restaurantName
            : data.workspace.restaurantName,
          mode: sqlitePreview.isCentralStore ? 'CENTRAL_STORE' : data.workspace.mode,
        });
      }
      await batchWriteSubdocs(wsId, sqlitePreview.ops, (done, total) => {
        setProgress({ done, total });
      });
      notify(
        'success',
        `Imported ${sqlitePreview.ops.length} records safely into Cloud without erasing existing data.`
      );
      setSqlitePreview(null);
      setProgress(null);
      await onReload();
    } finally {
      setImporting(false);
    }
  };

  const handleDownloadSqliteBackup = async () => {
    setExportingDb(true);
    try {
      const bytes = await exportWorkspaceToSqliteBlob(data);
      const blob = new Blob([bytes.buffer as ArrayBuffer], { type: 'application/x-sqlite3' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const prefix = data.workspace.mode === 'CENTRAL_STORE' ? 'central_store' : 'inventory';
      a.href = url;
      a.download = `${prefix}_cloud_backup_${todayStr()}.db`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      notify('success', 'Full SQLite (.db) backup downloaded.');
    } finally {
      setExportingDb(false);
    }
  };

  const handleExcelUpload = async (
    e: React.ChangeEvent<HTMLInputElement>,
    mode: 'ITEMS' | 'OPENING'
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImporting(true);
    try {
      const buf = await file.arrayBuffer();
      const ops = await parseExcelMasterOrStock(buf, mode);
      if (!ops.length) {
        notify('error', 'No valid item rows found in Excel file.');
        return;
      }
      setProgress({ done: 0, total: ops.length });
      await batchWriteSubdocs(wsId, ops, (done, total) => setProgress({ done, total }));
      notify('success', `Imported ${ops.length} records from ${file.name}.`);
      setProgress(null);
      await onReload();
    } catch (err) {
      notify('error', `Excel import failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setImporting(false);
      e.target.value = '';
    }
  };

  // ==================== USERS & WORKSPACE HANDLERS ====================
  const handleSaveWorkspaceSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    const daysNum = Math.min(365, Math.max(1, Math.round(Number(wsThresholdDays) || 15)));
    setSavingWs(true);
    try {
      await updateWorkspaceMeta(wsId, {
        restaurantName: wsName,
        mode: wsMode,
        backgroundTheme: wsTheme,
        nonMovingThresholdDays: daysNum,
        execChefWhatsapp: wsExecChefWa.trim(),
        storeManagerWhatsapp: wsStoreMgrWa.trim(),
      });
      notify('success', 'Store settings, outlet theme & WhatsApp alert contacts updated.');
      await onReload();
    } finally {
      setSavingWs(false);
    }
  };

  const handleAddAllowedEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    const em = newAllowedEmail.trim().toLowerCase();
    if (!em || !em.includes('@')) {
      notify('error', 'Enter a valid Gmail address.');
      return;
    }
    try {
      const next = Array.from(new Set([...(data.workspace.allowedEmails || []), em])).slice(0, 25);
      await updateWorkspaceMeta(wsId, { allowedEmails: next });
      setNewAllowedEmail('');
      notify('success', `Added ${em}. They can now log in from any WiFi or Mobile Data.`);
      await onReload();
    } catch (err) {
      notify('error', `Failed to add Gmail: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleRemoveAllowedEmail = async (em: string) => {
    if (normKey(em) === normKey(data.workspace.ownerEmail)) {
      notify('error', 'Owner email cannot be removed.');
      return;
    }
    try {
      const next = (data.workspace.allowedEmails || []).filter((x) => normKey(x) !== normKey(em));
      await updateWorkspaceMeta(wsId, { allowedEmails: next });
      notify('info', `Removed ${em}.`);
      await onReload();
    } catch (err) {
      notify('error', `Failed to remove Gmail: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const provisionDirectStaffLogin = async (
    targetUsername: string,
    newPlainPassword: string,
    oldPlainPassword?: string,
    excludeStaffDocId?: string | null
  ): Promise<{ uid: string; email: string; slot: number } | { disabledInConsole: true } | { error: string }> => {
    const busyUids = new Set(
      data.staffUsers
        .filter((u) => u.id !== excludeStaffDocId && Boolean(u.authUid))
        .map((u) => String(u.authUid))
    );
    const secAuth = getSecondaryAuth();
    let lastError = '';
    try {
      for (let slot = 1; slot <= MAX_STAFF_AUTH_SLOTS; slot += 1) {
        const staffEmail = await toStaffAuthEmail(wsId, targetUsername, slot);
        const staffSecret = await deriveStaffAuthSecret(wsId, targetUsername, newPlainPassword);
        try {
          const cred = await createUserWithEmailAndPassword(secAuth, staffEmail, staffSecret);
          try {
            localStorage.setItem(
              `sp_staff_slot_${wsId}_${targetUsername.trim().toLowerCase()}`,
              String(slot)
            );
          } catch {
            // ignore storage errors
          }
          return { uid: cred.user.uid, email: staffEmail, slot };
        } catch (err) {
          const code = (err as { code?: string })?.code || '';
          if (code === 'auth/operation-not-allowed' || code === 'auth/admin-restricted-operation') {
            return { disabledInConsole: true };
          }
          if (code === 'auth/too-many-requests') {
            return { error: 'Too many auth requests right now. Please wait 1 minute and try again.' };
          }
          if (code === 'auth/email-already-in-use') {
            try {
              const cred = await signInWithEmailAndPassword(secAuth, staffEmail, staffSecret);
              if (!busyUids.has(cred.user.uid)) {
                try {
                  localStorage.setItem(
                    `sp_staff_slot_${wsId}_${targetUsername.trim().toLowerCase()}`,
                    String(slot)
                  );
                } catch {
                  // ignore storage errors
                }
                return { uid: cred.user.uid, email: staffEmail, slot };
              }
            } catch {
              if (slot === 1 && oldPlainPassword) {
                try {
                  const oldSecret = await deriveStaffAuthSecret(
                    wsId,
                    targetUsername,
                    oldPlainPassword
                  );
                  const cred = await signInWithEmailAndPassword(secAuth, staffEmail, oldSecret);
                  await updatePassword(cred.user, staffSecret);
                  if (!busyUids.has(cred.user.uid)) {
                    return { uid: cred.user.uid, email: staffEmail, slot };
                  }
                } catch {
                  // Move cleanly to next available slot so Admin is never blocked
                }
              }
            }
            continue;
          }
          lastError = err instanceof Error ? err.message : 'Failed to provision Direct Login.';
          break;
        }
      }
      return {
        error:
          lastError ||
          `Could not allocate a fresh Direct Login slot for "${targetUsername}". Try a slightly different Login Username (e.g. ${targetUsername}_1).`,
      };
    } finally {
      try {
        await signOut(secAuth);
      } catch {
        // ignore secondary signout failure
      }
    }
  };

  const handleSaveStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = clampStr(sDisplayName || sUsername, 120);
    const cleanUser = clampStr(sUsername || sDisplayName, 80);
    if (!cleanUser || !cleanName) {
      notify('error', 'Staff Name and Login Username are required.');
      return;
    }
    const existing = data.staffUsers.find((u) => u.id === editingStaffId);
    const duplicateUser = data.staffUsers.find(
      (u) => u.id !== editingStaffId && normKey(u.username) === normKey(cleanUser)
    );
    if (duplicateUser) {
      notify(
        'error',
        `Login Username "${cleanUser}" already exists in Staff Users below. Click Edit or Delete on that row first.`
      );
      return;
    }
    const usernameChanged = Boolean(existing && normKey(existing.username) !== normKey(cleanUser));
    if (!editingStaffId && sPassword.trim().length < 4) {
      notify('error', 'Password must be at least 4 characters.');
      return;
    }
    if (editingStaffId && sPassword.trim().length > 0 && sPassword.trim().length < 4) {
      notify('error', 'Password must be at least 4 characters.');
      return;
    }
    if (usernameChanged && existing?.authUid && sPassword.trim().length < 4) {
      notify(
        'error',
        `Enter a Password (min 4 chars) to activate Direct Login for the renamed username "${cleanUser}".`
      );
      return;
    }
    const needsDeptAssign =
      sRole === 'DEPARTMENT' ||
      sRole === 'KITCHEN_HEAD' ||
      sRole === 'BAR_MANAGER' ||
      sRole === 'SERVICE_MANAGER';
    if (needsDeptAssign && sAssignedDepts.length === 0) {
      notify(
        'error',
        `Assign at least one department for ${sRole.replace('_', ' ')} login.`
      );
      return;
    }
    setSavingStaff(true);
    try {
      const targetDocId = editingStaffId || generateId('staff');
      const pwPlain = sPassword.trim();
      const pwHash = pwPlain
        ? await hashPassword(pwPlain)
        : existing?.pwHash || (await hashPassword('123456'));

      let resolvedAuthUid = usernameChanged ? undefined : existing?.authUid;
      let resolvedAuthEmail = usernameChanged ? undefined : existing?.authEmail;
      let needsConsoleNotice = false;

      if (pwPlain) {
        const res = await provisionDirectStaffLogin(
          cleanUser,
          pwPlain,
          sOldPassword.trim(),
          editingStaffId
        );
        if ('uid' in res) {
          resolvedAuthUid = res.uid;
          resolvedAuthEmail = res.email;
          setEmailAuthNeedsConsole(false);
        } else if ('disabledInConsole' in res) {
          needsConsoleNotice = true;
          setEmailAuthNeedsConsole(true);
        } else {
          notify('error', res.error);
          return;
        }
      }

      const activeState = existing ? existing.active : true;
      const cleanDepts = sAssignedDepts
        .map((d) => clampStr(d, 120))
        .filter(Boolean)
        .slice(0, 30);
      const primaryDept = cleanDepts[0] || '';
      const locDefault = cleanDepts.length > 0 ? cleanDepts.join(', ') : 'Main Store';
      const resolvedAllowedTabs = sRole === 'ADMIN' ? [] : sAllowedTabs.slice(0, 30);
      const resolvedGrnPayEdit = sRole === 'ADMIN' ? true : sCanEditGrnPayMode;
      const payload: Record<string, unknown> = {
        username: cleanUser,
        displayName: cleanName,
        pwHash,
        authUid: resolvedAuthUid,
        authEmail: resolvedAuthEmail,
        role: sRole,
        department: primaryDept,
        assignedDepartments: cleanDepts,
        location: clampStr(sLocation || locDefault, 120),
        allowedTabs: resolvedAllowedTabs,
        canEditGrnPaymentMode: resolvedGrnPayEdit,
        active: activeState,
        createdAt: existing?.createdAt || nowDateTimeStr(),
        lastLogin: existing?.lastLogin || '',
      };
      if (!editingStaffId) payload.legacyId = nextLegacyId(data.staffUsers);
      await saveSubdoc(
        wsId,
        'staffUsers',
        targetDocId,
        payload,
        Boolean(editingStaffId)
      );

      // Clean up any stale or replaced staffAccess entries for this user / old username
      await cleanupStaffAccessForUser(wsId, {
        authUid: existing?.authUid,
        staffDocId: targetDocId,
        username: existing?.username || cleanUser,
        keepAuthUid: resolvedAuthUid,
      });
      if (usernameChanged) {
        await cleanupStaffAccessForUser(wsId, {
          username: cleanUser,
          keepAuthUid: resolvedAuthUid,
        });
      }

      if (resolvedAuthUid) {
        await upsertStaffAccess(wsId, resolvedAuthUid, {
          staffDocId: targetDocId,
          username: cleanUser,
          displayName: cleanName,
          role: sRole,
          department: primaryDept,
          assignedDepartments: cleanDepts,
          location: clampStr(sLocation || locDefault, 120),
          allowedTabs: resolvedAllowedTabs,
          canEditGrnPaymentMode: resolvedGrnPayEdit,
          active: activeState,
        });
      }

      if (needsConsoleNotice) {
        notify(
          'info',
          `Saved ${cleanName} (${cleanUser}). Enable Email/Password in Firebase Console once, then click Edit -> Save to activate no-Gmail login.`
        );
      } else {
        notify(
          'success',
          editingStaffId
            ? `Updated operator ${cleanName} (Direct Username/Password Login ready).`
            : `Created operator ${cleanName} (Direct Username/Password Login ready).`
        );
      }
      setEditingStaffId(null);
      setSDisplayName('');
      setSUsername('');
      setSPassword('');
      setSOldPassword('');
      setSRole('STORE');
      setSAssignedDepts([]);
      setSAllowedTabs([]);
      setSCanEditGrnPayMode(true);
      await onReload();
    } catch (err) {
      notify('error', `Failed to save operator: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSavingStaff(false);
    }
  };

  // ==================== RENDER SQLITE & EXCEL SYNC ====================
  if (activeTab === 'data_sync') {
    return (
      <div className="space-y-6">
        <SectionHeader
          title="SQLite (.db) Lossless Sync & Excel Import"
          subtitle="Move your existing inventory.db or central_store.db to the Cloud without erasing any history, and download desktop-compatible backups anytime."
        />

        {progress ? (
          <div className="bg-white border border-teal-200 rounded-lg p-4">
            <div className="flex justify-between text-xs font-semibold text-teal-900 mb-1.5">
              <span>Syncing safely to Cloud...</span>
              <span className="num">
                {progress.done} / {progress.total}
              </span>
            </div>
            <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
              <div
                className="h-full bg-teal-700 transition-all"
                style={{
                  width: `${progress.total ? Math.round((progress.done / progress.total) * 100) : 0}%`,
                }}
              />
            </div>
          </div>
        ) : null}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Upload SQLite */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex items-start gap-3">
              <Database className="w-5 h-5 text-teal-700 shrink-0 mt-0.5" />
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  1. Import Existing SQLite Database (.db)
                </h2>
                <p className="text-xs text-slate-500 mt-1">
                  Select your desktop <code>inventory.db</code> or <code>central_store.db</code>. All items, vendors, purchases, GRNs, stock baselines, dispatches, and staff passwords are merged without deleting existing data.
                </p>
              </div>
            </div>

            <label className="flex items-center justify-center gap-2 border-2 border-dashed border-slate-300 rounded-lg p-6 hover:border-teal-600 cursor-pointer bg-slate-50/50 transition-colors">
              <Upload className="w-5 h-5 text-teal-700" />
              <span className="text-sm font-medium text-slate-700">
                Choose inventory.db / central_store.db file
              </span>
              <input
                type="file"
                accept=".db,.sqlite,.sqlite3"
                className="hidden"
                disabled={importing}
                onChange={(e) => void handleSqliteFile(e)}
              />
            </label>

            {sqlitePreview ? (
              <div className="border border-teal-200 bg-teal-50/40 rounded-md p-4 space-y-3">
                <div className="text-sm font-semibold text-slate-900">
                  Ready to Sync: {sqlitePreview.restaurantName} ({sqlitePreview.ops.length} records)
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs text-slate-700">
                  {Object.entries(sqlitePreview.counts).map(([k, v]) => (
                    <div key={k} className="bg-white border border-slate-200 rounded px-2.5 py-1.5 flex justify-between">
                      <span>{k}</span>
                      <strong className="num">{v}</strong>
                    </div>
                  ))}
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={importing}
                    onClick={() => void confirmSqliteImport()}
                    className={btnPrimaryCls}
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    {importing ? 'Importing...' : 'Merge Into Cloud (No Data Erase)'}
                  </button>
                  <button
                    type="button"
                    disabled={importing}
                    onClick={() => setSqlitePreview(null)}
                    className={btnSecondaryCls}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : null}
          </div>

          {/* Export SQLite & Excel */}
          <div className="space-y-6">
            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <div className="flex items-start gap-3">
                <Download className="w-5 h-5 text-teal-700 shrink-0 mt-0.5" />
                <div>
                  <h2 className="text-base font-semibold text-slate-900">
                    2. Download Full SQLite (.db) Backup
                  </h2>
                  <p className="text-xs text-slate-500 mt-1">
                    Export all current Cloud masters and transactions as a standard `.db` file that opens directly in your Windows desktop software.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={exportingDb}
                onClick={() => void handleDownloadSqliteBackup()}
                className={btnPrimaryCls}
              >
                <Download className="w-4 h-4" />
                {exportingDb ? 'Building .db...' : 'Download Full .db Backup'}
              </button>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <div className="flex items-start gap-3">
                <FileSpreadsheet className="w-5 h-5 text-teal-700 shrink-0 mt-0.5" />
                <div>
                  <h2 className="text-base font-semibold text-slate-900">
                    3. Import From Excel (.xlsx)
                  </h2>
                  <p className="text-xs text-slate-500 mt-1">
                    Upload spreadsheets containing columns like Item Name, Category, Purchase UOM, Conversion Qty, Stock UOM, GST %, Qty, Rate.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap gap-3">
                <label className={btnSecondaryCls}>
                  <Upload className="w-4 h-4" />
                  Import Item Master (.xlsx)
                  <input
                    type="file"
                    accept=".xlsx,.xls,.csv"
                    className="hidden"
                    disabled={importing}
                    onChange={(e) => void handleExcelUpload(e, 'ITEMS')}
                  />
                </label>
                <label className={btnSecondaryCls}>
                  <Upload className="w-4 h-4" />
                  Import Opening Stock (.xlsx)
                  <input
                    type="file"
                    accept=".xlsx,.xls,.csv"
                    className="hidden"
                    disabled={importing}
                    onChange={(e) => void handleExcelUpload(e, 'OPENING')}
                  />
                </label>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ==================== RENDER USERS & ACCESS ====================
  return (
    <div className="space-y-6">
      <ConfirmDialog
        open={confirmState.open}
        title={confirmState.title}
        message={confirmState.message}
        destructive
        confirmLabel="Delete"
        onConfirm={confirmState.onConfirm}
        onCancel={() => setConfirmState((s) => ({ ...s, open: false }))}
      />

      <SectionHeader
        title={`Site Users & Logins — ${data.workspace.restaurantName}`}
        subtitle="Create individual staff Usernames & Passwords for this outlet, share your direct Outlet Link, and authorize Gmail accounts for WiFi / Mobile Data access."
      />

      {/* Separate Outlet Direct Link Card */}
      {(() => {
        const staffShareUrl = `${window.location.origin.replace('://ais-dev-', '://ais-pre-')}/?site=${wsId}`;
        const previewTabUrl = `${window.location.origin}/?site=${wsId}`;
        return (
          <div className="bg-white border border-teal-200 rounded-lg p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-teal-800">
                <Link2 className="w-4 h-4 text-teal-700 shrink-0" />
                Separate Staff Share Link for {data.workspace.restaurantName}
              </div>
              <p className="text-xs text-slate-600 mt-1">
                {window.location.hostname.startsWith('ais-dev-') ||
                window.location.hostname.startsWith('ais-pre-') ? (
                  <>
                    Note: <code>ais-dev</code> / <code>ais-pre</code> preview links depend on Google AI Studio being open. Click <strong>Publish</strong> to deploy to Cloud Run, open that deployed URL, and copy/share the link from there so staff can run 24/7 without Google AI Studio.
                  </>
                ) : (
                  <>
                    Send this permanent outlet link to your team on other PCs. It asks <strong>ONLY</strong> for their Staff Username &amp; Password — no Google AI Studio or Gmail required!
                  </>
                )}
              </p>
              <input
                type="text"
                readOnly
                value={staffShareUrl}
                onClick={(e) => e.currentTarget.select()}
                aria-label={`Staff share link for ${data.workspace.restaurantName}`}
                className="mt-2 w-full text-xs font-mono bg-slate-50 border border-slate-200 rounded px-2.5 py-1.5 text-slate-700 focus:outline-none focus:border-teal-600"
              />
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={async () => {
                  let ok = false;
                  try {
                    await navigator.clipboard.writeText(staffShareUrl);
                    ok = true;
                  } catch {
                    try {
                      const ta = document.createElement('textarea');
                      ta.value = staffShareUrl;
                      ta.style.position = 'fixed';
                      ta.style.opacity = '0';
                      document.body.appendChild(ta);
                      ta.focus();
                      ta.select();
                      ok = document.execCommand('copy');
                      ta.remove();
                    } catch {
                      ok = false;
                    }
                  }
                  if (ok) {
                    setCopiedOutletUrl(true);
                    notify('success', `Copied Staff Share Link for ${data.workspace.restaurantName}.`);
                    setTimeout(() => setCopiedOutletUrl(false), 2500);
                  } else {
                    notify('info', staffShareUrl);
                  }
                }}
                className={btnPrimaryCls}
              >
                {copiedOutletUrl ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                {copiedOutletUrl ? 'Link Copied!' : 'Copy Staff Link'}
              </button>
              <a
                href={previewTabUrl}
                target="_blank"
                rel="noopener noreferrer"
                className={btnSecondaryCls}
              >
                <ExternalLink className="w-4 h-4" />
                Open Tab
              </a>
            </div>
          </div>
        );
      })()}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Site Settings & Authorized Google Emails */}
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-5">
          <form onSubmit={handleSaveWorkspaceSettings} className="space-y-3 border-b border-slate-100 pb-5">
            <h2 className="text-sm font-semibold text-slate-900">Site / Outlet Settings</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Site / Outlet Name</label>
                <input
                  type="text"
                  className={inputCls}
                  value={wsName}
                  onChange={(e) => setWsName(e.target.value)}
                />
              </div>
              <div>
                <label className={labelCls}>Software Mode</label>
                <select
                  className={selectCls}
                  value={wsMode}
                  onChange={(e) => setWsMode(e.target.value as WorkspaceMode)}
                >
                  <option value="RESTAURANT">Restaurant / Outlet Store</option>
                  <option value="CENTRAL_STORE">Central Store & Dispatch</option>
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className={labelCls}>Outlet Background Theme (Optional)</label>
                <select
                  className={selectCls}
                  value={wsTheme}
                  onChange={(e) => setWsTheme(e.target.value as WorkspaceTheme)}
                >
                  <option value="STANDARD">Standard Clean Theme (Default)</option>
                  <option value="TIRUMALA">Tirumala Seven Hills &amp; Sri Venkateswara Swamy Temple</option>
                </select>
                <p className="text-[11px] text-slate-500 mt-1">
                  Applies only to this outlet ({data.workspace.restaurantName}). Other outlets keep their own theme choice.
                </p>
              </div>
              <div className="sm:col-span-2 pt-2 border-t border-slate-100">
                <div className="text-xs font-semibold text-slate-800 mb-2">
                  Daily Non-Moving Stock &amp; WhatsApp Alerts
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div>
                    <label className={labelCls}>Non-Moving After (Days)</label>
                    <input
                      type="number"
                      min={1}
                      max={365}
                      className={`${inputCls} num`}
                      value={wsThresholdDays}
                      onChange={(e) => setWsThresholdDays(e.target.value)}
                      placeholder="15"
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Executive Chef WhatsApp</label>
                    <input
                      type="tel"
                      className={`${inputCls} num`}
                      value={wsExecChefWa}
                      onChange={(e) => setWsExecChefWa(e.target.value)}
                      placeholder="e.g. 9848012345"
                      maxLength={30}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Store Manager WhatsApp</label>
                    <input
                      type="tel"
                      className={`${inputCls} num`}
                      value={wsStoreMgrWa}
                      onChange={(e) => setWsStoreMgrWa(e.target.value)}
                      placeholder="e.g. 9848054321"
                      maxLength={30}
                    />
                  </div>
                </div>
                <p className="text-[11px] text-slate-500 mt-1">
                  Enter 10-digit mobile or with country code (91...). Daily non-moving items alert pops up automatically and opens pre-filled WhatsApp messages for Executive Chef &amp; Store Manager.
                </p>
              </div>
            </div>
            <button type="submit" disabled={savingWs} className={btnSecondaryCls}>
              Save Site Settings
            </button>
          </form>

          <div className="space-y-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <Globe className="w-4 h-4 text-teal-700" />
              Authorized Device Google / Gmail Accounts
            </div>
            <p className="text-xs text-slate-500">
              Add staff or Accounts team <code>@gmail.com</code> (or Google Workspace email) allowed to open <strong>{data.workspace.restaurantName}</strong> on another PC/phone. If a company email is not linked to Google, add their <code>@gmail.com</code> here instead.
            </p>
            <form onSubmit={handleAddAllowedEmail} className="flex gap-2">
              <input
                type="email"
                className={inputCls}
                value={newAllowedEmail}
                onChange={(e) => setNewAllowedEmail(e.target.value)}
                placeholder="staff.name@gmail.com"
              />
              <button type="submit" className={btnPrimaryCls}>
                <Plus className="w-4 h-4" /> Add Gmail
              </button>
            </form>
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-md">
              {(data.workspace.allowedEmails || []).map((em) => (
                <div key={em} className="px-3 py-2 flex items-center justify-between text-xs">
                  <span className="font-medium text-slate-800">
                    {em}{' '}
                    {normKey(em) === normKey(data.workspace.ownerEmail) ? (
                      <span className="text-teal-700">(Owner)</span>
                    ) : null}
                  </span>
                  {normKey(em) !== normKey(data.workspace.ownerEmail) ? (
                    <button
                      type="button"
                      onClick={() => void handleRemoveAllowedEmail(em)}
                      className="text-red-600 hover:underline cursor-pointer"
                    >
                      Remove
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Staff Operators */}
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <ShieldCheck className="w-4 h-4 text-teal-700" />
            {editingStaffId ? 'Edit Staff Operator' : 'Create Staff Operator (Direct No-Gmail Login)'}
          </div>
          {emailAuthNeedsConsole ? (
            <div className="p-3 rounded-md bg-amber-50 border border-amber-300 text-xs text-amber-900 space-y-2">
              <div>
                <strong>One-Time Firebase Setup Required:</strong> Open Firebase Console -&gt;
                Authentication -&gt; Sign-in method -&gt; Enable <strong>Email/Password</strong>{' '}
                (leave Email link OFF) -&gt; Save. Then click <strong>Activate Direct Login →</strong>{' '}
                on the user below, enter Password, and click <strong>Update Operator</strong>.
              </div>
              <div>
                <a
                  href={`https://console.firebase.google.com/project/${firebaseProjectId}/authentication/providers`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-amber-800 text-white font-semibold hover:bg-amber-900"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  Open Firebase Email/Password Settings
                </a>
              </div>
            </div>
          ) : null}
          {!data.staffUsers.some((u) => u.active && u.role === 'ADMIN') ? (
            <div className="p-3 rounded-md bg-amber-50 border border-amber-300 text-xs text-amber-950 flex flex-wrap items-center justify-between gap-2">
              <span>
                <strong>No Active ADMIN Operator Found:</strong> Create an <strong>ADMIN</strong>{' '}
                login so Admin has full access across all tabs, approvals, and deletes.
              </span>
              <button
                type="button"
                onClick={() => {
                  setEditingStaffId(null);
                  setSDisplayName('ADMIN');
                  setSUsername('ADMIN');
                  setSPassword('');
                  setSOldPassword('');
                  setSRole('ADMIN');
                  setSAssignedDepts([]);
                  setSAllowedTabs([]);
                  setSLocation(data.workspace.restaurantName || 'Main Store');
                }}
                className="px-2.5 py-1 rounded bg-amber-800 text-white font-semibold hover:bg-amber-900 cursor-pointer shrink-0"
              >
                Pre-fill ADMIN Login →
              </button>
            </div>
          ) : null}
          <form onSubmit={handleSaveStaff} className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Staff Person Name *</label>
                <input
                  type="text"
                  className={inputCls}
                  value={sDisplayName}
                  onChange={(e) => {
                    const val = e.target.value;
                    setSDisplayName(val);
                    if (!editingStaffId && (!sUsername || sUsername === sDisplayName)) {
                      setSUsername(val);
                    }
                  }}
                  placeholder="e.g. KISHORE"
                  maxLength={120}
                />
              </div>
              <div>
                <label className={labelCls}>Login Username *</label>
                <input
                  type="text"
                  className={inputCls}
                  value={sUsername}
                  onChange={(e) => setSUsername(e.target.value)}
                  placeholder="e.g. KISHORE or BAR_KISHORE"
                />
              </div>
              <div>
                <label className={labelCls}>
                  {editingStaffId ? 'New Password (optional — resets anytime)' : 'Password *'}
                </label>
                <input
                  type="password"
                  className={inputCls}
                  value={sPassword}
                  onChange={(e) => setSPassword(e.target.value)}
                  placeholder={editingStaffId ? 'Leave blank to keep existing' : 'Min 4 chars'}
                />
              </div>
              <div>
                <label className={labelCls}>Location</label>
                <input
                  type="text"
                  className={inputCls}
                  value={sLocation}
                  onChange={(e) => setSLocation(e.target.value)}
                />
              </div>
              <div className="sm:col-span-2">
                <label className={labelCls}>Role</label>
                <select
                  className={selectCls}
                  value={sRole}
                  onChange={(e) => {
                    const nextRole = e.target.value as StaffRole;
                    setSRole(nextRole);
                    if (nextRole === 'ADMIN') {
                      setSAllowedTabs([]);
                      setSCanEditGrnPayMode(true);
                      if (!editingStaffId) setSAssignedDepts([]);
                      return;
                    }
                    if (!editingStaffId) {
                      setSCanEditGrnPayMode(nextRole === 'STORE');
                      const suggested = suggestDeptsForRole(nextRole);
                      if (suggested.length > 0) {
                        setSAssignedDepts(suggested);
                      } else if (nextRole === 'STORE') {
                        setSAssignedDepts([]);
                      }
                    }
                  }}
                >
                  {STAFF_ROLES.map((r) => (
                    <option key={r} value={r}>
                      {ROLE_LABELS[r]}
                    </option>
                  ))}
                </select>
                <p className="text-[11px] text-slate-500 mt-1">
                  {sRole === 'ADMIN'
                    ? 'Admin (Full Access): unrestricted access to every tab, approval, edit, and delete.'
                    : sRole === 'BAR_MANAGER'
                    ? 'Bar Manager: approves ONLY Bar department requisitions (Bar requests submitted by Bar Manager auto-approve to Store).'
                    : sRole === 'SERVICE_MANAGER'
                    ? 'Service Manager: approves ONLY Service / Housekeeping requisitions (own requests auto-approve to Store).'
                    : sRole === 'SOUS_CHEF' || sRole === 'KITCHEN_HEAD'
                    ? 'Kitchen Chef / Head: approves ONLY Kitchen requisitions & Main Kitchen Perishable consolidation (cannot approve Bar/Service).'
                    : sRole === 'DEPARTMENT'
                    ? 'Department Staff: requisitions go strictly to your OWN Department Manager (Bar -> Bar Manager, Service -> Service Manager, Kitchen -> Chef).'
                    : sRole === 'MANAGER'
                    ? 'Manager: approves requisitions for assigned departments (leave unassigned for all departments).'
                    : 'Full role access per selected tabs below.'}
                </p>
              </div>
            </div>

            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                <label className="text-xs font-medium text-slate-600">
                  Assigned Departments{' '}
                  {sRole === 'DEPARTMENT' ||
                  sRole === 'KITCHEN_HEAD' ||
                  sRole === 'BAR_MANAGER' ||
                  sRole === 'SERVICE_MANAGER'
                    ? '(Select 1 or more *)'
                    : '(Optional — Leave unchecked for All Departments)'}
                </label>
                {sortedDepts.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    <button
                      type="button"
                      onClick={() => {
                        const matched = suggestDeptsForRole('KITCHEN_HEAD');
                        if (!matched.length) {
                          notify('info', 'No departments with Kitchen keywords found — pick manually.');
                          return;
                        }
                        setSAssignedDepts(matched);
                      }}
                      className="text-teal-700 font-medium hover:underline cursor-pointer"
                    >
                      + Kitchen Depts
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const matched = suggestDeptsForRole('BAR_MANAGER');
                        if (!matched.length) {
                          notify('info', 'No Bar departments found — pick manually.');
                          return;
                        }
                        setSAssignedDepts(matched);
                      }}
                      className="text-teal-700 font-medium hover:underline cursor-pointer"
                    >
                      + Bar Depts
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const matched = suggestDeptsForRole('SERVICE_MANAGER');
                        if (!matched.length) {
                          notify('info', 'No Service departments found — pick manually.');
                          return;
                        }
                        setSAssignedDepts(matched);
                      }}
                      className="text-teal-700 font-medium hover:underline cursor-pointer"
                    >
                      + Service Depts
                    </button>
                    <button
                      type="button"
                      onClick={() => setSAssignedDepts(sortedDepts.map((d) => d.name))}
                      className="text-slate-600 hover:underline cursor-pointer"
                    >
                      All
                    </button>
                    <button
                      type="button"
                      onClick={() => setSAssignedDepts([])}
                      className="text-slate-500 hover:underline cursor-pointer"
                    >
                      Clear
                    </button>
                  </div>
                ) : null}
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 max-h-36 overflow-y-auto border border-slate-200 rounded-md p-2 bg-slate-50/50 text-xs">
                {sortedDepts.length === 0 ? (
                  <span className="col-span-full text-slate-500">
                    No departments created yet. Add Kitchen, Bar, Service in Departments / Stores first.
                  </span>
                ) : (
                  sortedDepts.map((d) => (
                    <label key={d.id} className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={sAssignedDepts.includes(d.name)}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setSAssignedDepts((p) =>
                              p.includes(d.name) ? p : [...p, d.name]
                            );
                          } else {
                            setSAssignedDepts((p) => p.filter((x) => x !== d.name));
                          }
                        }}
                      />
                      <span className="truncate">{d.name}</span>
                    </label>
                  ))
                )}
              </div>
            </div>

            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                <label className="text-xs font-medium text-slate-600">
                  Tab / Module Access{' '}
                  {sAllowedTabs.length === 0
                    ? ROLE_DEFAULT_TABS[sRole] === 'ALL'
                      ? '(Default: All Tabs)'
                      : ROLE_DEFAULT_TABS[sRole] === 'ALL_EXCEPT_USERS'
                      ? '(Default: All Except Users)'
                      : Array.isArray(ROLE_DEFAULT_TABS[sRole]) &&
                        ROLE_DEFAULT_TABS[sRole].length === 1 &&
                        ROLE_DEFAULT_TABS[sRole][0] === 'stock_requisition'
                      ? '(Default: Stock Requisition only — check Dashboard/others to grant)'
                      : `(Default: ${ROLE_DEFAULT_TABS[sRole].length} Role Tabs)`
                    : `(Custom: ${sAllowedTabs.length} selected)`}
                </label>
                <div className="flex flex-wrap items-center gap-2 text-[11px]">
                  <button
                    type="button"
                    onClick={() => {
                      const roleDef = ROLE_DEFAULT_TABS[sRole];
                      const base =
                        sAllowedTabs.length > 0
                          ? sAllowedTabs
                          : Array.isArray(roleDef)
                          ? roleDef
                          : ['stock_requisition'];
                      setSAllowedTabs(
                        base.includes('dashboard') ? base : ['dashboard', ...base]
                      );
                    }}
                    className="text-teal-700 font-medium hover:underline cursor-pointer"
                  >
                    + Dashboard
                  </button>
                  {sAllowedTabs.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => setSAllowedTabs([])}
                      className="text-slate-500 hover:underline cursor-pointer"
                    >
                      Use Role Default
                    </button>
                  ) : null}
                </div>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 max-h-36 overflow-y-auto border border-slate-200 rounded-md p-2 bg-slate-50/50 text-xs">
                {ALL_TAB_LABELS.map((t) => (
                  <label key={t.key} className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={sAllowedTabs.includes(t.key)}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setSAllowedTabs((p) => {
                            if (p.length === 0) {
                              const roleDef = ROLE_DEFAULT_TABS[sRole];
                              if (Array.isArray(roleDef)) {
                                return roleDef.includes(t.key)
                                  ? [...roleDef]
                                  : [...roleDef, t.key];
                              }
                            }
                            return p.includes(t.key) ? p : [...p, t.key];
                          });
                        } else {
                          setSAllowedTabs((p) => p.filter((x) => x !== t.key));
                        }
                      }}
                    />
                    <span className="truncate">{t.label}</span>
                  </label>
                ))}
              </div>
            </div>

            <div className="border border-slate-200 rounded-md p-2.5 bg-slate-50/70">
              <label className="flex items-start gap-2 text-xs text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  disabled={sRole === 'ADMIN'}
                  checked={sRole === 'ADMIN' ? true : sCanEditGrnPayMode}
                  onChange={(e) => setSCanEditGrnPayMode(e.target.checked)}
                />
                <span>
                  <span className="font-semibold">
                    Allow GRN Payment Mode Edit (Cash ↔ Credit)
                  </span>
                  <span className="block text-[11px] text-slate-500 mt-0.5">
                    Enabled by default for Admin &amp; Store Keeper / Store Manager. Admin can tick or untick this to grant or revoke Cash/Credit correction access on saved GRNs for any operator.
                  </span>
                </span>
              </label>
            </div>

            <div className="flex gap-2">
              <button type="submit" disabled={savingStaff} className={btnPrimaryCls}>
                <Plus className="w-4 h-4" />
                {savingStaff ? 'Saving...' : editingStaffId ? 'Update Operator' : 'Create Operator'}
              </button>
              {editingStaffId ? (
                <button
                  type="button"
                  onClick={() => {
                    setEditingStaffId(null);
                    setSDisplayName('');
                    setSUsername('');
                    setSPassword('');
                    setSOldPassword('');
                    setSRole('STORE');
                    setSAssignedDepts([]);
                    setSAllowedTabs([]);
                    setSCanEditGrnPayMode(true);
                  }}
                  className={btnSecondaryCls}
                >
                  Cancel
                </button>
              ) : null}
            </div>
          </form>

          <div className="border border-slate-200 rounded-md overflow-hidden">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-3 py-2">Staff Name / Login</th>
                  <th className="px-3 py-2">Role &amp; Departments</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.staffUsers.map((u: StaffUserDoc) => {
                  const customCount = (u.allowedTabs || []).length;
                  const roleRule = ROLE_DEFAULT_TABS[u.role];
                  const userDepts = getUserDepts(u);
                  const shownName = (u.displayName || '').trim() || u.username;
                  const hasSeparateLogin =
                    Boolean(u.displayName) && normKey(u.displayName || '') !== normKey(u.username);
                  const accessSummary =
                    customCount > 0
                      ? `Custom (${customCount} tabs)`
                      : roleRule === 'ALL'
                      ? 'All tabs'
                      : roleRule === 'ALL_EXCEPT_USERS'
                      ? 'All except Users'
                      : roleRule.length === 1 && roleRule[0] === 'stock_requisition'
                      ? 'Stock Requisition only'
                      : `Default (${roleRule.length} tabs)`;
                  return (
                  <tr key={u.id}>
                    <td className="px-3 py-2">
                      <div className="font-semibold text-slate-900">{shownName}</div>
                      {hasSeparateLogin ? (
                        <div className="text-[11px] text-slate-500">Login: {u.username}</div>
                      ) : null}
                      {u.authUid ? (
                        <div className="text-[10px] font-semibold text-emerald-700">
                          Direct Login Ready (No Gmail)
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingStaffId(u.id);
                            setSDisplayName(u.displayName || u.username);
                            setSUsername(u.username);
                            setSPassword('');
                            setSOldPassword('');
                            setSRole(u.role);
                            setSAssignedDepts(userDepts);
                            setSLocation(u.location || '');
                            setSAllowedTabs(u.allowedTabs || []);
                            setSCanEditGrnPayMode(canSessionEditGrnPaymentMode(u));
                          }}
                          className="text-[10px] font-semibold text-amber-700 hover:underline cursor-pointer"
                        >
                          Activate Direct Login →
                        </button>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      <div className="font-semibold text-slate-700">
                        {u.role}
                      </div>
                      {userDepts.length > 0 ? (
                        <div className="text-[11px] font-medium text-teal-700">
                          {userDepts.join(', ')}
                        </div>
                      ) : (
                        <div className="text-[11px] text-slate-400">All Departments</div>
                      )}
                      <div className="text-[11px] text-slate-500">
                        {accessSummary}
                        {canSessionEditGrnPaymentMode(u) ? (
                          <span className="ml-1.5 inline-block px-1.5 py-0.5 rounded bg-teal-50 text-teal-800 border border-teal-200 text-[10px] font-medium">
                            GRN Pay Edit
                          </span>
                        ) : null}
                      </div>
                    </td>
                    <td className="px-3 py-2">
                      <button
                        type="button"
                        onClick={async () => {
                          const nextActive = !u.active;
                          await saveSubdoc(wsId, 'staffUsers', u.id, { active: nextActive }, true);
                          if (u.authUid) {
                            await upsertStaffAccess(wsId, u.authUid, {
                              staffDocId: u.id,
                              username: u.username,
                              displayName: u.displayName || u.username,
                              role: u.role,
                              department: userDepts[0] || '',
                              assignedDepartments: userDepts,
                              location: u.location,
                              allowedTabs: u.allowedTabs,
                              canEditGrnPaymentMode: canSessionEditGrnPaymentMode(u),
                              active: nextActive,
                            });
                          }
                          await onReload();
                        }}
                        className={`font-semibold cursor-pointer ${u.active ? 'text-emerald-700' : 'text-red-600'}`}
                      >
                        {u.active ? 'ACTIVE' : 'DISABLED'}
                      </button>
                    </td>
                    <td className="px-3 py-2 text-right space-x-2">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingStaffId(u.id);
                          setSDisplayName(u.displayName || u.username);
                          setSUsername(u.username);
                          setSPassword('');
                          setSOldPassword('');
                          setSRole(u.role);
                          setSAssignedDepts(userDepts);
                          setSLocation(u.location || '');
                          setSAllowedTabs(u.allowedTabs || []);
                          setSCanEditGrnPayMode(canSessionEditGrnPaymentMode(u));
                        }}
                        className="text-teal-700 hover:underline cursor-pointer"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setConfirmState({
                            open: true,
                            title: 'Delete Staff User & Login',
                            message: `Delete operator ${u.username} and revoke its login access?`,
                            onConfirm: async () => {
                              setConfirmState((s) => ({ ...s, open: false }));
                              try {
                                await removeSubdoc(wsId, 'staffUsers', u.id);
                                await cleanupStaffAccessForUser(wsId, {
                                  authUid: u.authUid,
                                  staffDocId: u.id,
                                  username: u.username,
                                });
                                try {
                                  localStorage.removeItem(
                                    `sp_staff_slot_${wsId}_${u.username.trim().toLowerCase()}`
                                  );
                                } catch {
                                  // ignore storage errors
                                }
                                if (editingStaffId === u.id) {
                                  setEditingStaffId(null);
                                  setSDisplayName('');
                                  setSUsername('');
                                  setSPassword('');
                                  setSOldPassword('');
                                  setSRole('STORE');
                                  setSAssignedDepts([]);
                                  setSAllowedTabs([]);
                                }
                                notify(
                                  'success',
                                  `Deleted ${u.username} and revoked login. You can reuse this username anytime.`
                                );
                                await onReload();
                              } catch (err) {
                                notify(
                                  'error',
                                  `Could not delete ${u.username}: ${
                                    err instanceof Error ? err.message : String(err)
                                  }`
                                );
                              }
                            },
                          })
                        }
                        className={btnDangerCls}
                        title={`Delete ${u.username}`}
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Audit Log */}
      {data.auditLogs.length > 0 ? (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-3">
            <span className="text-sm font-semibold text-slate-900">
              Recent Login &amp; Admin Approval History
            </span>
            {isAdmin ? (
              <button
                type="button"
                onClick={() =>
                  setConfirmState({
                    open: true,
                    title: 'Clear Login & Approval History',
                    message: `Delete all ${data.auditLogs.length} login & approval history entries?`,
                    onConfirm: async () => {
                      setConfirmState((s) => ({ ...s, open: false }));
                      try {
                        await Promise.all(
                          data.auditLogs.map((logItem) =>
                            removeSubdoc(wsId, 'auditLogs', logItem.id)
                          )
                        );
                        notify('success', 'Cleared login & approval history.');
                        await onReload();
                      } catch (err) {
                        notify(
                          'error',
                          `Failed to clear history: ${
                            err instanceof Error ? err.message : String(err)
                          }`
                        );
                      }
                    },
                  })
                }
                className={btnDangerCls}
              >
                <Trash2 className="w-3 h-3" />
                Clear History
              </button>
            ) : null}
          </div>
          <div className="overflow-x-auto max-h-64">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 sticky top-0">
                <tr>
                  <th className="px-3.5 py-2">Date / Time</th>
                  <th className="px-3.5 py-2">Type</th>
                  <th className="px-3.5 py-2">User</th>
                  <th className="px-3.5 py-2">Approved By</th>
                  <th className="px-3.5 py-2">Action / Device</th>
                  <th className="px-3.5 py-2">Result</th>
                  {isAdmin ? <th className="px-3.5 py-2 text-right">Delete</th> : null}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {[...data.auditLogs]
                  .sort((a, b) => (a.dt > b.dt ? -1 : 1))
                  .slice(0, 50)
                  .map((l) => (
                    <tr key={l.id}>
                      <td className="px-3.5 py-2 num text-slate-600">{l.dt}</td>
                      <td className="px-3.5 py-2 font-semibold">{l.kind}</td>
                      <td className="px-3.5 py-2">{l.user}</td>
                      <td className="px-3.5 py-2">{l.approvedBy || '-'}</td>
                      <td className="px-3.5 py-2 text-slate-600">{l.action || l.device || '-'}</td>
                      <td className="px-3.5 py-2 font-medium">{l.result || 'OK'}</td>
                      {isAdmin ? (
                        <td className="px-3.5 py-2 text-right">
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                await removeSubdoc(wsId, 'auditLogs', l.id);
                                notify('success', `Deleted history log for ${l.user}.`);
                                await onReload();
                              } catch (err) {
                                notify(
                                  'error',
                                  `Could not delete log: ${
                                    err instanceof Error ? err.message : String(err)
                                  }`
                                );
                              }
                            }}
                            className="text-red-600 hover:text-red-800 p-1 cursor-pointer"
                            title="Delete history entry"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      ) : null}
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </div>
  );
}
