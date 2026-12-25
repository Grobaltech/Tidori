import { supabase, supabaseReady } from './supabase';
import { fallback } from '../data/fallback';
import { site as defaultSite } from '../config/site';

// The database is authoritative once configured. Local sample content is used
// only before the Supabase connection has been configured.
async function read(query, fallbackRows = []) {
  if (!supabaseReady || !supabase) return fallbackRows;
  try {
    const { data, error } = await query;
    if (error) throw error;
    return data || [];
  } catch (err) {
    console.error('Supabase content read failed:', err.message);
    return [];
  }
}

export const getOutreach = () =>
  read(supabase?.from('outreach_projects').select('*').eq('published', true).order('sort_order'), fallback.outreach);

export const getEvents = () =>
  read(supabase?.from('events').select('*').eq('published', true).order('starts_at'), fallback.events);

export const getPosts = () =>
  read(supabase?.from('posts').select('*').eq('published', true).order('published_at', { ascending: false }), fallback.posts);

export const getPost = async (slug) => {
  const posts = await getPosts();
  return posts.find((p) => p.slug === slug) || null;
};

export const getTeam = () =>
  read(supabase?.from('team_members').select('*').eq('published', true).order('sort_order'), fallback.team);

// ---------- Writes (insert-only; protected by RLS) ----------
async function insert(table, row) {
  if (!supabaseReady || !supabase) {
    throw new Error('The form is not connected yet. Please set your Supabase keys.');
  }
  const { error } = await supabase.from(table).insert(row);
  if (error) {
    if (error.code === '23505') return;
    throw new Error('Sorry, something went wrong. Please try again.');
  }
}

export const sendContact = (v) => insert('contact_messages', v);
export const sendVolunteer = (v) => insert('volunteers', v);
export const subscribe = (email) => insert('newsletter_subscribers', { email });
export const sendPledge = (v) => insert('donation_pledges', { ...v, status: 'pledged' });

// ---------- Published website CMS content ----------
export const getSiteContent = async () => {
  if (!supabaseReady || !supabase) return defaultSite;
  try {
    const { data, error } = await supabase.from('site_content')
      .select('content,published').eq('id', 'main').maybeSingle();
    if (error) throw error;
    if (!data?.published || !data.content) return defaultSite;
    return {
      ...defaultSite,
      ...data.content,
      social: { ...defaultSite.social, ...(data.content.social || {}) },
      about: { ...defaultSite.about, ...(data.content.about || {}) },
      locations: Array.isArray(data.content.locations) ? data.content.locations : (defaultSite.locations || []),
    };
  } catch (err) {
    console.error('Published site information could not be loaded:', err.message);
    return defaultSite;
  }
};

const publicRows = async (table, fallbackRows = []) => {
  if (!supabaseReady || !supabase) return fallbackRows;
  try {
    const { data, error } = await supabase.from(table).select('*')
      .eq('published', true).order('sort_order', { ascending: true });
    if (error) throw error;
    return data || [];
  } catch (err) {
    console.error(`Published ${table} could not be loaded:`, err.message);
    return [];
  }
};

export const getHomepageSlides = async () => {
  const rows = await publicRows('homepage_slides', []);
  const now = Date.now();
  return rows.filter(slide =>
    (!slide.starts_at || new Date(slide.starts_at).getTime() <= now) &&
    (!slide.ends_at || new Date(slide.ends_at).getTime() >= now)
  );
};

export const getMinistries = () => publicRows('site_ministries', defaultSite.ministries);
export const getSiteFacts = () => publicRows('site_facts', defaultSite.facts);


// ---------- Public website-wide search index ----------
// Each source is loaded independently: a missing table or transient database
// error must never prevent visitors from searching the remaining public content.
export const getWebsiteSearchIndex = async () => {
  const sources = await Promise.allSettled([
    getPosts(), getEvents(), getMinistries(), getOutreach(), getTeam(), getSiteContent()
  ]);
  const value = (index) => sources[index].status === 'fulfilled' ? sources[index].value || [] : [];
  const [posts, events, ministries, outreach, team, siteContent] = [
    value(0), value(1), value(2), value(3), value(4), value(5)
  ];
  const entries = [];
  const add = (item) => {
    if (!item?.title || !item?.to) return;
    const text = [item.title, item.description, item.content, item.category, item.type]
      .filter(Boolean).join(' ').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    entries.push({ ...item, searchable: text.toLocaleLowerCase() });
  };

  posts.forEach((item) => add({
    title: item.title, description: item.excerpt || item.body, content: item.body,
    type: 'Blog & News', category: item.presentation?.category || 'Articles',
    to: item.slug ? `/blog/${item.slug}` : '/blog'
  }));
  events.forEach((item) => add({
    title: item.title, description: item.description || item.location,
    content: item.location, type: 'Event', category: 'Events', to: '/events'
  }));
  ministries.forEach((item) => add({
    title: item.title, description: item.description || item.text,
    content: item.text, type: 'Ministry', category: 'Ministries',
    to: item.page_url?.startsWith('/') ? item.page_url : '/ministries'
  }));
  outreach.forEach((item) => add({
    title: item.title, description: item.summary || item.description,
    content: item.description, type: 'Outreach', category: 'Community Outreach', to: '/outreach'
  }));
  team.forEach((item) => add({
    title: item.name, description: item.role, type: 'Leadership', category: 'Our Team', to: '/team'
  }));

  const pages = [
    ['/about','About Tidori Ministries','Our mission, vision, values, leadership and Christian community work.','About'],
    ['/outreach','Community Outreach','Community development, charitable service and outreach projects.','Outreach'],
    ['/events','Events & Gatherings','Upcoming church events, Christian gatherings and ministry activities.','Events'],
    ['/blog','Blog & News','Christian articles, devotionals, testimonies and ministry news.','Blog & News'],
    ['/ministries','Our Ministries','Discover the ministries, services and ways to grow in faith and serve.','Ministries'],
    ['/team','Our Leadership Team','Meet the people serving through Tidori Ministries.','Leadership'],
    ['/give','Give & Donations','Support the work, ministry and community outreach of Tidori Ministries.','Giving'],
    ['/bursaries','Bursaries & Scholarships','Education support, bursary programme information and application guidance.','Education'],
    ['/volunteer','Volunteer & Serve','Volunteer opportunities and ways to contribute your time and skills.','Volunteering'],
    ['/contact','Contact Tidori Ministries','Contact details, enquiries, partnerships and prayer requests.','Contact'],
    ['/appointments','Appointments','Request an appointment for pastoral support and ministry guidance.','Appointments'],
    ['/spiritual-mentoring','Guided Live Prayer & Spiritual Mentoring','Urgent crisis alignment calls, critical season breakthrough sessions, executive and diaspora watch retainers, family sanctuary and spiritual mentoring.','Spiritual Support'],
    ['/members','Tidori Connect Community','Connect with the Tidori Ministries community and member services.','Community']
  ];
  pages.forEach(([to,title,description,type]) => add({title,description,type,category:type,to}));
  const mentoring = siteContent?.spiritualMentoring;
  if (mentoring?.enabled !== false && mentoring) {
    const entry = {
      title:mentoring.title || 'Guided Live Prayer & Spiritual Mentoring',
      description:[mentoring.subtitle,mentoring.introduction,mentoring.contactIntro].filter(Boolean).join(' '),
      content:[...(mentoring.highlights || []),...(mentoring.services || []).flatMap(s=>[s.title,s.summary,s.detail])].join(' '),
      type:'Spiritual Support',category:'Spiritual Mentoring',to:'/spiritual-mentoring'
    };
    const existing = entries.find(item=>item.to===entry.to && item.type==='Website Page');
    if (existing) Object.assign(existing, entry);
    else add(entry);
  }
  const seoPages = siteContent?.seo?.pages || {};
  Object.entries(seoPages).forEach(([path,meta]) => {
    if (!meta?.title || !pages.some(([to])=>to===path)) return;
    const existing = entries.find(entry=>entry.to===path && entry.type!=='Blog & News');
    if (existing) {
      existing.title = meta.title;
      if (meta.description) existing.description = meta.description;
      existing.searchable = [existing.title,existing.description,existing.content,existing.category,existing.type].filter(Boolean).join(' ').replace(/<[^>]*>/g,' ').replace(/\\s+/g,' ').toLocaleLowerCase();
    }
  });
  return entries;
};

export const rankWebsiteSearchResults = (items, query) => {
  const terms = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  return items.map((item) => {
    const title = (item.title || '').toLocaleLowerCase();
    const description = (item.description || '').toLocaleLowerCase();
    const content = (item.searchable || '').toLocaleLowerCase();
    const all = terms.every(term => content.includes(term));
    if (!all) return null;
    let score = 0;
    const full = terms.join(' ');
    if (title === full) score += 120;
    else if (title.startsWith(full)) score += 80;
    else if (title.includes(full)) score += 55;
    terms.forEach(term => {
      if (title.includes(term)) score += 18;
      if (description.includes(term)) score += 5;
    });
    return { ...item, score };
  }).filter(Boolean).sort((a,b)=>b.score-a.score || a.title.localeCompare(b.title));
};
