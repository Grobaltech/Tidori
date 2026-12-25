import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { FaSearch, FaTimes, FaArrowRight } from 'react-icons/fa';
import { getWebsiteSearchIndex, rankWebsiteSearchResults } from '../lib/api';

const popular = ['Prayer', 'Bursaries', 'Donations', 'Appointments', 'Spiritual Mentoring'];

export default function SearchPanel({ open, onClose }) {
  const [query, setQuery] = useState('');
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const inputRef = useRef(null);
  const navigate = useNavigate();

  useEffect(() => {
    if (!open) return;
    setQuery('');
    inputRef.current?.focus();
    if (loaded) return;
    let active = true;
    setLoading(true);
    getWebsiteSearchIndex().then((index) => {
      if (active) { setItems(index); setLoaded(true); }
    }).catch((error) => {
      console.error('Website search index could not load:', error);
      if (active) setItems([]);
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [open, loaded]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (event) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, onClose]);

  const results = useMemo(() => rankWebsiteSearchResults(items, query).slice(0, 6), [items, query]);
  const submit = (event) => {
    event.preventDefault();
    if (!query.trim()) return;
    navigate(`/search?q=${encodeURIComponent(query.trim())}`);
    onClose();
  };
  if (!open) return null;

  return (
    <div className="absolute left-0 top-full z-50 w-full border-t border-white/10 bg-ink shadow-2xl" role="search">
      <div className="container-page py-5">
        <form onSubmit={submit} className="flex items-center gap-3 border-b border-white/30 pb-3">
          <FaSearch className="shrink-0 text-gold" />
          <input ref={inputRef} type="search" value={query} onChange={event=>setQuery(event.target.value)}
            placeholder="Search ministries, prayer, events, bursaries..." aria-label="Search the Tidori Ministries website"
            className="w-full bg-transparent py-2 text-white outline-none placeholder:text-white/50" />
          {query.trim() && <button type="submit" className="rounded bg-gold px-3 py-2 text-xs font-bold text-ink">Search</button>}
          <button type="button" onClick={onClose} aria-label="Close search" className="p-2 text-white hover:text-gold"><FaTimes /></button>
        </form>
        <div className="max-h-[55vh] overflow-y-auto pt-3">
          {!query.trim() && <div className="py-3"><p className="mb-3 text-sm text-white/60">Popular searches</p><div className="flex flex-wrap gap-2">{popular.map(term=><button key={term} type="button" onClick={()=>setQuery(term)} className="rounded-full border border-white/20 px-3 py-1.5 text-xs text-white/80 transition hover:border-gold hover:text-gold">{term}</button>)}</div></div>}
          {loading && <p className="py-3 text-sm text-white/70">Searching published website content...</p>}
          {query.trim() && !loading && results.length===0 && <p className="py-3 text-sm text-white/70">No matching results. Try another keyword or view the full search page.</p>}
          {results.map((item,index)=><Link key={`${item.type}-${item.title}-${index}`} to={item.to} onClick={onClose}
            className="group flex items-center justify-between gap-4 border-b border-white/10 px-2 py-3 text-white transition-colors hover:bg-white/5">
            <span className="min-w-0"><span className="block truncate font-semibold group-hover:text-gold">{item.title}</span><span className="mt-1 block truncate text-sm text-white/60">{item.description}</span></span>
            <span className="flex shrink-0 items-center gap-3 text-xs text-gold">{item.category || item.type}<FaArrowRight /></span>
          </Link>)}
          {query.trim() && <button type="button" onClick={submit} className="mt-3 inline-flex items-center gap-2 px-2 py-2 text-sm font-semibold text-gold hover:text-white">View all search results <FaArrowRight /></button>}
        </div>
      </div>
    </div>
  );
}
