import React, { useEffect, useMemo, useState } from 'react';
import {
  CalendarCheck2,
  CheckCircle2,
  Download,
  Pencil,
  Plus,
  Printer,
  Search,
  Trash2,
  UserCheck,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import type {
  AttendanceLogDoc,
  AttendanceStatus,
  EmployeeDoc,
  EmployeePayType,
  SalaryPaymentDoc,
  WorkspaceData,
} from '../types/inventory';
import {
  batchWriteSubdocs,
  clampStr,
  removeSubdoc,
  saveSubdoc,
} from '../services/firestoreService';
import {
  formatINR,
  generateId,
  nextLegacyId,
  normKey,
  nowTimeHm,
  sanitizeDocId,
  todayStr,
} from '../utils/fifo';
import { exportRowsToExcel } from '../utils/sqliteBridge';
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

type SubTab = 'DAILY_ATTENDANCE' | 'SALARY_PAYOUTS' | 'EMPLOYEES';

interface DraftAttendanceRow {
  status: AttendanceStatus;
  overtimeHours: string;
  deductionAmount: string;
  notes: string;
}

const STATUS_OPTIONS: { value: AttendanceStatus; label: string; short: string; cls: string }[] = [
  { value: 'PRESENT', label: 'Present (Full Day)', short: 'P', cls: 'bg-emerald-600 text-white border-emerald-600' },
  { value: 'HALF_DAY', label: 'Half Day (0.5)', short: 'HD', cls: 'bg-amber-500 text-white border-amber-500' },
  { value: 'WEEKLY_OFF', label: 'Weekly Off (Paid)', short: 'WO', cls: 'bg-teal-600 text-white border-teal-600' },
  { value: 'PAID_LEAVE', label: 'Paid Leave', short: 'PL', cls: 'bg-sky-600 text-white border-sky-600' },
  { value: 'ABSENT', label: 'Absent (Unpaid)', short: 'A', cls: 'bg-rose-600 text-white border-rose-600' },
];

export function daysInMonthOf(dt: string): number {
  const m = /^(\d{4})-(\d{2})/.exec((dt || '').trim());
  if (!m) return 30;
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (!year || month < 1 || month > 12) return 30;
  return new Date(year, month, 0).getDate();
}

export function getEmployeeDailyBase(emp: Pick<EmployeeDoc, 'payType' | 'monthlySalary' | 'dailyWage'>, dt: string): number {
  if (emp.payType === 'MONTHLY') {
    const dim = daysInMonthOf(dt);
    return Number((Number(emp.monthlySalary || 0) / Math.max(1, dim)).toFixed(4));
  }
  return Number(emp.dailyWage || 0);
}

export function computeDailyEarned(
  emp: Pick<EmployeeDoc, 'payType' | 'monthlySalary' | 'dailyWage' | 'shiftHours'>,
  dt: string,
  status: AttendanceStatus,
  overtimeHours: number,
  deductionAmount: number
): number {
  const dailyBase = getEmployeeDailyBase(emp, dt);
  const factor =
    status === 'PRESENT' || status === 'WEEKLY_OFF' || status === 'PAID_LEAVE'
      ? 1
      : status === 'HALF_DAY'
      ? 0.5
      : 0;
  const hourlyRate = dailyBase / Math.max(1, Number(emp.shiftHours || 10));
  const otPay = Math.max(0, overtimeHours) * hourlyRate;
  const gross = dailyBase * factor + otPay - Math.max(0, deductionAmount);
  return Math.max(0, Number(gross.toFixed(2)));
}

export function AttendancePayrollView({
  wsId,
  data,
  notify,
  onReload,
  requireAdminApproval,
}: {
  wsId: string;
  data: WorkspaceData;
  notify: (kind: 'success' | 'error' | 'info', text: string) => void;
  onReload: () => Promise<void>;
  requireAdminApproval: (action: string, detail?: string) => Promise<boolean>;
}) {
  const today = todayStr();
  const [subTab, setSubTab] = useState<SubTab>('DAILY_ATTENDANCE');

  // Shared filters
  const [attDt, setAttDt] = useState(today);
  const [deptFilter, setDeptFilter] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [fromDt, setFromDt] = useState(`${today.slice(0, 7)}-01`);
  const [toDt, setToDt] = useState(today);

  // Employee Master form
  const [editingEmpId, setEditingEmpId] = useState<string | null>(null);
  const [eName, setEName] = useState('');
  const [ePhone, setEPhone] = useState('');
  const [eEmail, setEEmail] = useState('');
  const [eDept, setEDept] = useState(() => data.departments[0]?.name || 'MAIN KITCHEN');
  const [eDesig, setEDesig] = useState('');
  const [ePayType, setEPayType] = useState<EmployeePayType>('MONTHLY');
  const [eMonthlySalary, setEMonthlySalary] = useState('');
  const [eDailyWage, setEDailyWage] = useState('');
  const [eShiftHours, setEShiftHours] = useState('10');
  const [eJoinedDate, setEJoinedDate] = useState(today);
  const [eActive, setEActive] = useState(true);

  // Daily Attendance drafts per employeeId
  const [drafts, setDrafts] = useState<Record<string, DraftAttendanceRow>>({});
  const [savingSheet, setSavingSheet] = useState(false);

  // Salary Payout form
  const [spDt, setSpDt] = useState(today);
  const [spTime, setSpTime] = useState(() => nowTimeHm());
  const [spEmpId, setSpEmpId] = useState('');
  const [spPayMode, setSpPayMode] = useState('CASH');
  const [spAmount, setSpAmount] = useState('');
  const [spRef, setSpRef] = useState('');
  const [spNote, setSpNote] = useState('');

  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    title: string;
    message: string;
    confirmLabel?: string;
    onConfirm: () => void;
  }>({ open: false, title: '', message: '', onConfirm: () => {} });

  const deptOptions = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    const add = (val?: string) => {
      const clean = (val || '').trim();
      if (!clean) return;
      const k = normKey(clean);
      if (!seen.has(k)) {
        seen.add(k);
        out.push(clean);
      }
    };
    data.departments.forEach((d) => add(d.name));
    data.employees.forEach((e) => add(e.department));
    add('STORE');
    add('HOUSEKEEPING');
    add('ADMIN / OFFICE');
    return out.sort((a, b) => a.localeCompare(b));
  }, [data.departments, data.employees]);

  const sortedEmployees = useMemo(
    () =>
      [...data.employees].sort((a, b) =>
        a.active !== b.active
          ? a.active
            ? -1
            : 1
          : a.department.localeCompare(b.department) || a.name.localeCompare(b.name)
      ),
    [data.employees]
  );

  const employeeById = useMemo(() => {
    const m = new Map<string, EmployeeDoc>();
    data.employees.forEach((e) => m.set(e.id, e));
    return m;
  }, [data.employees]);

  // Existing attendance logs on attDt indexed by employeeId
  const logsOnAttDt = useMemo(() => {
    const m = new Map<string, AttendanceLogDoc>();
    for (const log of data.attendanceLogs) {
      if (log.dt === attDt) m.set(log.employeeId, log);
    }
    return m;
  }, [data.attendanceLogs, attDt]);

  // Sync drafts whenever attDt or existing logs change
  useEffect(() => {
    const next: Record<string, DraftAttendanceRow> = {};
    for (const emp of sortedEmployees) {
      const existing = logsOnAttDt.get(emp.id);
      if (existing) {
        next[emp.id] = {
          status: existing.status,
          overtimeHours: existing.overtimeHours ? String(existing.overtimeHours) : '',
          deductionAmount: existing.deductionAmount ? String(existing.deductionAmount) : '',
          notes: existing.notes || '',
        };
      } else {
        next[emp.id] = {
          status: 'PRESENT',
          overtimeHours: '',
          deductionAmount: '',
          notes: '',
        };
      }
    }
    setDrafts(next);
  }, [attDt, logsOnAttDt, sortedEmployees]);

  // Employees shown on the Daily Attendance sheet (active employees + inactive who already have a log on attDt)
  const sheetEmployees = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return sortedEmployees.filter((emp) => {
      if (!emp.active && !logsOnAttDt.has(emp.id)) return false;
      if (deptFilter !== 'ALL' && normKey(emp.department) !== normKey(deptFilter)) return false;
      if (q) {
        const hay = `${emp.name} ${emp.department} ${emp.designation || ''} ${emp.phone || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [sortedEmployees, logsOnAttDt, deptFilter, searchQuery]);

  // Cumulative Earned / Paid balances per employee (for Payables / Salary Payout)
  const employeeBalances = useMemo(() => {
    const earnedMap = new Map<string, number>();
    const paidMap = new Map<string, number>();
    for (const log of data.attendanceLogs) {
      earnedMap.set(log.employeeId, (earnedMap.get(log.employeeId) || 0) + Number(log.dailyEarned || 0));
    }
    for (const sp of data.salaryPayments) {
      paidMap.set(sp.employeeId, (paidMap.get(sp.employeeId) || 0) + Number(sp.amount || 0));
    }
    return { earnedMap, paidMap };
  }, [data.attendanceLogs, data.salaryPayments]);

  // Period summary per employee (fromDt .. toDt)
  const periodPayrollRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const map = new Map<
      string,
      {
        empId: string;
        name: string;
        department: string;
        designation: string;
        payType: EmployeePayType;
        baseRateLabel: string;
        presentDays: number;
        halfDays: number;
        paidOffDays: number;
        absentDays: number;
        otHours: number;
        deductions: number;
        periodEarned: number;
        periodPaid: number;
        totalEarnedAll: number;
        totalPaidAll: number;
        balanceDue: number;
      }
    >();

    for (const emp of sortedEmployees) {
      if (deptFilter !== 'ALL' && normKey(emp.department) !== normKey(deptFilter)) continue;
      if (q && !`${emp.name} ${emp.department} ${emp.designation || ''}`.toLowerCase().includes(q)) continue;
      const totEarned = employeeBalances.earnedMap.get(emp.id) || 0;
      const totPaid = employeeBalances.paidMap.get(emp.id) || 0;
      map.set(emp.id, {
        empId: emp.id,
        name: emp.name,
        department: emp.department,
        designation: emp.designation || '',
        payType: emp.payType,
        baseRateLabel:
          emp.payType === 'MONTHLY'
            ? `${formatINR(emp.monthlySalary)}/mo`
            : `${formatINR(emp.dailyWage)}/day`,
        presentDays: 0,
        halfDays: 0,
        paidOffDays: 0,
        absentDays: 0,
        otHours: 0,
        deductions: 0,
        periodEarned: 0,
        periodPaid: 0,
        totalEarnedAll: totEarned,
        totalPaidAll: totPaid,
        balanceDue: Number((totEarned - totPaid).toFixed(2)),
      });
    }

    for (const log of data.attendanceLogs) {
      if (log.dt < fromDt || log.dt > toDt) continue;
      let row = map.get(log.employeeId);
      if (!row) {
        if (deptFilter !== 'ALL' && normKey(log.department) !== normKey(deptFilter)) continue;
        if (q && !`${log.employeeName} ${log.department}`.toLowerCase().includes(q)) continue;
        const totEarned = employeeBalances.earnedMap.get(log.employeeId) || 0;
        const totPaid = employeeBalances.paidMap.get(log.employeeId) || 0;
        row = {
          empId: log.employeeId,
          name: log.employeeName,
          department: log.department,
          designation: '',
          payType: 'DAILY',
          baseRateLabel: '-',
          presentDays: 0,
          halfDays: 0,
          paidOffDays: 0,
          absentDays: 0,
          otHours: 0,
          deductions: 0,
          periodEarned: 0,
          periodPaid: 0,
          totalEarnedAll: totEarned,
          totalPaidAll: totPaid,
          balanceDue: Number((totEarned - totPaid).toFixed(2)),
        };
        map.set(log.employeeId, row);
      }
      if (log.status === 'PRESENT') row.presentDays += 1;
      else if (log.status === 'HALF_DAY') row.halfDays += 1;
      else if (log.status === 'WEEKLY_OFF' || log.status === 'PAID_LEAVE') row.paidOffDays += 1;
      else if (log.status === 'ABSENT') row.absentDays += 1;
      row.otHours += Number(log.overtimeHours || 0);
      row.deductions += Number(log.deductionAmount || 0);
      row.periodEarned += Number(log.dailyEarned || 0);
    }

    for (const sp of data.salaryPayments) {
      if (sp.dt < fromDt || sp.dt > toDt) continue;
      const row = map.get(sp.employeeId);
      if (row) row.periodPaid += Number(sp.amount || 0);
    }

    return Array.from(map.values()).sort(
      (a, b) => a.department.localeCompare(b.department) || a.name.localeCompare(b.name)
    );
  }, [sortedEmployees, data.attendanceLogs, data.salaryPayments, employeeBalances, fromDt, toDt, deptFilter, searchQuery]);

  // Daily sheet KPI preview totals
  const sheetPreviewStats = useMemo(() => {
    let present = 0;
    let half = 0;
    let off = 0;
    let absent = 0;
    let totalEarned = 0;
    let savedCount = 0;
    for (const emp of sheetEmployees) {
      if (logsOnAttDt.has(emp.id)) savedCount += 1;
      const d = drafts[emp.id] || {
        status: 'PRESENT' as AttendanceStatus,
        overtimeHours: '',
        deductionAmount: '',
        notes: '',
      };
      if (d.status === 'PRESENT') present += 1;
      else if (d.status === 'HALF_DAY') half += 1;
      else if (d.status === 'WEEKLY_OFF' || d.status === 'PAID_LEAVE') off += 1;
      else absent += 1;
      totalEarned += computeDailyEarned(
        emp,
        attDt,
        d.status,
        Number(d.overtimeHours || 0),
        Number(d.deductionAmount || 0)
      );
    }
    return { present, half, off, absent, totalEarned: Number(totalEarned.toFixed(2)), savedCount };
  }, [sheetEmployees, drafts, logsOnAttDt, attDt]);

  const totalAllEarned = useMemo(
    () => data.attendanceLogs.reduce((s, l) => s + Number(l.dailyEarned || 0), 0),
    [data.attendanceLogs]
  );
  const totalAllPaid = useMemo(
    () => data.salaryPayments.reduce((s, p) => s + Number(p.amount || 0), 0),
    [data.salaryPayments]
  );
  const totalPayableBalance = Number((totalAllEarned - totalAllPaid).toFixed(2));
  const todayPayrollTotal = useMemo(
    () =>
      data.attendanceLogs
        .filter((l) => l.dt === today)
        .reduce((s, l) => s + Number(l.dailyEarned || 0), 0),
    [data.attendanceLogs, today]
  );

  // ==================== HANDLERS ====================
  const resetEmpForm = () => {
    setEditingEmpId(null);
    setEName('');
    setEPhone('');
    setEEmail('');
    setEDept(data.departments[0]?.name || 'MAIN KITCHEN');
    setEDesig('');
    setEPayType('MONTHLY');
    setEMonthlySalary('');
    setEDailyWage('');
    setEShiftHours('10');
    setEJoinedDate(today);
    setEActive(true);
  };

  const startEditEmp = (emp: EmployeeDoc) => {
    setEditingEmpId(emp.id);
    setEName(emp.name);
    setEPhone(emp.phone || '');
    setEEmail(emp.email || '');
    setEDept(emp.department);
    setEDesig(emp.designation || '');
    setEPayType(emp.payType);
    setEMonthlySalary(emp.monthlySalary ? String(emp.monthlySalary) : '');
    setEDailyWage(emp.dailyWage ? String(emp.dailyWage) : '');
    setEShiftHours(String(emp.shiftHours || 10));
    setEJoinedDate(emp.joinedDate || today);
    setEActive(emp.active);
    setSubTab('EMPLOYEES');
  };

  const handleSaveEmployee = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = eName.trim().toUpperCase();
    const cleanDept = (eDept || '').trim().toUpperCase();
    const monthly = Math.max(0, Number(eMonthlySalary || 0));
    const daily = Math.max(0, Number(eDailyWage || 0));
    const shift = Math.min(24, Math.max(1, Number(eShiftHours || 10)));
    if (!cleanName || !cleanDept) {
      notify('error', 'Employee Name and Department are required.');
      return;
    }
    if (ePayType === 'MONTHLY' && monthly <= 0) {
      notify('error', 'Enter a positive Monthly Salary.');
      return;
    }
    if (ePayType === 'DAILY' && daily <= 0) {
      notify('error', 'Enter a positive Daily Wage.');
      return;
    }
    if (!editingEmpId) {
      const dup = data.employees.find(
        (x) => normKey(x.name) === normKey(cleanName) && normKey(x.department) === normKey(cleanDept)
      );
      if (dup) {
        notify('error', `Employee "${cleanName}" already exists in ${cleanDept}.`);
        return;
      }
    } else {
      const ok = await requireAdminApproval('Update Employee', cleanName);
      if (!ok) return;
    }

    const payload: Record<string, unknown> = {
      name: clampStr(cleanName, 160),
      phone: clampStr(ePhone, 40),
      email: clampStr(eEmail, 160),
      department: clampStr(cleanDept, 120),
      designation: clampStr(eDesig.toUpperCase(), 120),
      payType: ePayType,
      monthlySalary: ePayType === 'MONTHLY' ? monthly : 0,
      dailyWage: ePayType === 'DAILY' ? daily : 0,
      shiftHours: shift,
      joinedDate: clampStr(eJoinedDate, 25),
      active: eActive,
    };
    if (!editingEmpId) {
      payload.legacyId = nextLegacyId(data.employees);
    }
    const targetId = editingEmpId || generateId('emp');
    await saveSubdoc(wsId, 'employees', targetId, payload, Boolean(editingEmpId));
    notify('success', editingEmpId ? `Employee "${cleanName}" updated.` : `Employee "${cleanName}" added.`);
    resetEmpForm();
    await onReload();
  };

  const handleSaveAttendanceSheet = async () => {
    if (!attDt) {
      notify('error', 'Select attendance date.');
      return;
    }
    if (sheetEmployees.length === 0) {
      notify('error', 'No active employees in this filter.');
      return;
    }
    setSavingSheet(true);
    try {
      let nextLeg = nextLegacyId(data.attendanceLogs);
      const ops = sheetEmployees.map((emp) => {
        const d = drafts[emp.id] || {
          status: 'PRESENT' as AttendanceStatus,
          overtimeHours: '',
          deductionAmount: '',
          notes: '',
        };
        const ot = Math.max(0, Number(d.overtimeHours || 0));
        const ded = Math.max(0, Number(d.deductionAmount || 0));
        const earned = computeDailyEarned(emp, attDt, d.status, ot, ded);
        const existing = logsOnAttDt.get(emp.id);
        const docId = existing?.id || sanitizeDocId(`att_${attDt}_${emp.id}`);
        return {
          sub: 'attendanceLogs' as const,
          docId,
          data: {
            legacyId: existing?.legacyId ?? nextLeg++,
            dt: clampStr(attDt, 25),
            employeeId: clampStr(emp.id, 128),
            employeeName: clampStr(emp.name, 160),
            department: clampStr(emp.department, 120),
            status: d.status,
            overtimeHours: ot,
            deductionAmount: ded,
            dailyEarned: earned,
            notes: clampStr(d.notes, 300),
          },
        };
      });
      await batchWriteSubdocs(wsId, ops);
      notify(
        'success',
        `Saved attendance for ${ops.length} staff on ${attDt} · Day Salary: ${formatINR(sheetPreviewStats.totalEarned)}`
      );
      await onReload();
    } finally {
      setSavingSheet(false);
    }
  };

  const handleMarkAllStatus = (status: AttendanceStatus) => {
    setDrafts((prev) => {
      const copy = { ...prev };
      for (const emp of sheetEmployees) {
        copy[emp.id] = {
          ...(copy[emp.id] || { overtimeHours: '', deductionAmount: '', notes: '' }),
          status,
        };
      }
      return copy;
    });
  };

  const handleSaveSalaryPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    const emp = employeeById.get(spEmpId);
    const amt = Number(spAmount || 0);
    if (!emp || amt <= 0) {
      notify('error', 'Select an employee and enter a positive payout amount.');
      return;
    }
    await saveSubdoc(wsId, 'salaryPayments', generateId('sp'), {
      legacyId: nextLegacyId(data.salaryPayments),
      dt: clampStr(spDt, 25),
      payTime: clampStr(spTime || nowTimeHm(), 20),
      employeeId: clampStr(emp.id, 128),
      employeeName: clampStr(emp.name, 160),
      department: clampStr(emp.department, 120),
      payMode: clampStr(spPayMode, 40),
      amount: Number(amt.toFixed(2)),
      reference: clampStr(spRef, 120),
      note: clampStr(spNote, 300),
    });
    notify('success', `Salary payout ${formatINR(amt)} recorded for ${emp.name}.`);
    setSpAmount('');
    setSpRef('');
    setSpNote('');
    setSpTime(nowTimeHm());
    await onReload();
  };

  const filteredPeriodLogs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return [...data.attendanceLogs]
      .filter((l) => {
        if (l.dt < fromDt || l.dt > toDt) return false;
        if (deptFilter !== 'ALL' && normKey(l.department) !== normKey(deptFilter)) return false;
        if (q && !`${l.employeeName} ${l.department} ${l.status}`.toLowerCase().includes(q)) return false;
        return true;
      })
      .sort((a, b) => (a.dt !== b.dt ? (a.dt > b.dt ? -1 : 1) : a.employeeName.localeCompare(b.employeeName)));
  }, [data.attendanceLogs, fromDt, toDt, deptFilter, searchQuery]);

  const filteredPayouts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return [...data.salaryPayments]
      .filter((p) => {
        if (p.dt < fromDt || p.dt > toDt) return false;
        if (deptFilter !== 'ALL' && normKey(p.department) !== normKey(deptFilter)) return false;
        if (q && !`${p.employeeName} ${p.department} ${p.payMode} ${p.reference || ''}`.toLowerCase().includes(q))
          return false;
        return true;
      })
      .sort((a, b) => (a.dt !== b.dt ? (a.dt > b.dt ? -1 : 1) : (b.payTime || '').localeCompare(a.payTime || '')));
  }, [data.salaryPayments, fromDt, toDt, deptFilter, searchQuery]);

  const handleExportPayrollSummary = () => {
    const cols = [
      'Employee',
      'Department',
      'Designation',
      'Pay Type',
      'Base Rate',
      'Present',
      'Half Day',
      'WO / Paid Leave',
      'Absent',
      'OT Hours',
      'Deductions (₹)',
      'Period Earned (₹)',
      'Period Paid (₹)',
      'Net Payable Balance (₹)',
    ];
    const rows = periodPayrollRows.map((r) => [
      r.name,
      r.department,
      r.designation,
      r.payType,
      r.baseRateLabel,
      r.presentDays,
      r.halfDays,
      r.paidOffDays,
      r.absentDays,
      Number(r.otHours.toFixed(2)),
      Number(r.deductions.toFixed(2)),
      Number(r.periodEarned.toFixed(2)),
      Number(r.periodPaid.toFixed(2)),
      Number(r.balanceDue.toFixed(2)),
    ]);
    exportRowsToExcel(`Staff_Payroll_${fromDt}_to_${toDt}.xlsx`, cols, rows);
  };

  const selectedSpEmp = spEmpId ? employeeById.get(spEmpId) : undefined;
  const selectedSpEarned = spEmpId ? employeeBalances.earnedMap.get(spEmpId) || 0 : 0;
  const selectedSpPaid = spEmpId ? employeeBalances.paidMap.get(spEmpId) || 0 : 0;
  const selectedSpBal = Number((selectedSpEarned - selectedSpPaid).toFixed(2));

  return (
    <div className="space-y-6">
      <ConfirmDialog
        open={confirmState.open}
        title={confirmState.title}
        message={confirmState.message}
        destructive
        confirmLabel={confirmState.confirmLabel || 'Delete'}
        onConfirm={confirmState.onConfirm}
        onCancel={() => setConfirmState((s) => ({ ...s, open: false }))}
      />

      <SectionHeader
        title="Staff Attendance & Day-to-Day Payroll"
        subtitle="Manage staff master, mark daily attendance with automatic daily salary accrual, and settle salary payouts or advances."
        actions={
          <div className="flex flex-wrap gap-2 no-print">
            <button
              type="button"
              onClick={handleExportPayrollSummary}
              className={`${btnSecondaryCls} flex items-center gap-1.5`}
            >
              <Download className="w-4 h-4" />
              Export Payroll Excel
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className={`${btnSecondaryCls} flex items-center gap-1.5`}
            >
              <Printer className="w-4 h-4" />
              Print
            </button>
          </div>
        }
      />

      {/* Top KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <div className="text-xs text-slate-500 flex items-center gap-1.5">
            <Users className="w-3.5 h-3.5 text-teal-700" />
            Active Staff
          </div>
          <div className="mt-1 text-xl font-bold text-slate-900 num">
            {data.employees.filter((e) => e.active).length}{' '}
            <span className="text-xs font-normal text-slate-500">/ {data.employees.length} total</span>
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <div className="text-xs text-slate-500 flex items-center gap-1.5">
            <CalendarCheck2 className="w-3.5 h-3.5 text-emerald-700" />
            Today&apos;s Payroll ({today})
          </div>
          <div className="mt-1 text-xl font-bold text-emerald-800 num">{formatINR(todayPayrollTotal)}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <div className="text-xs text-slate-500 flex items-center gap-1.5">
            <Wallet className="w-3.5 h-3.5 text-slate-700" />
            Total Earned / Paid
          </div>
          <div className="mt-1 text-sm font-semibold text-slate-900 num">
            {formatINR(totalAllEarned)}{' '}
            <span className="text-slate-400 font-normal">/ {formatINR(totalAllPaid)}</span>
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <div className="text-xs text-slate-500 flex items-center gap-1.5">
            <UserCheck className="w-3.5 h-3.5 text-amber-700" />
            Net Salaries Payable
          </div>
          <div
            className={`mt-1 text-xl font-bold num ${
              totalPayableBalance >= 0 ? 'text-amber-800' : 'text-teal-800'
            }`}
          >
            {formatINR(Math.abs(totalPayableBalance))}{' '}
            <span className="text-xs font-medium">
              {totalPayableBalance >= 0 ? 'Payable' : 'Advance'}
            </span>
          </div>
        </div>
      </div>

      {/* Sub-Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3 no-print">
        {(
          [
            { key: 'DAILY_ATTENDANCE', label: 'Daily Attendance & Salary Sheet', icon: CalendarCheck2 },
            { key: 'SALARY_PAYOUTS', label: 'Salary Payouts / Advances', icon: Wallet },
            { key: 'EMPLOYEES', label: `Employee Master (${data.employees.length})`, icon: Users },
          ] as const
        ).map((t) => {
          const Icon = t.icon;
          const active = subTab === t.key;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => setSubTab(t.key)}
              className={`px-3.5 py-2 rounded-md text-sm font-medium flex items-center gap-2 cursor-pointer border ${
                active
                  ? 'bg-teal-700 text-white border-teal-700'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
              }`}
            >
              <Icon className="w-4 h-4" />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* Shared Department / Search Filter */}
      <div className="bg-white border border-slate-200 rounded-lg p-3.5 flex flex-wrap items-end gap-3 no-print">
        {subTab === 'DAILY_ATTENDANCE' ? (
          <div>
            <label className={labelCls}>Attendance Date</label>
            <input
              type="date"
              className={inputCls}
              value={attDt}
              onChange={(e) => setAttDt(e.target.value)}
            />
          </div>
        ) : null}
        <div>
          <label className={labelCls}>Period From</label>
          <input
            type="date"
            className={inputCls}
            value={fromDt}
            onChange={(e) => setFromDt(e.target.value)}
          />
        </div>
        <div>
          <label className={labelCls}>Period To</label>
          <input
            type="date"
            className={inputCls}
            value={toDt}
            onChange={(e) => setToDt(e.target.value)}
          />
        </div>
        <div className="min-w-[170px]">
          <label className={labelCls}>Department</label>
          <select
            className={selectCls}
            value={deptFilter}
            onChange={(e) => setDeptFilter(e.target.value)}
          >
            <option value="ALL">All Departments</option>
            {deptOptions.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </div>
        <div className="flex-1 min-w-[200px]">
          <label className={labelCls}>Search Staff</label>
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              className={`${inputCls} pl-8`}
              placeholder="Name, role, department..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
        </div>
      </div>

      {/* ==================== TAB 1: DAILY ATTENDANCE SHEET ==================== */}
      {subTab === 'DAILY_ATTENDANCE' ? (
        <div className="space-y-6">
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  Daily Attendance Sheet · {attDt} ({daysInMonthOf(attDt)} days in month)
                </h2>
                <p className="text-xs text-slate-500">
                  {sheetPreviewStats.savedCount}/{sheetEmployees.length} logged · Present:{' '}
                  {sheetPreviewStats.present}, Half: {sheetPreviewStats.half}, WO/Leave:{' '}
                  {sheetPreviewStats.off}, Absent: {sheetPreviewStats.absent} · Day Total:{' '}
                  <strong className="text-teal-800 num">{formatINR(sheetPreviewStats.totalEarned)}</strong>
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 no-print">
                <button
                  type="button"
                  onClick={() => handleMarkAllStatus('PRESENT')}
                  className={btnSecondaryCls}
                >
                  Mark All Present
                </button>
                <button
                  type="button"
                  onClick={() => handleMarkAllStatus('WEEKLY_OFF')}
                  className={btnSecondaryCls}
                >
                  All Weekly Off
                </button>
                <button
                  type="button"
                  disabled={savingSheet || sheetEmployees.length === 0}
                  onClick={handleSaveAttendanceSheet}
                  className={`${btnPrimaryCls} flex items-center gap-1.5`}
                >
                  <CheckCircle2 className="w-4 h-4" />
                  {savingSheet ? 'Saving...' : 'Save Daily Attendance'}
                </button>
              </div>
            </div>

            {sheetEmployees.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                No active employees match this filter.{' '}
                <button
                  type="button"
                  onClick={() => setSubTab('EMPLOYEES')}
                  className="text-teal-700 font-medium underline ml-1"
                >
                  Add Employees in Employee Master
                </button>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                    <tr>
                      <th className="px-3.5 py-2">Employee</th>
                      <th className="px-3.5 py-2">Department</th>
                      <th className="px-3.5 py-2 text-right">Daily Base</th>
                      <th className="px-3.5 py-2">Status</th>
                      <th className="px-3.5 py-2 text-right w-24">OT Hrs</th>
                      <th className="px-3.5 py-2 text-right w-28">Deduction (₹)</th>
                      <th className="px-3.5 py-2">Notes</th>
                      <th className="px-3.5 py-2 text-right">Daily Earned</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {sheetEmployees.map((emp) => {
                      const d = drafts[emp.id] || {
                        status: 'PRESENT' as AttendanceStatus,
                        overtimeHours: '',
                        deductionAmount: '',
                        notes: '',
                      };
                      const dailyBase = getEmployeeDailyBase(emp, attDt);
                      const earned = computeDailyEarned(
                        emp,
                        attDt,
                        d.status,
                        Number(d.overtimeHours || 0),
                        Number(d.deductionAmount || 0)
                      );
                      const isSaved = logsOnAttDt.has(emp.id);

                      return (
                        <tr key={emp.id} className={isSaved ? 'bg-emerald-50/30' : ''}>
                          <td className="px-3.5 py-2">
                            <div className="font-medium text-slate-900 flex items-center gap-1.5">
                              <span>{emp.name}</span>
                              {isSaved ? (
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 font-semibold">
                                  Saved
                                </span>
                              ) : null}
                            </div>
                            {emp.designation ? (
                              <div className="text-[11px] text-slate-500">{emp.designation}</div>
                            ) : null}
                          </td>
                          <td className="px-3.5 py-2 text-xs text-slate-700">{emp.department}</td>
                          <td className="px-3.5 py-2 text-right num text-xs">
                            <div className="font-medium text-slate-800">{formatINR(dailyBase)}</div>
                            <div className="text-[10px] text-slate-400">
                              {emp.payType === 'MONTHLY'
                                ? `${formatINR(emp.monthlySalary)}/mo`
                                : 'Daily Wage'}
                            </div>
                          </td>
                          <td className="px-3.5 py-2">
                            <div className="flex flex-wrap gap-1">
                              {STATUS_OPTIONS.map((opt) => {
                                const selected = d.status === opt.value;
                                return (
                                  <button
                                    key={opt.value}
                                    type="button"
                                    title={opt.label}
                                    onClick={() =>
                                      setDrafts((prev) => ({
                                        ...prev,
                                        [emp.id]: { ...d, status: opt.value },
                                      }))
                                    }
                                    className={`px-2 py-1 text-[11px] font-semibold rounded border cursor-pointer ${
                                      selected
                                        ? opt.cls
                                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                                    }`}
                                  >
                                    {opt.short}
                                  </button>
                                );
                              })}
                            </div>
                          </td>
                          <td className="px-3.5 py-2">
                            <input
                              type="number"
                              min="0"
                              step="0.5"
                              className={`${inputCls} text-right num py-1 text-xs`}
                              placeholder="0"
                              value={d.overtimeHours}
                              onChange={(e) =>
                                setDrafts((prev) => ({
                                  ...prev,
                                  [emp.id]: { ...d, overtimeHours: e.target.value },
                                }))
                              }
                            />
                          </td>
                          <td className="px-3.5 py-2">
                            <input
                              type="number"
                              min="0"
                              step="1"
                              className={`${inputCls} text-right num py-1 text-xs`}
                              placeholder="0"
                              value={d.deductionAmount}
                              onChange={(e) =>
                                setDrafts((prev) => ({
                                  ...prev,
                                  [emp.id]: { ...d, deductionAmount: e.target.value },
                                }))
                              }
                            />
                          </td>
                          <td className="px-3.5 py-2">
                            <input
                              type="text"
                              className={`${inputCls} py-1 text-xs min-w-[120px]`}
                              placeholder="Shift note..."
                              value={d.notes}
                              onChange={(e) =>
                                setDrafts((prev) => ({
                                  ...prev,
                                  [emp.id]: { ...d, notes: e.target.value },
                                }))
                              }
                            />
                          </td>
                          <td className="px-3.5 py-2 text-right num font-semibold text-teal-800">
                            {formatINR(earned)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Period Salary Summary */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-900">
                Employee Salary Summary ({fromDt} to {toDt})
              </h2>
              <span className="text-xs text-slate-600">
                Period Total Earned:{' '}
                <strong className="num text-teal-800">
                  {formatINR(periodPayrollRows.reduce((s, r) => s + r.periodEarned, 0))}
                </strong>
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                  <tr>
                    <th className="px-3.5 py-2">Employee</th>
                    <th className="px-3.5 py-2">Department</th>
                    <th className="px-3.5 py-2">Rate</th>
                    <th className="px-3.5 py-2 text-right">P</th>
                    <th className="px-3.5 py-2 text-right">HD</th>
                    <th className="px-3.5 py-2 text-right">WO/PL</th>
                    <th className="px-3.5 py-2 text-right">A</th>
                    <th className="px-3.5 py-2 text-right">OT Hrs</th>
                    <th className="px-3.5 py-2 text-right">Period Earned</th>
                    <th className="px-3.5 py-2 text-right">Period Paid</th>
                    <th className="px-3.5 py-2 text-right">All-Time Balance</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {periodPayrollRows.map((r) => (
                    <tr key={r.empId}>
                      <td className="px-3.5 py-2 font-medium text-slate-900">{r.name}</td>
                      <td className="px-3.5 py-2 text-xs text-slate-600">{r.department}</td>
                      <td className="px-3.5 py-2 text-xs text-slate-600 num">{r.baseRateLabel}</td>
                      <td className="px-3.5 py-2 text-right num text-emerald-700 font-medium">{r.presentDays}</td>
                      <td className="px-3.5 py-2 text-right num text-amber-700">{r.halfDays}</td>
                      <td className="px-3.5 py-2 text-right num text-teal-700">{r.paidOffDays}</td>
                      <td className="px-3.5 py-2 text-right num text-rose-600">{r.absentDays}</td>
                      <td className="px-3.5 py-2 text-right num">{r.otHours.toFixed(1)}</td>
                      <td className="px-3.5 py-2 text-right num font-semibold text-slate-900">
                        {formatINR(r.periodEarned)}
                      </td>
                      <td className="px-3.5 py-2 text-right num text-emerald-700">
                        {formatINR(r.periodPaid)}
                      </td>
                      <td
                        className={`px-3.5 py-2 text-right num font-semibold ${
                          r.balanceDue > 0 ? 'text-amber-800' : 'text-teal-800'
                        }`}
                      >
                        {formatINR(r.balanceDue)}
                      </td>
                    </tr>
                  ))}
                  {periodPayrollRows.length === 0 ? (
                    <tr>
                      <td colSpan={11} className="px-4 py-6 text-center text-slate-400">
                        No payroll records in selected range.
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </div>

          {/* Saved Daily Attendance Logs History */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900">
                Attendance Log Entries ({filteredPeriodLogs.length})
              </h2>
            </div>
            <div className="overflow-x-auto max-h-[360px]">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600 sticky top-0">
                  <tr>
                    <th className="px-3.5 py-2">Date</th>
                    <th className="px-3.5 py-2">Employee</th>
                    <th className="px-3.5 py-2">Department</th>
                    <th className="px-3.5 py-2">Status</th>
                    <th className="px-3.5 py-2 text-right">OT</th>
                    <th className="px-3.5 py-2 text-right">Deduction</th>
                    <th className="px-3.5 py-2 text-right">Earned</th>
                    <th className="px-3.5 py-2 text-right no-print">Delete</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredPeriodLogs.map((l) => (
                    <tr key={l.id}>
                      <td className="px-3.5 py-2 num text-slate-600">{l.dt}</td>
                      <td className="px-3.5 py-2 font-medium text-slate-900">{l.employeeName}</td>
                      <td className="px-3.5 py-2 text-xs text-slate-600">{l.department}</td>
                      <td className="px-3.5 py-2 text-xs font-semibold">{l.status}</td>
                      <td className="px-3.5 py-2 text-right num text-xs">{l.overtimeHours || 0}</td>
                      <td className="px-3.5 py-2 text-right num text-xs text-rose-700">
                        {formatINR(l.deductionAmount || 0)}
                      </td>
                      <td className="px-3.5 py-2 text-right num font-semibold text-teal-800">
                        {formatINR(l.dailyEarned)}
                      </td>
                      <td className="px-3.5 py-2 text-right no-print">
                        <button
                          type="button"
                          onClick={() =>
                            setConfirmState({
                              open: true,
                              title: 'Delete Attendance Log',
                              message: `Delete ${l.employeeName} attendance on ${l.dt} (${formatINR(l.dailyEarned)})?`,
                              onConfirm: async () => {
                                setConfirmState((s) => ({ ...s, open: false }));
                                const ok = await requireAdminApproval(
                                  'Delete Attendance Log',
                                  `${l.employeeName} · ${l.dt}`
                                );
                                if (!ok) return;
                                await removeSubdoc(wsId, 'attendanceLogs', l.id);
                                notify('success', 'Attendance entry deleted.');
                                await onReload();
                              },
                            })
                          }
                          className={btnDangerCls}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : null}

      {/* ==================== TAB 2: SALARY PAYOUTS ==================== */}
      {subTab === 'SALARY_PAYOUTS' ? (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <form
            onSubmit={handleSaveSalaryPayment}
            className="bg-white border border-slate-200 rounded-lg p-5 h-fit space-y-3 no-print"
          >
            <h2 className="text-sm font-semibold text-slate-900">Record Salary Payout / Advance</h2>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className={labelCls}>Pay Date</label>
                <input
                  type="date"
                  className={inputCls}
                  value={spDt}
                  onChange={(e) => setSpDt(e.target.value)}
                />
              </div>
              <div>
                <label className={labelCls}>Pay Time</label>
                <input
                  type="time"
                  className={inputCls}
                  value={spTime}
                  onChange={(e) => setSpTime(e.target.value)}
                />
              </div>
            </div>
            <div>
              <label className={labelCls}>Employee *</label>
              <select
                className={selectCls}
                value={spEmpId}
                onChange={(e) => setSpEmpId(e.target.value)}
              >
                <option value="">Select Employee...</option>
                {sortedEmployees.map((emp) => (
                  <option key={emp.id} value={emp.id}>
                    {emp.name} ({emp.department})
                  </option>
                ))}
              </select>
            </div>
            {selectedSpEmp ? (
              <div className="bg-slate-50 border border-slate-200 rounded-md p-2.5 text-xs space-y-1">
                <div className="flex justify-between">
                  <span className="text-slate-600">Total Accrued Earned:</span>
                  <strong className="num">{formatINR(selectedSpEarned)}</strong>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">Already Paid:</span>
                  <strong className="num text-emerald-700">{formatINR(selectedSpPaid)}</strong>
                </div>
                <div className="flex justify-between border-t border-slate-200 pt-1">
                  <span className="text-slate-700 font-medium">Balance Payable:</span>
                  <div className="flex items-center gap-2">
                    <strong className="num text-amber-800">{formatINR(selectedSpBal)}</strong>
                    {selectedSpBal > 0 ? (
                      <button
                        type="button"
                        onClick={() => setSpAmount(selectedSpBal.toFixed(2))}
                        className="px-1.5 py-0.5 text-[10px] font-semibold bg-teal-700 text-white rounded cursor-pointer"
                      >
                        Fill Balance
                      </button>
                    ) : null}
                  </div>
                </div>
              </div>
            ) : null}
            <div>
              <label className={labelCls}>Payment Mode *</label>
              <select
                className={selectCls}
                value={spPayMode}
                onChange={(e) => setSpPayMode(e.target.value)}
              >
                <option value="CASH">CASH</option>
                <option value="UPI">UPI</option>
                <option value="NET BANKING">NET BANKING</option>
                <option value="CARD">CARD</option>
              </select>
            </div>
            <div>
              <label className={labelCls}>Amount (₹) *</label>
              <input
                type="number"
                step="0.01"
                min="1"
                className={`${inputCls} num`}
                value={spAmount}
                onChange={(e) => setSpAmount(e.target.value)}
                placeholder="0.00"
              />
            </div>
            <div>
              <label className={labelCls}>Reference / UTR</label>
              <input
                type="text"
                className={inputCls}
                value={spRef}
                onChange={(e) => setSpRef(e.target.value)}
                placeholder="Optional UPI/Bank Ref"
              />
            </div>
            <div>
              <label className={labelCls}>Note</label>
              <input
                type="text"
                className={inputCls}
                value={spNote}
                onChange={(e) => setSpNote(e.target.value)}
                placeholder="e.g. Monthly salary / Festival advance"
              />
            </div>
            <button type="submit" className={btnPrimaryCls}>
              Save Salary Payout
            </button>
          </form>

          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
              <span className="text-sm font-semibold text-slate-900">
                Salary Payout Ledger ({filteredPayouts.length})
              </span>
              <span className="text-xs text-slate-600">
                Period Total Paid:{' '}
                <strong className="num text-teal-800">
                  {formatINR(filteredPayouts.reduce((s, p) => s + Number(p.amount || 0), 0))}
                </strong>
              </span>
            </div>
            <div className="overflow-x-auto max-h-[520px]">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600 sticky top-0">
                  <tr>
                    <th className="px-3.5 py-2">Date / Time</th>
                    <th className="px-3.5 py-2">Employee</th>
                    <th className="px-3.5 py-2">Department</th>
                    <th className="px-3.5 py-2">Mode / Ref</th>
                    <th className="px-3.5 py-2 text-right">Amount</th>
                    <th className="px-3.5 py-2 text-right no-print">Delete</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredPayouts.map((sp) => (
                    <tr key={sp.id}>
                      <td className="px-3.5 py-2 num text-xs text-slate-600">
                        <div>{sp.dt}</div>
                        {sp.payTime ? <div className="text-[11px] text-slate-400">{sp.payTime}</div> : null}
                      </td>
                      <td className="px-3.5 py-2 font-medium text-slate-900">
                        {sp.employeeName}
                        {sp.note ? <div className="text-[11px] text-slate-500">{sp.note}</div> : null}
                      </td>
                      <td className="px-3.5 py-2 text-xs text-slate-600">{sp.department}</td>
                      <td className="px-3.5 py-2 text-xs text-slate-700">
                        <div className="font-semibold">{sp.payMode}</div>
                        {sp.reference ? <div className="text-[11px] text-slate-400">{sp.reference}</div> : null}
                      </td>
                      <td className="px-3.5 py-2 text-right num font-semibold text-emerald-800">
                        {formatINR(sp.amount)}
                      </td>
                      <td className="px-3.5 py-2 text-right no-print">
                        <button
                          type="button"
                          onClick={() =>
                            setConfirmState({
                              open: true,
                              title: 'Delete Salary Payout',
                              message: `Delete salary payout ${formatINR(sp.amount)} for ${sp.employeeName}?`,
                              onConfirm: async () => {
                                setConfirmState((s) => ({ ...s, open: false }));
                                const ok = await requireAdminApproval(
                                  'Delete Salary Payout',
                                  `${sp.employeeName} · ${formatINR(sp.amount)}`
                                );
                                if (!ok) return;
                                await removeSubdoc(wsId, 'salaryPayments', sp.id);
                                notify('success', 'Salary payout deleted.');
                                await onReload();
                              },
                            })
                          }
                          className={btnDangerCls}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                  {filteredPayouts.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-slate-400">
                        No salary payouts recorded in this period.
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : null}

      {/* ==================== TAB 3: EMPLOYEE MASTER ==================== */}
      {subTab === 'EMPLOYEES' ? (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <form
            onSubmit={handleSaveEmployee}
            className="bg-white border border-slate-200 rounded-lg p-5 h-fit space-y-3 no-print"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900">
                {editingEmpId ? 'Edit Employee' : 'Add New Employee'}
              </h2>
              {editingEmpId ? (
                <button
                  type="button"
                  onClick={resetEmpForm}
                  className="text-xs text-slate-500 hover:text-slate-800 flex items-center gap-1"
                >
                  <X className="w-3.5 h-3.5" /> Cancel
                </button>
              ) : null}
            </div>
            <div>
              <label className={labelCls}>Full Name *</label>
              <input
                type="text"
                className={inputCls}
                value={eName}
                onChange={(e) => setEName(e.target.value)}
                placeholder="e.g. RAMESH KUMAR"
              />
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className={labelCls}>Department *</label>
                <select
                  className={selectCls}
                  value={eDept}
                  onChange={(e) => setEDept(e.target.value)}
                >
                  {deptOptions.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Designation</label>
                <input
                  type="text"
                  className={inputCls}
                  value={eDesig}
                  onChange={(e) => setEDesig(e.target.value)}
                  placeholder="e.g. CDP, Steward"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className={labelCls}>Phone</label>
                <input
                  type="text"
                  className={inputCls}
                  value={ePhone}
                  onChange={(e) => setEPhone(e.target.value)}
                  placeholder="10-digit mobile"
                />
              </div>
              <div>
                <label className={labelCls}>Joined Date</label>
                <input
                  type="date"
                  className={inputCls}
                  value={eJoinedDate}
                  onChange={(e) => setEJoinedDate(e.target.value)}
                />
              </div>
            </div>
            <div>
              <label className={labelCls}>Email (Optional)</label>
              <input
                type="email"
                className={inputCls}
                value={eEmail}
                onChange={(e) => setEEmail(e.target.value)}
                placeholder="staff@example.com"
              />
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className={labelCls}>Pay Type *</label>
                <select
                  className={selectCls}
                  value={ePayType}
                  onChange={(e) => setEPayType(e.target.value as EmployeePayType)}
                >
                  <option value="MONTHLY">MONTHLY SALARY</option>
                  <option value="DAILY">DAILY WAGE</option>
                </select>
              </div>
              <div>
                <label className={labelCls}>Shift Hours / Day</label>
                <input
                  type="number"
                  min="1"
                  max="24"
                  className={`${inputCls} num`}
                  value={eShiftHours}
                  onChange={(e) => setEShiftHours(e.target.value)}
                />
              </div>
            </div>
            {ePayType === 'MONTHLY' ? (
              <div>
                <label className={labelCls}>Monthly Salary (₹) *</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  className={`${inputCls} num`}
                  value={eMonthlySalary}
                  onChange={(e) => setEMonthlySalary(e.target.value)}
                  placeholder="e.g. 18000"
                />
                {Number(eMonthlySalary || 0) > 0 ? (
                  <p className="mt-1 text-[11px] text-teal-700">
                    Daily Base ({daysInMonthOf(attDt)}d month):{' '}
                    <strong>
                      {formatINR(Number(eMonthlySalary || 0) / daysInMonthOf(attDt))}/day
                    </strong>
                  </p>
                ) : null}
              </div>
            ) : (
              <div>
                <label className={labelCls}>Daily Wage (₹) *</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  className={`${inputCls} num`}
                  value={eDailyWage}
                  onChange={(e) => setEDailyWage(e.target.value)}
                  placeholder="e.g. 600"
                />
              </div>
            )}
            <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={eActive}
                onChange={(e) => setEActive(e.target.checked)}
              />
              <span>Active Staff (appears in daily attendance sheet)</span>
            </label>
            <button type="submit" className={`${btnPrimaryCls} w-full flex items-center justify-center gap-1.5`}>
              <Plus className="w-4 h-4" />
              {editingEmpId ? 'Update Employee' : 'Save Employee'}
            </button>
          </form>

          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
              <span className="text-sm font-semibold text-slate-900">
                Staff Directory ({sortedEmployees.length})
              </span>
            </div>
            <div className="overflow-x-auto max-h-[560px]">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600 sticky top-0">
                  <tr>
                    <th className="px-3.5 py-2">Employee</th>
                    <th className="px-3.5 py-2">Department</th>
                    <th className="px-3.5 py-2">Pay Structure</th>
                    <th className="px-3.5 py-2 text-right">Balance Due</th>
                    <th className="px-3.5 py-2">Status</th>
                    <th className="px-3.5 py-2 text-right no-print">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {sortedEmployees
                    .filter((emp) => {
                      if (deptFilter !== 'ALL' && normKey(emp.department) !== normKey(deptFilter)) return false;
                      const q = searchQuery.trim().toLowerCase();
                      if (q && !`${emp.name} ${emp.department} ${emp.designation || ''}`.toLowerCase().includes(q))
                        return false;
                      return true;
                    })
                    .map((emp) => {
                      const earned = employeeBalances.earnedMap.get(emp.id) || 0;
                      const paid = employeeBalances.paidMap.get(emp.id) || 0;
                      const bal = earned - paid;
                      return (
                        <tr key={emp.id} className={!emp.active ? 'opacity-60 bg-slate-50' : ''}>
                          <td className="px-3.5 py-2">
                            <div className="font-medium text-slate-900">{emp.name}</div>
                            <div className="text-[11px] text-slate-500">
                              {[emp.designation, emp.phone].filter(Boolean).join(' · ') || '-'}
                            </div>
                          </td>
                          <td className="px-3.5 py-2 text-xs text-slate-700">{emp.department}</td>
                          <td className="px-3.5 py-2 text-xs num">
                            <div className="font-semibold text-slate-800">
                              {emp.payType === 'MONTHLY'
                                ? `${formatINR(emp.monthlySalary)} / mo`
                                : `${formatINR(emp.dailyWage)} / day`}
                            </div>
                            <div className="text-[11px] text-slate-400">
                              ~{formatINR(getEmployeeDailyBase(emp, today))}/day · {emp.shiftHours}h shift
                            </div>
                          </td>
                          <td className="px-3.5 py-2 text-right num font-semibold text-amber-800">
                            {formatINR(bal)}
                          </td>
                          <td className="px-3.5 py-2 text-xs">
                            <span
                              className={`px-2 py-0.5 rounded font-semibold ${
                                emp.active
                                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                  : 'bg-slate-100 text-slate-600 border border-slate-200'
                              }`}
                            >
                              {emp.active ? 'Active' : 'Inactive'}
                            </span>
                          </td>
                          <td className="px-3.5 py-2 text-right no-print">
                            <div className="flex justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => startEditEmp(emp)}
                                className="px-2 py-1 text-xs border border-slate-200 rounded hover:bg-slate-50 text-slate-700"
                                title="Edit Employee"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setConfirmState({
                                    open: true,
                                    title: 'Delete Employee',
                                    message: `Delete employee "${emp.name}"? Past attendance logs stay preserved.`,
                                    onConfirm: async () => {
                                      setConfirmState((s) => ({ ...s, open: false }));
                                      const ok = await requireAdminApproval('Delete Employee', emp.name);
                                      if (!ok) return;
                                      await removeSubdoc(wsId, 'employees', emp.id);
                                      notify('success', `Employee "${emp.name}" deleted.`);
                                      await onReload();
                                    },
                                  })
                                }
                                className={btnDangerCls}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
