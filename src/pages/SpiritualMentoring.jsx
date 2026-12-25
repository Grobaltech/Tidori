import { useState } from 'react';
import { useAsync } from '../hooks/hooks';
import { getSiteContent } from '../lib/api';
import { Link } from 'react-router-dom';
import { FaClock, FaHands, FaGlobe, FaHome, FaWhatsapp, FaPhoneAlt, FaShieldAlt, FaCheckCircle } from 'react-icons/fa';
import PageHeader from '../components/PageHeader';
import SectionHeader from '../components/SectionHeader';
import { sendContact } from '../lib/api';
import { useDocTitle } from '../hooks/hooks';

const defaultOfferings = [
  { icon: FaClock, title: 'Urgent Crisis Alignment Calls', summary: 'Focused 30-minute live audio prayer and urgent discernment.', detail: 'For moments when a decision or difficult season cannot wait. Request a focused live audio session for prayer and spiritual support.' },
  { icon: FaHands, title: 'Critical Season Breakthrough Sessions', summary: 'Deep-dive guided intercession and spiritual strategy.', detail: 'A dedicated session for prayer, reflection and faith-centred guidance while navigating a significant personal or family season.' },
  { icon: FaGlobe, title: 'Executive & Diaspora Watch Retainer', summary: 'Ongoing priority spiritual covering and monthly alignment.', detail: 'A continuing arrangement for executives, families and people in the diaspora who desire regular prayer support and monthly alignment.' },
  { icon: FaHome, title: 'Family Sanctuary & Foundation Grounding', summary: 'Seasonal and annual spiritual setup, watching and family leadership alignment.', detail: 'Seasonal or annual spiritual support focused on family foundations, prayer and leadership alignment.' },
];
const defaultSteps = [
  {title:'Choose your service',description:'Tell us which kind of prayer or spiritual mentoring support you are seeking.'},
  {title:'Share your request',description:'Send your contact details and a brief description. Please share only what you are comfortable sharing.'},
  {title:'We contact you',description:'Our team will discuss availability, session arrangements and any applicable fees before confirming.'},
  {title:'Connect live',description:'Sessions can be arranged through WhatsApp, Zoom or phone, subject to confirmation.'}
];
const defaultSpiritualContent = {
  enabled:true, eyebrow:'Tidori Ministries Uganda', title:'Guided Live Prayer & Spiritual Mentoring',
  subtitle:'When the Moment Cannot Wait — Finding Clarity in Your Critical Season.',
  introduction:'Receive focused, faith-centred prayer and spiritual guidance through live audio sessions and ongoing ministry support. Serving Uganda, the diaspora and people internationally.',
  panelEyebrow:'A ministry response for critical seasons', panelTitle:'Prayer, discernment and spiritual accompaniment.',
  highlights:['Focused live audio prayer and urgent discernment','Guided intercession and spiritual strategy','Ongoing support for individuals and families','Access from Uganda and across the world'],
  services:defaultOfferings, steps:defaultSteps, processTitle:'A simple, personal way to reach our ministry team',
  contactTitle:'Request prayer support', contactIntro:'This form sends an enquiry to Tidori Ministries. It does not confirm a booking or take payment. We will explain the available arrangements before you commit.',
  ctaTitle:'Need to speak with someone?', ctaText:'Contact Tidori Ministries directly for prayer support and service enquiries.',
  phone:'+256 700 309 066', whatsapp:'256700309066',
  safetyNote:'Spiritual mentoring and prayer are forms of ministry support, not emergency, medical, mental-health or other professional services. If you or someone else is in immediate danger, contact the appropriate local emergency service or qualified professional.'
};

export default function SpiritualMentoring() {
  const { data: siteData } = useAsync(getSiteContent);
  const content = { ...defaultSpiritualContent, ...(siteData?.spiritualMentoring || {}) };
  const offerings = (content.services?.length ? content.services : defaultOfferings).map((item,index) => ({ ...item, icon: [FaClock,FaHands,FaGlobe,FaHome][index] || FaHands }));
  const pageTitle = content.title || 'Guided Live Prayer & Spiritual Mentoring';
  const phone = content.phone || '+256 700 309 066';
  const whatsapp = (content.whatsapp || '256700309066').replace(/[^0-9]/g,'');
  useDocTitle(pageTitle);
  const [form, setForm] = useState({ name: '', email: '', phone: '', country: '', service: offerings[0]?.title || defaultOfferings[0].title, details: '' });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const update = event => setForm(current => ({ ...current, [event.target.name]: event.target.value }));
  const submit = async event => {
    event.preventDefault();
    setBusy(true); setError(''); setNotice('');
    try {
      await sendContact({
        name: form.name.trim(),
        email: form.email.trim(),
        subject: 'Spiritual Mentoring Enquiry — ' + form.service,
        message: [
          'Guided Live Prayer & Spiritual Mentoring enquiry',
          'Service: ' + form.service,
          'Name: ' + form.name.trim(),
          'Email: ' + form.email.trim(),
          'Phone / WhatsApp: ' + form.phone.trim(),
          'Country: ' + form.country.trim(),
          'Request details: ' + form.details.trim(),
        ].join('\n'),
      });
      setNotice('Thank you. Your confidential enquiry has been sent to Tidori Ministries. Our team will contact you to discuss availability and the applicable arrangement.');
      setForm({ name: '', email: '', phone: '', country: '', service: offerings[0].title, details: '' });
    } catch (err) {
      setError(err.message || 'We could not send your enquiry. Please try again or contact us on WhatsApp.');
    } finally { setBusy(false); }
  };

  return <>
    <PageHeader title={pageTitle} />
    <section className="relative isolate overflow-hidden bg-ink py-16 text-white sm:py-24">
      <div className="absolute inset-0 -z-10 bg-[radial-gradient(ellipse_at_top_right,rgba(201,164,78,.28),transparent_48%),linear-gradient(120deg,#111827,#17152d_65%,#29203a)]" />
      <div className="container-page grid items-center gap-10 lg:grid-cols-[1.15fr_.85fr]">
        <div>
          <p className="mb-4 text-sm font-bold uppercase tracking-[.22em] text-gold">{content.eyebrow}</p>
          <h1 className="max-w-3xl text-4xl font-extrabold leading-tight !text-white sm:text-5xl lg:text-6xl">{pageTitle}</h1>
          <p className="mt-5 max-w-2xl text-lg leading-8 text-white/85">{content.subtitle}</p>
          <p className="mt-4 max-w-2xl leading-7 text-white/75">{content.introduction}</p>
          <div className="mt-8 flex flex-wrap gap-3">
            <a href="#make-enquiry" className="btn-custom !border-gold !bg-gold !text-ink hover:!bg-transparent hover:!text-gold">Request Prayer Support</a>
            <a href="#our-services" className="inline-flex items-center border border-white/40 px-5 py-3 font-semibold text-white transition hover:border-gold hover:text-gold">Explore Our Sessions</a>
          </div>
        </div>
        <div className="rounded-2xl border border-gold/50 bg-white/10 p-6 shadow-2xl backdrop-blur-sm sm:p-8">
          <p className="text-sm font-bold uppercase tracking-widest text-gold">{content.panelEyebrow}</p>
          <h2 className="mt-3 text-2xl font-bold !text-white">{content.panelTitle}</h2>
          <ul className="mt-6 space-y-4 text-sm leading-6 text-white/85">
            {content.highlights.map((item,index)=><li key={index} className="flex gap-3"><FaCheckCircle className="mt-1 shrink-0 text-gold" /> {item}</li>)}
          </ul>
        </div>
      </div>
    </section>

    <section id="our-services" className="py-16 sm:py-20">
      <div className="container-page">
        <SectionHeader kicker={content.servicesKicker || "Spiritual Support"} title={content.servicesTitle || "Find the support that speaks to your season"} />
        <p className="mx-auto -mt-6 mb-10 max-w-3xl text-center leading-7 text-gray-600">{content.servicesIntro || "Choose the kind of support you would like to discuss. Our ministry team will contact you to understand your needs, availability and the applicable session or retainer arrangement."}</p>
        <div className="grid gap-6 md:grid-cols-2">
          {offerings.map(({ icon: Icon, title, summary, detail }, index) => <article key={title} className="group flex h-full flex-col border border-gray-200 bg-white p-6 shadow-sm transition duration-300 hover:-translate-y-1 hover:border-gold hover:shadow-xl sm:p-8">
            <div className="mb-5 flex h-14 w-14 items-center justify-center rounded-full bg-[#fbf5e6] text-2xl text-gold transition group-hover:bg-gold group-hover:text-ink"><Icon /></div>
            <p className="mb-2 text-xs font-bold uppercase tracking-widest text-gold">0{index + 1} · Ministry service</p>
            <h2 className="mb-3 text-2xl font-bold text-navy">{title}</h2>
            <p className="mb-3 font-semibold text-gray-700">{summary}</p>
            <p className="flex-1 leading-7 text-gray-600">{detail}</p>
            <a href="#make-enquiry" onClick={() => setForm(current => ({ ...current, service: title }))} className="mt-6 inline-flex items-center font-bold text-navy transition hover:text-gold">Enquire about this service <span className="ml-2" aria-hidden="true">→</span></a>
          </article>)}
        </div>
      </div>
    </section>

    <section className="bg-mist py-16">
      <div className="container-page grid gap-10 lg:grid-cols-2">
        <div>
          <p className="mb-2 font-bold uppercase tracking-widest text-gold">{content.processKicker || "How it works"}</p>
          <h2 className="text-3xl font-bold text-navy sm:text-4xl">{content.processTitle || "A simple, personal way to reach our ministry team"}</h2>
          <div className="mt-7 space-y-5">
            {(content.steps || []).map((step,index) => <div key={index} className="flex gap-4"><span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-ink font-bold text-gold">{String(index+1).padStart(2,'0')}</span><div><h3 className="font-bold text-navy">{step.title}</h3><p className="mt-1 leading-7 text-gray-600">{step.description}</p></div></div>)}
          </div>
        </div>
        <div id="make-enquiry" className="scroll-mt-28 rounded-2xl border border-[#e8dfc5] bg-white p-6 shadow-lg sm:p-8">
          <p className="mb-2 font-bold uppercase tracking-widest text-gold">{content.formKicker || "Start a conversation"}</p>
          <h2 className="text-2xl font-bold text-navy sm:text-3xl">{content.contactTitle}</h2>
          <p className="mt-2 mb-6 text-sm leading-6 text-gray-600">{content.contactIntro}</p>
          <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
            <label className="text-sm font-semibold text-navy">Full name<input className="field mt-1" name="name" value={form.name} onChange={update} required maxLength={120} /></label>
            <label className="text-sm font-semibold text-navy">Email address<input className="field mt-1" type="email" name="email" value={form.email} onChange={update} required maxLength={200} /></label>
            <label className="text-sm font-semibold text-navy">Phone / WhatsApp<input className="field mt-1" type="tel" name="phone" value={form.phone} onChange={update} required maxLength={40} /></label>
            <label className="text-sm font-semibold text-navy">Country<input className="field mt-1" name="country" value={form.country} onChange={update} maxLength={100} placeholder="e.g. Uganda" /></label>
            <label className="text-sm font-semibold text-navy sm:col-span-2">Service of interest<select className="field mt-1" name="service" value={form.service} onChange={update}>{offerings.map(item => <option key={item.title} value={item.title}>{item.title}</option>)}</select></label>
            <label className="text-sm font-semibold text-navy sm:col-span-2">How may we support you?<textarea className="field mt-1 min-h-28" name="details" value={form.details} onChange={update} maxLength={3000} placeholder="Briefly describe the support you are requesting. Please avoid sharing highly sensitive personal information." /></label>
            {error && <p role="alert" className="sm:col-span-2 text-sm text-red-700">{error}</p>}
            {notice && <p role="status" className="sm:col-span-2 rounded-lg bg-green-50 p-4 text-sm text-green-800">{notice}</p>}
            <div className="sm:col-span-2"><button type="submit" disabled={busy} className="btn-custom disabled:cursor-not-allowed disabled:opacity-60">{busy ? 'Sending enquiry…' : 'Send confidential enquiry'}</button></div>
          </form>
          <p className="mt-5 border-t border-gray-100 pt-4 text-xs leading-5 text-gray-500"><FaShieldAlt className="mr-1 inline text-gold" /> Please share only information needed for us to respond. Enquiries are handled by authorised ministry personnel.</p>
        </div>
      </div>
    </section>

    <section className="bg-ink py-12 text-center text-white">
      <div className="container-page">
        <h2 className="text-2xl font-bold !text-white sm:text-3xl">{content.ctaTitle}</h2>
        <p className="mt-2 text-white/75">{content.ctaText}</p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <a href={`https://wa.me/${whatsapp}`} target="_blank" rel="noreferrer" className="btn-custom !border-gold !bg-gold !text-ink"><FaWhatsapp className="mr-2 inline" /> WhatsApp the Ministry</a>
          <a href={`tel:${phone.replace(/[^+0-9]/g, "")}`} className="inline-flex items-center border border-white/40 px-5 py-3 font-semibold text-white hover:border-gold hover:text-gold"><FaPhoneAlt className="mr-2" /> {phone}</a>
          <Link to="/contact" className="inline-flex items-center px-5 py-3 font-semibold text-white hover:text-gold">Contact page →</Link>
        </div>
      </div>
    </section>
    <section className="container-page py-6 text-xs leading-5 text-gray-500">
      {content.safetyNote || "Spiritual mentoring and prayer are forms of ministry support, not emergency, medical, mental-health or other professional services. If you or someone else is in immediate danger, contact the appropriate local emergency service or qualified professional."}
    </section>
  </>;
}
