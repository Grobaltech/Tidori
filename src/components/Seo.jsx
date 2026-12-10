import { useEffect } from 'react';

const ORIGIN = 'https://www.tidoriministries.org';
const ORGANIZATION_ID = `${ORIGIN}/#organization`;
const DEFAULT_IMAGE = `${ORIGIN}/img/grok_1793864104245.jpg`;
const DEFAULT_DESCRIPTION = 'Tidori Ministries (U) Limited is a Christian organisation in Uganda committed to proclaiming the Gospel of Jesus Christ and supporting the spiritual, social and economic transformation of individuals, families and communities.';

function setMeta(selector, attribute, key, content) {
  let element = document.head.querySelector(selector);
  if (!element) {
    element = document.createElement('meta');
    element.setAttribute(attribute, key);
    document.head.appendChild(element);
  }
  element.setAttribute('content', content || '');
}

function setJsonLd(data) {
  let script = document.head.querySelector('#tidori-seo-structured-data');
  if (!script) {
    script = document.createElement('script');
    script.id = 'tidori-seo-structured-data';
    script.type = 'application/ld+json';
    document.head.appendChild(script);
  }
  script.textContent = JSON.stringify(data).replace(/</g, '\\u003c');
}

export default function Seo({
  title = 'Tidori Ministries | Faith, Hope & Service',
  description = DEFAULT_DESCRIPTION,
  path,
  image = DEFAULT_IMAGE,
  noindex = false,
  ogType = 'website',
  structuredData,
  breadcrumbs = [],
}) {
  useEffect(() => {
    const canonicalUrl = new URL(path || window.location.pathname, ORIGIN).toString();
    const cleanTitle = String(title || 'Tidori Ministries').replace(/\s+/g, ' ').trim().slice(0, 70);
    const cleanDescription = String(description || DEFAULT_DESCRIPTION).replace(/\s+/g, ' ').trim().slice(0, 300);
    let resolvedImage = DEFAULT_IMAGE;
    try { resolvedImage = new URL(image || DEFAULT_IMAGE, ORIGIN).toString(); } catch { /* retain the safe default image */ }

    document.title = cleanTitle;
    setMeta('meta[name="description"]', 'name', 'description', cleanDescription);
    setMeta('meta[name="robots"]', 'name', 'robots', noindex ? 'noindex,nofollow' : 'index,follow,max-image-preview:large,max-snippet:-1,max-video-preview:-1');
    setMeta('meta[name="googlebot"]', 'name', 'googlebot', noindex ? 'noindex,nofollow' : 'index,follow,max-image-preview:large,max-snippet:-1,max-video-preview:-1');
    setMeta('meta[name="author"]', 'name', 'author', 'Tidori Ministries');
    setMeta('meta[name="theme-color"]', 'name', 'theme-color', '#20212b');
    setMeta('meta[property="og:type"]', 'property', 'og:type', ogType);
    setMeta('meta[property="og:site_name"]', 'property', 'og:site_name', 'Tidori Ministries');
    setMeta('meta[property="og:locale"]', 'property', 'og:locale', 'en_UG');
    setMeta('meta[property="og:title"]', 'property', 'og:title', cleanTitle);
    setMeta('meta[property="og:description"]', 'property', 'og:description', cleanDescription);
    setMeta('meta[property="og:url"]', 'property', 'og:url', canonicalUrl);
    setMeta('meta[property="og:image"]', 'property', 'og:image', resolvedImage);
    setMeta('meta[property="og:image:alt"]', 'property', 'og:image:alt', 'Tidori Ministries');
    setMeta('meta[name="twitter:card"]', 'name', 'twitter:card', 'summary_large_image');
    setMeta('meta[name="twitter:title"]', 'name', 'twitter:title', cleanTitle);
    setMeta('meta[name="twitter:description"]', 'name', 'twitter:description', cleanDescription);
    setMeta('meta[name="twitter:image"]', 'name', 'twitter:image', resolvedImage);

    let canonical = document.head.querySelector('link[rel="canonical"]');
    if (!canonical) {
      canonical = document.createElement('link');
      canonical.setAttribute('rel', 'canonical');
      document.head.appendChild(canonical);
    }
    canonical.setAttribute('href', canonicalUrl);

    const organization = {
      '@type': 'Organization',
      '@id': ORGANIZATION_ID,
      name: 'Tidori Ministries (U) Limited',
      alternateName: 'Tidori Ministries',
      url: ORIGIN,
      description: DEFAULT_DESCRIPTION,
      logo: { '@type': 'ImageObject', url: DEFAULT_IMAGE },
      areaServed: { '@type': 'Country', name: 'Uganda' },
      knowsAbout: ['Christian ministry', 'community development', 'education support', 'charitable service', 'youth and women empowerment'],
    };
    const website = {
      '@type': 'WebSite',
      '@id': `${ORIGIN}/#website`,
      name: 'Tidori Ministries',
      url: ORIGIN,
      inLanguage: 'en-UG',
      publisher: { '@id': ORGANIZATION_ID },
    };
    const webpage = {
      '@type': 'WebPage',
      '@id': `${canonicalUrl}#webpage`,
      url: canonicalUrl,
      name: cleanTitle,
      description: cleanDescription,
      inLanguage: 'en-UG',
      isPartOf: { '@id': `${ORIGIN}/#website` },
      about: { '@id': ORGANIZATION_ID },
      primaryImageOfPage: { '@type': 'ImageObject', url: resolvedImage },
    };
    const graph = [organization, website, webpage];
    if (structuredData && typeof structuredData === 'object') {
      const structuredEntity = { ...structuredData };
      delete structuredEntity['@context'];
      if (structuredEntity['@type']) graph.push(structuredEntity);
    }
    if (Array.isArray(breadcrumbs) && breadcrumbs.length) {
      graph.push({
        '@type': 'BreadcrumbList',
        itemListElement: breadcrumbs.map((item, index) => ({
          '@type': 'ListItem',
          position: index + 1,
          name: item.name,
          ...(item.url ? { item: new URL(item.url, ORIGIN).toString() } : {}),
        })),
      });
    }
    setJsonLd({ '@context': 'https://schema.org', '@graph': graph });
  }, [title, description, path, image, noindex, ogType, structuredData, breadcrumbs]);

  return null;
}
