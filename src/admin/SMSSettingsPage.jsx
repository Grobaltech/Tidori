import { useCallback, useEffect, useState } from 'react';
import { FaSms, FaSave, FaSyncAlt } from 'react-icons/fa';
import { supabase } from '../lib/supabase';

export default function SMSSettingsPage({ role }) {
  const [settings, setSettings] = useState({ isEnabled: false, environment: 'production', configured: false, senderIdConfigured: true });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const request = useCallback(async (method = 'GET', body) => {
    const { data, error: sessionError } = await supabase.auth.getSession();
    if (sessionError) throw sessionError;
    const token = data.session?.access_token;
    if (!token) throw new Error('Your session has expired. Sign in again.');
    const response = await fetch('/api/admin/sms-settings', { method, headers: { authorization: 'Bearer ' + token, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), cache: 'no-store' });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || 'Could not load SMS settings.');
    return payload;
  }, []);
  const load = useCallback(async () => { setBusy(true); setError(''); try { const data = await request(); setSettings(current => ({ ...current, ...data })); } catch (err) { setError(err.message || 'Could not load SMS settings.'); } finally { setBusy(false); } }, [request]);
  useEffect(() => { if (role === 'super_admin') load(); }, [role, load]);
  const save = async () => { setBusy(true); setError(''); setNotice(''); try { const data = await request('PATCH', settings); setSettings(current => ({ ...current, ...data })); setNotice(data.message || 'SMS settings saved.'); } catch (err) { setError(err.message || 'Could not save SMS settings.'); } finally { setBusy(false); } };
  return <section className="admin-card overflow-hidden"><div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 px-5 py-4"><div><div className="flex items-center gap-2"><FaSms className="text-lg text-[#009cff]" /><h2 className="admin-section-title">SMS configuration</h2></div><p className="admin-muted mt-1">Operational controls for SMSUG. The API key remains securely stored as a Cloudflare Worker secret.</p></div>{role === 'super_admin' && <span className={'admin-pill ' + (settings.isEnabled ? 'text-emerald-700' : 'text-amber-700')}>{busy ? 'Loading…' : settings.isEnabled ? 'SMS enabled' : 'SMS disabled'}</span>}</div>{role !== 'super_admin' ? <div className="p-5 text-sm text-gray-600">Only the Tidori Super Admin can configure SMS.</div> : <div className="space-y-4 p-5"><div className="grid gap-3 sm:grid-cols-3"><div className="rounded-lg bg-gray-50 p-3"><p className="text-xs text-gray-500">SMSUG API key</p><p className="mt-1 font-semibold text-[#191c24]">{settings.configured ? 'Available in Cloudflare' : 'Not detected'}</p></div><div className="rounded-lg bg-gray-50 p-3"><p className="text-xs text-gray-500">Sender name</p><p className="mt-1 font-semibold text-[#191c24]">SMSUG</p></div><div className="rounded-lg bg-gray-50 p-3"><p className="text-xs text-gray-500">Environment</p><p className="mt-1 font-semibold text-[#191c24]">Production (Live)</p></div></div><label className="flex items-start gap-3 rounded-lg border border-gray-200 p-4"><input type="checkbox" checked={settings.isEnabled === true} onChange={e => setSettings(s => ({ ...s, isEnabled: e.target.checked }))} className="mt-1 h-4 w-4" /><span><strong className="text-sm text-[#191c24]">Enable SMS sending</strong><span className="mt-1 block text-xs leading-5 text-gray-500">When disabled, both test messages and campaigns are blocked by the Worker. Enable only when ready to use the live SMSUG wallet.</span></span></label>{error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}{notice && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</p>}<div className="flex flex-wrap gap-2"><button type="button" onClick={save} disabled={busy} className="inline-flex items-center gap-2 rounded-lg bg-[#009cff] px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50"><FaSave /> Save SMS settings</button><button type="button" onClick={load} disabled={busy} className="inline-flex items-center gap-2 rounded-lg border border-gray-200 px-4 py-2.5 text-sm font-semibold text-[#191c24] disabled:opacity-50"><FaSyncAlt /> Refresh</button></div><p className="text-xs leading-5 text-gray-500">SMSUG runs in production mode. The API key is stored only as a Cloudflare Worker secret. SMSUG is currently the sender name; custom sender IDs are not yet available.</p></div>}</section>;
}
