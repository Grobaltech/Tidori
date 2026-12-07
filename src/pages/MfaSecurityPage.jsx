import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase, supabaseReady } from '../lib/supabase';

function normalizeUgandanPhone(value) {
  const raw = String(value || '').trim();
  if (!raw || !/^\\+?[0-9\\s().-]+$/.test(raw)) return null;
  let digits = raw.replace(/\\D/g, '');
  if (digits.startsWith('256')) digits = digits.slice(3);
  else if (digits.startsWith('0')) digits = digits.slice(1);
  if (!/^[37][0-9]{8}$/.test(digits)) return null;
  return `+256${digits}`;
}

export default function MfaSecurityPage() {
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [phoneInput, setPhoneInput] = useState('');
  const [needsPhone, setNeedsPhone] = useState(false);
  const [phoneLabel, setPhoneLabel] = useState('');
  const [code, setCode] = useState('');
  const [challengeId, setChallengeId] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [resendIn, setResendIn] = useState(0);

  const workerRequest = async (path, method = 'GET', payload) => {
    const { data, error: sessionError } = await supabase.auth.getSession();
    const token = data?.session?.access_token;
    if (sessionError || !token) throw new Error('Your login session has expired. Sign in again.');
    const response = await fetch(path, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(payload ? { 'content-type': 'application/json' } : {}) },
      ...(payload ? { body: JSON.stringify(payload) } : {}),
      cache: 'no-store',
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'The security request could not be completed.');
    return result;
  };

  useEffect(() => {
    if (resendIn <= 0) return undefined;
    const timer = window.setTimeout(() => setResendIn(value => Math.max(0, value - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [resendIn]);

  const sendCode = async (phone) => {
    setSending(true); setError('');
    try {
      const result = await workerRequest('/api/auth/sms-mfa/challenge', 'POST', phone ? { phone } : {});
      setChallengeId(result.challengeId);
      setPhoneLabel(result.phone || 'your registered mobile');
      setNeedsPhone(false);
      setCode('');
      setResendIn(result.resendIn || 60);
    } catch (err) {
      setError(err.message || 'Could not send the SMS verification code.');
    } finally { setSending(false); }
  };

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        if (!supabaseReady || !supabase) throw new Error('Account security is not configured.');
        const { data: auth, error: authError } = await supabase.auth.getUser();
        if (authError || !auth.user) { navigate('/login', { replace: true }); return; }
        const { data: profile, error: profileError } = await supabase.from('profiles').select('role,phone').eq('id', auth.user.id).maybeSingle();
        if (profileError) throw profileError;
        if (profile?.role !== 'super_admin') { navigate('/admin', { replace: true }); return; }
        const status = await workerRequest('/api/auth/sms-mfa/status');
        if (status.verified) { navigate('/admin', { replace: true }); return; }
        if (!active) return;
        if (!status.hasPhone) {
          setPhoneInput('');
          setNeedsPhone(true);
        } else {
          setPhoneLabel(status.phone || 'your registered mobile');
          await sendCode();
        }
      } catch (err) {
        if (active) setError(err.message || 'Could not prepare SMS verification.');
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, [navigate]);

  const registerPhone = async (event) => {
    event.preventDefault();
    const phone = normalizeUgandanPhone(phoneInput);
    if (!phone || phone.length !== 13) {
      setError('Invalid Ugandan mobile number. Enter 07XXXXXXXX, 7XXXXXXXX, 2567XXXXXXXX, or +2567XXXXXXXX.');
      return;
    }
    await sendCode(phone);
  };

  const verify = async (event) => {
    event.preventDefault();
    if (!challengeId || !/^[0-9]{6}$/.test(code.trim())) {
      setError('Enter the six-digit code sent to your mobile number.');
      return;
    }
    setBusy(true); setError('');
    try {
      await workerRequest('/api/auth/sms-mfa/verify', 'POST', { challengeId, code: code.trim() });
      navigate('/admin', { replace: true });
    } catch (err) {
      setError(err.message || 'The SMS code could not be verified.');
    } finally { setBusy(false); }
  };

  if (loading) return <div className="min-h-screen grid place-items-center text-sm text-gray-500">Preparing SMS security verification…</div>;
  return <main className="min-h-screen grid place-items-center bg-[#f3f6f9] p-4">
    <section className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-sm sm:p-8">
      <p className="text-xs font-bold uppercase tracking-widest text-[#009cff]">Tidori Ministries · Account security</p>
      <h1 className="mt-2 text-2xl font-bold text-[#191c24]">Verify your identity by SMS</h1>
      <p className="mt-2 text-sm leading-6 text-gray-600">{needsPhone ? 'This Super Admin account has no registered mobile number. Enter a Ugandan mobile number. Tidori will verify it and then save it to your Supabase Auth account and profile.' : `A one-time code has been sent to ${phoneLabel || 'your registered mobile number'}. Enter it below to access the Super Admin dashboard.`}</p>
      {error && <p role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      {needsPhone ? <form onSubmit={registerPhone} className="mt-5 space-y-3">
        <label className="block text-sm font-semibold text-[#191c24]">Super Admin mobile number
          <input className="mt-2 w-full rounded-lg border border-gray-200 px-4 py-3" type="tel" inputMode="tel" autoComplete="tel" value={phoneInput} onChange={e=>{setPhoneInput(e.target.value);setError('');}} placeholder="07XXXXXXXX or +2567XXXXXXXX" required />
        </label>
        {normalizeUgandanPhone(phoneInput) ? <p className="text-xs text-green-700">Will be saved as {normalizeUgandanPhone(phoneInput)} after successful verification.</p> : <p className="text-xs text-gray-500">Enter a valid Ugandan mobile number. We will add +256 automatically.</p>}
        <button disabled={sending || !normalizeUgandanPhone(phoneInput)} className="w-full rounded-lg bg-[#009cff] px-5 py-3 font-semibold text-white disabled:opacity-50">{sending ? 'Sending verification code…' : 'Verify this number'}</button>
      </form> : <form onSubmit={verify} className="mt-5 space-y-3">
        <label className="block text-sm font-semibold text-[#191c24]">SMS verification code
          <input className="mt-2 w-full rounded-lg border border-gray-200 px-4 py-3 text-center text-xl tracking-[0.35em]" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={e=>setCode(e.target.value.replace(/[^0-9]/g,'').slice(0,6))} placeholder="000000" required />
        </label>
        <button disabled={busy || sending || !challengeId || code.length !== 6} className="w-full rounded-lg bg-[#009cff] px-5 py-3 font-semibold text-white disabled:opacity-50">{busy ? 'Verifying…' : 'Verify and continue'}</button>
      </form>}
      {!needsPhone && <button type="button" onClick={() => sendCode()} disabled={sending || resendIn > 0 || !challengeId} className="mt-4 text-sm font-semibold text-[#009cff] disabled:text-gray-400">{sending ? 'Sending code…' : resendIn > 0 ? `Resend code in ${resendIn}s` : 'Send a new code'}</button>}
      <p className="mt-4 text-xs leading-5 text-gray-500">Tidori issues and verifies one-time codes on its server. Codes expire after five minutes, are single-use, and have attempt and resend limits. Your verified number is saved in Supabase Auth and your Tidori profile.</p>
      <button type="button" onClick={async()=>{await supabase.auth.signOut();navigate('/login',{replace:true});}} className="mt-4 text-sm text-gray-500 underline">Sign out</button>
    </section>
  </main>;
}
