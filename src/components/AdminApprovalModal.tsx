import React, { useState } from 'react';
import { ShieldCheck, X } from 'lucide-react';
import type { StaffUserDoc } from '../types/inventory';
import { verifyPassword } from '../utils/crypto';
import { btnPrimaryCls, btnSecondaryCls, inputCls, labelCls } from './UiPrimitives';

export interface ApprovalRequest {
  action: string;
  detail?: string;
  resolve: (approvedBy: string | null) => void;
}

export function AdminApprovalModal({
  request,
  staffUsers,
  currentUser,
  canOwnerApproveFallback = false,
  ownerLabel = '',
  onClose,
}: {
  request: ApprovalRequest | null;
  staffUsers: StaffUserDoc[];
  currentUser: string;
  canOwnerApproveFallback?: boolean;
  ownerLabel?: string;
  onClose: () => void;
}) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);

  if (!request) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const u = username.trim().toLowerCase();
    if (!u || !password) {
      setError('Enter Admin username and password.');
      return;
    }
    setChecking(true);
    try {
      const match = staffUsers.find(
        (s) => s.username.trim().toLowerCase() === u && s.active
      );
      if (!match) {
        setError('Admin user not found or disabled.');
        return;
      }
      if (match.role !== 'ADMIN') {
        setError('This operator does not have ADMIN role.');
        return;
      }
      const ok = await verifyPassword(password, match.pwHash);
      if (!ok) {
        setError('Wrong Admin password.');
        return;
      }
      const approver = match.username;
      setUsername('');
      setPassword('');
      request.resolve(approver);
      onClose();
    } finally {
      setChecking(false);
    }
  };

  const handleCancel = () => {
    setUsername('');
    setPassword('');
    setError('');
    request.resolve(null);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4 no-print">
      <div className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-5 shadow-lg">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2 text-red-700">
            <ShieldCheck className="w-5 h-5" />
            <h3 className="text-base font-semibold">Admin Approval Required</h3>
          </div>
          <button
            type="button"
            onClick={handleCancel}
            className="text-slate-400 hover:text-slate-700"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="mt-2 text-sm text-slate-700">
          Operator <span className="font-semibold">{currentUser}</span> requested:{' '}
          <span className="font-medium text-slate-900">{request.action}</span>
        </p>
        {request.detail ? (
          <p className="mt-1 text-xs text-slate-500">{request.detail}</p>
        ) : null}

        {canOwnerApproveFallback ? (
          <div className="mt-3 p-3 rounded-md bg-amber-50 border border-amber-300 text-xs text-amber-950 space-y-2">
            <div>
              No active <strong>ADMIN</strong> operator is configured in Users &amp; Access. Signed-in
              Outlet Owner (<strong>{ownerLabel || 'Owner'}</strong>) can approve directly:
            </div>
            <button
              type="button"
              onClick={() => {
                setUsername('');
                setPassword('');
                request.resolve(ownerLabel || 'OWNER');
                onClose();
              }}
              className="px-3 py-1.5 rounded bg-amber-800 text-white font-semibold hover:bg-amber-900 cursor-pointer"
            >
              Approve as Outlet Owner
            </button>
          </div>
        ) : null}

        <form onSubmit={handleSubmit} className="mt-4 space-y-3">
          <div>
            <label className={labelCls}>Admin Username</label>
            <input
              type="text"
              className={inputCls}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="ADMIN"
              autoFocus
            />
          </div>
          <div>
            <label className={labelCls}>Admin Password</label>
            <input
              type="password"
              className={inputCls}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter admin password"
            />
          </div>
          {error ? <p className="text-xs font-medium text-red-600">{error}</p> : null}
          <div className="pt-2 flex justify-end gap-2">
            <button type="button" onClick={handleCancel} className={btnSecondaryCls}>
              Cancel
            </button>
            <button type="submit" disabled={checking} className={btnPrimaryCls}>
              {checking ? 'Verifying...' : 'Approve Action'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
