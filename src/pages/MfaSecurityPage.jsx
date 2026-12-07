import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase, supabaseReady } from '../lib/supabase';

export default function MfaSecurityPage() {
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [factorId, setFactorId] = useState('');
  const [mode, setMode] = useState('setup');
  const [qrCode, setQrCode] = useState('');
  const [secret, setSecret] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        if (!supabaseReady || !supabase) throw new Error('Account security is not configured.');
        const { data: auth, error: authError } = await supabase.auth.getUser();
        if (authError || !auth.user) { navigate('/login', { replace: true }); return; }
        const { data: profile, error: profileError } = await supabase.from('profiles').select('role').eq('id', auth.user.id).maybeSingle();
        if (profileError) throw profileError;
        if (profile?.role !== 'super_admin') { navigate('/admin', { replace: true }); return; }
        const { data: aal, error: aalError } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
        if (aalError) throw aalError;
        if (aal?.currentLevel === 'aal2') { navigate('/admin', { replace: true }); return; }
        const { data: factors, error: factorError } = await supabase.auth.mfa.listFactors();
        if (factorError) throw factorError;
        const verified = (factors?.totp || []).find(item => item.status === 'verified');
        if (verified) {
          setFactorId(verified.id);
          setMode('challenge');
        } else {
          for (const pending of (factors?.all || []).filter(item => item.factor_type === 'totp' && item.status === 'unverified')) {
            await supabase.auth.mfa.unenroll({ factorId: pending.id });
          }
          const { data: enrolled, error: enrollError } = await supabase.auth.mfa.enroll({
            factorType: 'totp',
            friendlyName: 'Tidori Super Administrator',
          });
          if (enrollError) throw enrollError;
          if (!active) return;
          setFactorId(enrolled.id);
          setQrCode(enrolled.totp?.qr_code || '');
          setSecret(enrolled.totp?.secret || '');
          setMode('setup');
        }
      } catch (e) { if (active) setError(e.message || 'Could not prepare two-factor authentication.'); }
      finally { if (active) setLoading(false); }
    })();
    return () => { active = false; };
  }, [navigate]);

  const verify = async (event) => {
    event.preventDefault();
    if (!factorId || !/^[0-9]{6}$/.test(code.trim())) { setError('Enter the six-digit code from your authenticator app.'); return; }
    setBusy(true); setError('');
    try {
      const { data: challenge, error: challengeError } = await supabase.auth.mfa.challenge({ factorId });
      if (challengeError) throw challengeError;
      const { error: verifyError } = await supabase.auth.mfa.verify({
        factorId, challengeId: challenge.id, code: code.trim(),
      });
      if (verifyError) throw verifyError;
      navigate('/admin', { replace: true });
    } catch (e) { setError(e.message || 'The authenticator code could not be verified.'); }
    finally { setBusy(false); }
  };

  if (loading) return <div className="min-h-screen grid place-items-center text-sm text-gray-500">Preparing secure administrator sign-in…</div>;
  return <main className="min-h-screen grid place-items-center bg-[#f3f6f9] p-4">
    <section className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-sm sm:p-8">
      <p className="text-xs font-bold uppercase tracking-widest text-[#009cff]">Tidori Ministries · Account security</p>
      <h1 className="mt-2 text-2xl font-bold text-[#191c24]">{mode === 'setup' ? 'Set up two-factor authentication' : 'Verify your identity'}</h1>
      <p className="mt-2 text-sm leading-6 text-gray-600">{mode === 'setup' ? 'Super Administrator accounts require an authenticator app as a second security step. Scan this QR code with Google Authenticator, Microsoft Authenticator or another TOTP app.' : 'Enter the current six-digit code from your authenticator app to continue to the Super Admin dashboard.'}</p>
      {mode === 'setup' && <div className="mt-5 rounded-xl border border-gray-100 bg-gray-50 p-4 text-center">
        {qrCode && <img className="mx-auto h-52 w-52 max-w-full bg-white p-2" alt="Authenticator enrollment QR code" src={qrCode.startsWith('data:') ? qrCode : 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(qrCode)} />}
        <p className="mt-3 text-xs font-semibold uppercase tracking-wide text-gray-500">Manual setup key</p>
        <p className="mt-1 break-all font-mono text-sm font-semibold text-[#191c24]">{secret || 'Loading authenticator key…'}</p>
      </div>}
      <form onSubmit={verify} className="mt-5 space-y-3">
        <label className="block text-sm font-semibold text-[#191c24]">Six-digit authenticator code
          <input className="mt-2 w-full rounded-lg border border-gray-200 px-4 py-3 text-center text-xl tracking-[0.35em]" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={e=>setCode(e.target.value.replace(/[^0-9]/g,'').slice(0,6))} placeholder="000000" required />
        </label>
        {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
        <button disabled={busy || code.length!==6} className="w-full rounded-lg bg-[#009cff] px-5 py-3 font-semibold text-white disabled:opacity-50">{busy ? 'Verifying…' : mode === 'setup' ? 'Enable two-factor authentication' : 'Verify and continue'}</button>
      </form>
      <p className="mt-4 text-xs leading-5 text-gray-500">This requirement applies to Super Administrators. Other Tidori roles retain their existing sign-in process. Your password remains managed by Supabase Auth.</p>
      <button type="button" onClick={async()=>{await supabase.auth.signOut();navigate('/login',{replace:true});}} className="mt-4 text-sm text-gray-500 underline">Sign out</button>
    </section>
  </main>;
}
