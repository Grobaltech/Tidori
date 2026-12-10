import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { FaBell, FaCheckCircle, FaExclamationTriangle, FaRedoAlt } from 'react-icons/fa';

export default function DirectorNotificationsPage({ role }) {
  const [settings, setSettings] = useState({ recipient_name: '', recipient_phone: '', application_notifications_enabled: true, appointment_notifications_enabled: true, financial_notifications_enabled: true });
  const [history, setHistory] = useState([]);
  const [securityAudit, setSecurityAudit] = useState([]);
  const [smsConfigured, setSmsConfigured] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [retrying, setRetrying] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const request = useCallback(async (method = 'GET', body) => {
    const { data, error: sessionError } = await supabase.auth.getSession();
    if (sessionError) throw sessionError;
    const token = data.session?.access_token;
    if (!token) throw new Error('Your session has expired. Sign in again.');
    const response = await fetch('/api/admin/director-notifications', {
      method,
      headers: { authorization: 'Bearer ' + token, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      cache: 'no-store',
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || 'Could not complete the request.');
    return payload;
  }, []);

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const data = await request();
      if (data.settings) setSettings(data.settings);
      setHistory(data.history || []);
      setSecurityAudit(data.securityAudit || []);
      setSmsConfigured(data.smsConfigured === true);
    } catch (e) { setError(e.message); }
    finally { setLoading(false); }
  }, [request]);

  useEffect(() => { if (role === 'super_admin') load(); }, [role, load]);

  const save = async (e) => {
    e.preventDefault(); setSaving(true); setError(''); setNotice('');
    try {
      const data = await request('POST', settings);
      setSettings(data.settings || settings);
      setNotice('Director notification settings saved.');
      await load();
    } catch (e) { setError(e.message); }
    finally { setSaving(false); }
  };

  const retry = async (id) => {
    setRetrying(id); setError(''); setNotice('');
    try { await request('POST', { action: 'retry', id }); setNotice('Notification retry submitted.'); await load(); }
    catch (e) { setError(e.message); }
    finally { setRetrying(''); }
  };

  if (role !== 'super_admin') return null;
  return <section className="admin-card overflow-hidden">
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 px-5 py-4">
      <div className="flex items-center gap-2"><FaBell className="text-lg text-[#009cff]" /><div><h2 className="admin-section-title">Director Notifications</h2><p className="admin-muted mt-1">SMS alerts for bursary applications, appointment requests and financial activity across Tidori</p></div></div>
      <span className="admin-pill">{smsConfigured ? 'SMSUG configured' : 'SMSUG configuration required'}</span>
    </div>
    {loading ? <p className="p-5 text-sm text-gray-500">Loading notification settings…</p> : <>
      <form onSubmit={save} className="space-y-4 p-5">
        <div className="rounded-lg border border-blue-100 bg-blue-50/50 p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">Automatic notification recipient</p>
          {settings.recipient_user_id ? <>
            <strong className="mt-1 block text-base text-[#191c24]">{settings.recipient_name}</strong>
            <p className="mt-1 text-sm text-gray-600">{settings.membership_position || 'Director'} · {settings.recipient_phone || 'No phone number on profile'}</p>
          </> : <p className="mt-1 text-sm font-semibold text-amber-800">No active member is currently assigned the Director membership position.</p>}
          <p className="mt-2 text-xs leading-5 text-gray-500">The recipient is resolved from the member's Director membership position and profile phone number. Change the position under Users; do not enter a separate SMS number here.</p>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="flex items-start gap-3 rounded-lg bg-gray-50 p-4"><input type="checkbox" className="mt-1" checked={settings.application_notifications_enabled === true} onChange={e=>setSettings(s=>({...s,application_notifications_enabled:e.target.checked}))}/><span><strong className="block text-sm text-[#191c24]">New application alerts</strong><span className="mt-1 block text-xs leading-5 text-gray-500">Send an alert after a bursary application is successfully submitted.</span></span></label>
          <label className="flex items-start gap-3 rounded-lg bg-gray-50 p-4"><input type="checkbox" className="mt-1" checked={settings.appointment_notifications_enabled === true} onChange={e=>setSettings(s=>({...s,appointment_notifications_enabled:e.target.checked}))}/><span><strong className="block text-sm text-[#191c24]">Appointment alerts</strong><span className="mt-1 block text-xs leading-5 text-gray-500">Send an alert whenever a new pastor appointment is requested.</span></span></label>
          <label className="flex items-start gap-3 rounded-lg bg-gray-50 p-4"><input type="checkbox" className="mt-1" checked={settings.financial_notifications_enabled === true} onChange={e=>setSettings(s=>({...s,financial_notifications_enabled:e.target.checked}))}/><span><strong className="block text-sm text-[#191c24]">Financial transaction alerts</strong><span className="mt-1 block text-xs leading-5 text-gray-500">Send alerts for verified payments, failed payments and reversals.</span></span></label>
        </div>
        <p className="text-xs leading-5 text-gray-500">Alerts use the existing SMSUG production connection and follow the global SMS enable/disable setting. No test message is sent when you save.</p>
        {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
        {notice && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</p>}
        <button disabled={saving} className="rounded-lg bg-[#009cff] px-5 py-3 text-sm font-semibold text-white disabled:opacity-50">{saving ? 'Saving…' : 'Save notification preferences'}</button>
      </form>
      <div className="border-t border-gray-100 px-5 py-4">
        <div className="mb-3 flex items-center justify-between gap-3"><div><h3 className="text-sm font-bold text-[#191c24]">Notification delivery history</h3><p className="text-xs text-gray-500">Most recent 50 alerts, including failed deliveries</p></div><button type="button" onClick={load} className="text-sm font-semibold text-[#009cff]">Refresh</button></div>
        {!history.length ? <p className="rounded-lg bg-gray-50 p-4 text-sm text-gray-500">No Director notifications have been generated yet.</p> : <div className="space-y-3">{history.map(item=><article key={item.id} className="rounded-lg border border-gray-100 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2"><strong className="text-sm text-[#191c24]">{String(item.event_type || '').replaceAll('_',' ')}</strong><span className={'rounded-full px-2 py-1 text-xs font-semibold '+(item.status==='sent'?'bg-emerald-50 text-emerald-700':item.status==='failed'?'bg-red-50 text-red-700':'bg-amber-50 text-amber-800')}>{item.status}</span></div>
          <p className="mt-2 text-sm leading-6 text-gray-700">{item.message}</p>
          <p className="mt-2 text-xs text-gray-400">{item.recipient_phone} · {item.created_at ? new Date(item.created_at).toLocaleString() : '—'} · Attempts: {item.attempts || 0}</p>
          {item.last_error && <p className="mt-2 flex items-start gap-2 text-xs text-red-700"><FaExclamationTriangle className="mt-0.5 shrink-0"/>{item.last_error}</p>}
          {item.status === 'failed' && <button type="button" onClick={()=>retry(item.id)} disabled={retrying===item.id} className="mt-3 inline-flex items-center gap-2 rounded border border-gray-200 px-3 py-2 text-xs font-semibold text-[#191c24] disabled:opacity-50"><FaRedoAlt className={retrying===item.id?'animate-spin':''}/>{retrying===item.id?'Retrying…':'Retry delivery'}</button>}
          {item.status === 'sent' && <span className="mt-2 inline-flex items-center gap-1 text-xs text-emerald-700"><FaCheckCircle/> Submitted to SMSUG</span>}
        </article>)}</div>}
      </div>
      <div className="border-t border-gray-100 px-5 py-4">
        <div className="mb-3"><h3 className="text-sm font-bold text-[#191c24]">Security audit trail</h3><p className="text-xs text-gray-500">Recent invitation, password-recovery and phone-verification events. Verification codes and secrets are never displayed.</p></div>
        {!securityAudit.length ? <p className="rounded-lg bg-gray-50 p-4 text-sm text-gray-500">No security events have been recorded yet.</p> : <div className="space-y-2">{securityAudit.map(item=><div key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-gray-100 p-3">
          <div><strong className="block text-sm capitalize text-[#191c24]">{String(item.event_type || '').replaceAll('_',' ')}</strong><span className="mt-1 block text-xs text-gray-500">{item.subject_user_id ? 'Account: ' + item.subject_user_id : item.application_id ? 'Application: ' + item.application_id : 'Platform event'} · {item.created_at ? new Date(item.created_at).toLocaleString() : '—'}</span></div>
          <span className={'rounded-full px-2 py-1 text-xs font-semibold '+(item.outcome==='success'?'bg-emerald-50 text-emerald-700':item.outcome==='failure'?'bg-red-50 text-red-700':'bg-amber-50 text-amber-800')}>{item.outcome}</span>
        </div>)}</div>}
      </div>
    </>}
  </section>;
}
