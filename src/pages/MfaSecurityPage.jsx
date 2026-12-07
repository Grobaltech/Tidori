import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase, supabaseReady } from '../lib/supabase';

function normalizeUgandanPhone(value) {
  const raw = String(value || '').trim();
  // Accept only ordinary phone-number formatting; reject extensions and other text.
  if (!raw || !/^\\+?[0-9\\s().-]+$/.test(raw)) return null;

  let digits = raw.replace(/\\D/g, '');
  if (digits.startsWith('256')) digits = digits.slice(3);
  else if (digits.startsWith('0')) digits = digits.slice(1);

  // Uganda mobile numbers are 9 digits after the country code and begin with 3 or 7.
  if (!/^[37][0-9]{8}$/.test(digits)) return null;
  return `+256${digits}`;
}

function maskPhone(value) {
  const digits = String(value || '').replace(/\D/g, '');
  return digits.length >= 4 ? `•••• ${digits.slice(-4)}` : 'your registered phone';
}

export default function MfaSecurityPage() {
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [factorId, setFactorId] = useState('');
  const [phoneInput, setPhoneInput] = useState('');
  const [needsPhone, setNeedsPhone] = useState(false);
  const [phoneLabel, setPhoneLabel] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [challengeId, setChallengeId] = useState('');
  const [resendIn, setResendIn] = useState(0);

  const attachVerifiedPhoneToAccount = async () => {
    const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
    if (sessionError || !sessionData?.session?.access_token) throw new Error('Your session expired. Sign in again before saving the verified number.');
    const response = await fetch('/api/auth/attach-verified-phone', {
      method: 'POST',
      headers: { authorization: `Bearer ${sessionData.session.access_token}`, 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || result.success !== true) throw new Error(result.error || 'The verified number could not be attached to your Tidori account.');
    return result;
  };

  useEffect(() => {
    if (resendIn <= 0) return undefined;
    const timer = window.setTimeout(() => setResendIn(value => Math.max(0, value - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [resendIn]);

  const startChallenge = async (id) => {
    setSending(true); setError('');
    try {
      const { data, error: challengeError } = await supabase.auth.mfa.challenge({ factorId: id });
      if (challengeError) throw challengeError;
      setChallengeId(data.id);
      setResendIn(60);
    } catch (e) {
      setError(e.message || 'Could not send an SMS security code. Check the Supabase Send SMS Hook configuration.');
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

        const { data: factors, error: factorError } = await supabase.auth.mfa.listFactors();
        if (factorError) throw factorError;
        const phoneFactor = (factors?.phone || []).find(item => item.status === 'verified')
          || (factors?.phone || []).find(item => item.status === 'unverified');
        let activePhoneFactor = phoneFactor;
        if (!activePhoneFactor) {
          const phone = normalizeUgandanPhone(profile.phone || auth.user.phone);
          if (!phone) {
            if (!active) return;
            setPhoneInput(profile.phone || '');
            setNeedsPhone(true);
            return;
          }
          const { data: enrolled, error: enrollError } = await supabase.auth.mfa.enroll({
            factorType: 'phone', phone, friendlyName: 'Tidori Super Admin SMS',
          });
          if (enrollError) throw enrollError;
          activePhoneFactor = enrolled;
        }
        if (!active) return;
        setFactorId(activePhoneFactor.id);
        setPhoneLabel(maskPhone(activePhoneFactor.phone || profile.phone || auth.user.phone));
        const { data: assurance, error: assuranceError } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
        if (assuranceError) throw assuranceError;
        const hasVerifiedPhone = (factors?.phone || []).some(item => item.status === 'verified');
        const hasVerifiedTotp = (factors?.totp || []).some(item => item.status === 'verified');
        if (assurance?.currentLevel === 'aal2' && hasVerifiedPhone && !hasVerifiedTotp) {
          const verifiedPhone = normalizeUgandanPhone(activePhoneFactor.phone || profile.phone || auth.user.phone);
          if (verifiedPhone && (normalizeUgandanPhone(profile.phone) !== verifiedPhone || normalizeUgandanPhone(auth.user.phone) !== verifiedPhone)) {
            await attachVerifiedPhoneToAccount();
          }
          navigate('/admin', { replace: true });
          return;
        }
        await startChallenge(activePhoneFactor.id);
      } catch (e) { if (active) setError(e.message || 'Could not prepare SMS two-factor authentication.'); }
      finally { if (active) setLoading(false); }
    })();
    return () => { active = false; };
  }, [navigate]);

  const enrollPhone = async (event) => {
    event.preventDefault();
    const phone = normalizeUgandanPhone(phoneInput);
    if (!phone || !phone.startsWith('+256') || phone.length !== 13) {
      setError('Invalid Ugandan mobile number. Enter 07XXXXXXXX, 7XXXXXXXX, 2567XXXXXXXX, or +2567XXXXXXXX. The number will be converted to +256 format before verification.');
      return;
    }
    setSending(true); setError('');
    try {
      const { data: enrolled, error: enrollError } = await supabase.auth.mfa.enroll({ factorType: 'phone', phone, friendlyName: 'Tidori Super Admin SMS' });
      if (enrollError) throw enrollError;
      setFactorId(enrolled.id);
      setPhoneLabel(maskPhone(phone));
      setNeedsPhone(false);
      await startChallenge(enrolled.id);
    } catch (e) { setError(e.message || 'Could not register your phone for SMS verification.'); }
    finally { setSending(false); }
  };

  const verify = async (event) => {
    event.preventDefault();
    if (!factorId || !challengeId || !/^[0-9]{6,8}$/.test(code.trim())) {
      setError('Enter the verification code sent to your phone.');
      return;
    }
    setBusy(true); setError('');
    try {
      const { error: verifyError } = await supabase.auth.mfa.verify({
        factorId, challengeId, code: code.trim(),
      });
      if (verifyError) throw verifyError;
      const { data: factors, error: listError } = await supabase.auth.mfa.listFactors();
      if (listError) throw listError;
      for (const factor of (factors?.totp || [])) {
        const { error: unenrollError } = await supabase.auth.mfa.unenroll({ factorId: factor.id });
        if (unenrollError) throw new Error(`SMS verification succeeded, but the old authenticator-app factor could not be removed: ${unenrollError.message}`);
      }
      await attachVerifiedPhoneToAccount();
      const { data: finalAssurance, error: finalError } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      if (finalError) throw finalError;
      if (finalAssurance?.currentLevel !== 'aal2') throw new Error('SMS verification did not complete. Please request a new code.');
      navigate('/admin', { replace: true });
    } catch (e) {
      setError(e.message || 'The SMS security code could not be verified.');
    } finally { setBusy(false); }
  };

  if (loading) return <div className="min-h-screen grid place-items-center text-sm text-gray-500">Preparing SMS security verification…</div>;
  return <main className="min-h-screen grid place-items-center bg-[#f3f6f9] p-4">
    <section className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-sm sm:p-8">
      <p className="text-xs font-bold uppercase tracking-widest text-[#009cff]">Tidori Ministries · Account security</p>
      <h1 className="mt-2 text-2xl font-bold text-[#191c24]">Verify your identity by SMS</h1>
      <p className="mt-2 text-sm leading-6 text-gray-600">{needsPhone ? 'This Super Admin account has no registered mobile number. Enter a Ugandan mobile number and verify the SMS code. Tidori will automatically attach the verified number to your account.' : `A one-time security code will be sent to ${phoneLabel || 'your registered phone number'}. Enter it below to access the Super Admin dashboard.`}</p>
      {error && <p role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      {needsPhone ? <form onSubmit={enrollPhone} className="mt-5 space-y-3">
        <label className="block text-sm font-semibold text-[#191c24]">Super Admin mobile number
          <input className="mt-2 w-full rounded-lg border border-gray-200 px-4 py-3" type="tel" inputMode="tel" autoComplete="tel" value={phoneInput} onChange={e=>{setPhoneInput(e.target.value);setError('');}} placeholder="07XXXXXXXX or +2567XXXXXXXX" required />
        </label>
        {normalizeUgandanPhone(phoneInput) ? <p className="text-xs text-green-700">Will be submitted as {normalizeUgandanPhone(phoneInput)}</p> : <p className="text-xs text-gray-500">Enter a valid Ugandan mobile number. We will add +256 automatically.</p>}
        <button disabled={sending || !normalizeUgandanPhone(phoneInput)} className="w-full rounded-lg bg-[#009cff] px-5 py-3 font-semibold text-white disabled:opacity-50">{sending ? 'Sending verification code…' : 'Send verification code'}</button>
      </form> : <form onSubmit={verify} className="mt-5 space-y-3">
        <label className="block text-sm font-semibold text-[#191c24]">SMS verification code
          <input className="mt-2 w-full rounded-lg border border-gray-200 px-4 py-3 text-center text-xl tracking-[0.35em]" inputMode="numeric" autoComplete="one-time-code" maxLength={8} value={code} onChange={e=>setCode(e.target.value.replace(/[^0-9]/g,'').slice(0,8))} placeholder="000000" required />
        </label>
        <button disabled={busy || sending || !challengeId || code.length < 6} className="w-full rounded-lg bg-[#009cff] px-5 py-3 font-semibold text-white disabled:opacity-50">{busy ? 'Verifying…' : 'Verify and continue'}</button>
      </form>}
      {!needsPhone && <button type="button" onClick={() => startChallenge(factorId)} disabled={sending || resendIn > 0 || !factorId} className="mt-4 text-sm font-semibold text-[#009cff] disabled:text-gray-400">{sending ? 'Sending code…' : resendIn > 0 ? `Resend code in ${resendIn}s` : 'Send a new code'}</button>}
      <p className="mt-4 text-xs leading-5 text-gray-500">SMS is the only accepted second factor for Super Administrators. Authenticator-app factors are removed after successful SMS verification. Codes are issued and verified by Supabase Auth and delivered through Tidori’s SMSUG integration.</p>
      <button type="button" onClick={async()=>{await supabase.auth.signOut();navigate('/login',{replace:true});}} className="mt-4 text-sm text-gray-500 underline">Sign out</button>
    </section>
  </main>;
}
