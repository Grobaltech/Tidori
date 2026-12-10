import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import SmsCharacterCalculator from './SmsCharacterCalculator';

export default function SMSCenterPage({ role }) {
  const [message, setMessage] = useState('');
  const [testPhone, setTestPhone] = useState('');
  const [membershipPosition, setMembershipPosition] = useState('all');
  const [overview, setOverview] = useState(null);
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [refreshingBalance, setRefreshingBalance] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const request = useCallback(async (method = 'GET', body, query = '') => {
    const { data, error: sessionError } = await supabase.auth.getSession();
    if (sessionError) throw sessionError;
    const token = data.session?.access_token;
    if (!token) throw new Error('Your session has expired. Sign in again.');
    const response = await fetch('/api/admin/sms' + query, {
      method,
      headers: { authorization: 'Bearer ' + token, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      cache: 'no-store',
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const missing = Array.isArray(payload.missing) ? ' Missing Worker secrets: ' + payload.missing.join(', ') + '.' : '';
      throw new Error((payload.error || 'SMS request failed.') + missing);
    }
    return payload;
  }, []);

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const data = await request('GET');
      setOverview(data);
      setHistory(data.history || []);
    } catch (err) { setError(err.message || 'Could not load SMS Centre.'); }
    finally { setLoading(false); }
  }, [request]);

  const refreshBalance = useCallback(async () => {
    setRefreshingBalance(true);
    setError('');
    try {
      const data = await request('GET', undefined, '?view=balance');
      setOverview(current => ({ ...(current || {}), ...data, balanceError: null }));
    } catch (err) {
      setError(err.message || 'Could not refresh SMSUG wallet balance.');
    } finally {
      setRefreshingBalance(false);
    }
  }, [request]);

  useEffect(() => { if (['admin', 'super_admin'].includes(role)) load(); }, [role, load]);

  const selectedRecipientCount = membershipPosition === 'all'
    ? (overview?.optedInRecipients || 0)
    : (overview?.membershipPositionCounts?.[membershipPosition] || 0);

  const send = async (event, testOnly = false) => {
    event?.preventDefault();
    const cleanMessage = message.trim();
    if (!cleanMessage) return;
    const cleanTestPhone = testPhone.trim();
    if (testOnly && !cleanTestPhone) {
      setError('Enter the Ugandan mobile number to receive the test SMS.');
      return;
    }
    if (!testOnly && !selectedRecipientCount) {
      setError('There are no opted-in members or leaders with valid Ugandan mobile numbers.');
      return;
    }
    const target = testOnly ? cleanTestPhone : selectedRecipientCount + ' opted-in ' + (membershipPosition === 'all' ? 'Tidori members and leaders' : membershipPosition + ' members');
    const confirmed = window.confirm('Send this ' + (testOnly ? 'test SMS to ' : 'campaign to ') + target + '? This will use your SMSUG wallet balance.');
    if (!confirmed) return;
    setSending(true); setError(''); setNotice('');
    try {
      const result = await request('POST', { message: cleanMessage, ...(testOnly ? { testPhone: cleanTestPhone } : { membershipPosition }) });
      setNotice(result.message || (testOnly ? 'Test SMS processed.' : 'SMS campaign processed.'));
      if (testOnly) setTestPhone('');
      else setMessage('');
      await load();
    } catch (err) { setError(err.message || 'The SMS could not be sent.'); }
    finally { setSending(false); }
  };

  if (role !== 'admin' && role !== 'super_admin') return <section className="admin-card p-5 text-sm text-gray-600">Only Tidori administrators can access SMS campaigns.</section>;

  return <div className="space-y-5">
    <section className="admin-card overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 px-5 py-4">
        <div><h2 className="admin-section-title">SMS Centre</h2><p className="admin-muted mt-1">Send important ministry announcements to members who have explicitly opted in.</p></div>
        <span className={`admin-pill ${overview?.configured ? 'text-emerald-700' : 'text-amber-700'}`}>{loading ? 'Checking…' : overview?.configured ? 'SMSUG connected' : 'Provider setup required'}</span>
      </div>
      <div className="grid gap-3 p-5 sm:grid-cols-3">
        <div className="rounded-xl bg-gray-50 p-4"><p className="text-xs text-gray-500">Eligible recipients</p><p className="mt-1 text-2xl font-bold text-[#191c24]">{loading ? '—' : selectedRecipientCount.toLocaleString()}</p><p className="mt-1 text-xs text-gray-500">Active members and leaders with SMS consent</p></div>
        <div className="rounded-xl bg-gray-50 p-4"><p className="text-xs text-gray-500">Environment</p><p className="mt-1 text-lg font-bold capitalize text-[#191c24]">Production (Live)</p><p className="mt-1 text-xs text-gray-500">SMSUG production wallet</p>{overview?.supabaseProjectRef && <p className="mt-1 text-[11px] text-gray-400">Database: {overview.supabaseProjectRef}</p>}</div>
        <div className="rounded-xl bg-gray-50 p-4">
          <div className="flex items-center justify-between gap-2"><p className="text-xs text-gray-500">SMSUG wallet balance</p><button type="button" onClick={refreshBalance} disabled={refreshingBalance || loading || !overview?.configured} className="text-xs font-semibold text-[#008bd8] disabled:opacity-50">{refreshingBalance ? 'Refreshing…' : 'Refresh balance'}</button></div>
          <p className="mt-1 text-2xl font-bold text-[#191c24]">{overview?.balance == null ? '—' : (overview.balanceCurrency || 'UGX') + ' ' + Number(overview.balance).toLocaleString()}</p>
          <p className="mt-1 text-xs text-gray-500">{overview?.balanceError ? 'Could not refresh balance' : overview?.balanceUpdatedAt ? 'Updated ' + new Date(overview.balanceUpdatedAt).toLocaleTimeString() : 'Live provider balance'}</p>
          <div className="mt-3 grid grid-cols-3 gap-2 border-t border-gray-200 pt-3">
            {['mtn', 'airtel', 'others'].map(network => <div key={network}><p className="text-[10px] uppercase tracking-wide text-gray-400">{network}</p><p className="mt-0.5 text-sm font-semibold text-[#191c24]">{overview?.ratesPerSms?.[network] == null ? '—' : (overview.balanceCurrency || 'UGX') + ' ' + Number(overview.ratesPerSms[network]).toLocaleString()}</p><p className="text-[10px] text-gray-400">per SMS</p></div>)}
          </div>
        </div>
      </div>
      {overview?.supabaseProjectRef && overview.supabaseProjectRef !== "yrsywklfharhkllrfdun" && !loading && <div className="mx-5 mb-5 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800"><strong>Incorrect backend connection.</strong><p className="mt-1">This Worker is connected to Supabase project {overview.supabaseProjectRef}, not the Tidori Ministries project. SMS operations must use yrsywklfharhkllrfdun.</p></div>}
      {!overview?.configured && !loading && <div className="mx-5 mb-5 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
        <strong>Complete the Cloudflare Worker configuration.</strong>
        <p className="mt-1">Add SMSUG_API_KEY as a Cloudflare Worker secret. SMSUG uses the production API and the default SMSUG sender name.</p>
      </div>}
      {!overview?.smsEnabled && !loading && <div className="mx-5 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">SMS sending is currently disabled. A Super Admin must enable it under Settings → SMS configuration before a test or campaign can be sent.</div>}
      <form onSubmit={event => send(event, false)} className="space-y-4 border-t border-gray-100 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold text-[#191c24]">Compose announcement</h3><span className="text-xs text-gray-400">{message.length}/1,000 characters</span></div>
        <SmsCharacterCalculator message={message} recipientCount={selectedRecipientCount} ratesPerSms={overview?.ratesPerSms || {}} currency={overview?.balanceCurrency || 'UGX'} />
        <label className="block text-sm font-semibold text-[#191c24]">Recipient group
          <select className="field mt-2 w-full" value={membershipPosition} onChange={event => setMembershipPosition(event.target.value)}>
            <option value="all">All opted-in members and leaders</option>
            {(overview?.membershipPositions || []).map(position => <option key={position} value={position}>{position}</option>)}
          </select>
          <span className="mt-1 block text-xs font-normal text-gray-500">Groups are read from the membership position assigned to each member profile. Only active members and leaders who opted in to SMS are included.</span>
        </label>
        <label className="block text-sm font-semibold text-[#191c24]">Message
          <textarea className="field mt-2 min-h-36 w-full" rows="5" maxLength={1000} value={message} onChange={event => setMessage(event.target.value)} placeholder="Write a clear ministry announcement..." />
        </label>
        <div className="rounded-lg border border-blue-100 bg-blue-50 p-3 text-sm text-blue-900">
          <strong>Send a one-number test first</strong>
          <p className="mt-1">Enter your own Ugandan mobile number. The test sends to this number only and does not require a member profile or SMS opt-in.</p>
          <div className="mt-3 flex flex-col gap-2 sm:flex-row">
            <input className="field min-w-0 flex-1" type="tel" inputMode="tel" value={testPhone} onChange={event => setTestPhone(event.target.value)} placeholder="07XXXXXXXX or +2567XXXXXXXX" aria-label="Test recipient phone number" />
            <button type="button" onClick={() => send(null, true)} disabled={sending || loading || !overview?.configured || !overview?.smsEnabled || !message.trim() || !testPhone.trim()} className="rounded-lg border border-blue-300 bg-white px-4 py-2 text-sm font-semibold text-blue-900 disabled:opacity-50">{sending ? 'Sending…' : 'Send test SMS'}</button>
          </div>
        </div>
        <div className="rounded-lg bg-gray-50 p-3 text-sm text-gray-700">Campaign audience is restricted to the selected membership position, or all active members and leaders, who have enabled SMS updates. Only valid Ugandan mobile numbers are included. A maximum of 500 unique recipients is processed per campaign. SMSUG acceptance is not the same as handset delivery; final statuses are refreshed from delivery reports. Use the test button above before sending a campaign.</div>
        {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
        {notice && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</p>}
        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={sending || loading || !overview?.configured || !overview?.smsEnabled || !selectedRecipientCount || !message.trim()} className="rounded-lg bg-[#009cff] px-5 py-3 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50">{sending ? 'Sending campaign…' : 'Send SMS announcement'}</button>
          <button type="button" onClick={load} disabled={loading || sending || refreshingBalance} className="rounded-lg border border-gray-200 px-4 py-3 text-sm font-semibold text-[#191c24] disabled:opacity-50">Refresh SMS Centre</button>
        </div>
      </form>
    </section>

    <section className="admin-card overflow-hidden">
      <div className="border-b border-gray-100 px-5 py-4"><h2 className="admin-section-title">Recent SMS activity</h2><p className="admin-muted mt-1">Per-recipient delivery submissions and provider responses.</p></div>
      {loading ? <p className="p-5 text-sm text-gray-500">Loading SMS history…</p> : !history.length ? <p className="p-5 text-sm text-gray-500">No SMS messages have been sent yet.</p> :
        <div className="overflow-x-auto"><table className="w-full min-w-[720px] text-left text-sm">
          <thead className="bg-gray-50 text-xs uppercase text-gray-500"><tr><th className="px-4 py-3">Date</th><th className="px-4 py-3">Recipient</th><th className="px-4 py-3">Message</th><th className="px-4 py-3">Provider status</th><th className="px-4 py-3">Delivery report</th><th className="px-4 py-3">Status</th></tr></thead>
          <tbody>{history.map(row => <tr key={row.id} className="border-t border-gray-100 align-top"><td className="whitespace-nowrap px-4 py-3 text-gray-500">{new Date(row.created_at).toLocaleString()}</td><td className="px-4 py-3 font-medium">{row.recipient_phone}</td><td className="max-w-sm px-4 py-3"><p className="line-clamp-3">{row.message}</p>{row.error_message && <p className="mt-1 text-xs text-red-600">{row.error_message}</p>}</td><td className="px-4 py-3 text-gray-500">{row.provider_status || '—'}</td><td className="px-4 py-3"><div className="font-medium text-gray-700">{row.provider_response?.latest_delivery_report?.status || (['delivered','failed','cancelled','rejected','blocked'].includes(String(row.provider_status || '').toLowerCase()) ? row.provider_status : 'Awaiting report')}</div>{row.provider_response?.latest_delivery_report?.created ? <p className="mt-1 whitespace-nowrap text-xs text-gray-400">{new Date(Number(row.provider_response.latest_delivery_report.created) > 1000000000000 ? Number(row.provider_response.latest_delivery_report.created) : Number(row.provider_response.latest_delivery_report.created) * 1000).toLocaleString()}</p> : <p className="mt-1 text-xs text-gray-400">{row.provider_response?.latest_delivery_report ? 'Latest provider report' : 'No delivery report received yet'}</p>}</td><td className="px-4 py-3"><span className={`rounded-full px-2 py-1 text-xs font-semibold ${row.provider_status === 'delivered' ? 'bg-emerald-50 text-emerald-700' : ['failed','cancelled','rejected'].includes(String(row.provider_status || '').toLowerCase()) ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-700'}`}>{row.provider_status || row.status}</span></td></tr>)}</tbody>
        </table></div>}
    </section>
  </div>;
}
