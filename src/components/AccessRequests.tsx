'use client';

import { useState } from 'react';
import { useQuery, useMutation, useAction } from 'convex/react';
import { api } from '@/convex/_generated/api';
import type { Id } from '@/convex/_generated/dataModel';

export default function AccessRequests() {
  const rows = useQuery(api.join.listPending);
  const approve = useMutation(api.join.approveRequest);
  const dismiss = useMutation(api.join.dismissRequest);
  const notify = useAction(api.join.sendGrantedNotice);
  const [roles, setRoles] = useState<Record<string, 'admin' | 'member'>>({});
  const [error, setError] = useState('');

  if (rows === undefined) return null;
  if (rows.length === 0) return null;

  async function onApprove(id: Id<'accessRequests'>, emailThem: boolean) {
    setError('');
    try {
      await approve({ requestId: id, role: roles[id] ?? 'member', notify: emailThem });
      if (emailThem) await notify({ requestId: id });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not approve');
    }
  }

  return (
    <section style={{ margin: '1.5rem 0' }}>
      <div className="section-label">Pending access requests</div>
      {error && <div className="login-error" role="alert" style={{ marginBottom: '0.75rem' }}>{error}</div>}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '1px', background: 'var(--card-border)' }}>
        {rows.map((row) => (
          <div key={row._id} style={{ background: 'var(--card-bg)', padding: '0.9rem 1rem', display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 180 }}>
              <div style={{ fontWeight: 600, fontSize: '0.82rem' }}>{row.name}</div>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.6rem', color: 'var(--muted)' }}>{row.email} · {row.role}</div>
              {row.note && <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.6rem', color: 'var(--muted)', marginTop: '0.25rem' }}>{row.note}</div>}
            </div>
            <select
              value={roles[row._id] ?? 'member'}
              onChange={(e) => setRoles((prev) => ({ ...prev, [row._id]: e.target.value as 'admin' | 'member' }))}
              style={{ fontFamily: 'var(--font-mono)', fontSize: '0.62rem', background: 'var(--black)', color: 'var(--off-white)', border: '1px solid var(--card-border)', padding: '0.35rem' }}
            >
              <option value="member">Member</option>
              <option value="admin">Admin</option>
            </select>
            <button type="button" onClick={() => void onApprove(row._id, true)} style={btn}>Approve and email</button>
            <button type="button" onClick={() => void onApprove(row._id, false)} style={btn}>Approve</button>
            <button type="button" onClick={() => void dismiss({ requestId: row._id })} style={{ ...btn, background: 'transparent', color: 'var(--muted)' }}>Dismiss</button>
          </div>
        ))}
      </div>
    </section>
  );
}

const btn: React.CSSProperties = {
  fontFamily: 'var(--font-mono)',
  fontSize: '0.55rem',
  letterSpacing: '0.08em',
  textTransform: 'uppercase',
  padding: '0.4rem 0.7rem',
  cursor: 'pointer',
  background: 'var(--accent)',
  border: '1px solid var(--accent)',
  color: 'var(--on-accent)',
};
