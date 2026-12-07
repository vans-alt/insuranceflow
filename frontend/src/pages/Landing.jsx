import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { inr } from '../api/client.js';
import { useAuth } from '../auth/AuthContext.jsx';

// Public home page. Products come from quote-service (/api/products is public); everything else is static copy.
// Indicative prices use the published base rate only — the quote page applies age, term and other factors + GST.

const FALLBACK = [
  { code: 'HEALTH', name: 'Health Shield', description: 'Hospitalisation, day-care and pre/post hospitalisation expenses.', minSumInsured: 300000, maxSumInsured: 10000000, baseRatePerThousand: 12, coverage: [] },
  { code: 'MOTOR', name: 'Motor Secure', description: 'Own damage, theft and third-party liability for your car.', minSumInsured: 100000, maxSumInsured: 5000000, baseRatePerThousand: 22, coverage: [] },
  { code: 'LIFE', name: 'Term Life Protect', description: 'Pays the sum insured to your nominees.', minSumInsured: 2500000, maxSumInsured: 100000000, baseRatePerThousand: 0.9, coverage: [] },
  { code: 'TRAVEL', name: 'Travel Guard', description: 'Medical emergencies, trip delay and baggage loss.', minSumInsured: 50000, maxSumInsured: 5000000, baseRatePerThousand: 6, coverage: [] },
];

const PRODUCT_LOOK = {
  HEALTH: { icon: '✚', tone: 'teal', tag: 'Family & individual' },
  MOTOR: { icon: '◈', tone: 'amber', tag: 'Private car' },
  LIFE: { icon: '♥', tone: 'navy', tag: 'Term plan' },
  TRAVEL: { icon: '✈', tone: 'sky', tag: 'India & overseas' },
};

const lakh = (n) => (n >= 10000000 ? `₹${n / 10000000} Cr` : `₹${(n / 100000).toLocaleString('en-IN')} L`);
const monthlyFrom = (p) => Math.max(1, Math.round(((p.minSumInsured / 1000) * p.baseRatePerThousand) / 12));

const SLIDES = [
  {
    kicker: 'Term Life Protect',
    title: (life) => <>₹1 Cr life cover from <em>{inr(Math.round((10000000 / 1000) * life.baseRatePerThousand / 12))}/month*</em></>,
    body: 'Pure term cover for the people who depend on you. Buy online in minutes, nominees added in one step.',
    cta: ['Check premium', '/app/quote'],
    art: 'shield',
  },
  {
    kicker: 'Claims, decoded',
    title: () => <>Upload your documents. <em>We check them in minutes.</em></>,
    body: 'Our AI reads your bills, discharge summary or accident report and tells you right away if anything is missing. A claims officer makes the final call.',
    cta: ['File a claim', '/app/claims'],
    art: 'docs',
  },
  {
    kicker: 'Health Shield',
    title: () => <>Health cover <em>up to ₹1 crore</em> for hospital bills</>,
    body: 'In-patient care, day-care procedures and 60/90 days pre- and post-hospitalisation, all in one plan.',
    cta: ['Explore health plans', '#plans'],
    art: 'pulse',
  },
];

const AI_CHECKS = [
  ['Customer personal information', 'KYC status, age band and profile completeness. Names and ID numbers never go to the AI.'],
  ['Policy details', 'Is the policy active, does the incident fall inside the cover period, is the amount within the sum insured?'],
  ['Medical documentation', 'Discharge summary, bills and prescriptions read and matched against the claim.'],
  ['Previous claim history', 'Past claims, rejections and how much was claimed in the last 12 months.'],
  ['Accident reports', 'FIR, surveyor report, photos and repair estimates for motor and travel claims.'],
];

function HeroArt({ kind }) {
  return (
    <div className={`hero-art ${kind}`} aria-hidden="true">
      <div className="orb" />
      {kind === 'shield' && <svg viewBox="0 0 120 140"><path d="M60 6 110 26v40c0 34-22 58-50 68C32 124 10 100 10 66V26z" /><path className="tick" d="m38 70 15 15 30-32" /></svg>}
      {kind === 'docs' && (
        <div className="paper-stack">
          <div className="paper"><i /><i /><i /><i className="short" /></div>
          <div className="paper front"><b>✓</b><i /><i /><i className="short" /></div>
        </div>
      )}
      {kind === 'pulse' && <svg viewBox="0 0 160 80"><polyline points="0,44 40,44 52,16 66,70 80,30 92,44 160,44" /></svg>}
    </div>
  );
}

export default function Landing() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [products, setProducts] = useState(FALLBACK);
  const [slide, setSlide] = useState(0);
  const [paused, setPaused] = useState(false);
  const [menu, setMenu] = useState(false);
  const home = user ? (user.role === 'ADMIN' ? '/admin' : '/app') : null;

  useEffect(() => {
    fetch('/api/products').then((r) => (r.ok ? r.json() : null)).then((d) => { if (Array.isArray(d) && d.length) setProducts(d); }).catch(() => {});
  }, []);

  useEffect(() => {
    if (paused) return undefined;
    const t = setInterval(() => setSlide((s) => (s + 1) % SLIDES.length), 6500);
    return () => clearInterval(t);
  }, [paused]);

  const go = (to) => {
    if (to.startsWith('#')) { document.querySelector(to)?.scrollIntoView({ behavior: 'smooth' }); return; }
    navigate(user ? to : `/login?next=${encodeURIComponent(to)}`);
  };
  const life = products.find((p) => p.code === 'LIFE') || FALLBACK[2];
  const s = SLIDES[slide];

  return (
    <div className="landing">
      <div className="topbar">
        <div className="wrap row-between">
          <span>Claims help: file and track online, 24×7</span>
          <span className="topbar-links"><a href="#claims">Claims</a><a href="#ai">How we review</a><Link to={home ? `${home === '/admin' ? '/admin/claims' : '/app/claims'}` : '/login?next=/app/claims'}>Track claim</Link></span>
        </div>
      </div>

      <header className="mainnav">
        <div className="wrap row-between">
          <Link to="/" className="brand">Insure<span>Flow</span></Link>
          <button className="nav-toggle" onClick={() => setMenu(!menu)} aria-label="Menu">☰</button>
          <nav className={menu ? 'open' : ''}>
            <a href="#plans">Health</a>
            <a href="#plans">Motor</a>
            <a href="#plans">Term Life</a>
            <a href="#plans">Travel</a>
            <button className="navlink" onClick={() => go('/app/quote')}>Premium calculator</button>
            <a href="#claims">Claims</a>
            <button className="navlink" onClick={() => go('/app/policies')}>Track policy</button>
            <Link className="navlink" to="/verify">Verify a policy</Link>
            {home ? <Link className="btn nav-cta" to={home}>My account</Link> : (
              <>
                <Link className="navlink" to="/register">Register</Link>
                <Link className="btn nav-cta" to="/login">Login</Link>
              </>
            )}
          </nav>
        </div>
      </header>

      <section className="hero" onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)}>
        <div className="wrap hero-grid">
          <div className="hero-slide" key={slide}>
            <span className="kicker">{s.kicker}</span>
            <h1>{s.title(life)}</h1>
            <p>{s.body}</p>
            <div className="row">
              <button className="btn accent lg" onClick={() => go(s.cta[1])}>{s.cta[0]}</button>
              {!user && <Link className="btn ghost-light lg" to="/register">Create free account</Link>}
            </div>
            <div className="dots">
              <button className="arrow" onClick={() => setSlide((slide + SLIDES.length - 1) % SLIDES.length)} aria-label="Previous">‹</button>
              {SLIDES.map((_, i) => <button key={i} className={i === slide ? 'dot on' : 'dot'} onClick={() => setSlide(i)} aria-label={`Slide ${i + 1}`} />)}
              <button className="arrow" onClick={() => setSlide((slide + 1) % SLIDES.length)} aria-label="Next">›</button>
            </div>
          </div>
          <HeroArt kind={s.art} />
        </div>
      </section>

      <div className="wrap promise-card">
        <div><strong>Minutes</strong><span>AI document check after you upload</span></div>
        <div><strong>5 checks</strong><span>on every claim before a person decides</span></div>
        <div><strong>24×7</strong><span>Ira, your policy assistant</span></div>
        <div><strong>100% online</strong><span>buy, pay, claim and download documents</span></div>
      </div>

      <section className="wrap section" id="plans">
        <h2>Insurance plans for every need</h2>
        <p className="muted section-sub">Choose a plan, get an exact premium in seconds, and pay online.</p>
        <div className="product-grid">
          {products.map((p) => {
            const look = PRODUCT_LOOK[p.code] || { icon: '●', tone: 'teal', tag: '' };
            return (
              <article key={p.code} className={`product-card ${look.tone}`}>
                <div className="product-top"><span className="product-icon">{look.icon}</span><span className="product-tag">{look.tag}</span></div>
                <h3>{p.name}</h3>
                <p className="muted">{p.description}</p>
                <ul className="ticks">{(p.coverage || []).slice(0, 3).map((c) => <li key={c}>{c}</li>)}</ul>
                <div className="product-foot">
                  <div><span className="muted small">Cover {lakh(p.minSumInsured)} – {lakh(p.maxSumInsured)}</span><br /><strong>from {inr(monthlyFrom(p))}/month*</strong></div>
                  <button className="btn sm" onClick={() => go('/app/quote')}>Check premium</button>
                </div>
              </article>
            );
          })}
        </div>
        <p className="muted small">*Indicative, based on the base rate for the minimum sum insured, before age, term and other rating factors and 18% GST. Your exact premium is shown on the quote page.</p>
      </section>

      <section className="band" id="claims">
        <div className="wrap section">
          <h2>Claims made simple</h2>
          <p className="muted section-sub">No paperwork chase. Everything happens in your account.</p>
          <ol className="steps">
            <li><b>1</b><h4>File online</h4><p>Pick your policy, tell us what happened and the amount.</p></li>
            <li><b>2</b><h4>Upload documents</h4><p>Photos or PDFs of bills, reports, FIR. We show a checklist for your claim type.</p></li>
            <li><b>3</b><h4>Instant document check</h4><p>Our AI tells you within minutes if anything is missing, so you're not waiting days to find out.</p></li>
            <li><b>4</b><h4>Decision & payout</h4><p>A claims officer decides; approved amounts are paid to your account and the letter appears under Documents.</p></li>
          </ol>
          <button className="btn lg" onClick={() => go('/app/claims')}>Start a claim</button>
        </div>
      </section>

      <section className="wrap section" id="ai">
        <div className="ai-grid">
          <div>
            <span className="kicker dark">AI-assisted claims review</span>
            <h2>What we check before a claim is accepted or rejected</h2>
            <p className="muted">Every claim gets the same five checks. The AI writes a recommendation — approve, review or reject — with the reasons and the policy clause behind each one. <strong>A claims officer makes the decision.</strong> Only small, clean claims with complete documents can be approved automatically; the AI never rejects a claim on its own.</p>
          </div>
          <ol className="ai-checks">
            {AI_CHECKS.map(([t, d], i) => <li key={t}><span>{i + 1}</span><div><strong>{t}</strong><p className="muted small">{d}</p></div></li>)}
          </ol>
        </div>
      </section>

      <footer className="site-foot">
        <div className="wrap foot-grid">
          <div><div className="brand">Insure<span>Flow</span></div><p className="small">Health, motor, life and travel cover — quoted in seconds, claimed without the paperwork chase.</p></div>
          <div><h4>Plans</h4><a href="#plans">Health Shield</a><a href="#plans">Motor Secure</a><a href="#plans">Term Life Protect</a><a href="#plans">Travel Guard</a></div>
          <div><h4>Help</h4><Link to="/verify">Verify a policy document</Link><a href="#claims">File a claim</a><Link to="/login">Login</Link><Link to="/register">Register</Link></div>
        </div>
        <div className="wrap small foot-note">InsureFlow is a demonstration application. It is not a licensed insurer and does not sell real policies. Premiums and cover shown are illustrative.</div>
      </footer>

      <button className="chat-fab landing-chat" onClick={() => navigate(user ? home : '/login?next=/app')}>Let's chat with Ira</button>
    </div>
  );
}
