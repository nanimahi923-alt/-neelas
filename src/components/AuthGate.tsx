import React, { useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  Building2,
  Check,
  Copy,
  Database,
  Edit3,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Layers,
  Link2,
  Lock,
  LogIn,
  MailPlus,
  Plus,
  Search,
  ShieldCheck,
  Truck,
  Wifi,
  X,
} from 'lucide-react';
import type {
  StaffSession,
  StaffUserDoc,
  WorkspaceDoc,
  WorkspaceMode,
} from '../types/inventory';
import { firebaseProjectId } from '../firebase';
import { verifyPassword } from '../utils/crypto';
import { normKey } from '../utils/fifo';
import { PWAInstallButton } from './PWAInstallButton';
import { btnPrimaryCls, btnSecondaryCls, inputCls, labelCls } from './UiPrimitives';

export function AuthGate({
  firebaseUser,
  authLoading,
  workspaces,
  wsLoading,
  selectedWorkspace,
  staffUsers,
  onGoogleSignIn,
  onDirectStaffSignIn,
  onGoogleSignOut,
  onSelectWorkspace,
  onBackToWorkspaces,
  onCreateWorkspace,
  onRenameWorkspace,
  onUpdateWorkspaceEmails,
  onOperatorLogin,
  authError,
  lockedSiteId = null,
  lockedSiteDenied = false,
  onClearLockedSite,
}: {
  firebaseUser: User | null;
  authLoading: boolean;
  workspaces: WorkspaceDoc[];
  wsLoading: boolean;
  selectedWorkspace: WorkspaceDoc | null;
  staffUsers: StaffUserDoc[] | null;
  onGoogleSignIn: (pendingCreate?: {
    name: string;
    mode: WorkspaceMode;
    adminUser: string;
    adminPass: string;
  }) => Promise<void>;
  onDirectStaffSignIn: (
    siteId: string,
    staffUsername: string,
    staffPassword: string
  ) => Promise<string | null>;
  onGoogleSignOut: () => Promise<void>;
  onSelectWorkspace: (wsId: string) => void;
  onBackToWorkspaces: () => void;
  onCreateWorkspace: (
    name: string,
    mode: WorkspaceMode,
    adminUser: string,
    adminPass: string,
    clientEmails: string[]
  ) => Promise<void>;
  onRenameWorkspace: (wsId: string, newName: string) => Promise<void>;
  onUpdateWorkspaceEmails: (wsId: string, allowedEmails: string[]) => Promise<void>;
  onOperatorLogin: (session: StaffSession, matchedUserId?: string) => Promise<void>;
  authError: string;
  lockedSiteId?: string | null;
  lockedSiteDenied?: boolean;
  onClearLockedSite?: () => void;
}) {
  const [newName, setNewName] = useState('');
  const [newMode, setNewMode] = useState<WorkspaceMode>('RESTAURANT');
  const [newAdminUser, setNewAdminUser] = useState('ADMIN');
  const [newAdminPass, setNewAdminPass] = useState('admin123');
  const [newClientEmails, setNewClientEmails] = useState('');
  const [creating, setCreating] = useState(false);

  const [siteSearch, setSiteSearch] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameVal, setRenameVal] = useState('');
  const [renamingBusy, setRenamingBusy] = useState(false);
  const [copiedWsId, setCopiedWsId] = useState<string | null>(null);

  const [emailModalWsId, setEmailModalWsId] = useState<string | null>(null);
  const [extraEmailInput, setExtraEmailInput] = useState('');
  const [savingEmail, setSavingEmail] = useState(false);

  const [portalMode, setPortalMode] = useState<'SIGN_IN' | 'CREATE_ACCOUNT'>('SIGN_IN');
  const [regName, setRegName] = useState('');
  const [regMode, setRegMode] = useState<WorkspaceMode>('RESTAURANT');
  const [regAdminUser, setRegAdminUser] = useState('ADMIN');
  const [regAdminPass, setRegAdminPass] = useState('admin123');
  const [regError, setRegError] = useState('');
  const [registering, setRegistering] = useState(false);

  const [directUser, setDirectUser] = useState('');
  const [directPass, setDirectPass] = useState('');
  const [directShowPw, setDirectShowPw] = useState(false);
  const [directErr, setDirectErr] = useState('');
  const [directBusy, setDirectBusy] = useState(false);

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [loginErr, setLoginErr] = useState('');
  const [loggingIn, setLoggingIn] = useState(false);

  const getStaffShareUrl = (wsId: string) => {
    const shareOrigin = window.location.origin.replace('://ais-dev-', '://ais-pre-');
    return `${shareOrigin}/?site=${wsId}`;
  };

  const copyOutletLink = async (wsId: string) => {
    const url = getStaffShareUrl(wsId);
    let ok = false;
    try {
      await navigator.clipboard.writeText(url);
      ok = true;
    } catch {
      try {
        const ta = document.createElement('textarea');
        ta.value = url;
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
      setCopiedWsId(wsId);
      setTimeout(() => setCopiedWsId((cur) => (cur === wsId ? null : cur)), 2200);
    }
  };

  const filteredWorkspaces = useMemo(() => {
    const q = siteSearch.trim().toLowerCase();
    if (!q) return workspaces;
    return workspaces.filter(
      (w) =>
        w.restaurantName.toLowerCase().includes(q) ||
        w.ownerEmail.toLowerCase().includes(q) ||
        (w.allowedEmails || []).some((e) => e.toLowerCase().includes(q))
    );
  }, [workspaces, siteSearch]);

  if (authLoading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="bg-white border border-slate-200 rounded-xl px-6 py-5 shadow-sm flex items-center gap-3">
          <div className="w-5 h-5 border-2 border-teal-700 border-t-transparent rounded-full animate-spin shrink-0" />
          <div className="text-sm text-slate-700 font-medium">
            Loading Neela&apos;s INVENTORY Cloud...
          </div>
        </div>
      </div>
    );
  }

  // Stage 1: Petpooja / IDS style Commercial SaaS Portal Entry
  if (!firebaseUser) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col">
        <header className="bg-white border-b border-slate-200 px-6 py-3.5">
          <div className="max-w-6xl mx-auto flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-md bg-teal-700 text-white flex items-center justify-center font-display font-bold text-sm">
                NI
              </div>
              <div>
                <div className="text-base font-display font-bold text-slate-900 leading-tight">
                  Neela&apos;s INVENTORY
                </div>
                <div className="text-[11px] text-slate-500">
                  Cloud Restaurant, Kitchen &amp; Central Store ERP Platform
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <PWAInstallButton compact />
              {!lockedSiteId ? (
                <button
                  type="button"
                  onClick={() => setPortalMode('CREATE_ACCOUNT')}
                  className={btnSecondaryCls}
                >
                  <Plus className="w-4 h-4" />
                  Create Account
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => void onGoogleSignIn()}
                className={lockedSiteId ? btnSecondaryCls : btnPrimaryCls}
              >
                <LogIn className="w-4 h-4" />
                {lockedSiteId ? 'Owner Gmail Sign In' : 'Sign In'}
              </button>
            </div>
          </div>
        </header>

        <main className="flex-1 flex items-center justify-center p-4 sm:p-8">
          <div className="max-w-6xl w-full grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
            {/* Left Commercial SaaS Overview */}
            <div className="lg:col-span-7 space-y-6">
              <div>
                <div className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-teal-700 mb-2">
                  <Layers className="w-3.5 h-3.5" />
                  Multi-Outlet Cloud Inventory Platform
                </div>
                <h1 className="text-3xl sm:text-4xl font-display font-bold text-slate-900 tracking-tight leading-tight">
                  One Platform to Power Every Restaurant &amp; Central Store Outlet
                </h1>
                <p className="mt-3 text-base text-slate-600 leading-relaxed max-w-2xl">
                  Built on the multi-tenant SaaS model for food &amp; beverage brands like{' '}
                  <strong className="text-slate-800">KARRSN FOOD BEVERAGE</strong> and independent outlets. Every client receives an isolated store workspace, shareable outlet link, custom staff logins, and live FIFO inventory.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="bg-white border border-slate-200 rounded-lg p-4">
                  <Building2 className="w-5 h-5 text-teal-700 mb-2" />
                  <h2 className="text-sm font-semibold text-slate-900">Multi-Outlet Client Isolation</h2>
                  <p className="text-xs text-slate-500 mt-1">
                    Each restaurant or outlet client operates its own private Masters, Vendors, GRNs, Stock, and Staff Logins.
                  </p>
                </div>
                <div className="bg-white border border-slate-200 rounded-lg p-4">
                  <Truck className="w-5 h-5 text-teal-700 mb-2" />
                  <h2 className="text-sm font-semibold text-slate-900">Central Store &amp; Party Costing</h2>
                  <p className="text-xs text-slate-500 mt-1">
                    Dispatch between Central Store &amp; branches, plus 320/500-guest Party Menu FIFO costing &amp; kitchen indents.
                  </p>
                </div>
                <div className="bg-white border border-slate-200 rounded-lg p-4">
                  <Database className="w-5 h-5 text-teal-700 mb-2" />
                  <h2 className="text-sm font-semibold text-slate-900">Lossless Desktop `.db` Sync</h2>
                  <p className="text-xs text-slate-500 mt-1">
                    Import existing desktop SQLite databases without losing a single invoice, baseline, or staff password.
                  </p>
                </div>
                <div className="bg-white border border-slate-200 rounded-lg p-4">
                  <Wifi className="w-5 h-5 text-teal-700 mb-2" />
                  <h2 className="text-sm font-semibold text-slate-900">Any WiFi or 4G/5G Mobile Data</h2>
                  <p className="text-xs text-slate-500 mt-1">
                    Access live stock, purchase registers, and reports securely from desktop, tablet, or mobile browsers anywhere.
                  </p>
                </div>
              </div>
            </div>

            {/* Right Login / Create Account Portal Card */}
            <div className="lg:col-span-5">
              <div className="bg-white border border-slate-200 rounded-lg p-7 shadow-sm">
                <div className="flex items-center gap-3 pb-4 border-b border-slate-100">
                  <div className="w-10 h-10 rounded-md bg-teal-700 text-white flex items-center justify-center shrink-0">
                    <KeyRound className="w-5 h-5" />
                  </div>
                  <div>
                    <h2 className="text-base font-semibold text-slate-900">
                      {lockedSiteId
                        ? 'Dedicated Outlet Login Portal'
                        : portalMode === 'CREATE_ACCOUNT'
                        ? "Create Neela's INVENTORY Account"
                        : "Sign In to Neela's INVENTORY"}
                    </h2>
                    <p className="text-xs text-slate-500">
                      {lockedSiteId
                        ? `Direct link for Outlet ID: ${lockedSiteId}`
                        : 'Partner Console & Multi-Outlet Cloud Portal'}
                    </p>
                  </div>
                </div>

                {!lockedSiteId ? (
                  <div className="grid grid-cols-2 gap-1.5 bg-slate-100 p-1 rounded-md mt-4">
                    <button
                      type="button"
                      onClick={() => {
                        setPortalMode('SIGN_IN');
                        setRegError('');
                      }}
                      className={`py-1.5 text-xs font-semibold rounded cursor-pointer transition-colors ${
                        portalMode === 'SIGN_IN'
                          ? 'bg-white text-slate-900 shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      Sign In
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setPortalMode('CREATE_ACCOUNT');
                        setRegError('');
                      }}
                      className={`py-1.5 text-xs font-semibold rounded cursor-pointer transition-colors ${
                        portalMode === 'CREATE_ACCOUNT'
                          ? 'bg-white text-slate-900 shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      Create Account
                    </button>
                  </div>
                ) : null}

                {lockedSiteId ? (
                  <>
                    <div className="mt-4 p-3 rounded-md bg-teal-50 border border-teal-200 text-xs text-teal-900 flex items-start gap-2">
                      <Lock className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
                      <span>
                        <strong>Direct Outlet Staff Login</strong> — No Gmail needed. Enter the
                        Username &amp; Password given by your Outlet Admin to open your assigned
                        sections.
                      </span>
                    </div>

                    <form
                      className="mt-4 space-y-3.5"
                      onSubmit={async (e) => {
                        e.preventDefault();
                        setDirectErr('');
                        if (!directUser.trim() || !directPass) {
                          setDirectErr('Enter your Staff Username and Password.');
                          return;
                        }
                        setDirectBusy(true);
                        try {
                          const errMsg = await onDirectStaffSignIn(
                            lockedSiteId,
                            directUser.trim(),
                            directPass
                          );
                          if (errMsg) setDirectErr(errMsg);
                        } finally {
                          setDirectBusy(false);
                        }
                      }}
                    >
                      <div>
                        <label className={labelCls}>Outlet Username *</label>
                        <input
                          type="text"
                          autoFocus
                          autoComplete="username"
                          className={inputCls}
                          value={directUser}
                          onChange={(e) => setDirectUser(e.target.value)}
                          placeholder="e.g. ACCOUNTS MANAGER, STORE, ADMIN"
                        />
                      </div>
                      <div>
                        <label className={labelCls}>Password *</label>
                        <div className="relative">
                          <input
                            type={directShowPw ? 'text' : 'password'}
                            autoComplete="current-password"
                            className={`${inputCls} pr-10`}
                            value={directPass}
                            onChange={(e) => setDirectPass(e.target.value)}
                            placeholder="Enter password"
                          />
                          <button
                            type="button"
                            onClick={() => setDirectShowPw((s) => !s)}
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                            aria-label={directShowPw ? 'Hide password' : 'Show password'}
                          >
                            {directShowPw ? (
                              <EyeOff className="w-4 h-4" />
                            ) : (
                              <Eye className="w-4 h-4" />
                            )}
                          </button>
                        </div>
                      </div>

                      {directErr || authError ? (
                        <div className="p-2.5 rounded-md bg-red-50 border border-red-200 text-xs text-red-700">
                          {directErr || authError}
                        </div>
                      ) : null}

                      <button
                        type="submit"
                        disabled={directBusy}
                        className={`${btnPrimaryCls} w-full py-2.5`}
                      >
                        <LogIn className="w-4 h-4" />
                        {directBusy ? 'Signing In...' : 'Login with Username & Password'}
                      </button>
                    </form>

                    <div className="mt-4 pt-3 border-t border-slate-100 text-center">
                      <button
                        type="button"
                        onClick={() => void onGoogleSignIn()}
                        className="text-xs font-medium text-slate-500 hover:text-teal-700 cursor-pointer"
                      >
                        Outlet Owner / Partner? Sign in with Google Gmail instead
                      </button>
                    </div>
                  </>
                ) : portalMode === 'SIGN_IN' ? (
                  <>
                    <div className="mt-4 space-y-2.5 text-xs text-slate-600">
                      <div className="flex items-start gap-2">
                        <span className="font-bold text-teal-700">1.</span>
                        <span>
                          Choose your Google Gmail account (Partner Gmail{' '}
                          <strong>storekarsn@gmail.com</strong> or your authorized Outlet Gmail).
                        </span>
                      </div>
                      <div className="flex items-start gap-2">
                        <span className="font-bold text-teal-700">2.</span>
                        <span>
                          Manage outlets, share individual outlet links, or open any outlet software.
                        </span>
                      </div>
                    </div>

                    {authError ? (
                      <div className="mt-4 p-3 rounded-md bg-red-50 border border-red-200 text-xs text-red-700 space-y-1.5">
                        <div>{authError}</div>
                        {authError.includes('Authorized domains') ? (
                          <a
                            href={`https://console.firebase.google.com/project/${firebaseProjectId}/authentication/settings`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 font-semibold underline text-red-800 hover:text-red-900"
                          >
                            <ExternalLink className="w-3 h-3" />
                            Open Firebase Authorized Domains Settings
                          </a>
                        ) : null}
                      </div>
                    ) : null}

                    <button
                      type="button"
                      onClick={() => void onGoogleSignIn()}
                      className={`${btnPrimaryCls} w-full mt-5 py-2.5`}
                    >
                      <LogIn className="w-4 h-4" />
                      Sign In with Google Gmail
                    </button>
                  </>
                ) : (
                  <form
                    className="mt-4 space-y-3"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      setRegError('');
                      if (!regName.trim()) {
                        setRegError('Enter your Restaurant / Outlet Name.');
                        return;
                      }
                      if (regAdminPass.trim().length < 4) {
                        setRegError('Admin password must be at least 4 characters.');
                        return;
                      }
                      setRegistering(true);
                      try {
                        await onGoogleSignIn({
                          name: regName.trim(),
                          mode: regMode,
                          adminUser: regAdminUser.trim() || 'ADMIN',
                          adminPass: regAdminPass.trim(),
                        });
                      } finally {
                        setRegistering(false);
                      }
                    }}
                  >
                    <div>
                      <label className={labelCls}>Outlet / Business Name *</label>
                      <input
                        type="text"
                        className={inputCls}
                        value={regName}
                        onChange={(e) => setRegName(e.target.value)}
                        placeholder="e.g. KARRSN FOOD BEVERAGE"
                        maxLength={160}
                      />
                    </div>
                    <div>
                      <label className={labelCls}>Outlet Mode</label>
                      <select
                        className={inputCls}
                        value={regMode}
                        onChange={(e) => setRegMode(e.target.value as WorkspaceMode)}
                      >
                        <option value="RESTAURANT">Restaurant / Outlet Store</option>
                        <option value="CENTRAL_STORE">Central Store &amp; Dispatch</option>
                      </select>
                    </div>
                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className={labelCls}>Admin Username</label>
                        <input
                          type="text"
                          className={inputCls}
                          value={regAdminUser}
                          onChange={(e) => setRegAdminUser(e.target.value)}
                          maxLength={80}
                        />
                      </div>
                      <div>
                        <label className={labelCls}>Admin Password</label>
                        <input
                          type="password"
                          className={inputCls}
                          value={regAdminPass}
                          onChange={(e) => setRegAdminPass(e.target.value)}
                          maxLength={80}
                        />
                      </div>
                    </div>

                    {regError || authError ? (
                      <div className="p-2.5 rounded-md bg-red-50 border border-red-200 text-xs text-red-700">
                        {regError || authError}
                      </div>
                    ) : null}

                    <button
                      type="submit"
                      disabled={registering}
                      className={`${btnPrimaryCls} w-full py-2.5`}
                    >
                      <Plus className="w-4 h-4" />
                      {registering ? 'Creating Outlet...' : 'Create Account with Google Gmail'}
                    </button>
                  </form>
                )}

                <p className="mt-4 text-center text-[11px] text-slate-400">
                  Neela&apos;s INVENTORY SaaS Platform · Multi-Outlet Cloud Security
                </p>
              </div>
            </div>
          </div>
        </main>
      </div>
    );
  }

  // Stage 3: Selected Outlet Software Username & Password Login
  if (selectedWorkspace && staffUsers !== null) {
    const onlyDefaultOwner =
      staffUsers.length === 0 ||
      (staffUsers.length === 1 && staffUsers[0].id === 'admin_owner');

    const handleSoftwareSignIn = async (e: React.FormEvent) => {
      e.preventDefault();
      setLoginErr('');
      const uName = username.trim();
      if (!uName || !password) {
        setLoginErr('Enter your outlet username and password.');
        return;
      }
      setLoggingIn(true);
      try {
        if (staffUsers.length === 0) {
          if (normKey(uName) === 'ADMIN' && password === 'admin123') {
            await onOperatorLogin({
              username: 'ADMIN',
              role: 'ADMIN',
              department: '',
              assignedDepartments: [],
              location: selectedWorkspace.restaurantName,
              allowedTabs: [],
            });
            return;
          }
          setLoginErr('Invalid username or password.');
          return;
        }

        const matched = staffUsers.find((u) => normKey(u.username) === normKey(uName));
        if (!matched) {
          setLoginErr(`Username "${uName}" not found in ${selectedWorkspace.restaurantName}.`);
          return;
        }
        if (!matched.active) {
          setLoginErr('This staff login is disabled by Outlet Admin.');
          return;
        }
        const ok = await verifyPassword(password, matched.pwHash);
        if (!ok) {
          setLoginErr('Incorrect password. Please try again.');
          return;
        }
        const deptList =
          matched.assignedDepartments && matched.assignedDepartments.length > 0
            ? matched.assignedDepartments
            : matched.department
            ? [matched.department]
            : [];
        await onOperatorLogin(
          {
            username: matched.username,
            role: matched.role,
            department: matched.department || deptList[0] || '',
            assignedDepartments: deptList,
            location: matched.location || selectedWorkspace.restaurantName,
            allowedTabs: matched.allowedTabs || [],
          },
          matched.id
        );
      } finally {
        setLoggingIn(false);
      }
    };

    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-lg p-7 shadow-sm">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-teal-700 mb-2">
            Neela&apos;s INVENTORY · Outlet Terminal Login
          </div>
          <div className="flex items-center justify-between gap-3 border-b border-slate-100 pb-4">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-md bg-teal-700 text-white flex items-center justify-center shrink-0">
                <Lock className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h1 className="text-base font-semibold text-slate-900 truncate">
                  {selectedWorkspace.restaurantName}
                </h1>
                <p className="text-xs text-slate-500">
                  {selectedWorkspace.mode === 'CENTRAL_STORE'
                    ? 'Central Store & Dispatch'
                    : 'Restaurant / Outlet Store'}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2.5 shrink-0">
              <button
                type="button"
                onClick={() => void copyOutletLink(selectedWorkspace.id)}
                className="text-xs font-medium text-slate-600 hover:text-teal-700 inline-flex items-center gap-1 cursor-pointer"
                title="Copy separate direct link for this outlet"
              >
                {copiedWsId === selectedWorkspace.id ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    Link
                  </>
                )}
              </button>
              {!lockedSiteId ||
              normKey(firebaseUser.email || '') === 'STOREKARSN@GMAIL.COM' ||
              workspaces.length > 1 ? (
                <button
                  type="button"
                  onClick={onBackToWorkspaces}
                  className="text-xs font-medium text-teal-700 hover:underline shrink-0 cursor-pointer"
                >
                  All Outlets
                </button>
              ) : null}
            </div>
          </div>

          <form onSubmit={(e) => void handleSoftwareSignIn(e)} className="mt-5 space-y-4">
            <div>
              <label className={labelCls}>Outlet Username</label>
              <input
                type="text"
                autoFocus
                autoComplete="username"
                className={inputCls}
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="e.g. ADMIN, STORE, MANAGER"
              />
            </div>

            <div>
              <label className={labelCls}>Password</label>
              <div className="relative">
                <input
                  type={showPw ? 'text' : 'password'}
                  autoComplete="current-password"
                  className={`${inputCls} pr-10`}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter password"
                />
                <button
                  type="button"
                  onClick={() => setShowPw((s) => !s)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                  aria-label={showPw ? 'Hide password' : 'Show password'}
                >
                  {showPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {loginErr ? (
              <div className="p-2.5 rounded-md bg-red-50 border border-red-200 text-xs text-red-700">
                {loginErr}
              </div>
            ) : null}

            {onlyDefaultOwner ? (
              <div className="p-2.5 rounded-md bg-slate-50 border border-slate-200 text-xs text-slate-600">
                Default Admin Username:{' '}
                <strong>{staffUsers[0]?.username || 'ADMIN'}</strong>. Once logged in, create
                unlimited staff logins under <strong>Users &amp; Access</strong> or import a{' '}
                <code>.db</code> file.
              </div>
            ) : null}

            <button
              type="submit"
              disabled={loggingIn}
              className={`${btnPrimaryCls} w-full py-2.5`}
            >
              <LogIn className="w-4 h-4" />
              {loggingIn ? 'Verifying Login...' : `Login to ${selectedWorkspace.restaurantName}`}
            </button>
          </form>

          <div className="mt-5 pt-4 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
            <span className="truncate pr-2">Account: {firebaseUser.email}</span>
            <button
              type="button"
              onClick={() => void onGoogleSignOut()}
              className="text-slate-600 hover:text-red-700 font-medium shrink-0 cursor-pointer"
            >
              Sign Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Stage 2: Neela's INVENTORY Partner Console & Client Outlets Directory
  const isPlatformPartner =
    normKey(firebaseUser.email || '') === 'STOREKARSN@GMAIL.COM';
  const restaurantCount = workspaces.filter((w) => w.mode === 'RESTAURANT').length;
  const centralCount = workspaces.filter((w) => w.mode === 'CENTRAL_STORE').length;

  return (
    <div className="min-h-screen bg-slate-50 py-8 px-4">
      <div className="max-w-5xl mx-auto space-y-6">
        {/* Top Partner / Portal Header */}
        <div className="bg-white border border-slate-200 rounded-lg p-5 shadow-sm flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-md bg-teal-700 text-white flex items-center justify-center font-display font-bold text-sm shrink-0">
              NI
            </div>
            <div className="min-w-0">
              <h1 className="text-lg font-display font-bold text-slate-900">
                Neela&apos;s INVENTORY ·{' '}
                {isPlatformPartner ? 'Partner & Client Outlets Console' : 'Client Outlets Portal'}
              </h1>
              <p className="text-xs text-slate-500 mt-0.5 truncate">
                Signed in as <span className="font-medium text-slate-700">{firebaseUser.email}</span>
                {isPlatformPartner ? ' · SaaS Partner Admin' : ''}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <PWAInstallButton compact />
            <button type="button" onClick={() => void onGoogleSignIn()} className={btnSecondaryCls}>
              Switch Gmail
            </button>
            <button type="button" onClick={() => void onGoogleSignOut()} className={btnSecondaryCls}>
              Sign Out
            </button>
          </div>
        </div>

        {authError ? (
          <div className="bg-red-50 border border-red-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-3 text-xs text-red-800">
            <span className="break-words">{authError}</span>
            <button
              type="button"
              onClick={() => void onGoogleSignIn()}
              className={btnSecondaryCls}
            >
              Switch Gmail
            </button>
          </div>
        ) : null}

        {lockedSiteId && lockedSiteDenied ? (
          <div className="bg-amber-50 border border-amber-300 rounded-lg p-4 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-900">
            <div>
              <strong>Outlet Access Needed ({lockedSiteId}):</strong> You are currently signed in with{' '}
              <strong>{firebaseUser.email}</strong>, which is not authorized on this outlet link. Switch to your authorized Gmail (e.g. <strong>storekarsn@gmail.com</strong>), or sign out to log in with Staff Username &amp; Password.
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void onGoogleSignOut()}
                className={btnPrimaryCls}
              >
                Use Username &amp; Password
              </button>
              {onClearLockedSite ? (
                <button type="button" onClick={onClearLockedSite} className={btnSecondaryCls}>
                  Show My Outlets
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        {/* Partner Summary Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <div className="text-xs font-medium text-slate-500 uppercase tracking-wider">
              Active Client Outlets
            </div>
            <div className="mt-1 text-2xl font-semibold text-slate-900 num">{workspaces.length}</div>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <div className="text-xs font-medium text-slate-500 uppercase tracking-wider">
              Restaurant / Outlet Stores
            </div>
            <div className="mt-1 text-2xl font-semibold text-slate-900 num">{restaurantCount}</div>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <div className="text-xs font-medium text-slate-500 uppercase tracking-wider">
              Central Store Hubs
            </div>
            <div className="mt-1 text-2xl font-semibold text-slate-900 num">{centralCount}</div>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left: Outlets List */}
          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-900 uppercase tracking-wider">
                Client Sites &amp; Outlets ({filteredWorkspaces.length})
              </h2>
              <div className="relative w-full sm:w-56">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  className={`${inputCls} pl-8 py-1.5 text-xs`}
                  placeholder="Search outlet or gmail..."
                  value={siteSearch}
                  onChange={(e) => setSiteSearch(e.target.value)}
                />
              </div>
            </div>

            {wsLoading ? (
              <p className="py-10 text-center text-sm text-slate-500">Loading client outlets...</p>
            ) : filteredWorkspaces.length > 0 ? (
              <div className="space-y-3">
                {filteredWorkspaces.map((ws) => {
                  const canManage =
                    isPlatformPartner ||
                    normKey(ws.ownerEmail) === normKey(firebaseUser.email || '');
                  const isRenaming = renamingId === ws.id;
                  const isEditingEmail = emailModalWsId === ws.id;
                  return (
                    <div
                      key={ws.id}
                      className="p-4 rounded-md border border-slate-200 hover:border-teal-600/60 transition-colors space-y-3"
                    >
                      <div className="space-y-3">
                        <div className="flex items-start gap-3 min-w-0">
                          <Building2 className="w-5 h-5 text-teal-700 shrink-0 mt-0.5" />
                          {isRenaming ? (
                            <div className="flex items-center gap-2 flex-1">
                              <input
                                type="text"
                                className={inputCls}
                                value={renameVal}
                                onChange={(e) => setRenameVal(e.target.value)}
                                maxLength={160}
                                autoFocus
                              />
                              <button
                                type="button"
                                disabled={renamingBusy}
                                onClick={async () => {
                                  if (!renameVal.trim()) return;
                                  setRenamingBusy(true);
                                  try {
                                    await onRenameWorkspace(ws.id, renameVal.trim());
                                    setRenamingId(null);
                                  } finally {
                                    setRenamingBusy(false);
                                  }
                                }}
                                className="p-2 rounded bg-teal-700 text-white hover:bg-teal-800 cursor-pointer"
                                title="Save Outlet Name"
                              >
                                <Check className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setRenamingId(null)}
                                className="p-2 rounded border border-slate-200 text-slate-600 hover:bg-slate-100 cursor-pointer"
                                title="Cancel"
                              >
                                <X className="w-4 h-4" />
                              </button>
                            </div>
                          ) : (
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <span className="text-sm font-semibold text-slate-900 break-words">
                                  {ws.restaurantName}
                                </span>
                                {canManage ? (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setRenamingId(ws.id);
                                      setRenameVal(ws.restaurantName);
                                    }}
                                    className="text-slate-400 hover:text-teal-700 shrink-0 cursor-pointer"
                                    title="Rename Outlet"
                                  >
                                    <Edit3 className="w-3.5 h-3.5" />
                                  </button>
                                ) : null}
                              </div>
                              <div className="text-xs text-slate-500 mt-0.5">
                                {ws.mode === 'CENTRAL_STORE'
                                  ? 'Central Store Hub'
                                  : 'Restaurant / Outlet Store'}{' '}
                                · Client Access: {(ws.allowedEmails || []).length} Gmail(s)
                              </div>
                            </div>
                          )}
                        </div>

                        {!isRenaming ? (
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => onSelectWorkspace(ws.id)}
                              className={btnPrimaryCls}
                            >
                              <LogIn className="w-3.5 h-3.5" />
                              Open Login →
                            </button>
                            <button
                              type="button"
                              onClick={() => void copyOutletLink(ws.id)}
                              className={btnSecondaryCls}
                              title={`Copy staff share URL: ${getStaffShareUrl(ws.id)}`}
                            >
                              {copiedWsId === ws.id ? (
                                <Check className="w-3.5 h-3.5 text-emerald-700" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                              {copiedWsId === ws.id ? 'Copied!' : 'Copy Staff Link'}
                            </button>
                            <a
                              href={`${window.location.origin}/?site=${ws.id}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className={btnSecondaryCls}
                              title="Open standalone Outlet Login in a new Chrome tab to bookmark"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                              Open Tab
                            </a>
                            {canManage ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setEmailModalWsId(isEditingEmail ? null : ws.id);
                                  setExtraEmailInput('');
                                }}
                                className={btnSecondaryCls}
                                title="Authorize Client Gmail"
                              >
                                <MailPlus className="w-3.5 h-3.5" />
                                Access
                              </button>
                            ) : null}
                          </div>
                        ) : null}
                      </div>

                      <div>
                        <input
                          type="text"
                          readOnly
                          value={getStaffShareUrl(ws.id)}
                          onClick={(e) => e.currentTarget.select()}
                          aria-label={`Staff share link for ${ws.restaurantName}`}
                          className="w-full text-[11px] font-mono bg-slate-50 border border-slate-200 rounded px-2.5 py-1.5 text-slate-700 focus:outline-none focus:border-teal-600"
                        />
                        <p className="mt-1 text-[11px] text-slate-500">
                          {window.location.hostname.startsWith('ais-dev-') ||
                          window.location.hostname.startsWith('ais-pre-') ? (
                            <>
                              Note: <code>ais-dev</code> / <code>ais-pre</code> preview links pause when Google AI Studio closes. Click <strong>Publish</strong> to deploy, then open the deployed Cloud Run URL and copy this link from there for 24/7 standalone access.
                            </>
                          ) : (
                            <>
                              Direct 24/7 Staff Link — share with your team to log in with Username &amp; Password without Google AI Studio or Gmail.
                            </>
                          )}
                        </p>
                      </div>

                      {/* Quick Client Email Authorization Drawer */}
                      {isEditingEmail && canManage ? (
                        <div className="pt-3 border-t border-slate-100 space-y-2.5 bg-slate-50/70 -mx-4 -mb-4 p-4 rounded-b-md">
                          <div className="text-xs font-medium text-slate-700">
                            Authorized Google / Gmail Accounts for <strong>{ws.restaurantName}</strong>
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {(ws.allowedEmails || []).map((em) => (
                              <span
                                key={em}
                                className="inline-flex items-center gap-1.5 text-[11px] bg-white border border-slate-200 rounded px-2 py-1 text-slate-700"
                              >
                                {em}
                                {normKey(em) !== normKey(ws.ownerEmail) ? (
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      const next = (ws.allowedEmails || []).filter(
                                        (x) => normKey(x) !== normKey(em)
                                      );
                                      await onUpdateWorkspaceEmails(ws.id, next);
                                    }}
                                    className="text-slate-400 hover:text-red-600 cursor-pointer"
                                    title="Remove access"
                                  >
                                    <X className="w-3 h-3" />
                                  </button>
                                ) : null}
                              </span>
                            ))}
                          </div>
                          <form
                            className="flex gap-2"
                            onSubmit={async (e) => {
                              e.preventDefault();
                              const clean = extraEmailInput.trim().toLowerCase();
                              if (!clean || !clean.includes('@')) return;
                              setSavingEmail(true);
                              try {
                                const next = Array.from(
                                  new Set([...(ws.allowedEmails || []), clean])
                                ).slice(0, 25);
                                await onUpdateWorkspaceEmails(ws.id, next);
                                setExtraEmailInput('');
                              } finally {
                                setSavingEmail(false);
                              }
                            }}
                          >
                            <input
                              type="email"
                              className={`${inputCls} py-1.5 text-xs`}
                              placeholder="client.outlet@gmail.com"
                              value={extraEmailInput}
                              onChange={(e) => setExtraEmailInput(e.target.value)}
                            />
                            <button
                              type="submit"
                              disabled={savingEmail}
                              className={`${btnSecondaryCls} shrink-0 text-xs`}
                            >
                              {savingEmail ? 'Adding...' : '+ Authorize Gmail'}
                            </button>
                          </form>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="p-4 rounded-md bg-slate-50 border border-slate-200 text-sm text-slate-600 space-y-3">
                <div className="flex items-start gap-2 font-medium text-slate-800">
                  <Globe className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
                  <span>
                    No outlets assigned to <strong>{firebaseUser.email}</strong> yet. If your outlets
                    (like <strong>KARRSN FOOD BEVERAGE</strong>) are under another Gmail (such as{' '}
                    <code>storekarsn@gmail.com</code>), switch Gmail below and authorize this email
                    using <strong>Access</strong>, or create a new outlet on the right.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void onGoogleSignIn()}
                  className={btnSecondaryCls}
                >
                  <LogIn className="w-3.5 h-3.5" />
                  Switch Google Gmail Account
                </button>
              </div>
            )}
          </div>

          {/* Right: Onboard New Client / Outlet */}
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-5">
            <form
              className="space-y-3.5"
              onSubmit={async (e) => {
                e.preventDefault();
                if (!newName.trim()) return;
                setCreating(true);
                try {
                  const emails = newClientEmails
                    .split(/[,\s]+/)
                    .map((x) => x.trim().toLowerCase())
                    .filter((x) => x.includes('@'));
                  await onCreateWorkspace(
                    newName.trim(),
                    newMode,
                    newAdminUser.trim() || 'ADMIN',
                    newAdminPass.trim() || 'admin123',
                    emails
                  );
                  setNewName('');
                  setNewClientEmails('');
                } finally {
                  setCreating(false);
                }
              }}
            >
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-700 uppercase tracking-wider pb-2 border-b border-slate-100">
                <ShieldCheck className="w-4 h-4 text-teal-700" />
                Onboard New Client Outlet
              </div>
              <div>
                <label className={labelCls}>Client / Outlet Name *</label>
                <input
                  type="text"
                  className={inputCls}
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g. KARRSN FOOD BEVERAGE"
                  maxLength={160}
                />
              </div>
              <div>
                <label className={labelCls}>Outlet Software Mode</label>
                <select
                  className={inputCls}
                  value={newMode}
                  onChange={(e) => setNewMode(e.target.value as WorkspaceMode)}
                >
                  <option value="RESTAURANT">Restaurant / Outlet Store</option>
                  <option value="CENTRAL_STORE">Central Store &amp; Dispatch</option>
                </select>
              </div>
              <div>
                <label className={labelCls}>Client Authorized Gmail(s) (Optional)</label>
                <input
                  type="text"
                  className={inputCls}
                  value={newClientEmails}
                  onChange={(e) => setNewClientEmails(e.target.value)}
                  placeholder="outlet.owner@gmail.com, manager@gmail.com"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Admin Username</label>
                  <input
                    type="text"
                    className={inputCls}
                    value={newAdminUser}
                    onChange={(e) => setNewAdminUser(e.target.value)}
                    placeholder="ADMIN"
                    maxLength={80}
                  />
                </div>
                <div>
                  <label className={labelCls}>Admin Password</label>
                  <input
                    type="password"
                    className={inputCls}
                    value={newAdminPass}
                    onChange={(e) => setNewAdminPass(e.target.value)}
                    placeholder="Min 4 chars"
                    maxLength={80}
                  />
                </div>
              </div>
              <button type="submit" disabled={creating} className={`${btnPrimaryCls} w-full py-2.5`}>
                <Plus className="w-4 h-4" />
                {creating ? 'Provisioning Outlet...' : 'Create Outlet & Open Login'}
              </button>
              <p className="text-[11px] text-slate-500">
                Once created, open the outlet to add unlimited staff logins (Cashier, Store, Chef,
                Accounts) or import their `.db` database.
              </p>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
}
