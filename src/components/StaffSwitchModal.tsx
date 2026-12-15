import React, { useState } from 'react';
import { UserCheck, X } from 'lucide-react';
import type { StaffSession, StaffUserDoc } from '../types/inventory';
import { verifyPassword } from '../utils/crypto';
import { btnPrimaryCls, btnSecondaryCls, inputCls, labelCls } from './UiPrimitives';

export function StaffSwitchModal({
  open,
  staffUsers,
  onSwitch,
  onClose,
}: {
  open: boolean;
  staffUsers: StaffUserDoc[];
  onSwitch: (session: StaffSession) => void;
  onClose: () => void;
}) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const u = username.trim().toLowerCase();
    const match =
      staffUsers.find((s) => s.username.trim().toLowerCase() === u) ||
      staffUsers.find((s) => (s.displayName || '').trim().toLowerCase() === u);
    if (!match) {
      setError('Operator username not found.');
      return;
    }
    if (!match.active) {
      setError('This operator account is disabled.');
      return;
    }
    setChecking(true);
    try {
      const ok = await verifyPassword(password, match.pwHash);
      if (!ok) {
        setError('Incorrect password.');
        return;
      }
      const deptList =
        match.assignedDepartments && match.assignedDepartments.length > 0
          ? match.assignedDepartments
          : match.department
          ? [match.department]
          : [];
      onSwitch({
        username: match.username,
        displayName: (match.displayName || '').trim() || match.username,
        role: match.role,
        department: match.department || deptList[0] || '',
        assignedDepartments: deptList,
        location: match.location || '',
        allowedTabs: match.allowedTabs || [],
        canEditGrnPaymentMode: match.canEditGrnPaymentMode,
      });
      setUsername('');
      setPassword('');
      onClose();
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4 no-print">
      <div className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-5 shadow-lg">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2 text-slate-900">
            <UserCheck className="w-5 h-5 text-teal-700" />
            <h3 className="text-base font-semibold">Switch Staff Operator</h3>
          </div>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-700">
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-3">
          <div>
            <label className={labelCls}>Staff Username</label>
            <input
              type="text"
              className={inputCls}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="e.g. KISHORE, BAR_MANAGER, STORE"
              autoFocus
            />
          </div>
          <div>
            <label className={labelCls}>Staff Password</label>
            <input
              type="password"
              className={inputCls}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          {error ? <p className="text-xs text-red-600 font-medium">{error}</p> : null}
          <div className="pt-2 flex justify-end gap-2">
            <button type="button" onClick={onClose} className={btnSecondaryCls}>
              Cancel
            </button>
            <button type="submit" disabled={checking} className={btnPrimaryCls}>
              {checking ? 'Verifying...' : 'Switch Operator'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
