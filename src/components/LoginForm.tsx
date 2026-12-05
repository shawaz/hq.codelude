'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAuthActions } from '@convex-dev/auth/react';
import {
  OTP_INVALID_CODE_MESSAGE,
  OTP_INVALID_EMAIL_MESSAGE,
  OTP_NOT_MEMBER_MESSAGE,
  OTP_PROVIDER_ID,
  OTP_RATE_LIMIT_MESSAGE,
  isValidEmail,
  normalizeEmail,
  otpSentMessage,
} from '@/convex/otpLogic';

type Step = 'email' | 'code';

export default function LoginForm() {
  const { signIn } = useAuthActions();
  const router = useRouter();
  const [step, setStep] = useState<Step>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [notMember, setNotMember] = useState(false);
  const [loading, setLoading] = useState(false);

  async function requestCode(event: FormEvent) {
    event.preventDefault();
    const next = normalizeEmail(email);
    if (!isValidEmail(next)) {
      setError(OTP_INVALID_EMAIL_MESSAGE);
      return;
    }
    setLoading(true);
    setError('');
    setMessage('');
    setNotMember(false);
    try {
      const res = await fetch('/api/auth/request-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: next }),
      });
      const data = (await res.json().catch(() => null)) as {
        status?: string;
        message?: string;
      } | null;
      if (data?.status === 'not_member') {
        setEmail(next);
        setNotMember(true);
        return;
      }
      if (data?.status === 'limited') {
        setError(data.message || OTP_RATE_LIMIT_MESSAGE);
        return;
      }
      if (!res.ok || data?.status !== 'sent') {
        setError(data?.message || 'Something went wrong. Try again.');
        return;
      }
      setEmail(next);
      setCode('');
      setMessage(otpSentMessage(next));
      setStep('code');
    } catch {
      setError('Something went wrong. Try again.');
    } finally {
      setLoading(false);
    }
  }

  async function submitCode(event: FormEvent) {
    event.preventDefault();
    const digits = code.replace(/\D/g, '');
    if (digits.length !== 6) {
      setError(OTP_INVALID_CODE_MESSAGE);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const result = await signIn(OTP_PROVIDER_ID, { email, code: digits });
      if (!result.signingIn) {
        setError(OTP_INVALID_CODE_MESSAGE);
        setLoading(false);
        return;
      }
      router.push('/dashboard');
      router.refresh();
    } catch {
      setError(OTP_INVALID_CODE_MESSAGE);
      setLoading(false);
    }
  }

  if (step === 'code') {
    return (
      <form className="login-form" onSubmit={submitCode}>
        <p className="login-note" role="status">{message}</p>
        {error && <div className="login-error" role="alert">{error}</div>}
        <div className="form-group">
          <label className="form-label" htmlFor="otp-code">Code</label>
          <input
            id="otp-code"
            className="form-input login-code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]*"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            placeholder="000000"
            autoFocus
            required
          />
        </div>
        <button className="btn-primary" type="submit" disabled={loading} style={{ width: '100%' }}>
          {loading ? 'Checking…' : 'Sign in'}
        </button>
        <button
          className="login-back"
          type="button"
          onClick={() => {
            setStep('email');
            setCode('');
            setError('');
            setMessage('');
            setNotMember(false);
          }}
        >
          Use a different email
        </button>
      </form>
    );
  }

  return (
    <form className="login-form" onSubmit={requestCode}>
      {error && <div className="login-error" role="alert">{error}</div>}
      <div className="form-group">
        <label className="form-label" htmlFor="otp-email">Email</label>
        <input
          id="otp-email"
          className="form-input"
          type="email"
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="name@codelude.com"
          autoFocus
          required
        />
      </div>
      {notMember && (
        <div className="login-not-member" role="status">
          <p>{OTP_NOT_MEMBER_MESSAGE}</p>
          <div className="login-not-member-actions">
            <Link href="/join">Join our team</Link>
            <Link href={`/join?email=${encodeURIComponent(normalizeEmail(email))}#notify-hr`}>
              Already onboarded? Notify HR
            </Link>
          </div>
        </div>
      )}
      <button className="btn-primary" type="submit" disabled={loading} style={{ width: '100%' }}>
        {loading ? 'Sending…' : 'Email me a code'}
      </button>
    </form>
  );
}
