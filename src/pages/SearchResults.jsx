import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { FaSearch, FaArrowRight, FaChevronLeft, FaChevronRight } from 'react-icons/fa';
import PageHeader from '../components/PageHeader';
import Seo from '../components/Seo';
import Loading from '../components/Loading';
import { getWebsiteSearchIndex, rankWebsiteSearchResults } from '../lib/api';

const PAGE_SIZE = 10;
const popular = ['Prayer', 'Bursaries', 'Donations', 'Appointments', 'Spiritual Mentoring'];

export default function SearchResults() {
  const [params, setParams] = useSearchParams();
  const query = params.get('q') || '';
  const [input, setInput] = useState(query);
  const [category, setCategory] = useState('All');
  const [page, setPage] = useState(1);
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => { setInput(query); setPage(1); }, [query]);
  useEffect(() => {
    let active = true;
    setLoading(true);
    getWebsiteSearchIndex().then(index => { if(active) setItems(index); })
      .catch(error => console.error('Search index could not be loaded:',error))
      .finally(()=>{if(active)setLoading(false);});
    return ()=>{active=false;};
  }, []);

  const ranked = useMemo(()=>rankWebsiteSearchResults(items,query),[items,query]);
  const categories = useMemo(()=>['All',...new Set(ranked.map(item=>item.category||item.type).filter(Boolean))],[ranked]);
  const filtered = useMemo(()=>category==='All'?ranked:ranked.filter(item=>(item.category||item.type)===category),[ranked,category]);
  const totalPages = Math.max(1,Math.ceil(filtered.length/PAGE_SIZE));
  const visible = filtered.slice((page-1)*PAGE_SIZE,page*PAGE_SIZE);
  const submit = event => {event.preventDefault();setCategory('All');setPage(1);setParams(input.trim()?{q:input.trim()}:{});};
  const choosePopular = term => {setInput(term);setCategory('All');setPage(1);setParams({q:term});};

  return <>
    <Seo title={query? `Search results for “${query}” | Tidori Ministries`:'Search Tidori Ministries'} description="Search published Tidori Ministries pages, ministries, events, outreach, articles and services." path="/search" noindex />
    <PageHeader title="Search the Website" />
    <section className="py-11">
      <div className="container-page">
        <nav aria-label="Breadcrumb" className="mb-6 text-sm text-ink/65"><Link to="/" className="transition hover:text-gold">Home</Link><span aria-hidden="true" className="mx-2">/</span><span aria-current="page" className="font-semibold text-ink">Search</span></nav>
        <div className="mx-auto max-w-4xl">
          <div className="mb-8">
            <p className="mb-2 text-sm font-bold uppercase tracking-[.18em] text-gold">Find what you need</p>
            <h2 className="mb-5 text-3xl font-bold text-ink">Search Tidori Ministries</h2>
            <form onSubmit={submit} className="flex flex-col gap-2 sm:flex-row">
              <label className="flex min-w-0 flex-1 items-center gap-3 rounded border border-black/15 bg-white px-4 py-3 focus-within:border-gold"><FaSearch className="shrink-0 text-gold"/><input value={input} onChange={e=>setInput(e.target.value)} placeholder="Try prayer, bursaries, events..." aria-label="Search published website content" className="w-full bg-transparent text-ink outline-none"/></label>
              <button type="submit" className="btn-custom justify-center">Search</button>
            </form>
            {!query && <div className="mt-5"><p className="mb-3 text-sm font-semibold text-ink">Popular searches</p><div className="flex flex-wrap gap-2">{popular.map(term=><button key={term} onClick={()=>choosePopular(term)} className="rounded-full border border-ink/15 px-3 py-1.5 text-sm text-ink transition hover:border-gold hover:text-gold">{term}</button>)}</div></div>}
          </div>
          {query && <div className="mb-5 flex flex-wrap items-end justify-between gap-3"><div><p className="text-sm text-gray-500">Search results for</p><h3 className="text-xl font-bold text-ink">“{query}”</h3><p className="mt-1 text-sm text-gray-500">{loading?'Searching…':`${filtered.length} result${filtered.length===1?'':'s'} found`}</p></div><button onClick={()=>{setInput('');setParams({});setCategory('All');}} className="text-sm font-semibold text-gold hover:text-ink">Clear search</button></div>}
          {loading ? <Loading/> : !query ? <p className="rounded bg-mist p-5 text-sm text-gray-600">Enter a keyword above or choose a popular search to explore the website.</p> : ranked.length===0 ? <div className="rounded bg-mist p-6"><h3 className="font-bold text-ink">No results found</h3><p className="mt-2 text-sm text-gray-600">Try a broader keyword or a different phrase.</p></div> : <>
            <div className="mb-5 flex flex-wrap gap-2" aria-label="Filter search results by category">{categories.map(item=><button key={item} onClick={()=>{setCategory(item);setPage(1);}} className={`rounded-full px-3 py-1.5 text-xs font-semibold transition ${category===item?'bg-ink text-white':'border border-ink/15 text-ink hover:border-gold'}`}>{item}</button>)}</div>
            <div className="divide-y divide-black/10 border-y border-black/10">
              {visible.map((item,index)=><article key={`${item.type}-${item.title}-${index}`} className="py-5"><div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between"><div className="min-w-0"><p className="mb-1 text-xs font-bold uppercase tracking-wider text-gold">{item.category||item.type}</p><h3 className="text-lg font-bold text-ink"><Link to={item.to} className="transition hover:text-gold">{item.title}</Link></h3><p className="mt-2 text-sm leading-6 text-gray-600">{item.description}</p></div><Link to={item.to} aria-label={`Open ${item.title}`} className="inline-flex shrink-0 items-center gap-2 text-sm font-semibold text-gold hover:text-ink">View <FaArrowRight/></Link></div></article>)}
            </div>
            {totalPages>1 && <div className="mt-7 flex items-center justify-between gap-3"><button disabled={page===1} onClick={()=>setPage(v=>Math.max(1,v-1))} className="inline-flex items-center gap-2 rounded border border-ink/15 px-3 py-2 text-sm disabled:opacity-40"><FaChevronLeft/> Previous</button><span className="text-sm text-gray-600">Page {page} of {totalPages}</span><button disabled={page===totalPages} onClick={()=>setPage(v=>Math.min(totalPages,v+1))} className="inline-flex items-center gap-2 rounded border border-ink/15 px-3 py-2 text-sm disabled:opacity-40">Next <FaChevronRight/></button></div>}
          </>}
        </div>
      </div>
    </section>
  </>;
}
