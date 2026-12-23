import React, { useState } from 'react';
import {
  BarChart3,
  BookOpen,
  Boxes,
  Building2,
  Calculator,
  CalendarCheck2,
  ChefHat,
  ClipboardList,
  Clock,
  CreditCard,
  Database,
  FileSpreadsheet,
  FolderTree,
  Layers,
  LayoutDashboard,
  LogOut,
  Menu,
  PackageMinus,
  PackagePlus,
  Receipt,
  RefreshCw,
  Scale,
  Search,
  ShoppingCart,
  Sparkles,
  Trash2,
  Truck,
  Users,
  UtensilsCrossed,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import tirumalaBg from '../assets/images/tirumala_temple_hills_theme_1796967682774.jpg';
import {
  getStaffDisplayName,
  resolveStaffDepartments,
  type StaffSession,
  type TabKey,
  type WorkspaceDoc,
  type WorkspaceTheme,
} from '../types/inventory';
import { useOnlineStatus } from '../hooks/usePWAInstall';
import { PWAInstallButton } from './PWAInstallButton';

interface NavGroup {
  title: string;
  items: { key: TabKey; label: string; icon: React.ComponentType<{ className?: string }> }[];
}

const NAV_GROUPS: NavGroup[] = [
  {
    title: 'Overview',
    items: [
      { key: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
      { key: 'current_stock', label: 'Current Stock', icon: Boxes },
    ],
  },
  {
    title: 'Masters Creation',
    items: [
      { key: 'masters_items', label: 'Item Master', icon: BookOpen },
      { key: 'masters_vendors', label: 'Vendor Master', icon: Users },
      { key: 'masters_categories', label: 'Item Categories', icon: FolderTree },
      { key: 'masters_departments', label: 'Departments / Stores', icon: Building2 },
      { key: 'masters_contracts', label: 'Vendor Contracts', icon: FileSpreadsheet },
      { key: 'masters_recipes', label: 'Recipe Master', icon: ChefHat },
    ],
  },
  {
    title: 'Operations',
    items: [
      { key: 'pos_billing', label: 'POS Customer Billing', icon: Calculator },
      { key: 'purchase_orders', label: 'Purchase Order', icon: ShoppingCart },
      { key: 'purchase_entry', label: 'Purchase Entry (GRN)', icon: PackagePlus },
      { key: 'stock_requisition', label: 'Stock Requisition', icon: ClipboardList },
      { key: 'stock_out', label: 'Stock Out / Dispatch', icon: Truck },
      { key: 'party_costing', label: 'Party & Event Costing', icon: UtensilsCrossed },
      { key: 'dept_costing', label: 'Dept Costing & Sales', icon: Layers },
      { key: 'opening_stock', label: 'Opening Stock', icon: PackageMinus },
      { key: 'wastage', label: 'Wastage', icon: Trash2 },
    ],
  },
  {
    title: 'Accounts & Cloud',
    items: [
      { key: 'vendor_payments', label: 'Vendor Payments', icon: CreditCard },
      { key: 'employees_attendance', label: 'Staff Attendance & Payroll', icon: CalendarCheck2 },
      { key: 'expenses', label: 'Expenses', icon: Receipt },
      { key: 'financials', label: 'P&L & Balance Sheet', icon: Scale },
      { key: 'reports', label: 'Reports', icon: BarChart3 },
      { key: 'data_sync', label: 'SQLite & Excel Sync', icon: Database },
      { key: 'users', label: 'Users & Access', icon: Users },
    ],
  },
];

export function SidebarLayout({
  workspace,
  activeTab,
  allowedTabs,
  staffSession,
  userEmail,
  refreshing,
  soundMuted = false,
  nonMovingCount = 0,
  onOpenNonMovingAlert,
  onOpenItemSearch,
  onToggleSoundMute,
  onToggleTheme,
  canSwitchWorkspace = true,
  canSwitchStaff = true,
  onSelectTab,
  onRefresh,
  onSwitchWorkspace,
  onOpenStaffSwitch,
  onSignOut,
  children,
}: {
  workspace: WorkspaceDoc;
  activeTab: TabKey;
  allowedTabs: Set<TabKey>;
  staffSession: StaffSession;
  userEmail: string;
  refreshing: boolean;
  soundMuted?: boolean;
  nonMovingCount?: number;
  onOpenNonMovingAlert?: () => void;
  onOpenItemSearch?: () => void;
  onToggleSoundMute?: () => void;
  onToggleTheme?: (nextTheme: WorkspaceTheme) => void;
  canSwitchWorkspace?: boolean;
  canSwitchStaff?: boolean;
  onSelectTab: (tab: TabKey) => void;
  onRefresh: () => void;
  onSwitchWorkspace: () => void;
  onOpenStaffSwitch: () => void;
  onSignOut: () => void;
  children: React.ReactNode;
}) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const isOnline = useOnlineStatus();
  const isTirumalaTheme = workspace.backgroundTheme === 'TIRUMALA';
  const canHearAlerts =
    staffSession.role === 'ADMIN' ||
    staffSession.role === 'STORE' ||
    staffSession.role === 'MANAGER' ||
    staffSession.role === 'SOUS_CHEF' ||
    staffSession.role === 'KITCHEN_HEAD' ||
    staffSession.role === 'BAR_MANAGER' ||
    staffSession.role === 'SERVICE_MANAGER';

  const activeLabel =
    NAV_GROUPS.flatMap((g) => g.items).find((i) => i.key === activeTab)?.label || 'Dashboard';

  const sidebarContent = (
    <div
      className={`flex flex-col h-full w-64 border-r ${
        isTirumalaTheme
          ? 'bg-[#fffdf7]/95 border-amber-300/75'
          : 'bg-white border-slate-200'
      }`}
    >
      <div
        className={`px-4 py-3.5 border-b ${
          isTirumalaTheme
            ? 'border-amber-300/60 bg-gradient-to-r from-amber-50/80 via-white/70 to-teal-50/50'
            : 'border-slate-200'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[11px] font-bold uppercase tracking-wider text-teal-700 truncate">
              Neela&apos;s INVENTORY
            </div>
            <div className="text-sm font-display font-bold text-slate-900 truncate mt-0.5">
              {workspace.restaurantName}
            </div>
            <div className="text-xs text-slate-500 truncate">
              {workspace.mode === 'CENTRAL_STORE' ? 'Central Store' : 'Restaurant / Outlet'} ·{' '}
              <span className={isOnline ? 'text-emerald-700 font-medium' : 'text-amber-700 font-semibold'}>
                {isOnline ? 'Online' : 'Offline Mode'}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setMobileOpen(false)}
            className="lg:hidden text-slate-500 hover:text-slate-800"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-5">
        {NAV_GROUPS.map((group) => {
          const visibleItems = group.items.filter((it) => allowedTabs.has(it.key));
          if (!visibleItems.length) return null;
          return (
            <div key={group.title}>
              <div className="px-2.5 mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                {group.title}
              </div>
              <div className="space-y-0.5">
                {visibleItems.map((it) => {
                  const Icon = it.icon;
                  const active = it.key === activeTab;
                  const label =
                    it.key === 'stock_out' && workspace.mode === 'CENTRAL_STORE'
                      ? 'Central Dispatch'
                      : it.key === 'masters_departments' && workspace.mode === 'CENTRAL_STORE'
                      ? 'Internal Stores'
                      : it.label;
                  return (
                    <button
                      key={it.key}
                      type="button"
                      onClick={() => {
                        onSelectTab(it.key);
                        setMobileOpen(false);
                      }}
                      className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-md text-sm font-medium transition-colors cursor-pointer ${
                        active
                          ? 'bg-teal-50 text-teal-800 font-semibold'
                          : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                      }`}
                    >
                      <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-teal-700' : 'text-slate-400'}`} />
                      <span className="truncate">{label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </nav>

      <div className="p-3 border-t border-slate-200 bg-slate-50/70 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-xs font-semibold text-slate-800 truncate">
              {getStaffDisplayName(staffSession)} · {staffSession.role}
            </div>
            {(() => {
              const depts = resolveStaffDepartments(staffSession);
              return depts.length > 0 ? (
                <div className="text-[11px] font-medium text-teal-700 truncate" title={depts.join(', ')}>
                  {depts.join(', ')}
                </div>
              ) : null;
            })()}
            <div className="text-[11px] text-slate-500 truncate">{userEmail}</div>
          </div>
          {canSwitchStaff ? (
            <button
              type="button"
              onClick={onOpenStaffSwitch}
              className="text-xs font-medium text-teal-700 hover:text-teal-800 shrink-0 cursor-pointer"
            >
              Switch
            </button>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          {canSwitchWorkspace ? (
            <button
              type="button"
              onClick={onSwitchWorkspace}
              className="flex-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded hover:bg-slate-100 cursor-pointer"
            >
              All Sites
            </button>
          ) : null}
          <button
            type="button"
            onClick={onSignOut}
            title="Lock & return to Software Login"
            className={`${canSwitchWorkspace ? '' : 'flex-1 justify-center '}px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded hover:bg-slate-100 inline-flex items-center gap-1 cursor-pointer`}
          >
            <LogOut className="w-3.5 h-3.5" />
            Logout
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div
      className={`min-h-screen relative flex ${
        isTirumalaTheme ? 'tirumala-theme-active bg-transparent' : 'bg-slate-50'
      }`}
    >
      {/* Optional Per-Outlet Lord Sri Venkateswara Swamy Tirumala Hills & Temple Backdrop */}
      {isTirumalaTheme ? (
        <div className="fixed inset-0 pointer-events-none z-0 overflow-hidden no-print tirumala-bg-layer transform-gpu">
          <img
            src={tirumalaBg}
            alt=""
            decoding="async"
            className="w-full h-full object-cover object-[center_45%] opacity-100"
          />
          <div className="absolute inset-0 bg-gradient-to-b from-amber-950/12 via-transparent to-amber-950/20" />
        </div>
      ) : null}

      {/* Desktop sidebar */}
      <aside className="hidden lg:block shrink-0 relative z-10 no-print">{sidebarContent}</aside>

      {/* Mobile drawer */}
      {mobileOpen ? (
        <div className="fixed inset-0 z-40 lg:hidden flex no-print">
          <div className="fixed inset-0 bg-slate-900/40" onClick={() => setMobileOpen(false)} />
          <div className="relative z-10">{sidebarContent}</div>
        </div>
      ) : null}

      {/* Main area */}
      <div className="flex-1 min-w-0 flex flex-col relative z-10">
        <header
          className={`h-14 border-b px-4 lg:px-6 flex items-center justify-between gap-3 sticky top-0 z-20 no-print ${
            isTirumalaTheme
              ? 'bg-[#fffdf7]/95 border-amber-300/75'
              : 'bg-white border-slate-200'
          }`}
        >
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="lg:hidden p-1.5 rounded-md text-slate-600 hover:bg-slate-100"
              aria-label="Open navigation"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="text-sm text-slate-500 truncate">
              <span className="font-medium text-slate-800">{workspace.restaurantName}</span>
              <span className="mx-2 text-slate-300">/</span>
              <span className="text-slate-600">{activeLabel}</span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {onOpenItemSearch ? (
              <button
                type="button"
                onClick={onOpenItemSearch}
                title="Instant Item Search: view Opening, Purchase, Vendor & Stock Variation (Ctrl+K)"
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-md border border-teal-300 bg-teal-50/90 text-teal-900 hover:bg-teal-100 cursor-pointer"
              >
                <Search className="w-3.5 h-3.5 text-teal-700" />
                <span className="hidden sm:inline">Search Item</span>
                <span className="hidden lg:inline text-[10px] font-medium text-teal-700/80 border border-teal-200 bg-white/80 rounded px-1 py-0.5 leading-none">
                  Ctrl+K
                </span>
              </button>
            ) : null}
            {canHearAlerts && nonMovingCount > 0 && onOpenNonMovingAlert ? (
              <button
                type="button"
                onClick={onOpenNonMovingAlert}
                title="View Daily Non-Moving Stock Alert & send WhatsApp to Executive Chef / Store Manager"
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-md border border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100 cursor-pointer"
              >
                <Clock className="w-3.5 h-3.5 text-amber-700" />
                <span className="hidden sm:inline">Non-Moving ({nonMovingCount})</span>
                <span className="sm:hidden num">{nonMovingCount}</span>
              </button>
            ) : null}
            {staffSession.role === 'ADMIN' && onToggleTheme ? (
              <button
                type="button"
                onClick={() => onToggleTheme(isTirumalaTheme ? 'STANDARD' : 'TIRUMALA')}
                title="Toggle optional Tirumala Hills & Temple theme for this outlet"
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border cursor-pointer ${
                  isTirumalaTheme
                    ? 'text-amber-950 bg-amber-100/90 border-amber-400 hover:bg-amber-200/90'
                    : 'text-slate-600 bg-white border-slate-300 hover:bg-slate-50'
                }`}
              >
                <Sparkles className={`w-3.5 h-3.5 ${isTirumalaTheme ? 'text-amber-700' : 'text-slate-400'}`} />
                <span className="hidden xl:inline">
                  {isTirumalaTheme ? 'Tirumala Theme: ON' : 'Tirumala Theme: OFF'}
                </span>
              </button>
            ) : null}
            {canHearAlerts && onToggleSoundMute ? (
              <button
                type="button"
                onClick={onToggleSoundMute}
                title={
                  soundMuted
                    ? 'Requisition Bell Muted — click to enable & test chime'
                    : 'Requisition Bell Sound Active — click to mute'
                }
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border cursor-pointer ${
                  soundMuted
                    ? 'text-slate-500 bg-white border-slate-300 hover:bg-slate-50'
                    : 'text-amber-900 bg-amber-50 border-amber-300 hover:bg-amber-100'
                }`}
              >
                {soundMuted ? (
                  <VolumeX className="w-3.5 h-3.5 text-slate-500" />
                ) : (
                  <Volume2 className="w-3.5 h-3.5 text-amber-700" />
                )}
                <span className="hidden md:inline">{soundMuted ? 'Muted' : 'Alerts On'}</span>
              </button>
            ) : null}
            <PWAInstallButton compact />
            {allowedTabs.has('data_sync') ? (
              <button
                type="button"
                onClick={() => onSelectTab('data_sync')}
                className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
              >
                <Database className="w-3.5 h-3.5 text-teal-700" />
                Import / Backup .db
              </button>
            ) : null}
            <button
              type="button"
              onClick={onRefresh}
              disabled={refreshing}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              Sync
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 lg:p-6 max-w-[1440px] w-full mx-auto">{children}</main>
      </div>
    </div>
  );
}
