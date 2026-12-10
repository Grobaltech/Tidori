import PageHeader from '../components/PageHeader';
import SectionHeader from '../components/SectionHeader';
import PostCard from '../components/PostCard';
import Loading from '../components/Loading';
import { useAsync } from '../hooks/hooks';
import { getPosts } from '../lib/api';
import Seo from '../components/Seo';

export default function Blog() {
  const { data, loading } = useAsync(getPosts);
  return (
    <>
      <Seo
        title="Christian Articles, Devotionals & Ministry News | Tidori Ministries Uganda"
        description="Read Christian devotionals, Bible reflections, ministry news, testimonies and community stories from Tidori Ministries in Uganda. Explore faith resources and ways to serve."
        path="/blog"
        breadcrumbs={[{ name: "Home", url: "/" }, { name: "Blog & News", url: "/blog" }]}
      />
      <PageHeader title="Blog & News" />
      <section className="py-11">
        <div className="container-page">
          <nav aria-label="Breadcrumb" className="mb-6 text-sm text-ink/65">
            <a href="/" className="transition hover:text-gold">Home</a>
            <span aria-hidden="true" className="mx-2">/</span>
            <span aria-current="page" className="font-semibold text-ink">Blog &amp; News</span>
          </nav>
          <SectionHeader kicker="Latest Posts" title="Devotionals and church news" />
          {loading ? <Loading /> : (
            <div className="grid gap-8 md:grid-cols-2 lg:grid-cols-3">
              {data.map((p) => <PostCard key={p.id} post={p} />)}
            </div>
          )}
        </div>
      </section>
    </>
  );
}
