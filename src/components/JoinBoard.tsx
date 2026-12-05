'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useQuery } from 'convex/react';
import { api } from '@/convex/_generated/api';
import type { Id } from '@/convex/_generated/dataModel';
import Logo from '@/components/Logo';

type OpenRole = {
  _id: Id<'positions'>;
  title: string;
  department: string;
  location: string;
  type: string;
  description: string;
  applyUrl: string;
  venture: string;
};

export default function JoinBoard() {
  const roles = useQuery(api.join.listOpen) as OpenRole[] | undefined;
  const params = useSearchParams();
  const [hrEmail, setHrEmail] = useState(() => params.get('email') ?? '');
  const [applying, setApplying] = useState<OpenRole | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!applying) return;
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await fetch('/api/join/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          positionId: applying._id,
          name: String(data.get('name') ?? ''),
          email: String(data.get('email') ?? ''),
          link: String(data.get('link') ?? ''),
          note: String(data.get('note') ?? ''),
        }),
      });
      const body = (await res.json().catch(() => null)) as { ok?: boolean; message?: string } | null;
      if (!res.ok || !body?.ok) {
        setError(body?.message || 'Something went wrong. Try again.');
        return;
      }
      setNotice(body.message || 'Application received.');
      setApplying(null);
    } catch {
      setError('Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  }

  async function notify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await fetch('/api/join/notify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: String(data.get('name') ?? ''),
          email: String(data.get('email') ?? ''),
          role: String(data.get('role') ?? ''),
          note: String(data.get('note') ?? ''),
        }),
      });
      const body = (await res.json().catch(() => null)) as { ok?: boolean; message?: string } | null;
      if (!body?.ok) {
        setError(body?.message || 'Check the form and try again.');
        return;
      }
      setNotice(body.message || '');
      form.reset();
    } catch {
      setError('Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-page join-page">
      <div className="join-wrap">
        <div className="login-logo">
          <Logo size={38} />
          <span className="logo-text">CODE<span>LUDE</span></span>
        </div>
        <div className="login-header">
          <h1>Join our team</h1>
          <p>Open roles at Codelude. Already on the team? <Link href="/login">Sign in</Link> with your email.</p>
        </div>

        {notice && <p className="login-note" role="status">{notice}</p>}
        {error && <div className="login-error" role="alert">{error}</div>}

        <section className="join-section">
          <h2>Open roles</h2>
          {roles === undefined ? (
            <p className="login-note">Loading roles…</p>
          ) : roles.length === 0 ? (
            <p className="join-empty">No open roles right now</p>
          ) : (
            <div className="join-list">
              {roles.map((role) => (
                <article key={role._id} className="join-card">
                  <div className="join-card-top">
                    <h3>{role.title}</h3>
                    <span>{role.type}</span>
                  </div>
                  <p className="join-meta">{[role.department, role.location, role.venture].filter(Boolean).join(' · ')}</p>
                  {role.description && <p className="join-desc">{role.description}</p>}
                  {role.applyUrl ? (
                    <a className="btn-primary" href={role.applyUrl} target="_blank" rel="noreferrer">Apply</a>
                  ) : (
                    <button className="btn-primary" type="button" onClick={() => { setApplying(role); setError(''); }}>Apply</button>
                  )}
                </article>
              ))}
            </div>
          )}
        </section>

        {applying && (
          <form className="login-form join-form" onSubmit={apply}>
            <h2>Apply — {applying.title}</h2>
            <label className="form-label" htmlFor="apply-name">Name</label>
            <input id="apply-name" name="name" className="form-input" required />
            <label className="form-label" htmlFor="apply-email">Email</label>
            <input id="apply-email" name="email" type="email" className="form-input" required />
            <label className="form-label" htmlFor="apply-link">LinkedIn or portfolio</label>
            <input id="apply-link" name="link" className="form-input" placeholder="https://" />
            <label className="form-label" htmlFor="apply-note">Note</label>
            <textarea id="apply-note" name="note" className="form-input" rows={4} />
            <button className="btn-primary" type="submit" disabled={busy}>{busy ? 'Sending…' : 'Submit application'}</button>
            <button className="login-back" type="button" onClick={() => setApplying(null)}>Cancel</button>
          </form>
        )}

        <section className="join-section" id="notify-hr">
          <h2>Already onboarded? Notify HR</h2>
          <p className="login-note">If you already work with Codelude and need an HQ login, tell HR. This does not create an account.</p>
          <form className="login-form" onSubmit={notify}>
            <label className="form-label" htmlFor="hr-name">Full name</label>
            <input id="hr-name" name="name" className="form-input" required />
            <label className="form-label" htmlFor="hr-email">Work email</label>
            <input id="hr-email" name="email" type="email" className="form-input" required value={hrEmail} onChange={(e) => setHrEmail(e.target.value)} />
            <label className="form-label" htmlFor="hr-role">Role / team</label>
            <input id="hr-role" name="role" className="form-input" required />
            <label className="form-label" htmlFor="hr-note">Note</label>
            <textarea id="hr-note" name="note" className="form-input" rows={3} />
            <button className="btn-primary" type="submit" disabled={busy}>{busy ? 'Sending…' : 'Notify HR'}</button>
          </form>
        </section>
      </div>
    </div>
  );
}
