import { useMemo } from 'react';

const GSM_BASIC = new Set(Array.from("@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞ\u001bÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà"));
const GSM_EXTENSION = new Set(Array.from("^{}\\\\[~]|€"));

function analyseSms(text) {
  let septets = 0;
  let gsm = true;
  for (const character of Array.from(text)) {
    if (GSM_BASIC.has(character)) septets += 1;
    else if (GSM_EXTENSION.has(character)) septets += 2;
    else { gsm = false; break; }
  }
  if (gsm) {
    const segments = septets === 0 ? 0 : septets <= 160 ? 1 : Math.ceil(septets / 153);
    return { encoding: 'GSM-7', units: septets, unitLabel: 'septets', singleLimit: 160, multipartLimit: 153, segments };
  }
  const units = text.length; // SMS UCS-2 billing uses UTF-16 code units; supplementary characters occupy two.
  const segments = units === 0 ? 0 : units <= 70 ? 1 : Math.ceil(units / 67);
  return { encoding: 'Unicode (UCS-2)', units, unitLabel: 'characters / code units', singleLimit: 70, multipartLimit: 67, segments };
}

export default function SmsCharacterCalculator({ message = '', recipientCount = 0, ratesPerSms = {}, currency = 'UGX' }) {
  const result = useMemo(() => analyseSms(message), [message]);
  const recipients = Number(recipientCount) || 0;
  const totalSegments = result.segments * recipients;
  const rates = Object.values(ratesPerSms).filter(value => value !== null && value !== undefined && value !== '').map(Number).filter(value => Number.isFinite(value) && value >= 0);
  const minRate = rates.length ? Math.min(...rates) : null;
  const maxRate = rates.length ? Math.max(...rates) : null;
  const money = value => currency + ' ' + Number(value).toLocaleString(undefined, { maximumFractionDigits: 2 });

  return <section className="rounded-xl border border-slate-200 bg-white p-4" aria-live="polite">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div><h4 className="text-sm font-semibold text-[#191c24]">SMS character &amp; cost calculator</h4><p className="mt-1 text-xs text-gray-500">Updates as you type. Estimates message parts using standard SMS encoding limits.</p></div>
      <span className={'rounded-full px-2.5 py-1 text-xs font-semibold ' + (result.encoding === 'GSM-7' ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-800')}>{result.encoding}</span>
    </div>
    <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
      <div className="rounded-lg bg-gray-50 p-3"><p className="text-xs text-gray-500">Message units</p><p className="mt-1 text-xl font-bold text-[#191c24]">{result.units}</p><p className="text-[11px] text-gray-400">{result.unitLabel}</p></div>
      <div className="rounded-lg bg-gray-50 p-3"><p className="text-xs text-gray-500">SMS parts / recipient</p><p className="mt-1 text-xl font-bold text-[#191c24]">{result.segments}</p><p className="text-[11px] text-gray-400">{result.segments > 1 ? result.multipartLimit : result.singleLimit} unit limit</p></div>
      <div className="rounded-lg bg-gray-50 p-3"><p className="text-xs text-gray-500">Recipients</p><p className="mt-1 text-xl font-bold text-[#191c24]">{recipients.toLocaleString()}</p><p className="text-[11px] text-gray-400">Eligible opted-in members</p></div>
      <div className="rounded-lg bg-blue-50 p-3"><p className="text-xs text-blue-700">Total SMS parts</p><p className="mt-1 text-xl font-bold text-blue-900">{totalSegments.toLocaleString()}</p><p className="text-[11px] text-blue-700">Estimated campaign volume</p></div>
    </div>
    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-gray-500">
      <span>{result.encoding === 'GSM-7' ? 'GSM-7: 160 units for one SMS, then 153 per joined part.' : 'Unicode: 70 UTF-16 units for one SMS, then 67 per joined part.'}</span>
      <span>{message.length.toLocaleString()} typed characters</span>
    </div>
    {totalSegments > 0 && minRate !== null && <div className="mt-3 rounded-lg border border-blue-100 bg-blue-50/60 p-3">
      <p className="text-xs font-semibold text-blue-900">Indicative campaign cost range</p>
      <p className="mt-1 text-sm font-bold text-[#191c24]">{money(totalSegments * minRate)} – {money(totalSegments * maxRate)}</p>
      <p className="mt-1 text-[11px] leading-4 text-gray-500">Uses the lowest and highest configured per-SMS network rates. Actual cost depends on each recipient’s network and the provider’s final billing; this is an estimate, not a quote.</p>
    </div>}
    {!message.trim() && <p className="mt-3 text-xs text-gray-400">Enter a message to calculate its encoding, SMS parts and estimated campaign volume.</p>}
  </section>;
}
