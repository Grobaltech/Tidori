import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { useAsync } from './hooks/hooks';
import { getSiteContent } from './lib/api';
import Layout from './components/Layout';
import Seo from './components/Seo';
import Home from './pages/Home';
import About from './pages/About';
import AboutDetail from './pages/AboutDetail';
import Outreach from './pages/Outreach';
import Events from './pages/Events';
import Blog from './pages/Blog';
import BlogPost from './pages/BlogPost';
import Ministries from './pages/Ministries';
import Team from './pages/Team';
import Give from './pages/Give';
import Volunteer from './pages/Volunteer';
import Contact from './pages/Contact';
import Appointments from './pages/Appointments';
import AppointmentBooking from './pages/AppointmentBooking';
import Login from './pages/Login';
import Profile from './pages/Profile';
import NotFound from './pages/NotFound';
import AdminDashboard from './pages/AdminDashboard';
import MobileAppBridge from './components/MobileAppBridge';
import Meeting from './pages/Meeting';
import Community from './pages/Community';
import Notifications from './pages/Notifications';
import Bursaries from './pages/Bursaries';
import MfaSecurityPage from './pages/MfaSecurityPage';
import SpiritualMentoring from './pages/SpiritualMentoring';
import SearchResults from './pages/SearchResults';

const pageSeo = {
  '/': ['Tidori Ministries | Christian Ministry & Community Development in Uganda', 'Tidori Ministries (U) Limited is a Christian organisation in Uganda advancing the Gospel of Jesus Christ through spiritual growth, compassionate service and community development.'],
  '/about': ['About Tidori Ministries | Our Mission & Vision in Uganda', 'Discover the Christian mission, vision, values and community service work of Tidori Ministries (U) Limited in Uganda.'],
  '/outreach': ['Community Outreach in Uganda | Tidori Ministries', 'Explore Tidori Ministries community outreach, charitable service and initiatives supporting individuals, families and communities in Uganda.'],
  '/events': ['Church Events & Christian Gatherings | Tidori Ministries', 'Find church events, Christian gatherings and opportunities to connect with the Tidori Ministries community in Uganda.'],
  '/blog': ['Christian Articles, Devotionals & Ministry News | Tidori', 'Read Christian devotionals, ministry news, faith resources and community stories from Tidori Ministries in Uganda.'],
  '/ministries': ['Christian Ministries & Services | Tidori Ministries Uganda', 'Explore the Christian ministries and services of Tidori Ministries and discover ways to grow in faith, serve and connect.'],
  '/team': ['Our Leadership & Ministry Team | Tidori Ministries', 'Meet the leadership and ministry team serving through Tidori Ministries and supporting our Christian mission in Uganda.'],
  '/give': ['Donate & Support Community Work | Tidori Ministries', 'Support Tidori Ministries through giving and help advance Christian ministry, compassionate service and community development in Uganda.'],
  '/bursaries': ['Bursary Applications & Education Support | Tidori Ministries', 'Learn about Tidori Ministries bursary applications and education support initiatives for eligible learners in Uganda.'],
  '/volunteer': ['Volunteer Opportunities | Serve with Tidori Ministries Uganda', 'Discover volunteer opportunities and offer your time and skills to support Tidori Ministries and community initiatives in Uganda.'],
  '/contact': ['Contact Tidori Ministries | Uganda', 'Contact Tidori Ministries in Uganda for enquiries, prayer, partnerships, appointments and opportunities to get involved.'],
  '/appointments': ['Request an Appointment | Tidori Ministries Uganda', 'Request an appointment with Tidori Ministries for pastoral support, ministry guidance and other enquiries.'],
  '/spiritual-mentoring': ['Guided Live Prayer & Spiritual Mentoring | Tidori Ministries Uganda', 'Request guided live prayer, urgent crisis alignment, critical season breakthrough sessions and ongoing spiritual mentoring from Tidori Ministries Uganda. Serving Uganda and the diaspora.'],
  '/search': ['Search Tidori Ministries | Website Search', 'Search published pages, ministries, events, outreach, articles and services from Tidori Ministries.'],
};

function RouteSeo() {
  const { pathname } = useLocation();
  const { data: cmsSite } = useAsync(getSiteContent);
  const seoDefaults = cmsSite?.seo || {};
  if (/^\/blog\/[^/]+\/?$/.test(pathname)) return null;
  const privateRoute = /^\/(admin|login|register|profile|members|notifications|meeting|security)(\/|$)/.test(pathname)
    || pathname === '/appointments/book' || pathname === '/search';
  const sectionMatch = pathname.match(/^\/about\/([^/]+)\/?$/);
  const [routeTitle, routeDescription] = sectionMatch
    ? [`${sectionMatch[1].replace(/-/g, ' ')} | About Tidori Ministries`, 'Learn more about the mission, work and values of Tidori Ministries.']
    : (pageSeo[pathname.replace(/\/$/, '')] || ['Page Not Found | Tidori Ministries', 'Explore Tidori Ministries and discover our faith, community and service initiatives.']);
  const normalizedPath = pathname.replace(/\/$/, '') || '/';
  const pageSettings = seoDefaults.pages?.[normalizedPath] || {};
  const title = pageSettings.title || (pathname === '/' && seoDefaults.title ? seoDefaults.title : routeTitle);
  const description = pageSettings.description || (pathname === '/' ? (seoDefaults.description || routeDescription) : routeDescription);
  return <Seo title={title} description={description} image={seoDefaults.imageUrl} path={pathname} noindex={privateRoute || pageSettings.noindex === true || seoDefaults.allowIndexing === false || !pageSeo[normalizedPath] && !sectionMatch} />;
}

export default function App() {
  return (
    <>
    <MobileAppBridge />
    <RouteSeo />
    <Routes>
      <Route path="/security/mfa" element={<MfaSecurityPage />} />
      <Route path="/admin/*" element={<AdminDashboard />} />
      <Route element={<Layout />}>
        <Route path="/" element={<Home />} />
        <Route path="/about" element={<About />} />
        <Route path="/about/:section" element={<AboutDetail />} />
        <Route path="/outreach" element={<Outreach />} />
        <Route path="/events" element={<Events />} />
        <Route path="/blog" element={<Blog />} />
        <Route path="/blog/:slug" element={<BlogPost />} />
        <Route path="/ministries" element={<Ministries />} />
        <Route path="/team" element={<Team />} />
        <Route path="/give" element={<Give />} />
        <Route path="/bursaries" element={<Bursaries />} />
        <Route path="/volunteer" element={<Volunteer />} />
        <Route path="/contact" element={<Contact />} />
        <Route path="/appointments" element={<Appointments />} />
        <Route path="/spiritual-mentoring" element={<SpiritualMentoring />} />
        <Route path="/search" element={<SearchResults />} />
        <Route path="/appointments/book" element={<AppointmentBooking />} />
        <Route path="/meeting/:roomCode" element={<Meeting />} />
        <Route path="/login" element={<Login />} />
        <Route path="/members/register" element={<Login />} />
        <Route path="/register" element={<Navigate to="/members/register" replace />} />
        <Route path="/profile" element={<Profile />} />
        <Route path="/members" element={<Community />} />
        <Route path="/members/profiles" element={<Profile />} />
        <Route path="/members/profiles/:username" element={<Profile />} />
        <Route path="/community" element={<Navigate to="/members" replace />} />
        <Route path="/notifications" element={<Notifications />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
    </>
  );
}
